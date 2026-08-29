/**
 * Expert surface plugin, browser half: the composer's expert seat beside the
 * "+" command button, plus the Settings 专家 tab inside the Plugins section.
 * The picker lists every model-invocable skill of the session's composition as
 * an expert, grouped by division, with search, a live checkmark on the active
 * one, an 退出专家 exit action, and per-expert enable/disable toggles persisted
 * through the `expert` settings namespace. The settings tab manages the same
 * namespace over the deployment-wide roster (no session).
 *
 * Selection commits through `expert.select`; the forwarded `expert/selected`
 * event keeps the checkmark live (the summary's `expert` field), and
 * `settings/document-updated` keeps the disabled list live across tabs.
 */

import type { ConnectionHandle } from '@deepseek-ai/dsh-api-remotes/client'
// Type-only: pulls the locale plugin's Context merge (ctx.locale).
import type {} from '@deepseek-ai/dsh-client-locale/client'
// Type-only: pulls the api-remotes Context merge (ctx.remote) and the
// forwarded-event key face (expert/selected, settings/document-updated).
import type {} from '@deepseek-ai/dsh-api-remotes/client'
// Type-only: pulls the ui-conversation SlotMap merge (the input.expert seat).
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
// Type-only: pulls the ui-settings SlotMap merge (the settings.plugins.tab
// seat the experts settings tab registers into).
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type { ClientContext, SessionId } from '@deepseek-ai/dsh-client-runtime/client'
import { ExpertSeat } from './ExpertSeat.tsx'
import type { ExpertSeatInjected } from './ExpertSeat.tsx'
import { SettingsExpertsTab } from './SettingsExpertsTab.tsx'
import type { SettingsExpertsTabInjected } from './SettingsExpertsTab.tsx'
import { EXPERT_SETTINGS_NS, ExpertSeatController } from './seat-store.ts'
import { SettingsExpertsTabController } from './settings-tab-store.ts'
import { en, zh, type ExpertKey } from './locales.ts'

export type { ExpertSeatInjected, ExpertSeatProps } from './ExpertSeat.tsx'
export type { ExpertOption, ExpertSeatState, RosterGroup } from './seat-store.ts'
export type { SettingsExpertsTabInjected, SettingsExpertsTabProps } from './SettingsExpertsTab.tsx'
export type { SettingsExpertsTabState } from './settings-tab-store.ts'
export type { ExpertKey } from './locales.ts'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** The composer expert seat's copy. */
    expert: ExpertKey
  }
}

/** Dictionary namespace owned by this plugin. */
const NS = 'expert'

/** Required services: the seat's slot registry, the locale registry, the connection, remotes, and sessions. */
export const inject = ['slots', 'locale', 'connection', 'remote', 'sessions']

/**
 * Mount the composer expert seat.
 * @param ctx - the browser plugin context.
 */
export function apply(ctx: ClientContext): void {
  const { api } = ctx.get('connection') as ConnectionHandle
  const t = ctx.locale.bind(NS)
  // One controller per session: the roster is the session's own composition,
  // so picker state must not leak across sessions. The map keeps a remount
  // (view switch, picker reopen) on the same roster without a refetch.
  const seats = new Map<SessionId, ExpertSeatController>()
  const seatFor = (sessionId: SessionId): ExpertSeatController => {
    let seat = seats.get(sessionId)
    if (seat === undefined) {
      seat = new ExpertSeatController(api, sessionId)
      seats.set(sessionId, seat)
    }
    return seat
  }

  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'ui-expert: dictionaries')

  // The settings 专家 tab: one controller for the whole deployment, session-
  // less, so a single document-updated refresh covers the open page.
  const tab = new SettingsExpertsTabController(api)
  ctx.effect(() => () => { tab.dispose() }, 'ui-expert: settings experts tab controller')

  ctx.slots.inject('conversation.input.expert', () => ctx.slots.register({
    name: 'conversation.input.expert',
    locale: NS,
    inject: (sessionId: SessionId): ExpertSeatInjected => {
      const seat = seatFor(sessionId)
      return {
        hooks: { expertSeat: seat.store },
        load: () => seat.load(),
        select: (expert: string | null) => seat.select(expert),
        selectTeam: (team: string | null) => seat.selectTeam(team),
      }
    },
  }, ExpertSeat))

  ctx.slots.inject('settings.plugins.tab', () => ctx.slots.register({
    name: 'settings.plugins.tab',
    id: 'experts',
    order: 20,
    label: () => t('settingsTab'),
    locale: NS,
    inject: (): SettingsExpertsTabInjected => ({
      hooks: { expertsTab: tab.store },
      load: () => tab.load(),
      setAlias: (name: string, displayName: string) => tab.setAlias(name, displayName),
      removeExpert: (name: string) => tab.removeExpert(name),
    }),
  }, SettingsExpertsTab))

  ctx.effect(() => {
    const disposers = [
      // The checkmark is the session summary's expert/team field; a selection
      // or summon made here — or by the model's own tools — lands there
      // through these events, so every tab's seat moves without a list refresh.
      ctx.remote.$on('expert/selected', (sessionId, expert) => {
        ctx.sessions.noteExpert(sessionId, expert)
      }),
      ctx.remote.$on('expert/team-selected', (sessionId, team) => {
        ctx.sessions.noteTeam(sessionId, team)
      }),
      // A settings edit on another screen (or the model's manage_experts tool)
      // moves the roster or the aliases; every live seat and the settings tab
      // re-read the whole namespace so a promote or demote lands without a
      // reload.
      ctx.remote.$on('settings/document-updated', (ns) => {
        if (ns !== EXPERT_SETTINGS_NS) return
        for (const seat of seats.values()) void seat.load()
        void tab.load()
      }),
    ]
    return () => { for (const dispose of disposers) dispose() }
  }, 'ui-expert: live checkmark and roster refresh')
}
