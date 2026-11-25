/**
 * 用户档位的单一事实来源。
 *
 * 配额、Ask、日报配图这些判断只从这里取，不在路由、页面、SQL 里各写一份数字。
 * 之前项目里吃过的亏：时间表校验只加在一个写入口，另一条路径照样把越界值落库。
 * 档位同理——如果「free 能建几个频道」散落在三处，改一处就会漏。
 *
 * 三档（没有 pro）：
 * - admin：后台账号，什么都不限
 * - free：能订阅、能用 Ask、自建 1 条，没有日报配图
 * - ultra：能订阅、能用 Ask、自建 10 条，含日报配图（与将来的语音博客）
 */

export const TIERS = Object.freeze(["admin", "free", "ultra"]);

/** 邀请码只能生成这两档；admin 不能通过邀请码获得。 */
export const INVITE_TIERS = Object.freeze(["free", "ultra"]);

export const DEFAULT_TIER = "free";

const PLANS = Object.freeze({
  admin: {
    id: "admin",
    label: "管理员",
    channelLimit: null,        // null = 不限
    ask: true,
    briefImages: true,
    description: "管理后台账号，无任何限制",
  },
  free: {
    id: "free",
    label: "免费",
    channelLimit: 1,
    ask: true,
    briefImages: false,
    description: "可订阅与 Ask，自建 1 条频道或事件；无日报配图",
  },
  ultra: {
    id: "ultra",
    label: "Ultra",
    channelLimit: 10,
    ask: true,
    briefImages: true,
    description: "可订阅与 Ask，自建最多 10 条；含日报配图与未来语音博客",
  },
});

export function isTier(value) {
  return typeof value === "string" && Object.hasOwn(PLANS, value);
}

/** 未知或缺失的 tier 一律按 free 处理，绝不因为脏数据而放大权限。 */
export function plan(tier) {
  return PLANS[isTier(tier) ? tier : DEFAULT_TIER];
}

/** 该档位能自建多少频道；`null` 表示不限。 */
export function channelLimit(tier) {
  return plan(tier).channelLimit;
}

export function canUseAsk(tier) {
  return plan(tier).ask === true;
}

export function canUseBriefImages(tier) {
  return plan(tier).briefImages === true;
}

/**
 * 暴露给客户端的权限描述。
 *
 * 客户端只凭这些字段决定渲染哪些入口，不需要自己记住档位规则；
 * 将来调整某档权限时，客户端无需发版。
 */
export function capabilities(tier) {
  const current = plan(tier);
  return {
    tier: current.id,
    ask: current.ask,
    briefImages: current.briefImages,
    channelLimit: current.channelLimit,
  };
}

/** 供后台下拉使用的档位清单。 */
export function tierOptions({ includeAdmin = true } = {}) {
  return TIERS.filter(tier => includeAdmin || tier !== "admin").map(tier => ({ ...PLANS[tier] }));
}

/**
 * 是否还能再建一个频道。
 *
 * 只统计「自己拥有、未删除」的频道——订阅别人的频道不占配额。
 */
export function withinChannelQuota(tier, ownedChannelCount) {
  const limit = channelLimit(tier);
  if (limit === null) return true;
  return ownedChannelCount < limit;
}

/** 配额用尽时的统一错误描述，避免各路由自己编文案。 */
export function quotaError(tier, ownedChannelCount) {
  const current = plan(tier);
  if (current.channelLimit === null) return null;
  if (ownedChannelCount < current.channelLimit) return null;
  return {
    code: "channel_quota_exceeded",
    message: `${current.label} 档位最多拥有 ${current.channelLimit} 个频道，当前已有 ${ownedChannelCount} 个；升级档位或删除不再使用的频道后可继续创建`,
    tier: current.id,
    limit: current.channelLimit,
    current: ownedChannelCount,
  };
}
