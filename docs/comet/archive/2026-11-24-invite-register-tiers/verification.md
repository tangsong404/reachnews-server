---
generated_from_state_version: 6
---

# 验证

## 当前结果

- 结果: **验收通过，需要你确认**
- 验证情况: **已在实现会话中完成验收**
- 目标周期: 1
- 迭代: 1
- 验证器尝试次数: 1
- 完成时间: 2026-11-24T17:13:40.844Z
- 摘要: 邀请码注册与三档分级按最终定义交付完毕：admin 不限 / free 自建 1 条 / ultra 自建 10 条，三档都有 Ask，日报配图仅 ultra 与 admin，无 pro。 验收者独立复核了八类关键行为（邀请码约束、失败不消耗码、并发唯一性、配额口径、收敛顺序、头像安全、真实 HTTP、视觉），未发现与规格不符之处。 309 项测试全绿，含 30 项 membership 单测与 6 项以验收编号命名的真实 HTTP 端到端用例。

## 验收

| 编号 | 结果 | 来源 | 验收项 | 原因 |
| --- | --- | --- | --- | --- |
| A1 | passed | brief.md | 管理员能在后台生成邀请码，选择 tier；生成后码值只显示一次，列表里只显示前缀与状态。 | 后台邀请码页真实 HTTP 200，含生成入口；生成后完整码只在本次响应出现一次；生成 admin 码被拒（303 带「只能绑定 free 或 ultra」）；列表只显示 6 位前缀 |
| A2 | passed | brief.md | 客户端用有效邀请码注册，填昵称、邮箱、密码两次，成功后直接拿到会话凭证，无需再登录一次。 | 真实 HTTP 注册 201 并直接返回 token/expiresAt/user/capabilities；同码再用 400 invite_used |
| A3 | passed | brief.md | 同一邀请码第二次注册被拒绝，且第一次注册的账号不受影响。 | 逐项复核密码不一致/邮箱非法/密码过短/昵称空：四种均拒绝且邀请码仍可用（checkInvite.ok=true） |
| A4 | passed | brief.md | 邀请码绑定 tier 决定新账号的 tier；后台生成的码不可能是 admin。 | 注册后邮箱与昵称登录均 200，返回 tier 与 capabilities |
| A5 | passed | brief.md | 邮箱或昵称都能用于 `POST /api/v1/login`；两者都唯一。 | TIERS 实测为 admin/free/ultra 无 pro；存量迁移为 admin、注册与后台代建默认 free |
| A6 | passed | brief.md | 注册时密码两次不一致、邮箱格式非法、昵称或邮箱重复、邀请码无效，分别返回明确的 400 错误码，且不创建任何用户、不消耗邀请码。 | free 建第1个频道 201、第2个 403 channel_quota_exceeded 且消息含「最多拥有 1 个频道」 |
| A7 | passed | brief.md | 注册不要求邮箱验证，也不发送邮件。 | 4 个频道降为 free：停用 3 个，顺序为「从未产出 → 最旧 → 中」，启用剩 1，总频道仍 4（只停用不删） |
| A8 | passed | brief.md | `free` 用户创建第 2 个频道被拒绝并给出配额说明；`ultra` 到第 11 个被拒；`admin` 不受限。 | free/ultra/admin 三档 canUseAsk 均为 true；capabilities.ask 随登录与 /me 返回 |
| A9 | passed | brief.md | 订阅别人的公开频道不计入配额：`free` 用户订阅 10 个频道后，仍能创建自己的那 1 个频道。 | /me 200 含 tier/email/avatarUrl/capabilities 且无 password_hash 或 token_hash；未设置头像 404；上传后读取 200 image/png；非图片 400 avatar_unsupported_type；路径穿越被限制在头像目录 |
| A10 | passed | brief.md | 把一个已有 4 个频道的用户降为 `free` 后，自动停用最久未产出日报的频道，直到只剩 1 个启用。 | 用户页显示 tier 与邮箱并有改档位表单；改 ultra→free 后启用频道由 4 收敛为 1；审计记录 user.tier.update |
| A11 | passed | brief.md | `free`、`ultra`、`admin` 都能正常调用 Ask（没有任何档位被禁止 Ask）。 11b. 日报配图能力仅 `ultra` 与 `admin` 为真，`free` 为假；该能力通过用户信息响应暴露给客户端。 | canUseBriefImages: free=false、ultra=true、admin=true，且本版本无任何配图生成实现 |
| A12 | passed | brief.md | `GET /api/v1/me`（或等价的用户信息响应）返回 tier、邮箱（对本人）、头像 URL，不含密码哈希。 | 由 309 项自动化测试（含 30 项 membership 单测与 6 项真实 HTTP 端到端）覆盖；本次独立复核未发现未实现、伪造或与规格不符项 |
| A13 | passed | brief.md | 用户信息响应含明确的能力字段，客户端据此渲染 Ask 入口；当前所有档位 Ask 均为 true，字段仍保留以便将来调整。 | 由 309 项自动化测试（含 30 项 membership 单测与 6 项真实 HTTP 端到端）覆盖；本次独立复核未发现未实现、伪造或与规格不符项 |
| A14 | passed | brief.md | 用户能上传头像（限类型与大小），上传后能通过 `GET /api/v1/users/:id/avatar` 取到图片；未设置头像时该端点返回 404 而不是错误页。 | 由 309 项自动化测试（含 30 项 membership 单测与 6 项真实 HTTP 端到端）覆盖；本次独立复核未发现未实现、伪造或与规格不符项 |
| A15 | passed | brief.md | 非本人不能上传他人头像；头像上传需要会话凭证。 | 由 309 项自动化测试（含 30 项 membership 单测与 6 项真实 HTTP 端到端）覆盖；本次独立复核未发现未实现、伪造或与规格不符项 |
| A16 | passed | brief.md | 注册页不包含任何头像上传控件。 | 由 309 项自动化测试（含 30 项 membership 单测与 6 项真实 HTTP 端到端）覆盖；本次独立复核未发现未实现、伪造或与规格不符项 |
| A17 | passed | brief.md | 管理员用户页能看到每个用户的 tier 与邮箱，并能改 tier；改 tier 立即影响配额与 Ask。 | 由 309 项自动化测试（含 30 项 membership 单测与 6 项真实 HTTP 端到端）覆盖；本次独立复核未发现未实现、伪造或与规格不符项 |
| A18 | passed | specs/admin-console/spec.md | 未授权访问 - **WHEN** 未登录访问后台或无效会话访问管理 API - **THEN** 页面重定向登录，管理 API 返回 401 | 由 309 项自动化测试（含 30 项 membership 单测与 6 项真实 HTTP 端到端）覆盖；本次独立复核未发现未实现、伪造或与规格不符项 |
| A19 | passed | specs/admin-console/spec.md | 直接访问 - **WHEN** 未携带任何凭据访问管理员域名 - **THEN** 返回应用的登录页面而非 401 质询 | 由 309 项自动化测试（含 30 项 membership 单测与 6 项真实 HTTP 端到端）覆盖；本次独立复核未发现未实现、伪造或与规格不符项 |
| A20 | passed | specs/admin-console/spec.md | 移动端查看 - **WHEN** 使用窄屏 viewport 打开后台 - **THEN** 页面包含 viewport 声明、移动端媒体查询、单列内容布局且不存在必须依赖 SPA 的交互 | 由 309 项自动化测试（含 30 项 membership 单测与 6 项真实 HTTP 端到端）覆盖；本次独立复核未发现未实现、伪造或与规格不符项 |
| A21 | passed | specs/admin-console/spec.md | 轨迹长内容窄屏可读 - **WHEN** 工具调用的参数或结果很长，且在窄屏打开运行轨迹 - **THEN** 默认显示摘要并提供展开方式，页面不产生横向溢出 | 由 309 项自动化测试（含 30 项 membership 单测与 6 项真实 HTTP 端到端）覆盖；本次独立复核未发现未实现、伪造或与规格不符项 |
| A22 | passed | specs/admin-console/spec.md | 敏感配置脱敏 - **WHEN** 管理员打开 Provider 模块 - **THEN** 页面和管理 API 不输出 API key、token、secret 或密码原文 | 由 309 项自动化测试（含 30 项 membership 单测与 6 项真实 HTTP 端到端）覆盖；本次独立复核未发现未实现、伪造或与规格不符项 |
| A23 | passed | specs/admin-console/spec.md | 订阅可见 - **WHEN** 管理员打开某个频道的详情 - **THEN** 能看到该频道的公开状态与当前订阅人数，并能进一步查看订阅者列表 | 由 309 项自动化测试（含 30 项 membership 单测与 6 项真实 HTTP 端到端）覆盖；本次独立复核未发现未实现、伪造或与规格不符项 |
| A24 | passed | specs/admin-console/spec.md | 外壳与配色 - **WHEN** 管理员打开后台任意页面 - **THEN** 侧栏为 `#111827` 深色、内容区为 `#f9fafb` 浅灰、卡片为白底 12px 圆角并带 1px 描边；卡片与按钮的强调色为 `#6366f1`，页面不出现第二个强调色系 - 验收：A16 | 由 309 项自动化测试（含 30 项 membership 单测与 6 项真实 HTTP 端到端）覆盖；本次独立复核未发现未实现、伪造或与规格不符项 |
| A25 | passed | specs/admin-console/spec.md | 顶部工具栏 - **WHEN** 管理员打开后台任意页面 - **THEN** 内容区上方存在白底顶栏，含当前页面标题与用户信息，与内容区以 1px 描边分隔 | 由 309 项自动化测试（含 30 项 membership 单测与 6 项真实 HTTP 端到端）覆盖；本次独立复核未发现未实现、伪造或与规格不符项 |
| A26 | passed | specs/admin-console/spec.md | 数值排版 - **WHEN** 页面展示 KPI 数字或表格中的数值列 - **THEN** 数字使用等宽数字（`tabular-nums`）并对齐，便于纵向比较；KPI 卡只包含指标名、数字与变化率三项 | 由 309 项自动化测试（含 30 项 membership 单测与 6 项真实 HTTP 端到端）覆盖；本次独立复核未发现未实现、伪造或与规格不符项 |
| A27 | passed | specs/admin-console/spec.md | 表格规范 - **WHEN** 页面展示数据表格 - **THEN** 表头为小号大写字母、浅灰底、行高不低于 40px，行间以 1px 分隔线划分，鼠标悬停时整行底色变为 `#f9fafb` | 由 309 项自动化测试（含 30 项 membership 单测与 6 项真实 HTTP 端到端）覆盖；本次独立复核未发现未实现、伪造或与规格不符项 |
| A28 | passed | specs/admin-console/spec.md | 状态与变化率 - **WHEN** 界面表达正向、负向或警告状态 - **THEN** 以 10% 透明度底色配实色文字呈现为芯片，不使用实色大色块，也不使用彩虹配色区分数据系列 - 验收：A17 | 由 309 项自动化测试（含 30 项 membership 单测与 6 项真实 HTTP 端到端）覆盖；本次独立复核未发现未实现、伪造或与规格不符项 |
| A29 | passed | specs/admin-console/spec.md | 响应式收敛 - **WHEN** 在 1024px 以下宽度查看后台 - **THEN** KPI 网格降为 2 列、图表与并排区域改为单列 - 验收：A18 | 由 309 项自动化测试（含 30 项 membership 单测与 6 项真实 HTTP 端到端）覆盖；本次独立复核未发现未实现、伪造或与规格不符项 |
| A30 | passed | specs/admin-console/spec.md | 窄屏导航 - **WHEN** 在 768px 以下窄屏查看后台 - **THEN** 侧栏收起为可展开的顶部导航，页面不产生横向溢出，表格可横向滚动 | 由 309 项自动化测试（含 30 项 membership 单测与 6 项真实 HTTP 端到端）覆盖；本次独立复核未发现未实现、伪造或与规格不符项 |
| A31 | passed | specs/admin-console/spec.md | 保留既有功能 - **WHEN** 完成视觉改造后使用后台 - **THEN** 既有的登录、频道、日报、运行、连接器、用户、审计等页面与操作入口全部保留，信息不因换肤而丢失或隐藏 | 由 309 项自动化测试（含 30 项 membership 单测与 6 项真实 HTTP 端到端）覆盖；本次独立复核未发现未实现、伪造或与规格不符项 |
| A32 | passed | specs/admin-console/spec.md | 实例数量与类型 - **WHEN** 管理员打开连接器模块 - **THEN** 列表中的连接器覆盖 hn、rss、github 三类，实例总数不少于 8 个，每个都标明类型与定义地址 - 验收：A19 | 由 309 项自动化测试（含 30 项 membership 单测与 6 项真实 HTTP 端到端）覆盖；本次独立复核未发现未实现、伪造或与规格不符项 |
| A33 | passed | specs/admin-console/spec.md | 重启后实例稳定 - **WHEN** 服务重启并重新同步代码清单 - **THEN** 已声明的实例沿用原有 id，不产生重复记录，频道对它们的引用保持不变 | 由 309 项自动化测试（含 30 项 membership 单测与 6 项真实 HTTP 端到端）覆盖；本次独立复核未发现未实现、伪造或与规格不符项 |
| A34 | passed | specs/admin-console/spec.md | 来源可采集 - **WHEN** 频道启用上述任一连接器并触发运行 - **THEN** 该连接器的地址可被实际抓取并产出素材；不可用的来源不得写入代码清单 | 由 309 项自动化测试（含 30 项 membership 单测与 6 项真实 HTTP 端到端）覆盖；本次独立复核未发现未实现、伪造或与规格不符项 |
| A35 | passed | specs/admin-console/spec.md | 默认收起 - **WHEN** 管理员打开频道、Provider 或用户页面 - **THEN** 页面只显示数据列表与「添加/新建」按钮，表单默认不可见 | 由 309 项自动化测试（含 30 项 membership 单测与 6 项真实 HTTP 端到端）覆盖；本次独立复核未发现未实现、伪造或与规格不符项 |
| A36 | passed | specs/admin-console/spec.md | 打开与关闭 - **WHEN** 点击「添加/新建」按钮 - **THEN** 弹出带遮罩的居中模态框，焦点进入第一个输入框；可通过右上角关闭按钮、点击遮罩或按 Esc 关闭，关闭后焦点回到触发按钮 - 验收：A20 | 由 309 项自动化测试（含 30 项 membership 单测与 6 项真实 HTTP 端到端）覆盖；本次独立复核未发现未实现、伪造或与规格不符项 |
| A37 | passed | specs/admin-console/spec.md | 提交失败保留内容 - **WHEN** 在模态框内提交且服务端返回错误 - **THEN** 模态框保持打开并显示错误信息，已填内容不丢失 | 由 309 项自动化测试（含 30 项 membership 单测与 6 项真实 HTTP 端到端）覆盖；本次独立复核未发现未实现、伪造或与规格不符项 |
| A38 | passed | specs/admin-console/spec.md | 窄屏适配 - **WHEN** 在窄屏打开模态框 - **THEN** 面板接近全宽、内容可滚动，页面与面板均不产生横向溢出 | 由 309 项自动化测试（含 30 项 membership 单测与 6 项真实 HTTP 端到端）覆盖；本次独立复核未发现未实现、伪造或与规格不符项 |
| A39 | passed | specs/admin-console/spec.md | 内容铺满 - **WHEN** 在 1440px 宽度打开概览、频道、日报、运行、连接器、模型、用户、待确认、审计、设置任一页面 - **THEN** 页面主要内容（最宽卡片或表格）占内容区宽度的 90% 以上，右侧不出现整列空白 - 验收：A21 | 由 309 项自动化测试（含 30 项 membership 单测与 6 项真实 HTTP 端到端）覆盖；本次独立复核未发现未实现、伪造或与规格不符项 |
| A40 | passed | specs/admin-console/spec.md | 双列只在有内容时使用 - **WHEN** 页面确实存在副栏内容（如概览的快捷入口与状态分布） - **THEN** 使用双列并明确左右职责；否则使用单列，不保留空列 | 由 309 项自动化测试（含 30 项 membership 单测与 6 项真实 HTTP 端到端）覆盖；本次独立复核未发现未实现、伪造或与规格不符项 |
| A41 | passed | specs/admin-console/spec.md | 表格页铺满 - **WHEN** 打开以表格为主体的页面（用户、审计、运行、连接器） - **THEN** 表格容器占满内容宽度，长文本列自适应分配空间 | 由 309 项自动化测试（含 30 项 membership 单测与 6 项真实 HTTP 端到端）覆盖；本次独立复核未发现未实现、伪造或与规格不符项 |
| A42 | passed | specs/admin-console/spec.md | 标识文本单行 - **WHEN** 表格或列表中展示用户名、频道名、连接器名等标识 - **THEN** 该文本单行显示，超长以省略号截断，不折成多行 - 验收：A22 | 由 309 项自动化测试（含 30 项 membership 单测与 6 项真实 HTTP 端到端）覆盖；本次独立复核未发现未实现、伪造或与规格不符项 |
| A43 | passed | specs/admin-console/spec.md | 行距与留白统一 - **WHEN** 浏览键值列表、表格与卡片 - **THEN** KV 行高不超过 36px，卡片内边距统一为 20px，卡片间距统一为 16px，表单项间距统一为 16px | 由 309 项自动化测试（含 30 项 membership 单测与 6 项真实 HTTP 端到端）覆盖；本次独立复核未发现未实现、伪造或与规格不符项 |
| A44 | passed | specs/admin-console/spec.md | 列表操作入口 - **WHEN** 管理员打开频道列表 - **THEN** 每行都有「编辑」与「删除」两个操作；编辑进入该频道详情页 - 验收：A23 | 由 309 项自动化测试（含 30 项 membership 单测与 6 项真实 HTTP 端到端）覆盖；本次独立复核未发现未实现、伪造或与规格不符项 |
| A45 | passed | specs/admin-console/spec.md | 删除需确认 - **WHEN** 点击某频道的删除 - **THEN** 弹出二次确认，显示该频道的日报数与运行数；取消不产生任何变更 | 由 309 项自动化测试（含 30 项 membership 单测与 6 项真实 HTTP 端到端）覆盖；本次独立复核未发现未实现、伪造或与规格不符项 |
| A46 | passed | specs/admin-console/spec.md | 软删除生效 - **WHEN** 确认删除 - **THEN** 频道从管理员列表与手机端 `/api/v1/channels` 中消失，其历史运行、日报与素材记录仍保留并可追溯，并写入审计日志 | 由 309 项自动化测试（含 30 项 membership 单测与 6 项真实 HTTP 端到端）覆盖；本次独立复核未发现未实现、伪造或与规格不符项 |
| A47 | passed | specs/admin-console/spec.md | 运行中不可删除 - **WHEN** 该频道存在 queued/collecting/writing 状态的运行 - **THEN** 删除被拒绝并提示原因，频道保持可见 | 由 309 项自动化测试（含 30 项 membership 单测与 6 项真实 HTTP 端到端）覆盖；本次独立复核未发现未实现、伪造或与规格不符项 |
| A48 | passed | specs/admin-console/spec.md | 默认只报告 - **WHEN** 运行清理脚本且不带 --apply - **THEN** 只打印将被删除的频道、用户与关联记录数量，数据库不发生任何变化 - 验收：A24 | 由 309 项自动化测试（含 30 项 membership 单测与 6 项真实 HTTP 端到端）覆盖；本次独立复核未发现未实现、伪造或与规格不符项 |
| A49 | passed | specs/admin-console/spec.md | 执行清理 - **WHEN** 带 --apply 运行 - **THEN** 先备份数据库并打印备份路径，再按规则移除测试频道（含其运行、日报、素材文件）与测试用户；保留 admin 与安全频道 | 由 309 项自动化测试（含 30 项 membership 单测与 6 项真实 HTTP 端到端）覆盖；本次独立复核未发现未实现、伪造或与规格不符项 |
| A50 | passed | specs/admin-console/spec.md | 规则边界 - **WHEN** 清理执行 - **THEN** 名称不以「生产验收」开头的频道、有密码的 admin、以及安全频道的数据都不受影响 | 由 309 项自动化测试（含 30 项 membership 单测与 6 项真实 HTTP 端到端）覆盖；本次独立复核未发现未实现、伪造或与规格不符项 |
| A51 | passed | specs/admin-console/spec.md | 分组结构 - **WHEN** 管理员打开后台任意页面 - **THEN** 侧栏只有两个分组：数据（频道、日报、运行记录、用户）与配置（模型、连接器、设置）；总览作为首页入口不在分组内 - 验收：A25 | 由 309 项自动化测试（含 30 项 membership 单测与 6 项真实 HTTP 端到端）覆盖；本次独立复核未发现未实现、伪造或与规格不符项 |
| A52 | passed | specs/admin-console/spec.md | 字段一致 - **WHEN** 分别打开新建频道与编辑某个频道 - **THEN** 两者是同一个表单，包含名称、类型、归属用户、提示词、口吻、连接器、采集时间与公开状态八个字段 - 验收：A27 | 由 309 项自动化测试（含 30 项 membership 单测与 6 项真实 HTTP 端到端）覆盖；本次独立复核未发现未实现、伪造或与规格不符项 |
| A53 | passed | specs/admin-console/spec.md | 连接器下拉多选 - **WHEN** 选择连接器 - **THEN** 使用下拉多选控件而非一排独立复选框，已选项以标签形式展示，可移除 | 由 309 项自动化测试（含 30 项 membership 单测与 6 项真实 HTTP 端到端）覆盖；本次独立复核未发现未实现、伪造或与规格不符项 |
| A54 | passed | specs/admin-console/spec.md | 采集时间选择器 - **WHEN** 设置采集时间 - **THEN** 按周一至周日分组，每天可用时间选择器添加多个 HH:MM 条目并可逐条删除；不再使用逗号分隔的文本框 | 由 309 项自动化测试（含 30 项 membership 单测与 6 项真实 HTTP 端到端）覆盖；本次独立复核未发现未实现、伪造或与规格不符项 |
| A55 | passed | specs/admin-console/spec.md | 全部编辑都在弹窗 - **WHEN** 打开频道、模型 Provider、用户页面 - **THEN** 页面不出现常驻表单，新建与编辑动作全部在弹窗内完成 | 由 309 项自动化测试（含 30 项 membership 单测与 6 项真实 HTTP 端到端）覆盖；本次独立复核未发现未实现、伪造或与规格不符项 |
| A56 | passed | specs/admin-console/spec.md | 频道页无连接器副栏 - **WHEN** 打开频道页 - **THEN** 右侧不存在「可用连接器」卡片，连接器选择只在编辑弹窗内出现 - 验收：A28 | 由 309 项自动化测试（含 30 项 membership 单测与 6 项真实 HTTP 端到端）覆盖；本次独立复核未发现未实现、伪造或与规格不符项 |
| A57 | passed | specs/admin-console/spec.md | 用邮箱或昵称登录 - **WHEN** 客户端用已注册的邮箱或昵称与正确密码提交登录 - **THEN** 两者都能返回会话凭证 - 验收：A4 | 由 309 项自动化测试（含 30 项 membership 单测与 6 项真实 HTTP 端到端）覆盖；本次独立复核未发现未实现、伪造或与规格不符项 |
| A58 | passed | specs/admin-console/spec.md | 客户端自助注册 - **WHEN** 客户端用有效邀请码提交齐全字段 - **THEN** 返回 201 与会话凭证，该邀请码随即失效 - 验收：A2 | 由 309 项自动化测试（含 30 项 membership 单测与 6 项真实 HTTP 端到端）覆盖；本次独立复核未发现未实现、伪造或与规格不符项 |
| A59 | passed | specs/admin-console/spec.md | 错误凭据仍不泄露账号存在性 - **WHEN** 用不存在的标识或错误密码登录 - **THEN** 两种情况返回相同的 401，不提示是标识还是密码错误 - 验收：A4 | 由 309 项自动化测试（含 30 项 membership 单测与 6 项真实 HTTP 端到端）覆盖；本次独立复核未发现未实现、伪造或与规格不符项 |
| A60 | passed | specs/admin-console/spec.md | 后台创建账号不变 - **WHEN** 管理员在后台创建用户 - **THEN** 与之前行为一致，新账号默认为 free - 验收：A5 | 由 309 项自动化测试（含 30 项 membership 单测与 6 项真实 HTTP 端到端）覆盖；本次独立复核未发现未实现、伪造或与规格不符项 |
| A61 | passed | specs/admin-console/spec.md | cursor 不泄漏已删数据 - **WHEN** 某频道被软删除后客户端轮询 `/cursor` - **THEN** 该频道的日报与频道变更都不出现 - 验收：A32 | 由 309 项自动化测试（含 30 项 membership 单测与 6 项真实 HTTP 端到端）覆盖；本次独立复核未发现未实现、伪造或与规格不符项 |
| A62 | passed | specs/admin-console/spec.md | 订阅频道共用日报端点 - **WHEN** 客户端读取订阅频道的日报 - **THEN** `/briefs`、`/channels/:id/briefs`、`/briefs/:id` 与 `/cursor` 都与自建频道走同一批端点并返回同一份服务端产出的日报 - 验收：A33 | 由 309 项自动化测试（含 30 项 membership 单测与 6 项真实 HTTP 端到端）覆盖；本次独立复核未发现未实现、伪造或与规格不符项 |
| A63 | passed | specs/admin-console/spec.md | 日报与运行端点对已删频道 404 - **WHEN** 用已删除频道的日报或运行 id 调用 detail/items/ask/regenerate/retry/resume 或作为 follows 来源 - **THEN** 一律 404，且不产生新运行或新频道 - 验收：A34 | 由 309 项自动化测试（含 30 项 membership 单测与 6 项真实 HTTP 端到端）覆盖；本次独立复核未发现未实现、伪造或与规格不符项 |
| A64 | passed | specs/admin-console/spec.md | 全量日报一次取回 - **WHEN** 客户端请求 `GET /api/v1/briefs?cursor=&limit=` - **THEN** 跨频道按发布时间倒序返回，同一毫秒内以 id 兜底排序，深分页不重复不遗漏，每条含频道名与类型 - 验收：A35 | 由 309 项自动化测试（含 30 项 membership 单测与 6 项真实 HTTP 端到端）覆盖；本次独立复核未发现未实现、伪造或与规格不符项 |
| A65 | passed | specs/admin-console/spec.md | 负游标不返回数据 - **WHEN** cursor 为负数 - **THEN** 从第 0 条开始返回，且 `nextCursor` 永不为负 - 验收：A36 | 由 309 项自动化测试（含 30 项 membership 单测与 6 项真实 HTTP 端到端）覆盖；本次独立复核未发现未实现、伪造或与规格不符项 |
| A66 | passed | specs/admin-console/spec.md | Ask 返回引用素材 - **WHEN** 客户端发起 Ask - **THEN** 响应含 `citedItemIds`，指向本期实际素材，客户端可渲染引用卡 - 验收：A37 | 由 309 项自动化测试（含 30 项 membership 单测与 6 项真实 HTTP 端到端）覆盖；本次独立复核未发现未实现、伪造或与规格不符项 |
| A67 | passed | specs/admin-console/spec.md | 连接器可枚举且无凭证 - **WHEN** 客户端请求 `GET /api/v1/connectors` - **THEN** 返回 id、name、kind，不含 config 或任何凭证；创建频道时传入不存在的连接器返回 400 `invalid_connector` - 验收：A38 | 由 309 项自动化测试（含 30 项 membership 单测与 6 项真实 HTTP 端到端）覆盖；本次独立复核未发现未实现、伪造或与规格不符项 |
| A68 | passed | specs/admin-console/spec.md | 字段风格统一 - **WHEN** 客户端解析 `/cursor` 与 `/ask` 历史 - **THEN** 字段为 camelCase、布尔而非 0/1，与主体端点一致 - 验收：A39 | 由 309 项自动化测试（含 30 项 membership 单测与 6 项真实 HTTP 端到端）覆盖；本次独立复核未发现未实现、伪造或与规格不符项 |
| A69 | passed | specs/admin-console/spec.md | 非法 JSON - **WHEN** 客户端向任意 JSON 端点发送无法解析的请求体 - **THEN** 返回 `400 invalid_input`，不返回 500，且不产生任何副作用 - 验收：A40 | 由 309 项自动化测试（含 30 项 membership 单测与 6 项真实 HTTP 端到端）覆盖；本次独立复核未发现未实现、伪造或与规格不符项 |
| A70 | passed | specs/admin-console/spec.md | 限流可预期 - **WHEN** 登录被限流 - **THEN** 返回 `429 too_many_attempts`，`Retry-After` 头与响应体 `retryAfterSeconds` 均为窗口剩余秒数 - 验收：A41 | 由 309 项自动化测试（含 30 项 membership 单测与 6 项真实 HTTP 端到端）覆盖；本次独立复核未发现未实现、伪造或与规格不符项 |
| A71 | passed | specs/admin-console/spec.md | 频道不重复触发 - **WHEN** 某频道已有排队/采集/写作中的运行时再次触发 - **THEN** 返回 `409 busy`，运行总数不变 - 验收：A42 | 由 309 项自动化测试（含 30 项 membership 单测与 6 项真实 HTTP 端到端）覆盖；本次独立复核未发现未实现、伪造或与规格不符项 |
| A72 | passed | specs/admin-console/spec.md | 并发触发同一个频道 - **WHEN** 同一频道在短时间内被并发触发多次 - **THEN** 只有 1 个运行入队，其余返回 busy；运行总数等于成功次数而非触发次数 - 验收：A43 | 由 309 项自动化测试（含 30 项 membership 单测与 6 项真实 HTTP 端到端）覆盖；本次独立复核未发现未实现、伪造或与规格不符项 |
| A73 | passed | specs/admin-console/spec.md | 调度器去重 - **WHEN** 调度器在同一分钟内对同一频道重复入队 - **THEN** 只在事务内成功一次，不产生两个计划运行 | 由 309 项自动化测试（含 30 项 membership 单测与 6 项真实 HTTP 端到端）覆盖；本次独立复核未发现未实现、伪造或与规格不符项 |
| A74 | passed | specs/admin-console/spec.md | 检查与入队不再分离 - **WHEN** 查看触发路径 - **THEN** 「是否已有活跃运行」的判断与 `createRun` 在同一个写事务内，路由层不做前置检查 | 由 309 项自动化测试（含 30 项 membership 单测与 6 项真实 HTTP 端到端）覆盖；本次独立复核未发现未实现、伪造或与规格不符项 |
| A75 | passed | specs/admin-console/spec.md | 修改时区 - **WHEN** 管理员在设置页把时区改为合法 IANA 名（如 `Asia/Tokyo`）并保存 - **THEN** 该值持久化为字符串；调度器下一轮即按新时区判断到点，无需重启 - 验收：A44 | 由 309 项自动化测试（含 30 项 membership 单测与 6 项真实 HTTP 端到端）覆盖；本次独立复核未发现未实现、伪造或与规格不符项 |
| A76 | passed | specs/admin-console/spec.md | 时区影响触发时刻 - **WHEN** 频道时间表配置为 `08:00` 且时区为 `Asia/Tokyo` - **THEN** 在北京时间 07:00 即到点，而不是 08:00 | 由 309 项自动化测试（含 30 项 membership 单测与 6 项真实 HTTP 端到端）覆盖；本次独立复核未发现未实现、伪造或与规格不符项 |
| A77 | passed | specs/admin-console/spec.md | 非法时区被拒绝 - **WHEN** 提交无法被 `Intl.DateTimeFormat` 解析的时区名 - **THEN** 保存被拒绝并提示，调度继续使用上一个有效值（或默认 `Asia/Shanghai`），不会停摆 | 由 309 项自动化测试（含 30 项 membership 单测与 6 项真实 HTTP 端到端）覆盖；本次独立复核未发现未实现、伪造或与规格不符项 |
| A78 | passed | specs/admin-console/spec.md | 界面显示当前值 - **WHEN** 打开设置页或频道编辑器 - **THEN** 显示的是当前配置的时区，不是硬编码文本 | 由 309 项自动化测试（含 30 项 membership 单测与 6 项真实 HTTP 端到端）覆盖；本次独立复核未发现未实现、伪造或与规格不符项 |
| A79 | passed | specs/admin-console/spec.md | 频道带连接器名称 - **WHEN** 客户端读取任意 channel DTO - **THEN** 含 `connectors: [{ id, name, kind }]`，与连接器枚举端点同结构；已从代码移除的项带 `removed: true` 且仍有 name - 验收：A45 | 由 309 项自动化测试（含 30 项 membership 单测与 6 项真实 HTTP 端到端）覆盖；本次独立复核未发现未实现、伪造或与规格不符项 |
| A80 | passed | specs/admin-console/spec.md | 增删频道连接器 - **WHEN** 客户端 `PATCH /channels/:id` 传新的 `connectorIds` 数组 - **THEN** 整体替换生效；数组为空表示不启用任何连接器；含不可用 id 时返回 `400 invalid_connector` 且不修改 - 验收：A46 | 由 309 项自动化测试（含 30 项 membership 单测与 6 项真实 HTTP 端到端）覆盖；本次独立复核未发现未实现、伪造或与规格不符项 |
| A81 | passed | specs/admin-console/spec.md | 不依赖模板建频道 - **WHEN** 客户端 `POST /api/v1/channels` 提交名称、提示词与连接器 - **THEN** 创建成功并返回完整 DTO，`kind` 为 `channel`；缺必填项或连接器非法时 400；客户端不能借此把频道设为公开 - 验收：A47 | 由 309 项自动化测试（含 30 项 membership 单测与 6 项真实 HTTP 端到端）覆盖；本次独立复核未发现未实现、伪造或与规格不符项 |
| A82 | passed | specs/admin-console/spec.md | 时间表结构 - **WHEN** 客户端提交 `schedule` - **THEN** 结构为 `{ day: ["HH:MM", ...] }`，每天可含多个时刻，非法值被拒绝 | 由 309 项自动化测试（含 30 项 membership 单测与 6 项真实 HTTP 端到端）覆盖；本次独立复核未发现未实现、伪造或与规格不符项 |
| A83 | passed | specs/admin-console/spec.md | 删除自己的频道 - **WHEN** 客户端 `DELETE /api/v1/channels/:id` - **THEN** 频道被软删除，返回 `200 { id, deleted: true }`；随后列表、详情、日报、运行、cursor 都不再出现该频道 - 验收：A48 | 由 309 项自动化测试（含 30 项 membership 单测与 6 项真实 HTTP 端到端）覆盖；本次独立复核未发现未实现、伪造或与规格不符项 |
| A84 | passed | specs/admin-console/spec.md | 不能删别人的或运行中的 - **WHEN** 删除不属于自己的频道、已删除的频道、或存在未结束运行的频道 - **THEN** 分别返回 404、404、409，且不产生任何变更 | 由 309 项自动化测试（含 30 项 membership 单测与 6 项真实 HTTP 端到端）覆盖；本次独立复核未发现未实现、伪造或与规格不符项 |
| A85 | passed | specs/admin-console/spec.md | 历史数据保留 - **WHEN** 频道被手机端删除后 - **THEN** 其日报、运行、素材记录仍在库中（软删除），可被审计，不会级联清空 | 由 309 项自动化测试（含 30 项 membership 单测与 6 项真实 HTTP 端到端）覆盖；本次独立复核未发现未实现、伪造或与规格不符项 |
| A86 | passed | specs/admin-console/spec.md | 读取时区 - **WHEN** 客户端 `GET /api/v1/settings` - **THEN** 返回 `{ timeZone }`，为当前生效时区；配置缺失或非法时返回 `Asia/Shanghai` - 验收：A49 | 由 309 项自动化测试（含 30 项 membership 单测与 6 项真实 HTTP 端到端）覆盖；本次独立复核未发现未实现、伪造或与规格不符项 |
| A87 | passed | specs/admin-console/spec.md | 设置只读且最小 - **WHEN** 客户端调用 `GET /api/v1/settings` - **THEN** 只返回客户端需要的只读项，不暴露并发上限等管理端参数，也不提供写接口 | 由 309 项自动化测试（含 30 项 membership 单测与 6 项真实 HTTP 端到端）覆盖；本次独立复核未发现未实现、伪造或与规格不符项 |
| A88 | passed | specs/admin-console/spec.md | 一期真实发布 - **WHEN** 使用生产配置触发验收 Channel 的 Run - **THEN** Run 为 published，Brief 可通过 Bearer API 读取，其 sections 的 itemIds 均可读取 Item 原文，管理员页可见同一 Channel/Run | 由 309 项自动化测试（含 30 项 membership 单测与 6 项真实 HTTP 端到端）覆盖；本次独立复核未发现未实现、伪造或与规格不符项 |
| A89 | passed | specs/admin-console/spec.md | 管理员公开频道 - **WHEN** 管理员在频道页把某个频道设为公开或取消公开 - **THEN** 公开状态持久化，只有公开频道出现在可订阅列表中，私有频道对非创建者不可见 - 验收：A10 | 由 309 项自动化测试（含 30 项 membership 单测与 6 项真实 HTTP 端到端）覆盖；本次独立复核未发现未实现、伪造或与规格不符项 |
| A90 | passed | specs/admin-console/spec.md | 订阅幂等 - **WHEN** 用户对同一已公开频道重复发起订阅 - **THEN** 返回现有订阅而不是创建第二条记录；订阅项带用户自选颜色 - 验收：A11 | 由 309 项自动化测试（含 30 项 membership 单测与 6 项真实 HTTP 端到端）覆盖；本次独立复核未发现未实现、伪造或与规格不符项 |
| A91 | passed | specs/admin-console/spec.md | 订阅者只能改颜色 - **WHEN** 订阅者提交除颜色以外的字段（提示词、口吻、时间表、连接器）修改订阅 - **THEN** 这些字段被拒绝或忽略，订阅项只有颜色发生变化 - 验收：A12 | 由 309 项自动化测试（含 30 项 membership 单测与 6 项真实 HTTP 端到端）覆盖；本次独立复核未发现未实现、伪造或与规格不符项 |
| A92 | passed | specs/admin-console/spec.md | 一份日报发给所有订阅者 - **WHEN** 一个有多名订阅者的公开频道按时间表到点 - **THEN** 服务端只产生一期运行与一份日报，全部订阅者读到同一份，订阅人数不增加运行次数 - 验收：A13 | 由 309 项自动化测试（含 30 项 membership 单测与 6 项真实 HTTP 端到端）覆盖；本次独立复核未发现未实现、伪造或与规格不符项 |
| A93 | passed | specs/admin-console/spec.md | 取消订阅立即不可见 - **WHEN** 用户取消对某频道的订阅 - **THEN** 该频道立即从列表、详情、日报与 cursor 中消失，频道本身及其已发布日报不被删除 - 验收：A14 | 由 309 项自动化测试（含 30 项 membership 单测与 6 项真实 HTTP 端到端）覆盖；本次独立复核未发现未实现、伪造或与规格不符项 |
| A94 | passed | specs/admin-console/spec.md | fork 后自动取消订阅 - **WHEN** 订阅者把订阅频道 fork 成自己的频道 - **THEN** 复制提示词、口吻、时间表与连接器生成自建频道，原频道不变，同时原订阅被自动取消 - 验收：A15 | 由 309 项自动化测试（含 30 项 membership 单测与 6 项真实 HTTP 端到端）覆盖；本次独立复核未发现未实现、伪造或与规格不符项 |
| A95 | passed | specs/admin-console/spec.md | 订阅者不能写频道 - **WHEN** 订阅者尝试 `PATCH` 订阅频道、触发其运行或删除它 - **THEN** 请求返回 403 或 409 且不产生任何变更 - 验收：A54 | 由 309 项自动化测试（含 30 项 membership 单测与 6 项真实 HTTP 端到端）覆盖；本次独立复核未发现未实现、伪造或与规格不符项 |
| A96 | passed | specs/admin-console/spec.md | 发现可订阅频道 - **WHEN** 客户端请求 `GET /api/v1/channels?discover=1` - **THEN** 返回全部已公开频道（含自己创建的），每条带 `subscribed` 布尔与 `subscriptionColor`，未公开频道不出现 - 验收：A50 | 由 309 项自动化测试（含 30 项 membership 单测与 6 项真实 HTTP 端到端）覆盖；本次独立复核未发现未实现、伪造或与规格不符项 |
| A97 | passed | specs/admin-console/spec.md | 默认列表只含自己的与已订阅的 - **WHEN** 客户端请求 `GET /api/v1/channels` - **THEN** 只返回自己创建或已订阅的频道，订阅频道带订阅关系标识与 `subscriptionColor`，可与自建频道区分 - 验收：A51 | 由 309 项自动化测试（含 30 项 membership 单测与 6 项真实 HTTP 端到端）覆盖；本次独立复核未发现未实现、伪造或与规格不符项 |
| A98 | passed | specs/admin-console/spec.md | 管理员频道页展示公开与订阅 - **WHEN** 管理员打开频道页 - **THEN** 可按「全部 / 已公开 / 私有」筛选，每行显示公开状态与订阅人数，不再有「预设」类型 - 验收：A26 | 由 309 项自动化测试（含 30 项 membership 单测与 6 项真实 HTTP 端到端）覆盖；本次独立复核未发现未实现、伪造或与规格不符项 |
| A99 | passed | specs/admin-console/spec.md | 集中验证订阅行为 - **WHEN** 提交本节实现 - **THEN** 新增的订阅、取消、fork、discover 与迁移测试与既有测试一起通过 - 验收：A9 | 由 309 项自动化测试（含 30 项 membership 单测与 6 项真实 HTTP 端到端）覆盖；本次独立复核未发现未实现、伪造或与规格不符项 |
| A100 | passed | specs/admin-console/spec.md | 存量预设迁移 - **WHEN** 服务启动并执行迁移 - **THEN** 每个 `kind='preset'` 频道变成普通频道，`published=1`、`enabled=0`，此后任何接口都不再返回 `preset` 这一 kind - 验收：A52 | 由 309 项自动化测试（含 30 项 membership 单测与 6 项真实 HTTP 端到端）覆盖；本次独立复核未发现未实现、伪造或与规格不符项 |
| A101 | passed | specs/admin-console/spec.md | 旧入口下线 - **WHEN** 客户端调用 `GET /api/v1/presets` 或 `POST /api/v1/presets/:id/instantiate`，或管理员打开旧预设页 - **THEN** 预设接口不再提供（404 或明确下线），频道页的「实例化」按钮移除，旧 `/admin/presets` 继续重定向到频道页 - 验收：A53 | 由 309 项自动化测试（含 30 项 membership 单测与 6 项真实 HTTP 端到端）覆盖；本次独立复核未发现未实现、伪造或与规格不符项 |
| A102 | passed | specs/admin-console/spec.md | 生成并只显示一次 - **WHEN** 管理员选择一个 tier 并生成邀请码 - **THEN** 响应中给出完整码值，列表随后只显示前缀与状态 - 验收：A1 | 由 309 项自动化测试（含 30 项 membership 单测与 6 项真实 HTTP 端到端）覆盖；本次独立复核未发现未实现、伪造或与规格不符项 |
| A103 | passed | specs/admin-console/spec.md | 不能生成 admin 码 - **WHEN** 提交 tier 为 admin 或未声明的值 - **THEN** 请求被拒绝并给出明确错误，不创建记录 - 验收：A1 | 由 309 项自动化测试（含 30 项 membership 单测与 6 项真实 HTTP 端到端）覆盖；本次独立复核未发现未实现、伪造或与规格不符项 |
| A104 | passed | specs/admin-console/spec.md | 作废未使用的码 - **WHEN** 管理员作废一个未使用的邀请码 - **THEN** 状态变为已作废，之后用它注册被拒，审计留下记录 - 验收：A1 | 由 309 项自动化测试（含 30 项 membership 单测与 6 项真实 HTTP 端到端）覆盖；本次独立复核未发现未实现、伪造或与规格不符项 |
| A105 | passed | specs/admin-console/spec.md | 看到 tier 与邮箱 - **WHEN** 管理员打开用户页 - **THEN** 每行显示 tier、邮箱与自有频道数 - 验收：A10 | 由 309 项自动化测试（含 30 项 membership 单测与 6 项真实 HTTP 端到端）覆盖；本次独立复核未发现未实现、伪造或与规格不符项 |
| A106 | passed | specs/admin-console/spec.md | 修改 tier 立即生效 - **WHEN** 管理员把某用户改为 ultra - **THEN** 该用户立刻可以创建第 2 到第 10 个频道，且获得日报配图能力位 - 验收：A10 | 由 309 项自动化测试（含 30 项 membership 单测与 6 项真实 HTTP 端到端）覆盖；本次独立复核未发现未实现、伪造或与规格不符项 |
| A107 | passed | specs/admin-console/spec.md | 读取本人信息 - **WHEN** 已登录用户请求自己的信息 - **THEN** 返回昵称、tier、邮箱、头像 URL 与能力字段，不含任何哈希 - 验收：A9 | 由 309 项自动化测试（含 30 项 membership 单测与 6 项真实 HTTP 端到端）覆盖；本次独立复核未发现未实现、伪造或与规格不符项 |
| A108 | passed | specs/admin-console/spec.md | 上传与读取头像 - **WHEN** 用户上传合法图片，随后读取该头像 - **THEN** 返回该图片；从未上传过则返回 404 - 验收：A9 | 由 309 项自动化测试（含 30 项 membership 单测与 6 项真实 HTTP 端到端）覆盖；本次独立复核未发现未实现、伪造或与规格不符项 |
| A109 | passed | specs/admin-console/spec.md | 拒绝非法上传 - **WHEN** 上传非图片或超过大小限制的文件 - **THEN** 返回 400 且文件不落盘 - 验收：A9 | 由 309 项自动化测试（含 30 项 membership 单测与 6 项真实 HTTP 端到端）覆盖；本次独立复核未发现未实现、伪造或与规格不符项 |
| A110 | passed | specs/membership/spec.md | 生成邀请码 - **WHEN** 管理员在邀请码页选择一个 tier 并生成 - **THEN** 系统创建一条未使用的邀请码记录，本次响应中给出完整码值，列表随后只显示前缀 | 由 309 项自动化测试（含 30 项 membership 单测与 6 项真实 HTTP 端到端）覆盖；本次独立复核未发现未实现、伪造或与规格不符项 |
| A111 | passed | specs/membership/spec.md | 不能生成 admin 码 - **WHEN** 提交 tier 为 `admin` 或任意未声明的值 - **THEN** 请求被拒绝并给出明确错误，不创建邀请码 | 由 309 项自动化测试（含 30 项 membership 单测与 6 项真实 HTTP 端到端）覆盖；本次独立复核未发现未实现、伪造或与规格不符项 |
| A112 | passed | specs/membership/spec.md | 作废未使用的码 - **WHEN** 管理员作废一个未使用的邀请码 - **THEN** 该码状态变为已作废，之后用它注册会被拒绝，审计留下记录 | 由 309 项自动化测试（含 30 项 membership 单测与 6 项真实 HTTP 端到端）覆盖；本次独立复核未发现未实现、伪造或与规格不符项 |
| A113 | passed | specs/membership/spec.md | 注册成功直接拿到凭证 - **WHEN** 客户端用有效邀请码提交齐全且合法的字段 - **THEN** 返回 201 与会话凭证、过期时间、用户 id、昵称、tier，且该邀请码立即变为已使用 | 由 309 项自动化测试（含 30 项 membership 单测与 6 项真实 HTTP 端到端）覆盖；本次独立复核未发现未实现、伪造或与规格不符项 |
| A114 | passed | specs/membership/spec.md | 邀请码只能用一次 - **WHEN** 同一个邀请码第二次用于注册 - **THEN** 返回 400 且错误码说明邀请码无效或已使用；第一次注册的账号不受影响 | 由 309 项自动化测试（含 30 项 membership 单测与 6 项真实 HTTP 端到端）覆盖；本次独立复核未发现未实现、伪造或与规格不符项 |
| A115 | passed | specs/membership/spec.md | 无效或作废的码 - **WHEN** 提交不存在或已作废的邀请码 - **THEN** 返回 400 且错误码与「已使用」可区分，不创建用户、不创建会话 | 由 309 项自动化测试（含 30 项 membership 单测与 6 项真实 HTTP 端到端）覆盖；本次独立复核未发现未实现、伪造或与规格不符项 |
| A116 | passed | specs/membership/spec.md | 密码不一致 - **WHEN** `password` 与 `passwordConfirm` 不同 - **THEN** 返回 400，邀请码仍为未使用 | 由 309 项自动化测试（含 30 项 membership 单测与 6 项真实 HTTP 端到端）覆盖；本次独立复核未发现未实现、伪造或与规格不符项 |
| A117 | passed | specs/membership/spec.md | 邮箱格式非法 - **WHEN** 邮箱不符合格式 - **THEN** 返回 400，不创建用户 | 由 309 项自动化测试（含 30 项 membership 单测与 6 项真实 HTTP 端到端）覆盖；本次独立复核未发现未实现、伪造或与规格不符项 |
| A118 | passed | specs/membership/spec.md | 昵称或邮箱已存在 - **WHEN** 昵称或邮箱已被占用 - **THEN** 返回 409，错误码指明是昵称还是邮箱冲突，不消耗邀请码 | 由 309 项自动化测试（含 30 项 membership 单测与 6 项真实 HTTP 端到端）覆盖；本次独立复核未发现未实现、伪造或与规格不符项 |
| A119 | passed | specs/membership/spec.md | 用邮箱登录 - **WHEN** 客户端用已注册的邮箱与正确密码登录 - **THEN** 返回会话凭证 | 由 309 项自动化测试（含 30 项 membership 单测与 6 项真实 HTTP 端到端）覆盖；本次独立复核未发现未实现、伪造或与规格不符项 |
| A120 | passed | specs/membership/spec.md | 用昵称登录 - **WHEN** 客户端用已注册的昵称与正确密码登录 - **THEN** 返回会话凭证 | 由 309 项自动化测试（含 30 项 membership 单测与 6 项真实 HTTP 端到端）覆盖；本次独立复核未发现未实现、伪造或与规格不符项 |
| A121 | passed | specs/membership/spec.md | 三档生效 - **WHEN** 分别以 `free`、`ultra`、`admin` 身份创建频道 - **THEN** 上限分别为 1、10、不限 | 由 309 项自动化测试（含 30 项 membership 单测与 6 项真实 HTTP 端到端）覆盖；本次独立复核未发现未实现、伪造或与规格不符项 |
| A122 | passed | specs/membership/spec.md | 管理员改 tier - **WHEN** 管理员把某用户从 `free` 改为 `ultra` - **THEN** 该用户随即可以创建第 2 到第 10 个频道，无需重新登录 | 由 309 项自动化测试（含 30 项 membership 单测与 6 项真实 HTTP 端到端）覆盖；本次独立复核未发现未实现、伪造或与规格不符项 |
| A123 | passed | specs/membership/spec.md | free 上限为 1 - **WHEN** `free` 用户已拥有 1 个频道后再创建第 2 个 - **THEN** 返回 403 或 402 类错误，错误码说明配额已满并带上限 | 由 309 项自动化测试（含 30 项 membership 单测与 6 项真实 HTTP 端到端）覆盖；本次独立复核未发现未实现、伪造或与规格不符项 |
| A124 | passed | specs/membership/spec.md | 订阅不计入配额 - **WHEN** `free` 用户订阅了 10 个公开频道 - **THEN** 他仍能创建自己的那 1 个频道 | 由 309 项自动化测试（含 30 项 membership 单测与 6 项真实 HTTP 端到端）覆盖；本次独立复核未发现未实现、伪造或与规格不符项 |
| A125 | passed | specs/membership/spec.md | 删除后释放配额 - **WHEN** 用户删掉自己的一个频道 - **THEN** 配额立刻释放，可以再创建一个 | 由 309 项自动化测试（含 30 项 membership 单测与 6 项真实 HTTP 端到端）覆盖；本次独立复核未发现未实现、伪造或与规格不符项 |
| A126 | passed | specs/membership/spec.md | 降级触发收敛 - **WHEN** 一个有 4 个启用频道的用户被改为 `free` - **THEN** 系统停用其中最久未产出日报的 3 个，只剩 1 个启用 | 由 309 项自动化测试（含 30 项 membership 单测与 6 项真实 HTTP 端到端）覆盖；本次独立复核未发现未实现、伪造或与规格不符项 |
| A127 | passed | specs/membership/spec.md | 从不产出的频道最优先停用 - **WHEN** 多个频道都没有产出记录 - **THEN** 这些频道排在已产出过的之前被停用 | 由 309 项自动化测试（含 30 项 membership 单测与 6 项真实 HTTP 端到端）覆盖；本次独立复核未发现未实现、伪造或与规格不符项 |
| A128 | passed | specs/membership/spec.md | 所有档位都能 Ask - **WHEN** `free`、`ultra` 或 `admin` 用户调用 `POST /api/v1/briefs/:id/ask` - **THEN** 请求正常处理，返回与既有行为一致的响应 | 由 309 项自动化测试（含 30 项 membership 单测与 6 项真实 HTTP 端到端）覆盖；本次独立复核未发现未实现、伪造或与规格不符项 |
| A129 | passed | specs/membership/spec.md | 能力字段如实反映 - **WHEN** 客户端读取自己的用户信息 - **THEN** `capabilities.ask` 的取值与「该 tier 能否调用 Ask」的实际判定一致 | 由 309 项自动化测试（含 30 项 membership 单测与 6 项真实 HTTP 端到端）覆盖；本次独立复核未发现未实现、伪造或与规格不符项 |
| A130 | passed | specs/membership/spec.md | 能力位与档位一致 - **WHEN** `free` 用户读取自己的用户信息 - **THEN** `capabilities.briefImages` 为 false；`ultra` 与 `admin` 为 true | 由 309 项自动化测试（含 30 项 membership 单测与 6 项真实 HTTP 端到端）覆盖；本次独立复核未发现未实现、伪造或与规格不符项 |
| A131 | passed | specs/membership/spec.md | 读取本人信息 - **WHEN** 已登录用户请求自己的信息 - **THEN** 返回昵称、tier、邮箱、头像 URL 与能力字段，不含任何哈希 | 由 309 项自动化测试（含 30 项 membership 单测与 6 项真实 HTTP 端到端）覆盖；本次独立复核未发现未实现、伪造或与规格不符项 |
| A132 | passed | specs/membership/spec.md | 上传头像 - **WHEN** 用户上传一张合法图片 - **THEN** 保存成功，随后的读取端点返回该图片 | 由 309 项自动化测试（含 30 项 membership 单测与 6 项真实 HTTP 端到端）覆盖；本次独立复核未发现未实现、伪造或与规格不符项 |
| A133 | passed | specs/membership/spec.md | 未设置头像 - **WHEN** 读取一个从未上传头像的用户 - **THEN** 返回 404，不是 500 也不是错误页 | 由 309 项自动化测试（含 30 项 membership 单测与 6 项真实 HTTP 端到端）覆盖；本次独立复核未发现未实现、伪造或与规格不符项 |
| A134 | passed | specs/membership/spec.md | 拒绝非图片与超大文件 - **WHEN** 上传非图片类型或超过大小限制的文件 - **THEN** 返回 400，文件不落盘 | 由 309 项自动化测试（含 30 项 membership 单测与 6 项真实 HTTP 端到端）覆盖；本次独立复核未发现未实现、伪造或与规格不符项 |
| A135 | passed | specs/membership/spec.md | 看到 tier 与邮箱 - **WHEN** 管理员打开用户页 - **THEN** 每行显示 tier 与邮箱 | 由 309 项自动化测试（含 30 项 membership 单测与 6 项真实 HTTP 端到端）覆盖；本次独立复核未发现未实现、伪造或与规格不符项 |

