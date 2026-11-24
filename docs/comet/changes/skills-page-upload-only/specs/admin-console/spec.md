# 管理员后台与生产验收规格

## Requirement: admin-session

管理员站点必须提供用户名 + 密码表单登录。密码以 bcrypt 哈希存储于 `users` 表，只比对哈希。登录成功后签发 HttpOnly、SameSite=Lax 的会话 Cookie；未登录访问后台重定向到登录页。登录页不提供 Token 输入，也不显示账号初始化、密码存储或会话时长的说明性文案。手机端 `/api/v1/*` 继续只接受 Bearer Token。

### Scenario: 登录并访问后台
- **WHEN** 管理员提交正确的用户名与密码
- **THEN** 服务端创建过期时间明确的会话，页面可通过 Cookie 访问后台，响应不回显密码或哈希
验收：A1

### Scenario: 错误凭据
- **WHEN** 提交错误密码或未设置密码的用户
- **THEN** 返回登录页并给出错误提示，不签发会话
验收：A1

### Scenario: 登录页不含说明文案
- **WHEN** 打开登录页
- **THEN** 页面只包含标题、用户名与密码表单、提交按钮和必要的错误提示；不出现引导执行初始化命令、说明密码哈希存储方式或说明会话有效期与手机端 Token 的文案
验收：A1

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

## Requirement: complete-admin-modules

后台必须展示并提供操作入口给用户、Channel/Follow、预设、Connector、模型 Provider、并发设置、运行监控、审计和 Pending Change；Provider 的敏感配置只能展示配置状态或掩码。

### Scenario: 敏感配置脱敏
- **WHEN** 管理员打开 Provider 模块
- **THEN** 页面和管理 API 不输出 API key、token、secret 或密码原文

## Requirement: agent-run-trace

每期运行必须记录真实执行过程：参与本次运行的 agent、每个 agent 的步骤、步骤内发生的工具调用（工具名、参数、结果、耗时与成败），以及主 agent 派生的子 agent。轨迹必须在执行时写入，不得事后补造或由固定文案代替。

### Scenario: 查看主 agent 步骤
- **WHEN** 管理员打开一次已执行运行的详情
- **THEN** 页面按发生顺序展示主 agent 的步骤；其中工具调用展示工具名、参数摘要、结果摘要、耗时与成败状态
验收：A2

### Scenario: 下钻子 agent
- **WHEN** 主 agent 的某个步骤派生了子 agent
- **THEN** 该步骤可进入对应子 agent 的详情，展示该子 agent 自己的步骤与工具调用，并可返回主 agent
验收：A3

### Scenario: 轨迹来自真实执行
- **WHEN** 运行完成或失败
- **THEN** 轨迹只包含实际发生的步骤与工具调用；未发生的步骤、未调用的工具与未派生的子 agent 不出现
验收：A4

## Requirement: connector-catalog-in-code

连接器的种类与实例由代码中的注册表声明，启动时与数据库对齐。管理员界面不提供新建或删除连接器的入口，也不能修改连接器的定义性字段；管理员只能启用或禁用。

### Scenario: 后台只能启停
- **WHEN** 管理员打开连接器模块
- **THEN** 页面没有新建或删除入口，定义性字段为只读，只提供启用与禁用操作
验收：A5

### Scenario: 代码移除定义
- **WHEN** 代码中移除了某个连接器定义并重启服务
- **THEN** 该连接器不再作为可启用实例出现在后台；仍被频道引用的历史记录以只读方式标注为已从代码移除，不被静默删除
验收：A6

## Requirement: brief-grouped-by-connector

频道本身即分类，日报不再由模型自造二级分类。正文按来源连接器分组：组标题为该连接器，组内列出本期从该连接器采集到的全部条目，每条附一句话摘要并保留可解析的 `itemIds`；`sections` 的既有字段形状保持不变以兼容手机端 API。

### Scenario: 按连接器分组
- **WHEN** 一期日报生成完成
- **THEN** 正文分组与本期实际使用的连接器一一对应，组标题为连接器名称，不出现模型自造的其它分类层级；组内条目为该连接器的全部采集结果
验收：A7

### Scenario: 手机端读取结构不变
- **WHEN** 手机端通过 Bearer API 读取一期日报
- **THEN** `sections` 仍为数组、每项含标题与条目列表、条目含可解析的 `itemIds`，既有字段含义不变
验收：A8


