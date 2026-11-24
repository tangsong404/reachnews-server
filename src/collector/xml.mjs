/**
 * 一个够用的 XML 解析器，专为 feed 服务。
 *
 * 为什么不用正则：正则处理不了 CDATA、嵌套同名标签、注释与自闭合标签的组合，
 * 而这正是真实 feed 里最常见的形态（`<content:encoded><![CDATA[...]]></content:encoded>`）。
 * 为什么不用第三方库：本项目要求零新增依赖，feed 用到的 XML 子集也很小。
 *
 * 支持：元素与属性、CDATA、注释、DOCTYPE 跳过、自闭合标签、命名空间前缀（原样保留在名字里）、
 * 常见命名实体与数字实体。不支持：DTD 内部子集语义、XInclude、XSLT——feed 用不到。
 */

const NAMED_ENTITIES = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'",
  nbsp: "\u00a0", hellip: "…", mdash: "—", ndash: "–",
  rsquo: "\u2019", lsquo: "\u2018", ldquo: "\u201c", rdquo: "\u201d",
  copy: "©", reg: "®", trade: "™", middot: "·", bull: "•",
};

export function decodeEntities(value = "") {
  return String(value).replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]*);/gi, (match, entity) => {
    if (entity[0] === "#") {
      const code = entity[1] === "x" || entity[1] === "X" ? parseInt(entity.slice(2), 16) : parseInt(entity.slice(1), 10);
      try { return String.fromCodePoint(code); } catch { return ""; }
    }
    const named = NAMED_ENTITIES[entity.toLowerCase()];
    return named === undefined ? match : named;
  });
}

/**
 * 解析 XML 文本为节点树。
 *
 * 节点形状：`{ name, attrs, children: [node], text }`，文本节点为 `{ name: "#text", text }`。
 * 解析失败（标签不闭合等）抛错——feed 坏掉时调用方应当知道，而不是拿到半棵树。
 */
export function parseXml(input) {
  const text = String(input);
  const root = { name: "#document", attrs: {}, children: [], text: "" };
  const stack = [root];
  let index = 0;

  const appendText = value => {
    if (!value) return;
    const current = stack[stack.length - 1];
    current.text += value;
    current.children.push({ name: "#text", attrs: {}, children: [], text: value });
  };

  while (index < text.length) {
    const lt = text.indexOf("<", index);
    if (lt === -1) { appendText(decodeEntities(text.slice(index))); break; }
    if (lt > index) appendText(decodeEntities(text.slice(index, lt)));

    // CDATA：内容原样保留，不做实体解码。
    if (text.startsWith("<![CDATA[", lt)) {
      const end = text.indexOf("]]>", lt + 9);
      if (end === -1) throw new Error("unterminated CDATA section");
      appendText(text.slice(lt + 9, end));
      index = end + 3;
      continue;
    }
    // 注释与 DOCTYPE：跳过，不进入树。
    if (text.startsWith("<!--", lt)) {
      const end = text.indexOf("-->", lt + 4);
      if (end === -1) throw new Error("unterminated comment");
      index = end + 3;
      continue;
    }
    if (text.startsWith("<!", lt)) {
      const end = text.indexOf(">", lt);
      if (end === -1) throw new Error("unterminated declaration");
      index = end + 1;
      continue;
    }
    if (text.startsWith("<?", lt)) {
      const end = text.indexOf("?>", lt + 2);
      if (end === -1) throw new Error("unterminated processing instruction");
      index = end + 2;
      continue;
    }

    const gt = findTagEnd(text, lt);
    if (gt === -1) throw new Error("unterminated tag");
    const raw = text.slice(lt + 1, gt);
    index = gt + 1;

    if (raw.startsWith("/")) {
      const name = raw.slice(1).trim();
      const current = stack.pop();
      // 宽容处理不匹配的闭合标签：feed 里常见大小写与命名空间差异，但不允许弹空栈。
      if (!current || current.name.toLowerCase() !== name.toLowerCase()) {
        const found = stack.map(node => node.name.toLowerCase()).lastIndexOf(name.toLowerCase());
        if (found <= 0) continue;
        while (stack.length > found) stack.pop();
      }
      continue;
    }

    const selfClosing = raw.endsWith("/");
    const body = selfClosing ? raw.slice(0, -1) : raw;
    const spaceIndex = body.search(/[\s]/);
    const name = (spaceIndex === -1 ? body : body.slice(0, spaceIndex)).trim();
    if (!name) continue;
    const attrs = spaceIndex === -1 ? {} : parseAttrs(body.slice(spaceIndex));
    const node = { name, attrs, children: [], text: "" };
    stack[stack.length - 1].children.push(node);
    if (!selfClosing) stack.push(node);
  }

  return root;
}

function findTagEnd(text, start) {
  // 属性值里可能出现 '>'，所以引号内部的 > 不算标签结束。
  let quote = null;
  for (let i = start + 1; i < text.length; i += 1) {
    const ch = text[i];
    if (quote) { if (ch === quote) quote = null; continue; }
    if (ch === '"' || ch === "'") { quote = ch; continue; }
    if (ch === ">") return i;
  }
  return -1;
}

function parseAttrs(source) {
  const attrs = {};
  const pattern = /([\w:.-]+)\s*=\s*("([^"]*)"|'([^']*)'|([^\s"'>]+))/g;
  for (const match of source.matchAll(pattern)) {
    attrs[match[1]] = decodeEntities(match[3] ?? match[4] ?? match[5] ?? "");
  }
  return attrs;
}

/* --------------------------------------------------------------- 查询辅助 */

/** 直接子节点中名为 name 的全部节点（名字比较忽略大小写）。 */
export function children(node, name) {
  const wanted = name.toLowerCase();
  return (node?.children || []).filter(child => child.name !== "#text" && child.name.toLowerCase() === wanted);
}

/** 直接子节点中第一个名为 name 的节点。 */
export function child(node, name) {
  return children(node, name)[0] || null;
}

/** 递归查找第一个名为 name 的节点。 */
export function find(node, name) {
  const wanted = name.toLowerCase();
  for (const item of node?.children || []) {
    if (item.name === "#text") continue;
    if (item.name.toLowerCase() === wanted) return item;
    const nested = find(item, name);
    if (nested) return nested;
  }
  return null;
}

/** 节点及其子孙的文本内容。 */
export function textOf(node) {
  if (!node) return "";
  if (node.name === "#text") return node.text || "";
  return (node.children || []).map(textOf).join("");
}

/** 去掉标签后的纯文本（有些 feed 把 HTML 塞进 CDATA 里）。 */
export function plainText(node) {
  const raw = textOf(node);
  if (!raw) return "";
  const stripped = raw.replace(/<[^>]+>/g, " ");
  return decodeEntities(stripped).replace(/\s+/g, " ").trim();
}
