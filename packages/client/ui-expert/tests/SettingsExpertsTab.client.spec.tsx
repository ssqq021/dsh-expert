// @vitest-environment jsdom
/**
 * The Settings 专家 tab inside the Plugins section: the user's promoted expert
 * roster as a team-first surface — every roster division collapses into one
 * 专家团 card (team label + member count) that expands to the member cards
 * (display name (alias ?? skill name), Chinese summary, team/division tag, a
 * rename affordance that persists a display alias, and a remove action that
 * demotes the expert back to a plain skill); experts without a division stay
 * plain cards. Search flattens the roster to matching experts;
 * loading/error/retry cover the wire lifecycle. An empty roster shows a hint
 * that experts are created by converting skills in conversation.
 */

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { bindSnapshotSelector } from '@deepseek-ai/dsh-client-test-runtime'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-runtime/client'
import { SettingsExpertsTab } from '../src/client/SettingsExpertsTab.tsx'
import type { SettingsExpertsTabProps } from '../src/client/SettingsExpertsTab.tsx'
import type { SettingsExpertsTabState } from '../src/client/settings-tab-store.ts'
import { en, zh } from '../src/client/locales.ts'
import { ZH_SUMMARIES } from '../src/client/zh-summaries.ts'

afterEach(cleanup)

const ROSTER = [
  { name: 'api-security', description: 'Use for authorized security assessment of REST, GraphQL, WebSocket, or SOAP APIs.', division: '安全' },
  { name: 'first-principles', description: '第一性原理分析' },
  { name: 'malware-analysis', description: '恶意样本分析', division: '逆向安全团' },
]

const READY: SettingsExpertsTabState = {
  roster: ROSTER,
  aliases: {},
  enabled: ROSTER.map(entry => entry.name),
  error: null,
  busy: false,
  loaded: true,
}

function renderTab(state: Partial<SettingsExpertsTabState> = {}) {
  const store = createSnapshotStore<SettingsExpertsTabState>({ ...READY, ...state })
  const actions = {
    load: vi.fn(() => Promise.resolve()),
    setAlias: vi.fn(() => Promise.resolve()),
    removeExpert: vi.fn(() => Promise.resolve()),
  }
  render(<SettingsExpertsTab {...({
    ...actions,
    useExpertsTab: bindSnapshotSelector(store),
    t: (key: keyof typeof zh) => zh[key],
  } as unknown as SettingsExpertsTabProps)} />)
  return { actions, store }
}

/** Expand every team card so the member cards are visible. */
function expandTeams(): void {
  for (const team of ['安全', '逆向安全团']) {
    const card = screen.getByRole('button', { name: new RegExp(`^${team}`) })
    if (card.getAttribute('aria-expanded') === 'false') fireEvent.click(card)
  }
}

