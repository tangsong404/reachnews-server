import { now } from "./db.mjs";

/**
 * 连接器注册表。
 *
 * 连接器的种类与实例都由这里声明，管理员界面只能启用或禁用，
 * 不能新建、删除或修改定义性字段（URL、抓取参数等）。
 * 唯一的例外是**凭据**：它由管理员在后台填写、加密存库（见 connector-credentials.mjs），
 * 因为凭据会轮换，写死在代码里意味着每次换 token 都要发版。
 *
 * 实例清单采用 Horizon 官方示例配置（data/config.example.json）的来源集，
 * 覆盖 10 个种类、共 17 个实例。新增或删除连接器 = 改这个文件并重启。
 */

/** 凭据字段：声明每个种类可能需要哪些凭据，以及是否必需。 */
const CREDENTIALS = Object.freeze({
  github: [{ key: "GITHUB_TOKEN", label: "GitHub Token", required: false, hint: "可选。配置后限额 5000 次/小时；不配置为 60 次/小时" }],
  twitter: [{ key: "APIFY_TOKEN", label: "Apify Token", required: true, hint: "必填。X/Twitter 抓取经 Apify actor 执行" }],
  openbb: [
    { key: "OPENBB_API_KEY", label: "OpenBB API Key", required: true, hint: "必填。OpenBB Platform HTTP 端点的凭据" },
    { key: "OPENBB_BASE_URL", label: "OpenBB Base URL", required: false, hint: "可选。默认 https://api.openbb.co/v1" },
  ],
});

export const CONNECTOR_KINDS = Object.freeze({
  rss: {
    label: "RSS / Atom",
    description: "按 Feed 地址抓取条目；支持 CDATA、content:encoded、Atom rel=alternate，可逐源开启全文提取。",
    defaultUrl: "",
    requiredConfig: ["url"],
    configFields: ["url", "category", "contentExtractor"],
    supportsFullText: true,
    minIntervalMs: 1_000,
  },
  hackernews: {
    label: "Hacker News",
    description: "按分数取热门条目，附分数、评论数与前若干条评论；走 hn.algolia.com。",
    defaultUrl: "https://hn.algolia.com/api/v1/search",
    requiredConfig: [],
    configFields: ["fetchTopStories", "minScore", "fetchComments"],
    supportsFullText: false,
  },
  github: {
    label: "GitHub",
    description: "用户公开动态（user_events）或仓库 Release（repo_releases）。未配 token 时受 60 次/小时限频。",
    defaultUrl: "https://api.github.com",
    requiredConfig: [],
    configFields: ["type", "username", "owner", "repo", "fetchLimit"],
    credentials: CREDENTIALS.github,
    supportsFullText: false,
  },
  reddit: {
    label: "Reddit",
    description: "Subreddit 帖子或用户动态，可附热门评论；JSON 优先、RSS 兜底。",
    defaultUrl: "https://www.reddit.com",
    requiredConfig: [],
    configFields: ["target", "subreddit", "username", "sort", "timeFilter", "fetchLimit", "minScore", "fetchComments"],
    supportsFullText: false,
  },
  telegram: {
    label: "Telegram",
    description: "抓公开频道的网页预览（t.me/s/<channel>）并转纯文本。",
    defaultUrl: "https://t.me/s",
    requiredConfig: ["channel"],
    configFields: ["channel", "fetchLimit"],
    supportsFullText: false,
  },
  twitter: {
    label: "Twitter / X",
    description: "经 Apify actor 抓用户推文与关键词搜索，需要 APIFY_TOKEN。",
    defaultUrl: "https://api.apify.com/v2",
    requiredConfig: [],
    configFields: ["users", "keywords", "fetchLimit", "actorId", "fetchReplyText"],
    credentials: CREDENTIALS.twitter,
    supportsFullText: false,
  },
  openbb: {
    label: "OpenBB",
    description: "按观察列表取金融公司新闻，走 OpenBB Platform 的 HTTP 端点（不依赖 Python SDK）。",
    defaultUrl: "https://api.openbb.co/v1",
    requiredConfig: ["watchlists"],
    configFields: ["watchlists"],
    credentials: CREDENTIALS.openbb,
    supportsFullText: false,
  },
  ossinsight: {
    label: "OSS Insight",
    description: "按周期与语言取 star 增速排行；上游自报数据质量不可用时如实报失败。",
    defaultUrl: "https://api.ossinsight.io/v1/trends/repos",
    requiredConfig: [],
    configFields: ["period", "languages", "keywords", "minStars", "maxItems"],
    supportsFullText: false,
  },
  gdelt: {
    label: "GDELT",
    description: "按查询词取全球新闻；遵守每 5 秒一次请求的上游限制。",
    defaultUrl: "https://api.gdeltproject.org/api/v2/doc/doc",
    requiredConfig: ["query"],
    configFields: ["query", "mode", "maxRecords", "timespan", "language", "country", "category"],
    supportsFullText: false,
  },
  google_news: {
    label: "Google News",
    description: "通过 news.google.com/rss/search 按查询词搜新闻，复用 RSS 解析。",
    defaultUrl: "https://news.google.com/rss/search",
    requiredConfig: ["query"],
    configFields: ["query", "language", "country", "ceid", "maxResults", "category"],
    supportsFullText: false,
  },
});

