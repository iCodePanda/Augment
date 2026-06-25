// Side panel controller: settings form + the augment/reset actions.
// Talks to the service worker over a fresh Port per action (which also keeps the
// worker alive for the duration of the request).

import {
  DEFAULT_SETTINGS,
  MODELS,
  providerForModel,
  loadApiKey,
  loadSettings,
  saveSettings,
  type Provider,
  type Settings,
} from "../shared/settings";
import type { SwToPanel, Suggestion } from "../shared/types";

const $ = <T extends HTMLElement>(id: string): T => {
  const el = document.getElementById(id);
  if (!el) throw new Error(`missing element #${id}`);
  return el as T;
};

const els = {
  settingsToggle: $("settings-toggle"),
  settings: $("settings"),
  provider: $<HTMLSelectElement>("provider"),
  baseUrlField: $("baseurl-field"),
  baseUrl: $<HTMLInputElement>("baseUrl"),
  model: $<HTMLSelectElement>("model"),
  maxOutlineChars: $<HTMLInputElement>("maxOutlineChars"),
  saveSettings: $<HTMLButtonElement>("save-settings"),
  examples: $("examples"),
  tailoredBadge: $("tailored-badge"),
  prompt: $<HTMLTextAreaElement>("prompt"),
  run: $<HTMLButtonElement>("run"),
  toggle: $<HTMLInputElement>("toggle"),
  undo: $<HTMLButtonElement>("undo"),
  redo: $<HTMLButtonElement>("redo"),
  tabAugment: $<HTMLButtonElement>("tab-btn-augment"),
  tabHistory: $<HTMLButtonElement>("tab-btn-history"),
  panelAugment: $("panel-augment"),
  panelHistory: $("panel-history"),
  historyList: $("history-list"),
  historyCount: $("history-count"),
  clearHistory: $<HTMLButtonElement>("clear-history"),
  log: $("log"),
  toast: $("toast"),
  progress: $("progress"),
  debugContent: $("debug-content"),
  demoFab: $<HTMLButtonElement>("demo-fab"),
  demoList: $("demo-list"),
  demoItems: $("demo-items"),
};

let busy = false;

/** Hand-curated cheatsheet for live hackathon demos: each entry loads a site and pre-fills
 *  a prompt so the flow can be reproduced reliably on stage. Edit freely. */
const DEMOS: { title: string; website: string; prompt: string }[] = [
  {
    title: "Dark mode",
    website: "https://en.wikipedia.org/wiki/Web_browser",
    prompt: "Give the page a clean dark theme.",
  },
  {
    title: "Car rental MPG",
    website:
      "https://www.sixt.com/betafunnel/#/offerlist?zen_pu_location=f00a95eb-1345-4f95-a8b4-9a3b0e8ba201&zen_do_location=f00a95eb-1345-4f95-a8b4-9a3b0e8ba201&zen_pu_title=Miami%20Int%20Airport&zen_do_title=Miami%20Int%20Airport&zen_pu_time=2026-07-11T12%3A00&zen_do_time=2026-07-12T12%3A00&zen_pu_branch_id=BRANCH%3A4&zen_do_branch_id=BRANCH%3A4&zen_offer_matrix_id=cd8c3f6a-5806-45ee-8919-5c1a5dd26784&zen_vehicle_type=car&zen_pickup_country_code=US&zen_resident_country_required=false&zen_point_of_sale=US&zen_filters=%7B%22group_type%22%3A%5B%5D%2C%22special_rentals%22%3A%5B%5D%2C%22features%22%3A%5B%5D%2C%22passengers_count%22%3A%5B%5D%2C%22bags_count%22%3A%5B%5D%2C%22minimum_driver_age%22%3A%5B%5D%7D&zen_order_is_ascending=false&zen_order_by=",
    prompt: "Show me the fuel economy for all the cars on this page. Add the info to each car card on the page",
  },
  {
    title: "Compare cars",
    website:
      "https://www.sixt.com/betafunnel/#/offerlist?zen_pu_location=f00a95eb-1345-4f95-a8b4-9a3b0e8ba201&zen_do_location=f00a95eb-1345-4f95-a8b4-9a3b0e8ba201&zen_pu_title=Miami%20Int%20Airport&zen_do_title=Miami%20Int%20Airport&zen_pu_time=2026-07-11T12%3A00&zen_do_time=2026-07-12T12%3A00&zen_pu_branch_id=BRANCH%3A4&zen_do_branch_id=BRANCH%3A4&zen_offer_matrix_id=cd8c3f6a-5806-45ee-8919-5c1a5dd26784&zen_vehicle_type=car&zen_pickup_country_code=US&zen_resident_country_required=false&zen_point_of_sale=US&zen_filters=%7B%22group_type%22%3A%5B%5D%2C%22special_rentals%22%3A%5B%5D%2C%22features%22%3A%5B%5D%2C%22passengers_count%22%3A%5B%5D%2C%22bags_count%22%3A%5B%5D%2C%22minimum_driver_age%22%3A%5B%5D%7D&zen_order_is_ascending=false&zen_order_by=",
    prompt: "Let me compare these cars — add a button to each car so I can build a side-by-side compare list.",
  },
  {
    title: "Remove ads",
    website: "https://jujutsu-kaisen.fandom.com/wiki/Satoru_Gojo",
    prompt: "Remove the advertisements from this page",
  },
];

