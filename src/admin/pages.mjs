import MarkdownIt from "markdown-it";
import { esc, layout, flashes, emptyBlock, pager, stateBadge, enabledBadge, fmtTime, shortId, initials, dataTable, modal, modalView, modalButton } from "./layout.mjs";
import { listCollectorSkills, collectorSkillStatus, collectorPackage, collectorPermission, isCollectorEntrypoint } from "../collector-skills.mjs";
import { listInvites, inviteStats } from "../invites.mjs";
import { CHANNEL_KINDS, CHANNEL_KIND_LABEL } from "../domain.mjs";
import { loadTraces, traceById } from "../trace.mjs";
import { getAllAgentPrompts, AGENT_ROLES } from "../agent-config.mjs";
import { listSkills, normalizeAgents } from "../skills.mjs";
import { collectorIconUrl } from "../collector-icons.mjs";
import { modelConfigForDisplay } from "../model-config.mjs";
import { userConnectorCredentialUsage } from "../user-connector-credentials.mjs";



/** 当前配置的时区，供界面显示。 */
function currentTimeZone(ctx) {
  return ctx.get("SELECT value FROM admin_settings WHERE key='timeZone'")?.value || "Asia/Shanghai";
}

export function buildContext(db, extras = {}) {
  const all = (sql, ...args) => db.prepare(sql).all(...args);
  const get = (sql, ...args) => db.prepare(sql).get(...args);
  const counts = {
    // 频道计数与列表同口径：只算未删除的；之前这里算了全部，侧栏数字总比列表多。
    channels: get("SELECT count(*) c FROM channels WHERE deleted_at IS NULL").c,
    briefs: get("SELECT count(*) c FROM briefs WHERE deleted_at IS NULL").c,
    subscriptions: get("SELECT count(*) c FROM channel_subscriptions").c,
    runs: get("SELECT count(*) c FROM runs").c,
    skills: get("SELECT count(*) c FROM skills WHERE deleted_at IS NULL").c,
    providers: get("SELECT count(*) c FROM model_providers").c,
    users: get("SELECT count(*) c FROM users").c,
    pending: get("SELECT count(*) c FROM pending_changes WHERE status='pending'").c,
  };
  return { db, all, get, counts, ...extras };
}

function pageShell(ctx, opts) {
  return layout({ ...opts, user: ctx.user, counts: ctx.counts });
}

/** 从查询参数取出需要自动重开的弹窗 id。 */
function reopenFrom(ctx) {
  return ctx.reopen || null;
}

/** 触发方式的人话标签；未知值原样显示。 */
const TRIGGER_LABEL = { manual: "手动", schedule: "定时", retry: "失败重试", resume: "续跑" };
export function triggerLabel(trigger) {
  return TRIGGER_LABEL[trigger] || trigger || "—";
}

/** 运行失败/未产出原因的人话映射（已知编码才翻译）。 */
const REASON_LABEL = {
  "no-material": "无素材：采集结束时没有可用素材",
  "queue-timeout": "排队超时：40 分钟内未开始执行",
  "resume-writing": "续跑写作",
};
export function reasonLabel(reason) {
  if (!reason) return "—";
  return REASON_LABEL[reason] || reason;
}
/** 表格里的原因格：已知编码显示人话；原始错误只显示前 60 字，完整内容进 title。 */
export function reasonCell(reason) {
  if (!reason) return `<span class="meta">—</span>`;
  if (REASON_LABEL[reason]) return esc(REASON_LABEL[reason]);
  const short = reason.length > 60 ? reason.slice(0, 60) + "…" : reason;
  return `<span title="${esc(reason)}">${esc(short)}</span>`;
}

/** 偏移分页（?page=N，每页 50 条）：上一页/下一页 + 页码说明。 */
function pageNav({ page, total, perPage, basePath, params = {} }) {
  const pages = Math.max(1, Math.ceil(total / perPage));
  if (pages <= 1) return "";
  const href = p => {
    const s = new URLSearchParams(params);
    if (p > 1) s.set("page", String(p));
    else s.delete("page");
    const t = s.toString();
    return `${basePath}${t ? `?${t}` : ""}`;
  };
  return `<div class="pager"><span>第 ${page} / ${pages} 页 · 共 ${total} 条</span><span style="display:flex;gap:8px">
    ${page > 1 ? `<a class="btn sm" href="${esc(href(page - 1))}">上一页</a>` : ""}
    ${page < pages ? `<a class="btn sm" href="${esc(href(page + 1))}">下一页</a>` : ""}
  </span></div>`;
}
function pageFromQuery(query) {
  const p = Number.parseInt(query.page, 10);
  return Number.isFinite(p) && p > 0 ? p : 1;
}

/** 截断 ID + 复制按钮：列表里只显示前几位，需要时一键复制完整值。 */
export function idCell(id, head = 12) {
  if (!id) return "—";
  return `<span class="cell-id">${shortId(id, head)}<button type="button" class="copy-btn" data-copy="${esc(id)}" aria-label="复制完整 ID">复制</button></span>`;
}

/* ---------------------------------------------------------------- overview */

export function overviewPage(ctx) {
  const { all, get } = ctx;
  const published = get("SELECT count(*) c FROM briefs WHERE deleted_at IS NULL").c;
  const runs = get("SELECT count(*) c FROM runs").c;
  const failed = get("SELECT count(*) c FROM runs WHERE state IN ('failed','missed')").c;
  const activeChannels = get("SELECT count(*) c FROM channels WHERE enabled=1 AND deleted_at IS NULL").c;

  const recentRuns = all(`SELECT r.*, c.name AS channel_name FROM runs r JOIN channels c ON c.id=r.channel_id ORDER BY r.created_at DESC LIMIT 6`);
  const recentBriefs = all(`SELECT b.*, c.name AS channel_name FROM briefs b JOIN channels c ON c.id=b.channel_id WHERE b.deleted_at IS NULL ORDER BY b.created_at DESC LIMIT 5`);

  // Compare equal rolling windows; never invent a percentage when the base is zero.
  const end=new Date(),start=new Date(end.getTime()-86400000),previousStart=new Date(end.getTime()-172800000);
  const metric=(table,where='1=1')=>{
    const count=(from,to)=>get(`SELECT count(*) c FROM ${table} WHERE ${where} AND created_at>=? AND created_at<?`,from,to).c;
    const current=count(start.toISOString(),end.toISOString()),previous=count(previousStart.toISOString(),start.toISOString());
    const rate=previous===0?(current===0?'0%':'不可计算（前期为0）'):`${current>=previous?'+':''}${(((current-previous)/previous)*100).toFixed(1)}%`;
    return {current,previous,rate,tone:current>previous?'up':current<previous?'down':'neutral'};
  };
  const metrics=[
    ['已发布日报 · 24h',metric('briefs','deleted_at IS NULL')],
    ['运行次数 · 24h',metric('runs')],
    ['新建频道 · 24h',metric('channels','deleted_at IS NULL')],
    ['新增配置建议 · 24h',metric('pending_changes')],
  ];
  const failedReasons = all(`SELECT missed_reason AS reason, count(*) c FROM runs WHERE state='failed' AND missed_reason IS NOT NULL AND missed_reason != '' GROUP BY missed_reason ORDER BY c DESC LIMIT 3`);
  const missedReasons = all(`SELECT missed_reason AS reason, count(*) c FROM runs WHERE state='missed' AND missed_reason IS NOT NULL AND missed_reason != '' GROUP BY missed_reason ORDER BY c DESC LIMIT 3`);

  const body = `
    <div class="metrics">
      ${metrics.map(([label,m])=>`<div class="metric">
        <div class="k">${esc(label)}</div>
        <div class="v">${m.current}</div>
        <div class="d"><span class="chip ${m.tone}" data-kpi-rate title="当前24小时 ${m.current}，前24小时 ${m.previous}，比较相邻等长窗口">${esc(m.rate)} · 较前24h</span></div>
      </div>`).join('')}
    </div>

    <section class="card" style="margin-bottom:16px">
      <div class="card-head"><h2>最近运行</h2><a class="btn sm quiet" href="/admin/runs">全部运行 →</a></div>
      ${
        dataTable({
          columns: [
            { label: "状态", cell: r => stateBadge(r.state) },
            { label: "频道", cell: r => `<a class="cell-link truncate" href="/admin/channels/${esc(r.channel_id)}" title="${esc(r.channel_name)}">${esc(r.channel_name)}</a>` },
            { label: "触发", cell: r => `<span class="pill">${esc(triggerLabel(r.trigger))}</span>` },
            { label: "开始", cls: "nowrap", cell: r => fmtTime(r.started_at || r.created_at) },
            { label: "操作", cls: "nowrap", cell: r => `<a class="btn sm quiet" href="/admin/runs/${esc(r.id)}">查看</a>` },
          ],
          rows: recentRuns,
          empty: emptyBlock("还没有运行记录", "在频道详情页可以立即触发一期。"),
        })
      }
    </section>

    <div class="cols-2">
      <section class="card">
        <div class="card-head"><h2>最近日报</h2><a class="btn sm quiet" href="/admin/briefs">全部日报 →</a></div>
        ${
          recentBriefs.length
            ? `<div class="rows">${recentBriefs.map(b => `<div class="row">
                <div class="t"><b class="truncate" title="${esc(b.title)}">${esc(b.title)}</b><small>${esc(b.channel_name)} · ${fmtTime(b.created_at)}</small></div>
                <a class="btn sm" href="/admin/briefs/${esc(b.id)}">阅读</a>
              </div>`).join("")}</div>`
            : emptyBlock("还没有日报", "运行一次成功后会生成第一期。")
        }
      </section>

      <section class="card">
        <div class="card-head"><h2>运行状态分布</h2><span class="meta">共 ${runs} 次</span></div>
        <div class="card-body">
          <div class="status-grid">
            ${["published", "writing", "collecting", "queued", "failed", "missed"]
              .map(state => {
                const c = get("SELECT count(*) c FROM runs WHERE state=?", state).c;
                return `<div class="status-cell"><span>${stateBadge(state)}</span><b>${c}</b></div>`;
              })
              .join("")}
          </div>
          ${failedReasons.length || missedReasons.length ? `
          <div style="margin-top:12px;padding-top:12px;border-top:1px solid var(--line-2)">
            <div class="meta" style="margin-bottom:6px">失败与未产出原因（按出现次数）</div>
            ${failedReasons.map(r => `<div class="status-cell"><span class="truncate" title="${esc(r.reason)}">${esc(reasonLabel(r.reason))}</span><b>${r.c}</b></div>`).join("")}
            ${missedReasons.map(r => `<div class="status-cell"><span class="truncate" title="${esc(r.reason)}">${esc(reasonLabel(r.reason))}</span><b>${r.c}</b></div>`).join("")}
          </div>` : ""}
          <div class="quick-links">
            <a class="btn sm" href="/admin/channels">管理频道</a>
            <a class="btn sm" href="/admin/connectors">配置连接器</a>
            <a class="btn sm" href="/admin/providers">查看模型</a>
            <a class="btn sm" href="/admin/audit">审计日志</a>
          </div>
        </div>
      </section>
    </div>`;

  return pageShell(ctx, {
    active: "overview",
    title: "总览",
    eyebrow: "Operations",
    description: "所有频道的生产状态、最近运行与最新日报。",
    body,
  });
}

/* ----------------------------------------------------------------- channels */

export function channelsPage(ctx, { ok = "", bad = "", draft = null, query = {} } = {}) {
  // 筛选改为按公开状态：预设类型已取消，订阅是关系而不是类型。
  const publishedFilter = ["published", "private"].includes(query.published) ? query.published : "";
  const q = String(query.q || "").trim();
  const chipHref = published => {
    const s = new URLSearchParams();
    if (published) s.set("published", published);
    if (q) s.set("q", q);
    const t = s.toString();
    return `/admin/channels${t ? `?${t}` : ""}`;
  };
  const rows = ctx.all(`SELECT c.*, (SELECT count(*) FROM briefs b WHERE b.channel_id=c.id AND b.deleted_at IS NULL) AS brief_count,
      (SELECT count(*) FROM runs r WHERE r.channel_id=c.id) AS run_count,
      (SELECT count(*) FROM channel_subscriptions s WHERE s.channel_id=c.id) AS subscriber_count
    FROM channels c WHERE c.deleted_at IS NULL ${publishedFilter ? "AND c.published=?" : ""} ${q ? "AND c.name LIKE ?" : ""} ORDER BY c.created_at DESC`,
    ...(publishedFilter ? [publishedFilter === "published" ? 1 : 0] : []),
    ...(q ? [`%${q}%`] : []));
  const users = ctx.all("SELECT id,name FROM users WHERE password_hash IS NOT NULL AND deleted_at IS NULL ORDER BY created_at");
  // 只列出「可用」连接器（未移除且已启用）：下拉里出现一个选了就会被拒的选项，
  // 等于把服务端校验错误变成用户看不见的陷阱。
  const connectors = listCollectorSkills(ctx.db).map(s=>({...s,kind:"Skill"}));
  // 失效引用要能报出名字（而不是一串 UUID）：这里连带已停用/已移除的也查出来只作显示用。
  const knownConnectorNames = Object.fromEntries(ctx.all("SELECT id,name FROM connectors").map(row => [row.id, row.name]));

  const body = `
    ${flashes(ok, bad)}
    <form method="get" action="/admin/channels" class="list-tools" role="search">
      <input class="inp" type="search" name="q" value="${esc(q)}" placeholder="按名称搜索频道" aria-label="按名称搜索频道">
      <button class="btn">搜索</button>
      <span class="filter-chips">
        <a class="fchip" href="${chipHref("")}"${publishedFilter === "" ? ' aria-current="true"' : ""}>全部</a>
        <a class="fchip" href="${chipHref("published")}"${publishedFilter === "published" ? ' aria-current="true"' : ""}>已公开</a>
        <a class="fchip" href="${chipHref("private")}"${publishedFilter === "private" ? ' aria-current="true"' : ""}>私有</a>
      </span>
    </form>
    <section class="card">
      <div class="card-head"><h2>频道列表</h2><span class="meta">${rows.length} 个</span></div>
      ${
        rows.length
          ? dataTable({
            columns: [
              { label: "名称", cell: c => `<a class="cell-link truncate" href="/admin/channels/${esc(c.id)}" title="${esc(c.name)}">${esc(c.name)}</a>` },
              { label: "类型", cell: c => `<span class="pill">${esc(CHANNEL_KIND_LABEL[c.kind] || c.kind)}</span>` },
              { label: "公开", cell: c => (c.published ? `<span class="badge ok">已公开</span>` : `<span class="badge neutral">私有</span>`) },
              { label: "订阅", cls: "num", cell: c => String(c.subscriber_count) },
              { label: "状态", cell: c => enabledBadge(c.enabled) },
              { label: "日报", cls: "num", cell: c => String(c.brief_count) },
              { label: "运行", cls: "num", cell: c => String(c.run_count) },
              { label: "最近更新", cls: "nowrap", cell: c => fmtTime(c.updated_at, { short: true }) },
              { label: "操作", cls: "nowrap", cell: c => `<span class="row-actions">
                <button type="button" class="btn sm quiet" data-modal-open="${esc(channelModalId(c.id))}">编辑</button>
                <button type="button" class="btn sm quiet" data-modal-open="modal-subs-${esc(c.id)}">订阅者</button>
                <button type="button" class="btn sm danger" data-modal-open="modal-del-${esc(c.id)}">删除</button>
              </span>` },
            ],
            rows,
            empty: emptyBlock("还没有频道", "点右上角新建一个。"),
          })
          : emptyBlock("还没有频道", "点右上角新建一个。")
      }
    </section>

    ${rows.map(c => channelEditorModal({ id: channelModalId(c.id), users, connectors, channel: c, timeZone: currentTimeZone(ctx), knownConnectorNames })).join("")}
    ${rows.map(c => subscribersModal(ctx, c)).join("")}
    ${rows.map(c => deleteChannelModal(c)).join("")}
    ${channelEditorModal({ id: "modal-channel-new", users, connectors, channel: null, timeZone: currentTimeZone(ctx), draft: draft?.modalId === "modal-channel-new" ? draft.values : null })}`;

  return pageShell(ctx, {
    active: "channels",
    title: "频道",
    eyebrow: "数据",
    description: "频道是一段提示词、一个口吻、一张时间表和一组连接器。",
    actions: users.length ? modalButton({ id: "modal-channel-new", label: "新建频道" }) : "",
    reopen: ctx.reopen || null,
    body,
  });
}


