/**
 * The composer's expert seat beside the "+" command button: a 专家 chip that
 * opens the session's expert picker.
 *
 * The picker lists the session's promoted experts as a team-first surface:
 * every roster division renders as one 专家团 entry (the team label plus its
 * member count), and summoning a team commits `expert.teamSelect`, which
 * routes the session's task through `expert_team`. Promoted experts without a
 * division render as plain rows and adopt individually. A search box flattens
 * to matching experts while a query is active. The active expert or team — the
 * session summary's `expert` field or the newest `expert/team-selected`
 * event — carries the trailing check; 退出专家/退出团队 exits it. Roster
 * management (promote/demote/rename) happens in Settings and through the
 * model's `manage_experts` tool, so the picker only adopts or summons.
 */

import { useEffect, useMemo, useRef, useState } from 'react'
import type { SnapshotStore } from '@deepseek-ai/dsh-client-runtime/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import {
  IconCheckOutline16, IconChevronDownOutline14, IconSkillOutline16,
} from '@deepseek-ai/dsh-client-ui-primitives'
// Type-only: pulls the ui-conversation SlotMap merge (the input.expert seat
// and its { locked } owner share).
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { ExpertSeatState } from './seat-store.ts'
import { groupRoster, matchesQuery, teamEntries, type ExpertOption } from './seat-store.ts'
import { zhSummary } from './zh-summaries.ts'
import css from './ExpertSeat.module.css'

/** Registration-side business face for the composer expert seat. */
export interface ExpertSeatInjected {
  hooks: {
    /** Seat snapshot bound by the renderer as useExpertSeat. */
    expertSeat: SnapshotStore<ExpertSeatState>
  }
  /** Read the session's roster and the display aliases. */
  load: () => Promise<void>
  /** Adopt one expert for the session, or exit with null. */
  select: (expert: string | null) => Promise<void>
  /** Summon one expert team (a roster division), or exit with null. */
  selectTeam: (team: string | null) => Promise<void>
}

/** Full component props. */
export type ExpertSeatProps =
  PropsRuntime<'conversation.input.expert'>
  & PropsLocale<'expert'>
  & InjectFace<ExpertSeatInjected>

/**
 * Render the composer expert seat and its picker.
 * @param props - composed slot props.
 */
