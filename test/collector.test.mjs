import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { once } from "node:events";

import { createResult, resultStatus, collect, formatFailure, describeResult } from "../src/collector/result.mjs";
import { collect as collectSource } from "../src/collector/index.mjs";
import { parseRetryAfter, proxyConfig, bypassProxy } from "../src/collector/http.mjs";
import { extractMainText, htmlToText, decodeEntities } from "../src/collector/extract.mjs";
import { fetchUserEvents, fetchRepoReleases, describeGithubError } from "../src/collector/github.mjs";
import { fetchHackerNews, fetchTopComments, renderHackerNewsContent } from "../src/collector/hackernews.mjs";
import { fetchSubreddit, fetchRedditUser, fetchPostComments } from "../src/collector/reddit.mjs";
import { parseTelegramPage, fetchTelegramChannel } from "../src/collector/telegram.mjs";
import { buildGoogleNewsUrl, splitHeadline, fetchGoogleNews } from "../src/collector/googlenews.mjs";
import { fetchOSSInsight, fetchTrending } from "../src/collector/ossinsight.mjs";
import { fetchGdelt, parseSeenDate } from "../src/collector/gdelt.mjs";
import { fetchWatchlistNews, fetchOpenBB } from "../src/collector/openbb.mjs";
import { tweetToItem, fetchTwitter } from "../src/collector/twitter.mjs";
import { CONNECTOR_KINDS, CONNECTOR_INSTANCES, syncConnectors, connectorCredentials } from "../src/connector-catalog.mjs";
import { openDatabase } from "../src/db.mjs";
import {
  encryptValue, decryptValue, maskValue, saveCredential, clearCredential,
  configuredKeys, readCredentials, saveProxySetting, readProxySettings, proxyConfigured,
} from "../src/connector-credentials.mjs";

/* ============================================================ 结果类型 */

test("结果类型：empty 不算失败，partial_failure 保留健康来源", () => {
  const empty = createResult();
  empty.successful = 1;
  assert.equal(resultStatus(empty), "empty", "成功但没有条目是 empty");

  const partial = createResult();
  partial.successful = 2;
  partial.items.push({ title: "ok" });
  partial.failures.blocked = "HTTP 403";
  assert.equal(resultStatus(partial), "partial_failure");

  const failed = createResult();
  failed.failures.down = "timeout";
  assert.equal(resultStatus(failed), "failure");

  const ok = createResult();
  ok.successful = 1;
  ok.items.push({ title: "a" });
  assert.equal(resultStatus(ok), "success");
});

test("collect 把子请求的异常收进 failures，不向上抛", async () => {
  const result = createResult();
  const good = await collect(result, "good", async () => [{ title: "x" }]);
  const bad = await collect(result, "bad", async () => { throw new Error("boom"); });
  assert.equal(good.length, 1);
  assert.equal(bad, null);
  assert.equal(resultStatus(result), "partial_failure");
  assert.match(result.failures.bad, /boom/);
  assert.equal(result.items.length, 1, "健康来源的条目必须保留");
});

test("formatFailure 保留错误类型与信息", () => {
  assert.equal(formatFailure(new Error("plain")), "plain");
  const timeout = new Error("timed out"); timeout.name = "TimeoutError";
  assert.match(formatFailure(timeout), /TimeoutError: timed out/);
  assert.equal(formatFailure(null), "unknown error");
  assert.match(describeResult({ items: [1, 2], failures: {}, successful: 1 }), /2 条，success/);
});

/* ================================================================= HTTP */

test("parseRetryAfter 支持秒数与 HTTP 日期", () => {
  assert.equal(parseRetryAfter("5"), 5000);
  assert.equal(parseRetryAfter("0"), 0);
  const at = new Date(Date.now() + 10_000).toUTCString();
  const parsed = parseRetryAfter(at);
  assert.ok(parsed > 8_000 && parsed <= 10_000, `HTTP 日期应换算成剩余毫秒，实际 ${parsed}`);
  assert.equal(parseRetryAfter(""), null);
  assert.equal(parseRetryAfter("not-a-date"), null);
  assert.equal(parseRetryAfter(null), null);
});

