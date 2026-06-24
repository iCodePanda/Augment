import type { Settings } from "../settings";
import { safeResponseText, fetchWithTimeout, type CompletionRequest, type CompletionResult } from "./gateway";

// Anthropic Messages API. We call it from the service worker via raw fetch.
// The "anthropic-dangerous-direct-browser-access" header opts into direct
// (non-server) usage; the request still originates from the trusted extension
// context, and host_permissions bypass page CORS.

const ANTHROPIC_URL = "https://api.anthropic.com/v1/messages";

export async function callAnthropic(
  settings: Settings,
  apiKey: string,
  { system, user, history, searchEnabled }: CompletionRequest
): Promise<CompletionResult> {
  const messages = [
    ...(history ?? []).map((m) => ({ role: m.role, content: m.content })),
    { role: "user" as const, content: user },
  ];

  const body: Record<string, unknown> = {
    model: settings.model,
    max_tokens: 4096,
    temperature: 0.2,
    system,
    messages,
  };

  if (searchEnabled) {
    body.tools = [{ type: "web_search", name: "web_search" }];
  }

  const res = await fetchWithTimeout(ANTHROPIC_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": apiKey,
      "anthropic-version": "2023-06-01",
      "anthropic-dangerous-direct-browser-access": "true",
    },
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    throw new Error(`Anthropic API ${res.status}: ${await safeResponseText(res)}`);
  }

  const data = (await res.json()) as {
    content?: Array<{ type: string; text?: string }>;
  };
  // Extract text blocks (skip tool_use/web_search result blocks)
  const text = data.content
    ?.filter((b) => b.type === "text")
    .map((b) => b.text ?? "")
    .join("");
  if (!text) throw new Error("Anthropic response contained no text content.");
  // web_search produces server_tool_use / web_search_tool_result blocks.
  const usedWebSearch = !!data.content?.some((b) => b.type.includes("web_search") || b.type === "server_tool_use");
  return { content: text, usedWebSearch };
}
