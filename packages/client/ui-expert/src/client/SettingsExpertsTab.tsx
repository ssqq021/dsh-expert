/**
 * The Settings 专家 tab inside the Plugins section: the user's promoted expert
 * roster (skills they converted into experts) as a team-first surface. Every
 * roster division collapses into one 专家团 card (the team label, its member
 * count, and a member summary) that expands to the member cards — each with a
 * Chinese summary, a rename affordance, and a remove action; experts without a
 * division render as plain cards.
 *
 * Experts exist only by promotion — the user (through the model's
 * `manage_experts` tool, or the settings surface) turns a skill they find
 * useful into an expert, and the skill itself stays available as a skill.
 * A search box flattens the roster to matching experts while a query is
 * active. Renaming writes a display alias; removing demotes the expert back
 * to a plain skill. An empty roster shows a hint that experts are created by
 * converting skills in conversation.
 */

import { useEffect, useState } from 'react'
import type { SnapshotStore } from '@deepseek-ai/dsh-client-runtime/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import { IconSearchOutline16 } from '@deepseek-ai/dsh-client-ui-primitives'
import type { SettingsExpertsTabState } from './settings-tab-store.ts'
import { groupRoster, matchesQuery, teamEntries, type ExpertOption } from './seat-store.ts'
import { zhSummary } from './zh-summaries.ts'
import css from './SettingsExpertsTab.module.css'

/** Registration-side business face for the settings experts tab. */
export interface SettingsExpertsTabInjected {
  hooks: {
    /** Tab snapshot bound by the renderer as useExpertsTab. */
    expertsTab: SnapshotStore<SettingsExpertsTabState>
  }
  /** Read the promoted roster and the display aliases. */
  load: () => Promise<void>
  /** Set one expert's display name; an empty value clears the override. */
  setAlias: (name: string, displayName: string) => Promise<void>
  /** Remove one expert from the roster; the skill itself stays available. */
  removeExpert: (name: string) => Promise<void>
}

/** Full component props. */
export type SettingsExpertsTabProps =
  PropsRuntime<'settings.plugins.tab'>
  & PropsLocale<'expert'>
  & InjectFace<SettingsExpertsTabInjected>

/**
 * Render the settings experts tab as a team-first card list.
 * @param props - composed slot props.
 * @returns the roster management page.
 */
