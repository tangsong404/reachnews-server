import { styles } from "./css.mjs";

export function esc(value = "") {
  return String(value ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

const STATE_BADGE = {
  published: ["ok", "已发布"],
  collecting: ["live", "采集中"],
  writing: ["live", "写作中"],
  queued: ["neutral", "排队中"],
  failed: ["bad", "失败"],
  missed: ["warn", "未产出"],
  cancelled: ["neutral", "已取消"],
};
export function stateBadge(state) {
  const [tone, label] = STATE_BADGE[state] || ["neutral", state || "未知"];
  return `<span class="badge ${tone}">${esc(label)}</span>`;
}

export function enabledBadge(on) {
  return on ? `<span class="badge ok">启用</span>` : `<span class="badge neutral">停用</span>`;
}

export function fmtTime(value, { short = false } = {}) {
  if (!value) return "—";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return esc(value);
  const p = n => String(n).padStart(2, "0");
  const base = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  return short ? base : `${base} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export function shortId(id, head = 8) {
  if (!id) return "—";
  return `<span class="mono">${esc(String(id).slice(0, head))}…</span>`;
}

export function initials(name = "?") {
  const text = String(name).trim();
  return esc(text.slice(0, 1).toUpperCase() || "?");
}

const NAV = [
  {
    label: "数据",
    items: [
      { href: "/admin/channels", key: "channels", label: "频道", icon: "▤", count: "channels" },
      { href: "/admin/briefs", key: "briefs", label: "日报", icon: "▦", count: "briefs" },
      { href: "/admin/runs", key: "runs", label: "运行记录", icon: "↻", count: "runs" },
      { href: "/admin/users", key: "users", label: "用户", icon: "◍", count: "users" },
      // 邀请码放在「数据」组：它管的是谁能进来，和用户是同一件事的两个面。
      { href: "/admin/invites", key: "invites", label: "邀请码", icon: "✦" },
    ],
  },
  {
    label: "配置",
    items: [
      { href: "/admin/agents", key: "agents", label: "Agent 配置", icon: "◆" },
      { href: "/admin/connectors", key: "connectors", label: "连接器", icon: "⊞" },
      { href: "/admin/environment", key: "environment", label: "环境变量", icon: "≡" },
      { href: "/admin/skills", key: "skills", label: "技能", icon: "✧" },
      { href: "/admin/providers", key: "providers", label: "模型", icon: "◈", count: "providers" },
      { href: "/admin/settings", key: "settings", label: "设置", icon: "⚙" },
      { href: "/admin/pending", key: "pending", label: "待确认", icon: "？", count: "pending" },
      { href: "/admin/audit", key: "audit", label: "审计", icon: "≣" },
    ],
  },
];

/**
 * 模态框：用原生 <dialog> 承载表单，页面上只留触发按钮。
 * 自带焦点管理、Esc 关闭、遮罩点击关闭；不依赖任何前端框架。
 */
export function modalButton({ id, label, variant = "primary" }) {
  return `<button type="button" class="btn ${variant}" data-modal-open="${esc(id)}">${esc(label)}</button>`;
}

export function modal({ id, title, body, submitLabel = "保存", submitVariant = "primary", formAction, formMethod = "post" }) {
  return `<dialog class="modal" id="${esc(id)}" aria-labelledby="${esc(id)}-title">
    <form method="${esc(formMethod)}" action="${esc(formAction)}" class="modal-form">
      <div class="modal-head">
        <h2 id="${esc(id)}-title">${esc(title)}</h2>
        <button type="button" class="modal-close" data-modal-close aria-label="关闭">×</button>
      </div>
      <div class="modal-body">${body}</div>
      <div class="modal-foot">
        <button type="button" class="btn" data-modal-close>取消</button>
        <button class="btn ${esc(submitVariant)}">${esc(submitLabel)}</button>
      </div>
    </form>
  </dialog>`;
}

/**
 * 只读弹窗：没有表单、没有提交按钮，只展示内容 + 关闭。
 * 用于订阅者列表这类「看看就好」的地方，避免在查看弹窗里放一个
 * 容易误点的 destructive 主按钮。
 */
export function modalView({ id, title, body }) {
  return `<dialog class="modal" id="${esc(id)}" aria-labelledby="${esc(id)}-title">
    <div class="modal-head">
      <h2 id="${esc(id)}-title">${esc(title)}</h2>
      <button type="button" class="modal-close" data-modal-close aria-label="关闭">×</button>
    </div>
    <div class="modal-body">${body}</div>
    <div class="modal-foot">
      <button type="button" class="btn" data-modal-close>关闭</button>
    </div>
  </dialog>`;
}

/** 所有页面共用：打开/关闭、遮罩点击、Esc、焦点回位。 */
const MODAL_SCRIPT = `<script>
(function(){
  // 未保存改动保护：弹窗表单里改过内容后，点取消、点遮罩或按 Esc 关闭时先确认。
  // 提交成功会清掉标记，正常提交不受影响。
  document.querySelectorAll("dialog.modal form").forEach(function(form){
    form.addEventListener("input", function(){ form.__dirty = true; });
    form.addEventListener("change", function(){ form.__dirty = true; });
    form.addEventListener("submit", function(){ form.__dirty = false; });
  });
  function closeDialog(dialog){
    var form = dialog.querySelector("form");
    if (form && form.__dirty && !window.confirm("有未保存的改动，确定要关闭吗？")) return;
    // 确认关闭后清掉标记，否则离开页面时 beforeunload 还会再问一次。
    if (form) form.__dirty = false;
    if (dialog.open) dialog.close();
    var trigger = dialog.__trigger;
    if (trigger) { trigger.focus(); dialog.__trigger = null; }
  }
  document.querySelectorAll("[data-modal-open]").forEach(function(btn){
    btn.addEventListener("click", function(){
      var dialog = document.getElementById(btn.getAttribute("data-modal-open"));
      if (!dialog) return;
      dialog.__trigger = btn;
      if (typeof dialog.showModal === "function") dialog.showModal();
      else dialog.setAttribute("open", "");
      var first = dialog.querySelector("input:not([type=hidden]), select, textarea");
      if (first) first.focus();
    });
  });
  document.querySelectorAll("dialog.modal").forEach(function(dialog){
    dialog.querySelectorAll("[data-modal-close]").forEach(function(btn){
      btn.addEventListener("click", function(){ closeDialog(dialog); });
    });
    // 点遮罩关闭：点击目标是 dialog 本身（面板之外）时关闭
    dialog.addEventListener("click", function(e){
      if (e.target === dialog) closeDialog(dialog);
    });
    dialog.addEventListener("cancel", function(e){ e.preventDefault(); closeDialog(dialog); });
    dialog.addEventListener("close", function(){
      var trigger = dialog.__trigger;
      if (trigger) { trigger.focus(); dialog.__trigger = null; }
    });
  });
  // 采集时间：闹钟式——选一个时间、点重复的星期，点添加生成一条提醒。
  // 页面上可能有多个频道编辑器弹窗，所有查询都从触发按钮所在的 .alarm 就近取。
  var WEEK_KEYS = ["mon","tue","wed","thu","fri","sat","sun"];
  var WEEK_LABELS = ["周一","周二","周三","周四","周五","周六","周日"];

  function weekdayLabel(days){
    var picked = WEEK_KEYS.filter(function(k){ return days.indexOf(k) !== -1; });
    if (!picked.length) return "不重复";
    if (picked.length === 7) return "每天";
    var idx = picked.map(function(k){ return WEEK_KEYS.indexOf(k); });
    var contiguous = idx.every(function(v, i){ return i === 0 || v === idx[i-1] + 1; });
    var labels = picked.map(function(k){ return WEEK_LABELS[WEEK_KEYS.indexOf(k)]; });
    if (contiguous && labels.length > 2) return labels[0] + "至" + labels[labels.length-1];
    return labels.join("、");
  }

  function syncEmptyState(alarm){
    var list = alarm.querySelector("[data-alarm-list]");
    if (!list) return;
    var hasRow = Boolean(list.querySelector("[data-alarm-row]"));
    var empty = list.querySelector("[data-alarm-empty]");
    if (!hasRow && !empty) {
      var div = document.createElement("div");
      div.className = "alarm-empty";
      div.setAttribute("data-alarm-empty", "");
      div.textContent = "还没有采集时间。选一个时间、勾选重复的星期，然后点添加。";
      list.appendChild(div);
    } else if (hasRow && empty) {
      empty.remove();
    }
  }

  document.querySelectorAll(".alarm").forEach(function(alarm){
    var picker = alarm.querySelector("[data-week-picker]");
    var timeInput = alarm.querySelector("[data-alarm-time]");
    var addBtn = alarm.querySelector("[data-alarm-add]");
    if (!picker || !timeInput || !addBtn) return;

    picker.querySelectorAll("[data-week]").forEach(function(btn){
      btn.addEventListener("click", function(){
        var on = btn.getAttribute("aria-pressed") === "true";
        btn.setAttribute("aria-pressed", on ? "false" : "true");
        btn.classList.toggle("is-on", !on);
      });
    });

    addBtn.addEventListener("click", function(){
      var time = (timeInput.value || "").trim();
      var days = Array.prototype.slice.call(picker.querySelectorAll('[data-week][aria-pressed="true"]'))
        .map(function(b){ return b.getAttribute("data-week"); })
        .filter(function(k){ return WEEK_KEYS.indexOf(k) !== -1; });
      if (!time || !days.length) {
        // 缺时间或没选星期时给出明确提示，而不是静默失败。
        timeInput.focus();
        alarm.classList.add("alarm-error");
        setTimeout(function(){ alarm.classList.remove("alarm-error"); }, 1200);
        return;
      }

      // 已经存在的同一条（同时间同星期集合）不重复添加。
      var signature = time + "|" + days.slice().sort().join(",");
      var exists = Array.prototype.slice.call(alarm.querySelectorAll("[data-alarm-row]")).some(function(row){
        return row.getAttribute("data-time") + "|" + row.getAttribute("data-days").split(",").sort().join(",") === signature;
      });
      if (exists) { timeInput.value = ""; return; }

      var row = document.createElement("div");
      row.className = "alarm-row";
      row.setAttribute("data-alarm-row", "");
      row.setAttribute("data-time", time);
      row.setAttribute("data-days", days.join(","));

      var timeEl = document.createElement("span");
      timeEl.className = "alarm-time";
      timeEl.textContent = time;
      var daysEl = document.createElement("span");
      daysEl.className = "alarm-days";
      daysEl.textContent = weekdayLabel(days);
      var rm = document.createElement("button");
      rm.type = "button";
      rm.className = "time-remove";
      rm.setAttribute("data-remove-reminder", "");
      rm.setAttribute("aria-label", "删除这条采集时间");
      rm.textContent = "×";
      row.appendChild(timeEl);
      row.appendChild(daysEl);
      row.appendChild(rm);

      days.forEach(function(day){
        var hidden = document.createElement("input");
        hidden.type = "hidden";
        hidden.name = "sched_" + day;
        hidden.value = time;
        row.appendChild(hidden);
      });

      var list = alarm.querySelector("[data-alarm-list]");
      list.appendChild(row);
      syncEmptyState(alarm);
      // 闹钟条目是 JS 生成的隐藏字段，不触发 input 事件，这里直接标记改动。
      var alarmForm = alarm.closest("form");
      if (alarmForm) alarmForm.__dirty = true;

      // 重置输入：清空时间、取消星期选择，方便连续添加下一条。
      timeInput.value = "";
      picker.querySelectorAll("[data-week]").forEach(function(b){
        b.setAttribute("aria-pressed", "false");
        b.classList.remove("is-on");
      });
      timeInput.focus();
    });
  });

  // 连接器：点胶囊上的 × 移除；点「添加连接器」展开未选列表；选中后变胶囊。
  function syncConnectorEmpty(picker){
    var chosen = picker.querySelector("[data-chosen]");
    if (!chosen) return;
    var hasChip = Boolean(chosen.querySelector("[data-connector-chip]"));
    var empty = chosen.querySelector("[data-empty]");
    if (!hasChip && !empty) {
      var span = document.createElement("span");
      span.className = "meta";
      span.setAttribute("data-empty", "");
      span.textContent = "未选择连接器";
      chosen.appendChild(span);
    } else if (hasChip && empty) {
      empty.remove();
    }
  }

  document.querySelectorAll("[data-connector-picker]").forEach(function(picker){
    var toggle = picker.querySelector("[data-connector-toggle]");
    var menu = picker.querySelector("[data-connector-menu]");
    if (!toggle || !menu) return;

    function closeMenu(){
      menu.hidden = true;
      toggle.setAttribute("aria-expanded", "false");
    }
    toggle.addEventListener("click", function(e){
      e.stopPropagation();
      var willOpen = menu.hidden;
      menu.hidden = !willOpen;
      toggle.setAttribute("aria-expanded", willOpen ? "true" : "false");
    });
    // Esc 关闭下拉。
    picker.addEventListener("keydown", function(e){
      if (e.key === "Escape" && !menu.hidden) { closeMenu(); toggle.focus(); }
    });
    menu.addEventListener("click", function(e){
      var item = e.target.closest("[data-connector-pick]");
      if (!item || item.disabled) return;
      var cid = item.getAttribute("data-connector-pick");
      var chosen = picker.querySelector("[data-chosen]");
      var chip = document.createElement("span");
      chip.className = "connector-tag";
      chip.setAttribute("data-connector-chip", cid);
      chip.textContent = item.getAttribute("data-name");
      var pill = document.createElement("span");
      pill.className = "pill";
      pill.textContent = item.getAttribute("data-kind");
      chip.appendChild(pill);
      var rm = document.createElement("button");
      rm.type = "button";
      rm.className = "tag-remove";
      rm.setAttribute("data-remove-connector", cid);
      rm.setAttribute("aria-label", "移除 " + item.getAttribute("data-name"));
      rm.textContent = "×";
      chip.appendChild(rm);
      chosen.appendChild(chip);

      var hidden = document.createElement("input");
      hidden.type = "hidden";
      hidden.name = "collectorSkillIds";
      hidden.value = cid;
      picker.querySelector("[data-connector-hidden]").appendChild(hidden);

      item.disabled = true;
      item.classList.add("is-picked");
      syncConnectorEmpty(picker);
      closeMenu();
      var pickerForm = picker.closest("form");
      if (pickerForm) pickerForm.__dirty = true;
    });
  });

  // 点别处收起所有下拉。
  document.addEventListener("click", function(e){
    if (!e.target.closest("[data-connector-picker]")) {
      document.querySelectorAll("[data-connector-menu]").forEach(function(m){ m.hidden = true; });
      document.querySelectorAll("[data-connector-toggle]").forEach(function(b){ b.setAttribute("aria-expanded", "false"); });
    }
  });

  document.addEventListener("click", function(e){
    // 删除一条闹钟提醒：把它的隐藏字段一并移除。
    var rmReminder = e.target.closest("[data-remove-reminder]");
    if (rmReminder) {
      var row = rmReminder.closest("[data-alarm-row]");
      var alarm = rmReminder.closest(".alarm");
      var alarmForm = rmReminder.closest("form");
      if (row) row.remove();
      if (alarm) syncEmptyState(alarm);
      if (alarmForm) alarmForm.__dirty = true;
      return;
    }
    var rmTime = e.target.closest("[data-remove-time]");
    if (rmTime) {
      var chip = rmTime.closest(".time-chip");
      if (chip) chip.remove();
      return;
    }
    // 移除已选连接器：同时移除隐藏字段与胶囊，并让下拉项重新可选。
    var rmConn = e.target.closest("[data-remove-connector]");
    if (rmConn) {
      var connectorId = rmConn.getAttribute("data-remove-connector");
      var picker = rmConn.closest("[data-connector-picker]");
      var tag = rmConn.closest(".connector-tag");
      var connForm = rmConn.closest("form");
      var dialog = rmConn.closest("dialog");
      if (tag) tag.remove();
      if (connForm) connForm.__dirty = true;
      if (picker) {
        var hiddenWrap = picker.querySelector("[data-connector-hidden]");
        if (hiddenWrap) {
          hiddenWrap.querySelectorAll('input[name="collectorSkillIds"]').forEach(function(input){
            if (input.value === connectorId) input.remove();
          });
        }
        var item = picker.querySelector('[data-connector-pick="' + connectorId + '"]');
        if (item) { item.disabled = false; item.classList.remove("is-picked"); }
        syncConnectorEmpty(picker);
      } else {
        // 兼容旧结构（原生 select）。
        var select = dialog ? dialog.querySelector('select[name="collectorSkillIds"]') : null;
        if (select) {
          var opt = select.querySelector('option[value="' + connectorId + '"]');
          if (opt) opt.selected = false;
        }
        var wrapEl = dialog ? dialog.querySelector(".chosen-tags") : null;
        if (wrapEl && !wrapEl.querySelector(".connector-tag")) {
          wrapEl.innerHTML = '<span class="meta">未选择连接器</span>';
        }
      }
    }
  });

  // 技能绑定到哪些 agent：点圆形按钮切换，并同步隐藏字段供表单提交。
  document.querySelectorAll("[data-skill-agents]").forEach(function(form){
    var hidden = form.querySelector("[data-skill-agents-hidden]");
    if (!hidden) return;
    form.querySelectorAll("[data-skill-agent]").forEach(function(btn){
      btn.addEventListener("click", function(){
        var role = btn.getAttribute("data-skill-agent");
        var on = btn.getAttribute("aria-pressed") === "true";
        var next = !on;
        btn.setAttribute("aria-pressed", next ? "true" : "false");
        btn.classList.toggle("is-on", next);
        form.__dirty = true;
        if (next) {
          if (!hidden.querySelector('input[value="' + role + '"]')) {
            var input = document.createElement("input");
            input.type = "hidden";
            input.name = "agents";
            input.value = role;
            hidden.appendChild(input);
          }
        } else {
          hidden.querySelectorAll('input[name="agents"]').forEach(function(input){
            if (input.value === role) input.remove();
          });
        }
      });
    });
  });

  // 技能上传：把原生 file input 藏在虚线区里，点击与拖拽都落在这块区域上。
  document.querySelectorAll("[data-dropzone-input]").forEach(function(input){
    var zone = input.closest("[data-dropzone]");
    if (!zone) return;
    var form = input.closest("[data-upload-form]");
    var submit = form ? form.querySelector("[data-upload-submit]") : null;
    var main = zone.querySelector("[data-dropzone-main]");
    var sub = zone.querySelector("[data-dropzone-sub]");

    function humanSize(bytes){
      if (bytes < 1024) return bytes + " B";
      if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + " KB";
      return (bytes / 1024 / 1024).toFixed(1) + " MB";
    }

    function reflect(){
      var file = input.files && input.files[0];
      if (file) {
        // 选中后同一区域内显示文件名与大小，并允许重新选择
        main.textContent = file.name;
        sub.textContent = humanSize(file.size) + " · 点击可重新选择";
        zone.classList.add("has-file");
        if (submit) submit.disabled = false;
        // 扩展名不合规时直接拦下，不必等提交后再报错
        if (!/\.(zip|skill)$/i.test(file.name)) {
          sub.textContent = "只接受 .zip 或 .skill 文件";
          zone.classList.add("is-invalid");
          if (submit) submit.disabled = true;
        } else {
          zone.classList.remove("is-invalid");
        }
      } else {
        main.textContent = "点击选择或把 zip 拖到这里";
        sub.textContent = "单个 zip，可包含多个技能目录";
        zone.classList.remove("has-file", "is-invalid");
        if (submit) submit.disabled = true;
      }
    }

    input.addEventListener("change", reflect);

    // 拖拽：dragover 必须 preventDefault 才能接收 drop。
    ["dragenter", "dragover"].forEach(function(type){
      zone.addEventListener(type, function(e){
        e.preventDefault();
        zone.classList.add("is-dragging");
      });
    });
    ["dragleave", "dragend"].forEach(function(type){
      zone.addEventListener(type, function(e){
        e.preventDefault();
        zone.classList.remove("is-dragging");
      });
    });
    zone.addEventListener("drop", function(e){
      e.preventDefault();
      zone.classList.remove("is-dragging");
      var files = e.dataTransfer && e.dataTransfer.files;
      if (!files || !files.length) return;
      // 拖入只是选中，不自动提交
      input.files = files;
      reflect();
    });
  });

})();
</script>`;

export function layout({ user, active, title, eyebrow = "", description = "", actions = "", body, counts = {}, crumbs = "", reopen = null }) {
  const nav = NAV.map(group => `
      <div class="nav-group">
        <div class="nav-label">${esc(group.label)}</div>
        <div class="nav">
          ${group.items.map(item => {
            const c = item.count ? counts[item.count] : undefined;
            const current = item.key === active ? ' aria-current="page"' : "";
            return `<a href="${item.href}"${current}><span class="nav-ico" aria-hidden="true">${esc(item.icon || "")}</span><span>${esc(item.label)}</span>${c === undefined ? "" : `<span class="count">${c}</span>`}</a>`;
          }).join("")}
        </div>
      </div>`).join("");

  // 标题只印一次：页面名只出现在下方的 h1 里，工具栏不再重复印。
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="color-scheme" content="light">
<meta name="theme-color" content="#ffffff">
<title>${esc(title)} · Reach News</title>
<style>${styles}</style>
</head>
<body>
<div class="shell">
  <aside class="sidebar">
    <div class="side-brand">
      <a class="brand" href="/admin"><span class="brand-mark" aria-hidden="true">R</span><span class="brand-text"><span class="mark">Reach News</span><span class="tag">Admin</span></span></a>
      <button type="button" class="nav-toggle" data-nav-toggle aria-controls="admin-navigation" aria-expanded="false">展开导航</button>
    </div>
    <div class="nav-wrap" id="admin-navigation">${nav}</div>
    <div class="side-foot">
      <div class="who"><span class="dot"></span>${esc(user.name)}</div>
      <form method="post" action="/admin/logout"><button class="btn quiet sm block">退出登录</button></form>
    </div>
  </aside>
  <main class="main">
    <div class="toolbar">
      <div class="tb-right">
        <span class="tb-user"><span class="avatar">${esc(initials(user.name))}</span>${esc(user.name)}</span>
      </div>
    </div>
    <div class="content">
      ${crumbs ? `<div class="crumbs">${crumbs}</div>` : ""}
      <header class="page-head">
        <div>
          <h1>${esc(title)}</h1>
          ${description ? `<p>${esc(description)}</p>` : ""}
        </div>
        ${actions ? `<div class="head-actions">${actions}</div>` : ""}
      </header>
      ${body}
    </div>
  </main>
</div>
${MODAL_SCRIPT}
<script>
(function(){
  var button=document.querySelector('[data-nav-toggle]');
  var sidebar=document.querySelector('.sidebar');
  if(!button||!sidebar)return;
  button.addEventListener('click',function(){
    var expanded=button.getAttribute('aria-expanded')!=='true';
    button.setAttribute('aria-expanded',String(expanded));
    button.textContent=expanded?'收起导航':'展开导航';
    sidebar.classList.toggle('nav-open',expanded);
  });
})();
</script>
<script>
(function(){
  // 一键复制：[data-copy] 按钮把完整值写进剪贴板，成功后短暂显示“已复制”。
  document.addEventListener("click", function(e){
    var btn = e.target.closest("[data-copy]");
    if (!btn || !navigator.clipboard) return;
    var value = btn.getAttribute("data-copy");
    navigator.clipboard.writeText(value).then(function(){
      var old = btn.textContent;
      btn.textContent = "已复制";
      setTimeout(function(){ btn.textContent = old; }, 1200);
    });
  });
  // 非弹窗表单（设置页等）：填了内容没保存就离开页面时，浏览器提示确认。
  // 搜索框是 GET 表单，不参与；弹窗里的表单走 closeDialog 的确认。
  document.querySelectorAll("form").forEach(function(form){
    if (form.closest("dialog")) return;
    if ((form.method || "get").toLowerCase() === "get") return;
    form.addEventListener("input", function(){ form.__dirty = true; });
    form.addEventListener("change", function(){ form.__dirty = true; });
    form.addEventListener("submit", function(){ form.__dirty = false; });
  });
  window.addEventListener("beforeunload", function(e){
    var anyDirty = false;
    document.querySelectorAll("form").forEach(function(form){ if (form.__dirty) anyDirty = true; });
    if (anyDirty) e.preventDefault();
  });
  // 筛选状态在侧栏导航间保留：记住各列表页上次的筛选参数，切走再回来时恢复。
  // reopen/draft/ok/error 是一次性参数，不保存，避免回来时又打开弹窗或重复提示。
  try{
    var KEY='rn-admin-filters:'+${JSON.stringify(String(user.id ?? "")).replace(/</g, "\\u003c")};
    // 旧版共享缓存不继承，避免同一标签页换账号后泄漏筛选。
    sessionStorage.removeItem('rn-admin-filters');
    var logout=document.querySelector('form[action="/admin/logout"]');
    if(logout) logout.addEventListener('submit',function(){
      try{ sessionStorage.removeItem(KEY); }catch(e){}
    });
    var DROP=['reopen','draft','ok','error'];
    var saved={};
    try{ saved=JSON.parse(sessionStorage.getItem(KEY)||'{}')||{}; }catch(e){ saved={}; }
    if(typeof saved!=='object'||Array.isArray(saved)) saved={};
    var params=new URLSearchParams(location.search);
    DROP.forEach(function(k){ params.delete(k); });
    if(params.toString()) saved[location.pathname]='?'+params.toString();
    else delete saved[location.pathname];
    sessionStorage.setItem(KEY,JSON.stringify(saved));
    document.querySelectorAll('.nav a').forEach(function(a){
      var u=new URL(a.getAttribute('href'),location.origin);
      if(!u.search && saved[u.pathname]) a.setAttribute('href',u.pathname+saved[u.pathname]);
    });
  }catch(e){}
})();
</script>
${reopen ? `<script>
(function(){
  // 表单提交失败后带回 reopen 参数：重新打开对应弹窗并聚焦第一个输入框。
  var dialog = document.getElementById(${JSON.stringify(reopen)});
  if (!dialog) return;
  if (typeof dialog.showModal === "function") dialog.showModal();
  else dialog.setAttribute("open", "");
  var first = dialog.querySelector("input:not([type=hidden]), select, textarea");
  if (first) { first.focus(); if (first.select && first.type === "text") first.select(); }
})();
</script>` : ""}
</body>
</html>`;
}

/** 壳内 404：已登录用户访问不存在的后台地址时，留在导航壳里说明情况，
 *  而不是看到登录表单（更不会因此丢会话）。 */
export function notFoundPage(ctx, { title = "页面不存在", message = "这个地址没有对应的后台页面，请检查链接或从左侧导航进入。" } = {}) {
  return layout({
    user: ctx.user,
    counts: ctx.counts || {},
    active: "",
    title,
    description: "",
    body: `<div class="empty"><span class="em">${esc(title)}</span>${esc(message)}</div>`,
  });
}

export function flashes(ok, bad) {
  return [
    ok ? `<div class="flash ok" role="status">${esc(ok)}</div>` : "",
    bad ? `<div class="flash bad" role="alert">${esc(bad)}</div>` : "",
  ].join("");
}

export function emptyBlock(title, hint = "") {
  return `<div class="empty"><span class="em">${esc(title)}</span>${hint ? esc(hint) : ""}</div>`;
}

/**
 * 表格统一渲染：桌面端为常规表格，窄屏下每行自动降级为「标签 / 值」卡片。
 * 列定义 { label, cell, cls }；cell 返回已转义的安全 HTML。
 */
export function dataTable({ columns, rows, empty }) {
  if (!rows.length) return empty;
  return `<div class="tbl-wrap"><table class="tbl">
      <thead><tr>${columns.map(c => `<th>${esc(c.label)}</th>`).join("")}</tr></thead>
      <tbody>${rows
        .map(row => `<tr data-expandable="1">${columns
          .map(c => {
            const content = c.cell(row);
            const empty = c.optional && (content === "" || content === "—" || content === undefined || content === null);
            return `<td data-label="${esc(c.label)}"${c.cls ? ` class="${c.cls}"` : ""}${empty ? ' data-empty="1"' : ""}>${content}</td>`;
          })
          .join("")}</tr>`)
        .join("")}</tbody>
    </table></div>
    <script>
    (function(){
      var MOBILE = 760;
      function isMobile(){ return window.innerWidth <= MOBILE; }
      document.querySelectorAll('tr[data-expandable]').forEach(function(tr){
        tr.addEventListener('click', function(e){
          if (!isMobile()) return;
          if (e.target.closest('a,button,input,select,textarea,label')) return;
          tr.setAttribute('data-open', tr.getAttribute('data-open') === '1' ? '0' : '1');
        });
      });
      window.addEventListener('resize', function(){
        if (!isMobile()) document.querySelectorAll('tr[data-expandable]').forEach(function(tr){ tr.removeAttribute('data-open'); });
      });
    })();
    </script>`;
}

export function pager(rows, basePath, params = {}) {
  const q = new URLSearchParams(params);
  const next = rows.nextCursor;
  const hasPrev = q.has("cursor");
  if (!next && !hasPrev) return "";
  q.delete("cursor");
  const prevHref = `${basePath}${q.toString() ? `?${q}` : ""}`;
  const q2 = new URLSearchParams(params);
  q2.set("cursor", next || "");
  const nextHref = `${basePath}?${q2}`;
  return `<div class="pager">
      <span>共 ${rows.items.length} 条本页记录</span>
      <span style="display:flex;gap:8px">
        ${hasPrev ? `<a class="btn sm" href="${esc(prevHref)}">上一页</a>` : ""}
        ${next ? `<a class="btn sm" href="${esc(nextHref)}">下一页</a>` : ""}
      </span>
    </div>`;
}

export function loginPage(error = "", { needsBootstrap = false } = {}) {
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light">
<meta name="theme-color" content="#ffffff">
<title>登录 · Reach News 管理后台</title>
<style>${styles}</style>
</head>
<body class="login-page">
  <main class="login-card">
    <div class="login-brand"><span class="brand"><span class="brand-mark" aria-hidden="true">R</span><span class="brand-text"><span class="mark">Reach News</span><span class="tag">Admin</span></span></span></div>
    <div class="card card-pad">
      <h1>登录管理后台</h1>
      ${error ? `<div class="flash bad" role="alert">${esc(error)}</div>` : ""}
      <form method="post" action="/admin/login" class="form">
        <div class="field">
          <label for="username">用户名</label>
          <input class="inp" id="username" name="username" type="text" autocomplete="username" required placeholder="管理员账号" autofocus>
        </div>
        <div class="field">
          <label for="password">密码</label>
          <input class="inp" id="password" name="password" type="password" autocomplete="current-password" required placeholder="密码">
        </div>
        <button class="btn primary block">进入后台</button>
      </form>
    </div>
  </main>
</body>
</html>`;
}
