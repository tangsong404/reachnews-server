/**
 * 采集层的统一入口。
 *
 * 一个连接器 → 一个适配器 → 一个结构化结果。
 * 适配器自己不做 DB 写入：`collect()` 只负责「取到什么」，`storeItems()` 负责落库，
 * 这样采集可以单测，也方便把「失败但有条目」与「完全失败」区分对待。
 */
import { addItem } from "../domain.mjs";
import { event } from "../domain.mjs";
import { createResult, collect as collectInto, resultStatus, describeResult, formatFailure } from "./result.mjs";
import { fetchFeed } from "./rss.mjs";
import { fetchHackerNews, renderHackerNewsContent } from "./hackernews.mjs";
import { fetchUserEvents, fetchRepoReleases } from "./github.mjs";
import { fetchSubreddit, fetchRedditUser } from "./reddit.mjs";
import { fetchTelegramChannel } from "./telegram.mjs";
import { fetchTwitter } from "./twitter.mjs";
import { fetchOpenBB } from "./openbb.mjs";
import { fetchOSSInsight } from "./ossinsight.mjs";
import { fetchGdelt } from "./gdelt.mjs";
import { fetchGoogleNews } from "./googlenews.mjs";

export { createResult, resultStatus, describeResult };

/**
 * 抓取一个连接器，返回统一结果。
 *
 * 适配器的任何异常都被收进 `failures`，不会抛给调用方——
 * 这样 run-engine 与采集 agent 都能拿到「部分成功」而不是一个炸掉的 promise。
 */
export async function collect(connector, { credentials = {}, signal, ...options } = {}) {
  const result = createResult();
  const kind = connector.kind;
  const config = connector.config || {};
  const headers = { ...(config.headers || {}) };

  try {
    await dispatch({ connector, config, headers, result, credentials, signal, options });
  } catch (error) {
    // 走到这里说明是配置错误（比如缺 query），不是网络抖动。
    result.failures[connector.name || kind] = formatFailure(error);
  }
  return result;
}

