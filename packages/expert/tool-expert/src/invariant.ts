/**
 * Package-owned invariant companion for `@deepseek-ai/dsh-tool-expert`.
 * @module @deepseek-ai/dsh-tool-expert/invariant
 */

/* jscpd:ignore-start */
import type { Context } from '@deepseek-ai/cordis'
import type { Session, SessionEvent } from '@deepseek-ai/dsh-session'
import { resolveActiveExpert, resolveActiveTeam } from '@deepseek-ai/dsh-expert'
import type { InvariantFailure, InvariantInstaller } from '@deepseek-ai/dsh-invariants'

const PACKAGE_NAME = '@deepseek-ai/dsh-tool-expert'

/** Cordis companion plugin name. */
export const name = 'tool-expert-invariant'
/** Service required before the companion can reserve package ownership. */
export const inject = ['invariants']

/**
 * Install the derivation checks: an `expert-adoption` user message may be
 * appended to a session only while that session's newest `expert/selected`
 * event names an expert, and an `expert-team-summon` user message only while
 * the newest `expert/team-selected` event names a team — a dismissal or an
 * absent selection leaves nothing to derive, so any message reaching the
 * model in that state is a derivation violation.
 *
 * Observed on `internal/dispatch` because the `session/event` notification
 * fires after the event is already in `session.events`, and the check must
 * read the log the model-visible derivation reads. Listener order never
 * matters: the check stages nothing and fails the append synchronously before
 * it is committed.
 * @param ctx - Cordis context carrying the invariant service.
 * @param fail - reporter bound to the registering package name.
 */
const install: InvariantInstaller = (ctx: Context, fail: InvariantFailure) => {
  ctx.on('internal/dispatch', (_mode, eventName, args) => {
    if (eventName !== 'session/event') return
    const [session, event] = args as [Session, SessionEvent]
    if (event.type !== 'user/message') return
    if (event.data.source.kind === 'expert-adoption') {
      const active = resolveActiveExpert(session.events)
      if (active === undefined || active === null) {
        fail(`expert-adoption message at seq ${event.seq} appears while no expert is active (newest selection was ${String(active)})`)
      }
      return
    }
    if (event.data.source.kind === 'expert-team-summon') {
      const active = resolveActiveTeam(session.events)
      if (active === undefined || active === null) {
        fail(`expert-team-summon message at seq ${event.seq} appears while no team is active (newest summon was ${String(active)})`)
      }
    }
  }, { global: true })
}

/**
 * Register this package's invariant companion.
 * @param ctx - Cordis context carrying the invariant service.
 * @returns the installed registration's disposer after setup succeeds.
 */
export const apply = (ctx: Context): Promise<() => void> =>
  Promise.resolve(ctx.invariants.register(PACKAGE_NAME, install))
/* jscpd:ignore-end */
