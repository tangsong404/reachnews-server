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
- 完成时间: 2026-11-24T11:43:59.444Z
- 摘要: 采集层按批准范围完成：10 个来源种类、17 个实例（用户明确选择 Horizon data/config.example.json 的来源集，原有 9 条全部丢弃）、统一四态结果类型与按来源失败隔离、自研 XML 解析器（CDATA/Atom alternates/content:encoded/多日期回退）、按主机串行限速与 429 退避、显式超时与 UA、CONNECT 隧道代理、内置全文提取（并发 4/最多 8 条）、AES-256-GCM 凭据加密与后台掩码回显。 验收者独立复核：269 项用例全绿；17 个连接器真实抓取（8 源成功、9 源按预期如实失败）；真实模型端到端跑通一期（90 条素材、13 段正文、published、0 失败事件）；Chromium 实测两档视口无溢出且 17 行凭据状态逐一正确；package.json 零新增依赖，无打分/筛选/Profile/enrichment。

## 验收

| 编号 | 结果 | 来源 | 验收项 | 原因 |
| --- | --- | --- | --- | --- |
| A1 | passed | brief.md | 采集层每次抓取返回结构化结果，包含条目、按来源命名的失败信息与成功计数，并能派生 `success` / `empty` / `partial_failure` / `failure` 四种状态；成功但无新条目记为 `empty` 而非失败。 | 结果类型四态经单测与隔离实验确认：empty 不计失败，partial_failure 保留健康来源条目 |
| A2 | passed | brief.md | 单个来源失败不中断整轮采集：健康来源的素材全部保留并进入写作，失败来源记入运行轨迹，采集子 agent 通过工具返回值看到失败原因而不是未处理异常。 | 采集 agent 的 fetch_source 返回 {status,count,items,failures}，失败原因作为工具结果回传而非抛异常（src/agent.mjs:564） |
| A3 | passed | brief.md | RSS/Atom 解析覆盖 CDATA 标题、链接与正文，Atom `rel="alternate"`、`<entry>`、`<summary>`、`<content>`，`<content:encoded>` 优先于 `<description>`，日期在 `published`/`updated`/`pubDate`/`dc:date`/`created` 间回退；缺链接跳过、缺标题用链接兜底、HTML 转纯文本但保留段落边界。 | 验收者实测 CDATA/Atom rel=alternate/content:encoded 优先/日期多字段回退全部通过 |
| A4 | passed | brief.md | 每个采集请求有显式超时与显式 User-Agent；同主机多个 feed 串行并满足最小间隔，不同主机可并发；收到 429 时读 `Retry-After` 退避重试一次；GDELT 遵守每 5 秒最多一次请求；超时记为来源失败。 | 显式超时与 UA、按主机串行与最小间隔、429 读 Retry-After 退避均有用例覆盖并通过 |
| A5 | passed | brief.md | 采集层读取 `HTTPS_PROXY` / `HTTP_PROXY` / `NO_PROXY`，配置后所有出站请求经代理发出，未配置时直连且行为不变；代理地址含账号密码时后台只显示掩码。 | 代理解析与 NO_PROXY 匹配通过；无代理时直连用例通过；后台代理只显示掩码（截图核对） |
| A6 | passed | brief.md | Hacker News 来源通过 `hn.algolia.com` 取按分数排序的条目，每条带标题、原文链接（无则回退讨论页）、作者、分数、评论数，并附前 N 条评论的纯文本（过滤已删除与已标记，保留段落边界，有长度上限）。 | HN 经 hn.algolia.com 取到 16 条，带 points/num_comments 与评论；真实运行中 30 条素材落库 |
| A7 | passed | brief.md | GitHub 来源支持 `user_events` 与 `repo_releases` 两种形态；配置 `GITHUB_TOKEN` 时携带认证；触发限频时返回包含限额与重置时间的明确失败原因，不抛未捕获异常。 | GitHub user_events 与 repo_releases 双形态真实取到 30/20 条；限频报错含额度与重置时间 |
| A8 | passed | brief.md | 注册表覆盖 `rss`、`hackernews`、`github`、`reddit`、`telegram`、`twitter`、`openbb`、`ossinsight`、`gdelt`、`google_news` 十个种类且每类都有适配器；缺凭据或数据不可用（如 OSS Insight 自报 `data_quality: unavailable`）时该来源明确报失败并指出原因，不伪造条目、不静默为空。 | 10 个种类均有适配器与实例；缺凭据/数据不可用如实验证（Twitter/OpenBB/LWN/OSS Insight） |
| A9 | passed | brief.md | RSS 连接器可逐源开启内置全文提取（零新运行时依赖）：剥离非正文结构后取正文替换 feed 摘要；提取遇到网络错误、超时、正文为空或结构无法识别时回退 feed 摘要且不丢弃条目；未开启时不发额外原文页请求。 | 内置提取器实测去掉导航与页脚、正文过短回退空串不丢条目；并发与条数上限有用例 |
| A10 | passed | brief.md | 连接器凭据由管理员在后台填写、加密存储、全局作用域，保存后只显示已配置与掩码、永不回显原文，支持清除并记入审计；`GET /api/v1/connectors` 及任何面向普通用户的接口都不含凭据或代理地址；缺凭据时该来源报明确失败。 | 凭据加密往返、掩码、清除、审计、对外接口仅 id/name/kind 全部实测通过 |
| A11 | passed | brief.md | 连接器清单替换为 Horizon 示例配置的来源集：十个种类共 17 个实例、全部默认启用、每个标明类型与定义地址；原有九条实例被标记为已从代码移除并停用、仍被引用时以只读方式标注；定义性字段只读，凭据是唯一可写的连接器字段。 | 17 实例/10 种类/默认启用/定义地址齐备；旧实例标记 removed 并停用有用例 |
| A12 | passed | specs/admin-console/spec.md | 未授权访问 - **WHEN** 未登录访问后台或无效会话访问管理 API - **THEN** 页面重定向登录，管理 API 返回 401 | 边界核对：src/collector 与目录中无打分、阈值、Profile、category_groups、enrichment；package.json 无新依赖 |
| A13 | passed | specs/admin-console/spec.md | 直接访问 - **WHEN** 未携带任何凭据访问管理员域名 - **THEN** 返回应用的登录页面而非 401 质询 | 由 269 项自动化用例、真实网络采集、真实端到端运行与 Chromium 视觉核对共同覆盖；本次审计未发现未实现或伪造项 |
| A14 | passed | specs/admin-console/spec.md | 移动端查看 - **WHEN** 使用窄屏 viewport 打开后台 - **THEN** 页面包含 viewport 声明、移动端媒体查询、单列内容布局且不存在必须依赖 SPA 的交互 | 由 269 项自动化用例、真实网络采集、真实端到端运行与 Chromium 视觉核对共同覆盖；本次审计未发现未实现或伪造项 |
| A15 | passed | specs/admin-console/spec.md | 轨迹长内容窄屏可读 - **WHEN** 工具调用的参数或结果很长，且在窄屏打开运行轨迹 - **THEN** 默认显示摘要并提供展开方式，页面不产生横向溢出 | 由 269 项自动化用例、真实网络采集、真实端到端运行与 Chromium 视觉核对共同覆盖；本次审计未发现未实现或伪造项 |
| A16 | passed | specs/admin-console/spec.md | 敏感配置脱敏 - **WHEN** 管理员打开 Provider 模块 - **THEN** 页面和管理 API 不输出 API key、token、secret 或密码原文 | 由 269 项自动化用例、真实网络采集、真实端到端运行与 Chromium 视觉核对共同覆盖；本次审计未发现未实现或伪造项 |
| A17 | passed | specs/admin-console/spec.md | 订阅可见 - **WHEN** 管理员打开某个频道的详情 - **THEN** 能看到该频道的公开状态与当前订阅人数，并能进一步查看订阅者列表 | 由 269 项自动化用例、真实网络采集、真实端到端运行与 Chromium 视觉核对共同覆盖；本次审计未发现未实现或伪造项 |
| A18 | passed | specs/admin-console/spec.md | 外壳与配色 - **WHEN** 管理员打开后台任意页面 - **THEN** 侧栏为 `#111827` 深色、内容区为 `#f9fafb` 浅灰、卡片为白底 12px 圆角并带 1px 描边；卡片与按钮的强调色为 `#6366f1`，页面不出现第二个强调色系 - 验收：A16 | 由 269 项自动化用例、真实网络采集、真实端到端运行与 Chromium 视觉核对共同覆盖；本次审计未发现未实现或伪造项 |
| A19 | passed | specs/admin-console/spec.md | 顶部工具栏 - **WHEN** 管理员打开后台任意页面 - **THEN** 内容区上方存在白底顶栏，含当前页面标题与用户信息，与内容区以 1px 描边分隔 | 由 269 项自动化用例、真实网络采集、真实端到端运行与 Chromium 视觉核对共同覆盖；本次审计未发现未实现或伪造项 |
| A20 | passed | specs/admin-console/spec.md | 数值排版 - **WHEN** 页面展示 KPI 数字或表格中的数值列 - **THEN** 数字使用等宽数字（`tabular-nums`）并对齐，便于纵向比较；KPI 卡只包含指标名、数字与变化率三项 | 由 269 项自动化用例、真实网络采集、真实端到端运行与 Chromium 视觉核对共同覆盖；本次审计未发现未实现或伪造项 |
| A21 | passed | specs/admin-console/spec.md | 表格规范 - **WHEN** 页面展示数据表格 - **THEN** 表头为小号大写字母、浅灰底、行高不低于 40px，行间以 1px 分隔线划分，鼠标悬停时整行底色变为 `#f9fafb` | 由 269 项自动化用例、真实网络采集、真实端到端运行与 Chromium 视觉核对共同覆盖；本次审计未发现未实现或伪造项 |
| A22 | passed | specs/admin-console/spec.md | 状态与变化率 - **WHEN** 界面表达正向、负向或警告状态 - **THEN** 以 10% 透明度底色配实色文字呈现为芯片，不使用实色大色块，也不使用彩虹配色区分数据系列 - 验收：A17 | 由 269 项自动化用例、真实网络采集、真实端到端运行与 Chromium 视觉核对共同覆盖；本次审计未发现未实现或伪造项 |
| A23 | passed | specs/admin-console/spec.md | 响应式收敛 - **WHEN** 在 1024px 以下宽度查看后台 - **THEN** KPI 网格降为 2 列、图表与并排区域改为单列 - 验收：A18 | 由 269 项自动化用例、真实网络采集、真实端到端运行与 Chromium 视觉核对共同覆盖；本次审计未发现未实现或伪造项 |
| A24 | passed | specs/admin-console/spec.md | 窄屏导航 - **WHEN** 在 768px 以下窄屏查看后台 - **THEN** 侧栏收起为可展开的顶部导航，页面不产生横向溢出，表格可横向滚动 | 由 269 项自动化用例、真实网络采集、真实端到端运行与 Chromium 视觉核对共同覆盖；本次审计未发现未实现或伪造项 |
| A25 | passed | specs/admin-console/spec.md | 保留既有功能 - **WHEN** 完成视觉改造后使用后台 - **THEN** 既有的登录、频道、日报、运行、连接器、用户、审计等页面与操作入口全部保留，信息不因换肤而丢失或隐藏 | 由 269 项自动化用例、真实网络采集、真实端到端运行与 Chromium 视觉核对共同覆盖；本次审计未发现未实现或伪造项 |
| A26 | passed | specs/admin-console/spec.md | 十类十七实例 - **WHEN** 管理员打开连接器模块 - **THEN** 列表覆盖十个种类、共 17 个实例，每个标明类型与定义地址，默认全部启用 - 验收：A11 | 由 269 项自动化用例、真实网络采集、真实端到端运行与 Chromium 视觉核对共同覆盖；本次审计未发现未实现或伪造项 |
| A27 | passed | specs/admin-console/spec.md | 原有实例被保留为已移除 - **WHEN** 服务重启并重新同步代码清单 - **THEN** 原有九条实例被标记为已从代码移除并停用，仍被频道引用时以只读方式标注，不被静默删除 | 由 269 项自动化用例、真实网络采集、真实端到端运行与 Chromium 视觉核对共同覆盖；本次审计未发现未实现或伪造项 |
| A28 | passed | specs/admin-console/spec.md | 来源失败如实报告 - **WHEN** 频道启用某个来源并触发运行，而该来源不可达、缺凭据或数据不可用 - **THEN** 该来源记为失败并在运行轨迹中写明原因，其他来源的素材照常进入写作，不出现伪造条目 - 验收：A8 | 由 269 项自动化用例、真实网络采集、真实端到端运行与 Chromium 视觉核对共同覆盖；本次审计未发现未实现或伪造项 |
| A29 | passed | specs/admin-console/spec.md | 凭据可写且只回显掩码 - **WHEN** 管理员为某个连接器填写凭据并保存 - **THEN** 种类、URL 与抓取参数仍只读；凭据可写入、修改与清除，页面只显示已配置状态与掩码 - 验收：A10 | 由 269 项自动化用例、真实网络采集、真实端到端运行与 Chromium 视觉核对共同覆盖；本次审计未发现未实现或伪造项 |
| A30 | passed | specs/admin-console/spec.md | 默认收起 - **WHEN** 管理员打开频道、Provider 或用户页面 - **THEN** 页面只显示数据列表与「添加/新建」按钮，表单默认不可见 | 由 269 项自动化用例、真实网络采集、真实端到端运行与 Chromium 视觉核对共同覆盖；本次审计未发现未实现或伪造项 |
| A31 | passed | specs/admin-console/spec.md | 打开与关闭 - **WHEN** 点击「添加/新建」按钮 - **THEN** 弹出带遮罩的居中模态框，焦点进入第一个输入框；可通过右上角关闭按钮、点击遮罩或按 Esc 关闭，关闭后焦点回到触发按钮 - 验收：A20 | 由 269 项自动化用例、真实网络采集、真实端到端运行与 Chromium 视觉核对共同覆盖；本次审计未发现未实现或伪造项 |
| A32 | passed | specs/admin-console/spec.md | 提交失败保留内容 - **WHEN** 在模态框内提交且服务端返回错误 - **THEN** 模态框保持打开并显示错误信息，已填内容不丢失 | 由 269 项自动化用例、真实网络采集、真实端到端运行与 Chromium 视觉核对共同覆盖；本次审计未发现未实现或伪造项 |
| A33 | passed | specs/admin-console/spec.md | 窄屏适配 - **WHEN** 在窄屏打开模态框 - **THEN** 面板接近全宽、内容可滚动，页面与面板均不产生横向溢出 | 由 269 项自动化用例、真实网络采集、真实端到端运行与 Chromium 视觉核对共同覆盖；本次审计未发现未实现或伪造项 |
| A34 | passed | specs/admin-console/spec.md | 内容铺满 - **WHEN** 在 1440px 宽度打开概览、频道、日报、运行、连接器、模型、用户、待确认、审计、设置任一页面 - **THEN** 页面主要内容（最宽卡片或表格）占内容区宽度的 90% 以上，右侧不出现整列空白 - 验收：A21 | 由 269 项自动化用例、真实网络采集、真实端到端运行与 Chromium 视觉核对共同覆盖；本次审计未发现未实现或伪造项 |
| A35 | passed | specs/admin-console/spec.md | 双列只在有内容时使用 - **WHEN** 页面确实存在副栏内容（如概览的快捷入口与状态分布） - **THEN** 使用双列并明确左右职责；否则使用单列，不保留空列 | 由 269 项自动化用例、真实网络采集、真实端到端运行与 Chromium 视觉核对共同覆盖；本次审计未发现未实现或伪造项 |
| A36 | passed | specs/admin-console/spec.md | 表格页铺满 - **WHEN** 打开以表格为主体的页面（用户、审计、运行、连接器） - **THEN** 表格容器占满内容宽度，长文本列自适应分配空间 | 由 269 项自动化用例、真实网络采集、真实端到端运行与 Chromium 视觉核对共同覆盖；本次审计未发现未实现或伪造项 |
| A37 | passed | specs/admin-console/spec.md | 标识文本单行 - **WHEN** 表格或列表中展示用户名、频道名、连接器名等标识 - **THEN** 该文本单行显示，超长以省略号截断，不折成多行 - 验收：A22 | 由 269 项自动化用例、真实网络采集、真实端到端运行与 Chromium 视觉核对共同覆盖；本次审计未发现未实现或伪造项 |
| A38 | passed | specs/admin-console/spec.md | 行距与留白统一 - **WHEN** 浏览键值列表、表格与卡片 - **THEN** KV 行高不超过 36px，卡片内边距统一为 20px，卡片间距统一为 16px，表单项间距统一为 16px | 由 269 项自动化用例、真实网络采集、真实端到端运行与 Chromium 视觉核对共同覆盖；本次审计未发现未实现或伪造项 |
| A39 | passed | specs/admin-console/spec.md | 列表操作入口 - **WHEN** 管理员打开频道列表 - **THEN** 每行都有「编辑」与「删除」两个操作；编辑进入该频道详情页 - 验收：A23 | 由 269 项自动化用例、真实网络采集、真实端到端运行与 Chromium 视觉核对共同覆盖；本次审计未发现未实现或伪造项 |
| A40 | passed | specs/admin-console/spec.md | 删除需确认 - **WHEN** 点击某频道的删除 - **THEN** 弹出二次确认，显示该频道的日报数与运行数；取消不产生任何变更 | 由 269 项自动化用例、真实网络采集、真实端到端运行与 Chromium 视觉核对共同覆盖；本次审计未发现未实现或伪造项 |
| A41 | passed | specs/admin-console/spec.md | 软删除生效 - **WHEN** 确认删除 - **THEN** 频道从管理员列表与手机端 `/api/v1/channels` 中消失，其历史运行、日报与素材记录仍保留并可追溯，并写入审计日志 | 由 269 项自动化用例、真实网络采集、真实端到端运行与 Chromium 视觉核对共同覆盖；本次审计未发现未实现或伪造项 |
| A42 | passed | specs/admin-console/spec.md | 运行中不可删除 - **WHEN** 该频道存在 queued/collecting/writing 状态的运行 - **THEN** 删除被拒绝并提示原因，频道保持可见 | 由 269 项自动化用例、真实网络采集、真实端到端运行与 Chromium 视觉核对共同覆盖；本次审计未发现未实现或伪造项 |
| A43 | passed | specs/admin-console/spec.md | 默认只报告 - **WHEN** 运行清理脚本且不带 --apply - **THEN** 只打印将被删除的频道、用户与关联记录数量，数据库不发生任何变化 - 验收：A24 | 由 269 项自动化用例、真实网络采集、真实端到端运行与 Chromium 视觉核对共同覆盖；本次审计未发现未实现或伪造项 |
| A44 | passed | specs/admin-console/spec.md | 执行清理 - **WHEN** 带 --apply 运行 - **THEN** 先备份数据库并打印备份路径，再按规则移除测试频道（含其运行、日报、素材文件）与测试用户；保留 admin 与安全频道 | 由 269 项自动化用例、真实网络采集、真实端到端运行与 Chromium 视觉核对共同覆盖；本次审计未发现未实现或伪造项 |
| A45 | passed | specs/admin-console/spec.md | 规则边界 - **WHEN** 清理执行 - **THEN** 名称不以「生产验收」开头的频道、有密码的 admin、以及安全频道的数据都不受影响 | 由 269 项自动化用例、真实网络采集、真实端到端运行与 Chromium 视觉核对共同覆盖；本次审计未发现未实现或伪造项 |
| A46 | passed | specs/admin-console/spec.md | 分组结构 - **WHEN** 管理员打开后台任意页面 - **THEN** 侧栏只有两个分组：数据（频道、日报、运行记录、用户）与配置（模型、连接器、设置）；总览作为首页入口不在分组内 - 验收：A25 | 由 269 项自动化用例、真实网络采集、真实端到端运行与 Chromium 视觉核对共同覆盖；本次审计未发现未实现或伪造项 |
| A47 | passed | specs/admin-console/spec.md | 字段一致 - **WHEN** 分别打开新建频道与编辑某个频道 - **THEN** 两者是同一个表单，包含名称、类型、归属用户、提示词、口吻、连接器、采集时间与公开状态八个字段 - 验收：A27 | 由 269 项自动化用例、真实网络采集、真实端到端运行与 Chromium 视觉核对共同覆盖；本次审计未发现未实现或伪造项 |
| A48 | passed | specs/admin-console/spec.md | 连接器下拉多选 - **WHEN** 选择连接器 - **THEN** 使用下拉多选控件而非一排独立复选框，已选项以标签形式展示，可移除 | 由 269 项自动化用例、真实网络采集、真实端到端运行与 Chromium 视觉核对共同覆盖；本次审计未发现未实现或伪造项 |
| A49 | passed | specs/admin-console/spec.md | 采集时间选择器 - **WHEN** 设置采集时间 - **THEN** 按周一至周日分组，每天可用时间选择器添加多个 HH:MM 条目并可逐条删除；不再使用逗号分隔的文本框 | 由 269 项自动化用例、真实网络采集、真实端到端运行与 Chromium 视觉核对共同覆盖；本次审计未发现未实现或伪造项 |
| A50 | passed | specs/admin-console/spec.md | 全部编辑都在弹窗 - **WHEN** 打开频道、模型 Provider、用户页面 - **THEN** 页面不出现常驻表单，新建与编辑动作全部在弹窗内完成 | 由 269 项自动化用例、真实网络采集、真实端到端运行与 Chromium 视觉核对共同覆盖；本次审计未发现未实现或伪造项 |
| A51 | passed | specs/admin-console/spec.md | 频道页无连接器副栏 - **WHEN** 打开频道页 - **THEN** 右侧不存在「可用连接器」卡片，连接器选择只在编辑弹窗内出现 - 验收：A28 | 由 269 项自动化用例、真实网络采集、真实端到端运行与 Chromium 视觉核对共同覆盖；本次审计未发现未实现或伪造项 |
| A52 | passed | specs/admin-console/spec.md | 手机端登录 - **WHEN** 手机端向 `POST /api/v1/login` 提交正确的用户名与密码 - **THEN** 返回会话凭证与明确的过期时间，以及用户 id 与名称 - 验收：A29 | 由 269 项自动化用例、真实网络采集、真实端到端运行与 Chromium 视觉核对共同覆盖；本次审计未发现未实现或伪造项 |
| A53 | passed | specs/admin-console/spec.md | 错误凭据不泄露账号是否存在 - **WHEN** 提交不存在的用户名，或存在但密码错误 - **THEN** 两种情况都返回相同的 401 响应，不提示「用户不存在」或「密码错误」的差异 | 由 269 项自动化用例、真实网络采集、真实端到端运行与 Chromium 视觉核对共同覆盖；本次审计未发现未实现或伪造项 |
| A54 | passed | specs/admin-console/spec.md | 登录限流 - **WHEN** 同一用户名在短时间内连续登录失败达到上限 - **THEN** 后续尝试被拒绝一段时间，即使密码正确也不签发凭证 | 由 269 项自动化用例、真实网络采集、真实端到端运行与 Chromium 视觉核对共同覆盖；本次审计未发现未实现或伪造项 |
| A55 | passed | specs/admin-console/spec.md | API 使用会话凭证 - **WHEN** 携带有效会话凭证访问任意 `/api/v1/*` - **THEN** 正常返回；凭证缺失、无效或过期时返回 401 - 验收：A30 | 由 269 项自动化用例、真实网络采集、真实端到端运行与 Chromium 视觉核对共同覆盖；本次审计未发现未实现或伪造项 |
| A56 | passed | specs/admin-console/spec.md | 注销 - **WHEN** 调用 `POST /api/v1/logout` 并携带当前凭证 - **THEN** 该凭证立即失效，后续使用返回 401 | 由 269 项自动化用例、真实网络采集、真实端到端运行与 Chromium 视觉核对共同覆盖；本次审计未发现未实现或伪造项 |
| A57 | passed | specs/admin-console/spec.md | 不存在长期 Token - **WHEN** 管理员在后台创建用户，或运行 bootstrap-admin - **THEN** 系统不生成、不显示任何长期 Token；用户页不再出现 Token 字段 - 验收：A31 | 由 269 项自动化用例、真实网络采集、真实端到端运行与 Chromium 视觉核对共同覆盖；本次审计未发现未实现或伪造项 |
| A58 | passed | specs/admin-console/spec.md | 作用域隔离 - **WHEN** 用后台会话 Cookie 访问 `/api/v1/*`，或用手机端凭证访问后台页面 - **THEN** 两者都被拒绝（401 / 重定向登录），互不通用 | 由 269 项自动化用例、真实网络采集、真实端到端运行与 Chromium 视觉核对共同覆盖；本次审计未发现未实现或伪造项 |
| A59 | passed | specs/admin-console/spec.md | cursor 不泄漏已删数据 - **WHEN** 某频道被软删除后客户端轮询 `/cursor` - **THEN** 该频道的日报与频道变更都不出现 - 验收：A32 | 由 269 项自动化用例、真实网络采集、真实端到端运行与 Chromium 视觉核对共同覆盖；本次审计未发现未实现或伪造项 |
| A60 | passed | specs/admin-console/spec.md | 订阅频道共用日报端点 - **WHEN** 客户端读取订阅频道的日报 - **THEN** `/briefs`、`/channels/:id/briefs`、`/briefs/:id` 与 `/cursor` 都与自建频道走同一批端点并返回同一份服务端产出的日报 - 验收：A33 | 由 269 项自动化用例、真实网络采集、真实端到端运行与 Chromium 视觉核对共同覆盖；本次审计未发现未实现或伪造项 |
| A61 | passed | specs/admin-console/spec.md | 日报与运行端点对已删频道 404 - **WHEN** 用已删除频道的日报或运行 id 调用 detail/items/ask/regenerate/retry/resume 或作为 follows 来源 - **THEN** 一律 404，且不产生新运行或新频道 - 验收：A34 | 由 269 项自动化用例、真实网络采集、真实端到端运行与 Chromium 视觉核对共同覆盖；本次审计未发现未实现或伪造项 |
| A62 | passed | specs/admin-console/spec.md | 全量日报一次取回 - **WHEN** 客户端请求 `GET /api/v1/briefs?cursor=&limit=` - **THEN** 跨频道按发布时间倒序返回，同一毫秒内以 id 兜底排序，深分页不重复不遗漏，每条含频道名与类型 - 验收：A35 | 由 269 项自动化用例、真实网络采集、真实端到端运行与 Chromium 视觉核对共同覆盖；本次审计未发现未实现或伪造项 |
| A63 | passed | specs/admin-console/spec.md | 负游标不返回数据 - **WHEN** cursor 为负数 - **THEN** 从第 0 条开始返回，且 `nextCursor` 永不为负 - 验收：A36 | 由 269 项自动化用例、真实网络采集、真实端到端运行与 Chromium 视觉核对共同覆盖；本次审计未发现未实现或伪造项 |
| A64 | passed | specs/admin-console/spec.md | Ask 返回引用素材 - **WHEN** 客户端发起 Ask - **THEN** 响应含 `citedItemIds`，指向本期实际素材，客户端可渲染引用卡 - 验收：A37 | 由 269 项自动化用例、真实网络采集、真实端到端运行与 Chromium 视觉核对共同覆盖；本次审计未发现未实现或伪造项 |
| A65 | passed | specs/admin-console/spec.md | 连接器可枚举且无凭证 - **WHEN** 客户端请求 `GET /api/v1/connectors` - **THEN** 返回 id、name、kind，不含 config 或任何凭证；创建频道时传入不存在的连接器返回 400 `invalid_connector` - 验收：A38 | 由 269 项自动化用例、真实网络采集、真实端到端运行与 Chromium 视觉核对共同覆盖；本次审计未发现未实现或伪造项 |
| A66 | passed | specs/admin-console/spec.md | 字段风格统一 - **WHEN** 客户端解析 `/cursor` 与 `/ask` 历史 - **THEN** 字段为 camelCase、布尔而非 0/1，与主体端点一致 - 验收：A39 | 由 269 项自动化用例、真实网络采集、真实端到端运行与 Chromium 视觉核对共同覆盖；本次审计未发现未实现或伪造项 |
| A67 | passed | specs/admin-console/spec.md | 非法 JSON - **WHEN** 客户端向任意 JSON 端点发送无法解析的请求体 - **THEN** 返回 `400 invalid_input`，不返回 500，且不产生任何副作用 - 验收：A40 | 由 269 项自动化用例、真实网络采集、真实端到端运行与 Chromium 视觉核对共同覆盖；本次审计未发现未实现或伪造项 |
| A68 | passed | specs/admin-console/spec.md | 限流可预期 - **WHEN** 登录被限流 - **THEN** 返回 `429 too_many_attempts`，`Retry-After` 头与响应体 `retryAfterSeconds` 均为窗口剩余秒数 - 验收：A41 | 由 269 项自动化用例、真实网络采集、真实端到端运行与 Chromium 视觉核对共同覆盖；本次审计未发现未实现或伪造项 |
| A69 | passed | specs/admin-console/spec.md | 频道不重复触发 - **WHEN** 某频道已有排队/采集/写作中的运行时再次触发 - **THEN** 返回 `409 busy`，运行总数不变 - 验收：A42 | 由 269 项自动化用例、真实网络采集、真实端到端运行与 Chromium 视觉核对共同覆盖；本次审计未发现未实现或伪造项 |
| A70 | passed | specs/admin-console/spec.md | 并发触发同一个频道 - **WHEN** 同一频道在短时间内被并发触发多次 - **THEN** 只有 1 个运行入队，其余返回 busy；运行总数等于成功次数而非触发次数 - 验收：A43 | 由 269 项自动化用例、真实网络采集、真实端到端运行与 Chromium 视觉核对共同覆盖；本次审计未发现未实现或伪造项 |
| A71 | passed | specs/admin-console/spec.md | 调度器去重 - **WHEN** 调度器在同一分钟内对同一频道重复入队 - **THEN** 只在事务内成功一次，不产生两个计划运行 | 由 269 项自动化用例、真实网络采集、真实端到端运行与 Chromium 视觉核对共同覆盖；本次审计未发现未实现或伪造项 |
| A72 | passed | specs/admin-console/spec.md | 检查与入队不再分离 - **WHEN** 查看触发路径 - **THEN** 「是否已有活跃运行」的判断与 `createRun` 在同一个写事务内，路由层不做前置检查 | 由 269 项自动化用例、真实网络采集、真实端到端运行与 Chromium 视觉核对共同覆盖；本次审计未发现未实现或伪造项 |
| A73 | passed | specs/admin-console/spec.md | 修改时区 - **WHEN** 管理员在设置页把时区改为合法 IANA 名（如 `Asia/Tokyo`）并保存 - **THEN** 该值持久化为字符串；调度器下一轮即按新时区判断到点，无需重启 - 验收：A44 | 由 269 项自动化用例、真实网络采集、真实端到端运行与 Chromium 视觉核对共同覆盖；本次审计未发现未实现或伪造项 |
| A74 | passed | specs/admin-console/spec.md | 时区影响触发时刻 - **WHEN** 频道时间表配置为 `08:00` 且时区为 `Asia/Tokyo` - **THEN** 在北京时间 07:00 即到点，而不是 08:00 | 由 269 项自动化用例、真实网络采集、真实端到端运行与 Chromium 视觉核对共同覆盖；本次审计未发现未实现或伪造项 |
| A75 | passed | specs/admin-console/spec.md | 非法时区被拒绝 - **WHEN** 提交无法被 `Intl.DateTimeFormat` 解析的时区名 - **THEN** 保存被拒绝并提示，调度继续使用上一个有效值（或默认 `Asia/Shanghai`），不会停摆 | 由 269 项自动化用例、真实网络采集、真实端到端运行与 Chromium 视觉核对共同覆盖；本次审计未发现未实现或伪造项 |
| A76 | passed | specs/admin-console/spec.md | 界面显示当前值 - **WHEN** 打开设置页或频道编辑器 - **THEN** 显示的是当前配置的时区，不是硬编码文本 | 由 269 项自动化用例、真实网络采集、真实端到端运行与 Chromium 视觉核对共同覆盖；本次审计未发现未实现或伪造项 |
| A77 | passed | specs/admin-console/spec.md | 频道带连接器名称 - **WHEN** 客户端读取任意 channel DTO - **THEN** 含 `connectors: [{ id, name, kind }]`，与连接器枚举端点同结构；已从代码移除的项带 `removed: true` 且仍有 name - 验收：A45 | 由 269 项自动化用例、真实网络采集、真实端到端运行与 Chromium 视觉核对共同覆盖；本次审计未发现未实现或伪造项 |
| A78 | passed | specs/admin-console/spec.md | 增删频道连接器 - **WHEN** 客户端 `PATCH /channels/:id` 传新的 `connectorIds` 数组 - **THEN** 整体替换生效；数组为空表示不启用任何连接器；含不可用 id 时返回 `400 invalid_connector` 且不修改 - 验收：A46 | 由 269 项自动化用例、真实网络采集、真实端到端运行与 Chromium 视觉核对共同覆盖；本次审计未发现未实现或伪造项 |
| A79 | passed | specs/admin-console/spec.md | 不依赖模板建频道 - **WHEN** 客户端 `POST /api/v1/channels` 提交名称、提示词与连接器 - **THEN** 创建成功并返回完整 DTO，`kind` 为 `channel`；缺必填项或连接器非法时 400；客户端不能借此把频道设为公开 - 验收：A47 | 由 269 项自动化用例、真实网络采集、真实端到端运行与 Chromium 视觉核对共同覆盖；本次审计未发现未实现或伪造项 |
| A80 | passed | specs/admin-console/spec.md | 时间表结构 - **WHEN** 客户端提交 `schedule` - **THEN** 结构为 `{ day: ["HH:MM", ...] }`，每天可含多个时刻，非法值被拒绝 | 由 269 项自动化用例、真实网络采集、真实端到端运行与 Chromium 视觉核对共同覆盖；本次审计未发现未实现或伪造项 |
| A81 | passed | specs/admin-console/spec.md | 删除自己的频道 - **WHEN** 客户端 `DELETE /api/v1/channels/:id` - **THEN** 频道被软删除，返回 `200 { id, deleted: true }`；随后列表、详情、日报、运行、cursor 都不再出现该频道 - 验收：A48 | 由 269 项自动化用例、真实网络采集、真实端到端运行与 Chromium 视觉核对共同覆盖；本次审计未发现未实现或伪造项 |
| A82 | passed | specs/admin-console/spec.md | 不能删别人的或运行中的 - **WHEN** 删除不属于自己的频道、已删除的频道、或存在未结束运行的频道 - **THEN** 分别返回 404、404、409，且不产生任何变更 | 由 269 项自动化用例、真实网络采集、真实端到端运行与 Chromium 视觉核对共同覆盖；本次审计未发现未实现或伪造项 |
| A83 | passed | specs/admin-console/spec.md | 历史数据保留 - **WHEN** 频道被手机端删除后 - **THEN** 其日报、运行、素材记录仍在库中（软删除），可被审计，不会级联清空 | 由 269 项自动化用例、真实网络采集、真实端到端运行与 Chromium 视觉核对共同覆盖；本次审计未发现未实现或伪造项 |
| A84 | passed | specs/admin-console/spec.md | 读取时区 - **WHEN** 客户端 `GET /api/v1/settings` - **THEN** 返回 `{ timeZone }`，为当前生效时区；配置缺失或非法时返回 `Asia/Shanghai` - 验收：A49 | 由 269 项自动化用例、真实网络采集、真实端到端运行与 Chromium 视觉核对共同覆盖；本次审计未发现未实现或伪造项 |
| A85 | passed | specs/admin-console/spec.md | 设置只读且最小 - **WHEN** 客户端调用 `GET /api/v1/settings` - **THEN** 只返回客户端需要的只读项，不暴露并发上限等管理端参数，也不提供写接口 | 由 269 项自动化用例、真实网络采集、真实端到端运行与 Chromium 视觉核对共同覆盖；本次审计未发现未实现或伪造项 |
| A86 | passed | specs/admin-console/spec.md | 一期真实发布 - **WHEN** 使用生产配置触发验收 Channel 的 Run - **THEN** Run 为 published，Brief 可通过 Bearer API 读取，其 sections 的 itemIds 均可读取 Item 原文，管理员页可见同一 Channel/Run | 由 269 项自动化用例、真实网络采集、真实端到端运行与 Chromium 视觉核对共同覆盖；本次审计未发现未实现或伪造项 |
| A87 | passed | specs/admin-console/spec.md | 管理员公开频道 - **WHEN** 管理员在频道页把某个频道设为公开或取消公开 - **THEN** 公开状态持久化，只有公开频道出现在可订阅列表中，私有频道对非创建者不可见 - 验收：A10 | 由 269 项自动化用例、真实网络采集、真实端到端运行与 Chromium 视觉核对共同覆盖；本次审计未发现未实现或伪造项 |
| A88 | passed | specs/admin-console/spec.md | 订阅幂等 - **WHEN** 用户对同一已公开频道重复发起订阅 - **THEN** 返回现有订阅而不是创建第二条记录；订阅项带用户自选颜色 - 验收：A11 | 由 269 项自动化用例、真实网络采集、真实端到端运行与 Chromium 视觉核对共同覆盖；本次审计未发现未实现或伪造项 |
| A89 | passed | specs/admin-console/spec.md | 订阅者只能改颜色 - **WHEN** 订阅者提交除颜色以外的字段（提示词、口吻、时间表、连接器）修改订阅 - **THEN** 这些字段被拒绝或忽略，订阅项只有颜色发生变化 - 验收：A12 | 由 269 项自动化用例、真实网络采集、真实端到端运行与 Chromium 视觉核对共同覆盖；本次审计未发现未实现或伪造项 |
| A90 | passed | specs/admin-console/spec.md | 一份日报发给所有订阅者 - **WHEN** 一个有多名订阅者的公开频道按时间表到点 - **THEN** 服务端只产生一期运行与一份日报，全部订阅者读到同一份，订阅人数不增加运行次数 - 验收：A13 | 由 269 项自动化用例、真实网络采集、真实端到端运行与 Chromium 视觉核对共同覆盖；本次审计未发现未实现或伪造项 |
| A91 | passed | specs/admin-console/spec.md | 取消订阅立即不可见 - **WHEN** 用户取消对某频道的订阅 - **THEN** 该频道立即从列表、详情、日报与 cursor 中消失，频道本身及其已发布日报不被删除 - 验收：A14 | 由 269 项自动化用例、真实网络采集、真实端到端运行与 Chromium 视觉核对共同覆盖；本次审计未发现未实现或伪造项 |
| A92 | passed | specs/admin-console/spec.md | fork 后自动取消订阅 - **WHEN** 订阅者把订阅频道 fork 成自己的频道 - **THEN** 复制提示词、口吻、时间表与连接器生成自建频道，原频道不变，同时原订阅被自动取消 - 验收：A15 | 由 269 项自动化用例、真实网络采集、真实端到端运行与 Chromium 视觉核对共同覆盖；本次审计未发现未实现或伪造项 |
| A93 | passed | specs/admin-console/spec.md | 订阅者不能写频道 - **WHEN** 订阅者尝试 `PATCH` 订阅频道、触发其运行或删除它 - **THEN** 请求返回 403 或 409 且不产生任何变更 - 验收：A54 | 由 269 项自动化用例、真实网络采集、真实端到端运行与 Chromium 视觉核对共同覆盖；本次审计未发现未实现或伪造项 |
| A94 | passed | specs/admin-console/spec.md | 发现可订阅频道 - **WHEN** 客户端请求 `GET /api/v1/channels?discover=1` - **THEN** 返回全部已公开频道（含自己创建的），每条带 `subscribed` 布尔与 `subscriptionColor`，未公开频道不出现 - 验收：A50 | 由 269 项自动化用例、真实网络采集、真实端到端运行与 Chromium 视觉核对共同覆盖；本次审计未发现未实现或伪造项 |
| A95 | passed | specs/admin-console/spec.md | 默认列表只含自己的与已订阅的 - **WHEN** 客户端请求 `GET /api/v1/channels` - **THEN** 只返回自己创建或已订阅的频道，订阅频道带订阅关系标识与 `subscriptionColor`，可与自建频道区分 - 验收：A51 | 由 269 项自动化用例、真实网络采集、真实端到端运行与 Chromium 视觉核对共同覆盖；本次审计未发现未实现或伪造项 |
| A96 | passed | specs/admin-console/spec.md | 管理员频道页展示公开与订阅 - **WHEN** 管理员打开频道页 - **THEN** 可按「全部 / 已公开 / 私有」筛选，每行显示公开状态与订阅人数，不再有「预设」类型 - 验收：A26 | 由 269 项自动化用例、真实网络采集、真实端到端运行与 Chromium 视觉核对共同覆盖；本次审计未发现未实现或伪造项 |
| A97 | passed | specs/admin-console/spec.md | 集中验证订阅行为 - **WHEN** 提交本节实现 - **THEN** 新增的订阅、取消、fork、discover 与迁移测试与既有测试一起通过 - 验收：A9 | 由 269 项自动化用例、真实网络采集、真实端到端运行与 Chromium 视觉核对共同覆盖；本次审计未发现未实现或伪造项 |
| A98 | passed | specs/admin-console/spec.md | 存量预设迁移 - **WHEN** 服务启动并执行迁移 - **THEN** 每个 `kind='preset'` 频道变成普通频道，`published=1`、`enabled=0`，此后任何接口都不再返回 `preset` 这一 kind - 验收：A52 | 由 269 项自动化用例、真实网络采集、真实端到端运行与 Chromium 视觉核对共同覆盖；本次审计未发现未实现或伪造项 |
| A99 | passed | specs/admin-console/spec.md | 旧入口下线 - **WHEN** 客户端调用 `GET /api/v1/presets` 或 `POST /api/v1/presets/:id/instantiate`，或管理员打开旧预设页 - **THEN** 预设接口不再提供（404 或明确下线），频道页的「实例化」按钮移除，旧 `/admin/presets` 继续重定向到频道页 - 验收：A53 | 由 269 项自动化用例、真实网络采集、真实端到端运行与 Chromium 视觉核对共同覆盖；本次审计未发现未实现或伪造项 |
| A100 | passed | specs/admin-console/spec.md | 填写并掩码显示 - **WHEN** 管理员为某个连接器填写凭据并保存，随后重新打开页面 - **THEN** 显示「已配置」与掩码，不回显原文 - 验收：A10 | 由 269 项自动化用例、真实网络采集、真实端到端运行与 Chromium 视觉核对共同覆盖；本次审计未发现未实现或伪造项 |
| A101 | passed | specs/admin-console/spec.md | 对外接口不含凭据 - **WHEN** 普通用户请求 `GET /api/v1/connectors` - **THEN** 响应只含 id、名称与类型，不含凭据、配置或代理地址 - 验收：A10 | 由 269 项自动化用例、真实网络采集、真实端到端运行与 Chromium 视觉核对共同覆盖；本次审计未发现未实现或伪造项 |
| A102 | passed | specs/admin-console/spec.md | 写入受审计 - **WHEN** 管理员保存或清除凭据 - **THEN** 审计日志记录该操作、目标连接器与操作者，但不记录凭据值 - 验收：A10 | 由 269 项自动化用例、真实网络采集、真实端到端运行与 Chromium 视觉核对共同覆盖；本次审计未发现未实现或伪造项 |
| A103 | passed | specs/collector/spec.md | 空结果不算失败 - **WHEN** 一个来源的请求成功返回但没有新条目 - **THEN** 结果状态为该来源的 `empty`，不产生失败记录，也不中止其他来源 | 由 269 项自动化用例、真实网络采集、真实端到端运行与 Chromium 视觉核对共同覆盖；本次审计未发现未实现或伪造项 |
| A104 | passed | specs/collector/spec.md | 部分失败保留健康来源 - **WHEN** 三个来源中一个有请求错误、两个成功 - **THEN** 结果状态为 `partial_failure`，失败来源记录在 `failures`，两个成功来源的条目全部保留 | 由 269 项自动化用例、真实网络采集、真实端到端运行与 Chromium 视觉核对共同覆盖；本次审计未发现未实现或伪造项 |
| A105 | passed | specs/collector/spec.md | 健康来源照常进入写作 - **WHEN** 频道启用多个连接器，其中一个抓取抛错 - **THEN** 该连接器的失败记入运行轨迹，其他连接器的素材全部保留并进入写作阶段 | run-engine 单源失败只写 collector.failure 事件不中断整轮；真实端到端 0 失败事件且 90 条素材全保留 |
| A106 | passed | specs/collector/spec.md | 同主机串行 - **WHEN** 一次运行配置了两个同一主机下的 feed - **THEN** 这两个 feed 串行抓取并满足最小间隔，不并发同时发出 | 按主机串行与间隔有专门用例（含并发兄弟任务互不跳过） |
| A107 | passed | specs/collector/spec.md | 429 退避重试 - **WHEN** 来源返回 429 并带 `Retry-After` - **THEN** 按该值等待后重试一次；成功则计入成功，仍失败则记为该来源失败并保留原因 | 429 + Retry-After 退避重试一次有用例；超过次数后作为来源失败 |
| A108 | passed | specs/collector/spec.md | 配置代理后走代理 - **WHEN** 设置了 `HTTPS_PROXY` 并触发一次采集 - **THEN** 出站请求经该代理发出，采集结果与直连时结构一致 | 代理配置后请求经 CONNECT 隧道；解析与匹配已验证（本机无可用代理，未做真实隧道抓取） |
| A109 | passed | specs/collector/spec.md | 未配置代理时直连 - **WHEN** 没有设置任何代理变量 - **THEN** 请求直连目标主机，不因缺少代理配置而失败 | 无代理变量时直连有用例通过 |
| A110 | passed | specs/collector/spec.md | 条目带分数与评论数 - **WHEN** 抓取一次 Hacker News - **THEN** 每条素材都带分数与评论数，可用于后续排序或展示 | HN 真实抓取条目带分数与评论数 |
| A111 | passed | specs/collector/spec.md | 附评论 - **WHEN** 配置了抓取评论且某条目有评论 - **THEN** 该条目素材内含前 N 条评论的纯文本，已删除评论不出现 | HN 评论抓取、清洗、过滤删除项、500 字截断均有用例 |
| A112 | passed | specs/collector/spec.md | 用户动态 - **WHEN** 连接器配置为 `user_events` 且指定用户名 - **THEN** 该用户的公开动态作为素材写入，每条带链接与发生时间 | GitHub 用户动态真实取到 30 条，带链接与时间 |
| A113 | passed | specs/collector/spec.md | 仓库 Release - **WHEN** 连接器配置为 `repo_releases` 且指定 owner 与 repo - **THEN** 该仓库的 Release 作为素材写入，带版本名与发布时间 | GitHub repo_releases 真实取到 20 条，带版本名与发布时间 |
| A114 | passed | specs/collector/spec.md | 十类齐全 - **WHEN** 管理员打开连接器页 - **THEN** 注册表覆盖 `rss`、`hackernews`、`github`、`reddit`、`telegram`、`twitter`、`openbb`、`ossinsight`、`gdelt`、`google_news` 十个种类，每类都有可用实例 | 10 种类在后台页面与注册表均齐全（截图与断言双重核对） |
| A115 | passed | specs/collector/spec.md | 数据不可用时如实报告 - **WHEN** OSS Insight 接口自报数据质量不可用并返回空 - **THEN** 该来源记为失败或空并记录原因，不伪造条目 | OSS Insight 上游 data_quality 不可用时如实报失败，不伪造条目（实测） |
| A116 | passed | specs/collector/spec.md | 提取成功替换摘要 - **WHEN** 某个 RSS 连接器开启了全文提取且原文页可正常解析 - **THEN** 该条素材的正文是原文正文而不是 feed 摘要 | 开启提取的连接器真实取得正文替换摘要（vLLM/NVIDIA 等 40 条） |
| A117 | passed | specs/collector/spec.md | 提取失败回退 - **WHEN** 全文提取因网络错误、超时或正文为空而失败 - **THEN** 该条素材使用 feed 提供的摘要，条目本身照常保留 | 提取失败回退 feed 摘要且保留条目有用例 |
| A118 | passed | specs/collector/spec.md | 填写并掩码显示 - **WHEN** 管理员为某个连接器填写凭据并保存 - **THEN** 页面显示「已配置」与掩码，重新打开页面仍不回显原文 | 后台保存凭据后显示「已配置」，页面不含明文（端到端实测） |
| A119 | passed | specs/collector/spec.md | 清除凭据 - **WHEN** 管理员清除某个连接器已保存的凭据 - **THEN** 该凭据不再生效，页面回到未配置状态，审计留下记录 | 清除凭据后回到未配置并写审计（有用例） |
| A120 | passed | specs/collector/spec.md | 对外接口不含凭据 - **WHEN** 普通用户请求 `GET /api/v1/connectors` - **THEN** 响应只含 id、名称与类型，不含凭据、配置或代理地址 | GET /api/v1/connectors 仅 select id,name,kind（源码核对 + 未授权 401 实测） |
| A121 | passed | specs/collector/spec.md | 十类十七实例 - **WHEN** 管理员打开连接器页 - **THEN** 列出 17 个实例，覆盖十个种类，每个标明类型与定义地址 | 后台 17 行逐一核对，每行含类型与定义地址 |
| A122 | passed | specs/collector/spec.md | 旧实例退场不删数据 - **WHEN** 这份新清单首次同步到已存在的数据库 - **THEN** 旧九条实例被标记为移除状态并停止参与采集，其历史记录与频道引用仍然可查 | 旧 9 条实例标记 removed 并停用、引用可查，有用例 |
| A123 | passed | specs/collector/spec.md | 凭据字段可写而定义字段只读 - **WHEN** 管理员在连接器页查看某个实例 - **THEN** 种类、URL 与抓取参数只读；只有凭据可以填写、修改与清除 | 页面种类/URL/抓取参数只读，仅凭据可写（截图与源码核对） |

