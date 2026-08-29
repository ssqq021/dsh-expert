# @deepseek-ai/dsh-expert

[English](README.md) | 中文

专家（expert）能力：把模型可调用 skill 包装成 persona——但只在用户转换之后。名单是会话级 skill 注册表（仅 `isModelInvocable`，再过滤到用户的 `enabled` 名单）的投影，因此不存在新的文件格式或提供方；底层目录由 [skill（技能）家族](../../skill/README.md) 拥有，把 skill 转成专家绝不改动 skill。挂载在宿主平面时，`this.ctx.skills` 是宿主注册表，每个消费方（`expert`／`expert_team` 工具、宿主 RPC）都在查找选项中传递会话 scope，因此每次名单读取已经是会话级的。

## 服务约定

`ctx.experts` 是覆盖已转换的模型可调用 skill、以专家形式呈现的注册表。`list()` 按 skill 目录的顺序返回已转换的摘要（skill 在被用户转换前绝不是专家；没有设置提供方的组合无法圈选，名单为空）；`get(name)` 返回带完整 skill 正文的一位已转换专家，名称未知、不可模型调用或未转换时返回 `undefined`。`frame(expert)` 渲染 persona 框架，会话内采纳消息与 `expert_team` 成员 persona 原样共用；`frameTeamLeader(source)` 渲染团长 persona 框架，由团队工具的拆解与整合阶段共用。`active(session)` 从会话事件日志派生其当前专家——最新的 `expert/selected` 值，解除为 `null`，从未记录时为 `undefined`；`activeTeam(session)` 以同样方式从 `expert/team-selected` 事件派生会话当前召唤的团队。`expert/selected` 与 `expert/team-selected` 会话事件是采纳与召唤的唯一记录：UI 选择器与宿主 RPC 追加它们，模型可见的采纳／召唤消息是它们的确定性派生（模型可见 ⟺ 已记录）。服务把每条已提交事件以同名 bus 通知重新发出。当组合了设置提供方时，它还注册 `expert` 设置命名空间（`{ enabled: string[], aliases: Record<string, string>, teams: Record<string, string> }`，均默认空），配置客户端可据此读写被转换的名单、浏览器界面显示的显示名，以及整包转换归入的团（division）标签。

单独发布的 `./invariant` 配套把每条已提交的 `expert/selected` 与 `expert/team-selected` 会话事件与其 bus 重发配对，并拒绝从未重发的记录或没有会话事件支撑的 ctx 事件。

## 模型体验

间接地，经由专家工具、团队工具与前置步骤采纳监听器，它们把 persona 框架（专家或团长）与完整 skill 正文注入模型请求。

#### KV 缓存影响

本包不注册自己的请求上下文；消费方从 `frameExpert` 派生的采纳消息与 skill 正文在会话追加新的 `expert/selected` 事件时被替换，在未重新选择的轮次之间保持一致；团长框架由团队工具按调用构造，不进入会话日志。

## 已知限制与推迟的工作

- **`expert.enabled` 由选择器与模型工具消费** —— 该设置命名空间由浏览器选择器与 `expert`／`expert_team` 工具读取；宿主 `expert.list` RPC 与服务把名单过滤到它，而 `skill` 工具与斜杠命令完全忽略它（转换是圈选，不是硬性拦截）。`expert.aliases` 与 `expert.teams` 同理：显示名与团标签绝不会改变模型可见的身份，身份始终是 skill 名。
- **skill 派生的专家没有 `division`** —— 名单上的 division 分类字段是外部 persona 目录的机制；从 skill 目录投影出的专家没有 division，归入「通用」。
- **选中的专家可能比其 skill 存活更久** —— 即使底层 skill 已离开目录，`resolveActiveExpert` 仍返回最后选中的名称；消费方必须处理活跃专家 `get()` 返回 `undefined` 的情况。
- **重发不变式在下次派发时检查** —— 作为会话最后一条事件的选择只会在后续事件派发时被检查；不再追加事件的活跃会话不会被检查。
