import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { layout } from "../src/admin/layout.mjs";
import { settingsPage } from "../src/admin/pages.mjs";

// A small tree-backed DOM fixture, not source-text assertions: remove() detaches
// ancestors, closest() follows the surviving tree, and the rendered scripts
// register and execute their actual click/cancel/submit/beforeunload handlers.
class Element {
  constructor(tag, attrs = {}) {
    this.tag = tag;
    this.attrs = { ...attrs };
    this.children = [];
    this.listeners = {};
    this.value = attrs.value || "";
    this.method = attrs.method || "get";
    this.classList = {
      add: name => this.setAttribute("class", `${this.attrs.class || ""} ${name}`.trim()),
      remove: name => this.setAttribute("class", (this.attrs.class || "").split(/\s+/).filter(n => n !== name).join(" ")),
    };
  }
  appendChild(child) { child.parent = this; this.children.push(child); return child; }
  remove() {
    if (this.parent) this.parent.children = this.parent.children.filter(child => child !== this);
    this.parent = null;
  }
  getAttribute(name) { return this.attrs[name] ?? null; }
  setAttribute(name, value) { this.attrs[name] = String(value); }
  matches(selector) {
    const parts = selector.trim().split(/\s+/);
    if (parts.length > 1) {
      if (!this.matches(parts.pop())) return false;
      return Boolean(this.parent?.closest(parts.join(" ")));
    }
    const base = selector.replace(/\[[^\]]+\]/g, "");
    const [tag, ...classes] = base.split(".");
    if (tag && tag !== this.tag) return false;
    if (!classes.every(name => (this.attrs.class || "").split(/\s+/).includes(name))) return false;
    return [...selector.matchAll(/\[([^=\]]+)(?:=["']?([^\]"']*)["']?)?\]/g)].every(([, name, value]) =>
      Object.hasOwn(this.attrs, name) && (value === undefined || this.attrs[name] === value));
  }
  closest(selector) {
    for (let node = this; node; node = node.parent) if (node.matches(selector)) return node;
    return null;
  }
  querySelectorAll(selector) {
    const descendants = this.children.flatMap(child => [child, ...child.querySelectorAll("*")]);
    return selector === "*" ? descendants : descendants.filter(child => child.matches(selector));
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
  addEventListener(type, listener) { (this.listeners[type] ||= []).push(listener); }
  fire(type, props = {}) {
    const event = { target: this, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, ...props };
    (this.listeners[type] || []).forEach(listener => listener(event));
    return event;
  }
  close() { this.open = false; this.fire("close"); }
}

function storageFixture(entries = {}) {
  const data = new Map(Object.entries(entries));
  return { getItem: key => data.get(key) ?? null, setItem: (key, value) => data.set(key, String(value)), removeItem: key => data.delete(key) };
}

function browserFixture({ userId = "admin-a", pathname = "/admin/channels", search = "", storage = storageFixture() } = {}) {
  const document = new Element("document");
  document.createElement = tag => new Element(tag);
  const window = new Element("window");
  const confirmations = [];
  window.confirm = message => { confirmations.push(message); return false; };
  const logout = document.appendChild(new Element("form", { method: "post", action: "/admin/logout" }));
  const nav = document.appendChild(new Element("div", { class: "nav" }));
  const links = ["/admin/channels", "/admin/briefs"].map(href => nav.appendChild(new Element("a", { href })));
  const html = layout({ user: { id: userId, name: "test admin" }, title: "Test", body: "" });
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(match => match[1]);
  return {
    document, window, logout, links, confirmations, html, storage,
    run() {
      const context = vm.createContext({ document, window, navigator: {}, sessionStorage: storage, URL, URLSearchParams,
        location: { origin: "http://127.0.0.1", pathname, search } });
      scripts.forEach(script => vm.runInContext(script, context));
    },
  };
}

function removalFixture(kind) {
  const browser = browserFixture();
  const dialog = browser.document.appendChild(new Element("dialog", { class: "modal" }));
  dialog.open = true;
  const form = dialog.appendChild(new Element("form", { method: "post" }));
  const wrapper = form.appendChild(new Element("div", kind === "reminder" ? { class: "alarm" } : { "data-connector-picker": "" }));
  const list = wrapper.appendChild(new Element("div", kind === "reminder" ? { "data-alarm-list": "" } : { "data-chosen": "" }));
  const row = list.appendChild(new Element("div", kind === "reminder" ? { "data-alarm-row": "" } : { class: "connector-tag", "data-connector-chip": "c1" }));
  const button = row.appendChild(new Element("button", { [`data-remove-${kind}`]: "c1" }));
  let hidden, item;
  if (kind === "reminder") {
    hidden = row.appendChild(new Element("input", { type: "hidden", name: "sched_mon", value: "08:00" }));
  } else {
    const hiddenWrap = wrapper.appendChild(new Element("div", { "data-connector-hidden": "" }));
    hidden = hiddenWrap.appendChild(new Element("input", { name: "collectorSkillIds", value: "c1" }));
    item = wrapper.appendChild(new Element("button", { "data-connector-pick": "c1", class: "is-picked" }));
    item.disabled = true;
  }
  browser.run();
  return { ...browser, dialog, form, button, row, hidden, item };
}

