/**
 * Google News 来源。
 *
 * 走免 key 的 RSS 搜索端点 `news.google.com/rss/search`，再复用 RSS 解析。
 * 时间窗与本地化都通过查询参数/运算符表达：
 * - `when:Nh` / `when:Nd` 表时间窗，超过 100 小时改用 `after:YYYY-MM-DD`
 * - `hl` 语言、`gl` 国家、`ceid` 默认 `{country}:{language}`
 *
 * 标题通常是「Headline - Publisher」格式，发布者另外在 `source` 里，这里做防御性提取。
 */
import { parseFeed } from "./rss.mjs";
import { getText } from "./http.mjs";

export const BASE_URL = "https://news.google.com/rss/search";

/** 构造查询 URL。时间窗按小时或天表达，与 Google News 的运算符一致。 */
export function buildGoogleNewsUrl({ query = "", language = "en", country = "US", ceid = null, since = null, maxResults = 100 } = {}) {
  if (!query) throw new Error("Google News 缺少 query");

  let fullQuery = query;
  if (since) {
    const sinceDate = since instanceof Date ? since : new Date(since);
    if (!Number.isNaN(sinceDate.getTime())) {
      const hours = Math.max(1, Math.floor((Date.now() - sinceDate.getTime()) / 3_600_000));
      fullQuery = hours <= 100 ? `${query} when:${hours}h` : `${query} after:${sinceDate.toISOString().slice(0, 10)}`;
    }
  }

  // q 里的 `when:` / `after:` 是 Google 的查询运算符，空格也要保留成 +，
  // 所以这里手工拼接而不走 URLSearchParams（它会把冒号编码成 %3A）。
  const encodedQuery = encodeURIComponent(fullQuery).replace(/%20/g, "+");
  const ceidValue = ceid || `${country}:${language}`;
  return `${BASE_URL}?q=${encodedQuery}&hl=${encodeURIComponent(language)}&gl=${encodeURIComponent(country)}&ceid=${encodeURIComponent(ceidValue)}`;
}

/** 从「标题 - 发布者」里剥出标题与发布者；格式不符时保留原标题。 */
export function splitHeadline(title, publisher = "") {
  const text = String(title || "").trim();
  if (publisher) {
    const suffix = ` - ${publisher}`;
    if (text.endsWith(suffix)) return { title: text.slice(0, -suffix.length).trim(), publisher };
  }
  const match = /^(.*) - ([^-]{2,40})$/.exec(text);
  if (match) return { title: match[1].trim(), publisher: publisher || match[2].trim() };
  return { title: text, publisher };
}

/**
 * 抓取 Google News 搜索结果。
 *
 * 单条解析失败只跳过该条；`maxResults` 是上限，实际条数可能更少。
 */
export async function fetchGoogleNews({
  query = "",
  language = "en",
  country = "US",
  ceid = null,
  maxResults = 100,
  since = null,
  headers = {},
  requestImpl = getText,
  signal,
} = {}) {
  const url = buildGoogleNewsUrl({ query, language, country, ceid, since, maxResults });
  const xml = await requestImpl(url, { headers, ...(signal ? { signal } : {}) });
  const entries = parseFeed(xml).slice(0, Math.max(1, Math.min(100, maxResults)));

  return entries.map(entry => {
    const { title, publisher } = splitHeadline(entry.title);
    return {
      title: title || entry.url,
      url: entry.url,
      content: entry.content || title,
      publishedAt: entry.publishedAt,
      metadata: { source: "google_news", publisher, language, country },
    };
  });
}