/**
 * 连接器实例清单（Horizon data/config.example.json 的来源集）。
 *
 * id 是稳定标识：数据库里已有同 id 记录时沿用它，保证频道引用不断。
 * 这里删掉一条定义后，数据库中未被引用的记录会在同步时被标记为已移除。
 */
export const CONNECTOR_INSTANCES = Object.freeze([
  // GitHub：用户动态 + 仓库 Release
  {
    id: "gh-torvalds-events",
    name: "GitHub · torvalds 动态",
    kind: "github",
    config: { type: "user_events", username: "torvalds", fetchLimit: 30 },
    note: "torvalds 的公开动态",
    enabledByDefault: true,
  },
  {
    id: "gh-astral-uv-releases",
    name: "GitHub · astral-sh/uv Release",
    kind: "github",
    config: { type: "repo_releases", owner: "astral-sh", repo: "uv", fetchLimit: 20 },
    note: "uv 的版本发布",
    enabledByDefault: true,
  },
  // Hacker News
  {
    id: "hn-top",
    name: "Hacker News",
    kind: "hackernews",
    config: { fetchTopStories: 20, minScore: 100, fetchComments: 5 },
    note: "按分数排序的热门条目，附热门评论",
    enabledByDefault: true,
  },
  // RSS：AI/工程/金融/硬件
  {
    id: "rss-simon-willison",
    name: "Simon Willison",
    kind: "rss",
    config: { url: "https://simonwillison.net/atom/everything/", category: "ai-tools" },
    note: "LLM 工具与实验",
    enabledByDefault: true,
  },
  {
    id: "rss-vllm-blog",
    name: "vLLM Blog",
    kind: "rss",
    config: { url: "https://vllm.ai/blog/rss.xml", category: "llm-inference", contentExtractor: true },
    note: "推理引擎的更新与实践",
    enabledByDefault: true,
  },
  {
    id: "rss-sean-goedecke",
    name: "Sean Goedecke",
    kind: "rss",
    config: { url: "https://www.seangoedecke.com/rss.xml", category: "software-engineering", contentExtractor: true },
    note: "软件工程与工程实践",
    enabledByDefault: true,
  },
  {
    id: "rss-cnbc-finance",
    name: "CNBC Finance",
    kind: "rss",
    config: {
      url: "https://search.cnbc.com/rs/search/combinedcms/view.xml?partnerId=wrss01&id=10000664",
      category: "finance",
      contentExtractor: true,
    },
    note: "金融市场新闻",
    enabledByDefault: true,
  },
  {
    id: "rss-nvidia-cuda",
    name: "NVIDIA CUDA Blog",
    kind: "rss",
    config: { url: "https://developer.nvidia.com/blog/tag/cuda/feed/", category: "cuda", contentExtractor: true },
    note: "CUDA 技术博客",
    enabledByDefault: true,
  },
  {
    id: "rss-lwn-fulltext",
    name: "LWN.net 订阅全文",
    kind: "rss",
    config: { url: "https://lwn.net/headlines/full_text?key=${LWN_API_KEY}", category: "linux" },
    credentials: [{ key: "LWN_API_KEY", label: "LWN 订阅 Key", required: true, hint: "LWN 全文 feed 需要订阅 key；缺失时该来源报 403" }],
    note: "需 LWN 订阅 key；缺凭据时如实报失败",
    enabledByDefault: true,
  },
  // Reddit
  {
    id: "reddit-machinelearning",
    name: "Reddit · r/MachineLearning",
    kind: "reddit",
    config: { target: "subreddit", subreddit: "MachineLearning", sort: "hot", timeFilter: "day", fetchLimit: 15, minScore: 50, fetchComments: 5 },
    note: "机器学习研究讨论",
    enabledByDefault: true,
  },
  {
    id: "reddit-iamthatis",
    name: "Reddit · 用户 iamthatis",
    kind: "reddit",
    config: { target: "user", username: "iamthatis", sort: "new", fetchLimit: 10 },
    note: "指定用户的提交",
    enabledByDefault: true,
  },
  // Telegram
  {
    id: "telegram-zaihuapd",
    name: "Telegram · zaihuapd",
    kind: "telegram",
    config: { channel: "zaihuapd", fetchLimit: 20 },
    note: "公开频道消息",
    enabledByDefault: true,
  },
  // Twitter / X
  {
    id: "twitter-core",
    name: "Twitter / X",
    kind: "twitter",
    config: {
      users: ["karpathy", "ylecun"],
      keywords: [],
      fetchLimit: 10,
      fetchReplyText: false,
      maxRepliesPerTweet: 3,
      maxTweetsToExpand: 10,
      replyMinLikes: 5,
      actorId: "altimis~scweet",
    },
    note: "需要 APIFY_TOKEN；缺凭据时如实报失败",
    enabledByDefault: true,
  },
  // OpenBB
  {
    id: "openbb-megacaps",
    name: "OpenBB · megacaps",
    kind: "openbb",
    config: {
      watchlists: [
        { name: "megacaps", enabled: true, provider: "yfinance", fetchLimit: 20, category: "equities", symbols: ["AAPL", "MSFT", "NVDA", "GOOGL", "AMZN", "META", "TSLA"] },
      ],
    },
    note: "需要 OPENBB_API_KEY",
    enabledByDefault: true,
  },
  // OSS Insight
  {
    id: "ossinsight-trending",
    name: "OSS Insight 趋势仓库",
    kind: "ossinsight",
    config: { period: "past_24_hours", languages: ["All", "Python", "TypeScript"], keywords: [], minStars: 10, maxItems: 30 },
    note: "按 star 增速的热门仓库",
    enabledByDefault: true,
  },
  // GDELT
  {
    id: "gdelt-ai",
    name: "GDELT",
    kind: "gdelt",
    config: { query: "artificial intelligence", mode: "ArtList", maxRecords: 75, category: "news" },
    note: "按查询词搜全球新闻；上游限制每 5 秒一次请求",
    enabledByDefault: true,
  },
  // Google News
  {
    id: "google-news-ai",
    name: "Google News",
    kind: "google_news",
    config: { query: "artificial intelligence", language: "en", country: "US", maxResults: 100, category: "news" },
    note: "按查询词搜新闻",
    enabledByDefault: true,
  },
]);

