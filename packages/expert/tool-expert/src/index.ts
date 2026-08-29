/**
 * Model-facing expert surface: summon/dismiss one expert in the calling
 * session, and delegate one task to a team through the `expert_team` tool.
 * The team runs the WorkBuddy-style three stages: a team leader decomposes
 * the task into per-member assignments, the members run their assignments in
 * parallel, and the leader integrates the member reports into one deliverable
 * with a disagreement summary. Adoption state is the session's
 * `expert/selected` events — the `expert` tool appends the same event the web
 * picker writes, so both paths share one durable stream. A pre-step listener
 * turns the newest event into the model-visible adoption message (persona
 * framing + full skill body), so the message is a deterministic derivation,
 * reconstructable on resume and fork.
 * @module @deepseek-ai/dsh-tool-expert
 */

import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type { Agent, PreStepDecision } from '@deepseek-ai/dsh-agent'
import { defineTool, type ObjectJsonSchema, type ToolRestriction } from '@deepseek-ai/dsh-tools'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { UserMessage } from '@deepseek-ai/dsh-session'
import { isModelInvocable } from '@deepseek-ai/dsh-skill'
import {
  EXPERT_SETTINGS_NAMESPACE, frameTeamLeader, resolveActiveExpert, resolveActiveTeam,
  type ExpertDefinition, type ExpertSettings,
} from '@deepseek-ai/dsh-expert'
import type Experts from '@deepseek-ai/dsh-expert'
import { outputText, stopReasonError, SubagentError, withPartialText } from '@deepseek-ai/dsh-subagent'

export const name = 'tool-expert'
export const inject = ['agents', 'tools', 'experts', 'settings', 'skills']

/** Source of one durable adoption message: the expert it renders. */
export interface ExpertAdoptionSource {
  readonly kind: 'expert-adoption'
  /** The expert name whose persona and body this message carries. */
  readonly name: string
}

/** Source of one durable team-summon message: the team it renders. */
export interface TeamSummonSource {
  readonly kind: 'expert-team-summon'
  /** The team (division) label whose members the session summoned. */
  readonly team: string
}

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    'expert-adoption': ExpertAdoptionSource
    'expert-team-summon': TeamSummonSource
  }
}

/** Model-facing expert tool configuration. */
export interface Config {
  /** The `ctx.subagents` provider the team tool starts children on (e.g. `spawn`). */
  provider: string
  /** Model-facing summon tool name (default `expert`). */
  summonToolName?: string
  /** Model-facing team tool name (default `expert_team`). */
  teamToolName?: string
  /** Model-facing roster-management tool name (default `manage_experts`). */
  manageToolName?: string
  /** UTF-8 byte budget for one team member report and the leader's partial text (default 16 KiB). */
  maxMemberReportBytes?: number
}

/** Default per-member report budget: the full report flows into the leader's integrate prompt and the tool result. */
const DEFAULT_MAX_MEMBER_REPORT_BYTES = 16_000

/** Validate and default the expert tool configuration. */
export const Config: z<Config> = z.object({
  provider: z.string().required(),
  summonToolName: z.string().default('expert'),
  teamToolName: z.string().default('expert_team'),
  manageToolName: z.string().default('manage_experts'),
  maxMemberReportBytes: z.natural().default(DEFAULT_MAX_MEMBER_REPORT_BYTES),
})

/** Adoption source marker, matched by the pre-step listener. */
const ADOPTION_SOURCE = { kind: 'expert-adoption' } as const
/** Team-summon source marker, matched by the pre-step listener. */
const TEAM_SUMMON_SOURCE = { kind: 'expert-team-summon' } as const

/** Maximum experts a single `expert_team` call may name. */
const MAX_TEAM_SIZE = 8
/** Experts started at once; larger teams run in sequential batches of this size. */
const TEAM_BATCH_SIZE = 4

/** Marker appended to a truncated member report or leader partial text. */
const TRUNCATION_MARKER = '\n… [truncated]'

/**
 * Bound one member report (or leader partial text) to `maxBytes` UTF-8 bytes.
 * A report over the budget keeps its leading characters plus the marker, and
 * the marker counts inside the budget; a multi-byte character is never split.
 * Every member report flows verbatim into the leader's integrate prompt and
 * the team tool's result, so without this bound a call's cost grows with the
 * members' raw output (violating the complete-result bounds rule).
 * @param text - the full report text.
 * @param maxBytes - the UTF-8 byte budget for the retained text plus marker.
 * @returns the bounded text, or the input unchanged when it already fits.
 */
function truncateReport(text: string, maxBytes: number): string {
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) return text
  const budget = Math.max(0, maxBytes - Buffer.byteLength(TRUNCATION_MARKER, 'utf8'))
  let kept = ''
  let size = 0
  for (const char of text) {
    const charBytes = Buffer.byteLength(char, 'utf8')
    if (size + charBytes > budget) break
    kept += char
    size += charBytes
  }
  return kept + TRUNCATION_MARKER
}

/** One settled team member report, mirroring the team tool's output schema. */
interface TeamMemberResult {
  name: string
  status: 'completed' | 'failed'
  output?: string
  error?: string
}

