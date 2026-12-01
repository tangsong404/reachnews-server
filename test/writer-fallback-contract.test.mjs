import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { once } from "node:events";
import { openDatabase } from "../src/db.mjs";
import { addItem, createChannel, createRun, createUser, transitionRun } from "../src/domain.mjs";
import { makeRunEngine } from "../src/run-engine.mjs";
import { runWriterFallback } from "../src/agent.mjs";
import { saveSkill } from "../src/skills.mjs";
import { replaceSkillFiles } from "../src/collector-skills.mjs";

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "reach-writer-contract-"));
  const db = openDatabase(join(root, "test.sqlite"));
  t.after(() => db.close());
  const user = createUser(db, { name: "Writer test", token: "writer-test" });
  const channelId = createChannel(db, user.id, { name: "工程频道", prompt: "真实证据", tone: "克制" });
  const channel = db.prepare("SELECT * FROM channels WHERE id=?").get(channelId);
  const runId = createRun(db, channelId);
  transitionRun(db, runId, "collecting");
  db.prepare("INSERT INTO connectors(id,name,kind,config_json,created_at) VALUES(?,?,?,?,?)")
    .run("contract-source", "真实来源", "rss", "{}", new Date().toISOString());
  const itemId = addItem(db, { runId, connectorId: "contract-source", title: "保留素材", url: "https://e.test/evidence?q=1", content: "真实原始证据", root });
  const items = db.prepare("SELECT * FROM items WHERE run_id=?").all(runId)
    .map(item => ({ ...item, content: readFileSync(item.content_path, "utf8") }));
  transitionRun(db, runId, "failed", "writing interrupted");
  return { db, runId, channelId, channel, items, itemId };
}

