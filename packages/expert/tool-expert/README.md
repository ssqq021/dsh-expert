# @deepseek-ai/dsh-tool-expert

English | [中文](README.zh.md)

The model-facing expert surface: a summon/dismiss tool, a WorkBuddy-style team-delegation tool, a roster-management tool, and the pre-step adoption injection. Adoption state is the session's `expert/selected` events — the `expert` tool appends the same event the web picker writes, so both paths share one durable stream, and the pre-step listener derives the model-visible adoption message (persona framing + full skill body) from the newest event. The message is a deterministic derivation of the logged event, reconstructable on resume and fork (model-visible ⟺ logged); the [expert capability](../../expert/expert/README.md) owns the roster, the persona framing, and the active-state derivation.

Requires `ctx.agents`, `ctx.tools`, `ctx.experts`, `ctx.settings`, and `ctx.skills` (`inject: ['agents', 'tools', 'experts', 'settings', 'skills']`); `ctx.subagents` is resolved optionally via `ctx.get('subagents')` and used only by the team tool.

## Configuration

`provider` (required) names the `ctx.subagents` provider the team tool delegates to (e.g. `spawn`). `summonToolName` (default `expert`), `teamToolName` (default `expert_team`), and `manageToolName` (default `manage_experts`) name the three model-facing tools.

## Tool contract

The `expert` tool summons or dismisses one expert in the calling agent's session. `summon` requires the exact expert name from the session skill catalog and appends `{ type: 'expert/selected', data: { expert: <name> } }`; an unknown, non-invocable, or un-promoted name fails with the available roster. `dismiss` appends `{ expert: null }`. A summon also appends `{ type: 'expert/team-selected', data: { team: null } }` before the selection unless the team stream is already dismissed, so an adoption and a summon never both hold — the web picker's `expert.select` commits the same pair. A call without a calling agent (no `exec.agent`) is rejected. The tool's only mutation is the `session.append` — no separate adoption state exists.

The `manage_experts` tool maintains the user's expert roster — the curated subset of skills they converted into experts. `promote { name, alias?, team? }` turns one skill into an expert (the skill itself is untouched and stays available through the `skill` tool); `promote { provider, team }` turns every model-invocable skill of one provider into a team, which is how a multi-skill pack becomes a 专家团; `demote { name }` removes one from the roster; `list` reports the current roster with aliases and teams. It writes the `expert` settings namespace (`{ enabled, aliases, teams }`), so a skill is an expert only after promotion, and a composition without a settings provider refuses the tool.

The `expert_team` tool runs a task through a team the WorkBuddy way, in three stages: a team leader (团长) first decomposes the task into per-member assignments (structured output through the subagent seam's `outputSchema`), the assigned members run their sub-tasks in parallel, and the leader then integrates the member reports into one deliverable with a disagreement summary. Members come from `team` (every promoted expert under that division label) and/or `experts` (explicit names); at least one is required, and a team resolves to its roster members in catalog order. A team accepts at most 8 members, started 4 at a time in deterministic batches; a member failure never fails the team, it is reported per-member alongside the completed members. The leader's decompose stage is load-bearing: a leader failure (start or result rejection, a non-`completed` stop reason, a missing or malformed structured plan, an assignment naming an unknown member) fails the whole call, because no faithful plan exists to execute. A failed integrate stage is reported, not fatal: the member reports still reach the parent model. Children may not summon another team when the calling session sees the tool (the team tool is denied in their tool filter). Results settle into `{ plan: { assignments: [{ expert, task }] }, team: [{ name, status, output?, error? }], deliverable: { status, output?, disagreements?, error? } }`. The tool registers only while the configured provider is registered, so the model sees it exactly when delegations can start; a provider without the `persona` and `outputSchema` capabilities rejects the call with the subagent seam's `UNSUPPORTED_CAPABILITY` error.

The pre-step adoption listener injects one `expert-adoption` user message into every step while a selection is active: the shared persona framing plus the full skill body, loaded through the calling agent's scoped view. A dismissal or an absent selection injects nothing; an adoption already proposed for the step is replaced in place when the active expert changed, removed when it no longer resolves, and left alone when it already matches. The expert body is loaded before the step decision returns, so the injection is deterministic per step. The same listener derives an `expert-team-summon` user message from the newest `expert/team-selected` event: it names the summoned 专家团 and directs the model to run the session's task through the `expert_team` tool with that team label, so a picker team card (the host `expert.teamSelect` RPC) becomes a full team execution.

The separately published `./invariant` companion rejects an `expert-adoption` message appended to a session whose newest `expert/selected` event is a dismissal or absent, and an `expert-team-summon` message whose newest `expert/team-selected` event is a dismissal or absent.

## Model Experience

### Tool schema

#### What the model sees

The generated [`expert`, `expert_team`, and `manage_experts` schemas](../../../docs/tool-catalog.md#deepseek-aidsh-tool-expert): the summon tool's description routes parallel expert work to the team tool, the team tool describes the leader-driven decompose → assign → integrate flow and accepts a `team` label or an `experts` list, and the roster tool turns skills the user hands over into experts or expert teams without modifying the skills.

#### Token effect

Fixed schema cost per request where the tools are visible.

#### KV Cache effect

Prefix-stable while the tool definitions and visibility are unchanged. Shadowing, restrictions, or plugin lifecycle changes may invalidate reuse from these schemas.

### Adoption injection

#### What the model sees

While a selection is active, each step receives one `expert-adoption` user message containing the persona framing and the full skill body. While a team summon is active, each step instead receives one `expert-team-summon` user message naming the 专家团 and directing the task through `expert_team`. Either message is replaced, not accumulated, when the selection/summon changes, and disappears on dismissal.

#### Token effect

Each adoption message carries one skill body per step; repeated turns under an unchanged selection repeat the same body. A team-summon message carries no skill body — it is a short routing instruction.

#### KV Cache effect

Append-only; the adoption or summon lands inside the step's message batch after the reusable request prefix and does not invalidate existing KV-cache entries.

### Expert team delegation

#### What the model sees

One `expert_team` call returns the leader's assignment plan, every member's settled result, and the leader's integrated deliverable with a disagreement summary, rendered as one text: a `# Team plan` section listing each assignment, one `## <name>` section per member (with `(failed)` markers and errors), and a `# Deliverable` section with a `# Disagreements` list when members disagreed. A failed integration is rendered as `# Deliverable (failed)` with the error; the member reports stay visible.

#### Token effect

Each team call consumes one leader decompose run, one child-agent run per assigned member, and one leader integrate run — the leader and member transcripts are logged by the subagent capability, and the tool itself stores no extra state.

#### KV Cache effect

The child and leader transcripts are separate sessions; the parent call's result content is appended after the reusable request prefix and does not invalidate existing KV-cache entries.

## Known Limitations and Deferred Work

- **Selected expert can outlive its skill** — the adoption listener drops the message when the active expert no longer resolves, but the durable `expert/selected` event itself stays in the log; a later session read still sees the name.
- **No dismissal on expert removal** — an expert that leaves the catalog is silently dropped from the model view rather than reverted by a logged `{ expert: null }` event.
- **Team members share no context** — each member works from its assigned sub-task and its own skill body only; there is no shared scratchpad (YAGNI).
- **Team leader is a synthetic persona** — the 团长 has no skill body of its own; its decompose and integrate instructions are the fixed prompts documented above, so a team cannot pick its own leader.
