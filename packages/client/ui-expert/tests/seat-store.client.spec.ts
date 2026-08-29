/**
 * The expert-seat controller: the roster (the session's promoted experts,
 * filtered host-side) and the display aliases come from two wire faces
 * (expert.list + settings.describe), the pick writes through expert.select,
 * and one busy flag suppresses concurrent actions. The ACTIVE expert is the
 * session summary's field, so the store never carries it; the grouping/search
 * helpers are pure derivations over the same snapshot.
 */

import { describe, expect, it } from 'vitest'
import type { IApiClient } from '@deepseek-ai/dsh-api-remotes/client'
import type { SessionId } from '@deepseek-ai/dsh-client-runtime/client'
import {
  EXPERT_SETTINGS_NS, ExpertSeatController, groupRoster, matchesQuery, messageOf, aliasesOf, enabledOf,
} from '../src/client/seat-store.ts'
import type { ExpertOption } from '../src/client/seat-store.ts'

const SID = 's1' as SessionId

const ROSTER: ExpertOption[] = [
  { name: 'security-review', description: '代码安全审计', division: '安全' },
  { name: 'first-principles', description: '第一性原理分析' },
  { name: 'malware-analysis', description: '恶意样本分析', division: '安全' },
]

interface FakeOptions {
  roster?: readonly ExpertOption[]
  aliases?: Readonly<Record<string, string>>
  /** Whether the session's composition mounts tool-expert; defaults to true. */
  available?: boolean
  failList?: string
  failListWith?: Error
  failDescribe?: string
  failDescribeWith?: Error
  failSelect?: string
  failSelectWith?: Error
  missingNamespace?: boolean
}

