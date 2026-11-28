# 目标

用户要求：拆掉所有应用内置连接器（采集器），连接器改为由采集 Agent 的 Skill 实现；一个连接器等于一个拥有该 Skill 的独立子采集 Agent。

已明确纠正：**不把旧来源能力迁成 Skill；Skill 由用户提供**。频道明确选择采集 Skill，主 Agent 不自行选择未授权来源。子采集 Agent 使用可联网 Shell，但只运行白名单脚本，业务文件只能位于当前采集目录。参考 Pi 官方的外部 OS 沙箱执行后端思路，不把 cwd 或正则过滤当成安全边界。

# 范围

## 已确认行为

- 删除来源专用适配器、代码连接器目录及直接采集兜底，不保留隐藏的旧采集通路。
- 频道选择的每个采集 Skill，在同一期 Run 中对应独立 Agent 上下文、工具范围和采集目录；同 Skill 重复派发复用该次执行，不重复计费或存素材。
- 每个子 Agent 只能读自己的 Skill 正文与附件，不自动得到所有 collector Skill，更不能加载写作/主 Agent 的技能。
- Shell 可联网，但工作目录不等于安全边界；用 Linux OS 级文件系统/进程/网络隔离，初始化失败直接拒绝执行，禁止降级成宿主 Shell。
- 应用保留通用能力：派发、脚本权限判定、限时取消、网络出口、素材接收与落盘、轨迹、写作和发布；不保留按网站名称分支的抓取逻辑。
- 历史日报、原始 Item 文件、来源名称、运行轨迹、引用均保留；不能因旧连接器退场而把历史来源错误重命名成新 Skill。
- 旧 Skill 的上传/渐进式读取及写作 Skill 不随本次替换丢失。采集角色的新权限不自动扩散到主/写作 Agent。
- 本次不制造任何真实来源 Skill。验收可使用明确标注的测试 Skill 和本地公共 HTTP fixture；测试包不写入生产技能目录、不作为可用新闻源交付。

## 目录结构

### 修改

- `src/db.mjs`、`src/domain.mjs`：频道采集 Skill 绑定、旧引用保留、素材来源标识及统一校验；新建/修改/Follow/fork/订阅复制等写入口复用同一套判断。
- `src/skills.mjs`、`src/skill-package.mjs`：采集角色资格、脚本许可和内容版本；上传不允许修改宿主 runtime，不读取未绑定的 Skill。
- `src/agent.mjs`、`src/agent-config.mjs`：移除 fetch_source，给独立采集 Agent 绑定唯一 Skill，并提供隔离 Shell、受控 Skill 读取与真实素材提交；同步审查数据库提示词覆盖的兼容，避免仅改默认值却沿用旧 fetch_source 指令。
- `src/run-engine.mjs`：按频道选择派发 Skill 子采集任务，移除应用适配器 fallback；保持失败隔离、总体超时、写作恢复复用已有 Item。
- `src/server.mjs`、`src/admin/pages.mjs`、`src/admin/layout.mjs`、必要样式：频道中选择采集 Skill，技能页面管理采集许可；撤下内置连接器管理页面入口，旧 API 明确标示淘汰，不把旧 connector UUID 当 Skill UUID。
- `test/*`：现有连接器假设替换为用户提供测试 Skill；保留账号、频道、日报、订阅、写作等回归。
- `API.md`、新增客户端 API 变更说明、项目领域/设计资料：说明 collectorSkillIds、可用采集 Skill 枚举、旧频道迁移和历史来源字段。

### 新建

- 来源无关的采集 Skill 目录/绑定模块（具体拆分按实施调整）。
- 采集任务工作区与沙箱执行模块：只读批准包、独立可写采集目录、私有临时目录，运行时/CA 等必需依赖只读挂载。
- 脚本白名单与受控 Shell 策略模块：不能仅允许 python3/node 就允许 inline code；禁止 source、解释器 eval、通过管道或命令替换绕过白名单；权限由宿主实现而非相信 Skill 自述。
- 网络出口代理/限制模块：允许公网采集，拒绝本机、生产内网、云元数据及其他私网地址；DNS 解析/重定向/CONNECT 不能绕过。
- 隔离攻击回归、执行失败关闭、超时/取消/子进程清理、Skill 版本改变、HTTP 和视觉测试。

### 删除

