# 目标

在已上线的管理员后台（SSR，见 `docs/comet/specs/admin-console/spec.md`）上继续开发四件事：精简登录页的说明文案；把每期运行里每个 agent 的工作过程（含工具调用，以及主 agent 派生的子 agent）做成可下钻的可视化；把连接器种类与实例收归代码维护、后台只保留启用/禁用；把日报正文从“模型自造子分类”改为“频道即分类、按来源连接器列出采集到的信息”。

本 change 只改管理员后台、运行轨迹与日报正文组织方式；手机端 API 的既有字段形状与鉴权方式保持不变。

# 范围

## 用户可见能力

### 1. 去掉登录页的描述文案

- 删除登录页上的三处说明：`系统还没有可登录的账号。请先在服务器执行 npm run bootstrap:admin 创建管理员。`、`使用管理员账号登录。密码以 bcrypt 哈希保存，不会在任何页面回显。`、`会话 7 天有效 · 手机 API 使用独立的 Bearer Token`。
- 保留登录表单本身（用户名、密码、进入后台按钮）、页面标题与错误提示；无账号时前端不再额外提示，但登录失败仍要有明确错误。
- `bootstrap:admin` 脚本与 bcrypt 存储、7 天会话等既有行为不变，只是不再在页面上宣传。

### 2. Agent 工作过程与工具调用可视化

- 每期运行要能看出“有哪些 agent 参与了、各自做了哪些步骤、调用了哪些工具、工具入参与结果是什么、耗时多久、是否失败”。
- 列表层：运行详情里先给出主 agent（Channel Agent）的完整步骤时间线；每个步骤如果是工具调用，展示工具名、参数摘要、结果摘要与耗时。
- 下钻层：主 agent 步骤中派生的子 agent（Collector、Writer）单独成块，可点进子 agent 详情页，看到它自己的步骤与工具调用；子 agent 页面能返回主 agent。
- 轨迹必须来自真实执行：谁发起、调了什么工具、返回什么，都要在执行时落库，不能事后编造或用固定文案代替。
- 工具调用可视化要在窄屏可用：长参数/长结果折叠，默认只显示摘要。

### 3. 连接器只由代码新增删除，后台只能启用/禁用

- 连接器的“种类”与“实例”都由代码中的注册表声明；启动时与数据库对齐，代码里删掉的定义不再出现在后台。
- 管理员界面不提供新建连接器的表单，也不提供删除入口；已停用但仍由代码声明的实例保留在列表中。
- 管理员只能启用/禁用；后台不再能改 URL、凭证等定义性字段（这些属于代码）。
- 代码中未声明的历史连接器记录不得被静默删除，要在界面上以只读方式呈现或明确标注为“已从代码移除”，避免频道引用静默失效。

### 4. 日报按频道（分类）与来源连接器组织

- 频道本身就是分类，日报不再由模型自造二级分类标题。
- 正文按“来源连接器”分组：每组标题是该连接器，组内列出本期从该连接器采集到的**全部**条目（已确认：不做模型精选），模型只为每条写一句话摘要。
- 条目仍带 `itemIds` 引用，仍可点开原文；`sections` 的既有字段形状保持不变，保证手机端 API 与已归档日报不受影响。
- 预设频道模板与示例数据的命名以主题为准（如“安全频道”），不以单个连接器命名。


### 5. 视觉风格改为 Dashboard Layout

用户使用后认为当前后台「没法看」：有机纸质感、低对比、信息层级不清。整体改为 StyleKit 的 Dashboard Layout 风格。

- 深色侧栏 `#111827`（宽 240px，白字 70%，选中项白 10% 底配纯白），内容区画布 `#f9fafb`，卡片白底浮于其上。
- 卡片 12px 圆角、1px `#f3f4f6` 描边、`0 1px 2px rgba(17,24,39,.06)` 一级阴影；hover 底色转 `#f9fafb`、阴影升到 `0 4px 12px`。
- 强调色 `#6366f1`（全屏只允许一个蓝紫色系）；正/负向分别用 `#10b981` / `#ef4444`，以 10% 底色 + 实色文字表示，不用实色块。
- 顶栏白底、底部 1px `#e5e7eb` 分隔，放搜索、通知与用户信息。
- 数字统一 `font-variant-numeric: tabular-nums` 并右对齐，这是仪表盘最重要的排版细节。
- 表格：表头 11px 大写 0.04em、`#f9fafb` 底、高 36px；行高 44px、1px `#f3f4f6` 分隔、hover 行底色 `#f9fafb`。
- KPI 卡只放三件事：指标名（13px 灰）、数字（36px/700 等宽数字）、变化率芯片（11px、10% 底、8px 圆角）。
- 间距基准 4px，区块间距 24px，卡内边距 20px；页面内容上限 1600px。
- 字体：拉丁走 Inter（回退 system-ui），数字/ID/代码走 JetBrains Mono（回退 ui-monospace）。
- 窄屏：1024px 以下 KPI 网格降为 2 列、图表区单列；768px 以下侧栏收起为顶部可展开导航，不出现横向溢出。
- 保留现有全部功能与信息，只改视觉与布局；不引入 SPA、构建链或前端框架。


