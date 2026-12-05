# 管理员后台与生产验收规格

> ## 本次 change 的修订（admin-data-dense，2026-12-05，用户已定）
>
> 以下修订覆盖本文件对应条款；未列出的条款保持不变。
>
> 1. **视觉体系整体替换**（覆盖 `dashboard-layout-visual`）：
>    Dashboard Layout（深色侧栏 `#111827`、Indigo `#6366f1`、12px 圆角、阴影、
>    表格行高 ≥40px、卡片内边距 20px）由 StyleKit **Data Dense** 取代：
>    浅色主题（白 `#ffffff` + 行底 `#f8fafc`、墨 `#1e293b`、灰 `#64748b`、
>    主蓝 `#3b82f6`、危险 `#ef4444`、成功 `#22c55e`），Inter 10–12px（最大 18px），
>    数字/ID/时间戳用 JetBrains Mono + `tabular-nums` 右对齐，圆角全部 4px，
>    无阴影、无渐变，192px 左栏，表格行 28px、表头 32px，卡片内边距 12px，按钮高 24px。
> 2. **密度条款**（覆盖 `density-and-text-fit`）：卡片内边距由 20px 改为 12px；
>    KV 行高由 ≤36px 收紧为 28px；其余（标识单行截断、间距统一）不变。
> 3. **邀请码可见性**（覆盖 `invite-code-management` 的“完整码只显示一次、列表只给前缀”）：
>    **未使用**的码在列表里可查看完整码值并复制；已使用/已作废的仍只显示前缀；
>    审计日志仍只记前缀。这是用户在 2026-12-03 上线 blocker 清单里的决定，
>    属有意的 trade-off（便利优先于“截图不泄露可用码”的原设计）。
> 4. **移动端触控目标**（`verify-admin.mjs` 检查）：Data Dense 按钮高 24px，
>    移动端检查阈值由 30px 改为 24px，检查本身保留，原因写在脚本注释里。
> 5. **密钥轮换不在代码里做**：Site Key 与 SMTP 密码即使已暴露过，也只在代码里全掩码；
>    轮换是运维动作，留给用户。
> 6. **范围**：只动管理后台 UI（`src/admin/*`），另加三处最小的后台行为修 bug
>    （`src/server.mjs` 的 `/admin/channels/new` 路由与未知路径 404、
>    tier 未变时诚实反馈；`src/connector-credentials.mjs` 的 `maskValue` 全掩码；
>    `src/captcha.mjs` 的 Site Key 留空不改）。其余后端逻辑与 API 不动。
>
> ---

## Requirement: admin-session

管理员站点必须提供用户名 + 密码表单登录。密码以 bcrypt 哈希存储于 `users` 表，只比对哈希。登录成功后签发 HttpOnly、SameSite=Lax 的会话 Cookie；未登录访问后台重定向到登录页。登录页不提供 Token 输入，也不显示账号初始化、密码存储或会话时长的说明性文案。手机端 `/api/v1/*` 继续只接受 Bearer Token。

### Scenario: 登录并访问后台
- **WHEN** 管理员提交正确的用户名与密码
- **THEN** 服务端创建过期时间明确的会话，页面可通过 Cookie 访问后台，响应不回显密码或哈希

### Scenario: 错误凭据
- **WHEN** 提交错误密码或未设置密码的用户
- **THEN** 返回登录页并给出错误提示，不签发会话

### Scenario: 登录页不含说明文案
- **WHEN** 打开登录页
- **THEN** 页面只包含标题、用户名与密码表单、提交按钮和必要的错误提示；不出现引导执行初始化命令、说明密码哈希存储方式或说明会话有效期与手机端 Token 的文案

### Scenario: 未授权访问
- **WHEN** 未登录访问后台或无效会话访问管理 API
- **THEN** 页面重定向登录，管理 API 返回 401

## Requirement: public-entry

