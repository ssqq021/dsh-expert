/**
 * Composer expert-seat controller: the session's expert roster (the user's
 * promoted experts, filtered host-side) and the display aliases, plus the
 * pick's busy/error state. The ACTIVE expert is not stored here — it is the
 * session summary's `expert` field (object layer); this store only carries
 * picker-side state.
 */

import type { IApiClient, SettingsNamespaceView } from '@deepseek-ai/dsh-api-remotes/client'
import {
  createSnapshotStore, type SessionId, type SnapshotStore,
} from '@deepseek-ai/dsh-client-runtime/client'

/**
 * The expert settings namespace on the host wire. The host registers the same
 * key as `EXPERT_SETTINGS_NAMESPACE` in `@deepseek-ai/dsh-expert`; the browser
 * never imports that host package, so the wire constant lives here beside its
 * only consumer.
 */
export const EXPERT_SETTINGS_NS = 'expert'

/** One expert a session can adopt, projected from its skill catalog. */
export interface ExpertOption {
  /** Skill name; also the model-visible expert identity. */
  readonly name: string
  /** Short routing description shown by the picker. */
  readonly description: string
  /** Optional extra routing guidance. */
  readonly whenToUse?: string
  /** Optional taxonomy (a team label when promoted under one); absent = the 通用 group. */
  readonly division?: string
}

/** Seat snapshot: picker state only. */
export interface ExpertSeatState {
  /** Roster entries the host serves for this session (the user's promoted experts). */
  readonly roster: readonly ExpertOption[]
  /**
   * Whether the session's composition mounts the model-facing expert
   * capability. A session without it can still list experts, but a selection
   * would never reach the model, so the seat refuses up front.
   */
  readonly available: boolean
  /** Display-name overrides: skill name → alias shown by picker rows. */
  readonly aliases: Readonly<Record<string, string>>
  /** A rejected wire call's message, cleared by the next attempt. */
  readonly error: string | null
  /** In-flight select; the picker refuses further interaction. */
  readonly busy: boolean
  /** Whether the roster has been read once; an empty roster is a valid state. */
  readonly loaded: boolean
}

const INITIAL: ExpertSeatState = {
  roster: [], available: true, aliases: {}, error: null, busy: false, loaded: false,
}

/**
 * Snapshot-store factory for the seat (the controller owns the live handle).
 * @returns a fresh snapshot store seeded with the empty seat state.
 */
export function createExpertSeatStore(): SnapshotStore<ExpertSeatState> {
  return createSnapshotStore(INITIAL)
}

/**
 * Human text for a rejected wire call. A transport failure rejects with an
 * Error; a host or a runtime can reject with anything, and the surface still
 * has to say something.
 * @param error - the rejection value.
 * @returns the message to show.
 */
export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * The display-name overrides carried by one expert settings view, re-derived
 * defensively. Empty and non-string entries are dropped; the identity stays
 * the skill name, the alias is display-only.
 * @param view - the expert namespace descriptor.
 * @returns the skill-name → alias map, in stored order.
 */
export function aliasesOf(view: SettingsNamespaceView): Readonly<Record<string, string>> {
  const value = view.value as { aliases?: unknown } | null
  const raw = value?.aliases
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return {}
  const aliases: Record<string, string> = {}
  for (const [name, alias] of Object.entries(raw)) {
    if (typeof alias === 'string' && alias.trim() !== '') aliases[name] = alias
  }
  return aliases
}

/**
 * The complete promoted-name list of one expert settings view, re-derived
 * defensively. This is the FULL `enabled` list, not the view's roster: a
 * settings surface rewriting `enabled` from the visible roster alone would
 * silently drop names enabled but invisible in its deployment view (mounted
 * by another preset, or removed from disk since promotion).
 * @param view - the expert namespace descriptor.
 * @returns the stored enabled names, in stored order.
 */
export function enabledOf(view: SettingsNamespaceView): readonly string[] {
  const value = view.value as { enabled?: unknown } | null
  const raw = value?.enabled
  return Array.isArray(raw) ? raw.filter((entry): entry is string => typeof entry === 'string') : []
}

/** One picker group: a division header plus its enabled roster rows. */
export interface RosterGroup {
  /** Division name; null is the catch-all 通用 group. */
  readonly division: string | null
  readonly entries: readonly ExpertOption[]
}

/**
 * Split the roster into division groups in first-appearance order. The roster
 * is already filtered host-side to the user's promoted experts, so there is no
 * disabled set to pull out here — the settings surface owns demotion.
 * @param roster - the session's roster.
 * @param division - a division filter; non-null shows only that division's
 * entries.
 * @returns the groups, in roster order.
 */
export function groupRoster(
  roster: readonly ExpertOption[],
  division: string | null,
): { groups: readonly RosterGroup[] } {
  if (division !== null) {
    return {
      groups: [{
        division,
        entries: roster.filter(entry => entry.division === division),
      }],
    }
  }
  const groups: { division: string | null; entries: ExpertOption[] }[] = []
  for (const entry of roster) {
    const key = entry.division ?? null
    let group = groups.find(candidate => candidate.division === key)
    if (group === undefined) {
      group = { division: key, entries: [] }
      groups.push(group)
    }
    group.entries.push(entry)
  }
  return { groups }
}

