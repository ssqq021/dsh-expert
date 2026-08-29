/**
 * The settings experts-tab controller: the promoted roster comes from the
 * session-less expert.catalog wire face (already filtered host-side to the
 * user's converted experts), the display aliases from settings.describe, and
 * rename/remove write through settings.mutate with the same revision fence
 * and busy guard as the seat — minus any adoption or toggle path, since the
 * roster is curated (promote/demote happens through the model's
 * manage_experts tool or the settings surface).
 */

import { describe, expect, it } from 'vitest'
import type { IApiClient } from '@deepseek-ai/dsh-api-remotes/client'
import { EXPERT_SETTINGS_NS } from '../src/client/seat-store.ts'
import type { ExpertOption } from '../src/client/seat-store.ts'
import { SettingsExpertsTabController } from '../src/client/settings-tab-store.ts'

const ROSTER: ExpertOption[] = [
  { name: 'security-review', description: '代码安全审计', division: '安全' },
  { name: 'first-principles', description: '第一性原理分析' },
]

interface FakeOptions {
  roster?: readonly ExpertOption[]
  aliases?: Readonly<Record<string, string>>
  /** The full stored `enabled` list; defaults to the roster names. */
  enabled?: readonly string[]
  failCatalog?: string
  failCatalogWith?: Error
  failDescribe?: string
  failDescribeWith?: Error
  failMutate?: string
  failMutateWith?: Error
  missingNamespace?: boolean
}

/** A client whose catalog, aliases, and failure modes the test controls. */
function fakeApi(options: FakeOptions = {}) {
  const calls: string[] = []
  let aliases: Record<string, string> = { ...(options.aliases ?? {}) }
  let enabled: string[] = [...(options.enabled ?? [...(options.roster ?? [])].map(entry => entry.name))]
  let revision = 7
  const view = () => ({
    ns: EXPERT_SETTINGS_NS,
    schema: {},
    value: { enabled: [...enabled], aliases: { ...aliases }, teams: {} },
    applies: 'live' as const,
    secrets: [],
    revision,
  })
  const api: IApiClient = {
    experts: {
      catalog: () => {
        calls.push('catalog')
        if (options.failCatalogWith !== undefined) return Promise.reject(options.failCatalogWith)
        if (options.failCatalog !== undefined) {
          return Promise.resolve({ rpcId: 'r', result: { ok: false as const, error: { code: 'internal', message: options.failCatalog, details: {} } } })
        }
        return Promise.resolve({ rpcId: 'r', result: { ok: true as const, value: { experts: [...(options.roster ?? [])] } } })
      },
    },
    settings: {
      describe: () => {
        calls.push('describe')
        if (options.failDescribeWith !== undefined) return Promise.reject(options.failDescribeWith)
        if (options.failDescribe !== undefined) {
          return Promise.resolve({ rpcId: 'r', result: { ok: false as const, error: { code: 'internal', message: options.failDescribe, details: {} } } })
        }
        return Promise.resolve({
          rpcId: 'r',
          result: {
            ok: true as const,
            value: {
              writable: true,
              hasDocument: true,
              namespaces: options.missingNamespace === true ? [] : [view()],
            },
          },
        })
      },
      mutate: (payload: { ops: { op: string; path: string[]; value: unknown }[]; expectedRevision?: number }) => {
        calls.push(`mutate:${payload.expectedRevision}:${JSON.stringify(payload.ops)}`)
        if (options.failMutateWith !== undefined) return Promise.reject(options.failMutateWith)
        if (options.failMutate !== undefined) {
          return Promise.resolve({ rpcId: 'r', result: { ok: false as const, error: { code: 'internal', message: options.failMutate, details: {} } } })
        }
        const first = payload.ops[0]!
        if (first.path[0] === 'aliases') aliases = { ...(first.value as Record<string, string>) }
        if (first.path[0] === 'enabled') enabled = [...(first.value as string[])]
        revision += 1
        return Promise.resolve({ rpcId: 'r', result: { ok: true as const, value: view() } })
      },
    },
  } as unknown as IApiClient
  return {
    api,
    calls,
    /** Simulate an external settings edit (the manage_experts tool) between actions. */
    setAliases: (next: Readonly<Record<string, string>>) => { aliases = { ...next } },
  }
}