### 6. 补齐可用连接器实例

用户发现「可用连接器」只有 1 个。原因是 `CONNECTOR_INSTANCES` 只声明了 HN 首页一条；种类有 rss/hn/github 三种，实例却只有一个。

在代码注册表补充一批**已实测可达**的真实采集源，覆盖三种类型，让预设频道模板（AI 前沿、开源动态、安全频道、财经等）都有足够来源可用：

| 实例 | 类型 | 地址 | 用途 |
|---|---|---|---|
| HN 首页 | hn | `https://hnrss.org/frontpage` | 综合技术动态 |
| HN 高分 | hn | `https://hnrss.org/newest?points=100` | 高热度条目，降噪 |
| HN Show | hn | `https://hnrss.org/show` | Show HN 新项目 |
| arXiv cs.AI | rss | `https://rss.arxiv.org/rss/cs.AI` | AI 论文 |
| Lobsters | rss | `https://lobste.rs/rss` | 工程师社区 |
| Simon Willison | rss | `https://simonwillison.net/atom/everything/` | AI 与开发实践 |
| Cloudflare Blog | rss | `https://blog.cloudflare.com/rss/` | 基础设施与安全 |
| GitHub · Node.js | github | `https://api.github.com/repos/nodejs/node/releases` | 运行时版本发布 |
| GitHub · React | github | `https://api.github.com/repos/facebook/react/releases` | 前端框架发布 |

- 连接器仍由代码声明，后台只能启停（沿用上一轮的约定，不新增新建/删除入口）。
- 新实例默认启用，除非目标源有配额限制（GitHub API 无 token 时限频，默认启用但在说明中标注）。
- 每个实例的 `id` 稳定，保证重启后与既有记录一致、频道引用不断。

### 7. 添加表单改为模态框

当前「创建频道」「登记 Provider」「保存预设」「创建用户」等表单常驻在页面里，占据大量空间，把列表挤到下面。

- 页面默认只显示数据列表与一个「添加 / 新建」按钮；表单收进模态框，点击按钮才展开。
- 模态框：遮罩 + 居中面板（白卡、12px 圆角、宽度上限 560px），标题、关闭按钮、表单与取消/提交操作。
- 关闭方式：右上角关闭、点击遮罩、按 Esc；打开时焦点进入第一个输入框，关闭后焦点回到触发按钮。
- 提交失败时模态框保持打开并显示错误，不丢失已填内容；提交成功则关闭并给出成功提示。
- 窄屏下模态框接近全宽、内容可滚动，不产生横向溢出。
- 优先使用原生 `<dialog>` 元素（自带焦点管理与 Esc 关闭），不引入前端框架。


### 8. 页面布局重做：消除空白与排版拥挤

用户实测发现：概览、频道、模型、用户、预设、设置六个页面**内容只占 60% 宽度，右侧留 40% 空白**；用户名等文本被强制换行显得拥挤；KV 列表行距过大、卡片留白不一致。

根因：把表单移进模态框后，这些页面仍套着 `cols-main`（1.7fr / 1fr 双列）——右列原本放表单，现在空了，但栅格没变。

重做原则：

- **布局跟着内容走**：有真实右侧内容才用双列；否则单列铺满内容宽度。
- **表格页铺满**：用户、预设、审计等以表格为主体的页面，表格占满内容宽度，不缩在 60% 里。
- **文本不硬折行**：用户名、频道名等标识类文本单行省略（`text-overflow: ellipsis`），不再因为列窄而折成两三行。
- **密度统一**：KV 列表行距收紧到与表格一致（约 32px 行高）、卡片内边距统一 20px、卡片间距统一 16px、表单项间距统一 16px。
- **少内容页不留空**：概览页把「快捷入口」并入合适位置，运行状态分布与最近列表并排；设置页两卡改为等宽双列并顶部对齐，不出现一大一小。
- **每个页面都要检查**：11 个页面（概览/频道/日报/运行/连接器/模型/用户/预设/待确认/审计/设置）逐一用 1440px 与 390px 截图核对，内容填充率与留白一致。


### 9. 频道列表的操作入口与删除能力

用户发现频道列表连编辑、删除按钮都没有——只能点名字进详情页，而删除功能根本没有实现（后端没有对应路由）。

