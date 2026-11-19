import { addItem } from "./domain.mjs";

function decodeXml(value = "") {
  return String(value).replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1").replace(/&(amp|lt|gt|quot|apos);/g, (_, name) => ({ amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" }[name]));
}
const text = (value) => decodeXml(value).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
function rawField(block, tag) { return block.match(new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)<\\/${tag}>`, "i"))?.[1] || ""; }
export async function collectRSS(db, runId, connector, { fetchImpl = fetch, signal } = {}) {
  const response = await fetchImpl(connector.config?.url, { signal, headers: connector.config?.headers || {} });
  if (!response.ok) throw new Error(`RSS ${response.status}`);
  const xml = await response.text(); const out = [];
  const blocks = [...xml.matchAll(/<(?:item|entry)\b[^>]*>([\s\S]*?)<\/(?:item|entry)>/gi)];
  for (const match of blocks) {
    const block = match[1]; const rawLink = rawField(block, "link");
    const url = text(rawLink) || block.match(/<link\b[^>]*href=["']([^"']+)["'][^>]*\/?\s*>/i)?.[1] || "";
    if (!url) continue;
    const rawTitle = rawField(block, "title"); const rawDescription = rawField(block, "description") || rawField(block, "summary") || rawField(block, "content");
    const raw = [rawTitle, rawDescription, rawLink].filter(Boolean).join("\n\n");
    out.push(addItem(db, { runId, connectorId: connector.id, title: text(rawTitle) || url, url, content: raw, metadata: { source: "rss", rawFormat: "xml" } }));
  }
  return out;
}
export async function collectGitHub(db, runId, connector, { fetchImpl = fetch, signal } = {}) {
  const r = await fetchImpl(connector.config?.url || "https://api.github.com/repos/nodejs/node/releases", { signal, headers: { "user-agent": "reach-news", ...(connector.config?.headers || {}) } });
  if (!r.ok) throw new Error(`GitHub ${r.status}`);
  const value = await r.json(); if (!Array.isArray(value)) throw new Error("GitHub response must be an array");
  return value.slice(0, 20).map(x => addItem(db, { runId, connectorId: connector.id, title: x.name || x.tag_name || x.html_url, url: x.html_url, content: JSON.stringify(x), publishedAt: x.published_at, metadata: { source: "github", rawFormat: "json" } }));
}
export async function collectHN(db, runId, connector, opts = {}) { return collectRSS(db, runId, { ...connector, config: { ...connector.config, url: connector.config?.url || "https://hnrss.org/frontpage" } }, opts); }
export async function collect(db, runId, connector, opts = {}) { if (connector.kind === "rss") return collectRSS(db, runId, connector, opts); if (connector.kind === "github") return collectGitHub(db, runId, connector, opts); if (connector.kind === "hn") return collectHN(db, runId, connector, opts); return []; }
