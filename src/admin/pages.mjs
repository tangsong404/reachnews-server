import { esc, layout, flashes, emptyBlock, pager, stateBadge, enabledBadge, fmtTime, shortId, initials, dataTable } from "./layout.mjs";

export function buildContext(db, extras = {}) {
  const all = (sql, ...args) => db.prepare(sql).all(...args);
  const get = (sql, ...args) => db.prepare(sql).get(...args);
  const counts = {
    channels: get("SELECT count(*) c FROM channels").c,
    briefs: get("SELECT count(*) c FROM briefs").c,
    presets: get("SELECT count(*) c FROM presets").c,
    runs: get("SELECT count(*) c FROM runs").c,
    connectors: get("SELECT count(*) c FROM connectors").c,
    providers: get("SELECT count(*) c FROM model_providers").c,
    users: get("SELECT count(*) c FROM users").c,
    pending: get("SELECT count(*) c FROM pending_changes WHERE status='pending'").c,
  };
  return { db, all, get, counts, ...extras };
}

function pageShell(ctx, opts) {
  return layout({ ...opts, user: ctx.user, counts: ctx.counts });
}

/* ---------------------------------------------------------------- overview */

export function overviewPage(ctx) {
  const { all, get } = ctx;
  const published = get("SELECT count(*) c FROM briefs").c;
  const runs = get("SELECT count(*) c FROM runs").c;
  const failed = get("SELECT count(*) c FROM runs WHERE state IN ('failed','missed')").c;
  const activeChannels = get("SELECT count(*) c FROM channels WHERE enabled=1").c;

  const recentRuns = all(`SELECT r.*, c.name AS channel_name FROM runs r JOIN channels c ON c.id=r.channel_id ORDER BY r.created_at DESC LIMIT 6`);
  const recentBriefs = all(`SELECT b.*, c.name AS channel_name FROM briefs b JOIN channels c ON c.id=b.channel_id ORDER BY b.created_at DESC LIMIT 5`);

  const body = `
    <div class="metrics">
      <div class="metric"><div class="k">已发布日报</div><div class="v">${published}</div><div class="d">全部频道累计</div></div>
      <div class="metric"><div class="k">运行次数</div><div class="v">${runs}</div><div class="d">${failed} 次失败或 Missed</div></div>
      <div class="metric"><div class="k">启用频道</div><div class="v">${activeChannels}</div><div class="d">共 ${ctx.counts.channels} 个</div></div>
      <div class="metric"><div class="k">待确认变更</div><div class="v">${ctx.counts.pending}</div><div class="d">来自对话的配置修改</div></div>
    </div>

    <div class="cols-main">
      <div class="stack">
        <section class="card">
          <div class="card-head"><h2>最近运行</h2><a class="btn sm quiet" href="/admin/runs">全部运行 →</a></div>
          ${
            dataTable({
              columns: [
                { label: "状态", cell: r => stateBadge(r.state) },
                { label: "频道", cell: r => `<a class="cell-link" href="/admin/channels/${esc(r.channel_id)}">${esc(r.channel_name)}</a>` },
                { label: "触发", cell: r => `<span class="pill">${esc(r.trigger)}</span>` },
                { label: "开始", cls: "nowrap", cell: r => fmtTime(r.started_at || r.created_at) },
                { label: "操作", cls: "nowrap", cell: r => `<a class="btn sm quiet" href="/admin/runs/${esc(r.id)}">查看</a>` },
              ],
              rows: recentRuns,
              empty: emptyBlock("还没有运行记录", "在频道详情页可以立即触发一期。"),
            })
          }
        </section>

        <section class="card">
          <div class="card-head"><h2>最近日报</h2><a class="btn sm quiet" href="/admin/briefs">全部日报 →</a></div>
          ${
            recentBriefs.length
              ? `<div class="rows">${recentBriefs.map(b => `<div class="row">
                  <div class="t"><b>${esc(b.title)}</b><small>${esc(b.channel_name)} · ${fmtTime(b.created_at)}</small></div>
                  <a class="btn sm" href="/admin/briefs/${esc(b.id)}">阅读</a>
                </div>`).join("")}</div>`
              : emptyBlock("还没有日报", "运行一次成功后会生成第一期。")
          }
        </section>
      </div>

      <div class="stack">
        <section class="card">
          <div class="card-head"><h2>快捷入口</h2></div>
          <div class="card-pad stack" style="gap:8px">
            <a class="btn block" href="/admin/channels">管理频道</a>
            <a class="btn block" href="/admin/connectors">配置连接器</a>
            <a class="btn block" href="/admin/providers">查看模型</a>
            <a class="btn block" href="/admin/audit">审计日志</a>
          </div>
        </section>
        <section class="card">
          <div class="card-head"><h2>运行状态分布</h2></div>
          <div class="card-pad stack" style="gap:8px">
            ${["published", "writing", "collecting", "queued", "failed", "missed"]
              .map(state => {
                const c = get("SELECT count(*) c FROM runs WHERE state=?", state).c;
                return `<div class="row" style="padding:4px 0;border:0"><span>${stateBadge(state)}</span><b style="font-variant-numeric:tabular-nums">${c}</b></div>`;
              })
              .join("")}
          </div>
        </section>
      </div>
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

export function channelsPage(ctx, { ok = "", bad = "" } = {}) {
  const rows = ctx.all(`SELECT c.*, (SELECT count(*) FROM briefs b WHERE b.channel_id=c.id) AS brief_count,
      (SELECT count(*) FROM runs r WHERE r.channel_id=c.id) AS run_count
    FROM channels c ORDER BY c.created_at DESC`);
  const users = ctx.all("SELECT id,name FROM users ORDER BY created_at");
  const connectors = ctx.all("SELECT id,name,kind FROM connectors ORDER BY created_at");

  const body = `
    ${flashes(ok, bad)}
    <div class="cols-main">
      <section class="card">
        <div class="card-head"><h2>频道列表</h2><span class="meta">${rows.length} 个</span></div>
        ${
          rows.length
            ? dataTable({
              columns: [
                { label: "名称", cell: c => `<a class="cell-link" href="/admin/channels/${esc(c.id)}">${esc(c.name)}</a><div class="mono">${esc(c.id.slice(0, 14))}…</div>` },
                { label: "类型", cell: c => `<span class="pill">${esc(c.kind)}</span>` },
                { label: "状态", cell: c => enabledBadge(c.enabled) },
                { label: "日报", cell: c => String(c.brief_count) },
                { label: "运行", cell: c => String(c.run_count) },
                { label: "最近更新", cls: "nowrap", cell: c => fmtTime(c.updated_at, { short: true }) },
              ],
              rows,
              empty: emptyBlock("还没有频道", "从右侧新建一个，或直接实例化预设模板。"),
            })
            : emptyBlock("还没有频道", "从右侧新建一个，或直接实例化预设模板。")
        }
      </section>

      <div class="stack">
        <section class="card">
          <div class="card-head"><h2>新建频道</h2></div>
          <div class="card-pad">
            ${
              users.length
                ? `<form method="post" action="/admin/channels" class="form">
                    <div class="field"><label for="ch-name">名称</label><input class="inp" id="ch-name" name="name" required placeholder="AI 前沿"></div>
                    <div class="field"><label for="ch-user">归属用户</label><select class="inp" id="ch-user" name="userId">${users.map(u => `<option value="${esc(u.id)}">${esc(u.name)}</option>`).join("")}</select></div>
                    <div class="field"><label for="ch-prompt">提示词</label><textarea class="inp" id="ch-prompt" name="prompt" required placeholder="希望追踪什么信息？"></textarea></div>
                    <div class="field"><label for="ch-tone">口吻（可选）</label><input class="inp" id="ch-tone" name="tone" placeholder="冷静、具体"></div>
                    <button class="btn primary block">创建频道</button>
                  </form>`
                : emptyBlock("先创建用户", "频道需要归属到某个用户。")
            }
          </div>
        </section>
        <section class="card">
          <div class="card-head"><h2>可用连接器</h2><a class="btn sm quiet" href="/admin/connectors">管理 →</a></div>
          ${connectors.length ? `<div class="rows">${connectors.map(c => `<div class="row"><div class="t"><b>${esc(c.name)}</b><small>${esc(c.kind)}</small></div></div>`).join("")}</div>` : emptyBlock("还没有连接器")}
        </section>
      </div>
    </div>`;

  return pageShell(ctx, {
    active: "channels",
    title: "频道",
    eyebrow: "Content",
    description: "频道是一段提示词、一个口吻、一张时间表和一组连接器。",
    body,
  });
}

export function channelDetailPage(ctx, { channel, ok = "", bad = "" } = {}) {
  const connectors = ctx.all("SELECT * FROM connectors ORDER BY created_at");
  const enabledIds = new Set(JSON.parse(channel.connector_ids_json || "[]"));
  const runs = ctx.all(`SELECT * FROM runs WHERE channel_id=? ORDER BY created_at DESC LIMIT 10`, channel.id);
  const briefs = ctx.all(`SELECT * FROM briefs WHERE channel_id=? ORDER BY created_at DESC LIMIT 10`, channel.id);
  const schedule = JSON.parse(channel.schedule_json || "{}");
  const dayNames = [["mon", "周一"], ["tue", "周二"], ["wed", "周三"], ["thu", "周四"], ["fri", "周五"], ["sat", "周六"], ["sun", "周日"]];
  const busy = runs.some(r => ["queued", "collecting", "writing"].includes(r.state));

  const scheduleText = dayNames
    .filter(([k]) => Array.isArray(schedule[k]) && schedule[k].length)
    .map(([k, label]) => `${label} ${schedule[k].join(" / ")}`)
    .join("，") || "未设置时间表";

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
                { label: "触发", cell: r => `<span class="pill">${esc(r.trigger)}</span>` },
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
                  <div class="t"><b>${esc(b.title)}</b><small>${fmtTime(b.created_at)}</small></div>
                  <a class="btn sm" href="/admin/briefs/${esc(b.id)}">阅读</a>
                </div>`).join("")}</div>`
              : emptyBlock("还没有日报")
          }
        </section>
      </div>

      <div class="stack">
        <section class="card">
          <div class="card-head"><h2>配置</h2></div>
          <div class="card-body">
            <dl class="kv">
              <dt>频道 ID</dt><dd>${shortId(channel.id, 12)}</dd>
              <dt>类型</dt><dd><span class="pill">${esc(channel.kind)}</span></dd>
              <dt>状态</dt><dd>${enabledBadge(channel.enabled)}</dd>
              <dt>时间表</dt><dd>${esc(scheduleText)}</dd>
              <dt>时区</dt><dd>Asia/Shanghai</dd>
              <dt>连接器</dt><dd>${[...enabledIds].length ? [...enabledIds].map(id => `<span class="pill">${esc(connectors.find(c => c.id === id)?.name || id.slice(0, 8))}</span>`).join(" ") : "未启用"}</dd>
              <dt>创建</dt><dd>${fmtTime(channel.created_at)}</dd>
            </dl>
            <div class="form-actions" style="margin-top:16px;justify-content:flex-start">
              <form method="post" action="/admin/channels/${esc(channel.id)}/run"><button class="btn accent sm" ${busy ? "disabled" : ""}>立即运行一期</button></form>
            </div>
          </div>
        </section>

        <section class="card">
          <div class="card-head"><h2>提示词与口吻</h2></div>
          <div class="card-body">
            <div class="field"><label>提示词</label><textarea class="inp" name="prompt" form="ch-edit">${esc(channel.prompt)}</textarea></div>
            <div class="field" style="margin-top:12px"><label>口吻</label><input class="inp" name="tone" form="ch-edit" value="${esc(channel.tone)}"></div>
            <form id="ch-edit" method="post" action="/admin/channels/${esc(channel.id)}/edit" class="form" style="margin-top:12px">
              <div class="field-row">
                <div class="field"><label for="ch-ename">名称</label><input class="inp" id="ch-ename" name="name" value="${esc(channel.name)}"></div>
                <div class="field"><label for="ch-eenabled">启用</label><select class="inp" id="ch-eenabled" name="enabled"><option value="1"${channel.enabled ? " selected" : ""}>启用</option><option value="0"${channel.enabled ? "" : " selected"}>停用</option></select></div>
              </div>
              <div class="field"><label>连接器</label>
                <div style="display:grid;gap:6px">
                  ${connectors.length
                    ? connectors.map(c => `<label style="display:flex;gap:8px;align-items:center;font-weight:400;font-size:13px"><input type="checkbox" name="connectorIds" value="${esc(c.id)}"${enabledIds.has(c.id) ? " checked" : ""}> ${esc(c.name)} <span class="pill">${esc(c.kind)}</span></label>`).join("")
                    : `<span class="hint">还没有连接器</span>`}
                </div>
              </div>
              <div class="field"><label>采集时间（Asia/Shanghai，逗号分隔 HH:MM）</label>
                <div style="display:grid;gap:6px">
                  ${dayNames.map(([k, label]) => `<div style="display:flex;gap:8px;align-items:center"><span style="width:38px;font-size:12px;color:var(--muted)">${label}</span><input class="inp" name="sched_${k}" placeholder="08:00" value="${esc((schedule[k] || []).join(","))}"></div>`).join("")}
                </div>
              </div>
              <button class="btn primary block" ${busy ? "disabled" : ""}>保存修改</button>
              ${busy ? `<div class="note">运行进行中，频道暂时不可编辑（409）。</div>` : ""}
            </form>
          </div>
        </section>
      </div>
    </div>`;

  return pageShell(ctx, {
    active: "channels",
    title: channel.name,
    eyebrow: "频道详情",
    description: channel.prompt.slice(0, 130),
    crumbs: `<a href="/admin/channels">频道</a> <span>/</span> <span>${esc(channel.name)}</span>`,
    body,
  });
}

