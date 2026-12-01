import { layout, esc, flashes, fmtTime, modal, modalButton } from "./layout.mjs";
import { listEnvironmentVariables, listEnvironmentGrantCandidates } from "../environment-variables.mjs";

/** Render metadata only: never decrypt secrets to build a management page. */
export function environmentPage(ctx, { ok = "", bad = "" } = {}) {
  const variables = listEnvironmentVariables(ctx.db);
  const csrf = `<input type="hidden" name="csrf" value="${esc(ctx.environmentCsrf)}">`;
  const secretInput = (id) => `<div class="field"><label for="${id}">变量值</label><input class="inp" id="${id}" name="value" type="password" autocomplete="new-password" maxlength="16384" required><span class="hint">仅用于保存，不回显明文或末尾字符；更新时需重新输入完整值。</span></div>`;
  const create = modal({
    id: "modal-environment-new", title: "添加环境变量", formAction: "/admin/environment",
    body: `${csrf}<div class="field"><label for="environment-key">变量名</label><input class="inp" id="environment-key" name="key" placeholder="NEWS_API_TOKEN" pattern="[A-Z][A-Z0-9_]{1,79}" maxlength="80" required><span class="hint">大写字母、数字与下划线，2–80 字符。不能覆盖运行时或服务器配置。</span></div>${secretInput("environment-new-value")}`,
  });
  const cards = variables.map(variable => {
    const key = esc(variable.key);
    const candidates = listEnvironmentGrantCandidates(ctx.db, variable.key);
    const path = `/admin/environment/${encodeURIComponent(variable.key)}`;
    const grantLabels = variable.grants.map(grant => `<a href="/admin/connectors?view=${encodeURIComponent(grant.skillId)}">${esc(grant.name)}</a>${grant.approved ? "" : ' <span class="badge warn">需重新授权</span>'}`).join("、");
    return `<section class="card" style="margin-bottom:16px">
      <div class="card-head"><h2 class="mono" style="overflow-wrap:anywhere">${key}</h2><span class="badge ok">已加密保存</span></div>
      <div class="card-body">
        <p class="meta">更新于 ${fmtTime(variable.updatedAt)} · 已授权连接器：${grantLabels || "无（不会注入任何连接器）"}</p>
        <div class="row-actions">${modalButton({ id: `modal-environment-${key}`, label: "更新变量值", variant: "" })}
          <form method="post" action="${path}/delete" onsubmit="return confirm('删除此变量并撤销全部授权？依赖它的采集会失败。')">${csrf}<button class="btn danger">删除变量</button></form>
        </div>
        <details style="margin-top:16px"><summary>管理连接器授权</summary>
          <form method="post" action="${path}/grants" class="form" style="margin-top:16px">${csrf}
            <div class="field"><span class="hint">仅列出已批准且声明了 ${key} 的当前版本。更新包后需重新授权；保存会替换该变量的全部授权，全部不选即撤销。若有同名本地凭据，请先在连接器详情清除。</span>
              ${candidates.map(candidate => `<label><input type="checkbox" name="skillIds" value="${esc(candidate.id)}:${esc(candidate.packageHash)}"${candidate.granted ? " checked" : ""}> ${esc(candidate.name)} <span class="meta">版本 ${esc(candidate.packageHash.slice(0, 12))}</span></label>`).join("") || '<span class="meta">暂无符合条件的连接器。请先在连接器详情审查批准脚本，并声明所需变量名。</span>'}
            </div><button class="btn primary">保存授权</button>
          </form>
        </details>
      </div>
      ${modal({ id: `modal-environment-${key}`, title: `更新 ${variable.key}`, formAction: `${path}/save`, body: csrf + secretInput(`environment-value-${key}`) })}
    </section>`;
  }).join("");
  return layout({ user: ctx.user, counts: ctx.counts, active: "environment", title: "环境变量", eyebrow: "配置",
    description: "集中保存连接器凭据，按当前批准版本显式授权；不会修改服务器系统环境。",
    actions: modalButton({ id: "modal-environment-new", label: "添加环境变量" }),
    body: `${flashes(ok, bad)}
      ${!process.env.REACH_CREDENTIAL_KEY ? '<div class="note" style="margin-bottom:16px">服务未配置 REACH_CREDENTIAL_KEY，无法加密保存变量。请由运维配置原主密钥，不要随意生成或轮换。</div>' : ""}
      <div class="note" style="margin-bottom:16px">变量值不会进入 Skill 正文、AI 提示词或管理页；仅在批准脚本执行时注入，并对工具输出与素材做脱敏。脚本本身可以读取环境变量，仍须审查可信脚本；脱敏不保证阻止恶意编码或外传。值更新对新采集任务生效，已开始任务沿用原快照。撤销授权会阻止后续工具调用和素材提交，但不会中断已启动的脚本，也不能收回已交付的凭证。</div>
      ${cards || '<section class="card"><div class="card-body"><div class="empty-title">还没有环境变量</div><p class="meta">添加后，在「管理连接器授权」中勾选允许使用它的连接器。未授权的连接器无法读取。</p></div></section>'}${create}`,
  });
}
