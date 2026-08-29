# @deepseek-ai/dsh-tool-expert

[English](README.md) | 中文

面向模型的专家（expert）界面：召唤／解除工具、WorkBuddy 式团队委派工具、名单管理工具与前置步骤采纳注入。采纳状态是会话的 `expert/selected` 事件——`expert` 工具追加与 web 选择器写入的同一个事件，因此两条路径共享同一条持久事件流；前置步骤监听器从最新事件派生出模型可见的采纳消息（persona 框架 + 完整 skill 正文）。该消息是对已记录事件的确定性派生，可在恢复与 fork 时重建（模型可见 ⟺ 已记录）；[专家能力](../../expert/expert/README.md) 拥有名单、persona 框架与激活状态派生。

需要 `ctx.agents`、`ctx.tools`、`ctx.experts`、`ctx.settings` 与 `ctx.skills`（`inject: ['agents', 'tools', 'experts', 'settings', 'skills']`）；`ctx.subagents` 通过 `ctx.get('subagents')` 可选解析，仅团队工具使用。

## 配置

`provider`（必填）指定团队工具委派的 `ctx.subagents` 提供方（例如 `spawn`）。`summonToolName`（默认 `expert`）、`teamToolName`（默认 `expert_team`）与 `manageToolName`（默认 `manage_experts`）命名三个面向模型的工具。

## 工具约定

`expert` 工具在调用 agent 的会话中召唤或解除一位专家。`summon` 需要会话 skill 目录中的准确专家名称，并追加 `{ type: 'expert/selected', data: { expert: <name> } }`；未知、不可调用或未转换的名称会失败并给出可用名单。`dismiss` 追加 `{ expert: null }`。召唤还会在选中事件之前追加 `{ type: 'expert/team-selected', data: { team: null } }`（除非团队流已被清除），保证采纳与召唤不会同时生效——web 选择器的 `expert.select` 提交同样的成对事件。没有调用 agent（无 `exec.agent`）的调用会被拒绝。该工具唯一的变更就是 `session.append`——不存在独立的采纳状态。

`manage_experts` 工具维护用户的专家名单——即用户亲手把 skill 转换出来的子集。`promote { name, alias?, team? }` 把单个 skill 转成专家（skill 本身不受影响，仍可通过 `skill` 工具使用）；`promote { provider, team }` 把一个 provider 下所有可模型调用的 skill 转成一个团，多技能包即由此成为「专家团」；`demote { name }` 把一位专家移出名单；`list` 列出当前名单（含别名与团）。它写 `expert` 设置命名空间（`{ enabled, aliases, teams }`），因此 skill 只有在被转换之后才是专家；没有设置提供方的组合会拒绝该工具。

`expert_team` 工具以 WorkBuddy 方式分三阶段运行一个任务：团队领导（团长）先把任务拆解为每位成员的分工（通过 subagent seam 的 `outputSchema` 结构化输出），被分配成员并行执行各自子任务，团长再把成员报告整合为一份交付物并给出分歧点汇总。成员来自 `team`（该 division 标签下所有已转换专家）和／或 `experts`（显式名称）；至少提供一个，团队按其名单中的目录顺序解析成员。一个团队最多接受 8 位成员，按确定性批次每次启动 4 位；成员失败不会导致团队失败，而是与已完成成员一起按成员逐一上报。团长的拆解阶段是承重的：团长失败（start 或 result 被拒绝、非 `completed` 停止原因、结构化计划缺失或格式错误、分工点名未知成员）会让整个调用失败，因为不存在可忠实执行的计划。整合阶段失败会上报而非致命：成员报告仍会到达父模型。当调用会话能看到该工具时，子 agent（含团长）不得再召唤另一个团队（团队工具在其工具过滤中被拒绝）。结果结算为 `{ plan: { assignments: [{ expert, task }] }, team: [{ name, status, output?, error? }], deliverable: { status, output?, disagreements?, error? } }`。工具只在所配置提供方注册后注册，因此模型恰好在其委派可启动时看到它；不具备 `persona` 与 `outputSchema` 能力的提供方会以 subagent seam 的 `UNSUPPORTED_CAPABILITY` 错误拒绝调用。