- 频道列表每行增加「操作」列：**编辑**（进入详情页）与**删除**。
- 删除采用**软删除**：频道标记 `deleted_at`，从列表与手机端 API 中隐藏；其运行、日报、素材记录保留，保证历史可追溯与审计链完整。不物理删除业务数据。
- 删除前二次确认（模态框），显示该频道已有的日报数、运行数，避免误删。
- 运行中的频道（queued/collecting/writing）不允许删除，提示先等待或取消。
- 删除后写审计日志。
- 用户（账号）同样支持停用；本轮先做频道删除，用户删除进非目标。

### 10. 清理生产库中的测试数据

生产库当前混有验收遗留数据：6 个无密码测试用户（`prod-verification`、`prod-verification-2`、`production-check-*`、`prod-recheck-*`、重复的 `admin`）、3 个「生产验收·…」频道及其运行与日报。

- 提供一次性清理脚本 `scripts/cleanup-test-data.mjs`：按明确规则识别测试数据，**默认 dry-run 只打印将删除的内容**，加 `--apply` 才真正执行。
- 识别规则：频道名以「生产验收」开头；用户名为 `prod-verification*` / `production-check-*` / `prod-recheck-*`，或无密码且无频道的重复 `admin`。
- 清理顺序：先删除测试频道的运行与日报（含 items 文件），再删频道，最后删用户。
- 清理前自动备份数据库到 `/tmp` 并打印路径。
- 不触碰 `admin`（有密码）与「安全频道」及其数据。


### 11. 信息架构重构：按「数据 / 配置」分组，预设并入频道

用户指出当前导航按内容/概览/管理分组不合理，且预设页与频道页重复。

**导航改为两组：**

```
数据
  频道 / 日报 / 运行记录 / 用户
配置
  模型 / 连接器 / 设置
```

「总览」保留为首页（面包屑与 logo 入口），不再单独占一个导航分组；「待确认」与「审计」留在配置组尾部（已确认 Q2=A）。

**预设归属（已确认 Q1=A）：** 预设入库 channels 时归给有密码的 admin，用 `kind=preset` 区分；不改 `user_id NOT NULL` 约束，避免重建表。

**预设并入频道：** `presets` 表与频道表字段高度重合（名称、提示词、口吻、时间表、连接器），且频道本身已有 `kind` 字段（`channel` / `follow`）。把预设降级为频道的第三个 kind：`preset`。

- 频道列表增加类型筛选（全部 / 用户频道 / 用户跟踪 / 预设）。
- 预设即「模板频道」，实例化动作改为「从此预设创建频道」，复制其配置生成一个 `kind=channel` 的新频道。
- 删除独立的 `/admin/presets` 页面与其路由；`presets` 表数据迁移到 `channels` 并把 `kind` 置为 `preset`。
- 迁移脚本 `scripts/migrate-presets-to-channels.mjs`，默认 dry-run。

**频道页右侧不再有「可用连接器」卡片**，连接器选择只在编辑弹窗内出现。

### 12. 频道编辑器重做：全弹窗、下拉、时间选择器

当前新建频道有 3 个字段（名称/归属用户/提示词/口吻），编辑页则有另一套字段，两边对不上且缺项。

**新建与编辑使用同一个弹窗表单**，字段完全一致：

| 字段 | 控件 | 说明 |
|---|---|---|
| 名称 | 文本输入 | 必填 |
| 类型 | 下拉选择 | 用户频道 / 用户跟踪 / 预设 |
| 归属用户 | 下拉选择 | 预设可为空 |
| 提示词 | 多行文本 | 必填 |
| 口吻 | 文本输入 | 可选 |
| 连接器 | **多选下拉**（原生 `<select multiple>` 或带勾选的下拉） | 取代一堆复选框 |
| 采集时间 | **专用时间选择器** | 按周一到周日分组，每天可添加多个 `HH:MM`，用 `<input type="time">`；可整行删除 |

- 采集时间不再用「逗号分隔文本框」，改为按天展开、可增删的时间条目。
- 连接器不再是一排复选框，改为下拉多选，已选项以标签形式显示在控件上方。
- 编辑入口：频道列表的「编辑」按钮与频道详情页都打开同一个弹窗，不再跳转到独立编辑表单。
- 所有新建/编辑（频道、模型 Provider、用户）统一在弹窗内完成，页面不留任何常驻表单。


### 13. 去掉 Token 设计：统一账号密码鉴权

用户决定彻底移除 Bearer Token 方案，手机端 API 也改用账号密码。

**现状问题：** Token 只在创建用户时显示一次明文、库里只存哈希；而 `bootstrap-admin.mjs` 给 admin 生成的 Token 从未输出，导致 admin 没有可用 Token，手机端 API 实际上无法使用。

**新模型（已确认 Q1=A）：**