## Requirement: dashboard-layout-visual

后台整体采用 Dashboard Layout 视觉体系：深色侧栏、浅灰内容画布、白底卡片与单一 Indigo 强调色。功能与信息层级不变，只改视觉与布局。

设计令牌：侧栏 `#111827`、画布 `#f9fafb`、卡片 `#ffffff`、描边 `#f3f4f6`、强调 `#6366f1`、正向 `#10b981`、负向 `#ef4444`、文字 `#111827` 与 `#6b7280`/`#9ca3af`。卡片圆角 12px、按钮与输入 8px；间距基准 4px，区块间距 24px，卡内边距 20px；内容区上限 1600px。

### Scenario: 外壳与配色
- **WHEN** 管理员打开后台任意页面
- **THEN** 侧栏为 `#111827` 深色、内容区为 `#f9fafb` 浅灰、卡片为白底 12px 圆角并带 1px 描边；卡片与按钮的强调色为 `#6366f1`，页面不出现第二个强调色系
- 验收：A16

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
- 验收：A17

### Scenario: 响应式收敛
- **WHEN** 在 1024px 以下宽度查看后台
- **THEN** KPI 网格降为 2 列、图表与并排区域改为单列
- 验收：A18

### Scenario: 窄屏导航
- **WHEN** 在 768px 以下窄屏查看后台
- **THEN** 侧栏收起为可展开的顶部导航，页面不产生横向溢出，表格可横向滚动

### Scenario: 保留既有功能
- **WHEN** 完成视觉改造后使用后台
- **THEN** 既有的登录、频道、日报、运行、连接器、用户、审计等页面与操作入口全部保留，信息不因换肤而丢失或隐藏


## Requirement: connector-instance-catalog

连接器实例由代码注册表声明，必须覆盖 RSS、Hacker News、GitHub 三类，且提供足够多的真实可用来源供预设频道使用。后台仍只能启用或禁用。

### Scenario: 实例数量与类型
- **WHEN** 管理员打开连接器模块
- **THEN** 列表中的连接器覆盖 hn、rss、github 三类，实例总数不少于 8 个，每个都标明类型与定义地址
- 验收：A19

### Scenario: 重启后实例稳定
- **WHEN** 服务重启并重新同步代码清单
- **THEN** 已声明的实例沿用原有 id，不产生重复记录，频道对它们的引用保持不变

### Scenario: 来源可采集
- **WHEN** 频道启用上述任一连接器并触发运行
- **THEN** 该连接器的地址可被实际抓取并产出素材；不可用的来源不得写入代码清单

## Requirement: add-forms-as-modals 添加表单使用模态框

添加类操作使用模态框承载表单，页面上只保留触发按钮，避免常驻表单挤占列表空间。

### Scenario: 默认收起
- **WHEN** 管理员打开频道、Provider、用户或技能页面
- **THEN** 页面只显示数据列表与「添加/新建/上传」按钮，表单默认不可见
- 验收：A9

### Scenario: 打开与关闭
- **WHEN** 点击「添加/新建/上传」按钮
- **THEN** 弹出带遮罩的居中模态框，焦点进入第一个输入框；可通过右上角关闭按钮、点击遮罩或按 Esc 关闭，关闭后焦点回到触发按钮
- 验收：A20

### Scenario: 提交失败保留内容
- **WHEN** 在模态框内提交且服务端返回错误
- **THEN** 模态框保持打开并显示错误信息，已选内容不丢失

### Scenario: 窄屏适配
- **WHEN** 在窄屏打开模态框
- **THEN** 面板接近全宽、内容可滚动，页面与面板均不产生横向溢出


## Requirement: page-layout-fill

后台每个页面的布局必须跟随其内容：没有真实右侧内容时使用单列并铺满内容区，存在副栏内容时才使用双列。不得因残留栅格留下大面积空白。

### Scenario: 内容铺满
- **WHEN** 在 1440px 宽度打开概览、频道、日报、运行、连接器、模型、用户、预设、待确认、审计、设置任一页面
- **THEN** 页面主要内容（最宽卡片或表格）占内容区宽度的 90% 以上，右侧不出现整列空白
- 验收：A21