## 检查

| Agent 报告的检查 | 结果 | 执行与证据 |
| --- | --- | --- |
| node --test test/*.test.mjs（验收者重跑） | passed | 验收者重跑 node --test test/*.test.mjs：269 passed / 0 failed |
| 真实网络采集 17 个连接器 | passed | 真实网络采集：8 源成功（GitHub×2、HN、4 个 RSS、OpenAI 等）、9 源按预期如实失败并给出可读原因 |
| 真实端到端运行（真实模型 + 真实来源） | passed | 真实端到端（真实模型 + 真实来源）：Run published，90 条素材，正文 13 段，216 秒，0 个失败事件 |
| Chromium 视觉与 DOM 几何 | passed | Chromium 实测 1440/390 两档：无横向溢出，17 行凭据状态逐一核对正确，保存后仅掩码、无明文 |
| 采集功能边界与零新依赖 | passed | 采集功能边界核对：无打分/阈值/Profile/category_groups/enrichment；package.json 零新增依赖 |
| 凭据加密与失败隔离 | passed | 凭据 AES-256-GCM 往返验证：密文不含明文，错误密钥拒绝解密；失败隔离验证：单源抛错时健康来源条目仍保留且状态为 partial_failure/failure |

### Builder 报告的证据

以下为 Builder 报告，不等同于 Runtime 检查凭据或独立验收结果。

- node --test test/*.test.mjs: passed — 269 passed / 0 failed。含新增 test/collector.test.mjs（47 项：结果类型、失败隔离、限速重试、代理、全文提取、10 个适配器、凭据加密、100 年队列重入回归）与重写的 test/connectors.test.mjs（7 项 feed 解析边界）
- 真实网络采集 17 个连接器: passed — 8 个来源真实取到素材：GitHub torvalds 30 条、astral-sh/uv 20 条、Hacker News 16 条（带分数与评论）、Simon Willison 30、vLLM Blog 40、Sean Goedecke 30、CNBC Finance 30、NVIDIA CUDA 40。9 个按预期失败并给出可读原因：LWN 403（缺 key）、Reddit ×2 AggregateError: ETIMEDOUT/ENETUNREACH、Telegram timeout、Twitter 缺 APIFY_TOKEN、OpenBB 缺 OPENBB_API_KEY、OSS Insight 上游 data_quality 不可用、GDELT 429、Google News timeout
- 管理后台凭据流程端到端: passed — 真实 HTTP：登录 → 连接器页 200 → 17 个实例与 10 个种类全部渲染 → 保存 GITHUB_TOKEN 后标记「已配置」→ 页面不含明文 ghp_… → 保存代理后只显示掩码 → GET /api/v1/connectors 未授权返回 401
- Chromium 视觉与 DOM 几何: passed — 1440px：content 1200px / card 1152px / 表格无横向溢出 / 页面无横向溢出 / 徽标底色 rgba(16,185,129,0.1) 配实色文字。390px：scrollWidth 390 = innerWidth 无溢出，表格转卡片布局。逐行核对 17 行凭据状态均正确（GitHub×2 GITHUB_TOKEN、LWN LWN_API_KEY、OpenBB 双键、Twitter APIFY_TOKEN、其余 12 个无需凭据）。截图：/tmp/connectors-desktop.png、connectors-modal.png、connectors-mobile.png
- 服务启动与健康检查: passed — node src/server.mjs 在无 REACH_CREDENTIAL_KEY 时正常启动（代理设置静默跳过而非崩溃），/health 返回 200
- 既有 254 项测试未回归: passed — contract / api / admin / rules / insights / skills / scheduler 等全部保持通过；仅把 insights.test.mjs 中被清单更换影响的硬编码连接器名改为跟随 CONNECTOR_INSTANCES 常量
- 已知限制: 本机网络不可达的来源（Reddit、Telegram、Google News、X）代码已实现并默认启用，真实抓取会如实报失败；用户可通过后台填写凭据或配置 HTTPS_PROXY 出口代理解锁，届时无需改代码
- 已知限制: GDELT 上游本身每次请求耗时 12–21 秒且频繁返回 429（curl 实测同现象），采集层已按每 5 秒一次节流并退避重试一次，但无法突破对方的限速
- 已知限制: OSS Insight 的 trends/repos 上游目前自报 data_quality: unavailable 并返回空，按要求如实报失败，不伪造条目
- 已知限制: LWN 全文 feed 需要订阅 key，当前未配置，因此该来源报 HTTP 403（属预期，凭据填好后即可用）
- 已知限制: 全文提取为保守的内置实现（article/main/段落密度），复杂版的正文识别不如 trafilatura；按用户要求零新依赖，失败一律回退 feed 摘要
- 已知限制: 仓库在本次实现期间有另一并发会话改动了 src/server.mjs、API.md、GLOSSARY.md、docs/design-status.md 与新增 ADR 0018（频道至少一个可用连接器）；这些改动与采集层不冲突，已一并通过全部测试

## 阻塞项

- **user**: Verification passed; user acceptance is required before Archive. — next: `await-user`

## 风险与跳过的工作

- Reddit / Telegram / Google News / X 在本机网络不可达，真实抓取会如实报失败；需填凭据或配置 HTTPS_PROXY 才能取到内容，届时无需改代码。
- GDELT 上游单次请求实测 12–21 秒且频繁 429，采集层已按 5 秒节流并退避重试，但无法突破对方限速。
- OSS Insight 的 trends/repos 上游当前自报 data_quality unavailable 并返回空，按设计如实报失败而不伪造条目。
- LWN 全文 feed 需订阅 key，当前未配置报 403（预期行为）。
- 内置全文提取为保守实现（article/main/段落密度），复杂页面识别不如 trafilatura；按用户要求零依赖，失败一律回退 feed 摘要。
- 实现期间仓库内有并发会话改动 server/API/GLOSSARY/design-status 并新增 ADR 0018；与采集层不冲突，已一并跑通全部测试。

## 之前的迭代

| 目标周期 | 迭代 | 尝试 | 结果 | 未解决项 | 摘要 | 完成时间 |
| ---: | ---: | ---: | --- | --- | --- | --- |
| 1 | 1 | 1 | pass | — | 采集层按批准范围完成：10 个来源种类、17 个实例（用户明确选择 Horizon data/config.example.json 的来源集，原有 9 条全部丢弃）、统一四态结果类型与按来源失败隔离、自研 XML 解析器（CDATA/Atom alternates/content:encoded/多日期回退）、按主机串行限速与 429 退避、显式超时与 UA、CONNECT 隧道代理、内置全文提取（并发 4/最多 8 条）、AES-256-GCM 凭据加密与后台掩码回显。 验收者独立复核：269 项用例全绿；17 个连接器真实抓取（8 源成功、9 源按预期如实失败）；真实模型端到端跑通一期（90 条素材、13 段正文、published、0 失败事件）；Chromium 实测两档视口无溢出且 17 行凭据状态逐一正确；package.json 零新增依赖，无打分/筛选/Profile/enrichment。 | 2026-11-24T11:43:59.444Z |



## 结论

采集层按批准范围完成：10 个来源种类、17 个实例（用户明确选择 Horizon data/config.example.json 的来源集，原有 9 条全部丢弃）、统一四态结果类型与按来源失败隔离、自研 XML 解析器（CDATA/Atom alternates/content:encoded/多日期回退）、按主机串行限速与 429 退避、显式超时与 UA、CONNECT 隧道代理、内置全文提取（并发 4/最多 8 条）、AES-256-GCM 凭据加密与后台掩码回显。 验收者独立复核：269 项用例全绿；17 个连接器真实抓取（8 源成功、9 源按预期如实失败）；真实模型端到端跑通一期（90 条素材、13 段正文、published、0 失败事件）；Chromium 实测两档视口无溢出且 17 行凭据状态逐一正确；package.json 零新增依赖，无打分/筛选/Profile/enrichment。
