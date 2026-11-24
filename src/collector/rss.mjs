/**
 * RSS 2.0 与 Atom 的解析与抓取。
 *
 * 真实 feed 的坑（都踩过）：CDATA 包链接、Atom 用 `<link rel="alternate" href>`、
 * 正文在 `<content:encoded>` 里、日期字段五花八门（pubDate / published / updated / dc:date）。
 * 这里统一处理，并把每条抽成 `{ title, url, content, publishedAt, tags }`。
 */
import { parseXml, children, child, find, textOf, plainText, decodeEntities } from "./xml.mjs";
import { getText, DEFAULT_MIN_INTERVAL_MS } from "./http.mjs";
import { extractMainText } from "./extract.mjs";

/** 解析 feed 文本，返回条目数组。兼容 RSS 2.0、RSS 1.0(RDF) 与 Atom。 */
export function parseFeed(xml) {
  const doc = parseXml(xml);
  const root = (doc.children || []).find(node => node.name !== "#text");
  if (!root) throw new Error("feed is empty");

  // RSS: rss > channel > item；RDF: rdf:RDF > item；Atom: feed > entry
  const items = [...children(root, "item"), ...children(root, "entry")];
  let entries = items;
  if (!entries.length) {
    const channelNode = find(root, "channel");
    entries = channelNode ? [...children(channelNode, "item"), ...children(channelNode, "entry")] : [];
  }
  if (!entries.length) {
    // Atom 有时整棵树都在 feed 下，用递归兜底。
    const nested = [...findAll(root, "item"), ...findAll(root, "entry")];
    entries = nested.filter(node => node.name !== "#text");
  }

  return entries.map(parseEntry).filter(entry => entry.url);
}

function findAll(node, name) {
  const wanted = name.toLowerCase();
  const out = [];
  for (const item of node?.children || []) {
    if (item.name === "#text") continue;
    if (item.name.toLowerCase() === wanted) out.push(item);
    out.push(...findAll(item, name));
  }
  return out;
}

function parseEntry(entry) {
  const title = plainText(child(entry, "title") || find(entry, "title"));
  const url = entryUrl(entry);
  const content = entryContent(entry);
  const publishedAt = entryDate(entry);
  const tags = [...children(entry, "category"), ...children(entry, "tag")]
    .map(node => (node.attrs?.term || textOf(node) || "").trim())
    .filter(Boolean);
  return { title, url, content, publishedAt, tags };
}

/**
 * 取条目链接。
 *
 * 顺序：RSS `<link>` 文本 → Atom `<link rel="alternate" href>` → 任意 `<link href>` → `<guid isPermaLink="true">`。
 * Atom 里 `<link>` 是自闭合带属性的，文本为空；先读文本会拿到空串，这是最常见的错。
 */
export function entryUrl(entry) {
  // 链接里的 `&amp;` 要还原成 `&`：发布者把 URL 塞进 CDATA 时不会转义，
  // 而 feed 里写成 `&amp;` 的又必须解码，两种情况都要得到可用的 URL。
  const clean = value => decodeEntities(String(value || "").trim());
  const links = children(entry, "link");
  for (const link of links) {
    const text = clean(textOf(link));
    if (text && /^https?:\/\//i.test(text)) return text;
  }
  const alternates = links.filter(link => {
    const rel = String(link.attrs?.rel || "alternate").toLowerCase();
    return rel === "alternate" || rel === "";
  });
  for (const link of [...alternates, ...links]) {
    const href = clean(link.attrs?.href);
    if (href && /^https?:\/\//i.test(href)) return href;
  }
  const guid = child(entry, "guid");
  const guidText = clean(textOf(guid));
  const permalink = guid?.attrs?.isPermaLink;
  if (guidText && /^https?:\/\//i.test(guidText) && String(permalink ?? "true").toLowerCase() !== "false") return guidText;
  const id = clean(textOf(child(entry, "id")));
  if (/^https?:\/\//i.test(id)) return id;
  return "";
}

/**
 * 取条目正文。
 *
 * `<content:encoded>` 优先于 `<description>`；Atom 用 `<content>` 优先于 `<summary>`。
 * 返回原始 HTML 文本，展示时分纯文本或按需提取全文。
 */
export function entryContent(entry) {
  const candidates = [
    find(entry, "content:encoded"),
    child(entry, "content"),
    child(entry, "description"),
    child(entry, "summary"),
    find(entry, "encoded"),
  ].filter(Boolean);
  for (const node of candidates) {
    const value = textOf(node).trim();
    if (value) return value;
  }
  return "";
}

/** 日期依次回退，解析失败返回 null 而不是丢弃条目。 */
export function entryDate(entry) {
  const fields = ["published", "updated", "pubDate", "dc:date", "date", "created", "issued", "modified"];
  for (const field of fields) {
    const node = child(entry, field) || find(entry, field);
    if (!node) continue;
    const raw = textOf(node).trim();
    if (!raw) continue;
    const parsed = new Date(raw);
    if (!Number.isNaN(parsed.getTime())) return parsed.toISOString();
  }
  return null;
}

/**
 * 抓一个 feed。
 *
 * 同一主机串行与最小间隔由请求层保证；单条解析失败只跳过该条，不让整批失败。
 * 开启 `contentExtractor` 时逐条抓原文并替换摘要，失败回退 feed 内容。
 */
export async function fetchFeed(url, {
  minIntervalMs = DEFAULT_MIN_INTERVAL_MS,
  contentExtractor = false,
  maxEntries = 40,
  maxExtracts = 8,
  extractConcurrency = 4,
  headers = {},
  requestImpl = getText,
  signal,
} = {}) {
  const xml = await requestImpl(url, { minIntervalMs, headers, ...(signal ? { signal } : {}) });
  const entries = parseFeed(xml).slice(0, maxEntries);
  if (!contentExtractor) return entries;

  // 全文提取每个条目一次网络往返。串行做 40 条约 2 分钟，会吃掉采集预算，
  // 所以只对最新的若干条提取，并限制并发——更老的条目用 feed 摘要已经够写作。
  const extracts = Math.min(entries.length, maxExtracts);
  const enriched = entries.map(entry => entry); // 保留全部条目，未提取的原样通过
  let cursor = 0;
  const workers = Array.from({ length: Math.min(extractConcurrency, extracts) }, async () => {
    for (;;) {
      const index = cursor; cursor += 1;
      if (index >= extracts) return;
      if (signal?.aborted) return;
      enriched[index] = await withFullText(entries[index], { headers, signal, requestImpl });
    }
  });
  await Promise.all(workers);
  return enriched;
}

/**
 * 为单条素材补全文。
 *
 * 任何失败（网络、超时、正文过短、结构不认识）都回退 feed 内容——
 * 素材宁可薄一点，也不能因为提取失败就整条消失。
 */
export async function withFullText(entry, { headers = {}, requestImpl = getText, signal } = {}) {
  try {
    const html = await requestImpl(entry.url, { headers, timeoutMs: 25_000, ...(signal ? { signal } : {}) });
    const text = extractMainText(html);
    if (!text) return { ...entry, extracted: false };
    return { ...entry, content: text, feedContent: entry.content, extracted: true };
  } catch {
    return { ...entry, extracted: false };
  }
}