/* ------------------------------------------------------- 频道编辑器（共用） */

const channelModalId = id => `modal-ch-${id}`;
const WEEK = [["mon", "周一"], ["tue", "周二"], ["wed", "周三"], ["thu", "周四"], ["fri", "周五"], ["sat", "周六"], ["sun", "周日"]];

/** 新建与编辑共用的同一个表单：字段完全一致。 */
export function channelEditorModal({ id, users, connectors, channel = null, timeZone = "Asia/Shanghai", draft = null, knownConnectorNames = {} }) {
  const isNew = !channel;
  // 草稿优先：提交失败后回填用户刚填的内容。
  const schedule = draft?.schedule ?? (isNew ? {} : JSON.parse(channel.schedule_json || "{}"));
  // 只保留「界面上真的能看见」的连接器。
  //
  // 频道可能还挂着已被停用或已从代码移除的连接器：它们不在可选项里，画不出胶囊，
  // 但若照原样塞进隐藏字段，就会变成一个用户既看不见、又删不掉、还会让保存失败的幽灵。
  // 编辑器提交的内容必须与用户所见一致，所以这里先剔除。
  const selectableIds = new Set(connectors.map(c => c.id));
  const rawSelected = draft?.collectorSkillIds ?? (isNew ? [] : JSON.parse(channel.collector_skill_ids_json || "[]"));
  const staleSelected = rawSelected.filter(cid => !selectableIds.has(cid));
  // 提示里优先用名字，拿不到名字（实例已从代码删除）时只报数量，不把内部 UUID 摆给用户看。
  const staleNames = staleSelected
    .map(cid => knownConnectorNames[cid])
    .filter(Boolean);
  const selected = new Set(rawSelected.filter(cid => selectableIds.has(cid)));
  const kind = draft?.kind || channel?.kind || "channel";
  // 草稿不覆盖公开状态时沿用频道现值；新建默认私有。
  const published = draft?.published !== undefined ? draft.published === "1" : Boolean(channel?.published);
  const valueOf = (key, fallback) => draft ? (draft[key] ?? "") : fallback;

  // 闹钟式时间表：把 { mon: ["08:00"], ... } 折叠成「时间 + 重复星期」的提醒列表。
  // 同一天的多个时刻各自成条；提交时仍展开成 sched_<day> 隐藏字段，存储格式不变。
  const reminders = scheduleToReminders(schedule);
  const reminderRows = reminders.map((r, index) => reminderRow(r, index)).join("");

  const options = connectors.map(c => `<option value="${esc(c.id)}"${selected.has(c.id) ? " selected" : ""}>${esc(c.name)}（${esc(c.kind)}）</option>`).join("");

  return `<dialog class="modal modal-wide" id="${esc(id)}" aria-labelledby="${esc(id)}-title">
    <form method="post" action="${isNew ? "/admin/channels" : `/admin/channels/${esc(channel.id)}/edit`}" class="modal-form">
      <div class="modal-head">
        <h2 id="${esc(id)}-title">${isNew ? "新建频道" : `编辑频道 · ${esc(channel.name)}`}</h2>
        <button type="button" class="modal-close" data-modal-close aria-label="关闭">×</button>
      </div>
      <div class="modal-body">
        <div class="field-row">
          <div class="field"><label for="${esc(id)}-name">名称 <span class="req" aria-hidden="true">*</span></label><input class="inp" id="${esc(id)}-name" name="name" required value="${esc(valueOf("name", isNew ? "" : channel.name))}" placeholder="安全频道"></div>
          <div class="field"><label for="${esc(id)}-kind">类型</label>
            <select class="inp" id="${esc(id)}-kind" name="kind">
              ${CHANNEL_KINDS.map(k => `<option value="${k}"${kind === k ? " selected" : ""}>${CHANNEL_KIND_LABEL[k]}</option>`).join("")}
            </select>
          </div>
        </div>
        <div class="field"><label for="${esc(id)}-user">归属用户</label>
          <select class="inp" id="${esc(id)}-user" name="userId">
            ${users.map(u => `<option value="${esc(u.id)}"${(draft ? draft.userId === u.id : (!isNew && channel.user_id === u.id)) ? " selected" : ""}>${esc(u.name)}</option>`).join("")}
          </select>
          <span class="hint">保存后归属将实际转移，原归属者立即失去编辑和删除权限；不会自动订阅原归属者。公开频道可另行订阅，订阅者只能取消订阅，不能删除频道本身。</span>
        </div>
        <div class="field"><label for="${esc(id)}-prompt">提示词 <span class="req" aria-hidden="true">*</span></label><textarea class="inp" id="${esc(id)}-prompt" name="prompt" required placeholder="希望追踪什么信息？">${esc(valueOf("prompt", isNew ? "" : channel.prompt))}</textarea></div>
        <div class="field"><label for="${esc(id)}-tone">口吻（可选）</label><input class="inp" id="${esc(id)}-tone" name="tone" value="${esc(valueOf("tone", isNew ? "" : channel.tone))}" placeholder="冷静、具体"></div>
        <div class="field"><label for="${esc(id)}-published">公开状态</label>
          <select class="inp" id="${esc(id)}-published" name="published">
            <option value="0"${published ? "" : " selected"}>私有 · 只有归属者可见</option>
            <option value="1"${published ? " selected" : ""}>已公开 · 其他用户可以订阅</option>
          </select>
          <span class="hint">公开频道由服务端按上面的时间表统一产出一期日报，所有订阅者读同一份。</span>
        </div>
        <div class="field">
          <label for="${esc(id)}-connectors">连接器</label>
          <div class="connector-picker" data-connector-picker>
            <div class="chosen-tags" data-chosen>
              ${selected.size
                ? connectors.filter(c => selected.has(c.id)).map(c => connectorChip(c)).join("")
                : `<span class="meta" data-empty>未选择连接器</span>`}
            </div>
            <div class="picker-row">
              <button type="button" class="btn sm" data-connector-toggle aria-expanded="false" aria-controls="${esc(id)}-connector-menu">+ 添加连接器</button>
              <div class="picker-menu" id="${esc(id)}-connector-menu" data-connector-menu hidden>
                ${connectors.map(c => `<button type="button" class="picker-item${selected.has(c.id) ? " is-picked" : ""}" data-connector-pick="${esc(c.id)}" data-name="${esc(c.name)}" data-kind="${esc(c.kind)}"${selected.has(c.id) ? " disabled" : ""}>
                  <span class="truncate">${esc(c.name)}</span><span class="pill">${esc(c.kind)}</span>
                </button>`).join("") || `<div class="picker-empty">没有可用连接器</div>`}
              </div>
            </div>
            <div class="connector-hidden" data-connector-hidden>
              ${[...selected].map(cid => `<input type="hidden" name="collectorSkillIds" value="${esc(cid)}">`).join("")}
            </div>
          </div>
          ${staleSelected.length
            ? `<div class="note warn">这个频道还引用着 ${staleSelected.length} 个已停用或已移除的连接器${staleNames.length ? `（${esc(staleNames.join("、"))}）` : ""}。它们当前不可用；请重新选择已批准的连接器。旧连接器历史引用不会删除。</div>`
            : ""}
          <span class="hint">点「添加连接器」从下拉里挑选；点胶囊上的 × 移除。</span>
        </div>
        <div class="field">
          <label>采集时间（${esc(timeZone)}）</label>
          <div class="alarm" data-alarm>
            <div class="alarm-list" data-alarm-list>
              ${reminderRows || `<div class="alarm-empty" data-alarm-empty>还没有采集时间。选一个时间、勾选重复的星期，然后点添加。</div>`}
            </div>
            <div class="alarm-add">
              <input class="inp time" type="time" data-alarm-time aria-label="采集时间" value="">
              <div class="week-picker" data-week-picker role="group" aria-label="重复星期">
                ${WEEK.map(([key, label]) => `<button type="button" class="week-pill" data-week="${key}" aria-pressed="false">${label.replace("周", "")}</button>`).join("")}
              </div>
              <button type="button" class="btn sm accent" data-alarm-add>添加</button>
            </div>
            <div class="alarm-hidden" data-alarm-hidden></div>
          </div>
          <span class="hint">一次添加一条提醒：选好时间、点上要重复的星期（可多选），再点添加。留空表示不采集。</span>
        </div>
        ${`<div class="field"><label for="${esc(id)}-enabled">启用</label>
          <select class="inp" id="${esc(id)}-enabled" name="enabled"><option value="1"${(isNew ? selected.size>0 : channel.enabled) ? " selected" : ""}>启用</option><option value="0"${(isNew ? selected.size>0 : channel.enabled) ? "" : " selected"}>停用</option></select></div>`}
      </div>
      <div class="modal-foot">
        <button type="button" class="btn" data-modal-close>取消</button>
        <button class="btn primary">${isNew ? "创建频道" : "保存"}</button>
      </div>
    </form>
  </dialog>`;
}

/**
 * 把 `{ mon: ["08:00","20:00"], tue: ["08:00"] }` 折叠成「时间 + 重复星期」的提醒。
 *
 * 同一天同一时刻只算一条；相同时刻的不同星期合并成同一条提醒，
 * 这样 5 个工作日各一个 08:00 会显示成一条「08:00 · 周一至周五」，而不是五条。
 */
export function scheduleToReminders(schedule = {}) {
  const byTime = new Map();
  for (const [day, times] of Object.entries(schedule || {})) {
    if (!Array.isArray(times)) continue;
    for (const time of times) {
      if (!byTime.has(time)) byTime.set(time, new Set());
      byTime.get(time).add(day);
    }
  }
  return [...byTime.entries()]
    .map(([time, days]) => ({ time, days: WEEK.map(([key]) => key).filter(key => days.has(key)) }))
    .sort((a, b) => a.time.localeCompare(b.time));
}

/** 星期的展示文案：连续区间合并，如 周一至周五 / 周六、周日 / 每天。 */
export function weekdayLabel(days = []) {
  const order = WEEK.map(([key]) => key);
  const picked = order.filter(key => days.includes(key));
  if (picked.length === 0) return "不重复";
  if (picked.length === order.length) return "每天";
  const labels = WEEK.filter(([key]) => picked.includes(key)).map(([, label]) => label);

  // 找出最长的连续段；整段连续时用「X至Y」，否则用顿号列举。
  const indexes = picked.map(key => order.indexOf(key));
  const isContiguous = indexes.every((value, index) => index === 0 || value === indexes[index - 1] + 1);
  if (isContiguous && labels.length > 2) return `${labels[0]}至${labels[labels.length - 1]}`;
  return labels.join("、");
}

/** 一条提醒：显示时间与重复星期，带删除按钮；同时写入隐藏字段供提交。 */
function reminderRow(reminder, index) {
  const dayKeys = reminder.days;
  return `<div class="alarm-row" data-alarm-row data-time="${esc(reminder.time)}" data-days="${esc(dayKeys.join(","))}">
    <span class="alarm-time">${esc(reminder.time)}</span>
    <span class="alarm-days">${esc(weekdayLabel(dayKeys))}</span>
    <button type="button" class="time-remove" data-remove-reminder aria-label="删除这条采集时间">×</button>
    ${dayKeys.map(day => `<input type="hidden" name="sched_${esc(day)}" value="${esc(reminder.time)}">`).join("")}
  </div>`;
}

/** 已选连接器胶囊。 */
function connectorChip(connector) {
  return `<span class="connector-tag" data-connector-chip="${esc(connector.id)}">${esc(connector.name)}<span class="pill">${esc(connector.kind)}</span><button type="button" class="tag-remove" data-remove-connector="${esc(connector.id)}" aria-label="移除 ${esc(connector.name)}">×</button></span>`;
}

function channelTimeInput(day, value = "") {
  return `<span class="time-chip"><input class="inp time" type="time" name="sched_${day}" value="${esc(value)}"><button type="button" class="time-remove" data-remove-time="${esc(day)}" aria-label="删除">×</button></span>`;
}

function deleteChannelModal(c) {
  return `<dialog class="modal" id="modal-del-${esc(c.id)}" aria-labelledby="modal-del-${esc(c.id)}-title">
    <form method="post" action="/admin/channels/${esc(c.id)}/delete" class="modal-form">
      <div class="modal-head">
        <h2 id="modal-del-${esc(c.id)}-title">删除频道</h2>
        <button type="button" class="modal-close" data-modal-close aria-label="关闭">×</button>
      </div>
      <div class="modal-body">
        <p style="margin:0">确定要删除频道 <b>${esc(c.name)}</b> 吗？</p>
        <div class="note">该频道现有 <b>${c.brief_count}</b> 篇日报、<b>${c.run_count}</b> 次运行。删除后频道会从列表与手机端 API 消失，但运行、日报和素材记录会保留以便追溯。</div>
      </div>
      <div class="modal-foot">
        <button type="button" class="btn" data-modal-close>取消</button>
        <button class="btn danger">确认删除</button>
      </div>
    </form>
  </dialog>`;
}

/**
 * 删除日报的二次确认。
 *
 * 说清代价：这是软删除，正文与素材都还在，能在运行记录里追溯——
 * 否则用户会以为删掉就是销毁证据，反而不敢清理。
 */
