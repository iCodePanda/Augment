// Service worker: the orchestrator. It owns the API key (kept out of content scripts),
// brokers the LLM call, and coordinates the content script. The side panel talks to it
// over a long-lived Port, which both streams progress and keeps the worker alive for
// the duration of a request.

import { loadApiKey, loadSettings, fastModelSettings } from "../shared/settings";
import { buildSystemPrompt, buildUserPrompt, buildSuggestSystemPrompt, buildSuggestUserPrompt, parseSuggestions } from "../shared/prompt";
import { generateCompletion } from "../shared/llm/gateway";
import { getModelContextLimit } from "../shared/llm/gateway";
import type { ChatMessage } from "../shared/llm/gateway";
import { parsePlan } from "../shared/plan";
import type { AugmentationPlan } from "../shared/plan";
import type { PanelToSw, SwToPanel, ExtractResult, ApplyResult } from "../shared/types";
import {
  appendSavedPlan,
  clearSavedPlans,
  getSavedEntry,
  getHistoryState,
  undoLastPlan,
  redoLastPlan,
} from "./store";

// Per-tab conversation history (cleared on reset, tab close, or navigation).
const tabHistory = new Map<number, ChatMessage[]>();
const MAX_HISTORY_TURNS = 10; // keep last N user+assistant pairs

// Open the side panel when the toolbar icon is clicked.
chrome.runtime.onInstalled.addListener(() => {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
});
chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== "augment") return;
  port.onMessage.addListener((msg: PanelToSw) => {
    if (msg?.type === "RUN_AUGMENT") {
      runAugment(port, msg.prompt).catch((e) => post(port, { type: "ERROR", message: errMsg(e) }));
    } else if (msg?.type === "TOGGLE") {
      togglePage(msg.enabled).catch(() => {});
    } else if (msg?.type === "SUGGEST") {
      suggestPrompts(port).catch(() => post(port, { type: "SUGGESTIONS", suggestions: [] }));
    } else if (msg?.type === "RESET") {
      resetPage(port).catch((e) => post(port, { type: "ERROR", message: errMsg(e) }));
    } else if (msg?.type === "UNDO") {
      undoPage(port).catch((e) => post(port, { type: "ERROR", message: errMsg(e) }));
    } else if (msg?.type === "REDO") {
      redoPage(port).catch((e) => post(port, { type: "ERROR", message: errMsg(e) }));
    } else if (msg?.type === "HISTORY") {
      sendHistory(port).catch(() => {});
    }
  });
});

