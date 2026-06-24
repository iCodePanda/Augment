// Dev helper: primes the running extension by setting the API key (from .env) into
// in-memory session storage and aligning settings to .env, via the debugger. The key
// is read from .env at runtime and never written to any file. Requires Edge to be
// running with --remote-debugging-port=9222 (see the launch command / README).
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const DBG = "http://127.0.0.1:9222";
// Resolve .env from the repo root (two levels up from extension/scripts).
const envPath = join(dirname(fileURLToPath(import.meta.url)), "..", "..", ".env");
const cfg = {};
for (const line of readFileSync(envPath, "utf8").split(/\r?\n/)) {
  const m = line.match(/^\s*([A-Z_]+)\s*=\s*(.+)$/);
  if (m) cfg[m[1]] = m[2].trim();
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const getTargets = async () => (await fetch(DBG + "/json")).json();

// Tiny CDP client over a target's WebSocket.
function connect(wsUrl) {
  const sock = new WebSocket(wsUrl);
  const pending = new Map();
  let idc = 0;
  sock.addEventListener("message", (e) => {
    const m = JSON.parse(e.data);
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
  });
  const opened = new Promise((res, rej) => { sock.addEventListener("open", res); sock.addEventListener("error", rej); });
  const call = (method, params) => new Promise((res) => { const id = ++idc; pending.set(id, res); sock.send(JSON.stringify({ id, method, params: params || {} })); });
  return { opened, call, close: () => sock.close() };
}

// Find an extension context that can touch chrome.storage: the service worker, or the
// side panel page if it's open. MV3 workers go idle and drop off the target list, so
// nudge a normal page (fires tabs.onUpdated, which the worker listens for) and retry.
async function findExtensionTarget() {
  for (let i = 0; i < 20; i++) {
    const list = await getTargets();
    const ctx =
      list.find((t) => t.type === "service_worker" && String(t.url).includes("/service-worker.js")) ||
      list.find((t) => /^chrome-extension:\/\//.test(t.url || "") && String(t.url).includes("sidepanel.html"));
    if (ctx) return ctx;
    const page = list.find((t) => t.type === "page" && /^https?:/i.test(t.url || "") && t.webSocketDebuggerUrl);
    if (page) {
      const p = connect(page.webSocketDebuggerUrl);
      try { await p.opened; await p.call("Page.enable"); await p.call("Page.reload", {}); } catch { /* ignore */ } finally { p.close(); }
    }
    await sleep(500);
  }
  return null;
}

const target = await findExtensionTarget();
if (!target) {
  console.log("No extension context found. Click the Augment toolbar icon to open the side panel, then re-run.");
  process.exit(1);
}

const { opened, call, close } = connect(target.webSocketDebuggerUrl);
await opened;
await call("Runtime.enable");

const expr = `(async () => {
  await chrome.storage.session.set({ apiKey: ${JSON.stringify(cfg.AUGMENT_API_KEY)} });
  await chrome.storage.local.set({ settings: {
    provider: ${JSON.stringify(cfg.AUGMENT_PROVIDER || "backboard")},
    baseUrl: ${JSON.stringify(cfg.AUGMENT_BASE_URL)},
    model: ${JSON.stringify(cfg.AUGMENT_MODEL)},
    llmProvider: ${JSON.stringify(cfg.AUGMENT_LLM_PROVIDER)}
  }});
  const k = await chrome.storage.session.get('apiKey');
  const s = await chrome.storage.local.get('settings');
  return { keyLen: (k.apiKey || '').length, model: s.settings && s.settings.model };
})()`;

const res = await call("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true });
const r = res.result || {};
console.log("PRIMED:", JSON.stringify(r.result ? r.result.value : res));
if (r.exceptionDetails) console.log("EXC:", JSON.stringify(r.exceptionDetails).slice(0, 300));
close();
