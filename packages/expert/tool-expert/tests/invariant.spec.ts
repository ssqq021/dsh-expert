/**
 * The package invariant pairs every appended `expert-adoption` user message
 * with a non-null active expert. These tests drive the companion through a
 * real store and registry, so the check runs on the true dispatch path.
 */

import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import SessionStore, { SessionId } from '@deepseek-ai/dsh-session'
import InvariantRegistry, { InvariantError } from '@deepseek-ai/dsh-invariants'
import * as ToolExpertInvariant from '../src/invariant.ts'

async function setup(): Promise<Context> {
  const ctx = new Context()
  await ctx.plugin(SessionStore)
  await ctx.plugin(InvariantRegistry, { enabled: true })
  await ctx.plugin(ToolExpertInvariant)
  return ctx
}

function adoptionMessage(name: string) {
  return createUserMessage({
    content: [{ type: 'text', text: 'adoption body' }],
    source: { kind: 'expert-adoption', name },
  })
}

function teamSummonMessage(team: string) {
  return createUserMessage({
    content: [{ type: 'text', text: 'team summon body' }],
    source: { kind: 'expert-team-summon', team },
  })
}

function invariantError(): Partial<InvariantError> {
  return { code: 'INVARIANT', packageName: '@deepseek-ai/dsh-tool-expert' }
}

describe('expert-adoption derivation invariant', () => {
  it('accepts an adoption appended while an expert is active', async () => {
    const ctx = await setup()
    const session = ctx.sessions.create(SessionId('s-ok'))
    session.append('expert/selected', { expert: 'security-review' })
    expect(() => {
      session.append('user/message', adoptionMessage('security-review'), { surfaceOp: 'append' })
    }).not.toThrow()
  })

  it('rejects an adoption appended with no selection ever recorded', async () => {
    const ctx = await setup()
    const session = ctx.sessions.create(SessionId('s-none'))
    expect(() => {
      session.append('user/message', adoptionMessage('security-review'), { surfaceOp: 'append' })
    }).toThrow(expect.objectContaining(invariantError()))
    expect(session.seq).toBe(0)
  })

  it('rejects an adoption appended after a dismissal', async () => {
    const ctx = await setup()
    const session = ctx.sessions.create(SessionId('s-dismiss'))
    session.append('expert/selected', { expert: 'security-review' })
    session.append('expert/selected', { expert: null })
    expect(() => {
      session.append('user/message', adoptionMessage('security-review'), { surfaceOp: 'append' })
    }).toThrow(expect.objectContaining(invariantError()))
    expect(session.seq).toBe(2)
  })

  it('ignores non-adoption messages and unrelated events', async () => {
    const ctx = await setup()
    const session = ctx.sessions.create(SessionId('s-other'))
    expect(() => {
      session.append('user/message', createUserMessage({
        content: [{ type: 'text', text: 'plain prose' }],
        source: { kind: 'user' },
      }), { surfaceOp: 'append' })
      session.append('turn/start', { turn: 1 })
    }).not.toThrow()
  })
})

describe('expert-team-summon derivation invariant', () => {
  it('accepts a team summon appended while a team is active', async () => {
    const ctx = await setup()
    const session = ctx.sessions.create(SessionId('s-team-ok'))
    session.append('expert/team-selected', { team: '逆向安全团' })
    expect(() => {
      session.append('user/message', teamSummonMessage('逆向安全团'), { surfaceOp: 'append' })
    }).not.toThrow()
  })

  it('rejects a team summon appended with no summon ever recorded', async () => {
    const ctx = await setup()
    const session = ctx.sessions.create(SessionId('s-team-none'))
    expect(() => {
      session.append('user/message', teamSummonMessage('逆向安全团'), { surfaceOp: 'append' })
    }).toThrow(expect.objectContaining(invariantError()))
    expect(session.seq).toBe(0)
  })

  it('rejects a team summon appended after a dismissal', async () => {
    const ctx = await setup()
    const session = ctx.sessions.create(SessionId('s-team-dismiss'))
    session.append('expert/team-selected', { team: '逆向安全团' })
    session.append('expert/team-selected', { team: null })
    expect(() => {
      session.append('user/message', teamSummonMessage('逆向安全团'), { surfaceOp: 'append' })
    }).toThrow(expect.objectContaining(invariantError()))
    expect(session.seq).toBe(2)
  })
})