管理员域名的公网入口不得再叠加 HTTP Basic Auth。访问者只看到应用自身的登录页，不出现浏览器原生账号密码弹窗。

### Scenario: 直接访问
- **WHEN** 未携带任何凭据访问管理员域名
- **THEN** 返回应用的登录页面而非 401 质询

## Requirement: responsive-ssr-admin

后台必须继续使用服务端渲染和普通 HTML 表单，提供移动端优先的布局、窄屏可用的导航、触控目标、横向滚动表格、空状态和错误反馈。

### Scenario: 移动端查看
- **WHEN** 使用窄屏 viewport 打开后台
- **THEN** 页面包含 viewport 声明、移动端媒体查询、单列内容布局且不存在必须依赖 SPA 的交互

### Scenario: 轨迹长内容窄屏可读
- **WHEN** 工具调用的参数或结果很长，且在窄屏打开运行轨迹
- **THEN** 默认显示摘要并提供展开方式，页面不产生横向溢出

## Requirement: complete-admin-modules 后台模块完整

后台继续提供用户、频道/Follow、公开订阅、模型、并发、监控审计和待确认配置入口；来源管理改为采集 Skill 的上传/审批/绑定与密钥管理，不再保留应用内置 Connector 管理入口。敏感字段只显示配置状态或掩码。

### Scenario: 敏感配置脱敏
- **WHEN** 管理员打开 Provider 模块
- **THEN** 页面和管理 API 不输出 API key、token、secret 或密码原文

### Scenario: 订阅可见
- **WHEN** 管理员打开某个频道的详情
- **THEN** 能看到该频道的公开状态与当前订阅人数，并能进一步查看订阅者列表


## Requirement: agent-run-trace

每期运行必须记录真实执行过程：参与本次运行的 agent、每个 agent 的步骤、步骤内发生的工具调用（工具名、参数、结果、耗时与成败），以及主 agent 派生的子 agent。轨迹必须在执行时写入，不得事后补造或由固定文案代替。

### Scenario: 查看主 agent 步骤
- **WHEN** 管理员打开一次已执行运行的详情
- **THEN** 页面按发生顺序展示主 agent 的步骤；其中工具调用展示工具名、参数摘要、结果摘要、耗时与成败状态

### Scenario: 下钻子 agent
- **WHEN** 主 agent 的某个步骤派生了子 agent
- **THEN** 该步骤可进入对应子 agent 的详情，展示该子 agent 自己的步骤与工具调用，并可返回主 agent

### Scenario: 轨迹来自真实执行
- **WHEN** 运行完成或失败
- **THEN** 轨迹只包含实际发生的步骤与工具调用；未发生的步骤、未调用的工具与未派生的子 agent 不出现

## Requirement: connector-catalog-in-code 采集来源由用户 Skill 提供

应用不再声明或执行来源专用 Connector 注册表。管理员通过既有技能上传功能提供采集 Skill，指定 collector 角色并批准包版本和脚本入口。停用/更新/删除导致资格或许可失效时，相关频道暂停并给出原因。旧连接器记录只读用于历史来源展示，不作为启用目录，不再启动时重建实例。

## Requirement: brief-grouped-by-connector 历史来源与新 Skill 来源分组兼容

日报的 sections 继续按实际采集来源列全量 Item 并保留 itemIds；可读正文 body 保持既有写作语义。旧期 connectorId 和来源名称保持不变；新期以 Skill 的稳定 id 和名称/版本快照记录来源，可加 collectorSkillId，不能随 Skill 重命名或删除改变历史。原文文件和素材引用均保留。

## Requirement: dashboard-layout-visual

后台整体采用 Dashboard Layout 视觉体系：深色侧栏、浅灰内容画布、白底卡片与单一 Indigo 强调色。功能与信息层级不变，只改视觉与布局。