function deleteBriefModal(b) {
  const safe = esc(b.id);
  return `<dialog class="modal" id="modal-brief-del-${safe}" aria-labelledby="modal-brief-del-${safe}-title">
    <form method="post" action="/admin/briefs/${safe}/delete" class="modal-form">
      <div class="modal-head">
        <h2 id="modal-brief-del-${safe}-title">删除日报</h2>
        <button type="button" class="modal-close" data-modal-close aria-label="关闭">×</button>
      </div>
      <div class="modal-body">
        <p style="margin:0">确定要删除这一期日报吗？</p>
        <div class="note"><b>${esc(b.title)}</b><br>删除后它会从日报列表、频道详情和手机端接口中消失；正文、素材引用与运行记录仍然保留，可以在运行记录里追溯。</div>
      </div>
      <div class="modal-foot">
        <button type="button" class="btn" data-modal-close>取消</button>
        <button class="btn danger">确认删除</button>
      </div>
    </form>
  </dialog>`;
}

/** 订阅者列表：公开频道产出一份日报，订阅者只是读，不改任何配置。
 *  只读弹窗，不放任何提交按钮——公开状态的切换只在频道详情页经确认执行，
 *  不放在查看弹窗里当主按钮。 */
export function subscribersModal(ctx, c) {
  const subs = ctx.all(
    `SELECT s.*, u.name FROM channel_subscriptions s JOIN users u ON u.id=s.user_id WHERE s.channel_id=? ORDER BY s.created_at`,
    c.id
  );
  const list = subs.length
    ? `<div class="rows">${subs.map(s => `<div class="row">
        <div class="t"><b class="truncate" title="${esc(s.name)}">${esc(s.name)}</b><small>订阅于 ${fmtTime(s.created_at)}</small></div>
        ${s.color ? `<span class="pill"><span class="dot" style="background:${esc(s.color)}"></span>${esc(s.color)}</span>` : `<span class="badge neutral">无颜色</span>`}
      </div>`).join("")}</div>`
    : emptyBlock("还没有订阅者", c.published ? "把频道公开后，其他用户就能订阅。" : "该频道当前是私有的，对非创建者不可见。");
  return modalView({
    id: `modal-subs-${c.id}`,
    title: `订阅者 · ${c.name}`,
    body: `
      <div class="note" style="margin-bottom:12px">${c.published ? "该频道已公开：服务端按创建者的时间表统一产出一期日报，全部订阅者读同一份。" : "该频道未公开：只有创建者可见，也不会出现在可订阅列表中。"}</div>
      <dl class="kv" style="margin-bottom:12px"><dt>订阅人数</dt><dd>${subs.length}</dd></dl>
      ${list}`,
  });
}

export function channelDetailPage(ctx, { channel, ok = "", bad = "", draft = null } = {}) {
  const allConnectors = listCollectorSkills(ctx.db,{includeUnavailable:true}).map(s=>({...s,kind:"Skill"}));
  const enabledIds = new Set(JSON.parse(channel.collector_skill_ids_json || "[]"));
  const runs = ctx.all(`SELECT * FROM runs WHERE channel_id=? ORDER BY created_at DESC LIMIT 10`, channel.id);
  const briefs = ctx.all(`SELECT * FROM briefs WHERE channel_id=? AND deleted_at IS NULL ORDER BY created_at DESC LIMIT 10`, channel.id);
  const schedule = JSON.parse(channel.schedule_json || "{}");
  const dayNames = [["mon", "周一"], ["tue", "周二"], ["wed", "周三"], ["thu", "周四"], ["fri", "周五"], ["sat", "周六"], ["sun", "周日"]];
  const busy = runs.some(r => ["queued", "collecting", "writing"].includes(r.state));
  const users = ctx.all("SELECT id,name FROM users WHERE password_hash IS NOT NULL AND deleted_at IS NULL ORDER BY created_at");
  // 与列表页同一口径：已停用的连接器不能出现在编辑器里，否则选择一个已停用的来源会保存失败。
  const selectable = allConnectors.filter(row => row.available);
  const knownConnectorNames = Object.fromEntries(allConnectors.map(row => [row.id, row.name]));

  const scheduleText = dayNames
    .filter(([k]) => Array.isArray(schedule[k]) && schedule[k].length)
    .map(([k, label]) => `${label} ${schedule[k].join(" / ")}`)
    .join("，") || "未设置时间表";

  const editModalId = channelModalId(channel.id);
  const subscriberCount = ctx.get("SELECT count(*) AS c FROM channel_subscriptions WHERE channel_id=?", channel.id).c;
  // 公开状态只由管理员切换；订阅者数量不影响调度。切换前二次确认：
  // 取消公开会让全部订阅者立即看不到这个频道。
  const publishForm = `<form method="post" action="/admin/channels/${esc(channel.id)}/publish" style="display:inline" onsubmit="return confirm('${channel.published ? "确定要取消公开吗？订阅者将立即看不到这个频道。" : "确定要公开吗？其他用户将可以订阅这个频道。"}')">
      <input type="hidden" name="published" value="${channel.published ? "0" : "1"}">
      <button class="btn sm">${channel.published ? "取消公开" : "设为公开"}</button>
    </form>`;

  const body = `
    ${flashes(ok, bad)}
    <div class="cols-main">
      <div class="stack">
        <section class="card">
          <div class="card-head"><h2>最近运行</h2><span class="meta">${busy ? "有运行进行中" : "空闲"}</span></div>
          ${
            dataTable({
              columns: [
                { label: "状态", cell: r => stateBadge(r.state) },
                { label: "触发", cell: r => `<span class="pill">${esc(triggerLabel(r.trigger))}</span>` },
                { label: "开始", cls: "nowrap", cell: r => fmtTime(r.started_at) },
                { label: "结束", cls: "nowrap", cell: r => fmtTime(r.finished_at) },
                { label: "操作", cell: r => `<a class="btn sm quiet" href="/admin/runs/${esc(r.id)}">详情</a>` },
              ],
              rows: runs,
              empty: emptyBlock("这个频道还没有运行过"),
            })
          }
        </section>

        <section class="card">
          <div class="card-head"><h2>已发布日报</h2><span class="meta">${briefs.length} 份（近 10）</span></div>
          ${
            briefs.length
              ? `<div class="rows">${briefs.map(b => `<div class="row">
                  <div class="t"><b class="truncate" title="${esc(b.title)}">${esc(b.title)}</b><small>${fmtTime(b.created_at)}</small></div>
                  <a class="btn sm" href="/admin/briefs/${esc(b.id)}">阅读</a>
                </div>`).join("")}</div>`
              : emptyBlock("还没有日报")
          }
        </section>
      </div>

      <div class="stack">
        <section class="card">
          <div class="card-head"><h2>配置</h2><span class="row-actions"><button type="button" class="btn sm" data-modal-open="${esc(editModalId)}"${busy ? " disabled" : ""}>编辑</button>${publishForm}</span></div>
          <div class="card-body">
            <dl class="kv">
              <dt>频道 ID</dt><dd>${idCell(channel.id, 12)}</dd>
              <dt>类型</dt><dd><span class="pill">${esc(CHANNEL_KIND_LABEL[channel.kind] || channel.kind)}</span></dd>
              <dt>公开</dt><dd>${channel.published ? `<span class="badge ok">已公开</span>` : `<span class="badge neutral">私有</span>`}</dd>
              <dt>订阅者</dt><dd>${subscriberCount} 人</dd>
              <dt>状态</dt><dd>${enabledBadge(channel.enabled)}</dd>
              <dt>时间表</dt><dd>${esc(scheduleText)}</dd>
              <dt>时区</dt><dd>${esc(ctx.get("SELECT value FROM admin_settings WHERE key='timeZone'")?.value || "Asia/Shanghai")}</dd>
              <dt>连接器</dt><dd>${[...enabledIds].length ? [...enabledIds].map(id => {
                  const row = allConnectors.find(c => c.id === id);
                  if (!row) return `<span class="pill">${esc(id.slice(0, 8))}（未知）</span>`;
                  return !row.available
                    ? `<span class="badge warn">${esc(row.name)} · ${esc(row.message||'不可用')}</span>`
                    : `<span class="pill">${esc(row.name)}</span>`;
                }).join(" ") : "未启用"}</dd>
              ${JSON.parse(channel.connector_ids_json||'[]').length?`<dt>历史来源（只读）</dt><dd>${JSON.parse(channel.connector_ids_json||'[]').map(id=>esc(ctx.get('SELECT name FROM connectors WHERE id=?',id)?.name||'历史来源')).join('、')} · 已退出执行</dd>`:''}
              <dt>创建</dt><dd>${fmtTime(channel.created_at)}</dd>
            </dl>
            <div class="form-actions" style="margin-top:16px;justify-content:flex-start">
              <form method="post" action="/admin/channels/${esc(channel.id)}/run"><button class="btn accent sm" ${busy ? "disabled" : ""}>立即运行一期</button></form>
            </div>
            ${channel.collection_paused_reason ? `<div class="note warn" style="margin-top:12px">采集已暂停：${esc(channel.collection_paused_reason)}。请绑定已批准的连接器后手动启用。历史来源和日报保留。</div>`:""}
            ${busy ? `<div class="note" style="margin-top:12px">运行进行中，频道暂时不可编辑。</div>` : ""}
          </div>
        </section>

        <section class="card">
          <div class="card-head"><h2>提示词与口吻</h2></div>
          <div class="card-body">
            <dl class="kv">
              <dt>提示词</dt><dd style="white-space:pre-wrap">${esc(channel.prompt)}</dd>
              <dt>口吻</dt><dd>${esc(channel.tone || "—")}</dd>
            </dl>
          </div>
        </section>
      </div>
    </div>

    ${channelEditorModal({ id: editModalId, users, connectors: selectable, channel, timeZone: currentTimeZone(ctx), draft: draft?.modalId === editModalId ? draft.values : null, knownConnectorNames })}`;

  return pageShell(ctx, {
    active: "channels",
    title: channel.name,
    eyebrow: "频道详情",
    description: channel.prompt.slice(0, 130),
    crumbs: `<a href="/admin/channels">频道</a> <span>/</span> <span>${esc(channel.name)}</span>`,
    reopen: ctx.reopen || null,
    body,
  });
}

/* ------------------------------------------------------------------ users */

/**
 * 邀请码页。
 *
 * 未使用的码可以在列表里随时查看完整码值并复制（2026-12-03 上线 blocker 第 7 项的决定，
 * 覆盖 capability spec 里“完整码只显示一次、列表只给前缀”的原规则）；
 * 已使用 / 已作废的仍只显示前缀；审计日志仍只记前缀。
 */
export function invitesPage(ctx, { ok = "", bad = "", freshCode = null, tiers = [] } = {}) {
  const rows = listInvites(ctx.db);
  const stats = inviteStats(ctx.db);

  const statusBadge = status => {
    if (status === "used") return `<span class="badge ok">已使用</span>`;
    if (status === "revoked") return `<span class="badge bad">已作废</span>`;
    return `<span class="badge live">未使用</span>`;
  };

  // 完整码值只对未使用的码返回；已使用/已作废的查不到（也不该查到）。
  const fullCodeOf = i => (i.status === "unused" ? ctx.get("SELECT code FROM invites WHERE id=?", i.id)?.code || "" : "");

  const body = `
    ${flashes(ok, bad)}
    ${freshCode
      ? `<section class="card" style="margin-bottom:16px;border-color:#bbf7d0">
          <div class="card-head" style="background:var(--positive-soft);border-color:#bbf7d0"><h2>新邀请码 · 只显示这一次</h2></div>
          <div class="card-pad">
            <div class="invite-code mono" data-fresh-code>${esc(freshCode)}</div>
            <div style="margin-top:8px"><button type="button" class="btn sm" data-copy="${esc(freshCode)}">复制完整码值</button></div>
            <div class="note" style="margin-top:12px">把它发给要注册的人。严格一次性、永久有效；使用后立即失效。未使用的码也可以随时在下面列表里查看完整码值。</div>
          </div>
        </section>`
      : ""}

    <div class="stack">
      <section class="card">
        <div class="card-head"><h2>邀请码</h2><span class="meta">${stats.total} 个 · 未使用 ${stats.unused}</span></div>
        ${dataTable({
          columns: [
            { label: "码值", cls: "mono", cell: i => {
                if (i.status !== "unused") return `<span title="已使用/已作废的码只显示前缀">${esc(i.prefix)}…</span>`;
                const code = fullCodeOf(i);
                return code ? `<span class="cell-id"><span>${esc(code)}</span><button type="button" class="copy-btn" data-copy="${esc(code)}" aria-label="复制完整码值">复制</button></span>` : `<span>${esc(i.prefix)}…</span>`;
              } },
            { label: "档位", cell: i => `<span class="pill">${esc(i.tierLabel || i.tier)}</span>` },
            { label: "状态", cell: i => statusBadge(i.status) },
            { label: "使用者", optional: true, cell: i => (i.usedBy ? esc(i.usedBy) : `<span class="meta">—</span>`) },
            { label: "使用时间", cls: "nowrap", optional: true, cell: i => (i.usedAt ? fmtTime(i.usedAt) : `<span class="meta">—</span>`) },
            { label: "创建", cls: "nowrap", optional: true, cell: i => fmtTime(i.createdAt, { short: true }) },
            { label: "操作", cls: "nowrap", cell: i => (i.status === "unused"
                ? `<button type="button" class="btn sm danger" data-modal-open="modal-invite-revoke-${esc(i.id)}">作废</button>`
                : `<span class="meta">—</span>`) },
          ],
          rows,
          empty: emptyBlock("还没有邀请码", "点右上角「生成邀请码」，选一个档位。"),
        })}
      </section>

      ${rows.filter(i => i.status === "unused").map(i => modal({
        id: `modal-invite-revoke-${i.id}`,
        title: "作废邀请码",
        submitLabel: "确认作废",
        submitVariant: "danger",
        formAction: `/admin/invites/${i.id}/revoke`,
        body: `<p style="margin:0">确定要作废邀请码 <b class="mono">${esc(i.prefix)}…</b>（${esc(i.tierLabel || i.tier)}档）吗？</p>
          <div class="note">作废后这个码无法恢复，用它注册会被拒绝；审计日志会留下一条记录。</div>`,
      })).join("")}

      ${modal({
        id: "modal-invite",
        title: "生成邀请码",
        submitLabel: "生成",
        formAction: "/admin/invites",
        body: `<div class="field"><label for="inv-tier">绑定档位</label>
            <select class="inp" id="inv-tier" name="tier">
              ${tiers.map(t => `<option value="${esc(t.id)}">${esc(t.label)}（${t.channelLimit === null ? "不限" : t.channelLimit + " 条"}）</option>`).join("")}
            </select>
            <span class="hint">用这个码注册的账号会得到所选档位。不能生成管理员码。</span>
          </div>
          <div class="field"><label for="inv-note">备注（可选）</label><input class="inp" id="inv-note" name="note" placeholder="例如：给老王"></div>
          <div class="note">邀请码严格一次性、永久有效；未使用的码可以在列表里随时查看完整码值并复制。</div>`,
      })}
    </div>`;
  return pageShell(ctx, {
    active: "invites",
    title: "邀请码",
    eyebrow: "Access",
    description: "邀请码用于客户端自助注册。每个码严格一次性、永久有效，并绑定一个档位；未使用的码可在列表里查看完整码值。",
    actions: tiers.length ? modalButton({ id: "modal-invite", label: "生成邀请码" }) : "",
    body,
  });
}

