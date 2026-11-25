# 采集层规格

本规格描述采集模块（Collector）在归档后应具备的完整行为。它取代 `src/connectors.mjs` 中原有的三个平铺函数与 `src/connector-catalog.mjs` 中的三类九实例清单。

## Requirement: collector-result-type 统一的采集结果类型

采集层每次抓取返回一个结构化结果，而不是条目数组或抛出的异常。结果包含条目列表、按来源命名的失败信息与成功计数，并能派生出整体状态。

- `items`：本次抓取到的条目（可为零条）。
- `failures`：键为来源标识、值为失败原因的映射。
- `successful`：成功完成的请求数。
- 派生状态：无失败且有条目为 `success`；无失败且无条目为 `empty`；有失败但仍有成功请求或条目为 `partial_failure`；有失败且无任何成功为 `failure`。

### Scenario: 空结果不算失败
- **WHEN** 一个来源的请求成功返回但没有新条目
- **THEN** 结果状态为该来源的 `empty`，不产生失败记录，也不中止其他来源

### Scenario: 部分失败保留健康来源
- **WHEN** 三个来源中一个有请求错误、两个成功
- **THEN** 结果状态为 `partial_failure`，失败来源记录在 `failures`，两个成功来源的条目全部保留

### Scenario: 全部失败
- **WHEN** 所有请求都失败且没有任何条目
- **THEN** 结果状态为 `failure`，每个失败的来源都在 `failures` 里有独立条目

验收：A1

## Requirement: collector-failure-isolation 按来源隔离失败

一次运行中单个来源的失败不得中断整轮采集，也不得丢弃其他来源已经取得的素材。

### Scenario: 健康来源照常进入写作
- **WHEN** 频道启用多个连接器，其中一个抓取抛错
- **THEN** 该连接器的失败记入运行轨迹，其他连接器的素材全部保留并进入写作阶段

### Scenario: 失败对采集 agent 可见
- **WHEN** 采集子 agent 调用抓取工具而该来源失败
- **THEN** 工具返回失败原因而不是抛出未处理异常，子 agent 能如实回报本次没有取到内容

验收：A2

## Requirement: collector-rss RSS 与 Atom 解析健壮性

RSS/Atom 解析必须覆盖真实 feed 的常见形态，不能只处理最简单的 `<item><title><link>` 结构。

- 支持 CDATA 包裹的标题、链接与正文。
- 支持 Atom 的 `<link rel="alternate" href="...">`、`<entry>`、`<summary>` 与 `<content>`。
- 支持 `<content:encoded>` 作为正文来源，优先于 `<description>`。
- 日期依次回退 `published`、`updated`、`pubDate`、`dc:date`、`created`；无法解析时留空而不是丢弃条目。
- 缺少链接的条目被跳过；缺少标题时用链接兜底。
- HTML 标签被剥离成纯文本，但保留段落与代码块边界。

验收：A3

## Requirement: collector-rate-limit 限速、超时与 User-Agent

采集请求必须有显式超时、显式 User-Agent，并遵守按主机的并发与最小间隔约束。

- 每个请求有明确超时；超时算该来源失败，不无限等待。
- 请求携带可识别的 User-Agent，不使用运行时默认 UA。
- 同一主机的多个 feed 串行处理并遵守最小间隔，不同主机可并发。
- 收到 429 时读取 `Retry-After`（数值或 HTTP 日期）并退避后重试一次；重试仍失败则记为该来源失败。
- GDELT 全局遵守「每 5 秒最多一次请求」的限制。

### Scenario: 同主机串行
- **WHEN** 一次运行配置了两个同一主机下的 feed
- **THEN** 这两个 feed 串行抓取并满足最小间隔，不并发同时发出

### Scenario: 429 退避重试
- **WHEN** 来源返回 429 并带 `Retry-After`
- **THEN** 按该值等待后重试一次；成功则计入成功，仍失败则记为该来源失败并保留原因

### Scenario: 超时计为失败
- **WHEN** 请求超过配置的超时时间仍未返回
- **THEN** 该来源记为失败并记录超时原因，其他来源继续

验收：A4

## Requirement: collector-http-proxy 出口代理

采集层的所有出站请求支持通过环境变量配置的出口代理。

- 读取 `HTTPS_PROXY`、`HTTP_PROXY`、`NO_PROXY`；配置后请求经代理发出。
- 未配置代理时直连，行为与配置前一致。
- 代理设置在后台可填写，写入后加密存储，页面只回显掩码。

### Scenario: 配置代理后走代理
- **WHEN** 设置了 `HTTPS_PROXY` 并触发一次采集
- **THEN** 出站请求经该代理发出，采集结果与直连时结构一致

### Scenario: 未配置代理时直连
- **WHEN** 没有设置任何代理变量
- **THEN** 请求直连目标主机，不因缺少代理配置而失败