设计令牌：侧栏 `#111827`、画布 `#f9fafb`、卡片 `#ffffff`、描边 `#f3f4f6`、强调 `#6366f1`、正向 `#10b981`、负向 `#ef4444`、文字 `#111827` 与 `#6b7280`/`#9ca3af`。卡片圆角 12px、按钮与输入 8px；间距基准 4px，区块间距 24px，卡内边距 20px；内容区上限 1600px。

### Scenario: 外壳与配色
- **WHEN** 管理员打开后台任意页面
- **THEN** 侧栏为 `#111827` 深色、内容区为 `#f9fafb` 浅灰、卡片为白底 12px 圆角并带 1px 描边；卡片与按钮的强调色为 `#6366f1`，页面不出现第二个强调色系

### Scenario: 顶部工具栏
- **WHEN** 管理员打开后台任意页面
- **THEN** 内容区上方存在白底顶栏，含当前页面标题与用户信息，与内容区以 1px 描边分隔

### Scenario: 数值排版
- **WHEN** 页面展示 KPI 数字或表格中的数值列
- **THEN** 数字使用等宽数字（`tabular-nums`）并对齐，便于纵向比较；KPI 卡只包含指标名、数字与变化率三项

### Scenario: 表格规范
- **WHEN** 页面展示数据表格
- **THEN** 表头为小号大写字母、浅灰底、行高不低于 40px，行间以 1px 分隔线划分，鼠标悬停时整行底色变为 `#f9fafb`

### Scenario: 状态与变化率
- **WHEN** 界面表达正向、负向或警告状态
- **THEN** 以 10% 透明度底色配实色文字呈现为芯片，不使用实色大色块，也不使用彩虹配色区分数据系列

### Scenario: 响应式收敛
- **WHEN** 在 1024px 以下宽度查看后台
- **THEN** KPI 网格降为 2 列、图表与并排区域改为单列

### Scenario: 窄屏导航
- **WHEN** 在 768px 以下窄屏查看后台
- **THEN** 侧栏收起为可展开的顶部导航，页面不产生横向溢出，表格可横向滚动

### Scenario: 保留既有功能
- **WHEN** 完成视觉改造后使用后台
- **THEN** 既有的登录、频道、日报、运行、连接器、用户、审计等页面与操作入口全部保留，信息不因换肤而丢失或隐藏


## Requirement: connector-instance-catalog 采集 Skill 目录替代内置实例

频道可用来源是用户上传、启用、绑定 collector 角色且版本已审批的 Skill，不要求预置任何种类/数量，不把旧十种适配器迁成 Skill。新目录枚举只返回 id/name/description/可用状态，不返回代码、Token 或目录。旧 GET /api/v1/connectors 返回空 items；旧启停不能恢复内置抓取。

## Requirement: add-forms-as-modals 添加表单使用模态框

添加类操作使用模态框承载表单，页面上只保留触发按钮，避免常驻表单挤占列表空间。

### Scenario: 默认收起
- **WHEN** 管理员打开频道、Provider 或用户页面
- **THEN** 页面只显示数据列表与「添加/新建」按钮，表单默认不可见

### Scenario: 打开与关闭
- **WHEN** 点击「添加/新建」按钮
- **THEN** 弹出带遮罩的居中模态框，焦点进入第一个输入框；可通过右上角关闭按钮、点击遮罩或按 Esc 关闭，关闭后焦点回到触发按钮

### Scenario: 提交失败保留内容
- **WHEN** 在模态框内提交且服务端返回错误
- **THEN** 模态框保持打开并显示错误信息，已填内容不丢失

### Scenario: 窄屏适配
- **WHEN** 在窄屏打开模态框
- **THEN** 面板接近全宽、内容可滚动，页面与面板均不产生横向溢出


## Requirement: page-layout-fill 页面布局铺满内容区

后台每个页面的布局必须跟随其内容：没有真实右侧内容时使用单列并铺满内容区，存在副栏内容时才使用双列。不得因残留栅格留下大面积空白。