export function usersPage(ctx, { ok = "", bad = "", created = null, draft = null, tiers = [], query = {} } = {}) {
  const q = String(query.q || "").trim();
  // 频道数按配额口径统计：只算未删除的自有频道，与 plans.mjs 的判定保持一致。
  const rows = ctx.all(`SELECT u.id, u.name, u.email, u.tier, u.created_at, u.last_login_at, u.deleted_at,
      (u.password_hash IS NOT NULL) AS has_password,
      (SELECT count(*) FROM channels c WHERE c.user_id=u.id AND c.deleted_at IS NULL) AS channel_count
    FROM users u ${q ? "WHERE (u.name LIKE ? OR u.email LIKE ?)" : ""} ORDER BY (u.deleted_at IS NOT NULL), u.created_at DESC`,
    ...(q ? [`%${q}%`, `%${q}%`] : []));
  // 最后一个管理员不可删除（服务端 softDeleteUser 同样会拦，这里先在界面上说明）。
  const adminCount = ctx.get("SELECT count(*) c FROM users WHERE tier='admin' AND deleted_at IS NULL").c;
  const isSelf = u => ctx.user && ctx.user.id === u.id;
  const isLastAdmin = u => u.tier === "admin" && adminCount <= 1;
  const body = `
    ${flashes(ok, bad)}
    ${
      created
        ? `<section class="card" style="margin-bottom:16px;border-color:#bbf7d0">
            <div class="card-head" style="background:var(--positive-soft);border-color:#bbf7d0"><h2>新用户已创建 · Token 只显示一次</h2></div>
            <div class="card-pad">
              <dl class="kv"><dt>用户</dt><dd>${esc(created.name)}</dd></dl>
              <div class="note" style="margin-top:12px">手机端用同一套账号密码登录 <code>POST /api/v1/login</code> 换取会话凭证，无需另外分发 Token。密码已用 bcrypt 哈希保存，创建后无法查看。</div>
            </div>
          </section>`
        : ""
    }
    <form method="get" action="/admin/users" class="list-tools" role="search">
      <input class="inp" type="search" name="q" value="${esc(q)}" placeholder="按用户名或邮箱搜索" aria-label="按用户名或邮箱搜索">
      <button class="btn">搜索</button>
    </form>
    <div class="stack">
      <section class="card">
        <div class="card-head"><h2>用户</h2><span class="meta">${rows.length} 个</span></div>
        ${dataTable({
          columns: [
            { label: "用户", cell: u => `<span class="cell-id"><span class="avatar">${initials(u.name)}</span><b title="${esc(u.name)}"${u.deleted_at ? ' style="color:var(--muted-2)"' : ""}>${esc(u.name)}</b></span>${u.deleted_at ? ` <span class="badge bad">已删除</span>` : ""}${isSelf(u) ? ` <span class="badge live">当前账号</span>` : ""}` },
            { label: "邮箱", cls: "mono", optional: true, cell: u => (u.email ? esc(u.email) : `<span class="meta">—</span>`) },
            { label: "档位", cell: u => {
                const tier = u.tier || "free";
                const cls = tier === "admin" ? "live" : (tier === "pro" ? "ok" : "neutral");
                return `<span class="badge ${cls}">${esc(tier)}</span>`;
              } },
            { label: "后台登录", cell: u => (u.has_password ? `<span class="badge ok">已设置密码</span>` : `<span class="badge neutral">未设密码</span>`) },
            { label: "最近登录", cls: "nowrap", optional: true, cell: u => (u.last_login_at ? fmtTime(u.last_login_at) : "—") },
            { label: "频道", cls: "num", cell: u => String(u.channel_count) },
            { label: "注册", cls: "nowrap", cell: u => fmtTime(u.created_at, { short: true }) },
            { label: "操作", cls: "nowrap", cell: u => (u.deleted_at
                ? `<form method="post" action="/admin/users/${esc(u.id)}/restore" style="display:inline">
                     <button class="btn sm">恢复</button>
                   </form>`
                : `<span class="row-actions">
                     <button type="button" class="btn sm" data-modal-open="modal-user-tier-${esc(u.id)}">编辑档位</button>
                     ${isSelf(u)
                       ? `<span class="meta" title="不能删除当前登录的账号">不可删除</span>`
                       : isLastAdmin(u)
                         ? `<span class="meta" title="最后一个管理员，不可删除">不可删除</span>`
                         : `<button type="button" class="btn sm danger" data-modal-open="modal-user-del-${esc(u.id)}">删除</button>`}
                   </span>`) },
          ],
          rows,
          empty: emptyBlock("还没有用户"),
        })}
      </section>

      ${rows.filter(u => !u.deleted_at).map(u => modal({
        id: `modal-user-tier-${u.id}`,
        title: `编辑档位 · ${u.name}`,
        submitLabel: "保存",
        formAction: `/admin/users/${u.id}/tier`,
        body: `<div class="field"><label for="tier-${esc(u.id)}">档位</label>
            <select class="inp" id="tier-${esc(u.id)}" name="tier">
              ${tiers.map(t => `<option value="${esc(t.id)}"${(u.tier || "free") === t.id ? " selected" : ""}>${esc(t.label)}（${t.channelLimit === null ? "不限" : t.channelLimit + " 条"}）</option>`).join("")}
            </select>
            <span class="hint">改动立即生效，无需对方重新登录，并记入审计。档位决定自建频道上限、Ask 与日报配图；admin 不限。</span>
          </div>`,
      })).join("")}

      ${modal({
        id: "modal-user",
        title: "创建用户",
        submitLabel: "创建账号",
        formAction: "/admin/users",
        body: `<div class="field"><label for="u-name">用户名 <span class="req" aria-hidden="true">*</span></label><input class="inp" id="u-name" name="name" required placeholder="例如：admin" value="${esc(draft?.values?.name || "")}"></div>
          <div class="field"><label for="u-pass">初始密码 <span class="req" aria-hidden="true">*</span></label><input class="inp" id="u-pass" name="password" type="password" minlength="8" required autocomplete="new-password" placeholder="至少 8 位"><span class="hint">密码以 bcrypt 哈希保存，创建后无法查看。</span></div>
          <div class="note">只有设置了密码的用户才能登录管理后台。</div>`,
      })}

      ${rows.filter(u => !u.deleted_at && !isSelf(u) && !isLastAdmin(u)).map(u => `<dialog class="modal" id="modal-user-del-${esc(u.id)}" aria-labelledby="modal-user-del-${esc(u.id)}-title">
        <form method="post" action="/admin/users/${esc(u.id)}/delete" class="modal-form">
          <div class="modal-head">
            <h2 id="modal-user-del-${esc(u.id)}-title">删除用户</h2>
            <button type="button" class="modal-close" data-modal-close aria-label="关闭">×</button>
          </div>
          <div class="modal-body">
            <p style="margin:0">确定要删除用户 <b>${esc(u.name)}</b> 吗？</p>
            <div class="note">该用户名下有 <b>${u.channel_count}</b> 个频道。删除后它将无法登录，会话立即失效，并从用户列表中移出；<b>但频道、日报、素材与运行记录全部保留</b>，随时可以恢复。</div>
          </div>
          <div class="modal-foot">
            <button type="button" class="btn" data-modal-close>取消</button>
            <button class="btn danger">确认删除</button>
          </div>
        </form>
      </dialog>`).join("")}

      ${modal({
        id: "modal-reset-password",
        title: "重置密码",
        submitLabel: "重置密码",
        formAction: "/admin/users/password",
        body: `<div class="field"><label for="rp-name">用户名</label><input class="inp" id="rp-name" name="name" required placeholder="已存在的用户名" value="${esc(draft?.modalId === "modal-reset-password" ? (draft.values?.name || "") : "")}"></div>
          <div class="field"><label for="rp-pass">新密码</label><input class="inp" id="rp-pass" name="password" type="password" minlength="8" required autocomplete="new-password" placeholder="至少 8 位"></div>`,
      })}
    </div>`;
  return pageShell(ctx, {
    active: "users",
    title: "用户",
    eyebrow: "Governance",
    description: "每个用户拥有独立的频道与档位。档位决定自建频道上限、Ask 与日报配图；admin 不受限制。",
    body,
    actions: `${modalButton({ id: "modal-user", label: "创建用户" })}${modalButton({ id: "modal-reset-password", label: "重置密码", variant: "btn" })}`,
    reopen: ctx.reopen || null,
  });
}

/* ------------------------------------------------------------------ presets */

// 预设页已下线：订阅是关系而不是频道类型。保留这个导出只是为了让旧的导入不要炸，
// 实际路由已重定向到频道页。
export function presetsPage() {
  throw new Error("预设页已下线；公开状态与订阅者在频道页管理");
}

/* ------------------------------------------------------------------ pending */

export function pendingPage(ctx, { ok = "", bad = "" } = {}) {
  const rows = ctx.all("SELECT * FROM pending_changes ORDER BY created_at DESC");
  const body = `
    ${flashes(ok, bad)}
    <section class="card">
      <div class="card-head"><h2>待确认变更</h2><span class="meta">${ctx.counts.pending} 个待处理</span></div>
      ${
        rows.length
          ? `<div class="rows">${rows.map(p => {
              const channel = ctx.get("SELECT name FROM channels WHERE id=?", p.channel_id);
              const statusLabel = { pending: "待确认", applied: "已应用", rejected: "已拒绝" }[p.status] || p.status;
              return `<div class="row">
                <div class="t">
                  <b>${esc(channel?.name || p.channel_id)}</b>
                  <small class="mono">${esc(p.patch_json.slice(0, 120))}</small>
                </div>
                <div style="display:flex;gap:6px;align-items:center">
                  <span class="badge ${p.status === "pending" ? "warn" : p.status === "applied" ? "ok" : "neutral"}">${esc(statusLabel)}</span>
                  ${p.status === "pending"
                    ? `<form method="post" action="/admin/pending/${esc(p.id)}/approve"><button class="btn sm">批准</button></form>
                       <form method="post" action="/admin/pending/${esc(p.id)}/reject"><button class="btn sm danger">拒绝</button></form>`
                    : ""}
                </div>
              </div>`;
            }).join("")}</div>`
          : emptyBlock("没有待确认变更", "来自对话的配置修改会先进入这里。")
      }
    </section>`;
  return pageShell(ctx, {
    active: "pending",
    title: "待确认变更",
    eyebrow: "Governance",
    description: "对话中提出的配置修改必须由管理员确认后才落库。",
    body,
  });
}

/* -------------------------------------------------------------------- audit */

export function auditPage(ctx, { query = {} } = {}) {
  const q = String(query.q || "").trim();
  const page = pageFromQuery(query);
  const perPage = 50;
  const where = q ? `WHERE (a.action LIKE ? OR a.entity_type LIKE ? OR a.entity_id LIKE ?)` : "";
  const args = q ? [`%${q}%`, `%${q}%`, `%${q}%`] : [];
  const total = ctx.get(`SELECT count(*) c FROM audit_log a ${where}`, ...args).c;
  const rows = ctx.all(`SELECT a.*, u.name AS user_name FROM audit_log a LEFT JOIN users u ON u.id=a.user_id ${where} ORDER BY a.id DESC LIMIT ? OFFSET ?`, ...args, perPage, (page - 1) * perPage);
  const body = `
    <form method="get" action="/admin/audit" class="list-tools" role="search">
      <input class="inp" type="search" name="q" value="${esc(q)}" placeholder="按动作、实体或 ID 搜索" aria-label="搜索审计日志">
      <button class="btn">搜索</button>
    </form>
    <section class="card">
      <div class="card-head"><h2>审计日志</h2><span class="meta">共 ${total} 条</span></div>
      ${dataTable({
        columns: [
          { label: "动作", cell: a => `<b>${esc(a.action)}</b>` },
          { label: "操作人", cell: a => (a.user_name ? esc(a.user_name) : `<span class="meta">系统</span>`) },
          { label: "实体", cell: a => `<span class="pill">${esc(a.entity_type)}</span>` },
          { label: "实体 ID", cell: a => (a.entity_id ? idCell(a.entity_id, 12) : "—") },
          { label: "时间", cls: "nowrap", cell: a => fmtTime(a.created_at) },
        ],
        rows,
        empty: emptyBlock("还没有审计记录"),
      }) + pageNav({ page, total, perPage, basePath: "/admin/audit", params: q ? { q } : {} })}
    </section>`;
  return pageShell(ctx, {
    active: "audit",
    title: "审计",
    eyebrow: "Governance",
    description: "所有管理动作都会留下记录。",
    body,
  });
}

/* ----------------------------------------------------------------- settings */

