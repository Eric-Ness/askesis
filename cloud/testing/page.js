// Opens one of the real pages, with its real script, talking to the real Worker from site.js.
import { readFileSync } from "node:fs";
import { compileFunction } from "node:vm";
import { JSDOM } from "jsdom";
import { ORIGIN } from "./site.js";

const WEB = new URL("../../web/", import.meta.url);
const read = (name) => readFileSync(new URL(name, WEB), "utf8");
export const AGENTS = {
  windows: "Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537.36 Chrome/140.0 Safari/537.36",
  edge: "Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537.36 Chrome/140.0 Safari/537.36 Edg/140.0",
  safari: "Mozilla/5.0 (Macintosh; Intel Mac OS X) AppleWebKit/605.1 Version/19.0 Safari/605.1",
  macChrome: "Mozilla/5.0 (Macintosh; Intel Mac OS X) AppleWebKit/537.36 Chrome/140.0 Safari/537.36",
  linux: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/140.0 Safari/537.36",
  firefox: "Mozilla/5.0 (X11; Linux x86_64) Gecko/20100101 Firefox/140.0",
  android: "Mozilla/5.0 (Linux; Android 16) AppleWebKit/537.36 Chrome/140.0 Mobile Safari/537.36",
  iphone: "Mozilla/5.0 (iPhone; CPU iPhone OS 19_0) AppleWebKit/605.1 Version/19.0 Mobile Safari/605.1",
};

// `browser` comes from site.js. `push` is a subscription from site.js, for a browser that supports notifications.
export async function openPage(t, page, browser, { path = "/", agent = "windows", installed = false, push = null, permission = "default", platform = "", touch = 0, fetch: through } = {}) {
  const dom = new JSDOM(read(`${page}.html`), { url: ORIGIN + path.split("#")[0], runScripts: "outside-only", pretendToBeVisual: true });
  const { window } = dom;
  const { document } = window;
  t.after(() => window.close());

  const p = { window, document, went: [], asked: [], copied: [], timers: [], answer: true, failing: null, subscribed: false, pending: 0 };
  // jsdom doesn't do `form.fieldName`, which browsers do.
  for (const form of document.forms) for (const field of form.elements) {
    if (field.name) Object.defineProperty(form, field.name, { get: () => form.elements[field.name], configurable: true });
  }
  // A refused request rejects inside the page's own handlers. Browsers only log that; Node would end the test.
  const { addEventListener } = window.EventTarget.prototype;
  window.EventTarget.prototype.addEventListener = function (type, run, ...rest) {
    return addEventListener.call(this, type, async function (event) {
      try { await run.call(this, event); } catch (error) { if (!/^\/api\/|^signed out$/.test(error.message)) throw error; }
    }, ...rest);
  };
  window.matchMedia = () => ({ matches: installed });
  window.CSS = { escape: (text) => text.replace(/[^\w-]/g, "\\$&") };
  window.confirm = (text) => { p.asked.push(text); return p.answer; };
  window.fetch = async (to, options) => {
    p.pending++;
    try {
      if (p.failing) throw new TypeError("offline");
      return await (through ? through(to, options) : browser.fetch(to, options));
    } finally { p.pending--; }
  };
  const navigator = { userAgent: AGENTS[agent], platform, maxTouchPoints: touch, clipboard: { writeText: async (text) => { p.copied.push(text); } } };
  if (push) {
    const mine = { endpoint: push.endpoint, toJSON: () => ({ endpoint: push.endpoint, keys: push.keys }), unsubscribe: async () => { p.subscribed = false; } };
    const pushManager = {
      getSubscription: async () => (p.subscribed ? mine : null),
      subscribe: async (options) => { if (p.failing === "push") throw new Error("no push service"); p.key = options.applicationServerKey; p.subscribed = true; return mine; },
    };
    navigator.serviceWorker = { ready: Promise.resolve({ pushManager }), register: async (file) => { p.registered = file; } };
    window.PushManager = class {};
    window.Notification = { permission, requestPermission: async () => (window.Notification.permission = p.answer ? "granted" : "denied") };
  }

  const at = new URL(path, ORIGIN);
  const location = {
    get hash() { return at.hash; }, get pathname() { return at.pathname; },
    replace: (to) => p.went.push(to), reload: () => p.went.push("reload"),
  };
  // The page's clock and timers are the test's: nothing repeats by itself.
  const setTimeout = (run, ms) => p.timers.push({ run, ms });
  const names = { location, navigator, setTimeout, setInterval: setTimeout, Date: globalThis.Date, structuredClone };
  const script = page === "index" ? "app.js" : "login.js";
  compileFunction(read(script), Object.keys(names), { filename: new URL(script, WEB).href, parsingContext: dom.getInternalVMContext() })(...Object.values(names));

  Object.assign(p, {
    $: (q) => document.querySelector(q),
    all: (q) => [...document.querySelectorAll(q)],
    text: (q) => document.querySelector(q).textContent.replace(/\s+/g, " ").trim(),
    shown: (q) => { for (let n = document.querySelector(q); n; n = n.parentElement) if (n.hidden) return false; return true; },
    // Waits for the page's requests, and anything they lead to.
    async settle() { for (let quiet = 0; quiet < 4;) { await new Promise((r) => { setImmediate(r); }); quiet = p.pending ? 0 : quiet + 1; } },
    button: (words, within = "body") => {
      const found = [...document.querySelector(within).querySelectorAll("button")].find((b) => b.textContent.trim() === words || b.getAttribute("aria-label") === words);
      if (!found) throw new Error(`No "${words}" button in ${within}`);
      return found;
    },
    async click(words, within) { const b = p.button(words, within); b.focus(); b.click(); await p.settle(); },
    async fill(form, values) {
      for (const [name, value] of Object.entries(values)) document.querySelector(form).elements[name].value = value;
      document.querySelector(form).dispatchEvent(new window.Event("submit", { cancelable: true, bubbles: true }));
      await p.settle();
    },
    event: (target, type, more = {}) => target.dispatchEvent(Object.assign(new window.Event(type, { bubbles: true }), more)),
    async go(hash) { at.hash = hash; p.event(window, "hashchange"); await p.settle(); },
    // Runs the page's waiting timers of one length: 1000 is the clock, 15000 the refresh.
    async pass(ms) { for (const timer of p.timers.filter((x) => x.ms === ms)) { try { await timer.run(); } catch { /* the page reports it */ } } await p.settle(); },
  });
  await p.settle();
  return p;
}
