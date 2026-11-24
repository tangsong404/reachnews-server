import { Type } from "typebox";
import { normalizeBody, bodyItemIds } from "./brief-body.mjs";
import { getAgentPrompt, renderPromptTemplate } from "./agent-config.mjs";
import { renderSkillIndex, skillIndexFor, skillContent } from "./skills.mjs";
import { runSkillCommand } from "./skill-exec.mjs";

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
    // 输出上限交给模型自己决定（不设硬顶），避免长正文/长 JSON 被截断成不可解析的部分输出。
    // 若 provider 强制要求 max_tokens，由它自己兜底；这里不主动设限。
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
      systemPrompt: buildSystemPrompt(channel, skillIndexFor(db, "channel"), db),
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
 * 用真实素材构建 sections：按连接器分组，覆盖本期**全部**条目。
 *
 * 模型给的分组只用来取摘要；分组结构以真实素材为准——
 * 模型漏掉的条目会被补齐，编造的 itemId 会被丢弃。
 */
function buildSectionsFromItems({ items, connectors, parsed }) {
  const known = new Set(items.map(item => item.id));
  const summaries = new Map();
  for (const group of parsed?.sections || []) {
    for (const entry of group.items || []) {
      for (const itemId of entry.itemIds || []) {
        if (!known.has(itemId)) continue;
        if (entry.summary) summaries.set(itemId, entry.summary);
      }
    }
  }
  const byConnector = new Map();
  for (const item of items) {
    if (!byConnector.has(item.connector_id)) byConnector.set(item.connector_id, []);
    byConnector.get(item.connector_id).push(item);
  }
  const sections = [];
  for (const [connectorId, groupItems] of byConnector) {
    const connector = connectors.find(row => row.id === connectorId);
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
  return sections;
}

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

/**
 * 主 agent 的系统提示词。
 *
 * 由三部分组成：管理员可配的提示词（默认值与可覆盖）、技能清单（只有 name+description）、
 * 以及运行时的上下文（频道方向与口吻）。提示词里的占位符在这里被替换。
 */
function buildSystemPrompt(channel, skills, db) {
  const { prompt } = getAgentPrompt(db, "channel");
  const base = renderPromptTemplate(prompt, {
    channel: channel.name,
    prompt: channel.prompt,
    tone: channel.tone ? `口吻要求：${channel.tone}` : "",
  });
  const skillText = renderSkillIndex(skills || []);
  return [base, skillText ? `\n${skillText}` : ""].filter(Boolean).join("\n");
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

/**
 * read_skill 工具：按名字取出某个技能的正文与附属文件。
 *
 * 主 agent 与写作 agent 共用同一份实现——之前只有主 agent 有这个工具，
 * 写作 agent 的技能清单因此无法取正文，技能等于失效。
 */
function makeReadSkillTool({ db, recorder, traceId }) {
  return {
    name: "read_skill",
    label: "读取技能正文",
    description: "取出某个技能的正文与附件清单。给了 file 参数则只返回该附件的内容。技能清单里只有名称与说明，决定使用时要先取正文。",
    parameters: Type.Object({
      name: Type.String({ description: "技能名称（清单里的 name）" }),
      file: Type.Optional(Type.String({ description: "只取某个附属文件的内容，例如 references/criteria.md" })),
    }),
    execute: async (toolCallId, params) => {
      const stepId = recorder.startStep({ traceId, kind: "tool", title: `读取技能：${params.name}${params.file ? `/${params.file}` : ""}` });
      const startedAt = new Date().toISOString();
      const startedMs = Date.now();
      const skill = skillContent(db, params.name);
      if (!skill) {
        recorder.recordToolCall({
          stepId, traceId, toolName: "read_skill", args: { name: params.name },
          resultText: "技能不存在或已停用", isError: true, startedAt, durationMs: Date.now() - startedMs,
        });
        recorder.finishStep(stepId, { status: "failed", detail: { name: params.name } });
        return { content: [{ type: "text", text: `没有可用技能：${params.name}` }], details: { found: false } };
      }
      // 附件默认只列清单，不灌全文：
      // 有个技能带了 20 个附件、合计 20 万字（约 28 万 token），一次性返回直接撑爆上下文，
      // 后面真正的写作就没有空间了。需要哪个附件再调 read_skill 并传 file 参数。
      const fileList = skill.files.length
        ? `\n\n附属文件（需要时再调 read_skill 并传 file 参数取内容）：\n${skill.files.map(file => `- ${file.path}（${file.content.length} 字）`).join("\n")}`
        : "";
      recorder.recordToolCall({
        stepId, traceId, toolName: "read_skill", args: { name: params.name },
        resultText: `已返回正文 ${skill.body.length} 字${skill.files.length ? `，附属文件 ${skill.files.length} 个` : ""}`,
        isError: false, startedAt, durationMs: Date.now() - startedMs,
      });
      recorder.finishStep(stepId, { status: "succeeded", detail: { name: params.name } });

      // 指定了文件就只返回该文件，避免把整个附件包塞进上下文
      if (params.file) {
        const wanted = skill.files.find(file => file.path === params.file);
        if (!wanted) {
          return {
            content: [{ type: "text", text: `技能 ${params.name} 没有附件 ${params.file}。可用附件：\n${skill.files.map(f => `- ${f.path}`).join("\n")}` }],
            details: { found: false },
          };
        }
        return { content: [{ type: "text", text: wanted.content }], details: { found: true, file: wanted.path } };
      }

      return {
        content: [{ type: "text", text: `${skill.body}${fileList}` }],
        details: { found: true, files: skill.files.length },
      };
    },
  };
}

/**
 * run_skill_script 工具：在技能自己的目录里执行一条只读命令。
 *
 * 技能可以带 `scripts/`（比如检测脚本）。没有这个工具，技能里写的
 * 「先跑 detect.py」这类步骤就是死条款——模型只能干看着。
 *
 * 限制在 skill-exec 里：白名单命令、拒绝写入/删除/联网/提权、固定工作目录、超时。
 */
function makeRunSkillScriptTool({ recorder, traceId }) {
  return {
    name: "run_skill_script",
    label: "执行技能脚本",
    description: [
      "在某个技能的目录里执行一条只读命令，用于跑该技能自带的脚本（如 python3 scripts/detect.py）。",
      "只支持只读类命令；不允许写入、删除、联网、提权或安装依赖。工作目录固定为技能目录，超时 60 秒。",
    ].join(""),
    parameters: Type.Object({
      skill: Type.String({ description: "技能名称（清单里的 name）" }),
      command: Type.String({ description: "要执行的命令，例如 python3" }),
      args: Type.Optional(Type.Array(Type.String(), { description: '命令参数，例如 ["scripts/detect.py", "."]' })),
    }),
    execute: async (toolCallId, params) => {
      const stepId = recorder.startStep({ traceId, kind: "tool", title: `执行脚本：${params.command} ${(params.args || []).join(" ")}`.slice(0, 80) });
      const startedAt = new Date().toISOString();
      const startedMs = Date.now();
      const result = await runSkillCommand(params.skill, params.command, params.args || []);
      const resultText = result.ok
        ? (result.stdout || "(无输出)").slice(0, 4000)
        : (result.error || result.stderr || `退出码 ${result.code}`).slice(0, 2000);
      recorder.recordToolCall({
        stepId, traceId, toolName: "run_skill_script",
        args: { skill: params.skill, command: params.command, args: params.args || [] },
        resultText, isError: !result.ok, startedAt, durationMs: Date.now() - startedMs,
      });
      recorder.finishStep(stepId, { status: result.ok ? "succeeded" : "failed", detail: { code: result.code } });
      return {
        content: [{ type: "text", text: result.ok ? result.stdout || "(无输出)" : `执行失败：${result.error || result.stderr}` }],
        details: { ok: result.ok, code: result.code, truncated: result.truncated },
      };
    },
  };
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
        // 写作由独立的写作 agent 完成（dispatch_writer 已把结果放进 writerBrief）。
        // 主 agent 只负责发布：标题与正文优先取写作结果，自己不再写正文。
        const fromWriter = collected.writerBrief || null;
        const sections = buildSectionsFromItems({
          items, connectors,
          parsed: fromWriter?.sections
            ? { sections: fromWriter.sections }
            : { sections: (params.groups || []).map(group => ({ items: group.entries || [] })) },
        });

        // 正文优先用写作 agent 的产出；主 agent 若直接给了 body 也接受（兼容不派写作的情况）。
        const body = fromWriter?.body || normalizeBody(params.body, items);

        // 标题：写作 agent 的标题优先，其次主 agent 的；只由频道名构成的标题视为不合格。
        const candidateTitle = String(fromWriter?.title || params.title || "").trim();
        const title = isGenericTitle(candidateTitle, channel.name) ? channel.name : candidateTitle || channel.name;
        const summary = String(fromWriter?.summary || params.summary || "").trim();
        const result = {
          title,
          summary: summary || null,
          sections,
          body,
          memorySummary: fromWriter?.memorySummary || params.memorySummary || `已处理 ${items.length} 条素材`,
        };
        recorder.recordToolCall({
          stepId, traceId: mainTraceId, toolName: "publish_brief",
          args: { title: params.title, groups: (params.groups || []).length },
          resultText: `发布 ${sections.length} 组、${sections.reduce((sum, section) => sum + section.items.length, 0)} 条；正文 ${body ? `${body.paragraphs.length} 段、引用 ${bodyItemIds(body).length} 条` : "缺失（仅结构）"}${fromWriter ? "；来源：写作 agent" : "；来源：主 agent 兜底（写作 agent 未产出）"}`,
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
    makeReadSkillTool({ db, recorder, traceId: mainTraceId }),
    makeRunSkillScriptTool({ recorder, traceId: mainTraceId }),
    {
      name: "dispatch_writer",
      label: "派发写作 agent",
      description: "把本期素材与你的编排要求交给写作 agent，由它产出标题、描述与正文。返回标题、描述与正文段数。",
      parameters: Type.Object({
        instructions: Type.String({ description: "给写作 agent 的编排要求：这期想突出什么、怎么组织、哪些不值得写" }),
      }),
      execute: async (toolCallId, params) => {
        const stepId = recorder.startStep({ traceId: mainTraceId, kind: "tool", title: "派发写作" });
        const startedAt = new Date().toISOString();
        const startedMs = Date.now();
        try {
          const outcome = await runWriterAgent({
            db, runId, channel, items, recorder, parentTraceId: mainTraceId,
            instructions: params.instructions, signal,
          });
          collected.writerBrief = outcome;
          recorder.recordToolCall({
            stepId, traceId: mainTraceId, toolName: "dispatch_writer",
            args: { instructionsLength: String(params.instructions || "").length },
            resultText: `写作完成：标题「${outcome.title}」，正文 ${outcome.body?.paragraphs?.length ?? 0} 段`,
            isError: false, startedAt, durationMs: Date.now() - startedMs,
          });
          recorder.finishStep(stepId, { status: "succeeded", detail: { title: outcome.title } });
          return {
            content: [{ type: "text", text: JSON.stringify({ title: outcome.title, summary: outcome.summary, paragraphs: outcome.body?.paragraphs?.length ?? 0 }) }],
            details: { title: outcome.title },
          };
        } catch (error) {
          collected.writerFailures = (collected.writerFailures || 0) + 1;
          recorder.recordToolCall({
            stepId, traceId: mainTraceId, toolName: "dispatch_writer", args: {},
            resultText: error.message, isError: true, startedAt, durationMs: Date.now() - startedMs,
          });
          recorder.finishStep(stepId, { status: "failed", detail: { error: error.message, failures: collected.writerFailures } });
          // 连续失败两次后明确劝退，避免主 agent 反复重试烧时间——
          // 它仍可自己写，但轨迹里能看出这是兜底而不是正常路径。
          const hint = collected.writerFailures >= 2
            ? "。不要再派发写作 agent；请自己完成正文与标题描述后调用 publish_brief 发布"
            : "。可以调整要求后重试一次";
          return { content: [{ type: "text", text: `写作失败：${error.message}${hint}` }], details: { error: error.message, failures: collected.writerFailures } };
        }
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
          const { collectDetailed } = await import("./connectors.mjs");
          const outcome = await collectDetailed(db, runId, connector, { signal });
          const ids = outcome.ids || [];
          const rows = ids.map(id => db.prepare("SELECT * FROM items WHERE id=?").get(id)).filter(Boolean);
          saved.push(...rows);
          const failures = Object.values(outcome.failures || {});
          // 「失败但有条目」与「完全失败」要分开表达：前者素材可用，后者必须让 agent 知道没取到。
          const failureText = failures.length ? `\n抓取告警（${outcome.status}）：${failures.join("；")}` : "";
          recorder.recordToolCall({
            stepId, traceId: childTraceId, toolName: "fetch_source",
            args: { connectorId: connector.id, note: params.note },
            resultText: `保存 ${rows.length} 条：${rows.map(row => row.title).slice(0, 10).join("；")}${failureText}`,
            isError: false, startedAt, durationMs: Date.now() - startedMs,
          });
          recorder.finishStep(stepId, {
            status: "succeeded",
            detail: { count: rows.length, status: outcome.status, failures: outcome.failures || {} },
          });
          // 来源失败不再抛给模型：把原因作为工具结果交回去，agent 据此如实回报。
          return {
            content: [{
              type: "text",
              text: JSON.stringify({
                status: outcome.status,
                count: rows.length,
                items: rows.map(row => ({ id: row.id, title: row.title })),
                failures: outcome.failures || {},
              }),
            }],
            details: { count: rows.length, status: outcome.status },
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
      systemPrompt: (() => {
        const { prompt } = getAgentPrompt(db, "collector");
        const base = renderPromptTemplate(prompt, {
          connector: `${connector.name}（kind: ${connector.kind}）`,
          channel: channel.name,
        });
        const skills = renderSkillIndex(skillIndexFor(db, "collector"));
        return [base, skills ? `\n${skills}` : ""].filter(Boolean).join("\n");
      })(),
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
function attachTrace(agent, { recorder, traceId, collectText = false }) {
  const openSteps = new Map();
  // 有的运行时 prompt() 不返回文本，最终回复要从 turn_end 事件里取。
  let lastText = "";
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
        // 轨迹里只存截断版给人看；但需要完整文本的调用方（写作 agent）拿到的是全文——
        // 曾经把截断后的文本返回给解析器，导致长 JSON 永远解析失败。
        recorder.finishStep(stepId, { status: "succeeded", detail: { output: truncate(text, 1200) } });
        if (collectText && text) lastText = text;
        openSteps.delete("turn");
      }
    } else if (event.type === "tool_execution_start") {
      openSteps.set(event.toolCallId, Date.now());
    } else if (event.type === "tool_execution_end") {
      openSteps.delete(event.toolCallId);
    }
  });
  return () => lastText;
}

/**
 * 写作 agent（独立子 agent）。
 *
 * 它是真正干活的那一个：拿到主 agent 交给它的素材与编排要求，产出标题、描述、正文与全量条目。
 * 有自己的 trace、自己的提示词（管理员可配）与自己的技能集合。
 */
async function runWriterAgent({ db, runId, channel, items, recorder, parentTraceId, instructions, signal }) {
  if (!agentRuntimeAvailable()) throw new Error("agent runtime is not available");
  const model = buildModel();
  const traceId = recorder.startTrace({ role: "writer", label: `写作 agent · ${channel.name}`, parentTraceId });

  const { prompt } = getAgentPrompt(db, "writer");
  const base = renderPromptTemplate(prompt, {
    channel: channel.name,
    prompt: channel.prompt,
    tone: channel.tone ? `口吻要求：${channel.tone}` : "",
  });
  const skills = skillIndexFor(db, "writer");
  const skillText = renderSkillIndex(skills);

  const payload = {
    channel: { name: channel.name, prompt: channel.prompt, tone: channel.tone },
    instructions: instructions || "",
    items: items.map(item => ({
      id: item.id, title: item.title, url: item.url,
      connectorId: item.connector_id,
      content: String(item.content || "").replace(/\s+/g, " ").slice(0, 1200),
    })),
  };

  // 写作 agent 也要能取技能正文，否则技能清单只是摆设。
  const writerTools = [makeReadSkillTool({ db, recorder, traceId }), makeRunSkillScriptTool({ recorder, traceId })];
  const agent = new piCore.Agent({
    streamFn,
    initialState: {
      model,
      systemPrompt: [base, skillText ? `\n${skillText}` : ""].filter(Boolean).join("\n"),
      messages: [],
      tools: writerTools,
    },
    sessionId: `${runId}:writer:${traceId}`,
  });

  const readLastText = attachTrace(agent, { recorder, traceId, signal, collectText: true });

  try {
    await agent.prompt([
      {
      role: "user",
      content: [
        "为下面这一期写日报，只输出 JSON（不要代码块、不要解释），形如：",
        WRITER_JSON_SHAPE,
        "只需要 title、summary、body 三个字段；全量条目由发布方按真实素材整理，你不要重复输出条目清单。",
        "body 里的 link 必须原样使用给定素材的 url。",
        "",
        JSON.stringify(payload),
      ].join("\n"),
    },
    ]);

    // 解析 + 结构校验，不合格就带着具体问题重试一次。
    // 只重试一次：连续两次说明是提示词层面的问题，继续试只是烧时间。
    let parsed = null;
    let failure = "";
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const text = readLastText();
      const candidate = parseWriterJson(text);
      if (!candidate) {
        const head = text.slice(0, 80).replace(/\s+/g, " ");
        const tail = text.slice(-80).replace(/\s+/g, " ");
        failure = `没有返回可解析的 JSON（${text.length} 字符；头「${head}」尾「${tail}」）`;
      } else {
        // 标题段必须只含标题。模型常把标题和正文塞进同一段，
        // 靠渲染器猜边界会把正文前几句当标题——只能让它重写。
        const defects = findBodyStructureDefects(candidate.body);
        if (!defects.length) { parsed = candidate; break; }
        failure = defects.slice(0, 3).join("；");
      }
      if (attempt === 0) {
        recorder.startStep({ traceId, kind: "turn", title: "按结构反馈重写" });
        await agent.prompt([
          { role: "user", content: `上一次输出不合格：${failure}。\n请重写，并严格遵守：每个小标题必须**单独占一个段落对象**，形如 {"segments":[{"type":"text","text":"## 一句话结论"}]}，正文另起一个段落对象。只输出 JSON。` },
        ]);
      }
    }
    if (!parsed) throw new Error(`写作 agent 两次输出都不合格：${failure}`);

    const body = normalizeBody(parsed.body, items);
    const rawTitle = String(parsed.title || "").trim();
    const title = isGenericTitle(rawTitle, channel.name) ? channel.name : rawTitle || channel.name;
    const summary = String(parsed.summary || "").trim();

    // 全量条目以真实素材为准：模型漏掉的补齐，编造的丢弃。
    // 全量条目始终按真实素材构建；写作 agent 只提供正文与标题描述。
    const connectorRows = db.prepare("SELECT id,name FROM connectors").all();
    const sections = buildSectionsFromItems({ items, connectors: connectorRows, parsed: null });
    recorder.finishTrace(traceId, { status: "succeeded" });
    return { title, summary: summary || null, sections, body, memorySummary: String(parsed.memorySummary || "").trim() || null };
  } catch (error) {
    recorder.finishTrace(traceId, { status: "failed", error: error.message });
    throw error;
  }
}

/** 写作 agent 期望的 JSON 形状，集中一处便于提示词与解析保持一致。 */
const WRITER_JSON_SHAPE = '{"title":"本期标题","summary":"一到两句本期描述","body":{"paragraphs":[{"segments":[{"type":"text","text":"正文…"},{"type":"link","text":"原文","url":"素材里的 url"}]}]}}';

/**
 * 检查正文结构缺陷。返回问题描述数组，空数组表示合格。
 *
 * 只查一类问题——**标题段里混入了正文**：小标题可能短（一句结论），
 * 一旦超过这个长度或包含句号，就说明模型把小标题和正文写在了同一段。
 */
export function findBodyStructureDefects(body) {
  const problems = [];
  const paragraphs = body?.paragraphs || [];
  if (!Array.isArray(paragraphs) || !paragraphs.length) return ["正文为空"];

  let headingCount = 0;
  for (const [index, paragraph] of paragraphs.entries()) {
    const text = (paragraph.segments || []).map(segment => segment.text || "").join("");
    if (!/^\s*#{1,6}\s/.test(text)) continue;
    headingCount += 1;

    const headingText = text.replace(/^\s*#{1,6}\s+/, "").trim();
    // 小标题是一句结论：超过 60 字、或含句末标点后还有内容，都算混入了正文
    const sentenceBreaks = (headingText.match(/[。！？!?]/g) || []).length;
    if (headingText.length > 60) {
      problems.push(`第 ${index + 1} 段的标题过长（${headingText.length} 字），像把正文也写进了标题`);
    } else if (sentenceBreaks >= 2) {
      problems.push(`第 ${index + 1} 段的标题含多句话，正文应另起段落`);
    }
  }
  if (!headingCount) problems.push("正文没有任何小标题");
  return problems;
}

/**
 * 从模型输出里抽出 JSON。
 *
 * 模型偶尔会给出「形似 JSON 但有一处不合法」的输出（最典型的是字符串值漏了引号）。
 * 这里做三层尝试：原样 → 剥掉 ``` 包裹与前后废话 → 修掉常见的引号与逗号问题。
 * 三层都失败才判定不可解析，避免一次手滑就让整期走兜底。
 */
export function parseWriterJson(text) {
  const raw = String(text || "").trim();
  const candidates = [];
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(raw);
  if (fenced) candidates.push(fenced[1].trim());
  candidates.push(raw);
  // 截出最外层大括号
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start !== -1 && end > start) candidates.push(raw.slice(start, end + 1));

  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate);
      if (parsed && typeof parsed === "object") return parsed;
    } catch { /* 继续尝试下一种 */ }
  }
  // 最后尝试修复常见问题后再解析
  for (const candidate of candidates) {
    try {
      const repaired = repairJson(candidate);
      const parsed = JSON.parse(repaired);
      if (parsed && typeof parsed === "object") return parsed;
    } catch { /* 放弃 */ }
  }
  return null;
}

/**
 * 修复几种最常见的模型 JSON 错误：
 *  1. `"key": 未加引号的中文或英文句子` —— 给值补上引号
 *  2. 尾随逗号（`},}` / `,]`）
 *  3. 中文引号 `“”` 被当成字符串定界符
 * 只做保守替换，不改变结构。
 */
export function repairJson(text) {
  let out = String(text);

  // 中文引号换成英文引号
  out = out.replace(/[“”]/g, '"').replace(/‘’/g, "'");
  // 尾随逗号
  out = out.replace(/,\s*([}\]])/g, "$1");

  // 给「冒号后未加引号的裸值」补引号。
  //
  // 裸值的结束点只有两种可靠信号：
  //   1. 遇到本层级的 } 或 ] ；
  //   2. 遇到 , 后面紧跟 "key":
  // 不能把任何逗号都当边界——中文值里常见顿号与逗号。
  const bareValue = /:\s*([^"{\[\s][^]*?)(?=\s*,\s*"(?:[^"\\]|\\.)*"\s*:|\s*[}\]])/gu;
  out = out.replace(bareValue, (match, value) => {
    const trimmed = value.trim();
    if (trimmed === "") return match;
    // 已经是合法字面量或已带引号的值不动
    if (/^(true|false|null|-?\d+(\.\d+)?)$/.test(trimmed)) return match;
    // 值末尾常粘着一个落单的英文引号（模型写串了），去掉再补成对引号
    const cleaned = trimmed.replace(/"+$/, "");
    if (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length > 1) return match;
    return `:"${cleaned}"`;
  });

  return out;
}

export async function runWriterFallback({ db, channel, items, signal }) {
  // 兜底路径同样使用管理员配置的写作提示词，避免两条路径行为不一致。
  const configured = db ? getAgentPrompt(db, "writer").prompt : "";
  const base = configured
    ? renderPromptTemplate(configured, { channel: channel.name, prompt: channel.prompt, tone: channel.tone ? `口吻要求：${channel.tone}` : "" })
    : "";
  const content = await chatOnce([
    { role: "system", content: [
      base || "你是日报 Writer。",
      "只输出 JSON，形如：",
      WRITER_JSON_SHAPE,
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
