import type { Settings } from "../settings";
import { callBackboard } from "./backboard";
import { callOpenAICompatible } from "./openai";
import { callAnthropic } from "./anthropic";

// The single seam through which all model calls pass (the "AgentGateway" from the
// architecture doc). Swapping providers — or routing through a backend later — only
// touches this file.

// Known context window sizes (in tokens) for common models.
const MODEL_CONTEXT: Record<string, number> = {
  "gpt-4o": 128_000,
  "gpt-4o-mini": 128_000,
  "gpt-4-turbo": 128_000,
  "gpt-4": 8_192,
  "gpt-3.5-turbo": 16_385,
  "o1": 200_000,
  "o1-mini": 128_000,
  "o3": 200_000,
  "o3-mini": 200_000,
  "o4-mini": 200_000,
  "claude-3-5-sonnet-latest": 200_000,
  "claude-3-5-sonnet-20241022": 200_000,
  "claude-3-5-haiku-latest": 200_000,
  "claude-3-opus-latest": 200_000,
  "claude-haiku-4-5-20251001": 200_000,
  "claude-opus-4-20250514": 200_000,
  "claude-opus-4-1-20250805": 200_000,
  "claude-opus-4-5-20251101": 200_000,
  "claude-opus-4-6": 1_000_000,
  "claude-opus-4-7": 1_000_000,
  "claude-opus-4-8": 1_000_000,
  "claude-sonnet-4-20250514": 1_000_000,
  "claude-sonnet-4-5-20250929": 1_000_000,
  "claude-sonnet-4-6": 1_000_000,
};

/** Return the known context window size for a model, or undefined if unknown. */
export function getModelContextLimit(model: string): number | undefined {
  return MODEL_CONTEXT[model] ?? MODEL_CONTEXT[model.replace(/-\d{8}$/, "-latest")];
}

export interface ChatMessage {
  role: "user" | "assistant";
  content: string;
}

export interface CompletionRequest {
  system: string;
  user: string;
  /** Prior conversation turns (oldest first). */
  history?: ChatMessage[];
  /** Enable the provider's built-in web search tool. */
  searchEnabled?: boolean;
}

/** Result of a completion, including whether the model used web search. */
export interface CompletionResult {
  content: string;
  /** True if the model performed a web search while answering. */
  usedWebSearch: boolean;
}

export async function generateCompletion(
  settings: Settings,
  apiKey: string,
  req: CompletionRequest
): Promise<CompletionResult> {
  if (settings.provider === "backboard") {
    return callBackboard(settings, apiKey, req);
  }
  if (settings.provider === "anthropic") {
    return callAnthropic(settings, apiKey, req);
  }
  return callOpenAICompatible(settings, apiKey, req);
}

export async function safeResponseText(res: Response): Promise<string> {
  try {
    const text = await res.text();
    return text.slice(0, 500);
  } catch {
    return "";
  }
}

/** Hard ceiling for any single LLM HTTP call. Large prompts + web search can be slow,
 *  but we must never hang forever — abort and surface a clear, recoverable error. */
const LLM_TIMEOUT_MS = 90_000;

/** fetch() with an AbortController-based timeout. Throws a friendly error on timeout. */
export async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs = LLM_TIMEOUT_MS
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } catch (err) {
    if (controller.signal.aborted) {
      throw new Error(
        `Request timed out after ${Math.round(timeoutMs / 1000)}s. The page outline may be too large — lower "Max outline chars" in Settings and try again.`
      );
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}
