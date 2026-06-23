import type { Settings } from "../settings";
import { callBackboard } from "./backboard";
import { callOpenAICompatible } from "./openai";
import { callAnthropic } from "./anthropic";

// The single seam through which all model calls pass (the "AgentGateway" from the
// architecture doc). Swapping providers — or routing through a backend later — only
// touches this file.

export interface ChatMessage {
  role: "user" | "assistant";
  content: string;
}

export interface CompletionRequest {
  system: string;
  user: string;
  /** Prior conversation turns (oldest first). */
  history?: ChatMessage[];
}

export async function generateCompletion(
  settings: Settings,
  apiKey: string,
  req: CompletionRequest
): Promise<string> {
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