test("代理配置解析与 NO_PROXY 匹配", () => {
  const proxy = proxyConfig({ HTTPS_PROXY: "http://user:p%40ss@proxy.test:8080", NO_PROXY: "internal.test, localhost" });
  assert.equal(proxy.host, "proxy.test");
  assert.equal(proxy.port, 8080);
  assert.equal(proxy.auth, "user:p@ss", "URL 编码的密码要解码");
  assert.equal(bypassProxy("internal.test", proxy), true);
  assert.equal(bypassProxy("api.internal.test", proxy), true, "后缀匹配");
  assert.equal(bypassProxy("public.test", proxy), false);
  assert.equal(proxyConfig({}), null, "没有代理变量时返回 null（直连）");
  assert.equal(bypassProxy("anything", null), true);
});

test("没有配置代理时直连仍然可用", async () => {
  const server = createServer((req, res) => { res.writeHead(200, { "content-type": "application/json" }); res.end('{"ok":true}'); });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const saved = { ...process.env };
  delete process.env.HTTPS_PROXY; delete process.env.https_proxy; delete process.env.HTTP_PROXY; delete process.env.http_proxy;
  try {
    const { getJson } = await import("../src/collector/http.mjs");
    const payload = await getJson(`http://127.0.0.1:${server.address().port}/x`);
    assert.deepEqual(payload, { ok: true });
  } finally {
    Object.assign(process.env, saved);
    server.close();
  }
});

test("429 带 Retry-After 时退避后重试一次", async () => {
  let calls = 0;
  const server = createServer((req, res) => {
    calls += 1;
    if (calls === 1) { res.writeHead(429, { "retry-after": "0" }); res.end("slow down"); return; }
    res.writeHead(200, { "content-type": "text/plain" }); res.end("ok");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const { getText } = await import("../src/collector/http.mjs");
    const body = await getText(`http://127.0.0.1:${server.address().port}/feed`, { retriesOnRateLimit: 1, minIntervalMs: 0 });
    assert.equal(body, "ok");
    assert.equal(calls, 2, "应当只重试一次");
  } finally { server.close(); }
});

test("超过重试次数后 429 作为来源失败抛出", async () => {
  const server = createServer((req, res) => { res.writeHead(429, { "retry-after": "0" }); res.end("nope"); });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const { getText } = await import("../src/collector/http.mjs");
    await assert.rejects(() => getText(`http://127.0.0.1:${server.address().port}/x`, { retriesOnRateLimit: 1, minIntervalMs: 0 }), /HTTP 429/);
  } finally { server.close(); }
});

test("超时记为失败而不是永久等待", async () => {
  const server = createServer(() => { /* 永不响应 */ });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const { getText } = await import("../src/collector/http.mjs");
    await assert.rejects(
      () => getText(`http://127.0.0.1:${server.address().port}/x`, { timeoutMs: 120, minIntervalMs: 0 }),
      /timeout/i,
    );
  } finally { server.close(); }
});

test("同主机请求串行且满足最小间隔", async () => {
  const { serializeByHost } = await import("../src/collector/http.mjs");
  const host = `serial-${Date.now()}.test`;
  const order = [];
  const started = Date.now();
  await Promise.all([1, 2, 3].map(n => serializeByHost(host, async () => {
    order.push({ n, at: Date.now() - started });
    await new Promise(resolve => setTimeout(resolve, 40));
  }, { minIntervalMs: 120 })));
  assert.equal(order.length, 3);
  // 后一个必须在前一个结束 + 间隔之后才开始，所以任意两次开始时间差都 ≥ 间隔。
  const starts = order.map(entry => entry.at).sort((a, b) => a - b);
  for (let i = 1; i < starts.length; i += 1) {
    assert.ok(starts[i] - starts[i - 1] >= 100, `两次请求间隔应 ≥100ms，实际 ${starts[i] - starts[i - 1]}`);
  }
});

