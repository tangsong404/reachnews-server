import { readFile } from "node:fs/promises";
import { createRun, publishBrief, transitionRun, event } from "./domain.mjs";
import { normalizeBody } from "./brief-body.mjs";
import { isGenericTitle } from "./agent.mjs";
import { parseJson } from "./db.mjs";
import { collectDetailed } from "./connectors.mjs";
import { agentRuntimeAvailable, runChannelAgent, runWriterFallback } from "./agent.mjs";
import { createRecorder } from "./trace.mjs";

export function makeRunEngine(db, { timeoutMs = 40 * 60 * 1000, maxTotal = 8, maxCollectors = 4 } = {}) {
  let active = 0; let collectorsActive = 0;
  const waitCollector = async () => { while (collectorsActive >= maxCollectors) await new Promise(resolve => setTimeout(resolve, 10)); collectorsActive += 1; };
  const releaseCollector = () => { collectorsActive = Math.max(0, collectorsActive - 1); };
  const channel = row => ({ ...row, schedule: parseJson(row.schedule_json, {}), connectorIds: parseJson(row.connector_ids_json, []) });
  const connector = row => ({ ...row, config: parseJson(row.config_json, {}) });

  async function executeRun(runId, channelId, signal = undefined) {
    const recorder = createRecorder(db, runId);
    try {
      const cRow = db.prepare("SELECT * FROM channels WHERE id=?").get(channelId);
      if (!cRow) throw new Error("channel not found");
      const c = channel(cRow);
      const runRow = db.prepare("SELECT state,trigger FROM runs WHERE id=?").get(runId);
      const resumingWriting = runRow?.trigger === "resume";
      // 只使用代码仍声明且已启用的连接器；removed=1 的不能作为采集来源。
      const connectors = c.connectorIds.map(id => db.prepare("SELECT * FROM connectors WHERE id=? AND enabled=1 AND removed=0").get(id)).filter(Boolean).map(connector);
      if (resumingWriting) transitionRun(db, runId, "writing", "resume-writing");

      let agentBrief = null;
      if (resumingWriting) {
        event(db, runId, "trace.skipped", { reason: "resume-writing" });
      } else if (!connectors.length) {
        // 没有启用的连接器就没有素材来源，按既有语义直接记 Missed，不启动 agent。
        event(db, runId, "trace.skipped", { reason: "no-connectors" });
      } else if (agentRuntimeAvailable()) {
        try {
          const outcome = await runChannelAgent({ db, runId, channel: c, connectors, recorder, signal });
          agentBrief = outcome?.brief || null;
        } catch (error) {
          // 运行时或模型不可用时回到既有采集路径，由后续写作阶段决定 published 还是 failed。
          if (error.name === "AbortError" || String(error.message).includes("overall-timeout")) throw error;
          event(db, runId, "agent.fallback", { reason: error.message });
          await collectAndWriteFallback({ runId, c, connectors, signal });
        }
      } else {
        event(db, runId, "agent.fallback", { reason: "agent-runtime-unavailable" });
        await collectAndWriteFallback({ runId, c, connectors, signal });
      }

      const items = db.prepare("SELECT * FROM items WHERE run_id=?").all(runId);
      for (const item of items) item.content = await readFile(item.content_path, "utf8");
      if (!items.length) { recorder.settleOpenEntries(); transitionRun(db, runId, "missed", "no-material"); return { runId, state: "missed" }; }
      if (db.prepare("SELECT state FROM runs WHERE id=?").get(runId)?.state === "failed") { recorder.settleOpenEntries(); return { runId, state: "failed", error: "overall-timeout" }; }

      const published = db.prepare("SELECT id FROM briefs WHERE run_id=?").get(runId);
      if (published) return { runId, state: "published", briefId: published.id };

      if (!resumingWriting) transitionRun(db, runId, "writing");
      // agent 已按连接器分组写好；没有发布结果时用同一批素材兜底生成。
      const result = agentBrief && Array.isArray(agentBrief.sections) && agentBrief.sections.length
        ? agentBrief
        : await buildBriefFallback({ db, runId, channel: c, items, recorder, signal });
      const briefId = publishBrief(db, { runId, channelId, ...result });
      return { runId, state: "published", briefId };
    } catch (e) {
      // 整轮被取消（超时或用户取消）时，收尾只做内存里的事：
      // 运行状态已由计时器写成 failed，此刻调用方可能已经关库，
      // 再碰数据库只会产生「database is not open」的悬空异常。
      if (signal?.aborted || e.name === "AbortError") {
        try { recorder.settleOpenEntries(); } catch { /* 库可能已关闭，忽略 */ }
        return { runId, state: "failed", error: e.message };
      }
      recorder.settleOpenEntries();
      const current = db.prepare("SELECT state,resume_count FROM runs WHERE id=?").get(runId);
      if (current && !["failed", "missed", "cancelled", "published"].includes(current.state)) transitionRun(db, runId, "failed", e.message);
      if (current?.resume_count < 3 && e.name !== "AbortError" && !String(e.message).includes("overall-timeout")) { db.prepare("UPDATE runs SET resume_count=resume_count+1 WHERE id=?").run(runId); setTimeout(() => { const retry = createRun(db, channelId, "failure-retry"); drain(); return retry; }, Math.min(1000 * 2 ** current.resume_count, 8000)).unref?.(); }
      return { runId, state: "failed", error: e.message };
    }
  }

  /**
   * 运行时不可用时的采集兜底：仍然真实调用连接器，只是不经过 agent 循环。
   *
   * 按来源隔离：一个来源失败只记进轨迹，不打断其余来源，也不丢掉已采到的素材。
   */
  async function collectAndWriteFallback({ runId, c, connectors, signal }) {
    for (const source of connectors) {
      // 整轮已被取消（超时或用户取消）：立即停手，不再写库或记事件。
      // 之前这里继续跑完剩余来源，会在调用方关库后写 event，产生悬空的异步活动。
      if (signal?.aborted) return;
      if (db.prepare("SELECT state FROM runs WHERE id=?").get(runId)?.state === "failed") return;
      await waitCollector();
      try {
        const outcome = await collectDetailed(db, runId, source, { signal });
        if (signal?.aborted) return;
        if (Object.keys(outcome.failures || {}).length) {
          event(db, runId, "collector.failure", {
            connectorId: source.id,
            connectorName: source.name,
            status: outcome.status,
            itemCount: outcome.ids?.length || 0,
            failures: outcome.failures,
          });
        }
      } catch (error) {
        // 取消不是来源失败：原样抛出，由上层按超时/取消收尾。
        if (signal?.aborted || error?.name === "AbortError") throw error;
        // 其余异常（落库等）只记录，不中断整轮。
        event(db, runId, "collector.failure", { connectorId: source.id, connectorName: source.name, error: error.message });
      } finally { releaseCollector(); }
    }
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
      title: nameOf(connectorId),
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
    active += 1; transitionRun(db, runId, "collecting");
    const controller = new AbortController();
    const timer = setTimeout(() => { controller.abort(new Error("overall-timeout")); const current = db.prepare("SELECT state FROM runs WHERE id=?").get(runId); if (current && ["collecting", "writing"].includes(current.state)) transitionRun(db, runId, "failed", "overall-timeout"); }, timeoutMs); timer.unref?.();
    executeRun(runId, channelId, controller.signal).finally(() => { clearTimeout(timer); active -= 1; });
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
      const active = db.prepare("SELECT count(*) c FROM runs WHERE channel_id=? AND state IN ('queued','collecting','writing')").get(channelId).c;
      if (active > 0) {
        db.exec("ROLLBACK");
        return { rejected: "busy", active };
      }
      const runId = createRun(db, channelId, trigger);
      db.exec("COMMIT");
      drain();
      return { runId, state: "queued" };
    } catch (error) {
      try { db.exec("ROLLBACK"); } catch { /* 事务可能已结束 */ }
      throw error;
    }
  }
  function resume(runId) { const row = db.prepare("SELECT channel_id,state,resume_count FROM runs WHERE id=?").get(runId); if (!row) throw new Error("run not found"); if (row.state !== "failed" || row.resume_count >= 1) throw new Error("run is not resumable"); db.prepare("UPDATE runs SET state='queued',trigger='resume',resume_count=resume_count+1,finished_at=NULL WHERE id=?").run(runId); drain(); return { runId, state: "queued" }; }
  async function drain(limit = maxTotal) {
    const slots = Math.max(0, Math.min(limit, maxTotal - active)); if (!slots) return 0;
    const queued = db.prepare("SELECT id,channel_id FROM runs WHERE state='queued' ORDER BY created_at LIMIT ?").all(slots);
    for (const run of queued) launch(run.id, run.channel_id);
    return queued.length;
  }
  return { start, resume, executeRun, drain };
}