### Scenario: 双列只在有内容时使用
- **WHEN** 页面确实存在副栏内容（如概览的快捷入口与状态分布、频道页的可用连接器）
- **THEN** 使用双列并明确左右职责；否则使用单列，不保留空列

### Scenario: 表格页铺满
- **WHEN** 打开以表格为主体的页面（用户、预设、审计、运行、连接器）
- **THEN** 表格容器占满内容宽度，长文本列自适应分配空间

## Requirement: density-and-text-fit

排版密度与文本适配必须统一，避免标识性文本折行与行距不一致。

### Scenario: 标识文本单行
- **WHEN** 表格或列表中展示用户名、频道名、连接器名等标识
- **THEN** 该文本单行显示，超长以省略号截断，不折成多行
- 验收：A22

### Scenario: 行距与留白统一
- **WHEN** 浏览键值列表、表格与卡片
- **THEN** KV 行高不超过 36px，卡片内边距统一为 20px，卡片间距统一为 16px，表单项间距统一为 16px


## Requirement: channel-list-actions

频道列表的每一行必须提供编辑与删除操作，删除使用软删除以保留历史。

### Scenario: 列表操作入口
- **WHEN** 管理员打开频道列表
- **THEN** 每行都有「编辑」与「删除」两个操作；编辑进入该频道详情页
- 验收：A23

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
- 验收：A24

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
- **THEN** 侧栏只有两个分组：数据（频道、日报、运行记录、用户）与配置（模型、连接器、设置）；总览作为首页入口不在分组内
- 验收：A25

## Requirement: presets-as-channel-kind

预设是频道的类型之一，不再作为独立页面存在。

### Scenario: 频道类型筛选
- **WHEN** 管理员打开频道页
- **THEN** 可按类型筛选（全部 / 用户频道 / 用户跟踪 / 预设），每行显示其类型
- 验收：A26

### Scenario: 从预设实例化
- **WHEN** 在类型为预设的频道上执行「创建副本」
- **THEN** 复制其提示词、口吻、时间表与连接器，生成一个类型为用户频道的新频道，原预设不变

### Scenario: 预设页已移除
- **WHEN** 访问旧的 /admin/presets
- **THEN** 不再渲染独立预设管理页（重定向到频道页或返回 404），导航中也没有预设入口

## Requirement: unified-channel-editor

频道的新建与编辑使用同一个弹窗表单，字段完整一致。

### Scenario: 字段一致
- **WHEN** 分别打开新建频道与编辑某个频道
- **THEN** 两者是同一个表单，包含名称、类型、归属用户、提示词、口吻、连接器、采集时间七个字段
- 验收：A27

### Scenario: 连接器下拉多选
- **WHEN** 选择连接器
- **THEN** 使用下拉多选控件而非一排独立复选框，已选项以标签形式展示，可移除

### Scenario: 采集时间选择器
- **WHEN** 设置采集时间
- **THEN** 按周一至周日分组，每天可用时间选择器添加多个 HH:MM 条目并可逐条删除；不再使用逗号分隔的文本框

### Scenario: 全部编辑都在弹窗
- **WHEN** 打开频道、模型 Provider、用户页面
- **THEN** 页面不出现常驻表单，新建与编辑动作全部在弹窗内完成

### Scenario: 频道页无连接器副栏
- **WHEN** 打开频道页
- **THEN** 右侧不存在「可用连接器」卡片，连接器选择只在编辑弹窗内出现
- 验收：A28


## Requirement: password-only-auth

系统不使用长期 Bearer Token。手机端 API 与后台统一以用户名 + 密码作为唯一凭证，手机端登录后换取有时效的会话凭证。

### Scenario: 手机端登录
- **WHEN** 手机端向 `POST /api/v1/login` 提交正确的用户名与密码
- **THEN** 返回会话凭证与明确的过期时间，以及用户 id 与名称
- 验收：A29

### Scenario: 错误凭据不泄露账号是否存在
- **WHEN** 提交不存在的用户名，或存在但密码错误
- **THEN** 两种情况都返回相同的 401 响应，不提示「用户不存在」或「密码错误」的差异

### Scenario: 登录限流
- **WHEN** 同一用户名在短时间内连续登录失败达到上限
- **THEN** 后续尝试被拒绝一段时间，即使密码正确也不签发凭证

