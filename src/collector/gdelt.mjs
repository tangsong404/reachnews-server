/**
 * GDELT 2.0 DOC API 来源。
 *
 * 免费、无需 key，但实测有硬性频率限制：连续请求会返回 429 并提示
 * 「每次请求间隔至少 5 秒」。这里把它当成协议的一部分：
 * 全局串行 + 至少 5 秒间隔 + 429 退避重试。
 */
import { getJson } from "./http.mjs";

export const BASE_URL = "https://api.gdeltproject.org/api/v2/doc/doc";
export const MIN_INTERVAL_MS = 5_000;

/**
 * 按查询词取全球新闻。
 *
 * 语言与国家在 GDELT 里是查询运算符（`sourcelang:` / `sourcecountry:`），
 * 不是独立参数——这是它最容易踩的坑。
 */
export async function fetchGdelt({
  query = "",
  mode = "ArtList",
  maxRecords = 75,
  timespan = null,
  language = null,
  country = null,
  category = null,
  headers = {},
  requestImpl = getJson,
  signal,
} = {}) {
  if (!query) throw new Error("GDELT 缺少 query");

  const operators = [];
  if (language) operators.push(`sourcelang:${language}`);
  if (country) operators.push(`sourcecountry:${country}`);
  const fullQuery = [query, ...operators].join(" ");

  const params = new URLSearchParams({
    query: fullQuery,
    mode,
    // DOC API 单次上限 250，超过会被拒。
    maxrecords: String(Math.max(1, Math.min(250, Number(maxRecords) || 75))),
    format: "json",
  });
  if (timespan) params.set("timespan", timespan);

  const url = `${BASE_URL}?${params.toString()}`;
  // 全局节流：GDELT 要求每次请求间隔 ≥5 秒。
  //
  // 注意不要在这里再包一层 serializeByHost —— request() 内部已经按主机排队了，
  // 两层队列在同一个主机上会互相等待，形成死锁（表现为 promise 永不 settle）。
  // 把间隔需求通过 minIntervalMs 传进请求层即可。
  const payload = await requestImpl(url, { headers, retriesOnRateLimit: 1, minIntervalMs: MIN_INTERVAL_MS, ...(signal ? { signal } : {}) });

  const articles = payload?.articles;
  // 空结果不等于失败：GDELT 查询没命中时确实没有 articles 字段。
  if (!Array.isArray(articles)) return [];

  const items = [];
  for (const article of articles) {
    const url = article.url || "";
    const title = article.title || "";
    if (!url || !title) continue;
    const seen = article.seendate || "";
    const publishedAt = parseSeenDate(seen);
    items.push({
      title,
      url,
      content: [article.domain ? `来源媒体：${article.domain}` : "", article.language ? `语言：${article.language}` : "", title].filter(Boolean).join("\n\n"),
      publishedAt,
      metadata: { source: "gdelt", domain: article.domain || "", language: article.language || "", country: article.sourcecountry || "", category },
    });
  }
  return items;
}

/** GDELT 的 seendate 是 `YYYYMMDDTHHMMSSZ`，不是标准 ISO。 */
export function parseSeenDate(value) {
  const match = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z?$/.exec(String(value || "").trim());
  if (!match) return null;
  const [, year, month, day, hour, minute, second] = match;
  const date = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day), Number(hour), Number(minute), Number(second)));
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}
