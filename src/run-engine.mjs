import { readFile } from "node:fs/promises";
import { createRun, publishBrief, transitionRun, event, requestRunCancellation, assertRunNotCancelled } from "./domain.mjs";
import { normalizeBody } from "./brief-body.mjs";
import { isGenericTitle } from "./agent.mjs";
import { parseJson } from "./db.mjs";
import { collectorCapability, validateCollectorSkillIds, sourceSnapshot } from "./collector-skills.mjs";
import { agentRuntimeAvailable, runChannelAgent, runWriterFallback } from "./agent.mjs";
import { createRecorder } from "./trace.mjs";

export function makeRunEngine(db, { timeoutMs = 40 * 60 * 1000, maxTotal = 8, maxCollectors = 4 } = {}) {
  let active = 0; let collectorsActive = 0; let modelActive=0;
  // A parent waiting for tools must not occupy a model slot needed by its child.
  const modelGate={async acquire(signal){while(modelActive>=Math.max(1,maxTotal)){if(signal?.aborted)throw signal.reason;await new Promise(r=>setTimeout(r,10));}if(signal?.aborted)throw signal.reason;modelActive++;},release(){modelActive=Math.max(0,modelActive-1);}};
  const waitCollector = async (signal) => { while (collectorsActive >= maxCollectors) { if(signal?.aborted)throw signal.reason; await new Promise(resolve=>setTimeout(resolve,10)); } if(signal?.aborted)throw signal.reason; collectorsActive += 1; };
  const withCollectorSlot = async(fn,signal)=>{ await waitCollector(signal);try{return await fn();}finally{releaseCollector();} };
  const releaseCollector = () => { collectorsActive = Math.max(0, collectorsActive - 1); };
  const channel = row => ({ ...row, schedule: parseJson(row.schedule_json, {}), collectorSkillIds: parseJson(row.collector_skill_ids_json, []) });
  const executions = new Map();
  const retryTimers = new Map();
  const cancellationError = () => Object.assign(new Error("运行已请求取消"), { code: "run_cancelled", status: 409 });
  function cancel(runId) {
    const result = requestRunCancellation(db, runId);
    const timer = retryTimers.get(runId);
    if (timer) { clearTimeout(timer); retryTimers.delete(runId); }
    if (result.status !== "already_finished") executions.get(runId)?.abort(cancellationError());
    return result;
  }
  function scheduleRetry(runId, channelId, retryCount) {
    if (retryTimers.has(runId)) return;
    const timer = setTimeout(() => {
      retryTimers.delete(runId);
      try {
        db.exec("BEGIN IMMEDIATE");
        const source = db.prepare("SELECT state,cancel_requested_at,resume_count FROM runs WHERE id=?").get(runId);
        const busy = db.prepare("SELECT 1 FROM runs WHERE channel_id=? AND state IN ('queued','collecting','writing')").get(channelId);
        const config = db.prepare("SELECT enabled,deleted_at FROM channels WHERE id=?").get(channelId);
        if (source?.state !== "failed" || source.cancel_requested_at || source.resume_count !== retryCount || busy || !config?.enabled || config.deleted_at) { db.exec("ROLLBACK"); return; }
        const retryId = createRun(db, channelId, "failure-retry");
        // A retry chain inherits its budget instead of resetting to zero forever.
        db.prepare("UPDATE runs SET resume_count=? WHERE id=?").run(retryCount, retryId);
        db.exec("COMMIT");
        void drain();
      } catch {
        try { db.exec("ROLLBACK"); } catch { /* The owner may already have closed the DB. */ }
      }
    }, Math.min(1000 * 2 ** (retryCount - 1), 8000));
    timer.unref?.();
    retryTimers.set(runId, timer);
  }

  async function executeRun(runId, channelId, externalSignal = undefined) {
    if (executions.has(runId)) throw Object.assign(new Error("运行已在本实例执行"), { code: "run_busy", status: 409 });
    const controller = new AbortController(), signal = controller.signal;
    executions.set(runId, controller);
    const forwardAbort = () => controller.abort(externalSignal.reason || new Error("aborted"));
    externalSignal?.addEventListener("abort", forwardAbort, { once: true });
    if (externalSignal?.aborted) forwardAbort();
    const checkCancellation = () => {
      assertRunNotCancelled(db, runId);
      if (signal.aborted) throw signal.reason || new Error("aborted");
    };
    const poll = setInterval(() => {
      try { assertRunNotCancelled(db, runId); }
      catch (error) { controller.abort(error); }
    }, 50);
    poll.unref?.();
    const timeout = setTimeout(() => controller.abort(new Error("overall-timeout")), timeoutMs);
    timeout.unref?.();
    const recorder = createRecorder(db, runId);
    let result;
    try {
      checkCancellation();
      const initial = db.prepare("SELECT state,channel_id FROM runs WHERE id=?").get(runId);
      if (!initial || initial.channel_id !== channelId) throw Object.assign(new Error("run not found"), { code: "run_not_found" });
      if (!["queued", "collecting", "writing"].includes(initial.state)) return { runId, state: initial.state };
      if(initial.state==='queued')transitionRun(db,runId,'collecting');
      const cRow = db.prepare("SELECT * FROM channels WHERE id=?").get(channelId);
      if (!cRow) throw new Error("channel not found");
      const c = channel(cRow);
      const runRow = db.prepare("SELECT state,trigger FROM runs WHERE id=?").get(runId);
      const resumingWriting = runRow?.trigger === "resume";
      if (resumingWriting) transitionRun(db, runId, "writing", "resume-writing");
      let agentBrief = null;
      if (resumingWriting) {
        event(db, runId, "trace.skipped", { reason: "resume-writing" });
      } else {
        const ids=validateCollectorSkillIds(db,c.collectorSkillIds);
        const skills=ids.map(id=>collectorCapability(db,id));
        if(!agentRuntimeAvailable())throw new Error("采集 Agent runtime 不可用；不回退内置抓取");
        const outcome=await runChannelAgent({db,runId,channel:c,connectors:skills,recorder,signal,withCollectorSlot,modelGate,ownerId:cRow.user_id});
        agentBrief=outcome?.brief||null;
      }

      checkCancellation();
      const items = db.prepare("SELECT * FROM items WHERE run_id=?").all(runId);
      for (const item of items) {
        checkCancellation();
        item.content = await readFile(item.content_path, { encoding: "utf8", signal });
        checkCancellation();
      }
      checkCancellation();
      if (!items.length) { recorder.settleOpenEntries(); transitionRun(db, runId, "missed", "no-material"); return { runId, state: "missed" }; }
      if (db.prepare("SELECT state FROM runs WHERE id=?").get(runId)?.state === "failed") { recorder.settleOpenEntries(); return { runId, state: "failed", error: "overall-timeout" }; }

      const published = db.prepare("SELECT id FROM briefs WHERE run_id=?").get(runId);
      if (published) return { runId, state: "published", briefId: published.id };

      if (!resumingWriting) transitionRun(db, runId, "writing");
      // agent 已按连接器分组写好；没有发布结果时用同一批素材兜底生成。
      const result = agentBrief && Array.isArray(agentBrief.sections) && agentBrief.sections.length
        ? agentBrief
        : await buildBriefFallback({ db, runId, channel: c, items, recorder, signal });
      checkCancellation();
      const briefId = publishBrief(db, { runId, channelId, ...result });
      return { runId, state: "published", briefId };
    } catch (e) {
      let current;
      try { current = db.prepare("SELECT state,resume_count,cancel_requested_at FROM runs WHERE id=?").get(runId); } catch { /* DB owner may have shut down. */ }
      if (current?.cancel_requested_at || current?.state === "cancelled") {
        result = { runId, state: "cancelled" };
      } else {
        const error = signal.aborted ? signal.reason || e : e;
        try {
          if (current && ["collecting", "writing"].includes(current.state)) transitionRun(db, runId, "failed", error.message);
          if (!signal.aborted && !error.code && current?.state !== "cancelled" && current?.resume_count < 3 && error.name !== "AbortError" && !String(error.message).includes("overall-timeout")) {
            const retryCount = current.resume_count + 1;
            db.prepare("UPDATE runs SET resume_count=? WHERE id=? AND state='failed' AND cancel_requested_at IS NULL").run(retryCount, runId);
            scheduleRetry(runId, channelId, retryCount);
          }
        } catch (finishError) {
          if (finishError.code === "run_cancelled") result = { runId, state: "cancelled" };
          else if (db.isOpen) throw finishError;
        }
        result ||= { runId, state: current?.state === "published" ? "published" : "failed", error: error.message };
      }
    } finally {
      // Awaited agent/shell promises have unwound before this point. Only now is
      // cancellation final: no live shell/model operation remains behind the label.
      clearInterval(poll); clearTimeout(timeout);
      externalSignal?.removeEventListener("abort", forwardAbort);
      try {
        recorder.settleOpenEntries();
        const current = db.prepare("SELECT state,cancel_requested_at,cancel_reason FROM runs WHERE id=?").get(runId);
        if (current?.cancel_requested_at && ["queued", "collecting", "writing"].includes(current.state)) transitionRun(db, runId, "cancelled", current.cancel_reason);
      } catch { /* Closing the owner DB must not leave an unhandled rejection. */ }
      executions.delete(runId);
    }
    return result;
  }

  /** 正文兜底：按连接器分组建 sections，保持既有结构不变。 */
  async function buildBriefFallback({ db, runId, channel: c, items, recorder, signal }) {
    const connectors = db.prepare("SELECT * FROM connectors").all();
    const nameOf = connectorId => connectors.find(row => row.id === connectorId)?.name || connectorId;

    const grouped = new Map();
    for (const item of items) {
      if (!grouped.has(item.connector_id)) grouped.set(item.connector_id, []);
      grouped.get(item.connector_id).push(item);
    }

    // 写作必须真实成功：模型不可用或返回不可用时记为失败，不静默降级成占位正文。
    const content = await runWriterFallback({ db, channel: c, items, signal });
    const parsed = JSON.parse(content);
    if (!parsed || !Array.isArray(parsed.sections)) throw new Error("writer returned no usable sections");
    const modelSections = parsed;

    const summaryOf = new Map();
    if (modelSections) {
      for (const section of modelSections.sections) {
        for (const entry of section.items || []) {
          for (const itemId of entry.itemIds || []) {
            if (entry.summary) summaryOf.set(itemId, entry.summary);
          }
        }
      }
    }

    const sections = [...grouped.entries()].map(([connectorId, groupItems]) => ({
      title: sourceSnapshot(groupItems[0],db).name,
      connectorId,
      items: groupItems.map(item => ({
        title: item.title,
        summary: summaryOf.get(item.id) || item.content.replace(/\s+/g, " ").slice(0, 160),
        itemIds: [item.id],
      })),
    }));

    // 正文来自模型；缺失或全是假链接时保持 null，让客户端按 sections 降级。
    const body = normalizeBody(parsed.body, items);

    const rawTitle = String(parsed.title || "").trim();
    const title = isGenericTitle(rawTitle, c.name) ? c.name : rawTitle || c.name;
    const summary = String(parsed.summary || "").trim();

    return {
      title,
      summary: summary || null,
      sections,
      body,
      memorySummary: modelSections?.memorySummary || `已处理 ${items.length} 条素材`,
    };
  }

  function launch(runId, channelId) {
    db.exec("BEGIN IMMEDIATE");
    try {
      const current = db.prepare("SELECT state,cancel_requested_at FROM runs WHERE id=?").get(runId);
      if (current?.state !== "queued") { db.exec("ROLLBACK"); return false; }
      if (current.cancel_requested_at) {
        transitionRun(db, runId, "cancelled", "用户取消运行");
        db.exec("COMMIT"); return false;
      }
      transitionRun(db, runId, "collecting");
      db.exec("COMMIT");
    } catch (error) { try { db.exec("ROLLBACK"); } catch {} throw error; }
    active += 1;
    void executeRun(runId, channelId).catch(() => {}).finally(() => { active -= 1; });
    return true;
  }
  /**
   * 为频道入队一次运行。
   *
   * 「该频道是否已在跑」与「创建运行」必须在同一个写事务里完成：
   * 分两步检查的话，两个并发请求会同时通过检查、各入队一个运行。
   * BEGIN IMMEDIATE 立即取得写锁，使检查与写入天然互斥。
   */
  function start(channelId, trigger = "manual") {
    db.exec("BEGIN IMMEDIATE");
    try {
      const config=db.prepare("SELECT * FROM channels WHERE id=? AND deleted_at IS NULL").get(channelId);
      if(!config)throw Object.assign(new Error("频道不存在"),{code:"not_found",status:404});
      const active = db.prepare("SELECT count(*) c FROM runs WHERE channel_id=? AND state IN ('queued','collecting','writing')").get(channelId).c;
      if (active > 0) {
        db.exec("ROLLBACK");
        return { rejected: "busy", active };
      }
      validateCollectorSkillIds(db,parseJson(config.collector_skill_ids_json,[]));
      const runId = createRun(db, channelId, trigger);
      db.exec("COMMIT");
      drain();
      return { runId, state: "queued" };
    } catch (error) {
      try { db.exec("ROLLBACK"); } catch { /* 事务可能已结束 */ }
      throw error;
    }
  }
  function resume(runId) { assertRunNotCancelled(db, runId); const row = db.prepare("SELECT channel_id,state,resume_count FROM runs WHERE id=?").get(runId); if (!row) throw new Error("run not found"); if (row.state !== "failed" || row.resume_count >= 1) throw new Error("run is not resumable"); db.prepare("UPDATE runs SET state='queued',trigger='resume',resume_count=resume_count+1,finished_at=NULL WHERE id=? AND cancel_requested_at IS NULL").run(runId); drain(); return { runId, state: "queued" }; }
  async function drain(limit = maxTotal) {
    const slots = Math.max(0, Math.min(limit, maxTotal - active)); if (!slots) return 0;
    const queued = db.prepare("SELECT id,channel_id FROM runs WHERE state='queued' ORDER BY created_at LIMIT ?").all(slots);
    let launched = 0;
    for (const run of queued) if (launch(run.id, run.channel_id)) launched++;
    return launched;
  }
  return { start, resume, executeRun, drain, cancel };
}
