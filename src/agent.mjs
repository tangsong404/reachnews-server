import { Type } from "typebox";
import { normalizeBody, bodyItemIds } from "./brief-body.mjs";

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
/**
 * 判断标题是否「没有信息量」。
 *
 * 模型很容易把频道名直接当标题，或用「日报」「速递」「每日」这类空词拼一个。
 * 这里只拦两种情况：标题等于频道名，或去掉空词与标点后几乎不剩东西。
 * 目的是回退到频道名而不是让读者看到「AI速递日报」这类标题——
 * 真正的质量仍由提示词约束，代码只做兜底判定。
 */
export function isGenericTitle(title, channelName = "") {
  const normalized = String(title || "").trim();
  if (!normalized) return true;

  const bare = (value) => value.replace(/[\s·\-—_:：|｜,，。.!！?？、/\\]/g, "");
  const titleBare = bare(normalized);
  const nameBare = bare(String(channelName || ""));

  // 标题就是频道名（含各种分隔符变体）
  if (nameBare && titleBare === nameBare) return true;
  // 标题是「频道名 + 空词」的组合
  const filler = ["日报", "周报", "速递", "每日", "播报", "简报", "晨报", "晚报", "汇总", "精选", "观察"];
  let stripped = titleBare;
  if (nameBare) stripped = stripped.split(nameBare).join("");
  for (const word of filler) stripped = stripped.split(word).join("");
  // 去掉频道名与空词后长度不足 3 个字符，说明没有实质内容
  return stripped.length < 3;
}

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
    "3. 读完素材后，先把同一件事的多条信息合并，判断哪些真正值得写；",
    "   然后调用 publish_brief 发布这一期日报。",
    "",
    "标题与描述的要求：",
    "- 这一期的标题要具体：点出本期最值得看的主题。不要用频道名当标题，也不要只堆「日报/速递/每日」。",
    "  判断标准是：只看标题，读者能说出这期大概讲了什么。",
    "- 这一期的描述（summary）用一到两句说清主线与最值得注意的点；不照抄正文首句，不写「本期包含 N 条」，不做营销夸张。",
    "- 标题与描述都只能基于本期真实素材，不能出现本期没有的主题。",
    "",
    "正文（body）的要求：",
    "- 写成一篇人能顺畅读下去的成稿：有开头、有展开、有收束，段落之间是叙述关系。",
    "- 你自己决定讲几个主题、怎么分段。不要按连接器分组，不要逐条罗列。",
    "- 同源信息合并叙述；同一条事实只讲一次，不要重复列举。",
    "- 可以舍弃不值得写的素材。宁可写深一点，也不要把所有条目都塞进来。",
    "- 在提到某项具体事实时，把它的原文链接作为 link 片段挂在该处，让读者能点开核对；",
    "  链接的 url 必须原样取自素材的 url，不要编造、不要拼接、不要缩短。",
    "- 长度与详略由这个频道的要求决定，不设固定字数：素材少就写短，",
    "  素材多也要保证读者能读完，不要为了凑而注水。",
    "",
    "groups 的要求：",
    "- body 是你写给人读的正文；groups 是给管理员核对用的原始记录，两件事都要做。",
    "- groups 必须覆盖本期全部素材（模型筛选只作用于 body，不作用于 groups），",
    "  按连接器分组，组标题用连接器名称，每条给一句摘要。",
    "- itemId 只能使用素材列表里给出的 id。",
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
            // 必须把 url 交给模型：正文里的行内链接只能照抄素材 url，模型看不到就无法写链接。
            content: [{ type: "text", text: JSON.stringify({ connectorId: params.connectorId, items: result.items.map(item => ({ id: item.id, title: item.title, url: item.url, summary: String(item.content || "").replace(/\s+/g, " ").slice(0, 300) })) }) }],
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
      description: [
        "发布这一期日报。三件事必须同时给出：",
        "1) title 与 summary——这一期自己的标题和描述，读者据此决定要不要读：",
        "   · title 要具体，点出本期最值得看的主题。禁止用频道名充当标题，也不要只堆「日报」「速递」「每日」这类空词；",
        "     判断标准：只看标题，读者能说出这期大概讲了什么。",
        "   · summary 是一到两句概述，说清本期主线与其中最值得注意的点。",
        "     不要照抄正文首句，不要写「本期包含 N 条信息」这类废话，不做营销式夸张。",
        "   · 二者都必须基于本期真实素材，不能出现本期没有的主题。",
        "2) body——给人读的精写成稿，你自己组织主题与段落，把同源信息合并叙述，在合适位置把原文链接挂成 link 片段；",
        "   可以舍弃不值得写的素材，不要逐条罗列，不要写成「连接器 → 条目 → 一句话摘要」的清单。",
        "3) groups——本期每条素材的一句话摘要，用于管理员核对与旧客户端；这里必须覆盖校对过的全部素材，不能只写正文用到的那些。",
        "link 片段的 url 必须原样取自给定素材的 url，不要编造或改写。",
      ].join("\n"),
      parameters: Type.Object({
        title: Type.String({ description: "本期标题：具体反映这一期讲了什么，不要用频道名，不要只堆「日报/速递/每日」" }),
        summary: Type.Optional(
          Type.String({ description: "本期描述：一到两句概述本期主线与最值得注意的点，不照抄正文首句，不做营销夸张" }),
        ),
        memorySummary: Type.String({ description: "本期记忆摘要（供后续 Ask 使用，不是展示给读者的描述）" }),
        body: Type.Optional(
          Type.Object({
            paragraphs: Type.Array(
              Type.Object({
                segments: Type.Array(
                  Type.Object({
                    type: Type.String({ description: "text 或 link" }),
                    text: Type.String({ description: "该片段的可见文字" }),
                    url: Type.Optional(Type.String({ description: "type=link 时为原文 URL，必须来自素材" })),
                  }),
                ),
              }),
            ),
          }),
        ),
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
        // 正文是可选的精写成稿：模型没给、给空了或者链接全都对不上时保持 null，
        // 由客户端按 sections 降级——绝不在这里拼一篇假正文。
        const body = normalizeBody(params.body, items);
        // 标题必须具体：只由频道名构成的标题视为不合格，回退并记录真实状态。
        const rawTitle = String(params.title || "").trim();
        const title = isGenericTitle(rawTitle, channel.name) ? channel.name : rawTitle || channel.name;
        const summary = String(params.summary || "").trim();
        const result = {
          title,
          summary: summary || null,
          sections,
          body,
          memorySummary: params.memorySummary || `已处理 ${items.length} 条素材`,
        };
        recorder.recordToolCall({
          stepId, traceId: mainTraceId, toolName: "publish_brief",
          args: { title: params.title, groups: (params.groups || []).length },
          resultText: `发布 ${sections.length} 组、${sections.reduce((sum, section) => sum + section.items.length, 0)} 条；正文 ${body ? `${body.paragraphs.length} 段、引用 ${bodyItemIds(body).length} 条` : "缺失（仅结构）"}${unknown.length ? `；忽略未知素材 ${unknown.length} 条` : ""}`,
          isError: false, startedAt, durationMs: Date.now() - startedMs,
        });
        recorder.finishStep(stepId, { status: "succeeded", detail: { sections: sections.length, bodyParagraphs: body?.paragraphs.length ?? 0 } });
        collected.brief = result;
        return {
          content: [{ type: "text", text: `已发布，共 ${sections.length} 组；正文 ${body ? `${body.paragraphs.length} 段` : "缺失"}` }],
          details: { sections: sections.length, bodyParagraphs: body?.paragraphs.length ?? 0 },
        };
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
    { role: "system", content: [
      "你是日报 Writer。只输出 JSON，形如：",
      '{"title":"…","summary":"…","body":{"paragraphs":[{"segments":[{"type":"text","text":"…"},{"type":"link","text":"…","url":"…"}]}]},"sections":[{"title":"连接器名","items":[{"title":"…","summary":"…","itemIds":["…"]}]}],"memorySummary":"…"}',
      "title 要具体反映本期内容，不要用频道名充当，不要只堆「日报/速递/每日」；summary 用一到两句概述本期主线。",
      "body 是给人读的成稿：自己组织主题与段落，合并同源信息，可以舍弃不值得写的素材；",
      "不要按连接器罗列，不要逐条摘要。提到具体事实时把素材的 url 原样挂成 link 片段，不要编造链接。",
      "sections 仍必须按来源连接器分组并覆盖全部素材，供管理员核对。",
    ].join("\n") },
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