### Scenario: 代理凭据不回显
- **WHEN** 管理员在后台填写了带账号密码的代理地址并保存
- **THEN** 页面只显示掩码或已配置状态，不回显原文

验收：A5

## Requirement: collector-hackernews Hacker News 来源

Hacker News 来源取按分数排序的热门条目，并附上讨论热度与前若干条评论。

- 通过本机可达的 `hn.algolia.com` 端点获取条目，不依赖 `news.ycombinator.com` 或 Firebase API。
- 每条包含标题、原文链接（无原文链接时回退讨论页链接）、作者、分数、评论数。
- 附前 N 条评论（N 由连接器配置，默认 5），过滤已删除与已标记的评论，HTML 转纯文本且保留段落边界，单条评论有长度上限。
- 支持最小分数阈值与抓取条数上限。

### Scenario: 条目带分数与评论数
- **WHEN** 抓取一次 Hacker News
- **THEN** 每条素材都带分数与评论数，可用于后续排序或展示

### Scenario: 附评论
- **WHEN** 配置了抓取评论且某条目有评论
- **THEN** 该条目素材内含前 N 条评论的纯文本，已删除评论不出现

### Scenario: 最小分数过滤
- **WHEN** 配置了最小分数阈值
- **THEN** 低于阈值的条目不进入素材

验收：A6

## Requirement: collector-github GitHub 来源

GitHub 来源支持两种形态，并显式处理无 token 时的限频。

- `user_events`：取指定用户的公开动态（push、create、release 等）。
- `repo_releases`：取指定仓库的 Release。
- 配置了 `GITHUB_TOKEN` 时携带认证；未配置时按匿名额度请求。
- 触发限频（403/429）时返回明确的失败原因，包含限额与重置时间（可得时），不抛未捕获异常。

### Scenario: 用户动态
- **WHEN** 连接器配置为 `user_events` 且指定用户名
- **THEN** 该用户的公开动态作为素材写入，每条带链接与发生时间

### Scenario: 仓库 Release
- **WHEN** 连接器配置为 `repo_releases` 且指定 owner 与 repo
- **THEN** 该仓库的 Release 作为素材写入，带版本名与发布时间

### Scenario: 限频如实报错
- **WHEN** 未配置 token 且匿名额度已耗尽
- **THEN** 该来源记为失败并说明是限频，其他来源不受影响

验收：A7

## Requirement: collector-community-sources 社区与聚合来源

除 RSS、Hacker News、GitHub 外，采集层还必须实现以下来源种类，每个种类有独立的适配器与配置字段：

- `reddit`：subreddit 帖子与用户动态，可附热门评论；JSON 优先、RSS 兜底；越权与限频如实报失败。
- `telegram`：抓公开频道的网页预览（`t.me/s/<channel>`）并转纯文本。
- `twitter`：通过 Apify REST（创建 run → 轮询 → 取 dataset）取用户推文与关键词搜索，可选抓取回复；无 token 时报失败。
- `openbb`：按观察列表取金融新闻，通过可配置的 HTTP 端点，不依赖 Python SDK。
- `ossinsight`：按周期与语言取 star 增速排行，支持关键词过滤与条数上限。
- `gdelt`：按查询词取全球新闻，遵守 GDELT 的请求间隔限制。
- `google_news`：构造 `rss/search` 查询 URL（`hl`/`gl`/`ceid` 本地化）并复用 RSS 解析。

每个种类在注册表里声明自己的配置字段、是否支持全文提取、是否需要凭据、以及凭据的变量名。

### Scenario: 十类齐全
- **WHEN** 管理员打开连接器页
- **THEN** 注册表覆盖 `rss`、`hackernews`、`github`、`reddit`、`telegram`、`twitter`、`openbb`、`ossinsight`、`gdelt`、`google_news` 十个种类，每类都有可用实例

### Scenario: 数据不可用时如实报告
- **WHEN** OSS Insight 接口自报数据质量不可用并返回空
- **THEN** 该来源记为失败或空并记录原因，不伪造条目

### Scenario: 缺凭据时明确失败
- **WHEN** 某个需要凭据的来源（如 Twitter、OpenBB、LWN）没有配置凭据
- **THEN** 该来源记为失败并指出缺少哪项凭据，其他来源不受影响

验收：A8

## Requirement: collector-full-text 可选的全文提取

RSS 来源可以逐源开启全文提取，把 feed 提供的摘要替换为原文正文。

- 提取器在本项目内实现，不引入新的运行时依赖。
- 抓取原文页并剥离 `script`/`style`/`nav`/`header`/`footer`/`aside` 等非正文结构，按 `<article>` 与段落文本密度定位正文，保留段落边界。
- 提取成功时用正文替换 feed 摘要；任何失败（网络错误、超时、正文为空、页面结构无法识别）都回退到 feed 提供的摘要，**不丢弃条目**。
- 是否开启由每个 RSS 连接器单独配置。