async function provider(t, handler) {
  const requests = [];
  const server = createServer((req, res) => {
    req.setEncoding("utf8");
    let body = "";
    req.on("data", chunk => { body += chunk; });
    req.on("end", () => {
      requests.push(JSON.parse(body));
      handler(res, requests.at(-1));
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const previous = Object.fromEntries(["LLM_BASE_URL", "LLM_API_KEY", "LLM_MODEL", "LLM_PROTOCOL"].map(key => [key, process.env[key]]));
  process.env.LLM_BASE_URL = `http://127.0.0.1:${server.address().port}/v1`;
  process.env.LLM_API_KEY = "mock-only";
  process.env.LLM_MODEL = "mock-writer";
  delete process.env.LLM_PROTOCOL;
  t.after(async () => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  });
  return requests;
}

function respond(res, content) {
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify({ choices: [{ message: { role: "assistant", content } }] }));
}

async function waitFor(check, timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = check();
    if (value) return value;
    if (Date.now() >= deadline) throw new Error("timed out waiting for mock run");
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}

function writerReply(items) {
  return { title: "证据揭示工程进展", summary: "本期只基于真实素材。", body: { paragraphs: [{ segments: [
    { type: "text", text: "值得关注的事实：" },
    { type: "link", text: "工程证据", url: items[0].url },
  ] }] } };
}

test("writer fallback publishes resumed real items when model only returns title/summary/body", async t => {
  const { db, runId, channelId, items, itemId } = fixture(t);
  const requests = await provider(t, res => respond(res, JSON.stringify(writerReply(items))));
  const engine = makeRunEngine(db);
  engine.resume(runId);
  await waitFor(() => db.prepare("SELECT state FROM runs WHERE id=?").get(runId).state === "published");
  const run = db.prepare("SELECT trigger,resume_count FROM runs WHERE id=?").get(runId);
  assert.equal(run.trigger, "resume");
  assert.equal(run.resume_count, 1);
  const brief = db.prepare("SELECT * FROM briefs WHERE run_id=?").get(runId);
  assert.equal(brief.title, "证据揭示工程进展");
  assert.equal(brief.channel_id, channelId);
  const sections = JSON.parse(brief.sections_json);
  assert.equal(sections[0].connectorId, "contract-source");
  assert.equal(sections[0].title, "真实来源");
  assert.deepEqual(sections.flatMap(section => section.items.flatMap(item => item.itemIds)), [itemId]);
  const link = JSON.parse(brief.body_json).paragraphs[0].segments.find(segment => segment.type === "link");
  assert.equal(link.itemId, itemId);
  assert.equal(link.url, items[0].url);
  assert.equal(readFileSync(items[0].content_path, "utf8"), "真实原始证据");
  assert.equal(db.prepare("SELECT count(*) c FROM items WHERE run_id=?").get(runId).c, 1);
  assert.equal(requests.length, 1, "resume does not collect or dispatch a tool agent");
});

for (const [label, output, reason] of [
  ["invalid JSON", "this is not JSON", /invalid JSON/],
  ["empty body", JSON.stringify({ title: "空内容", summary: "不能发布", body: { paragraphs: [{ segments: [{ type: "text", text: "  " }] }] } }), /no usable body/],
]) {
  test(`writer fallback ${label} explicitly fails without publishing`, async t => {
    const { db, runId, channelId } = fixture(t);
    await provider(t, res => respond(res, output));
    // Exercise the actual resume-writing branch, exhausting retries so the
    // failed contract cannot enqueue unrelated background collection work.
    db.prepare("UPDATE runs SET state='queued',trigger='resume',resume_count=3 WHERE id=?").run(runId);
    const result = await makeRunEngine(db).executeRun(runId, channelId);
    assert.equal(result.state, "failed");
    assert.match(result.error, reason);
    assert.equal(db.prepare("SELECT state FROM runs WHERE id=?").get(runId).state, "failed");
    assert.equal(db.prepare("SELECT count(*) c FROM briefs WHERE run_id=?").get(runId).c, 0);
    assert.equal(db.prepare("SELECT count(*) c FROM items WHERE run_id=?").get(runId).c, 1);
  });
}

test("writer fallback abort propagates and resume never publishes", async t => {
  const { db, runId, channelId } = fixture(t);
  let requested;
  const started = new Promise(resolve => { requested = resolve; });
  await provider(t, () => requested());
  db.prepare("UPDATE runs SET state='queued',trigger='resume',resume_count=3 WHERE id=?").run(runId);
  const controller = new AbortController();
  const pending = makeRunEngine(db).executeRun(runId, channelId, controller.signal);
  await started;
  controller.abort(new Error("test writer aborted"));
  const result = await pending;
  assert.equal(result.state, "failed");
  assert.match(result.error, /test writer aborted/);
  assert.equal(db.prepare("SELECT count(*) c FROM briefs WHERE run_id=?").get(runId).c, 0);
});

test("writer fallback preserves configured prompt and inlines only enabled writer Skill main bodies within 40k", async t => {
  const { db, channel, items } = fixture(t);
  db.prepare("INSERT INTO agent_prompts(role,prompt,updated_at) VALUES(?,?,?)")
    .run("writer", "自定义 Writer：{{channel}}；{{prompt}}；{{tone}}", new Date().toISOString());
  const mainBody = "MAIN_BODY_MARKER\n" + "甲".repeat(45000) + "TRUNCATED_BODY_TAIL";
  const skillId = saveSkill(db, { name: "contract-writer", description: "WRITER_INDEX_MARKER", body: mainBody, agents: ["writer"] });
  replaceSkillFiles(db, skillId, [{ path: "references/not-inline.md", content: "ATTACHMENT_MUST_NOT_APPEAR" }]);
  saveSkill(db, { name: "contract-disabled", description: "DISABLED_INDEX_MARKER", body: "DISABLED_BODY_MARKER", agents: ["writer"], enabled: false });
  saveSkill(db, { name: "contract-collector", description: "COLLECTOR_INDEX_MARKER", body: "COLLECTOR_BODY_MARKER", agents: ["collector"] });
  const requests = await provider(t, res => respond(res, "```json\n" + JSON.stringify(writerReply(items)) + "\n```"));
  const output = JSON.parse(await runWriterFallback({ db, channel, items }));
  assert.ok(output.body);
  assert.equal(output.sections[0].title, "真实来源");
  const prompt = requests[0].messages.find(message => message.role === "system").content;
  assert.match(prompt, /自定义 Writer：工程频道；真实证据；口吻要求：克制/);
  assert.match(prompt, /WRITER_INDEX_MARKER/);
  assert.match(prompt, /MAIN_BODY_MARKER/);
  assert.doesNotMatch(prompt, /TRUNCATED_BODY_TAIL|ATTACHMENT_MUST_NOT_APPEAR|DISABLED_(?:INDEX|BODY)_MARKER|COLLECTOR_(?:INDEX|BODY)_MARKER|read_skill/);
  const contextStart = prompt.indexOf("启用的 Writer 技能");
  const contextEnd = prompt.indexOf("\n只输出 JSON，形如：", contextStart);
  assert.ok(contextStart >= 0 && contextEnd > contextStart);
  const expectedContext = [
    "启用的 Writer 技能（索引及主正文已内联；本调用无技能读取工具，也不提供附件）：",
    "- contract-writer：WRITER_INDEX_MARKER",
    `\n### contract-writer\n${mainBody}`,
  ].join("\n").slice(0, 40000);
  assert.equal(prompt.slice(contextStart, contextEnd), expectedContext, "index and main body share the 40k budget");
});