for (const kind of ["reminder", "connector"]) {
  test(`${kind}: removal alone protects Escape and leaving after detachment`, () => {
    const fixture = removalFixture(kind);
    fixture.document.fire("click", { target: fixture.button });
    assert.equal(fixture.row.parent, null, "the actual removal handler detached the row/chip");
    assert.equal(fixture.button.closest("form"), null, "a post-removal closest cannot recover the form");
    assert.equal(fixture.form.__dirty, true, "the form was captured before removal");
    assert.equal(fixture.document.querySelector(`input[name="${kind === "reminder" ? "sched_mon" : "collectorSkillIds"}"]`), null);
    if (fixture.item) assert.equal(fixture.item.disabled, false, "removed connector is selectable again");
    const cancel = fixture.dialog.fire("cancel");
    assert.equal(cancel.defaultPrevented, true);
    assert.equal(fixture.confirmations.length, 1, "Escape asks before discarding removal-only edits");
    assert.equal(fixture.dialog.open, true, "declining discard keeps the editor open");
    assert.equal(fixture.window.fire("beforeunload").defaultPrevented, true, "leaving also protects removal-only edits");
    fixture.form.fire("submit");
    assert.equal(fixture.window.fire("beforeunload").defaultPrevented, false, "normal save clears the dirty flag");
  });
}

test("legacy connector removal captures its dialog before detaching the chip", () => {
  const browser = browserFixture();
  const dialog = browser.document.appendChild(new Element("dialog", { class: "modal" }));
  const form = dialog.appendChild(new Element("form", { method: "post" }));
  const chosen = form.appendChild(new Element("div", { class: "chosen-tags" }));
  const chip = chosen.appendChild(new Element("span", { class: "connector-tag" }));
  const button = chip.appendChild(new Element("button", { "data-remove-connector": "c1" }));
  const select = form.appendChild(new Element("select", { name: "collectorSkillIds" }));
  const option = select.appendChild(new Element("option", { value: "c1" }));
  option.selected = true;
  browser.run();
  browser.document.fire("click", { target: button });
  assert.equal(button.closest("dialog"), null);
  assert.equal(option.selected, false);
  assert.equal(form.__dirty, true);
});

for (const search of ["", "?ok=saved&error=retry&reopen=modal-channel-new&draft=one-shot"]) {
  test(`empty persistent query clears only the current route cache (${search || "default all/newest"})`, () => {
    const storage = storageFixture({ "rn-admin-filters:admin-a": JSON.stringify({ "/admin/channels": "?q=old&sort=oldest", "/admin/briefs": "?q=keep" }) });
    const browser = browserFixture({ search, storage });
    browser.run();
    const saved = JSON.parse(storage.getItem("rn-admin-filters:admin-a"));
    assert.equal(saved["/admin/channels"], undefined);
    assert.equal(saved["/admin/briefs"], "?q=keep");
    assert.equal(browser.links[0].getAttribute("href"), "/admin/channels");
    assert.equal(browser.links[1].getAttribute("href"), "/admin/briefs?q=keep");
  });
}

test("explicit all/newest replaces the old state and one-shot fields are never cached", () => {
  const storage = storageFixture({ "rn-admin-filters:admin-a": '{"/admin/channels":"?state=failed&sort=oldest"}' });
  const browser = browserFixture({ storage, search: "?state=all&sort=newest&ok=done&reopen=edit" });
  browser.run();
  assert.deepEqual(JSON.parse(storage.getItem("rn-admin-filters:admin-a")), { "/admin/channels": "?state=all&sort=newest" });
  assert.equal(browser.links[0].getAttribute("href"), "/admin/channels?state=all&sort=newest");
});

test("filter caches are user-scoped, old shared state is discarded, logout clears only the current user's cache", () => {
  const storage = storageFixture({
    "rn-admin-filters": '{"/admin/channels":"?q=legacy-private"}',
    "rn-admin-filters:admin-a": '{"/admin/channels":"?q=admin-a-private"}',
  });
  const browser = browserFixture({ userId: "admin-b", pathname: "/admin/settings", search: "?q=own", storage });
  browser.run();
  assert.equal(browser.links[0].getAttribute("href"), "/admin/channels");
  assert.equal(storage.getItem("rn-admin-filters"), null);
  assert.deepEqual(JSON.parse(storage.getItem("rn-admin-filters:admin-b")), { "/admin/settings": "?q=own" });
  browser.logout.fire("submit");
  assert.equal(storage.getItem("rn-admin-filters:admin-b"), null);
  assert.equal(JSON.parse(storage.getItem("rn-admin-filters:admin-a"))["/admin/channels"], "?q=admin-a-private");
});

test("user id is safely JSON-encoded in the inline filter script", () => {
  const userId = 'a"</script><script>throw new Error("injected")</script>';
  const browser = browserFixture({ userId, search: "?q=safe" });
  assert.ok(!browser.html.includes(userId), "raw user id cannot close the script element");
  browser.run();
  assert.deepEqual(JSON.parse(browser.storage.getItem(`rn-admin-filters:${userId}`)), { "/admin/channels": "?q=safe" });
});

for (const timeZone of ["Europe/Berlin", "Asia/Kolkata"]) {
  test(`settings renders an unrestricted timezone input retaining ${timeZone}`, () => {
    const html = settingsPage({ user: { id: "admin-a", name: "admin" }, counts: {},
      get: sql => sql.includes("key='timeZone'") ? { value: timeZone } : undefined });
    const input = html.match(/<input\b[^>]*\bid="st-tz"[^>]*>/)?.[0];
    assert.ok(input);
    assert.match(input, /name="timeZone"/);
    assert.match(input, /list="st-tz-options"/);
    assert.ok(input.includes(`value="${timeZone}"`));
    assert.doesNotMatch(input, /\b(?:pattern|readonly)\s*=/, "no fixed allowlist restriction on typed values");
    assert.doesNotMatch(html, /<select\b[^>]*name="timeZone"/);
    assert.match(html, /<datalist id="st-tz-options">/);
    assert.ok(html.includes(`<option value="${timeZone}"></option>`), "current arbitrary IANA zone also remains a suggestion");
  });
}
