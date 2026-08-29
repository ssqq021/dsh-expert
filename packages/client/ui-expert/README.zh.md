# @deepseek-ai/dsh-client-ui-expert

[English](README.md) | 中文

作曲家的专家席位，纯浏览器表面插件。浏览器半区占据 conversation 声明的 `conversation.input.expert` 单席位（位于最前面「+」命令按钮之后），以一个「专家」胶囊按钮打开当前会话的专家选择器，并向设置里的插件分区贡献「专家」标签页（`settings.plugins.tab`，id `experts`）用于管理用户亲自圈选的名单；节点半区是空 apply（名单行）。专家行为本身 —— 名单、`expert/selected` 采纳事件与 `expert` 设置命名空间 —— 由 [`@deepseek-ai/dsh-expert`](../../expert/expert/README.md) 拥有，独立组装在宿主名单上。

选择器是团队优先的界面：名单里的每个 division 折叠成一个可召唤的「专家团」行（团标签加成员数），召唤一个团提交 `expert.teamSelect`，其 `expert/team-selected` 事件让模型通过 `expert_team` 执行会话任务 —— 因此像「逆向安全团」这样的团队是一张卡片，而不是每个成员一行。没有 division 的已转换专家仍以普通行呈现，通过 `expert.select` 逐个采纳。搜索框在有查询时把列表折叠为匹配的专家。当前专家或团队 —— 会话摘要的 `expert` 或 `team` 字段 —— 带尾部对勾；「退出专家」退出当前选择。每一行显示别名（有则用）并渲染内置的中文简介；选择器只做采纳或召唤，名单管理在设置页与模型的 `manage_experts` 工具中进行。

设置标签页把无会话的 `expert.catalog` 名册（宿主组合的全局技能层，已过滤到收藏名单）做成团队优先的列表：名单里的每个 division 折叠成一张「专家团」卡片（团标签加成员数），点击展开为成员卡片 —— 每张卡片显示显示名（`expert` 命名空间 `aliases` 覆盖，否则用 skill 名）、内置中文简介（[`zh-summaries.ts`](src/client/zh-summaries.ts)，未知名称回退到目录描述）、团/division 标签、改名入口与「移除」按钮；没有 division 的专家以普通卡片呈现 —— 没有采纳路径（设置界面没有会话）。改名写入显示别名；移除把专家退回普通 skill；空名单显示提示：专家通过在对话中转换技能来创建。两个界面读同一个命名空间，因此模型的 `manage_experts` 工具做的转换/移除/改名通过推送的 `settings/document-updated` 事件保持实时。

席位遵守作曲家的 `{ locked }` 属主共享：工具栏处于禁用态时拒绝交互；选择进行中时抑制重复操作。选择通过 `expert.select` RPC 提交，团队召唤通过 `expert.teamSelect`；转发的 `expert/selected` 与 `expert/team-selected` 事件无需刷新列表即可保持对勾实时更新。

## 模型体验

无，因为选择器只驱动 `expert.select` 与 `expert.teamSelect` RPC，它们追加与模型侧工具写入的同一个持久 `expert/selected` 与 `expert/team-selected` 事件 —— 模型看到的采纳与团队召唤消息由 `@deepseek-ai/dsh-expert` 从这些事件推导，因此浏览器表面不增加任何提示词内容，也不提供模型无法自行请求的东西。设置标签页只写 `expert` 设置命名空间（转换/移除/改名），由宿主应用到每个会话的名册。

#### KV 缓存影响

无：席位从不触碰请求前缀。

## 已知限制与推迟的工作

- **会话席位状态从不驱逐** —— 席位表会保留已关闭会话的控制器，直到会话列表将其丢弃；每个已关闭会话一个小的对象，与同类席位行为一致。
- **设置名册只取全局层** —— 工作区特有的技能（preset 拥有的发现，如项目的 `.agents/skills`）是会话级关注点，不会出现在「专家」标签页的候选视图中；在随附的 web 组合中全局层为空，除非部署自行添加宿主级技能行，因此名单在用户转换技能前为空。
- **标签页内没有「添加专家」入口** —— 转换在对话中通过模型的 `manage_experts` 工具进行（单技能变专家、多技能包变专家团）；标签页只做改名与移除。
- **团队卡片不反映 `expert_team` 的执行上限** —— 选择器按名单 division 渲染团队行，无论多大；而 `expert_team` 工具最多执行 8 人，召唤超限团队会在模型调用工具时失败。