async function dispatch({ connector, config, headers, result, credentials, signal, options }) {
  // 取消信号必须一路传到 socket：整轮超时时要能立刻打断正在等待的请求，
  // 否则进程会在测试或停机后继续持有连接。
  const opts = signalAware(options, signal);
  switch (connector.kind) {
    case "rss": {
      await collectInto(result, connector.name, async () => {
        // 订阅型 feed（如 LWN 全文）把 key 放在 URL 查询串里，用 ${VAR} 占位，
        // 这样凭据不必硬编码在代码清单里。缺 key 时保持空串，让上游如实回 403。
        const feedUrl = substituteCredentials(config.url || "", credentials);
        const entries = await fetchFeed(feedUrl, {
          contentExtractor: config.contentExtractor === true,
          headers,
          ...pick(opts, ["minIntervalMs", "requestImpl"]),
          signal,
        });
        return entries.map(entry => ({
          title: entry.title || entry.url,
          url: entry.url,
          content: entry.content || entry.title || "",
          publishedAt: entry.publishedAt,
          metadata: {
            source: "rss",
            category: config.category || null,
            tags: entry.tags || [],
            extracted: entry.extracted === true,
          },
        }));
      });
      return;
    }

    case "hackernews": {
      await collectInto(result, connector.name, async () => {
        const items = await fetchHackerNews({
          minScore: config.minScore ?? 0,
          fetchTopStories: config.fetchTopStories ?? 30,
          fetchComments: config.fetchComments ?? 5,
          headers,
          ...pick(opts, ["requestImpl"]),
            signal,
        });
        return items.map(item => ({
          title: item.title,
          url: item.url,
          content: renderHackerNewsContent(item) || item.title,
          publishedAt: item.publishedAt,
          metadata: {
            source: "hackernews",
            author: item.author,
            points: item.points,
            comments: item.commentCount,
            discussionUrl: item.discussionUrl,
          },
        }));
      });
      return;
    }

    case "github": {
      const label = connector.name;
      if (config.type === "repo_releases") {
        await collectInto(result, label, async () => {
          const items = await fetchRepoReleases(config.owner, config.repo, {
            token: credentials.GITHUB_TOKEN,
            fetchLimit: config.fetchLimit ?? 20,
            headers,
            ...pick(opts, ["requestImpl"]),
            signal,
          });
          return items;
        });
      } else {
        await collectInto(result, label, async () => {
          const items = await fetchUserEvents(config.username, {
            token: credentials.GITHUB_TOKEN,
            fetchLimit: config.fetchLimit ?? 30,
            headers,
            ...pick(opts, ["requestImpl"]),
            signal,
          });
          return items;
        });
      }
      return;
    }

    case "reddit": {
      if (config.target === "user") {
        await collectInto(result, connector.name, async () => {
          const items = await fetchRedditUser({
            username: config.username,
            sort: config.sort || "new",
            fetchLimit: config.fetchLimit ?? 10,
            headers,
            ...pick(opts, ["requestImpl", "textImpl"]),
            signal,
          });
          return items;
        });
      } else {
        await collectInto(result, connector.name, async () => {
          const items = await fetchSubreddit({
            subreddit: config.subreddit,
            sort: config.sort || "hot",
            timeFilter: config.timeFilter || "day",
            fetchLimit: config.fetchLimit ?? 25,
            minScore: config.minScore ?? 0,
            fetchComments: config.fetchComments ?? 5,
            headers,
            ...pick(opts, ["requestImpl", "textImpl"]),
            signal,
          });
          return items;
        });
      }
      return;
    }

    case "telegram": {
      await collectInto(result, connector.name, async () => {
        const items = await fetchTelegramChannel({
          channel: config.channel,
          fetchLimit: config.fetchLimit ?? 20,
          headers,
          ...pick(opts, ["requestImpl"]),
            signal,
        });
        return items;
      });
      return;
    }

    case "twitter": {
      try {
        const { items, failures } = await fetchTwitter({
          users: config.users || [],
          keywords: config.keywords || [],
          fetchLimit: config.fetchLimit ?? 10,
          actorId: config.actorId,
          apifyToken: credentials.APIFY_TOKEN,
          headers,
          ...pick(opts, ["requestImpl", "waitImpl"]),
          signal,
        });
        if (items.length) { result.items.push(...items); result.successful += 1; }
        // 关键词级别失败：整源没素材时才算失败，否则只记录部分失败。
        if (failures.length && !items.length) result.failures[connector.name] = failures.join("；");
        else if (failures.length) result.failures[`${connector.name}（部分查询）`] = failures.join("；");
      } catch (error) {
        result.failures[connector.name] = formatFailure(error);
      }
      return;
    }

    case "openbb": {
      try {
        const { items, failures } = await fetchOpenBB({
          watchlists: config.watchlists || [],
          baseUrl: config.baseUrl,
          apiKey: credentials.OPENBB_API_KEY,
          headers,
          ...pick(opts, ["requestImpl"]),
            signal,
        });
        if (items.length) { result.items.push(...items); result.successful += 1; }
        if (failures.length && !items.length) result.failures[connector.name] = failures.join("；");
        else if (failures.length) result.failures[`${connector.name}（部分观察列表）`] = failures.join("；");
      } catch (error) {
        result.failures[connector.name] = formatFailure(error);
      }
      return;
    }

    case "ossinsight": {
      try {
        const { items, failures } = await fetchOSSInsight({
          period: config.period || "past_24_hours",
          languages: config.languages || ["All"],
          keywords: config.keywords || [],
          minStars: config.minStars ?? 0,
          maxItems: config.maxItems ?? 30,
          headers,
          ...pick(opts, ["requestImpl"]),
            signal,
        });
        // 空结果也可能是「真的没有热门仓库」，只有在确实出了问题时才记失败。
        if (items.length) { result.items.push(...items); result.successful += 1; }
        else if (!failures.length) result.successful += 1;
        if (failures.length) result.failures[connector.name] = failures.join("；");
      } catch (error) {
        result.failures[connector.name] = formatFailure(error);
      }
      return;
    }

    case "gdelt": {
      await collectInto(result, connector.name, async () => {
        const items = await fetchGdelt({
          query: config.query,
          mode: config.mode || "ArtList",
          maxRecords: config.maxRecords ?? 75,
          timespan: config.timespan || null,
          language: config.language || null,
          country: config.country || null,
          category: config.category || null,
          headers,
          ...pick(opts, ["requestImpl"]),
            signal,
        });
        return items;
      });
      return;
    }

    case "google_news": {
      await collectInto(result, connector.name, async () => {
        const items = await fetchGoogleNews({
          query: config.query,
          language: config.language || "en",
          country: config.country || "US",
          ceid: config.ceid || null,
          maxResults: config.maxResults ?? 100,
          since: config.since || null,
          headers,
          ...pick(opts, ["requestImpl"]),
            signal,
        });
        return items;
      });
      return;
    }

    default:
      result.failures[connector.name || String(connector.kind)] = `未知的连接器种类：${connector.kind}`;
  }
}

