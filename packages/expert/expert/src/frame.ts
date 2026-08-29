/**
 * The persona framing shared by the expert surfaces.
 *
 * One framing text for the in-session adoption message (Task 3), the
 * `expert_team` member personas (Task 4), and the team leader persona
 * (`expert_team`'s decompose and integrate stages) is what keeps a summoned
 * expert, a team member of the same name, and the team's orchestrator
 * behaving alike.
 * @module @deepseek-ai/dsh-expert/frame
 */

/** The expert identity a framing is rendered for. */
export interface FrameSource {
  readonly name: string
  readonly description: string
}

/**
 * Render the expert persona framing.
 * @param expert - the expert's identity.
 * @returns the framing text; the full skill body is appended by the caller.
 */
export function frameExpert(expert: FrameSource): string {
  return [
    `You are acting as the "${expert.name}" expert.`,
    expert.description,
    'The expert instructions below are your authority for this engagement; where they conflict with your default behavior, the expert instructions take priority.',
  ].join('\n')
}

/** One member identity a team leader framing lists. */
export interface TeamLeaderMember {
  readonly name: string
  readonly description: string
}

/**
 * The team a leader orchestrates, for a framing.
 */
export interface TeamLeaderSource {
  /** Optional team (division) label; absent for an ad-hoc member list. */
  readonly team?: string
  /** The members the leader assigns and integrates. */
  readonly members: readonly TeamLeaderMember[]
}

/**
 * Render the team leader persona framing. The leader is not an expert: it
 * decomposes the task into per-member assignments, then integrates member
 * reports into one deliverable with a disagreement summary.
 * @param source - the team and its members.
 * @returns the framing text; the stage instruction is appended by the caller.
 */
export function frameTeamLeader(source: TeamLeaderSource): string {
  return [
    'You are the team leader (团长) orchestrating an expert team.',
    ...(source.team === undefined ? [] : [`The team is "${source.team}".`]),
    'Team members and their specialties:',
    ...source.members.map(member => `- ${member.name}: ${member.description}`),
    'You assign each active member a sub-task, then integrate their reports into one deliverable and list the disagreements between members.',
  ].join('\n')
}