### Scenario: API 使用会话凭证
- **WHEN** 携带有效会话凭证访问任意 `/api/v1/*`
- **THEN** 正常返回；凭证缺失、无效或过期时返回 401
- 验收：A30

### Scenario: 注销
- **WHEN** 调用 `POST /api/v1/logout` 并携带当前凭证
- **THEN** 该凭证立即失效，后续使用返回 401

### Scenario: 不存在长期 Token
- **WHEN** 管理员在后台创建用户，或运行 bootstrap-admin
- **THEN** 系统不生成、不显示任何长期 Token；用户页不再出现 Token 字段
- 验收：A31

### Scenario: 作用域隔离
- **WHEN** 用后台会话 Cookie 访问 `/api/v1/*`，或用手机端凭证访问后台页面
- **THEN** 两者都被拒绝（401 / 重定向登录），互不通用


## Requirement: mobile-api-completeness

手机端 API 必须与管理员页看到的数据一致，不得返回指向已删除频道的内容，也不得让客户端依赖 N 次 fan-out。

### Scenario: cursor 不泄漏已删数据
- **WHEN** 某频道被软删除后客户端轮询 `/cursor`
- **THEN** 该频道的日报与频道变更都不出现
- 验收：A32

### Scenario: 预设不调度但可作模板
- **WHEN** 用户打开新建频道
- **THEN** 可列出所有预设模板作为起点并实例化为自己的频道；预设本身不产生任何日报，也不能被 PATCH 或触发运行
- 验收：A33

### Scenario: 日报与运行端点对已删频道 404
- **WHEN** 用已删除频道的日报或运行 id 调用 detail/items/ask/regenerate/retry/resume 或作为 follows 来源
- **THEN** 一律 404，且不产生新运行或新频道
- 验收：A34

### Scenario: 全量日报一次取回
- **WHEN** 客户端请求 `GET /api/v1/briefs?cursor=&limit=`
- **THEN** 跨频道按发布时间倒序返回，同一毫秒内以 id 兜底排序，深分页不重复不遗漏，每条含频道名与类型
- 验收：A35

### Scenario: 负游标不返回数据
- **WHEN** cursor 为负数
- **THEN** 从第 0 条开始返回，且 `nextCursor` 永不为负
- 验收：A36

### Scenario: Ask 返回引用素材
- **WHEN** 客户端发起 Ask
- **THEN** 响应含 `citedItemIds`，指向本期实际素材，客户端可渲染引用卡
- 验收：A37

### Scenario: 连接器可枚举且无凭证
- **WHEN** 客户端请求 `GET /api/v1/connectors`
- **THEN** 返回 id、name、kind，不含 config 或任何凭证；创建频道时传入不存在的连接器返回 400 `invalid_connector`
- 验收：A38

### Scenario: 字段风格统一
- **WHEN** 客户端解析 `/cursor` 与 `/ask` 历史
- **THEN** 字段为 camelCase、布尔而非 0/1，与主体端点一致
- 验收：A39


## Requirement: request-hardening

请求体错误、限流与重复触发必须给客户端明确可执行的信号。

### Scenario: 非法 JSON
- **WHEN** 客户端向任意 JSON 端点发送无法解析的请求体
- **THEN** 返回 `400 invalid_input`，不返回 500，且不产生任何副作用
- 验收：A40

### Scenario: 限流可预期
- **WHEN** 登录被限流
- **THEN** 返回 `429 too_many_attempts`，`Retry-After` 头与响应体 `retryAfterSeconds` 均为窗口剩余秒数
- 验收：A41

### Scenario: 频道不重复触发
- **WHEN** 某频道已有排队/采集/写作中的运行时再次触发
- **THEN** 返回 `409 busy`，运行总数不变
- 验收：A42


## Requirement: atomic-run-enqueue

同一频道的运行入队必须是原子操作，并发触发只能有一个成功。

### Scenario: 并发触发同一个频道
- **WHEN** 同一频道在短时间内被并发触发多次
- **THEN** 只有 1 个运行入队，其余返回 busy；运行总数等于成功次数而非触发次数
- 验收：A43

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
- 验收：A44

