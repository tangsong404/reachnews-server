/**
 * 日报正文（body）的结构与校验。
 *
 * 正文是给人读的一篇成稿：由若干段落组成，段落里既有纯文字，也有指向原文的链接。
 * 结构刻意做成「段落 → 行内片段」而不是 Markdown 字符串，这样：
 *   - 服务端能逐条校验链接是否指向本期真实素材，编造的引用会被丢弃；
 *   - 客户端无需解析 Markdown 就能正确渲染，也不会因为模型输出格式漂移而破版。
 *
 * 校验原则：**宁可少，不可假**。指向不存在素材的链接一律剥成纯文字，不保留 href。
 */

/**
 * @typedef {{ type: "text", text: string }} BodyText
 * @typedef {{ type: "link", text: string, url: string, itemId?: string }} BodyLink
 * @typedef {{ segments: Array<BodyText|BodyLink> }} BodyParagraph
 * @typedef {{ paragraphs: BodyParagraph[] }} BriefBody
 */

/** 正文中单段文字的长度上限，防止模型把整篇文章塞进一个片段。 */
const MAX_SEGMENT_CHARS = 4000;
/** 正文段落数上限，仅防御异常输出；正常长度由提示词控制。 */
const MAX_PARAGRAPHS = 200;

const asString = (value) => (typeof value === "string" ? value.trim() : "");

/**
 * 把本期真实素材整理成 URL → item 的索引，用于校验正文里的链接。
 * 同时接受精确 URL 与「去掉查询串/尾斜杠」的形态，避免模型抄链接时漏掉参数。
 */
export function buildSourceIndex(items = []) {
  const exact = new Map();
  const loose = new Map();
  for (const item of items) {
    const url = asString(item.url);
    if (!url) continue;
    exact.set(url, item);
    const normalized = normalizeUrl(url);
    if (normalized && !loose.has(normalized)) loose.set(normalized, item);
  }
  return { exact, loose };
}

function normalizeUrl(url) {
  try {
    const parsed = new URL(url);
    parsed.hash = "";
    // 只去掉末尾斜杠，保留查询串：查询串往往决定指向哪一篇。
    return `${parsed.origin}${parsed.pathname.replace(/\/$/, "")}${parsed.search}`;
  } catch {
    return asString(url).replace(/\/$/, "");
  }
}

/** 在索引里找链接对应的素材；找不到返回 null。 */
export function resolveSource(index, url) {
  const raw = asString(url);
  if (!raw) return null;
  if (index.exact.has(raw)) return index.exact.get(raw);
  return index.loose.get(normalizeUrl(raw)) || null;
}

/**
 * 校验并规范化模型给出的正文。
 *
 * 接受两种输入：
 *   1. `{ paragraphs: [{ segments: [...] }] }` —— 推荐结构；
 *   2. 纯字符串 —— 整段文字，不含链接（模型退化成写 Markdown 时的兜底）。
 *
 * 返回 `null` 表示「没有可用正文」：调用方应据此保持 body 为空，而不是拼一篇假正文。
 */
export function normalizeBody(input, items = []) {
  if (input === null || input === undefined) return null;

  if (typeof input === "string") {
    const text = input.trim();
    return text ? { paragraphs: [{ segments: [{ type: "text", text: text.slice(0, MAX_SEGMENT_CHARS) }] }] } : null;
  }

  const rawParagraphs = Array.isArray(input) ? input : input?.paragraphs;
  if (!Array.isArray(rawParagraphs)) return null;

  const index = buildSourceIndex(items);
  const paragraphs = [];

  for (const raw of rawParagraphs.slice(0, MAX_PARAGRAPHS)) {
    const segments = [];
    // 段落可以直接是字符串，也可以是 { segments } / { text, links } 形态。
    const rawSegments = Array.isArray(raw) ? raw
      : Array.isArray(raw?.segments) ? raw.segments
        : typeof raw === "string" ? [{ type: "text", text: raw }]
          : typeof raw?.text === "string" ? [{ type: "text", text: raw.text }]
            : [];

    for (const segment of rawSegments) {
      if (segment === null || segment === undefined) continue;
      if (typeof segment === "string") {
        const text = segment.trim();
        if (text) segments.push({ type: "text", text: text.slice(0, MAX_SEGMENT_CHARS) });
        continue;
      }
      const label = asString(segment.text) || asString(segment.title);
      const url = asString(segment.url) || asString(segment.href);
      if (url) {
        // 链接必须能对上本期真实素材；对不上就降级成纯文字，绝不保留假 href。
        const item = resolveSource(index, url);
        if (!item) {
          if (label) segments.push({ type: "text", text: label.slice(0, MAX_SEGMENT_CHARS) });
          continue;
        }
        segments.push({ type: "link", text: (label || item.title || item.url).slice(0, MAX_SEGMENT_CHARS), url: item.url, itemId: item.id });
        continue;
      }
      if (label) segments.push({ type: "text", text: label.slice(0, MAX_SEGMENT_CHARS) });
    }

    // 丢掉空段，避免正文出现连续空行。
    if (segments.length) paragraphs.push({ segments });
  }

  if (!paragraphs.length) return null;

  // 纯文字且只有一段、且短得不像正文时，仍然接受——是否够格由提示词与验收判断，
  // 服务端只拒绝「完全没有内容」。
  return { paragraphs };
}

/** 正文里引用到的素材 id（去重，保持出现顺序）。 */
export function bodyItemIds(body) {
  if (!body || !Array.isArray(body.paragraphs)) return [];
  const seen = new Set();
  const ids = [];
  for (const paragraph of body.paragraphs) {
    for (const segment of paragraph.segments || []) {
      if (segment.type === "link" && segment.itemId && !seen.has(segment.itemId)) {
        seen.add(segment.itemId);
        ids.push(segment.itemId);
      }
    }
  }
  return ids;
}

/** 把正文还原成纯文本，供检索、日志与「是否为空」判断使用。 */
export function bodyToText(body) {
  if (!body || !Array.isArray(body.paragraphs)) return "";
  return body.paragraphs
    .map(paragraph => (paragraph.segments || []).map(s => s.text || "").join(""))
    .filter(Boolean)
    .join("\n\n");
}