describe('SettingsExpertsTab', () => {
  it('renders the intro and loads once on mount', () => {
    const { actions } = renderTab()

    expect(screen.getByText(zh.intro)).toBeTruthy()
    expect(actions.load).toHaveBeenCalledTimes(1)
  })

  it('shows the loading line until the first read lands', () => {
    renderTab({ loaded: false })

    expect(screen.getByText(zh.loading)).toBeTruthy()
    expect(screen.queryByRole('searchbox')).toBeNull()
  })

  it('renders one collapsed team card per division plus plain cards', () => {
    renderTab()

    // The two divisions collapse into team cards carrying the member count;
    // the division-less expert renders as a plain card (通用 group).
    expect(screen.getByRole('button', { name: /^安全/ })).toBeTruthy()
    expect(screen.getByRole('button', { name: /^逆向安全团/ })).toBeTruthy()
    expect(screen.getByRole('group', { name: zh.general })).toBeTruthy()
    expect(screen.getByText('第一性原理分析')).toBeTruthy()
    // Members are hidden until their team card expands.
    expect(screen.queryAllByText('api-security')).toHaveLength(0)
    expect(screen.queryAllByText('malware-analysis')).toHaveLength(0)
  })

  it('expands a team card to the member cards with the Chinese summary and identity', () => {
    renderTab()
    expandTeams()

    // The known api-security summary is the bundled Chinese text; the unknown
    // first-principles falls back to its own description. The promoted pack
    // member carries its team label as the division.
    expect(screen.getByText(ZH_SUMMARIES['api-security']!)).toBeTruthy()
    expect(screen.getByText('第一性原理分析')).toBeTruthy()
    expect(screen.getAllByText('api-security').length).toBeGreaterThan(0)
    expect(screen.getByRole('group', { name: '安全' })).toBeTruthy()
    expect(screen.getByRole('group', { name: '逆向安全团' })).toBeTruthy()
    expect(screen.getByRole('group', { name: zh.general })).toBeTruthy()
  })

  it('shows the display alias when one is set, falling back to the skill name', () => {
    renderTab({ aliases: { 'api-security': 'API 安全审计专家' } })
    expandTeams()

    expect(screen.getByText('API 安全审计专家')).toBeTruthy()
    expect(screen.getByText('api-security')).toBeTruthy()
  })

  it('renames one expert: the edit row saves the alias through the controller', () => {
    const { actions } = renderTab()
    expandTeams()

    fireEvent.click(screen.getAllByRole('button', { name: zh.rename })[0]!)

    const input = screen.getByRole('textbox', { name: zh.renameHint })
    fireEvent.change(input, { target: { value: 'API 安全审计专家' } })
    fireEvent.click(screen.getByRole('button', { name: zh.save }))

    expect(actions.setAlias).toHaveBeenCalledWith('api-security', 'API 安全审计专家')
  })

  it('cancels a rename without writing', () => {
    const { actions } = renderTab()
    expandTeams()

    fireEvent.click(screen.getAllByRole('button', { name: zh.rename })[0]!)
    fireEvent.change(screen.getByRole('textbox', { name: zh.renameHint }), { target: { value: '改了一半' } })
    fireEvent.click(screen.getByRole('button', { name: zh.cancel }))

    expect(actions.setAlias).not.toHaveBeenCalled()
    expect(screen.getAllByText('api-security').length).toBeGreaterThan(0)
  })

  it('removes one expert through the controller', () => {
    const { actions } = renderTab()
    expandTeams()

    fireEvent.click(screen.getAllByRole('button', { name: zh.remove })[0]!)

    expect(actions.removeExpert).toHaveBeenCalledWith('api-security')
  })

  it('suppresses card actions while an operation is in flight', () => {
    renderTab({ busy: true })
    expandTeams()

    expect(screen.getAllByRole('button', { name: zh.rename })[0]).toHaveProperty('disabled', true)
    expect(screen.getAllByRole('button', { name: zh.remove })[0]).toHaveProperty('disabled', true)
  })

  it('filters by name and description case-insensitively, collapsing the grouping', () => {
    renderTab()
    const search = screen.getByRole('searchbox')

    fireEvent.change(search, { target: { value: 'MALWARE' } })

    expect(screen.getAllByText('malware-analysis').length).toBeGreaterThan(0)
    expect(screen.queryAllByText('api-security')).toHaveLength(0)
    expect(screen.queryByRole('group', { name: '安全' })).toBeNull()

    fireEvent.change(search, { target: { value: '恶意样本' } })

    expect(screen.getAllByText('malware-analysis').length).toBeGreaterThan(0)
    expect(screen.queryAllByText('first-principles')).toHaveLength(0)

    // Clearing the query restores the team-first view.
    fireEvent.change(search, { target: { value: '' } })

    expect(screen.getByRole('button', { name: /^安全/ })).toBeTruthy()
  })

  it('shows the empty state with the convert-a-skill hint once loaded', () => {
    renderTab({ roster: [], aliases: {} })

    expect(screen.getByText(zh.empty)).toBeTruthy()
    expect(screen.getByText(zh.emptyHint)).toBeTruthy()
  })

  it('shows the empty line when a search matches nothing', () => {
    renderTab()

    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'no-such-expert' } })

    expect(screen.getByText(zh.empty)).toBeTruthy()
  })

  it('surfaces the failure message with a retry that re-reads', () => {
    const { actions } = renderTab({ error: 'catalog exploded' })

    expect(screen.getByRole('status').textContent).toBe('catalog exploded')
    fireEvent.click(screen.getByRole('button', { name: zh.retry }))

    expect(actions.load).toHaveBeenCalledTimes(2)
  })

  it('still renders the cards when only the aliases read failed', () => {
    renderTab({ error: 'settings gone', roster: ROSTER, aliases: {} })
    expandTeams()

    expect(screen.getByText(ZH_SUMMARIES['api-security']!)).toBeTruthy()
    expect(screen.getByRole('status').textContent).toBe('settings gone')
  })

  it('renders the English copy for an English locale', () => {
    render(<SettingsExpertsTab {...({
      load: vi.fn(() => Promise.resolve()),
      setAlias: vi.fn(() => Promise.resolve()),
      removeExpert: vi.fn(() => Promise.resolve()),
      useExpertsTab: bindSnapshotSelector(createSnapshotStore({ ...READY, aliases: {} })),
      t: (key: keyof typeof en) => en[key],
    } as unknown as SettingsExpertsTabProps)} />)

    expandTeams()
    expect(screen.getAllByRole('button', { name: en.rename })[0]).toBeTruthy()
    expect(screen.getAllByRole('button', { name: en.remove })[0]).toBeTruthy()
  })
})