export function connectorKind(kind) {
  return CONNECTOR_KINDS[kind] || null;
}

export function hasConnectorKind(kind) {
  return Object.hasOwn(CONNECTOR_KINDS, kind);
}

/**
 * 该连接器需要哪些凭据：实例级声明优先，其次看种类级声明。
 *
 * 传进来的通常是数据库行（不含代码里的声明字段），所以按 id 回查一次实例声明；
 * 找不到时才退回种类级声明。这样实例级特例（如 LWN 的订阅 key）不会在界面上失踪。
 */
export function connectorCredentials(connector) {
  const inline = Array.isArray(connector?.credentials) ? connector.credentials : null;
  if (inline?.length) return inline;
  const instance = connector?.id ? CONNECTOR_INSTANCES.find(entry => entry.id === connector.id) : null;
  if (Array.isArray(instance?.credentials) && instance.credentials.length) return instance.credentials;
  return CONNECTOR_KINDS[connector?.kind]?.credentials || [];
}

/**
 * 把代码里的实例同步到数据库。
 *
 * - 代码声明的实例：不存在则创建，已存在则更新名称/种类/配置（定义性字段以代码为准）。
 * - 代码已移除的实例：不删除记录，只标记 `removed`，保留频道引用可追溯。
 * - 代码声明的实例重新出现时，清掉 `removed` 标记并恢复为可用。
 *
 * 注意：这里**不动 enabled**（已存在的记录）——管理员停用过的连接器
 * 不该因为一次重启就被悄悄打开。只有新建时才用 enabledByDefault。
 */