/** One leader-authored assignment: which expert owns which sub-task. */
interface TeamAssignment {
  expert: string
  task: string
}

/**
 * Split a list into consecutive batches of at most `size` items.
 * @param items - the list to split.
 * @param size - the maximum batch length.
 * @returns the batches, in order.
 */
function chunk<T>(items: readonly T[], size: number): T[][] {
  const batches: T[][] = []
  for (let index = 0; index < items.length; index += size) {
    batches.push(items.slice(index, index + size))
  }
  return batches
}

/** The structured output schema the leader must satisfy when decomposing. */
const LEADER_PLAN_SCHEMA: ObjectJsonSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    assignments: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          expert: { type: 'string' },
          task: { type: 'string' },
        },
        required: ['expert', 'task'],
      },
    },
  },
  required: ['assignments'],
}

/** The structured output schema the leader must satisfy when integrating. */
const LEADER_DELIVERABLE_SCHEMA: ObjectJsonSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    deliverable: { type: 'string' },
    disagreements: { type: 'array', items: { type: 'string' } },
  },
  required: ['deliverable', 'disagreements'],
}

/** The team tool's member-result items, shared by its output schema. */
const TEAM_ITEM_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    name: { type: 'string' },
    status: { type: 'string', enum: ['completed', 'failed'] },
    output: { type: 'string' },
    error: { type: 'string' },
  },
} as const

/**
 * Validate one leader decomposition against the requested roster. Every
 * assignment must name a requested expert with a non-empty sub-task, and a
 * member may carry at most one assignment; a violation fails the whole call
 * because the plan cannot be executed faithfully.
 * @param structured - the leader's structured result.
 * @param requested - the expert names the caller assembled.
 * @returns the validated assignments, in leader order.
 */
function leaderAssignments(structured: unknown, requested: ReadonlySet<string>): TeamAssignment[] {
  const value = structured as { assignments?: unknown } | null | undefined
  if (typeof value !== 'object' || value === null || !Array.isArray(value.assignments)) {
    throw new Error('team leader returned no assignments')
  }
  const assignments: TeamAssignment[] = []
  const seen = new Set<string>()
  for (const item of value.assignments) {
    const candidate = item as { expert?: unknown; task?: unknown } | null
    if (typeof candidate !== 'object' || candidate === null
      || typeof candidate.expert !== 'string' || typeof candidate.task !== 'string'
      || candidate.task.trim() === '') {
      throw new Error('team leader returned a malformed assignment')
    }
    if (!requested.has(candidate.expert)) {
      throw new Error(`team leader assigned unknown expert ${JSON.stringify(candidate.expert)}`)
    }
    if (seen.has(candidate.expert)) {
      throw new Error(`team leader assigned ${JSON.stringify(candidate.expert)} more than once`)
    }
    seen.add(candidate.expert)
    assignments.push({ expert: candidate.expert, task: candidate.task })
  }
  return assignments
}

/**
 * Validate one leader integration against the deliverable schema.
 * @param structured - the leader's structured result.
 * @returns the deliverable text and the disagreement list.
 */
function leaderDeliverable(structured: unknown): { deliverable: string; disagreements: string[] } | undefined {
  const value = structured as { deliverable?: unknown; disagreements?: unknown } | null | undefined
  if (typeof value !== 'object' || value === null || typeof value.deliverable !== 'string') return undefined
  const disagreements = Array.isArray(value.disagreements)
    ? value.disagreements.filter((entry): entry is string => typeof entry === 'string')
    : []
  return { deliverable: value.deliverable, disagreements }
}

/**
 * Render the full adoption instruction for one expert.
 * @param experts - the experts service providing the shared persona framing.
 * @param expert - the expert identity to adopt.
 * @returns the framing plus the full skill body, joined by a blank line.
 */
function adoptionText(experts: Experts, expert: ExpertDefinition): string {
  return [experts.frame(expert), '', expert.content].join('\n')
}

/**
 * The newest adoption message already proposed for this step, if any, with the
 * expert name its source records. An unreadable record (a seeded source with a
 * missing or non-string name) matches the kind but carries no name.
 * @param messages - the step's proposed messages.
 * @returns the adoption message and its recorded name, or `undefined`.
 */
function adoptionMessage(
  messages: readonly UserMessage[],
): { message: UserMessage; name: string | undefined } | undefined {
  for (const message of messages) {
    if (message.source.kind !== ADOPTION_SOURCE.kind) continue
    const source = message.source as { name?: unknown }
    return {
      message,
      name: typeof source.name === 'string' ? source.name : undefined,
    }
  }
  return undefined
}

/**
 * Render the team-summon instruction: the user picked the 专家团 in the
 * picker, so the model should route the session's task through `expert_team`
 * with that team label.
 * @param team - the summoned team (division) label.
 * @param teamToolName - the model-facing team tool name.
 * @returns the summon instruction text.
 */
function teamSummonText(team: string, teamToolName: string): string {
  return [
    `The user summoned the expert team "${team}" (专家团).`,
    `Use the ${teamToolName} tool with team: ${JSON.stringify(team)} to run the user's task through this team.`,
    'The team leader (团长) will decompose the task, members will run their assignments in parallel, and the leader will integrate the reports into one deliverable with a disagreement summary.',
  ].join('\n')
}

