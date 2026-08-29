# @deepseek-ai/dsh-expert

English | [中文](README.zh.md)

The expert capability: a model-invocable skill wrapped as a persona — but only after the user promotes it. The roster is a projection of the session-scoped skill registry (`isModelInvocable` only, filtered to the user's `enabled` list), so no new file format or provider exists; the [skill family](../../skill/README.md) owns the underlying catalog, and converting a skill into an expert never modifies the skill. Mounted on the host plane, `this.ctx.skills` is the host registry, and every consumer (the `expert`/`expert_team` tools, the host RPC) passes the session scope in lookup options, so each roster read is already session-scoped.

## Service contract

`ctx.experts` is a registry over the promoted model-invocable skills, presented as experts. `list()` returns the promoted summaries in the skill catalog's order (a skill is never an expert until the user converts it, and a composition without a settings provider curates nothing, so its roster is empty); `get(name)` returns one promoted expert with its full skill body, or `undefined` when the name is unknown, not model-invocable, or not promoted. `frame(expert)` renders the persona framing shared verbatim by the in-session adoption message and the `expert_team` member personas, and `frameTeamLeader(source)` renders the 团长 persona framing shared by the team tool's decompose and integrate stages. `active(session)` derives the session's current expert from its event log — the newest `expert/selected` value, `null` for a dismissal, `undefined` when none was ever recorded; `activeTeam(session)` derives the session's summoned team the same way from `expert/team-selected` events. The `expert/selected` and `expert/team-selected` session events are the only records of adoption and summon: the UI picker and the host RPC append them, and the model-visible adoption/summon messages are deterministic derivations of them (model-visible ⟺ logged). The service re-emits each committed event as a same-named bus notification. It also registers the `expert` settings namespace (`{ enabled: string[], aliases: Record<string, string>, teams: Record<string, string> }`, all default empty) when a settings provider is composed, so configuration clients can read and mutate the promoted roster, the display names browser surfaces show, and the team (division) labels a pack promotion groups under.

The separately published `./invariant` companion pairs every committed `expert/selected` and `expert/team-selected` session event with its bus re-emission and rejects a record that is never re-emitted or a ctx event no session event backs.

## Model Experience

Indirectly, through the expert tool and the pre-step adoption listener, which inject the persona framing and the full skill body into the model request.

#### KV Cache effect

The package registers no request context of its own; the adoption message a consumer derives from `frameExpert` and the skill body is replaced whenever the session appends a new `expert/selected` event and stays identical across turns that do not re-select.

## Known Limitations and Deferred Work

- **`expert.enabled` is consumed by the picker and the model tools only** — the settings namespace is read by the browser picker and the `expert`/`expert_team` tools; the host `expert.list` RPC and the service filter the roster to it, while the `skill` tool and the slash gesture ignore it entirely (converting is curation, not a hard block). The same holds for `expert.aliases` and `expert.teams`: display names and team labels never change the model-visible identity, which stays the skill name.
- **Skill-derived experts carry no `division`** — the division taxonomy field on the roster is the external persona directory's mechanism; experts projected from the skill catalog have no division and group under 通用.
- **Selected expert can outlive its skill** — `resolveActiveExpert` returns the last selected name even when the underlying skill has since left the catalog; consumers must handle a `get()` that returns `undefined` for an active expert.
- **Re-emission invariant checks on the next dispatch** — a selection that is a session's last event is only checked when a later event dispatches; a live session that never appends again is not checked.