/** A client whose roster, aliases, and failure modes the test controls. */
function fakeApi(options: FakeOptions = {}) {
  const calls: string[] = []
  let aliases: Record<string, string> = { ...(options.aliases ?? {}) }
  const view = () => ({
    ns: EXPERT_SETTINGS_NS,
    schema: {},
    value: { enabled: [], aliases: { ...aliases }, teams: {} },
    applies: 'live' as const,
    secrets: [],
    revision: 7,
  })
  const api: IApiClient = {
    experts: {
      list: () => {
        calls.push('list')
        if (options.failListWith !== undefined) return Promise.reject(options.failListWith)
        if (options.failList !== undefined) {
          return Promise.resolve({ rpcId: 'r', result: { ok: false as const, error: { code: 'internal', message: options.failList, details: {} } } })
        }
        return Promise.resolve({ rpcId: 'r', result: { ok: true as const, value: { experts: [...(options.roster ?? [])], available: options.available ?? true } } })
      },
      select: (payload: { expert: string | null }) => {
        calls.push(`select:${payload.expert}`)
        if (options.failSelectWith !== undefined) return Promise.reject(options.failSelectWith)
        if (options.failSelect !== undefined) {
          return Promise.resolve({ rpcId: 'r', result: { ok: false as const, error: { code: 'internal', message: options.failSelect, details: {} } } })
        }
        return Promise.resolve({ rpcId: 'r', result: { ok: true as const, value: { expert: payload.expert } } })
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
    },
  } as unknown as IApiClient
  return {
    api,
    calls,
    /** Simulate an external alias edit (the settings tab) between actions. */
    setAliases: (next: Readonly<Record<string, string>>) => {
      aliases = { ...next }
    },
  }
}

describe('ExpertSeatController', () => {
  it('loads the roster and the display aliases together', async () => {
    const { api, calls } = fakeApi({ roster: ROSTER, aliases: { 'security-review': '安全审计专家' } })
    const controller = new ExpertSeatController(api, SID)

    await controller.load()

    const state = controller.store.getSnapshot()
    expect(state.roster).toEqual(ROSTER)
    expect(state.aliases).toEqual({ 'security-review': '安全审计专家' })
    expect(state.loaded).toBe(true)
    expect(state.error).toBeNull()
    expect(calls).toEqual(['list', 'describe'])
  })

  it('carries the host-reported availability flag', async () => {
    const { api } = fakeApi({ roster: ROSTER, available: false })
    const controller = new ExpertSeatController(api, SID)

    await controller.load()

    expect(controller.store.getSnapshot().available).toBe(false)
  })

  it('treats a missing expert namespace as no aliases', async () => {
    const { api } = fakeApi({ roster: ROSTER, missingNamespace: true })
    const controller = new ExpertSeatController(api, SID)

    await controller.load()

    const state = controller.store.getSnapshot()
    expect(state.aliases).toEqual({})
    expect(state.roster).toEqual(ROSTER)
  })

  it('surfaces a refused roster read and still marks the seat loaded', async () => {
    const { api } = fakeApi({ failList: 'roster exploded' })
    const controller = new ExpertSeatController(api, SID)

    await controller.load()

    const state = controller.store.getSnapshot()
    expect(state.error).toBe('roster exploded')
    expect(state.loaded).toBe(true)
    expect(state.roster).toEqual([])
  })

  it('surfaces a transport rejection while loading the roster', async () => {
    const { api } = fakeApi({ failListWith: new Error('network down') })
    const controller = new ExpertSeatController(api, SID)

    await controller.load()

    expect(controller.store.getSnapshot().error).toBe('network down')
  })

  it('keeps the previous roster when a later load only fails the roster', async () => {
    const options: FakeOptions = { roster: ROSTER }
    const { api } = fakeApi(options)
    const controller = new ExpertSeatController(api, SID)
    await controller.load()

    options.failList = 'roster exploded'
    await controller.load()

    const state = controller.store.getSnapshot()
    expect(state.roster).toEqual(ROSTER)
    expect(state.error).toBe('roster exploded')
  })

  it('reports a refused settings read on load', async () => {
    const { api } = fakeApi({ failDescribe: 'settings gone' })
    const controller = new ExpertSeatController(api, SID)

    await controller.load()

    const state = controller.store.getSnapshot()
    expect(state.error).toBe('settings gone')
    expect(state.loaded).toBe(true)
  })

  it('surfaces a settings transport rejection on load', async () => {
    const { api } = fakeApi({ roster: ROSTER, failDescribeWith: new Error('settings wire broke') })
    const controller = new ExpertSeatController(api, SID)

    await controller.load()

    const state = controller.store.getSnapshot()
    expect(state.error).toBe('settings wire broke')
    expect(state.roster).toEqual(ROSTER)
  })

  it('selects one expert for the session', async () => {
    const { api, calls } = fakeApi()
    const controller = new ExpertSeatController(api, SID)

    await controller.select('security-review')

    expect(calls).toEqual(['select:security-review'])
    expect(controller.store.getSnapshot().busy).toBe(false)
    expect(controller.store.getSnapshot().error).toBeNull()
  })

  it('exits the active expert with null', async () => {
    const { api, calls } = fakeApi()
    const controller = new ExpertSeatController(api, SID)

    await controller.select(null)

    expect(calls).toEqual(['select:null'])
  })

  it('ignores a second select while one is in flight', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    const calls: string[] = []
    const controller = new ExpertSeatController({
      experts: {
        select: (payload: { expert: string | null }) => {
          calls.push(`select:${payload.expert}`)
          return gate.then(() => ({ rpcId: 'r', result: { ok: true as const, value: { expert: payload.expert } } }))
        },
      },
    } as unknown as IApiClient, SID)

    const first = controller.select('a')
    const second = controller.select('b')
    expect(calls).toEqual(['select:a'])
    release()
    await first
    await second
    expect(calls).toEqual(['select:a'])
  })

  it('surfaces a rejected select and clears busy', async () => {
    const { api } = fakeApi({ failSelect: 'expert-not-found' })
    const controller = new ExpertSeatController(api, SID)

    await controller.select('nope')

    const state = controller.store.getSnapshot()
    expect(state.error).toBe('expert-not-found')
    expect(state.busy).toBe(false)
  })

  it('surfaces a transport rejection on select', async () => {
    const { api } = fakeApi({ failSelectWith: new Error('wire broke') })
    const controller = new ExpertSeatController(api, SID)

    await controller.select('nope')

    expect(controller.store.getSnapshot().error).toBe('wire broke')
  })

  it('re-reads the roster and aliases on a pushed settings change (promote/demote refresh)', async () => {
    const { api, setAliases } = fakeApi({ roster: ROSTER, aliases: {} })
    const controller = new ExpertSeatController(api, SID)
    await controller.load()

    // The settings tab renamed one expert; the apply re-calls load() on the
    // pushed document-updated event, so the roster follows a demote too.
    setAliases({ 'security-review': '安全审计专家' })
    await controller.load()

    const state = controller.store.getSnapshot()
    expect(state.aliases).toEqual({ 'security-review': '安全审计专家' })
    expect(state.roster).toEqual(ROSTER)
  })

  it('surfaces a refused refresh through load', async () => {
    const { api } = fakeApi({ failDescribe: 'settings gone' })
    const controller = new ExpertSeatController(api, SID)
    await controller.load()

    await controller.load()

    expect(controller.store.getSnapshot().error).toBe('settings gone')
  })
})

