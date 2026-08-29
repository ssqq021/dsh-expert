# @deepseek-ai/dsh-client-ui-expert

English | [中文](README.zh.md)

The composer's expert seat, a pure browser surface plugin. The browser half occupies the conversation-declared `conversation.input.expert` single seat (immediately after the leading "+" command button) with a 专家 chip that opens the session's expert picker, and contributes the Settings 专家 tab (`settings.plugins.tab`, id `experts`) inside the Plugins section for managing the user's curated roster; the node half is an empty apply (the roster row). Expert behavior itself — the roster, the `expert/selected` adoption event, and the `expert` settings namespace — is owned by [`@deepseek-ai/dsh-expert`](../../expert/expert/README.md), composed independently on the host roster.

The picker is a team-first surface: every roster division renders as one summonable 专家团 row (the team label plus its member count), and summoning a team commits `expert.teamSelect`, whose `expert/team-selected` event makes the model run the session's task through `expert_team` — so a team like 逆向安全团 is one card, not one row per member. Promoted experts without a division render as plain rows and adopt individually via `expert.select`. A search box flattens to matching experts while a query is active. The active expert or team — the session summary's `expert` or `team` field — carries the trailing check; 退出专家 exits it. Each row shows the display alias when one is set and renders the bundled Chinese summary; the picker only adopts or summons, since roster management happens in Settings and through the model's `manage_experts` tool.

The settings tab renders the session-less `expert.catalog` roster (the host composition's global skill layer filtered to the promoted set) as a team-first list: every roster division collapses into one 专家团 card (the team label plus its member count) that expands to the member cards — each card shows the display name (the `expert` namespace's `aliases` override, else the skill name), a bundled Chinese summary ([`zh-summaries.ts`](src/client/zh-summaries.ts)) with the catalog description as fallback, the team/division tag, a rename affordance, and a remove action; experts without a division render as plain cards — with no adoption path, since a settings surface has no session. Renaming writes a display alias; removing demotes the expert back to a plain skill; an empty roster shows a hint that experts are created by converting skills in conversation. Both surfaces read the same namespace, so a promote, demote, or rename made by the model's `manage_experts` tool stays live through the pushed `settings/document-updated` event.

The seat honours the composer's `{ locked }` owner share by refusing interaction while the bar is disabled, and suppresses double selects while a pick is in flight. Selection commits through the `expert.select` RPC and team summons through `expert.teamSelect`; the forwarded `expert/selected` and `expert/team-selected` events keep the checkmark live without a list refresh.

## Model Experience

None, as the picker only drives the `expert.select` and `expert.teamSelect` RPCs, which append the same durable `expert/selected` and `expert/team-selected` events the model-facing tools write — the adoption and team-summon messages the model sees are derived from those events by `@deepseek-ai/dsh-expert`, so the browser surface adds no prompt content and nothing the model is not equally able to request. The settings tab writes only the `expert` settings namespace (promote/remove/rename), which the host applies to every session's roster.

#### KV Cache effect

None: the seat never touches the request prefix.

## Known Limitations and Deferred Work

- **Per-session seat state is never evicted** — the seats map keeps a closed session's controller until the session list drops it; a small object per closed session, matching sibling seat behavior.
- **The settings roster is the global layer only** — workspace-specific skills (preset-owned discovery, e.g. a project's `.agents/skills`) are session-scoped concerns and do not appear in the 专家 tab's candidate view; in the shipped web composition the global layer is empty unless a deployment adds host-level skill rows, so the roster is empty until the user converts skills.
- **No in-tab "add expert" flow** — conversion happens in conversation through the model's `manage_experts` tool (a single skill becomes an expert, a pack becomes a 专家团); the tab only renames and removes.
- **Team cards do not reflect the `expert_team` execution cap** — the picker renders a team row from the roster division however large it is, while the `expert_team` tool runs at most 8 members; summoning an oversized team fails when the model calls the tool.
