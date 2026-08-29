/**
 * Chinese display summaries for the known expert roster, keyed by skill name.
 *
 * The skill catalog's descriptions are model-facing metadata written in
 * English (or the author's own language); a card surface needs a concise
 * Chinese tagline, so this map supplies one per known skill and
 * {@link zhSummary} falls back to the catalog description for anything
 * unknown. Entries whose skill frontmatter carried no description (`|`) get a
 * name-derived tagline here. The map is display-only: it never changes the
 * catalog text, the model-visible identity, or the roster semantics.
 */

/** Expert (skill) name → concise Chinese summary shown by card surfaces. */
export const ZH_SUMMARIES: Readonly<Record<string, string>> = {
  'api-security': 'API 安全评估（REST / GraphQL / WebSocket / SOAP）：接口发现、认证、授权、限流与 CI/CD 测试。',
  'apk-reverse': 'Android APK 逆向：解包、Java 反编译、smali 修改、重打包、Frida 动态 Hook，按需切入 so/native 分析。',
  'attack-chain': '多阶段攻击路径规划与编排（侦察 → 初始访问 → 提权 → 横向移动 → 影响评估）；单阶段任务请走专项技能。',
  'binary-diff': '二进制补丁与固件差异分析：定位变更点，评估可利用性。',
  'browser-automation': '浏览器自动化操作与 Web 交互脚本。',
  'browser-extension-reverse': '浏览器扩展（Chrome / Firefox）逆向：清单分析、后台 worker、基于扩展的凭据与流量逻辑恢复。',
  'case-review': '案例包审查：报告交接前核对范围就绪度、证据→结论→路径可追溯性、时间线引用与产物哈希完整性。',
  'cloud-k8s': '云 / 容器 / Kubernetes 安全评估：元数据 SSRF、IAM 错误配置、容器逃逸路径、集群 RBAC 审查。',
  'code-audit': '源代码安全审计与 SAST：Semgrep、CodeQL 模式、危险 API 排查与修复验证。',
  'competition-ad-certificate-abuse': 'AD CS 证书滥用：ESC 系列、证书模板、EKIN/SAN 控制、PKINIT、证书到提权路径。',
  'competition-agent-cloud': 'AI Agent / 云 / 容器 / CI/CD / 供应链类题目：提示注入、检索投毒、挂载机密、部署漂移与产物来源。',
  'competition-android-hooking': 'Android Hook：Frida 追踪、请求签名恢复、SSL pinning 绕过、JNI 边界检查。',
  'competition-browser-persistence': '浏览器持久化状态：cookie、localStorage、IndexedDB、Cache Storage、Service Worker 与离线缓存。',
  'competition-bundle-sourcemap-recovery': '前端产物逆向：source map、构建清单、chunk 清单、混淆加载流、隐藏路由与运行时恢复。',
  'competition-cloud-metadata-path': '云元数据与身份路径：实例身份、工作负载身份、link-local 凭据与元数据到提权链路。',
  'competition-container-runtime': '容器运行时分析：挂载机密、sidecar、namespace、init 容器、配置漂移与路由解析。',
  'competition-crypto-mobile': '加密 / 编码 / 隐写 / APK / IPA 移动端题：解码、变换链与密钥恢复、签名 Hook、存储检查。',
  'competition-custom-protocol-replay': '自定义二进制 / 文本协议：握手重建、分帧、校验和、状态化重放与最小可复现消息。',
  'competition-dpapi-credential-chain': 'DPAPI 凭据链：主密钥、vault blob、浏览器凭据库、受保护机密与域备份密钥。',
  'competition-file-parser-chain': '文件上传 / 导入 / 解压 / 格式解析链：解析器调用、反序列化与命令执行路径。',
  'competition-firmware-layout': '固件镜像：分区表、启动链、嵌入式配置、设备信任面与固件分析。',
  'competition-forensic-timeline': 'DFIR 时间线：EVTX / PCAP / 注册表 / 磁盘 / 邮件的跨工件关联与攻击阶段还原。',
  'competition-graphql-rpc-drift': 'GraphQL / RPC 契约漂移：schema、持久化查询、生成客户端、隐藏操作与契约错配。',
  'competition-identity-windows': 'Windows 身份：AD / Kerberos / LDAP / OAuth / 邮件规则 / 主机取证 / 横向移动。',
  'competition-ios-runtime': 'iOS 运行时：IPA 分析、Frida Hook、ObjC/Swift 追踪、Keychain、SSL pinning 绕过与 URL scheme。',
  'competition-jwt-claim-confusion': 'JWT / JWS / JWE 验证路径：alg 混淆、kid、受众 / iss 检查、角色推导与身份混淆。',
  'competition-k8s-control-plane': 'K8s 控制面：API 权限、SA 信任、RBAC 边界、admission 控制器与集群机密。',
  'competition-kerberos-delegation': 'Kerberos 委派：SPN 信任、S4U、RBCD、受限 / 非受限委派与票据接受路径。',
  'competition-kernel-container-escape': '内核 / 容器逃逸：攻击面、namespace / cgroup 边界、能力滥用与逃逸原语验证。',
  'competition-linux-credential-pivot': 'Linux 凭据横移：服务令牌、SSH 材料、云 / 容器机密、socket 信任与横向移动。',
  'competition-lsass-ticket-material': 'LSASS 内存材料：登录会话、票据缓存、DPAPI 材料与可重放凭据提取。',
  'competition-mailbox-abuse': '企业邮件滥用：OAuth 同意、收件箱 / 转发规则、共享邮箱、钓鱼链与令牌副作用。',
  'competition-malware-config': '恶意软件配置恢复：C2 / 信标参数提取、分阶段载荷边界与 IOC 解码。',
  'competition-oauth-oidc-chain': 'OAuth / OIDC 链：redirect、state / nonce、PKCE、令牌交换、claim 映射与接受路径。',
  'competition-pcap-protocol': '流量分析：会话重建、协议解码、信标时序与包到进程关联。',
  'competition-prompt-injection': '提示注入 / 检索投毒 / 规划漂移 / MCP 边界 / Agent 数据外渗。',
  'competition-queue-worker-drift': '队列 / 异步 worker：负载追踪、重试、死信、worker 配置漂移与副作用复现。',
  'competition-race-condition-state-drift': '竞态与状态漂移：窗口、排序、幂等、锁间隙与并发漂移复现。',
  'competition-relay-coercion-chain': '强制认证 / 中继链：NTLM 接受路径、中继、SMB 相关提权链路。',
  'competition-request-normalization-smuggling': '解析差异 / HTTP 走私：路径解码漂移、CL/TE、路由跨跳差异。',
  'competition-reverse-pwn': '逆向 / 恶意软件 / DFIR / 固件 / pwn 综合题目：样本分析与利用链验证。',
  'competition-runtime-routing': '反向代理 / Host 头 / vhost / websocket / 路径前缀路由解析。',
  'competition-ssrf-metadata-pivot': 'SSRF 可达性、内网探测、元数据访问、凭据横移与提权链路。',
  'competition-stego-media': '图片 / 音频 / 视频 / 文档隐写：元数据、alpha / LSB、QR 片段与隐藏载荷恢复。',
  'competition-supply-chain': '供应链安全：CI/CD、注册表、依赖漂移、产物来源、构建管道与运行时消费。',
  'competition-template-render-path': 'SSR / 模板渲染：路由加载器、hydration、模板门控与渲染差异。',
  'competition-web-runtime': 'CTF Web：站点 / API 侦察、认证与会话调试、上传 / worker、隐藏路由。',
  'competition-websocket-runtime': 'WebSocket / SSE：握手、订阅状态、实时帧、重连行为与帧驱动效果。',
  'competition-windows-pivot': 'Kerberos / WinRM / SMB / RDP 横移与凭据重放。',
  'ctf-sandbox-orchestrator': 'CTF 总入口：为漏洞利用、逆向、取证、pwn、隐写、移动端、AI Agent、云、容器、AD 等题目选择并路由专项分析路径。',
  'database-security': '数据库安全评估：PostgreSQL / MySQL / MSSQL / Mongo / Redis 暴露面、权限、UDF / 命令路径与配置审查。',
  'diagram-generator': '从自然语言 / 代码 / 文本生成、精修并渲染图表：流程图、时序图、ER、类图、架构图、甘特图、思维导图等（支持 mermaid / graphviz / plantuml / svg）。',
  'digital-forensics': '数字取证：内存转储、磁盘时间线、PCAP 调查、工件分类与应急证据保全。',
  'docs-generator': '文档生成与结构梳理。',
  'dotnet-reverse': '.NET / C# 二进制逆向：dnSpyEx + de4dot，混淆程序、Sharp* 工具、loader 与窃密器分析。',
  'dsl-vm-reverse': 'JS 自定义 DSL / VM 解释器逆向：opcode 分发、指令表提取、字节码语义恢复与运行时 VM 状态。',
  'edr-bypass-re': 'EDR 绕过相关逆向分析。',
  'email-security': '邮件安全审查：钓鱼分析、SPF / DKIM / DMARC、BEC 模式与邮箱令牌滥用。',
  'firmware-pentest': '固件渗透与嵌入式安全测试。',
  'ghidra-reverse': '用 Ghidra 做开源逆向：headless / GUI 反编译、交叉引用，IDA 不可用时的 Ghidra MCP。',
  'go-rust-reverse': '去符号 Go / Rust 二进制逆向：pclntab / moduel 数据恢复、panic 字符串与惯用反编译。',
  'hardware-security': '硬件 / 嵌入式安全：UART / JTAG 发现、调试垫、安全启动概览与离线固件提取。',
  'ida-reverse': 'IDA 逆向：反编译、交叉引用与脚本化分析。',
  'identity-federation': '联邦身份评估：SAML / OIDC / OAuth2 流程、SSO 错误配置与令牌混淆。',
  'js-reverse': '前端 JavaScript 逆向：签名链路定位、页面观察取证、运行时采样、本地补环境复现与证据化输出。',
  'llm-security': 'LLM 应用安全：提示注入、工具滥用、RAG 泄露、记忆投毒与模型供应链风险。',
  'macos-reverse': 'macOS / Mach-O 逆向：codesign、ObjC / Swift 恢复、端点安全面与恶意软件分析。',
  'malware-analysis': '恶意样本分析：静态 / 动态 / 行为技术、IOC 提取、YARA / Sigma、沙箱与反分析。',
  'mobile-reverse': 'Android / iOS 逆向与安全测试：APK / IPA 分析、运行时插桩、SSL pinning 与协议恢复。',
  'ot-ics': 'OT / ICS 安全评估：Purdue 分层、PLC / SCADA 暴露、工业协议发现与被动优先评估。',
  'patch-diff-exploit': '补丁差异分析与漏洞利用推导。',
  'pentest-tools': '渗透测试工具集成与使用。',
  'protocol-reverse': '自定义二进制协议、Protobuf / gRPC、WebSocket 帧与 PCAP 驱动的协议逆向。',
  'pwn-chain': '漏洞利用链分析与构造。',
  'radare2': 'radare2 逆向：反汇编、调试与脚本化分析。',
  'radio-sdr': 'RF / SDR 安全研究：信号识别、屏蔽实验室重放与 Wi-Fi 之外的无线协议分析。',
  'reverse-engineering': '逆向工程技术总览：理解编译、混淆、加壳、虚拟化目标的工作方式后再利用。',
  'reverse-skill-router': '逆向技能路由：跨模块任务或入口不明确时，路由到正确的专项技能。',
  'src-hunter': '实战 SRC / 众测 / Bug bounty 漏洞挖掘：5 阶段方法论、19 个攻击类 playbook、真实披露案例与 WAF / EDR 绕过变体。',
  'supply-chain-security': '软件供应链安全：SBOM、SCA、CI/CD 管道、容器镜像、构建完整性与依赖来源。',
  'thick-client': '桌面厚客户端安全测试：本地存储、更新通道、IPC、流量与客户端信任边界。',
  'threat-hunting': '蓝队威胁狩猎：检测工程、Sigma / YARA、SIEM 查询设计与事件响应验证。',
  'wifi-wireless': '无线安全评估：Wi-Fi 抓包、WPA 握手分析、流氓 AP 研究与实验室去认证测试。',
  'windows-ad': 'Windows 身份攻击：Kerberos、AD CS、BloodHound 路径、NTLM 中继与域提权研究。',
}

/**
 * The Chinese display summary for one expert, falling back to the catalog
 * description when the name is unknown to this bundle.
 * @param name - the expert (skill) name.
 * @param fallback - the catalog description to show when no summary is known.
 * @returns the Chinese summary, or the fallback.
 */
export function zhSummary(name: string, fallback: string): string {
  return ZH_SUMMARIES[name] ?? fallback
}
