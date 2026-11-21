import { Type } from "typebox";

let piCore = null;
let piAi = null;
try { piCore = await import("@mariozechner/pi-agent-core"); } catch { piCore = null; }
try { piAi = await import("@mariozechner/pi-ai"); } catch { piAi = null; }

export function agentRuntimeAvailable() {
  return Boolean(piCore?.Agent && piAi?.streamSimple);
}

function providerConfig() {
  const base = (process.env.LLM_BASE_URL || "").replace(/\/$/, "");
  return {
    base,
    key: process.env.LLM_API_KEY || "",
    model: process.env.LLM_MODEL || "deepseek/deepseek-v4.1-flash",
    anthropic: process.env.LLM_PROTOCOL === "anthropic",
  };
}

function buildModel() {
  const { base, key, model, anthropic } = providerConfig();
  if (!base || !key) throw new Error("LLM provider is not configured");
  return {
    id: model,
    name: model,
    api: anthropic ? "anthropic-messages" : "openai-completions",
    provider: anthropic ? "anthropic" : "openai",
    // LLM_BASE_URL 已经带上 API 前缀（如 https://host/provider/v1），不再重复追加 /v1。
    baseUrl: base,
    reasoning: false,
    input: ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 128000,
    maxTokens: 4096,
  };
}

function streamFn(model, context, options) {
  const { key } = providerConfig();
  if (model.api === "anthropic-messages") {
    return piAi.streamAnthropic(model, context, { ...options, apiKey: key });
  }
  return piAi.streamSimple(model, context, { ...options, apiKey: key });
}

const truncate = (value, max = 4000) => {
  const text = typeof value === "string" ? value : JSON.stringify(value ?? "");
  return text.length > max ? `${text.slice(0, max)}…（已截断，原长 ${text.length}）` : text;
};

/**
 * 真实 agent 运行时。
 *
 * 主 agent 拥有工具循环，通过工具派发子 agent；每个子 agent 是独立的
 * Agent 实例，拥有自己的上下文与工具集。步骤与工具调用在事件回调里
 * 直接写入轨迹，因此轨迹与真实执行一一对应。
 */
export async function runChannelAgent({ db, runId, channel, connectors, recorder, signal }) {
  if (!agentRuntimeAvailable()) throw new Error("agent runtime is not available");
  const model = buildModel();
  // 本期真实采集到的素材：子 agent 抓取后即时追加，主 agent 发布时据此解析 itemIds。
  const collected = [];

  const mainTraceId = recorder.startTrace({ role: "channel", label: `频道 agent · ${channel.name}` });
  const tools = buildChannelTools({ db, runId, channel, connectors, items: collected, recorder, mainTraceId, collected, signal });

  const agent = new piCore.Agent({
    streamFn,
    initialState: {
      model,
      systemPrompt: buildSystemPrompt(channel),
      messages: [],
      tools,
    },
    sessionId: runId,
    toolExecution: "sequential",
  });

  attachTrace(agent, { recorder, traceId: mainTraceId, signal });

  try {
    await agent.prompt([{ role: "user", content: buildUserPrompt(channel, connectors) }]);
    recorder.finishTrace(mainTraceId, { status: "succeeded" });
    return { collected, brief: collected.brief || null };
  } catch (error) {
    recorder.finishTrace(mainTraceId, { status: "failed", error: error.message });
    throw error;
  }
}