### Scenario: 提取成功替换摘要
- **WHEN** 某个 RSS 连接器开启了全文提取且原文页可正常解析
- **THEN** 该条素材的正文是原文正文而不是 feed 摘要

### Scenario: 提取失败回退
- **WHEN** 全文提取因网络错误、超时或正文为空而失败
- **THEN** 该条素材使用 feed 提供的摘要，条目本身照常保留

### Scenario: 未开启时不做额外请求
- **WHEN** 某个 RSS 连接器没有开启全文提取
- **THEN** 不发出额外的原文页请求，直接用 feed 内容

验收：A9

## Requirement: connector-credentials 连接器凭据

连接器凭据由管理员在后台填写，加密存储于数据库，全局作用域。

- 每个连接器声明自己需要的凭据（如 `GITHUB_TOKEN`、`APIFY_TOKEN`、`OPENBB_API_KEY`、`LWN_API_KEY`），以及是否有环境变量回退。
- 后台连接器页为需要凭据的连接器提供填写入口；保存后页面只显示「已配置」与掩码，**永不回显原文**。
- 支持清除已保存的凭据。
- 凭据写入与清除都记入审计日志。
- `GET /api/v1/connectors` 以及任何面向普通用户的接口都不得包含凭据或代理地址。
- 凭据缺失时该来源报明确失败，不静默返回空。

### Scenario: 填写并掩码显示
- **WHEN** 管理员为某个连接器填写凭据并保存
- **THEN** 页面显示「已配置」与掩码，重新打开页面仍不回显原文

### Scenario: 清除凭据
- **WHEN** 管理员清除某个连接器已保存的凭据
- **THEN** 该凭据不再生效，页面回到未配置状态，审计留下记录

### Scenario: 对外接口不含凭据
- **WHEN** 普通用户请求 `GET /api/v1/connectors`
- **THEN** 响应只含 id、名称与类型，不含凭据、配置或代理地址

### Scenario: 写入受审计
- **WHEN** 管理员保存或清除凭据
- **THEN** 审计日志记录该操作、目标连接器与操作者，但不记录凭据值

验收：A10

## Requirement: connector-catalog-horizon 连接器实例目录

连接器种类与实例由代码注册表声明，实例清单采用 Horizon 官方示例配置的来源集，替换原有的三类九实例。

- 清单覆盖十个种类、共 17 个实例，全部默认启用。
- 每个实例标明名称、种类、抓取参数与是否需要凭据。
- 后台仍只提供启用与禁用；定义性字段（种类、URL、抓取参数）只读，**凭据可写**。
- 原有九条实例不再出现在代码清单中，按既有规则标记为已从代码移除并停用，被频道引用的历史记录以只读方式标注。

### Scenario: 十类十七实例
- **WHEN** 管理员打开连接器页
- **THEN** 列出 17 个实例，覆盖十个种类，每个标明类型与定义地址

### Scenario: 旧实例退场不删数据
- **WHEN** 这份新清单首次同步到已存在的数据库
- **THEN** 旧九条实例被标记为移除状态并停止参与采集，其历史记录与频道引用仍然可查

### Scenario: 凭据字段可写而定义字段只读
- **WHEN** 管理员在连接器页查看某个实例
- **THEN** 种类、URL 与抓取参数只读；只有凭据可以填写、修改与清除

### Scenario: 默认全部启用
- **WHEN** 首次同步这份清单
- **THEN** 17 个实例都处于启用状态

验收：A11

## Requirement: collector-scope-boundary 只移植采集功能的边界

本规格只覆盖"取到素材"所需的全部能力。Horizon 在采集之后的一切处理都不属于本次交付，不得为实现采集而顺带引入。

具体地，以下内容不得出现在实现中：

- AI 打分与按阈值筛选（Horizon 的 `ai`、`docs/scoring.md`、`processing.profile_settings.threshold`）。
- Profile 路由（`profile` 字段）、领域匹配、`category_groups` 分组、`topic_dedup` 去重。
- AI enrichment（补背景、生成总结、让模型解读评论区）。
- Horizon 的成稿、日报排版与分发（邮件、WeChat、Webhook、GitHub Pages）。
- Horizon 的向导、MCP 服务端、ChatGPT 配置生成，以及付费第三方提取器（firecrawl / outcrawl / specstream）。

采集层的输出是原始素材，交给项目既有的写作 agent；写作与发布链路保持现状。

### Scenario: 采集产物不被二次加工
- **WHEN** 某个来源采集到条目
- **THEN** 条目内容原样写入素材（仅有全文提取带来的正文替换），不经过打分、筛选、分类、去重或 AI 改写

### Scenario: 不引入采集之外的模块
- **WHEN** 检查本次新增与修改的代码
- **THEN** 不存在打分、阈值过滤、Profile 匹配、分类分组、AI enrichment 或任何分发通道的实现

验收：A12