/**
 * Case-insensitive name/description containment, the search box's predicate.
 * @param entry - the roster row being tested.
 * @param query - the raw search text.
 * @returns whether the query matches either field.
 */
export function matchesQuery(entry: ExpertOption, query: string): boolean {
  const needle = query.toLowerCase()
  return entry.name.toLowerCase().includes(needle)
    || entry.description.toLowerCase().includes(needle)
}

/** One collapsed team entry: a roster division plus its members. */
export interface TeamEntry {
  /** The team (division) label. */
  readonly team: string
  /** The members under this division, in roster order. */
  readonly members: readonly ExpertOption[]
}

/**
 * Collapse a division's members into one team entry, in first-appearance
 * order. Divisions are the picker's team surface: a user summons the whole
 * 专家团 rather than picking a member one by one. Entries without a division
 * stay out (they render as plain experts).
 * @param roster - the session's roster.
 * @returns the teams, in first-appearance order.
 */
export function teamEntries(roster: readonly ExpertOption[]): readonly TeamEntry[] {
  const teams: TeamEntry[] = []
  for (const entry of roster) {
    if (entry.division === undefined) continue
    let team = teams.find(candidate => candidate.team === entry.division)
    if (team === undefined) {
      team = { team: entry.division, members: [] }
      teams.push(team)
    }
    ;(team.members as ExpertOption[]).push(entry)
  }
  return teams
}

/** Drives the seat over the host RPC. */
export class ExpertSeatController {
  /** Seat snapshot the renderer subscribes to. */
  readonly store: SnapshotStore<ExpertSeatState> = createExpertSeatStore()

  /**
   * @param api - the expert and settings wire faces.
   * @param sessionId - the session whose roster this seat serves.
   */
  constructor(
    private readonly api: Pick<IApiClient, 'experts' | 'settings'>,
    private readonly sessionId: SessionId,
  ) {}

  private set(patch: Partial<ExpertSeatState>): void {
    this.store.set({ ...this.store.getSnapshot(), ...patch })
  }

  private async readRoster(): Promise<
    { ok: true; value: { experts: readonly ExpertOption[]; available: boolean } } | { ok: false; error: string }
  > {
    try {
      const response = await this.api.experts.list({ sessionId: this.sessionId })
      return response.result.ok
        ? { ok: true, value: { experts: response.result.value.experts, available: response.result.value.available } }
        : { ok: false, error: response.result.error.message }
    } catch (error) {
      return { ok: false, error: messageOf(error) }
    }
  }

  private async readSettings(): Promise<
    { ok: true; value: { aliases: Readonly<Record<string, string>> } } | { ok: false; error: string }
  > {
    try {
      const response = await this.api.settings.describe({})
      if (!response.result.ok) return { ok: false, error: response.result.error.message }
      const view = response.result.value.namespaces.find(entry => entry.ns === EXPERT_SETTINGS_NS)
      if (view === undefined) return { ok: true, value: { aliases: {} } }
      return { ok: true, value: { aliases: aliasesOf(view) } }
    } catch (error) {
      return { ok: false, error: messageOf(error) }
    }
  }

  /**
   * Read the session's expert roster and the display aliases. Each read is
   * merged independently, so a failed half never drops the other's freshest
   * value; the first failure surfaces as the error. Also the pushed-change
   * refresh: the apply re-calls it on an expert-namespace change so a promote
   * or demote lands without a reload.
   * @returns once the snapshot reflects the host.
   */
  async load(): Promise<void> {
    const roster = await this.readRoster()
    const settings = await this.readSettings()
    this.set({
      ...(roster.ok ? { roster: roster.value.experts, available: roster.value.available } : {}),
      ...(settings.ok ? { aliases: settings.value.aliases } : {}),
      error: !roster.ok ? roster.error : (!settings.ok ? settings.error : null),
      loaded: true,
    })
  }

  /**
   * Adopt one expert for the session, or exit the current expert with null.
   * The selection commits on the host as an `expert/selected` log event; the
   * checkmark follows the forwarded event, so this only reports refusal.
   * @param expert - the expert to adopt, or null to exit.
   * @returns once the RPC settled.
   */
  async select(expert: string | null): Promise<void> {
    if (this.store.getSnapshot().busy) return
    this.set({ busy: true, error: null })
    try {
      const response = await this.api.experts.select({ sessionId: this.sessionId, expert })
      if (!response.result.ok) this.set({ error: response.result.error.message })
    } catch (error) {
      this.set({ error: messageOf(error) })
    } finally {
      this.set({ busy: false })
    }
  }

  /**
   * Summon an expert team (a roster division) for the session, or exit the
   * current team with null. The summon commits on the host as an
   * `expert/team-selected` log event; the model-visible team-summon message
   * derives from it, so this only reports refusal.
   * @param team - the team (division) label to summon, or null to exit.
   * @returns once the RPC settled.
   */
  async selectTeam(team: string | null): Promise<void> {
    if (this.store.getSnapshot().busy) return
    this.set({ busy: true, error: null })
    try {
      const response = await this.api.experts.teamSelect({ sessionId: this.sessionId, team })
      if (!response.result.ok) this.set({ error: response.result.error.message })
    } catch (error) {
      this.set({ error: messageOf(error) })
    } finally {
      this.set({ busy: false })
    }
  }
}
