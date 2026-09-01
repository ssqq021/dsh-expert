# dsh-expert — DeepSeek Harness 专家与专家团插件

[English](README.md) | 中文

把你 DeepSeek Harness 会话里的技能变成**专家**——包装成人设的模型可调用技能——并用 WorkBuddy 的方式召唤**专家团**：团长拆解你的任务、成员并行执行各自子任务、团长把成员报告整合为一份交付物并给出分歧点汇总。

本仓库是专家能力家族的独立分发仓库：包含组成该功能的四个包的完整源码、一条命令的安装脚本，以及这份告诉你如何安装和使用的 README。

## 包含内容

| 包 | 职责 |
|---|---|
| `@deepseek-ai/dsh-expert` | 专家服务：名单投影、persona 框架、激活状态派生、`expert/selected` 会话事件 |
| `@deepseek-ai/dsh-tool-expert` | 面向模型的工具（`expert`、`expert_team`、`manage_experts`）与前置步骤采纳注入 |
| `@deepseek-ai/dsh-client-ui-expert` | 浏览器专家座位：专家选择器 + 设置页「专家」标签 |
| `@deepseek-ai/dsh-expert-bundle` | 可安装的 Profile bundle：在没有这些能力的 base 之上挂起服务与浏览器座位 |

功能亮点：

- **采纳专家**——对话中召唤后，模型的每一步都会收到人设框架与完整技能正文。
- **召唤专家团**——选择器里一张卡片跑完整个团队：团长拆解 → 成员并行 → 带分歧汇总的整合交付物。
- **管理名单**——把技能转成专家、把一个多技能包变成专家团、改名、移除；设置页或模型的 `manage_experts` 工具都能做。
- **团队优先界面**——名单里的每个 division 折叠成一张可召唤的团队卡片。

## 环境要求

- [deepseek-harness](https://github.com/deepseek-ai/deepseek-harness) 仓库副本（`dsh` agent harness）、Node `^22.19 || >=24`、`pnpm`。
- 四个专家包**尚未发布到 npm**（目标是即将到来的 dsh `rc.8+` 版本），所以目前走源码安装——见下文。

## 截图

作曲家"+"按钮旁的「专家」座位，以及在会话上打开的专家选择器——「逆向安全团」团队卡片（2 位成员）与「通用」组并列：

![作曲家中的专家座位](docs/screenshots/seat.png)
![带团队卡片与通用专家的专家选择器](docs/screenshots/picker.png)

采纳专家后，座位显示当前专家；设置页「专家」标签以团队优先卡片管理已推广的名单（改名 / 移除）：

![已激活专家的座位](docs/screenshots/seat-active.png)
![设置页专家标签](docs/screenshots/settings.png)

## 安装

### 方式 A —— 装入你的 deepseek-harness 工作区（当前推荐）

把四个包复制到 harness 检出目录的对应位置，安装，然后把 bundle 加进某个 profile：

```sh
# 在本仓库目录执行
cp -r packages/expert/expert packages/expert/tool-expert packages/expert/expert-bundle <你的-harness>/packages/expert/
cp -r packages/client/ui-expert <你的-harness>/packages/client/

cd <你的-harness>
pnpm install
pnpm dsh plugin --profile <名字> add @deepseek-ai/dsh-expert-bundle
pnpm dsh --profile <名字>
```

最后，在你的 agent preset 里挂载模型工具（bundle 有意不拥有这一行——工具属于每个会话的 agent 平面）。在 preset 的 `cordis.yml` 中加：

```yaml
- id: tool-expert
  name: '@deepseek-ai/dsh-tool-expert'
  config:
    provider: spawn
```

> `provider` 指定团队工具委派所用的 `ctx.subagents` provider（进程内子 agent 用 `spawn`）。

### 方式 B —— 一键安装脚本

```sh
# Windows
powershell -ExecutionPolicy Bypass -File install.ps1 -Harness C:\path\to\deepseek-harness

# macOS / Linux
bash install.sh /path/to/deepseek-harness
```

脚本把包复制进 harness，打印接下来要执行的 `pnpm install` / `dsh plugin add` / preset 行，并拒绝覆盖已有的专家包。

### 方式 C —— npm（等上游 dsh rc.8+ 发布后）

```sh
dsh plugin --profile <名字> add @deepseek-ai/dsh-expert-bundle
```

包发布后本仓库会公告；在此之前方式 A 与 B 是受支持的路径。

## 使用

- **采纳专家**：告诉模型你想用哪个技能（"用 security-review 专家"），或在 Web 界面点作曲家旁的「专家」图标选择。当前专家带对勾；「退出专家」退出。
- **召唤团队**：打开选择器点击「专家团」卡片——会话任务即通过 `expert_team` 执行。团队最多 **8 人、每批 4 人**；成员失败按成员上报，不会拖垮整个团队。
- **管理名单**：设置页 → 专家，或 `manage_experts` 工具（`promote` / `demote` / `list`）。转换技能永远不会改动技能本身。

## 工作原理

专家是会话技能目录的投影（仅 `isModelInvocable`，过滤到已推广的 `enabled` 名单）——没有新的文件格式或提供方。采纳状态是持久的 `expert/selected` 会话事件；模型可见的采纳消息是它的**确定性派生**，可在恢复与 fork 时重建（模型可见 ⟺ 已记录）。每个提交点（工具召唤、选择器 select/teamSelect）都会清除另一条流，因此专家与团队绝不会同时生效。

## 已知限制

- `expert` 设置命名空间只影响选择器与模型工具；`skill` 工具与 `/` 手势忽略它（转换是策展而非硬性阻止）。
- 技能派生的专家没有 `division`——在选择器里归入「通用」。
- 选中的专家可能比其技能活得更久：技能离开目录后，采纳消息会从模型视图中消失，但日志条目仍在。
- 团队卡片按名单 division 渲染，无论多大；而 `expert_team` 最多执行 8 人——召唤超限团队会在模型调用工具时失败。
- 各包的详细说明见各自 README。

## 附赠：dsh-auto-continue

一个极小的可部署插件（[auto-continue/](auto-continue/)）：回合因输出 token 上限被截断时自动发送「继续」——在任何 dsh 部署上加一行 `cordis.yml` 即可挂载。

## 许可证

MIT——见 [LICENSE](LICENSE)。
