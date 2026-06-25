// Dev helper: load the built extension into a running Chrome via the CDP Extensions
// domain (the supported replacement for the removed --load-extension flag).
// Requires Chrome started with --enable-unsafe-extension-debugging --remote-debugging-port=9223.
const DBG = "http://127.0.0.1:9223";
const DIST = "c:\\Users\\t-kevinmon\\hack\\Augment\\extension\\dist";

const ver = await (await fetch(DBG + "/json/version")).json();
const ws = new WebSocket(ver.webSocketDebuggerUrl);
const pending = new Map();
let idc = 0;
const send = (method, params) =>
  new Promise((resolve) => {
    const id = ++idc;
    pending.set(id, resolve);
    ws.send(JSON.stringify({ id, method, params: params || {} }));
  });
ws.addEventListener("message", (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
});
await new Promise((r) => ws.addEventListener("open", r));

const res = await send("Extensions.loadUnpacked", { path: DIST });
if (res.result && res.result.id) {
  console.log("OK: Augment loaded in Chrome. Extension ID:", res.result.id);
} else {
  console.log("loadUnpacked response:", JSON.stringify(res));
}
ws.close();
