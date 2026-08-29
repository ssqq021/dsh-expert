/**
 * The package invariant pairs every committed `expert/selected` session event
 * with its bus re-emission. These tests drive the companion through a real
 * store and registry, so the staging and sweep run on the true dispatch path.
 */

import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import SessionStore, { SessionId } from '@deepseek-ai/dsh-session'
import SkillRegistry from '@deepseek-ai/dsh-skill'
import InvariantRegistry, { InvariantError } from '@deepseek-ai/dsh-invariants'
import Experts from '../src/index.ts'
import * as ExpertInvariantCompanion from '../src/invariant.ts'
// Type-only: resolves the typed `expert/selected` bus event this companion pairs.
import type {} from '@deepseek-ai/dsh-expert/types'

async function setup(withService: boolean): Promise<Context> {
  const ctx = new Context()
  await ctx.plugin(SessionStore)
  await ctx.plugin(SkillRegistry)
  await ctx.plugin(InvariantRegistry, { enabled: true })
  if (withService) await ctx.plugin(Experts)
  await ctx.plugin(ExpertInvariantCompanion)
  return ctx
}

function invariantError(): Partial<InvariantError> {
  return { code: 'INVARIANT', packageName: '@deepseek-ai/dsh-expert' }
}

describe('expert re-emission invariant', () => {
  it('accepts a selection that the service re-emits', async () => {
    const ctx = await setup(true)
    const session = ctx.sessions.create(SessionId('s-ok'))
    session.append('expert/selected', { expert: 'security-review' })
    session.append('expert/selected', { expert: 'first-principles' })
    expect(() => {
      session.append('turn/start', { turn: 1 })
    }).not.toThrow()
  })

  it('rejects a selection that is never re-emitted', async () => {
    const ctx = await setup(false)
    const session = ctx.sessions.create(SessionId('s-forward'))
    session.append('expert/selected', { expert: 'security-review' })
    expect(() => {
      session.append('turn/start', { turn: 1 })
    }).toThrow(expect.objectContaining(invariantError()))
    expect(session.seq).toBe(1)
  })

  it('rejects a ctx emit that no session event backs', async () => {
    const ctx = await setup(true)
    const session = ctx.sessions.create(SessionId('s-inverse'))
    expect(() => {
      ctx.emit('expert/selected', session.id, 'security-review')
    }).toThrow(expect.objectContaining(invariantError()))
  })
})
