import { now } from "./db.mjs";
import { collectHN, collectGitHub, collectRSS } from "./connectors.mjs";

/**
 * 连接器注册表。
 *
 * 连接器的种类与实例都由这里声明，管理员界面只能启用或禁用，
 * 不能新建、删除或修改定义性字段（URL、凭证等）。
 *
 * 新增或删除连接器 = 改这个文件并重启，不与后台表单相关。
 */
export const CONNECTOR_KINDS = Object.freeze({
  rss: {
    label: "RSS / Atom",
    description: "按 Feed 地址抓取条目；适用于新闻站、博客、arXiv、hnrss 等任何 RSS/Atom 源。",
    defaultUrl: "",
    configFields: ["url"],
    collect: collectRSS,
  },
  hn: {
    label: "Hacker News",
    description: "抓取 Hacker News 首页条目；未配置地址时使用 hnrss 首页源。",
    defaultUrl: "https://hnrss.org/frontpage",
    configFields: ["url"],
    collect: collectHN,
  },
  github: {
    label: "GitHub",
    description: "抓取某个仓库的发布记录；需要仓库 API 地址。",
    defaultUrl: "https://api.github.com/repos/nodejs/node/releases",
    configFields: ["url", "headers"],
    collect: collectGitHub,
  },
});

/**
 * 连接器实例清单。
 *
 * id 是稳定标识：数据库里已有同 id 记录时沿用它，保证频道引用不断。
 * 这里删掉一条定义后，数据库中未被引用的记录会在同步时被标记为已移除。
 */
export const CONNECTOR_INSTANCES = Object.freeze([
  // Hacker News 三路：首页做综合、高分降噪、Show 看新项目。
  {
    id: "b5abd909-8bad-43e2-bcd3-b9b0a3d9838d",
    name: "HN 首页",
    kind: "hn",
    config: { url: "https://hnrss.org/frontpage" },
    note: "Hacker News 首页最新条目",
    enabledByDefault: true,
  },
  {
    id: "c1a7f2d4-3b58-4e6a-9d21-7f0c8b5e4a13",
    name: "HN 高分",
    kind: "hn",
    config: { url: "https://hnrss.org/newest?points=100" },
    note: "24 小时内 100 分以上的条目，用于降噪",
    enabledByDefault: true,
  },
  {
    id: "e2b8c3a5-1d47-4f9e-8c62-3a5d9e0b7f24",
    name: "HN Show",
    kind: "hn",
    config: { url: "https://hnrss.org/show" },
    note: "Show HN：新项目与新工具",
    enabledByDefault: true,
  },
  // RSS：论文、工程师社区、个人技术博客、基础设施官方博客。
  {
    id: "a3c9d1e6-7f28-4b53-91ae-5c2d4f8e6b35",
    name: "arXiv cs.AI",
    kind: "rss",
    config: { url: "https://rss.arxiv.org/rss/cs.AI" },
    note: "AI 方向新论文摘要",
    enabledByDefault: true,
  },
  {
    id: "f4d2e7b9-9a31-4c68-b5d0-2e7f1a9c8d46",
    name: "Lobsters",
    kind: "rss",
    config: { url: "https://lobste.rs/rss" },
    note: "偏工程的社区讨论",
    enabledByDefault: true,
  },
  {
    id: "b5e3f8c0-2c49-4d7a-86f1-9b3e6d0a5c57",
    name: "Simon Willison",
    kind: "rss",
    config: { url: "https://simonwillison.net/atom/everything/" },
    note: "AI 与开发实践的个人博客",
    enabledByDefault: true,
  },
  {
    id: "d6f4a9d1-4e5b-4f82-97a2-1c5b7e3f0d68",
    name: "Cloudflare Blog",
    kind: "rss",
    config: { url: "https://blog.cloudflare.com/rss/" },
    note: "基础设施、网络与安全动态",
    enabledByDefault: true,
  },
  // GitHub releases：运行时与前端框架的版本发布。
  {
    id: "e7a5b0e2-5f6c-4093-a8b3-2d6c8f4a1e79",
    name: "GitHub · Node.js",
    kind: "github",
    config: { url: "https://api.github.com/repos/nodejs/node/releases" },
    note: "Node.js 版本发布；未配 token 时受 GitHub 限频",
    enabledByDefault: true,
  },
  {
    id: "f8b6c1f3-6a7d-4104-b9c4-3e7d9a5b2f8a",
    name: "GitHub · React",
    kind: "github",
    config: { url: "https://api.github.com/repos/facebook/react/releases" },
    note: "React 版本发布；未配 token 时受 GitHub 限频",
    enabledByDefault: true,
  },
]);

