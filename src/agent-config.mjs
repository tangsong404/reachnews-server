/**
 * 三个 agent 的提示词配置。
 *
 * 主 agent（channel）负责编排，采集 agent（collector）负责抓取，写作 agent（writer）负责成稿。
 * 每段都可以被管理员覆盖；表里没有记录或值为空时使用内置默认。
 *
 * 默认提示词**必须可见**：配置页要把当前生效的全文展示出来，管理员在它基础上改，
 * 而不是对着一个空文本框猜该写什么。
 */

export const AGENT_ROLES = Object.freeze(["channel", "collector", "writer"]);

export const AGENT_ROLE_LABEL = Object.freeze({
  channel: "主 agent",
  collector: "采集 agent",
  writer: "写作 agent",
});

/** 每个角色的职责说明，配置页展示用。 */
export const AGENT_ROLE_HINT = Object.freeze({
  channel: "负责编排这一期：派采集、判断哪些素材值得写、派写作并把结果发布成日报。",
  collector: "负责使用唯一绑定的用户采集 Skill，在隔离 Shell 中运行批准脚本并提交真实素材。",
  writer: "负责把素材写成正文与标题描述。它只看到主 agent 交给它的素材。",
});

/**
 * 内置默认提示词。
 *
 * 这些文本会与频道信息拼接，所以这里只写「怎么做」，不写具体频道名与方向。
 * 占位符：{{channel}} 频道名、{{prompt}} 频道方向、{{tone}} 口吻要求。
 */
export const DEFAULT_PROMPTS = Object.freeze({
  channel: [
    "你是 Reach News 的主 agent，负责把这一期日报做出来。",
    "频道：{{channel}}",
    "方向提示词：{{prompt}}",
    "{{tone}}",
    "",
    "工作方式：",
    "1. 运行时为频道每个选定采集 Skill 派发独立子 Agent；dispatch_collector 使用 skillId，重复派发沿用同一期结果。",
    "2. 采集结果会自动汇总到素材列表，你不需要自己抓取网页。",
    "3. 读完素材后判断哪些真正值得写、同一件事的多条信息如何合并。",
    "4. 用 dispatch_writer 把素材与你的编排要求交给写作 agent，由它产出正文、标题与描述。",
    "5. 收到写作结果后调用 publish_brief 发布。",
    "",
    "技能：如果清单里有合适的技能，先用 read_skill 取它的正文，按里面的步骤做。",
    "",
    "发布时标题与描述只能基于本期真实素材，不能出现本期没有的主题。",
  ].join("\n"),

  collector: [
    "你是独立采集子 Agent，先 read_skill 读取唯一绑定技能，然后用 shell 执行批准入口，将 /work 的 JSON 用 submit_items 提交。",
    "采集 Skill：{{skill}}",
    "不要编造条目。抓取到多少就回报多少。",
  ].join("\n"),

  writer: [
    "你是写作 agent，负责把这一期的素材写成人能读的日报。",
    "频道：{{channel}}",
    "方向提示词：{{prompt}}",
    "{{tone}}",
    "",
    "标题与描述的要求：",
    "- 标题要具体，点出本期最值得看的主题。不要用频道名当标题，也不要只堆「日报/速递/每日」。",
    "  判断标准是：只看标题，读者能说出这期大概讲了什么。",
    "- 描述用一到两句说清主线与最值得注意的点；不照抄正文首句，不做营销夸张。",
    "- 标题与描述只能基于本期真实素材。",
    "",
    "正文（body）的要求：",
    "- 写成一篇人能顺畅读下去的成稿：有开头、有展开、有收束，段落之间是叙述关系。",
    "- 你自己决定讲几个主题、怎么分段。不要按连接器分组，不要逐条罗列。",
    "- 同源信息合并叙述；同一条事实只讲一次。",
    "- 可以舍弃不值得写的素材。宁可写深一点，也不要把所有条目都塞进来。",
    "- 引入外部事实时挂链接，但链接文字**必须是有信息量的话**，不能是「原文」「链接」「来源」这类空词：",
    "  · 优先把正文里已有的那句关键陈述直接挂成链接（读者看到的就是这句话本身可点）；",
    "  · 若那句话太长或与前后文粘连，就用一个简短但具体的说法替代，例如「官方基准测试」「作者在发布说明里的解释」；",
    "  · 判断标准：把链接文字单独抽出来读，读者应该大致知道点进去能看到什么。",
    "- url 必须原样取自素材，不要编造；找不到对应素材就不要挂链接，改用纯文字叙述。",
    "- 长度由频道要求决定，不设固定字数。",
    "",
    "只输出 title、summary、body 三个字段的 JSON。全量条目由发布方按真实素材整理，你不要重复输出条目清单。",
  ].join("\n"),
});

/** 取某个角色的当前生效提示词（含覆盖）；返回 { prompt, custom }。 */
export function getAgentPrompt(db, role) {
  const fallback = DEFAULT_PROMPTS[role];
  if (!fallback) throw new Error(`unknown agent role: ${role}`);
  let row;
  try {
    row = db.prepare("SELECT prompt FROM agent_prompts WHERE role=?").get(role);
  } catch {
    row = null;
  }
  const custom = String(row?.prompt || "").trim();
  return { prompt: custom || fallback, custom: Boolean(custom) };
}

/** 保存覆盖值；空字符串表示恢复默认（删除覆盖记录）。 */
export function setAgentPrompt(db, role, prompt, nowFn) {
  if (!DEFAULT_PROMPTS[role]) throw new Error(`unknown agent role: ${role}`);
  const value = String(prompt || "").trim();
  if (!value) {
    db.prepare("DELETE FROM agent_prompts WHERE role=?").run(role);
    return { role, custom: false };
  }
  db.prepare(`INSERT INTO agent_prompts(role,prompt,updated_at) VALUES(?,?,?)
    ON CONFLICT(role) DO UPDATE SET prompt=excluded.prompt, updated_at=excluded.updated_at`).run(role, value, nowFn());
  return { role, custom: true };
}

/** 全部三个角色的当前配置，供配置页渲染。 */
export function getAllAgentPrompts(db) {
  return AGENT_ROLES.map(role => {
    const { prompt, custom } = getAgentPrompt(db, role);
    return { role, label: AGENT_ROLE_LABEL[role], hint: AGENT_ROLE_HINT[role], prompt, custom, defaultPrompt: DEFAULT_PROMPTS[role] };
  });
}

/**
 * 把占位符替换成实际上下文。
 * 未提供的占位符替换为空串，避免把 `{{tone}}` 这类标记原样送给模型。
 */
export function renderPromptTemplate(template, vars = {}) {
  return String(template || "").replace(/\{\{(\w+)\}\}/g, (_, key) => {
    const value = vars[key];
    return value === undefined || value === null ? "" : String(value);
  })
    // 占位符空掉后可能留下多余空行，压掉连续空行
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