test("同一主机的嵌套排队不会互相等待（重入保护）", async () => {
  const { serializeByHost } = await import("../src/collector/http.mjs");
  const host = `reentrant-${Date.now()}.test`;
  // 不加重入保护时，内层会排在外层后面，而外层要等内层结束 —— 永久死锁。
  const value = await Promise.race([
    serializeByHost(host, () => serializeByHost(host, async () => "inner", { minIntervalMs: 0 }), { minIntervalMs: 0 }),
    new Promise((_, reject) => setTimeout(() => reject(new Error("deadlock")), 2_000)),
  ]);
  assert.equal(value, "inner");
});

/* ============================================================ 全文提取 */

test("提取器取 article 正文并丢掉导航", () => {
  const html = `<html><body>
    <nav>首页 目录 订阅 关于我们 联系方式 更多链接</nav>
    <article>${"<p>这是正文段落，内容足够长以便通过最小长度判断。</p>".repeat(12)}</article>
    <footer>版权信息与备案号</footer>
  </body></html>`;
  const text = extractMainText(html);
  assert.match(text, /这是正文段落/);
  assert.doesNotMatch(text, /首页 目录/);
  assert.doesNotMatch(text, /备案号/);
});

test("提取器在没有 article 时按段落兜底，正文过短返回空串", () => {
  const long = `<div>${"<p>".concat("一段足够长的正文内容，用来证明兜底路径可用。".repeat(6), "</p>").repeat(4)}</div>`;
  assert.ok(extractMainText(long).length > 100);

  assert.equal(extractMainText("<html><body><nav>菜单</nav></body></html>"), "", "没有正文时返回空串让调用方回退");
  assert.equal(extractMainText(""), "");
});

test("htmlToText 保留段落边界并解码实体", () => {
  const text = htmlToText("<p>第一段 &amp; 内容</p><p>第二段</p>");
  assert.match(text, /第一段 & 内容/);
  assert.match(text, /第二段/);
  assert.equal(decodeEntities("&#65;&#x42;&hellip;"), "AB…");
});

/* ============================================================== GitHub */

test("GitHub 限频给出额度与重置时间", () => {
  const error = new Error("HTTP 403");
  error.status = 403;
  error.headers = { "x-ratelimit-remaining": "0", "x-ratelimit-limit": "60", "x-ratelimit-reset": String(Math.floor(Date.now() / 1000) + 600) };
  const reason = describeGithubError(error);
  assert.match(reason, /限频/);
  assert.match(reason, /60/);
  assert.match(reason, /GITHUB_TOKEN/);
  assert.equal(describeGithubError({ status: 404, headers: {} }), null, "非限频的 403/404 不套用限频文案");
});

test("GitHub 用户动态与 Release 都被规范化", async () => {
  const events = [{
    type: "PushEvent", created_at: "2026-11-24T00:00:00Z",
    repo: { name: "torvalds/linux" },
    payload: { commits: [{ message: "fix: thing" }], ref: "refs/heads/master" },
  }];
  const items = await fetchUserEvents("torvalds", { requestImpl: async () => events });
  assert.equal(items.length, 1);
  assert.match(items[0].title, /torvalds\/linux/);
  assert.match(items[0].content, /fix: thing/);
  assert.equal(items[0].publishedAt, "2026-11-24T00:00:00.000Z");

  const releases = [{ tag_name: "v1.2.3", name: "v1.2.3", body: "notes", html_url: "https://github.com/astral-sh/uv/releases/tag/v1.2.3", published_at: "2026-11-20T00:00:00Z" }];
  const rel = await fetchRepoReleases("astral-sh", "uv", { requestImpl: async () => releases });
  assert.equal(rel[0].url, "https://github.com/astral-sh/uv/releases/tag/v1.2.3");
  assert.match(rel[0].title, /astral-sh\/uv/);
  assert.match(rel[0].content, /notes/);
});

test("GitHub 限频被翻译成可读失败而不是抛原始错误", async () => {
  const error = new Error("HTTP 403"); error.status = 403;
  error.headers = { "x-ratelimit-remaining": "0", "x-ratelimit-limit": "60" };
  await assert.rejects(
    () => fetchUserEvents("x", { requestImpl: async () => { throw error; } }),
    /GitHub 限频/,
  );
});

