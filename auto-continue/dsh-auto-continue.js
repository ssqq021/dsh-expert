/**
 * dsh-auto-continue — automatically send 继续 when a turn ends truncated at
 * the output-token limit.
 *
 * Trigger: a `turn/end` session event whose reason is `max-tokens` (the
 * "已达到输出 token 上限 / 回答被截断" case). The plugin queues a user
 * message "继续" through agent.followup(), which wakes the driver to open the
 * next turn — exactly what a manual 继续 send does.
 *
 * Safety: at most 3 consecutive auto-continues per session; any normal
 * (non-truncated) turn end resets the counter.
 *
 * Mount (any dsh deployment, host plane):
 *   - host composition cordis.yml:
 *       - id: auto-continue
 *         file: ./dsh-auto-continue.js
 *   - or any agent preset / profile whose plane publishes host services.
 *
 * This file is a plain ES module cordis plugin — no imports, no build step.
 */
export const name = 'dsh-auto-continue'

export const inject = ['agents']

const MAX_AUTO_CONTINUES = 3

export function apply(ctx) {
  // sessionId -> consecutive max-tokens auto-continues so far.
  const consecutive = new Map()

  ctx.on('session/event', (session, event) => {
    if (event.type !== 'turn/end') return
    if (event.data.reason.kind !== 'max-tokens') {
      // A normal end clears the streak: the next truncation may auto-continue again.
      consecutive.delete(session.id)
      return
    }
    const agent = ctx.agents.get(session.id)
    if (agent === undefined) return
    const count = (consecutive.get(session.id) ?? 0) + 1
    if (count > MAX_AUTO_CONTINUES) return
    consecutive.set(session.id, count)
    const message = {
      id: `auto-continue-${session.id}-${count}-${Date.now()}`,
      role: 'user',
      content: [{ type: 'text', text: '继续' }],
      source: { kind: 'user' },
    }
    try {
      agent.followup(message)
    } catch {
      // The agent may already be disposed; drop the auto-continue.
    }
  })
}
