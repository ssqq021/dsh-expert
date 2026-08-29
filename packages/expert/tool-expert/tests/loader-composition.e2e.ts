/**
 * Keyless REAL-composition coverage for the expert feature: summon → adoption
 * injection → team delegation, through a Loader-booted test-only cordis.yml
 * and a scripted model. The parent log's `expert/selected` event is the
 * durable record of the summon. The adoption message the model saw is NOT a
 * logged record — it is a deterministic step-time derivation of that event —
 * so it is asserted from the scripted adapter's captured request dump (the
 * driver writes the assembled messages of the turn after the summon to the
 * temp workspace). The team leg is asserted from the parent's tool result and
 * the child session's own persisted transcript.
 */

import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { type SessionEvent } from '@deepseek-ai/dsh-session'
import { runLoaderSmoke } from '@deepseek-ai/dsh-loader-smoke'

const fixtureDir = new URL('./fixtures/', import.meta.url)
const driver = fileURLToPath(new URL('driver.ts', fixtureDir))
const configPath = fileURLToPath(new URL('cordis.yml', fixtureDir))
const repoTsconfig = fileURLToPath(new URL('../../../../tsconfig.json', import.meta.url))

/** One message as the scripted model dumped it, reconstructed by the test. */
interface CapturedMessage {
  readonly id: string
  readonly role: string
  readonly content: readonly { type: string; text?: string }[]
  readonly source: { readonly kind: string } & Record<string, unknown>
}

async function jsonlFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true })
  const paths = await Promise.all(entries.map(async (entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return jsonlFiles(path)
    return entry.isFile() && entry.name.endsWith('.jsonl') ? [path] : []
  }))
  return paths.flat()
}

async function sessionEvents(log: string): Promise<SessionEvent[]> {
  const lines = (await readFile(log, 'utf8')).trimEnd().split('\n')
  return lines.slice(1).map(line => JSON.parse(line) as SessionEvent)
}

/** The joined text of one message's content blocks. */
function messageText(message: { content: readonly { type: string; text?: string }[] }): string {
  return message.content
    .filter(block => block.type === 'text')
    .map(block => block.text ?? '')
    .join('')
}

/** The rendered text of a tool-result event's model-facing content. */
function toolResultText(event: Extract<SessionEvent, { type: 'tool/result' }>): string {
  return event.data.message.content[0].content
    .filter(block => block.type === 'text')
    .map(block => block.text)
    .join('')
}

