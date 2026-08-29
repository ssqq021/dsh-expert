/** Client-safe event declarations owned by the expert domain. */
import type { SessionId } from '@deepseek-ai/dsh-session/types'

declare module '@deepseek-ai/cordis' {
  interface Events {
    /**
     * One session committed a different expert (or exited the expert) to its
     * durable log. Consumers invalidate only state derived from that session.
     * @mode emit
     * @param sessionId - the session whose expert changed.
     * @param expert - the expert recorded by the committed selection; null exits.
     */
    'expert/selected'(sessionId: SessionId, expert: string | null): void
    /**
     * One session summoned a different expert team (or exited the team) to its
     * durable log. Consumers invalidate only state derived from that session.
     * @mode emit
     * @param sessionId - the session whose team changed.
     * @param team - the team (division) label recorded by the committed summon; null exits.
     */
    'expert/team-selected'(sessionId: SessionId, team: string | null): void
  }
}

export {}
