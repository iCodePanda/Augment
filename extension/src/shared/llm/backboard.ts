import type { Settings } from "../settings";
import { safeResponseText, fetchWithTimeout, type CompletionRequest, type CompletionResult } from "./gateway";

// Backboard.io (https://docs.backboard.io). Unlike OpenAI/Anthropic this is a
// stateful "assistants + threads" API:
//   POST {baseUrl}/threads/messages
//   header: X-API-Key: <key>
//   body:   { content, llm_provider, model_name, stream:false, web_search, json_output }
//   resp:   { content, thread_id, assistant_id }
//
// Notes:
// - There's no separate system field on the simple message endpoint, so we
//   prepend our instructions to the message content.
// - We deliberately omit thread_id so every augment request gets a fresh thread
//   (no memory carryover between unrelated page edits).
// - web_search: "Auto" lets the model decide when to search the web for data.
//   json_output is disabled when web_search is active (Backboard limitation).
// - Called from the service worker; host_permissions let it bypass page CORS.

export async function callBackboard(
  settings: Settings,
  apiKey: string,
  { system, user, history, searchEnabled }: CompletionRequest
): Promise<CompletionResult> {
  const url = settings.baseUrl.replace(/\/+$/, "") + "/threads/messages";
  const historyBlock = (history ?? [])
    .map((m) => `[${m.role.toUpperCase()}]\n${m.content}`)
    .join("\n\n");
  const content = historyBlock
    ? `${system}\n\n---\n\nPrevious conversation:\n${historyBlock}\n\n---\n\n${user}`
    : `${system}\n\n---\n\n${user}`;

  const body: Record<string, unknown> = {
    content,
    llm_provider: settings.llmProvider || "openai",
    model_name: settings.model,
    stream: false,
  };

  if (searchEnabled) {
    body.web_search = "Auto";
    // json_output is ignored when web_search is active per Backboard docs
  } else {
    body.json_output = true;
  }

  const res = await fetchWithTimeout(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-API-Key": apiKey,
    },
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    throw new Error(`Backboard API ${res.status}: ${await safeResponseText(res)}`);
  }

  const data = (await res.json()) as Record<string, unknown>;
  const replyText = typeof data.content === "string" ? data.content : "";
  if (!replyText) throw new Error("Backboard response contained no content.");

  // Best-effort detection of whether the model used web search. Backboard may surface
  // this via citation/source fields; we check several possible shapes.
  const usedWebSearch = detectWebSearch(data);
  // Debug: log response metadata (minus the big content blob) to inspect search signals.
  const { content: _omit, ...meta } = data;
  console.log("[Augment] Backboard response meta:", meta, "→ usedWebSearch:", usedWebSearch);
  return { content: replyText, usedWebSearch };
}

function detectWebSearch(data: Record<string, unknown>): boolean {
  // Backboard's documented response surfaces tool activity via `tool_calls`; web search,
  // when it runs, shows up there. We also defensively check a few citation-style fields
  // in case the payload includes them.
  const toolCalls = data.tool_calls;
  if (Array.isArray(toolCalls)) {
    const hit = toolCalls.some((t) => JSON.stringify(t ?? "").toLowerCase().includes("search"));
    if (hit) return true;
  }
  for (const key of ["web_search", "sources", "citations", "search_results", "annotations", "retrieved_urls"]) {
    const v = data[key];
    if (Array.isArray(v) && v.length > 0) return true;
    if (v && typeof v === "object" && Object.keys(v).length > 0) return true;
    if (typeof v === "boolean" && v) return true;
  }
  return false;
}
