# 目标

把 Reach News 的采集模块重建为一套结构化的多来源采集层，对齐 [Thysrael/Horizon](https://github.com/Thysrael/Horizon) 的设计取舍——分来源的抓取器、按来源隔离的失败结果、显式的限速与 User-Agent、可选的全文提取器、带分数与评论的社区源、每来源独立的配置字段——**但不引入它的 Python 实现与任何依赖**，全部用本项目的 Node.js（`.mjs`，Node 26，`node:sqlite`，无原生编译能力）重写。

同时把连接器清单整体替换为 Horizon 官方示例配置 `data/config.example.json` 声明的那套来源；直连不可用的来源通过出口代理、管理员填写的凭据或快速失败隔离来处理，而不是靠删掉它们来规避。

# 范围

## 目录结构

### 新建

- `src/collector/rss.mjs` — RSS/Atom 适配器：CDATA、`content:encoded`、Atom `link rel=alternate`、多日期字段回退、同主机串行与限速、429 读 `Retry-After` 退避重试、显式 UA。
- `src/collector/hackernews.mjs` — HN 适配器：走 `hn.algolia.com`（本机可达）取按分数排序的条目，含 `points`、`num_comments`、作者与前 N 条评论（过滤 deleted/dead，HTML 转纯文本并保留段落边界）。
- `src/collector/github.mjs` — GitHub 适配器：`user_events`（`/users/{u}/events/public`）与 `repo_releases`（`/repos/{o}/{r}/releases`）两种形态；无 token 时显式处理 60 次/小时限频并如实报失败。
- `src/collector/reddit.mjs` — Reddit 适配器：subreddit 列表 + 用户动态 + 热门评论；JSON 优先、RSS 兜底；429 读 `Retry-After` 重试一次。
- `src/collector/telegram.mjs` — Telegram 适配器：`t.me/s/<channel>` 网页预览解析并转纯文本。
- `src/collector/twitter.mjs` — X/Twitter 适配器：走 Apify REST（创建 run → 轮询 → 取 dataset），token 由管理员填写；无 token 时报失败而非静默为空。
- `src/collector/openbb.mjs` — OpenBB 适配器：不引入 Python SDK，改调可配置的 OpenBB Platform HTTP 端点，按观察列表取新闻。
- `src/collector/ossinsight.mjs` — OSS Insight 适配器：按 `period` + `language` 取 star 增速排行，支持关键词过滤与条数上限；API 自报 `data_quality: unavailable` 时如实报失败/空，**不伪造条目**。
- `src/collector/gdelt.mjs` — GDELT 适配器：按查询词取全球新闻，遵守「每 5 秒一次请求」的限制，429 时退避重试。
- `src/collector/googlenews.mjs` — Google News 适配器：构造 `rss/search` 查询 URL（`hl`/`gl`/`ceid` 本地化），复用 RSS 解析。
- `src/collector/extract.mjs` — 内置全文提取器：去 `script/style/nav/header/footer/aside`、按 `<article>`/`<p>` 文本密度取正文、保留段落；**零新依赖**；失败回退 feed 摘要。
- `src/collector/http.mjs` — 共享 HTTP 层：超时、显式 UA、按主机的并发与最小间隔、429/5xx 退避重试、出口代理支持。
- `src/collector/result.mjs` — 统一结果类型：`items`、按来源命名的 `failures`、成功计数，派生 `success` / `empty` / `partial_failure` / `failure`。
- `src/connector-credentials.mjs` — 连接器凭据的加密存取（全局作用域），与后台表单共用。
- `test/collector.test.mjs` — 各适配器、失败隔离、限速重试、解析健壮性、凭据加密的单元测试。
- `docs/comet/specs/collector/spec.md` — 采集层新 capability 的完整目标规格。

### 修改

- `src/connectors.mjs` — 从三个平铺函数改为「按 kind 分派到适配器 + 返回统一结果类型」；保留 `collect(db, runId, connector, opts)` 入口签名，避免调用方大改。
- `src/connector-catalog.mjs` — `CONNECTOR_KINDS` 从 3 类扩到 10 类，携带每类的配置字段、并发、限速、默认 UA、是否支持全文提取、所需凭据变量名等抓取元信息；`CONNECTOR_INSTANCES` 整体替换为 Horizon 示例配置那套（见下）。
- `src/run-engine.mjs` — `collectAndWriteFallback` 从「串行且任一失败即中断」改为「按来源隔离，健康来源结果保留，失败进运行轨迹」。
- `src/agent.mjs` — `fetch_source` 工具返回结构化结果（成功条数 / 失败原因 / 状态），不再把异常整体抛给模型，便于采集子 agent 如实回报。
- `src/domain.mjs` — `addItem` 的 `metadata` 承载来源类型、抓取耗时、是否全文提取等结构化信息（不改变既有字段）。
- `src/db.mjs` — 新增连接器凭据表（加密存储，全局作用域）与必要的增量补列。
- `src/admin/pages.mjs` — 连接器页新增「凭据」列（只显示已配置/未配置与缺失变量名）与逐连接器凭据填写弹窗（提交后回显掩码，永不回显原文）。
- `src/server.mjs` — 连接器凭据的提交/清除路由与审计；`GET /api/v1/connectors` 继续不含任何凭证。
- `docs/comet/changes/collector-rebuild/specs/admin-console/delta.yaml` — 记录连接器页与连接器目录相关 requirement 的变更。

### 明确不建

- 不引入 Horizon 的 Python 代码、`feedparser`、`trafilatura`、`httpx`、OpenBB Python SDK，也不引入任何新的 npm 依赖。
- 不做 Horizon 的 AI 打分、Profile/阈值筛选、去重、日报推送（邮件 / 微信 / Webhook）——都不属于采集模块。
- 不引入前端构建或新页面框架；连接器页仍在既有 SSR 管理界面内。
- 不改动频道、日报、订阅等既有领域模型与 API 形状；`connectorIds` 与 `sections.connectorId` 保持兼容。

# 非目标

**本 change 只移植 Horizon 的采集能力，不移植它的任何其它能力。** 具体地：只取「分来源抓取 → 统一结果 → 失败隔离 → 可选全文提取 → 凭据与代理」这条链路；Horizon 的评分、筛选、增强、去重、成稿、分发一律不进入本项目，下面逐条列出。这不是"暂缓"，而是本次交付的边界——Builder 不得顺手实现其中任何一项。

- 不实现 Horizon 的 AI 打分（`ai`、`docs/scoring.md`：按阈值过滤条目、给条目打分排序）。
- 不实现 Horizon 的 Profile 路由（`profile` 字段）、`processing.profile_settings` 阈值与 `topic_dedup`，也不实现 `category_groups` 分组：频道本身就是分类，日报按来源连接器分组（既有 ADR 0013）。
- 不实现 Horizon 的 enrichment（AI 补背景、总结、抓取评论区并让模型解读）与任何"让模型二次加工素材"的步骤：素材原样进入既有写作 agent，写作仍由本项目自己的 writer 完成。
- 不实现 Horizon 的 `collection.time_window_hours` 采集窗口：Reach News 的语义是「每次触发产生一期」，时间窗由频道的采集时间表决定。
- 不实现 Horizon 的邮件订阅/退订（`email`）、WeChat/Webhook 推送、GitHub Pages 日报站：本项目只交付 API 契约，客户端自行轮询。
- 不移植 Horizon 的向导（`horizon-wizard`）、MCP 服务端、ChatGPT 配置生成、内容提取器的付费第三方实现（firecrawl / outcrawl / specstream）。
- 不把 `data/presets.json` 的 31 条向导精选源展开成实例（用户已选 Q10=A，只取 `config.example.json`）。
- 不实现每用户自有凭据（Q9=A：只做全局凭据）。

# 关键决定

## 已完成的事实调查

| 事实 | 结论 | 依据 |
|---|---|---|
| Horizon 语言栈 | Python 3 + httpx + feedparser + pydantic；抓取器继承 `BaseScraper.fetch(since) -> FetchResult` | `src/scrapers/`、`docs/scrapers.md` |
| 本项目语言栈 | Node 26.13.1、纯 `.mjs`、`node:sqlite`、无原生编译能力 | `package.json`、`docs/design-status.md` |
| HN 可达端点 | `hacker-news.firebaseio.com` 本机超时；`hn.algolia.com` 可达，含 `points`/`num_comments`/评论树 | 实测 |
| GitHub | `api.github.com` 可达；无 token 时 core 限额 60 次/小时 | 实测 `/rate_limit` |
| 可达的 RSS | Simon Willison、vLLM Blog、Sean Goedecke、CNBC Finance、NVIDIA CUDA、Lobsters、arXiv、Cloudflare、OpenAI News、TechCrunch、The Verge、Ars Technica、MIT Tech Review、LWN headlines、Phoronix、Solidot、36氪、InfoQ、量子位、少数派、Product Hunt | 实测 HTTP 200 + 有效 feed |
| 不可达 | `news.google.com`、`www.reddit.com`/`old.reddit.com`、`x.com`/`twitter.com`、`t.me`/`telegram.me`、`news.ycombinator.com`、`api.telegram.org`（IPv4/IPv6 均超时） | 实测 |
| 不可靠 | GDELT 持续 429（要求 ≥5 秒间隔）；OSS Insight API 可达但 `trends/repos` 自报 `data_quality: unavailable` 返回空 | 实测 |
| LWN 全文 | `lwn.net/headlines/full_text` 403（需订阅 key） | 实测 |
| 出口代理 | 环境无 `HTTP(S)_PROXY`；Node 26 支持 `--use-env-proxy`，`undici.ProxyAgent` 可用 | `node --help`、`require('undici')` |
| 现有采集缺陷 | 任一来源抛错整批失败；RSS 用自制正则（不支持 `content:encoded`、多 `<link>`、Atom `rel`、日期回退）；无超时/重试/UA；GitHub 失败即整轮中断 | `src/connectors.mjs`（30 行）、`src/run-engine.mjs:72-80` |

## 已确认的用户决定

| 编号 | 决定 | 选择 |
|---|---|---|
| Q1 | 来源种类范围 | 对齐 Horizon 的 **10 类**：`rss`、`hackernews`、`github`、`reddit`、`telegram`、`twitter`、`openbb`、`ossinsight`、`gdelt`、`google_news` |
| Q2 | 全文提取 | **内置实现，零新依赖**；逐源可选，失败回退 feed 摘要 |
| Q3 | 实例规模 | 约 16（后由 Q10 精化为 17） |
| Q4 | 失败语义 | **按来源隔离，保留健康来源**；每来源独立 `success`/`empty`/`partial_failure`/`failure` |
| Q5 | 不可达来源 | **启用**，由用户提供凭据；后台预留凭据填写处 |
| Q6 | 凭据存放 | **后台表单填写，存库加密**；页面回显掩码 |
| Q7 | 无凭据但不可达 | **采集层支持出口代理**（`HTTPS_PROXY` 等），配了就走代理 |
| Q8 | 实例清单 | **只用 Horizon 的配置，原有 9 条全部丢弃** |
| Q9 | 凭据作用域 | **只做全局凭据** |
| Q10 | 采用哪份 Horizon 清单 | **`data/config.example.json`**（10 类 17 个实例） |

## 连接器实例清单（替换全部原有 9 条）

| # | 名称 | kind | 配置 | 默认启用 |
|---|---|---|---|---|
| 1 | GitHub · torvalds 动态 | `github` | `{ type: "user_events", username: "torvalds" }` | 是 |
| 2 | GitHub · astral-sh/uv Release | `github` | `{ type: "repo_releases", owner: "astral-sh", repo: "uv" }` | 是 |
| 3 | Hacker News | `hackernews` | `{ fetch_top_stories: 20, min_score: 100 }` | 是 |
| 4 | Simon Willison | `rss` | `{ url: "https://simonwillison.net/atom/everything/", category: "ai-tools" }` | 是 |
| 5 | vLLM Blog | `rss` | `{ url: "https://vllm.ai/blog/rss.xml", category: "llm-inference", contentExtractor: true }` | 是 |
| 6 | Sean Goedecke | `rss` | `{ url: "https://www.seangoedecke.com/rss.xml", category: "software-engineering", contentExtractor: true }` | 是 |
| 7 | CNBC Finance | `rss` | `{ url: "https://search.cnbc.com/rs/search/combinedcms/view.xml?partnerId=wrss01&id=10000664", category: "finance", contentExtractor: true }` | 是 |
| 8 | NVIDIA CUDA Blog | `rss` | `{ url: "https://developer.nvidia.com/blog/tag/cuda/feed/", category: "cuda", contentExtractor: true }` | 是 |
| 9 | LWN.net 订阅全文 | `rss` | `{ url: "https://lwn.net/headlines/full_text", category: "linux" }`，需 `LWN_API_KEY` | 是 |
| 10 | Reddit · r/MachineLearning | `reddit` | `{ target: "subreddit", subreddit: "MachineLearning", sort: "hot", timeFilter: "day", fetchLimit: 15, minScore: 50, fetchComments: 5 }` | 是 |
| 11 | Reddit · 用户 iamthatis | `reddit` | `{ target: "user", username: "iamthatis", sort: "new", fetchLimit: 10 }` | 是 |
| 12 | Telegram · zaihuapd | `telegram` | `{ channel: "zaihuapd", fetchLimit: 20 }` | 是 |
| 13 | Twitter / X | `twitter` | `{ users: ["karpathy","ylecun"], fetchLimit: 10, fetchReplyText: false, maxRepliesPerTweet: 3, maxTweetsToExpand: 10, replyMinLikes: 5, actorId: "altimis~scweet" }`，需 `APIFY_TOKEN` | 是 |
| 14 | OpenBB · megacaps | `openbb` | `{ name: "megacaps", symbols: ["AAPL","MSFT","NVDA","GOOGL","AMZN","META","TSLA"], provider: "yfinance", fetchLimit: 20, category: "equities" }` | 是 |
| 15 | OSS Insight 趋势仓库 | `ossinsight` | `{ period: "past_24_hours", languages: ["All","Python","TypeScript"], minStars: 10, maxItems: 30 }` | 是 |
| 16 | GDELT | `gdelt` | `{ query: "artificial intelligence", mode: "ArtList", maxRecords: 75, category: "news" }` | 是 |
| 17 | Google News | `google_news` | `{ query: "artificial intelligence", language: "en", country: "US", maxResults: 100, category: "news" }` | 是 |

合计 **17 个实例、10 个种类**，全部默认启用（Q5）。原有 9 条实例在 `syncConnectors` 同步时按既有规则标记 `removed=1` 并停用，保留频道引用可追溯（ADR 0010）。

凭据变量名（Q6：后台表单填写并存库加密，环境变量作为回退）：

| 连接器 | 凭据 |
|---|---|
| GitHub（#1、#2） | `GITHUB_TOKEN`（可选；无 token 时 60 次/小时，超限如实报失败） |
| Twitter / X（#13） | `APIFY_TOKEN`（必需；缺失时该来源报失败，不静默为空） |
| OpenBB（#14） | `OPENBB_API_KEY` 与 `OPENBB_BASE_URL`（必需） |
| LWN（#9） | `LWN_API_KEY`（必需；缺失时该来源报失败） |
| 其余 13 个 | 无凭据 |

出口代理（Q7）：采集层读取 `HTTPS_PROXY` / `HTTP_PROXY` / `NO_PROXY`，配置后所有采集请求经代理发出，未配置则直连。代理本身也作为全局设置项在后台可填（同样加密存储）。

## 与既有已验收约束的关系

- A19「不可用的来源不得写入代码清单」来自已归档的 `admin-usability`。本次 Q5 + Q8 + Q10 明确改变了这条约束：来源可声明并启用，但不可达时**必须如实报失败**（`failure` / `partial_failure`）而不是伪造条目或静默返回空。该变化在 `specs/admin-console/delta.yaml` 的 `connector-instance-catalog` 里显式记录为新旧替代关系。
- ADR 0010「后台只能启停」被 Q6 扩展：定义性字段（kind、URL、抓取参数）仍由代码声明且只读；**只有凭据可写**，且写入后只回显掩码。

# 验收示例

1. 采集层每次抓取返回结构化结果，包含条目、按来源命名的失败信息与成功计数，并能派生 `success` / `empty` / `partial_failure` / `failure` 四种状态；成功但无新条目记为 `empty` 而非失败。
2. 单个来源失败不中断整轮采集：健康来源的素材全部保留并进入写作，失败来源记入运行轨迹，采集子 agent 通过工具返回值看到失败原因而不是未处理异常。
3. RSS/Atom 解析覆盖 CDATA 标题、链接与正文，Atom `rel="alternate"`、`<entry>`、`<summary>`、`<content>`，`<content:encoded>` 优先于 `<description>`，日期在 `published`/`updated`/`pubDate`/`dc:date`/`created` 间回退；缺链接跳过、缺标题用链接兜底、HTML 转纯文本但保留段落边界。
4. 每个采集请求有显式超时与显式 User-Agent；同主机多个 feed 串行并满足最小间隔，不同主机可并发；收到 429 时读 `Retry-After` 退避重试一次；GDELT 遵守每 5 秒最多一次请求；超时记为来源失败。
5. 采集层读取 `HTTPS_PROXY` / `HTTP_PROXY` / `NO_PROXY`，配置后所有出站请求经代理发出，未配置时直连且行为不变；代理地址含账号密码时后台只显示掩码。
6. Hacker News 来源通过 `hn.algolia.com` 取按分数排序的条目，每条带标题、原文链接（无则回退讨论页）、作者、分数、评论数，并附前 N 条评论的纯文本（过滤已删除与已标记，保留段落边界，有长度上限）。
7. GitHub 来源支持 `user_events` 与 `repo_releases` 两种形态；配置 `GITHUB_TOKEN` 时携带认证；触发限频时返回包含限额与重置时间的明确失败原因，不抛未捕获异常。
8. 注册表覆盖 `rss`、`hackernews`、`github`、`reddit`、`telegram`、`twitter`、`openbb`、`ossinsight`、`gdelt`、`google_news` 十个种类且每类都有适配器；缺凭据或数据不可用（如 OSS Insight 自报 `data_quality: unavailable`）时该来源明确报失败并指出原因，不伪造条目、不静默为空。
9. RSS 连接器可逐源开启内置全文提取（零新运行时依赖）：剥离非正文结构后取正文替换 feed 摘要；提取遇到网络错误、超时、正文为空或结构无法识别时回退 feed 摘要且不丢弃条目；未开启时不发额外原文页请求。
10. 连接器凭据由管理员在后台填写、加密存储、全局作用域，保存后只显示已配置与掩码、永不回显原文，支持清除并记入审计；`GET /api/v1/connectors` 及任何面向普通用户的接口都不含凭据或代理地址；缺凭据时该来源报明确失败。
11. 连接器清单替换为 Horizon 示例配置的来源集：十个种类共 17 个实例、全部默认启用、每个标明类型与定义地址；原有九条实例被标记为已从代码移除并停用、仍被引用时以只读方式标注；定义性字段只读，凭据是唯一可写的连接器字段。
12. 交付范围严格限定在采集功能：不出现 AI 打分、按阈值筛选、Profile 路由、`category_groups` 分组、`topic_dedup`、AI enrichment、Horizon 的成稿与分发（邮件/WeChat/Webhook/Pages）任何一项；素材原样交给现有写作 agent，写作与发布链路不变。