### Scenario: 时区影响触发时刻
- **WHEN** 频道时间表配置为 `08:00` 且时区为 `Asia/Tokyo`
- **THEN** 在北京时间 07:00 即到点，而不是 08:00

### Scenario: 非法时区被拒绝
- **WHEN** 提交无法被 `Intl.DateTimeFormat` 解析的时区名
- **THEN** 保存被拒绝并提示，调度继续使用上一个有效值（或默认 `Asia/Shanghai`），不会停摆

### Scenario: 界面显示当前值
- **WHEN** 打开设置页或频道编辑器
- **THEN** 显示的是当前配置的时区，不是硬编码文本


## Requirement: channel-crud-on-mobile

手机端必须能独立创建频道并管理其连接器，不依赖预设，也不需要用 UUID 展示连接器。

### Scenario: 频道带连接器名称
- **WHEN** 客户端读取任意 channel DTO
- **THEN** 含 `connectors: [{ id, name, kind }]`，与连接器枚举端点同结构；已从代码移除的项带 `removed: true` 且仍有 name
- 验收：A45

### Scenario: 增删频道连接器
- **WHEN** 客户端 `PATCH /channels/:id` 传新的 `connectorIds` 数组
- **THEN** 整体替换生效；数组为空表示不启用任何连接器；含不可用 id 时返回 `400 invalid_connector` 且不修改
- 验收：A46

### Scenario: 无预设也能建频道
- **WHEN** 客户端 `POST /api/v1/channels` 提交名称、提示词与连接器
- **THEN** 创建成功并返回完整 DTO，`kind` 为 `channel`；缺必填项或连接器非法时 400；用户不能自建 `preset`
- 验收：A47

### Scenario: 时间表结构
- **WHEN** 客户端提交 `schedule`
- **THEN** 结构为 `{ day: ["HH:MM", ...] }`，每天可含多个时刻，非法值被拒绝

## Requirement: mobile-channel-delete-and-settings

手机端必须能删除自己的频道，并能读取时区等只读配置。

### Scenario: 删除自己的频道
- **WHEN** 客户端 `DELETE /api/v1/channels/:id`
- **THEN** 频道被软删除，返回 `200 { id, deleted: true }`；随后列表、详情、日报、运行、cursor 都不再出现该频道
- 验收：A48

### Scenario: 不能删别人的或运行中的
- **WHEN** 删除不属于自己的频道、已删除的频道、或存在未结束运行的频道
- **THEN** 分别返回 404、404、409，且不产生任何变更

### Scenario: 历史数据保留
- **WHEN** 频道被手机端删除后
- **THEN** 其日报、运行、素材记录仍在库中（软删除），可被审计，不会级联清空

### Scenario: 读取时区
- **WHEN** 客户端 `GET /api/v1/settings`
- **THEN** 返回 `{ timeZone }`，为当前生效时区；配置缺失或非法时返回 `Asia/Shanghai`
- 验收：A49

### Scenario: 设置只读且最小
- **WHEN** 客户端调用 `GET /api/v1/settings`
- **THEN** 只返回客户端需要的只读项，不暴露并发上限等管理端参数，也不提供写接口
## Requirement: production-chain-acceptance

必须在现有生产服务上触发真实 Run，验证真实 Connector、真实模型、Brief 与 Item 关系、原文留存、手机 API 和管理员页的一致可见性；验收记录不得包含凭证。

### Scenario: 一期真实发布
- **WHEN** 使用生产配置触发验收 Channel 的 Run
- **THEN** Run 为 published，Brief 可通过 Bearer API 读取，其 sections 的 itemIds 均可读取 Item 原文，管理员页可见同一 Channel/Run

## Requirement: agent-skills 技能

管理员可以给 agent 挂载技能。技能按 Agent Skills 规范定义：一份 `SKILL.md`，
由 YAML frontmatter 与 Markdown 正文组成。

frontmatter 必须有 `name` 与 `description`：前者是技能标识（小写字母、数字与连字符，
不超过 64 字符），后者说明「什么时候该用这个技能」，模型据此判断相关性。
只允许 `name`、`description`、`license`、`allowed-tools`、`metadata`、`compatibility` 六个字段。

