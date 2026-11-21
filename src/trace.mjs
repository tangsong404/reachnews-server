import { id, now } from "./db.mjs";

/**
 * Agent 运行轨迹的记录器。
 *
 * 这里只负责把“真实发生的事”落库：谁起了哪个 agent、每一步做了什么、
 * 调用了哪个工具、入参和结果是什么、耗时多久、成功还是失败。
 * 轨迹必须在执行时写入，不接受事后补造。
 */
export function createRecorder(db, runId) {
  function startTrace({ role, label, parentTraceId = null }) {
    const traceId = id("trc");
    db.prepare("INSERT INTO agent_traces(id,run_id,parent_trace_id,role,label,status,started_at) VALUES(?,?,?,?,?,?,?)")
      .run(traceId, runId, parentTraceId, role, label, "running", now());
    return traceId;
  }

  function finishTrace(traceId, { status = "succeeded", error = null } = {}) {
    db.prepare("UPDATE agent_traces SET status=?, finished_at=?, error=? WHERE id=?").run(status, now(), error, traceId);
  }

  function startStep({ traceId, kind, title, detail = {} }) {
    const stepId = id("stp");
    const row = db.prepare("SELECT COALESCE(MAX(seq),0)+1 AS next FROM agent_steps WHERE trace_id=?").get(traceId);
    db.prepare("INSERT INTO agent_steps(id,trace_id,run_id,seq,kind,title,detail_json,status,started_at) VALUES(?,?,?,?,?,?,?,?,?)")
      .run(stepId, traceId, runId, row.next, kind, title, JSON.stringify(detail), "running", now());
    return stepId;
  }

  function finishStep(stepId, { status = "succeeded", detail = null } = {}) {
    const row = db.prepare("SELECT started_at, detail_json FROM agent_steps WHERE id=?").get(stepId);
    if (!row) return;
    const startedAt = row.started_at;
    const durationMs = Math.max(0, Date.parse(now()) - Date.parse(startedAt));
    let detailJson = row.detail_json;
    if (detail) {
      let merged = {};
      try { merged = JSON.parse(row.detail_json || "{}"); } catch { merged = {}; }
      detailJson = JSON.stringify({ ...merged, ...detail });
    }
    db.prepare("UPDATE agent_steps SET status=?, finished_at=?, duration_ms=?, detail_json=? WHERE id=?")
      .run(status, now(), durationMs, detailJson, stepId);
  }

  function recordToolCall({ stepId, traceId, toolName, args, resultText, isError, startedAt, durationMs }) {
    const callId = id("tcl");
    const row = db.prepare("SELECT COALESCE(MAX(seq),0)+1 AS next FROM agent_tool_calls WHERE step_id=?").get(stepId);
    db.prepare("INSERT INTO agent_tool_calls(id,step_id,trace_id,run_id,seq,tool_name,args_json,result_text,is_error,started_at,finished_at,duration_ms) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)")
      .run(callId, stepId, traceId, runId, row.next, toolName, JSON.stringify(args ?? {}), String(resultText ?? ""), isError ? 1 : 0, startedAt, now(), durationMs);
    return callId;
  }

  /** 运行结束时把仍未收尾的 agent 与步骤标记为中断，避免留下永远 running 的假状态。 */
  function settleOpenEntries() {
    const t = now();
    db.prepare("UPDATE agent_traces SET status='aborted', finished_at=COALESCE(finished_at,?) WHERE run_id=? AND status='running'").run(t, runId);
    db.prepare("UPDATE agent_steps SET status='aborted', finished_at=COALESCE(finished_at,?) WHERE run_id=? AND status='running'").run(t, runId);
  }

  return { startTrace, finishTrace, startStep, finishStep, recordToolCall, settleOpenEntries };
}

/** 一次运行的全部轨迹，按 agent 树组装，供管理员页渲染。 */
export function loadTraces(db, runId) {
  const traces = db.prepare("SELECT * FROM agent_traces WHERE run_id=? ORDER BY started_at, rowid").all(runId);
  if (!traces.length) return { roots: [], all: [] };
  const steps = db.prepare("SELECT * FROM agent_steps WHERE run_id=? ORDER BY trace_id, seq").all(runId);
  const calls = db.prepare("SELECT * FROM agent_tool_calls WHERE run_id=? ORDER BY step_id, seq").all(runId);

  const callsByStep = new Map();
  for (const call of calls) {
    if (!callsByStep.has(call.step_id)) callsByStep.set(call.step_id, []);
    callsByStep.get(call.step_id).push({
      id: call.id,
      toolName: call.tool_name,
      args: safeJson(call.args_json),
      resultText: call.result_text,
      isError: Boolean(call.is_error),
      durationMs: call.duration_ms,
      startedAt: call.started_at,
    });
  }
  const stepsByTrace = new Map();
  for (const step of steps) {
    if (!stepsByTrace.has(step.trace_id)) stepsByTrace.set(step.trace_id, []);
    stepsByTrace.get(step.trace_id).push({
      id: step.id,
      seq: step.seq,
      kind: step.kind,
      title: step.title,
      status: step.status,
      detail: safeJson(step.detail_json),
      durationMs: step.duration_ms,
      startedAt: step.started_at,
      toolCalls: callsByStep.get(step.id) || [],
    });
  }

  const nodes = traces.map(trace => ({
    id: trace.id,
    runId: trace.run_id,
    parentTraceId: trace.parent_trace_id,
    role: trace.role,
    label: trace.label,
    status: trace.status,
    error: trace.error,
    startedAt: trace.started_at,
    finishedAt: trace.finished_at,
    steps: stepsByTrace.get(trace.id) || [],
    children: [],
  }));
  const byId = new Map(nodes.map(node => [node.id, node]));
  const roots = [];
  for (const node of nodes) {
    const parent = node.parentTraceId ? byId.get(node.parentTraceId) : null;
    if (parent) parent.children.push(node); else roots.push(node);
  }
  return { roots, all: nodes };
}

function safeJson(value) {
  try { return JSON.parse(value || "{}"); } catch { return {}; }
}

export function traceById(db, traceId) {
  const { roots, all } = loadTraces(db, db.prepare("SELECT run_id FROM agent_traces WHERE id=?").get(traceId)?.run_id);
  return { trace: all.find(node => node.id === traceId) || null, roots, all };
}
