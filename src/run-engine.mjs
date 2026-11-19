import { readFile } from "node:fs/promises";
import { createRun, publishBrief, transitionRun } from "./domain.mjs";
import { parseJson } from "./db.mjs";
import { collect } from "./connectors.mjs";
import { runWriter } from "./agent.mjs";

export function makeRunEngine(db, { timeoutMs = 40 * 60 * 1000, maxTotal = 8, maxCollectors = 4 } = {}) {
  let active = 0; let collectorsActive = 0;
  const waitCollector = async () => { while (collectorsActive >= maxCollectors) await new Promise(resolve => setTimeout(resolve, 10)); collectorsActive += 1; };
  const releaseCollector = () => { collectorsActive = Math.max(0, collectorsActive - 1); };
  const channel = row => ({ ...row, schedule: parseJson(row.schedule_json, {}), connectorIds: parseJson(row.connector_ids_json, []) });
  const connector = row => ({ ...row, config: parseJson(row.config_json, {}) });
  async function executeRun(runId, channelId, signal = undefined) {
    try {
      const cRow = db.prepare("SELECT * FROM channels WHERE id=?").get(channelId);
      if (!cRow) throw new Error("channel not found");
      const c = channel(cRow);
      const runRow = db.prepare("SELECT state,trigger FROM runs WHERE id=?").get(runId);
      const resumingWriting = runRow?.trigger === "resume";
      const connectors = c.connectorIds.map(id => db.prepare("SELECT * FROM connectors WHERE id=? AND enabled=1").get(id)).filter(Boolean).map(connector);
      if (resumingWriting) transitionRun(db, runId, "writing", "resume-writing");
      for (const source of resumingWriting ? [] : connectors) {
        if (db.prepare("SELECT state FROM runs WHERE id=?").get(runId)?.state === "failed") return { runId, state: "failed", error: "overall-timeout" };
        await waitCollector(); try { await collect(db, runId, source, { signal }); } finally { releaseCollector(); }
      }
      const items = db.prepare("SELECT * FROM items WHERE run_id=?").all(runId);
      for (const item of items) item.content = await readFile(item.content_path, "utf8");
      if (!items.length) { transitionRun(db, runId, "missed", "no-material"); return { runId, state: "missed" }; }
      if (db.prepare("SELECT state FROM runs WHERE id=?").get(runId)?.state === "failed") return { runId, state: "failed", error: "overall-timeout" };
      if (!resumingWriting) transitionRun(db, runId, "writing");
      const result = await runWriter({ channel: c, items, signal });
      if (db.prepare("SELECT state FROM runs WHERE id=?").get(runId)?.state === "failed") return { runId, state: "failed", error: "overall-timeout" };
      const briefId = publishBrief(db, { runId, channelId, ...result });
      return { runId, state: "published", briefId };
    } catch (e) {
      const current = db.prepare("SELECT state,resume_count FROM runs WHERE id=?").get(runId);
      if (current && !["failed", "missed", "cancelled", "published"].includes(current.state)) transitionRun(db, runId, "failed", e.message);
      if (current?.resume_count < 3 && e.name !== "AbortError" && !String(e.message).includes("overall-timeout")) { db.prepare("UPDATE runs SET resume_count=resume_count+1 WHERE id=?").run(runId); setTimeout(() => { const retry = createRun(db, channelId, "failure-retry"); drain(); return retry; }, Math.min(1000 * 2 ** current.resume_count, 8000)).unref?.(); }
      return { runId, state: "failed", error: e.message };
    }
  }
  function launch(runId, channelId) {
    active += 1; transitionRun(db, runId, "collecting");
    const controller = new AbortController();
    const timer = setTimeout(() => { controller.abort(new Error("overall-timeout")); const current = db.prepare("SELECT state FROM runs WHERE id=?").get(runId); if (current && ["collecting", "writing"].includes(current.state)) transitionRun(db, runId, "failed", "overall-timeout"); }, timeoutMs); timer.unref?.();
    executeRun(runId, channelId, controller.signal).finally(() => { clearTimeout(timer); active -= 1; });
  }
  function start(channelId, trigger = "manual") { const runId = createRun(db, channelId, trigger); drain(); return { runId, state: "queued" }; }
  function resume(runId) { const row = db.prepare("SELECT channel_id,state,resume_count FROM runs WHERE id=?").get(runId); if (!row) throw new Error("run not found"); if (row.state !== "failed" || row.resume_count >= 1) throw new Error("run is not resumable"); db.prepare("UPDATE runs SET state='queued',trigger='resume',resume_count=resume_count+1,finished_at=NULL WHERE id=?").run(runId); drain(); return { runId, state: "queued" }; }
  async function drain(limit = maxTotal) {
    const slots = Math.max(0, Math.min(limit, maxTotal - active)); if (!slots) return 0;
    const queued = db.prepare("SELECT id,channel_id FROM runs WHERE state='queued' ORDER BY created_at LIMIT ?").all(slots);
    for (const run of queued) launch(run.id, run.channel_id);
    return queued.length;
  }
  return { start, resume, executeRun, drain };
}
