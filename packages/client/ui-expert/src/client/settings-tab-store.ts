/**
 * Settings experts-tab controller: the deployment-wide expert roster (the
 * deployment's registry view — the global layer plus the default preset's
 * standing layer — filtered to the user's promoted experts) and the display
 * aliases, plus rename/remove busy state.
 *
 * The tab is session-less, so unlike the seat it never carries an adoption
 * path: a card only renames or removes an expert from the `expert` settings
 * namespace, which every session picker then applies. The namespace is
 * re-read on the pushed `settings/document-updated` event so a promote or
 * demote made by the model (via the `manage_experts` tool) moves the open
 * settings tab without a reload.
 */

import type { IApiClient } from '@deepseek-ai/dsh-api-remotes/client'
import {
  createSnapshotStore, type SnapshotStore,
} from '@deepseek-ai/dsh-client-runtime/client'
import { aliasesOf, enabledOf, messageOf, EXPERT_SETTINGS_NS, type ExpertOption } from './seat-store.ts'

/** Tab snapshot: the promoted roster plus the display aliases. */
export interface SettingsExpertsTabState {
  /** Experts the host composition serves, filtered to the promoted roster. */
  readonly roster: readonly ExpertOption[]
  /** Display-name overrides: skill name → alias shown by the cards. */
  readonly aliases: Readonly<Record<string, string>>
  /**
   * The complete promoted-name list from the settings namespace, including
   * names invisible in this deployment view. A removal rewrites `enabled`
   * from this list, never from the visible roster, so a removal cannot
   * silently demote an enabled expert the view does not serve.
   */
  readonly enabled: readonly string[]
  /** A rejected wire call's message, cleared by the next attempt. */
  readonly error: string | null
  /** In-flight rename/remove; the cards refuse further interaction. */
  readonly busy: boolean
  /** Whether the roster has been read once; an empty roster is a valid state. */
  readonly loaded: boolean
}

const INITIAL: SettingsExpertsTabState = {
  roster: [], aliases: {}, enabled: [], error: null, busy: false, loaded: false,
}

/**
 * Snapshot-store factory for the tab (the controller owns the live handle).
 * @returns a fresh snapshot store seeded with the empty tab state.
 */
export function createSettingsExpertsTabStore(): SnapshotStore<SettingsExpertsTabState> {
  return createSnapshotStore(INITIAL)
}

/** Drives the tab over the host RPC, session-less. */
export class SettingsExpertsTabController {
  /** Tab snapshot the renderer subscribes to. */
  readonly store: SnapshotStore<SettingsExpertsTabState> = createSettingsExpertsTabStore()

  /** Latest settings-describe revision, echoed on the next mutate. */
  private revision: number | undefined

  /**
   * @param api - the expert and settings wire faces.
   */
  constructor(private readonly api: Pick<IApiClient, 'experts' | 'settings'>) {}

  private set(patch: Partial<SettingsExpertsTabState>): void {
    this.store.set({ ...this.store.getSnapshot(), ...patch })
  }

  private async readRoster(): Promise<{ ok: true; value: readonly ExpertOption[] } | { ok: false; error: string }> {
    try {
      const response = await this.api.experts.catalog({})
      return response.result.ok
        ? { ok: true, value: response.result.value.experts }
        : { ok: false, error: response.result.error.message }
    } catch (error) {
      return { ok: false, error: messageOf(error) }
    }
  }

  private async readSettings(): Promise<
    { ok: true; value: { aliases: Readonly<Record<string, string>>; enabled: readonly string[] } } | { ok: false; error: string }
  > {
    try {
      const response = await this.api.settings.describe({})
      if (!response.result.ok) return { ok: false, error: response.result.error.message }
      const view = response.result.value.namespaces.find(entry => entry.ns === EXPERT_SETTINGS_NS)
      if (view === undefined) return { ok: true, value: { aliases: {}, enabled: [] } }
      this.revision = view.revision
      return { ok: true, value: { aliases: aliasesOf(view), enabled: enabledOf(view) } }
    } catch (error) {
      return { ok: false, error: messageOf(error) }
    }
  }

