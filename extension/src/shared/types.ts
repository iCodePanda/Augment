import type { AugmentationPlan } from "./plan";

// ---- Messages: Side Panel <-> Service Worker (over a long-lived Port) ----

export type PanelToSw =
  | { type: "RUN_AUGMENT"; prompt: string }
  | { type: "TOGGLE"; enabled: boolean }
  | { type: "SUGGEST" }
  | { type: "UNDO" }
  | { type: "REDO" }
  | { type: "HISTORY" }
  | { type: "RESET" };

export type SwToPanel =
  | { type: "STATUS"; message: string }
  | { type: "DONE"; summary: string; appliedCount: number; errors?: string[] }
  | { type: "ANSWER"; summary: string; answer: string }
  | { type: "META"; meta: DomMeta }
  | { type: "SUGGESTIONS"; suggestions: Suggestion[] }
  | { type: "HISTORY"; undo: string[]; redo: string[] }
  | { type: "REFUSED"; reason: string }
  | { type: "ERROR"; message: string };

/** A page-aware prompt suggestion shown as a clickable chip in the side panel. */
export interface Suggestion {
  /** Short button label (a few words). */
  label: string;
  /** The full prompt inserted into the input when the chip is clicked. */
  prompt: string;
}

// ---- Messages: Service Worker <-> Content Script (one-shot sendMessage) ----

export type SwToContent =
  | { type: "PING" }
  | { type: "EXTRACT_DOM"; maxChars?: number }
  | { type: "APPLY_PLAN"; plan: AugmentationPlan }
  | { type: "HAS_AUGMENTS" }
  | { type: "TOGGLE"; enabled: boolean }
  | { type: "RESET" };

export interface PingResult {
  ok: true;
}

export interface DomMeta {
  totalElements: number;
  serializedElements: number;
  totalChars: number;
  maxChars: number;
  truncated: boolean;
  /** Estimated tokens sent to the model (system + history + user prompt). */
  estimatedTokens?: number;
  /** Number of conversation history turns included. */
  historyTurns?: number;
  /** Model context window limit in tokens (if known). */
  contextLimit?: number;
  /** Wall-clock time the model took to respond, in milliseconds. */
  responseMs?: number;
}

export interface ExtractResult {
  ok: true;
  html: string;
  title: string;
  url: string;
  meta?: DomMeta;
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