void init();

async function init(): Promise<void> {
  const [settings, apiKey] = await Promise.all([loadSettings(), loadApiKey()]);
  els.provider.value = settings.provider;
  els.baseUrl.value = settings.baseUrl;
  populateModels();
  els.model.value = settings.model;
  els.maxOutlineChars.value = String(settings.maxOutlineChars ?? 60000);
  syncProviderUi();

  if (!apiKey) {
    els.settings.classList.remove("hidden");
    addLog("Set AUGMENT_API_KEY in your .env file to get started.", "status");
  }

  els.settingsToggle.addEventListener("click", () => els.settings.classList.toggle("hidden"));
  els.provider.addEventListener("change", syncProviderUi);
  els.saveSettings.addEventListener("click", onSaveSettings);
  els.run.addEventListener("click", onRun);
  els.toggle.addEventListener("change", onToggle);
  els.undo.addEventListener("click", onUndo);
  els.redo.addEventListener("click", onRedo);
  els.tabAugment.addEventListener("click", () => switchTab("augment"));
  els.tabHistory.addEventListener("click", () => switchTab("history"));
  els.clearHistory.addEventListener("click", onClearHistory);
  els.prompt.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      onRun();
    }
  });
  els.prompt.addEventListener("input", autoGrowPrompt);
  els.examples.addEventListener("click", (e) => {
    const target = e.target as HTMLElement;
    const prompt = target.dataset.prompt;
    if (prompt) {
      els.prompt.value = prompt;
      els.prompt.focus();
      autoGrowPrompt();
    }
  });
  renderDemos();
  els.demoFab.addEventListener("click", toggleDemoList);
  document.addEventListener("click", (e) => {
    if (!els.demoList.classList.contains("hidden")) {
      const target = e.target as Node;
      if (!els.demoList.contains(target) && !els.demoFab.contains(target)) closeDemoList();
    }
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") closeDemoList();
  });
  // Refresh suggestions when the user switches tabs or a page finishes loading.
  chrome.tabs.onActivated.addListener(scheduleSuggestions);
  chrome.tabs.onActivated.addListener(requestHistory);
  chrome.tabs.onUpdated.addListener((_id, info, tab) => {
    if (info.status === "complete" && tab.active) {
      scheduleSuggestions();
      requestHistory();
    }
  });
  requestSuggestions();
  requestHistory();
}

/** Grow the prompt textarea to fit its content, up to a max height (then it scrolls). */
function autoGrowPrompt(): void {
  els.prompt.style.height = "auto";
  els.prompt.style.height = `${Math.min(els.prompt.scrollHeight, 160)}px`;
}

