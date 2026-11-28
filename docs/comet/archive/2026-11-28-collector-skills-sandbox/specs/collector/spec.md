# Skill 驱动的子采集 Agent

这是采集能力的完整目标规格，取代应用内置 RSS/HN/GitHub/Reddit/Telegram/X/OpenBB/OSSInsight/GDELT/GoogleNews 适配器与 Horizon 固定实例目录。网站如何取数属于用户提供的 Skill，而非应用注册表。

## Requirement: collector-result-type 真实结果与失败隔离

每个采集任务分别产出 items、成功请求/工具诊断与 failures，可区分 success、empty、partial_failure、failure。成功且确实无素材为 empty，脚本拒绝/超时/沙箱失败不能算空成功。单 Skill 失败不丢弃其他任务真实 Item。应用只做来源中性的编排/证据落盘，不做网站分派、AI 采集内容改写或伪造填充。

验收：A9

## Requirement: collector-skills-only 用户提供采集能力

移除来源专用代码、代码实例 seeding、fetch_source 及 run-engine 直接采集 fallback。运行时/模型不可用时如实失败，不走宿主内置抓取或假日报。用户负责提供真实采集 Skill，不将旧来源转换为包，不内置可用新闻来源。Skill 可携带说明与文本附件、批准的脚本；本次不默认提供浏览器、任意二进制/包安装环境。

验收：A1

## Requirement: collector-channel-selection 频道选择并独立派发

频道 `collectorSkillIds` 明确选择采集 Skill。每个被选 Skill 对应独立子采集 Agent、session、trace、只读包版本与隔离采集目录。主 Agent 不能选择频道未授权的 Skill，也不能把全部 collector Skill 注入一个子 Agent。同 Skill 在同 Run 的并发重复派发必须复用 in-flight promise 与最终结果，空结果/失败不触发强制重复抓取。运行时保证所有已选 Skill 获得真实执行或明确失败结论，再进入写作。

子 Agent 必须通过绑定 Skill 的正文/附件执行，不止得到名称清单。可提供按需附件读取、隔离 Shell、真实素材提交；每个工具在服务端核对当前 run/task/Skill 身份与资格，模型不能伪造来源 ID、任意路径或选择其他 Skill。

验收：A2

## Requirement: collector-skill-scope Skill 资格与作用域

只有存在、启用、绑定 collector 角色且审批有效的 Skill 可用于新的采集。读取/执行/派发检查相同作用域。更新/停用/删除/移除 collector 角色均不可继续被新任务执行，相关频道暂停并提示原因，不随机找替代。开始时固定只读包快照；旧版本不能被热更新替换执行，撤销授权在后续工具调用前生效。其他角色的技能权限不因采集能力扩展而扩大。

验收：A3

## Requirement: collector-script-approval 管理员批准包版本与入口

Skill 上传不等于脚本可执行。后台显示包版本与附件，管理员选择获准脚本路径并批准整个包的内容版本。审批包括依赖/辅助模块，不能只信入口文件名。重传任何内容即撤销旧审批；禁止包里已移除文件因覆盖式落盘继续残留。导入采用新目录阶段校验再发布，路径规范化重复、符号链接、特殊文件、压缩包实际大小超限被拒，失败不留下半个生效包。

Agent 无权写批准包。工具只接受固定解释器加批准的只读入口脚本及普通数据参数，不允许宿主 cwd/env/executable/mount 参数，不接收 -c/-e/-m/preload/stdin 等 inline 执行入口。管理员批准的脚本本身仍是受信任代码；不虚称静态白名单能够证明任意 Python/Node 永不解释其他字节，OS 沙箱负责运行后的边界。

验收：A4

## Requirement: collector-shell-policy 受控 Shell 而非宿主 bash

Shell 是受限工具契约，不是任意 POSIX shell。允许获准脚本入口与有限的安全文件查看命令。命令替换、source/eval、任意可执行路径、管道代码注入、解释器 inline/preload、动态装包、在可写工作区生成后运行的入口应被拒绝。不支持的语法明确报错，不得静默交给宿主 bash。白名单检查与 namespace 隔离同时生效。

验收：A5

## Requirement: collector-filesystem-sandbox 每任务的 OS 隔离

Linux 使用真实的 namespace/mount/PID/network 隔离（例如 Bubblewrap）。从最小根开始，只读挂载所需解释器/系统库/CA 和批准 Skill，当前任务采集目录唯一业务可写挂载，私有临时目录与 HOME，固定启动 cwd。不得挂载整个宿主根、生产 repo/data、环境文件、SSH/云凭据、宿主 IPC 或其他任务目录。

目录限制对绝对路径、../、软链接及所有子进程都成立，不靠 cwd 或提示词。不得有宿主权限 fallback，缺沙箱/代理/运行时依赖时给出具体失败。脚本可以在当前任务工作目录生成文件，不能更改批准包或只读运行时。

验收：A6

## Requirement: collector-network-egress 可联网但不可访问生产内网

隔离任务无宿主直连网络权限，只能经受信任出口访问公网 HTTP/HTTPS，通常限 80/443。出口解析目标并校验 IPv4/IPv6，拒绝 loopback、private、link-local、CGNAT、metadata、保留/无效地址与本地服务。DNS 结果与实际拨号目标绑定，重定向/重试/CONNECT 新连接必须重新判定，不能用 NO_PROXY 或直接 socket/DNS 绕过。代理失败直接拒绝，不回退直连。

