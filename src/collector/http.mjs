/**
 * 采集层的 HTTP 基础。
 *
 * 为什么不用 fetch：需要「按主机串行 + 最小间隔」的节流、需要真的走 HTTP 代理
 * （CONNECT 隧道），而 Node 的 fetch 只有在进程启动时带 --use-env-proxy 才认代理变量。
 * 这里用 node:http / node:https 自己实现，零运行时依赖，行为可测。
 *
 * 约定：
 * - 每个请求都有显式超时与显式 User-Agent，绝不无限等待。
 * - 同一主机的请求串行并满足最小间隔；不同主机可并发。
 * - 429/503 带 Retry-After 时退避后重试一次，仍失败则抛错（由适配器记为该来源失败）。
 */
import http from "node:http";
import { AsyncLocalStorage } from "node:async_hooks";
import https from "node:https";
import zlib from "node:zlib";
import { setTimeout as sleep } from "node:timers/promises";

export const DEFAULT_USER_AGENT = "ReachNews/0.1 (+https://github.com/reach-news)";
export const DEFAULT_TIMEOUT_MS = 20_000;
export const DEFAULT_MIN_INTERVAL_MS = 1_000;
const MAX_REDIRECTS = 5;

/* ------------------------------------------------------------------ 代理 */

/**
 * 从环境变量解析出口代理。
 *
 * 支持 http:// 与 https:// 代理，可带账号密码；NO_PROXY 用逗号分隔的后缀匹配。
 * 每次调用都重新读环境，配置改变后无需重启进程。
 */
export function proxyConfig(env = process.env) {
  const raw = env.HTTPS_PROXY || env.https_proxy || env.HTTP_PROXY || env.http_proxy || "";
  if (!raw) return null;
  try {
    const url = new URL(raw);
    return {
      protocol: url.protocol,
      host: url.hostname,
      port: Number(url.port || (url.protocol === "https:" ? 443 : 80)),
      auth: url.username ? `${decodeURIComponent(url.username)}:${decodeURIComponent(url.password || "")}` : null,
      noProxy: String(env.NO_PROXY || env.no_proxy || "").split(",").map(v => v.trim().toLowerCase()).filter(Boolean),
    };
  } catch {
    return null;
  }
}

/** 该主机是否应当绕过代理。 */
export function bypassProxy(hostname, proxy) {
  if (!proxy) return true;
  const host = String(hostname).toLowerCase();
  return proxy.noProxy.some(entry => entry === "*" || host === entry || host.endsWith(`.${entry}`));
}

/* -------------------------------------------------------------- 按主机节流 */

const hostQueues = new Map();
// 当前异步调用链正在哪些主机的队列里执行。
// 用 AsyncLocalStorage 而不是模块级 Set：并发的兄弟任务必须各自排队，
// 只有同一条调用链里的嵌套调用才算重入。
const hostScope = new AsyncLocalStorage();

/**
 * 按主机串行执行，并保证两次请求之间至少间隔 minIntervalMs。
 *
 * 队列挂在主机名上，所以同一主机的多个 feed 自然串行；不同主机各自独立，可以并发。
 */
export async function serializeByHost(hostname, task, { minIntervalMs = DEFAULT_MIN_INTERVAL_MS } = {}) {
  const key = String(hostname || "unknown");
  // 同一条调用链里已经在该主机的队列内 → 直接执行，不再排队。
  // 这是重入保护：request() 与适配器各自可能要求节流，叠加时不能互相等待。
  const scope = hostScope.getStore();
  if (scope?.has(key)) return task();

  const previous = hostQueues.get(key) || Promise.resolve();
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const mine = previous.then(() => gate);
  hostQueues.set(key, mine);

  await previous;
  const startedAt = Date.now();
  const nextScope = new Set(scope || []);
  nextScope.add(key);
  try {
    return await hostScope.run(nextScope, task);
  } finally {
    // 间隔从本次请求结束算起，而不是从开始算：否则一次 20 秒的请求之后还要再等满 minInterval，白等。
    const elapsed = Date.now() - startedAt;
    if (elapsed < minIntervalMs) await sleep(minIntervalMs - elapsed);
    release();
    // 队列排空后清掉，避免长期运行积累大量主机键。
    if (hostQueues.get(key) === mine) hostQueues.delete(key);
  }
}

/* ---------------------------------------------------------------- 单次请求 */

function decodeBody(buffer, encoding) {
  switch (String(encoding || "").toLowerCase()) {
    case "gzip": return zlib.gunzipSync(buffer);
    case "deflate": return zlib.inflateSync(buffer);
    case "br": return zlib.brotliDecompressSync(buffer);
    default: return buffer;
  }
}

/** 建立到目标的连接描述：直连或经代理 CONNECT 隧道。 */
function connectViaProxy(proxy, target) {
  return new Promise((resolve, reject) => {
    const authHeader = proxy.auth ? { "proxy-authorization": `Basic ${Buffer.from(proxy.auth).toString("base64")}` } : {};
    const connectReq = http.request({
      host: proxy.host,
      port: proxy.port,
      method: "CONNECT",
      path: `${target.hostname}:${target.port}`,
      headers: { host: `${target.hostname}:${target.port}`, ...authHeader },
      timeout: DEFAULT_TIMEOUT_MS,
    });
    connectReq.once("connect", (response, socket) => {
      if (response.statusCode !== 200) {
        socket.destroy();
        reject(new Error(`proxy CONNECT failed: ${response.statusCode}`));
        return;
      }
      resolve(socket);
    });
    connectReq.once("timeout", () => { connectReq.destroy(); reject(new Error("proxy CONNECT timeout")); });
    connectReq.once("error", reject);
    connectReq.end();
  });
}