let toastTimer: ReturnType<typeof setTimeout> | undefined;

/** Show a brief confirmation toast at the bottom of the panel. */
function showToast(message: string): void {
  els.toast.textContent = message;
  els.toast.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => els.toast.classList.remove("show"), 2200);
}

// ---- Demo cheatsheet ----

/** Render the curated demo entries into the popover list. */
function renderDemos(): void {
  els.demoItems.replaceChildren();
  DEMOS.forEach((demo) => {
    const item = document.createElement("div");
    item.className = "demo-item";

    const main = document.createElement("button");
    main.type = "button";
    main.className = "demo-item-main";
    main.title = "Apply this prompt to the current page";

    const title = document.createElement("span");
    title.className = "demo-item-title";
    title.textContent = demo.title;

    const prompt = document.createElement("span");
    prompt.className = "demo-item-prompt";
    prompt.textContent = demo.prompt;

    main.append(title, prompt);
    main.addEventListener("click", () => applyDemo(demo));

    const copy = document.createElement("button");
    copy.type = "button";
    copy.className = "demo-item-copy";
    copy.textContent = "Copy URL";
    copy.title = demo.website;
    copy.addEventListener("click", () => void copyDemoUrl(demo));

    item.append(main, copy);
    els.demoItems.appendChild(item);
  });
}

function toggleDemoList(): void {
  if (els.demoList.classList.contains("hidden")) openDemoList();
  else closeDemoList();
}

function openDemoList(): void {
  els.demoList.classList.remove("hidden");
  els.demoFab.setAttribute("aria-expanded", "true");
}

function closeDemoList(): void {
  els.demoList.classList.add("hidden");
  els.demoFab.setAttribute("aria-expanded", "false");
}

/** Fill the prompt with the demo's prompt and run it on the CURRENT page (no navigation). */
function applyDemo(demo: { title: string; website: string; prompt: string }): void {
  els.prompt.value = demo.prompt;
  autoGrowPrompt();
  closeDemoList();
  onRun();
}

/** Copy the demo's page URL to the clipboard so the user can open it themselves. */
async function copyDemoUrl(demo: { title: string; website: string; prompt: string }): Promise<void> {
  try {
    await navigator.clipboard.writeText(demo.website);
    showToast("URL copied to clipboard");
  } catch {
    showToast("Couldn't copy URL");
  }
}

// ---- Page-aware suggestions ----

const DEFAULT_SUGGESTIONS: Suggestion[] = [
  { label: "Hide images", prompt: "Hide all images on this page." },
  { label: "Bigger text", prompt: "Make the body text larger and easier to read." },
  { label: "Dark theme", prompt: "Give the page a clean dark theme." },
  { label: "Summarize", prompt: "Summarize this page." },
];

let suggestPort: chrome.runtime.Port | null = null;
let suggestSeq = 0;
let suggestDebounce: ReturnType<typeof setTimeout> | undefined;

function scheduleSuggestions(): void {
  clearTimeout(suggestDebounce);
  suggestDebounce = setTimeout(requestSuggestions, 400);
}

function requestSuggestions(): void {
  const seq = ++suggestSeq;
  // Show the built-in defaults with a loading animation until the page-aware
  // suggestions are generated, then replace them.
  els.tailoredBadge.classList.add("hidden");
  renderSuggestions(DEFAULT_SUGGESTIONS);
  appendSuggestLoading();
  suggestPort?.disconnect();
  const port = chrome.runtime.connect({ name: "augment" });
  suggestPort = port;
  port.onMessage.addListener((msg: SwToPanel) => {
    if (msg.type !== "SUGGESTIONS") return;
    if (seq === suggestSeq) {
      const tailored = msg.suggestions.length > 0;
      swapSuggestions(tailored ? msg.suggestions : DEFAULT_SUGGESTIONS, tailored);
    }
    port.disconnect();
  });
  port.onDisconnect.addListener(() => {
    if (suggestPort === port) suggestPort = null;
  });
  port.postMessage({ type: "SUGGEST" });
}