export function settingsPage(ctx, { ok = "", bad = "", mail = null, captcha = null, requireInvite = true } = {}) {
  const settingsModel = ctx.db
    ? modelConfigForDisplay(ctx.db)
    : { protocol: process.env.LLM_PROTOCOL === "anthropic" ? "anthropic" : "openai-compatible", model: process.env.LLM_MODEL || "—", source: "env" };
  // 密钥缺失时两个表单都存不了：与其让用户填完一整张表才失败，不如一进页面就说清楚。
  const secretMissing = !process.env.REACH_CREDENTIAL_KEY;
  const get = (key, fallback) => {
    const row = ctx.get("SELECT value FROM admin_settings WHERE key=?", key);
    return row ? Number(row.value) || fallback : fallback;
  };
  const maxTotal = get("maxTotal", 8);
  const maxCollectors = get("maxCollectors", 4);
  const timeZone = ctx.get("SELECT value FROM admin_settings WHERE key='timeZone'")?.value || "Asia/Shanghai";
  const tzOptions = ["Asia/Shanghai", "Asia/Tokyo", "Asia/Hong_Kong", "Asia/Taipei", "Asia/Singapore", "UTC", "Europe/London", "Europe/Paris", "America/New_York", "America/Los_Angeles", "Australia/Sydney"];
  const tzSuggestions = [...new Set([timeZone, ...tzOptions])].map(z => `<option value="${esc(z)}"></option>`).join("");
  const body = `
    ${flashes(ok, bad)}
    ${secretMissing ? `<section class="card" style="margin-bottom:16px;border-color:#fecaca">
      <div class="card-head" style="background:var(--negative-soft);border-color:#fecaca"><h2>加密密钥未配置</h2></div>
      <div class="card-pad">
        <div class="note">服务没有 <code>REACH_CREDENTIAL_KEY</code>，因此下面两张卡片的密码与 secret <b>无论填什么都会保存失败</b>；连接器凭据同理。</div>
        <div class="note" style="margin-top:10px">在 <code>/etc/reach-news/env</code> 里加一行，然后重启服务：<br><code class="mono">REACH_CREDENTIAL_KEY=$(openssl rand -hex 32)</code></div>
      </div>
    </section>` : ""}
    <div class="cols-2 cols-top">
      <section class="card">
        <div class="card-head"><h2>并发与运行配置</h2></div>
        <div class="card-pad">
          <form method="post" action="/admin/settings" class="form">
            <div class="field-row">
              <div class="field"><label for="st-total">Agent 总并发</label><input class="inp" id="st-total" name="maxTotal" type="number" min="1" max="64" value="${maxTotal}"><span class="hint">采集 + 生成 + Ask 的 agent 总数上限。</span></div>
              <div class="field"><label for="st-col">采集并发</label><input class="inp" id="st-col" name="maxCollectors" type="number" min="1" max="32" value="${maxCollectors}"><span class="hint">同时运行的采集子 agent 上限。</span></div>
            </div>
            <div class="field">
              <label for="st-tz">时区</label>
              <input class="inp" id="st-tz" name="timeZone" list="st-tz-options" value="${esc(timeZone)}" required>
              <datalist id="st-tz-options">${tzSuggestions}</datalist>
              <span class="hint">可输入任意合法 IANA 时区名，列表仅为建议；决定采集时间表里的 HH:MM 按哪个时区解释。保存后调度下一轮即生效，无需重启。</span>
            </div>
            <div class="note">并发上限保存在数据库中，服务重启后生效；时区即时生效。都不会中断正在进行的运行。</div>
            <div class="field" style="margin-top:16px">
              <label for="st-invite">注册方式</label>
              <select class="inp" id="st-invite" name="requireInvite">
                <option value="1"${requireInvite ? " selected" : ""}>需要邀请码（仅持码者能注册）</option>
                <option value="0"${requireInvite ? "" : " selected"}>开放注册（通过人机验证与邮箱验证即可）</option>
              </select>
              <span class="hint">${requireInvite
                ? "当前需要邀请码。开放注册后，任何人通过人机验证与邮箱验证即可创建账号，新账号为 free 档。"
                : "当前开放注册。持有邀请码的渠道仍然可用，用码注册会得到该码绑定的档位。"}</span>
            </div>
            <button class="btn primary">保存配置</button>
          </form>
        </div>
      </section>

      <section class="card">
        <div class="card-head">
          <h2>邮件（SMTP）</h2>
          <span class="meta">${mail?.configured ? "已配置" : "未配置"}</span>
        </div>
        <div class="card-body">
          ${mail?.configured
            ? `<div class="note">已配置。注册时会要求邮箱验证码。</div>`
            : `<div class="note warn">未配置。此时注册不要求邮箱验证码——邮箱真实性暂无保障；找回密码也不可用。填好并测试通过后自动启用。</div>`}
          <form method="post" action="/admin/mail" class="form" style="margin-top:14px">
            <div class="field-row">
              <div class="field"><label for="m-host">SMTP 主机</label><input class="inp mono" id="m-host" name="host" value="${esc(mail?.host || "")}" placeholder="smtp.example.com" required></div>
              <div class="field"><label for="m-port">端口</label><input class="inp" id="m-port" name="port" type="number" min="1" max="65535" value="${esc(String(mail?.port || 587))}" required></div>
            </div>
            <div class="field-row">
              <div class="field"><label for="m-secure">加密方式</label>
                <select class="inp" id="m-secure" name="secure">
                  ${[["starttls","STARTTLS（通常 587）"],["tls","TLS（通常 465）"],["none","不加密（仅内网）"]].map(([v,l]) => `<option value="${v}"${(mail?.secure || "starttls") === v ? " selected" : ""}>${l}</option>`).join("")}
                </select>
              </div>
              <div class="field"><label for="m-user">用户名</label><input class="inp mono" id="m-user" name="user" value="${esc(mail?.user || "")}" placeholder="可选，通常是邮箱地址"></div>
            </div>
            <div class="field">
              <label for="m-pass">密码</label>
              <input class="inp mono" id="m-pass" name="password" type="password" autocomplete="off" value="" placeholder="${mail?.hasPassword ? "已配置，留空表示不修改" : "授权码或密码"}">
              <span class="hint">${mail?.hasPassword ? `当前已配置（${esc(mail.passwordMask)}），留空即保持不变。` : "加密存储，保存后只显示掩码。"}</span>
            </div>
            <div class="field-row">
              <div class="field"><label for="m-from">发件人地址</label><input class="inp mono" id="m-from" name="from" type="email" value="${esc(mail?.from || "")}" placeholder="noreply@example.com" required></div>
              <div class="field"><label for="m-fromname">发件人显示名</label><input class="inp" id="m-fromname" name="fromName" value="${esc(mail?.fromName || "")}" placeholder="Reach News"></div>
            </div>
            <button class="btn primary">保存邮件配置</button>
          </form>
          <form method="post" action="/admin/mail/test" class="form" style="margin-top:12px">
            <div class="field">
              <label for="m-testto">测试收件人</label>
              <input class="inp" id="m-testto" name="testTo" type="email" placeholder="you@example.com">
              <span class="hint">会真实发一封信，用来确认主机、端口、加密方式与凭据是否可用。</span>
            </div>
            <button class="btn">发送测试邮件</button>
          </form>
        </div>
      </section>

      <section class="card">
        <div class="card-head">
          <h2>人机验证（hCaptcha）</h2>
          <span class="meta">${captcha?.configured ? "已配置" : "未配置"}</span>
        </div>
        <div class="card-body">
          ${captcha?.configured
            ? `<div class="note">已配置。注册与找回密码会要求通过图形验证。</div>`
            : `<div class="note warn">未配置。此时不要求图形验证——注册接口没有防脚本能力。填好 site key 与 secret 后自动启用。</div>`}
          <form method="post" action="/admin/captcha" class="form" style="margin-top:14px">
            <div class="field"><label for="c-site">Site Key</label><input class="inp mono" id="c-site" name="siteKey" type="password" autocomplete="off" value="" placeholder="${captcha?.siteKey ? "已配置，留空表示不修改" : "hCaptcha site key"}"><span class="hint">${captcha?.siteKey ? "当前已配置，留空即保持不变；不会回显完整值。" : "保存后只显示掩码。"}</span></div>
            <div class="field">
              <label for="c-secret">Secret</label>
              <input class="inp mono" id="c-secret" name="secret" type="password" autocomplete="off" value="" placeholder="${captcha?.hasSecret ? "已配置，留空表示不修改" : "hCaptcha secret"}">
              <span class="hint">${captcha?.hasSecret ? `当前已配置（${esc(captcha.secretMask)}），留空即保持不变。` : "加密存储，保存后只显示掩码。"}</span>
            </div>
            <button class="btn primary">保存人机验证配置</button>
          </form>
        </div>
      </section>

      <section class="card">
        <div class="card-head"><h2>运行环境</h2></div>
        <div class="card-body">
          <dl class="kv">
            <dt>Node</dt><dd class="mono">${esc(process.version)}</dd>
            <dt>时区</dt><dd>${esc(ctx.get("SELECT value FROM admin_settings WHERE key='timeZone'")?.value || "Asia/Shanghai")}</dd>
            <dt>模型协议</dt><dd><span class="pill">${esc(settingsModel.protocol)}</span></dd>
            <dt>模型</dt><dd class="mono">${esc(settingsModel.model)}</dd>
            <dt>模型配置来源</dt><dd>${settingsModel.source === "admin" ? "后台配置" : "系统环境变量"}</dd>
          </dl>
        </div>
      </section>
    </div>`;
  return pageShell(ctx, {
    active: "settings",
    title: "设置",
    eyebrow: "Governance",
    description: "并发上限与运行环境概览。",
    body,
  });
}

/**
 * Agent 配置页：各角色展示当前生效与内置默认的业务提示词全文。
 * 空文本保存等同于恢复默认。
 */
export function agentsPage(ctx, { ok = "", bad = "" } = {}) {
  const rows = getAllAgentPrompts(ctx.db);
  const body = `
    ${flashes(ok, bad)}
    <div class="note" style="margin-bottom:16px">
      每个 agent 各有一段业务提示词。留空即使用内置默认；点「恢复默认」清空当前自定义。
      改动对之后领取的运行生效（Ask 包括批准/拒绝后恢复），不改变当前正在进行的模型调用。
      Ask 的数据权限、工具许可与授权暂停规则由运行时固定护栏执行，不可通过此页编辑或覆盖。
    </div>
    ${rows.map(item => `<section class="card" style="margin-bottom:16px">
      <div class="card-head">
        <h2>${esc(item.label)}</h2>
        <span class="meta">${item.custom ? `<span class="badge live">已自定义</span>` : `<span class="badge neutral">使用默认</span>`}</span>
      </div>
      <div class="card-pad">
        <p class="meta" style="margin:0 0 12px">${esc(item.hint)}</p>
        <form method="post" action="/admin/agents/${esc(item.role)}" class="form">
          <div class="field">
            <label for="ap-${esc(item.role)}">提示词（当前生效）</label>
            <textarea class="inp mono-prompt" id="ap-${esc(item.role)}" name="prompt" rows="12" spellcheck="false">${esc(item.prompt)}</textarea>
            <span class="hint">${item.role === "ask" ? "仅编辑 Ask 的业务表达与回答方式；不授予连接器、Skill 执行、Shell 或真实搜索能力，不替代可信 HTTP 授权决定。" : "占位符：<code>{{channel}}</code> 频道名、<code>{{prompt}}</code> 频道方向、<code>{{tone}}</code> 口吻、<code>{{skill}}</code> 连接器（仅采集 agent）。"}</span>
          </div>
          <div class="form-actions" style="justify-content:flex-start;gap:8px">
            <button class="btn primary">保存</button>
            ${item.custom ? `<button class="btn" formaction="/admin/agents/${esc(item.role)}/reset">恢复默认</button>` : ""}
          </div>
        </form>
        <details style="margin-top:16px"><summary>内置默认提示词（只读全文）</summary><pre class="skill-readonly">${esc(item.defaultPrompt)}</pre></details>
      </div>
    </section>`).join("")}`;
  return pageShell(ctx, {
    active: "agents",
    title: "Agent 配置",
    eyebrow: "配置",
    description: "主 agent 负责编排，采集 agent 负责抓取，写作 agent 负责成稿，Ask agent 负责私人问答。",
    body,
  });
}

/** 技能页：列表 + 编辑/新建 + zip 导入入口。 */
/**
 * 技能页。
 *
 * 技能只能通过上传 zip 创建——页面不提供手写的 SKILL.md 编辑器，
 * 因此这里没有编辑态，只有「列表 + 上传入口 + 只读查看」。
 *
 * 上传按项目既有约定放在弹窗里；列表页只留一个触发按钮，避免常驻表单挤占版面。
 */