/**
 * The newest team-summon message already proposed for this step, if any, with
 * the team label its source records. An unreadable record matches the kind but
 * carries no label.
 * @param messages - the step's proposed messages.
 * @returns the summon message and its recorded team, or `undefined`.
 */
function teamSummonMessage(
  messages: readonly UserMessage[],
): { message: UserMessage; team: string | undefined } | undefined {
  for (const message of messages) {
    if (message.source.kind !== TEAM_SUMMON_SOURCE.kind) continue
    const source = message.source as { team?: unknown }
    return {
      message,
      team: typeof source.team === 'string' ? source.team : undefined,
    }
  }
  return undefined
}

/**
 * Whether a team summon is still executable: the team tool is mounted in the
 * calling scope and the team still has promoted members. The pre-step derives
 * the model-visible summon message only while both hold — a message naming a
 * vanished tool or an emptied team would otherwise be a persistent dead
 * directive, and the tool result and the injected instruction would diverge.
 * @param ctx - registrant context carrying the tools registry and experts service.
 * @param teamToolName - the configured team tool name.
 * @param agent - the calling agent whose tool visibility and roster to check.
 * @param team - the active team (division) label.
 * @param signal - the step's abort signal, forwarded to the roster listing.
 * @returns whether the summon can still be carried out.
 */
async function teamStillSummonable(
  ctx: Context,
  teamToolName: string,
  agent: Agent,
  team: string,
  signal: AbortSignal,
): Promise<boolean> {
  if (ctx.tools.get(teamToolName, agent) === undefined) return false
  const roster = await ctx.experts.list({ cwd: agent.session.header.cwd, signal, scope: agent })
  return roster.some(entry => entry.division === team)
}

/**
 * Register the `expert` summon tool, the pre-step adoption injection, and the
 * `expert_team` delegation tool.
 * @param ctx - registrant context carrying the tools registry, experts service,
 *   and optional subagents service.
 * @param config - deployment choices for both tools.
 */
