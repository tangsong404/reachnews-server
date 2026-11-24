/**
 * OSS Insight 来源：按 star 增速取热门仓库。
 *
 * 实测的坑：接口可达，但 `trends/repos` 目前在响应里自报
 * `data_quality.status = "unavailable"` 并返回空 rows —— 此时必须如实报失败/空，
 * 绝不能把空当成「今天没有热门仓库」，更不能伪造条目。
 */
import { getJson } from "./http.mjs";

export const BASE_URL = "https://api.ossinsight.io/v1/trends/repos";

function stars(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : 0;
}

/**
 * 取一个 (period, language) 组合的趋势仓库。
 *
 * 返回 `{ items, degraded }`：`degraded` 为真表示上游自报数据质量不可用。
 */
export async function fetchTrending({ period = "past_24_hours", language = "All", headers = {}, requestImpl = getJson, signal } = {}) {
  const params = new URLSearchParams({ period, language });
  const payload = await requestImpl(`${BASE_URL}?${params.toString()}`, {
    headers: { accept: "application/json", ...headers },
    ...(signal ? { signal } : {}),
  });

  const quality = payload?.data_quality || {};
  const rows = payload?.data?.rows || payload?.data?.result?.rows || [];
  if (quality.status && quality.status !== "ok" && quality.status !== "available") {
    // 上游明说「这份排名算不出来」，那就不要假装它是空结果。
    return { items: [], degraded: true, reason: quality.reason || `data_quality: ${quality.status}` };
  }
  if (!Array.isArray(rows)) throw new Error("OSS Insight 返回结构不可识别");

  return { items: rows.map(rowToItem).filter(Boolean), degraded: false };
}

function rowToItem(row) {
  const repo = row.repo_name || row.repo || row.name || "";
  if (!repo) return null;
  const url = `https://github.com/${repo}`;
  const gained = stars(row.stars_gained ?? row.total_stars_gained ?? 0);
  const total = stars(row.stars ?? row.total_stars ?? 0);
  const description = row.description || row.repo_description || "";
  const collections = row.collection_names || row.collections || [];
  return {
    title: `${repo} +${gained} star`,
    url,
    content: [description, `本次新增 ${gained} star，总计 ${total} star`].filter(Boolean).join("\n\n"),
    publishedAt: null,
    metadata: {
      source: "ossinsight",
      repo,
      starsGained: gained,
      stars: total,
      language: row.language || row.primary_language || "",
      collections,
    },
  };
}

/**
 * 多语言抓取 + 关键词过滤 + 条数上限。
 *
 * 关键词匹配行列出的位置与 Horizon 一致：描述、仓库名、所属集合名。
 * 所有语言都 degraded 时抛错，让上层如实记为失败。
 */
export async function fetchOSSInsight({
  period = "past_24_hours",
  languages = ["All"],
  keywords = [],
  minStars = 0,
  maxItems = 30,
  headers = {},
  requestImpl = getJson,
  signal,
} = {}) {
  const wanted = keywords.map(keyword => String(keyword).toLowerCase()).filter(Boolean);
  const seen = new Set();
  const items = [];
  const failures = [];
  let degradedCount = 0;

  for (const language of languages) {
    try {
      const { items: rows, degraded, reason } = await fetchTrending({ period, language, headers, requestImpl, signal });
      if (degraded) {
        degradedCount += 1;
        failures.push(`${language}（上游数据质量不可用：${reason}）`);
        continue;
      }
      for (const row of rows) {
        if (row.metadata.starsGained < minStars) continue;
        if (wanted.length) {
          const haystack = `${row.title} ${row.content} ${(row.metadata.collections || []).join(" ")}`.toLowerCase();
          if (!wanted.some(keyword => haystack.includes(keyword))) continue;
        }
        if (seen.has(row.url)) continue;
        seen.add(row.url);
        items.push(row);
      }
    } catch (error) {
      failures.push(`${language}（${error.message}）`);
    }
  }

  if (!items.length) {
    if (degradedCount) throw new Error(`OSS Insight 数据不可用：${failures[0] || ""}`);
    if (failures.length) throw new Error(`OSS Insight 全部语言失败：${failures.join("；")}`);
  }
  items.sort((a, b) => b.metadata.starsGained - a.metadata.starsGained);
  return { items: items.slice(0, Math.max(1, maxItems)), failures };
}
