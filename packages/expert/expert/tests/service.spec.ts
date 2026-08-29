/**
 * The `Experts` service is a projection of the session-scoped skill registry
 * filtered to the user's promoted roster (a skill is an expert only after the
 * user converts it), plus the two behaviors every consumer must agree on
 * (persona framing, active-state derivation), and the re-emit that turns a
 * committed `expert/selected` log event into a bus notification.
 */

import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import SessionStore, { SessionId } from '@deepseek-ai/dsh-session'
import SkillRegistry from '@deepseek-ai/dsh-skill'
import { SettingsProvider, type SettingsNamespace } from '@deepseek-ai/dsh-settings'
import Experts, { EXPERT_SETTINGS_NAMESPACE } from '../src/index.ts'
// Type-only: resolves the typed `expert/selected` bus event this service re-emits.
import type {} from '@deepseek-ai/dsh-expert/types'

/** In-memory settings provider: the registration itself is the behavior under test. */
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

/** Host with the skill registry, the settings provider, and the Experts service. */
async function setup(): Promise<Context> {
  const ctx = new Context()
  await ctx.plugin(SessionStore)
  await ctx.plugin(SkillRegistry)
  await ctx.plugin(MemorySettings)
  await ctx.plugin(Experts)
  return ctx
}

/** Promote the named skills so the roster under test is non-empty. */
async function enable(ctx: Context, names: readonly string[], teams: Record<string, string> = {}): Promise<void> {
  await ctx.settings.update(EXPERT_SETTINGS_NAMESPACE, { enabled: [...names], aliases: {}, teams })
}

/** A model-invocable runtime skill, registered on the host. */
function registerSkill(ctx: Context, name: string, description: string, extra: Record<string, unknown> = {}): void {
  ctx.skills.register({ name, description, source: 'runtime', content: 'body', ...extra })
}

