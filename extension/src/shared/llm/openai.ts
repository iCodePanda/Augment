import type { Settings } from "../settings";
import { safeResponseText, fetchWithTimeout, type CompletionRequest, type CompletionResult } from "./gateway";

// OpenAI-compatible Chat Completions. Works with OpenAI and any compatible endpoint
// (Azure OpenAI via a compatible gateway, OpenRouter, local servers) by changing baseUrl.
// Called from the service worker, whose host_permissions let it bypass page CORS.

export async function callOpenAICompatible(
  settings: Settings,
  apiKey: string,
  { system, user, history, searchEnabled }: CompletionRequest
): Promise<CompletionResult> {
  const url = settings.baseUrl.replace(/\/+$/, "") + "/chat/completions";

  const messages: Array<{ role: string; content: string }> = [
    { role: "system", content: system },
    ...(history ?? []).map((m) => ({ role: m.role, content: m.content })),
    { role: "user", content: user },
  ];

  const body: Record<string, unknown> = {
    model: settings.model,
    temperature: 0.2,
    response_format: { type: "json_object" },
    messages,
  };

  // Azure OpenAI uses api-key header; standard OpenAI uses Bearer token.
  const isAzure = settings.baseUrl.includes(".openai.azure.com");

  // Azure-hosted Claude models don't support response_format or web_search tools.
  const isAzureClaude = isAzure && settings.model.startsWith("claude");
  if (isAzureClaude) {
    delete body.response_format;
  }

  if (searchEnabled && !isAzureClaude) {
    body.tools = [{ type: "web_search_preview" }];
  }
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (isAzure) {
    headers["api-key"] = apiKey;
  } else {
    headers["Authorization"] = `Bearer ${apiKey}`;
  }

  // Azure OpenAI requires api-version query param.
  const fetchUrl = isAzure && !url.includes("api-version")
    ? `${url}?api-version=2025-04-01-preview`
    : url;

  const res = await fetchWithTimeout(fetchUrl, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    throw new Error(`OpenAI API ${res.status}: ${await safeResponseText(res)}`);
  }

  const data = (await res.json()) as {
    choices?: Array<{ message?: { content?: string; annotations?: unknown[] } }>;
  };
  const message = data.choices?.[0]?.message;
  const content = message?.content;
  if (!content) throw new Error("OpenAI response contained no content.");
  // web_search_preview surfaces url citations as message annotations.
  const usedWebSearch = Array.isArray(message?.annotations) && message.annotations.length > 0;
  return { content, usedWebSearch };
}
