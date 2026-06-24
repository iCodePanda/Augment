// Side panel controller: settings form + the augment/reset actions.
// Talks to the service worker over a fresh Port per action (which also keeps the
// worker alive for the duration of the request).

import {
  DEFAULT_SETTINGS,
  loadApiKey,
  loadSettings,
  saveApiKey,
  saveSettings,
  type Provider,
  type Settings,
} from "../shared/settings";
import type { SwToPanel } from "../shared/types";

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
  llmProviderField: $("llmprovider-field"),
  llmProvider: $<HTMLInputElement>("llmProvider"),
  model: $<HTMLInputElement>("model"),
  maxOutlineChars: $<HTMLInputElement>("maxOutlineChars"),
  apiKey: $<HTMLInputElement>("apiKey"),
  saveSettings: $<HTMLButtonElement>("save-settings"),
  examples: $("examples"),
  prompt: $<HTMLTextAreaElement>("prompt"),
  run: $<HTMLButtonElement>("run"),
  toggle: $<HTMLInputElement>("toggle"),
  log: $("log"),
  debugContent: $("debug-content"),
};

let busy = false;

void init();

async function init(): Promise<void> {
  const [settings, apiKey] = await Promise.all([loadSettings(), loadApiKey()]);
  els.provider.value = settings.provider;
  els.baseUrl.value = settings.baseUrl;
  els.llmProvider.value = settings.llmProvider || "openai";
  els.model.value = settings.model;
  els.maxOutlineChars.value = String(settings.maxOutlineChars ?? 14000);
  els.apiKey.value = apiKey;
  syncProviderUi();

  if (!apiKey) {
    els.settings.classList.remove("hidden");
    addLog("Add your API key in Settings to get started.", "status");
  }

  els.settingsToggle.addEventListener("click", () => els.settings.classList.toggle("hidden"));
  els.provider.addEventListener("change", syncProviderUi);
  els.saveSettings.addEventListener("click", onSaveSettings);
  els.run.addEventListener("click", onRun);
  els.toggle.addEventListener("change", onToggle);
  els.prompt.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      onRun();
    }
  });
  els.examples.addEventListener("click", (e) => {
    const target = e.target as HTMLElement;
    const prompt = target.dataset.prompt;
    if (prompt) {
      els.prompt.value = prompt;
      els.prompt.focus();
    }
  });
}

function syncProviderUi(): void {
  const provider = els.provider.value as Provider;
  els.baseUrlField.style.display = provider === "anthropic" ? "none" : "flex";
  els.llmProviderField.style.display = provider === "backboard" ? "flex" : "none";
  if (provider === "backboard" && !els.baseUrl.value) {
    els.baseUrl.value = "https://app.backboard.io/api";
  }
  if (provider === "openai" && (!els.baseUrl.value || els.baseUrl.value.includes("backboard"))) {
    els.baseUrl.value = "https://api.openai.com/v1";
  }
  if (provider === "anthropic" && els.model.value === DEFAULT_SETTINGS.model) {
    els.model.value = "claude-3-5-sonnet-latest";
  }
}

async function onSaveSettings(): Promise<void> {
  const settings: Settings = {
    provider: els.provider.value as Provider,
    baseUrl: els.baseUrl.value.trim() || DEFAULT_SETTINGS.baseUrl,
    model: els.model.value.trim() || DEFAULT_SETTINGS.model,
    llmProvider: els.llmProvider.value.trim() || "openai",
    maxOutlineChars: parseInt(els.maxOutlineChars.value, 10) || 14000,
  };
  await Promise.all([
    saveSettings(settings),
    saveApiKey(els.apiKey.value.trim()),
  ]);
  addLog("Settings saved.", "ok");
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

function send(message: { type: "RUN_AUGMENT"; prompt: string } | { type: "RESET" }): void {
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
      els.debugContent.textContent =
        `DOM elements:  ${m.serializedElements} / ${m.totalElements} (${pct}%)\n` +
        `Outline size:  ${m.totalChars.toLocaleString()} / ${m.maxChars.toLocaleString()} chars\n` +
        `Truncated:     ${m.truncated ? "yes" : "no"}\n` +
        `${tokenLine}\n` +
        `History turns: ${m.historyTurns ?? 0}`;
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
  els.run.textContent = value ? "Working…" : "Augment page";
}

function clearLog(): void {
  els.log.replaceChildren();
}

function addLog(text: string, kind: "status" | "ok" | "error" | "refused"): void {
  const entry = document.createElement("div");
  entry.className = `log-entry ${kind}`;
  entry.textContent = text;
  els.log.appendChild(entry);
  els.log.scrollTop = els.log.scrollHeight;
}
