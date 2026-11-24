/**
 * OpenBB 来源。
 *
 * Horizon 用 Python 的 OpenBB SDK（`obb.news.company()`）。本项目是 Node，
 * 不能也不该把 Python 拉进来，所以改走 OpenBB Platform 的 HTTP 端点：
 * 同一份「按观察列表分组、按 provider 取新闻」的语义，换成 HTTP 调用。
 *
 * 没有配置端点或凭据时必须明确失败：金融数据不是「今天恰好没有」。
 */
import { getJson } from "./http.mjs";

export const DEFAULT_BASE_URL = "https://api.openbb.co/v1";

function resolveBase(options) {
  return String(options.baseUrl || process.env.OPENBB_BASE_URL || DEFAULT_BASE_URL).replace(/\/+$/, "");
}

/**
 * 取一个观察列表的新闻。
 *
 * `symbols` 一次提交（同一 provider 合并请求），Horizon 也是这么设计控成本的。
 */
export async function fetchWatchlistNews({
  symbols = [],
  provider = "yfinance",
  fetchLimit = 20,
  category = null,
  baseUrl,
  apiKey = process.env.OPENBB_API_KEY,
  headers = {},
  requestImpl = getJson,
  signal,
} = {}) {
  const base = resolveBase({ baseUrl });
  if (!symbols.length) throw new Error("OpenBB 观察列表没有配置 symbols");
  if (!apiKey) throw new Error("缺少 OPENBB_API_KEY：OpenBB 来源需要凭据");

  const params = new URLSearchParams({
    symbols: symbols.join(","),
    provider,
    limit: String(Math.max(1, Number(fetchLimit) || 20)),
  });
  const payload = await requestImpl(`${base}/news/company?${params.toString()}`, {
    headers: { authorization: `Bearer ${apiKey}`, accept: "application/json", ...headers },
    ...(signal ? { signal } : {}),
  });

  const rows = Array.isArray(payload) ? payload : payload?.results || payload?.data || [];
  if (!Array.isArray(rows)) throw new Error("OpenBB 返回结构不可识别");

  const items = [];
  for (const row of rows) {
    const url = row.url || row.link || "";
    const title = row.title || row.headline || "";
    const date = row.date || row.published_at || row.published || "";
    // 缺关键字段的行直接跳过：宁缺勿造。
    if (!url || !title || !date) continue;
    const at = new Date(date);
    if (Number.isNaN(at.getTime())) continue;
    items.push({
      title,
      url,
      content: [row.text || row.summary || row.description || "", `标的：${symbols.join(", ")}`].filter(Boolean).join("\n\n"),
      publishedAt: at.toISOString(),
      metadata: { source: "openbb", provider, symbols, category },
    });
  }
  return items;
}

/** 多个观察列表：逐个取，一个失败不影响其他；全失败才抛错。 */
export async function fetchOpenBB({ watchlists = [], baseUrl, apiKey = process.env.OPENBB_API_KEY, headers = {}, requestImpl = getJson, signal } = {}) {
  const enabled = watchlists.filter(list => list.enabled !== false);
  if (!enabled.length) return { items: [], failures: [] };

  const seen = new Set();
  const items = [];
  const failures = [];
  for (const list of enabled) {
    try {
      const rows = await fetchWatchlistNews({
        symbols: list.symbols || [],
        provider: list.provider || "yfinance",
        fetchLimit: list.fetchLimit || 20,
        category: list.category || null,
        baseUrl,
        apiKey,
        headers,
        requestImpl,
        signal,
      });
      for (const row of rows) {
        // 同一篇文章可能同时出现在多个观察列表里，按 URL 去重。
        if (seen.has(row.url)) continue;
        seen.add(row.url);
        items.push(row);
      }
    } catch (error) {
      failures.push(`${list.name || "watchlist"}（${error.message}）`);
    }
  }
  if (!items.length && failures.length) throw new Error(`OpenBB 全部观察列表失败：${failures.join("；")}`);
  return { items, failures };
}