export function ExpertSeat({
  locked, sessionId, useSessions, useExpertSeat, load, select, selectTeam, t,
}: ExpertSeatProps) {
  const state = useExpertSeat(snapshot => snapshot)
  const summary = useSessions(snapshot => snapshot.byId[sessionId])
  const active = summary?.expert
  const activeTeam = summary?.team
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const rootRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    void load()
  }, [load])

  // The picker closes on an outside pointer-down or Escape, like the shared
  // menu surfaces; the seat button itself is inside the root, so its own
  // click toggles instead of closing.
  useEffect(() => {
    if (!open) return
    const closeOutside = (event: MouseEvent): void => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false)
    }
    const closeOnEscape = (event: globalThis.KeyboardEvent): void => {
      if (event.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', closeOutside)
    document.addEventListener('keydown', closeOnEscape)
    return () => {
      document.removeEventListener('mousedown', closeOutside)
      document.removeEventListener('keydown', closeOnEscape)
    }
  }, [open])

  const searching = query.trim() !== ''
  const queryText = query.trim()
  const matches = searching ? state.roster.filter(entry => matchesQuery(entry, queryText)) : []
  // The team surface: divisions collapse into one summonable 专家团 each;
  // experts without a division stay plain rows (通用 group).
  const teams = searching ? [] : teamEntries(state.roster)
  const teamNames = useMemo(() => teams.map(team => team.team), [teams])
  const grouped = searching ? undefined : groupRoster(state.roster, null)
  const groups = (grouped?.groups ?? [])
    .filter(group => group.division === null || !teamNames.some(team => team === group.division))

  const empty = searching
    ? matches.length === 0
    : teams.length === 0 && groups.every(group => group.entries.length === 0)

  const pick = (expert: string | null): void => {
    setOpen(false)
    void select(expert)
  }
  const summon = (team: string | null): void => {
    setOpen(false)
    void selectTeam(team)
  }

  const renderRow = (entry: ExpertOption, dimmed: boolean) => {
    const optionClass = [
      css.option,
      entry.name === active ? css.selected : undefined,
      dimmed ? css.dimmed : undefined,
    ].filter(Boolean).join(' ')
    // The settings tab's rename writes a display alias; the picker shows the
    // same alias, while the model-visible identity stays the skill name.
    const displayName = state.aliases[entry.name] ?? entry.name
    return (
      <div key={entry.name} className={css.row}>
        <button
          type="button"
          role="menuitemradio"
          aria-checked={entry.name === active}
          className={optionClass}
          title={[entry.description, entry.whenToUse].filter(Boolean).join('\n')}
          disabled={state.busy}
          onClick={() => { pick(entry.name) }}
        >
          <span className={css.optionCopy}>
            <span className={css.name}>{displayName}</span>
            <span className={css.description}>{zhSummary(entry.name, entry.description)}</span>
          </span>
          <span className={css.check}>
            {entry.name === active ? <IconCheckOutline16 /> : null}
          </span>
        </button>
      </div>
    )
  }

  const renderTeam = (team: { team: string; members: readonly ExpertOption[] }) => (
    <div key={team.team} className={css.row}>
      <button
        type="button"
        role="menuitemradio"
        aria-checked={team.team === activeTeam}
        className={[
          css.option,
          team.team === activeTeam ? css.selected : undefined,
          css.teamOption,
        ].filter(Boolean).join(' ')}
        title={team.members.map(member => member.description).join('；')}
        disabled={state.busy}
        onClick={() => { summon(team.team) }}
      >
        <span className={css.optionCopy}>
          <span className={css.name}>{team.team}</span>
          <span className={css.description}>{t('teamSummary', { count: team.members.length })}</span>
        </span>
        <span className={css.check}>
          {team.team === activeTeam ? <IconCheckOutline16 /> : null}
        </span>
      </button>
    </div>
  )

  return (
    <div ref={rootRef} className={css.root}>
      <button
        type="button"
        className={css.seat}
        aria-haspopup="dialog"
        aria-expanded={open}
        title={!state.available ? t('unavailable') : (state.error ?? t('seatHint'))}
        disabled={locked || !state.available}
        onClick={() => { setOpen(value => !value) }}
      >
        <IconSkillOutline16 size={14} className={css.seatIcon} />
        <span className={css.seatLabel}>
          {activeTeam !== undefined ? activeTeam : (active === undefined ? t('seat') : (state.aliases[active] ?? active))}
        </span>
        <IconChevronDownOutline14 className={css.chevron} />
      </button>

      {open && (
        <div className={css.menu} role="dialog" aria-label={t('seatHint')}>
          <div className={css.search}>
            <input
              type="search"
              className={css.searchInput}
              placeholder={t('search')}
              aria-label={t('search')}
              value={query}
              onChange={(event) => { setQuery(event.target.value) }}
            />
          </div>
          {state.error !== null && <div className={css.error} role="status">{state.error}</div>}
          <div className={css.groups}>
            {searching
              ? matches.map(entry => renderRow(entry, false))
              : (
                <>
                  {teams.map(renderTeam)}
                  {groups.map(group => (
                    <section
                      key={group.division ?? '__general__'}
                      className={css.group}
                      role="group"
                      aria-label={group.division ?? t('general')}
                    >
                      <div className={css.groupTitle}>{group.division ?? t('general')}</div>
                      {group.entries.map(entry => renderRow(entry, false))}
                    </section>
                  ))}
                </>
              )}
            {state.loaded && empty && <div className={css.empty}>{t('empty')}</div>}
          </div>
          {active !== undefined || activeTeam !== undefined ? (
            <div className={css.footer}>
              <button
                type="button"
                className={css.exit}
                disabled={state.busy}
                onClick={() => {
                  if (activeTeam !== undefined) summon(null)
                  else pick(null)
                }}
              >
                {t('exit')}
              </button>
            </div>
          ) : null}
        </div>
      )}
    </div>
  )
}