- 邮箱概念不存在，用户名 + 密码是唯一凭证。
- 手机端新增 `POST /api/v1/login`，body `{ username, password }`：
  - 成功返回 `{ token, expiresAt, user: { id, name } }`，其中 token 是**会话凭证**（不是长期 Token）。
  - 失败统一返回 `401 unauthorized`，不区分「用户不存在」与「密码错误」。
  - 登录失败加简单限流（同一用户名 5 分钟内失败 5 次后拒绝一段时间），避免暴力破解。
- 后续所有 `/api/v1/*` 请求使用 `Authorization: Bearer <会话凭证>`，服务端按 `admin_sessions` 表校验有效期。
- 新增 `POST /api/v1/logout` 注销当前会话。
- 移除 `users.token_hash` 列与 `hashToken` / `createToken` 相关逻辑；创建用户不再签发 Token，也不再在页面显示 Token。
- 后台登录与手机端登录共用同一套会话表与过期策略（7 天），但**会话按用途区分**：后台会话不能访问手机端 API，反之亦然（用 `scope` 列区分）。
- `bootstrap-admin.mjs` 不再生成 Token。
- 更新 `API.md` 的鉴权章节。

**迁移：** 存量 `token_hash` 列保留但不再使用（SQLite 删列需重建表，风险大于收益），代码不再读写它。


### 14. 补齐手机端 API（按前端需求清单）

前端同事提交 `/var/lib/dsh/reachnews-client/docs/backend-api-requests.md`，列出 9 条问题。逐条核对源码后**全部属实**，按优先级修复。

**P0 — 会让客户端界面出错**

1. **`/cursor` 的 `briefs` 泄漏已删频道日报**：`channels` 子查询有 `deleted_at IS NULL`，`briefs` 子查询没有。客户端按 `channelId` 找不到频道，渲染成孤儿行。→ 补过滤。
2. **预设参与调度→孤儿日报**：`dueChannels` 不按 `kind` 过滤，预设会跑出日报；而前端按「预设是模板」把它剔除。→ **已确认 Q1=A：预设不参与调度**（`dueChannels` 加 `kind != 'preset'`），并给 `PATCH` / `POST /run` 加 `kind != 'preset'` 守卫，防止 owner 直接改/触发预设。
   **但用户新建频道时要能看到预设作为模板** → 新增 `GET /api/v1/presets` 与 `POST /api/v1/presets/:id/instantiate`，手机端可从预设创建自己的频道。

**P1 — 影响体验或能力缺失**

3. **日报级与运行级端点未过滤软删除**：`GET /briefs/:id`、`/briefs/:id/items/:itemId`、`GET|POST /briefs/:id/ask`、`POST /briefs/:id/regenerate`、`POST /follows {sourceBriefId}`、`POST /runs/:id/retry`、`POST /runs/:id/resume` 全部漏过滤。→ 抽 `liveBrief` / `liveRun` 帮助函数统一加过滤；`publishBrief` 也校验频道未删除。
4. **没有全量日报端点**：新增 `GET /api/v1/briefs?cursor&limit`，跨频道按 `created_at DESC, id DESC`（**必须带 id tie-breaker**，现有测试已因同毫秒打平偶发失败），返回 `{items,nextCursor}`；`brief()` DTO 增加 `channelName` / `channelKind` 减少 fan-out。
5. **负 `cursor` 从尾部倒序返回数据**：`slice(-5, ...)` 的负索引语义。→ 在 `cursorPage` 内 `Math.max(0, ...)` 并补真值表单测。

**P2 — 一致性与可维护性**

6. **`/ask` 不返回引用了哪些素材**：响应增加 `citedItemIds: string[]`（从该 brief 的 `sections[].items[].itemIds` 汇总去重），并注明是确定性应答。
7. **无法枚举连接器，手机端不能创建频道**：新增 `GET /api/v1/connectors`，只返回 `{id,name,kind}`，**不返回 config**（含 headers 有凭证泄漏风险）；`POST /api/v1/follows` 校验 `connectorIds` 必须落在可用集合内，否则 `400 invalid_connector`。
8. **字段风格不一致**：`/cursor` 与 `/ask` 历史用 snake_case、`enabled` 是整数。→ 统一 camelCase + 布尔。
9. **`POST /runs/:id/retry` 返回 `queued: {}`**：`drain(1)` 未 await 导致 Promise 被序列化。→ 删掉该字段（改由 `GET /runs/:id` 轮询）。

**文档同步**：API.md 的「软删除语义」与「已知缺口」按真实范围改写，`kind` 写明三种取值与预设是否调度，负 cursor 写真实后果。


### 15. 收尾修复前端清单剩余三条缺陷

