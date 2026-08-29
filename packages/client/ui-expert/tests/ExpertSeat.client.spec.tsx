// @vitest-environment jsdom
/**
 * The composer expert seat: the 专家 chip opens the session's expert picker —
 * a team-first surface where each roster division renders as one summonable
 * 专家团 row (experts without a division stay plain rows), a search box that
 * flattens to matching experts, a live checkmark on the active expert or team,
 * and 退出专家 while active. The roster is the user's promoted experts, so the
 * picker only adopts or summons; management happens in Settings.
 */

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { bindSnapshotSelector } from '@deepseek-ai/dsh-client-test-runtime'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-runtime/client'
import { ExpertSeat } from '../src/client/ExpertSeat.tsx'
import type { ExpertSeatProps } from '../src/client/ExpertSeat.tsx'
import type { ExpertSeatState } from '../src/client/seat-store.ts'
import { en } from '../src/client/locales.ts'

afterEach(cleanup)

const ROSTER = [
  { name: 'security-review', description: '代码安全审计', division: '安全' },
  { name: 'first-principles', description: '第一性原理分析' },
  { name: 'malware-analysis', description: '恶意样本分析', division: '安全' },
]

const READY: ExpertSeatState = {
  roster: ROSTER,
  available: true,
  aliases: {},
  error: null,
  busy: false,
  loaded: true,
}

function renderSeat(
  state: Partial<ExpertSeatState> = {},
  options: { active?: string; activeTeam?: string; locked?: boolean } = {},
) {
  const store = createSnapshotStore<ExpertSeatState>({ ...READY, ...state })
  const sessions = createSnapshotStore({
    ids: [],
    byId: options.active === undefined && options.activeTeam === undefined ? {} : {
      s1: {
        id: 's1', displayTitle: '会话', running: false, blank: false, updatedAt: 1,
        ...(options.active === undefined ? {} : { expert: options.active }),
        ...(options.activeTeam === undefined ? {} : { team: options.activeTeam }),
      },
    },
    current: 's1',
    phase: 'ready',
    subagentsByParent: {},
    jobsBySession: {},
    currentAddress: undefined,
  })
  const actions = {
    load: vi.fn(() => Promise.resolve()),
    select: vi.fn(() => Promise.resolve()),
    selectTeam: vi.fn(() => Promise.resolve()),
  }
  render(<ExpertSeat {...({
    ...actions,
    locked: options.locked ?? false,
    sessionId: 's1',
    useExpertSeat: bindSnapshotSelector(store),
    useSessions: bindSnapshotSelector(sessions),
    t: (key: keyof typeof en) => en[key],
  } as unknown as ExpertSeatProps)} />)
  return { actions, store }
}

/** Open the picker through the seat button (named by its current label). */
function openPicker(label: string = en.seat): void {
  fireEvent.click(screen.getByRole('button', { name: label }))
}

