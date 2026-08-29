/**
 * Scripted model for the expert composition smoke: the parent summons the
 * `security-review` expert on its first request, then delegates one
 * `expert_team` turn. The spawned children answer per stage: the team leader
 * (团长) decompose run reports its assignments through the structured-output
 * tool, the member answers directly, and the leader integrate run reports the
 * deliverable through the structured-output tool. On the turn after the
 * summon, the assembled request messages are dumped to
 * `captured-requests.json` in the process cwd (the isolated temp workspace)
 * so the driving e2e can assert the adoption message the model saw — it is a
 * deterministic step-time derivation of the logged `expert/selected` event,
 * not itself a logged record.
 */

import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { GenerateOptions, StreamChunk } from '@deepseek-ai/dsh-llm'
import { CallId, LlmAdapter } from '@deepseek-ai/dsh-llm'

/** Where the driving e2e reads the assembled request messages back from. */
const CAPTURE_FILE = join(process.cwd(), 'captured-requests.json')

/** The member's scripted final answer, asserted on both the team result and the child transcript. */
const CHILD_ANSWER = 'Security review complete: the reviewed code has no unresolved issues.'

/** The leader's scripted deliverable, asserted on the team result. */
const LEADER_DELIVERABLE = 'Integrated review: the reviewed code has no unresolved issues.'

/** The joined text of one message's content blocks. */
function textOf(content: readonly { type: string; text?: string }[]): string {
  return content
    .filter(block => block.type === 'text')
    .map(block => block.text ?? '')
    .join('')
}

/** The rendered text of the newest tool-result block across the messages. */
function newestToolResultText(messages: readonly GenerateOptions['messages'][number][]): string {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]
    if (message === undefined) continue
    for (const block of message.content) {
      if (block.type === 'tool-result') return textOf(block.content)
    }
  }
  return ''
}

/** Stream one tool call with the full arguments in a single delta. */
function* toolCall(callId: string, name: string, args: string): Generator<StreamChunk> {
  yield { type: 'block-start', index: 0, blockType: 'tool-call' }
  yield { type: 'tool-call-delta', index: 0, id: CallId(callId), name, argumentsDelta: args }
  yield { type: 'block-end', index: 0, block: { type: 'tool-call', id: CallId(callId), name, arguments: args } }
  yield { type: 'usage', usage: { inputTokens: 10, outputTokens: 5 } }
  yield { type: 'finish', reason: { kind: 'tool-calls' } }
}

/** Stream one final text answer. */
function* text(reply: string): Generator<StreamChunk> {
  yield { type: 'block-start', index: 0, blockType: 'text' }
  yield { type: 'text-delta', index: 0, text: reply }
  yield { type: 'block-end', index: 0, block: { type: 'text', text: reply } }
  yield { type: 'usage', usage: { inputTokens: 10, outputTokens: reply.length } }
  yield { type: 'finish', reason: { kind: 'stop' } }
}

/**
 * Test adapter for the `mock-expert` model. Requests are told apart by their
 * content: the parent's first turn carries no tool result yet, the turn after
 * the summon carries the summon tool result plus the adoption message, the
 * leader decompose child carries the decompose prompt, the member child's own
 * turn carries its full-instructions prompt, the leader integrate child
 * carries the member reports, and the final parent turn carries the rendered
 * team result.
 */
class MockExpertAdapter extends LlmAdapter {
  async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    const toolResultText = newestToolResultText(options.messages)
    const joined = options.messages.map(message => textOf(message.content)).join('\n')
    if (toolResultText.includes('Summoned expert')) {
      // The turn after the summon: capture the assembled request, then
      // assemble the team from the driver's own task text.
      await writeFile(CAPTURE_FILE, JSON.stringify(options.messages, null, 2))
      const taskMessage = options.messages.find(message => message.source.kind === 'user')
      const args = JSON.stringify({
        task: textOf(taskMessage?.content ?? []),
        experts: ['security-review'],
      })
      yield* toolCall('call-team', 'expert_team', args)
      return
    }
    if (joined.includes('Task to decompose:')) {
      // The leader decompose child: report one assignment for the member.
      const args = JSON.stringify({
        assignments: [{ expert: 'security-review', task: 'review the codebase for security issues' }],
      })
      yield* toolCall('leader-plan', 'structured_output', args)
      return
    }
    if (joined.includes('Member reports:')) {
      // The leader integrate child: report the integrated deliverable.
      const args = JSON.stringify({ deliverable: LEADER_DELIVERABLE, disagreements: [] })
      yield* toolCall('leader-integrate', 'structured_output', args)
      return
    }
    if (toolResultText.includes('## security-review') || joined.includes('Your full instructions follow:')) {
      yield* text(CHILD_ANSWER)
      return
    }
    yield* toolCall('call-summon', 'expert', JSON.stringify({ action: 'summon', name: 'security-review' }))
  }
}

export const name = 'mock-llm'
export const inject = ['llm']

/**
 * Register the scripted adapter under the `mock` provider.
 * @param ctx - the plugin context supplying `ctx.llm`.
 */
export function apply(ctx: Context): void {
  ctx.llm.registerAdapter(['mock'], new MockExpertAdapter())
}