- `src/collector/` 中来源专用抓取/解析实现（不保留假 Skill 薄封装）。
- `src/connectors.mjs`、`src/connector-catalog.mjs` 中实际抓取与代码实例目录；若历史读取需要中性元数据，独立保留历史视图而不是继续加载原适配器。
- 旧连接器停启/凭据工作流在新采集链路中的应用；历史记录与已存加密值不因移除执行器而清空。

# 调查结果

- 实际安装 Pi Agent Core 0.73.1，不含 Coding Agent；可直接提供自定义 AgentTool，无须迁移 SDK。
- Pi 默认 Bash 仅 spawn + cwd，非沙箱；官方 sandbox 扩展借助外部 OS 沙箱，不能照搬它的宿主 fallback。
- 现有 skill-exec 仅 command 名称/参数正则 + cwd；解释器、awk/find 等可绕过，不能简单放宽联网名单。
- 现有 collector 只有 fetch_source，无读取 Skill/脚本工具；需要真正改 Agent 工具面，而不是只改提示词。
- 本机 bwrap 0.4.0 与 socat 存在。以普通用户实测 bwrap --unshare-all + 最小只读运行时/私有 tmp + /usr/bin/true，exit 0，证明可启动 namespace；这不等于完整联网/攻击测试通过，实施后必须补齐。
- 当前主目录也是生产 checkout。Shape 只写正式材料；Build 前明确隔离，默认不重启、不迁移生产库、不删除生产来源记录。

# 非目标

- 不开发/下载/移植任何旧来源采集 Skill，不承诺在用户提供包前能采到真实新闻。
- 不开放任意宿主 Shell、root、sudo、任意系统包安装、Docker socket 或生产数据库直连。
- 不把 Skill 的 allowed-tools/frontmatter 当作可信授权；它只能声明需求，许可由宿主管理。
- 不在本次实现浏览器自动化或共享登录 Cookie 环境；后续具体 Skill 需要时单独评估。
- 不变更写作正文/引用格式、账号/会员配额和邮箱验证码等无关业务。

# 已确认的迁移与权限决定

| 编号 | 用户决定 |
|---|---|
| Q1 | 管理员在后台逐个选择脚本并批准整个 Skill 内容版本；上传/更新不自动授予执行权限，更新后旧许可失效。 |
| Q2 | 部署切换时自动暂停没有采集 Skill 的旧频道，保留时间表和历史数据，绑定后手动重新启用。 |
| Q3 | 本次提供按 Skill 隔离的加密密钥配置；只注入该 Skill 许可的键，不继承生产环境、SMTP/LLM/主密钥或旧连接器凭据。 |

## Shell 的执行契约

工具显示为 Shell，但只接受受限的命令/参数，**不是任意 POSIX Shell**。允许批准的只读包入口（固定 Python/Node 解释器和脚本路径）与必要的安全文件查看命令。禁止 inline -c/-e、source/eval、命令替换、后台任务、任意可执行路径、动态装包和隐式执行工作区下载文件；不支持的语法明确报错，绝不偷偷交给宿主 bash。批准脚本可按自身逻辑在隔离目录内创建素材和临时文件。

批准绑定整个包内容（包含 import 的辅助模块），不是只认入口文件名；运行期间使用只读版本快照。脚本本身是管理员审查后授权的代码，不能宣称能够静态证明 Python/Node 永不 eval 或生成子代码。沙箱提供它运行后的文件/网络/资源边界，工具入口白名单不代替 OS 隔离。

网络仅提供 HTTP/HTTPS 公网出口（通常 80/443），不放行生产内网、localhost、metadata 和本地 IPC；不接宿主 NO_PROXY 绕过。依赖由宿主准备的受控运行时提供，不允许 Agent 在运行期间 pip/npm 安装；不兼容依赖明确报缺失。

## API 迁移契约

- 频道新增 `collectorSkillIds`、`collectorSkills` 和可读的采集配置状态；新建/修改/Follow/fork 共用资格校验。启用必须绑定至少一个已启用、collector 角色且许可有效的 Skill。
- 新增 `GET /api/v1/collector-skills` 枚举可选 Skill 的 id/name/description/可用状态，绝不返回脚本正文或密钥。
- 原 `connectorIds`/`connectors` 仅保留旧数据的历史只读展开；旧 connector 写请求返回明确的迁移错误，不把 UUID 猜成 Skill ID，不静默丢弃用户选择。
- 原 `GET /api/v1/connectors` 返回空目录；旧连接器启停与凭据执行入口下线，后台旧页跳至技能页并说明迁移。
- 删除/停用/取消 collector 角色/更新导致审批失效，均让相关频道显示配置不可用并暂停，不自动替换来源或恢复启用。
- 已失败旧 Run 的 writing 恢复可复用原 Item，不要求重新采集；新采集/重试必须使用当前绑定 Skill。
- 历史 Item 的 connector_id 字段可作为历史来源键保留；新增素材保存 Skill id/name/版本快照。sections 与 itemIds 的可读形状不变，来源名不因 Skill 更新/删除而改变。

