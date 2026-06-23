// Content script (isolated world). Injected on demand by the service worker.
// Responsible for reading the page (serialize) and applying/resetting plans.
// Guarded so repeated injection never registers duplicate listeners.

import { serializeDom } from "./dom-serializer";
import { applyPlan, resetAll } from "./augment-runtime";

declare global {
  interface Window {
    __augmentReady?: boolean;
  }
}

if (!window.__augmentReady) {
  window.__augmentReady = true;

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    handle(msg)
      .then(sendResponse)
      .catch((e) => sendResponse({ ok: false, error: e instanceof Error ? e.message : String(e) }));
    return true; // keep the message channel open for the async response
  });
}

async function handle(msg: { type?: string; plan?: import("../shared/plan").AugmentationPlan }): Promise<unknown> {
  switch (msg?.type) {
    case "PING":
      return { ok: true };
    case "EXTRACT_DOM":
      return { ok: true, html: serializeDom(), title: document.title, url: location.href };
    case "APPLY_PLAN":
      if (!msg.plan) return { ok: false, error: "no plan provided" };
      return { ok: true, ...applyPlan(msg.plan) };
    case "RESET":
      resetAll();
      return { ok: true };
    default:
      return { ok: false, error: `unknown message: ${msg?.type}` };
  }
}
