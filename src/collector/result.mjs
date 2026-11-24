/**
 * 采集结果的统一类型。
 *
 * 采集层不抛异常给调用方：一个来源失败不该毁掉整轮，也不该让健康来源的素材消失。
 * 每个适配器把「拿到什么」「哪里失败」如实装进这里，由调用方决定怎么记录。
 *
 * 四种状态（与 Horizon 的 FetchResult 同构，但用 JS 表达）：
 * - success：没有失败，且拿到了条目
 * - empty：没有失败，但确实一条都没有（这不算错误）
 * - partial_failure：有失败，但仍有成功的请求或条目
 * - failure：有失败，且没有任何成功请求也没有条目
 */
export function createResult() {
  return { items: [], failures: {}, successful: 0 };
}

/** 结果状态。派生而非存储，避免调用方维护两份真相。 */
export function resultStatus(result) {
  const failed = Object.keys(result.failures || {}).length;
  if (!failed) return result.items.length ? "success" : "empty";
  return result.items.length || result.successful ? "partial_failure" : "failure";
}

/**
 * 执行一次独立的子请求并登记结果。
 *
 * 子请求抛错时只记进该来源的 failures，不影响其它来源的条目。
 * 返回值是子请求的结果（成功时），失败时为 null。
 */
export async function collect(result, source, request) {
  try {
    const items = await request();
    if (Array.isArray(items)) result.items.push(...items);
    else if (items) result.items.push(items);
    result.successful += 1;
    return items;
  } catch (error) {
    result.failures[source] = formatFailure(error);
    return null;
  }
}

/** 把异常整理成一句可读的原因，不吞掉 HTTP 状态与限频信息。 */
export function formatFailure(error) {
  if (!error) return "unknown error";
  // 网络层常见 AggregateError（IPv4/IPv6 双栈同时失败），message 往往为空，
  // 只留一句 "AggregateError" 对排查毫无帮助，这里把内部原因摊开。
  if (error.name === "AggregateError" && Array.isArray(error.errors) && error.errors.length) {
    const reasons = [...new Set(error.errors.map(inner => inner?.code || inner?.message).filter(Boolean))];
    return `AggregateError: ${reasons.length ? reasons.join(", ") : "all addresses failed"}`;
  }
  if (error.code && !error.message) return `${error.name || "Error"}: ${error.code}`;
  const name = error.name && error.name !== "Error" ? `${error.name}: ` : "";
  return `${name}${error.message || String(error)}`;
}

/** 一次抓取的诊断摘要，用于写进运行轨迹。 */
export function describeResult(result) {
  const status = resultStatus(result);
  const failed = Object.entries(result.failures || {});
  const parts = [`${result.items.length} 条`, status];
  if (failed.length) parts.push(`失败：${failed.map(([source, reason]) => `${source}（${reason}）`).join("；")}`);
  return parts.join("，");
}
