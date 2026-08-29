/**
 * The expert capability: a model-invocable skill wrapped as a persona.
 *
 * This package owns the Service Definition role. The roster is a projection of
 * the skill registry (`isModelInvocable` only), so no new file format or
 * provider exists; `frame()` and `resolveActiveExpert()` are the two behaviors
 * every consumer (adoption listener, team tool, host RPC, picker) must agree
 * on, which is why they live here rather than in a consumer.
 *
 * Host-mounted (Task 5R): `this.ctx.skills` is the host registry, and every
 * consumer passes the session scope in lookup options, so each roster read is
 * already session-scoped. Host ownership also gives the `expert` settings
 * namespace exactly one registration per process.
 * @module @deepseek-ai/dsh-expert
 */

import { Service, type Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { settingsNamespace } from '@deepseek-ai/dsh-settings'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import {
  isModelInvocable,
  type SkillResourceBase,
  type SkillSummary,
  type SkillViewOptions,
} from '@deepseek-ai/dsh-skill'
import { frameExpert, frameTeamLeader } from './frame.ts'
import { resolveActiveExpert, resolveActiveTeam } from './activation.ts'
// Type-only: pulls the client-safe cordis Events merge into the package's
// public type surface, so consumers see the typed `expert/selected` bus event.
import type {} from './types.ts'

export { frameExpert, frameTeamLeader, resolveActiveExpert, resolveActiveTeam }
export type { FrameSource, TeamLeaderMember, TeamLeaderSource } from './frame.ts'

declare module '@deepseek-ai/dsh-session/types' {
  interface SessionEventMap {
    /**
     * The session's active expert was chosen or exited after creation. The
     * adoption message the model sees is a deterministic derivation of this
     * event, so the log alone reconstructs it on resume and fork.
     */
    'expert/selected': { expert: string | null }
    /**
     * The session's summoned expert team was chosen or exited after creation.
     * The team-summon message the model sees is a deterministic derivation of
     * this event, so the log alone reconstructs it on resume and fork.
     */
    'expert/team-selected': { team: string | null }
  }
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    experts: Experts
  }
}

/** Settings namespace carrying which experts a session's roster hides and how they display. */
export const EXPERT_SETTINGS_NAMESPACE = settingsNamespace('expert')

/** The user-writable slice of this plugin's config. */
export interface ExpertSettings {
  /** Expert (skill) names the user promoted into the roster; empty means no experts. */
  enabled: string[]
  /** Display-name overrides: skill name → alias shown by browser surfaces. */
  aliases: Record<string, string>
  /** Team overrides: skill name → team (division) label the roster groups under. */
  teams: Record<string, string>
}

/** Runtime schema for the user-writable slice. */
export const ExpertSettingsSchema: z<ExpertSettings> = z.object({
  enabled: z.array(z.string()).default([]),
  aliases: z.dict(z.string()).default({}),
  teams: z.dict(z.string()).default({}),
})

/** Invocation-neutral expert metadata. */
export interface ExpertSummary {
  /** Kebab-case skill name that also addresses the expert. */
  readonly name: string
  /** Short routing description shown by pickers. */
  readonly description: string
  /** Optional extra routing guidance. */
  readonly whenToUse?: string
  /** Optional taxonomy the external persona directory feeds; absent = general. */
  readonly division?: string
  /** Skill provider that owns the body. */
  readonly provider: string
  /** Provider-specific base for relative resources. */
  readonly resourceBase?: SkillResourceBase
}

/** Complete expert definition, including the wrapped skill body. */
export interface ExpertDefinition extends ExpertSummary {
  /** The full skill instructions that are the expert's authority. */
  readonly content: string
}

/** The minimum a caller must supply to resolve a session's active expert. */
export interface ExpertBearingSession {
  /** The session's event log, oldest first. */
  readonly events: readonly SessionEvent[]
}

// The external persona directory feeds the division taxonomy through the
// skill summary, which the skill contract itself does not declare; summaryOf
// reads it as an optional extension and forwards it only when present. A team
// override wins over the skill's own division: the roster groups promoted
// pack members under the team label the user (or the manage_experts tool) set.
function summaryOf(skill: SkillSummary & { readonly division?: string }, team?: string): ExpertSummary {
  return {
    name: skill.name,
    description: skill.description,
    ...(skill.whenToUse === undefined ? {} : { whenToUse: skill.whenToUse }),
    ...((team ?? skill.division) === undefined ? {} : { division: team ?? skill.division }),
    provider: skill.provider,
    ...(skill.resourceBase === undefined ? {} : { resourceBase: skill.resourceBase }),
  }
}

/**
 * Registry over the session-scoped skill catalog, presented as experts.
 */