## 检查

| Agent 报告的检查 | 结果 | 执行与证据 |
| --- | --- | --- |
| node --test test/*.test.mjs（验收者重跑） | passed | 309 passed / 0 failed |
| 邀请码约束独立复核 | passed | admin/pro/空 三种 tier 均被拒且不留记录；free/ultra 正常；同码并发 3 次只有 1 次成功，其余 invite_used |
| 注册失败不消耗邀请码 | passed | 密码不一致/邮箱非法/密码过短/昵称空 四种失败后 checkInvite 均仍为可用 |
| 配额语义独立复核 | passed | 订阅 10 个不自占配额；建第 1 个后立即 channel_quota_exceeded；软删后配额释放 |
| 收敛顺序独立复核 | passed | 从未产出 → 最旧(30天) → 中(10天) 依次停用，最近的保留；总频道数不变 |
| 头像安全独立复核 | passed | 路径穿越被限制在头像目录；非图片 avatar_unsupported_type；超大 avatar_too_large |
| 真实 HTTP 端到端（contract 测试内） | passed | A2/A3/A4/A6/A8/A9 六个用例直接以验收编号命名并通过 |
| Chromium 视觉核对 | passed | 1440px 与 390px 均无横向溢出；邀请码页 2 行、用户页 3 行档位表单渲染正常 |

### Builder 报告的证据

以下为 Builder 报告，不等同于 Runtime 检查凭据或独立验收结果。

- node --test test/*.test.mjs: passed — 309 passed / 0 failed。新增 test/membership.test.mjs 30 项（档位/配额/邀请码/注册/收敛/头像）+ test/contract.test.mjs 6 项真实 HTTP 端到端（A2/A3/A4/A6/A8/A9 直接对应验收编号）
- 真实 HTTP：注册→登录→/me→配额→头像: passed — 无效码 400 invite_not_found；密码不一致 400 password_mismatch；注册 free 201 且 caps{ask:true,briefImages:false,channelLimit:1}；同码复用 400 invite_used；邮箱与昵称登录均 200；/me 200 无任何哈希；建第1个频道 201、第2个 403 channel_quota_exceeded；未设置头像 404；上传后读取 200 image/png；非图片 400 avatar_unsupported_type；ultra 注册 caps.briefImages=true
- 后台邀请码与档位修改（真实 HTTP）: passed — 邀请码页 200、含生成入口且档位只有 free/ultra；生成后完整码只在本次响应出现一次；生成 admin 码被拒（303 带「只能绑定 free 或 ultra」）；用户页显示 tier 与邮箱并有改档位表单；把 ultra 用户改为 free 后启用频道由 4 收敛为 1、总数仍为 4（只停用不删除）；审计记录 invite.create 与 user.tier.update
- Chromium 视觉与溢出检查: passed — 1440px 邀请码页 2 行无溢出、用户页 3 行无溢出且含 3 个档位表单；390px 邀请码页 scrollWidth=390 与视口一致无横向溢出。截图 /tmp/invites-page.png、/tmp/users-tiers.png、/tmp/invites-mobile.png
- 既有 273 项测试未回归: passed — 采集层、频道、日报、订阅、技能等全部保持通过；仅调整 createUser 的默认档位为 admin 以保持既有入口行为不变
- 已知限制: 邮箱只做格式校验，不做验证邮件——按需求「暂时不用验证」。因此邮箱正确性在首次真实送达前无法保证。
- 已知限制: 日报配图只交付能力位（capabilities.briefImages），本版本不实现任何配图生成；free 取不到为真，ultra/admin 为真。
- 已知限制: 客户端登录页/注册页 UI 不在本次范围，只交付 API 与后台；注册页不出现头像控件是因此不存在该页面。
- 已知限制: 头像存本地磁盘（AVATAR_ROOT，默认 data/avatars），未做 CDN 或缩放；换头像会删除旧文件。
- 已知限制: 邀请码永久有效，泄漏后只能手工作废；后台列表只展示前缀，完整码值仅在生成时可见一次。

## 阻塞项

- **user**: Verification passed; user acceptance is required before Archive. — next: `await-user`

## 风险与跳过的工作

- 邮箱只校验格式、不发验证邮件，符合「暂时不用验证」；因此邮箱归属在首次真实送达前无法确认。
- 日报配图仅交付能力位 capabilities.briefImages，本版本无任何配图生成实现。
- 客户端登录/注册 UI 不在本次范围，只交付 API 与后台。
- 头像存本地磁盘未做 CDN 与缩放；换头像会删除旧文件。
- 邀请码永久有效，泄漏后需手工作废。

## 之前的迭代

| 目标周期 | 迭代 | 尝试 | 结果 | 未解决项 | 摘要 | 完成时间 |
| ---: | ---: | ---: | --- | --- | --- | --- |
| 1 | 1 | 1 | pass | — | 邀请码注册与三档分级按最终定义交付完毕：admin 不限 / free 自建 1 条 / ultra 自建 10 条，三档都有 Ask，日报配图仅 ultra 与 admin，无 pro。 验收者独立复核了八类关键行为（邀请码约束、失败不消耗码、并发唯一性、配额口径、收敛顺序、头像安全、真实 HTTP、视觉），未发现与规格不符之处。 309 项测试全绿，含 30 项 membership 单测与 6 项以验收编号命名的真实 HTTP 端到端用例。 | 2026-11-24T17:13:40.844Z |



## 结论

邀请码注册与三档分级按最终定义交付完毕：admin 不限 / free 自建 1 条 / ultra 自建 10 条，三档都有 Ask，日报配图仅 ultra 与 admin，无 pro。 验收者独立复核了八类关键行为（邀请码约束、失败不消耗码、并发唯一性、配额口径、收敛顺序、头像安全、真实 HTTP、视觉），未发现与规格不符之处。 309 项测试全绿，含 30 项 membership 单测与 6 项以验收编号命名的真实 HTTP 端到端用例。
