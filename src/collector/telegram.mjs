/**
 * Telegram 公开频道来源。
 *
 * 走网页预览 `t.me/s/<channel>`（无需登录、无需 API key），把消息块解析成纯文本。
 * 本机 `t.me` 不可达会超时——那是网络问题，采集层如实报失败即可。
 */
import { getText } from "./http.mjs";
import { htmlToText, decodeEntities } from "./extract.mjs";

const BASES = ["https://t.me/s", "https://telegram.me/s", "https://telegram.dog/s"];

/**
 * 解析频道预览页里的消息。
 *
 * 页面结构是 `div.tgme_widget_message` 一块一条，正文在 `.tgme_widget_message_text`，
 * 时间在 `<time datetime>`。结构变了就返回空数组（由调用方判为该来源为空/失败）。
 */
export function parseTelegramPage(html) {
  // 消息块之间以 data-post 定位，比匹配嵌套 div 闭合更稳：
  // Telegram 的预览页层级会变，但 data-post 一直是每条消息的锚。
  const blocks = [...String(html).matchAll(/<div[^>]*data-post="([^"]+)"[^>]*>([\s\S]*?)(?=<div[^>]*data-post="|$)/gi)]
    .map(match => ({ post: match[1], body: match[2] }));
  const messages = [];
  for (const block of blocks) {
    const body = block.body;
    const textMatch = /<div[^>]*class="[^"]*tgme_widget_message_text[^"]*"[^>]*>([\s\S]*?)<\/div>/i.exec(body);
    if (!textMatch) continue;
    const text = htmlToText(textMatch[1]);
    if (!text) continue;
    const time = /<time[^>]*datetime="([^"]+)"/i.exec(body)?.[1] || null;
    const link = block.post;
    const parsedTime = time ? new Date(time) : null;
    messages.push({
      title: text.split("\n")[0].slice(0, 120) || "Telegram 消息",
      url: link ? `https://t.me/${link}` : "",
      content: text,
      publishedAt: parsedTime && !Number.isNaN(parsedTime.getTime()) ? parsedTime.toISOString() : null,
      metadata: { source: "telegram" },
    });
  }
  return messages.filter(message => message.url);
}

/** 抓一个公开频道。 */
export async function fetchTelegramChannel({ channel, fetchLimit = 20, headers = {}, requestImpl = getText, signal } = {}) {
  const name = String(channel || "").replace(/^[@/]/, "");
  if (!name) throw new Error("telegram channel is required");

  let lastError = null;
  for (const base of BASES) {
    try {
      const html = await requestImpl(`${base}/${encodeURIComponent(name)}`, { headers, ...(signal ? { signal } : {}) });
      const messages = parseTelegramPage(html);
      if (messages.length) return messages.slice(-fetchLimit).reverse();
      // 页面能打开但结构不符：换下一个镜像再试一次，仍空则如实返回空。
      lastError = new Error(`telegram page for ${name} contained no messages`);
    } catch (error) {
      // 取消要立刻停，不要换镜像再试一遍。
      if (signal?.aborted || error?.name === "AbortError") throw error;
      lastError = error;
    }
  }
  if (lastError) throw lastError;
  return [];
}

/** 频道名与消息文本的展示用摘要。 */
export function renderTelegramContent(message) {
  return `${message.content}\n\n来源：t.me 公开频道预览`.trim();
}

export { decodeEntities };