export function SettingsExpertsTab({
  useExpertsTab, load, setAlias, removeExpert, t,
}: SettingsExpertsTabProps) {
  const state = useExpertsTab(snapshot => snapshot)
  const [query, setQuery] = useState('')
  const [retryToken, setRetryToken] = useState(0)
  // The skill name whose card is being renamed, and the draft display name.
  const [editing, setEditing] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  // The team (division) labels whose member cards are expanded.
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set())

  useEffect(() => {
    void load()
  }, [load, retryToken])

  const searching = query.trim() !== ''
  const queryText = query.trim()
  const matches = searching ? state.roster.filter(entry => matchesQuery(entry, queryText)) : []
  // The team surface: divisions collapse into one 专家团 card each; experts
  // without a division stay plain cards (通用 group).
  const teams = searching ? [] : teamEntries(state.roster)
  const grouped = searching ? undefined : groupRoster(state.roster, null)
  const groups = (grouped?.groups ?? []).filter(group =>
    group.division === null || !teams.some(team => team.team === group.division))

  const empty = searching
    ? matches.length === 0
    : teams.length === 0 && groups.every(group => group.entries.length === 0)

  const displayName = (entry: ExpertOption): string => state.aliases[entry.name] ?? entry.name

  const toggleTeam = (team: string): void => {
    setExpanded((current) => {
      const next = new Set(current)
      if (next.has(team)) next.delete(team)
      else next.add(team)
      return next
    })
  }

  const beginRename = (entry: ExpertOption): void => {
    setDraft(displayName(entry))
    setEditing(entry.name)
  }
  const saveRename = (): void => {
    if (editing === null) return
    const name = editing
    setEditing(null)
    void setAlias(name, draft)
  }
  const cancelRename = (): void => {
    setEditing(null)
    setDraft('')
  }

  const renderCard = (entry: ExpertOption) => {
    const name = displayName(entry)
    const isEditing = editing === entry.name
    return (
      <div
        key={entry.name}
        className={css.card}
        data-expert-name={entry.name}
      >
        {isEditing ? (
          <div className={css.renameRow}>
            <input
              type="text"
              className={css.renameInput}
              value={draft}
              aria-label={t('renameHint')}
              placeholder={entry.name}
              autoFocus
              onChange={(event) => { setDraft(event.currentTarget.value) }}
              onKeyDown={(event) => {
                if (event.key === 'Enter') saveRename()
                if (event.key === 'Escape') cancelRename()
              }}
            />
            <button type="button" className={css.renameAction} onClick={saveRename}>{t('save')}</button>
            <button type="button" className={css.renameAction} onClick={cancelRename}>{t('cancel')}</button>
          </div>
        ) : (
          <>
            <div className={css.cardHeader}>
              <strong className={css.cardTitle} title={entry.name}>{name}</strong>
              <span className={css.cardTag}>{entry.division ?? t('general')}</span>
            </div>
            <p className={css.cardBody}>{zhSummary(entry.name, entry.description)}</p>
            <code className={css.cardIdentity}>{entry.name}</code>
            <div className={css.cardActions}>
              <button
                type="button"
                className={css.cardAction}
                disabled={state.busy}
                onClick={() => { beginRename(entry) }}
              >
                {t('rename')}
              </button>
              <button
                type="button"
                className={[css.cardAction, css.cardActionRemove].filter(Boolean).join(' ')}
                disabled={state.busy}
                onClick={() => { void removeExpert(entry.name) }}
              >
                {t('remove')}
              </button>
            </div>
          </>
        )}
      </div>
    )
  }

  const renderTeam = (team: { team: string; members: readonly ExpertOption[] }) => {
    const isOpen = expanded.has(team.team)
    return (
      <section key={team.team} className={css.group} role="group" aria-label={team.team}>
        <button
          type="button"
          className={[css.teamCard, isOpen ? css.teamCardOpen : undefined].filter(Boolean).join(' ')}
          aria-expanded={isOpen}
          onClick={() => { toggleTeam(team.team) }}
        >
          <span className={css.teamTitle}>{team.team}</span>
          <span className={css.teamMeta}>{t('teamSummary', { count: team.members.length })}</span>
        </button>
        {isOpen && <div className={css.grid}>{team.members.map(renderCard)}</div>}
      </section>
    )
  }

  return (
    <div className={css.section} aria-busy={!state.loaded} data-experts-tab="">
      <p className={css.intro}>{t('intro')}</p>
      {state.error !== null && <div className={css.error} role="status">{state.error}</div>}
      {!state.loaded && <p className={css.status}>{t('loading')}</p>}
      {state.loaded && (
        <div className={css.catalog}>
          <label className={css.search}>
            <IconSearchOutline16 aria-hidden="true" />
            <span className={css.visuallyHidden}>{t('search')}</span>
            <input
              type="search"
              value={query}
              placeholder={t('search')}
              aria-label={t('search')}
              onChange={(event) => { setQuery(event.currentTarget.value) }}
            />
          </label>
          {empty ? (
            <div className={css.emptyBox}>
              <p className={css.status}>{t('empty')}</p>
              <p className={css.status}>{t('emptyHint')}</p>
            </div>
          ) : null}
          {searching ? (
            <div className={css.grid}>{matches.map(renderCard)}</div>
          ) : (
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
                  <div className={css.grid}>{group.entries.map(renderCard)}</div>
                </section>
              ))}
            </>
          )}
          {state.error !== null && (
            <div className={css.failure}>
              <button type="button" onClick={() => { setRetryToken(value => value + 1) }}>{t('retry')}</button>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
