import { describe, expect, it } from 'vitest'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import { frameExpert, frameTeamLeader, resolveActiveExpert, resolveActiveTeam } from '../src/index.ts'

function event(type: string, data: unknown, seq: number): SessionEvent {
  return { type, seq, time: seq, data } as SessionEvent
}

describe('resolveActiveExpert', () => {
  it('returns undefined when no selection was recorded', () => {
    expect(resolveActiveExpert([event('turn/start', {}, 0)])).toBeUndefined()
  })
  it('returns the newest selection', () => {
    const events = [
      event('expert/selected', { expert: 'security-review' }, 0),
      event('expert/selected', { expert: 'first-principles' }, 1),
    ]
    expect(resolveActiveExpert(events)).toBe('first-principles')
  })
  it('returns null after the newest selection is a dismissal', () => {
    const events = [
      event('expert/selected', { expert: 'security-review' }, 0),
      event('expert/selected', { expert: null }, 1),
    ]
    expect(resolveActiveExpert(events)).toBeNull()
  })
})

describe('resolveActiveTeam', () => {
  it('returns undefined when no summon was recorded', () => {
    expect(resolveActiveTeam([event('turn/start', {}, 0)])).toBeUndefined()
  })
  it('returns the newest summon', () => {
    const events = [
      event('expert/team-selected', { team: '逆向安全团' }, 0),
      event('expert/team-selected', { team: '合规团' }, 1),
    ]
    expect(resolveActiveTeam(events)).toBe('合规团')
  })
  it('returns null after the newest summon is a dismissal', () => {
    const events = [
      event('expert/team-selected', { team: '逆向安全团' }, 0),
      event('expert/team-selected', { team: null }, 1),
    ]
    expect(resolveActiveTeam(events)).toBeNull()
  })
})

describe('frameExpert', () => {
  it('names the expert and defers to its instructions', () => {
    const frame = frameExpert({ name: 'security-review', description: 'review security' })
    expect(frame).toContain('"security-review" expert')
    expect(frame).toContain('review security')
    expect(frame).toContain('take priority')
  })
})

describe('frameTeamLeader', () => {
  it('names the team leader, the team, and each member with its specialty', () => {
    const frame = frameTeamLeader({
      team: '逆向安全团',
      members: [
        { name: 'security-review', description: 'review security' },
        { name: 'code-audit', description: 'audit code' },
      ],
    })
    expect(frame).toContain('You are the team leader (团长)')
    expect(frame).toContain('The team is "逆向安全团".')
    expect(frame).toContain('- security-review: review security')
    expect(frame).toContain('- code-audit: audit code')
    expect(frame).toContain('assign each active member a sub-task')
  })

  it('omits the team line for an ad-hoc member list', () => {
    const frame = frameTeamLeader({
      members: [{ name: 'security-review', description: 'review security' }],
    })
    expect(frame).not.toContain('The team is')
    expect(frame).toContain('- security-review: review security')
  })
})