/* ------------------------------------------------------------------ briefs */

export function briefsPage(ctx, { ok = "", bad = "" } = {}) {
  const rows = ctx.all(`SELECT b.*, c.name AS channel_name FROM briefs b JOIN channels c ON c.id=b.channel_id ORDER BY b.created_at DESC`);
  const body = `
    ${flashes(ok, bad)}
    <section class="card">
      <div class="card-head"><h2>全部日报</h2><span class="meta">${rows.length} 份</span></div>
      ${
        dataTable({
          columns: [
            { label: "标题", cell: b => `<a class="cell-link" href="/admin/briefs/${esc(b.id)}">${esc(b.title)}</a>` },
            { label: "频道", cell: b => `<a href="/admin/channels/${esc(b.channel_id)}">${esc(b.channel_name)}</a>` },
            { label: "条目", cell: b => {
                const sections = JSON.parse(b.sections_json || "[]");
                const items = sections.reduce((n, s) => n + (s.items?.length || 0), 0);
                return `${sections.length} 节 / ${items} 条`;
              } },
            { label: "发布", cls: "nowrap", cell: b => fmtTime(b.created_at) },
            { label: "操作", cell: b => `<a class="btn sm quiet" href="/admin/briefs/${esc(b.id)}">阅读</a>` },
          ],
          rows,
          empty: emptyBlock("还没有日报", "完成一次成功运行后会出现。"),
        })
      }
    </section>`;
  return pageShell(ctx, {
    active: "briefs",
    title: "日报",
    eyebrow: "Content",
    description: "每一期日报都引用当时的素材原文，可追溯、可重读。",
    body,
  });
}

