let pi;
try { pi = await import("@mariozechner/pi-agent-core"); } catch { pi = null; }

export function agentAvailability() { return Boolean(pi?.Agent || (process.env.LLM_API_KEY && process.env.LLM_BASE_URL)); }

function providerConfig() {
  const base = (process.env.LLM_BASE_URL || "").replace(/\/$/, "");
  return { base, key: process.env.LLM_API_KEY || "", model: process.env.LLM_MODEL || "deepseek/deepseek-v4.1-flash" };
}
async function chat(messages, { signal } = {}) {
  const { base, key, model } = providerConfig();
  if (!base || !key) throw new Error("LLM provider is not configured");
  const anthropic = process.env.LLM_PROTOCOL === "anthropic";
  const headers = { "content-type": "application/json" };
  const body = anthropic ? { model, max_tokens: 4096, system: messages.find(m => m.role === "system")?.content, messages: messages.filter(m => m.role !== "system") } : { model, temperature: 0.2, messages };
  if (anthropic) { headers["x-api-key"] = key; headers["anthropic-version"] = "2023-06-01"; } else headers.authorization = `Bearer ${key}`;
  const response = await fetch(`${base}/${anthropic ? "messages" : "chat/completions"}`, { method: "POST", signal, headers, body: JSON.stringify(body) });
  if (!response.ok) throw new Error(`LLM ${response.status}`);
  const payload = await response.json();
  return anthropic ? payload.content?.map(x => x.text || "").join("") : payload.choices?.[0]?.message?.content || "";
}
function parseWriter(content, channel, items) {
  try { const parsed = JSON.parse(content); if (Array.isArray(parsed.sections)) return { title: parsed.title || channel.name, sections: parsed.sections, memorySummary: parsed.memorySummary || `已处理 ${items.length} 条素材` }; } catch { /* deterministic fallback below */ }
  return { title: channel.name, sections: [{ title: "重点", items: items.map(item => ({ title: item.title, summary: item.content.slice(0, 500), itemIds: [item.id] })) }], memorySummary: `已处理 ${items.length} 条素材` };
}
export async function runWriter({ channel, items, ask = false, signal } = {}) {
  if (!items.length) return { title: `${channel.name}（无素材）`, sections: [] };
  const content = await chat([{ role: "system", content: "你是日报 Writer。只输出 JSON：{title,sections:[{title,items:[{title,summary,itemIds}]}],memorySummary}。所有事实条目的 itemIds 必须来自输入。" }, { role: "user", content: JSON.stringify({ channel: { name: channel.name, prompt: channel.prompt, tone: channel.tone }, ask, items: items.map(item => ({ id: item.id, title: item.title, content: item.content, url: item.url })) }) }], { signal });
  return content ? parseWriter(content, channel, items) : parseWriter("", channel, items);
}
export async function runCollector({ connector, collect, signal }) { return collect(connector, { signal }); }
