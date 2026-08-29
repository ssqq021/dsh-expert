/**
 * Package-owned invariant companion for `@deepseek-ai/dsh-expert`.
 * @module @deepseek-ai/dsh-expert/invariant
 */

import type { Context } from '@deepseek-ai/cordis'
import type { Session, SessionEvent, SessionId } from '@deepseek-ai/dsh-session'
import type { InvariantFailure, InvariantInstaller } from '@deepseek-ai/dsh-invariants'

const PACKAGE_NAME = '@deepseek-ai/dsh-expert'

/** Cordis companion plugin name. */
export const name = 'expert-invariant'
/** Service required before the companion can reserve package ownership. */
export const inject = ['invariants']

/**
 * Install the re-emission pairing check: every `expert/selected` and
 * `expert/team-selected` session event must be re-emitted as the same-named
 * ctx event, and every such ctx event must be backed by the session event
 * currently being published.
 *
 * Both observations happen on `internal/dispatch`, so listener order between
 * the service's re-emit listener and this companion never matters. Appends are
 * synchronous and non-reentrant, and the service re-emits synchronously inside
 * the same `session/event` dispatch, so at most one selection/summon is being
 * published at a time: the `session/event` dispatch stages the record, the
 * re-emit marks it emitted, and the NEXT `session/event` dispatch fails a
 * record that was never re-emitted. A record that is a session's last event
 * is therefore checked when a later event dispatches; a live session that
 * never appends again cannot be checked.
 * @param ctx - Cordis context carrying the invariant service.
 * @param fail - reporter bound to the registering package name.
 */
const install: InvariantInstaller = (ctx: Context, fail: InvariantFailure) => {
  let pending: { event: SessionEvent; emitted: boolean } | undefined

  ctx.on('internal/dispatch', (_mode, eventName, args) => {
    if (eventName === 'session/event') {
      const [, event] = args as [Session, SessionEvent]
      if (pending !== undefined && !pending.emitted) {
        const stale = pending
        pending = undefined
        return fail(`${stale.event.type} session event seq ${stale.event.seq} was not re-emitted as a ${stale.event.type} ctx event`)
      }
      pending = undefined
      if (event.type === 'expert/selected' || event.type === 'expert/team-selected') {
        pending = { event, emitted: false }
      }
      return
    }
    if (eventName === 'expert/selected' || eventName === 'expert/team-selected') {
      const [sessionId, value] = args as [SessionId, string | null]
      if (pending === undefined || pending.event.type !== eventName) {
        return fail(`${eventName} ctx event for session ${String(sessionId)} (${String(value)}) has no matching session event being published`)
      }
      pending.emitted = true
      return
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