/* ========================================================= Hacker News */

test("HN 条目带分数、评论数，评论被清洗", async () => {
  const hits = {
    hits: [{
      objectID: "123", title: "Story", url: "https://e.test/story",
      author: "alice", points: 250, num_comments: 42, created_at: "2026-11-24T00:00:00Z",
      _tags: ["front_page"],
    }],
  };
  const comments = {
    children: [{
      author: "bob", text: "第一条评论<br>换行", children: [
        { author: "carol", text: "回复", children: [] },
        { author: "dead", text: "已删除", deleted: true, children: [] },
      ],
    }],
  };
  const items = await fetchHackerNews({
    minScore: 100, fetchTopStories: 20, fetchComments: 5,
    requestImpl: async url => (url.includes("/items/") ? comments : hits),
  });
  assert.equal(items.length, 1);
  const item = items[0];
  assert.equal(item.points, 250);
  assert.equal(item.commentCount, 42);
  assert.match(item.comments, /@bob: 第一条评论/);
  assert.match(item.comments, /@carol: 回复/);
  assert.doesNotMatch(item.comments, /已删除/);

  const content = renderHackerNewsContent(item);
  assert.match(content, /250 分 · 42 条评论/);
  assert.match(content, /热门评论/);
});

test("HN 低于最小分数的条目被过滤", async () => {
  const hits = { hits: [{ objectID: "1", title: "low", points: 5, num_comments: 0 }] };
  const items = await fetchHackerNews({ minScore: 100, requestImpl: async () => hits });
  assert.equal(items.length, 0);
});

test("HN 评论抓取失败不影响条目本身", async () => {
  const hits = { hits: [{ objectID: "9", title: "s", points: 200, num_comments: 3 }] };
  const items = await fetchHackerNews({
    minScore: 0,
    requestImpl: async url => { if (url.includes("/items/")) throw new Error("boom"); return hits; },
  });
  assert.equal(items.length, 1, "热度数据已经够用，条目必须保留");
  assert.equal(items[0].comments, "");
});

test("HN 评论单条截断到 500 字", async () => {
  const payload = { children: [{ author: "a", text: "x".repeat(900), children: [] }] };
  const text = await fetchTopComments("1", { limit: 5, requestImpl: async () => payload });
  assert.ok(text.length < 700, `应被截断，实际 ${text.length}`);
  assert.match(text, /…/);
});

/* =============================================================== Reddit */

test("Reddit subreddit 帖子带分数与评论，JSON 被拦时回退 RSS", async () => {
  const listing = {
    data: { children: [{ data: { id: "p1", title: "Post", permalink: "/r/x/comments/p1/", url: "https://e.test/p1", selftext: "self", score: 80, num_comments: 3, author: "u", created_utc: 1795000000 } }] },
  };
  const comments = [{}, { data: { children: [{ data: { author: "c", body: "reply", score: 5 } }] } }];
  const items = await fetchSubreddit({
    subreddit: "MachineLearning", fetchLimit: 5, minScore: 50, fetchComments: 2,
    requestImpl: async url => (url.includes("/comments/") ? comments : listing),
  });
  assert.equal(items.length, 1);
  assert.equal(items[0].metadata.score, 80);
  assert.match(items[0].content, /reply/);

  // JSON 端点抛错 → 走 RSS 兜底，条目不丢
  const rss = `<rss><channel><item><title>From RSS</title><link>https://e.test/rss</link><description>body</description></item></channel></rss>`;
  const fallback = await fetchSubreddit({
    subreddit: "MachineLearning", fetchLimit: 5,
    requestImpl: async () => { throw new Error("blocked"); },
    textImpl: async () => rss,
  });
  assert.equal(fallback.length, 1);
  assert.equal(fallback[0].metadata.degraded, true);
});

