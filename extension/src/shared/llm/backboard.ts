import type { Settings } from "../settings";
import { safeResponseText, type CompletionRequest } from "./gateway";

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
): Promise<string> {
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

  const res = await fetch(url, {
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

  const data = (await res.json()) as { content?: string };
  if (!data.content) throw new Error("Backboard response contained no content.");
  return data.content;
}