export function briefDetailPage(ctx, { brief, ok = "", bad = "" } = {}) {
  const channel = ctx.get("SELECT * FROM channels WHERE id=?", brief.channel_id);
  const run = ctx.get("SELECT * FROM runs WHERE id=?", brief.run_id);
  const sections = JSON.parse(brief.sections_json || "[]");
  const itemIds = [...new Set(sections.flatMap(s => (s.items || []).flatMap(i => i.itemIds || [])))];
  const items = itemIds.length
    ? ctx.all(`SELECT * FROM items WHERE id IN (${itemIds.map(() => "?").join(",")})`, ...itemIds)
    : [];
  const itemMap = new Map(items.map(i => [i.id, i]));

  const body = `
    ${flashes(ok, bad)}
    <div class="cols-main">
      <section class="card">
        <div class="card-head"><h2>正文</h2><span class="meta">${sections.length} 节</span></div>
        <div class="card-body">
          <div class="section-list">
            ${sections.map((s, si) => `<div class="sec">
              <div class="sec-head">${esc(s.title || `第 ${si + 1} 节`)}</div>
              ${(s.items || []).map(it => `<div class="sec-item">
                <h4>${esc(it.title || "未命名条目")}</h4>
                <p>${esc(it.summary || "")}</p>
                ${(it.itemIds || []).length ? `<div class="ids">${it.itemIds.map(id => `<a class="pill" href="#item-${esc(id)}">${esc(id.slice(0, 12))}…</a>`).join("")}</div>` : ""}
              </div>`).join("") || `<div class="sec-item"><p class="mono">本节没有条目</p></div>`}
            </div>`).join("") || emptyBlock("这一期没有结构化分节")}
          </div>
        </div>
      </section>

      <div class="stack">
        <section class="card">
          <div class="card-head"><h2>元信息</h2></div>
          <div class="card-body">
            <dl class="kv">
              <dt>日报 ID</dt><dd>${shortId(brief.id, 14)}</dd>
              <dt>频道</dt><dd><a href="/admin/channels/${esc(brief.channel_id)}">${esc(channel?.name || "—")}</a></dd>
              <dt>运行</dt><dd><a href="/admin/runs/${esc(brief.run_id)}">${shortId(brief.run_id, 12)}</a></dd>
              <dt>发布</dt><dd>${fmtTime(brief.created_at)}</dd>
              <dt>素材</dt><dd>${itemIds.length} 条引用</dd>
            </dl>
            ${brief.memory_summary ? `<div class="note" style="margin-top:14px">${esc(brief.memory_summary)}</div>` : ""}
            <div class="form-actions" style="justify-content:flex-start;margin-top:14px">
              <form method="post" action="/admin/briefs/${esc(brief.id)}/regenerate"><button class="btn sm">重新生成一期</button></form>
            </div>
          </div>
        </section>

        <section class="card">
          <div class="card-head"><h2>引用素材</h2><span class="meta">${items.length} 条</span></div>
          ${items.length ? `<div class="rows">${items.map(i => `<div class="row" id="item-${esc(i.id)}">
              <div class="t"><b>${esc(i.title)}</b><small>${esc(i.url)}</small></div>
              <span class="pill">${esc(i.connector_id.slice(0, 8))}</span>
            </div>`).join("")}</div>` : emptyBlock("没有引用素材")}
        </section>
      </div>
    </div>`;

  return pageShell(ctx, {
    active: "briefs",
    title: brief.title,
    eyebrow: "日报详情",
    description: `${channel?.name || ""} · ${fmtTime(brief.created_at)}`,
    crumbs: `<a href="/admin/briefs">日报</a> <span>/</span> <span>${esc(brief.title)}</span>`,
    body,
  });
}

