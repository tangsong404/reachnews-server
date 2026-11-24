/**
 * 内置全文提取器。
 *
 * 目的：很多 feed 只给一句话摘要，写成日报时素材太薄。开启后抓原文页、取正文替换摘要。
 *
 * 为什么自己写：Horizon 用 trafilatura（Python）。本项目不能引入原生依赖，
 * 也没有可靠的 JS 替代品愿意为一次抓取付一个依赖树。这里的策略刻意保守——
 * 宁可回退 feed 摘要，也不输出半截导航栏。
 *
 * 失败一律回退，绝不丢条目：调用方拿到 null 就继续用 feed 内容。
 */

/** 这些标签里的文本一律不算正文。 */
const NOISE_TAGS = ["script", "style", "noscript", "nav", "header", "footer", "aside", "form", "iframe", "svg"];

/** 明显的非正文容器（类名/ID 命中即剔除整块）。 */
const NOISE_PATTERN = /(?:^|[-_\s])(?:nav|menu|sidebar|footer|header|comment|share|related|promo|advert|breadcrumb|cookie|subscribe|newsletter|social)(?:$|[-_\s])/i;

const BLOCK_TAGS = ["p", "div", "section", "article", "li", "blockquote", "pre", "h1", "h2", "h3", "h4", "h5", "h6", "br", "tr"];

export function decodeEntities(value = "") {
  const named = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", hellip: "…", mdash: "—", ndash: "–", rsquo: "’", lsquo: "‘", ldquo: "“", rdquo: "”" };
  return String(value)
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => safeChar(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => safeChar(parseInt(dec, 10)))
    .replace(/&([a-z]+);/gi, (match, name) => (Object.hasOwn(named, name.toLowerCase()) ? named[name.toLowerCase()] : match));
}

function safeChar(code) {
  try { return String.fromCodePoint(code); } catch { return ""; }
}

/** 把 HTML 转成保留段落边界的纯文本：块级标签变换行，行内标签直接去掉。 */
export function htmlToText(html = "") {
  let value = String(html);
  for (const tag of NOISE_TAGS) {
    value = value.replace(new RegExp(`<${tag}\\b[^>]*>[\\s\\S]*?<\\/${tag}>`, "gi"), " ");
    value = value.replace(new RegExp(`<${tag}\\b[^>]*\\/?>`, "gi"), " ");
  }
  value = value.replace(/<!--[\s\S]*?-->/g, " ");
  for (const tag of BLOCK_TAGS) {
    value = value.replace(new RegExp(`<\\/?${tag}\\b[^>]*>`, "gi"), "\n");
  }
  value = value.replace(/<[^>]+>/g, "");
  value = decodeEntities(value);
  return value
    .split("\n")
    .map(line => line.replace(/[ \t\u00a0]+/g, " ").trim())
    .filter((line, index, all) => line || (index > 0 && all[index - 1]))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** 去掉整块的噪声容器（导航、评论、分享条等）。 */
function stripNoiseBlocks(html) {
  return String(html).replace(/<([a-z]+)\b([^>]*)>([\s\S]*?)<\/\1>/gi, (match, tag, attrs, inner) => {
    const name = String(tag).toLowerCase();
    if (name === "html" || name === "body" || name === "main" || name === "article") return match;
    const idMatch = /\bid\s*=\s*["']([^"']+)["']/i.exec(attrs) || [];
    const classMatch = /\bclass\s*=\s*["']([^"']+)["']/i.exec(attrs) || [];
    const label = `${idMatch[1] || ""} ${classMatch[1] || ""}`;
    if (label.trim() && NOISE_PATTERN.test(label)) return " ";
    return match;
  });
}

/**
 * 从整页 HTML 中取正文。
 *
 * 顺序：优先 `<article>`，其次 `<main>`，最后全页按段落密度。
 * 正文过短（不足 minChars）视为提取失败，返回空串让调用方回退。
 */
export function extractMainText(html, { minChars = 200, maxChars = 20_000 } = {}) {
  if (!html) return "";
  const cleaned = stripNoiseBlocks(String(html));

  for (const container of ["article", "main"]) {
    const pattern = new RegExp(`<${container}\\b[^>]*>([\\s\\S]*?)<\\/${container}>`, "gi");
    let best = "";
    for (const match of cleaned.matchAll(pattern)) {
      const text = htmlToText(match[1]);
      if (text.length > best.length) best = text;
    }
    if (best.length >= minChars) return clip(best, maxChars);
  }

  const whole = htmlToText(cleaned);
  // 全页兜底：只在确实像正文时采用，避免把导航堆成"正文"。
  const paragraphs = whole.split(/\n{2,}/).filter(block => block.length >= 80);
  if (!paragraphs.length) return "";
  const joined = paragraphs.join("\n\n");
  if (joined.length < minChars) return "";
  return clip(joined, maxChars);
}

function clip(text, maxChars) {
  return text.length > maxChars ? `${text.slice(0, maxChars).trimEnd()}…` : text;
}
