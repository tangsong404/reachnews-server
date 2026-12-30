import { Type } from "typebox";
import { normalizeBody, bodyItemIds } from "./brief-body.mjs";
import { getAgentPrompt, renderPromptTemplate } from "./agent-config.mjs";
import { resolveModelConfig } from "./model-config.mjs";
import { renderSkillIndex, skillIndexFor, skillContent } from "./skills.mjs";
import { runSkillCommand } from "./skill-exec.mjs";
import { collectorCapability, assertCollectorCapability, sourceSnapshot } from "./collector-skills.mjs";
import { createCollectorWorkspace, destroyCollectorWorkspace } from "./collector-shell.mjs";
import { collectorTools } from "./collector-tools.mjs";
import { createWriterDispatch } from "./writer-dispatch.mjs";

let piCore = null;
let piAi = null;
try { piCore = await import("@mariozechner/pi-agent-core"); } catch { piCore = null; }
try { piAi = await import("@mariozechner/pi-ai"); } catch { piAi = null; }

export function agentRuntimeAvailable() {
  return Boolean(piCore?.Agent && piAi?.streamSimple);
}

/** 每次运行解析一次后台配置，并把该次运行的 Key 封闭在 streamFn 里，
 * 避免并发运行之间互相覆盖，也不把 Key 放进 Agent 状态或日志。 */
export function makeModelRuntime(db) {
  const config = resolveModelConfig(db, { secret: process.env.REACH_CREDENTIAL_KEY });
  const model = {
    id: config.model,
    name: config.model,
    api: config.anthropic ? "anthropic-messages" : "openai-completions",
    provider: config.anthropic ? "anthropic" : "openai",
    // 基础地址已经带 API 前缀（如 https://host/provider/v1），不再重复追加 /v1。
    baseUrl: config.baseUrl,
    reasoning: false,
    input: ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 128000,
    // 输出上限交给模型自己决定（不设硬顶），避免长正文/长 JSON 被截断成不可解析的部分输出。
  };
  const streamFn = (current, context, options) => {
    const requestOptions = { ...options, apiKey: config.key, headers: withCustomHeaders(options?.headers || {}, config.headers) };
    return config.anthropic
      ? piAi.streamAnthropic(current, context, requestOptions)
      : piAi.streamSimple(current, context, requestOptions);
  };
  return { model, streamFn, config };
}