export function skillsPage(ctx, { ok = "", bad = "", detail = null, connectorsOnly = false } = {}) {
  const rows = listSkills(ctx.db).filter(s=>!connectorsOnly||s.agents.includes("collector"));
  const basePath=connectorsOnly?"/admin/connectors":"/admin/skills";
  const agentLabel = { channel: "主", collector: "采集", writer: "写作" };

  const detailFiles = detail ? ctx.all("SELECT path, size, content FROM skill_files WHERE skill_id=? ORDER BY path", detail.id) : [];
  const permission=detail?collectorPermission(ctx.db,detail.id):null;
  const pkg=detail?collectorPackage(ctx.db,detail.id):null;
  const approvalPanel=detail?.agents.includes("collector")?`<section class="card" style="margin-bottom:16px">
    <div class="card-head"><h2>采集执行许可</h2><span class="badge ${permission.approved?"ok":"warn"}">${permission.approved?"本版本已批准":"需审查批准"}</span></div>
    <div class="card-pad">
      <div class="note">每个选中的 Skill 对应独立子采集 Agent。脚本可联网，只能在本任务目录工作。请审查整个包及辅助模块，更新包会撤销许可；不会自动恢复频道。</div>
      <form method="post" action="/admin/skills/${esc(detail.id)}/approve" class="form" style="margin-top:16px">
        <input type="hidden" name="version" value="${esc(pkg.version)}">
        <div class="field"><label>内容版本</label><div class="mono" style="overflow-wrap:anywhere">${esc(pkg.version)}</div></div>
        <div class="field"><label>允许执行的入口脚本</label>${pkg.files.filter(f=>isCollectorEntrypoint(f.path)).map(f=>`<label><input type="checkbox" name="scripts" value="${esc(f.path)}"${permission.approved&&permission.scripts.includes(f.path)?" checked":""}> ${esc(f.path)}</label>`).join("")||`<span class="meta">无 scripts/ 下的 .sh 入口脚本，不能批准采集执行；Python、Node、Go 入口不再支持。</span>`}</div>
        <div class="field"><label>允许注入的凭据键（空格或逗号分隔）</label><input class="inp" name="keys" value="${esc(permission.keys.join(", "))}" placeholder="API_TOKEN COOKIE"><span class="hint">仅声明许可键；凭据由每个用户在自己的客户端连接并填写，管理员不配置、不读取凭据值。</span></div>
        <button class="btn primary">批准当前版本与所选脚本</button>
      </form>
      <form method="post" action="/admin/skills/${esc(detail.id)}/revoke" style="margin-top:12px"><button class="btn danger">撤销执行许可并暂停相关频道</button></form>
      ${permission.approved?`<div class="note" style="margin-top:16px"><b>连接器凭据</b>：由每个用户在自己的客户端连接并填写，服务端按用户加密保存，只用于该用户自己的频道。管理员不填写、不读取凭据值。${(()=>{const usage=userConnectorCredentialUsage(ctx.db,detail.id);return usage.length?` 当前连接情况：${usage.map(u=>`${esc(u.key)} ${u.users} 位用户已连接`).join("，")}。`:""})()}</div>`:""}
    </div></section>`:"";
  const iconUrl=detail?collectorIconUrl(ctx.db,detail.id):null;
  const iconPanel=detail?.agents.includes('collector')?`<section class="card" style="margin-bottom:16px">
    <div class="card-head"><h2>连接器图标 · SVG</h2></div>
    <div class="card-pad"><div style="display:flex;align-items:center;gap:16px;margin-bottom:16px">
      ${iconUrl?`<img class="collector-icon" src="${esc(iconUrl)}" alt="${esc(detail.name)} 图标" width="48" height="48">`:`<span class="meta">未配置图标，客户端使用默认样式</span>`}
      <span class="hint">只作展示。更换图标不会改变 Skill 版本或脚本审批。</span></div>
      <form method="post" action="/admin/skills/${esc(detail.id)}/icon" enctype="multipart/form-data" class="form">
        <div class="field"><label for="collector-icon-file">上传 SVG 文件</label><input class="inp" id="collector-icon-file" name="icon" type="file" accept=".svg,image/svg+xml" required><span class="hint">不超过 64 KB，仅静态矢量图形；不支持脚本、事件、外部引用、内嵌图片或 CSS。</span></div>
        <button class="btn primary">保存 SVG 图标</button>
      </form>
      ${iconUrl?`<form method="post" action="/admin/skills/${esc(detail.id)}/icon/delete" style="margin-top:12px"><button class="btn danger">移除图标</button></form>`:''}
    </div></section>`:'';
  const detailPanel = detail ? `<section class="card">
      <div class="card-head">
        <h2>${esc(detail.name)}</h2>
        <span class="row-actions">
          ${detail.enabled ? `<span class="badge ok">启用</span>` : `<span class="badge neutral">停用</span>`}
          <a class="btn sm quiet" href="${basePath}">关闭</a>
        </span>
      </div>
      <div class="card-body">
        <dl class="kv">
          <dt>说明</dt><dd>${esc(detail.description)}</dd>
          <dt>生效 agent</dt><dd>
            <form method="post" action="/admin/skills/${esc(detail.id)}/agents" class="agents-form" data-skill-agents>
              <span class="week-picker" style="gap:6px">
                ${AGENT_ROLES.filter(role => role !== "ask").map(role => `<button type="button" class="week-pill is-wide${detail.agents.includes(role) ? " is-on" : ""}" data-skill-agent="${role}" aria-pressed="${detail.agents.includes(role) ? "true" : "false"}">${esc(agentLabel[role])}</button>`).join("")}
              </span>
              <span data-skill-agents-hidden>
                ${detail.agents.map(role => `<input type="hidden" name="agents" value="${esc(role)}">`).join("")}
              </span>
              <button class="btn sm quiet">保存范围</button>
            </form>
          </dd>
          <dt>来源</dt><dd><span class="pill">${esc(detail.source)}</span></dd>
          <dt>更新</dt><dd>${fmtTime(detail.updatedAt)}</dd>
        </dl>
        <div class="field" style="margin-top:16px">
          <label>正文（只读）</label>
          <pre class="skill-readonly">${esc(detail.body)}</pre>
        </div>
        ${detailFiles.length
          ? `<div class="field" style="margin-top:16px"><label>附属文件 ${detailFiles.length} 个</label>
              <div class="rows">${detailFiles.map(file => `<details><summary class="row"><span class="t"><b class="mono truncate">${esc(file.path)}</b></span><span class="meta">${file.size} B · 查看内容</span></summary><pre class="skill-readonly">${esc(file.content)}</pre></details>`).join("")}</div></div>`
          : `<div class="meta" style="margin-top:16px">这个技能没有附属文件。</div>`}
        <div class="note" style="margin-top:16px">技能内容只能通过上传同名 zip 更新；页面不提供在线编辑。</div>
      </div>
    </section>` : "";

  const attention = skill=>!skill.agents.length||!skill.enabled||(connectorsOnly&&!collectorSkillStatus(ctx.db,skill.id).available);
  const needsAttention = rows.some(attention);

  const listRows = rows.length
    ? `<div class="rows">${rows.map(skill => `<div class="row">
        <div class="t">
          <a class="cell-link truncate" href="${basePath}?view=${esc(skill.id)}" title="${esc(skill.name)}">${collectorIconUrl(ctx.db,skill.id)?`<img class="collector-icon" width="24" height="24" alt="" src="${esc(collectorIconUrl(ctx.db,skill.id))}"> `:""}${esc(skill.name)}</a>
          <small class="truncate" title="${esc(skill.description)}">${esc(skill.description)}</small>
        </div>
        <div class="row-actions">
          ${skill.agents.length
            ? skill.agents.map(a => `<span class="pill">${esc(agentLabel[a] || a)}</span>`).join("")
            : `<span class="badge neutral">未指定 agent</span>`}
          ${skill.enabled ? `<span class="badge ok">启用</span>` : `<span class="badge neutral">停用</span>`}
          ${connectorsOnly&&!collectorSkillStatus(ctx.db,skill.id).available?`<span class="badge warn">${esc(collectorSkillStatus(ctx.db,skill.id).message)}</span>`:""}
          <a class="btn sm" href="${basePath}?view=${esc(skill.id)}">查看详情</a>
          <form method="post" action="/admin/skills/${esc(skill.id)}/toggle" style="display:inline">
            <button class="btn sm quiet">${skill.enabled ? "停用" : "启用"}</button>
          </form>
          <form method="post" action="/admin/skills/${esc(skill.id)}/delete" style="display:inline"
                onsubmit="return confirm('${skill.agents.includes('collector')?'删除此连接器将停止采集，历史图标和日报引用保留。确定删除？':'删除此技能及附属文件，且不可恢复。确定删除？'}')">
            <button class="btn sm danger">删除</button>
          </form>
        </div>
      </div>`).join("")}</div>`
    : `<div class="empty-inline">
        <div class="empty-title">${connectorsOnly?"还没有连接器":"还没有技能"}</div>
        <div class="empty-sub">把 SKILL.md 与附属文件打成一个 zip，${connectorsOnly?"点右上角「上传连接器」导入，底层使用 Skill 包。":"点右上角「上传技能」导入。"}</div>
      </div>`;

  const body = `
    ${flashes(ok, bad)}
    ${detailPanel}
    ${iconPanel}
    ${approvalPanel}
    ${needsAttention ? `<div class="note" style="margin-bottom:12px">
      有 ${rows.filter(attention).length} 个${connectorsOnly?"连接器":"技能"}还没有生效：
      ${connectorsOnly?"进入详情启用，并审查批准当前包版本的入口脚本后，才可在频道中选择。更新包后需要重新批准。":"点技能名进入详情，指定生效到哪个 agent 并启用后，它才会进入对应 agent 的上下文。"}
    </div>` : ""}
    <section class="card">
      <div class="card-head">
        <h2>${connectorsOnly?"连接器":"技能"}</h2>
        <span class="meta">${rows.length} 个</span>
      </div>
      <div class="${rows.length ? "card-body tight" : "card-body"}">${listRows}</div>
    </section>

    ${uploadSkillModal(connectorsOnly)}`;

  return pageShell(ctx, {
    active: connectorsOnly?"connectors":"skills",
    title: connectorsOnly?"连接器":"技能",
    eyebrow: "配置",
    description: connectorsOnly?"连接器由采集 Skill 实现，每个连接器派发一个独立子采集 Agent。图标、凭据与执行许可由此管理。":"技能是写给 agent 的指令：平时只加载名称与说明，需要时才取正文。",
    actions: modalButton({ id: "modal-skill-upload", label: connectorsOnly?"上传连接器":"上传技能" }),
    body,
  });
}

/**
 * 上传弹窗：一个可点击、可拖拽的上传区。
 *
 * 原生 input[type=file] 保留但视觉隐藏——它负责真正的文件选择与表单提交，
 * 可见的虚线区域只是它的外观与拖拽落点。
 */
function uploadSkillModal(connectorsOnly=false) {
  return `<dialog class="modal" id="modal-skill-upload" aria-labelledby="modal-skill-upload-title">
    <form method="post" action="/admin/skills/import${connectorsOnly?"?role=collector":""}" enctype="multipart/form-data" class="modal-form" data-upload-form>
      <div class="modal-head">
        <h2 id="modal-skill-upload-title">${connectorsOnly?"上传连接器":"上传技能"}</h2>
        <button type="button" class="modal-close" data-modal-close aria-label="关闭">×</button>
      </div>
      <div class="modal-body">
        <label class="dropzone" data-dropzone for="sk-zip">
          <input class="dropzone-input" id="sk-zip" name="zip" type="file" accept=".zip,.skill" required data-dropzone-input>
          <span class="dropzone-icon" aria-hidden="true">↑</span>
          <span class="dropzone-main" data-dropzone-main>点击选择或把 zip 拖到这里</span>
          <span class="dropzone-sub" data-dropzone-sub>单个 zip，可包含多个技能目录</span>
        </label>

        <details class="upload-hint">
          <summary>包结构说明</summary>
          <div class="note">
            包内顶层是技能目录，目录下有 <code>SKILL.md</code>，可带 <code>references/</code>、<code>assets/</code>、
            <code>scripts/</code> 等附属文件。一个包可以含多个技能。
            <br>安全限制：拒绝路径穿越、绝对路径与符号链接；解压后总大小 ≤ 10 MB、单文件 ≤ 2 MB、文件数 ≤ 200。
            附属文件只支持文本类型；<code>scripts/</code> 里的脚本默认无执行许可，采集角色须逐个批准固定版本后才能在隔离目录运行。
            <br>同名技能会被本次上传覆盖（<code>name</code> 相同即视为同一个技能）。
          </div>
        </details>
      </div>
      <div class="modal-foot">
        <button type="button" class="btn" data-modal-close>取消</button>
        <button class="btn primary" data-upload-submit disabled>导入</button>
      </div>
    </form>
  </dialog>`;
}

/* --------------------------------------------------------------- providers */


export function providersPage(ctx, { ok = "", bad = "", draft = null } = {}) {
  const rows = ctx.all("SELECT * FROM model_providers ORDER BY created_at DESC");
  const cfg = modelConfigForDisplay(ctx.db);
  const fromAdmin = cfg.source === "admin";
  const body = `
    ${flashes(ok, bad)}
    <div class="stack">
      <section class="card">
        <div class="card-head"><h2>模型配置</h2><span class="meta">${fromAdmin ? "后台配置（优先使用）" : "系统环境变量（回退）"}</span></div>
        <div class="card-body">
          <form method="post" action="/admin/model" class="form">
            <div class="field">
              <label for="m-base">基础地址 <span class="req">*</span></label>
              <input class="inp mono" id="m-base" name="baseUrl" type="url" required placeholder="https://provider.example/v1" value="${esc(cfg.baseUrl)}">
              <span class="hint">已经包含 API 前缀（例如 /v1）；公网必须使用 HTTPS。</span>
            </div>
            <div class="field">
              <label for="m-name">模型名称 <span class="req">*</span></label>
              <input class="inp mono" id="m-name" name="model" required placeholder="deepseek/deepseek-v4.1-flash" value="${esc(cfg.model)}">
            </div>
            <div class="field">
              <label for="m-protocol">协议</label>
              <select class="inp" id="m-protocol" name="protocol">
                <option value="openai-compatible"${cfg.protocol === "openai-compatible" ? " selected" : ""}>OpenAI 兼容</option>
                <option value="anthropic"${cfg.protocol === "anthropic" ? " selected" : ""}>Anthropic</option>
              </select>
            </div>
            <div class="field">
              <label for="m-key">API Key</label>
              <input class="inp mono" id="m-key" name="apiKey" type="password" autocomplete="new-password" value="" placeholder="${cfg.hasKey ? "已配置，留空表示不修改" : "填写模型 API Key"}">
              <span class="hint">${cfg.hasKey ? "当前已配置（不回显）。留空即保持不变。" : "加密保存，保存后只显示“已配置”。"}</span>
            </div>
            <div class="field">
              <label for="m-headers">自定义请求头</label>
              <textarea class="inp mono" id="m-headers" name="headers" rows="3" placeholder="X-Custom-Header: value&#10;X-Another-Header: value2"></textarea>
              <span class="hint">每行一个，格式为 <code>Header-Name: value</code>，可添加多个。${cfg.hasHeaders ? `当前已配置（值不回显）：<code>${esc(cfg.headerNames.join("、"))}</code>；留空保持不变，填写新内容会整体替换现有请求头。` : "留空表示不设置。"}</span>
            </div>
            <div class="form-actions" style="justify-content:flex-start;gap:8px">
              <button class="btn primary">保存模型配置</button>
            </div>
          </form>
          ${cfg.hasHeaders ? `<form method="post" action="/admin/model/headers/clear" style="margin-top:12px" onsubmit="return confirm('清除所有自定义请求头？')"><button class="btn">清除自定义请求头</button></form>` : ""}
          ${fromAdmin ? `<form method="post" action="/admin/model/clear" style="margin-top:12px" onsubmit="return confirm('清除后台模型配置并回退到系统环境变量？')"><button class="btn danger">清除后台配置（回退环境变量）</button></form>` : `<div class="note" style="margin-top:12px">当前使用系统环境变量；保存上方配置后将改为优先使用后台设置。</div>`}
          <div class="note" style="margin-top:12px">状态：${cfg.configured ? '<span class="badge ok">已配置</span>' : '<span class="badge warn">未配置</span>'} · 来源：${fromAdmin ? "后台" : "环境变量"} · Key：${cfg.hasKey ? "•••••••• 已隐藏" : "—"} · 自定义请求头：${cfg.hasHeaders ? `${cfg.headerNames.length} 个（值隐藏）` : "—"}</div>
        </div>
      </section>

      <section class="card">
          <div class="card-head"><h2>已登记 Provider</h2><span class="meta">${rows.length} 个</span></div>
          ${
            dataTable({
              columns: [
                { label: "名称", cell: p => `<b class="truncate" title="${esc(p.name)}">${esc(p.name)}</b>` },
                { label: "协议", cell: p => `<span class="pill">${esc(p.kind)}</span>` },
                { label: "配置", cls: "mono", optional: true, cell: p => {
                    const cfgJson = JSON.parse(p.config_json || "{}");
                    const safe = Object.fromEntries(Object.entries(cfgJson).filter(([k]) => !/key|token|secret|password/i.test(k)));
                    return Object.keys(safe).length ? esc(JSON.stringify(safe)) : "—";
                  } },
                { label: "状态", cell: p => enabledBadge(p.enabled) },
              ],
              rows,
              empty: emptyBlock("还没有登记 Provider", "上面的模型配置才是实际运行来源。"),
            })
          }
      </section>

      ${modal({
        id: "modal-provider",
        title: "登记 Provider",
        submitLabel: "保存",
        formAction: "/admin/providers",
        body: `<div class="field"><label for="pv-name">名称</label><input class="inp" id="pv-name" name="name" required placeholder="CommandCode" value="${esc(draft?.modalId === "modal-provider" ? (draft.values?.name || "") : "")}"></div>
          <div class="field"><label for="pv-kind">协议</label><select class="inp" id="pv-kind" name="kind"><option>openai-compatible</option><option>anthropic</option></select></div>
          <div class="field"><label for="pv-url">Base URL</label><input class="inp" id="pv-url" name="baseUrl" type="url" placeholder="https://provider.example/v1" value="${esc(draft?.modalId === "modal-provider" ? (draft.values?.baseUrl || "") : "")}"></div>
          <div class="note">这里是登记用的历史列表；实际调用以上方“模型配置”为准，API Key 请在上方填写。</div>`,
      })}
    </div>`;
  return pageShell(ctx, {
    active: "providers",
    title: "模型",
    eyebrow: "Infrastructure",
    description: "在后台填写模型地址、模型、API Key 与自定义请求头；运行时优先使用这里的配置。",
    actions: modalButton({ id: "modal-provider", label: "登记 Provider" }),
    reopen: ctx.reopen || null,
    body,
  });
}

/* ------------------------------------------------------------------ users */


function terminateRunForm(ctx, run, { list = false } = {}) {
  if (!["queued", "collecting", "writing"].includes(run.state)) return "";
  if (run.cancel_requested_at) return '<span class="badge warn">正在终止…</span>';
  return `<form method="post" action="/admin/runs/${esc(run.id)}/cancel" style="display:inline" onsubmit="return confirm('终止这次运行？已采集素材和历史会保留，不再继续写作或发布。')"><input type="hidden" name="csrf" value="${esc(ctx.runCsrf || '')}"><input type="hidden" name="returnTo" value="${list ? 'list' : 'detail'}"><button class="btn sm danger">终止运行</button></form>`;
}