  /**
   * Read the promoted roster and the display aliases. Each read is merged
   * independently, so a failed half never drops the other's freshest value;
   * the first failure surfaces as the error. Also the pushed-change refresh:
   * the apply re-calls it on an expert-namespace change so a promote or
   * demote made by the model lands without a reload.
   * @returns once the snapshot reflects the host.
   */
  async load(): Promise<void> {
    const roster = await this.readRoster()
    const settings = await this.readSettings()
    this.set({
      ...(roster.ok ? { roster: roster.value } : {}),
      ...(settings.ok ? { aliases: settings.value.aliases, enabled: settings.value.enabled } : {}),
      error: !roster.ok ? roster.error : (!settings.ok ? settings.error : null),
      loaded: true,
    })
  }

  /**
   * Set one expert's display name, persisted through the `expert` settings
   * namespace. The alias is display-only: the model-visible identity stays the
   * skill name, and an empty value removes the override.
   * @param name - the expert (skill) name to rename.
   * @param displayName - the new display name; blank clears the alias.
   * @returns once the write settled.
   */
  async setAlias(name: string, displayName: string): Promise<void> {
    const state = this.store.getSnapshot()
    if (state.busy) return
    const trimmed = displayName.trim()
    let aliases = { ...state.aliases }
    if (trimmed === '') {
      // Rebuild without the cleared name (a dynamic delete is not a safe
      // operation here).
      const next: Record<string, string> = {}
      for (const [key, value] of Object.entries(aliases)) {
        if (key !== name) next[key] = value
      }
      aliases = next
    } else {
      aliases[name] = trimmed
    }
    this.set({ busy: true, error: null })
    try {
      const response = await this.api.settings.mutate({
        ns: EXPERT_SETTINGS_NS,
        ops: [{ op: 'set', path: ['aliases'], value: aliases }],
        ...(this.revision === undefined ? {} : { expectedRevision: this.revision }),
      })
      if (!response.result.ok) {
        this.set({ error: response.result.error.message })
        return
      }
      this.revision = response.result.value.revision
      this.set({ aliases: aliasesOf(response.result.value), error: null })
    } catch (error) {
      this.set({ error: messageOf(error) })
    } finally {
      this.set({ busy: false })
    }
  }

  /**
   * Remove one expert from the roster, persisted through the `expert` settings
   * namespace. The skill itself stays available; only the promoted status
   * changes. The rewrite is based on the FULL stored `enabled` list (carried
   * in the snapshot), not the visible roster: a name enabled but invisible in
   * this deployment view must survive the removal, or the removal would
   * silently demote it as a side effect.
   * @param name - the expert (skill) name to remove.
   * @returns once the write settled.
   */
  async removeExpert(name: string): Promise<void> {
    const state = this.store.getSnapshot()
    if (state.busy) return
    this.set({ busy: true, error: null })
    try {
      const response = await this.api.settings.mutate({
        ns: EXPERT_SETTINGS_NS,
        ops: [{
          op: 'set',
          path: ['enabled'],
          value: state.enabled.filter(candidate => candidate !== name),
        }],
        ...(this.revision === undefined ? {} : { expectedRevision: this.revision }),
      })
      if (!response.result.ok) {
        this.set({ error: response.result.error.message })
        return
      }
      this.revision = response.result.value.revision
      this.set({
        roster: state.roster.filter(entry => entry.name !== name),
        enabled: state.enabled.filter(candidate => candidate !== name),
        error: null,
      })
    } catch (error) {
      this.set({ error: messageOf(error) })
    } finally {
      this.set({ busy: false })
    }
  }

  /** No-op: the tab owns no subscriptions beyond the caller's wire handlers. */
  dispose(): void {}
}
