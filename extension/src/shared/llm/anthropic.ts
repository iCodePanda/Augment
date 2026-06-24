import type { Settings } from "../settings";
import { safeResponseText, type CompletionRequest } from "./gateway";

// Anthropic Messages API. We call it from the service worker via raw fetch.
// The "anthropic-dangerous-direct-browser-access" header opts into direct
// (non-server) usage; the request still originates from the trusted extension
// context, and host_permissions bypass page CORS.

const ANTHROPIC_URL = "https://api.anthropic.com/v1/messages";

export async function callAnthropic(
  settings: Settings,
  apiKey: string,
  { system, user, history }: CompletionRequest
): Promise<string> {
  const messages = [
    ...(history ?? []).map((m) => ({ role: m.role, content: m.content })),
    { role: "user" as const, content: user },
  ];
  const res = await fetch(ANTHROPIC_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": apiKey,
      "anthropic-version": "2023-06-01",
      "anthropic-dangerous-direct-browser-access": "true",
    },
    body: JSON.stringify({
      model: settings.model,
      max_tokens: 2048,
      temperature: 0.2,
      system,
      messages,
    }),
  });

  if (!res.ok) {
    throw new Error(`Anthropic API ${res.status}: ${await safeResponseText(res)}`);
  }

  const data = (await res.json()) as {
    content?: Array<{ type: string; text?: string }>;
  };
  const text = data.content?.find((b) => b.type === "text")?.text;
  if (!text) throw new Error("Anthropic response contained no text content.");
  return text;
}