export function runsPage(ctx, { query = {}, ok = "", bad = "" } = {}) {
  const state = query.state || "";
  const page = pageFromQuery(query);
  const perPage = 50;
  const where = state ? "WHERE r.state=?" : "";
  const args = state ? [state] : [];
  const total = ctx.get(`SELECT count(*) c FROM runs r JOIN channels c ON c.id=r.channel_id ${where}`, ...args).c;
  const rows = ctx.all(
    `SELECT r.*, c.name AS channel_name FROM runs r JOIN channels c ON c.id=r.channel_id
      ${where} ORDER BY r.created_at DESC LIMIT ? OFFSET ?`,
    ...args, perPage, (page - 1) * perPage
  );
  const states = [["", "全部"], ["queued", "排队中"], ["collecting", "采集中"], ["writing", "写作中"], ["published", "已发布"], ["failed", "失败"], ["missed", "未产出"], ["cancelled", "已取消"]];
  const chipHref = s => s ? `/admin/runs?state=${s}` : "/admin/runs";
  const body = `
    ${flashes(ok, bad)}
    <div class="filter-chips" style="margin-bottom:12px" role="group" aria-label="按状态筛选">
      ${states.map(([s, label]) => `<a class="fchip" href="${chipHref(s)}"${s === state ? ' aria-current="true"' : ""}>${label}</a>`).join("")}
    </div>
    <section class="card">
      <div class="card-head"><h2>运行记录</h2><span class="meta">共 ${total} 条</span></div>
      ${
        dataTable({
          columns: [
            { label: "状态", cell: r => stateBadge(r.state) },
            { label: "频道", cell: r => `<a class="cell-link" href="/admin/channels/${esc(r.channel_id)}">${esc(r.channel_name)}</a>` },
            { label: "触发", cell: r => `<span class="pill">${esc(triggerLabel(r.trigger))}</span>` },
            { label: "开始", cls: "nowrap", cell: r => fmtTime(r.started_at) },
            { label: "结束", cls: "nowrap", cell: r => fmtTime(r.finished_at) },
            { label: "备注", cls: "mono", optional: true, cell: r => reasonCell(r.missed_reason) },
            { label: "操作", cell: r => `<span class="row-actions"><a class="btn sm quiet" href="/admin/runs/${esc(r.id)}">详情</a>${terminateRunForm(ctx, r, { list: true })}</span>` },
          ],
          rows,
          empty: emptyBlock("没有匹配的运行记录"),
        }) + pageNav({ page, total, perPage, basePath: "/admin/runs", params: state ? { state } : {} })
      }
    </section>`;
  return pageShell(ctx, {
    active: "runs",
    title: "运行记录",
    eyebrow: "Runtime",
    description: "每次调度、手动触发或重跑都会留下一条运行记录。",
    body,
  });
}


export function runDetailPage(ctx, { run, ok = "", bad = "" } = {}) {
  const channel = ctx.get("SELECT * FROM channels WHERE id=?", run.channel_id);
  const items = ctx.all("SELECT * FROM items WHERE run_id=? ORDER BY created_at", run.id);
  const events = ctx.all("SELECT * FROM events WHERE run_id=? ORDER BY id", run.id);
  const briefRow = ctx.get("SELECT * FROM briefs WHERE run_id=? AND deleted_at IS NULL ORDER BY created_at DESC LIMIT 1", run.id);
  const resumable = run.state === "failed" && run.resume_count < 1;
  const traces = loadTraces(ctx.db, run.id);
  const traceCount = traces.all.length;

  const body = `
    ${flashes(ok, bad)}
    <div class="cols-main">
      <div class="stack">
        <section class="card">
          <div class="card-head"><h2>Agent 轨迹</h2><span class="meta">${traceCount} 个 agent</span></div>
          ${traces.roots.length
              ? `<div class="card-body">${traces.roots.map(node => renderAgentCard(node, run.id)).join("")}</div>`
              : emptyBlock("这次运行没有 agent 轨迹", "轨迹在执行时写入；旧运行或运行时不可用时不会补造。")}
        </section>

        <section class="card">
          <div class="card-head"><h2>事件流</h2><span class="meta">${events.length} 条</span></div>
          ${
            events.length
              ? `<div class="timeline">${events
                  .slice()
                  .reverse()
                  .map(e => `<div class="tl-item accent"><div class="bar"></div><div>
                    <div class="what"><b>${esc(e.type)}</b> ${e.payload_json && e.payload_json !== "{}" ? `<span class="mono">${esc(e.payload_json.slice(0, 120))}</span>` : ""}</div>
                    <div class="when">${fmtTime(e.created_at)}</div>
                  </div></div>`)
                  .join("")}</div>`
              : emptyBlock("没有事件记录")
          }
        </section>

        <section class="card">
          <div class="card-head"><h2>采集素材</h2><span class="meta">${items.length} 条原文</span></div>
          ${
            items.length
              ? `<div class="rows">${items
                  .map(i => `<div class="row">
                    <div class="t"><b>${esc(i.title)}</b><small>${esc(i.url)}</small></div>
                    <span class="pill">${esc(i.connector_id.slice(0, 8))}</span>
                  </div>`)
                  .join("")}</div>`
              : emptyBlock("这次运行没有采集到素材", "可能是连接器没有返回内容。")
          }
        </section>
      </div>

      <div class="stack">
        <section class="card">
          <div class="card-head"><h2>运行信息</h2></div>
          <div class="card-body">
            <dl class="kv">
              <dt>状态</dt><dd>${stateBadge(run.state)}</dd>
              <dt>频道</dt><dd><a href="/admin/channels/${esc(run.channel_id)}">${esc(channel?.name || "—")}</a></dd>
              <dt>触发</dt><dd><span class="pill">${esc(triggerLabel(run.trigger))}</span></dd>
              <dt>开始</dt><dd>${fmtTime(run.started_at)}</dd>
              <dt>结束</dt><dd>${fmtTime(run.finished_at)}</dd>
              <dt>续跑次数</dt><dd>${run.resume_count}</dd>
              <dt>原因</dt><dd>${esc(reasonLabel(run.missed_reason))}${run.missed_reason && !REASON_LABEL[run.missed_reason] ? `<details style="margin-top:4px"><summary>原始错误</summary><pre class="skill-readonly">${esc(run.missed_reason)}</pre></details>` : ""}</dd>
            </dl>
            ${
              briefRow
                ? `<div class="note" style="margin-top:14px">本期日报：<a href="/admin/briefs/${esc(briefRow.id)}">${esc(briefRow.title)}</a></div>`
                : ""
            }
            <div class="form-actions" style="justify-content:flex-start;margin-top:14px">
              ${terminateRunForm(ctx, run)}
              ${resumable ? `<form method="post" action="/admin/runs/${esc(run.id)}/resume"><button class="btn sm">续跑写作</button></form>` : ""}
              ${["failed", "missed"].includes(run.state) ? `<form method="post" action="/admin/runs/${esc(run.id)}/retry"><button class="btn sm">重跑一次</button></form>` : ""}
            </div>
          </div>
        </section>
      </div>
    </div>`;

  return pageShell(ctx, {
    active: "runs",
    title: "运行详情",
    eyebrow: channel?.name || "运行",
    description: `开始于 ${fmtTime(run.started_at || run.created_at)}`,
    crumbs: `<a href="/admin/runs">运行记录</a> <span>/</span> <span>${esc(run.id.slice(0, 12))}…</span>`,
    body,
  });
}

/* -------------------------------------------------------------- connectors */


export function briefsPage(ctx, { ok = "", bad = "", query = {} } = {}) {
  const q = String(query.q || "").trim();
  const sort = query.sort === "old" ? "old" : "new";
  const page = pageFromQuery(query);
  const perPage = 50;
  const where = `WHERE b.deleted_at IS NULL ${q ? "AND b.title LIKE ?" : ""}`;
  const args = q ? [`%${q}%`] : [];
  const total = ctx.get(`SELECT count(*) c FROM briefs b ${where}`, ...args).c;
  // 管理员看全部历史：频道被软删后，它产出的日报仍要能读，只标注「频道已删除」。
  const rows = ctx.all(`SELECT b.*, c.name AS channel_name, c.deleted_at AS channel_deleted_at
    FROM briefs b JOIN channels c ON c.id=b.channel_id ${where} ORDER BY b.created_at ${sort === "old" ? "ASC" : "DESC"} LIMIT ? OFFSET ?`,
    ...args, perPage, (page - 1) * perPage);
  const sortHref = s => {
    const params = new URLSearchParams();
    if (q) params.set("q", q);
    if (s === "old") params.set("sort", "old");
    const t = params.toString();
    return `/admin/briefs${t ? `?${t}` : ""}`;
  };
  const body = `
    ${flashes(ok, bad)}
    <form method="get" action="/admin/briefs" class="list-tools" role="search">
      <input class="inp" type="search" name="q" value="${esc(q)}" placeholder="按标题搜索日报" aria-label="按标题搜索日报">
      <button class="btn">搜索</button>
      <span class="filter-chips">
        <a class="fchip" href="${sortHref("new")}"${sort === "new" ? ' aria-current="true"' : ""}>最新在前</a>
        <a class="fchip" href="${sortHref("old")}"${sort === "old" ? ' aria-current="true"' : ""}>最早在前</a>
      </span>
    </form>
    <section class="card">
      <div class="card-head"><h2>全部日报</h2><span class="meta">共 ${total} 份</span></div>
      ${
        dataTable({
          columns: [
            { label: "标题", cell: b => `<a class="cell-link" href="/admin/briefs/${esc(b.id)}">${esc(b.title)}</a>${b.summary ? `<div class="meta clamp-2" style="margin-top:2px;max-width:62ch">${esc(b.summary)}</div>` : ""}` },
            { label: "频道", cell: b => (b.channel_deleted_at
              ? `<span class="truncate" title="${esc(b.channel_name)}">${esc(b.channel_name)}</span> <span class="badge bad">频道已删除</span>`
              : `<a href="/admin/channels/${esc(b.channel_id)}">${esc(b.channel_name)}</a>`) },
            { label: "条目", cell: b => {
                const sections = JSON.parse(b.sections_json || "[]");
                const items = sections.reduce((n, s) => n + (s.items?.length || 0), 0);
                return `${sections.length} 节 / ${items} 条`;
              } },
            { label: "发布", cls: "nowrap", cell: b => fmtTime(b.created_at) },
            { label: "操作", cls: "nowrap", cell: b => `<span class="row-actions">
                <a class="btn sm quiet" href="/admin/briefs/${esc(b.id)}">阅读</a>
                <button type="button" class="btn sm danger" data-modal-open="modal-brief-del-${esc(b.id)}">删除</button>
              </span>` },
          ],
          rows,
          empty: emptyBlock("还没有日报", "完成一次成功运行后会出现。"),
        }) + pageNav({ page, total, perPage, basePath: "/admin/briefs", params: { ...(q ? { q } : {}), ...(sort === "old" ? { sort: "old" } : {}) } })
      }
    </section>
    ${rows.map(deleteBriefModal).join("")}`;
  return pageShell(ctx, {
    active: "briefs",
    title: "日报",
    eyebrow: "Content",
    description: "每一期日报都引用当时的素材原文，可追溯、可重读。",
    body,
  });
}


/**
 * 渲染日报正文。
 *
 * 用完整 Markdown 渲染器而不是手写的两种语法：
 * 正文里可能出现标题、列表、粗体、行内代码、引用、链接等，
 * 手写实现只能覆盖其中一两种，其余会露出字面记号。
 *
 * 安全：`html: false` 禁止内联 HTML——正文里出现 `<script>` 这类内容只作为文本转义输出。
 * 这既保留完整 Markdown 能力，又不给注入留口子。
 */
const markdown = new MarkdownIt({
  html: false,      // 不允许内联 HTML
  linkify: true,    // 裸 URL 自动成链
  breaks: true,     // 单个换行即换行（模型输出常这样）
  typographer: false,
});

/**
 * 拆分「标题与正文粘在同一段」的情况。
 *
 * 模型经常输出 `## 结论句。正文接着写……` —— 标题与正文之间没有换行。
 * Markdown 要求标题独占一行，否则整段退化成普通文字、`##` 原样露出。
 *
 * 只在**确实粘连**时动手：若 `##` 之后第一个句子（以句末标点结尾）之后还有内容，
 * 就把第一句当标题、其余当正文。整段只有一句话时视为纯标题，不做拆分。
 */