/**
 * 给请求实现注入 abort signal。
 *
 * 适配器只关心「取数据」，不该各自记得传 signal；这里统一包一层，
 * 保证任何来源在整轮被取消时都能立刻停下。
 */
function signalAware(options, signal) {
  if (!signal) return options;
  const wrap = fn => (url, init = {}) => fn(url, { signal, ...init });
  const out = { ...options };
  if (options.requestImpl) out.requestImpl = wrap(options.requestImpl);
  if (options.textImpl) out.textImpl = wrap(options.textImpl);
  return out;
}

/** 把 URL 里的 ${NAME} 占位替换成已配置的凭据；缺失时保持空串（会让来源如实报 403）。 */
export function substituteCredentials(url, credentials = {}) {
  return String(url).replace(/\$\{([A-Z0-9_]+)\}/g, (_, key) => encodeURIComponent(credentials[key] || ""));
}

function pick(source, keys) {
  const out = {};
  for (const key of keys) if (source[key] !== undefined) out[key] = source[key];
  return out;
}

/**
 * 把抓取结果写进 items 表。
 *
 * 只在 `collect()` 之后调用，所以这里专注落库：内容为空时用标题兜底，
 * 保证 items.content_path 指向的文件永远可读（ADR 0004）。
 */
export function storeItems(db, runId, connector, result, { root } = {}) {
  const ids = [];
  for (const item of result.items) {
    try {
      const id = addItem(db, {
        runId,
        connectorId: connector.id,
        title: item.title || item.url,
        url: item.url,
        content: item.content || item.title || item.url,
        publishedAt: item.publishedAt || null,
        metadata: item.metadata || {},
        ...(root ? { root } : {}),
      });
      ids.push(id);
    } catch (error) {
      result.failures[`${connector.name}（落库）`] = formatFailure(error);
    }
  }
  return ids;
}

/**
 * 抓取 + 落库 + 记录轨迹。run-engine 与采集 agent 共用这一条路径。
 *
 * 返回值包含结果本身，调用方据此决定「这轮还有没有素材」。
 */
export async function collectAndStore(db, runId, connector, { credentials = {}, signal, root, ...options } = {}) {
  const result = await collect(connector, { credentials, signal, ...options });
  // 整轮被取消时不能再写库：调用方可能已经关库，继续写会产生悬空的异步活动。
  // 抛出 AbortError 让上层按「取消」收尾，而不是记成来源失败。
  if (signal?.aborted) {
    const error = new Error(signal.reason?.message || "aborted");
    error.name = "AbortError";
    throw error;
  }
  const ids = storeItems(db, runId, connector, result, { root });
  if (db && runId) {
    event(db, runId, "collector.result", {
      connectorId: connector.id,
      connectorName: connector.name,
      kind: connector.kind,
      status: resultStatus(result),
      itemCount: ids.length,
      failures: result.failures,
    });
  }
  return { ...result, ids, status: resultStatus(result) };
}