前置步骤采纳监听器在采纳激活期间为每个步骤注入一条 `expert-adoption` 用户消息：共享 persona 框架加上完整 skill 正文，通过调用 agent 的作用域视图加载。解除或没有采纳时不注入任何内容；已为本步骤提出的采纳会在活跃专家变更时原地替换、不再解析时移除、已经匹配时保持不变。专家正文在步骤决策返回前加载，因此注入对每个步骤是确定性的。同一监听器还会从最新 `expert/team-selected` 事件派生出 `expert-team-summon` 用户消息：它点名被召唤的专家团，并指示模型通过 `expert_team` 工具以该团标签执行会话任务——于是选择器里的团队卡片（宿主 `expert.teamSelect` RPC）就变成一次完整的团队执行。

单独发布的 `./invariant` 配套拒绝把 `expert-adoption` 消息追加到最新 `expert/selected` 事件为解除或不存在的会话，也拒绝把 `expert-team-summon` 消息追加到最新 `expert/team-selected` 事件为解除或不存在的会话。

## 模型体验

### 工具 schema

#### 模型看到什么

生成的 [`expert`、`expert_team` 与 `manage_experts` schema](../../../docs/tool-catalog.md#deepseek-aidsh-tool-expert)：召唤工具的描述把并行专家工作路由到团队工具，团队工具描述团长驱动的拆解→分工→整合流程并接受 `team` 标签或 `experts` 列表，名单工具则把用户交来的 skill 转成专家或专家团而不改动 skill。

#### Token 影响

工具可见时每次请求的固定 schema 成本。

#### KV 缓存影响

在工具定义与可见性不变时前缀稳定。遮蔽、限制或插件生命周期变化可能使这些 schema 的复用失效。

### 采纳注入

#### 模型看到什么

采纳激活期间，每个步骤收到一条 `expert-adoption` 用户消息，包含 persona 框架与完整 skill 正文。团队召唤激活期间，每个步骤改为收到一条 `expert-team-summon` 用户消息，点名专家团并指示任务走 `expert_team`。任一消息在选择／召唤变化时被替换而非累积，解除时消失。

#### Token 影响

每条采纳消息每个步骤携带一份 skill 正文；选择不变时重复轮次重复同一正文。

#### KV 缓存影响

仅追加；采纳落在步骤消息批内、可复用请求前缀之后，不使既有 KV 缓存条目失效。

### 专家团队委派

#### 模型看到什么

一次 `expert_team` 调用返回团长的分工计划、每位成员的结算结果与团长的整合交付物（含分歧点汇总），渲染为一段文本：`# Team plan` 段逐条列出分工，每位成员一个 `## <name>` 段（失败带 `(failed)` 标记与错误），`# Deliverable` 段给出交付物，成员有分歧时还有 `# Disagreements` 列表。整合失败渲染为 `# Deliverable (failed)` 并附错误；成员报告仍然可见。

#### Token 影响

每次团队调用消耗一次团长拆解运行、每位被分配成员一次子 agent 运行与一次团长整合运行——团长与成员 transcript 均由 subagent 能力记录，工具本身不存储额外状态。

#### KV 缓存影响

子与团长 transcript 是独立会话；父调用的结果内容追加在可复用请求前缀之后，不使既有 KV 缓存条目失效。

## 已知限制与推迟的工作

- **选中的专家可能比其 skill 存活更久** —— 采纳监听器在活跃专家不再解析时丢弃消息，但持久的 `expert/selected` 事件本身留在日志中；后续会话读取仍会看到该名称。
- **专家移除时不解除** —— 离开目录的专家会从模型视图中静默消失，而不是通过记录的 `{ expert: null }` 事件回退。
- **团队成员不共享上下文** —— 每位成员只基于其分工子任务与自身 skill 正文工作；没有共享草稿区（YAGNI）。
- **团长是合成 persona** —— 团长没有自己的 skill 正文；其拆解与整合指令是上文记录的固定提示词，因此团队不能自选团长。