describe('aliasesOf', () => {
  it('pulls the non-empty display aliases from a settings view', () => {
    expect(aliasesOf({ value: { aliases: { a: '别名', b: '  ', c: 42 } } } as never)).toEqual({ a: '别名' })
  })

  it('returns {} for a missing or malformed aliases section', () => {
    expect(aliasesOf({ value: {} } as never)).toEqual({})
    expect(aliasesOf({ value: { aliases: 'nope' } } as never)).toEqual({})
  })
})

describe('enabledOf', () => {
  it('pulls the string entries of the stored enabled list', () => {
    expect(enabledOf({ value: { enabled: ['a', 'b', 42, null] } } as never)).toEqual(['a', 'b'])
  })

  it('returns [] for a missing or malformed enabled section', () => {
    expect(enabledOf({ value: {} } as never)).toEqual([])
    expect(enabledOf({ value: { enabled: 'nope' } } as never)).toEqual([])
  })
})

describe('groupRoster', () => {
  it('groups by division in first-appearance order with 通用 for absent divisions', () => {
    const { groups } = groupRoster(ROSTER, null)

    expect(groups.map(group => group.division)).toEqual(['安全', null])
    expect(groups[0]!.entries.map(entry => entry.name)).toEqual(['security-review', 'malware-analysis'])
    expect(groups[1]!.entries.map(entry => entry.name)).toEqual(['first-principles'])
  })

  it('filters to one division', () => {
    const { groups } = groupRoster(ROSTER, '安全')

    expect(groups).toEqual([{ division: '安全', entries: [ROSTER[0]!, ROSTER[2]!] }])
  })

  it('returns nothing for a roster with no entries', () => {
    const { groups } = groupRoster([], null)

    expect(groups).toEqual([])
  })
})

describe('matchesQuery', () => {
  it('matches the name case-insensitively', () => {
    expect(matchesQuery(ROSTER[0]!, 'SECURITY')).toBe(true)
  })

  it('matches the description case-insensitively', () => {
    expect(matchesQuery(ROSTER[0]!, '安全审计')).toBe(true)
  })

  it('rejects a query that matches neither', () => {
    expect(matchesQuery(ROSTER[0]!, '逆向')).toBe(false)
  })
})

describe('messageOf', () => {
  it('prefers an Error message', () => {
    expect(messageOf(new Error('boom'))).toBe('boom')
  })

  it('stringifies a non-Error rejection', () => {
    expect(messageOf(42)).toBe('42')
  })
})
