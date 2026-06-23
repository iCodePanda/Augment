import type { AugmentationPlan } from "./plan";

// ---- Messages: Side Panel <-> Service Worker (over a long-lived Port) ----

export type PanelToSw =
  | { type: "RUN_AUGMENT"; prompt: string }
  | { type: "RESET" };

export type SwToPanel =
  | { type: "STATUS"; message: string }
  | { type: "DONE"; summary: string; appliedCount: number; errors?: string[] }
  | { type: "ANSWER"; summary: string; answer: string }
  | { type: "REFUSED"; reason: string }
  | { type: "ERROR"; message: string };

// ---- Messages: Service Worker <-> Content Script (one-shot sendMessage) ----

export type SwToContent =
  | { type: "PING" }
  | { type: "EXTRACT_DOM" }
  | { type: "APPLY_PLAN"; plan: AugmentationPlan }
  | { type: "RESET" };

export interface PingResult {
  ok: true;
}

export interface ExtractResult {
  ok: true;
  html: string;
  title: string;
  url: string;
}

export interface ApplyResult {
  ok: true;
  appliedCount: number;
  errors: string[];
}

export interface ErrorResult {
  ok: false;
  error: string;
}
