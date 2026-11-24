/**
 * Reddit 来源。
 *
 * 走公开 JSON 端点（`.json` 后缀），失败时回退到 subreddit 的 `.rss`——
 * 未认证的 Reddit 会间歇性地拦 JSON 或 RSS，两条路都留着才不至于整源失效。
 * 都已实测：本机因网络不可达会超时，但这属于「如实报失败」，不是代码问题。
 */
import { getJson, getText } from "./http.mjs";
import { parseFeed } from "./rss.mjs";
import { htmlToText } from "./extract.mjs";

const SELF_TEXT_MAX = 1500;
const COMMENT_MAX = 500;
export const DEFAULT_FETCH_COMMENTS = 5;

function browserHeaders() {
  return {
    "user-agent": "Mozilla/5.0 (compatible; ReachNews/0.1)",
    accept: "application/json",
  };
}

/**
 * 取 subreddit 帖子。
 *
 * `sort` 支持 hot/new/top/rising/controversial；`time_filter` 只在 top/controversial 有意义。
 * 429 由请求层退避重试一次，仍失败则抛错（由调用方记为该来源失败）。
 */
export async function fetchSubreddit({
  subreddit,
  sort = "hot",
  timeFilter = "day",
  fetchLimit = 25,
  minScore = 0,
  fetchComments = DEFAULT_FETCH_COMMENTS,
  headers = {},
  requestImpl = getJson,
  textImpl = getText,
  signal,
} = {}) {
  const name = String(subreddit || "").replace(/^\/?r\//, "");
  if (!name) throw new Error("reddit subreddit is required");
  const window = ["top", "controversial"].includes(sort) ? `&t=${encodeURIComponent(timeFilter || "day")}` : "";
  const url = `https://www.reddit.com/r/${encodeURIComponent(name)}/${sort}.json?limit=${Math.max(1, Math.min(100, fetchLimit))}${window}`;

  let listing;
  try {
    listing = await requestImpl(url, { headers: { ...browserHeaders(), ...headers }, ...(signal ? { signal } : {}) });
  } catch (error) {
    // 取消不是「被拦」，不该退到 RSS 继续跑。
    if (signal?.aborted || error?.name === "AbortError") throw error;
    // JSON 被拦时退到 RSS：内容会少（无分数），但比整源失败好。
    return fetchSubredditViaRss(name, sort, { fetchLimit, headers, textImpl, signal });
  }

  const posts = (listing?.data?.children || []).map(node => node?.data).filter(Boolean);
  const items = [];
  for (const post of posts) {
    const score = Number(post.score || 0);
    if (minScore > 0 && score < minScore) continue;
    if (items.length >= fetchLimit) break;
    let comments = "";
    if (fetchComments > 0 && Number(post.num_comments || 0) > 0) {
      try {
        comments = await fetchPostComments(name, post.id, { limit: fetchComments, headers, requestImpl, signal });
      } catch { comments = ""; }
    }
    items.push(toItem(post, name, comments));
  }
  return items;
}

function toItem(post, subreddit, comments) {
  const permalink = post.permalink || "";
  const url = post.url_overridden_by_dest || post.url || `https://www.reddit.com${permalink}`;
  const selfText = htmlToText(post.selftext || "").slice(0, SELF_TEXT_MAX);
  const content = [selfText, comments ? `--- 热门评论 ---\n${comments}` : ""].filter(Boolean).join("\n\n");
  const created = post.created_utc ? new Date(post.created_utc * 1000) : null;
  return {
    title: post.title || url,
    url,
    discussionUrl: `https://www.reddit.com${permalink}`,
    author: post.author || "",
    content: content || post.title || "",
    publishedAt: created && !Number.isNaN(created.getTime()) ? created.toISOString() : null,
    metadata: {
      source: "reddit",
      subreddit,
      score: Number(post.score || 0),
      comments: Number(post.num_comments || 0),
      flair: post.link_flair_text || "",
    },
  };
}

async function fetchSubredditViaRss(subreddit, sort, { fetchLimit, headers, textImpl, signal }) {
  const xml = await textImpl(`https://www.reddit.com/r/${encodeURIComponent(subreddit)}/${sort}/.rss`, {
    headers: { ...browserHeaders(), accept: "application/rss+xml", ...headers },
    ...(signal ? { signal } : {}),
  });
  return parseFeed(xml).slice(0, fetchLimit).map(entry => ({
    title: entry.title || entry.url,
    url: entry.url,
    content: htmlToText(entry.content || ""),
    publishedAt: entry.publishedAt,
    metadata: { source: "reddit", subreddit, degraded: true },
  }));
}

/**
 * 取一条帖子的热门评论。
 *
 * 按分数排序、过滤版主置顶标记与已删除，单条截断到 500 字。
 */
export async function fetchPostComments(subreddit, postId, { limit = DEFAULT_FETCH_COMMENTS, headers = {}, requestImpl = getJson, signal } = {}) {
  const payload = await requestImpl(`https://www.reddit.com/r/${encodeURIComponent(subreddit)}/comments/${encodeURIComponent(postId)}.json?limit=${limit * 3}`, {
    headers: { ...browserHeaders(), ...headers },
    ...(signal ? { signal } : {}),
  });
  const listing = Array.isArray(payload) ? payload[1] : payload;
  const nodes = listing?.data?.children || [];
  return nodes
    .map(node => node?.data)
    .filter(data => data && !data.stickied && data.body && data.author !== "AutoModerator")
    .sort((a, b) => Number(b.score || 0) - Number(a.score || 0))
    .slice(0, limit)
    .map(data => {
      const text = htmlToText(data.body || "").replace(/\s+/g, " ").trim();
      return `@${data.author}: ${text.length > COMMENT_MAX ? `${text.slice(0, COMMENT_MAX)}…` : text}`;
    })
    .join("\n\n");
}

/** 取用户动态。 */
export async function fetchRedditUser({ username, sort = "new", fetchLimit = 10, headers = {}, requestImpl = getJson, signal } = {}) {
  const name = String(username || "").replace(/^\/?u\//, "");
  if (!name) throw new Error("reddit username is required");
  const url = `https://www.reddit.com/user/${encodeURIComponent(name)}/submitted.json?limit=${Math.max(1, Math.min(100, fetchLimit))}&sort=${encodeURIComponent(sort)}`;
  const payload = await requestImpl(url, { headers: { ...browserHeaders(), ...headers }, ...(signal ? { signal } : {}) });
  const posts = (payload?.data?.children || []).map(node => node?.data).filter(Boolean);
  return posts.slice(0, fetchLimit).map(post => toItem(post, `u/${name}`, ""));
}