describe('experts service', () => {
  it('lists nothing before any skill is promoted', async () => {
    const ctx = await setup()
    registerSkill(ctx, 'security-review', 'review security')

    expect(await ctx.experts.list()).toEqual([])
    expect(await ctx.experts.get('security-review')).toBeUndefined()
  })

  it('lists promoted model-invocable skills as experts in catalog order', async () => {
    const ctx = await setup()
    registerSkill(ctx, 'security-review', 'review security', { whenToUse: 'when security matters' })
    registerSkill(ctx, 'human-only', 'humans only', { invocation: { modelInvocable: false, userInvocable: true } })
    registerSkill(ctx, 'z-last', 'last in catalog')
    await enable(ctx, ['z-last', 'security-review'])

    expect(await ctx.experts.list()).toEqual([
      { name: 'security-review', description: 'review security', whenToUse: 'when security matters', provider: 'runtime' },
      { name: 'z-last', description: 'last in catalog', provider: 'runtime' },
    ])
  })

  it('keeps an un-promoted model-invocable skill out of the roster', async () => {
    const ctx = await setup()
    registerSkill(ctx, 'security-review', 'review security')
    registerSkill(ctx, 'not-favorite', 'not promoted yet')

    await enable(ctx, ['security-review'])

    expect((await ctx.experts.list()).map(entry => entry.name)).toEqual(['security-review'])
  })

  it('applies the team label as the division for pack-promoted experts', async () => {
    const ctx = await setup()
    registerSkill(ctx, 'api-security', 'API security')
    registerSkill(ctx, 'code-audit', 'Code audit')
    await enable(ctx, ['api-security', 'code-audit'], { 'api-security': '逆向安全团', 'code-audit': '逆向安全团' })

    const [first, second] = await ctx.experts.list()
    expect(first?.division).toBe('逆向安全团')
    expect(second?.division).toBe('逆向安全团')
  })

  it('keeps the catalog division absent for a promoted skill without one', async () => {
    const ctx = await setup()
    registerSkill(ctx, 'security-review', 'review security')
    await enable(ctx, ['security-review'])

    const [expert] = await ctx.experts.list()
    expect(expert?.division).toBeUndefined()
  })

  it('keeps provider resource bases on listed experts', async () => {
    const ctx = await setup()
    registerSkill(ctx, 'file-expert', 'file expert', { resourceBase: { kind: 'directory', path: '/tmp' } })
    await enable(ctx, ['file-expert'])

    expect(await ctx.experts.list()).toEqual([
      { name: 'file-expert', description: 'file expert', provider: 'runtime', resourceBase: { kind: 'directory', path: '/tmp' } },
    ])
  })

  it('resolves one promoted expert with its full skill body', async () => {
    const ctx = await setup()
    registerSkill(ctx, 'security-review', 'review security', { content: 'full body' })
    await enable(ctx, ['security-review'])

    expect(await ctx.experts.get('security-review')).toEqual({
      name: 'security-review',
      description: 'review security',
      provider: 'runtime',
      content: 'full body',
    })
  })

  it('refuses a name that is unknown, not model-invocable, or not promoted', async () => {
    const ctx = await setup()
    registerSkill(ctx, 'human-only', 'humans only', { invocation: { modelInvocable: false, userInvocable: true } })
    await enable(ctx, ['human-only', 'not-registered'])

    // human-only is enabled but not model-invocable; not-registered is enabled
    // but absent from the catalog; a plain unknown name is neither.
    expect(await ctx.experts.get('human-only')).toBeUndefined()
    expect(await ctx.experts.get('not-registered')).toBeUndefined()
    expect(await ctx.experts.get('unknown')).toBeUndefined()
  })

  it('renders the shared persona framing', async () => {
    const ctx = await setup()
    const frame = ctx.experts.frame({ name: 'security-review', description: 'review security', provider: 'runtime' })
    expect(frame).toContain('"security-review" expert')
    expect(frame).toContain('review security')
    expect(frame).toContain('take priority')
  })

  it('derives the active expert from a session log', async () => {
    const ctx = await setup()
    expect(ctx.experts.active({ events: [] })).toBeUndefined()
    expect(ctx.experts.active({
      events: [{ type: 'expert/selected', seq: 0, time: 0, data: { expert: 'security-review' } }],
    })).toBe('security-review')
  })

  it('derives the active team from a session log', async () => {
    const ctx = await setup()
    expect(ctx.experts.activeTeam({ events: [] })).toBeUndefined()
    expect(ctx.experts.activeTeam({
      events: [{ type: 'expert/team-selected', seq: 0, time: 0, data: { team: '逆向安全团' } }],
    })).toBe('逆向安全团')
    expect(ctx.experts.activeTeam({
      events: [{ type: 'expert/team-selected', seq: 0, time: 0, data: { team: null } }],
    })).toBeNull()
  })

  it('re-emits expert/selected log events as ctx events', async () => {
    const ctx = await setup()
    const session = ctx.sessions.create(SessionId('s-reemit'))
    const heard: [SessionId, string | null][] = []
    ctx.on('expert/selected', (sessionId, expert) => {
      heard.push([sessionId, expert])
    })
    session.append('expert/selected', { expert: 'security-review' })
    expect(heard).toEqual([[session.id, 'security-review']])
    session.append('expert/selected', { expert: null })
    expect(heard).toEqual([[session.id, 'security-review'], [session.id, null]])
    session.append('turn/start', { turn: 1 })
    expect(heard).toHaveLength(2)
  })

  it('re-emits expert/team-selected log events as ctx events', async () => {
    const ctx = await setup()
    const session = ctx.sessions.create(SessionId('s-team-reemit'))
    const heard: [SessionId, string | null][] = []
    ctx.on('expert/team-selected', (sessionId, team) => {
      heard.push([sessionId, team])
    })
    session.append('expert/team-selected', { team: '逆向安全团' })
    expect(heard).toEqual([[session.id, '逆向安全团']])
    session.append('expert/team-selected', { team: null })
    expect(heard).toEqual([[session.id, '逆向安全团'], [session.id, null]])
    session.append('turn/start', { turn: 1 })
    expect(heard).toHaveLength(2)
  })

  it('registers the expert settings namespace when a settings provider is composed', async () => {
    const ctx = await setup()

    // The schema defaults are the resolved values while the user document is
    // empty: no promoted experts, no aliases, no teams.
    expect(ctx.settings.get(EXPERT_SETTINGS_NAMESPACE)).toEqual({ enabled: [], aliases: {}, teams: {} })
    // The namespace is writable by configuration clients.
    await ctx.settings.update(EXPERT_SETTINGS_NAMESPACE, {
      enabled: ['security-review'],
      aliases: { 'security-review': '安全审计专家' },
      teams: { 'security-review': '安全团队' },
    })
    expect(ctx.settings.get(EXPERT_SETTINGS_NAMESPACE)).toEqual({
      enabled: ['security-review'],
      aliases: { 'security-review': '安全审计专家' },
      teams: { 'security-review': '安全团队' },
    })
  })
})