**渐进式加载**：默认只把每个启用技能的 `name` 与 `description` 交给模型；
当模型决定使用某个技能时，才把该技能的正文注入上下文。
技能可以被指定生效到主 agent、采集 agent 或写作 agent，可以多选；未被指定的 agent 看不到它。
停用的技能不出现在任何 agent 的上下文里。

本项目只支持提示词型技能：不执行技能内的 shell 或脚本，正文中的命令块按普通文本对待。

**技能只能通过上传 zip 包创建**。包内顶层是技能目录，目录下至少含 `SKILL.md`，
可带 `references/`、`assets/`、`scripts/` 等附属文件；一个包可以含多个技能。
页面不提供在线编辑 `SKILL.md` 的入口，技能内容以只读方式查看。

### Scenario: 上传 zip 创建技能
- **WHEN** 管理员在上传入口选择或拖入一个按官方格式打包的 zip 并点导入
- **THEN** 包内技能目录通过校验后入库，出现在技能列表中
- 验收：A1

### Scenario: 不支持手写编辑
- **WHEN** 管理员打开技能页面
- **THEN** 页面没有 `SKILL.md` 全文输入框，也没有进入编辑态的入口
- 验收：A1

### Scenario: 只读查看技能内容
- **WHEN** 管理员点开一个已有技能
- **THEN** 能看到它的名称、说明、正文与附属文件清单，但不能在页面里修改
- 验收：A7

### Scenario: 校验拒绝
- **WHEN** 包内技能的 frontmatter 缺少 `name` 或 `description`，或 `name` 不合规范
- **THEN** 该技能不被导入，并说明是哪个目录、什么原因；同一包内合格的技能照常导入
- 验收：A5

### Scenario: 按 agent 生效
- **WHEN** 一个技能只被指定给写作 agent
- **THEN** 只有写作 agent 的上下文出现它，主 agent 与采集 agent 看不到
- 验收：A6

### Scenario: 渐进式加载
- **WHEN** agent 开始一次运行
- **THEN** 上下文默认只含启用技能的 name 与 description；技能正文在模型选择使用该技能后才注入
- 验收：A7

### Scenario: 停用与删除
- **WHEN** 管理员停用或删除一个技能
- **THEN** 停用后它不再出现在任何 agent 的上下文；删除需二次确认，技能与附属文件一并移除
- 验收：A6

### Scenario: 不执行脚本
- **WHEN** 技能正文或 `scripts/` 目录包含可执行内容
- **THEN** 系统只存储不执行，正文里的命令块按普通文本注入
- 验收：A4

## Requirement: skills-upload-ui 技能页上传界面

技能页以列表为主体，上传是一个紧凑入口，不占用常驻的大块版面。

上传入口是一个可点击、可拖拽的区域：虚线边框、图标、一行主文案（点击选择或拖入 zip）
与一行说明。选中文件后在同一区域内显示文件名与大小，并提供重新选择与导入两个动作；
未选文件时导入不可用。拖入文件只是选中，不自动提交。

按项目既有约定，上传表单放在弹窗里，列表页只保留一个触发按钮；包结构与安全限制这类说明
收进可展开的次要信息，不常驻占屏。

### Scenario: 上传区替代原生文件控件
- **WHEN** 管理员打开上传入口
- **THEN** 看到的是带虚线边框的可点击、可拖拽区域，而不是浏览器原生的文件选择控件
- 验收：A3

### Scenario: 选中文件后的反馈
- **WHEN** 选中或拖入一个 zip
- **THEN** 同一区域内显示文件名与大小，可重新选择；未选文件时导入按钮不可用
- 验收：A4

### Scenario: 拖拽即选中
- **WHEN** 把 zip 拖到上传区并放下
- **THEN** 文件被选中但不自动提交，仍需点导入
- 验收：A5

### Scenario: 上传以弹窗承载
- **WHEN** 管理员打开技能页
- **THEN** 页面主体是技能列表，上传表单收在弹窗内，只留一个触发按钮
- 验收：A9

### Scenario: 说明按需展开
- **WHEN** 管理员需要了解包结构或安全限制
- **THEN** 这些说明位于可展开区域，默认不展开占屏
- 验收：A8

### Scenario: 空状态不留大片空白
- **WHEN** 还没有任何技能
- **THEN** 页面给出简洁的空状态与一个上传入口，不出现占满半屏的空表单
- 验收：A2

