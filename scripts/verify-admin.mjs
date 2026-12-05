/**
 * 真实浏览器验收：用 Chromium 打开管理后台每个页面，桌面与移动两种视口，
 * 检查横向溢出、关键元素可见、无 JS 错误，并截图留档。
 *
 * 需要 playwright-core 与 Chromium；未安装时优雅跳过（不伪装成通过）。
 * 运行：ADMIN_TOKEN=... npm run verify:admin
 */
import { mkdirSync } from "node:fs";
import { join } from "node:path";

const BASE = process.env.ADMIN_BASE || "http://127.0.0.1:5199";
const USERNAME = process.env.ADMIN_USER || "";
const PASSWORD = process.env.ADMIN_PASSWORD || process.env.ADMIN_TOKEN || "";
const OUT = process.env.ADMIN_SHOTS || "/tmp/admin-shots";
const CHROME = process.env.CHROME_PATH || "";

const PAGES = [
  ["overview", "/admin", "总览"],
  ["channels", "/admin/channels", "频道"],
  ["briefs", "/admin/briefs", "日报"],
  ["runs", "/admin/runs", "运行记录"],
  ["connectors", "/admin/connectors", "连接器"],
  ["providers", "/admin/providers", "模型"],
  ["users", "/admin/users", "用户"],
  ["pending", "/admin/pending", "待确认变更"],
  ["audit", "/admin/audit", "审计"],
  ["settings", "/admin/settings", "设置"],
];

async function main() {
  if (!USERNAME || !PASSWORD) {
    console.error("ADMIN_USER / ADMIN_PASSWORD 未设置；跳过浏览器验收。");
    process.exit(2);
  }
  let chromium;
  try {
    ({ chromium } = await import("playwright-core"));
  } catch {
    console.error("未安装 playwright-core；跳过浏览器验收。");
    process.exit(2);
  }

  mkdirSync(OUT, { recursive: true });
  const launchOpts = { args: ["--no-sandbox", "--disable-dev-shm-usage", "--disable-gpu"] };
  if (CHROME) launchOpts.executablePath = CHROME;

  let browser;
  try {
    browser = await chromium.launch(launchOpts);
  } catch (e) {
    console.error(`无法启动 Chromium：${e.message.split("\n")[0]}`);
    console.error("设置 CHROME_PATH 指向可用的 Chromium 可执行文件后重试。");
    process.exit(2);
  }

  const problems = [];
  const captured = [];

  const desktop = await browser.newContext({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 1.5 });
  const page = await desktop.newPage();
  const jsErrors = [];
  page.on("pageerror", e => jsErrors.push(String(e)));

  await page.goto(`${BASE}/admin/login`, { waitUntil: "networkidle" });
  await page.screenshot({ path: join(OUT, "login.png"), fullPage: true });
  const loginHtml = await page.content();
  if (/name="token"/.test(loginHtml)) problems.push("login: 登录页仍存在 Token 输入");
  if (!/name="username"/.test(loginHtml)) problems.push("login: 登录页缺少用户名输入");
  if (!/name="password"/.test(loginHtml)) problems.push("login: 登录页缺少密码输入");
  await page.fill('input[name="username"]', USERNAME);
  await page.fill('input[name="password"]', PASSWORD);
  await Promise.all([page.waitForNavigation({ waitUntil: "networkidle" }), page.click('button.btn.primary')]);

  // 详情页不在固定列表里，从列表中取真实链接
  await page.goto(`${BASE}/admin`, { waitUntil: "networkidle" });
  const channelHref = await page.locator('a[href^="/admin/channels/"]').first().getAttribute("href").catch(() => null);
  await page.goto(`${BASE}/admin/briefs`, { waitUntil: "networkidle" });
  const briefHref = await page.locator('a[href^="/admin/briefs/"]').first().getAttribute("href").catch(() => null);
  await page.goto(`${BASE}/admin/runs`, { waitUntil: "networkidle" });
  const runHref = await page.locator('a[href^="/admin/runs/"]').first().getAttribute("href").catch(() => null);

  const routes = [...PAGES];
  if (channelHref) routes.push(["channel-detail", channelHref, null]);
  if (briefHref) routes.push(["brief-detail", briefHref, null]);
  if (runHref) routes.push(["run-detail", runHref, null]);

  for (const [name, path, heading] of routes) {
    await page.setViewportSize({ width: 1440, height: 1000 });
    const res = await page.goto(BASE + path, { waitUntil: "networkidle" });
    if (!res || res.status() !== 200) problems.push(`${name}: HTTP ${res?.status()}`);
    if (heading) {
      const h1 = (await page.locator("h1").first().innerText()).trim();
      if (h1 !== heading) problems.push(`${name}: h1 "${h1}" != "${heading}"`);
    }
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    if (overflow > 0) problems.push(`${name} (desktop): 横向溢出 ${overflow}px`);
    await page.screenshot({ path: join(OUT, `d-${name}.png`), fullPage: true });
    captured.push(`d-${name}`);
  }

  const mobile = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  await mobile.addCookies(await desktop.cookies());
  const mpage = await mobile.newPage();
  mpage.on("pageerror", e => jsErrors.push(String(e)));

  for (const [name, path] of routes) {
    await mpage.goto(BASE + path, { waitUntil: "networkidle" });
    const overflow = await mpage.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    if (overflow > 0) problems.push(`${name} (mobile): 横向溢出 ${overflow}px`);
    // 触控目标不小于 24px：Data Dense 的按钮高就是 24px（见 docs/comet/changes/admin-data-dense），
    // 检查保留，但阈值按设计高度走；低于 24px 才算过小。
    const tiny = await mpage.evaluate(() => {
      const out = [];
      for (const el of document.querySelectorAll("button, a.btn")) {
        const r = el.getBoundingClientRect();
        if (r.width > 0 && r.height > 0 && r.height < 24) out.push(`${el.tagName}:${(el.textContent || "").trim().slice(0, 12)} ${Math.round(r.height)}px`);
      }
      return out.slice(0, 5);
    });
    if (tiny.length) problems.push(`${name} (mobile): 触控目标过小 ${tiny.join(", ")}`);
    await mpage.screenshot({ path: join(OUT, `m-${name}.png`), fullPage: true });
    captured.push(`m-${name}`);
  }

  // 表格在移动端应当降级为卡片
  await mpage.goto(`${BASE}/admin/runs`, { waitUntil: "networkidle" });
  const hasLabels = await mpage.locator('td[data-label]').count();
  if (!hasLabels) problems.push("runs (mobile): 表格未降级为卡片语义");

  if (jsErrors.length) problems.push(`JS 错误: ${jsErrors.join(" | ")}`);

  await browser.close();

  console.log(JSON.stringify({ ok: problems.length === 0, screenshots: captured.length, dir: OUT, problems }, null, 2));
  process.exit(problems.length ? 1 : 0);
}

main().catch(e => { console.error(e); process.exit(1); });
