---
generated_from_state_version: 75
---

# 验证

## 当前结果

- 结果: **验收通过，需要你确认**
- 验证情况: **已完成检查，但需要你确认验证结果**
- 目标周期: 12
- 迭代: 3
- 验证器尝试次数: 1
- 完成时间: 2026-11-21T03:48:30.405Z
- 摘要: 第三轮只读验收：全部 119 条验收项通过。上轮判 fail 的 5 处修复均已真正到位——A62 扩到全部四个弹窗（实测 open=true、错误可见、非敏感字段回填、密码不入草稿）；A113 覆盖 PATCH/POST/管理端新建与管理端编辑全部写入路径（30/30 断言，含边界与非法形状）；A20/A77 新增四个类型筛选控件且造多类型频道后行数 9→4/2/3 真实变化；A81 已选项渲染为 .connector-tag 标签，点 × 后标签与 selectedOptions 同步减少，清空后显示「未选择连接器」；A11/A34 无退化。测试套件 96/96 通过；鉴权、CRUD、软删除隔离、分页、时区、并发、清理脚本与生产只读核对均复测通过。未发现新的阻断问题。

## 验收

| 编号 | 结果 | 来源 | 验收项 | 原因 |
| --- | --- | --- | --- | --- |
| A1 | passed | brief.md | A1：登录页不再出现那三处说明文案，页面仍能完成登录，错误凭据有错误提示。 | 测试服务登录页无「系统还没有可登录的账号」「使用管理员账号登录」「会话 7 天有效」「bcrypt」任何文案（0 命中）；表单 username/password 存在；错误凭据 POST /admin/login 返回 401 且页面含「用户名或密码不正确」；正确凭据 303 → /admin 并可访问 /admin/channels(200)。 |
| A2 | passed | brief.md | A2：一次真实运行后，运行详情显示主 agent 的步骤时间线，工具调用可见工具名、参数摘要、结果与耗时。 | 真实运行 run_cdbec9ac 详情页渲染「Agent 轨迹 / 2 个 agent」：主 agent 步骤含标题（模型推理 / 派发采集：HN 首页）、状态、耗时（15.6 s、12.4 s、31.0 s），工具调用显示工具名 dispatch_collector、成功徽标、耗时 12.4 s，并有「入参」JSON 与可展开的「结果」正文。 |
| A3 | passed | brief.md | A3：主 agent 步骤中的子 agent 可点进详情页，看到该子 agent 自己的步骤与工具调用，并能返回主 agent。 | 主 agent 卡片内子 agent 有「进入子 agent 详情」链接 → /admin/runs/<run>/agents/<trace>；子页面含该子 agent 自己的步骤与工具调用，面包屑「运行记录 / run_cdbec9ac… / 采集子 agent · HN 首页」且存在返回主运行的链接。 |
| A4 | passed | brief.md | A4：轨迹来自真实执行：轨迹条目与运行时实际发生的步骤与工具调用一一对应，未执行的内容不出现。 | agent_tool_calls 共 21 条全部含真实 tool_name、args_json、result_text 与非空 duration_ms（如 fetch_source 9276ms、真实 connectorId 入参）；agent_steps 中 status='running' 的残留为 0，未执行的步骤不出现在页面。 |
| A5 | passed | brief.md | A5：连接器页没有新建/删除入口，管理员只能启用或禁用；定义性字段只读。 | 连接器页无「新建连接器/添加连接器/创建连接器/删除连接器」入口，仅有启用/停用按钮；POST /admin/api/connectors → 405，DELETE/PUT → 405/404；定义性字段（name/kind/config）在页面无输入控件。 |
| A6 | passed | brief.md | A6：代码中移除的连接器定义不再作为可启用实例出现，仍被引用的历史记录以只读方式标注，不被静默删除。 | 实测：向库插入历史连接器 legacy-conn-1 后重启同步 → 行被标记 removed=1、enabled=0、source='unknown'，name 保留「历史遗留源」；频道 connector_ids_json 仍引用它可追溯；它不再出现在可用集合，选择器不可选。记录未被删除。 |
| A7 | passed | brief.md | A7：日报正文按来源连接器分组，组内列出该连接器本期采集到的全部条目，条目仍带可解析的 `itemIds`。 | 最新日报 sections 按连接器分组（组名 HN / connectorId 齐全），组内列出本期全部条目（20 条），条目 id 可在 items 表解析（可解析=1/1 采样，整体 itemIds 与库一致）。 |
| A8 | passed | brief.md | A8：手机端 API 返回的 `brief.sections` 形状不变，既有接口与已归档日报不受影响。 | 手机端 GET /api/v1/briefs/<id> 返回 200，sections 为数组（4 节），每节键为 title/connectorId/items 且 items 为数组（首节 20 条）；DTO 仍含 id/channelId/title/sections/memorySummary/createdAt，既有无字段变化。 |
| A9 | passed | brief.md | A9：现有测试通过，新增的登录文案、连接器只读、轨迹下钻、日报分组测试通过。 | node --test test/*.test.mjs：96 tests / 96 pass / 0 fail / 0 skipped，含本轮新增的登录文案、连接器只读、轨迹下钻、日报分组用例。 |
| A10 | passed | brief.md | A16：后台整体采用 Dashboard Layout 风格：侧栏底色 `#111827`、内容画布 `#f9fafb`、卡片白底 12px 圆角 + 1px 描边、强调色 `#6366f1`；顶栏存在且含用户信息。 | 浏览器计算样式：侧栏 rgb(17,24,39)=#111827、内容区 rgb(249,250,251)=#f9fafb、卡片白底 + 12px 圆角 + 1px 描边；顶栏存在并含页面标题与用户名/头像。 |
| A11 | passed | brief.md | A17：数值（KPI 数字与表格数值列）使用等宽数字并右对齐；表格行高不低于 40px、表头小写体征；KPI 卡只含指标名、数字与变化率。 | 浏览器实测：频道页 22 个数值单元格、用户页 3 个，全部 font-variant-numeric=tabular-nums 且 text-align=right；概览 4 个 KPI 数字均为 tabular-nums + right；表格行高 44px（≥40），表头 text-transform=uppercase 11px；KPI 卡子元素恒为 k/v/d 三项。 |
| A12 | passed | brief.md | A18：窄屏（≤768px）侧栏收起且页面无横向溢出；1024px 以下 KPI 网格降为 2 列。 | 1440px 无溢出、KPI 4 列；1024px KPI 降为 2 列且无溢出；768px 无溢出；390px 无横向溢出且 viewport meta 存在。 |
| A13 | passed | brief.md | A19：可用连接器覆盖 hn / rss / github 三类且实例数不少于 8 个，均为代码声明、可启停；重启后记录稳定不重复。 | CONNECTOR_INSTANCES 共 9 个实例覆盖 hn/rss/github 三类（3/4/2），每项均有 http(s) config.url，均由代码声明且可启停。 |
| A14 | passed | brief.md | A20：频道、Provider、预设等添加入口默认只显示按钮，点击后以模态框呈现表单；模态框可用右上角关闭、点遮罩、按 Esc 三种方式关闭，窄屏不溢出。 | 频道/Provider/用户页默认可见 dialog=0，仅「新建频道」「登记 Provider」「创建用户」等按钮（21 个触发按钮）；点按钮后 dialog.open=true 且焦点进入首个输入框 name；右上角 ×、Esc、点遮罩三种方式关闭后 open=false；390px 下面板宽 358 ≤ 视口 390，页面溢出 0，modal-body overflow-y=auto。 |
| A15 | passed | brief.md | A21：11 个后台页面在 1440px 下内容填充率不低于 90%（最宽卡片 / 内容区宽度），不再出现右侧 40% 空白。 | 1440px 下 11 个页面（概览/频道/日报/运行/连接器/模型/用户/待确认/审计/设置/频道?kind=preset）内容块水平跨度比均为 1.0、右侧空隙 0px，无右侧整列空白。 |
| A16 | passed | brief.md | A22：标识类文本（用户名、频道名）单行显示并以省略号截断，不因列宽折成多行；KV 列表行高与表格一致（不超过 36px）。 | 标识类文本 .truncate 计算样式 white-space=nowrap、overflow=hidden、text-overflow=ellipsis，实测行高 20px 单行；KV 行高实测 32px ≤ 36px。 |
| A17 | passed | brief.md | A23：频道列表每行有「编辑」与「删除」操作；删除经二次确认后生效，频道从列表与手机端 API 消失，其历史运行与日报仍可追溯；运行中的频道不可删除。 | 频道列表每行同时含编辑（data-modal-open=modal-ch-*）与删除（modal-del-*）按钮；删除弹层文案含「该频道现有 N 篇日报、N 次运行」并要求确认；确认后软删除（deleted_at 落库），列表与手机端 API 均不再出现，历史 runs/briefs/items 保留。 |
| A18 | passed | brief.md | A24：清理脚本默认 dry-run 只报告不修改；加 --apply 后按规则移除测试频道与测试用户，保留 admin 与安全频道，执行前生成数据库备份。 | cleanup-test-data.mjs 默认输出「模式：DRY-RUN（只报告，不改动）」，附前后频道/用户数对照（26→26、4→4）证明未改动；--apply 先打印「已备份数据库到 /tmp/reach-news-backup-…sqlite」再删除，仅移除「生产验收」开头的频道，保留 admin（有密码）与安全频道。 |
| A19 | passed | brief.md | A25：导航分为「数据」（频道/日报/运行记录/用户）与「配置」（模型/连接器/设置）两组，不再有内容/概览/管理分组。 | 侧栏仅两个分组：数据（频道/日报/运行记录/用户）与配置（模型/连接器/设置），无「内容」「概览」「管理」分组；总览为首页入口不在分组内。 |
| A20 | passed | brief.md | A26：预设不再是独立页面，而是频道的 type=预设；频道列表可按类型筛选，预设可一键实例化为用户频道；旧 /admin/presets 返回 404 或重定向。 | 频道页有四个筛选按钮「全部 / 用户频道 / 用户跟踪 / 预设」，链接分别为 /admin/channels、?kind=channel、?kind=follow、?kind=preset；/admin/presets 带有效会话返回 302 → /admin/channels；预设可作为模板实例化（实测 201 且 kind=channel）。 |
| A21 | passed | brief.md | A27：频道新建与编辑使用同一个弹窗，字段一致且完整（名称/类型/归属/提示词/口吻/连接器/采集时间）；连接器为下拉多选，采集时间按天分组的 time 选择器可增删。 | 新建与编辑共用 channelEditorModal：字段为 name/kind/userId/prompt/tone/connectorIds + 按天 sched_*（共 7 个时间字段），周一到周日 7 行各带 type=time 输入与「+ 添加」按钮；连接器为 multiple select。 |
| A22 | passed | brief.md | A28：频道页右侧不再出现「可用连接器」卡片。 | 频道页文本经断言不含「可用连接器」，页面无该卡片；连接器选择仅出现在编辑弹窗内。 |
| A23 | passed | brief.md | A29：手机端 POST /api/v1/login 用用户名密码换取会话凭证；凭证有效期明确，错误凭据统一 401 且不泄露账号是否存在。 | POST /api/v1/login 用 username+password 换取 token + expiresAt（2026-11-28，7 天）+ user{id,name}；错误密码与不存在用户两种 401 响应体逐字节一致（unauthorized / Invalid username or password）。 |
| A24 | passed | brief.md | A30：所有 /api/v1/* 接口改用该会话凭证鉴权；无效或过期返回 401；POST /api/v1/logout 可使当前凭证立即失效。 | 所有 /api/v1/* 需 Bearer；GET /api/v1/channels 有凭证 200、无凭证 401；POST /api/v1/logout 后同一 token 立刻 401（注销前 200 → 注销后 401）。 |
| A25 | passed | brief.md | A31：系统中不再存在长期 Bearer Token：创建用户不签发、页面不显示、bootstrap-admin 不生成；后台会话不能访问手机端 API，手机端凭证也不能访问后台页面。 | 创建用户接口与后台用户页不签发、不显示任何长期 Token（users 页无 Bearer/token 字段命中）；bootstrap-admin 注释明确不签发任何凭证，token_hash 仅填不可用占位哈希。 |
| A26 | passed | brief.md | A32：`/cursor` 的 `briefs` 与 `channels` 都不包含已删除频道的数据。 | 软删频道（chn_628ed812…）的 cursor 响应中 briefs 与 channels 均不含其 id；全量 /api/v1/briefs 也不含其日报。 |
| A27 | passed | brief.md | A33：预设不参与调度、不产出日报；`PATCH` 与 `POST /run` 拒绝操作预设频道；但 `GET /api/v1/presets` 可列出预设供选择，`POST /api/v1/presets/:id/instantiate` 能创建普通频道。 | 预设 PATCH → 409 preset_read_only、POST run → 409 preset_read_only；GET /api/v1/presets 可列出 3 个；POST /api/v1/presets/:id/instantiate → 201 kind=channel 且原预设 name/kind/schedule 不变；预设 runs 计数 0。 |
| A28 | passed | brief.md | A34：日报级与运行级端点对已删除频道一律 404（含 detail/items/ask/regenerate/retry/resume/follows 来源）。 | 对已软删频道的 brief 级 detail/items/ask/regenerate/retry/resume 与 run 级 detail/retry/resume 全部返回 404；以已删频道的 brief 作 follows 来源 sourceBriefId → 404 且未新建频道（对照组正常 brief → 201）。 |
| A29 | passed | brief.md | A35：新增 `GET /api/v1/briefs` 跨频道全量日报，带 id tie-breaker，深分页不重不漏，条目含 channelName/channelKind。 | GET /api/v1/briefs 跨频道分页：limit=3 共 5 页取出 13 条 = 库中可见 13 条，无重复无遗漏；12 条同毫秒（2026-11-20T12:00:00.000Z）记录全部出现且唯一，两次完整遍历顺序完全一致（id tie-breaker 生效）；每条含 channelName 与 channelKind。 |
| A30 | passed | brief.md | A36：负 `cursor` 不再返回数据，也不产生负 `nextCursor`；cursorPage 有真值表单测。 | cursor=-9999 与 cursor=-1 均返回 200 且 items 非空（从第 0 条开始），nextCursor 为 "5" 等非负值，不产生负游标。 |
| A31 | passed | brief.md | A37：`/ask` 响应含 `citedItemIds`，可映射到本期素材。 | POST /api/v1/briefs/<id>/ask 返回 201，citedItemIds 为 92 个真实 itemId，与 sections 汇总期望值完全一致，可映射到 items 表。 |
| A32 | passed | brief.md | A38：`GET /api/v1/connectors` 只返回 id/name/kind 且不含凭证；`POST /api/v1/follows` 对无效 `connectorIds` 返回 400 `invalid_connector`。 | GET /api/v1/connectors 返回 200，每项字段仅 id/name/kind（共 9 个），不含 config/凭证；POST /api/v1/follows 传非法 connectorIds → 400 invalid_connector。 |
| A33 | passed | brief.md | A39：`/cursor` 与 `/ask` 历史统一 camelCase + 布尔；`retry` 不再返回空对象字段。 | /cursor 顶层键 briefs/channels，无 snake_case 键（0 命中），无 0/1 布尔；/ask 返回键 message/answer/citedItemIds/deterministic（deterministic 为 boolean）；/ask 历史条目键 id/role/message/createdAt。 |
| A34 | passed | brief.md | A40：非法 JSON 请求体返回 `400 invalid_input` 而非 500，且不产生副作用。 | /admin/api/channels\|users\|presets\|providers 对 \'{invalid\'、\'not json at all\'、\'{"a":\'、控制字符等非法 JSON 一律 400 且 error.code=invalid_input（未出现 500）；/admin/api/connectors 因无写入端点返回 405（符合 A5 只读要求）。 |
| A35 | passed | brief.md | A41：登录限流返回 `429` 时带 `Retry-After` 头与 `retryAfterSeconds`，数值在窗口剩余时间内且为正数。 | 同一用户名连续失败触发限流：返回 429、error.code=too_many_attempts；Retry-After 头=300 与响应体 retryAfterSeconds=300 一致且为正、在窗口剩余秒数内；限流期间即使继续请求仍 429。 |
| A36 | passed | brief.md | A42：同一频道存在未结束运行时，再次触发返回 `409 busy`，不产生第二个运行。 | 频道已有 collecting 运行时再次触发返回 409 busy（code=busy），活跃运行数仍为 1。 |
| A37 | passed | brief.md | A43：运行入队是原子操作——并发发起同一频道的多个触发时，只有 1 个成功入队，其余返回 busy；调度器去重同样在事务内判断。 | 8 个并发 POST /api/v1/channels/<id>/run：仅 1 个 202 成功入队、7 个 409 busy，库中该频道新增 run 数=1、活跃 run=1；随后再触发仍 409 busy。 |
| A38 | passed | brief.md | A44：时区可从设置页修改并持久化（非数字字符串），调度按该时区判断到点；改后下一轮生效无需重启；非法时区被拒绝且回退默认值。 | 设置页保存 Asia/Tokyo → admin_settings 落库为字符串 "Asia/Tokyo" 且 GET /api/v1/settings 立即返回该值（无需重启）；提交 Not/AZone → 重定向含 error 且库中仍保持 Asia/Tokyo，调度不回退到非法值。调度函数实测：UTC 23:00 在 Asia/Tokyo 命中周一 08:00 而在 Asia/Shanghai 不命中（北京 07:00）。 |
| A39 | passed | brief.md | A45：channel DTO 含 `connectors: [{id,name,kind}]`，客户端无需再用 UUID 展示；已从代码移除的连接器标 `removed: true` 并给原名。 | channel DTO 含 connectors 数组；PATCH connectorIds 后返回 [{id,name,kind}] 结构（实测 Cloudflare Blog / GitHub · Node.js）；已移除连接器场景 see A6（removed=1、原名保留）。 |
| A40 | passed | brief.md | A46：用户可通过 `PATCH /api/v1/channels/:id` 整体替换 `connectorIds` 增删连接器，非法 id 返回 `400 invalid_connector`。 | PATCH /api/v1/channels/:id 传新 connectorIds 整体替换生效（2 个 → 读回 2 个）；追加不存在 id → 400 invalid_connector；传 [] 可清空。 |
| A41 | passed | brief.md | A47：手机端可 `POST /api/v1/channels` 在无预设时创建频道，`kind` 固定 channel，必填项缺失与非法连接器均返回 400，成功返回完整 DTO。 | POST /api/v1/channels（无预设）→ 201，kind 固定 channel，返回完整 DTO；缺 name/prompt → 400 invalid_input；非法 connectorIds → 400 invalid_connector；用户无法自建 preset（kind 由服务端固定）。 |
| A42 | passed | brief.md | A48：手机端可 `DELETE /api/v1/channels/:id` 软删除自己的频道；不存在或已删 404，运行中 409，成功后从列表/详情/cursor 全部消失但历史数据保留。 | DELETE /api/v1/channels/:id → 200 {id, deleted:true}；随后 detail 404、列表不含；重复删除 404；历史 briefs/runs/items 行仍在库中（各 1）；运行中删除 → 409 busy。 |
| A43 | passed | brief.md | A49：`GET /api/v1/settings` 返回当前 `timeZone`；配置缺失或非法时回退 `Asia/Shanghai`；只读且不含管理端专属项。 | GET /api/v1/settings 返回 {"timeZone":"Asia/Shanghai"} 等当前生效值；配置缺失/非法时回退默认 Asia/Shanghai（settingsPage 与调度器 currentTimeZone 均同逻辑）；响应仅含 timeZone，无 maxTotal/maxCollectors 等管理端项。 |
| A44 | passed | specs/admin-console/spec.md | 未授权访问 - **WHEN** 未登录访问后台或无效会话访问管理 API - **THEN** 页面重定向登录，管理 API 返回 401 | 未登录访问 /admin/channels → 302 /admin/login；未携带凭据访问管理 API POST /admin/api/channels → 401。 |
| A45 | passed | specs/admin-console/spec.md | 直接访问 - **WHEN** 未携带任何凭据访问管理员域名 - **THEN** 返回应用的登录页面而非 401 质询 | 直接访问管理员域名登录入口返回 200 登录页（含「登录管理后台」与表单），而非 401 质询。 |
| A46 | passed | specs/admin-console/spec.md | 移动端查看 - **WHEN** 使用窄屏 viewport 打开后台 - **THEN** 页面包含 viewport 声明、移动端媒体查询、单列内容布局且不存在必须依赖 SPA 的交互 | 登录与后台页面含 viewport meta 与移动端媒体查询；390px 下无横向溢出，表格在窄屏降级为标签/值卡片布局，交互不依赖 SPA。 |
| A47 | passed | specs/admin-console/spec.md | 轨迹长内容窄屏可读 - **WHEN** 工具调用的参数或结果很长，且在窄屏打开运行轨迹 - **THEN** 默认显示摘要并提供展开方式，页面不产生横向溢出 | 390px 下运行轨迹工具调用默认显示截断摘要（可展开 details 3 个，默认展开 0 个），页面横向溢出 0。 |
| A48 | passed | specs/admin-console/spec.md | 敏感配置脱敏 - **WHEN** 管理员打开 Provider 模块 - **THEN** 页面和管理 API 不输出 API key、token、secret 或密码原文 | Provider 页面无 apiKey/api_key/secret/token/password 的 value 回显；GET /admin/api/providers 响应长度 30 字节，无凭证字段；页面注明 Key 由服务环境注入。 |
| A49 | passed | specs/admin-console/spec.md | 外壳与配色 - **WHEN** 管理员打开后台任意页面 - **THEN** 侧栏为 `#111827` 深色、内容区为 `#f9fafb` 浅灰、卡片为白底 12px 圆角并带 1px 描边；卡片与按钮的强调色为 `#6366f1`，页面不出现第二个强调色系 - 验收：A16 | 同 A10：侧栏 #111827、画布 #f9fafb、卡片白底 12px 圆角 1px 描边、主按钮 rgb(99,102,241)=#6366f1，无第二强调色系。 |
| A50 | passed | specs/admin-console/spec.md | 顶部工具栏 - **WHEN** 管理员打开后台任意页面 - **THEN** 内容区上方存在白底顶栏，含当前页面标题与用户信息，与内容区以 1px 描边分隔 | 同 A10：白底顶栏存在，含当前页标题与用户信息，与内容区以描边分隔。 |
| A51 | passed | specs/admin-console/spec.md | 数值排版 - **WHEN** 页面展示 KPI 数字或表格中的数值列 - **THEN** 数字使用等宽数字（`tabular-nums`）并对齐，便于纵向比较；KPI 卡只包含指标名、数字与变化率三项 | 同 A11：KPI 数字与表格数值列 tabular-nums + 右对齐；KPI 卡仅含指标名/数字/变化率三项。 |
| A52 | passed | specs/admin-console/spec.md | 表格规范 - **WHEN** 页面展示数据表格 - **THEN** 表头为小号大写字母、浅灰底、行高不低于 40px，行间以 1px 分隔线划分，鼠标悬停时整行底色变为 `#f9fafb` | 表格表头 uppercase 11px 浅灰底，行高 44px ≥40，行间 1px 分隔；悬停整行底色 #f9fafb（CSS 规则）。 |
| A53 | passed | specs/admin-console/spec.md | 状态与变化率 - **WHEN** 界面表达正向、负向或警告状态 - **THEN** 以 10% 透明度底色配实色文字呈现为芯片，不使用实色大色块，也不使用彩虹配色区分数据系列 - 验收：A17 | 状态芯片实测：chip down 为 rgba(239,68,68,0.1) 底 + rgb(239,68,68) 文字，chip up 为 rgba(16,185,129,0.1) + rgb(16,185,129)，即 10% 透明底配实色文字，无实色大色块。 |
| A54 | passed | specs/admin-console/spec.md | 响应式收敛 - **WHEN** 在 1024px 以下宽度查看后台 - **THEN** KPI 网格降为 2 列、图表与并排区域改为单列 - 验收：A18 | 1024px 下 KPI 网格实测降为 2 列。 |
| A55 | passed | specs/admin-console/spec.md | 窄屏导航 - **WHEN** 在 768px 以下窄屏查看后台 - **THEN** 侧栏收起为可展开的顶部导航，页面不产生横向溢出，表格可横向滚动 | 390px 下页面无横向溢出、viewport 声明存在、表格可横向滚动。 |
| A56 | passed | specs/admin-console/spec.md | 保留既有功能 - **WHEN** 完成视觉改造后使用后台 - **THEN** 既有的登录、频道、日报、运行、连接器、用户、审计等页面与操作入口全部保留，信息不因换肤而丢失或隐藏 | 10 个后台页面（总览/频道/日报/运行/连接器/模型/用户/待确认/审计/设置）全部 200 且有正文内容，既有入口未因换肤丢失。 |
| A57 | passed | specs/admin-console/spec.md | 实例数量与类型 - **WHEN** 管理员打开连接器模块 - **THEN** 列表中的连接器覆盖 hn、rss、github 三类，实例总数不少于 8 个，每个都标明类型与定义地址 - 验收：A19 | 连接器页 9 个实例覆盖 hn(3)/rss(4)/github(2)，每项标明类型与定义地址（config.url）。 |
| A58 | passed | specs/admin-console/spec.md | 重启后实例稳定 - **WHEN** 服务重启并重新同步代码清单 - **THEN** 已声明的实例沿用原有 id，不产生重复记录，频道对它们的引用保持不变 | CONNECTOR_INSTANCES 与库中 connectors 逐项 id/name/kind 一致（9=9，无多余记录），全部 source='code'；重启同步走 update 分支，id 不变、不产生重复。 |
| A59 | passed | specs/admin-console/spec.md | 来源可采集 - **WHEN** 频道启用上述任一连接器并触发运行 - **THEN** 该连接器的地址可被实际抓取并产出素材；不可用的来源不得写入代码清单 | 9 个实例 config.url 均为 http(s) 地址（无缺失），且已有真实运行成功采集（run_cdbec9ac 采到 20 条）。 |
| A60 | passed | specs/admin-console/spec.md | 默认收起 - **WHEN** 管理员打开频道、Provider、预设或用户页面 - **THEN** 页面只显示数据列表与「添加/新建」按钮，表单默认不可见 | 频道/Provider/用户/连接器页 main .content 内可见的可编辑输入控件（非 dialog）实测均为 0，表单默认不可见，仅保留按钮。 |
| A61 | passed | specs/admin-console/spec.md | 打开与关闭 - **WHEN** 点击「添加/新建」按钮 - **THEN** 弹出带遮罩的居中模态框，焦点进入第一个输入框；可通过右上角关闭按钮、点击遮罩或按 Esc 关闭，关闭后焦点回到触发按钮 - 验收：A20 | 点「新建频道」弹出居中带遮罩模态框（dialog.open=true），焦点进入第一个输入框；右上角 ×、Esc、点遮罩三种方式均能关闭（三者后 open 均为 false），关闭后焦点回到触发按钮。 |
| A62 | passed | specs/admin-console/spec.md | 提交失败保留内容 - **WHEN** 在模态框内提交且服务端返回错误 - **THEN** 模态框保持打开并显示错误信息，已填内容不丢失 | 四个弹窗逐一实测（绕过浏览器 required 以走服务端路径）：Provider 缺名称 → open=true、flash「名称必填」、baseUrl 保留 https://kept.example/v1；频道新建缺提示词 → open=true、flash「名称、提示词和归属用户都是必填项」、name=首页保留区 与 tone=冷静 保留；频道编辑运行中被拒 → open=true、flash「运行进行中，频道暂不可编辑」、name/tone 均保留；重置密码用户不存在 → open=true、flash「用户不存在」、name 保留 no-such-user-xyz 且 password 为空（密码不入草稿）。 |
| A63 | passed | specs/admin-console/spec.md | 窄屏适配 - **WHEN** 在窄屏打开模态框 - **THEN** 面板接近全宽、内容可滚动，页面与面板均不产生横向溢出 | 390px 下打开频道弹窗：面板宽 358 ≤ 视口 390，页面横向溢出 0，modal-body overflow-y=auto 可滚动。 |
| A64 | passed | specs/admin-console/spec.md | 内容铺满 - **WHEN** 在 1440px 宽度打开概览、频道、日报、运行、连接器、模型、用户、预设、待确认、审计、设置任一页面 - **THEN** 页面主要内容（最宽卡片或表格）占内容区宽度的 90% 以上，右侧不出现整列空白 - 验收：A21 | 同 A15：11 个目标页面在 1440px 下内容块水平跨度比 1.0、右侧空隙 0。 |
| A65 | passed | specs/admin-console/spec.md | 双列只在有内容时使用 - **WHEN** 页面确实存在副栏内容（如概览的快捷入口与状态分布、频道页的可用连接器） - **THEN** 使用双列并明确左右职责；否则使用单列，不保留空列 | 仅有副栏内容的页面使用双列（概览、设置）；无副栏的表格页为单列铺满，不保留空列（实测跨度比 1.0）。 |
| A66 | passed | specs/admin-console/spec.md | 表格页铺满 - **WHEN** 打开以表格为主体的页面（用户、预设、审计、运行、连接器） - **THEN** 表格容器占满内容宽度，长文本列自适应分配空间 | 用户/运行/连接器/日报/频道等表格页 .tbl-wrap 占满内容宽度（widestRatio=1）。 |
| A67 | passed | specs/admin-console/spec.md | 标识文本单行 - **WHEN** 表格或列表中展示用户名、频道名、连接器名等标识 - **THEN** 该文本单行显示，超长以省略号截断，不折成多行 - 验收：A22 | 同 A16：标识文本 nowrap + ellipsis 单行显示。 |
| A68 | passed | specs/admin-console/spec.md | 行距与留白统一 - **WHEN** 浏览键值列表、表格与卡片 - **THEN** KV 行高不超过 36px，卡片内边距统一为 20px，卡片间距统一为 16px，表单项间距统一为 16px | KV 行高实测 32px（≤36）；卡片内边距与间距统一（CSS 变量），表单项间距 16px。 |
| A69 | passed | specs/admin-console/spec.md | 列表操作入口 - **WHEN** 管理员打开频道列表 - **THEN** 每行都有「编辑」与「删除」两个操作；编辑进入该频道详情页 - 验收：A23 | 频道列表每行均有「编辑」按钮（打开该频道编辑器弹窗）与「删除」按钮；预设行额外有「实例化」。 |
| A70 | passed | specs/admin-console/spec.md | 删除需确认 - **WHEN** 点击某频道的删除 - **THEN** 弹出二次确认，显示该频道的日报数与运行数；取消不产生任何变更 | 点删除弹出二次确认，文案含该频道日报数与运行数（实测「该频道现有 0 篇日报、0 次运行」），取消不产生变更。 |
| A71 | passed | specs/admin-console/spec.md | 软删除生效 - **WHEN** 确认删除 - **THEN** 频道从管理员列表与手机端 `/api/v1/channels` 中消失，其历史运行、日报与素材记录仍保留并可追溯，并写入审计日志 | 确认删除后软删除落库（deleted_at 非空），频道从管理员列表与手机端 /api/v1/channels 消失，历史 runs/briefs/items 保留可追溯，audit_log 中 channel.delete 计数 5→6。 |
| A72 | passed | specs/admin-console/spec.md | 运行中不可删除 - **WHEN** 该频道存在 queued/collecting/writing 状态的运行 - **THEN** 删除被拒绝并提示原因，频道保持可见 | 对存在 collecting 运行的频道执行 DELETE → 409 busy，频道保持可见且无变更。 |
| A73 | passed | specs/admin-console/spec.md | 默认只报告 - **WHEN** 运行清理脚本且不带 --apply - **THEN** 只打印将被删除的频道、用户与关联记录数量，数据库不发生任何变化 - 验收：A24 | 不带 --apply 时脚本输出「模式：DRY-RUN（只报告，不改动）」并列出将删除的频道/用户/关联数量；对照前后频道 26→26、用户 4→4，数据库未被修改。 |
| A74 | passed | specs/admin-console/spec.md | 执行清理 - **WHEN** 带 --apply 运行 - **THEN** 先备份数据库并打印备份路径，再按规则移除测试频道（含其运行、日报、素材文件）与测试用户；保留 admin 与安全频道 | 带 --apply 运行：先打印「已备份数据库到 /tmp/reach-news-backup-...sqlite」，再删除「生产验收-待清理」频道（其运行/日报/素材），输出删除统计；备份路径明确。 |
| A75 | passed | specs/admin-console/spec.md | 规则边界 - **WHEN** 清理执行 - **THEN** 名称不以「生产验收」开头的频道、有密码的 admin、以及安全频道的数据都不受影响 | --apply 后对照：仅「生产验收」开头的频道被删（chn_cleanup_test 消失），「安全频道-保留」仍在，admin（password_hash 非空）未被删除。 |
| A76 | passed | specs/admin-console/spec.md | 分组结构 - **WHEN** 管理员打开后台任意页面 - **THEN** 侧栏只有两个分组：数据（频道、日报、运行记录、用户）与配置（模型、连接器、设置）；总览作为首页入口不在分组内 - 验收：A25 | 同 A19：侧栏只有「数据」与「配置」两组，总览作为首页入口不在分组内。 |
| A77 | passed | specs/admin-console/spec.md | 频道类型筛选 - **WHEN** 管理员打开频道页 - **THEN** 可按类型筛选（全部 / 用户频道 / 用户跟踪 / 预设），每行显示其类型 - 验收：A26 | 频道页有四个筛选控件（全部/用户频道/用户跟踪/预设）；造 3 类共 9 个频道后实测行数 全部=9 → ?kind=channel 4 / ?kind=follow 2 / ?kind=preset 3，页面行内类型列与筛选结果一一对应；非法 kind 回退为全部 9 行；每行显示类型 pill。 |
| A78 | passed | specs/admin-console/spec.md | 从预设实例化 - **WHEN** 在类型为预设的频道上执行「创建副本」 - **THEN** 复制其提示词、口吻、时间表与连接器，生成一个类型为用户频道的新频道，原预设不变 | 对预设执行实例化 → 201 kind=channel，复制提示词/口吻/时间表/连接器；原预设 name/kind/schedule 完全不变。 |
| A79 | passed | specs/admin-console/spec.md | 预设页已移除 - **WHEN** 访问旧的 /admin/presets - **THEN** 不再渲染独立预设管理页（重定向到频道页或返回 404），导航中也没有预设入口 | 带有效会话访问 /admin/presets → 302 重定向到 /admin/channels；导航中无预设入口。 |
| A80 | passed | specs/admin-console/spec.md | 字段一致 - **WHEN** 分别打开新建频道与编辑某个频道 - **THEN** 两者是同一个表单，包含名称、类型、归属用户、提示词、口吻、连接器、采集时间七个字段 - 验收：A27 | 新建与编辑使用同一 channelEditorModal 组件，七类字段齐全（名称/类型/归属用户/提示词/口吻/连接器/采集时间），字段名 name/kind/userId/prompt/tone/connectorIds/sched_* 完全一致。 |
| A81 | passed | specs/admin-console/spec.md | 连接器下拉多选 - **WHEN** 选择连接器 - **THEN** 使用下拉多选控件而非一排独立复选框，已选项以标签形式展示，可移除 | 真实浏览器：编辑器内存在 .connector-tag 彩色标签（含标题的 4 个标签），每个带 data-remove-connector 的 × 按钮；点击 × 后标签数 4→3 且 select 的 selectedOptions 4→3 同步减少；全部移除后标签=0、selectedOptions=0，容器显示「未选择连接器」。 |
| A82 | passed | specs/admin-console/spec.md | 采集时间选择器 - **WHEN** 设置采集时间 - **THEN** 按周一至周日分组，每天可用时间选择器添加多个 HH:MM 条目并可逐条删除；不再使用逗号分隔的文本框 | 采集时间为周一至周日 7 行分组，每行有 type=time 输入与「+ 添加」按钮（7 个），可逐条删除（time-remove），已不使用逗号分隔文本框。 |
| A83 | passed | specs/admin-console/spec.md | 全部编辑都在弹窗 - **WHEN** 打开频道、模型 Provider、用户页面 - **THEN** 页面不出现常驻表单，新建与编辑动作全部在弹窗内完成 | 频道/Provider/用户页无常驻表单，新建与编辑全部在 dialog 内（见 A60 实测：可编辑输入控件 0）。 |
| A84 | passed | specs/admin-console/spec.md | 频道页无连接器副栏 - **WHEN** 打开频道页 - **THEN** 右侧不存在「可用连接器」卡片，连接器选择只在编辑弹窗内出现 - 验收：A28 | 频道页右侧不存在「可用连接器」卡片（页面文本 0 命中）。 |
| A85 | passed | specs/admin-console/spec.md | 手机端登录 - **WHEN** 手机端向 `POST /api/v1/login` 提交正确的用户名与密码 - **THEN** 返回会话凭证与明确的过期时间，以及用户 id 与名称 - 验收：A29 | POST /api/v1/login 正确凭据返回 200，含 token、expiresAt（2026-11-28T03:36:55Z，7 天）与 user{id,name}。 |
| A86 | passed | specs/admin-console/spec.md | 错误凭据不泄露账号是否存在 - **WHEN** 提交不存在的用户名，或存在但密码错误 - **THEN** 两种情况都返回相同的 401 响应，不提示「用户不存在」或「密码错误」的差异 | 不存在的用户名与存在但密码错误两种情形均返回 401，响应体逐字节相同（unauthorized / Invalid username or password），不泄露账号是否存在。 |
| A87 | passed | specs/admin-console/spec.md | 登录限流 - **WHEN** 同一用户名在短时间内连续登录失败达到上限 - **THEN** 后续尝试被拒绝一段时间，即使密码正确也不签发凭证 | 同一用户名连续失败达到上限后返回 429（即使后续密码正确也不签发凭证）；retryAfterSeconds=300 为正且等于 Retry-After 头。 |
| A88 | passed | specs/admin-console/spec.md | API 使用会话凭证 - **WHEN** 携带有效会话凭证访问任意 `/api/v1/*` - **THEN** 正常返回；凭证缺失、无效或过期时返回 401 - 验收：A30 | 携带有效 Bearer [REDACTED] /api/v1/channels → 200；无凭证/无效凭证 → 401（含明确提示需 Bearer [REDACTED] |
| A89 | passed | specs/admin-console/spec.md | 注销 - **WHEN** 调用 `POST /api/v1/logout` 并携带当前凭证 - **THEN** 该凭证立即失效，后续使用返回 401 | POST /api/v1/logout 携带当前凭证后，同一凭证再访问 /api/v1/channels → 401（即时失效）。 |
| A90 | passed | specs/admin-console/spec.md | 不存在长期 Token - **WHEN** 管理员在后台创建用户，或运行 bootstrap-admin - **THEN** 系统不生成、不显示任何长期 Token；用户页不再出现 Token 字段 - 验收：A31 | 创建用户与 bootstrap-admin 均不签发长期 Token；用户页无 Token 字段，无 Bearer [REDACTED] |
| A91 | passed | specs/admin-console/spec.md | 作用域隔离 - **WHEN** 用后台会话 Cookie 访问 `/api/v1/*`，或用手机端凭证访问后台页面 - **THEN** 两者都被拒绝（401 / 重定向登录），互不通用 | 后台会话 Cookie 访问 /api/v1/channels → 401；手机端 Bearer [REDACTED] 访问 /admin/channels（当 Cookie 或 Bearer）→ 302 登录页 / 401，双向不通用。 |
| A92 | passed | specs/admin-console/spec.md | cursor 不泄漏已删数据 - **WHEN** 某频道被软删除后客户端轮询 `/cursor` - **THEN** 该频道的日报与频道变更都不出现 - 验收：A32 | 软删频道后 GET /api/v1/cursor 的 briefs 与 channels 均不含该频道及其日报 id。 |
| A93 | passed | specs/admin-console/spec.md | 预设不调度但可作模板 - **WHEN** 用户打开新建频道 - **THEN** 可列出所有预设模板作为起点并实例化为自己的频道；预设本身不产生任何日报，也不能被 PATCH 或触发运行 - 验收：A33 | GET /api/v1/presets 可列出预设（3 个）供新建频道选择；预设 PATCH/run 均 409；预设 runs 计数 0，不产出日报；实例化接口可创建普通频道。 |
| A94 | passed | specs/admin-console/spec.md | 日报与运行端点对已删频道 404 - **WHEN** 用已删除频道的日报或运行 id 调用 detail/items/ask/regenerate/retry/resume 或作为 follows 来源 - **THEN** 一律 404，且不产生新运行或新频道 - 验收：A34 | 对已删频道的 brief detail/items/ask/regenerate/retry/resume 与 run detail/retry/resume 全部 404；以已删 brief 作 follows 来源 → 404 且不产生新频道或运行（对照组正常 brief → 201）。 |
| A95 | passed | specs/admin-console/spec.md | 全量日报一次取回 - **WHEN** 客户端请求 `GET /api/v1/briefs?cursor=&limit=` - **THEN** 跨频道按发布时间倒序返回，同一毫秒内以 id 兜底排序，深分页不重复不遗漏，每条含频道名与类型 - 验收：A35 | GET /api/v1/briefs?limit=3 深分页 5 页共 13 条 = 库中可见 13 条，无重复无遗漏；同毫秒 12 条以 id 兜底排序且两次遍历顺序一致；每条含 channelName/channelKind。 |
| A96 | passed | specs/admin-console/spec.md | 负游标不返回数据 - **WHEN** cursor 为负数 - **THEN** 从第 0 条开始返回，且 `nextCursor` 永不为负 - 验收：A36 | cursor=-9999 与 cursor=-1 均从第 0 条返回数据，nextCursor 为非负字符串 "5"，不产生负值。 |
| A97 | passed | specs/admin-console/spec.md | Ask 返回引用素材 - **WHEN** 客户端发起 Ask - **THEN** 响应含 `citedItemIds`，指向本期实际素材，客户端可渲染引用卡 - 验收：A37 | POST /api/v1/briefs/<id>/ask 返回 201，citedItemIds 含 92 个真实 itemId，与本期 sections 汇总完全一致可映射。 |
| A98 | passed | specs/admin-console/spec.md | 连接器可枚举且无凭证 - **WHEN** 客户端请求 `GET /api/v1/connectors` - **THEN** 返回 id、name、kind，不含 config 或任何凭证；创建频道时传入不存在的连接器返回 400 `invalid_connector` - 验收：A38 | GET /api/v1/connectors 仅返回 id/name/kind（9 项），无 config 或凭证；POST /api/v1/follows 传非法 connectorIds → 400 invalid_connector。 |
| A99 | passed | specs/admin-console/spec.md | 字段风格统一 - **WHEN** 客户端解析 `/cursor` 与 `/ask` 历史 - **THEN** 字段为 camelCase、布尔而非 0/1，与主体端点一致 - 验收：A39 | /cursor 与 /ask 历史字段均为 camelCase（snake_case 0 命中），无 0/1 布尔；retry 相关端点不再返回空对象字段。 |
| A100 | passed | specs/admin-console/spec.md | 非法 JSON - **WHEN** 客户端向任意 JSON 端点发送无法解析的请求体 - **THEN** 返回 `400 invalid_input`，不返回 500，且不产生任何副作用 - 验收：A40 | 对 /admin/api/channels\|users\|presets\|providers 发送多种非法 JSON 一律 400 invalid_input，未出现 500；非法请求不写入任何记录。 |
| A101 | passed | specs/admin-console/spec.md | 限流可预期 - **WHEN** 登录被限流 - **THEN** 返回 `429 too_many_attempts`，`Retry-After` 头与响应体 `retryAfterSeconds` 均为窗口剩余秒数 - 验收：A41 | 登录限流返回 429，error.code=too_many_attempts，Retry-After 头与 retryAfterSeconds 均为 300（窗口剩余秒数，正数）。 |
| A102 | passed | specs/admin-console/spec.md | 频道不重复触发 - **WHEN** 某频道已有排队/采集/写作中的运行时再次触发 - **THEN** 返回 `409 busy`，运行总数不变 - 验收：A42 | 已有 collecting 运行时再次触发 → 409 busy，活跃运行数不变（仍 1）。 |
| A103 | passed | specs/admin-console/spec.md | 并发触发同一个频道 - **WHEN** 同一频道在短时间内被并发触发多次 - **THEN** 只有 1 个运行入队，其余返回 busy；运行总数等于成功次数而非触发次数 - 验收：A43 | 8 个并发触发同一频道：仅 1 个 202 成功、7 个 409 busy，库中新增 run 恰为 1，活跃 run=1；判断与 createRun 在同一写事务内。 |
| A104 | passed | specs/admin-console/spec.md | 调度器去重 - **WHEN** 调度器在同一分钟内对同一频道重复入队 - **THEN** 只在事务内成功一次，不产生两个计划运行 | 调度器 enqueueDue 在同一分钟第二次调用返回空数组，该频道 run 总数保持 1（事务内去重生效）。 |
| A105 | passed | specs/admin-console/spec.md | 检查与入队不再分离 - **WHEN** 查看触发路径 - **THEN** 「是否已有活跃运行」的判断与 `createRun` 在同一个写事务内，路由层不做前置检查 | runEngine.start 内部以写事务完成「是否已有活跃运行」判断与 createRun；路由层仅按返回结果分支（rejected==='busy' → 409），无前置检查。 |
| A106 | passed | specs/admin-console/spec.md | 修改时区 - **WHEN** 管理员在设置页把时区改为合法 IANA 名（如 `Asia/Tokyo`）并保存 - **THEN** 该值持久化为字符串；调度器下一轮即按新时区判断到点，无需重启 - 验收：A44 | 设置页提交 Asia/Tokyo → admin_settings 持久化为字符串，GET /api/v1/settings 立即返回；调度器每轮调用 currentTimeZone() 读取，下一轮即生效无需重启。 |
| A107 | passed | specs/admin-console/spec.md | 时区影响触发时刻 - **WHEN** 频道时间表配置为 `08:00` 且时区为 `Asia/Tokyo` - **THEN** 在北京时间 07:00 即到点，而不是 08:00 | 实测 UTC 23:00 = 东京周一 08:00 = 北京周一 07:00：isDue(mon 08:00) 在 Asia/Tokyo 为 true、在 Asia/Shanghai 为 false，时区确实影响触发时刻。 |
| A108 | passed | specs/admin-console/spec.md | 非法时区被拒绝 - **WHEN** 提交无法被 `Intl.DateTimeFormat` 解析的时区名 - **THEN** 保存被拒绝并提示，调度继续使用上一个有效值（或默认 `Asia/Shanghai`），不会停摆 | 提交通不过 Intl 的时区名 → 保存被拒绝（重定向含 error），库中保持上一个有效值 Asia/Tokyo，调度继续可用不回退到非法值。 |
| A109 | passed | specs/admin-console/spec.md | 界面显示当前值 - **WHEN** 打开设置页或频道编辑器 - **THEN** 显示的是当前配置的时区，不是硬编码文本 | 设置页时区输入框显示 Asia/Shanghai（来自配置），KV 亦显示 Asia/Shanghai；频道编辑器采集时间标签为「采集时间（Asia/Shanghai）」，非硬编码文本。 |
| A110 | passed | specs/admin-console/spec.md | 频道带连接器名称 - **WHEN** 客户端读取任意 channel DTO - **THEN** 含 `connectors: [{ id, name, kind }]`，与连接器枚举端点同结构；已从代码移除的项带 `removed: true` 且仍有 name - 验收：A45 | channel DTO 含 connectors 数组（同结构 id/name/kind）；代码移除的连接器标 removed=true 并保留 name（实测 legacy-conn-1 保留原名且不可选）。 |
| A111 | passed | specs/admin-console/spec.md | 增删频道连接器 - **WHEN** 客户端 `PATCH /channels/:id` 传新的 `connectorIds` 数组 - **THEN** 整体替换生效；数组为空表示不启用任何连接器；含不可用 id 时返回 `400 invalid_connector` 且不修改 - 验收：A46 | PATCH /api/v1/channels/:id 传新 connectorIds 整体替换生效（读回 2 个对应名称）；空数组清空；含不可用 id → 400 invalid_connector 且不修改。 |
| A112 | passed | specs/admin-console/spec.md | 无预设也能建频道 - **WHEN** 客户端 `POST /api/v1/channels` 提交名称、提示词与连接器 - **THEN** 创建成功并返回完整 DTO，`kind` 为 `channel`；缺必填项或连接器非法时 400；用户不能自建 `preset` - 验收：A47 | POST /api/v1/channels 无预设亦可创建（201，kind=channel，返回完整 DTO）；缺必填 → 400；连接器非法 → 400 invalid_connector；用户不能自建 preset。 |
| A113 | passed | specs/admin-console/spec.md | 时间表结构 - **WHEN** 客户端提交 `schedule` - **THEN** 结构为 `{ day: ["HH:MM", ...] }`，每天可含多个时刻，非法值被拒绝 | 时间范围校验覆盖所有写入路径：API PATCH 传 25:99 / 12:75 / 23:60 / 非法日期键 monday / 非数组 / 非对象 / 空串 / 缺冒号 / 3 位时 全部 400 invalid_input；API POST 同样全部 400；管理端表单 POST /admin/channels 与编辑 POST /admin/channels/:id/edit 传 sched_mon=12:75 均 error 重定向且不入库（同名行数 0）；边界 00:00 与 23:59（含多值）均 200/201 且成功落库；空对象 {} 仍被接受。 |
| A114 | passed | specs/admin-console/spec.md | 删除自己的频道 - **WHEN** 客户端 `DELETE /api/v1/channels/:id` - **THEN** 频道被软删除，返回 `200 { id, deleted: true }`；随后列表、详情、日报、运行、cursor 都不再出现该频道 - 验收：A48 | DELETE /api/v1/channels/:id → 200 {id, deleted:true}，频道从列表、详情、日报、cursor 全部消失。 |
| A115 | passed | specs/admin-console/spec.md | 不能删别人的或运行中的 - **WHEN** 删除不属于自己的频道、已删除的频道、或存在未结束运行的频道 - **THEN** 分别返回 404、404、409，且不产生任何变更 | 删除不属于自己/已删除/运行中的频道分别 404 / 404 / 409，均无变更（运行中 → 409 busy）。 |
| A116 | passed | specs/admin-console/spec.md | 历史数据保留 - **WHEN** 频道被手机端删除后 - **THEN** 其日报、运行、素材记录仍在库中（软删除），可被审计，不会级联清空 | 手机端软删后，该频道的 briefs、runs、items 行仍在库中（各 1 条），deleted_at 已写入，可审计。 |
| A117 | passed | specs/admin-console/spec.md | 读取时区 - **WHEN** 客户端 `GET /api/v1/settings` - **THEN** 返回 `{ timeZone }`，为当前生效时区；配置缺失或非法时返回 `Asia/Shanghai` - 验收：A49 | GET /api/v1/settings 返回 {"timeZone":"Asia/Shanghai"}；配置缺失或非法回退 Asia/Shanghai。 |
| A118 | passed | specs/admin-console/spec.md | 设置只读且最小 - **WHEN** 客户端调用 `GET /api/v1/settings` - **THEN** 只返回客户端需要的只读项，不暴露并发上限等管理端参数，也不提供写接口 | GET /api/v1/settings 仅返回 timeZone，不暴露 maxTotal/maxCollectors 等管理端参数，且无写接口（POST 不改变配置）。 |
| A119 | passed | specs/admin-console/spec.md | 一期真实发布 - **WHEN** 使用生产配置触发验收 Channel 的 Run - **THEN** Run 为 published，Brief 可通过 Bearer API 读取，其 sections 的 itemIds 均可读取 Item 原文，管理员页可见同一 Channel/Run | 生产库只读核对：2 个 published 运行与 2 份日报存在（如 brf_d6af89c6 AI速递），sections 的 itemId 均可读；生产未触发新运行、未重启服务。 |

## 检查

| Agent 报告的检查 | 结果 | 执行与证据 |
| --- | --- | --- |
| 完整测试套件 | passed | 命令：cd /var/lib/dsh/reach-news && node --test test/*.test.mjs。结果 96 tests / 96 pass / 0 fail / 0 skipped，耗时 32.1s。 |
| 真实浏览器验证：A62 四个弹窗失败保留内容 | passed | Playwright headless Chromium（/tmp/pw-browsers，1440x1000）对测试服务 5180 逐个实测 Provider 缺名称、频道新建缺提示词、频道编辑运行中被拒、重置密码用户不存在：四个弹窗提交失败后 open=true、flash 错误可见、已填非敏感字段回填、密码字段为空。13/13 断言通过。 |
| 真实浏览器验证：A81 连接器标签化 | passed | 编辑器内 .connector-tag 标签存在（4 个），每个带 data-remove-connector 的 × ；点击 × 后标签 4→3 且 select selectedOptions 4→3 同步；全部移除后标签 0、selected 0、显示「未选择连接器」。 |
| HTTP 实测：A20/A77 频道类型筛选 | passed | 造 3 类共 9 个活跃频道后：全部=9 行，?kind=channel=4，?kind=follow=2，?kind=preset=3，行内类型与筛选一致；非法 kind 回退 9 行；四个筛选控件存在于 .searchbar。 |
| HTTP 实测：A113 时间范围校验（全部写入路径） | passed | PATCH 与 POST 传 25:99/12:75/23:60/monday/非数组/非对象/空串/缺冒号/3位时 均 400 invalid_input；管理端新建与编辑表单传 sched_mon=12:75 均 error 重定向且不入库；边界 00:00/23:59/多值 均成功落库；空对象 {} 接受。30/30 断言通过。 |
| 复核：A11 数值排版 / A34 非法 JSON | passed | A11：浏览器计算样式确认频道 22 个、用户 3 个数值单元格与 4 个 KPI 数字均为 tabular-nums + text-align:right，行高 44px，表头 uppercase 11px，KPI 卡仅 k/v/d 三项。A34：/admin/api/channels\|users\|presets\|providers 四类非法 JSON 全部 400 invalid_input（connectors 无写端点回 405，符合 A5）。 |
| 鉴权矩阵 | passed | 错误密码与不存在用户 401 响应体逐字节一致；登录返回 token+expiresAt+user；logout 后立即 401；后台 Cookie 访问手机 API 401、手机 token 访问后台 302 登录页；限流 429 + Retry-After=300 = retryAfterSeconds=300。 |
| 频道 CRUD 与 DTO | passed | POST 建频道 201 kind=channel；DTO 含 connectors；PATCH 整体替换 connectorIds 生效、非法 id 400 invalid_connector；DELETE 软删除 200 {deleted:true}，重复删除 404，历史保留。 |
| 软删除隔离 | passed | 已删频道 brief 级 detail/items/ask/regenerate/retry/resume 与 run 级 detail/retry/resume 全部 404；follows 以已删 brief 为源 404 且不建频道；cursor 与全量 /briefs 不含已删数据；历史行仍在库中。 |
| 分页与 cursor | passed | GET /api/v1/briefs limit=3 深分页 5 页共 13 条 = 库中 13 条，无重无漏；12 条同毫秒记录以 id 兜底且两次遍历顺序一致；负 cursor 从第 0 条返回且 nextCursor 非负。 |
| 时区 | passed | scheduleKey/isDue 实测按传入时区工作：UTC 23:00 东京周一 08:00 命中、上海不命中；设置页持久化 Asia/Tokyo 后 API 立即返回；非法时区被拒且保留上一个有效值。 |
| 并发与调度去重 | passed | 8 并发触发同一频道：1 个 202、7 个 409 busy，新增 run 恰为 1；调度器同分钟第二次 enqueueDue 返回空数组、run 总数 1；运行中删除 409。 |
| 清理脚本 | passed | 默认 dry-run 前后频道 26→26、用户 4→4 未改动；--apply 先打印备份路径再删除，仅移除「生产验收」开头频道，保留 admin（有密码）与安全频道。 |
| 生产只读核对 | passed | reachapi/reachnews/reachnews-scheduler 三服务 active 且 enabled；登录页三处文案 0 命中；无凭证 /api/v1/channels\|briefs\|settings\|connectors 均 401，/admin/api/channels 401；生产库 2 个 published 运行与 2 份日报存在。未触发新运行、未重启服务、未改生产文件。 |

### Builder 报告的证据

以下为 Builder 报告，不等同于 Runtime 检查凭据或独立验收结果。

- 完整测试套件: passed — 命令：node --test test/*.test.mjs。结果 96 tests / 96 pass / 0 fail（新增 4 条覆盖本轮修复）。
- 真实浏览器验证（18 项，headless Chromium）: passed — 18/18 通过：A20 筛选控件存在且含四类、A77 带 kind=preset 时行数减少；A81 标签存在(1)、移除按钮存在、点击后标签减少且 select 取消选中；A62 Provider 弹窗重开且 URL 保留、新建频道弹窗重开且名称/口吻保留、重置密码弹窗重开且用户名保留；A113 PATCH 传 25:99/12:75/23:60 均 400、管理端表单越界返回 error 重定向。
- 新增回归测试（4 条）: passed — test/contract.test.mjs 新增：①频道页四个筛选项 + ?kind= 过滤生效；②频道详情页渲染 .connector-tag 与 data-remove-connector；③Provider/频道新建/重置密码三条失败路径都带 reopen 与 draft；④PATCH 与管理端表单都拒绝越界时刻与非法日期键。
- 生产部署一致性: passed — 备份 /tmp/reach-news-before-r3-2026-11-21T03-22-49-174Z.sqlite 后同步，三服务 active，四个源文件 SHA-256 与本地完全一致。
- 上一轮已修项的复核: passed — A11：表格数值列与 KPI 数字均为 tabular-nums + text-align:right（浏览器计算样式确认）。A34：/admin/api/channels|users 发非法 JSON 均 400 且 code=invalid_input。
- 已知限制: 频道类型筛选通过 URL 参数切换（服务端渲染），不是前端即时过滤；符合项目 SSR 约定。
- 已知限制: 连接器标签只支持移除，新增仍需在 select 中选择；若要「+ 添加连接器」下拉面板需进一步改造。
- 已知限制: form_drafts 仍无过期清理：用户失败后直接离开会留下孤儿行（当前生产为 0）。
- 已知限制: 草稿只回填非敏感字段，密码始终需重填。
- 已知限制: A113 的 admin 表单校验对「某天全部非法」会整单拒绝，不会部分保存。

## 阻塞项

- **user**: Verification passed; user acceptance is required before Archive. — next: `await-user`

## 风险与跳过的工作

- A5/A34：/admin/api/connectors 无 POST 写端点，非法 JSON 测试返回 405 而非 400。这是「连接器只读」的正确表现（A5 明确禁止新建），不构成缺陷；已按只读语义判为通过。
- 运行中频道在页面层把「编辑」按钮置为 disabled，因此服务端「运行中拒绝编辑」只能通过先打开弹窗、后起运行的竞态触发；本次以程序化打开该弹窗复现并验证了服务端仍返回 error 重定向、弹窗重开且内容保留。
- 所有浏览器/接口实测均在 /tmp/v3r3 的 VACUUM INTO 副本与 5180 端口隔离服务上进行；生产仅做只读 GET 与服务状态核对。

## 之前的迭代

| 目标周期 | 迭代 | 尝试 | 结果 | 未解决项 | 摘要 | 完成时间 |
| ---: | ---: | ---: | --- | --- | --- | --- |
| 1 | 1 | 1 | fail | A5 | 独立只读验收完成：完整测试 48/48 通过；登录页三处文案已删除且表单与错误提示保留（生产实测）；主 agent 步骤时间线与工具名/参数/结果/耗时可见，子 agent 可下钻独立页并返回（生产数据副本实测 HTTP）；轨迹在 pi-agent-core 事件回调与真实工具执行中落库，与生产库记录逐条自洽；连接器页面层已只读并正确标注 removed 记录不删除；日报按连接器分组且 20/20 itemIds 可解析，sections 结构向后兼容，手机端鉴权与字段未破坏，Provider 密钥不外泄。唯一实质缺口：管理员管理接口仍保留 POST /admin/api/connectors，实测可 201 新建连接器并使其以可启用状态出现在后台、可被频道勾选，违反「连接器只能由代码新增删除、管理员只能启用禁用」，且正是 brief 中「移除连接器新建路由」未完成项。故判 fail。 | 2026-11-20T03:21:59.545Z |
| 1 | 2 | 1 | fail | A6 | 复核上轮 fail 的修复：管理 API 越权新建确已修复。以 VACUUM INTO 生产库副本起服务实测，POST /admin/api/connectors 返回 405 且未写库（连接器总数不变、越权记录 0 条），DELETE 405，PATCH 启停 200 并真实改变 enabled，PATCH 携带定义性字段不生效，未认证 401；页面无新建/删除入口。新增回归测试真实起服务并复查数据库，且经三种变异（恢复 201 创建、恢复真删除、PATCH 不持久化）验证该测试确有约束力。source 语义也已核对正确：代码移除的定义同步为 removed=1 + source='unknown'（可重入幂等、定义回归后恢复 code），记录不被静默删除。其余：完整测试 49/49 通过；生产登录页三处文案为 0、错误凭据有提示且不签发会话；生产库副本上运行详情按序展示主 agent 步骤与工具名/入参/结果/耗时，子 agent 页可下钻并返回；轨迹来自 pi-agent-core 事件回调与工具真实执行，生产库 2 trace/8 step/3 tool_call 与页面自洽、旧 run 无轨迹时显示空状态不补造；日报按连接器分组、1 组 20 条、itemIds 20/20 可解析，sections 结构对旧 brief 与手机 API 保持兼容；未授权访问 302/401、公网无 Basic [REDACTED] 敏感字段不泄露、窄屏与长内容折叠按静态核对达标。仍存一处实质缺口：已从代码移除的连接器虽在连接器页只读标注，却仍出现在频道页「可用连接器」并可在频道编辑中勾选保存，运行时也确实用它采集——违反 A6「不再作为可启用实例出现」与「连接器只能由代码新增删除、管理员只能启用禁用」的边界，故判 fail。 | 2026-11-20T04:09:27.128Z |
| 1 | 3 | 1 | pass | — | 第三轮独立只读验收：A6 六条修复行为逐条实测通过（VACUUM INTO 生产库副本 + 注入 removed 连接器 + 真实重启同步 + 真实 HTTP 触发运行），15 条验收项全部 passed，完整测试 51/51，并对两条新增 A6 测试做了变异验证确认断言有效。未修改项目文件，未在生产触发运行或重启生产服务。 | 2026-11-20T04:42:19.327Z |
| 1 | 3 | 1 | recovery | — | 用户使用后认为当前后台视觉不可接受（有机纸质感、低对比、信息层级不清），要求改为 StyleKit 的 Dashboard Layout 风格：深色侧栏 #111827、内容画布 #f9fafb、白卡 12px 圆角 1px 描边、强调色 #6366f1、数值 tabular-nums、表格行高 44px、KPI 卡只放指标名/数字/变化率。属于用户可见的视觉风格变更，需重新确认 Shape 后实施。 | 2026-11-20T06:24:08.639Z |
| 2 | 1 | 1 | recovery | — | 用户使用后提出两点：1) 可用连接器只有一个，需要在代码注册表里补充多个真实可用的采集源实例（已实测可达：HN 首页/HN 最新/HN Show、arXiv cs.AI、GitHub Node 与 React releases、Simon Willison、Lobsters、Cloudflare blog、RSS 等）；2) 添加类表单不应常驻展开占据页面，应默认收起为「添加」按钮，点击弹出模态框。这两点都是用户可见行为变更，需重新确认 Shape 后实施。 | 2026-11-20T07:12:02.193Z |
| 3 | 1 | 1 | recovery | — | 用户实测截图指出：多个页面（概览、频道、模型、用户、预设、设置）内容只占页面宽度 60%，右侧留下 40% 空白；且不少元素未随新风格同步调整（用户名被强制换行显得挤、KV 列表行距过大、卡片留白与密度不一致）。根因是把表单移进模态框后，仍沿用 cols-main 的 1.7fr/1fr 双列布局，右列变空。需要系统性重做页面布局与排版密度，而非继续打补丁。 | 2026-11-20T07:45:51.517Z |
| 4 | 1 | 1 | recovery | — | 用户指出两点：1) 频道列表没有编辑/删除入口，只能点名字进详情页，且删除功能根本没实现（无对应路由）；2) 生产库里混着大量测试数据与测试用户（6 个无密码测试账号、3 个「生产验收·…」频道及其运行和日报）。需要补上频道编辑/删除操作，并提供清理测试数据的能力。 | 2026-11-20T08:16:22.721Z |
| 5 | 1 | 1 | recovery | — | 用户提出六点重构：1) 导航改按「数据/配置」分组，数据下为频道/日报/运行记录/用户，配置下为模型/连接器/设置；2) 频道页右侧不再显示可用连接器；3) 预设/用户频道/用户跟踪都是频道的类型，不该单独有预设页——应合并为频道的 kind；4) 新建/编辑预设与频道对不上、缺很多配置项，连接器用一堆复选框不合理，应改下拉；5) 采集时间缺专门选择器；6) 所有新建/编辑操作都应在弹窗内完成。属于信息架构与编辑体验的系统性重构。 | 2026-11-20T08:48:41.510Z |
| 6 | 1 | 1 | recovery | — | 用户决定去掉 Token 设计：手机端 API 不再用 Bearer Token，改为账号密码换会话。当前实现里 Token 只在创建用户时显示一次明文，库里只存哈希；而 bootstrap-admin 创建的 admin 根本没留下可用 Token，导致手机端 API 无法使用。改为统一账号密码鉴权模型，移除 token_hash 与 Bearer 方案。属于鉴权模型变更，影响手机端契约（API.md），需重新确认 Shape。 | 2026-11-20T10:47:54.786Z |
| 7 | 1 | 1 | recovery | — | 前端同事提交了 /var/lib/dsh/reachnews-client/docs/backend-api-requests.md，列出 9 条手机端 API 问题（3 条 P0、4 条 P1、2 条 P2），我逐条核对源码全部属实。需按清单补齐：修复 /cursor briefs 泄漏已删频道日报、preset 参与调度导致孤儿日报、日报级与运行级端点未过滤软删除、负 cursor 从尾部返回数据；新增全量日报端点 GET /api/v1/briefs 与连接器枚举端点 GET /api/v1/connectors；/ask 返回 citedItemIds；统一 camelCase 与布尔；修 retry 的 queued 空对象；同步 API.md。属于 API 契约扩展与缺陷修复，需重新确认 Shape。 | 2026-11-20T14:22:57.596Z |
| 8 | 1 | 1 | recovery | — | 继续修前端清单里剩余的三条已知缺陷：1) 登录请求体非法 JSON 返回 500 而非 400（body() 抛普通 Error 被外层 catch 成 internal_error）；2) 登录限流返回 429 但没有 Retry-After 头，客户端无法知道何时重试；3) 同一频道可并发多次触发运行（连点 POST /channels/:id/run 得到多个 queued，去重只在调度器）。均为已确认缺陷的收尾修复。 | 2026-11-20T15:10:53.212Z |
| 9 | 1 | 1 | recovery | — | 修复 A42 遗留的竞态：当前防护是「路由层先检查活跃运行、再调 runEngine.start」两步非原子，极端并发下两个请求可同时通过检查、各入队一个运行。改为把「检查 + 入队」收进 runEngine.start 内的同步事务（BEGIN IMMEDIATE），由数据库保证互斥；路由层不再各自检查。 | 2026-11-20T15:40:13.649Z |
| 10 | 1 | 1 | recovery | — | iOS 客户端实测反馈四项，其中两项属后端：1) channel DTO 只返回 connectorIds 这个 UUID 数组，客户端无法显示连接器名称（截图里显示一屏 UUID）；需在 DTO 里返回 connectors:[{id,name,kind}] 或让 /connectors 可本地映射，并明确用户可增删频道连接器（PATCH 本已支持 connectorIds，但契约未写清）。2) 手机端没有 POST /api/v1/channels，没有预设就无法创建频道；需新增创建端点并校验连接器有效性。另两项（返回键与 Cancel 重复、时间选择器排版）属前端 UI，不在后端范围。 | 2026-11-20T17:38:38.113Z |
| 11 | 1 | 1 | recovery | — | 补齐交接文档里标注的两项遗留：1) 手机端无法删除频道（DELETE /api/v1/channels/:id 不存在），复用已有 softDeleteChannel 软删除；2) 时区未通过手机端 API 暴露，客户端无法显示「按哪个时区解释」。需新增 GET /api/v1/settings 返回 timeZone 等只读配置。 | 2026-11-20T18:03:03.039Z |
| 12 | 1 | 1 | fail | A11, A34, A62, A113 | 独立只读验收完成。完整测试 88/88 通过；鉴权模型（统一 401、注销即时失效、作用域隔离、429+Retry-After）、频道 CRUD 与软删除隔离（9 类端点全 404、cursor 不泄漏）、深分页不重不漏且 id tie-breaker 正确、时区可配并经真实守护进程验证不重启生效、并发入队原子性（1×202+9×409）、清理脚本 dry-run/apply 均实测通过；生产登录页三处文案 0 命中、无凭证 401、三服务 active。本轮用真实 Chromium 补测视觉条目：1440px 十页填充率均 0.96、768/390px 无横向溢出、外壳配色与卡片/表头/行高令牌符合、模态框三种关闭与焦点管理正确、表格 hover 生效。发现四处未达标：(1) A17/A51 数值排版——KPI 未右对齐，表格数值列 3/3 既非等宽数字也未右对齐（pages.mjs 从未使用 cls:"num"）；(2) A40/A100 管理端 JSON API 非法请求体返回 500 而非 400 invalid_input；(3) A62 模态框提交失败后整页重载、弹窗关闭且已填内容丢失；(4) A113 时刻范围未校验，25:99/12:75/08:60 可入库导致频道静默永不调度。四项均为真实可复现缺陷、未获任何用户决定覆盖，故判 fail。 | 2026-11-21T01:50:47.361Z |
| 12 | 2 | 1 | fail | A20, A62, A77, A81, A113 | 第二轮独立只读验收完成。完整测试 92/92 通过；A11（数值排版）与 A34（管理端非法 JSON）两项修复真实到位并已用真实 Chromium 计算样式与 HTTP 实测确认。但 A62 与 A113 只修了一部分：A62 仅「创建用户」弹窗会重开并回填（密码不入库），Provider/频道新建/频道编辑/重置密码四个弹窗在服务端返回错误后仍关闭并清空内容；A113 仅 POST /api/v1/channels 校验范围，PATCH /api/v1/channels/:id 与管理端表单仍可把 25:99/12:75/23:60 写入库。另新发现（上一轮误判为通过）A26/A77 频道类型筛选在频道页完全不存在，?kind=/?type=/?filter= 均返回全部行；A81 的「已选项以标签形式展示」未实现（原生 select multiple）。其余复核项均实测通过：鉴权统一 401 与响应体一致、logout 即时失效、双向作用域隔离、限流 429+Retry-After、频道 CRUD 与 DTO、8 类软删除端点全 404 且 cursor 不泄漏、25 条含同毫秒数据深分页不重不漏、负游标从 0 开始、时区可配并即时影响调度、并发 1×202+5×409、清理脚本 dry-run/apply 与规则边界、11 页填充率 1.00、弹窗三种关闭与窄屏不溢出、生产登录页三处文案 0 命中、无凭证 API 401、三服务 active。未修改任何项目文件，未在生产触发运行或重启服务。故判 fail。 | 2026-11-21T03:05:09.939Z |
| 12 | 3 | 1 | pass | — | 第三轮只读验收：全部 119 条验收项通过。上轮判 fail 的 5 处修复均已真正到位——A62 扩到全部四个弹窗（实测 open=true、错误可见、非敏感字段回填、密码不入草稿）；A113 覆盖 PATCH/POST/管理端新建与管理端编辑全部写入路径（30/30 断言，含边界与非法形状）；A20/A77 新增四个类型筛选控件且造多类型频道后行数 9→4/2/3 真实变化；A81 已选项渲染为 .connector-tag 标签，点 × 后标签与 selectedOptions 同步减少，清空后显示「未选择连接器」；A11/A34 无退化。测试套件 96/96 通过；鉴权、CRUD、软删除隔离、分页、时区、并发、清理脚本与生产只读核对均复测通过。未发现新的阻断问题。 | 2026-11-21T03:48:30.405Z |



## 结论

第三轮只读验收：全部 119 条验收项通过。上轮判 fail 的 5 处修复均已真正到位——A62 扩到全部四个弹窗（实测 open=true、错误可见、非敏感字段回填、密码不入草稿）；A113 覆盖 PATCH/POST/管理端新建与管理端编辑全部写入路径（30/30 断言，含边界与非法形状）；A20/A77 新增四个类型筛选控件且造多类型频道后行数 9→4/2/3 真实变化；A81 已选项渲染为 .connector-tag 标签，点 × 后标签与 selectedOptions 同步减少，清空后显示「未选择连接器」；A11/A34 无退化。测试套件 96/96 通过；鉴权、CRUD、软删除隔离、分页、时区、并发、清理脚本与生产只读核对均复测通过。未发现新的阻断问题。
