/**
 * The `expert` tool appends the same `expert/selected` event the web picker
 * writes, and the pre-step listener derives the model-visible adoption message
 * from that log. These tests drive both through a real skill registry and
 * experts service, so the roster, invocation filter, and framing are the
 * product's own.
 */

import { describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { createUserMessage, CallId } from '@deepseek-ai/dsh-llm'
import {
  Session,
  SessionId,
  type SessionEvent,
  type UserMessage,
} from '@deepseek-ai/dsh-session'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime, { type ToolExecutionToken, type ToolRunContext } from '@deepseek-ai/dsh-tools'
import AgentRegistry, { agentEvents, Inbox, type Agent, type PreStepDecision } from '@deepseek-ai/dsh-agent'
import SkillRegistry, { type SkillRegistration } from '@deepseek-ai/dsh-skill'
import Experts, { EXPERT_SETTINGS_NAMESPACE, resolveActiveExpert, resolveActiveTeam } from '@deepseek-ai/dsh-expert'
import { SettingsProvider, SettingsConflictError, type SettingsNamespace } from '@deepseek-ai/dsh-settings'
import SubagentRuntime, {
  type SubagentCapabilities,
  type SubagentProvider,
  type SubagentResult,
  type SubagentRun,
  type SubagentStartRequest,
  type SubagentStopReason,
} from '@deepseek-ai/dsh-subagent'
import * as toolExpert from '@deepseek-ai/dsh-tool-expert'

/** In-memory settings provider: the fixture's promoted roster lives here. */
class MemorySettings extends SettingsProvider {
  doc: Record<string, unknown>

  constructor(ctx: ConstructorParameters<typeof SettingsProvider>[0]) {
    super(ctx)
    this.doc = {}
  }

  get writable(): boolean {
    return true
  }

  protected load(): Promise<Record<string, unknown>> {
    return Promise.resolve(structuredClone(this.doc))
  }

  protected persist(ns: SettingsNamespace, section: Record<string, unknown>): Promise<void> {
    this.doc[ns] = structuredClone(section)
    return Promise.resolve()
  }
}

const testToolSignal = new AbortController().signal

/** The team tool's settled value, narrowed for direct member assertions. */
interface TeamToolValue {
  team?: readonly { status: 'completed' | 'failed'; output?: string; error?: string }[]
}

/** Provider config for one scripted team child boundary. */
interface TeamProviderConfig {
  /** Advertised `persona` capability; defaults to true. */
  persona?: boolean
  /** Advertised `outputSchema` capability; defaults to true. */
  outputSchema?: boolean
  /** Structured leader decompose plan; default assigns the task to every member the prompt lists. */
  leaderPlan?: unknown
  /** Structured leader integrate result; default canned deliverable. */
  leaderDeliverable?: unknown
  /** Reject every leader start (decompose or integrate) with this message. */
  failLeaderStart?: string
  /** Reject only the integrate leader start with this message. */
  failIntegrateStart?: string
  /** Leader runs settle with a non-completed stop reason instead of structured output. */
  leaderMissingStructured?: boolean
  /** Per-call member terminal results in member start order; omitted calls reply `team reply`. */
  results?: SubagentResult[]
  /** Reject every start (leader included) with this message. */
  failStart?: string
  /** Reject member starts only; leader starts still succeed. */
  failMemberStart?: string
  /** Reject the resolved result of every run (leader included) with this message. */
  resultRejects?: string
  /** Reject member results only; leader results still succeed. */
  memberResultRejects?: string
  /** Reject every run disposal (leader included). */
  disposeRejects?: boolean
  /** Reject member disposals only. */
  memberDisposeRejects?: boolean
  /** Hold every start on this gate so tests can observe concurrent in-flight starts. */
  gate?: StartGate
}

/** A test-controlled gate: each `hold` waits until the next `release`. */
class StartGate {
  private waiters: Array<() => void> = []

  hold(): Promise<void> {
    return new Promise((resolve) => {
      this.waiters.push(resolve)
    })
  }

  release(): void {
    const waiters = this.waiters
    this.waiters = []
    for (const resolve of waiters) resolve()
  }
}

/**
 * Scripted provider whose start/result/disposal follow the config. Leader runs
 * (label `team-leader`) answer with the configured structured plan or
 * deliverable, derived from the decompose prompt's member list when absent;
 * member runs answer from `results` in member start order.
 */
class ScriptedTeamProvider implements SubagentProvider {
  readonly inheritsParentContext = false
  readonly capabilities: SubagentCapabilities
  readonly requests: SubagentStartRequest[] = []
  /** Starts currently pending on the gate (or failed); peaks in `maxInFlight`. */
  inFlight = 0
  /** Highest concurrent `start()` count observed. */
  maxInFlight = 0

  constructor(
    readonly name: string,
    private readonly config: TeamProviderConfig = {},
  ) {
    this.capabilities = {
      outputSchema: config.outputSchema ?? true,
      depthLimit: false,
      toolFilter: true,
      persona: config.persona ?? true,
    }
  }

  /** The decompose prompt's task text, between its header and the member list. */
  private decomposeTask(prompt: readonly { type: string; text?: string }[]): string {
    const text = prompt.map(block => block.type === 'text' ? block.text ?? '' : '').join('\n')
    const match = /Task to decompose:\n([\s\S]*?)\n\nTeam members:/.exec(text)
    return match?.[1]?.trim() ?? ''
  }

  /** The member names the decompose prompt lists, in order. */
  private decomposeMembers(prompt: readonly { type: string; text?: string }[]): string[] {
    const text = prompt.map(block => block.type === 'text' ? block.text ?? '' : '').join('\n')
    const names: string[] = []
    for (const line of text.split('\n')) {
      const match = /^- ([^:]+): /.exec(line)
      if (match?.[1] !== undefined) names.push(match[1].trim())
    }
    return names
  }

  /** Leader start index among leader runs: 0 is the decompose, 1 the integrate. */
  private leaderIndex(): number {
    return this.requests.filter(request => request.label === 'team-leader').length - 1
  }

  /** The member start index of a non-leader request. */
  private memberIndex(): number {
    return this.requests.filter(request => request.label !== 'team-leader').length - 1
  }

  async start(request: SubagentStartRequest): Promise<SubagentRun> {
    this.requests.push(request)
    this.inFlight += 1
    this.maxInFlight = Math.max(this.maxInFlight, this.inFlight)
    try {
      const isLeader = request.label === 'team-leader'
      if (this.config.failStart !== undefined) throw new Error(this.config.failStart)
      if (!isLeader && this.config.failMemberStart !== undefined) throw new Error(this.config.failMemberStart)
      if (isLeader && this.config.failLeaderStart !== undefined) throw new Error(this.config.failLeaderStart)
      if (isLeader && this.leaderIndex() === 1 && this.config.failIntegrateStart !== undefined) {
        throw new Error(this.config.failIntegrateStart)
      }
      if (this.config.gate !== undefined) await this.config.gate.hold()
      const reply = isLeader
        ? this.leaderReply(request)
        : (this.config.results?.[this.memberIndex()]
          ?? { output: [{ type: 'text', text: 'team reply' }], stopReason: 'completed' as const })
      const resultRejects = isLeader
        ? this.config.resultRejects
        : (this.config.resultRejects ?? this.config.memberResultRejects)
      const disposeRejects = isLeader
        ? this.config.disposeRejects
        : (this.config.disposeRejects ?? this.config.memberDisposeRejects)
      return {
        id: SessionId(`team-child:${this.name}:${this.requests.length - 1}`),
        localAgent: undefined,
        result: resultRejects === undefined
          ? Promise.resolve(reply)
          : Promise.reject(new Error(resultRejects)),
        dispose: () => disposeRejects === true
          ? Promise.reject(new Error('scripted disposal failed'))
          : Promise.resolve(),
      }
    } finally {
      this.inFlight -= 1
    }
  }

  private leaderReply(request: SubagentStartRequest): SubagentResult {
    if (this.leaderIndex() === 0) {
      const plan = this.config.leaderPlan
        ?? {
          assignments: this.decomposeMembers(request.prompt).map(name => ({
            expert: name,
            task: this.decomposeTask(request.prompt),
          })),
        }
      if (this.config.leaderMissingStructured) {
        return { output: [{ type: 'text', text: 'no structured plan' }], stopReason: 'completed' }
      }
      return { output: [{ type: 'text', text: 'leader plan' }], stopReason: 'completed', structured: plan }
    }
    const deliverable = this.config.leaderDeliverable
      ?? { deliverable: 'integrated team answer', disagreements: [] }
    if (this.config.leaderMissingStructured) {
      return { output: [{ type: 'text', text: 'no structured deliverable' }], stopReason: 'completed' }
    }
    return { output: [{ type: 'text', text: 'leader deliverable' }], stopReason: 'completed', structured: deliverable }
  }
}

async function setup(mount: boolean = true): Promise<Context> {
  const ctx = new Context()
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(SkillRegistry)
  await ctx.plugin(MemorySettings)
  await ctx.plugin(Experts)
  await ctx.plugin(SubagentRuntime)
  if (mount) await ctx.plugin(toolExpert, { provider: 'probe' })
  return ctx
}

/**
 * Register one skill and immediately promote it: the fixture treats every
 * registered skill as one of the user's converted experts, which is what the
 * summon/adoption/team tests assume. Roster curation itself (that a skill is
 * an expert only after promotion) is covered by the expert service spec.
 * @param ctx - the fixture context.
 * @param registration - the skill registration.
 * @returns the registration disposer.
 */
async function registerExpert(ctx: Context, registration: SkillRegistration): Promise<() => void> {
  const dispose = ctx.skills.register(registration)
  const current = (ctx.settings.get(EXPERT_SETTINGS_NAMESPACE) ?? { enabled: [] }) as { enabled?: unknown }
  const enabled = Array.isArray(current.enabled)
    ? current.enabled.filter((name): name is string => typeof name === 'string')
    : []
  if (!enabled.includes(registration.name)) enabled.push(registration.name)
  await ctx.settings.update(EXPERT_SETTINGS_NAMESPACE, { enabled, aliases: {}, teams: {} })
  return dispose
}

function sessionAgent(session: Session, id = 'tool-expert-agent'): Agent {
  return {
    id: SessionId(id),
    options: {},
    session,
    inbox: new Inbox(session, { inserted: () => {}, discarded: () => {}, claimed: () => {} }),
    status: 'running',
    ctx: new Context(),
    send: () => {},
    followup: () => {},
    steer: () => {},
    inject: () => { throw new Error('step-boundary adoption must not use agent.inject()') },
    cancel() {},
    runMaintenance: task => task(new AbortController().signal),
    whenIdle: () => Promise.resolve(),
  }
}

function selections(session: Session): Extract<SessionEvent, { type: 'expert/selected' }>[] {
  return session.events.filter((event): event is Extract<SessionEvent, { type: 'expert/selected' }> =>
    event.type === 'expert/selected')
}

/** Run the pre-step waterfall with a terminal `enter` decision over `messages`. */
async function proposeStep(
  ctx: Context,
  agent: Agent,
  messages: UserMessage[],
): Promise<PreStepDecision> {
  const signal = new AbortController().signal
  return await agentEvents(ctx, agent).waterfall(
    'agent/pre-step',
    { messages, turn: 1, step: 1, signal },
    () => Promise.resolve({ kind: 'enter' as const, messages }),
  )
}

function adoptionMessages(messages: readonly UserMessage[]): UserMessage[] {
  return messages.filter(message => message.source.kind === 'expert-adoption')
}

function teamSummonMessages(messages: readonly UserMessage[]): UserMessage[] {
  return messages.filter(message => message.source.kind === 'expert-team-summon')
}

/** The joined text of a tool-result or adoption content block list. */
function contentText(content: readonly { type: string; text?: string }[]): string {
  return content.map(block => block.type === 'text' ? block.text ?? '' : '').join('\n')
}

describe('dsh-tool-expert summon tool', () => {
  it('registers the expert tool schema, unregisters it on dispose, and renders calls', async () => {
    const ctx = await setup(false)
    await registerExpert(ctx, {
      name: 'security-review',
      description: 'review security',
      source: 'runtime',
      content: 'body',
    })
    const fiber = await ctx.plugin(toolExpert, { provider: 'probe' })
    expect(ctx.tools.schemas().map(tool => tool.name)).toEqual(['expert', 'manage_experts'])
    expect(ctx.tools.get('expert')?.presentCall?.({ action: 'summon', name: 'security-review' })).toEqual({
      card: 'generic',
      title: 'Summon expert security-review',
      kind: 'other',
      rawInput: 'security-review',
    })
    expect(ctx.tools.get('expert')?.presentCall?.({ action: 'dismiss' })).toEqual({
      card: 'generic',
      title: 'Dismiss expert',
      kind: 'other',
      rawInput: 'dismiss',
    })
    expect(ctx.tools.get('expert')?.presentCall?.({ action: 'summon' })).toEqual({
      card: 'generic',
      title: 'Summon expert ',
      kind: 'other',
      rawInput: '',
    })

    await fiber.dispose()
    expect(ctx.tools.schemas()).toEqual([])
    const session = Session.create(SessionId('disposed-listener'))
    const agent = sessionAgent(session)
    session.append('expert/selected', { expert: 'security-review' })
    const decision = await proposeStep(ctx, agent, [])
    expect(decision).toEqual({ kind: 'enter', messages: [] })

    toolExpert.apply(ctx, { provider: 'probe' })
    expect(ctx.tools.schemas().map(tool => tool.name)).toEqual(['expert', 'manage_experts'])
  })

  it('accepts a configurable summon tool name', async () => {
    const ctx = new Context()
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(AgentRegistry)
    await ctx.plugin(SkillRegistry)
    await ctx.plugin(MemorySettings)
    await ctx.plugin(Experts)
    await ctx.plugin(toolExpert, { summonToolName: 'expert_summon', provider: 'probe' })
    expect(ctx.tools.schemas().map(tool => tool.name)).toEqual(['expert_summon', 'manage_experts'])
  })

  it('summon appends the selection and returns the expert', async () => {
    const ctx = await setup()
    await registerExpert(ctx, {
      name: 'security-review',
      description: 'review security',
      source: 'runtime',
      content: 'full body',
    })
    const session = Session.create(SessionId('summon'))
    const agent = sessionAgent(session)
    const result = await ctx.tools.execute({
      signal: testToolSignal,
      callId: CallId('summon'),
      name: 'expert',
      arguments: { action: 'summon', name: 'security-review' },
      agent,
    })
    expect(result.isError).toBe(false)
    if (result.isError) throw new Error('expected summon success')
    expect(result.value).toEqual({
      action: 'summon',
      name: 'security-review',
      expert: { name: 'security-review', description: 'review security' },
    })
    expect(contentText(result.content)).toContain('Summoned expert "security-review"')
    expect(selections(session)).toHaveLength(1)
    expect(selections(session)[0]?.data).toEqual({ expert: 'security-review' })
  })

  it('clears an active team when summoning an expert', async () => {
    const ctx = await setup()
    await registerExpert(ctx, {
      name: 'security-review',
      description: 'review security',
      source: 'runtime',
      content: 'full body',
    })
    const session = Session.create(SessionId('summon-exclusive'))
    const agent = sessionAgent(session)
    session.append('expert/team-selected', { team: '逆向安全团' })
    const result = await ctx.tools.execute({
      signal: testToolSignal,
      callId: CallId('summon-exclusive'),
      name: 'expert',
      arguments: { action: 'summon', name: 'security-review' },
      agent,
    })
    expect(result.isError).toBe(false)
    if (result.isError) throw new Error('expected summon success')
    // The adoption wins and the summon is cleared at the same commit: the log
    // records the clearing before the selection, so the two never both read
    // active from the newest events.
    const teamEvents = session.events.filter(
      (event): event is Extract<SessionEvent, { type: 'expert/team-selected' }> =>
        event.type === 'expert/team-selected')
    expect(teamEvents.map(event => event.data)).toEqual([{ team: '逆向安全团' }, { team: null }])
    expect(resolveActiveExpert(session.events)).toBe('security-review')
    expect(resolveActiveTeam(session.events)).toBeNull()
  })

  it('rejects an unknown or non-invocable name with the available roster', async () => {
    const ctx = await setup()
    await registerExpert(ctx, {
      name: 'security-review',
      description: 'review security',
      source: 'runtime',
      content: 'body',
    })
    const agent = sessionAgent(Session.create(SessionId('unknown-name')))
    const result = await ctx.tools.execute({
      signal: testToolSignal,
      callId: CallId('unknown-name'),
      name: 'expert',
      arguments: { action: 'summon', name: 'nope' },
      agent,
    })
    expect(result.isError).toBe(true)
    expect(contentText(result.content)).toContain('unknown expert "nope"')
    expect(contentText(result.content)).toContain('security-review')
  })

  it('rejects a summon without a name with the available roster', async () => {
    const ctx = await setup()
    await registerExpert(ctx, {
      name: 'security-review',
      description: 'review security',
      source: 'runtime',
      content: 'body',
    })
    const agent = sessionAgent(Session.create(SessionId('missing-name')))
    const result = await ctx.tools.execute({
      signal: testToolSignal,
      callId: CallId('missing-name'),
      name: 'expert',
      arguments: { action: 'summon' },
      agent,
    })
    expect(result.isError).toBe(true)
    expect(contentText(result.content)).toContain('unknown expert')
    expect(contentText(result.content)).toContain('security-review')
  })

  it('dismiss appends a dismissal and reports it', async () => {
    const ctx = await setup()
    const session = Session.create(SessionId('dismiss'))
    const agent = sessionAgent(session)
    session.append('expert/selected', { expert: 'security-review' })
    const result = await ctx.tools.execute({
      signal: testToolSignal,
      callId: CallId('dismiss'),
      name: 'expert',
      arguments: { action: 'dismiss' },
      agent,
    })
    expect(result.isError).toBe(false)
    if (result.isError) throw new Error('expected dismiss success')
    expect(result.value).toEqual({ action: 'dismiss' })
    expect(contentText(result.content)).toContain('Dismissed the current expert.')
    expect(selections(session)).toHaveLength(2)
    expect(selections(session)[1]?.data).toEqual({ expert: null })
  })

  it('dismiss with nothing active is a no-op that leaves the log untouched', async () => {
    const ctx = await setup()
    const session = Session.create(SessionId('dismiss-empty'))
    const agent = sessionAgent(session)
    const result = await ctx.tools.execute({
      signal: testToolSignal,
      callId: CallId('dismiss-empty'),
      name: 'expert',
      arguments: { action: 'dismiss' },
      agent,
    })
    expect(result.isError).toBe(false)
    if (result.isError) throw new Error('expected dismiss success')
    expect(selections(session)).toHaveLength(0)
  })

  it('rejects a call without a calling agent', async () => {
    const ctx = await setup()
    const result = await ctx.tools.execute({
      signal: testToolSignal,
      callId: CallId('no-agent'),
      name: 'expert',
      arguments: { action: 'summon', name: 'security-review' },
    })
    expect(result.isError).toBe(true)
    expect(contentText(result.content)).toContain('expert requires a calling agent')
  })
})

describe('dsh-tool-expert pre-step adoption injection', () => {
  it('injects one adoption message carrying the framing and the skill body', async () => {
    const ctx = await setup()
    await registerExpert(ctx, {
      name: 'security-review',
      description: 'review security',
      source: 'runtime',
      content: 'THE FULL BODY',
    })
    const session = Session.create(SessionId('adopt'))
    const agent = sessionAgent(session)
    session.append('expert/selected', { expert: 'security-review' })

    const decision = await proposeStep(ctx, agent, [])
    expect(decision.kind).toBe('enter')
    if (decision.kind === 'reject') throw new Error('expected adoption injection')
    const adoptions = adoptionMessages(decision.messages)
    expect(adoptions).toHaveLength(1)
    expect(adoptions[0]?.source).toEqual({ kind: 'expert-adoption', name: 'security-review' })
    const text = contentText(adoptions[0]?.content ?? [])
    expect(text).toContain('You are acting as the "security-review" expert.')
    expect(text).toContain('review security')
    expect(text).toContain('THE FULL BODY')
  })

  it('injects nothing while no selection is recorded', async () => {
    const ctx = await setup()
    await registerExpert(ctx, {
      name: 'security-review',
      description: 'review security',
      source: 'runtime',
      content: 'body',
    })
    const agent = sessionAgent(Session.create(SessionId('no-selection')))
    const decision = await proposeStep(ctx, agent, [])
    expect(decision).toEqual({ kind: 'enter', messages: [] })
  })

  it('replaces an existing adoption of a different expert in place', async () => {
    const ctx = await setup()
    await registerExpert(ctx, {
      name: 'first-expert',
      description: 'first',
      source: 'runtime',
      content: 'FIRST BODY',
    })
    await registerExpert(ctx, {
      name: 'second-expert',
      description: 'second',
      source: 'runtime',
      content: 'SECOND BODY',
    })
    const session = Session.create(SessionId('replace'))
    const agent = sessionAgent(session)
    session.append('expert/selected', { expert: 'second-expert' })
    const companion = createUserMessage({
      content: [{ type: 'text', text: 'keep me' }],
      source: { kind: 'user' },
    })
    const stale = createUserMessage({
      content: [{ type: 'text', text: 'stale adoption' }],
      source: { kind: 'expert-adoption', name: 'first-expert' },
    })

    const decision = await proposeStep(ctx, agent, [companion, stale])
    expect(decision.kind).toBe('enter')
    if (decision.kind === 'reject') throw new Error('expected adoption replacement')
    expect(decision.messages).toHaveLength(2)
    expect(decision.messages[0]).toBe(companion)
    const adoptions = adoptionMessages(decision.messages)
    expect(adoptions).toHaveLength(1)
    expect(adoptions[0]?.source).toEqual({ kind: 'expert-adoption', name: 'second-expert' })
    expect(adoptions[0]?.id).not.toBe(stale.id)
    expect(contentText(adoptions[0]?.content ?? [])).toContain('SECOND BODY')
  })

  it('removes a proposed adoption after a dismissal', async () => {
    const ctx = await setup()
    const session = Session.create(SessionId('dismissed-adoption'))
    const agent = sessionAgent(session)
    session.append('expert/selected', { expert: 'security-review' })
    session.append('expert/selected', { expert: null })
    const companion = createUserMessage({
      content: [{ type: 'text', text: 'keep me' }],
      source: { kind: 'user' },
    })
    const stale = createUserMessage({
      content: [{ type: 'text', text: 'stale adoption' }],
      source: { kind: 'expert-adoption', name: 'security-review' },
    })

    const decision = await proposeStep(ctx, agent, [companion, stale])
    expect(decision).toEqual({ kind: 'enter', messages: [companion] })
  })

  it('no-ops when the active expert already has an adoption in the step', async () => {
    const ctx = await setup()
    await registerExpert(ctx, {
      name: 'security-review',
      description: 'review security',
      source: 'runtime',
      content: 'body',
    })
    const session = Session.create(SessionId('current-adoption'))
    const agent = sessionAgent(session)
    session.append('expert/selected', { expert: 'security-review' })
    const current = createUserMessage({
      content: [{ type: 'text', text: 'current adoption' }],
      source: { kind: 'expert-adoption', name: 'security-review' },
    })

    const decision = await proposeStep(ctx, agent, [current])
    expect(decision).toEqual({ kind: 'enter', messages: [current] })
  })

  it('removes a proposed adoption when the active expert left the catalog', async () => {
    const ctx = await setup()
    const session = Session.create(SessionId('gone-expert'))
    const agent = sessionAgent(session)
    session.append('expert/selected', { expert: 'gone-expert' })
    const stale = createUserMessage({
      content: [{ type: 'text', text: 'stale adoption' }],
      source: { kind: 'expert-adoption', name: 'gone-expert' },
    })

    const decision = await proposeStep(ctx, agent, [stale])
    expect(decision).toEqual({ kind: 'enter', messages: [] })
  })

  it('injects nothing when the active expert left the catalog and none is proposed', async () => {
    const ctx = await setup()
    const session = Session.create(SessionId('gone-expert-clean'))
    const agent = sessionAgent(session)
    session.append('expert/selected', { expert: 'gone-expert' })

    const decision = await proposeStep(ctx, agent, [])
    expect(decision).toEqual({ kind: 'enter', messages: [] })
  })

  it('injects nothing after a dismissal when none is proposed', async () => {
    const ctx = await setup()
    const session = Session.create(SessionId('dismissed-clean'))
    const agent = sessionAgent(session)
    session.append('expert/selected', { expert: 'security-review' })
    session.append('expert/selected', { expert: null })

    const decision = await proposeStep(ctx, agent, [])
    expect(decision).toEqual({ kind: 'enter', messages: [] })
  })

  it('injects the adoption when the selection commit cleared the team stream', async () => {
    // The commit points write the clearing event before the selection, so a
    // real summon leaves the team stream dismissed while the expert stream is
    // active — the pre-step must still derive the adoption (regression for
    // the early return on the dismissed team).
    const ctx = await setup()
    await registerExpert(ctx, {
      name: 'security-review',
      description: 'review security',
      source: 'runtime',
      content: 'THE FULL BODY',
    })
    const session = Session.create(SessionId('commit-point-adoption'))
    const agent = sessionAgent(session)
    session.append('expert/team-selected', { team: '逆向安全团' })
    session.append('expert/team-selected', { team: null })
    session.append('expert/selected', { expert: 'security-review' })

    const decision = await proposeStep(ctx, agent, [])
    expect(decision.kind).toBe('enter')
    if (decision.kind === 'reject') throw new Error('expected adoption injection')
    expect(teamSummonMessages(decision.messages)).toHaveLength(0)
    const adoptions = adoptionMessages(decision.messages)
    expect(adoptions).toHaveLength(1)
    expect(adoptions[0]?.source).toEqual({ kind: 'expert-adoption', name: 'security-review' })
    expect(contentText(adoptions[0]?.content ?? [])).toContain('THE FULL BODY')
  })

  it('withdraws a proposed summon when the team stream is dismissed and no expert applies', async () => {
    const ctx = await setup()
    const session = Session.create(SessionId('dismissed-team-clean'))
    const agent = sessionAgent(session)
    session.append('expert/team-selected', { team: '逆向安全团' })
    session.append('expert/team-selected', { team: null })
    const companion = createUserMessage({
      content: [{ type: 'text', text: 'keep me' }],
      source: { kind: 'user' },
    })
    const stale = createUserMessage({
      content: [{ type: 'text', text: 'stale summon' }],
      source: { kind: 'expert-team-summon', team: '逆向安全团' },
    })

    const decision = await proposeStep(ctx, agent, [companion, stale])
    expect(decision).toEqual({ kind: 'enter', messages: [companion] })
  })

  it('replaces an adoption whose source carries no readable name', async () => {
    const ctx = await setup()
    await registerExpert(ctx, {
      name: 'security-review',
      description: 'review security',
      source: 'runtime',
      content: 'THE FULL BODY',
    })
    const session = Session.create(SessionId('unreadable-adoption'))
    const agent = sessionAgent(session)
    session.append('expert/selected', { expert: 'security-review' })
    const unreadable = createUserMessage({
      content: [{ type: 'text', text: 'unreadable adoption' }],
      source: { kind: 'expert-adoption' } as never,
    })

    const decision = await proposeStep(ctx, agent, [unreadable])
    expect(decision.kind).toBe('enter')
    if (decision.kind === 'reject') throw new Error('expected adoption replacement')
    expect(decision.messages).toHaveLength(1)
    expect(decision.messages[0]?.source).toEqual({ kind: 'expert-adoption', name: 'security-review' })
    expect(contentText(decision.messages[0]?.content ?? [])).toContain('THE FULL BODY')
  })

  it('preserves a rejected step', async () => {
    const ctx = await setup()
    await registerExpert(ctx, {
      name: 'security-review',
      description: 'review security',
      source: 'runtime',
      content: 'body',
    })
    const session = Session.create(SessionId('rejected'))
    const agent = sessionAgent(session)
    session.append('expert/selected', { expert: 'security-review' })
    const signal = new AbortController().signal
    const decision = await agentEvents(ctx, agent).waterfall(
      'agent/pre-step',
      { messages: [], turn: 1, step: 1, signal },
      () => Promise.resolve({ kind: 'reject' as const }),
    )
    expect(decision).toEqual({ kind: 'reject' })
  })

  it('forwards the step abort signal to the expert lookup', async () => {
    const ctx = await setup()
    await registerExpert(ctx, {
      name: 'probe',
      description: 'probe',
      source: 'runtime',
      content: 'probe body',
    })
    let seenSignal: AbortSignal | undefined
    ctx.skills.registerProvider(() => ({
      name: 'signal-probe',
      async list(options) {
        seenSignal = options.signal
        return []
      },
      async get() {
        return undefined
      },
    }))
    const session = Session.create(SessionId('signal-forward'))
    const agent = sessionAgent(session)
    session.append('expert/selected', { expert: 'probe' })
    const controller = new AbortController()

    const decision = await agentEvents(ctx, agent).waterfall(
      'agent/pre-step',
      { messages: [], turn: 1, step: 1, signal: controller.signal },
      () => Promise.resolve({ kind: 'enter' as const, messages: [] }),
    )

    expect(seenSignal).toBe(controller.signal)
    expect(decision.kind).toBe('enter')
  })
})

/** Execute the team tool through the registry with the given expert names. */
async function executeTeam(
  ctx: Context,
  agent: Agent,
  callId: string,
  task: string,
  experts: string[],
) {
  return await ctx.tools.execute({
    signal: testToolSignal,
    callId: CallId(callId),
    name: 'expert_team',
    arguments: { task, experts },
    agent,
  })
}

/** Execute the team tool through the registry with a team label. */
async function executeTeamByName(
  ctx: Context,
  agent: Agent,
  callId: string,
  task: string,
  team: string,
) {
  return await ctx.tools.execute({
    signal: testToolSignal,
    callId: CallId(callId),
    name: 'expert_team',
    arguments: { task, team },
    agent,
  })
}

/** Minimal registry-shaped run context for direct tool-body calls. */
function teamRunContext(agent: Agent, callId: string): ToolRunContext {
  return {
    callId: CallId(callId),
    rootCallId: CallId(callId),
    token: Symbol('team-test-token') as ToolExecutionToken,
    name: 'expert_team',
    arguments: {},
    agent,
    signal: testToolSignal,
    deferContext() {},
    concludeTurn() {},
  }
}

describe('dsh-tool-expert pre-step team-summon injection', () => {
  it('injects one team-summon message routing the task through expert_team', async () => {
    const ctx = await setup()
    await registerExpert(ctx, {
      name: 'security-review',
      description: 'review security',
      source: 'runtime',
      content: 'body',
    })
    await ctx.settings.update(EXPERT_SETTINGS_NAMESPACE, {
      enabled: ['security-review'],
      aliases: {},
      teams: { 'security-review': '逆向安全团' },
    })
    // The summon message is derivable only while the team tool is mounted and
    // the team still has members; mount the provider so both hold.
    ctx.subagents.registerProvider(new ScriptedTeamProvider('probe'))
    const session = Session.create(SessionId('team-summon'))
    const agent = sessionAgent(session)
    session.append('expert/team-selected', { team: '逆向安全团' })

    const decision = await proposeStep(ctx, agent, [])
    expect(decision.kind).toBe('enter')
    if (decision.kind === 'reject') throw new Error('expected team-summon injection')
    const summons = teamSummonMessages(decision.messages)
    expect(summons).toHaveLength(1)
    expect(summons[0]?.source).toEqual({ kind: 'expert-team-summon', team: '逆向安全团' })
    const text = contentText(summons[0]?.content ?? [])
    expect(text).toContain('The user summoned the expert team "逆向安全团"')
    expect(text).toContain('expert_team tool with team: "逆向安全团"')
  })

  it('injects nothing while no summon is recorded', async () => {
    const ctx = await setup()
    const agent = sessionAgent(Session.create(SessionId('no-summon')))
    const decision = await proposeStep(ctx, agent, [])
    expect(decision).toEqual({ kind: 'enter', messages: [] })
  })

  it('withdraws the summon when the team tool is not mounted', async () => {
    const ctx = await setup()
    await registerExpert(ctx, {
      name: 'security-review',
      description: 'review security',
      source: 'runtime',
      content: 'body',
    })
    await ctx.settings.update(EXPERT_SETTINGS_NAMESPACE, {
      enabled: ['security-review'],
      aliases: {},
      teams: { 'security-review': '逆向安全团' },
    })
    // No subagent provider is registered: the team tool never mounted, so the
    // summon message would direct the model at a tool it does not have.
    const session = Session.create(SessionId('tooless-summon'))
    const agent = sessionAgent(session)
    session.append('expert/team-selected', { team: '逆向安全团' })
    const companion = createUserMessage({
      content: [{ type: 'text', text: 'keep me' }],
      source: { kind: 'user' },
    })
    const stale = createUserMessage({
      content: [{ type: 'text', text: 'stale summon' }],
      source: { kind: 'expert-team-summon', team: '逆向安全团' },
    })

    const decision = await proposeStep(ctx, agent, [companion, stale])
    expect(decision).toEqual({ kind: 'enter', messages: [companion] })
  })

  it('withdraws the summon when the team has no remaining members', async () => {
    const ctx = await setup()
    // The team tool is mounted, but every member of the active team was
    // demoted: the roster no longer serves that division.
    ctx.subagents.registerProvider(new ScriptedTeamProvider('probe'))
    const session = Session.create(SessionId('emptied-team'))
    const agent = sessionAgent(session)
    session.append('expert/team-selected', { team: '逆向安全团' })
    const companion = createUserMessage({
      content: [{ type: 'text', text: 'keep me' }],
      source: { kind: 'user' },
    })
    const stale = createUserMessage({
      content: [{ type: 'text', text: 'stale summon' }],
      source: { kind: 'expert-team-summon', team: '逆向安全团' },
    })

    const decision = await proposeStep(ctx, agent, [companion, stale])
    expect(decision).toEqual({ kind: 'enter', messages: [companion] })
  })

  it('replaces a stale team-summon of a different team in place', async () => {
    const ctx = await setup()
    await registerExpert(ctx, {
      name: 'security-review',
      description: 'review security',
      source: 'runtime',
      content: 'body',
    })
    await ctx.settings.update(EXPERT_SETTINGS_NAMESPACE, {
      enabled: ['security-review'],
      aliases: {},
      teams: { 'security-review': '逆向安全团' },
    })
    ctx.subagents.registerProvider(new ScriptedTeamProvider('probe'))
    const session = Session.create(SessionId('replace-summon'))
    const agent = sessionAgent(session)
    session.append('expert/team-selected', { team: '逆向安全团' })
    const companion = createUserMessage({
      content: [{ type: 'text', text: 'keep me' }],
      source: { kind: 'user' },
    })
    const stale = createUserMessage({
      content: [{ type: 'text', text: 'stale summon' }],
      source: { kind: 'expert-team-summon', team: '合规团' },
    })

    const decision = await proposeStep(ctx, agent, [companion, stale])
    expect(decision.kind).toBe('enter')
    if (decision.kind === 'reject') throw new Error('expected team-summon replacement')
    expect(decision.messages).toHaveLength(2)
    expect(decision.messages[0]).toBe(companion)
    const summons = teamSummonMessages(decision.messages)
    expect(summons).toHaveLength(1)
    expect(summons[0]?.source).toEqual({ kind: 'expert-team-summon', team: '逆向安全团' })
    expect(summons[0]?.id).not.toBe(stale.id)
  })

  it('removes a proposed team-summon after a dismissal', async () => {
    const ctx = await setup()
    const session = Session.create(SessionId('dismissed-summon'))
    const agent = sessionAgent(session)
    session.append('expert/team-selected', { team: '逆向安全团' })
    session.append('expert/team-selected', { team: null })
    const companion = createUserMessage({
      content: [{ type: 'text', text: 'keep me' }],
      source: { kind: 'user' },
    })
    const stale = createUserMessage({
      content: [{ type: 'text', text: 'stale summon' }],
      source: { kind: 'expert-team-summon', team: '逆向安全团' },
    })

    const decision = await proposeStep(ctx, agent, [companion, stale])
    expect(decision).toEqual({ kind: 'enter', messages: [companion] })
  })

  it('no-ops when the active team already has a summon in the step', async () => {
    const ctx = await setup()
    await registerExpert(ctx, {
      name: 'security-review',
      description: 'review security',
      source: 'runtime',
      content: 'body',
    })
    await ctx.settings.update(EXPERT_SETTINGS_NAMESPACE, {
      enabled: ['security-review'],
      aliases: {},
      teams: { 'security-review': '逆向安全团' },
    })
    ctx.subagents.registerProvider(new ScriptedTeamProvider('probe'))
    const session = Session.create(SessionId('current-summon'))
    const agent = sessionAgent(session)
    session.append('expert/team-selected', { team: '逆向安全团' })
    const current = createUserMessage({
      content: [{ type: 'text', text: 'current summon' }],
      source: { kind: 'expert-team-summon', team: '逆向安全团' },
    })

    const decision = await proposeStep(ctx, agent, [current])
    expect(decision).toEqual({ kind: 'enter', messages: [current] })
  })

  it('preserves a rejected step', async () => {
    const ctx = await setup()
    const session = Session.create(SessionId('rejected-summon'))
    const agent = sessionAgent(session)
    session.append('expert/team-selected', { team: '逆向安全团' })
    const signal = new AbortController().signal
    const decision = await agentEvents(ctx, agent).waterfall(
      'agent/pre-step',
      { messages: [], turn: 1, step: 1, signal },
      () => Promise.resolve({ kind: 'reject' as const }),
    )
    expect(decision).toEqual({ kind: 'reject' })
  })
})

describe('dsh-tool-expert team tool', () => {
  it('registers the team tool while the configured provider is present and unregisters it when absent', async () => {
    const ctx = await setup()
    expect(ctx.tools.get('expert_team')).toBeUndefined()
    // A different-named provider never mounts the team tool.
    const disposeOther = ctx.subagents.registerProvider(new ScriptedTeamProvider('other'))
    expect(ctx.tools.get('expert_team')).toBeUndefined()
    disposeOther()
    expect(ctx.tools.get('expert_team')).toBeUndefined()
    // The configured provider mounts and unmounts the tool.
    const disposeProvider = ctx.subagents.registerProvider(new ScriptedTeamProvider('probe'))
    expect(ctx.tools.get('expert_team')).toBeDefined()
    disposeProvider()
    expect(ctx.tools.get('expert_team')).toBeUndefined()
  })

  it('registers the team tool when the configured provider is present at apply', async () => {
    const ctx = new Context()
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(AgentRegistry)
    await ctx.plugin(SkillRegistry)
    await ctx.plugin(MemorySettings)
    await ctx.plugin(Experts)
    await ctx.plugin(SubagentRuntime)
    ctx.subagents.registerProvider(new ScriptedTeamProvider('probe'))
    await ctx.plugin(toolExpert, { provider: 'probe' })
    expect(ctx.tools.get('expert_team')).toBeDefined()
  })

  it('rejects a team call when the provider lacks the persona capability', async () => {
    const ctx = await setup()
    await registerExpert(ctx, {
      name: 'security-review',
      description: 'review security',
      source: 'runtime',
      content: 'body',
    })
    const scripted = new ScriptedTeamProvider('probe', { persona: false })
    ctx.subagents.registerProvider(scripted)
    const agent = sessionAgent(Session.create(SessionId('team-no-persona')))
    const result = await executeTeam(ctx, agent, 'team-no-persona', 'audit', ['security-review'])
    expect(result.isError).toBe(true)
    expect(contentText(result.content)).toContain('does not support the "persona" and "outputSchema" capabilities')
    expect(scripted.requests).toHaveLength(0)
  })

  it('rejects a team call when the provider lacks the outputSchema capability', async () => {
    const ctx = await setup()
    await registerExpert(ctx, {
      name: 'security-review',
      description: 'review security',
      source: 'runtime',
      content: 'body',
    })
    const scripted = new ScriptedTeamProvider('probe', { outputSchema: false })
    ctx.subagents.registerProvider(scripted)
    const agent = sessionAgent(Session.create(SessionId('team-no-schema')))
    const result = await executeTeam(ctx, agent, 'team-no-schema', 'audit', ['security-review'])
    expect(result.isError).toBe(true)
    expect(contentText(result.content)).toContain('does not support the "persona" and "outputSchema" capabilities')
    expect(scripted.requests).toHaveLength(0)
  })

  it('runs the three stages: leader decompose, assigned members, leader integrate', async () => {
    const ctx = await setup()
    await registerExpert(ctx, {
      name: 'security-review',
      description: 'review security',
      source: 'runtime',
      content: 'FULL BODY',
    })
    await registerExpert(ctx, {
      name: 'first-principles',
      description: 'first principles',
      source: 'runtime',
      content: 'PRINCIPLES BODY',
    })
    const scripted = new ScriptedTeamProvider('probe')
    ctx.subagents.registerProvider(scripted)
    const agent = sessionAgent(Session.create(SessionId('team-ok')))
    const result = await executeTeam(ctx, agent, 'team-ok', 'audit the codebase', ['security-review', 'first-principles'])
    expect(result.isError).toBe(false)
    if (result.isError) throw new Error('expected team success')
    // Leader decompose + one member each + leader integrate = 4 requests.
    expect(scripted.requests).toHaveLength(4)
    const [leader, first, second, integrator] = scripted.requests
    // The leader persona frames the team leader with both members.
    expect(leader?.label).toBe('team-leader')
    expect(leader?.persona).toContain('You are the team leader (团长)')
    expect(leader?.persona).toContain('- security-review: review security')
    expect(leader?.persona).toContain('- first-principles: first principles')
    expect(leader?.prompt).toHaveLength(1)
    const leaderPrompt = leader?.prompt[0] as { type: 'text'; text: string } | undefined
    expect(leaderPrompt?.text).toContain('Task to decompose:\naudit the codebase')
    expect(leaderPrompt?.text).toContain('- security-review: review security')
    expect(leader?.outputSchema).toBeDefined()
    // The decompose is a pure structured completion: the leader runs with no
    // inherited tools, so the stage cannot wander into execution work.
    expect(leader?.toolFilter).toEqual({ allow: [] })
    // Each member runs under the framed persona with its assigned sub-task.
    expect(first?.label).toBe('security-review')
    expect(first?.persona).toContain('You are acting as the "security-review" expert.')
    expect(first?.persona).toContain('review security')
    const firstPrompt = first?.prompt[0] as { type: 'text'; text: string } | undefined
    expect(firstPrompt?.text).toBe(
      'audit the codebase\n\nYou are the "security-review" expert. Your full instructions follow:\nFULL BODY',
    )
    expect(first?.toolFilter).toEqual({ deny: ['expert_team'] })
    expect(first?.parent).toBe(agent)
    expect(first?.signal).toBe(testToolSignal)
    expect(second?.label).toBe('first-principles')
    // The integrate run carries the member reports and a deliverable schema.
    expect(integrator?.label).toBe('team-leader')
    const integratePrompt = integrator?.prompt[0] as { type: 'text'; text: string } | undefined
    expect(integratePrompt?.text).toContain('Original task:\naudit the codebase')
    expect(integratePrompt?.text).toContain('## security-review')
    expect(integratePrompt?.text).toContain('## first-principles')
    expect(integrator?.outputSchema).toBeDefined()
    // The integrate is likewise a pure structured completion over the reports.
    expect(integrator?.toolFilter).toEqual({ allow: [] })
    expect(result.value).toEqual({
      plan: {
        assignments: [
          { expert: 'security-review', task: 'audit the codebase' },
          { expert: 'first-principles', task: 'audit the codebase' },
        ],
      },
      team: [
        { name: 'security-review', status: 'completed', output: 'team reply' },
        { name: 'first-principles', status: 'completed', output: 'team reply' },
      ],
      deliverable: { status: 'completed', output: 'integrated team answer', disagreements: [] },
    })
    expect(contentText(result.content)).toContain('# Team plan')
    expect(contentText(result.content)).toContain('- security-review: audit the codebase')
    expect(contentText(result.content)).toContain('## security-review')
    expect(contentText(result.content)).toContain('team reply')
    expect(contentText(result.content)).toContain('# Deliverable')
    expect(contentText(result.content)).toContain('integrated team answer')
  })

  it('bounds a long member report to the configured byte budget', async () => {
    const ctx = await setup(false)
    await registerExpert(ctx, {
      name: 'security-review',
      description: 'review security',
      source: 'runtime',
      content: 'BODY',
    })
    const scripted = new ScriptedTeamProvider('probe', {
      results: [{ output: [{ type: 'text', text: 'y'.repeat(200) }], stopReason: 'completed' }],
    })
    ctx.subagents.registerProvider(scripted)
    await ctx.plugin(toolExpert, { provider: 'probe', maxMemberReportBytes: 64 })
    const agent = sessionAgent(Session.create(SessionId('team-bounded')))
    const result = await executeTeam(ctx, agent, 'team-bounded', 'audit', ['security-review'])
    expect(result.isError).toBe(false)
    if (result.isError) throw new Error('expected team success')
    const member = (result.value as TeamToolValue).team?.[0]
    expect(member?.status).toBe('completed')
    const output = member?.output ?? ''
    // The complete retained value (text plus marker) fits the budget.
    expect(Buffer.byteLength(output, 'utf8')).toBe(64)
    expect(output.endsWith('\n… [truncated]')).toBe(true)
    expect(output.startsWith('y'.repeat(48))).toBe(true)
    // The bounded report, not the raw text, reaches the integrate stage.
    const integrator = scripted.requests[2]
    const integratePrompt = integrator?.prompt[0] as { type: 'text'; text: string } | undefined
    expect(integratePrompt?.text).toContain('… [truncated]')
    expect(integratePrompt?.text).not.toContain('y'.repeat(100))
  })

  it('never splits a multi-byte character when truncating a report', async () => {
    const ctx = await setup(false)
    await registerExpert(ctx, {
      name: 'security-review',
      description: 'review security',
      source: 'runtime',
      content: 'BODY',
    })
    const scripted = new ScriptedTeamProvider('probe', {
      results: [{ output: [{ type: 'text', text: '安全'.repeat(100) }], stopReason: 'completed' }],
    })
    ctx.subagents.registerProvider(scripted)
    await ctx.plugin(toolExpert, { provider: 'probe', maxMemberReportBytes: 30 })
    const agent = sessionAgent(Session.create(SessionId('team-multibyte')))
    const result = await executeTeam(ctx, agent, 'team-multibyte', 'audit', ['security-review'])
    expect(result.isError).toBe(false)
    if (result.isError) throw new Error('expected team success')
    const output = (result.value as TeamToolValue).team?.[0]?.output ?? ''
    expect(Buffer.byteLength(output, 'utf8')).toBe(28)
    expect(output).toBe('安全安全\n… [truncated]')
    expect(output).not.toContain('\uFFFD')
  })

  it('bounds the partial text of a failed member too', async () => {
    const ctx = await setup(false)
    await registerExpert(ctx, {
      name: 'security-review',
      description: 'review security',
      source: 'runtime',
      content: 'BODY',
    })
    const scripted = new ScriptedTeamProvider('probe', {
      results: [{ output: [{ type: 'text', text: `PARTIAL ${'x'.repeat(200)}` }], stopReason: 'max-tokens' }],
    })
    ctx.subagents.registerProvider(scripted)
    await ctx.plugin(toolExpert, { provider: 'probe', maxMemberReportBytes: 48 })
    const agent = sessionAgent(Session.create(SessionId('team-partial-bounded')))
    const result = await executeTeam(ctx, agent, 'team-partial-bounded', 'audit', ['security-review'])
    expect(result.isError).toBe(false)
    if (result.isError) throw new Error('expected team success')
    const member = (result.value as TeamToolValue).team?.[0]
    expect(member?.status).toBe('failed')
    const error = member?.error ?? ''
    expect(Buffer.byteLength(error, 'utf8')).toBeLessThanOrEqual(48)
    expect(error.endsWith('\n… [truncated]')).toBe(true)
  })

  it('summons a whole team by its division label', async () => {
    const ctx = await setup()
    await registerExpert(ctx, {
      name: 'security-review',
      description: 'review security',
      source: 'runtime',
      content: 'FULL BODY',
    })
    await registerExpert(ctx, {
      name: 'first-principles',
      description: 'first principles',
      source: 'runtime',
      content: 'PRINCIPLES BODY',
    })
    await ctx.settings.update(EXPERT_SETTINGS_NAMESPACE, {
      enabled: ['security-review', 'first-principles'],
      aliases: {},
      teams: { 'security-review': '逆向安全团', 'first-principles': '逆向安全团' },
    })
    const scripted = new ScriptedTeamProvider('probe')
    ctx.subagents.registerProvider(scripted)
    const agent = sessionAgent(Session.create(SessionId('team-by-name')))
    const result = await executeTeamByName(ctx, agent, 'team-by-name', 'audit', '逆向安全团')
    expect(result.isError).toBe(false)
    if (result.isError) throw new Error('expected team success')
    // The leader persona names the summoned team.
    expect(scripted.requests[0]?.persona).toContain('The team is "逆向安全团".')
    // Both members were resolved from the team label and ran (in catalog order).
    const memberLabels = scripted.requests
      .filter(request => request.label !== 'team-leader')
      .map(request => request.label)
    expect(memberLabels).toEqual(['first-principles', 'security-review'])
  })

  it('rejects an unknown team label with the available teams', async () => {
    const ctx = await setup()
    await registerExpert(ctx, {
      name: 'security-review',
      description: 'review security',
      source: 'runtime',
      content: 'body',
    })
    await ctx.settings.update(EXPERT_SETTINGS_NAMESPACE, {
      enabled: ['security-review'],
      aliases: {},
      teams: { 'security-review': '安全团' },
    })
    ctx.subagents.registerProvider(new ScriptedTeamProvider('probe'))
    const agent = sessionAgent(Session.create(SessionId('team-unknown-name')))
    const result = await executeTeamByName(ctx, agent, 'team-unknown-name', 'audit', '逆向安全团')
    expect(result.isError).toBe(true)
    expect(contentText(result.content)).toContain('unknown team "逆向安全团"')
    expect(contentText(result.content)).toContain('安全团')
  })

  it('rejects a call with neither a team nor experts', async () => {
    const ctx = await setup()
    ctx.subagents.registerProvider(new ScriptedTeamProvider('probe'))
    const agent = sessionAgent(Session.create(SessionId('team-empty')))
    const result = await ctx.tools.execute({
      signal: testToolSignal,
      callId: CallId('team-empty'),
      name: 'expert_team',
      arguments: { task: 'audit' },
      agent,
    })
    expect(result.isError).toBe(true)
    expect(contentText(result.content)).toContain('requires a team or at least one expert')
  })

  it('rejects unknown expert names with the available roster', async () => {
    const ctx = await setup()
    await registerExpert(ctx, {
      name: 'security-review',
      description: 'review security',
      source: 'runtime',
      content: 'body',
    })
    ctx.subagents.registerProvider(new ScriptedTeamProvider('probe'))
    const agent = sessionAgent(Session.create(SessionId('team-unknown')))
    const result = await executeTeam(ctx, agent, 'team-unknown', 'audit', ['nope'])
    expect(result.isError).toBe(true)
    expect(contentText(result.content)).toContain('unknown expert(s) ["nope"]')
    expect(contentText(result.content)).toContain('security-review')
  })

  it('fails the whole call when the leader decompose run fails', async () => {
    const ctx = await setup()
    await registerExpert(ctx, {
      name: 'security-review',
      description: 'review security',
      source: 'runtime',
      content: 'body',
    })
    ctx.subagents.registerProvider(new ScriptedTeamProvider('probe', { failStart: 'leader exploded' }))
    const agent = sessionAgent(Session.create(SessionId('team-leader-fail')))
    const result = await executeTeam(ctx, agent, 'team-leader-fail', 'audit', ['security-review'])
    expect(result.isError).toBe(true)
    expect(contentText(result.content)).toContain('team decomposition failed: Error: leader exploded')
  })

  it('fails the whole call when the leader produces no structured plan', async () => {
    const ctx = await setup()
    await registerExpert(ctx, {
      name: 'security-review',
      description: 'review security',
      source: 'runtime',
      content: 'body',
    })
    // The leader settles without structured output: decomposition cannot start.
    ctx.subagents.registerProvider(new ScriptedTeamProvider('probe', { leaderMissingStructured: true }))
    const agent = sessionAgent(Session.create(SessionId('team-no-plan')))
    const result = await executeTeam(ctx, agent, 'team-no-plan', 'audit', ['security-review'])
    expect(result.isError).toBe(true)
    expect(contentText(result.content)).toContain('team decomposition failed: leader produced no structured result')
  })

  it('fails the whole call when the leader assigns an unknown expert', async () => {
    const ctx = await setup()
    await registerExpert(ctx, {
      name: 'security-review',
      description: 'review security',
      source: 'runtime',
      content: 'body',
    })
    ctx.subagents.registerProvider(new ScriptedTeamProvider('probe', {
      leaderPlan: { assignments: [{ expert: 'ghost', task: 'audit' }] },
    }))
    const agent = sessionAgent(Session.create(SessionId('team-bad-plan')))
    const result = await executeTeam(ctx, agent, 'team-bad-plan', 'audit', ['security-review'])
    expect(result.isError).toBe(true)
    expect(contentText(result.content)).toContain('assigned unknown expert "ghost"')
  })

  it('reports a failed integration as a failed deliverable, keeping the member reports', async () => {
    const ctx = await setup()
    await registerExpert(ctx, {
      name: 'security-review',
      description: 'review security',
      source: 'runtime',
      content: 'FULL BODY',
    })
    await registerExpert(ctx, {
      name: 'first-principles',
      description: 'first principles',
      source: 'runtime',
      content: 'PRINCIPLES BODY',
    })
    const scripted = new ScriptedTeamProvider('probe', {
      results: [
        { output: [{ type: 'text', text: 'REVIEW DONE' }], stopReason: 'completed' },
        { output: [{ type: 'text', text: 'PRINCIPLES DONE' }], stopReason: 'completed' },
      ],
      // The integrate leader start rejects: the member reports survive.
      failIntegrateStart: 'integrate exploded',
    })
    ctx.subagents.registerProvider(scripted)
    const agent = sessionAgent(Session.create(SessionId('team-integrate-fail')))
    const result = await executeTeam(ctx, agent, 'team-integrate-fail', 'audit', ['security-review', 'first-principles'])
    expect(result.isError).toBe(false)
    if (result.isError) throw new Error('expected team success')
    expect(result.value).toEqual({
      plan: {
        assignments: [
          { expert: 'security-review', task: 'audit' },
          { expert: 'first-principles', task: 'audit' },
        ],
      },
      team: [
        { name: 'security-review', status: 'completed', output: 'REVIEW DONE' },
        { name: 'first-principles', status: 'completed', output: 'PRINCIPLES DONE' },
      ],
      deliverable: { status: 'failed', error: 'Error: integrate exploded' },
    })
  })

  it('maps settled children and carries partial text on a failed child', async () => {
    const ctx = await setup()
    await registerExpert(ctx, {
      name: 'security-review',
      description: 'review security',
      source: 'runtime',
      content: 'FULL BODY',
    })
    await registerExpert(ctx, {
      name: 'first-principles',
      description: 'first principles',
      source: 'runtime',
      content: 'PRINCIPLES BODY',
    })
    const scripted = new ScriptedTeamProvider('probe', {
      results: [
        { output: [{ type: 'text', text: 'REVIEW DONE' }], stopReason: 'completed' },
        { output: [{ type: 'text', text: 'PARTIAL THOUGHTS' }], stopReason: 'max-tokens' },
      ],
    })
    ctx.subagents.registerProvider(scripted)
    const agent = sessionAgent(Session.create(SessionId('team-mixed')))
    const result = await executeTeam(ctx, agent, 'team-mixed', 'audit', ['security-review', 'first-principles'])
    expect(result.isError).toBe(false)
    if (result.isError) throw new Error('expected team success')
    expect(result.value).toEqual({
      plan: {
        assignments: [
          { expert: 'security-review', task: 'audit' },
          { expert: 'first-principles', task: 'audit' },
        ],
      },
      team: [
        { name: 'security-review', status: 'completed', output: 'REVIEW DONE' },
        {
          name: 'first-principles',
          status: 'failed',
          error: 'subagent run hit its token limit before finishing\nPartial output before the run ended:\nPARTIAL THOUGHTS',
        },
      ],
      deliverable: { status: 'completed', output: 'integrated team answer', disagreements: [] },
    })
  })

  it('maps aborted and error stop reasons to failed members', async () => {
    const ctx = await setup()
    await registerExpert(ctx, {
      name: 'security-review',
      description: 'review security',
      source: 'runtime',
      content: 'FULL BODY',
    })
    await registerExpert(ctx, {
      name: 'first-principles',
      description: 'first principles',
      source: 'runtime',
      content: 'PRINCIPLES BODY',
    })
    ctx.subagents.registerProvider(new ScriptedTeamProvider('probe', {
      results: [
        { output: [], stopReason: 'aborted' },
        { output: [{ type: 'text', text: 'ERROR PARTIAL' }], stopReason: 'error' },
      ],
    }))
    const agent = sessionAgent(Session.create(SessionId('team-stop-reasons')))
    const result = await executeTeam(ctx, agent, 'team-stop-reasons', 'audit', ['security-review', 'first-principles'])
    expect(result.isError).toBe(false)
    if (result.isError) throw new Error('expected team success')
    expect(result.value).toEqual({
      plan: {
        assignments: [
          { expert: 'security-review', task: 'audit' },
          { expert: 'first-principles', task: 'audit' },
        ],
      },
      team: [
        { name: 'security-review', status: 'failed', error: 'subagent run was cancelled' },
        {
          name: 'first-principles',
          status: 'failed',
          error: 'subagent run failed\nPartial output before the run ended:\nERROR PARTIAL',
        },
      ],
      deliverable: { status: 'completed', output: 'integrated team answer', disagreements: [] },
    })
  })

  it('reports a refusal with no partial text as the bare stop-reason error', async () => {
    const ctx = await setup()
    await registerExpert(ctx, {
      name: 'security-review',
      description: 'review security',
      source: 'runtime',
      content: 'body',
    })
    ctx.subagents.registerProvider(new ScriptedTeamProvider('probe', {
      results: [{ output: [], stopReason: 'refusal' }],
    }))
    const agent = sessionAgent(Session.create(SessionId('team-refusal')))
    const result = await executeTeam(ctx, agent, 'team-refusal', 'audit', ['security-review'])
    expect(result.isError).toBe(false)
    if (result.isError) throw new Error('expected team success')
    expect(result.value).toEqual({
      plan: { assignments: [{ expert: 'security-review', task: 'audit' }] },
      team: [{ name: 'security-review', status: 'failed', error: 'subagent declined the task' }],
      deliverable: { status: 'completed', output: 'integrated team answer', disagreements: [] },
    })
  })

  it('treats an unknown terminal stop reason as a failure with the partial text', async () => {
    const ctx = await setup()
    await registerExpert(ctx, {
      name: 'security-review',
      description: 'review security',
      source: 'runtime',
      content: 'body',
    })
    ctx.subagents.registerProvider(new ScriptedTeamProvider('probe', {
      results: [{ output: [{ type: 'text', text: 'partial' }], stopReason: 'mystery-reason' as SubagentStopReason }],
    }))
    const agent = sessionAgent(Session.create(SessionId('team-mystery')))
    const result = await executeTeam(ctx, agent, 'team-mystery', 'audit', ['security-review'])
    expect(result.isError).toBe(false)
    if (result.isError) throw new Error('expected team success')
    expect(result.value).toEqual({
      plan: { assignments: [{ expert: 'security-review', task: 'audit' }] },
      team: [{
        name: 'security-review',
        status: 'failed',
        error: 'subagent run ended abnormally (mystery-reason)\nPartial output before the run ended:\npartial',
      }],
      deliverable: { status: 'completed', output: 'integrated team answer', disagreements: [] },
    })
  })

  it('marks a member failed when the child start rejects', async () => {
    const ctx = await setup()
    await registerExpert(ctx, {
      name: 'security-review',
      description: 'review security',
      source: 'runtime',
      content: 'body',
    })
    ctx.subagents.registerProvider(new ScriptedTeamProvider('probe', { failMemberStart: 'start exploded' }))
    const agent = sessionAgent(Session.create(SessionId('team-start-fail')))
    const result = await executeTeam(ctx, agent, 'team-start-fail', 'audit', ['security-review'])
    expect(result.isError).toBe(false)
    if (result.isError) throw new Error('expected team success')
    expect(result.value).toEqual({
      plan: { assignments: [{ expert: 'security-review', task: 'audit' }] },
      team: [{ name: 'security-review', status: 'failed', error: 'Error: start exploded' }],
      deliverable: { status: 'completed', output: 'integrated team answer', disagreements: [] },
    })
  })

  it('marks a member failed when the child result rejects', async () => {
    const ctx = await setup()
    await registerExpert(ctx, {
      name: 'security-review',
      description: 'review security',
      source: 'runtime',
      content: 'body',
    })
    ctx.subagents.registerProvider(new ScriptedTeamProvider('probe', { memberResultRejects: 'result exploded' }))
    const agent = sessionAgent(Session.create(SessionId('team-result-fail')))
    const result = await executeTeam(ctx, agent, 'team-result-fail', 'audit', ['security-review'])
    expect(result.isError).toBe(false)
    if (result.isError) throw new Error('expected team success')
    expect(result.value).toEqual({
      plan: { assignments: [{ expert: 'security-review', task: 'audit' }] },
      team: [{ name: 'security-review', status: 'failed', error: 'Error: result exploded' }],
      deliverable: { status: 'completed', output: 'integrated team answer', disagreements: [] },
    })
  })

  it('marks a member failed when run disposal fails', async () => {
    const ctx = await setup()
    await registerExpert(ctx, {
      name: 'security-review',
      description: 'review security',
      source: 'runtime',
      content: 'body',
    })
    ctx.subagents.registerProvider(new ScriptedTeamProvider('probe', { memberDisposeRejects: true }))
    const agent = sessionAgent(Session.create(SessionId('team-dispose-fail')))
    const result = await executeTeam(ctx, agent, 'team-dispose-fail', 'audit', ['security-review'])
    expect(result.isError).toBe(false)
    if (result.isError) throw new Error('expected team success')
    expect(result.value).toEqual({
      plan: { assignments: [{ expert: 'security-review', task: 'audit' }] },
      team: [{ name: 'security-review', status: 'failed', error: 'run disposal failed: Error: scripted disposal failed' }],
      deliverable: { status: 'completed', output: 'integrated team answer', disagreements: [] },
    })
  })

  it('marks a member failed when the expert body vanished from the catalog', async () => {
    const ctx = await setup()
    ctx.skills.registerProvider(() => ({
      name: 'ghost-provider',
      async list() {
        return [{
          name: 'ghost',
          description: 'ghost skill',
          invocation: { modelInvocable: true, userInvocable: false },
          source: 'runtime',
          provider: 'ghost-provider',
          rank: 0,
          locator: 'ghost',
        }]
      },
      async get() {
        return undefined
      },
    }))
    ctx.subagents.registerProvider(new ScriptedTeamProvider('probe'))
    // The ghost skill must be a promoted expert for the team roster to admit it.
    await ctx.settings.update(EXPERT_SETTINGS_NAMESPACE, { enabled: ['ghost'], aliases: {}, teams: {} })
    const agent = sessionAgent(Session.create(SessionId('team-ghost')))
    const result = await executeTeam(ctx, agent, 'team-ghost', 'audit', ['ghost'])
    expect(result.isError).toBe(false)
    if (result.isError) throw new Error('expected team success')
    expect(result.value).toEqual({
      plan: { assignments: [{ expert: 'ghost', task: 'audit' }] },
      team: [{ name: 'ghost', status: 'failed', error: 'expert body vanished from the catalog' }],
      deliverable: { status: 'completed', output: 'integrated team answer', disagreements: [] },
    })
  })

  it('rejects more than 8 experts before starting any child', async () => {
    const ctx = await setup()
    const names = Array.from({ length: 9 }, (_, index) => `expert-${index}`)
    for (const name of names) {
      await registerExpert(ctx, {
        name,
        description: name,
        source: 'runtime',
        content: 'body',
      })
    }
    const scripted = new ScriptedTeamProvider('probe')
    ctx.subagents.registerProvider(scripted)
    const agent = sessionAgent(Session.create(SessionId('team-too-large')))
    const result = await executeTeam(ctx, agent, 'team-too-large', 'audit', names)
    expect(result.isError).toBe(true)
    expect(contentText(result.content)).toContain('expert_team accepts at most 8 experts; got 9')
    expect(scripted.requests).toHaveLength(0)
  })

  it('starts team members in deterministic batches of at most 4 concurrent starts', async () => {
    const ctx = await setup()
    const names = Array.from({ length: 8 }, (_, index) => `expert-${index}`)
    for (const name of names) {
      await registerExpert(ctx, {
        name,
        description: name,
        source: 'runtime',
        content: 'body',
      })
    }
    const gate = new StartGate()
    const scripted = new ScriptedTeamProvider('probe', { gate })
    ctx.subagents.registerProvider(scripted)
    const agent = sessionAgent(Session.create(SessionId('team-concurrency')))
    const pending = executeTeam(ctx, agent, 'team-concurrency', 'audit', names)
    // The leader decompose starts alone on the gate.
    await vi.waitFor(() => {
      expect(scripted.requests).toHaveLength(1)
    })
    expect(scripted.requests[0]?.label).toBe('team-leader')
    expect(scripted.inFlight).toBe(1)
    gate.release()
    // Batch 1: four members pending on the gate.
    await vi.waitFor(() => {
      expect(scripted.requests).toHaveLength(5)
    })
    expect(scripted.inFlight).toBe(4)
    expect(scripted.maxInFlight).toBe(4)
    gate.release()
    // Batch 2 starts only after batch 1 settles; still never more than 4 in flight.
    await vi.waitFor(() => {
      expect(scripted.requests).toHaveLength(9)
    })
    expect(scripted.maxInFlight).toBe(4)
    gate.release()
    // The integrate leader starts last, alone.
    await vi.waitFor(() => {
      expect(scripted.requests).toHaveLength(10)
    })
    expect(scripted.requests[9]?.label).toBe('team-leader')
    gate.release()
    const result = await pending
    expect(result.isError).toBe(false)
    if (result.isError) throw new Error('expected team success')
    expect(scripted.requests.filter(request => request.label !== 'team-leader').map(request => request.label)).toEqual(names)
    expect(result.value).toEqual({
      plan: { assignments: names.map(name => ({ expert: name, task: 'audit' })) },
      team: names.map(name => ({ name, status: 'completed', output: 'team reply' })),
      deliverable: { status: 'completed', output: 'integrated team answer', disagreements: [] },
    })
  })

  it('keeps the team call ok when one member fails and the rest complete', async () => {
    const ctx = await setup()
    const names = Array.from({ length: 5 }, (_, index) => `expert-${index}`)
    for (const name of names) {
      await registerExpert(ctx, {
        name,
        description: name,
        source: 'runtime',
        content: 'body',
      })
    }
    const scripted = new ScriptedTeamProvider('probe', {
      results: [
        { output: [{ type: 'text', text: 'ONE DONE' }], stopReason: 'completed' },
        { output: [{ type: 'text', text: 'TWO DONE' }], stopReason: 'completed' },
        { output: [{ type: 'text', text: 'THREE PARTIAL' }], stopReason: 'max-tokens' },
        { output: [{ type: 'text', text: 'FOUR DONE' }], stopReason: 'completed' },
        { output: [{ type: 'text', text: 'FIVE DONE' }], stopReason: 'completed' },
      ],
    })
    ctx.subagents.registerProvider(scripted)
    const agent = sessionAgent(Session.create(SessionId('team-partial-success')))
    const result = await executeTeam(ctx, agent, 'team-partial-success', 'audit', names)
    expect(result.isError).toBe(false)
    if (result.isError) throw new Error('expected team success')
    expect(result.value).toEqual({
      plan: { assignments: names.map(name => ({ expert: name, task: 'audit' })) },
      team: [
        { name: 'expert-0', status: 'completed', output: 'ONE DONE' },
        { name: 'expert-1', status: 'completed', output: 'TWO DONE' },
        {
          name: 'expert-2',
          status: 'failed',
          error: 'subagent run hit its token limit before finishing\nPartial output before the run ended:\nTHREE PARTIAL',
        },
        { name: 'expert-3', status: 'completed', output: 'FOUR DONE' },
        { name: 'expert-4', status: 'completed', output: 'FIVE DONE' },
      ],
      deliverable: { status: 'completed', output: 'integrated team answer', disagreements: [] },
    })
  })

  it('rejects a team call without a calling agent', async () => {
    const ctx = await setup()
    await registerExpert(ctx, {
      name: 'security-review',
      description: 'review security',
      source: 'runtime',
      content: 'body',
    })
    ctx.subagents.registerProvider(new ScriptedTeamProvider('probe'))
    const result = await ctx.tools.execute({
      signal: testToolSignal,
      callId: CallId('team-no-agent'),
      name: 'expert_team',
      arguments: { task: 'audit', experts: ['security-review'] },
    })
    expect(result.isError).toBe(true)
    expect(contentText(result.content)).toContain('expert_team requires a calling agent')
  })

  it('throws a clear error when the subagents service is absent', async () => {
    const ctx = new Context()
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(AgentRegistry)
    await ctx.plugin(SkillRegistry)
    await ctx.plugin(MemorySettings)
    await ctx.plugin(Experts)
    const runtime = await ctx.plugin(SubagentRuntime)
    ctx.subagents.registerProvider(new ScriptedTeamProvider('probe'))
    await ctx.plugin(toolExpert, { provider: 'probe' })
    const teamTool = ctx.tools.get('expert_team')
    if (teamTool === undefined) throw new Error('expected the team tool to be registered')
    await runtime.dispose()
    const agent = sessionAgent(Session.create(SessionId('team-no-subagents')))
    await expect(teamTool.execute(
      { task: 'audit', experts: ['security-review'] },
      teamRunContext(agent, 'team-no-subagents'),
    )).rejects.toThrow('expert team unavailable: load @deepseek-ai/dsh-subagent')
  })

  it('throws a clear error when the configured provider is missing', async () => {
    const ctx = await setup()
    await registerExpert(ctx, {
      name: 'security-review',
      description: 'review security',
      source: 'runtime',
      content: 'body',
    })
    const disposeProvider = ctx.subagents.registerProvider(new ScriptedTeamProvider('probe'))
    const teamTool = ctx.tools.get('expert_team')
    if (teamTool === undefined) throw new Error('expected the team tool to be registered')
    disposeProvider()
    expect(ctx.tools.get('expert_team')).toBeUndefined()
    const agent = sessionAgent(Session.create(SessionId('team-no-provider')))
    await expect(teamTool.execute(
      { task: 'audit', experts: ['security-review'] },
      teamRunContext(agent, 'team-no-provider'),
    )).rejects.toThrow('expert team unavailable: subagent provider "probe" is not registered')
  })

  it('presents the call as a generic card listing the experts', async () => {
    const ctx = await setup()
    ctx.subagents.registerProvider(new ScriptedTeamProvider('probe'))
    expect(ctx.tools.get('expert_team')?.presentCall?.({
      task: 'audit',
      experts: ['security-review', 'first-principles'],
    })).toEqual({
      card: 'generic',
      title: 'Assemble expert team: security-review, first-principles',
      kind: 'other',
      rawInput: 'security-review, first-principles',
    })
    expect(ctx.tools.get('expert_team')?.presentCall?.({
      task: 'audit',
      team: '逆向安全团',
    })).toEqual({
      card: 'generic',
      title: 'Assemble expert team: team 逆向安全团',
      kind: 'other',
      rawInput: 'team 逆向安全团',
    })
  })

  it('renders the team output faithfully, tolerating absent optional fields', async () => {
    const ctx = await setup()
    ctx.subagents.registerProvider(new ScriptedTeamProvider('probe'))
    const teamTool = ctx.tools.get('expert_team')
    if (teamTool === undefined) throw new Error('expected the team tool to be registered')
    expect(teamTool.output.render({ task: 'audit', experts: ['a', 'b'] }, {
      plan: { assignments: [{ expert: 'a', task: 'one' }, { expert: 'b', task: 'two' }] },
      team: [
        { name: 'a', status: 'completed', output: 'A DONE' },
        { name: 'b', status: 'failed', error: 'B BROKE' },
      ],
      deliverable: { status: 'completed', output: 'answer', disagreements: ['a says yes', 'b says no'] },
    })).toEqual([{ type: 'text', text: [
      '# Team plan',
      '- a: one',
      '- b: two',
      '',
      '## a',
      'A DONE',
      '',
      '## b (failed)',
      'B BROKE',
      '',
      '# Deliverable',
      'answer',
      '',
      '# Disagreements',
      '- a says yes',
      '- b says no',
    ].join('\n') }])
    expect(teamTool.output.render({ task: 'audit', experts: ['a'] }, {})).toEqual([
      { type: 'text', text: '# Team plan' },
    ])
  })
})

describe('dsh-tool-expert manage_experts tool', () => {
  function agentFor(session: Session): Agent {
    return sessionAgent(session)
  }

  it('promotes one skill into an expert without touching the skill itself', async () => {
    const ctx = await setup()
    // A skill that stays un-promoted must not appear in the roster.
    ctx.skills.register({ name: 'unused', description: 'unused', source: 'runtime', content: 'body' })
    ctx.skills.register({ name: 'favorite', description: 'the good one', source: 'runtime', content: 'body' })
    expect(await ctx.experts.list()).toEqual([])

    const agent = agentFor(Session.create(SessionId('manage-promote')))
    const result = await ctx.tools.execute({
      signal: testToolSignal,
      callId: CallId('manage-promote'),
      name: 'manage_experts',
      arguments: { action: 'promote', name: 'favorite', alias: '最爱技能' },
      agent,
    })
    expect(result.isError).toBe(false)
    if (result.isError) throw new Error('expected promote success')

    const roster = await ctx.experts.list()
    expect(roster.map(entry => entry.name)).toEqual(['favorite'])
    // The skill itself is untouched: still present and loadable.
    expect((await ctx.skills.get('favorite'))?.content).toBe('body')
    // The namespace carries the alias.
    expect(ctx.settings.get(EXPERT_SETTINGS_NAMESPACE)).toMatchObject({ enabled: ['favorite'], aliases: { favorite: '最爱技能' } })
  })

  it('passes the settings revision back on the write', async () => {
    const ctx = await setup()
    ctx.skills.register({ name: 'favorite', description: 'the good one', source: 'runtime', content: 'body' })
    const agent = agentFor(Session.create(SessionId('manage-revision')))
    const update = vi.spyOn(ctx.settings, 'update')
    const result = await ctx.tools.execute({
      signal: testToolSignal,
      callId: CallId('manage-revision'),
      name: 'manage_experts',
      arguments: { action: 'promote', name: 'favorite' },
      agent,
    })
    expect(result.isError).toBe(false)
    if (result.isError) throw new Error('expected promote success')
    // The write carries the revision the tool read, so a concurrent edit by
    // the settings surface refuses the stale snapshot instead of losing it.
    const call = update.mock.calls[0]
    expect(call?.[0]).toBe(EXPERT_SETTINGS_NAMESPACE)
    expect(call?.[2]).toBeTypeOf('number')
  })

  it('surfaces a concurrent settings write conflict to the model', async () => {
    const ctx = await setup()
    ctx.skills.register({ name: 'favorite', description: 'the good one', source: 'runtime', content: 'body' })
    const agent = agentFor(Session.create(SessionId('manage-conflict')))
    const conflict = new SettingsConflictError(EXPERT_SETTINGS_NAMESPACE, 0, 1)
    vi.spyOn(ctx.settings, 'update').mockRejectedValueOnce(conflict)
    const result = await ctx.tools.execute({
      signal: testToolSignal,
      callId: CallId('manage-conflict'),
      name: 'manage_experts',
      arguments: { action: 'promote', name: 'favorite' },
      agent,
    })
    expect(result.isError).toBe(true)
    expect(contentText(result.content)).toContain('changed since it was read')
  })

  it('promotes every model-invocable skill of one provider into a team', async () => {
    const ctx = await setup()
    ctx.skills.registerProvider(() => ({
      name: 'pack',
      async list() {
        return [
          { name: 'pack-a', description: 'a', invocation: { modelInvocable: true, userInvocable: true }, source: 'runtime', provider: 'pack', rank: 0, locator: 'a' },
          { name: 'pack-b', description: 'b', invocation: { modelInvocable: true, userInvocable: true }, source: 'runtime', provider: 'pack', rank: 0, locator: 'b' },
          { name: 'pack-user', description: 'u', invocation: { modelInvocable: false, userInvocable: true }, source: 'runtime', provider: 'pack', rank: 0, locator: 'u' },
        ]
      },
      async get(candidate) {
        const locator = String(candidate.locator)
        return { name: locator, description: locator, invocation: { modelInvocable: true, userInvocable: true }, provider: 'pack', source: 'runtime', content: `body ${locator}` }
      },
    }))
    const agent = agentFor(Session.create(SessionId('manage-pack')))
    const result = await ctx.tools.execute({
      signal: testToolSignal,
      callId: CallId('manage-pack'),
      name: 'manage_experts',
      arguments: { action: 'promote', provider: 'pack', team: '逆向安全团' },
      agent,
    })
    expect(result.isError).toBe(false)
    if (result.isError) throw new Error('expected pack promote success')
    expect(result.value).toMatchObject({ action: 'promote', names: ['pack-a', 'pack-b'], team: '逆向安全团' })

    const roster = await ctx.experts.list()
    expect(roster.map(entry => [entry.name, entry.division])).toEqual([
      ['pack-a', '逆向安全团'],
      ['pack-b', '逆向安全团'],
    ])
  })

  it('refuses an alias on a provider-wide promotion', async () => {
    const ctx = await setup()
    ctx.skills.registerProvider(() => ({
      name: 'pack',
      async list() {
        return [
          { name: 'pack-a', description: 'a', invocation: { modelInvocable: true, userInvocable: true }, source: 'runtime', provider: 'pack', rank: 0, locator: 'a' },
          { name: 'pack-b', description: 'b', invocation: { modelInvocable: true, userInvocable: true }, source: 'runtime', provider: 'pack', rank: 0, locator: 'b' },
        ]
      },
      async get(candidate) {
        const locator = String(candidate.locator)
        return { name: locator, description: locator, invocation: { modelInvocable: true, userInvocable: true }, provider: 'pack', source: 'runtime', content: `body ${locator}` }
      },
    }))
    const agent = agentFor(Session.create(SessionId('manage-pack-alias')))
    const result = await ctx.tools.execute({
      signal: testToolSignal,
      callId: CallId('manage-pack-alias'),
      name: 'manage_experts',
      arguments: { action: 'promote', provider: 'pack', alias: '整个包' },
      agent,
    })
    expect(result.isError).toBe(true)
    expect(contentText(result.content)).toContain('pass no alias')
    // Nothing was promoted: the refusal left the roster untouched.
    expect(await ctx.experts.list()).toEqual([])
  })

  it('demotes one expert back to a plain skill', async () => {
    const ctx = await setup()
    ctx.skills.register({ name: 'favorite', description: 'the good one', source: 'runtime', content: 'body' })
    await ctx.settings.update(EXPERT_SETTINGS_NAMESPACE, {
      enabled: ['favorite'],
      aliases: { favorite: '最爱技能' },
      teams: { favorite: '团队' },
    })
    const agent = agentFor(Session.create(SessionId('manage-demote')))
    const result = await ctx.tools.execute({
      signal: testToolSignal,
      callId: CallId('manage-demote'),
      name: 'manage_experts',
      arguments: { action: 'demote', name: 'favorite' },
      agent,
    })
    expect(result.isError).toBe(false)
    if (result.isError) throw new Error('expected demote success')

    expect(await ctx.experts.list()).toEqual([])
    expect((await ctx.skills.get('favorite'))?.description).toBe('the good one')
    const section = ctx.settings.get(EXPERT_SETTINGS_NAMESPACE) as { enabled: unknown }
    expect(section.enabled).toEqual([])
  })

  it('lists the current roster with aliases and teams', async () => {
    const ctx = await setup()
    await registerExpert(ctx, { name: 'security-review', description: 'review security', source: 'runtime', content: 'body' })
    await ctx.settings.update(EXPERT_SETTINGS_NAMESPACE, {
      enabled: ['security-review'],
      aliases: { 'security-review': '安全审计' },
      teams: { 'security-review': '安全团' },
    })
    const agent = agentFor(Session.create(SessionId('manage-list')))
    const result = await ctx.tools.execute({
      signal: testToolSignal,
      callId: CallId('manage-list'),
      name: 'manage_experts',
      arguments: { action: 'list' },
      agent,
    })
    expect(result.isError).toBe(false)
    if (result.isError) throw new Error('expected list success')
    expect(result.value).toEqual({
      action: 'list',
      experts: [{ name: 'security-review', team: '安全团', alias: '安全审计' }],
    })
  })

  it('refuses to promote an unknown or user-only skill', async () => {
    const ctx = await setup()
    ctx.skills.register({
      name: 'human-only',
      description: 'humans only',
      source: 'runtime',
      content: 'body',
      invocation: { modelInvocable: false, userInvocable: true },
    })
    const agent = agentFor(Session.create(SessionId('manage-unknown')))
    const unknown = await ctx.tools.execute({
      signal: testToolSignal,
      callId: CallId('manage-unknown'),
      name: 'manage_experts',
      arguments: { action: 'promote', name: 'nope' },
      agent,
    })
    expect(unknown.isError).toBe(true)
    expect(contentText(unknown.content)).toContain('unknown skill "nope"')

    const userOnly = await ctx.tools.execute({
      signal: testToolSignal,
      callId: CallId('manage-user-only'),
      name: 'manage_experts',
      arguments: { action: 'promote', name: 'human-only' },
      agent,
    })
    expect(userOnly.isError).toBe(true)
    expect(contentText(userOnly.content)).toContain('unknown skill "human-only"')
  })
})