/* -------------------------------------------------------------------- runs */

export function runsPage(ctx, { query = {} } = {}) {
  const state = query.state || "";
  const rows = ctx.all(
    `SELECT r.*, c.name AS channel_name FROM runs r JOIN channels c ON c.id=r.channel_id
      ${state ? "WHERE r.state=?" : ""} ORDER BY r.created_at DESC`,
    ...(state ? [state] : [])
  );
  const page = pager({ items: rows, nextCursor: null }, "/admin/runs", state ? { state } : {});
  const states = ["", "queued", "collecting", "writing", "published", "failed", "missed"];
  const body = `
    <div class="searchbar">
      ${states.map(s => `<a class="btn sm${s === state ? " primary" : ""}" href="/admin/runs${s ? `?state=${s}` : ""}">${s ? esc(s) : "全部"}</a>`).join("")}
    </div>
    <section class="card">
      <div class="card-head"><h2>运行记录</h2><span class="meta">${rows.length} 条</span></div>
      ${
        dataTable({
          columns: [
            { label: "状态", cell: r => stateBadge(r.state) },
            { label: "频道", cell: r => `<a class="cell-link" href="/admin/channels/${esc(r.channel_id)}">${esc(r.channel_name)}</a>` },
            { label: "触发", cell: r => `<span class="pill">${esc(r.trigger)}</span>` },
            { label: "开始", cls: "nowrap", cell: r => fmtTime(r.started_at) },
            { label: "结束", cls: "nowrap", cell: r => fmtTime(r.finished_at) },
            { label: "备注", cls: "mono", optional: true, cell: r => esc(r.missed_reason || "") },
            { label: "操作", cell: r => `<a class="btn sm quiet" href="/admin/runs/${esc(r.id)}">详情</a>` },
          ],
          rows,
          empty: emptyBlock("没有匹配的运行记录"),
        }) + page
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
  const briefRow = ctx.get("SELECT * FROM briefs WHERE run_id=? ORDER BY created_at DESC LIMIT 1", run.id);
  const resumable = run.state === "failed" && run.resume_count < 1;

  const body = `
    ${flashes(ok, bad)}
    <div class="cols-main">
      <div class="stack">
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
              <dt>触发</dt><dd><span class="pill">${esc(run.trigger)}</span></dd>
              <dt>开始</dt><dd>${fmtTime(run.started_at)}</dd>
              <dt>结束</dt><dd>${fmtTime(run.finished_at)}</dd>
              <dt>续跑次数</dt><dd>${run.resume_count}</dd>
              <dt>原因</dt><dd>${esc(run.missed_reason || "—")}</dd>
            </dl>
            ${
              briefRow
                ? `<div class="note" style="margin-top:14px">本期日报：<a href="/admin/briefs/${esc(briefRow.id)}">${esc(briefRow.title)}</a></div>`
                : ""
            }
            <div class="form-actions" style="justify-content:flex-start;margin-top:14px">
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

export function connectorsPage(ctx, { ok = "", bad = "" } = {}) {
  const rows = ctx.all("SELECT * FROM connectors ORDER BY created_at DESC");
  const body = `
    ${flashes(ok, bad)}
    <div class="cols-main">
      <section class="card">
        <div class="card-head"><h2>连接器</h2><span class="meta">${rows.length} 个</span></div>
        ${
          dataTable({
            columns: [
              { label: "名称", cell: c => `<b>${esc(c.name)}</b>` },
              { label: "类型", cell: c => `<span class="pill">${esc(c.kind)}</span>` },
              { label: "状态", cell: c => enabledBadge(c.enabled) },
              { label: "配置", cls: "mono", optional: true, cell: c => {
                  const cfg = JSON.parse(c.config_json || "{}");
                  return cfg.url ? esc(cfg.url) : Object.keys(cfg).length ? "已配置（已隐藏）" : "无配置";
                } },
              { label: "创建", cls: "nowrap", cell: c => fmtTime(c.created_at, { short: true }) },
            ],
            rows,
            empty: emptyBlock("还没有连接器", "RSS / GitHub / HN 是最常用的三种。"),
          })
        }
      </section>

      <section class="card">
        <div class="card-head"><h2>新建连接器</h2></div>
        <div class="card-pad">
          <form method="post" action="/admin/connectors" class="form">
            <div class="field"><label for="cn-name">名称</label><input class="inp" id="cn-name" name="name" required placeholder="HN 首页"></div>
            <div class="field"><label for="cn-kind">类型</label><select class="inp" id="cn-kind" name="kind"><option value="rss">RSS / Atom</option><option value="hn">Hacker News</option><option value="github">GitHub</option></select></div>
            <div class="field"><label for="cn-url">Feed URL</label><input class="inp" id="cn-url" name="url" type="url" placeholder="https://hnrss.org/frontpage"><span class="hint">留空则使用该类型的默认地址。</span></div>
            <button class="btn primary block">添加连接器</button>
          </form>
        </div>
      </section>
    </div>`;
  return pageShell(ctx, {
    active: "connectors",
    title: "连接器",
    eyebrow: "Infrastructure",
    description: "连接器是一份凭证加一份用法说明；频道启用它只是表示允许从这里取信息。",
    body,
  });
}

/* --------------------------------------------------------------- providers */

export function providersPage(ctx, { ok = "", bad = "" } = {}) {
  const rows = ctx.all("SELECT * FROM model_providers ORDER BY created_at DESC");
  const envReady = Boolean(process.env.LLM_BASE_URL && process.env.LLM_API_KEY);
  const protocol = process.env.LLM_PROTOCOL === "anthropic" ? "anthropic" : "openai-compatible";
  const model = process.env.LLM_MODEL || "—";
  const body = `
    ${flashes(ok, bad)}
    <div class="cols-main">
      <div class="stack">
        <section class="card">
          <div class="card-head"><h2>运行环境模型</h2><span class="meta">来自 systemd 环境</span></div>
          <div class="card-body">
            <dl class="kv">
              <dt>状态</dt><dd>${envReady ? `<span class="badge ok">已配置</span>` : `<span class="badge warn">未配置</span>`}</dd>
              <dt>协议</dt><dd><span class="pill">${esc(protocol)}</span></dd>
              <dt>模型</dt><dd class="mono">${esc(model)}</dd>
              <dt>API Key</dt><dd>${envReady ? "•••••••• 已隐藏" : "—"}</dd>
            </dl>
            <div class="note" style="margin-top:14px">生产模型直接从服务环境读取；后台不保存、不回显、不落库 API Key。</div>
          </div>
        </section>

        <section class="card">
          <div class="card-head"><h2>已登记 Provider</h2><span class="meta">${rows.length} 个</span></div>
          ${
            dataTable({
              columns: [
                { label: "名称", cell: p => `<b>${esc(p.name)}</b>` },
                { label: "协议", cell: p => `<span class="pill">${esc(p.kind)}</span>` },
                { label: "配置", cls: "mono", optional: true, cell: p => {
                    const cfg = JSON.parse(p.config_json || "{}");
                    const safe = Object.fromEntries(Object.entries(cfg).filter(([k]) => !/key|token|secret|password/i.test(k)));
                    return Object.keys(safe).length ? esc(JSON.stringify(safe)) : "—";
                  } },
                { label: "状态", cell: p => enabledBadge(p.enabled) },
              ],
              rows,
              empty: emptyBlock("还没有登记 Provider", "运行环境已配置时不会影响生产写作。"),
            })
          }
        </section>
      </div>

      <section class="card">
        <div class="card-head"><h2>登记 Provider</h2></div>
        <div class="card-pad">
          <form method="post" action="/admin/providers" class="form">
            <div class="field"><label for="pv-name">名称</label><input class="inp" id="pv-name" name="name" required placeholder="CommandCode"></div>
            <div class="field"><label for="pv-kind">协议</label><select class="inp" id="pv-kind" name="kind"><option>openai-compatible</option><option>anthropic</option></select></div>
            <div class="field"><label for="pv-url">Base URL</label><input class="inp" id="pv-url" name="baseUrl" type="url" placeholder="https://provider.example/v1"></div>
            <div class="note">不要在后台填写 API Key；生产 Key 由服务环境注入。</div>
            <button class="btn primary block">保存</button>
          </form>
        </div>
      </section>
    </div>`;
  return pageShell(ctx, {
    active: "providers",
    title: "模型",
    eyebrow: "Infrastructure",
    description: "生产写作使用服务环境中的模型凭证；此页只做登记与状态核对。",
    body,
  });
}

/* ------------------------------------------------------------------ users */

export function usersPage(ctx, { ok = "", bad = "", created = null } = {}) {
  const rows = ctx.all(`SELECT u.id, u.name, u.created_at, u.last_login_at, (u.password_hash IS NOT NULL) AS has_password, (SELECT count(*) FROM channels c WHERE c.user_id=u.id) AS channel_count FROM users u ORDER BY u.created_at DESC`);
  const body = `
    ${flashes(ok, bad)}
    ${
      created
        ? `<section class="card" style="margin-bottom:16px;border-color:#cfe6da">
            <div class="card-head" style="background:var(--ok-soft);border-color:#cfe6da"><h2>新用户已创建 · Token 只显示一次</h2></div>
            <div class="card-pad">
              <dl class="kv"><dt>用户</dt><dd>${esc(created.name)}</dd><dt>Token</dt><dd class="mono" style="word-break:break-all">${esc(created.token)}</dd></dl>
              <div class="note" style="margin-top:12px">请立刻复制并通过安全渠道交给使用者；关闭页面后无法再次查看。</div>
            </div>
          </section>`
        : ""
    }
    <div class="cols-main">
      <section class="card">
        <div class="card-head"><h2>用户</h2><span class="meta">${rows.length} 个</span></div>
        ${dataTable({
          columns: [
            { label: "用户", cell: u => `<span style="display:flex;align-items:center;gap:8px"><span class="avatar">${initials(u.name)}</span><b>${esc(u.name)}</b></span>` },
            { label: "后台登录", cell: u => (u.has_password ? `<span class="badge ok">已设置密码</span>` : `<span class="badge neutral">未设密码</span>`) },
            { label: "最近登录", cls: "nowrap", optional: true, cell: u => (u.last_login_at ? fmtTime(u.last_login_at) : "—") },
            { label: "频道", cell: u => String(u.channel_count) },
            { label: "注册", cls: "nowrap", cell: u => fmtTime(u.created_at, { short: true }) },
          ],
          rows,
          empty: emptyBlock("还没有用户"),
        })}
      </section>

      <section class="card">
        <div class="card-head"><h2>创建用户</h2></div>
        <div class="card-pad">
          <form method="post" action="/admin/users" class="form">
            <div class="field"><label for="u-name">用户名</label><input class="inp" id="u-name" name="name" required placeholder="例如：admin"></div>
            <div class="field"><label for="u-pass">初始密码</label><input class="inp" id="u-pass" name="password" type="password" minlength="8" required autocomplete="new-password" placeholder="至少 8 位"><span class="hint">密码以 bcrypt 哈希保存，创建后无法查看。</span></div>
            <div class="note">只有设置了密码的用户才能登录管理后台。</div>
            <button class="btn primary block">创建账号</button>
          </form>
        </div>
      </section>

      <section class="card">
        <div class="card-head"><h2>重置密码</h2></div>
        <div class="card-pad">
          <form method="post" action="/admin/users/password" class="form">
            <div class="field"><label for="rp-name">用户名</label><input class="inp" id="rp-name" name="name" required placeholder="已存在的用户名"></div>
            <div class="field"><label for="rp-pass">新密码</label><input class="inp" id="rp-pass" name="password" type="password" minlength="8" required autocomplete="new-password" placeholder="至少 8 位"></div>
            <button class="btn block">重置密码</button>
          </form>
        </div>
      </section>
    </div>`;
  return pageShell(ctx, {
    active: "users",
    title: "用户",
    eyebrow: "Governance",
    description: "每个用户拥有独立的频道与 Bearer Token。",
    body,
  });
}

/* ------------------------------------------------------------------ presets */

export function presetsPage(ctx, { ok = "", bad = "" } = {}) {
  const rows = ctx.all("SELECT * FROM presets ORDER BY created_at DESC");
  const body = `
    ${flashes(ok, bad)}
    <div class="cols-main">
      <section class="card">
        <div class="card-head"><h2>预设模板</h2><span class="meta">${rows.length} 个</span></div>
        ${
          rows.length
            ? `<div class="rows">${rows.map(p => `<div class="row">
                <div class="t"><b>${esc(p.name)}</b><small>${esc((p.prompt || "").slice(0, 90))}</small></div>
                <span class="pill">${esc(p.tone || "默认口吻")}</span>
              </div>`).join("")}</div>`
            : emptyBlock("还没有预设模板", "预设用于快速实例化一个频道。")
        }
      </section>

      <section class="card">
        <div class="card-head"><h2>新建预设</h2></div>
        <div class="card-pad">
          <form method="post" action="/admin/presets" class="form">
            <div class="field"><label for="ps-name">名称</label><input class="inp" id="ps-name" name="name" required placeholder="AI 前沿"></div>
            <div class="field"><label for="ps-tone">口吻</label><input class="inp" id="ps-tone" name="tone" placeholder="冷静、具体、不吹不黑"></div>
            <div class="field"><label for="ps-prompt">提示词</label><textarea class="inp" id="ps-prompt" name="prompt" required placeholder="追踪过去 24 小时内…"></textarea></div>
            <button class="btn primary block">保存预设</button>
          </form>
        </div>
      </section>
    </div>`;
  return pageShell(ctx, {
    active: "presets",
    title: "预设模板",
    eyebrow: "Content",
    description: "用户实例化预设时会一次性拷贝，之后各改各的。",
    body,
  });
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
              return `<div class="row">
                <div class="t">
                  <b>${esc(channel?.name || p.channel_id)}</b>
                  <small class="mono">${esc(p.patch_json.slice(0, 120))}</small>
                </div>
                <div style="display:flex;gap:6px;align-items:center">
                  <span class="badge ${p.status === "pending" ? "warn" : p.status === "applied" ? "ok" : "neutral"}">${esc(p.status)}</span>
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

export function auditPage(ctx) {
  const rows = ctx.all("SELECT * FROM audit_log ORDER BY id DESC LIMIT 200");
  const body = `
    <section class="card">
      <div class="card-head"><h2>审计日志</h2><span class="meta">最近 ${rows.length} 条</span></div>
      ${dataTable({
        columns: [
          { label: "动作", cell: a => `<b>${esc(a.action)}</b>` },
          { label: "实体", cell: a => `<span class="pill">${esc(a.entity_type)}</span>` },
          { label: "实体 ID", cell: a => (a.entity_id ? shortId(a.entity_id, 12) : "—") },
          { label: "时间", cls: "nowrap", cell: a => fmtTime(a.created_at) },
        ],
        rows,
        empty: emptyBlock("还没有审计记录"),
      })}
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

export function settingsPage(ctx, { ok = "", bad = "" } = {}) {
  const get = (key, fallback) => {
    const row = ctx.get("SELECT value FROM admin_settings WHERE key=?", key);
    return row ? Number(row.value) || fallback : fallback;
  };
  const maxTotal = get("maxTotal", 8);
  const maxCollectors = get("maxCollectors", 4);
  const body = `
    ${flashes(ok, bad)}
    <div class="cols-main">
      <section class="card">
        <div class="card-head"><h2>并发与运行配置</h2></div>
        <div class="card-pad">
          <form method="post" action="/admin/settings" class="form">
            <div class="field-row">
              <div class="field"><label for="st-total">Agent 总并发</label><input class="inp" id="st-total" name="maxTotal" type="number" min="1" max="64" value="${maxTotal}"><span class="hint">采集 + 生成 + Ask 的 agent 总数上限。</span></div>
              <div class="field"><label for="st-col">采集并发</label><input class="inp" id="st-col" name="maxCollectors" type="number" min="1" max="32" value="${maxCollectors}"><span class="hint">同时运行的采集子 agent 上限。</span></div>
            </div>
            <div class="note">保存在数据库中，服务重启后生效；不会中断正在进行的运行。</div>
            <button class="btn primary">保存配置</button>
          </form>
        </div>
      </section>

      <section class="card">
        <div class="card-head"><h2>运行环境</h2></div>
        <div class="card-body">
          <dl class="kv">
            <dt>Node</dt><dd class="mono">${esc(process.version)}</dd>
            <dt>时区</dt><dd>Asia/Shanghai</dd>
            <dt>模型协议</dt><dd><span class="pill">${esc(process.env.LLM_PROTOCOL === "anthropic" ? "anthropic" : "openai-compatible")}</span></dd>
            <dt>模型</dt><dd class="mono">${esc(process.env.LLM_MODEL || "—")}</dd>
            <dt>数据库</dt><dd class="mono">${esc(process.env.DB_PATH || "data/reach-news.sqlite")}</dd>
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