test("Reddit 用户动态与评论排序", async () => {
  const listing = { data: { children: [{ data: { id: "p", title: "T", permalink: "/x", url: "https://e.test/u", score: 1, num_comments: 0, author: "iamthatis" } }] } };
  const items = await fetchRedditUser({ username: "u/iamthatis", fetchLimit: 5, requestImpl: async () => listing });
  assert.equal(items.length, 1);
  assert.equal(items[0].metadata.subreddit, "u/iamthatis");

  const comments = [{}, { data: { children: [
    { data: { author: "low", body: "低分", score: 1 } },
    { data: { author: "high", body: "高分", score: 99 } },
    { data: { author: "mod", body: "置顶", score: 100, stickied: true } },
  ] } }];
  const text = await fetchPostComments("x", "p1", { limit: 2, requestImpl: async () => comments });
  assert.match(text, /高分/);
  assert.match(text, /低分/);
  assert.doesNotMatch(text, /置顶/, "版主置顶被过滤");
});

/* ============================================================= Telegram */

test("Telegram 页面解析出消息与时间", () => {
  const html = `
    <div class="tgme_widget_message_wrap">
      <div class="tgme_widget_message" data-post="zaihuapd/42">
        <div class="tgme_widget_message_text">第一条消息 &amp; 内容</div>
        <time datetime="2026-11-24T10:00:00+00:00"></time>
      </div>
    </div>`;
  const messages = parseTelegramPage(html);
  assert.equal(messages.length, 1);
  assert.equal(messages[0].url, "https://t.me/zaihuapd/42");
  assert.match(messages[0].content, /第一条消息 & 内容/);
  assert.equal(messages[0].publishedAt, "2026-11-24T10:00:00.000Z");
});

test("Telegram 多个镜像都拿不到消息时报错而不是静默为空", async () => {
  await assert.rejects(
    () => fetchTelegramChannel({ channel: "x", requestImpl: async () => "<html>结构变了</html>" }),
    /no messages|contained no messages/,
  );
});

test("Telegram 缺少频道名时报错", async () => {
  await assert.rejects(() => fetchTelegramChannel({ channel: "" }), /channel is required/);
});

/* ========================================================== Google News */

test("Google News URL 含本地化参数与时间窗", () => {
  const url = buildGoogleNewsUrl({ query: "ai", language: "zh", country: "CN" });
  assert.match(url, /hl=zh/);
  assert.match(url, /gl=CN/);
  assert.match(url, /ceid=CN%3Azh/);

  // 查询运算符里的冒号会被合法编码成 %3A，Google 两种都接受；断言解码后的形态。
  const recent = decodeURIComponent(buildGoogleNewsUrl({ query: "ai", since: new Date(Date.now() - 2 * 3_600_000) }));
  assert.match(recent, /when:2h/, "近时间窗用 when:Nh");

  const old = decodeURIComponent(buildGoogleNewsUrl({ query: "ai", since: new Date(Date.now() - 30 * 86_400_000) }));
  assert.match(old, /after:\d{4}-\d{2}-\d{2}/, "超过 100 小时改用 after:日期");

  assert.throws(() => buildGoogleNewsUrl({ query: "" }), /缺少 query/);
});

test("Google News 标题剥出发布者", () => {
  assert.deepEqual(splitHeadline("标题 - The Verge"), { title: "标题", publisher: "The Verge" });
  assert.deepEqual(splitHeadline("标题 - 发布者", "发布者"), { title: "标题", publisher: "发布者" });
  assert.deepEqual(splitHeadline("没有分隔符的标题"), { title: "没有分隔符的标题", publisher: "" });
});

test("Google News 抓取复用 feed 解析", async () => {
  const rss = `<rss><channel><item><title>AI 新进展 - 某媒体</title><link>https://e.test/n1</link><description>摘要</description></item></channel></rss>`;
  const items = await fetchGoogleNews({ query: "ai", requestImpl: async () => rss });
  assert.equal(items.length, 1);
  assert.equal(items[0].title, "AI 新进展");
  assert.equal(items[0].metadata.publisher, "某媒体");
});

/* ========================================================= OSS Insight */