/** 自定义请求头按 HTTP 大小写不敏感语义覆盖默认请求头，例如显式 Authorization/Content-Type。 */
function withCustomHeaders(base, custom) {
  const headers = { ...base };
  for (const [name, value] of Object.entries(custom || {})) {
    const lower = name.toLowerCase();
    for (const key of Object.keys(headers)) if (key.toLowerCase() === lower) delete headers[key];
    headers[name] = value;
  }
  return headers;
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
export async function runChannelAgent({ db, runId, channel, connectors, recorder, signal, withCollectorSlot = fn => fn(), modelGate, ownerId }) {
  if (!agentRuntimeAvailable()) throw new Error("agent runtime is not available");
  const { model, streamFn } = makeModelRuntime(db);
  // 本期真实采集到的素材：子 agent 抓取后即时追加，主 agent 发布时据此解析 itemIds。
  const collected = [];

  const mainTraceId = recorder.startTrace({ role: "channel", label: `频道 agent · ${channel.name}` });
  const tools = buildChannelTools({ db, runId, channel, connectors, items: collected, recorder, mainTraceId, collected, signal, withCollectorSlot, modelGate, ownerId });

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

  const traceReader=attachTrace(agent, { recorder, traceId: mainTraceId, signal, modelGate });

  try {
    // Ensure coverage before writing, even if the main model skips dispatch calls.
    const dispatches=await Promise.allSettled(connectors.map(skill => tools[0].execute("runtime-dispatch", { skillId: skill.id, instructions: "" })));
    // Wait for every cancelled task's namespace cleanup before unwinding the Run.
    if(signal?.aborted)throw signal.reason||new Error('采集已取消');
    const rejected=dispatches.find(r=>r.status==='rejected');if(rejected)throw rejected.reason;
    collected.collectionComplete = true;
    if (!collected.length) {
      if (collected.collectorFailures?.length) throw new Error("全部采集失败：" + collected.collectorFailures.join("；"));
      recorder.finishTrace(mainTraceId, { status: "succeeded" });
      return { collected, brief: null };
    }
    await agent.prompt([{ role: "user", content: buildUserPrompt(channel, connectors) }]);
    if(signal?.aborted)throw signal.reason||new Error('运行已取消');
    const last=agent.state.messages.filter(m=>m.role==='assistant').at(-1);
    const failed=last?.stopReason==='error'||last?.stopReason==='aborted';
    recorder.finishTrace(mainTraceId, { status: failed ? 'failed' : 'succeeded', error:failed?last.errorMessage:undefined });
    // A valid completed Writer result is already based on real saved Items. Do not
    // throw it away and pay for a second writer request if the parent stream ends.
    if(collected.writerRevisionFailed)throw Object.assign(new Error('写作修订失败且未确认复用上一稿，停止发布'),{code:'writer_revision_unconfirmed'});
    const brief=collected.brief || collected.writerBrief || null;
    if(brief&&!brief.memorySummary)brief.memorySummary=`已处理 ${collected.length} 条素材`;
    return { collected, brief };
  } catch (error) {
    recorder.finishTrace(mainTraceId, { status: "failed", error: error.message });
    throw error;
  }finally{traceReader.dispose();}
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
      title: (() => { try { return JSON.parse(groupItems[0].metadata_json || "{}").collectorSkill?.name || connector?.name || connectorId; } catch { return connector?.name || connectorId; } })(),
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
  return [base, "采集已改为频道选定Skill的独立子Agent，dispatch_collector参数为skillId，忽略旧的connectorId/fetch_source指示。", "dispatch_writer成功后完整正文已由宿主保存，返回readyToPublish时直接publish_brief即可；不要因摘要或展示内容不完整而再次派发/自行重写。重复dispatch_writer默认复用。只有确需改稿时才设rewrite=true并提供具体revisionReason，发布后不可重写。", skillText ? `\n${skillText}` : ""].filter(Boolean).join("\n");
}
function buildUserPrompt(channel, connectors) {
  return [
    `频道「${channel.name}」本期需要生成日报。`,
    "",
    "频道选定的连接器（运行时已分别派发，结果可沿用）：",
    ...connectors.map(connector => `- ${connector.name}（skillId: ${connector.id}）`),
    "",
    "各 Skill 的真实素材已采集。先调用 dispatch_writer 写作，再 publish_brief。重复派发只返回已执行结果。",
  ].join("\n");
}

/**
 * read_skill 工具：按名字取出某个技能的正文与附属文件。
 *
 * 主 agent 与写作 agent 共用同一份实现——之前只有主 agent 有这个工具，
 * 写作 agent 的技能清单因此无法取正文，技能等于失效。
 */
function makeReadSkillTool({ db, recorder, traceId, role }) {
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
      if (!skill || !skill.agents.includes(role)) {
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
function makeRunSkillScriptTool({ db, recorder, traceId, role }) {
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
      const bound=skillContent(db,params.skill);
      if(!bound||!bound.agents.includes(role))throw new Error("技能不在本 Agent 许可范围");
      if(bound.agents.includes("collector"))throw new Error("采集脚本只能通过独立采集沙箱执行");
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

function buildChannelTools({ db, runId, channel, connectors, items, recorder, mainTraceId, collected, signal, withCollectorSlot, modelGate, ownerId }) {
  const collectors = new Map();
  const writerDispatch = createWriterDispatch(({ instructions, revisionReason }) => runWriterAgent({
    db, runId, channel, items, recorder, parentTraceId: mainTraceId,
    instructions: revisionReason ? `${instructions}\n明确修订要求：${revisionReason}` : instructions,
    signal, modelGate,
  }));
  return [
    {
      name: "dispatch_collector", label: "派发连接器 子 Agent",
      description: "为频道选定的 Skill 派发独立采集 Agent；同一期重复调用复用该任务。",
      parameters: Type.Object({skillId:Type.String(),instructions:Type.String()}),
      execute: async (_toolId, params) => {
        const skill = connectors.find(s=>s.id===params.skillId);
        if(!skill) throw new Error("该 Skill 不在本频道授权列表中");
        if(!collectors.has(skill.id)) {
          // Store promise BEFORE execution: concurrent requests cannot start a duplicate.
          collectors.set(skill.id, (async()=>{
            const childTraceId=recorder.startTrace({role:"collector",label:`采集子 agent · ${skill.name}`,parentTraceId:mainTraceId});
            const stepId=recorder.startStep({traceId:mainTraceId,kind:"tool",title:`派发采集：${skill.name}`});
            const startedAt=new Date().toISOString(),started=Date.now();
            try {
              const result=await withCollectorSlot(()=>runCollectorAgent({db,runId,skill,channel,recorder,childTraceId,signal,instructions:params.instructions||"",modelGate,ownerId}),signal);
              collected.push(...result.items);
              if(result.failures?.length)(collected.collectorFailures ||= []).push(`${skill.name}：${result.failures.join('；')}`);
              const failed=result.status==='failure';
              recorder.recordToolCall({stepId,traceId:mainTraceId,toolName:"dispatch_collector",args:{skillId:skill.id},resultText:`${result.status}：${result.items.length}条`,isError:failed,startedAt,durationMs:Date.now()-started});
              recorder.finishStep(stepId,{status:failed?'failed':'succeeded',detail:{childTraceId,itemCount:result.items.length,status:result.status,failures:result.failures}});recorder.finishTrace(childTraceId,{status:failed?'failed':'succeeded',error:failed?result.failures.join('；'):undefined});
              return {content:[{type:"text",text:JSON.stringify({skillId:skill.id,status:result.status,items:result.items.map(i=>({id:i.id,title:i.title,url:i.url,summary:i.content?.slice(0,300)}))})}],details:{childTraceId,itemCount:result.items.length}};
            } catch(error) {
              if(signal?.aborted)throw error;
              (collected.collectorFailures ||= []).push(`${skill.name}：${error.message}`);
              recorder.recordToolCall({stepId,traceId:mainTraceId,toolName:"dispatch_collector",args:{skillId:skill.id},resultText:error.message,isError:true,startedAt,durationMs:Date.now()-started});
              recorder.finishStep(stepId,{status:"failed",detail:{childTraceId}});recorder.finishTrace(childTraceId,{status:"failed",error:error.message});
              return {content:[{type:"text",text:`采集失败：${error.message}`}],details:{error:error.message}};
            }
          })());
        }
        return await collectors.get(skill.id);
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
        if(writerDispatch.pending)throw new Error('写作仍在进行，请等待dispatch_writer完成后再发布');
        if(collected.writerRevisionFailed)throw new Error('修订失败，尚未确认使用上一稿；先以非rewrite的dispatch_writer复核上一稿再发布');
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
    makeReadSkillTool({ db, recorder, traceId: mainTraceId, role:"channel" }),
    makeRunSkillScriptTool({ db, recorder, traceId: mainTraceId, role:"channel" }),
    {
      name: "dispatch_writer",
      label: "派发写作 agent",
      description: "写作并保存本期完整成稿，返回正文及readyToPublish。重复调用默认复用，不会再次启动Writer；直接publish_brief即可使用已保存正文。只有确需改稿才设rewrite=true并给revisionReason；发布后不可重写。",
      parameters: Type.Object({
        instructions: Type.String({ description: "给写作 agent 的编排要求：这期想突出什么、怎么组织、哪些不值得写；重复调用仅改此字段不会触发重写" }),
        rewrite: Type.Optional(Type.Boolean({ description: "仅明确需要修改成功成稿时设true；读取正文无需重写" })),
        revisionReason: Type.Optional(Type.String({ description: "rewrite=true时必须说明具体要修改什么" })),
      }),
      execute: async (toolCallId, params) => {
        const stepId = recorder.startStep({ traceId: mainTraceId, kind: "tool", title: "派发写作" });
        const startedAt = new Date().toISOString();
        const startedMs = Date.now();
        try {
          if(signal?.aborted)throw signal.reason||new Error('运行已取消');
          if(params.rewrite && collected.brief)throw new Error('本期已确认发布，不能再重写成稿');
          const { outcome, reused, revision } = await writerDispatch.dispatch(params);
          if(signal?.aborted)throw signal.reason||new Error('运行已取消');
          collected.writerBrief = outcome;
          collected.writerRevisionFailed = false;
          recorder.recordToolCall({
            stepId, traceId: mainTraceId, toolName: "dispatch_writer",
            args: { instructionsLength: String(params.instructions || "").length, rewrite: !!params.rewrite, revisionReason: params.rewrite ? params.revisionReason : undefined },
            resultText: `${reused ? '复用已保存成稿' : '写作完成并保存'}：标题「${outcome.title}」，正文 ${outcome.body?.paragraphs?.length ?? 0} 段，版本 ${revision}，可直接 publish_brief；无需再次派发获取正文`,
            isError: false, startedAt, durationMs: Date.now() - startedMs,
          });
          recorder.finishStep(stepId, { status: "succeeded", detail: { title: outcome.title, reused, revision } });
          return {
            content: [{ type: "text", text: JSON.stringify({ title: outcome.title, summary: outcome.summary, body: outcome.body, paragraphs: outcome.body?.paragraphs?.length ?? 0, reused, revision, bodyStored: true, readyToPublish: true, nextAction: 'publish_brief', message: '完整成稿已保存；publish_brief会自动使用本稿，无需再次写作或由主Agent重写。' }) }],
            details: { title: outcome.title, reused, revision, readyToPublish: true },
          };
        } catch (error) {
          if(signal?.aborted)throw error;
          if(params.rewrite && collected.writerBrief && !collected.brief && typeof params.revisionReason==='string' && params.revisionReason.trim())collected.writerRevisionFailed = true;
          collected.writerFailures = (collected.writerFailures || 0) + 1;
          recorder.recordToolCall({
            stepId, traceId: mainTraceId, toolName: "dispatch_writer", args: {},
            resultText: error.message, isError: true, startedAt, durationMs: Date.now() - startedMs,
          });
          recorder.finishStep(stepId, { status: "failed", detail: { error: error.message, failures: collected.writerFailures } });
          // 连续失败两次后明确劝退，避免主 agent 反复重试烧时间——
          // 它仍可自己写，但轨迹里能看出这是兜底而不是正常路径。
          const hint = collected.writerBrief
            ? "。修订未成功，上一份完整成稿仍保留；请明确说明将使用上一稿，调用 dispatch_writer（不设rewrite）复核后再发布"
            : collected.writerFailures >= 2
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

/** An actual Agent with exactly one approved user-provided Skill. No source adapter fallback. */
async function runCollectorAgent({ db, runId, skill, channel, recorder, childTraceId, signal, instructions, modelGate, ownerId }) {
  const cap=skill;
  assertCollectorCapability(db,cap); // Reject updates while queued; never hot-swap a Run's pinned package.
  const workspace=createCollectorWorkspace(cap);
  const saved=[];
  try {
    const scope=collectorTools({db,runId,cap,workspace,recorder,traceId:childTraceId,signal,saved,secret:process.env.REACH_CREDENTIAL_KEY,userId:ownerId});
    const {model,streamFn}=makeModelRuntime(db);
    const agent=new piCore.Agent({streamFn,initialState:{model,systemPrompt:[
      `你是频道「${channel.name}」的独立采集Agent，只授权技能 ${cap.name}（id=${cap.id}）。`,
      "先调用 read_skill 读取正文与必要附件。按技能操作，在 /work 采集目录使用 shell 工具运行已批准脚本。",
      '采集入口统一为 sh：shell 参数为 {"command":"sh","args":["scripts/fetch.sh","普通数据参数"]}，必须使用 read_skill 返回的批准路径；不支持 Python、Node、Go 或其他入口。',
      "shell 工具不是任意命令文本，禁止 sh -c/-s、内联代码、装包或执行工作区下载文件；批准脚本内部可使用宿主提供的 curl 与有限文本工具，不保证其他依赖存在。",
      "网络只能经环境代理访问公网 HTTP/HTTPS；不可绕过代理访问本机/内网。",
      '技能和运行时只读；脚本只输出JSON时用shell.outputFile保存真实输出，例如 {"command":"sh","args":["scripts/query.sh","-command","note","-note-id","真实ID","-xsec-token","搜索返回token"],"outputFile":"note-1.json"}，不要用tee/printf/sh -c写文件。',
      'submit_items默认接受title/url/content素材；小红书须先search取得真实ID/token，再对符合目标的笔记有界调用note读取正文，然后submit_items({"path":"note-1.json","format":"rednote-note"})；可连续提交多个不同文件。status、search摘要和评论不能冒充笔记正文，不用虚构新闻填空。',
      "无新素材也必须提交空数组。遇到失败如实报告，不编造、不从记忆补内容，不把命令失败当作空成功。",
      renderPromptTemplate(getAgentPrompt(db,"collector").prompt,{skill:cap.name,channel:channel.name}),
      "工作目录/work内允许读写：使用read_file/write_file（相对路径）保存计划和中间文件，不要因Shell命令限制认定目录只读。技能/运行时仍只读。新闻正文提交必须来自成功脚本或stdout捕获，不能用write_file编造原文。",
      "若旧提示词提及 fetch_source/connectorId，一律无效；只使用当前的 read_skill、shell、submit_items、read_file、write_file。",
      `当前唯一技能：${cap.name}：${cap.description}；批准脚本：${cap.scripts.join('、')}。`,
    ].join("\n"),messages:[],tools:scope.tools},sessionId:`${runId}:collector:${cap.id}`,toolExecution:"sequential"});
    const traceReader=attachTrace(agent,{recorder,traceId:childTraceId,signal,modelGate});
    const cancel=()=>agent.abort();signal?.addEventListener('abort',cancel,{once:true});
    try {if(signal?.aborted)throw signal.reason;await agent.prompt(`采集目标：${channel.prompt}\n${instructions}`);
      const finalMessage=agent.state.messages.filter(m=>m.role==='assistant').at(-1);
      if(finalMessage?.stopReason==='error'||finalMessage?.stopReason==='aborted')throw new Error(`采集模型请求失败：${finalMessage.errorMessage||finalMessage.stopReason}`);
      return scope.complete();}
    finally {signal?.removeEventListener('abort',cancel);await agent.waitForIdle();traceReader.dispose();}
  }finally{destroyCollectorWorkspace(workspace);}
}

/** 把 agent 的真实事件写成轨迹：步骤与工具调用一一对应，不做推测。 */
function attachTrace(agent, { recorder, traceId, collectText = false, signal, modelGate }) {
  // Aborting a Run must also cancel pending model requests, not just Shell calls.
  const abort=()=>agent.abort();
  if(signal?.aborted)agent.abort();else signal?.addEventListener('abort',abort,{once:true});
  let holdsSlot=false;
  const releaseSlot=()=>{if(holdsSlot){holdsSlot=false;modelGate?.release();}};
  const openSteps = new Map();
  // 有的运行时 prompt() 不返回文本，最终回复要从 turn_end 事件里取。
  let lastText = "";
  const unsubscribe=agent.subscribe(async event => {
    if(event.type==='agent_end')releaseSlot();
    if(event.type==='message_end'&&event.message?.role==='assistant')releaseSlot();
    if (event.type === "turn_start") {
      await modelGate?.acquire(signal);holdsSlot=Boolean(modelGate);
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
  const reader=()=>lastText;
  reader.dispose=()=>{signal?.removeEventListener('abort',abort);releaseSlot();unsubscribe();};
  return reader;
}

/**
 * 写作 agent（独立子 agent）。
 *
 * 它是真正干活的那一个：拿到主 agent 交给它的素材与编排要求，产出标题、描述、正文与全量条目。
 * 有自己的 trace、自己的提示词（管理员可配）与自己的技能集合。
 */
async function runWriterAgent({ db, runId, channel, items, recorder, parentTraceId, instructions, signal, modelGate }) {
  if (!agentRuntimeAvailable()) throw new Error("agent runtime is not available");
  const { model, streamFn } = makeModelRuntime(db);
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
  const writerTools = [makeReadSkillTool({ db, recorder, traceId, role:"writer" }), makeRunSkillScriptTool({ db, recorder, traceId, role:"writer" })];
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

  const readLastText = attachTrace(agent, { recorder, traceId, signal, modelGate, collectText: true });

  try {
    await agent.prompt([
      {
      role: "user",
      content: [
        "为下面这一期写日报，只输出 JSON（不要代码块、不要解释），形如：",
        WRITER_JSON_SHAPE,
        "只需要 title、summary、body 三个字段；全量条目由发布方按真实素材整理，你不要重复输出条目清单。",
        "body.paragraphs 里，每个小标题单独一段，后面跟 2–4 个正文短段；不要把小标题和正文写进同一段。",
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
  }finally{readLastText.dispose();}
}

/** 写作 agent 期望的 JSON 形状，集中一处便于提示词与解析保持一致。 */
const WRITER_JSON_SHAPE = '{"title":"本期标题","summary":"一到两句本期描述","body":{"paragraphs":[{"segments":[{"type":"text","text":"## 小标题：一句话结论"}]},{"segments":[{"type":"text","text":"先给结论或变化的短段…"}]},{"segments":[{"type":"text","text":"关键事实与代价的短段…"},{"type":"link","text":"官方基准测试","url":"素材里的 url"}]}]}}';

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
  signal?.throwIfAborted();
  // 兜底路径同样使用管理员配置的写作提示词，避免两条路径行为不一致。
  const configured = db ? getAgentPrompt(db, "writer").prompt : "";
  const base = configured
    ? renderPromptTemplate(configured, { channel: channel.name, prompt: channel.prompt, tone: channel.tone ? `口吻要求：${channel.tone}` : "" })
    : "";
  // 单次聊天没有 read_skill 工具：只内联启用的 writer 技能索引与主正文，
  // 两者共享 40k 字符预算，不读取或注入附件。
  const skills = db ? skillIndexFor(db, "writer") : [];
  const skillContext = skills.length ? [
    "启用的 Writer 技能（索引及主正文已内联；本调用无技能读取工具，也不提供附件）：",
    ...skills.map(skill => `- ${skill.name}：${skill.description}`),
    ...skills.map(skill => `\n### ${skill.name}\n${db.prepare("SELECT body FROM skills WHERE name=? AND enabled=1").get(skill.name)?.body || ""}`),
  ].join("\n").slice(0, 40000) : "";
  const content = await chatOnce([
    { role: "system", content: [
      base || "你是日报 Writer。",
      skillContext,
      "只输出 JSON，形如：",
      WRITER_JSON_SHAPE,
      "title 要具体反映本期内容，不要用频道名充当，不要只堆「日报/速递/每日」；summary 用一到两句概述本期主线。",
      "body 是给人读的成稿：自己组织主题与段落，合并同源信息，可以舍弃不值得写的素材；",
      "不要按连接器罗列，不要逐条摘要。提到具体事实时把素材的 url 原样挂成 link 片段，不要编造链接。",
      "只需要 title、summary、body 三个字段；全量条目由发布方按真实素材整理，不要重复输出 sections 或条目清单。",
    ].filter(Boolean).join("\n") },
    { role: "user", content: JSON.stringify({ channel: { name: channel.name, prompt: channel.prompt, tone: channel.tone }, items: items.map(item => ({ id: item.id, title: item.title, content: item.content, url: item.url, connectorId: item.connector_id })) }) },
  ], { signal, db });
  signal?.throwIfAborted();
  const parsed = parseWriterJson(content);
  if (!parsed) throw new Error("writer returned invalid JSON");
  const body = normalizeBody(parsed.body, items);
  if (!body) throw new Error("writer returned no usable body");
  const rawTitle = String(parsed.title || "").trim();
  const title = isGenericTitle(rawTitle, channel.name) ? channel.name : rawTitle || channel.name;
  const summary = String(parsed.summary || "").trim() || null;
  const connectors = db ? db.prepare("SELECT id,name FROM connectors").all() : [];
  const sections = buildSectionsFromItems({ items, connectors, parsed: null });
  const memorySummary = String(parsed.memorySummary || "").trim() || null;
  return JSON.stringify({ title, summary, body, sections, memorySummary });
}

async function chatOnce(messages, { signal, db } = {}) {
  const config = db
    ? resolveModelConfig(db, { secret: process.env.REACH_CREDENTIAL_KEY })
    : {
        baseUrl: (process.env.LLM_BASE_URL || "").replace(/\/$/, ""),
        key: process.env.LLM_API_KEY || "",
        model: process.env.LLM_MODEL || "deepseek/deepseek-v4.1-flash",
        anthropic: process.env.LLM_PROTOCOL === "anthropic",
        headers: {},
      };
  const base = config.baseUrl, key = config.key, model = config.model, anthropic = config.anthropic;
  if (!base || !key) throw new Error("模型未配置：请在后台「模型」页填写 API Key");
  const baseHeaders = { "content-type": "application/json" };
  const body = anthropic
    ? { model, max_tokens: 4096, system: messages.find(message => message.role === "system")?.content, messages: messages.filter(message => message.role !== "system") }
    : { model, temperature: 0.2, messages };
  if (anthropic) { baseHeaders["x-api-key"] = key; baseHeaders["anthropic-version"] = "2023-06-01"; } else baseHeaders.authorization = `Bearer ${key}`;
  const headers = withCustomHeaders(baseHeaders, config.headers);
  const response = await fetch(`${base}/${anthropic ? "messages" : "chat/completions"}`, { method: "POST", signal, headers, body: JSON.stringify(body) });
  if (!response.ok) throw new Error(`LLM ${response.status}`);
  const payload = await response.json();
  return anthropic ? payload.content?.map(part => part.text || "").join("") : payload.choices?.[0]?.message?.content || "";
}
