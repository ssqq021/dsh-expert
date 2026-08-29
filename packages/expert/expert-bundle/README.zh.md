# @deepseek-ai/dsh-expert-bundle

[English](README.md) | 中文

专家能力以可安装 Profile bundle 的形式交付:对未内置专家功能的 dsh base(rc.8 及更早),一条 `dsh plugin --profile <name> add` 即可启用完整的专家功能。声明的 `cordis.patch.yml` 层插入 host 专家服务与创作区专家座位;模型侧的 `expert`／`expert_team`／`manage_experts` 工具随同一个依赖闭包安装,因此 preset 行可立即解析。

本包是[专家能力家族](../README.md)的聚合:名册、人设框架与收养事件来自 [`@deepseek-ai/dsh-expert`](../expert/README.md),模型侧工具与 step 前收养注入来自 [`@deepseek-ai/dsh-tool-expert`](../tool-expert/README.md),浏览器座位来自 [`@deepseek-ai/dsh-client-ui-expert`](../../client/ui-expert/README.md)。各包保留自己的契约、限制与 Model Experience;本 bundle 只把它们组合成一个可安装层。

## 安装到 Profile

```sh
dsh plugin --profile <name> add @deepseek-ai/dsh-expert-bundle
dsh --profile <name>
```

安装会把该 bundle 注册进 Profile 的 `dsh.profile.bundles` 层列表(位于 `@deepseek-ai/dsh-base` 之后),把三个专家包带进该 Profile 的依赖闭包,并在组合后的 entry 列表上插入下面两行 patch 行。移除包会在下次 Profile 启动时撤销该层与这两行。

已挂载专家服务的 base(rc.9 host 平面在 `dsh-base` 中内置了 `expert`)不需要本包:在其上安装本 bundle 会插入第二个 `expert` 行,而该设置命名空间每个进程只注册一次,重复注册会大声失败。本 bundle 面向早于专家功能的安装。

## patch 插入的内容

| 行 id | 包 | 平面 |
|---|---|---|
| `expert` | [`@deepseek-ai/dsh-expert`](../expert/README.md) | Host——名册服务、人设框架与 `expert` 设置命名空间 |
| `ui-expert` | [`@deepseek-ai/dsh-client-ui-expert`](../../client/ui-expert/README.md) | Web——创作区专家座位与设置页「专家」标签 |

两行都是普通 `insert` 行,因此可组合到任何缺少它们的 base 之上,并仍可被更上层(Profile 自己的 `cordis.patch.yml` 或 `--patch` 覆盖)按 id 整体替换配置。

## 授予模型侧工具

`expert`／`expert_team`／`manage_experts` 工具行不在 patch 中:工具行属于 agent preset 平面,随附的 preset 自带 `tool-expert` 行。安装 bundle 后,把随附 agent preset 中的 `tool-expert` 行复制进你自己的 preset(`$DSH_HOME/.agent-presets` 下的副本),或确认你的 preset 已组合它:

```yaml
- id: tool-expert
  name: '@deepseek-ai/dsh-tool-expert'
  config:
    provider: spawn
```

该工具注入 bundle 插入的 host `experts` 实例,因此行一旦挂载就无需进一步组合。`provider: spawn` 命名团队工具委派所用的 `ctx.subagents` 提供方;它需要 `dsh-base` 提供的 subagent spawn 后端。

## Model Experience

间接地,通过插入的行体现:专家服务为被召唤的人设提供框架,step 前监听器注入收养消息,而座位本身不增加任何提示词内容。

#### KV Cache 影响

没有直接影响;每行插入的包各自负责自身的影响。

## Known Limitations and Deferred Work

- **工具行属于 preset 平面而非 bundle 行**——bundle 只插入 host 服务与座位;只有当某个 agent preset 组合了 `tool-expert` 行时,模型侧工具才会挂载,因此不使用 preset 的 Profile 只能让模型看到名册与座位,没有召唤工具。
- **不要安装在已内置 `expert` 的 base 之上**——rc.9 host 平面在 `dsh-base` 中挂载了该服务;在其上添加本 bundle 会重复 `expert` 行,设置命名空间注册会大声失败。
- **浏览器座位需要 Web 表面**——在未挂载浏览器的 headless 或 TUI Profile 中,`ui-expert` 行是惰性的;host 服务与 preset 工具行无需它也能工作。