describe('expert summon and team through a real cordis.yml', () => {
  it('adopts the expert, injects the adoption message, and completes one team member', async () => {
    let events: SessionEvent[] = []
    let childEvents: SessionEvent[] = []
    let captured: CapturedMessage[] = []
    const { stderr } = await runLoaderSmoke({
      label: 'expert summon/team composition smoke',
      tempDirPrefix: 'expert-composition-e2e-',
      binScript: driver,
      libBinScript: driver,
      configPath,
      tsconfigPath: repoTsconfig,
      // The full spine plus parent and child turns boot from source under tsx
      // with room to spare; mirror the SDK child smoke's window.
      processTimeoutMs: 120_000,
      prepare: async (cwd) => {
        // The roster is promotion-gated: seed the user settings document with
        // the fixture skill promoted under no team, so the summon and the team
        // tool can resolve `security-review`.
        await mkdir(join(cwd, '.dsh'), { recursive: true })
        await writeFile(join(cwd, '.dsh', 'settings.yaml'), [
          'expert:',
          '  enabled:',
          '    - security-review',
          '  aliases: {}',
          '  teams: {}',
          '',
        ].join('\n'), 'utf8')
      },
      inspect: async (cwd) => {
        const logs = await jsonlFiles(join(cwd, '.sessions'))
        // Parent plus the leader decompose child, the member child, and the
        // leader integrate child.
        expect(logs).toHaveLength(4)
        const byEvents = await Promise.all(logs.map(async log => ({
          session: await sessionEvents(log),
        })))
        const parentEntry = byEvents.find(entry => !entry.session.some(event => event.type === 'subagent/descriptor'))
        const children = byEvents.filter(entry => entry.session.some(event => event.type === 'subagent/descriptor'))
        expect(parentEntry, 'expected one parent session log without a subagent descriptor').toBeDefined()
        expect(children).toHaveLength(3)
        // The member child is the one whose request header carries the expert
        // persona; the leader children carry the team leader persona.
        const memberEntry = children.find(entry => entry.session.some(event =>
          event.type === 'request/header'
          && event.data.header.system?.includes('You are acting as the "security-review" expert.') === true))
        expect(memberEntry, 'expected one member child log with the expert persona').toBeDefined()
        events = parentEntry!.session
        childEvents = memberEntry!.session
        captured = JSON.parse(await readFile(join(cwd, 'captured-requests.json'), 'utf8')) as CapturedMessage[]
      },
    })
    expect(stderr).not.toContain('UNHANDLED')

    // The summon tool appended its selection to the parent log exactly once.
    const selections = events.filter((event): event is Extract<SessionEvent, { type: 'expert/selected' }> =>
      event.type === 'expert/selected')
    expect(selections).toHaveLength(1)
    expect(selections[0]?.data).toEqual({ expert: 'security-review' })

    // The scripted sequence reached the model as two tool calls, summon first.
    const calls = events.filter((event): event is Extract<SessionEvent, { type: 'tool/call' }> =>
      event.type === 'tool/call')
    expect(calls.map(call => call.data.name)).toEqual(['expert', 'expert_team'])
    expect(JSON.parse(calls[1]!.data.arguments)).toEqual({
      task: 'review the codebase for security issues',
      experts: ['security-review'],
    })

    // The adoption message the model saw on the turn after the summon: the
    // driver's captured request dump carries one expert-adoption message whose
    // text contains the persona framing and the full skill body.
    expect(captured.length).toBeGreaterThan(0)
    const adoption = captured.find(message => message.source.kind === 'expert-adoption')
    expect(adoption, 'expected an expert-adoption message in the captured request dump').toBeDefined()
    const adoptionText = messageText(adoption!)
    expect(adoptionText).toContain('You are acting as the "security-review" expert.')
    expect(adoptionText).toContain('Review code and configuration for security issues')
    expect(adoptionText).toContain(
      'You are a thorough security reviewer. Check for injection, authz gaps, secret handling, and dependency risks.',
    )

    // The team tool returned the leader plan, one completed member, and the
    // integrated deliverable, rendered into the parent's tool result.
    const results = events.filter((event): event is Extract<SessionEvent, { type: 'tool/result' }> =>
      event.type === 'tool/result')
    expect(results).toHaveLength(2)
    const teamText = toolResultText(results[1]!)
    expect(teamText).toContain('# Team plan')
    expect(teamText).toContain('- security-review: review the codebase for security issues')
    expect(teamText).toContain('## security-review')
    expect(teamText).not.toContain('(failed)')
    expect(teamText).toContain('Security review complete: the reviewed code has no unresolved issues.')
    expect(teamText).toContain('# Deliverable')
    expect(teamText).toContain('Integrated review: the reviewed code has no unresolved issues.')

    // The member child ran a real turn under the expert persona: its own
    // transcript carries the descriptor, the framed persona header, and an
    // answer.
    expect(childEvents.some(event => event.type === 'subagent/descriptor')).toBe(true)
    expect(childEvents.some(event =>
      event.type === 'request/header'
      && event.data.header.system?.includes('You are acting as the "security-review" expert.') === true)).toBe(true)
    const childAnswers = childEvents.filter(event => event.type === 'assistant/message')
    expect(childAnswers.length).toBeGreaterThan(0)
    const childText = childAnswers.map(event => messageText(event.data.message)).join('')
    expect(childText).toContain('Security review complete: the reviewed code has no unresolved issues.')
    // 15s of vitest headroom past the subprocess deadline, mirroring
    // LOADER_SMOKE_TEST_TIMEOUT_MS's margin over the default window.
  }, 135_000)
})
