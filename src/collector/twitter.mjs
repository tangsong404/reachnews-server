/**
 * Twitter / X 来源，经 Apify。
 *
 * X 的公开接口需要登录且反爬严格，Horizon 的做法是调 Apify 的第三方 actor
 * （创建 run → 轮询状态 → 取 dataset）。这里沿用同样的形态：
 * 我们不实现抓取本身，只负责编排 Apify 的三步协议。
 *
 * 没有 APIFY_TOKEN 时必须明确失败——静默返回空会让人以为「今天没有推文」。
 */
import { request } from "./http.mjs";

const APIFY_BASE = "https://api.apify.com/v2";
export const DEFAULT_ACTOR_ID = "altimis~scweet";

function tokenOf(options) {
  return options.apifyToken || options.token || process.env.APIFY_TOKEN || "";
}

function headersFor(token) {
  return { authorization: `Bearer ${token}`, accept: "application/json" };
}

/**
 * 触发一次 actor run。
 *
 * `source_mode: "profiles"` 抓用户时间线，`"search"` 做关键词搜索——
 * 与 Horizon 的两种模式一致，关键词不是对用户时间线的过滤。
 */
export async function startActorRun({ mode = "profiles", users = [], searchQuery = "", fetchLimit = 10, actorId = DEFAULT_ACTOR_ID, apifyToken, headers = {}, requestImpl = request, signal } = {}) {
  const token = tokenOf({ apifyToken });
  if (!token) throw new Error("缺少 APIFY_TOKEN：Twitter/X 来源需要 Apify 凭据");
  const input = {
    source_mode: mode,
    ...(mode === "search" ? { search_query: searchQuery } : { profiles: users.slice(0, 50) }),
    max_items: Math.max(100, Number(fetchLimit) || 10),
  };
  const response = await requestImpl(`${APIFY_BASE}/acts/${encodeURIComponent(actorId)}/runs?token=${encodeURIComponent(token)}`, {
    method: "POST",
    headers: { ...headersFor(token), "content-type": "application/json", ...headers },
    body: JSON.stringify(input),
    ...(signal ? { signal } : {}),
  });
  const payload = JSON.parse(response.body || "{}");
  const run = payload?.data;
  if (!run?.id) throw new Error("Apify 未返回 run id");
  return run;
}

/** 轮询直到成功或失败。超过次数就抛超时（不能无限占着采集并发）。 */
export async function waitForRun(runId, { token, maxPolls = 20, intervalMs = 5_000, headers = {}, requestImpl = request, sleepImpl } = {}) {
  const sleep = sleepImpl || (ms => new Promise(resolve => setTimeout(resolve, ms)));
  for (let poll = 0; poll < maxPolls; poll += 1) {
    const response = await requestImpl(`${APIFY_BASE}/actor-runs/${encodeURIComponent(runId)}?token=${encodeURIComponent(token)}`, {
      headers: { ...headersFor(token), ...headers },
    });
    const status = JSON.parse(response.body || "{}")?.data?.status || "";
    if (status === "SUCCEEDED") return status;
    if (["FAILED", "ABORTED", "TIMED-OUT"].includes(status)) throw new Error(`Apify run ${status}`);
    await sleep(intervalMs);
  }
  throw new Error("Apify run 超时：轮询次数已用尽");
}

/** 取 dataset 结果。 */
export async function fetchDataset(datasetId, { token, headers = {}, requestImpl = request } = {}) {
  const response = await requestImpl(`${APIFY_BASE}/datasets/${encodeURIComponent(datasetId)}/items?token=${encodeURIComponent(token)}`, {
    headers: { ...headersFor(token), ...headers },
  });
  const payload = JSON.parse(response.body || "[]");
  return Array.isArray(payload) ? payload : [];
}

/** 把一条推文转成素材。字段名在 actor 之间不完全一致，这里都做兜底。 */
export function tweetToItem(tweet) {
  const text = tweet.full_text || tweet.text || tweet.tweet_text || "";
  const id = tweet.id_str || tweet.id || tweet.tweet_id || "";
  const screen = tweet.user?.screen_name || tweet.username || tweet.author?.userName || "";
  const url = tweet.url || tweet.tweet_url || (screen && id ? `https://x.com/${screen}/status/${id}` : "");
  const created = tweet.created_at ? new Date(tweet.created_at) : null;
  const metrics = {
    likes: Number(tweet.favorite_count ?? tweet.likeCount ?? tweet.likes ?? 0),
    retweets: Number(tweet.retweet_count ?? tweet.retweetCount ?? tweet.retweets ?? 0),
    replies: Number(tweet.reply_count ?? tweet.replyCount ?? 0),
    views: Number(tweet.view_count ?? tweet.viewCount ?? 0),
  };
  return {
    title: text.split("\n")[0].slice(0, 120) || url,
    url,
    author: screen,
    content: [text, `❤ ${metrics.likes} · 🔁 ${metrics.retweets} · 💬 ${metrics.replies} · 👁 ${metrics.views}`].join("\n\n"),
    publishedAt: created && !Number.isNaN(created.getTime()) ? created.toISOString() : null,
    metadata: { source: "twitter", ...metrics },
  };
}

/**
 * 完整抓取：用户时间线 + 每个关键词一次搜索。
 *
 * 每条路径独立：一个关键词失败不影响用户时间线，结果按推文 id 去重。
 */
export async function fetchTwitter({
  users = [],
  keywords = [],
  fetchLimit = 10,
  actorId = DEFAULT_ACTOR_ID,
  apifyToken,
  headers = {},
  requestImpl = request,
  waitImpl = waitForRun,
  signal,
} = {}) {
  const token = tokenOf({ apifyToken });
  if (!token) throw new Error("缺少 APIFY_TOKEN：Twitter/X 来源需要 Apify 凭据");

  const runs = [];
  if (users.length) runs.push({ mode: "profiles", label: "profiles" });
  for (const keyword of keywords) runs.push({ mode: "search", label: `search:${keyword}`, searchQuery: keyword });
  if (!runs.length) throw new Error("Twitter 来源未配置 users 或 keywords");

  const seen = new Set();
  const items = [];
  const failures = [];
  for (const runSpec of runs) {
    try {
      const run = await startActorRun({ ...runSpec, users, fetchLimit, actorId, apifyToken: token, headers, requestImpl, signal });
      await waitImpl(run.id, { token, headers, requestImpl });
      const rows = await fetchDataset(run.defaultDatasetId, { token, headers, requestImpl });
      for (const row of rows) {
        const item = tweetToItem(row);
        if (!item.url || seen.has(item.url)) continue;
        seen.add(item.url);
        items.push(item);
      }
    } catch (error) {
      failures.push(`${runSpec.label}（${error.message}）`);
    }
  }
  if (!items.length && failures.length) throw new Error(`Twitter 全部查询失败：${failures.join("；")}`);
  return { items: items.slice(0, fetchLimit * Math.max(1, runs.length)), failures };
}
