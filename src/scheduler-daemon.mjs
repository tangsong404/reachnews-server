import { openDatabase } from "./db.mjs";
import { enqueueDue } from "./scheduler.mjs";
import { makeRunEngine } from "./run-engine.mjs";

const db = openDatabase();
const engine = makeRunEngine(db);
let lastMinute = "";
async function tick() {
  const now = new Date(); const minute = now.toISOString().slice(0, 16);
  if (minute === lastMinute) return;
  lastMinute = minute;
  const runs = enqueueDue(db, now);
  if (runs.length) await engine.drain(runs.length);
  if (runs.length) console.log(JSON.stringify({ scheduled: runs.length, at: now.toISOString() }));
}
await tick();
// Keep the daemon alive: `unref()` here would let Node exit immediately when idle.
const timer = setInterval(tick, 1000);
process.on("SIGTERM", () => { clearInterval(timer); db.close(); process.exit(0); });
process.on("SIGINT", () => { clearInterval(timer); db.close(); process.exit(0); });
console.log(JSON.stringify({ service: "reach-news-scheduler", timeZone: "Asia/Shanghai" }));