async function runAugment(port: chrome.runtime.Port, prompt: string): Promise<void> {
  if (!prompt.trim()) {
    post(port, { type: "ERROR", message: "Please enter a prompt." });
    return;
  }

  const tab = await getActiveTab();
  if (!tab?.id) {
    post(port, { type: "ERROR", message: "No active tab found." });
    return;
  }
  if (isRestricted(tab.url)) {
    post(port, { type: "ERROR", message: "Augment can't run on this browser page. Open a normal website and try again." });
    return;
  }

  const apiKey = await loadApiKey();
  if (!apiKey) {
    post(port, { type: "ERROR", message: "No API key set. Open Settings (gear icon) and add your key." });
    return;
  }
  const settings = await loadSettings();

  post(port, { type: "STATUS", message: "Reading the page…" });
  await ensureContentScript(tab.id);
  const extract = (await sendToTab(tab.id, { type: "EXTRACT_DOM", maxChars: settings.maxOutlineChars })) as ExtractResult | undefined;
  if (!extract?.ok) {
    post(port, { type: "ERROR", message: "Could not read this page. Try reloading it." });
    return;
  }
  console.log("[Augment] DOM outline sent to LLM:\n", extract.html);

  post(port, { type: "STATUS", message: `Asking ${settings.model}…` });
  const searchSupported = settings.provider === "openai" || settings.provider === "anthropic" || settings.provider === "backboard";
  const system = buildSystemPrompt(searchSupported);
  const user = buildUserPrompt({
    title: extract.title || tab.title || "",
    url: extract.url || tab.url || "",
    domOutline: extract.html,
    request: prompt,
  });

  const history = tabHistory.get(tab.id!) ?? [];
  // Keep the MV3 worker alive across the (possibly slow) LLM + web-search call so it isn't
  // terminated mid-request, which would silently strand the panel on "Asking…" forever.
  const stopKeepAlive = startKeepAlive();
  let completion;
  const llmStart = Date.now();
  try {
    completion = await generateCompletion(settings, apiKey, { system, user, history, searchEnabled: searchSupported });
  } finally {
    stopKeepAlive();
  }
  const responseMs = Date.now() - llmStart;
  const raw = completion.content;
  console.log("[Augment] raw LLM response:", raw.slice(0, 2000));

  // Estimate tokens (~4 chars per token) and send updated meta.
  if (extract.meta) {
    const historyChars = history.reduce((sum, m) => sum + m.content.length, 0);
    const totalPromptChars = system.length + user.length + historyChars;
    extract.meta.estimatedTokens = Math.ceil(totalPromptChars / 4);
    extract.meta.historyTurns = Math.floor(history.length / 2);
    extract.meta.contextLimit = getModelContextLimit(settings.model);
    extract.meta.responseMs = responseMs;
    post(port, { type: "META", meta: extract.meta });
  }

  let parsed = parsePlan(raw);
  if (!parsed.ok) {
    // Repair pass: some providers don't enforce JSON output (notably Backboard, which ignores
    // json_output while web search is active), so the model occasionally replies in prose with
    // no JSON plan. Retry once in strict JSON mode (search off → json_output on) before giving up.
    post(port, { type: "STATUS", message: "Tidying up the response…" });
    const stopRepairKeepAlive = startKeepAlive();
    let repairRaw = "";
    try {
      const repair = await generateCompletion(settings, apiKey, {
        system,
        user: `${user}\n\nIMPORTANT: Respond with ONLY the JSON Augmentation Plan object described above — no prose, no explanation, no markdown fences.`,
        history,
        searchEnabled: false,
      });
      repairRaw = repair.content;
    } catch {
      /* fall through to the error below */
    } finally {
      stopRepairKeepAlive();
    }
    console.log("[Augment] repair (JSON-mode) response:", repairRaw.slice(0, 2000));
    const reparsed = repairRaw ? parsePlan(repairRaw) : parsed;
    if (!reparsed.ok) {
      post(port, { type: "ERROR", message: `The model returned an invalid plan (${parsed.error}). Try rephrasing.` });
      return;
    }
    parsed = reparsed;
  }

  // Let the user know if the model searched the web for data. We trust the provider's own
  // signal (OpenAI/Anthropic expose it) and fall back to the model's self-report in the plan
  // (the only reliable signal for Backboard, whose response has no web-search field).
  if (completion.usedWebSearch || parsed.plan.searched) {
    post(port, { type: "STATUS", message: "🔍 Searched the web for data…" });
  }

  // Record this turn in conversation history.
  const hist = tabHistory.get(tab.id!) ?? [];
  hist.push({ role: "user", content: prompt });
  hist.push({ role: "assistant", content: raw });
  // Trim to keep only the last N pairs.
  while (hist.length > MAX_HISTORY_TURNS * 2) { hist.shift(); hist.shift(); }
  tabHistory.set(tab.id!, hist);

  if (parsed.plan.answer) {
    post(port, { type: "ANSWER", summary: parsed.plan.summary || "Answer", answer: parsed.plan.answer });
    return;
  }
  if (parsed.plan.refused) {
    post(port, { type: "REFUSED", reason: parsed.plan.refused.reason || "That request can't be fulfilled." });
    return;
  }
  // If the model returned zero ops and a non-trivial summary, treat it as an answer.
  if (parsed.plan.ops.length === 0 && !parsed.plan.refused) {
    post(port, { type: "ANSWER", summary: "Answer", answer: parsed.plan.summary || "No changes needed." });
    return;
  }

  post(port, { type: "STATUS", message: "Applying changes…" });
  const applied = (await sendToTab(tab.id, { type: "APPLY_PLAN", plan: parsed.plan })) as ApplyResult | undefined;
  if (!applied?.ok) {
    post(port, { type: "ERROR", message: "Failed to apply changes to the page." });
    return;
  }

  // Persist so the change survives a page refresh — re-applied automatically on next load.
  if (tab.url) {
    await appendSavedPlan(tab.url, extract.title || tab.title || "", parsed.plan);
    await sendHistory(port);
  }

  post(port, {
    type: "DONE",
    summary: parsed.plan.summary || "Done.",
    appliedCount: applied.appliedCount,
    errors: applied.errors,
  });
}