### Scenario: 内容铺满
- **WHEN** 在 1440px 宽度打开概览、频道、日报、运行、连接器、模型、用户、待确认、审计、设置任一页面
- **THEN** 页面主要内容（最宽卡片或表格）占内容区宽度的 90% 以上，右侧不出现整列空白

### Scenario: 双列只在有内容时使用
- **WHEN** 页面确实存在副栏内容（如概览的快捷入口与状态分布）
- **THEN** 使用双列并明确左右职责；否则使用单列，不保留空列

### Scenario: 表格页铺满
- **WHEN** 打开以表格为主体的页面（用户、审计、运行、连接器）
- **THEN** 表格容器占满内容宽度，长文本列自适应分配空间


## Requirement: density-and-text-fit

排版密度与文本适配必须统一，避免标识性文本折行与行距不一致。

### Scenario: 标识文本单行
- **WHEN** 表格或列表中展示用户名、频道名、连接器名等标识
- **THEN** 该文本单行显示，超长以省略号截断，不折成多行

### Scenario: 行距与留白统一
- **WHEN** 浏览键值列表、表格与卡片
- **THEN** KV 行高不超过 36px，卡片内边距统一为 20px，卡片间距统一为 16px，表单项间距统一为 16px


## Requirement: channel-list-actions

频道列表的每一行必须提供编辑与删除操作，删除使用软删除以保留历史。

### Scenario: 列表操作入口
- **WHEN** 管理员打开频道列表
- **THEN** 每行都有「编辑」与「删除」两个操作；编辑进入该频道详情页

### Scenario: 删除需确认
- **WHEN** 点击某频道的删除
- **THEN** 弹出二次确认，显示该频道的日报数与运行数；取消不产生任何变更

### Scenario: 软删除生效
- **WHEN** 确认删除
- **THEN** 频道从管理员列表与手机端 `/api/v1/channels` 中消失，其历史运行、日报与素材记录仍保留并可追溯，并写入审计日志

### Scenario: 运行中不可删除
- **WHEN** 该频道存在 queued/collecting/writing 状态的运行
- **THEN** 删除被拒绝并提示原因，频道保持可见

## Requirement: test-data-cleanup

提供可重复执行的测试数据清理脚本，默认不修改任何数据。

### Scenario: 默认只报告
- **WHEN** 运行清理脚本且不带 --apply
- **THEN** 只打印将被删除的频道、用户与关联记录数量，数据库不发生任何变化

### Scenario: 执行清理
- **WHEN** 带 --apply 运行
- **THEN** 先备份数据库并打印备份路径，再按规则移除测试频道（含其运行、日报、素材文件）与测试用户；保留 admin 与安全频道

### Scenario: 规则边界
- **WHEN** 清理执行
- **THEN** 名称不以「生产验收」开头的频道、有密码的 admin、以及安全频道的数据都不受影响


## Requirement: nav-data-config-groups

侧栏导航按用途分为「数据」与「配置」两组，不再使用内容/概览/管理这类混合分组。

### Scenario: 分组结构
- **WHEN** 管理员打开后台任意页面
- **THEN** 侧栏只有两个分组：数据（频道、日报、运行记录、用户）与配置（模型、技能、设置）；总览作为首页入口不在分组内

## Requirement: unified-channel-editor 频道编辑器选择采集 Skill

频道新建与编辑共用弹窗，包含名称、类型、归属用户、提示词、口吻、采集 Skill、时间表与公开状态。采集选择以 collectorSkillIds 表达，不混用旧 connectorIds；只列合格 collector Skill，后台显示暂停/审批失效原因和历史来源引用。时间表继续闹钟式输入，存储 day -> HH:MM 列表。原先连接器下拉被 Skill 选择取代，不再展示内置目录。桌面/窄屏可读，提交失败草稿保留。

## Requirement: password-only-auth 登录标识扩展为邮箱或昵称，并开放邀请码注册

