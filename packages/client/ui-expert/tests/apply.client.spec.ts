/**
 * Registration: one apply mounts the composer expert seat — the locale
 * namespace, the `conversation.input.expert` contribution (deferred until
 * conversation declares the slot), and the two live-state listeners: the
 * forwarded `expert/selected` event folds into the session summary, and a
 * pushed change to the `expert` settings namespace re-reads every live seat's
 * disabled list.
 */

import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, vi } from 'vitest'
import { SlotRegistry } from '@deepseek-ai/dsh-client-runtime/client'
import type { SessionId } from '@deepseek-ai/dsh-client-runtime/client'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { TestRemote, usePinnedBrowserLanguages } from '@deepseek-ai/dsh-client-test-runtime'
import { apply, inject } from '@deepseek-ai/dsh-client-ui-expert/client'
import { apply as nodeApply } from '../src/index.ts'
import { ExpertSeat } from '../src/client/ExpertSeat.tsx'
import type { ExpertSeatInjected } from '../src/client/ExpertSeat.tsx'
import { SettingsExpertsTab } from '../src/client/SettingsExpertsTab.tsx'
import type { SettingsExpertsTabInjected } from '../src/client/SettingsExpertsTab.tsx'
import { EXPERT_SETTINGS_NS } from '../src/client/seat-store.ts'

// The service reads its initial locale from the browser; these specs assert
// the shipped Chinese copy, so they state the browser they assume.
usePinnedBrowserLanguages('zh-CN')

const SID = 's1' as SessionId

async function bench() {
  const ctx = new Context()
  await ctx.plugin(SlotRegistry).await()
  const locale = new LocaleRuntime(ctx)
  ctx.provide('locale', locale)
  // Forwarded host events reach the plugin's `$on` listeners through the same
  // `$dispatch` handoff the connection sink makes.
  new TestRemote(ctx)
  const calls: string[] = []
  let disabled: string[] = []
  let revision = 3
  const expertView = () => ({
    ns: EXPERT_SETTINGS_NS,
    schema: {},
    value: { disabled: [...disabled] },
    applies: 'live' as const,
    secrets: [],
    revision,
  })
  const api = {
    experts: {
      list: () => {
        calls.push('list')
        return Promise.resolve({
          rpcId: 'r',
          result: {
            ok: true as const,
            value: {
              experts: [
                { name: 'security-review', description: '代码安全审计', division: '安全' },
                { name: 'first-principles', description: '第一性原理分析' },
              ],
            },
          },
        })
      },
      catalog: () => {
        calls.push('catalog')
        return Promise.resolve({
          rpcId: 'r',
          result: {
            ok: true as const,
            value: {
              experts: [
                { name: 'security-review', description: '代码安全审计', division: '安全' },
                { name: 'first-principles', description: '第一性原理分析' },
              ],
            },
          },
        })
      },
      select: (payload: { sessionId: SessionId; expert: string | null }) => {
        calls.push(`select:${payload.expert}`)
        return Promise.resolve({ rpcId: 'r', result: { ok: true as const, value: { expert: payload.expert } } })
      },
    },
    settings: {
      describe: () => {
        calls.push('describe')
        return Promise.resolve({
          rpcId: 'r',
          result: {
            ok: true as const,
            value: {
              writable: true,
              hasDocument: true,
              namespaces: [expertView()],
            },
          },
        })
      },
      mutate: (payload: { ops: { path: string[]; value: unknown }[] }) => {
        calls.push('mutate')
        disabled = (payload.ops[0]!.value as string[]).slice()
        revision += 1
        return Promise.resolve({ rpcId: 'r', result: { ok: true as const, value: expertView() } })
      },
    },
  }
  ctx.provide('connection', { api } as never)
  // The apply's inject list names `sessions` (the live-state listeners read
  // it), so every test mounts a double that records `expert` per row.
  const sessions: { current: string; byId: Record<string, { id: string; expert?: string }> } = {
    current: 's1',
    byId: { s1: { id: 's1' } },
  }
  ctx.provide('sessions', sessionsDouble(sessions) as never)
  return { ctx, slots: ctx.get('slots') as SlotRegistry, locale, calls, sessions }
}

