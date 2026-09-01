# dsh-expert — Expert & Expert Team for DeepSeek Harness

English | [中文](README.zh.md)

Turn the skills in your DeepSeek Harness session into **experts** — model-invocable skills wrapped as personas — and summon **expert teams** (专家团) the WorkBuddy way: a team leader decomposes your task, the members run their assignments in parallel, and the leader integrates the reports into one deliverable with a disagreement summary.

This repository is the standalone distribution of the expert capability family. It carries the full source of the four packages that make up the feature, plus a one-command installer and a README that tells you exactly how to get it running.

## What you get

| Package | Role |
|---|---|
| `@deepseek-ai/dsh-expert` | The expert service: roster projection, persona framing, active-state derivation, `expert/selected` session event |
| `@deepseek-ai/dsh-tool-expert` | The model-facing tools (`expert`, `expert_team`, `manage_experts`) and the pre-step adoption injection |
| `@deepseek-ai/dsh-client-ui-expert` | The browser expert seat: composer picker + Settings 专家 tab |
| `@deepseek-ai/dsh-expert-bundle` | The installable Profile bundle that wires the service and the browser seat over a base that lacks them |

Highlights:

- **Adopt an expert** in conversation — the model gets the persona framing and the full skill body on every step.
- **Summon a 专家团** — one card in the picker runs a whole team: leader decompose → members in parallel → integrated deliverable with disagreements.
- **Manage your roster** — promote a skill into an expert, pack a multi-skill provider into a team, rename, remove; all from Settings or with the model's `manage_experts` tool.
- **Team-first UI** — every roster division collapses into one summonable team card.

## Requirements

- A checkout of [deepseek-harness](https://github.com/deepseek-ai/deepseek-harness) (the `dsh` agent harness), Node `^22.19 || >=24`, and `pnpm`.
- The four expert packages are **not yet published to npm** (they target the upcoming dsh `rc.8+` release), so installation is source-based today — see below.

## Screenshots

The 专家 seat beside the composer's "+" button, and the picker opened over a session — the 逆向安全团 team card (2 members) next to the 通用 group:

![Expert seat in the composer](docs/screenshots/seat.png)
![Expert picker with a team card and a general expert](docs/screenshots/picker.png)

After adopting an expert, the seat shows the active expert; the Settings 专家 tab manages the promoted roster (rename / remove) as team-first cards:

![Seat with an active expert](docs/screenshots/seat-active.png)
![Settings experts tab](docs/screenshots/settings.png)

## Installation

### Option A — install into your deepseek-harness workspace (current, recommended)

Copy the four packages into the matching paths of your harness checkout, install, and add the bundle to a profile:

```sh
# from this repository
cp -r packages/expert/expert packages/expert/tool-expert packages/expert/expert-bundle <your-harness>/packages/expert/
cp -r packages/client/ui-expert <your-harness>/packages/client/

cd <your-harness>
pnpm install
pnpm dsh plugin --profile <name> add @deepseek-ai/dsh-expert-bundle
pnpm dsh --profile <name>
```

Finally, mount the model tools in your agent preset (the bundle deliberately does not own this row — the tools belong to the per-session agent plane). Add to your preset's `cordis.yml`:

```yaml
- id: tool-expert
  name: '@deepseek-ai/dsh-tool-expert'
  config:
    provider: spawn
```

> `provider` names the `ctx.subagents` provider the team tool delegates to (`spawn` for in-process child agents).

### Option B — one-click installer

```sh
# Windows
powershell -ExecutionPolicy Bypass -File install.ps1 -Harness C:\path\to\deepseek-harness

# macOS / Linux
bash install.sh /path/to/deepseek-harness
```

The installer copies the packages into the harness, prints the exact `pnpm install` / `dsh plugin add` / preset-row commands to run next, and refuses to overwrite an existing expert package.

### Option C — npm (once the upstream dsh rc.8+ release lands)

```sh
dsh plugin --profile <name> add @deepseek-ai/dsh-expert-bundle
```

This repository will announce when the packages are published; until then Options A and B are the supported paths.

## Usage

- **Adopt an expert**: tell the model which skill you want ("use the security-review expert"), or pick one from the composer's 专家 chip in the web UI. The active expert is shown with a checkmark; 退出专家 exits.
- **Summon a team**: open the picker and click a 专家团 card — the session task runs through `expert_team`. Teams run at most **8 members, 4 at a time**; a member that fails is reported per-member and never fails the team.
- **Manage your roster**: Settings → 专家, or the `manage_experts` tool (`promote` / `demote` / `list`). Converting a skill never modifies the skill itself.

## How it works

An expert is a projection of the session skill catalog (`isModelInvocable` only, filtered to the promoted `enabled` list) — no new file format or provider. Adoption state is the durable `expert/selected` session event; the model-visible adoption message is a **deterministic derivation** of that event, so it reconstructs on resume and fork (model-visible ⟺ logged). Every commit point (tool summon, picker select/teamSelect) clears the other stream, so an expert and a team never both hold.

## Known limitations

- The `expert` settings namespace only influences the picker and the model tools; the `skill` tool and the `/` gesture ignore it (converting is curation, not a hard block).
- Skill-derived experts carry no `division` — they group under 通用 in the picker.
- The selected expert can outlive its skill: if the skill leaves the catalog, the adoption is dropped from the model view but the log entry stays.
- Team cards show the roster division however large it is, while `expert_team` executes at most 8 members — an oversized team fails when the model calls the tool.
- Detailed per-package notes live in each package's README.

## Bonus: dsh-auto-continue

A tiny deployable plugin ([auto-continue/](auto-continue/)) that automatically sends 继续 when a turn ends truncated at the output-token limit — mount it on any dsh deployment via one `cordis.yml` row.

## License

MIT — see [LICENSE](LICENSE).