## 既有约束的取代

本次用户要求明确取代 collector 规格中的十种内置来源、Horizon 固定实例、来源专用解析/提取和环境代理直连。也取代 admin-console 的代码连接器注册表、连接器管理入口和 connectorIds 写契约；按来源分组的历史 sections、通用错误/失败隔离和真实素材引用继续保留。

ADR 0007 的“不加沙箱/接受读密钥风险”、ADR 0010 的“来源只能改代码”、ADR 0018 的“必须有内置可用连接器且不可自动暂停”由本次更正：改为用户上传 Skill + 宿主审批 + 真正隔离 + 可见的迁移暂停。历史 ADR 保留并标注被新决定取代，不改历史内容冒充旧决定。

## 实施拆分

采用单个 Change：采集绑定、沙箱、后台与历史兼容需要反复协调相同核心文件，拆成 Supervisor 多工作区会增加共享核心文件集成成本。可以委派独立只读审查，不并行修改同一目录。

# Open questions

无待决用户问题。最终完整 Shape 仍需用户明确确认，确认前不修改实现。

# 验收示例

1. 内置来源适配器、代码实例注册和直接抓取 fallback 全部退场；不生成/移植真实采集 Skill，未提供包时不伪造新闻。
2. 每个频道选定 Skill 在一次 Run 中恰好对应独立 Agent 上下文、trace 与工作区；并发重复派发只运行一次且每个选定 Skill 均有实际执行或明确失败结论。
3. 子 Agent 只能读取/执行自己绑定的启用 collector Skill；通过名字、其他角色、停用/删除状态、任意 Skill ID 均不能跨权限访问。
4. 管理员选择入口脚本并批准固定包版本；修改/重传包使许可失效，运行用只读快照且无残留旧附件，不能修改脚本后沿用旧许可。
5. Shell 拒绝未批准脚本、解释器 inline/preload、source/eval/命令替换、任意 executable 和动态装包；文件路径穿越/软链接不能逃到宿主或其他任务。
6. 沙箱内当前采集目录可写，批准 Skill/运行时只读，生产数据库、宿主密钥环境、其他任务目录及本机 IPC 不可读写；沙箱不可用时失败关闭不回退宿主。
7. 沙箱 HTTP/HTTPS 公网采集实际可用，loopback/private/link-local/metadata/IPv6 映射及 DNS/重定向/CONNECT 绕过均被拒；网络代理失败时不得直连宿主网络。
8. Skill 密钥可按许可键加密保存/清除，仅对应 Skill 执行可见；页面/API/轨迹不回显密钥，不继承其他 Skill、SMTP、LLM 或加密主密钥。
9. 超时/取消终止该任务完整进程树并等待清理，输出与执行资源有上限；empty/partial_failure/failure 区分，失败不得伪装为空成功。
10. 旧频道无 Skill 时切换为可见的暂停状态，保留原时间表和来源引用，不自动猜映射；绑定后须手动启用，失效 Skill 引用同样暂停且原因可见。
11. 历史日报/body/sections/itemIds/素材原文件/来源名称保持可读不变，Skill 重命名更新删除不改变已发布来源快照；writing 恢复不重新采集。
12. 频道所有 SSR/管理员JSON/手机API/Follow/fork/已批准配置变更写入口使用相同 collectorSkillIds 资格校验；旧 connector 写契约明确返回迁移错误，旧枚举为空。
13. 技能与频道后台可上传、查看、绑定、批准/撤销脚本版本和配置密钥，界面在桌面/窄屏可用；主/写作 Skill 的既有权限不会自动扩大。
14. 非连接器业务（账号、邮件、会员配额、订阅、写作与发布）回归测试通过；移除旧适配器单测的同时以用户测试 Skill fixture 替换来源假设，不靠删除失败用例掩盖问题。
15. 实际验证 OS 隔离、公网出口、本地HTTP fixture（仅测试显式注入许可，不开放生产私网）、真实模型读取绑定Skill/Shell/保存Item轨迹和来源引用；文档说明新API与迁移，交付明确未提供真实Skill及部署状态。