test("OSS Insight 上游数据不可用时如实报错，不伪造条目", async () => {
  const payload = {
    data: { rows: [] },
    data_quality: { status: "unavailable", reason: "capture fell to 0.3%" },
  };
  await assert.rejects(
    () => fetchOSSInsight({ languages: ["All"], requestImpl: async () => payload }),
    /数据不可用/,
  );
  const { degraded } = await fetchTrending({ requestImpl: async () => payload });
  assert.equal(degraded, true);
});

test("OSS Insight 正常数据按 star 增速排序并做关键词过滤", async () => {
  const payload = {
    data: { rows: [
      { repo_name: "a/one", description: "llm tooling", stars_gained: 10, stars: 100 },
      { repo_name: "b/two", description: "web framework", stars_gained: 90, stars: 900 },
    ] },
    data_quality: { status: "ok" },
  };
  const all = await fetchOSSInsight({ languages: ["All"], minStars: 0, maxItems: 10, requestImpl: async () => payload });
  assert.equal(all.items[0].url, "https://github.com/b/two", "按新增 star 降序");

  const filtered = await fetchOSSInsight({ languages: ["All"], keywords: ["llm"], minStars: 0, requestImpl: async () => payload });
  assert.equal(filtered.items.length, 1);
  assert.match(filtered.items[0].title, /a\/one/);
});

/* ============================================================== GDELT */

test("GDELT seendate 解析与空结果处理", async () => {
  assert.equal(parseSeenDate("20261124T090000Z"), "2026-11-24T09:00:00.000Z");
  assert.equal(parseSeenDate("bogus"), null);

  const empty = await fetchGdelt({ query: "ai", requestImpl: async () => ({}) });
  assert.deepEqual(empty, [], "没有命中时不伪造条目，但也不算失败");
});

test("GDELT 语言与国家变成查询运算符", async () => {
  let seen = "";
  await fetchGdelt({ query: "ai", language: "english", country: "US", requestImpl: async url => { seen = url; return { articles: [] }; } });
  assert.match(decodeURIComponent(seen), /sourcelang:english/);
  assert.match(decodeURIComponent(seen), /sourcecountry:US/);
});

/* ============================================================== OpenBB */

test("OpenBB 缺凭据时明确失败", async () => {
  await assert.rejects(
    () => fetchWatchlistNews({ symbols: ["AAPL"], apiKey: "" }),
    /OPENBB_API_KEY/,
  );
});

test("OpenBB 多个观察列表按 URL 去重，单个失败不影响其他", async () => {
  const rows = [{ title: "News", url: "https://e.test/n", date: "2026-11-24T00:00:00Z", text: "body" }];
  const { items, failures } = await fetchOpenBB({
    apiKey: "k",
    watchlists: [
      { name: "ok", symbols: ["AAPL"] },
      { name: "bad", symbols: [] },
    ],
    requestImpl: async () => rows,
  });
  assert.equal(items.length, 1);
  assert.equal(failures.length, 1);
  assert.match(failures[0], /bad/);
});

/* ============================================================= Twitter */

test("推文规范化带互动指标", () => {
  const item = tweetToItem({ id_str: "1", full_text: "hello", favorite_count: 5, retweet_count: 2, user: { screen_name: "karpathy" } });
  assert.equal(item.url, "https://x.com/karpathy/status/1");
  assert.equal(item.metadata.likes, 5);
  assert.match(item.content, /hello/);
});

test("Twitter 缺 APIFY_TOKEN 时明确失败，不当成空结果", async () => {
  await assert.rejects(() => fetchTwitter({ users: ["karpathy"], apifyToken: "" }), /APIFY_TOKEN/);
});

/* ==================================================== 注册表与凭据 */