describe('SettingsExpertsTabController', () => {
  it('loads the promoted roster and the display aliases together', async () => {
    const { api, calls } = fakeApi({ roster: ROSTER, aliases: { 'security-review': '安全审计专家' } })
    const controller = new SettingsExpertsTabController(api)

    await controller.load()

    const state = controller.store.getSnapshot()
    expect(state.roster).toEqual(ROSTER)
    expect(state.aliases).toEqual({ 'security-review': '安全审计专家' })
    expect(state.loaded).toBe(true)
    expect(state.error).toBeNull()
    expect(calls).toEqual(['catalog', 'describe'])
  })

  it('treats a missing expert namespace as no aliases', async () => {
    const { api } = fakeApi({ roster: ROSTER, missingNamespace: true })
    const controller = new SettingsExpertsTabController(api)

    await controller.load()

    const state = controller.store.getSnapshot()
    expect(state.aliases).toEqual({})
    expect(state.roster).toEqual(ROSTER)
  })

  it('surfaces a refused catalog read and still marks the tab loaded', async () => {
    const { api } = fakeApi({ failCatalog: 'catalog exploded' })
    const controller = new SettingsExpertsTabController(api)

    await controller.load()

    const state = controller.store.getSnapshot()
    expect(state.error).toBe('catalog exploded')
    expect(state.loaded).toBe(true)
    expect(state.roster).toEqual([])
  })

  it('surfaces a transport rejection while loading the catalog', async () => {
    const { api } = fakeApi({ failCatalogWith: new Error('network down') })
    const controller = new SettingsExpertsTabController(api)

    await controller.load()

    expect(controller.store.getSnapshot().error).toBe('network down')
  })

  it('keeps the previous roster when a later load only fails the catalog', async () => {
    const options: FakeOptions = { roster: ROSTER }
    const { api } = fakeApi(options)
    const controller = new SettingsExpertsTabController(api)
    await controller.load()

    options.failCatalog = 'catalog exploded'
    await controller.load()

    const state = controller.store.getSnapshot()
    expect(state.roster).toEqual(ROSTER)
    expect(state.error).toBe('catalog exploded')
  })

  it('reports a refused settings read on load', async () => {
    const { api } = fakeApi({ failDescribe: 'settings gone' })
    const controller = new SettingsExpertsTabController(api)

    await controller.load()

    const state = controller.store.getSnapshot()
    expect(state.error).toBe('settings gone')
    expect(state.loaded).toBe(true)
  })

  it('surfaces a settings transport rejection on load', async () => {
    const { api } = fakeApi({ roster: ROSTER, failDescribeWith: new Error('settings wire broke') })
    const controller = new SettingsExpertsTabController(api)

    await controller.load()

    const state = controller.store.getSnapshot()
    expect(state.error).toBe('settings wire broke')
    expect(state.roster).toEqual(ROSTER)
  })

  it('sets one display alias through the settings namespace', async () => {
    const { api, calls } = fakeApi({ aliases: { 'security-review': '旧名' } })
    const controller = new SettingsExpertsTabController(api)
    await controller.load()

    await controller.setAlias('security-review', '安全审计专家')

    const state = controller.store.getSnapshot()
    expect(state.aliases).toEqual({ 'security-review': '安全审计专家' })
    expect(state.error).toBeNull()
    expect(calls).toContain('mutate:7:[{"op":"set","path":["aliases"],"value":{"security-review":"安全审计专家"}}]')
  })

  it('clears a display alias with a blank value and trims whitespace', async () => {
    const { api, calls } = fakeApi({ aliases: { 'security-review': '安全审计专家' } })
    const controller = new SettingsExpertsTabController(api)
    await controller.load()

    await controller.setAlias('security-review', '   ')

    expect(controller.store.getSnapshot().aliases).toEqual({})
    expect(calls).toContain('mutate:7:[{"op":"set","path":["aliases"],"value":{}}]')
  })

  it('surfaces a rejected rename and clears busy', async () => {
    const { api } = fakeApi({ failMutate: 'settings-rejected' })
    const controller = new SettingsExpertsTabController(api)
    await controller.load()

    await controller.setAlias('security-review', '新名')

    const state = controller.store.getSnapshot()
    expect(state.error).toBe('settings-rejected')
    expect(state.aliases).toEqual({})
    expect(state.busy).toBe(false)
  })

  it('surfaces a rename transport rejection', async () => {
    const { api } = fakeApi({ failMutateWith: new Error('wire broke') })
    const controller = new SettingsExpertsTabController(api)
    await controller.load()

    await controller.setAlias('security-review', '新名')

    const state = controller.store.getSnapshot()
    expect(state.error).toBe('wire broke')
    expect(state.busy).toBe(false)
  })

  it('removes one expert from the roster through the settings namespace', async () => {
    const { api, calls } = fakeApi({ roster: ROSTER })
    const controller = new SettingsExpertsTabController(api)
    await controller.load()

    await controller.removeExpert('security-review')

    const state = controller.store.getSnapshot()
    expect(state.roster.map(entry => entry.name)).toEqual(['first-principles'])
    expect(state.error).toBeNull()
    expect(calls).toContain('mutate:7:[{"op":"set","path":["enabled"],"value":["first-principles"]}]')
  })

  it('keeps enabled names invisible in the deployment view when removing', async () => {
    const { api, calls } = fakeApi({
      roster: ROSTER,
      enabled: ['security-review', 'first-principles', 'preset-only-skill'],
    })
    const controller = new SettingsExpertsTabController(api)
    await controller.load()

    await controller.removeExpert('security-review')

    // The visible roster row is gone, but the removal rewrote the FULL stored
    // enabled list: the name enabled yet invisible in this deployment view
    // (mounted by another preset) survives instead of being silently demoted.
    const state = controller.store.getSnapshot()
    expect(state.roster.map(entry => entry.name)).toEqual(['first-principles'])
    expect(calls).toContain(
      'mutate:7:[{"op":"set","path":["enabled"],"value":["first-principles","preset-only-skill"]}]',
    )
  })

  it('surfaces a rejected remove and keeps the roster', async () => {
    const { api } = fakeApi({ roster: ROSTER, failMutate: 'settings-rejected' })
    const controller = new SettingsExpertsTabController(api)
    await controller.load()

    await controller.removeExpert('security-review')

    const state = controller.store.getSnapshot()
    expect(state.error).toBe('settings-rejected')
    expect(state.roster).toEqual(ROSTER)
    expect(state.busy).toBe(false)
  })

  it('refuses a rename while a remove is in flight', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    const calls: string[] = []
    const controller = new SettingsExpertsTabController({
      settings: {
        mutate: (payload: { ops: { value: unknown }[] }) => {
          calls.push(`mutate:${JSON.stringify(payload.ops)}`)
          return gate.then(() => ({ rpcId: 'r', result: { ok: true as const, value: { revision: 8 } } }))
        },
      },
    } as unknown as IApiClient)

    const first = controller.removeExpert('a')
    const second = controller.setAlias('a', '新名')
    expect(calls).toHaveLength(1)
    release()
    await first
    await second
    expect(calls).toHaveLength(1)
  })

  it('re-reads the roster and aliases on a pushed settings change (promote/demote refresh)', async () => {
    const { api, setAliases } = fakeApi({ aliases: {} })
    const controller = new SettingsExpertsTabController(api)
    await controller.load()

    // The model's manage_experts tool renamed one expert; the apply re-calls
    // load() on the pushed document-updated event.
    setAliases({ 'security-review': '外部改名' })
    await controller.load()

    expect(controller.store.getSnapshot().aliases).toEqual({ 'security-review': '外部改名' })
  })

  it('surfaces a refused refresh through load', async () => {
    const { api } = fakeApi({ failDescribe: 'settings gone' })
    const controller = new SettingsExpertsTabController(api)
    await controller.load()

    await controller.load()

    expect(controller.store.getSnapshot().error).toBe('settings gone')
  })
})