系统仍不使用长期 Bearer Token，仍然只用「账号 + 密码」换取有时效的会话凭证。
本次的变更是两点：

1. **登录标识扩展**：`POST /api/v1/login` 的标识字段同时接受邮箱与昵称，两者都能登录；
   邮箱与昵称都唯一。后台登录页仍用昵称，行为不变。
2. **注册开放**：客户端可凭管理员生成的邀请码自助注册（`POST /api/v1/register`，
   无需 Bearer），填昵称、邮箱（暂不验证）、密码（两次）与邀请码；
   注册成功直接返回会话凭证，无需再登录一次。管理员后台创建账号的能力保留。

既有约束不变：错误凭据不泄露账号是否存在、登录限流、会话凭证作用域隔离、
系统不生成任何长期 Token。

### Scenario: 用邮箱或昵称登录
- **WHEN** 客户端用已注册的邮箱或昵称与正确密码提交登录
- **THEN** 两者都能返回会话凭证

### Scenario: 客户端自助注册
- **WHEN** 客户端用有效邀请码提交齐全字段
- **THEN** 返回 201 与会话凭证，该邀请码随即失效

### Scenario: 错误凭据仍不泄露账号存在性
- **WHEN** 用不存在的标识或错误密码登录
- **THEN** 两种情况返回相同的 401，不提示是标识还是密码错误

### Scenario: 后台创建账号不变
- **WHEN** 管理员在后台创建用户
- **THEN** 与之前行为一致，新账号默认为 free


## Requirement: mobile-api-completeness 手机端 API 完整性

手机端 API 必须与管理员页看到的数据一致，不得返回指向已删除频道的内容，也不得让客户端依赖 N 次 fan-out。

### Scenario: cursor 不泄漏已删数据
- **WHEN** 某频道被软删除后客户端轮询 `/cursor`
- **THEN** 该频道的日报与频道变更都不出现

### Scenario: 订阅频道共用日报端点
- **WHEN** 客户端读取订阅频道的日报
- **THEN** `/briefs`、`/channels/:id/briefs`、`/briefs/:id` 与 `/cursor` 都与自建频道走同一批端点并返回同一份服务端产出的日报

### Scenario: 日报与运行端点对已删频道 404
- **WHEN** 用已删除频道的日报或运行 id 调用 detail/items/ask/regenerate/retry/resume 或作为 follows 来源
- **THEN** 一律 404，且不产生新运行或新频道

### Scenario: 全量日报一次取回
- **WHEN** 客户端请求 `GET /api/v1/briefs?cursor=&limit=`
- **THEN** 跨频道按发布时间倒序返回，同一毫秒内以 id 兜底排序，深分页不重复不遗漏，每条含频道名与类型

### Scenario: 负游标不返回数据
- **WHEN** cursor 为负数
- **THEN** 从第 0 条开始返回，且 `nextCursor` 永不为负

### Scenario: Ask 返回引用素材
- **WHEN** 客户端发起 Ask
- **THEN** 响应含 `citedItemIds`，指向本期实际素材，客户端可渲染引用卡

### Scenario: 采集 Skill 可枚举且无凭证
- **WHEN** 客户端请求 `GET /api/v1/collector-skills`
- **THEN** 返回可用 Skill 的 id、name、description 与可用状态，不含脚本或凭据；频道提交不存在/停用/未批准的 Skill 返回明确错误

### Scenario: 字段风格统一
- **WHEN** 客户端解析 `/cursor` 与 `/ask` 历史
- **THEN** 字段为 camelCase、布尔而非 0/1，与主体端点一致


## Requirement: request-hardening

请求体错误、限流与重复触发必须给客户端明确可执行的信号。

### Scenario: 非法 JSON
- **WHEN** 客户端向任意 JSON 端点发送无法解析的请求体
- **THEN** 返回 `400 invalid_input`，不返回 500，且不产生任何副作用