export function connectorKind(kind) {
  return CONNECTOR_KINDS[kind] || null;
}

export function hasConnectorKind(kind) {
  return Object.hasOwn(CONNECTOR_KINDS, kind);
}

/**
 * 把代码里的实例同步到数据库。
 *
 * - 代码声明的实例：不存在则创建，已存在则更新名称/种类/配置（定义性字段以代码为准）。
 * - 代码已移除的实例：不删除记录，只标记 `removed`，保留频道引用可追溯。
 * - 代码声明的实例重新出现时，清掉 `removed` 标记并恢复为可用。
 */
export function syncConnectors(db) {
  const columns = new Set(db.prepare("PRAGMA table_info(connectors)").all().map(column => column.name));
  if (!columns.has("removed")) db.exec("ALTER TABLE connectors ADD COLUMN removed INTEGER NOT NULL DEFAULT 0");
  // source 只标记这条记录从哪来：'code' 表示当前代码清单声明，'unknown' 表示来源不明（例如历史遗留）。
  // 不用它判断能不能启用，启用资格始终取决于 id 是否在 CONNECTOR_INSTANCES 里。
  if (!columns.has("source")) db.exec("ALTER TABLE connectors ADD COLUMN source TEXT NOT NULL DEFAULT 'unknown'");

  const declared = new Set(CONNECTOR_INSTANCES.map(instance => instance.id));
  const insert = db.prepare("INSERT INTO connectors(id,name,kind,config_json,enabled,removed,source,created_at) VALUES(?,?,?,?,?,0,'code',?)");
  const update = db.prepare("UPDATE connectors SET name=?, kind=?, config_json=?, removed=0, source='code' WHERE id=?");

  for (const instance of CONNECTOR_INSTANCES) {
    const configJson = JSON.stringify(instance.config || {});
    const existing = db.prepare("SELECT id FROM connectors WHERE id=?").get(instance.id);
    if (existing) update.run(instance.name, instance.kind, configJson, instance.id);
    else insert.run(instance.id, instance.name, instance.kind, configJson, instance.enabledByDefault === false ? 0 : 1, now());
  }

  // 代码移除的定义：标记 removed 并同时停用，避免任何读取路径误当成可用来源。
  // 记录本身保留，频道引用仍可追溯；恢复代码定义后会被 update 语句重新启用状态由代码决定。
  const known = db.prepare("SELECT id FROM connectors").all();
  const markRemoved = db.prepare("UPDATE connectors SET removed=1, enabled=0, source='unknown' WHERE id=?");
  for (const row of known) {
    if (!declared.has(row.id)) markRemoved.run(row.id);
  }

  return { declared: CONNECTOR_INSTANCES.length, removed: known.filter(row => !declared.has(row.id)).length };
}

/** 频道里仍引用着、但代码已移除的连接器；用于界面上的只读标注。 */
export function removedConnectorIds(db) {
  return new Set(db.prepare("SELECT id FROM connectors WHERE removed=1").all().map(row => row.id));
}

/** 该连接器被哪些频道引用。 */
export function connectorChannels(db, connectorId) {
  return db.prepare("SELECT id, name, connector_ids_json FROM channels").all()
    .filter(row => {
      try { return JSON.parse(row.connector_ids_json || "[]").includes(connectorId); } catch { return false; }
    })
    .map(row => ({ id: row.id, name: row.name }));
}
