import { openDatabase } from "./db.mjs";
import { enqueueDue } from "./scheduler.mjs";
import { makeRunEngine } from "./run-engine.mjs";
import { retireBuiltinCollectors, pauseUnavailableCollectorChannels } from "./collector-skills.mjs";

const db = openDatabase();
retireBuiltinCollectors(db);
pauseUnavailableCollectorChannels(db);
const engine = makeRunEngine(db);
const DEFAULT_TIME_ZONE = "Asia/Shanghai";

/** 每轮读当前时区：在设置页改完下一轮即生效，不必重启守护进程。 */
function currentTimeZone() {
  try {
    const row = db.prepare("SELECT value FROM admin_settings WHERE key='timeZone'").get();
    if (!row?.value) return DEFAULT_TIME_ZONE;
    new Intl.DateTimeFormat("en-US", { timeZone: row.value });
    return row.value;
  } catch {
    // 配置坏了也不能让调度停摆，回退默认值。
    return DEFAULT_TIME_ZONE;
  }
}

let lastMinute = "";
async function tick() {
  const now = new Date(); const minute = now.toISOString().slice(0, 16);
  if (minute === lastMinute) return;
  lastMinute = minute;
  const timeZone = currentTimeZone();
  const runs = enqueueDue(db, now, timeZone);
  if (runs.length) await engine.drain(runs.length);
  if (runs.length) console.log(JSON.stringify({ scheduled: runs.length, at: now.toISOString(), timeZone }));
}
await tick();
// Keep the daemon alive: `unref()` here would let Node exit immediately when idle.
const timer = setInterval(tick, 1000);
process.on("SIGTERM", () => { clearInterval(timer); db.close(); process.exit(0); });
process.on("SIGINT", () => { clearInterval(timer); db.close(); process.exit(0); });
console.log(JSON.stringify({ service: "reach-news-scheduler", timeZone: currentTimeZone() }));