test("注册表覆盖十个种类、17 个实例，且每类都有配置声明", () => {
  const kinds = Object.keys(CONNECTOR_KINDS);
  assert.deepEqual(kinds.sort(), ["gdelt", "github", "google_news", "hackernews", "openbb", "ossinsight", "reddit", "rss", "telegram", "twitter"].sort());
  assert.equal(CONNECTOR_INSTANCES.length, 17);

  const usedKinds = new Set(CONNECTOR_INSTANCES.map(instance => instance.kind));
  for (const kind of kinds) assert.ok(usedKinds.has(kind), `种类 ${kind} 必须有可用实例`);

  for (const instance of CONNECTOR_INSTANCES) {
    assert.ok(!instance.enabledByDefault === false || instance.enabledByDefault === undefined || instance.enabledByDefault === true);
    const meta = CONNECTOR_KINDS[instance.kind];
    assert.ok(meta, `${instance.name} 的种类必须已声明`);
    assert.equal(instance.name.length > 0, true);
  }
});

test("声明了凭据的种类都能给出凭据清单", () => {
  assert.ok(connectorCredentials({ kind: "github" }).some(entry => entry.key === "GITHUB_TOKEN"));
  assert.ok(connectorCredentials({ kind: "twitter" }).some(entry => entry.key === "APIFY_TOKEN" && entry.required));
  assert.ok(connectorCredentials({ kind: "openbb" }).some(entry => entry.key === "OPENBB_API_KEY"));
  assert.deepEqual(connectorCredentials({ kind: "rss" }), [], "RSS 不需要凭据");
});

test("同步把旧实例标记为已移除，且新实例默认启用", () => {
  const root = mkdtempSync(join(tmpdir(), "reach-sync-"));
  const db = openDatabase(join(root, "db.sqlite"));
  db.prepare("INSERT INTO connectors(id,name,kind,config_json,created_at) VALUES(?,?,?,?,?)").run("legacy", "旧实例", "hn", "{}", new Date().toISOString());
  const summary = syncConnectors(db);
  assert.equal(summary.declared, 17);
  const legacy = db.prepare("SELECT removed,enabled FROM connectors WHERE id=?").get("legacy");
  assert.equal(legacy.removed, 1, "旧实例被标记移除");
  assert.equal(legacy.enabled, 0, "旧实例同时停用");
  const fresh = db.prepare("SELECT enabled FROM connectors WHERE id=?").get(CONNECTOR_INSTANCES[0].id);
  assert.equal(fresh.enabled, 1, "新实例默认启用");
  db.close();
});

test("凭据加密往返、掩码与清除", () => {
  const secret = "test-secret-key";
  const encrypted = encryptValue("ghp_token_value_1234", secret);
  assert.match(encrypted, /^v1:/);
  assert.doesNotMatch(encrypted, /ghp_token_value/, "密文不得包含明文");
  assert.equal(decryptValue(encrypted, secret), "ghp_token_value_1234");
  assert.throws(() => decryptValue(encrypted, "wrong-secret"), /unable to authenticate|bad decrypt|Unsupported state/i);

  assert.equal(maskValue("ghp_token_value_1234"), "••••••••1234");
  assert.equal(maskValue("short"), "••••", "短值整体打码");
  assert.equal(maskValue(""), "");
});

test("凭据存库只留密文，读取需密钥，缺失密钥时保存失败", () => {
  const root = mkdtempSync(join(tmpdir(), "reach-cred-"));
  const db = openDatabase(join(root, "db.sqlite"));
  const secret = "unit-test-secret";
  saveCredential(db, { connectorId: "c1", key: "APIFY_TOKEN", value: "apify_secret_value", secret });

  const row = db.prepare("SELECT value_encrypted FROM connector_credentials WHERE connector_id=? AND key=?").get("c1", "APIFY_TOKEN");
  assert.doesNotMatch(row.value_encrypted, /apify_secret_value/, "库里不得出现明文");
  assert.deepEqual(configuredKeys(db, "c1"), ["APIFY_TOKEN"]);
  assert.equal(readCredentials(db, "c1", { secret }).APIFY_TOKEN, "apify_secret_value");
  assert.deepEqual(readCredentials(db, "c1", { secret: "other" }), {}, "密钥不对时视为未配置");

  assert.throws(() => saveCredential(db, { connectorId: "c2", key: "X", value: "v", secret: "" }), /REACH_CREDENTIAL_KEY/);

  assert.equal(clearCredential(db, { connectorId: "c1", key: "APIFY_TOKEN" }), true);
  assert.deepEqual(configuredKeys(db, "c1"), []);
  db.close();
});