允许联网不意味着批准将挂载数据或凭据发送到任意网站；每 Skill 仅授予自己需要的密钥，管理员负责审查获准脚本的用途，敏感内容不写轨迹。

验收：A7

## Requirement: collector-skill-credentials 按 Skill 隔离的凭据

后台按 Skill 声明/管理员许可的键配置密钥，加密存储，保存与清除记无值审计，只显示状态/掩码。执行时仅注入当前 Skill 已许可的键，不把整个 process.env、其他 Skill 凭据、旧连接器值、LLM/SMTP/hCaptcha/加密主密钥带入任务。模型不可自行指定生产密钥引用，客户端枚举/频道DTO/运行日志均不回显值。缺必需密钥明确失败。

旧连接器加密数据保留，不自动重新授权或清空；共享加密函数必须保留供现有 SMTP/hCaptcha 使用。

验收：A8

## Requirement: collector-limits-and-cleanup 限额与清理

继承 Run 总时限，Shell 有独立超时、输出上限与合理进程/资源限制。取消/超时终止整个任务进程树并等待清理，不能只 kill 直接子进程，不影响其他任务。外部输出是不可信数据；素材提交校验 url、文本长度、来源身份和文件路径，不追随逃逸链接读取宿主文件。并发按实际 Agent 实例限制，不能让父任务占满槽位后永久等不到子任务槽位。

验收：A9

## Requirement: collector-migration-and-lifecycle 可见的暂停迁移

新增频道 Skill 绑定字段，不重释/覆盖旧 connector UUID。部署后一次性退休所有内置 connector 实例为仅历史可读；尚无有效采集 Skill 的旧频道自动 enabled=0，显示“需绑定采集 Skill”，原时间表/公开状态/订阅/历史保留。迁移幂等，不在每次重启重复暂停已经完成配置的频道，不自动复活原停用频道。

绑定有效 Skill 后由用户手动启用。Skill 停用/删除/许可失效后相关频道同样标示不可用并暂停。缺 Skill 时调度不创建空 Run、手动触发返回明确配置错误。用户未提供真实 Skill 时本版本可以交付基础设施，但不得声称旧来源继续可用。

验收：A10

## Requirement: collector-history 历史证据不变

旧 Item content_path、connector_id、metadata、原文文件、body/sections_json/itemIds/来源名称保持不变，旧来源元数据只读保存。新 Item 来源为选定 Skill 的稳定 id 与名称/版本快照；Skill 后续重命名/更新/删除不得更改已发布来源名称。sections 数组/条目/itemIds 维持可读取形状，可增加 collectorSkillId 等中性字段。

旧失败 Run 的 writing 恢复继续复用已有素材，不因没有当前 Skill 而重新采集；采集重试和新 Run 使用当前配置。

验收：A11

## Requirement: collector-api-canonical 新绑定契约与统一校验

频道DTO新增 collectorSkillIds、collectorSkills 与采集可用状态；枚举端点 GET /api/v1/collector-skills 返回安全元数据。新建/修改/SSR/管理员JSON/手机API/Follow/fork/批准的配置更改共用校验，不能通过旧 pending patch 恢复 connector 配置。

旧 connectorIds/connectors 仅代表历史引用，写请求明确返回迁移错误（如 400 collector_migration_required），不把 Skill id 和 connector id 混为同一个命名空间。旧 GET /api/v1/connectors 返回空 items 并保留既有分页形状；旧启停/凭据管理不能重新启用内置抓取。

验收：A12

## Requirement: collector-admin-ui 技能管理与频道配置

后台技能页承载采集角色绑定、白名单入口/版本批准撤销、按 Skill 凭据配置。上传 Skill 包、正文/附件只读查看仍可用；频道选择采集 Skill 而非内置实例，并清楚展示暂停与迁移原因。旧内置连接器导航撤下，旧地址重定向并提示迁移。桌面/移动视口不横向溢出，失败提示和审计不含秘密。

验收：A13

## Requirement: collector-regression 非采集业务不回归

账号、会员、验证码/邮件、订阅、写作、发布和历史读取继续工作，主/写作 Skill 的权限不得顺手扩展。旧适配器源码测试由用户提供测试 Skill fixture 替换，不靠跳过失败测试假装保持能力。连接器加密模块拆分时保留通用 crypto/settings，服务启动不因 SMTP/hCaptcha imports 被删除而失败。

验收：A14

## Requirement: collector-evidence 实际验证与交付边界

用测试专用 Skill（不投放生产、不冒充真实来源）执行 namespace 读写攻击/符号链接/网络绕过/未批版本/超时取消等测试，且实际验证公网 HTTPS 和只读 Skill 文件保护。进行真实模型的绑定 Skill 读取、Shell、Item 保存和写作引用验证，并记录实际命令和日志；不能仅对照固定文案。缺少用户真实采集包是交付限制，不以临时新闻 Skill 掩盖。提供前端API变更文档与部署检查清单，交付明确本地验证与生产部署的区别。

验收：A15