/** A sessions double whose rows record `expert` and notify on change. */
function sessionsDouble(state: { current?: string; byId: Record<string, { id: string; expert?: string }> }) {
  const listeners = new Set<() => void>()
  return {
    list: {
      getSnapshot: () => state,
      subscribe: (fn: () => void) => {
        listeners.add(fn)
        return () => listeners.delete(fn)
      },
    },
    noteExpert: (sessionId: string, expert: string | null) => {
      const summary = state.byId[sessionId]
      if (summary === undefined || summary.expert === expert) return
      if (expert === null) delete summary.expert
      else summary.expert = expert
      for (const fn of listeners) fn()
    },
    notify: () => { for (const fn of listeners) fn() },
  }
}

function declareSeat(slots: SlotRegistry): () => void {
  return slots.register({
    name: 'root',
    children: { 'conversation.input.expert': { kind: 'single', scope: 'session' } },
  } as never, () => null)
}

function declarePluginsTab(slots: SlotRegistry): () => void {
  return slots.register({
    name: 'root',
    children: { 'settings.plugins.tab': { kind: 'list', scope: 'root' } },
  } as never, () => null)
}

describe('ui-expert apply', () => {
  it('declares every service it binds', () => {
    expect(inject).toEqual(['slots', 'locale', 'connection', 'remote', 'sessions'])
  })

  it('node-half apply is an intentional no-op', () => {
    expect(() => { nodeApply() }).not.toThrow()
  })

  it('registers the seat once conversation declares the slot, and drops it on disposal', async () => {
    const { ctx, slots } = await bench()
    const fiber = ctx.plugin({ inject: [...inject], apply })
    await fiber.await()
    expect(slots.entries('conversation.input.expert')).toHaveLength(0)

    const declare = declareSeat(slots)
    await vi.waitFor(() => { expect(slots.entries('conversation.input.expert')).toHaveLength(1) })

    const entry = slots.entries('conversation.input.expert')[0]!
    expect(entry.component).toBe(ExpertSeat)
    expect(entry.locale).toBe('expert')

    await fiber.dispose()
    expect(slots.entries('conversation.input.expert')).toHaveLength(0)
    declare()
  })

  it('registers into a declaration that arrives after apply', async () => {
    const { ctx, slots } = await bench()
    await ctx.plugin({ inject: [...inject], apply }).await()

    declareSeat(slots)

    await vi.waitFor(() => { expect(slots.entries('conversation.input.expert')).toHaveLength(1) })
  })

  it('registers the Chinese dictionaries under the expert namespace', async () => {
    const { ctx, slots, locale } = await bench()
    await ctx.plugin({ inject: [...inject], apply }).await()
    declareSeat(slots)
    await vi.waitFor(() => { expect(slots.entries('conversation.input.expert')).toHaveLength(1) })
    locale.setLocale('zh')

    expect(locale.bind('expert')('seat')).toBe('专家')
    expect(locale.bind('expert')('exit')).toBe('退出专家')
  })

  it('hands each session its own controller-backed seat face', async () => {
    const { ctx, slots } = await bench()
    declareSeat(slots)
    await ctx.plugin({ inject: [...inject], apply }).await()

    const entry = slots.entries('conversation.input.expert')[0]!
    const face = (entry.inject as unknown as (sessionId: SessionId) => ExpertSeatInjected)

    const s1 = face(SID)
    const s1again = face(SID)
    const s2 = face('s2' as SessionId)

    expect(s1.hooks.expertSeat).toBe(s1again.hooks.expertSeat)
    expect(s1.hooks.expertSeat).not.toBe(s2.hooks.expertSeat)
  })

  it('loads the roster and routes picks through the session RPC', async () => {
    const { ctx, slots, calls } = await bench()
    declareSeat(slots)
    await ctx.plugin({ inject: [...inject], apply }).await()

    const face = (slots.entries('conversation.input.expert')[0]!
      .inject as unknown as (sessionId: SessionId) => ExpertSeatInjected)(SID)
    await face.load()

    const state = face.hooks.expertSeat.getSnapshot()
    expect(state.roster.map(entry => entry.name)).toEqual(['security-review', 'first-principles'])

    await face.select('security-review')
    await face.select(null)

    expect(calls).toContain('select:security-review')
    expect(calls).toContain('select:null')
  })

  it('folds a forwarded expert/selected event into the session summary', async () => {
    const { ctx, slots, sessions } = await bench()
    declareSeat(slots)
    await ctx.plugin({ inject: [...inject], apply }).await()

    ctx.remote.$dispatch('expert/selected', ['s1', 'security-review'])

    expect(sessions.byId['s1']!.expert).toBe('security-review')

    ctx.remote.$dispatch('expert/selected', ['s1', null])

    expect(sessions.byId['s1']!.expert).toBeUndefined()
  })

  it('re-reads a live seat\'s disabled list when its namespace changes, and ignores others', async () => {
    const { ctx, slots, calls } = await bench()
    declareSeat(slots)
    await ctx.plugin({ inject: [...inject], apply }).await()
    const face = (slots.entries('conversation.input.expert')[0]!
      .inject as unknown as (sessionId: SessionId) => ExpertSeatInjected)(SID)
    await face.load()
    const before = calls.filter(call => call === 'describe').length

    ctx.remote.$dispatch('settings/document-updated', ['llm-deepseek', 1])
    await Promise.resolve()
    expect(calls.filter(call => call === 'describe')).toHaveLength(before)

    // The expert namespace change re-reads the live seat AND the settings tab
    // controller (both follow the same namespace).
    ctx.remote.$dispatch('settings/document-updated', [EXPERT_SETTINGS_NS, 1])
    await vi.waitFor(() => {
      expect(calls.filter(call => call === 'describe')).toHaveLength(before + 2)
    })
  })

  it('registers the settings 专家 tab once the Plugins section declares the tab slot, and drops it on disposal', async () => {
    const { ctx, slots } = await bench()
    const fiber = ctx.plugin({ inject: [...inject], apply })
    await fiber.await()
    expect(slots.entries('settings.plugins.tab')).toHaveLength(0)

    const declare = declarePluginsTab(slots)
    await vi.waitFor(() => { expect(slots.entries('settings.plugins.tab')).toHaveLength(1) })

    const entry = slots.entries('settings.plugins.tab')[0]!
    expect(entry.component).toBe(SettingsExpertsTab)
    expect(entry.locale).toBe('expert')
    expect(entry.options).toMatchObject({ id: 'experts', order: 20 })

    await fiber.dispose()
    expect(slots.entries('settings.plugins.tab')).toHaveLength(0)
    declare()
  })

  it('loads the deployment roster and routes removes through the expert namespace', async () => {
    const { ctx, slots, calls } = await bench()
    declarePluginsTab(slots)
    await ctx.plugin({ inject: [...inject], apply }).await()

    const face = (slots.entries('settings.plugins.tab')[0]!
      .inject as unknown as () => SettingsExpertsTabInjected)()
    await face.load()

    const state = face.hooks.expertsTab.getSnapshot()
    expect(state.roster.map(entry => entry.name)).toEqual(['security-review', 'first-principles'])

    await face.removeExpert('first-principles')

    expect(calls).toContain('catalog')
    expect(calls).toContain('mutate')
    expect(face.hooks.expertsTab.getSnapshot().roster.map(entry => entry.name)).toEqual(['security-review'])
  })

  it('refreshes the settings tab\'s disabled list when the expert namespace changes', async () => {
    const { ctx, slots, calls } = await bench()
    declarePluginsTab(slots)
    await ctx.plugin({ inject: [...inject], apply }).await()
    const face = (slots.entries('settings.plugins.tab')[0]!
      .inject as unknown as () => SettingsExpertsTabInjected)()
    await face.load()
    const before = calls.filter(call => call === 'describe').length

    ctx.remote.$dispatch('settings/document-updated', ['llm-deepseek', 1])
    await Promise.resolve()
    expect(calls.filter(call => call === 'describe')).toHaveLength(before)

    ctx.remote.$dispatch('settings/document-updated', [EXPERT_SETTINGS_NS, 1])
    await vi.waitFor(() => {
      expect(calls.filter(call => call === 'describe')).toHaveLength(before + 1)
    })
  })
})