/** 没有模型摘要时，用原文首句作为条目摘要，保证每条都有可读描述。 */
function plainSummary(item) {
  const text = String(item.content || "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
  return text.slice(0, 160) || item.title;
}

function buildSystemPrompt(channel) {
  return [
    "你是 Reach News 的频道 agent，负责把这一期日报做出来。",
    `频道：${channel.name}`,
    `方向提示词：${channel.prompt}`,
    channel.tone ? `口吻要求：${channel.tone}` : "",
    "",
    "工作方式：",
    "1. 先用 dispatch_collector 为每个启用的连接器各派一个采集子 agent；可以并行调用多个。",
    "2. 采集结果会自动汇总到素材列表，你不需要自己抓取网页。",
    "3. 调用 publish_brief 发布这一期日报：按连接器分组，组标题必须是连接器名称，",
    "   组内列出该连接器本期采集到的全部条目（不要筛选、不要丢弃），每条给一句摘要。",
    "4. itemIds 只能使用素材列表里给出的 id。",
  ].filter(Boolean).join("\n");
}

function buildUserPrompt(channel, connectors) {
  return [
    `频道「${channel.name}」本期需要生成日报。`,
    "",
    "启用的连接器：",
    ...connectors.map(connector => `- ${connector.name}（kind: ${connector.kind}，id: ${connector.id}）`),
    "",
    "先为每个连接器各派一次 dispatch_collector，拿回素材清单后再调用 publish_brief。",
  ].join("\n");
}

function buildChannelTools({ db, runId, channel, connectors, items, recorder, mainTraceId, collected, signal }) {
  // 同一次运行里每个连接器只真正抓取一次，避免模型重复派发导致重复条目。
  const collectors = new Map();

  return [
    {
      name: "dispatch_collector",
      label: "派发采集子 agent",
      description: "为一个已启用的连接器派发采集子 agent。返回该连接器采集到的条目。",
      parameters: Type.Object({
        connectorId: Type.String({ description: "连接器的 id" }),
        instructions: Type.String({ description: "给采集子 agent 的额外说明，可为空" }),
      }),
      execute: async (toolCallId, params) => {
        const connector = connectors.find(item => item.id === params.connectorId);
        if (!connector) throw new Error(`未启用的连接器：${params.connectorId}`);
        if (collectors.has(params.connectorId)) {
          const existing = collectors.get(params.connectorId);
          return {
            content: [{ type: "text", text: `该连接器本期已采集过，共 ${existing.length} 条，沿用这批结果。` }],
            details: { itemCount: existing.length, reused: true },
          };
        }
        const childTraceId = recorder.startTrace({
          role: "collector",
          label: `采集子 agent · ${connector.name}`,
          parentTraceId: mainTraceId,
        });
        const stepId = recorder.startStep({ traceId: mainTraceId, kind: "tool", title: `派发采集：${connector.name}` });
        const startedAt = new Date().toISOString();
        const startedMs = Date.now();
        try {
          const result = await runCollectorAgent({
            db, runId, connector, channel, recorder, childTraceId, signal,
            instructions: params.instructions || "",
            itemsBefore: items.length,
          });
          const durationMs = Date.now() - startedMs;
          recorder.recordToolCall({
            stepId, traceId: mainTraceId, toolName: "dispatch_collector",
            args: { connectorId: params.connectorId, instructions: params.instructions },
            resultText: `采集到 ${result.items.length} 条：${result.items.map(item => item.title).slice(0, 10).join("；")}`,
            isError: false, startedAt, durationMs,
          });
          recorder.finishStep(stepId, { status: "succeeded", detail: { childTraceId, itemCount: result.items.length } });
          recorder.finishTrace(childTraceId, { status: "succeeded" });
          collected.push(...result.items);
          collectors.set(params.connectorId, result.items);
          return {
            content: [{ type: "text", text: JSON.stringify({ connectorId: params.connectorId, items: result.items.map(item => ({ id: item.id, title: item.title })) }) }],
            details: { itemCount: result.items.length, childTraceId },
          };
        } catch (error) {
          recorder.recordToolCall({
            stepId, traceId: mainTraceId, toolName: "dispatch_collector",
            args: { connectorId: params.connectorId }, resultText: error.message,
            isError: true, startedAt, durationMs: Date.now() - startedMs,
          });
          recorder.finishStep(stepId, { status: "failed", detail: { childTraceId, error: error.message } });
          recorder.finishTrace(childTraceId, { status: "failed", error: error.message });
          return { content: [{ type: "text", text: `采集失败：${error.message}` }], details: { error: error.message } };
        }
      },
    },
    {
      name: "publish_brief",
      label: "发布日报",
      description: "按连接器分组发布这一期日报。groups 的每一项是一个连接器分组，标题必须是连接器名称。",
      parameters: Type.Object({
        title: Type.String({ description: "日报标题" }),
        memorySummary: Type.String({ description: "本期记忆摘要" }),
        groups: Type.Array(
          Type.Object({
            connectorId: Type.String({ description: "该组对应的连接器 id" }),
            heading: Type.String({ description: "分组标题，使用连接器名称" }),
            entries: Type.Array(
              Type.Object({
                itemId: Type.String({ description: "素材 id" }),
                summary: Type.String({ description: "该条的一句话摘要" }),
              }),
            ),
          }),
        ),
      }),
      execute: async (toolCallId, params) => {
        const stepId = recorder.startStep({ traceId: mainTraceId, kind: "tool", title: "发布日报" });
        const startedAt = new Date().toISOString();
        const startedMs = Date.now();
        // 已确认规则：每个连接器组列出本期采集到的全部条目，模型只负责写摘要。
        // 因此这里以真实采集结果为准，模型漏掉的条目会被补齐，模型编造的 id 会被丢弃。
        const known = new Map(items.map(item => [item.id, item]));
        const summaries = new Map();
        const unknown = [];
        for (const group of params.groups || []) {
          for (const entry of group.entries || []) {
            if (!known.has(entry.itemId)) { unknown.push(entry.itemId); continue; }
            if (entry.summary) summaries.set(entry.itemId, entry.summary);
          }
        }

        const byConnector = new Map();
        for (const item of items) {
          if (!byConnector.has(item.connector_id)) byConnector.set(item.connector_id, []);
          byConnector.get(item.connector_id).push(item);
        }
        const sections = [];
        for (const [connectorId, groupItems] of byConnector) {
          const connector = connectors.find(item => item.id === connectorId);
          sections.push({
            title: connector?.name || connectorId,
            connectorId,
            items: groupItems.map(item => ({
              title: item.title,
              summary: summaries.get(item.id) || plainSummary(item),
              itemIds: [item.id],
            })),
          });
        }
        const result = {
          title: params.title || channel.name,
          sections,
          memorySummary: params.memorySummary || `已处理 ${items.length} 条素材`,
        };
        recorder.recordToolCall({
          stepId, traceId: mainTraceId, toolName: "publish_brief",
          args: { title: params.title, groups: (params.groups || []).length },
          resultText: `发布 ${sections.length} 组、${sections.reduce((sum, section) => sum + section.items.length, 0)} 条${unknown.length ? `；忽略未知素材 ${unknown.length} 条` : ""}`,
          isError: false, startedAt, durationMs: Date.now() - startedMs,
        });
        recorder.finishStep(stepId, { status: "succeeded", detail: { sections: sections.length } });
        collected.brief = result;
        return { content: [{ type: "text", text: `已发布，共 ${sections.length} 组` }], details: { sections: sections.length } };
      },
    },
    {
      name: "save_run_memory",
      label: "记录运行记忆",
      description: "把本期编排判断写入运行记忆，供后续 Ask 使用。",
      parameters: Type.Object({ summary: Type.String({ description: "运行记忆摘要" }) }),
      execute: async (toolCallId, params) => {
        const stepId = recorder.startStep({ traceId: mainTraceId, kind: "tool", title: "记录运行记忆" });
        const startedAt = new Date().toISOString();
        recorder.recordToolCall({
          stepId, traceId: mainTraceId, toolName: "save_run_memory",
          args: { summary: params.summary }, resultText: "已记录",
          isError: false, startedAt, durationMs: 0,
        });
        recorder.finishStep(stepId, { status: "succeeded" });
        collected.memorySummary = params.summary;
        return { content: [{ type: "text", text: "已记录运行记忆" }], details: {} };
      },
    },
  ];
}

/** 采集子 agent：拥有独立上下文与抓取工具，自己决定采到多少。 */
async function runCollectorAgent({ db, runId, connector, channel, recorder, childTraceId, signal, instructions }) {
  const model = buildModel();
  const saved = [];
  const tools = [
    {
      name: "fetch_source",
      label: "抓取连接器内容",
      description: "抓取该连接器对应的内容并保存为素材。每个采集子 agent 只真正抓取一次；再次调用会直接返回已抓取的结果。",
      parameters: Type.Object({ note: Type.String({ description: "本次抓取的说明，可为空" }) }),
      execute: async (toolCallId, params) => {
        // 同一采集子 agent 只抓一次：重复抓取会产生重复条目，污染日报。
        if (saved.length) {
          return {
            content: [{ type: "text", text: `该连接器本次已抓取 ${saved.length} 条，沿用这批结果：${JSON.stringify(saved.map(row => ({ id: row.id, title: row.title })))}` }],
            details: { count: saved.length, reused: true },
          };
        }
        const stepId = recorder.startStep({ traceId: childTraceId, kind: "tool", title: "抓取并保存素材" });
        const startedAt = new Date().toISOString();
        const startedMs = Date.now();
        try {
          const { collect } = await import("./connectors.mjs");
          const ids = await collect(db, runId, connector, { signal });
          const rows = ids.map(id => db.prepare("SELECT * FROM items WHERE id=?").get(id)).filter(Boolean);
          saved.push(...rows);
          recorder.recordToolCall({
            stepId, traceId: childTraceId, toolName: "fetch_source",
            args: { connectorId: connector.id, note: params.note },
            resultText: `保存 ${rows.length} 条：${rows.map(row => row.title).slice(0, 10).join("；")}`,
            isError: false, startedAt, durationMs: Date.now() - startedMs,
          });
          recorder.finishStep(stepId, { status: "succeeded", detail: { count: rows.length } });
          return {
            content: [{ type: "text", text: JSON.stringify(rows.map(row => ({ id: row.id, title: row.title }))) }],
            details: { count: rows.length },
          };
        } catch (error) {
          recorder.recordToolCall({
            stepId, traceId: childTraceId, toolName: "fetch_source",
            args: { connectorId: connector.id }, resultText: error.message,
            isError: true, startedAt, durationMs: Date.now() - startedMs,
          });
          recorder.finishStep(stepId, { status: "failed", detail: { error: error.message } });
          throw error;
        }
      },
    },
  ];

  const agent = new piCore.Agent({
    streamFn,
    initialState: {
      model,
      systemPrompt: [
        "你是采集子 agent，只负责用 fetch_source 抓取分配给你的这个连接器，并把结果如实回报。",
        `连接器：${connector.name}（kind: ${connector.kind}）`,
        `用法说明：${connector.kind === "github" ? "抓取仓库 releases" : "抓取 RSS/Atom 条目"}`,
        "不要编造条目。抓取到多少就回报多少。",
      ].join("\n"),
      messages: [],
      tools,
    },
    sessionId: `${runId}:collector:${connector.id}`,
  });

  attachTrace(agent, { recorder, traceId: childTraceId, signal });

  await agent.prompt([{ role: "user", content: `抓取频道「${channel.name}」所需的 ${connector.name} 内容。${instructions ? `补充说明：${instructions}` : ""}` }]);

  // 模型没有主动调用抓取工具时，用同一工具补一次真实抓取，避免空手而归。
  if (!saved.length) {
    const fetchTool = tools[0];
    const content = await fetchTool.execute("fallback", { note: "模型未调用抓取工具，由运行时补抓" });
    if (!saved.length) throw new Error(`连接器 ${connector.name} 没有返回任何条目`);
  }
  return { items: saved };
}

/** 把 agent 的真实事件写成轨迹：步骤与工具调用一一对应，不做推测。 */
function attachTrace(agent, { recorder, traceId }) {
  const openSteps = new Map();
  agent.subscribe(async event => {
    if (event.type === "turn_start") {
      const stepId = recorder.startStep({ traceId, kind: "turn", title: "模型推理" });
      openSteps.set("turn", stepId);
    } else if (event.type === "turn_end") {
      const stepId = openSteps.get("turn");
      if (stepId) {
        const message = event.message;
        const text = typeof message?.content === "string"
          ? message.content
          : Array.isArray(message?.content)
            ? message.content.filter(part => part.type === "text").map(part => part.text).join("")
            : "";
        recorder.finishStep(stepId, { status: "succeeded", detail: { output: truncate(text, 1200) } });
        openSteps.delete("turn");
      }
    } else if (event.type === "tool_execution_start") {
      openSteps.set(event.toolCallId, Date.now());
    } else if (event.type === "tool_execution_end") {
      openSteps.delete(event.toolCallId);
    }
  });
}

export async function runWriterFallback({ channel, items, signal }) {
  const content = await chatOnce([
    { role: "system", content: "你是日报 Writer。只输出 JSON：{title,sections:[{title,items:[{title,summary,itemIds}]}],memorySummary}。sections 必须按来源连接器分组，标题用连接器名称。" },
    { role: "user", content: JSON.stringify({ channel: { name: channel.name, prompt: channel.prompt, tone: channel.tone }, items: items.map(item => ({ id: item.id, title: item.title, content: item.content, url: item.url, connectorId: item.connector_id })) }) },
  ], { signal });
  return content;
}

async function chatOnce(messages, { signal } = {}) {
  const { base, key, model, anthropic } = providerConfig();
  if (!base || !key) throw new Error("LLM provider is not configured");
  const headers = { "content-type": "application/json" };
  const body = anthropic
    ? { model, max_tokens: 4096, system: messages.find(message => message.role === "system")?.content, messages: messages.filter(message => message.role !== "system") }
    : { model, temperature: 0.2, messages };
  if (anthropic) { headers["x-api-key"] = key; headers["anthropic-version"] = "2023-06-01"; } else headers.authorization = `Bearer ${key}`;
  const response = await fetch(`${base}/${anthropic ? "messages" : "chat/completions"}`, { method: "POST", signal, headers, body: JSON.stringify(body) });
  if (!response.ok) throw new Error(`LLM ${response.status}`);
  const payload = await response.json();
  return anthropic ? payload.content?.map(part => part.text || "").join("") : payload.choices?.[0]?.message?.content || "";
}