export function syncConnectors(db) {
  const columns = new Set(db.prepare("PRAGMA table_info(connectors)").all().map(column => column.name));
  if (!columns.has("removed")) db.exec("ALTER TABLE connectors ADD COLUMN removed INTEGER NOT NULL DEFAULT 0");
  // source 只标记这条记录从哪来：'code' 表示当前代码清单声明，'unknown' 表示来源不明（例如历史遗留）。
  // 不用它判断能不能启用，启用资格始终取决于 id 是否在 CONNECTOR_INSTANCES 里。
  if (!columns.has("source")) db.exec("ALTER TABLE connectors ADD COLUMN source TEXT NOT NULL DEFAULT 'unknown'");

  const declared = new Set(CONNECTOR_INSTANCES.map(instance => instance.id));
  const insert = db.prepare("INSERT INTO connectors(id,name,kind,config_json,enabled,removed,source,created_at) VALUES(?,?,?,?,?,0,'code',?)");
  const update = db.prepare("UPDATE connectors SET name=?, kind=?, config_json=?, removed=0, source='code' WHERE id=?");

  for (const instance of CONNECTOR_INSTANCES) {
    const configJson = JSON.stringify(instance.config || {});
    const existing = db.prepare("SELECT id FROM connectors WHERE id=?").get(instance.id);
    if (existing) update.run(instance.name, instance.kind, configJson, instance.id);
    else insert.run(instance.id, instance.name, instance.kind, configJson, instance.enabledByDefault === false ? 0 : 1, now());
  }

  // 代码移除的定义：标记 removed 并同时停用，避免任何读取路径误当成可用来源。
  // 记录本身保留，频道引用仍可追溯；恢复代码定义后会被 update 语句重新启用状态由代码决定。
  const known = db.prepare("SELECT id FROM connectors").all();
  const markRemoved = db.prepare("UPDATE connectors SET removed=1, enabled=0, source='unknown' WHERE id=?");
  for (const row of known) {
    if (!declared.has(row.id)) markRemoved.run(row.id);
  }

  return { declared: CONNECTOR_INSTANCES.length, removed: known.filter(row => !declared.has(row.id)).length };
}

/** 频道里仍引用着、但代码已移除的连接器；用于界面上的只读标注。 */
export function removedConnectorIds(db) {
  return new Set(db.prepare("SELECT id FROM connectors WHERE removed=1").all().map(row => row.id));
}

/** 该连接器被哪些频道引用。 */
export function connectorChannels(db, connectorId) {
  return db.prepare("SELECT id, name, connector_ids_json FROM channels").all()
    .filter(row => {
      try { return JSON.parse(row.connector_ids_json || "[]").includes(connectorId); } catch { return false; }
    })
    .map(row => ({ id: row.id, name: row.name }));
}
