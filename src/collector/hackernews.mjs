/**
 * Hacker News 来源。
 *
 * 为什么不用 Firebase API：`hacker-news.firebaseio.com` 在本机不可达（超时），
 * 而 `hn.algolia.com` 可达且直接给出 points / num_comments / 评论树，
 * 一次查询就拿到「按分数排序 + 讨论热度」，不需要 N+1 次 item 请求。
 */
import { getJson } from "./http.mjs";
import { htmlToText } from "./extract.mjs";

const ALGOLIA_BASE = "https://hn.algolia.com/api/v1";
export const COMMENT_MAX_CHARS = 500;
export const DEFAULT_TOP_COMMENTS = 5;

/**
 * 取按分数排序的条目。
 *
 * `front_page` 标签给编辑推荐；`search` 端点按 `points` 排序才能体现「分数排序」。
 * `minScore` 在本地过滤——Algolia 没有分数阈值参数。
 */
export async function fetchHackerNews({
  minScore = 0,
  fetchTopStories = 30,
  fetchComments = DEFAULT_TOP_COMMENTS,
  topComments = DEFAULT_TOP_COMMENTS,
  headers = {},
  requestImpl = getJson,
  signal,
} = {}) {
  const limit = Math.max(1, Math.min(100, Number(fetchTopStories) || 30));
  const numericFilters = minScore > 0 ? `&numericFilters=points>=${Number(minScore)}` : "";
  const url = `${ALGOLIA_BASE}/search?tags=front_page&hitsPerPage=${limit}${numericFilters}`;
  const payload = await requestImpl(url, { headers, ...(signal ? { signal } : {}) });
  const hits = Array.isArray(payload?.hits) ? payload.hits : [];

  const commentLimit = Number(fetchComments ?? topComments ?? DEFAULT_TOP_COMMENTS);
  const items = [];
  for (const hit of hits) {
    const objectId = String(hit.objectID || hit.story_id || "");
    if (!objectId) continue;
    const points = Number(hit.points || 0);
    if (minScore > 0 && points < Number(minScore)) continue;
    const site = hit.url || `https://news.ycombinator.com/item?id=${objectId}`;
    let comments = "";
    if (commentLimit > 0 && Number(hit.num_comments || 0) > 0) {
      // 评论抓取失败不能毁掉条目本身——热度数据已经够用。
      try {
        comments = await fetchTopComments(objectId, { limit: commentLimit, headers, requestImpl, signal });
      } catch { comments = ""; }
    }
    const createdAt = hit.created_at ? new Date(hit.created_at) : null;
    items.push({
      title: hit.title || hit.story_title || site,
      url: site,
      discussionUrl: `https://news.ycombinator.com/item?id=${objectId}`,
      author: hit.author || "",
      points,
      commentCount: Number(hit.num_comments || 0),
      publishedAt: createdAt && !Number.isNaN(createdAt.getTime()) ? createdAt.toISOString() : null,
      comments,
      tags: Array.isArray(hit._tags) ? hit._tags : [],
    });
  }
  return items;
}

/**
 * 取一条讨论的前 N 条评论。
 *
 * 过滤 deleted / dead，按层级扁平化（顶层优先），单条截断到 500 字，
 * 保留段落边界——评论是给人读的，压成一坨就没意义了。
 */
export async function fetchTopComments(objectId, { limit = DEFAULT_TOP_COMMENTS, headers = {}, requestImpl = getJson, signal } = {}) {
  const payload = await requestImpl(`${ALGOLIA_BASE}/items/${objectId}`, { headers, ...(signal ? { signal } : {}) });
  const out = [];
  const walk = nodes => {
    for (const node of nodes || []) {
      if (out.length >= limit) return;
      if (node.deleted || node.dead) continue;
      const text = htmlToText(node.text || "").replace(/\n{2,}/g, "\n").trim();
      if (text) {
        out.push({
          author: node.author || "",
          text: text.length > COMMENT_MAX_CHARS ? `${text.slice(0, COMMENT_MAX_CHARS)}…` : text,
        });
      }
      // 父评论计入限额后再展开子评论，保证顶层讨论优先。
      if (out.length < limit) walk(node.children);
    }
  };
  walk(payload?.children);
  return out.map(comment => `@${comment.author}: ${comment.text}`).join("\n\n");
}

/** 把评论并进素材正文，写作 agent 才能引用讨论。 */
export function renderHackerNewsContent(item) {
  const lines = [];
  if (item.points || item.commentCount) lines.push(`${item.points} 分 · ${item.commentCount} 条评论`);
  if (item.comments) lines.push("--- 热门评论 ---", item.comments);
  return lines.join("\n\n");
}