### Scenario: 限流可预期
- **WHEN** 登录被限流
- **THEN** 返回 `429 too_many_attempts`，`Retry-After` 头与响应体 `retryAfterSeconds` 均为窗口剩余秒数

### Scenario: 频道不重复触发
- **WHEN** 某频道已有排队/采集/写作中的运行时再次触发
- **THEN** 返回 `409 busy`，运行总数不变


## Requirement: atomic-run-enqueue

同一频道的运行入队必须是原子操作，并发触发只能有一个成功。

### Scenario: 并发触发同一个频道
- **WHEN** 同一频道在短时间内被并发触发多次
- **THEN** 只有 1 个运行入队，其余返回 busy；运行总数等于成功次数而非触发次数

### Scenario: 调度器去重
- **WHEN** 调度器在同一分钟内对同一频道重复入队
- **THEN** 只在事务内成功一次，不产生两个计划运行

### Scenario: 检查与入队不再分离
- **WHEN** 查看触发路径
- **THEN** 「是否已有活跃运行」的判断与 `createRun` 在同一个写事务内，路由层不做前置检查

## Requirement: configurable-timezone

采集时间表的时区必须可配置，而不是写死在代码里。

### Scenario: 修改时区
- **WHEN** 管理员在设置页把时区改为合法 IANA 名（如 `Asia/Tokyo`）并保存
- **THEN** 该值持久化为字符串；调度器下一轮即按新时区判断到点，无需重启

### Scenario: 时区影响触发时刻
- **WHEN** 频道时间表配置为 `08:00` 且时区为 `Asia/Tokyo`
- **THEN** 在北京时间 07:00 即到点，而不是 08:00

### Scenario: 非法时区被拒绝
- **WHEN** 提交无法被 `Intl.DateTimeFormat` 解析的时区名
- **THEN** 保存被拒绝并提示，调度继续使用上一个有效值（或默认 `Asia/Shanghai`），不会停摆

### Scenario: 界面显示当前值
- **WHEN** 打开设置页或频道编辑器
- **THEN** 显示的是当前配置的时区，不是硬编码文本


## Requirement: channel-crud-on-mobile 手机频道采集 Skill 绑定

手机端可独立创建/编辑/删除频道并选择 collectorSkillIds；DTO 包含 collectorSkills 的安全名称/说明与采集配置状态。Follow/fork 继承新 Skill 绑定，校验统一。旧 connectorIds/connectors 保留为历史读取，不作为可写采集配置；显式提交旧字段应返回迁移错误而不是静默忽略或猜映射。时间表、订阅只读和软删除语义继续有效。

## Requirement: mobile-channel-delete-and-settings

手机端必须能删除自己的频道，并能读取时区等只读配置。

### Scenario: 删除自己的频道
- **WHEN** 客户端 `DELETE /api/v1/channels/:id`
- **THEN** 频道被软删除，返回 `200 { id, deleted: true }`；随后列表、详情、日报、运行、cursor 都不再出现该频道

### Scenario: 不能删别人的或运行中的
- **WHEN** 删除不属于自己的频道、已删除的频道、或存在未结束运行的频道
- **THEN** 分别返回 404、404、409，且不产生任何变更

### Scenario: 历史数据保留
- **WHEN** 频道被手机端删除后
- **THEN** 其日报、运行、素材记录仍在库中（软删除），可被审计，不会级联清空

### Scenario: 读取时区
- **WHEN** 客户端 `GET /api/v1/settings`
- **THEN** 返回 `{ timeZone }`，为当前生效时区；配置缺失或非法时返回 `Asia/Shanghai`

### Scenario: 设置只读且最小
- **WHEN** 客户端调用 `GET /api/v1/settings`
- **THEN** 只返回客户端需要的只读项，不暴露并发上限等管理端参数，也不提供写接口
## Requirement: production-chain-acceptance

必须在现有生产服务上触发真实 Run，验证真实 Connector、真实模型、Brief 与 Item 关系、原文留存、手机 API 和管理员页的一致可见性；验收记录不得包含凭证。