export default class Experts extends Service {
  static inject = ['skills']

  constructor(ctx: Context) {
    super(ctx, 'experts')
    // The `expert` settings namespace registers exactly once process-wide:
    // `settings.register` fails loud on duplicates, so a preset-mounted
    // registration would collide across presets. Configuration clients read
    // and mutate it through the api-proxy's PRODUCT_SETTINGS_NAMESPACES
    // whitelist; the registration lives and dies with this service's fiber.
    ctx.inject(['settings'], (settingsCtx) => {
      settingsCtx.settings.register(EXPERT_SETTINGS_NAMESPACE, ExpertSettingsSchema)
    })
    // The host forwards `expert/selected` and `expert/team-selected` to
    // browsers from these re-emits; the appended event is the durable fact,
    // the re-emit is only the notification.
    ctx.on('session/event', (session, event) => {
      if (event.type === 'expert/selected') {
        ctx.emit('expert/selected', session.id, event.data.expert)
        return
      }
      if (event.type === 'expert/team-selected') {
        ctx.emit('expert/team-selected', session.id, event.data.team)
      }
    })
  }

  /**
   * The user-curated roster: which expert (skill) names are promoted, plus the
   * display aliases and team labels. Re-derived defensively from the resolved
   * settings section; a composition without a settings provider curates
   * nothing, so the roster is empty there (experts exist only by promotion).
   * @returns the roster settings, never throwing on a malformed section.
   */
  private rosterSettings(): ExpertSettings {
    const value = this.ctx.get('settings')?.get(EXPERT_SETTINGS_NAMESPACE) as Partial<ExpertSettings> | undefined
    const enabled = Array.isArray(value?.enabled)
      ? value.enabled.filter((name): name is string => typeof name === 'string')
      : []
    const aliases: Record<string, string> = {}
    const teams: Record<string, string> = {}
    for (const [key, raw] of Object.entries(value?.aliases ?? {})) {
      if (typeof raw === 'string' && raw.trim() !== '') aliases[key] = raw
    }
    for (const [key, raw] of Object.entries(value?.teams ?? {})) {
      if (typeof raw === 'string' && raw.trim() !== '') teams[key] = raw
    }
    return { enabled, aliases, teams }
  }

  /**
   * The promoted model-invocable skills as experts, in the skill catalog's
   * order. Only names the user enabled appear — a skill is never an expert
   * until promoted, and promoting never changes the skill itself.
   * @param options - view options passed to the underlying skill registry.
   * @returns the experts, in the skill catalog's order.
   */
  async list(options: SkillViewOptions = {}): Promise<ExpertSummary[]> {
    const skills = await this.ctx.skills.list(options)
    const { enabled, teams } = this.rosterSettings()
    const roster = new Set(enabled)
    return skills
      .filter(skill => isModelInvocable(skill) && roster.has(skill.name))
      .map(skill => summaryOf(skill, teams[skill.name]))
  }

  /**
   * One promoted expert with its full skill body; `undefined` when the name is
   * unknown, not model-invocable, or not enabled.
   * @param name - the expert (skill) name.
   * @param options - view options passed to the underlying skill registry.
   * @returns the expert with its full skill body, or `undefined` when the name
   * is unknown, not model-invocable, or not promoted.
   */
  async get(name: string, options: SkillViewOptions = {}): Promise<ExpertDefinition | undefined> {
    const skill = await this.ctx.skills.get(name, options)
    if (skill === undefined || !isModelInvocable(skill)) return undefined
    const { enabled, teams } = this.rosterSettings()
    if (!enabled.includes(name)) return undefined
    return { ...summaryOf(skill, teams[name]), content: skill.content }
  }

  /**
   * The persona framing shared by adoption and team children.
   * @param expert - the expert identity to frame.
   * @returns the persona framing text.
   */
  frame(expert: ExpertSummary): string {
    return frameExpert(expert)
  }

  /**
   * The expert a session currently runs, or `null`/`undefined` as documented
   * on {@link resolveActiveExpert}.
   * @param session - the session's event log.
   * @returns the session's active expert, or `null`/`undefined` as documented
   * on {@link resolveActiveExpert}.
   */
  active(session: ExpertBearingSession): string | null | undefined {
    return resolveActiveExpert(session.events)
  }

  /**
   * The expert team a session currently summoned, or `null`/`undefined` as
   * documented on {@link resolveActiveTeam}.
   * @param session - the session's event log.
   * @returns the session's active team, or `null`/`undefined` as documented on
   * {@link resolveActiveTeam}.
   */
  activeTeam(session: ExpertBearingSession): string | null | undefined {
    return resolveActiveTeam(session.events)
  }
}
