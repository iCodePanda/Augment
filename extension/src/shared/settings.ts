// Settings persistence.
// - Non-sensitive settings live in chrome.storage.local (survive restarts).
// - The API key is read from the repo-root .env (AUGMENT_API_KEY) and baked into the bundle
//   at build time (see build.mjs), so it is not entered in the UI. This is a local-dev
//   convenience: the key ends up in the bundled JS. For production, broker keys via a backend.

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
  maxOutlineChars: 60000,
};

/** A selectable model. `llmProvider` is the underlying family Backboard routes to; it is
 *  derived automatically from the chosen model so users never set it by hand. */
export interface ModelOption {
  id: string;
  label: string;
  llmProvider: string;
}

/** Curated models shown in the Settings dropdown (ids must be valid provider model names). */
export const MODELS: ModelOption[] = [
  { id: "claude-opus-4-8", label: "Claude Opus 4.8 (most capable)", llmProvider: "anthropic" },
  { id: "claude-sonnet-4-6", label: "Claude Sonnet 4.6", llmProvider: "anthropic" },
  { id: "claude-sonnet-4-5-20250929", label: "Claude Sonnet 4.5", llmProvider: "anthropic" },
  { id: "claude-3-5-sonnet-latest", label: "Claude 3.5 Sonnet", llmProvider: "anthropic" },
  { id: "claude-haiku-4-5-20251001", label: "Claude Haiku 4.5 (fast)", llmProvider: "anthropic" },
  { id: "claude-3-5-haiku-latest", label: "Claude 3.5 Haiku (fast)", llmProvider: "anthropic" },
  { id: "gpt-4o", label: "GPT-4o", llmProvider: "openai" },
  { id: "gpt-4o-mini", label: "GPT-4o mini (fast)", llmProvider: "openai" },
  { id: "o3", label: "o3 (reasoning)", llmProvider: "openai" },
  { id: "o4-mini", label: "o4-mini (fast reasoning)", llmProvider: "openai" },
];

/** The underlying provider Backboard should route a model to (auto-derived from the model). */
export function providerForModel(model: string): string {
  return MODELS.find((m) => m.id === model)?.llmProvider ?? DEFAULT_SETTINGS.llmProvider ?? "openai";
}

/** A cheap, fast settings variant for lightweight tasks (e.g. generating prompt suggestions).
 *  Keeps the user's provider/base URL but forces the fastest available model. */
export function fastModelSettings(settings: Settings): Settings {
  // OpenAI-compatible endpoints can't route to Claude, so use OpenAI's fast model there.
  if (settings.provider === "openai") {
    return { ...settings, model: "gpt-4o-mini", llmProvider: "openai" };
  }
  // Backboard and Anthropic both support Claude Haiku 4.5 (fast).
  return { ...settings, model: "claude-haiku-4-5-20251001", llmProvider: "anthropic" };
}

// Build-time defaults injected from the repo-root .env (see build.mjs). This includes the
// API key, so the key is read from .env at build time rather than entered in the UI.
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
  console.log(envValues().AUGMENT_API_KEY)
  return envValues().AUGMENT_API_KEY ?? "";
}