/** Cross-fade the current chips/loader out, then animate the new suggestions in. */
function swapSuggestions(suggestions: Suggestion[], tailored: boolean): void {
  els.examples.classList.add("fading");
  setTimeout(() => {
    renderSuggestions(suggestions, true);
    els.examples.classList.remove("fading");
    els.tailoredBadge.classList.toggle("hidden", !tailored);
  }, 220);
}

function renderSuggestions(suggestions: Suggestion[], animate = false): void {
  els.examples.replaceChildren();
  suggestions.forEach((s, i) => {
    const chip = document.createElement("button");
    chip.className = animate ? "chip chip-enter" : "chip";
    if (animate) chip.style.animationDelay = `${i * 130}ms`;
    chip.dataset.prompt = s.prompt;
    chip.title = s.prompt;
    chip.textContent = s.label;
    els.examples.appendChild(chip);
  });
}

function appendSuggestLoading(): void {
  const loading = document.createElement("div");
  loading.className = "suggest-loading";
  loading.innerHTML =
    '<span class="thinking-dots"><span></span><span></span><span></span></span>';
  els.examples.appendChild(loading);
}

function syncProviderUi(): void {
  const provider = els.provider.value as Provider;
  els.baseUrlField.style.display = provider === "anthropic" ? "none" : "flex";
  populateModels();
  if (provider === "backboard" && !els.baseUrl.value) {
    els.baseUrl.value = "https://app.backboard.io/api";
  }
  if (provider === "openai" && (!els.baseUrl.value || els.baseUrl.value.includes("backboard"))) {
    els.baseUrl.value = "https://api.openai.com/v1";
  }
}

/** Fill the model dropdown with the models valid for the selected provider, preserving the
 *  current selection when possible. The underlying provider is derived from the model on save. */
function populateModels(): void {
  const provider = els.provider.value as Provider;
  const current = els.model.value;
  const options = MODELS.filter((m) => provider === "backboard" || m.llmProvider === provider);
  els.model.innerHTML = "";
  for (const m of options) {
    const opt = document.createElement("option");
    opt.value = m.id;
    opt.textContent = m.label;
    els.model.appendChild(opt);
  }
  if (options.some((m) => m.id === current)) els.model.value = current;
}

async function onSaveSettings(): Promise<void> {
  const settings: Settings = {
    provider: els.provider.value as Provider,
    baseUrl: els.baseUrl.value.trim() || DEFAULT_SETTINGS.baseUrl,
    model: els.model.value.trim() || DEFAULT_SETTINGS.model,
    llmProvider: providerForModel(els.model.value),
    maxOutlineChars: parseInt(els.maxOutlineChars.value, 10) || 60000,
  };
  await saveSettings(settings);
  showToast("Settings saved");
  els.settings.classList.add("hidden");
}

function onRun(): void {
  if (busy) return;
  const prompt = els.prompt.value.trim();
  if (!prompt) {
    addLog("Type what you want to change first.", "status");
    return;
  }
  setBusy(true);
  addLog(`You: ${prompt}`, "status");
  showThinking();
  send({ type: "RUN_AUGMENT", prompt });
}

function onToggle(): void {
  const enabled = els.toggle.checked;
  const toggleText = els.toggle.parentElement?.querySelector(".toggle-text");
  if (toggleText) toggleText.textContent = enabled ? "On" : "Off";
  // Send toggle directly — no port needed, fire-and-forget via a short-lived port.
  const port = chrome.runtime.connect({ name: "augment" });
  port.postMessage({ type: "TOGGLE", enabled });
  port.disconnect();
}

function onUndo(): void {
  if (busy || els.undo.disabled) return;
  setBusy(true);
  send({ type: "UNDO" });
}

function onRedo(): void {
  if (busy || els.redo.disabled) return;
  setBusy(true);
  send({ type: "REDO" });
}

function onClearHistory(): void {
  if (busy || els.clearHistory.disabled) return;
  if (!window.confirm("Clear all changes and saved history for this page? This can't be undone.")) return;
  setBusy(true);
  send({ type: "RESET" });
}