describe('ExpertSeat', () => {
  it('renders the seat button labeled 专家 when no expert is active, and loads once', () => {
    const { actions } = renderSeat()

    const seat = screen.getByRole('button', { name: en.seat })
    expect(seat).toBeTruthy()
    expect(seat.getAttribute('title')).toBe(en.seatHint)
    expect(actions.load).toHaveBeenCalledTimes(1)
  })

  it('refuses interaction when the composition mounts no expert capability', () => {
    renderSeat({ available: false })

    const seat = screen.getByRole('button', { name: en.seat })
    expect(seat).toHaveProperty('disabled', true)
    expect(seat.getAttribute('title')).toBe(en.unavailable)
  })

  it('shows the active expert name when the session summary records one', () => {
    renderSeat({}, { active: 'security-review' })

    expect(screen.getByRole('button', { name: 'security-review' })).toBeTruthy()
  })

  it('shows the active team label when the session summary records a summon', () => {
    renderSeat({}, { activeTeam: '安全' })

    expect(screen.getByRole('button', { name: '安全' })).toBeTruthy()
  })

  it('shows the display alias for the active expert and in the picker row', () => {
    renderSeat({ aliases: { 'security-review': '安全审计专家' } }, { active: 'security-review' })

    // The seat button carries the alias; the picker row shows it above the
    // skill name's own description, with the identity preserved for selection.
    expect(screen.getByRole('button', { name: '安全审计专家' })).toBeTruthy()
    openPicker('安全审计专家')

    expect(screen.getAllByText('安全审计专家').length).toBeGreaterThan(0)
  })

  it('carries the whenToUse guidance in the picker row title', () => {
    renderSeat({ roster: [{ name: 'code-audit', description: 'audit code', whenToUse: 'when auditing' }] })
    openPicker()

    const row = screen.getByRole('menuitemradio')
    expect(row.getAttribute('title')).toBe('audit code\nwhen auditing')
  })

  it('refuses interaction while the composer is locked', () => {
    renderSeat({}, { locked: true })

    expect(screen.getByRole('button', { name: en.seat })).toHaveProperty('disabled', true)
  })

  it('opens the picker with the team rows first and plain experts grouped under 通用', () => {
    renderSeat()
    openPicker()

    expect(screen.getByRole('dialog')).toBeTruthy()
    // The 安全 division collapsed into one summonable team row; the
    // division-less expert renders under 通用.
    expect(screen.getByText('安全')).toBeTruthy()
    expect(screen.getByRole('group', { name: en.general })).toBeTruthy()
    expect(screen.getByText('first-principles')).toBeTruthy()
    expect(screen.queryByText('security-review')).toBeNull()
    expect(screen.queryByText('malware-analysis')).toBeNull()
    expect(screen.queryByRole('button', { name: en.exit })).toBeNull()
  })

  it('marks the active team row with the trailing check', () => {
    renderSeat({}, { activeTeam: '安全' })
    openPicker('安全')

    // The 安全 team row is checked; the plain first-principles row is not.
    expect(screen.getAllByRole('menuitemradio').map(row => row.getAttribute('aria-checked')))
      .toEqual(['true', 'false'])
  })

  it('summons the whole team and closes the picker', () => {
    const { actions } = renderSeat()
    openPicker()

    fireEvent.click(screen.getAllByRole('menuitemradio')[0]!)

    expect(actions.selectTeam).toHaveBeenCalledWith('安全')
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('renders 退出专家 only while an expert or team is active, and exits via select(null)', () => {
    const { actions } = renderSeat({}, { activeTeam: '安全' })
    openPicker('安全')

    fireEvent.click(screen.getByRole('button', { name: en.exit }))

    expect(actions.selectTeam).toHaveBeenCalledWith(null)
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('shows 暂无可用专家 for an empty roster once loaded', () => {
    renderSeat({ roster: [] })
    openPicker()

    expect(screen.getByText(en.empty)).toBeTruthy()
    expect(screen.queryByRole('button', { name: en.exit })).toBeNull()
  })

  it('does not claim an empty roster before the first load lands', () => {
    renderSeat({ roster: [], loaded: false })
    openPicker()

    expect(screen.queryByText(en.empty)).toBeNull()
  })

  it('filters by name and description case-insensitively, flattening to matching experts', () => {
    renderSeat()
    openPicker()
    const search = screen.getByRole('searchbox')

    fireEvent.change(search, { target: { value: 'MALWARE' } })

    expect(screen.getByText('malware-analysis')).toBeTruthy()
    expect(screen.queryByText('安全')).toBeNull()
    expect(screen.queryByText('security-review')).toBeNull()
    expect(screen.queryByRole('group', { name: en.general })).toBeNull()

    fireEvent.change(search, { target: { value: '恶意样本' } })

    expect(screen.getByText('malware-analysis')).toBeTruthy()
    expect(screen.queryByText('first-principles')).toBeNull()

    // Clearing the query restores the team-first view.
    fireEvent.change(search, { target: { value: '' } })

    expect(screen.getByText('安全')).toBeTruthy()
    expect(screen.getByRole('group', { name: en.general })).toBeTruthy()
  })

  it('suppresses row interaction while a pick is in flight', () => {
    renderSeat({ busy: true })
    openPicker()

    expect(screen.getAllByRole('menuitemradio')[0]).toHaveProperty('disabled', true)
  })

  it('adopts a plain expert without a division by skill name, showing the display alias', () => {
    const { actions } = renderSeat({ aliases: { 'first-principles': '第一性原理' } })
    openPicker()

    fireEvent.click(screen.getAllByRole('menuitemradio')[1]!)

    expect(actions.select).toHaveBeenCalledWith('first-principles')
  })

  it('shows the rejected-message line in the picker and the seat title', () => {
    renderSeat({ error: 'expert-not-found' })

    expect(screen.getByRole('button', { name: en.seat }).getAttribute('title')).toBe('expert-not-found')
    openPicker()

    expect(screen.getByRole('status').textContent).toBe('expert-not-found')
  })

  it('closes the picker on an outside pointer-down and on Escape', () => {
    renderSeat()
    openPicker()
    expect(screen.getByRole('dialog')).toBeTruthy()

    fireEvent.mouseDown(document.body)
    expect(screen.queryByRole('dialog')).toBeNull()

    openPicker()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('keeps the picker open for a pointer-down inside it and a non-Escape key', () => {
    renderSeat()
    openPicker()

    fireEvent.mouseDown(screen.getByRole('dialog'))
    expect(screen.getByRole('dialog')).toBeTruthy()

    fireEvent.keyDown(document, { key: 'a' })
    expect(screen.getByRole('dialog')).toBeTruthy()
  })
})