export function apply(ctx: Context, config: Config): void {
  const summonToolName = config.summonToolName ?? 'expert'
  const teamToolName = config.teamToolName ?? 'expert_team'
  const manageToolName = config.manageToolName ?? 'manage_experts'

  ctx.tools.register(defineTool({
    name: summonToolName,
    description: `Summon one expert (a skill wrapped as a persona) into this session, or dismiss the current expert. Call this with an expert name from the session skill catalog when the user asks you to act as that expert or hear its view. Use ${teamToolName} to have several experts work in parallel instead.`,
    parameters: {
      action: {
        type: 'string',
        enum: ['summon', 'dismiss'],
        required: true,
        description: 'summon adopts the expert; dismiss exits the current expert.',
      },
      name: {
        type: 'string',
        description: 'The exact expert name from the session skill catalog; required for summon.',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          action: { type: 'string' },
          name: { type: 'string' },
          expert: {
            type: 'object',
            additionalProperties: false,
            properties: {
              name: { type: 'string' },
              description: { type: 'string' },
            },
          },
        },
      },
      render: (_args, value) => [{
        type: 'text',
        text: value.action === 'dismiss'
          ? 'Dismissed the current expert.'
          : `Summoned expert "${value.expert?.name}".`,
      }],
    },
    async execute(args, exec) {
      if (exec.agent === undefined) {
        throw new Error(`${summonToolName} requires a calling agent (exec.agent was undefined)`)
      }
      const lookup = { cwd: exec.agent.session.header.cwd, signal: exec.signal, scope: exec.agent }
      if (args.action === 'dismiss') {
        // A dismissal with nothing active is a no-op: skip the log entry so
        // the model cannot pollute the session with meaningless selections.
        if (typeof resolveActiveExpert(exec.agent.session.events) === 'string') {
          exec.agent.session.append('expert/selected', { expert: null })
        }
        return { action: 'dismiss' }
      }
      const expert = await ctx.experts.get(args.name ?? '', lookup)
      if (expert === undefined) {
        const roster = await ctx.experts.list(lookup)
        throw new Error(`unknown expert ${JSON.stringify(args.name)}; available: ${roster.map(entry => entry.name).join(', ')}`)
      }
      // An adopted expert and a summoned team are mutually exclusive: commit
      // the clearing here, where the selection is decided, so the pre-step
      // derivation and the picker's label always share one active state.
      if (resolveActiveTeam(exec.agent.session.events) !== null) {
        exec.agent.session.append('expert/team-selected', { team: null })
      }
      exec.agent.session.append('expert/selected', { expert: expert.name })
      return {
        action: 'summon',
        name: expert.name,
        expert: { name: expert.name, description: expert.description },
      }
    },
    presentCall(args) {
      return {
        card: 'generic',
        title: args.action === 'dismiss' ? 'Dismiss expert' : `Summon expert ${args.name ?? ''}`,
        kind: 'other',
        rawInput: args.action === 'dismiss' ? 'dismiss' : args.name ?? '',
      }
    },
  }))

  // Roster management: the user (through the model) promotes skills they find
  // useful into experts, or demotes them back to plain skills. Promoting never
  // touches the skill itself — the skill stays usable through the `skill` tool
  // and the slash gesture. The roster is the `expert` settings namespace's
  // `enabled` list plus optional display aliases and team labels; a pack
  // (`provider` + `team`) promotes every model-invocable skill of one provider
  // under a shared team label, which is how a multi-skill pack like a reverse
  // engineering collection becomes a 专家团.
  ctx.tools.register(defineTool({
    name: manageToolName,
    description: 'Maintain the user\'s expert roster: turn a skill into an expert, remove one, or list the current experts. The user asks you to "convert this skill into an expert" (one skill becomes one expert) or "turn this pack into an expert team" (all skills of one provider become a team under a shared label). Promoting or demoting never modifies the skill itself — the skill stays available as a skill. Expert names are skill names from the session skill catalog.',
    parameters: {
      action: {
        type: 'string',
        enum: ['promote', 'demote', 'list'],
        required: true,
        description: 'promote turns one skill (or all skills of `provider`) into experts; demote removes one expert from the roster; list reports the current roster.',
      },
      name: {
        type: 'string',
        description: 'The skill (expert) name; required for promote-by-name and demote.',
      },
      alias: {
        type: 'string',
        description: 'Optional display name shown by browser surfaces instead of the skill name.',
      },
      team: {
        type: 'string',
        description: 'Optional team (division) label. Experts promoted under one team group together as a 专家团 in the settings surface.',
      },
      provider: {
        type: 'string',
        description: 'With promote: promote every model-invocable skill from this provider under `team` (a skill pack becomes an expert team). Mutually exclusive with `alias` — a pack has many experts, an alias names one.',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          action: { type: 'string' },
          names: { type: 'array', items: { type: 'string' } },
          team: { type: 'string' },
          experts: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                name: { type: 'string' },
                alias: { type: 'string' },
                team: { type: 'string' },
              },
            },
          },
        },
      },
      render: (_args, value) => {
        if (value.action === 'list') {
          const lines = value.experts?.map((expert) => {
            const alias = expert.alias === undefined ? '' : ` (${expert.alias})`
            const team = expert.team === undefined ? '' : ` [${expert.team}]`
            return `- ${expert.name}${alias}${team}`
          })
          return [{ type: 'text', text: lines === undefined || lines.length === 0 ? 'No experts yet.' : lines.join('\n') }]
        }
        const names = value.names?.join(', ') ?? ''
        return [{
          type: 'text',
          text: value.action === 'demote'
            ? `Removed ${names} from the expert roster; the skill stays available.`
            : `Promoted ${names} as expert(s)${value.team === undefined ? '' : ` under team "${value.team}"`}.`,
        }]
      },
    },
    presentCall(args) {
      return {
        card: 'generic',
        title: args.action === 'list' ? 'List experts' : `${args.action} expert ${args.name ?? ''}${args.team === undefined ? '' : ` (${args.team})`}`,
        kind: 'other',
        rawInput: args.action === 'list' ? 'list' : args.name ?? args.provider ?? '',
      }
    },
    async execute(args, exec) {
      const agent = exec.agent
      if (agent === undefined) {
        throw new Error(`${manageToolName} requires a calling agent (exec.agent was undefined)`)
      }
      const lookup = { cwd: agent.session.header.cwd, signal: exec.signal, scope: agent }
      const settings = ctx.get('settings')
      if (settings === undefined) {
        throw new Error(`${manageToolName} unavailable: no settings provider is composed`)
      }
      // Read the namespace WITH its revision so the write can refuse a stale
      // snapshot: the model's promote/demote and the settings surface's
      // rename/remove share one document, and an optimistic write that lost a
      // concurrent edit would silently drop it. A refusal surfaces as the
      // provider's conflict error, which the model sees and can retry.
      const descriptor = settings.describe().find(entry => entry.ns === EXPERT_SETTINGS_NAMESPACE)
      const current = (descriptor?.value ?? {}) as Partial<ExpertSettings>
      const revision = descriptor?.revision
      const enabled = Array.isArray(current.enabled) ? [...current.enabled] : []
      let aliases = { ...current.aliases }
      let teams = { ...current.teams }

      const commit = async (): Promise<void> => {
        await settings.update(EXPERT_SETTINGS_NAMESPACE, { enabled, aliases, teams } satisfies ExpertSettings, revision)
      }

      if (args.action === 'list') {
        const roster = await ctx.experts.list(lookup)
        return {
          action: 'list',
          experts: roster.map(entry => ({
            name: entry.name,
            ...(entry.division === undefined ? {} : { team: entry.division }),
            ...(aliases[entry.name] === undefined ? {} : { alias: aliases[entry.name] }),
          })),
        }
      }

      if (args.action === 'demote') {
        if (args.name === undefined || args.name === '') {
          throw new Error(`${manageToolName} demote requires a skill name`)
        }
        // Rebuild both override maps without the demoted name (a dynamic
        // delete is not a safe operation here).
        const without = (record: Record<string, string>): Record<string, string> => {
          const next: Record<string, string> = {}
          for (const [candidate, value] of Object.entries(record)) {
            if (candidate !== args.name) next[candidate] = value
          }
          return next
        }
        const nextEnabled = enabled.filter(candidate => candidate !== args.name)
        enabled.length = 0
        enabled.push(...nextEnabled)
        const nextAliases = without(aliases)
        const nextTeams = without(teams)
        aliases = nextAliases
        teams = nextTeams
        await commit()
        return { action: 'demote', names: [args.name] }
      }

      // promote
      const names: string[] = []
      if (args.provider !== undefined && args.provider !== '') {
        // A pack promotion names every model-invocable skill of the provider;
        // a single alias cannot describe all of them, so refuse the
        // combination instead of silently giving every pack member the same
        // display name (an alias is per-expert by contract).
        if (args.alias !== undefined && args.alias.trim() !== '') {
          throw new Error(`${manageToolName} promote by provider names every skill of the pack; pass no alias (an alias describes one expert)`)
        }
        const skills = await ctx.skills.list(lookup)
        for (const skill of skills) {
          if (skill.provider === args.provider && isModelInvocable(skill)) names.push(skill.name)
        }
        if (names.length === 0) {
          throw new Error(`${manageToolName}: provider ${JSON.stringify(args.provider)} serves no model-invocable skills`)
        }
      } else {
        if (args.name === undefined || args.name === '') {
          throw new Error(`${manageToolName} promote requires a skill name or a provider`)
        }
        const skill = await ctx.skills.get(args.name, lookup)
        if (skill === undefined || !isModelInvocable(skill)) {
          const available = (await ctx.skills.list(lookup)).filter(isModelInvocable).map(entry => entry.name)
          throw new Error(`unknown skill ${JSON.stringify(args.name)}; model-invocable skills available: ${available.join(', ')}`)
        }
        names.push(skill.name)
      }
      for (const name of names) {
        if (!enabled.includes(name)) enabled.push(name)
        if (args.alias !== undefined && args.alias.trim() !== '') aliases[name] = args.alias.trim()
        if (args.team !== undefined && args.team.trim() !== '') teams[name] = args.team.trim()
      }
      await commit()
      return {
        action: 'promote',
        names,
        ...(args.team === undefined ? {} : { team: args.team }),
      }
    },
  }))

  // Adoption + team-summon injection: deterministic derivation of the newest
  // selection/summon. Mirrors the tool-skill catalog listener's async
  // waterfall discipline: the expert body is loaded BEFORE the decision
  // returns, so the injection is deterministic per step, and the step's own
  // message list is scanned so a message already proposed for this step is
  // replaced, never duplicated. An adopted expert and a summoned team are
  // mutually exclusive: every commit point (`expert.select`, `expert.teamSelect`,
  // the `expert` tool) clears the other stream before writing its own event,
  // so the newest values hold at most one active selection. A dismissal
  // record (`null`) is not an active value on either stream — it only
  // withdraws that stream's message — so an expert selection whose commit
  // cleared the team stream still derives its adoption here.
  ctx.on('agent/pre-step', async ({ agent, signal }, next): Promise<PreStepDecision> => {
    const decision = await next()
    if (decision.kind === 'reject') return decision
    const activeTeam = resolveActiveTeam(agent.session.events)
    const summon = teamSummonMessage(decision.messages)
    if (activeTeam !== undefined && activeTeam !== null) {
      signal.throwIfAborted()
      // A summon message is only derivable while it stays executable: the
      // team tool must be mounted in the calling scope and the team must
      // still have promoted members. A vanished precondition withdraws the
      // message exactly like a dismissal — a persistent instruction naming a
      // nonexistent tool or an emptied team would be a dead directive.
      const stillSummonable = await teamStillSummonable(ctx, teamToolName, agent, activeTeam, signal)
      if (stillSummonable && summon !== undefined && summon.team === activeTeam) return decision
      if (!stillSummonable) {
        return summon === undefined
          ? decision
          : { kind: 'enter', messages: decision.messages.filter(candidate => candidate !== summon.message) }
      }
      const message = createUserMessage({
        content: [{ type: 'text', text: teamSummonText(activeTeam, teamToolName) }],
        source: { ...TEAM_SUMMON_SOURCE, team: activeTeam },
      })
      return {
        kind: 'enter',
        messages: summon === undefined
          ? [...decision.messages, message]
          : decision.messages.map(candidate => candidate === summon.message ? message : candidate),
      }
    }
    // The team stream is either never recorded or dismissed (a selection
    // commit clears it). Neither state derives a summon — drop any summon
    // already proposed for this step — and an expert selection, when present,
    // still applies below.
    const messages = summon === undefined
      ? decision.messages
      : decision.messages.filter(candidate => candidate !== summon.message)
    const active = resolveActiveExpert(agent.session.events)
    const existing = adoptionMessage(messages)
    if (active === undefined) return summon === undefined ? decision : { kind: 'enter', messages }
    if (active === null) {
      // A dismissal leaves nothing to derive; drop any adoption already
      // proposed for this step.
      return existing === undefined
        ? (summon === undefined ? decision : { kind: 'enter', messages })
        : { kind: 'enter', messages: messages.filter(candidate => candidate !== existing.message) }
    }
    signal.throwIfAborted()
    const lookup = { cwd: agent.session.header.cwd, signal, scope: agent }
    const expert = await ctx.experts.get(active, lookup)
    signal.throwIfAborted()
    if (expert === undefined) {
      // The active expert left the catalog: nothing to derive, and a stale
      // proposed adoption must not reach the model (same posture as an
      // unreadable catalog record).
      return existing === undefined
        ? (summon === undefined ? decision : { kind: 'enter', messages })
        : { kind: 'enter', messages: messages.filter(candidate => candidate !== existing.message) }
    }
    if (existing !== undefined && existing.name === active) return decision
    const adoption = createUserMessage({
      content: [{ type: 'text', text: adoptionText(ctx.experts, expert) }],
      source: { ...ADOPTION_SOURCE, name: active },
    })
    return {
      kind: 'enter',
      messages: existing === undefined
        ? [...messages, adoption]
        : messages.map(candidate => candidate === existing.message ? adoption : candidate),
    }
  })

  // Team tool: WorkBuddy-style three stages. A team leader first decomposes
  // the task into per-member assignments (structured output), the members run
  // their assignments in parallel through the configured `ctx.subagents`
  // provider with the expert persona and full skill body, and the leader then
  // integrates the member reports into one deliverable with a disagreement
  // summary. `team` summons every promoted expert under that division label;
  // `experts` names members explicitly; either is enough.
  const teamTool = defineTool({
    name: teamToolName,
    description: 'Assemble a team of experts (skills wrapped as personas) and run a task through it the WorkBuddy way: a team leader decomposes the task into per-member assignments, the members run their assignments in parallel, and the leader integrates the member reports into one deliverable with a disagreement summary. Pass `team` (a 专家团 label) to summon that team\'s members, or `experts` to name members explicitly. A team runs at most 8 members, 4 at a time; a member that fails is reported per-member and never fails the team.',
    parameters: {
      task: { type: 'string', required: true, description: 'The overall task the team works on.' },
      team: { type: 'string', description: 'A team (division) label whose promoted members are assembled; optional when `experts` is given.' },
      experts: { type: 'array', items: { type: 'string' }, description: 'Expert names to assemble; each must be in the session skill catalog; optional when `team` is given.' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          plan: {
            type: 'object',
            additionalProperties: false,
            properties: {
              assignments: {
                type: 'array',
                items: {
                  type: 'object',
                  additionalProperties: false,
                  properties: {
                    expert: { type: 'string' },
                    task: { type: 'string' },
                  },
                },
              },
            },
          },
          team: { type: 'array', items: TEAM_ITEM_SCHEMA },
          deliverable: {
            type: 'object',
            additionalProperties: false,
            properties: {
              status: { type: 'string', enum: ['completed', 'failed'] },
              output: { type: 'string' },
              disagreements: { type: 'array', items: { type: 'string' } },
              error: { type: 'string' },
            },
          },
        },
      },
      render: (_args, value) => {
        const lines: string[] = []
        lines.push('# Team plan')
        for (const assignment of value.plan?.assignments ?? []) {
          lines.push(`- ${assignment.expert}: ${assignment.task}`)
        }
        lines.push('')
        for (const member of value.team ?? []) {
          lines.push(member.status === 'completed'
            ? `## ${member.name}\n${member.output ?? ''}`
            : `## ${member.name} (failed)\n${member.error ?? ''}`)
          lines.push('')
        }
        if (value.deliverable !== undefined) {
          if (value.deliverable.status === 'completed') {
            lines.push('# Deliverable')
            lines.push(value.deliverable.output ?? '')
            const disagreements = value.deliverable.disagreements ?? []
            if (disagreements.length > 0) {
              lines.push('')
              lines.push('# Disagreements')
              for (const item of disagreements) lines.push(`- ${item}`)
            }
          } else {
            lines.push(`# Deliverable (failed)\n${value.deliverable.error ?? ''}`)
          }
        }
        return [{ type: 'text', text: lines.join('\n').trimEnd() }]
      },
    },
    presentCall(args) {
      const members = args.team !== undefined && args.team !== ''
        ? `team ${args.team}`
        : (args.experts ?? []).join(', ')
      return {
        card: 'generic',
        title: `Assemble expert team: ${members}`,
        kind: 'other',
        rawInput: members,
      }
    },
    async execute(args, exec) {
      const agent = exec.agent
      if (agent === undefined) {
        throw new Error(`${teamToolName} requires a calling agent (exec.agent was undefined)`)
      }
      const maxBytes = config.maxMemberReportBytes ?? DEFAULT_MAX_MEMBER_REPORT_BYTES
      const subagents = ctx.get('subagents')
      if (subagents === undefined) {
        throw new Error('expert team unavailable: load @deepseek-ai/dsh-subagent')
      }
      const provider = subagents.getProvider(config.provider)
      if (provider === undefined) {
        throw new Error(`expert team unavailable: subagent provider ${JSON.stringify(config.provider)} is not registered`)
      }
      if (!provider.capabilities.persona || !provider.capabilities.outputSchema) {
        // The leader and every member need the persona capability, and the
        // leader's decompose/integrate stages need structured output; fail the
        // whole call with the seam's own typed error rather than degrading.
        throw new SubagentError(
          `subagent provider "${provider.name}" does not support the "persona" and "outputSchema" capabilities`,
          'UNSUPPORTED_CAPABILITY',
        )
      }
      const lookup = { cwd: agent.session.header.cwd, signal: exec.signal, scope: agent }
      const roster = await ctx.experts.list(lookup)
      const byName = new Map(roster.map(entry => [entry.name, entry]))

      // Resolve the requested member set: the team's members plus explicit
      // experts, deduplicated.
      const requested = new Set<string>()
      if (args.team !== undefined && args.team !== '') {
        const members = roster.filter(entry => entry.division === args.team)
        if (members.length === 0) {
          const teams = [...new Set(roster
            .map(entry => entry.division)
            .filter((division): division is string => division !== undefined))]
          throw new Error(`${teamToolName}: unknown team ${JSON.stringify(args.team)}; teams available: ${teams.join(', ') || 'none'}`)
        }
        for (const member of members) requested.add(member.name)
      }
      const explicit: string[] = []
      if (args.experts !== undefined) {
        for (const name of args.experts) {
          if (typeof name === 'string' && name !== '') explicit.push(name)
        }
      }
      if (requested.size === 0 && explicit.length === 0) {
        throw new Error(`${teamToolName} requires a team or at least one expert`)
      }
      const unknown = explicit.filter(name => !byName.has(name))
      if (unknown.length > 0) {
        throw new Error(`unknown expert(s) ${JSON.stringify(unknown)}; available: ${roster.map(entry => entry.name).join(', ')}`)
      }
      for (const name of explicit) requested.add(name)
      if (requested.size > MAX_TEAM_SIZE) {
        throw new Error(`${teamToolName} accepts at most ${MAX_TEAM_SIZE} experts; got ${requested.size}`)
      }
      // No recursive teams: children may not summon another team when the
      // parent session sees the tool at all.
      /* v8 ignore next -- a running team tool is visible to the calling scope; the executor denies a hidden tool before dispatch. */
      const denyTeam = ctx.tools.get(teamToolName, agent) === undefined
        ? undefined
        : { deny: [teamToolName] }
      const leaderMembers = [...requested].map(name => ({
        name,
        description: byName.get(name)?.description ?? name,
      }))
      const leaderPersona = frameTeamLeader({
        ...(args.team === undefined || args.team === '' ? {} : { team: args.team }),
        members: leaderMembers,
      })

      // One leader run: start the child with the leader persona and a
      // structured-output schema, then settle and dispose before returning.
      // A non-`completed` stop reason or a missing structured result is a
      // leader failure reported to the caller, never a thrown tool error.
      const runLeader = async (options: {
        label: string
        persona: string
        prompt: { type: 'text'; text: string }[]
        outputSchema: ObjectJsonSchema
        toolFilter?: ToolRestriction
      }): Promise<{ failed: boolean; error?: string; structured?: unknown }> => {
        try {
          const run = await subagents.start(config.provider, {
            label: options.label,
            persona: options.persona,
            prompt: options.prompt,
            outputSchema: options.outputSchema,
            ...(options.toolFilter === undefined ? {} : { toolFilter: options.toolFilter }),
            parent: agent,
            signal: exec.signal,
          })
          // Settle the result BEFORE disposing, mirroring the member path.
          const [execution] = await Promise.allSettled([run.result])
          const [disposal] = await Promise.allSettled([Promise.resolve().then(() => run.dispose())])
          if (execution.status === 'rejected') {
            return { failed: true, error: String(execution.reason) }
          }
          const error = stopReasonError(execution.value)
          if (error !== undefined) {
            return { failed: true, error: truncateReport(withPartialText(error, execution.value.output), maxBytes) }
          }
          if (disposal.status === 'rejected') {
            return { failed: true, error: `run disposal failed: ${String(disposal.reason)}` }
          }
          if (execution.value.structured === undefined) {
            return { failed: true, error: 'leader produced no structured result' }
          }
          return { failed: false, structured: execution.value.structured }
        } catch (error: unknown) {
          return { failed: true, error: String(error) }
        }
      }

      // Stage 1: the leader decomposes the task into per-member assignments.
      // The decompose is a pure structured completion — it reads the task and
      // the member descriptions and returns assignments — so the leader runs
      // with NO inherited tools. A full toolset would add cost, latency, and
      // unpredictability to a step that cannot act on anything.
      const planRun = await runLeader({
        label: 'team-leader',
        persona: leaderPersona,
        prompt: [{
          type: 'text',
          text: [
            'Task to decompose:',
            args.task,
            '',
            'Team members:',
            ...leaderMembers.map(member => `- ${member.name}: ${member.description}`),
            '',
            'Return your structured result: an object with an "assignments" array; each assignment has "expert" (the exact member name) and "task" (the sub-task you assign that member). Activate only the members you need.',
          ].join('\n'),
        }],
        outputSchema: LEADER_PLAN_SCHEMA,
        toolFilter: { allow: [] },
      })
      if (planRun.failed) {
        throw new Error(`team decomposition failed: ${planRun.error}`)
      }
      const assignments = leaderAssignments(planRun.structured, requested)
      if (assignments.length === 0) {
        throw new Error('team leader activated no members')
      }

      // Stage 2: start at most TEAM_BATCH_SIZE members at once and await each
      // batch before the next, so the start and settle order is deterministic.
      const runMember = async (assignment: TeamAssignment): Promise<TeamMemberResult> => {
        const { expert: name, task } = assignment
        const summary = byName.get(name)
        /* v8 ignore next -- the unknown-name check above rejected any name missing from the roster. */
        if (summary === undefined) {
          return { name, status: 'failed', error: 'expert left the roster' }
        }
        const expert = await ctx.experts.get(name, lookup)
        if (expert === undefined) {
          return { name, status: 'failed', error: 'expert body vanished from the catalog' }
        }
        try {
          const run = await subagents.start(config.provider, {
            label: name,
            persona: ctx.experts.frame(summary),
            prompt: [{
              type: 'text',
              text: [task, '', `You are the "${name}" expert. Your full instructions follow:`, expert.content].join('\n'),
            }],
            // A running team tool is visible to the calling scope, so denyTeam is always set here.
            /* v8 ignore next -- same unreachable arm as the denyTeam guard above. */
            ...(denyTeam === undefined ? {} : { toolFilter: denyTeam }),
            parent: agent,
            signal: exec.signal,
          })
          // Settle the result BEFORE disposing: an in-process child's dispose
          // cancels its running machine, so disposing concurrently would abort
          // the child's turn before its result settles (the tool-subagent
          // foreground settle pattern).
          const [execution] = await Promise.allSettled([run.result])
          const [disposal] = await Promise.allSettled([Promise.resolve().then(() => run.dispose())])
          if (execution.status === 'rejected') {
            return { name, status: 'failed', error: String(execution.reason) }
          }
          const error = stopReasonError(execution.value)
          if (error !== undefined) {
            // Partial output is not success, but the preserved partial answer
            // still reaches the parent model — bounded like a completed report.
            return { name, status: 'failed', error: truncateReport(withPartialText(error, execution.value.output), maxBytes) }
          }
          if (disposal.status === 'rejected') {
            return { name, status: 'failed', error: `run disposal failed: ${String(disposal.reason)}` }
          }
          return { name, status: 'completed', output: truncateReport(outputText(execution.value.output), maxBytes) }
        } catch (error: unknown) {
          return { name, status: 'failed', error: String(error) }
        }
      }
      const team: TeamMemberResult[] = []
      for (const batch of chunk(assignments, TEAM_BATCH_SIZE)) {
        team.push(...await Promise.all(batch.map(runMember)))
      }

      // Stage 3: the leader integrates the member reports into one deliverable
      // with a disagreement summary. A failed integration is reported, never
      // fatal: the member reports still reach the parent model.
      const reports = team.map(member => member.status === 'completed'
        ? `## ${member.name}\n${member.output ?? ''}`
        : `## ${member.name} (failed)\n${member.error ?? ''}`).join('\n\n')
      const integrateRun = await runLeader({
        label: 'team-leader',
        persona: leaderPersona,
        prompt: [{
          type: 'text',
          text: [
            'Original task:',
            args.task,
            '',
            'Member reports:',
            reports,
            '',
            'Return your structured result: "deliverable" (the integrated answer to the original task) and "disagreements" (a list of points where members disagreed).',
          ].join('\n'),
        }],
        outputSchema: LEADER_DELIVERABLE_SCHEMA,
        // Same posture as the decompose stage: the integrate is a pure
        // structured completion over the member reports.
        toolFilter: { allow: [] },
      })
      const integrated = leaderDeliverable(integrateRun.structured)
      const deliverable = integrateRun.failed
        ? { status: 'failed' as const, error: integrateRun.error ?? 'team leader failed' }
        : integrated === undefined
          ? { status: 'failed' as const, error: 'team leader returned a malformed deliverable' }
          : { status: 'completed' as const, output: integrated.deliverable, disagreements: integrated.disagreements }

      return { plan: { assignments }, team, deliverable }
    },
  })

  // Provider lifecycle: register with the tool registry while the configured
  // provider is present, mirroring tool-subagent's provider-added/removed
  // registration so sibling load order and HMR replacement cannot leave the
  // tool registered against a provider that no longer resolves.
  let disposeTeamTool: (() => void) | undefined
  const mountTeamTool = (): void => {
    disposeTeamTool = ctx.tools.register(teamTool)
  }
  ctx.on('subagent/provider-added', (provider) => {
    if (provider.name === config.provider && disposeTeamTool === undefined) mountTeamTool()
  })
  ctx.on('subagent/provider-removed', (name) => {
    if (name !== config.provider || disposeTeamTool === undefined) return
    disposeTeamTool()
    disposeTeamTool = undefined
  })
  // Register listeners before checking presence so no synchronous change is missed.
  const subagents = ctx.get('subagents')
  const present = subagents?.getProvider(config.provider)
  if (present !== undefined) {
    mountTeamTool()
  } else {
    // A backend fiber may activate later; a misspelled provider remains visible in this log.
    ctx.logger.info(`subagent provider "${config.provider}" not registered yet; the "${teamToolName}" tool will register when it appears`)
  }
}