/** Ask the service worker for the current undo/redo change summaries (on load or tab switch). */
function requestHistory(): void {
  const port = chrome.runtime.connect({ name: "augment" });
  port.onMessage.addListener((msg: SwToPanel) => {
    if (msg.type === "HISTORY") updateHistory(msg.undo, msg.redo);
    port.disconnect();
  });
  port.postMessage({ type: "HISTORY" });
}

/** Show the Augment or History panel. */
function switchTab(name: "augment" | "history"): void {
  const isHistory = name === "history";
  els.panelAugment.classList.toggle("hidden", isHistory);
  els.panelHistory.classList.toggle("hidden", !isHistory);
  els.tabAugment.classList.toggle("is-active", !isHistory);
  els.tabHistory.classList.toggle("is-active", isHistory);
  els.tabAugment.setAttribute("aria-selected", String(!isHistory));
  els.tabHistory.setAttribute("aria-selected", String(isHistory));
  // The demo cheatsheet belongs to the Augment flow only.
  els.demoFab.classList.toggle("hidden", isHistory);
  if (isHistory) {
    closeDemoList();
    requestHistory();
  }
}

let lastHistory: { undo: string[]; redo: string[] } = { undo: [], redo: [] };

/** Update undo/redo buttons, the tab count, and the history list from the latest summaries. */
function updateHistory(undo: string[], redo: string[]): void {
  lastHistory = { undo, redo };
  els.undo.disabled = busy || undo.length === 0;
  els.redo.disabled = busy || redo.length === 0;
  els.clearHistory.disabled = busy || (undo.length === 0 && redo.length === 0);
  els.undo.title = undo.length ? `Undo: ${undo[undo.length - 1]}` : "Nothing to undo";
  els.redo.title = redo.length ? `Redo: ${redo[redo.length - 1]}` : "Nothing to redo";
  els.historyCount.textContent = undo.length ? String(undo.length) : "";
  els.historyCount.classList.toggle("show", undo.length > 0);
  renderHistory(undo, redo);
}

/** Render the stack of changes: applied (newest first), then any undone changes below. */
function renderHistory(undo: string[], redo: string[]): void {
  els.historyList.replaceChildren();
  if (undo.length === 0 && redo.length === 0) {
    const empty = document.createElement("div");
    empty.className = "history-empty";
    empty.textContent = "No changes yet. Augmentations you apply will be listed here.";
    els.historyList.appendChild(empty);
    return;
  }
  for (let i = undo.length - 1; i >= 0; i--) {
    els.historyList.appendChild(historyItem(undo[i], i + 1, "applied", i === undo.length - 1));
  }
  if (redo.length > 0) {
    const label = document.createElement("div");
    label.className = "history-section-label";
    label.textContent = "Undone — redo to restore";
    els.historyList.appendChild(label);
    for (let i = redo.length - 1; i >= 0; i--) {
      els.historyList.appendChild(historyItem(redo[i], null, "undone", false));
    }
  }
}

function historyItem(summary: string, index: number | null, kind: "applied" | "undone", isTop: boolean): HTMLElement {
  const item = document.createElement("div");
  item.className = `history-item ${kind}${isTop ? " is-top" : ""}`;

  const dot = document.createElement("span");
  dot.className = "history-dot";

  const text = document.createElement("span");
  text.className = "history-summary";
  text.textContent = summary;

  item.append(dot, text);
  if (index != null) {
    const idx = document.createElement("span");
    idx.className = "history-index";
    idx.textContent = `#${index}`;
    item.append(idx);
  }
  return item;
}

function send(
  message: { type: "RUN_AUGMENT"; prompt: string } | { type: "RESET" } | { type: "UNDO" } | { type: "REDO" }
): void {
  const port = chrome.runtime.connect({ name: "augment" });
  port.onMessage.addListener((msg: SwToPanel) => handleSwMessage(msg, port));
  port.onDisconnect.addListener(() => setBusy(false));
  port.postMessage(message);
}