### Scenario: 一期真实发布
- **WHEN** 使用生产配置触发验收 Channel 的 Run
- **THEN** Run 为 published，Brief 可通过 Bearer API 读取，其 sections 的 itemIds 均可读取 Item 原文，管理员页可见同一 Channel/Run

## Requirement: channel-publication-and-subscriptions 频道公开与订阅

订阅是「用户 × 频道」上的一种关系，不是一种频道类型。管理员先把频道公开；公开频道由服务端统一调度、产出一期日报，所有订阅者读同一份。订阅者相对该频道只是订阅者：除自己的颜色外，提示词、口吻、时间表、连接器与推送时间全部由创建者与管理员决定。订阅者可以 fork 成自己的一份，fork 后原订阅自动取消；也可以随时取消订阅。

向普通用户开放「公开自己的频道」本期不做，只有管理员能切换公开状态。

### Scenario: 管理员公开频道
- **WHEN** 管理员在频道页把某个频道设为公开或取消公开
- **THEN** 公开状态持久化，只有公开频道出现在可订阅列表中，私有频道对非创建者不可见

### Scenario: 订阅幂等
- **WHEN** 用户对同一已公开频道重复发起订阅
- **THEN** 返回现有订阅而不是创建第二条记录；订阅项带用户自选颜色

### Scenario: 订阅者只能改颜色
- **WHEN** 订阅者提交除颜色以外的字段（提示词、口吻、时间表、连接器）修改订阅
- **THEN** 这些字段被拒绝或忽略，订阅项只有颜色发生变化

### Scenario: 一份日报发给所有订阅者
- **WHEN** 一个有多名订阅者的公开频道按时间表到点
- **THEN** 服务端只产生一期运行与一份日报，全部订阅者读到同一份，订阅人数不增加运行次数

### Scenario: 取消订阅立即不可见
- **WHEN** 用户取消对某频道的订阅
- **THEN** 该频道立即从列表、详情、日报与 cursor 中消失，频道本身及其已发布日报不被删除

### Scenario: fork 后自动取消订阅
- **WHEN** 订阅者把订阅频道 fork 成自己的频道
- **THEN** 复制提示词、口吻、时间表与连接器生成自建频道，原频道不变，同时原订阅被自动取消

### Scenario: 订阅者不能写频道
- **WHEN** 订阅者尝试 `PATCH` 订阅频道、触发其运行或删除它
- **THEN** 请求返回 403 或 409 且不产生任何变更

### Scenario: 发现可订阅频道
- **WHEN** 客户端请求 `GET /api/v1/channels?discover=1`
- **THEN** 返回全部已公开频道（含自己创建的），每条带 `subscribed` 布尔与 `subscriptionColor`，未公开频道不出现

### Scenario: 默认列表只含自己的与已订阅的
- **WHEN** 客户端请求 `GET /api/v1/channels`
- **THEN** 只返回自己创建或已订阅的频道，订阅频道带订阅关系标识与 `subscriptionColor`，可与自建频道区分

### Scenario: 管理员频道页展示公开与订阅
- **WHEN** 管理员打开频道页
- **THEN** 可按「全部 / 已公开 / 私有」筛选，每行显示公开状态与订阅人数，不再有「预设」类型

### Scenario: 集中验证订阅行为
- **WHEN** 提交本节实现
- **THEN** 新增的订阅、取消、fork、discover 与迁移测试与既有测试一起通过

## Requirement: subscription-migration 存量预设迁移与旧入口下线

旧的「预设」类型与实例化入口整体下线，改成公开与订阅。迁移只做一次，不猜测归属。

### Scenario: 存量预设迁移
- **WHEN** 服务启动并执行迁移
- **THEN** 每个 `kind='preset'` 频道变成普通频道，`published=1`、`enabled=0`，此后任何接口都不再返回 `preset` 这一 kind