// Generate page-aware prompt suggestions using the fastest model. Best-effort: any failure
// posts an empty list so the panel quietly falls back to its built-in defaults.
async function suggestPrompts(port: chrome.runtime.Port): Promise<void> {
  const tab = await getActiveTab();
  if (!tab?.id || isRestricted(tab.url)) {
    post(port, { type: "SUGGESTIONS", suggestions: [] });
    return;
  }

  const apiKey = await loadApiKey();
  if (!apiKey) {
    post(port, { type: "SUGGESTIONS", suggestions: [] });
    return;
  }

  const settings = await loadSettings();
  const fast = fastModelSettings(settings);

  await ensureContentScript(tab.id);
  // A trimmed outline is plenty for suggestions and keeps the fast call cheap.
  const maxChars = Math.min(settings.maxOutlineChars ?? 60000, 12000);
  const extract = (await sendToTab(tab.id, { type: "EXTRACT_DOM", maxChars })) as ExtractResult | undefined;
  if (!extract?.ok) {
    post(port, { type: "SUGGESTIONS", suggestions: [] });
    return;
  }

  const system = buildSuggestSystemPrompt();
  const user = buildSuggestUserPrompt({
    title: extract.title || tab.title || "",
    url: extract.url || tab.url || "",
    domOutline: extract.html,
  });

  const stopKeepAlive = startKeepAlive();
  let completion;
  try {
    completion = await generateCompletion(fast, apiKey, { system, user, searchEnabled: false });
  } finally {
    stopKeepAlive();
  }

  post(port, { type: "SUGGESTIONS", suggestions: parseSuggestions(completion.content) });
}

async function resetPage(port: chrome.runtime.Port): Promise<void> {
  const tab = await getActiveTab();
  if (!tab?.id) {
    post(port, { type: "ERROR", message: "No active tab found." });
    return;
  }
  const res = await sendToTab(tab.id, { type: "RESET" });
  if (tab.url) await clearSavedPlans(tab.url);
  tabHistory.delete(tab.id!);
  await sendHistory(port);
  if (res && (res as { ok: boolean }).ok) {
    post(port, { type: "DONE", summary: "Page reset to its original state.", appliedCount: 0 });
  } else {
    post(port, {
      type: "DONE",
      summary: "No active changes to undo. Cleared any saved changes for this page.",
      appliedCount: 0,
    });
  }
}

async function togglePage(enabled: boolean): Promise<void> {
  const tab = await getActiveTab();
  if (!tab?.id) return;
  await sendToTab(tab.id, { type: "TOGGLE", enabled });
}

/** Undo the most recent change: pop it onto the redo stack and re-render the page from the
 *  remaining saved plans. */
async function undoPage(port: chrome.runtime.Port): Promise<void> {
  const tab = await getActiveTab();
  if (!tab?.id || !tab.url) {
    post(port, { type: "ERROR", message: "No active tab found." });
    return;
  }
  const remaining = await undoLastPlan(tab.url);
  if (remaining === null) {
    await sendHistory(port);
    post(port, { type: "DONE", summary: "Nothing to undo.", appliedCount: 0 });
    return;
  }
  await ensureContentScript(tab.id);
  await renderPlans(tab.id, remaining);
  await sendHistory(port);
  post(port, { type: "DONE", summary: "Undid the last change.", appliedCount: 0 });
}

/** Redo the most recently undone change: move it back onto the applied stack and re-render. */
async function redoPage(port: chrome.runtime.Port): Promise<void> {
  const tab = await getActiveTab();
  if (!tab?.id || !tab.url) {
    post(port, { type: "ERROR", message: "No active tab found." });
    return;
  }
  const plans = await redoLastPlan(tab.url);
  if (plans === null) {
    await sendHistory(port);
    post(port, { type: "DONE", summary: "Nothing to redo.", appliedCount: 0 });
    return;
  }
  await ensureContentScript(tab.id);
  await renderPlans(tab.id, plans);
  await sendHistory(port);
  post(port, { type: "DONE", summary: "Redid the change.", appliedCount: 0 });
}

/** Post the current undo/redo change summaries so the panel can render history + buttons. */
async function sendHistory(port: chrome.runtime.Port): Promise<void> {
  const tab = await getActiveTab();
  const state = tab?.url ? await getHistoryState(tab.url) : { undo: [], redo: [] };
  post(port, { type: "HISTORY", undo: state.undo, redo: state.redo });
}

// ---- helpers ----

// Per-load guard so saved augmentations are replayed exactly once per page load.
const reapplyDone = new Set<number>();

