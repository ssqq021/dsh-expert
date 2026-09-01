# dsh-auto-continue — 安装说明

自动发送「继续」的 dsh 插件：当回合因输出 token 上限被截断（"已达到输出 token 上限 / 回答被截断"）时，自动给该会话发一条用户消息「继续」，让模型接着输出。

## 安装（在目标部署上）

把 `dsh-auto-continue.js` 放到目标 dsh 部署的任意目录（例如 `<部署>/plugins/`），然后在**宿主组合**的 `cordis.yml` 里加一行：

```yaml
- id: auto-continue
  name: ./plugins/dsh-auto-continue.js
```

`name` 是相对组合文件的路径（loader 会把相对路径解析为文件 URL 导入）。重启或重载部署后生效。也可放进 agent preset（host 平面）组合。

## 行为

- 触发条件：`turn/end` 事件，`reason.kind === 'max-tokens'`
- 行为：`agent.followup({ role: 'user', content: [{ type: 'text', text: '继续' }], source: { kind: 'user' } })` —— 与手动发送「继续」完全等价
- 安全限制：同一会话**连续最多自动继续 3 次**；任何一次正常结束会重置计数，之后截断可再次自动继续
- 全局生效：覆盖该部署内所有会话（含子代理会话）

## 与「动态插件」的区别

本文件是**可部署的正式插件**，可安装到任何 dsh 环境（换机器、换工作区都生效）。
动态插件（cordis_define / cordis_run）只在当前运行进程内临时生效，进程重启即消失——这就是 gamedate 环境之前没有自动继续的原因。
