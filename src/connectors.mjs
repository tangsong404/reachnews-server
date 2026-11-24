/**
 * 采集模块的对外兼容层。
 *
 * 真正的实现在 `src/collector/` 下（按来源一个适配器 + 共享 HTTP 层 + 结果类型）。
 * 这里保留既有的 `collect(db, runId, connector, opts)` 出口签名，
 * 让 run-engine 与采集 agent 不必因为内部重构而改调用方式。
 *
 * 语义变化（有意为之）：不再「任一来源抛错就整批失败」。
 * 现在返回统一结果，失败按来源记在 `failures` 里，健康来源的素材照常落库。
 */
import { collectAndStore, collect as collectSource, createResult, resultStatus, describeResult } from "./collector/index.mjs";
import { credentialsForConnectors } from "./connector-credentials.mjs";
import { connectorCredentials } from "./connector-catalog.mjs";

/**
 * 抓取并把条目写进 items 表。
 *
 * @returns 新建的 item id 数组（与旧实现的返回值一致）。
 *          需要失败详情时用 `collectDetailed`。
 */
export async function collect(db, runId, connector, { signal, credentials = null, root, ...options } = {}) {
  const resolved = credentials || resolveCredentials(db, connector);
  const outcome = await collectAndStore(db, runId, connector, { credentials: resolved, signal, root, ...options });
  return outcome.ids;
}

/** 与 `collect` 相同，但返回完整结果（含 failures 与状态）。 */
export async function collectDetailed(db, runId, connector, { signal, credentials = null, root, ...options } = {}) {
  const resolved = credentials || resolveCredentials(db, connector);
  return collectAndStore(db, runId, connector, { credentials: resolved, signal, root, ...options });
}

/** 只抓不落库：给需要先看内容再决定是否入库的调用方。 */
export { collectSource, createResult, resultStatus, describeResult };

function resolveCredentials(db, connector) {
  if (!db) return {};
  try {
    return credentialsForConnectors(db, [connector], { declare: connectorCredentials }).get(connector.id) || {};
  } catch {
    // 凭据表还没建、或密钥不可用时，按「没有凭据」处理：
    // 需要凭据的来源会如实报失败，而不是让整轮采集崩掉。
    return {};
  }
}

/**
 * 历史导出名保留。
 *
 * 旧代码里有 `collectRSS` / `collectGitHub` / `collectHN` 三个直连函数。
 * 它们已由适配器取代；保留薄封装只为不破坏外部脚本，内部一律走统一出口。
 */
export async function collectRSS(db, runId, connector, opts = {}) {
  return collect(db, runId, { ...connector, kind: "rss" }, opts);
}

export async function collectGitHub(db, runId, connector, opts = {}) {
  return collect(db, runId, { ...connector, kind: "github" }, opts);
}

export async function collectHN(db, runId, connector, opts = {}) {
  return collect(db, runId, { ...connector, kind: "hackernews" }, opts);
}