/**
 * 发一次请求并读完响应体。
 *
 * 返回 `{ status, headers, body }`；4xx/5xx 不抛错，由调用方按状态码决定语义
 * （这样 429 的 Retry-After 才能被读到）。
 */
export async function rawRequest(url, {
  method = "GET",
  headers = {},
  body = null,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  proxy = proxyConfig(),
  signal,
} = {}) {
  const target = new URL(url);
  const isHttps = target.protocol === "https:";
  const port = Number(target.port || (isHttps ? 443 : 80));
  const useProxy = !bypassProxy(target.hostname, proxy);

  let socket = null;
  if (useProxy) socket = await connectViaProxy(proxy, { hostname: target.hostname, port });

  const requestHeaders = {
    host: target.host,
    "user-agent": DEFAULT_USER_AGENT,
    "accept-encoding": "gzip, deflate, br",
    ...headers,
  };
  if (body != null) requestHeaders["content-length"] = Buffer.byteLength(body);

  const transport = isHttps ? https : http;
  const options = {
    method,
    host: useProxy ? proxy.host : target.hostname,
    port: useProxy ? proxy.port : port,
    path: useProxy ? url : `${target.pathname}${target.search}`,
    headers: requestHeaders,
    timeout: timeoutMs,
    ...(socket ? { createConnection: () => socket, agent: false } : {}),
    ...(isHttps && !useProxy ? {} : {}),
  };
  if (useProxy) {
    // 经隧道时 Host 头与路径必须保持原样，servername 供 TLS SNI 使用。
    options.headers = { ...requestHeaders, host: target.host };
  }

  const response = await new Promise((resolve, reject) => {
    const req = transport.request(options, res => resolve(res));
    req.once("timeout", () => req.destroy(new Error(`timeout after ${timeoutMs}ms`)));
    req.once("error", reject);
    if (signal) {
      // 取消必须抛 AbortError：上层据此区分「被取消」与「来源失败」，
      // 否则一次整轮超时会被当成可重试的来源故障，触发不该有的重试。
      const abortError = () => {
        const reason = signal.reason;
        const error = new Error(reason?.message || "aborted");
        error.name = "AbortError";
        return error;
      };
      if (signal.aborted) { req.destroy(abortError()); return; }
      signal.addEventListener("abort", () => req.destroy(abortError()), { once: true });
    }
    if (body != null) req.end(body); else req.end();
  });

  const chunks = [];
  await new Promise((resolve, reject) => {
    response.on("data", chunk => chunks.push(chunk));
    response.once("end", resolve);
    response.once("error", reject);
  });

  const buffer = decodeBody(Buffer.concat(chunks), response.headers["content-encoding"]);
  return {
    status: response.statusCode || 0,
    headers: response.headers,
    body: buffer.toString("utf8"),
  };
}

/** 解析 Retry-After：既支持秒数，也支持 HTTP 日期。返回毫秒，无法解析时为 null。 */
export function parseRetryAfter(value, nowMs = Date.now()) {
  if (value == null || value === "") return null;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const when = Date.parse(String(value));
  if (Number.isNaN(when)) return null;
  return Math.max(0, when - nowMs);
}

/* ------------------------------------------------------------ 对外请求入口 */

/**
 * 带节流、重定向与 429 退避的请求。
 *
 * 非 2xx 抛错并带上状态码，方便适配器把「限频 / 不存在 / 服务错误」区分开。
 * 429 与 503 会读 Retry-After 退避后重试一次。
 */
export async function request(url, options = {}) {
  const {
    retriesOnRateLimit = 1,
    maxWaitMs = 60_000,
    minIntervalMs = DEFAULT_MIN_INTERVAL_MS,
    ...rest
  } = options;
  const target = new URL(url);

  return serializeByHost(target.hostname, async () => {
    let attempt = 0;
    for (;;) {
      const response = await followRedirects(url, rest);
      const rateLimited = response.status === 429 || response.status === 503;
      if (rateLimited && attempt < retriesOnRateLimit) {
        const waitMs = parseRetryAfter(response.headers["retry-after"]);
        attempt += 1;
        // 没有 Retry-After 时按线性退避，避免立刻再撞一次限频。
        // 退避时间不该超过调用方给的最小间隔：否则同一来源会被它的限速拖住两遍。
        const backoff = Math.min(waitMs ?? 5_000 * attempt, maxWaitMs);
        await sleep(Math.min(backoff, Math.max(minIntervalMs, 1_000)));
        continue;
      }
      if (response.status < 200 || response.status >= 300) {
        const error = new Error(`HTTP ${response.status} for ${target.host}`);
        error.status = response.status;
        error.headers = response.headers;
        error.body = response.body.slice(0, 500);
        error.retryAfterMs = parseRetryAfter(response.headers["retry-after"]);
        throw error;
      }
      return response;
    }
  }, { minIntervalMs });
}

async function followRedirects(url, options, depth = 0) {
  const response = await rawRequest(url, options);
  const location = response.headers.location;
  if (response.status >= 300 && response.status < 400 && location && depth < MAX_REDIRECTS) {
    return followRedirects(new URL(location, url).toString(), options, depth + 1);
  }
  return response;
}

/** 取 JSON：解析失败抛错（由来源记为失败），不静默返回 {}。 */
export async function getJson(url, options = {}) {
  const response = await request(url, options);
  try {
    return JSON.parse(response.body);
  } catch (error) {
    throw new Error(`invalid JSON from ${new URL(url).host}: ${error.message}`);
  }
}

/** 取文本（feed / 网页）。 */
export async function getText(url, options = {}) {
  const response = await request(url, options);
  return response.body;
}