// Clear conversation history when a tab is closed or navigates away, and re-apply any
// saved augmentations once the page has finished loading (so changes survive refreshes).
chrome.tabs.onRemoved.addListener((tabId) => {
  tabHistory.delete(tabId);
  reapplyDone.delete(tabId);
});
chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.url) tabHistory.delete(tabId);
  if (changeInfo.status === "loading" || changeInfo.url) reapplyDone.delete(tabId);
  if (changeInfo.status === "complete" && !reapplyDone.has(tabId)) {
    reapplyDone.add(tabId);
    void reapplySaved(tabId, tab);
  }
});

/** Replay saved plans for a freshly-loaded tab. Re-tags the DOM before each plan so the
 *  [aug="N"] selectors resolve to the same elements (the serializer numbers deterministically),
 *  then applies the plan. SPA frameworks (e.g. React) often re-render after load and wipe our
 *  injected DOM, so we watch our injected-node count for a few seconds and re-apply if it drops
 *  — re-applying only on an actual wipe means static pages don't flicker. Best-effort: silent on
 *  any failure. */
async function reapplySaved(tabId: number, tab: chrome.tabs.Tab): Promise<void> {
  const url = tab.url;
  if (!url || isRestricted(url)) return;
  const entry = await getSavedEntry(url);
  if (!entry || entry.plans.length === 0) return;
  const stopKeepAlive = startKeepAlive();
  try {
    await ensureContentScript(tabId);

    // Idempotent (re)application: clear any prior injected nodes, then re-tag + re-apply each
    // plan. Mirrors the original extract→apply sequence for a faithful replay.
    const applyAll = (): Promise<void> => renderPlans(tabId, entry.plans);
    const injectedCount = async (): Promise<number> => {
      const res = (await sendToTab(tabId, { type: "HAS_AUGMENTS" })) as
        | { ok: boolean; count?: number }
        | undefined;
      return res?.count ?? 0;
    };

    await applyAll();
    let expected = await injectedCount();

    // Poll briefly: if the page re-renders and removes our nodes, re-apply.
    for (let i = 0; i < 12 && expected > 0; i++) {
      await delay(500);
      const now = await injectedCount();
      if (now < expected) {
        await applyAll();
        expected = await injectedCount();
      }
    }
  } catch {
    /* best-effort; ignore */
  } finally {
    stopKeepAlive();
  }
}

/** Promise-based delay used to space out reapply checks. */
function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Reset the page, then re-tag + apply each plan in order. Shared by the load-time replay and
 *  the undo/redo handlers so the page is always rebuilt faithfully from the current stack. */
async function renderPlans(tabId: number, plans: AugmentationPlan[]): Promise<void> {
  await sendToTab(tabId, { type: "RESET" });
  for (const plan of plans) {
    await sendToTab(tabId, { type: "EXTRACT_DOM", maxChars: 1_000_000 });
    await sendToTab(tabId, { type: "APPLY_PLAN", plan });
  }
}

async function getActiveTab(): Promise<chrome.tabs.Tab | undefined> {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab;
}

function isRestricted(url: string | undefined): boolean {
  if (!url) return true;
  return (
    /^(chrome|edge|brave|about|chrome-extension|devtools|view-source|file):/i.test(url) ||
    url.startsWith("https://chrome.google.com/webstore") ||
    url.startsWith("https://chromewebstore.google.com")
  );
}

async function ensureContentScript(tabId: number): Promise<void> {
  try {
    const res = await chrome.tabs.sendMessage(tabId, { type: "PING" });
    if (res && (res as { ok: boolean }).ok) return;
  } catch {
    /* not present yet — inject below */
  }
  await chrome.scripting.executeScript({ target: { tabId }, files: ["content-script.js"] });
}

async function sendToTab(tabId: number, message: unknown): Promise<unknown> {
  try {
    return await chrome.tabs.sendMessage(tabId, message);
  } catch {
    return undefined;
  }
}

function post(port: chrome.runtime.Port, message: SwToPanel): void {
  try {
    port.postMessage(message);
  } catch {
    /* panel closed / port disconnected */
  }
}

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** Keep the MV3 service worker alive during a long-running call. Chrome terminates idle
 *  workers after ~30s, and a non-streaming LLM/web-search fetch sends no bytes while it
 *  waits — so the worker can be killed mid-request, stranding the panel. Pinging a trivial
 *  extension API every 20s resets the idle timer. Returns a function that stops the pings. */
function startKeepAlive(): () => void {
  const timer = setInterval(() => {
    chrome.runtime.getPlatformInfo().catch(() => {});
  }, 20_000);
  return () => clearInterval(timer);
}
