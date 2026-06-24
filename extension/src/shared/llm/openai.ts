import type { Settings } from "../settings";
import { safeResponseText, type CompletionRequest } from "./gateway";

// OpenAI-compatible Chat Completions. Works with OpenAI and any compatible endpoint
// (Azure OpenAI via a compatible gateway, OpenRouter, local servers) by changing baseUrl.
// Called from the service worker, whose host_permissions let it bypass page CORS.

export async function callOpenAICompatible(
  settings: Settings,
  apiKey: string,
  { system, user, history }: CompletionRequest
): Promise<string> {
  const url = settings.baseUrl.replace(/\/+$/, "") + "/chat/completions";

  const messages: Array<{ role: string; content: string }> = [
    { role: "system", content: system },
    ...(history ?? []).map((m) => ({ role: m.role, content: m.content })),
    { role: "user", content: user },
  ];

  const res = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model: settings.model,
      temperature: 0.2,
      // Ask for a JSON object. Our prompts always mention JSON, which this mode requires.
      response_format: { type: "json_object" },
      messages,
    }),
  });

  if (!res.ok) {
    throw new Error(`OpenAI API ${res.status}: ${await safeResponseText(res)}`);
  }

  const data = (await res.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  const content = data.choices?.[0]?.message?.content;
  if (!content) throw new Error("OpenAI response contained no content.");
  return content;
}