**15.1 非法 JSON 返回 500**
`body()` 在解析失败时 `throw new Error("invalid JSON")`，被 `/api/v1/*` 的外层 `catch` 兜成 `500 internal_error`。客户端拿不到「你发错了」的信号。
→ 改为返回 `400 invalid_input`。`/api/v1/login` 与所有 `POST/PATCH` JSON 端点都受益。

**15.2 限流没有 `Retry-After`**
`429 too_many_attempts` 不带任何时间信息，客户端只能盲猜。
→ 计算该用户名在 5 分钟窗口内最早一次失败的时间，返回 `Retry-After: <秒>`；并在响应体加 `retryAfterSeconds` 便于非 HTTP 场景使用。

**15.3 同一频道并发触发多次运行**
`POST /channels/:id/run` 连点两次会产生两个 `queued` 运行，两个都会跑完整链路、产出两期日报。
→ 触发前检查该频道是否已有 `queued/collecting/writing` 运行，有则返回 `409 busy`（与 `PATCH` 的非空闲判断一致）。手机端与管理页都走同一路由逻辑。


### 16. 运行入队的原子性

A42 的防护放在路由层（先查活跃运行、再调 `runEngine.start`），两步之间不是原子操作——极端并发下两个请求可同时通过检查，各入队一个运行。

`start()` 内部顺序是 `createRun` → `drain()`，本身也没有「该频道是否已在跑」的判断。

**修法**：把「检查 + 入队」收进 `runEngine.start()` 内的同步事务。

- `start(channelId, trigger)` 用 `BEGIN IMMEDIATE` 开启写事务（SQLite 下立即取得写锁，天然互斥）。
- 事务内：统计该频道 `queued/collecting/writing` 运行数；有则 `ROLLBACK` 并返回 `{ rejected: "busy", active }`，不创建运行。
- 无则 `createRun` 并 `COMMIT`，返回 `{ runId, state }`。
- 路由层移除各自的前置检查，改为按 `start()` 的返回值分支（`409 busy` 或 `202`）。手机端与管理页共用同一逻辑，口径不会再漂移。
- 调度器 `enqueueDue` 已有「同分钟同频道去重」，但它同样依赖先查后写；一并收进事务内判断。


### 17. 时区可配置（发现于 A43 实现过程）

`scheduleKey(date, timeZone = "Asia/Shanghai")` 本身支持传入时区，但**所有调用方都只用默认值**：
`scheduler.mjs` 的 `isDue` / `dueChannels` 不传，`scheduler-daemon.mjs` 只把时区字符串打进日志，管理页三处时区名是硬编码文本。
用户改了时区不会生效。

同时 `setting()` 只 `Number(row.value)`，**无法保存字符串配置**，所以时区这项根本存不进去。

**修法：**

- `admin_settings` 增加通用读取：`settingRaw(key, fallback)` 返回原字符串；`setting()` 继续用于数字。
- 新增设置项 `timeZone`（默认 `Asia/Shanghai`），在「设置」页以文本输入 + 校验（用 `Intl.DateTimeFormat` 验证 IANA 时区名合法）。
- `isDue` / `dueChannels` / `enqueueDue` 接受并透传 `timeZone`；调度守护进程每轮从 `admin_settings` 读当前时区传入，改配置后**下一轮即生效，无需重启**。
- 管理页三处硬编码的 `Asia/Shanghai` 改为显示当前配置值；频道编辑器的时间提示同步。
- 时区非法时回退默认值并在设置页提示，不因为一个坏配置让调度停摆。


### 18. 手机端创建频道与连接器名称

iOS 客户端实测反馈（截图：编辑页显示一屏 UUID、无预设无法建频道）：

**18.1 频道 DTO 缺连接器名称**
`channel()` 只返回 `connectorIds: ["e2b8c3a5-…"]`，客户端无法显示名字，只能显示 UUID。
→ 在 channel DTO 增加 `connectors: [{ id, name, kind }]`，与 `GET /api/v1/connectors` 同结构；保留 `connectorIds` 兼容老调用。
内部按 `connector_ids_json` 顺序映射，已从代码移除的连接器标记 `removed: true` 但仍给出原名，便于客户端提示「已失效」。

**18.2 用户可增减频道连接器**
`PATCH /api/v1/channels/:id` 已支持 `connectorIds`，但契约没写清，客户端以为只读而显示成 Read-only。
→ 在 `API.md` 明确：`connectorIds` 可整体替换（数组），需通过 `GET /api/v1/connectors` 取合法集合；传入不可用的 id 返回 `400 invalid_connector`（与 follows 同一套校验）。

