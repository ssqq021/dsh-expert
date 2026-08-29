/**
 * The expert and team a session is running under, derived from its durable log.
 *
 * The `expert/selected` event is the ONLY record of adoption: the UI picker
 * (Task 2 RPC) and the `expert` tool (Task 3) append the same event, and the
 * pre-step listener reconstructs the model-visible adoption message from it.
 * The `expert/team-selected` event is the analogous record for a summoned
 * 专家团: the picker's team card and the host RPC commit it, and the pre-step
 * listener turns it into the model-visible team-summon message that routes
 * the session's next task through `expert_team`.
 * @module @deepseek-ai/dsh-expert/activation
 */

import type { SessionEvent } from '@deepseek-ai/dsh-session'

/**
 * The expert recorded by the newest `expert/selected` event.
 * @param events - the session's event log, oldest first.
 * @returns the expert name; `null` when the newest selection is a dismissal;
 * `undefined` when no selection was ever recorded.
 */
export function resolveActiveExpert(events: readonly SessionEvent[]): string | null | undefined {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index]
    if (event?.type === 'expert/selected') return event.data.expert
  }
  return undefined
}

/**
 * The team recorded by the newest `expert/team-selected` event.
 * @param events - the session's event log, oldest first.
 * @returns the team (division) label; `null` when the newest summon is a
 * dismissal; `undefined` when no summon was ever recorded.
 */
export function resolveActiveTeam(events: readonly SessionEvent[]): string | null | undefined {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index]
    if (event?.type === 'expert/team-selected') return event.data.team
  }
  return undefined
}
