// Settings persistence.
// - Non-sensitive settings live in chrome.storage.local (survive restarts).
// - The API key lives in chrome.storage.session, whose default access level is
//   TRUSTED_CONTEXTS — so the key is readable by the side panel and service worker
//   but NOT by content scripts running in web pages. The trade-off: the key must be
//   re-entered after a full browser restart. For production, broker keys via a backend.

export type Provider = "backboard" | "openai" | "anthropic";

export interface Settings {
  provider: Provider;
  /** Base URL. Backboard: https://app.backboard.io/api · OpenAI: https://api.openai.com/v1 (ignored for Anthropic). */
  baseUrl: string;
  model: string;
  /** Backboard only: the underlying provider it routes to (e.g. "openai", "anthropic", "openrouter"). */
  llmProvider?: string;
  /** Max characters for the DOM outline sent to the LLM. Default 14000. */
  maxOutlineChars?: number;
}

export const DEFAULT_SETTINGS: Settings = {
  provider: "backboard",
  baseUrl: "https://app.backboard.io/api",
  model: "claude-opus-4-8",
  llmProvider: "anthropic",
  maxOutlineChars: 14000,
};

// Build-time NON-SECRET defaults injected from the repo-root .env (see build.mjs).
// The API key is never injected — it lives only in .env and is entered via the UI.
declare const __AUGMENT_ENV__: Record<string, string> | undefined;

function envValues(): Record<string, string> {
  try {
    return __AUGMENT_ENV__ ?? {};
  } catch {
    return {};
  }
}

function envSettings(): Partial<Settings> {
  const e = envValues();
  const s: Partial<Settings> = {};
  if (e.AUGMENT_PROVIDER) s.provider = e.AUGMENT_PROVIDER as Provider;
  if (e.AUGMENT_BASE_URL) s.baseUrl = e.AUGMENT_BASE_URL;
  if (e.AUGMENT_MODEL) s.model = e.AUGMENT_MODEL;
  if (e.AUGMENT_LLM_PROVIDER) s.llmProvider = e.AUGMENT_LLM_PROVIDER;
  return s;
}

export async function loadSettings(): Promise<Settings> {
  const stored = await chrome.storage.local.get("settings");
  return { ...DEFAULT_SETTINGS, ...envSettings(), ...(stored.settings as Partial<Settings> | undefined) };
}

export async function saveSettings(settings: Settings): Promise<void> {
  await chrome.storage.local.set({ settings });
}

export async function loadApiKey(): Promise<string> {
  const stored = await chrome.storage.session.get("apiKey");
  return typeof stored.apiKey === "string" ? stored.apiKey : "";
}

export async function saveApiKey(apiKey: string): Promise<void> {
  await chrome.storage.session.set({ apiKey });
}
