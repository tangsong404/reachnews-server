/**
 * GitHub 来源。
 *
 * 两种形态（与 Horizon 对齐）：
 * - `user_events`：某用户的公开动态（push / create / release 等）
 * - `repo_releases`：某仓库的 Release
 *
 * 限频是最常见的失败：匿名 60 次/小时，带 token 5000 次/小时。
 * 撞上限频时必须给出「限额 + 重置时间」，否则运维只能看到一句 403。
 */
import { getJson } from "./http.mjs";

const API_BASE = "https://api.github.com";

function baseHeaders(token) {
  return {
    accept: "application/vnd.github+json",
    "user-agent": "ReachNews/0.1",
    ...(token ? { authorization: `Bearer ${token}` } : {}),
  };
}

/**
 * 把 GitHub 的 403/429 翻译成可操作的失败原因。
 *
 * `x-ratelimit-remaining: 0` 或响应体带 "rate limit" 才算限频，
 * 其它 403 是权限问题，原因不同、处理方式也不同。
 */
export function describeGithubError(error) {
  const status = Number(error?.status || 0);
  const headers = error?.headers || {};
  const remaining = headers["x-ratelimit-remaining"];
  const resetAt = Number(headers["x-ratelimit-reset"] || 0);
  const limited = status === 429 || (status === 403 && (remaining === "0" || /rate limit/i.test(String(error?.body || ""))));
  if (!limited) return null;
  const resetText = resetAt ? new Date(resetAt * 1000).toISOString() : "未知";
  const limit = headers["x-ratelimit-limit"] || "?";
  const hint = limit === "60" ? "（未配置 GITHUB_TOKEN，匿名额度仅 60 次/小时）" : "";
  return `GitHub 限频：${limit} 次/小时额度${hint}，重置时间 ${resetText}`;
}

/** 取用户公开动态；`since` 之后的事件才保留。 */
export async function fetchUserEvents(username, { token = process.env.GITHUB_TOKEN, fetchLimit = 30, headers = {}, requestImpl = getJson, signal } = {}) {
  const url = `${API_BASE}/users/${encodeURIComponent(username)}/events/public?per_page=${Math.max(1, Math.min(100, fetchLimit))}`;
  let payload;
  try {
    payload = await requestImpl(url, { headers: { ...baseHeaders(token), ...headers }, ...(signal ? { signal } : {}) });
  } catch (error) {
    const reason = describeGithubError(error);
    throw new Error(reason || error.message);
  }
  if (!Array.isArray(payload)) throw new Error("GitHub events response must be an array");

  return payload.slice(0, fetchLimit).map(event => {
    const repo = event?.repo?.name || "";
    const createdAt = event?.created_at ? new Date(event.created_at) : null;
    const url = `https://github.com/${repo}`;
    return {
      title: describeEvent(event, repo),
      url: event?.type === "ReleaseEvent" && event?.payload?.release?.html_url ? event.payload.release.html_url : url,
      content: formatEvent(event, repo),
      publishedAt: createdAt && !Number.isNaN(createdAt.getTime()) ? createdAt.toISOString() : null,
      metadata: { source: "github", eventType: event?.type || "", repo },
    };
  }).filter(item => item.url);
}

function describeEvent(event, repo) {
  const type = String(event?.type || "Event").replace(/Event$/, "");
  return `${repo} · ${type}`;
}

function formatEvent(event, repo) {
  const lines = [`仓库：${repo}`, `类型：${event?.type || ""}`];
  const commits = event?.payload?.commits;
  if (Array.isArray(commits) && commits.length) {
    lines.push("提交：", ...commits.map(c => `- ${c.message || ""}`.trim()).slice(0, 5));
  }
  if (event?.payload?.release?.name) lines.push(`发布：${event.payload.release.name}`);
  if (event?.payload?.ref) lines.push(`分支：${event.payload.ref}`);
  return lines.join("\n");
}

/** 取仓库 Release。 */
export async function fetchRepoReleases(owner, repo, { token = process.env.GITHUB_TOKEN, fetchLimit = 20, headers = {}, requestImpl = getJson, signal } = {}) {
  const url = `${API_BASE}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/releases?per_page=${Math.max(1, Math.min(100, fetchLimit))}`;
  let payload;
  try {
    payload = await requestImpl(url, { headers: { ...baseHeaders(token), ...headers }, ...(signal ? { signal } : {}) });
  } catch (error) {
    const reason = describeGithubError(error);
    throw new Error(reason || error.message);
  }
  if (!Array.isArray(payload)) throw new Error("GitHub releases response must be an array");

  return payload.slice(0, fetchLimit).map(release => {
    const published = release?.published_at || release?.created_at;
    const at = published ? new Date(published) : null;
    return {
      title: `${owner}/${repo} ${release?.tag_name || release?.name || ""}`.trim(),
      url: release?.html_url || `https://github.com/${owner}/${repo}/releases`,
      content: [release?.name || release?.tag_name || "", release?.body || ""].filter(Boolean).join("\n\n"),
      publishedAt: at && !Number.isNaN(at.getTime()) ? at.toISOString() : null,
      metadata: { source: "github", tag: release?.tag_name || "", repo: `${owner}/${repo}` },
    };
  }).filter(item => item.url);
}
