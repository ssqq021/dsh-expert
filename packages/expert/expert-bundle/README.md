# @deepseek-ai/dsh-expert-bundle

English | [中文](README.zh.md)

The expert capability as an installable Profile bundle: one `dsh plugin --profile <name> add` enables the full expert feature over a dsh base that does not already ship it (rc.8 and earlier). The declared `cordis.patch.yml` layer inserts the host expert service and the composer expert seat; the model-facing `expert`/`expert_team`/`manage_experts` tools ride in the same dependency closure so a preset row resolves immediately.

This package is the aggregation of the [expert capability family](../README.md): the roster, persona framing, and adoption events come from [`@deepseek-ai/dsh-expert`](../expert/README.md), the model-facing tools and pre-step adoption injection from [`@deepseek-ai/dsh-tool-expert`](../tool-expert/README.md), and the browser seat from [`@deepseek-ai/dsh-client-ui-expert`](../../client/ui-expert/README.md). Each package keeps its own contract, limitations, and Model Experience; this bundle only composes them into one installable layer.

## Install into a Profile

```sh
dsh plugin --profile <name> add @deepseek-ai/dsh-expert-bundle
dsh --profile <name>
```

Installation registers the bundle in the Profile's `dsh.profile.bundles` layer list (after `@deepseek-ai/dsh-base`), brings the three expert packages into that Profile's dependency closure, and inserts the two patch rows below over the composed entry list. Removing the package withdraws the layer and the rows on the next Profile start.

A base that already mounts the expert service (the rc.9 host plane ships `expert` in `dsh-base`) needs none of this: installing the bundle over it would insert a second `expert` row, and the settings namespace it registers once per process fails loud on the duplicate. The bundle exists for installations that predate the expert feature.

## What the patch inserts

| Row id | Package | Plane |
|---|---|---|
| `expert` | [`@deepseek-ai/dsh-expert`](../expert/README.md) | Host — the roster service, persona framing, and the `expert` settings namespace |
| `ui-expert` | [`@deepseek-ai/dsh-client-ui-expert`](../../client/ui-expert/README.md) | Web — the composer expert seat and the Settings 专家 tab |

Both rows are plain `insert` rows, so they compose over any base that lacks them and stay patchable by the layers above (the Profile's own `cordis.patch.yml` or a `--patch` overlay can replace their complete config by id).

## Granting the model-facing tools

The `expert`/`expert_team`/`manage_experts` tool row is NOT part of the patch: tool rows belong to the agent preset plane, and the shipped presets carry `tool-expert` themselves. After installing the bundle, copy the `tool-expert` row from a shipped agent preset into your own preset (a copy under `$DSH_HOME/.agent-presets`), or verify your preset already composes it:

```yaml
- id: tool-expert
  name: '@deepseek-ai/dsh-tool-expert'
  config:
    provider: spawn
```

The tool injects the host `experts` instance the bundle inserted, so no further composition is needed once the row mounts. The `provider: spawn` value names the `ctx.subagents` provider the team tool delegates to; it requires the subagent spawn backend, which `dsh-base` provides.

## Model Experience

Indirectly, through the inserted rows: the expert service frames summoned personas and the pre-step listener injects adoption messages, while the seat adds no prompt content of its own.

#### KV Cache effect

None directly; each inserted row's package owns its effect.

## Known Limitations and Deferred Work

- **Tool rows are preset-plane, not bundle rows** — the bundle inserts the host service and the seat; the model-facing tools mount only when an agent preset composes the `tool-expert` row, so a Profile that uses no preset reaches the model with the roster and seat but no summon tool.
- **Do not install over a base that already ships `expert`** — the rc.9 host plane mounts the service in `dsh-base`; adding this bundle there duplicates the `expert` row and the settings-namespace registration fails loud.
- **The browser seat requires the Web surface** — the `ui-expert` row is inert in a headless or TUI Profile that mounts no browser; the host service and the preset tool row work there without it.