**18.3 手机端无法创建频道**
没有预设时用户无法建频道（`POST /api/v1/channels` 不存在）。
→ 新增 `POST /api/v1/channels`：body `{ name, prompt, tone?, schedule?, connectorIds?, enabled? }`，
`kind` 固定为 `channel`（用户不能自建 preset）。校验 `name`/`prompt` 必填、`connectorIds` 合法、`schedule` 结构合法。
成功 `201` 返回完整 channel DTO。

**18.4 非后端范围**
返回键与 Cancel 并存、时间选择器排版拥挤，均属 iOS 客户端 UI，本 change 不处理，只在给前端的说明里写清后端已提供的数据结构与建议。


### 19. 手机端删除频道与读取时区

交接文档里标注的两项遗留。

**19.1 手机端不能删除频道**
`DELETE /api/v1/channels/:id` 不存在。管理员页已有 `softDeleteChannel`（标记 `deleted_at`、保留历史数据、拒绝删除运行中的频道），直接复用。

- 校验 `user_id` 归属与 `deleted_at IS NULL`；不存在或已删返回 404。
- 有 `queued/collecting/writing` 运行时返回 `409 busy`（与 PATCH 同口径）。
- 成功返回 `200 { id, deleted: true }` 并写审计日志。
- 软删除语义与管理员页完全一致：日报/运行/素材保留，`/cursor`、`/channels`、日报级与运行级端点全部不可见。

**19.2 时区不可读**
客户端要显示「时间按哪个时区解释」（截图底部那句），但 `/api/v1/*` 没有暴露该配置。

- 新增 `GET /api/v1/settings`，返回只读配置：`{ timeZone }`。
- 不含并发上限等管理端专属项（那是服务内部调参，客户端无意义）。
- 时区配置非法或缺失时返回默认 `Asia/Shanghai`，与调度器回退逻辑一致。

## 已确认决定

- D1（Q1=A）：引入真实 agent 运行时，采集与写作都是真实子 agent，主 agent 通过工具循环派发；轨迹在执行时真实落库。采用 `@mariozechner/pi-agent-core`（ADR 0001 已选定该 SDK）。
- D2（Q2=A）：日报每个连接器组列出本期采集到的全部条目，模型只写每条的一句话摘要，不做精选。
- D3（Q3=A）：直接把现有实例 `HN 日报` 改名为主题命名（`安全频道`）并改写其提示词与连接器；历史 6 期日报保留在原频道下，不迁移、不重写。
- D4（用户追加）：整体视觉改为 StyleKit 的 Dashboard Layout 风格（深色侧栏 + 浅灰画布 + 白卡 + Indigo 强调），替换当前的有机纸质感设计；功能与信息不变，只改样式与布局。
- D5（用户追加）：代码注册表补齐多种真实可用连接器实例（当前只有 1 个，实测可达的多源已列出）。
- D6（用户追加）：添加类表单默认收起为按钮，点击弹出模态框，不再常驻展开。
- D7（用户追加）：页面布局重做——布局跟随内容（无右栏内容则单列铺满），表格页铺满宽度，标识文本单行省略不硬折行，KV 与卡片密度统一。
- D8（用户追加）：频道列表补编辑/删除入口；删除用软删除保留历史，运行中不可删。
- D9（用户追加）：提供清理生产库测试数据的脚本，默认 dry-run，执行前备份。
- D10（用户追加）：导航改按数据/配置两组；预设降级为频道的 kind 并入频道页；频道页移除右侧连接器卡片。
- D11（用户追加）：频道新建与编辑共用同一弹窗表单，连接器改多选下拉、采集时间改专用选择器，页面不留常驻表单。
- D12（Q1=A）：预设并入 channels 时归给 admin 并用 kind=preset 区分，不改 user_id 约束。
- D13（Q2=A）：待确认与审计留在配置组尾部，不并入设置页、不删除。
- D14（用户追加，Q1=A）：移除 Bearer Token 设计，手机端改为账号密码登录换取会话凭证，与后台共用会话表但按 scope 隔离。
- D15（Q1=A + 用户补充）：预设不参与调度、不出现在信息流；但用户新建频道时能看到预设作为模板，并可实例化为自己的频道。
- D16（用户追加）：收尾修复非法 JSON 500、限流缺 Retry-After、频道并发重复触发三条。
- D17（用户追加）：运行入队改为 `runEngine.start` 内的同步事务，检查与入队原子完成，路由层不再各自前置检查。
- D18（用户指出）：时区改为可配置并从 `admin_settings` 读取，`setting()` 补字符串读取能力，调度每轮读取使配置即时生效。
- D19（用户反馈）：channel DTO 补 `connectors`（含 name/kind），明确 `connectorIds` 可由用户整体替换；新增手机端 `POST /api/v1/channels`。UI 类问题交前端。
- D20（用户追加）：手机端补 `DELETE /api/v1/channels/:id`（复用软删除）与只读 `GET /api/v1/settings`（暴露 timeZone）。

