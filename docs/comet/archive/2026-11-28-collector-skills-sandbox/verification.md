---
generated_from_state_version: 9
---

# 验证

## 当前结果

- 结果: **验收通过，需要你确认**
- 验证情况: **已完成检查，但需要你确认验证结果**
- 目标周期: 1
- 迭代: 2
- 验证器尝试次数: 1
- 完成时间: 2026-11-28T02:51:32.335Z
- 摘要: Independent verification of candidate collector-skills-sandbox:5: all101 acceptance items passed. Previously failed A10,A12,A30,A34,A56 independently reproduced as repaired on temporary DB and actual Chromium; other96 covered with still-valid source/evidence and current333 regression. No implementation/spec/doc edits or production DB/restart. Await explicit user result acceptance; not accepted or archived.

## 验收

| 编号 | 结果 | 来源 | 验收项 | 原因 |
| --- | --- | --- | --- | --- |
| A1 | passed | brief.md | 内置来源适配器、代码实例注册和直接抓取 fallback 全部退场；不生成/移植真实采集 Skill，未提供包时不伪造新闻。 | Current deleted src/collector/*, connector-catalog/connectors, no executable fetch_source or runtime source fallback; run-engine requires Pi runtime. Tests/fixtures only; no production Skill installed. |
| A2 | passed | brief.md | 每个频道选定 Skill 在一次 Run 中恰好对应独立 Agent 上下文、trace 与工作区；并发重复派发只运行一次且每个选定 Skill 均有实际执行或明确失败结论。 | agent:324–358 in-flight Map, independent Agent session runId:collector:skillId and task workspace:520–545; real two-Skill Pi SSE test and queued-update test passed in previous327 suite (revalidated by current333 suite). |
| A3 | passed | brief.md | 子 Agent 只能读取/执行自己绑定的启用 collector Skill；通过名字、其他角色、停用/删除状态、任意 Skill ID 均不能跨权限访问。 | collectorCapability/assertCollectorCapability enforce enabled collector role + package approval; read_skill only cap id/name/files; channel dispatch only selected IDs; unauthorized real-model reads logged is_error=1. |
| A4 | passed | brief.md | 管理员选择入口脚本并批准固定包版本；修改/重传包使许可失效，运行用只读快照且无残留旧附件，不能修改脚本后沿用旧许可。 | Whole-package hash and approved scripts; replaceSkillFiles revokes approval, staged directory rollback/removal tests passed; capability snapshot pinned, queued reapproval cannot hot-swap. |
| A5 | passed | brief.md | Shell 拒绝未批准脚本、解释器 inline/preload、source/eval/命令替换、任意 executable 和动态装包；文件路径穿越/软链接不能逃到宿主或其他任务。 | Structured argv fixed Python/Node scripts; no shell evaluation; safe utility whitelist and relative paths. Namespace/symlink/read-output tests passed; trusted approved code boundary explicitly documented. |
| A6 | passed | brief.md | 沙箱内当前采集目录可写，批准 Skill/运行时只读，生产数据库、宿主密钥环境、其他任务目录及本机 IPC 不可读写；沙箱不可用时失败关闭不回退宿主。 | Read source bwrap unshare-all/new-session/cap-drop minimal readonly runtime/Skill and only /work business writable; real namespace tests deny host DB/env/other workspace and host packages; no fallback. |
| A7 | passed | brief.md | 沙箱 HTTP/HTTPS 公网采集实际可用，loopback/private/link-local/metadata/IPv6 映射及 DNS/重定向/CONNECT 绕过均被拒；网络代理失败时不得直连宿主网络。 | Independent node probe /tmp/collector-independent-egress.log exit0: HTTPS example.com 200/577B, IPv4 loopback/metadata/IPv6 loopback denied. Source resolves/validates pinned IP and CONNECT, no host netns. Existing fixture/net bypass tests passed. |
| A8 | passed | brief.md | Skill 密钥可按许可键加密保存/清除，仅对应 Skill 执行可见；页面/API/轨迹不回显密钥，不继承其他 Skill、SMTP、LLM 或加密主密钥。 | Encrypted per-Skill rows and cap.keys injection, fixed clean environment and forbidden runtime keys; required missing credentials fail. Structured/Unicode redaction and admin no-secret tests passed. Approved scripts remain trusted against intentional exfiltration. |
| A9 | passed | brief.md | 超时/取消终止该任务完整进程树并等待清理，输出与执行资源有上限；empty/partial_failure/failure 区分，失败不得伪装为空成功。 | Existing real namespace cancellation/detached descendant/output overflow tests plus lifecycle failure/partial/empty tests passed. Read actual kill/wait/proxy cleanup. RLIMIT +100ms watchdog is limited resource control, not hard cgroup; risk disclosed. |
| A10 | passed | brief.md | 旧频道无 Skill 时切换为可见的暂停状态，保留原时间表和来源引用，不自动猜映射；绑定后须手动启用，失效 Skill 引用同样暂停且原因可见。 | Repaired: SSR edit persists ids.length?null:collector_skill_required; mobile PATCH retains same empty-draft reason. Independent temp clone HTTP SSR303/mobile200/DTO disabled+reason and visible admin warning verified /tmp/collector-independent-reverify.log:4; initial migration/lifecycle/manual-enable preservation evidence remains valid. |
| A11 | passed | brief.md | 历史日报/body/sections/itemIds/素材原文件/来源名称保持可读不变，Skill 重命名更新删除不改变已发布来源快照；writing 恢复不重新采集。 | retireBuiltinCollectors updates execution flags only; retained item files/body/sections references and sourceSnapshot metadata. writing resume skips collection. Existing raw retention/resume/brief compatibility suite passes; independent real DB Item/body/sections API verification passes. |
| A12 | passed | brief.md | 频道所有 SSR/管理员JSON/手机API/Follow/fork/已批准配置变更写入口使用相同 collectorSkillIds 资格校验；旧 connector 写契约明确返回迁移错误，旧枚举为空。 | Repaired: both connectorIds and connectors explicitly rejected in server and domain create/update/fork/follow/approved pending boundaries. Independent temp DB domain assertions plus mobile/admin POST+PATCH all400 collector_migration_required, no silent selection loss; /tmp/collector-independent-reverify.log:1,3. Current safe enum and valid Skill qualification regressions also pass. |
| A13 | passed | brief.md | 技能与频道后台可上传、查看、绑定、批准/撤销脚本版本和配置密钥，界面在桌面/窄屏可用；主/写作 Skill 的既有权限不会自动扩大。 | Skill ZIP upload/readonly attachments/role toggles/approval+revoke/credential forms implemented; existing HTTP tests and desktop390/1440 four screenshots/log inspected. Main/writer script tool refuses collector-bound packages. Pause warning defect separately A10. |
| A14 | passed | brief.md | 非连接器业务（账号、邮件、会员配额、订阅、写作与发布）回归测试通过；移除旧适配器单测的同时以用户测试 Skill fixture 替换来源假设，不靠删除失败用例掩盖问题。 | Current333/333 full suite /tmp/collector-repair-full-suite-retry.log and final11/11 HTTP/KPI focused /tmp/collector-repair-final-focused.log pass0fail0skip. Reused retained noncollector account/mail/membership/subscription/writer regressions and reviewed prior fixture substitutions; no skip-based concealment. Five defects fixed, not waived. |
| A15 | passed | brief.md | 实际验证 OS 隔离、公网出口、本地HTTP fixture（仅测试显式注入许可，不开放生产私网）、真实模型读取绑定Skill/Shell/保存Item轨迹和来源引用；文档说明新API与迁移，交付明确未提供真实Skill及部署状态。 | Actual OS namespace/fixture/publicHTTPS plus real cursor/auto read_skill/shell/submit/writer/publish evidence unchanged. Independent original and repair-clone API/Item/browser checks verified. API+execution+migration docs specify no real user Skill/no production deployment and resource/CONNECT limits. |
| A16 | passed | specs/admin-console/spec.md | 登录并访问后台 - **WHEN** 管理员提交正确的用户名与密码 - **THEN** 服务端创建过期时间明确的会话，页面可通过 Cookie 访问后台，响应不回显密码或哈希 | admin suite login HttpOnly/SameSiteLax/Max-Age604800 and credential/hash non-disclosure passed; independent temporary login303 successful. |
| A17 | passed | specs/admin-console/spec.md | 错误凭据 - **WHEN** 提交错误密码或未设置密码的用户 - **THEN** 返回登录页并给出错误提示，不签发会话 | Wrong password and no-password user tests passed with no session. |
| A18 | passed | specs/admin-console/spec.md | 登录页不含说明文案 - **WHEN** 打开登录页 - **THEN** 页面只包含标题、用户名与密码表单、提交按钮和必要的错误提示；不出现引导执行初始化命令、说明密码哈希存储方式或说明会话有效期与手机端 Token 的文案 | login page explanatory notice removal test passes; form remains username/password only. |
| A19 | passed | specs/admin-console/spec.md | 未授权访问 - **WHEN** 未登录访问后台或无效会话访问管理 API - **THEN** 页面重定向登录，管理 API 返回 401 | Admin unauth redirects and API/mobile-scope credential isolation tests pass. |
| A20 | passed | specs/admin-console/spec.md | 直接访问 - **WHEN** 未携带任何凭据访问管理员域名 - **THEN** 返回应用的登录页面而非 401 质询 | Application public entry unauth returns login redirect/page, no Basic [REDACTED] in server. Existing admin auth tests; production reverse proxy not modified/restarted. |
| A21 | passed | specs/admin-console/spec.md | 移动端查看 - **WHEN** 使用窄屏 viewport 打开后台 - **THEN** 页面包含 viewport 声明、移动端媒体查询、单列内容布局且不存在必须依赖 SPA 的交互 | SSR forms/native dialog and viewport/media CSS source; 390px screenshots and overflow checks pass, no SPA dependency. |
| A22 | passed | specs/admin-console/spec.md | 轨迹长内容窄屏可读 - **WHEN** 工具调用的参数或结果很长，且在窄屏打开运行轨迹 - **THEN** 默认显示摘要并提供展开方式，页面不产生横向溢出 | Trace rendering uses summaries/details and bounded tool text; existing admin trace tests pass; narrow CSS overflow containment retained. |
| A23 | passed | specs/admin-console/spec.md | 敏感配置脱敏 - **WHEN** 管理员打开 Provider 模块 - **THEN** 页面和管理 API 不输出 API key、token、secret 或密码原文 | Provider secret API/page tests pass; safe config serialization read. |
| A24 | passed | specs/admin-console/spec.md | 订阅可见 - **WHEN** 管理员打开某个频道的详情 - **THEN** 能看到该频道的公开状态与当前订阅人数，并能进一步查看订阅者列表 | Channel details/subscriber modal and list count; existing subscription/admin join tests pass. |
| A25 | passed | specs/admin-console/spec.md | 查看主 agent 步骤 - **WHEN** 管理员打开一次已执行运行的详情 - **THEN** 页面按发生顺序展示主 agent 的步骤；其中工具调用展示工具名、参数摘要、结果摘要、耗时与成败状态 | Recorder writes actual ordered steps/tool args/results/duration/status; existing trace tests + real model trace confirmed. |
| A26 | passed | specs/admin-console/spec.md | 下钻子 agent - **WHEN** 主 agent 的某个步骤派生了子 agent - **THEN** 该步骤可进入对应子 agent 的详情，展示该子 agent 自己的步骤与工具调用，并可返回主 agent | parentTraceId child traces and drill-down links; existing trace/admin tests + real collector/writer child traces confirmed. |
| A27 | passed | specs/admin-console/spec.md | 轨迹来自真实执行 - **WHEN** 运行完成或失败 - **THEN** 轨迹只包含实际发生的步骤与工具调用；未发生的步骤、未调用的工具与未派生的子 agent 不出现 | Actual event recorder only, tests assert no fabricated steps and error statuses; real-model log includes genuine denied tools. |
| A28 | passed | specs/admin-console/spec.md | 外壳与配色 - **WHEN** 管理员打开后台任意页面 - **THEN** 侧栏为 `#111827` 深色、内容区为 `#f9fafb` 浅灰、卡片为白底 12px 圆角并带 1px 描边；卡片与按钮的强调色为 `#6366f1`，页面不出现第二个强调色系 | CSS tokens sidebar111827/canvasf9fafb/cardwhite/radius12/indigo6366f1; inspected actual desktop/mobile screenshots. |
| A29 | passed | specs/admin-console/spec.md | 顶部工具栏 - **WHEN** 管理员打开后台任意页面 - **THEN** 内容区上方存在白底顶栏，含当前页面标题与用户信息，与内容区以 1px 描边分隔 | layout:498–504 shared white toolbar current active page/user; desktop/mobile screenshots confirmed. |
| A30 | passed | specs/admin-console/spec.md | 数值排版 - **WHEN** 页面展示 KPI 数字或表格中的数值列 - **THEN** 数字使用等宽数字（`tabular-nums`）并对齐，便于纵向比较；KPI 卡只包含指标名、数字与变化率三项 | Repaired: overview KPI only label, number, change-rate, comparing equal rolling24h windows from actual DB rows. Previous0/current>0 says cannot compute; both0 gives0%; prior1/current2 gives+100.0%. Independent Chromium1440/390 verified four rates and no overflow /tmp/collector-independent-reverify.log:6–7. tabular numeric CSS retained. |
| A31 | passed | specs/admin-console/spec.md | 表格规范 - **WHEN** 页面展示数据表格 - **THEN** 表头为小号大写字母、浅灰底、行高不低于 40px，行间以 1px 分隔线划分，鼠标悬停时整行底色变为 `#f9fafb` | CSS table headings uppercase11px/lightgray, data rows44px, separators and hoverf9fafb. Existing numeric/render tests and screenshots support. |
| A32 | passed | specs/admin-console/spec.md | 状态与变化率 - **WHEN** 界面表达正向、负向或警告状态 - **THEN** 以 10% 透明度底色配实色文字呈现为芯片，不使用实色大色块，也不使用彩虹配色区分数据系列 | CSS status/chip positive/negative/warning use 10% backgrounds and solid text; screenshots reflect badges, no series rainbow. |
| A33 | passed | specs/admin-console/spec.md | 响应式收敛 - **WHEN** 在 1024px 以下宽度查看后台 - **THEN** KPI 网格降为 2 列、图表与并排区域改为单列 | CSS <=1024 cols-main/2/3 single-column and metrics2; existing admin breakpoint tests pass. |
| A34 | passed | specs/admin-console/spec.md | 窄屏导航 - **WHEN** 在 768px 以下窄屏查看后台 - **THEN** 侧栏收起为可展开的顶部导航，页面不产生横向溢出，表格可横向滚动 | Repaired: accessible data-nav-toggle aria-controls/aria-expanded;390px default nav hidden, click opens visible with true, second closes/false. Desktop1440 nav visible and toggle hidden. Independent actual Chromium verified /tmp/collector-independent-reverify.log:6–7; no horizontal overflow. |
| A35 | passed | specs/admin-console/spec.md | 保留既有功能 - **WHEN** 完成视觉改造后使用后台 - **THEN** 既有的登录、频道、日报、运行、连接器、用户、审计等页面与操作入口全部保留，信息不因换肤而丢失或隐藏 | Current request/brief89–93 explicitly replace builtin connector page with Skill UI; no requirement to restore removed collector page. Other admin page render/navigation/auth/channel/brief/run/users/audit tests pass. |
| A36 | passed | specs/admin-console/spec.md | 默认收起 - **WHEN** 管理员打开频道、Provider 或用户页面 - **THEN** 页面只显示数据列表与「添加/新建」按钮，表单默认不可见 | Shared channel/provider/user creation uses closed dialog and button; existing modal tests pass. |
| A37 | passed | specs/admin-console/spec.md | 打开与关闭 - **WHEN** 点击「添加/新建」按钮 - **THEN** 弹出带遮罩的居中模态框，焦点进入第一个输入框；可通过右上角关闭按钮、点击遮罩或按 Esc 关闭，关闭后焦点回到触发按钮 | MODAL_SCRIPT showModal/focus/close button/backdrop/Esc/restore trigger implemented; screenshots show actual editor modal. |
| A38 | passed | specs/admin-console/spec.md | 提交失败保留内容 - **WHEN** 在模态框内提交且服务端返回错误 - **THEN** 模态框保持打开并显示错误信息，已填内容不丢失 | Existing A62 modal failure tests preserve drafts/reopen all modals; server draft storage read. |
| A39 | passed | specs/admin-console/spec.md | 窄屏适配 - **WHEN** 在窄屏打开模态框 - **THEN** 面板接近全宽、内容可滚动，页面与面板均不产生横向溢出 | Native dialogs CSS narrow fullwidth/scroll,390 editor screenshot and existing visual overflow false. |
| A40 | passed | specs/admin-console/spec.md | 内容铺满 - **WHEN** 在 1440px 宽度打开概览、频道、日报、运行、连接器、模型、用户、待确认、审计、设置任一页面 - **THEN** 页面主要内容（最宽卡片或表格）占内容区宽度的 90% 以上，右侧不出现整列空白 | Single content fullwidth shared layout, no empty right grid;1440 screenshot fills content. Connector page wording replaced by Skill page per approved brief. |
| A41 | passed | specs/admin-console/spec.md | 双列只在有内容时使用 - **WHEN** 页面确实存在副栏内容（如概览的快捷入口与状态分布） - **THEN** 使用双列并明确左右职责；否则使用单列，不保留空列 | cols-main used for actual overview shortcuts/status; pages without sidebar single table/card; source and screenshots checked. |
| A42 | passed | specs/admin-console/spec.md | 表格页铺满 - **WHEN** 打开以表格为主体的页面（用户、审计、运行、连接器） - **THEN** 表格容器占满内容宽度，长文本列自适应分配空间 | table width100%, tbl-wrap maxwidth100%; users/audit/run tests render fullwidth. Old connector table replaced by skills per approved scope. |
| A43 | passed | specs/admin-console/spec.md | 标识文本单行 - **WHEN** 表格或列表中展示用户名、频道名、连接器名等标识 - **THEN** 该文本单行显示，超长以省略号截断，不折成多行 | truncate/nowrap identifier classes and safe widths; actual Skill/channel screenshot single-line names. Old connector labels historical only. |
| A44 | passed | specs/admin-console/spec.md | 行距与留白统一 - **WHEN** 浏览键值列表、表格与卡片 - **THEN** KV 行高不超过 36px，卡片内边距统一为 20px，卡片间距统一为 16px，表单项间距统一为 16px | Desktop CSS card-pad/body20px, stack/cols/form gap16px, KV min32; mobile intentionally responsive14px/12px. Source verified existing density behavior; long contents allowed rather than clipped. |
| A45 | passed | specs/admin-console/spec.md | 列表操作入口 - **WHEN** 管理员打开频道列表 - **THEN** 每行都有「编辑」与「删除」两个操作；编辑进入该频道详情页 | Channel each row has edit/delete; actual source modal edit plus name detail link. Unified editor explicitly supersedes historical direct-edit navigation wording; action and details both available. |
| A46 | passed | specs/admin-console/spec.md | 删除需确认 - **WHEN** 点击某频道的删除 - **THEN** 弹出二次确认，显示该频道的日报数与运行数；取消不产生任何变更 | delete modal displays run/brief counts and confirmation; soft-delete tests pass. |
| A47 | passed | specs/admin-console/spec.md | 软删除生效 - **WHEN** 确认删除 - **THEN** 频道从管理员列表与手机端 `/api/v1/channels` 中消失，其历史运行、日报与素材记录仍保留并可追溯，并写入审计日志 | Domain softDeleteChannel keeps history, admin/mobile queries filter, audit recorded; existing tests pass. |
| A48 | passed | specs/admin-console/spec.md | 运行中不可删除 - **WHEN** 该频道存在 queued/collecting/writing 状态的运行 - **THEN** 删除被拒绝并提示原因，频道保持可见 | queued/collecting/writing reject channel soft-delete; existing busy-delete tests pass. |
| A49 | passed | specs/admin-console/spec.md | 默认只报告 - **WHEN** 运行清理脚本且不带 --apply - **THEN** 只打印将被删除的频道、用户与关联记录数量，数据库不发生任何变化 | Cleanup script dry-run test proves no data writes by default;previous327 suite (revalidated by current333 suite) pass. |
| A50 | passed | specs/admin-console/spec.md | 执行清理 - **WHEN** 带 --apply 运行 - **THEN** 先备份数据库并打印备份路径，再按规则移除测试频道（含其运行、日报、素材文件）与测试用户；保留 admin 与安全频道 | Cleanup apply test backs up and removes test records/files while retaining real data;previous327 suite (revalidated by current333 suite) pass. |
| A51 | passed | specs/admin-console/spec.md | 规则边界 - **WHEN** 清理执行 - **THEN** 名称不以「生产验收」开头的频道、有密码的 admin、以及安全频道的数据都不受影响 | Cleanup test checks production-acceptance prefix boundary, password admin and safe channel retention. |
| A52 | passed | specs/admin-console/spec.md | 分组结构 - **WHEN** 管理员打开后台任意页面 - **THEN** 侧栏只有两个分组：数据（频道、日报、运行记录、用户）与配置（模型、技能、设置）；总览作为首页入口不在分组内 | NAV has exactly data/config groups, no connector entry; extra invite/agent/pending/audit maintained by existing complete-modules requirements. Overview title/home remains. |
| A53 | passed | specs/admin-console/spec.md | 用邮箱或昵称登录 - **WHEN** 客户端用已注册的邮箱或昵称与正确密码提交登录 - **THEN** 两者都能返回会话凭证 | Nickname/email login tests pass; independent mobile credential login200. |
| A54 | passed | specs/admin-console/spec.md | 客户端自助注册 - **WHEN** 客户端用有效邀请码提交齐全字段 - **THEN** 返回 201 与会话凭证，该邀请码随即失效 | Invitation registration201 consumes code and returns session; account/contract tests pass. |
| A55 | passed | specs/admin-console/spec.md | 错误凭据仍不泄露账号存在性 - **WHEN** 用不存在的标识或错误密码登录 - **THEN** 两种情况返回相同的 401，不提示是标识还是密码错误 | Same401 nonexistent account/wrong password tests pass. |
| A56 | passed | specs/admin-console/spec.md | 后台创建账号不变 - **WHEN** 管理员在后台创建用户 - **THEN** 与之前行为一致，新账号默认为 free | Repaired: admin/api/users explicitly passes DEFAULT_TIER free, preserving low-level bootstrap default. Independent HTTP creates with omitted tier and injected admin both201 but stored free /tmp/collector-independent-reverify.log:2; SSR default free unchanged. |
| A57 | passed | specs/admin-console/spec.md | cursor 不泄漏已删数据 - **WHEN** 某频道被软删除后客户端轮询 `/cursor` - **THEN** 该频道的日报与频道变更都不出现 | Cursor deleted channel exclusion test passes. |
| A58 | passed | specs/admin-console/spec.md | 订阅频道共用日报端点 - **WHEN** 客户端读取订阅频道的日报 - **THEN** `/briefs`、`/channels/:id/briefs`、`/briefs/:id` 与 `/cursor` 都与自建频道走同一批端点并返回同一份服务端产出的日报 | Shared published subscription briefs endpoint tests pass, same server Brief rather than duplicate generation. |
| A59 | passed | specs/admin-console/spec.md | 日报与运行端点对已删频道 404 - **WHEN** 用已删除频道的日报或运行 id 调用 detail/items/ask/regenerate/retry/resume 或作为 follows 来源 - **THEN** 一律 404，且不产生新运行或新频道 | Deleted channel brief/run endpoints and follow source404 regression tests pass. |
| A60 | passed | specs/admin-console/spec.md | 全量日报一次取回 - **WHEN** 客户端请求 `GET /api/v1/briefs?cursor=&limit=` - **THEN** 跨频道按发布时间倒序返回，同一毫秒内以 id 兜底排序，深分页不重复不遗漏，每条含频道名与类型 | Cross-channel briefs sort/tiebreak/deep pagination contract test passes. |
| A61 | passed | specs/admin-console/spec.md | 负游标不返回数据 - **WHEN** cursor 为负数 - **THEN** 从第 0 条开始返回，且 `nextCursor` 永不为负 | Negative cursor clamp and nonnegative nextCursor tests pass. |
| A62 | passed | specs/admin-console/spec.md | Ask 返回引用素材 - **WHEN** 客户端发起 Ask - **THEN** 响应含 `citedItemIds`，指向本期实际素材，客户端可渲染引用卡 | Ask citedItemIds resolves actual this-Brief material; contract test passes. |
| A63 | passed | specs/admin-console/spec.md | 采集 Skill 可枚举且无凭证 - **WHEN** 客户端请求 `GET /api/v1/collector-skills` - **THEN** 返回可用 Skill 的 id、name、description 与可用状态，不含脚本或凭据；频道提交不存在/停用/未批准的 Skill 返回明确错误 | Skill enum safe metadata/available and invalid Skill rejection tests pass; read listCollectorSkills/qualification. |
| A64 | passed | specs/admin-console/spec.md | 字段风格统一 - **WHEN** 客户端解析 `/cursor` 与 `/ask` 历史 - **THEN** 字段为 camelCase、布尔而非 0/1，与主体端点一致 | DTO conversion camelCase/Boolean and cursor/ask tests pass; source channel uses Boolean. |
| A65 | passed | specs/admin-console/spec.md | 非法 JSON - **WHEN** 客户端向任意 JSON 端点发送无法解析的请求体 - **THEN** 返回 `400 invalid_input`，不返回 500，且不产生任何副作用 | Malformed JSON admin/mobile returns400/no side effect tests pass. |
| A66 | passed | specs/admin-console/spec.md | 限流可预期 - **WHEN** 登录被限流 - **THEN** 返回 `429 too_many_attempts`，`Retry-After` 头与响应体 `retryAfterSeconds` 均为窗口剩余秒数 | Rate-limit429/Retry-After body header test passes. |
| A67 | passed | specs/admin-console/spec.md | 频道不重复触发 - **WHEN** 某频道已有排队/采集/写作中的运行时再次触发 - **THEN** 返回 `409 busy`，运行总数不变 | Busy409 existing active-run no new row test passes. |
| A68 | passed | specs/admin-console/spec.md | 并发触发同一个频道 - **WHEN** 同一频道在短时间内被并发触发多次 - **THEN** 只有 1 个运行入队，其余返回 busy；运行总数等于成功次数而非触发次数 | Concurrent same-channel starts exactly1 success test passes. |
| A69 | passed | specs/admin-console/spec.md | 调度器去重 - **WHEN** 调度器在同一分钟内对同一频道重复入队 - **THEN** 只在事务内成功一次，不产生两个计划运行 | Scheduler same-minute transactional dedupe test passes. |
| A70 | passed | specs/admin-console/spec.md | 检查与入队不再分离 - **WHEN** 查看触发路径 - **THEN** 「是否已有活跃运行」的判断与 `createRun` 在同一个写事务内，路由层不做前置检查 | makeRunEngine.start BEGIN IMMEDIATE includes active check/createRun; no route precheck; source inspected. |
| A71 | passed | specs/admin-console/spec.md | 修改时区 - **WHEN** 管理员在设置页把时区改为合法 IANA 名（如 `Asia/Tokyo`）并保存 - **THEN** 该值持久化为字符串；调度器下一轮即按新时区判断到点，无需重启 | Settings string timeZone save/reject test passes; scheduler reads effective setting each tick. |
| A72 | passed | specs/admin-console/spec.md | 时区影响触发时刻 - **WHEN** 频道时间表配置为 `08:00` 且时区为 `Asia/Tokyo` - **THEN** 在北京时间 07:00 即到点，而不是 08:00 | Explicit scheduleKey/dueChannels Tokyo timezone tests pass, correct instant conversion. |
| A73 | passed | specs/admin-console/spec.md | 非法时区被拒绝 - **WHEN** 提交无法被 `Intl.DateTimeFormat` 解析的时区名 - **THEN** 保存被拒绝并提示，调度继续使用上一个有效值（或默认 `Asia/Shanghai`），不会停摆 | Invalid timezone save rejected test and default fallback retained. |
| A74 | passed | specs/admin-console/spec.md | 界面显示当前值 - **WHEN** 打开设置页或频道编辑器 - **THEN** 显示的是当前配置的时区，不是硬编码文本 | currentTimeZone reads settings for editor/settings display; screenshot shows current value; admin test passes. |
| A75 | passed | specs/admin-console/spec.md | 删除自己的频道 - **WHEN** 客户端 `DELETE /api/v1/channels/:id` - **THEN** 频道被软删除，返回 `200 { id, deleted: true }`；随后列表、详情、日报、运行、cursor 都不再出现该频道 | Mobile own channel soft-delete200 and hidden endpoints contract test passes. |
| A76 | passed | specs/admin-console/spec.md | 不能删别人的或运行中的 - **WHEN** 删除不属于自己的频道、已删除的频道、或存在未结束运行的频道 - **THEN** 分别返回 404、404、409，且不产生任何变更 | Other-user/busy/already-deleted delete404/409 tests pass. |
| A77 | passed | specs/admin-console/spec.md | 历史数据保留 - **WHEN** 频道被手机端删除后 - **THEN** 其日报、运行、素材记录仍在库中（软删除），可被审计，不会级联清空 | Soft-delete Item/Brief/Run history retention tests pass. |
| A78 | passed | specs/admin-console/spec.md | 读取时区 - **WHEN** 客户端 `GET /api/v1/settings` - **THEN** 返回 `{ timeZone }`，为当前生效时区；配置缺失或非法时返回 `Asia/Shanghai` | Settings endpoint current timezone only test passes. |
| A79 | passed | specs/admin-console/spec.md | 设置只读且最小 - **WHEN** 客户端调用 `GET /api/v1/settings` - **THEN** 只返回客户端需要的只读项，不暴露并发上限等管理端参数，也不提供写接口 | Settings read-only minimal exposes no concurrency config, existing API test passes. |
| A80 | passed | specs/admin-console/spec.md | 一期真实发布 - **WHEN** 使用生产配置触发验收 Channel 的 Run - **THEN** Run 为 published，Brief 可通过 Bearer API 读取，其 sections 的 itemIds 均可读取 Item 原文，管理员页可见同一 Channel/Run | Explicitly authorized tempDB evidence, no production modifications: real cursor/auto published Run/Brief with actual Item/body/sections refs from /tmp/collector-real-model-RThlsm/db.sqlite. Prior independent full API/admin consistency checks and current repaired-server Brief/rawItem200 repeat /tmp/collector-independent-reverify.log:5. No claim of deployed news Skill or production restart. |
| A81 | passed | specs/admin-console/spec.md | 管理员公开频道 - **WHEN** 管理员在频道页把某个频道设为公开或取消公开 - **THEN** 公开状态持久化，只有公开频道出现在可订阅列表中，私有频道对非创建者不可见 | Admin publication filter/visibility/subscriber tests pass; source published write and private access checks inspected. |
| A82 | passed | specs/admin-console/spec.md | 订阅幂等 - **WHEN** 用户对同一已公开频道重复发起订阅 - **THEN** 返回现有订阅而不是创建第二条记录；订阅项带用户自选颜色 | Subscription idempotent and color relation tests pass, one row unique user/channel. |
| A83 | passed | specs/admin-console/spec.md | 订阅者只能改颜色 - **WHEN** 订阅者提交除颜色以外的字段（提示词、口吻、时间表、连接器）修改订阅 - **THEN** 这些字段被拒绝或忽略，订阅项只有颜色发生变化 | Subscriber edit restricted to color; no source/prompt/schedule modification, tests pass (connector wording now collectorSkillIds). |
| A84 | passed | specs/admin-console/spec.md | 一份日报发给所有订阅者 - **WHEN** 一个有多名订阅者的公开频道按时间表到点 - **THEN** 服务端只产生一期运行与一份日报，全部订阅者读到同一份，订阅人数不增加运行次数 | Schedule one run per public channel, subscribers read same Brief; subscription and scheduler tests pass. |
| A85 | passed | specs/admin-console/spec.md | 取消订阅立即不可见 - **WHEN** 用户取消对某频道的订阅 - **THEN** 该频道立即从列表、详情、日报与 cursor 中消失，频道本身及其已发布日报不被删除 | Unsubscribe removes visible relation immediately without deleting channel or Brief; API subscription tests pass. |
| A86 | passed | specs/admin-console/spec.md | fork 后自动取消订阅 - **WHEN** 订阅者把订阅频道 fork 成自己的频道 - **THEN** 复制提示词、口吻、时间表与连接器生成自建频道，原频道不变，同时原订阅被自动取消 | forkChannel copies prompt/tone/schedule/collectorSkillIds and removes subscription transactionally. New approved Skill binding supersedes obsolete connector copy wording; tests pass. |
| A87 | passed | specs/admin-console/spec.md | 订阅者不能写频道 - **WHEN** 订阅者尝试 `PATCH` 订阅频道、触发其运行或删除它 - **THEN** 请求返回 403 或 409 且不产生任何变更 | Subscription channel PATCH/run/delete forbidden tests pass, no changes. |
| A88 | passed | specs/admin-console/spec.md | 发现可订阅频道 - **WHEN** 客户端请求 `GET /api/v1/channels?discover=1` - **THEN** 返回全部已公开频道（含自己创建的），每条带 `subscribed` 布尔与 `subscriptionColor`，未公开频道不出现 | discover returns public channels with subscribed Boolean and subscriptionColor; contract tests pass. |
| A89 | passed | specs/admin-console/spec.md | 默认列表只含自己的与已订阅的 - **WHEN** 客户端请求 `GET /api/v1/channels` - **THEN** 只返回自己创建或已订阅的频道，订阅频道带订阅关系标识与 `subscriptionColor`，可与自建频道区分 | Default list user owned/subscribed only with relation metadata; subscription API tests pass. |
| A90 | passed | specs/admin-console/spec.md | 管理员频道页展示公开与订阅 - **WHEN** 管理员打开频道页 - **THEN** 可按「全部 / 已公开 / 私有」筛选，每行显示公开状态与订阅人数，不再有「预设」类型 | Admin publication filters/all/private, status and subscriber counts; no preset kind; existing UI tests pass. |
| A91 | passed | specs/admin-console/spec.md | 集中验证订阅行为 - **WHEN** 提交本节实现 - **THEN** 新增的订阅、取消、fork、discover 与迁移测试与既有测试一起通过 | Current full333 suite includes subscription/unsubscribe/fork/discover/migration tests all passed0skipped; source changes repair validation without replacing subscription semantics. |
| A92 | passed | specs/admin-console/spec.md | 存量预设迁移 - **WHEN** 服务启动并执行迁移 - **THEN** 每个 `kind='preset'` 频道变成普通频道，`published=1`、`enabled=0`，此后任何接口都不再返回 `preset` 这一 kind | migratePresets transaction channel/published1/enabled0; source read and dedicated migration test passes. |
| A93 | passed | specs/admin-console/spec.md | 旧入口下线 - **WHEN** 客户端调用 `GET /api/v1/presets` 或 `POST /api/v1/presets/:id/instantiate`，或管理员打开旧预设页 - **THEN** 预设接口不再提供（404 或明确下线），频道页的「实例化」按钮移除，旧 `/admin/presets` 继续重定向到频道页 | Preset endpoints retired; old admin presets redirect channel; tested existing subscription migration suite. |
| A94 | passed | specs/admin-console/spec.md | 生成并只显示一次 - **WHEN** 管理员选择一个 tier 并生成邀请码 - **THEN** 响应中给出完整码值，列表随后只显示前缀与状态 | Invite full value generation only once, list prefixes/status test passes. |
| A95 | passed | specs/admin-console/spec.md | 不能生成 admin 码 - **WHEN** 提交 tier 为 admin 或未声明的值 - **THEN** 请求被拒绝并给出明确错误，不创建记录 | Only free/ultra invite tiers, admin/unknown rejected; membership tests pass. |
| A96 | passed | specs/admin-console/spec.md | 作废未使用的码 - **WHEN** 管理员作废一个未使用的邀请码 - **THEN** 状态变为已作废，之后用它注册被拒，审计留下记录 | Unused code revoke blocks registration with audit; invitation tests pass. |
| A97 | passed | specs/admin-console/spec.md | 看到 tier 与邮箱 - **WHEN** 管理员打开用户页 - **THEN** 每行显示 tier、邮箱与自有频道数 | User page tier/email/owned count displayed; source page and account rendering tests pass; hashes excluded. |
| A98 | passed | specs/admin-console/spec.md | 修改 tier 立即生效 - **WHEN** 管理员把某用户改为 ultra - **THEN** 该用户立刻可以创建第 2 到第 10 个频道，且获得日报配图能力位 | setUserTier immediate capabilities/quota tests free1/ultra10/admin-unlimited and images supported pass. |
| A99 | passed | specs/admin-console/spec.md | 读取本人信息 - **WHEN** 已登录用户请求自己的信息 - **THEN** 返回昵称、tier、邮箱、头像 URL 与能力字段，不含任何哈希 | Me profile nickname/tier/email/avatar/capabilities no hash API contract test passes. |
| A100 | passed | specs/admin-console/spec.md | 上传与读取头像 - **WHEN** 用户上传合法图片，随后读取该头像 - **THEN** 返回该图片；从未上传过则返回 404 | Avatar magic/type save+read/unset404 tests pass. |
| A101 | passed | specs/admin-console/spec.md | 拒绝非法上传 - **WHEN** 上传非图片或超过大小限制的文件 - **THEN** 返回 400 且文件不落盘 | Avatar nonimage/oversize rejected without writing and generated safe filename tests pass. |

## 检查

| Agent 报告的检查 | 结果 | 执行与证据 |
| --- | --- | --- |
| Current full regression node --test test/*.test.mjs | passed | Read /tmp/collector-repair-full-suite-retry.log full333 passed0failed0skipped, and final focusedHTTP/KPI11 passed0failed0skipped /tmp/collector-repair-final-focused.log. Current relevant code freshness checked. |
| Independent temporaryDB HTTP/domain/Chromium five-fix recheck | passed | node /tmp/collector-independent-reverify.mjs exit0 from /var/lib/dsh/reach-news; /tmp/collector-independent-reverify.log. Both legacy fields rejected across boundaries; accounts free; pause reason retained; real KPI +100.0%/zero-base; desktop1440/mobile390 nav open-close aria/visibility/no overflow. All child browser/server closed. |
| Independent git diff --check | passed | Executed /var/lib/dsh/reach-news exit0; verifier made no source/doc/spec edits. |
| Reused actual sandbox/network and real-model evidence | passed | Collector model/sandbox unchanged: previous actual namespace attack suite and independent /tmp/collector-independent-egress.log HTTPS200/577B with loopback/metadata/IPv6 denied. /tmp/collector-real-model-auto-fixed.log real cursor/auto published with read_skill/shell/submit/writer/publish. Current333 suite also covers sandbox. Credentials/prod untouched. |
| Real published evidence API/admin and visual regression | passed | Current temp-clone original real Brief/rawItem200 checked; prior matching admin Channel/Run/Brief200 remains applicable. Read repaired1440/390 screenshots and visual log; independently exercised new responsive nav. No production restart/deploy. |

### Builder 报告的证据

以下为 Builder 报告，不等同于 Runtime 检查凭据或独立验收结果。

- node --test test/*.test.mjs: passed — 333/333,0failed0skip,exit0；/tmp/collector-repair-full-suite-retry.log。末次mobile空草稿暂停原因修正后针对HTTP/KPI11/11通过/tmp/collector-repair-final-focused.log；git diff --check exit0。
- 真实Chromium手机/桌面修复验收: passed — /tmp/collector-repair-visual-retry.log：1440桌面可见、390默认收起/展开/收起交互通过，overflow false，4真实变化率含+100.0%和零基数不可计算；截图已读。
- 保留有效真实模型/采集安全证据: passed — 原真实cursor/auto采集发布/tmp/collector-real-model-auto-fixed.log，独立复核A80临时clone Bearer/raw/admin200，原独立验收96条通过证据保留；实现安全路径未改。
- 已知限制: 未部署、未重启生产；用户尚未提供真实新闻采集Skill，切换将暂停无Skill旧频道。
- 已知限制: RLIMIT+watchdog非硬cgroup/磁盘配额；HTTPS CONNECT不解密路径。
- 已知限制: 模型cursor/auto仅临时测试配置，生产LLM尚未切换。

## 阻塞项

- **user**: Verification passed; user acceptance is required before Archive. — next: `await-user`

## 风险与跳过的工作

- No actual user news Skills supplied or installed; example.com package is test-only and must not be presented as production news coverage.
- Resource controls are RLIMIT plus100ms sampling, not hard aggregate cgroup/VM/disk quotas; approved scripts remain administrator-trusted.
- HTTPS CONNECT enforces host/IP/port without decrypting content.
- Real-model gateway may transiently interrupt; single successful run is not stability SLA.
- Production deployment, real Skill onboarding, Git commit and restart not performed. A80 used explicitly authorized temporary real-model evidence.

## 之前的迭代

| 目标周期 | 迭代 | 尝试 | 结果 | 未解决项 | 摘要 | 完成时间 |
| ---: | ---: | ---: | --- | --- | --- | --- |
| 1 | 1 | 1 | fail | A10, A12, A30, A34, A56 | Independent verification of candidate collector-skills-sandbox:3: 96/101 passed, 5 failed (A10,A12,A30,A34,A56). Core Skill sandbox/real-model path works, but pause reason persistence, legacy expanded-field rejection, admin JSON default tier and two inherited UI criteria require Build repair. No implementation/spec/doc edits; no production restart or DB access. | 2026-11-28T02:15:05.213Z |
| 1 | 2 | 1 | pass | — | Independent verification of candidate collector-skills-sandbox:5: all101 acceptance items passed. Previously failed A10,A12,A30,A34,A56 independently reproduced as repaired on temporary DB and actual Chromium; other96 covered with still-valid source/evidence and current333 regression. No implementation/spec/doc edits or production DB/restart. Await explicit user result acceptance; not accepted or archived. | 2026-11-28T02:51:32.335Z |



## 结论

Independent verification of candidate collector-skills-sandbox:5: all101 acceptance items passed. Previously failed A10,A12,A30,A34,A56 independently reproduced as repaired on temporary DB and actual Chromium; other96 covered with still-valid source/evidence and current333 regression. No implementation/spec/doc edits or production DB/restart. Await explicit user result acceptance; not accepted or archived.