export function splitGluedHeading(text) {
  const value = String(text || "");
  const m = /^\s*(#{1,6})(\s+)([\s\S]*)$/.exec(value);
  if (!m) return value;
  const [, hashes, space, rest] = m;

  // 已有换行说明模型自己分好了，不要碰
  if (rest.includes("\n")) return value;

  // 优先用第一个句末标点作为标题边界；标题通常是一句结论。
  // 中文标题有时以数字或英文结尾、后面直接接正文（如「…10GB三条消息指向…」），
  // 没有标点也没有空格，这种情况需要一个兜底：按长度上限切。
  const sentenceEnd = /[。！？!?]/.exec(rest);
  let cut = sentenceEnd ? sentenceEnd.index + 1 : -1;

  if (cut === -1) {
    // 没有任何句末标点：若整段很长，取前 40 字作为标题边界（尽量落在词边界）
    if (rest.length <= 60) return value;
    cut = 40;
    const spaceAfter = rest.indexOf(" ", 20);
    if (spaceAfter > 0 && spaceAfter < 50) cut = spaceAfter;
  }

  const heading = rest.slice(0, cut).trim();
  const body = rest.slice(cut).trim();
  if (!body) return value;

  // 标题过长时多半是判断错了，保持原样交给上层渲染
  if (heading.length > 60) return value;

  return `${hashes}${space}${heading}\n\n${body}`;
}

/** link 片段里的 url 必须是 http(s)，避免 javascript: 之类的协议。 */
function safeUrl(url) {
  const value = String(url || "").trim();
  return /^https?:\/\//i.test(value) ? value : null;
}

export function renderBody(body) {
  if (!body || !Array.isArray(body.paragraphs)) return "";

  // 先把结构化段落还原成 Markdown 文本：link 片段渲染成 [text](url)，
  // 免得它被 Markdown 当成纯文本而丢掉链接。
  const source = body.paragraphs.map(paragraph => {
    const segments = paragraph.segments || [];
    return segments.map(segment => {
      if (segment.type === "link") {
        const url = safeUrl(segment.url);
        const label = String(segment.text || segment.url || "").replace(/[[\]]/g, "");
        return url ? `[${label}](${url})` : label;
      }
      return segment.text || "";
    }).join("");
  })
    // 模型常把标题和正文写在同一段里（`## 结论正文……`，中间不换行）。
    // Markdown 要求标题独占一行，否则整段会当作普通文字、`##` 原样露出。
    // 这里在「行首的 ## 标题」之后补一个空行，把这处粘连拆开。
    .map(text => splitGluedHeading(text))
    .join("\n\n");

  return markdown.render(source);
}

export function briefDetailPage(ctx, { brief, ok = "", bad = "" } = {}) {
  const channel = ctx.get("SELECT * FROM channels WHERE id=?", brief.channel_id);
  const run = ctx.get("SELECT * FROM runs WHERE id=?", brief.run_id);
  const sections = JSON.parse(brief.sections_json || "[]");
  const body = JSON.parse(brief.body_json || "null");
  const itemIds = [...new Set(sections.flatMap(s => (s.items || []).flatMap(i => i.itemIds || [])))];
  const itemCount = sections.reduce((n, section) => n + (section.items || []).length, 0);
  const items = itemIds.length
    ? ctx.all(`SELECT * FROM items WHERE id IN (${itemIds.map(() => "?").join(",")})`, ...itemIds)
    : [];
  const itemMap = new Map(items.map(i => [i.id, i]));
  const connectors = new Map(ctx.all("SELECT id, name, kind FROM connectors").map(row => [row.id, row]));
  const connectorTitle = section => {
    if (section.connectorId && connectors.has(section.connectorId)) return connectors.get(section.connectorId).name;
    return section.title || "未标注来源";
  };

  const itemRows = items.length
    ? `<div class="rows">${items.map(i => `<div class="row" id="item-${esc(i.id)}">
        <div class="t"><b class="truncate" title="${esc(i.title)}">${esc(i.title)}</b><small class="truncate" title="${esc(i.url)}">${esc(i.url)}</small></div>
        <a class="btn sm quiet" href="${esc(i.url)}" target="_blank" rel="noreferrer">原文</a>
      </div>`).join("")}</div>`
    : emptyBlock("没有采集到素材");

  const markup = `
    ${flashes(ok, bad)}
    <div class="cols-main">
      <div class="stack">
        <section class="card">
          <div class="card-head"><h2>正文</h2><span class="meta">${body ? `${body.paragraphs?.length || 0} 段` : "无正文"}</span></div>
          <div class="card-body">
            ${brief.summary ? `<div class="brief-summary">${esc(brief.summary)}</div>` : ""}
            ${body
              ? `<div class="brief-body">${renderBody(body)}</div>`
              : `<div class="note">这一期没有可读正文（升级前发布，或模型未产出正文）。下方「本期全部素材」仍完整可查。</div>`}
          </div>
        </section>

        <section class="card">
          <div class="card-head"><h2>本期全部素材</h2><span class="meta">${itemCount} 条 · ${sections.length} 个来源</span></div>
          <div class="card-body">
            <div class="note" style="margin-bottom:14px">无论是否写进正文，这一期采集到的每一条都列在这里，供核对。</div>
            <div class="section-list">
              ${sections.map(section => {
                const connector = section.connectorId ? connectors.get(section.connectorId) : null;
                return `<div class="sec">
                <div class="sec-head">
                  ${esc(connectorTitle(section))}
                  ${connector ? `<span class="pill">${esc(connector.kind)}</span>` : ""}
                  <span class="meta">${(section.items || []).length} 条</span>
                </div>
                ${(section.items || []).map(it => {
                  const target = (it.itemIds || []).map(id => itemMap.get(id)).find(Boolean);
                  return `<div class="sec-item">
                    <h4>${target ? `<a href="${esc(target.url)}" target="_blank" rel="noreferrer">${esc(it.title || "未命名条目")}</a>` : esc(it.title || "未命名条目")}</h4>
                    <p>${esc(it.summary || "")}</p>
                  </div>`;
                }).join("") || `<div class="sec-item"><p class="mono">这个连接器本期没有条目</p></div>`}
              </div>`;
              }).join("") || emptyBlock("这一期没有结构化分节")}
            </div>
          </div>
        </section>
      </div>

      <div class="stack">
        <section class="card">
          <div class="card-head"><h2>元信息</h2></div>
          <div class="card-body">
            <dl class="kv">
              <dt>日报 ID</dt><dd>${shortId(brief.id, 14)}</dd>
              <dt>频道</dt><dd>${channel?.deleted_at
                ? `<span>${esc(channel?.name || "—")}</span> <span class="badge bad">频道已删除</span> <span class="mono">${esc(brief.channel_id)}</span>`
                : `<a href="/admin/channels/${esc(brief.channel_id)}">${esc(channel?.name || "—")}</a>`}</dd>
              <dt>运行</dt><dd><a href="/admin/runs/${esc(brief.run_id)}">${shortId(brief.run_id, 12)}</a></dd>
              <dt>发布</dt><dd>${fmtTime(brief.created_at)}</dd>
              <dt>素材</dt><dd>${itemCount} 条</dd>
            </dl>
            ${brief.memory_summary ? `<div class="note" style="margin-top:14px">${esc(brief.memory_summary)}</div>` : ""}
            <div class="form-actions" style="justify-content:flex-start;margin-top:14px">
              <form method="post" action="/admin/briefs/${esc(brief.id)}/regenerate"><button class="btn sm">重新生成一期</button></form>
              <button type="button" class="btn sm danger" data-modal-open="modal-brief-del-${esc(brief.id)}">删除这一期</button>
            </div>
          </div>
        </section>

        <section class="card">
          <div class="card-head"><h2>引用素材</h2><span class="meta">${items.length} 条</span></div>
          ${itemRows}
        </section>
      </div>
    </div>`;

  return pageShell(ctx, {
    active: "briefs",
    title: brief.title,
    eyebrow: "日报详情",
    description: `${channel?.name || ""} · ${fmtTime(brief.created_at)}`,
    crumbs: `<a href="/admin/briefs">日报</a> <span>/</span> <span>${esc(brief.title)}</span>`,
    body: `${markup}${deleteBriefModal(brief)}`,
  });
}


/* ----------------------------------------------------------------- traces */

const TRACE_ROLE_LABEL = {
  channel: "主 agent",
  collector: "采集子 agent",
  writer: "生成子 agent",
};

const TRACE_STATUS_BADGE = {
  running: ["warn", "运行中"],
  succeeded: ["ok", "已完成"],
  failed: ["bad", "失败"],
  aborted: ["neutral", "已中断"],
};

function traceStatusBadge(status) {
  const [tone, label] = TRACE_STATUS_BADGE[status] || ["neutral", status || "未知"];
  return `<span class="badge ${tone}">${esc(label)}</span>`;
}

function humanDuration(ms) {
  if (ms === null || ms === undefined) return "—";
  if (ms < 1000) return `${ms} ms`;
  return `${(ms / 1000).toFixed(1)} s`;
}

/** 长参数与长结果默认折叠，窄屏也不撑开页面。 */
function collapsible(label, text, limit = 220) {
  const value = String(text ?? "");
  if (!value) return "";
  if (value.length <= limit) return `<div class="tc-line"><span class="tc-k">${esc(label)}</span><span class="mono tc-v">${esc(value)}</span></div>`;
  return `<details class="tc-more"><summary><span class="tc-k">${esc(label)}</span><span class="mono tc-v">${esc(value.slice(0, limit))}…</span></summary><pre class="mono tc-full">${esc(value)}</pre></details>`;
}

/** 一行摘要：把长文本压成一行，用于时间线默认视图。 */
function oneLine(text, limit = 110) {
  const value = String(text ?? "").replace(/\s+/g, " ").trim();
  if (value.length <= limit) return value;
  return `${value.slice(0, limit)}…`;
}

/** 工具行的图标：按工具名给一个直观的字符标识（无图标字体依赖）。 */
function toolIcon(toolName = "") {
  if (/collector|fetch|source/i.test(toolName)) return "↓";
  if (/writer|write|publish/i.test(toolName)) return "✎";
  if (/skill/i.test(toolName)) return "◇";
  if (/memory/i.test(toolName)) return "∴";
  return "•";
}

/**
 * Cursor 式的一行：默认只显示「图标 + 名称 + 一句摘要 + 耗时」，
 * 点开才展开完整入参与结果。长内容不默认占屏。
 */
function renderTraceRow({ icon, title, summary, duration, status, tone = "", body = "" }) {
  const failed = status === "failed" || tone === "bad";
  return `<details class="tl-row${failed ? " is-failed" : ""}">
    <summary>
      <span class="tl-icon">${esc(icon)}</span>
      <span class="tl-title">${esc(title)}</span>
      <span class="tl-summary">${esc(summary || "")}</span>
      ${failed ? `<span class="badge bad">失败</span>` : ""}
      <span class="tl-dur">${esc(duration || "")}</span>
    </summary>
    <div class="tl-body">${body || `<div class="meta">没有更多细节</div>`}</div>
  </details>`;
}

function renderToolCall(call) {
  const body = [
    collapsible("入参", JSON.stringify(call.args), 200),
    collapsible("结果", call.resultText, 200),
  ].join("");
  return renderTraceRow({
    icon: toolIcon(call.toolName),
    title: call.toolName,
    summary: call.isError ? oneLine(call.resultText, 90) : oneLine(call.resultText, 90),
    duration: humanDuration(call.durationMs),
    status: call.isError ? "failed" : "succeeded",
    body,
  });
}

function renderStep(step) {
  const calls = step.toolCalls || [];
  // 步骤本身也有摘要：优先用它自己的输出，其次显示它调了几个工具。
  const summary = step.detail?.output
    ? oneLine(step.detail.output, 100)
    : calls.length
      ? `${calls.length} 次工具调用：${calls.map(call => call.toolName).join("、")}`
      : oneLine(step.title, 100);
  const body = [
    calls.length ? `<div class="tl-children">${calls.map(renderToolCall).join("")}</div>` : "",
    step.detail?.output ? `<div class="tc-full mono">${esc(String(step.detail.output))}</div>` : "",
  ].join("");
  return renderTraceRow({
    icon: step.kind === "tool" ? toolIcon(step.title) : "·",
    title: step.title,
    summary,
    duration: humanDuration(step.durationMs),
    status: step.status,
    body: body || `<div class="meta">这一步没有记录细节</div>`,
  });
}

/**
 * agent 块：头部一行说明身份与耗时，内部是它自己的折叠时间线。
 * 子 agent 直接嵌在父级时间线里（不再要求跳页），但仍保留独立详情页链接。
 */
function renderAgentCard(node, runId, { compact = false } = {}) {
  const children = node.children || [];
  const steps = node.steps || [];
  const total = node.finishedAt ? Date.parse(node.finishedAt) - Date.parse(node.startedAt) : null;
  const toolCount = steps.reduce((sum, step) => sum + (step.toolCalls?.length || 0), 0);
  const failed = node.status === "failed" || node.status === "aborted";

  const inner = [
    steps.length ? steps.map(renderStep).join("") : `<div class="meta" style="padding:8px 4px">没有步骤记录</div>`,
    children.length ? `<div class="tl-subagents">${children.map(child => renderAgentCard(child, runId, { compact: true })).join("")}</div>` : "",
  ].join("");

  return `<details class="tl-agent${failed ? " is-failed" : ""}"${compact ? "" : " open"}>
    <summary>
      <span class="tl-icon">${node.role === "collector" ? "↓" : node.role === "writer" ? "✎" : "◆"}</span>
      <span class="tl-title">${esc(TRACE_ROLE_LABEL[node.role] || node.role)}</span>
      <span class="tl-summary">${esc(node.label)} · ${steps.length} 步 / ${toolCount} 次工具调用</span>
      ${failed ? `<span class="badge bad">${esc(node.status)}</span>` : ""}
      <span class="tl-dur">${esc(humanDuration(total))}</span>
    </summary>
    <div class="tl-body">
      ${node.error ? `<div class="flash bad">${esc(node.error)}</div>` : ""}
      <div class="tl-steps">${inner}</div>
      <div class="tl-actions"><a class="btn sm quiet" href="/admin/runs/${esc(runId)}/agents/${esc(node.id)}">在独立页打开</a></div>
    </div>
  </details>`;
}

/** 子 agent 详情：展示它自己的步骤与工具调用，并能回到主 agent。 */

/** 子 agent 详情：展示它自己的步骤与工具调用，并能回到主 agent。 */
export function agentTracePage(ctx, { trace, run, channel, roots } = {}) {
  if (!trace) return null;
  const parent = trace.parentTraceId ? findTrace(roots, trace.parentTraceId) : null;
  const body = `
    <section class="card">
      <div class="card-head"><h2>${esc(TRACE_ROLE_LABEL[trace.role] || trace.role)}</h2>${traceStatusBadge(trace.status)}</div>
      <div class="card-body">
        <dl class="kv">
          <dt>名称</dt><dd>${esc(trace.label)}</dd>
          <dt>开始</dt><dd>${fmtTime(trace.startedAt)}</dd>
          <dt>结束</dt><dd>${fmtTime(trace.finishedAt)}</dd>
          <dt>耗时</dt><dd>${humanDuration(trace.finishedAt ? Date.parse(trace.finishedAt) - Date.parse(trace.startedAt) : null)}</dd>
          <dt>步骤</dt><dd>${trace.steps.length} 步 / ${trace.steps.reduce((sum, step) => sum + step.toolCalls.length, 0)} 次工具调用</dd>
          <dt>上级</dt><dd>${parent ? `<a href="/admin/runs/${esc(run.id)}/agents/${esc(parent.id)}">${esc(parent.label)}</a>` : `<a href="/admin/runs/${esc(run.id)}">主 agent（运行详情）</a>`}</dd>
        </dl>
        ${trace.error ? `<div class="flash bad" style="margin-top:12px">${esc(trace.error)}</div>` : ""}
      </div>
    </section>

    <section class="card">
      <div class="card-head"><h2>步骤与工具调用</h2><span class="meta">${trace.steps.length} 步</span></div>
      <div class="card-body">
        ${trace.steps.length ? `<div class="steps">${trace.steps.map(renderStep).join("")}</div>` : emptyBlock("这个 agent 没有产生步骤")}
      </div>
    </section>

    ${trace.children.length ? `<section class="card">
      <div class="card-head"><h2>派生的子 agent</h2><span class="meta">${trace.children.length} 个</span></div>
      <div class="card-body">${trace.children.map(child => renderAgentCard(child, run.id, { compact: true })).join("")}</div>
    </section>` : ""}`;

  return pageShell(ctx, {
    active: "runs",
    title: trace.label,
    eyebrow: `${channel?.name || "运行"} · agent 详情`,
    description: `运行 ${run.id.slice(0, 12)}… 的一次 agent 执行`,
    crumbs: `<a href="/admin/runs">运行记录</a> <span>/</span> <a href="/admin/runs/${esc(run.id)}">${esc(run.id.slice(0, 12))}…</a> <span>/</span> <span>${esc(trace.label)}</span>`,
    body,
  });
}

function findTrace(roots, traceId) {
  for (const node of roots) {
    if (node.id === traceId) return node;
    const found = findTrace(node.children || [], traceId);
    if (found) return found;
  }
  return null;
}