function handleSwMessage(msg: SwToPanel, port: chrome.runtime.Port): void {
  switch (msg.type) {
    case "STATUS":
      addLog(msg.message, "status");
      break;
    case "META": {
      const m = msg.meta;
      const pct = m.totalElements > 0 ? Math.round((m.serializedElements / m.totalElements) * 100) : 0;
      const tokensUsed = m.estimatedTokens ?? 0;
      const ctxLimit = m.contextLimit;
      const tokenLine = ctxLimit
        ? `Est. tokens:   ~${tokensUsed.toLocaleString()} / ${ctxLimit.toLocaleString()} (${Math.round((tokensUsed / ctxLimit) * 100)}%)`
        : `Est. tokens:   ~${tokensUsed.toLocaleString()} (context limit unknown)`;
      const responseLine =
        m.responseMs != null ? `\nResponse time: ${(m.responseMs / 1000).toFixed(1)}s` : "";
      els.debugContent.textContent =
        `DOM elements:  ${m.serializedElements} / ${m.totalElements} (${pct}%)\n` +
        `Outline size:  ${m.totalChars.toLocaleString()} / ${m.maxChars.toLocaleString()} chars\n` +
        `Truncated:     ${m.truncated ? "yes" : "no"}\n` +
        `${tokenLine}\n` +
        `History turns: ${m.historyTurns ?? 0}` +
        responseLine;
      break;
    }
    case "DONE": {
      const detail = msg.appliedCount > 0 ? ` (${msg.appliedCount} change${msg.appliedCount === 1 ? "" : "s"})` : "";
      addLog(`✓ ${msg.summary}${detail}`, "ok");
      if (msg.errors && msg.errors.length) {
        addLog(`Some operations were skipped:\n• ${msg.errors.join("\n• ")}`, "status");
      }
      finish(port);
      break;
    }
    case "ANSWER":
      addLog(`${msg.summary}`, "status");
      addLog(msg.answer, "ok");
      finish(port);
      break;
    case "HISTORY":
      updateHistory(msg.undo, msg.redo);
      break;
    case "REFUSED":
      addLog(`✗ ${msg.reason}`, "refused");
      finish(port);
      break;
    case "ERROR":
      addLog(`⚠ ${msg.message}`, "error");
      finish(port);
      break;
  }
}

function finish(port: chrome.runtime.Port): void {
  setBusy(false);
  port.disconnect();
}

function setBusy(value: boolean): void {
  busy = value;
  els.run.disabled = value;
  els.run.innerHTML = value ? '<span class="btn-spinner"></span>Working…' : "Augment page";
  els.progress.classList.toggle("hidden", !value);
  els.undo.disabled = value || lastHistory.undo.length === 0;
  els.redo.disabled = value || lastHistory.redo.length === 0;
  els.clearHistory.disabled = value || (lastHistory.undo.length === 0 && lastHistory.redo.length === 0);
  if (!value) hideThinking();
}

let thinkingEl: HTMLElement | null = null;

function showThinking(): void {
  if (thinkingEl) return;
  thinkingEl = document.createElement("div");
  thinkingEl.className = "log-entry status thinking";
  thinkingEl.innerHTML =
    '<span class="thinking-text">Augment is thinking</span>' +
    '<span class="thinking-dots"><span></span><span></span><span></span></span>';
  els.log.appendChild(thinkingEl);
  els.log.scrollTop = els.log.scrollHeight;
}

function hideThinking(): void {
  thinkingEl?.remove();
  thinkingEl = null;
}

function clearLog(): void {
  els.log.replaceChildren();
}

function addLog(text: string, kind: "status" | "ok" | "error" | "refused"): void {
  const entry = document.createElement("div");
  entry.className = `log-entry ${kind}`;
  entry.textContent = text;
  els.log.appendChild(entry);
  // Keep the thinking indicator pinned to the bottom while it is visible.
  if (thinkingEl) els.log.appendChild(thinkingEl);
  els.log.scrollTop = els.log.scrollHeight;
}