## 目录结构

### 修改

- `src/admin/css.mjs`：整体替换为 Dashboard Layout 设计令牌与组件样式（深色侧栏、浅灰画布、白卡、Indigo 强调、表格与 KPI 规范、响应式断点）。
- `src/admin/layout.mjs`：登录页删除三处说明文案；外壳改为深色侧栏 + 顶部工具栏 + 内容画布。
- `src/admin/pages.mjs`：连接器页去掉新建表单、改为只读定义 + 启停；日报详情改为按连接器分组展示；新增运行轨迹视图与子 agent 详情视图。
- `src/server.mjs`：移除连接器新建路由、改为启停路由；新增子 agent 详情路由；管理 API 同步调整。
- `src/agent.mjs`：由单次 chat 调用改为基于 pi-agent-core 的 agent 运行时，主 agent 带工具循环，可派生带独立上下文的子 agent，并把步骤与工具调用写入轨迹。
- `src/run-engine.mjs`：用真实 agent 运行时驱动采集与写作，按步骤写入轨迹。
- `src/connectors.mjs`：改为连接器种类与实例的代码注册表，并提供与数据库对齐的同步逻辑。
- `src/domain.mjs`：连接器同步入口；日报 `sections` 按连接器分组写入，但结构保持兼容。
- `src/db.mjs`：新增 agent 轨迹（agent、步骤、工具调用）的持久化与增量迁移。
- `package.json`：新增 `@mariozechner/pi-agent-core` 依赖。
- `docs/preset-channels.md`：预设模板命名与内容组织按“主题即分类”调整。
- `docs/adr/`：补充 agent 轨迹与连接器注册表的决定；修订与实现不再一致的 ADR。
- `GLOSSARY.md`：补齐 agent 轨迹、连接器注册表相关术语。
- `test/`：登录页文案、连接器只读、轨迹落库与下钻、日报按连接器分组的回归测试。
- `docs/comet/changes/admin-console-insights/`：本 change 的正式产物。

### 明确不建

- 不引入 SPA、前端构建链或客户端状态管理框架；轨迹可视化仍用服务端渲染。
- 不改手机端 API 的路径、鉴权与既有字段含义。
- 不改造 Collector 的权限约束（shell/文件写入等仍按 ADR 0007 的现状）。

# 非目标

- 不新增连接器种类（X、小红书仍未实现），不实现凭证轮换、限流或沙箱收紧。
- 不做多角色权限、登录页找回密码或双因素认证。
- 不为历史已发布日报补造轨迹，也不重写历史 Brief 正文。
- 不迁移历史日报到改名后的频道（历史数据留在原频道 ID 下）。
- 不改变调度、并发、Missed/Failed 语义与 40 分钟整体时限。
- 不改变 `npm run bootstrap:admin` 的行为与 bcrypt 存储方式。

# 验收示例