test("代理设置加密存储并可读回", () => {
  const root = mkdtempSync(join(tmpdir(), "reach-proxy-"));
  const db = openDatabase(join(root, "db.sqlite"));
  const secret = "unit-test-secret";
  assert.equal(proxyConfigured(db), false);
  saveProxySetting(db, { key: "HTTPS_PROXY", value: "http://u:p@proxy:8080", secret });
  assert.equal(proxyConfigured(db), true);
  assert.equal(readProxySettings(db, { secret }).HTTPS_PROXY, "http://u:p@proxy:8080");
  saveProxySetting(db, { key: "HTTPS_PROXY", value: "", secret });
  assert.equal(proxyConfigured(db), false, "清除后回到未配置");
  db.close();
});

/* ================================================== 端到端失败隔离 */

test("多来源采集：一个失败不影响其他来源，结果带失败原因", async () => {
  const okFeed = `<rss><channel><item><title>ok</title><link>https://e.test/ok</link><description>d</description></item></channel></rss>`;
  const badConnector = { id: "c-est", name: "estranged", kind: "gdelt", config: { query: "ai" } };
  const goodConnector = { id: "c-rss", name: "feed", kind: "rss", config: { url: "https://feed.test/rss" } };

  // 通过注入 requestImpl 让两种来源分别成功/失败，验证收集器不因一个来源失败而中断。
  const results = [];
  const good = await collectSource(goodConnector, { requestImpl: async () => okFeed });
  const bad = await collectSource(badConnector, { requestImpl: async () => { throw new Error("network down"); } });
  results.push(good, bad);

  assert.equal(resultStatus(good), "success");
  assert.equal(good.items.length, 1);
  assert.equal(resultStatus(bad), "failure");
  assert.match(Object.values(bad.failures).join(" "), /network down/);
  assert.equal(good.items.length, 1, "健康来源的条目仍然在");
});

test("URL 里的 ${VAR} 凭据占位被替换，缺失时留空", async () => {
  const { substituteCredentials } = await import("../src/collector/index.mjs");
  assert.equal(substituteCredentials("https://lwn.net/x?key=${LWN_API_KEY}", { LWN_API_KEY: "abc 123" }), "https://lwn.net/x?key=abc%20123");
  assert.equal(substituteCredentials("https://lwn.net/x?key=${LWN_API_KEY}", {}), "https://lwn.net/x?key=");
  assert.equal(substituteCredentials("https://plain.test/rss", {}), "https://plain.test/rss");
});

test("全文提取只处理最新若干条并按并发上限执行", async () => {
  const { fetchFeed } = await import("../src/collector/rss.mjs");
  const items = Array.from({ length: 20 }, (_, index) => `<item><title>t${index}</title><link>https://e.test/${index}</link><description>d</description></item>`).join("");
  let extractCalls = 0;
  const entries = await fetchFeed("https://feed.test/rss", {
    contentExtractor: true,
    maxExtracts: 5,
    extractConcurrency: 2,
    requestImpl: async url => {
      if (url === "https://feed.test/rss") return `<rss><channel>${items}</channel></rss>`;
      extractCalls += 1;
      // 必须超过 extractMainText 的最小长度（200 字），否则会按「提取失败」回退摘要。
      return `<article>${"<p>正文内容足够长以便通过最小长度判断，并且可以提取。</p>".repeat(12)}</article>`;
    },
  });
  assert.equal(entries.length, 20, "未提取的条目也必须保留");
  assert.equal(extractCalls, 5, "只对配置的条数提取，避免吃满采集预算");
  assert.equal(entries.filter(entry => entry.extracted).length, 5);
});

test("未知种类被记为失败而不是静默返回空", async () => {
  const result = await collectSource({ id: "x", name: "怪东西", kind: "does-not-exist", config: {} });
  assert.equal(resultStatus(result), "failure");
  assert.match(result.failures["怪东西"], /未知的连接器种类/);
});