### Scenario: 旧入口下线
- **WHEN** 客户端调用 `GET /api/v1/presets` 或 `POST /api/v1/presets/:id/instantiate`，或管理员打开旧预设页
- **THEN** 预设接口不再提供（404 或明确下线），频道页的「实例化」按钮移除，旧 `/admin/presets` 继续重定向到频道页

## Requirement: invite-code-management 邀请码管理

后台新增「邀请码」模块，用于生成客户端注册所需的邀请码。
生成时选择一个 tier（free / ultra，没有 pro），不能生成 admin 码。
码值严格一次性、永久有效；生成后完整码值只显示一次，列表只显示前缀与状态。

列表展示：码前缀、绑定 tier、状态（未使用/已使用/已作废）、使用者、使用时间、创建时间。
未使用的码可作废，已使用的码保持历史可查。生成与作废都记审计，审计不记录完整码值。

### Scenario: 生成并只显示一次
- **WHEN** 管理员选择一个 tier 并生成邀请码
- **THEN** 响应中给出完整码值，列表随后只显示前缀与状态

### Scenario: 不能生成 admin 码
- **WHEN** 提交 tier 为 admin 或未声明的值
- **THEN** 请求被拒绝并给出明确错误，不创建记录

### Scenario: 作废未使用的码
- **WHEN** 管理员作废一个未使用的邀请码
- **THEN** 状态变为已作废，之后用它注册被拒，审计留下记录

## Requirement: user-tier-management 用户分级管理

用户页展示并允许修改每个用户的 tier（admin / free / ultra；free 自建 1 条、ultra 自建 10 条，admin 不限；
free 没有日报配图能力），
并在每行展示邮箱与自有频道数。改动立即生效，无需用户重新登录，且记审计。

配额只统计用户自己拥有的频道，订阅他人频道不计入；用户页展示的频道数与该口径一致。
邮箱与 tier 的展示不得泄露密码或任何哈希。

### Scenario: 看到 tier 与邮箱
- **WHEN** 管理员打开用户页
- **THEN** 每行显示 tier、邮箱与自有频道数

### Scenario: 修改 tier 立即生效
- **WHEN** 管理员把某用户改为 ultra
- **THEN** 该用户立刻可以创建第 2 到第 10 个频道，且获得日报配图能力位

## Requirement: user-profiles-and-avatars 用户信息与头像接口

用户信息响应包含昵称、tier、邮箱（仅对本人）与头像 URL，
并包含可判断的权限能力字段，使客户端能据此决定是否渲染 Ask 按钮。
响应绝不包含密码哈希或 token 哈希。

头像提供上传（POST /api/v1/me/avatar，仅本人，multipart，限类型与大小）
与读取（GET /api/v1/users/:id/avatar，未设置时 404）两个端点。
注册页不包含任何头像上传控件。

### Scenario: 读取本人信息
- **WHEN** 已登录用户请求自己的信息
- **THEN** 返回昵称、tier、邮箱、头像 URL 与能力字段，不含任何哈希

### Scenario: 上传与读取头像
- **WHEN** 用户上传合法图片，随后读取该头像
- **THEN** 返回该图片；从未上传过则返回 404

### Scenario: 拒绝非法上传
- **WHEN** 上传非图片或超过大小限制的文件
- **THEN** 返回 400 且文件不落盘

## Requirement: connector-credentials-and-proxy 按 Skill 隔离凭据与公网出口

旧连接器凭据管理不再用于新采集。技能页按 Skill 的许可键提供加密密钥填写与清除，值不回显，审计不含值；子采集 Shell 仅可见该 Skill 的授权凭据，不自动继承旧 Token 或宿主环境。旧密文保存供回溯；通用加密能力供 SMTP/hCaptcha 继续使用。公网 HTTP/HTTPS 经受控出口，禁止宿主 NO_PROXY 绕过、生产内网/metadata/localhost 访问。