- A1：登录页不再出现那三处说明文案，页面仍能完成登录，错误凭据有错误提示。
- A2：一次真实运行后，运行详情显示主 agent 的步骤时间线，工具调用可见工具名、参数摘要、结果与耗时。
- A3：主 agent 步骤中的子 agent 可点进详情页，看到该子 agent 自己的步骤与工具调用，并能返回主 agent。
- A4：轨迹来自真实执行：轨迹条目与运行时实际发生的步骤与工具调用一一对应，未执行的内容不出现。
- A5：连接器页没有新建/删除入口，管理员只能启用或禁用；定义性字段只读。
- A6：代码中移除的连接器定义不再作为可启用实例出现，仍被引用的历史记录以只读方式标注，不被静默删除。
- A7：日报正文按来源连接器分组，组内列出该连接器本期采集到的全部条目，条目仍带可解析的 `itemIds`。
- A8：手机端 API 返回的 `brief.sections` 形状不变，既有接口与已归档日报不受影响。
- A9：现有测试通过，新增的登录文案、连接器只读、轨迹下钻、日报分组测试通过。
- A16：后台整体采用 Dashboard Layout 风格：侧栏底色 `#111827`、内容画布 `#f9fafb`、卡片白底 12px 圆角 + 1px 描边、强调色 `#6366f1`；顶栏存在且含用户信息。
- A17：数值（KPI 数字与表格数值列）使用等宽数字并右对齐；表格行高不低于 40px、表头小写体征；KPI 卡只含指标名、数字与变化率。
- A18：窄屏（≤768px）侧栏收起且页面无横向溢出；1024px 以下 KPI 网格降为 2 列。
- A19：可用连接器覆盖 hn / rss / github 三类且实例数不少于 8 个，均为代码声明、可启停；重启后记录稳定不重复。
- A20：频道、Provider、预设等添加入口默认只显示按钮，点击后以模态框呈现表单；模态框可用右上角关闭、点遮罩、按 Esc 三种方式关闭，窄屏不溢出。
- A21：11 个后台页面在 1440px 下内容填充率不低于 90%（最宽卡片 / 内容区宽度），不再出现右侧 40% 空白。
- A22：标识类文本（用户名、频道名）单行显示并以省略号截断，不因列宽折成多行；KV 列表行高与表格一致（不超过 36px）。
- A23：频道列表每行有「编辑」与「删除」操作；删除经二次确认后生效，频道从列表与手机端 API 消失，其历史运行与日报仍可追溯；运行中的频道不可删除。
- A24：清理脚本默认 dry-run 只报告不修改；加 --apply 后按规则移除测试频道与测试用户，保留 admin 与安全频道，执行前生成数据库备份。
- A25：导航分为「数据」（频道/日报/运行记录/用户）与「配置」（模型/连接器/设置）两组，不再有内容/概览/管理分组。
- A26：预设不再是独立页面，而是频道的 type=预设；频道列表可按类型筛选，预设可一键实例化为用户频道；旧 /admin/presets 返回 404 或重定向。
- A27：频道新建与编辑使用同一个弹窗，字段一致且完整（名称/类型/归属/提示词/口吻/连接器/采集时间）；连接器为下拉多选，采集时间按天分组的 time 选择器可增删。
- A28：频道页右侧不再出现「可用连接器」卡片。
- A29：手机端 POST /api/v1/login 用用户名密码换取会话凭证；凭证有效期明确，错误凭据统一 401 且不泄露账号是否存在。
- A30：所有 /api/v1/* 接口改用该会话凭证鉴权；无效或过期返回 401；POST /api/v1/logout 可使当前凭证立即失效。
- A31：系统中不再存在长期 Bearer Token：创建用户不签发、页面不显示、bootstrap-admin 不生成；后台会话不能访问手机端 API，手机端凭证也不能访问后台页面。
- A32：`/cursor` 的 `briefs` 与 `channels` 都不包含已删除频道的数据。
- A33：预设不参与调度、不产出日报；`PATCH` 与 `POST /run` 拒绝操作预设频道；但 `GET /api/v1/presets` 可列出预设供选择，`POST /api/v1/presets/:id/instantiate` 能创建普通频道。
- A34：日报级与运行级端点对已删除频道一律 404（含 detail/items/ask/regenerate/retry/resume/follows 来源）。
- A35：新增 `GET /api/v1/briefs` 跨频道全量日报，带 id tie-breaker，深分页不重不漏，条目含 channelName/channelKind。
- A36：负 `cursor` 不再返回数据，也不产生负 `nextCursor`；cursorPage 有真值表单测。
- A37：`/ask` 响应含 `citedItemIds`，可映射到本期素材。
- A38：`GET /api/v1/connectors` 只返回 id/name/kind 且不含凭证；`POST /api/v1/follows` 对无效 `connectorIds` 返回 400 `invalid_connector`。
- A39：`/cursor` 与 `/ask` 历史统一 camelCase + 布尔；`retry` 不再返回空对象字段。
- A40：非法 JSON 请求体返回 `400 invalid_input` 而非 500，且不产生副作用。
- A41：登录限流返回 `429` 时带 `Retry-After` 头与 `retryAfterSeconds`，数值在窗口剩余时间内且为正数。
- A42：同一频道存在未结束运行时，再次触发返回 `409 busy`，不产生第二个运行。
- A43：运行入队是原子操作——并发发起同一频道的多个触发时，只有 1 个成功入队，其余返回 busy；调度器去重同样在事务内判断。
- A44：时区可从设置页修改并持久化（非数字字符串），调度按该时区判断到点；改后下一轮生效无需重启；非法时区被拒绝且回退默认值。
- A45：channel DTO 含 `connectors: [{id,name,kind}]`，客户端无需再用 UUID 展示；已从代码移除的连接器标 `removed: true` 并给原名。
- A46：用户可通过 `PATCH /api/v1/channels/:id` 整体替换 `connectorIds` 增删连接器，非法 id 返回 `400 invalid_connector`。
- A47：手机端可 `POST /api/v1/channels` 在无预设时创建频道，`kind` 固定 channel，必填项缺失与非法连接器均返回 400，成功返回完整 DTO。
- A48：手机端可 `DELETE /api/v1/channels/:id` 软删除自己的频道；不存在或已删 404，运行中 409，成功后从列表/详情/cursor 全部消失但历史数据保留。
- A49：`GET /api/v1/settings` 返回当前 `timeZone`；配置缺失或非法时回退 `Asia/Shanghai`；只读且不含管理端专属项。
