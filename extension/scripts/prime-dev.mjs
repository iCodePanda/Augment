// Dev helper: primes the running extension by setting the API key (from .env) into
// in-memory session storage and aligning settings to .env, via the debugger. The key
// is read from .env at runtime and never written to any file. Requires Edge to be
// running with --remote-debugging-port=9222 (see the launch command / README).
import { readFileSync } from "node:fs";

const DBG = "http://127.0.0.1:9222";
const cfg = {};
for (const line of readFileSync("c:/Users/t-kevinmon/hack/Augment/.env", "utf8").split(/\r?\n/)) {
  const m = line.match(/^\s*([A-Z_]+)\s*=\s*(.+)$/);
  if (m) cfg[m[1]] = m[2].trim();
}

const list = await (await fetch(DBG + "/json")).json();
const sw = list.find((t) => t.type === "service_worker" && String(t.url).includes("/service-worker.js"));
if (!sw) { console.log("No service-worker target yet — run this within a few seconds of launch."); process.exit(1); }

const ws = new WebSocket(sw.webSocketDebuggerUrl);
const pending = new Map();
let idc = 0;
const send = (method, params) => new Promise((r) => { const id = ++idc; pending.set(id, r); ws.send(JSON.stringify({ id, method, params: params || {} })); });
ws.addEventListener("message", (e) => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } });
await new Promise((r) => ws.addEventListener("open", r));
await send("Runtime.enable");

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

const res = await send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true });
const r = res.result || {};
console.log("PRIMED:", JSON.stringify(r.result ? r.result.value : res));
if (r.exceptionDetails) console.log("EXC:", JSON.stringify(r.exceptionDetails).slice(0, 300));
ws.close();
