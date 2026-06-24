// The Augmentation Plan: the structured, validated contract the LLM must produce.
// We never execute model-authored code. The model emits *data* describing a small set
// of DOM operations that our own audited runtime applies. This keeps edits scoped,
// reversible, MV3-safe (no eval), and easy to persist later.

export interface InsertCssOp {
  op: "insertCSS";
  /** A CSS stylesheet to inject (applies globally to the page view). */
  css: string;
}

export interface SetStyleOp {
  op: "setStyle";
  selector: string;
  /** camelCase or kebab-case CSS properties, e.g. { "font-size": "20px" }. */
  styles: Record<string, string>;
  /** Apply to all matches (default true). */
  all?: boolean;
}

export interface HideOp {
  op: "hide";
  selector: string;
  all?: boolean;
}

export interface ShowOp {
  op: "show";
  selector: string;
  all?: boolean;
}

export interface RemoveOp {
  op: "remove";
  selector: string;
  all?: boolean;
}

export interface SetTextOp {
  op: "setText";
  selector: string;
  text: string;
  /** Apply to all matches (default false — usually you want one element). */
  all?: boolean;
}

export interface AppendHtmlOp {
  op: "appendHTML";
  selector: string;
  /** HTML is sanitized by the runtime before insertion. */
  html: string;
  /** Where to place it relative to the (first) matched element. Default "append". */
  position?: "append" | "prepend" | "before" | "after";
}

export interface AddClassOp {
  op: "addClass";
  selector: string;
  classes: string[];
  all?: boolean;
}

export interface RemoveClassOp {
  op: "removeClass";
  selector: string;
  classes: string[];
  all?: boolean;
}

export type Op =
  | InsertCssOp
  | SetStyleOp
  | HideOp
  | ShowOp
  | RemoveOp
  | SetTextOp
  | AppendHtmlOp
  | AddClassOp
  | RemoveClassOp;

export interface AugmentationPlan {
  version: 1;
  /** One-line, human-readable description of what this plan does. */
  summary: string;
  ops: Op[];
  /** Present when the model declines the request. */
  refused?: { reason: string };
  /** Present when the user asks a question about the page (e.g. summarize). */
  answer?: string;
  /** True when the model reports it used the web-search tool to fetch external data this turn. */
  searched?: boolean;
}

export const OP_NAMES = [
  "insertCSS",
  "setStyle",
  "hide",
  "show",
  "remove",
  "setText",
  "appendHTML",
  "addClass",
  "removeClass",
] as const;

type ValidationResult =
  | { ok: true; plan: AugmentationPlan }
  | { ok: false; error: string };

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function isStringRecord(v: unknown): v is Record<string, string> {
  return isObject(v) && Object.values(v).every((x) => typeof x === "string");
}

function validateOp(value: unknown, index: number): string | null {
  if (!isObject(value)) return `ops[${index}] is not an object`;
  const op = value.op;
  if (typeof op !== "string") return `ops[${index}].op is missing`;

  const needsSelector = op !== "insertCSS";
  if (needsSelector && typeof value.selector !== "string") {
    return `ops[${index}] (${op}) requires a string "selector"`;
  }

  switch (op) {
    case "insertCSS":
      if (typeof value.css !== "string") return `ops[${index}] insertCSS requires "css"`;
      return null;
    case "setStyle":
      if (!isStringRecord(value.styles)) return `ops[${index}] setStyle requires "styles" (string map)`;
      return null;
    case "setText":
      if (typeof value.text !== "string") return `ops[${index}] setText requires "text"`;
      return null;
    case "appendHTML":
      if (typeof value.html !== "string") return `ops[${index}] appendHTML requires "html"`;
      return null;
    case "addClass":
    case "removeClass":
      if (!Array.isArray(value.classes) || !value.classes.every((c) => typeof c === "string")) {
        return `ops[${index}] ${op} requires "classes" (string array)`;
      }
      return null;
    case "hide":
    case "show":
    case "remove":
      return null;
    default:
      return `ops[${index}] has unknown op "${op}"`;
  }
}

export function validatePlan(value: unknown): ValidationResult {
  if (!isObject(value)) return { ok: false, error: "plan is not an object" };

  // Refusal is a valid, fully-formed response.
  if (isObject(value.refused) && typeof value.refused.reason === "string") {
    return {
      ok: true,
      plan: { version: 1, summary: typeof value.summary === "string" ? value.summary : "", ops: [], refused: { reason: value.refused.reason } },
    };
  }

  if (typeof value.summary !== "string") return { ok: false, error: 'missing "summary"' };
  if (!Array.isArray(value.ops)) return { ok: false, error: '"ops" must be an array' };

  for (let i = 0; i < value.ops.length; i++) {
    const err = validateOp(value.ops[i], i);
    if (err) return { ok: false, error: err };
  }

  const answer = typeof value.answer === "string" ? value.answer : undefined;
  const searched = value.searched === true;
  return { ok: true, plan: { version: 1, summary: value.summary, ops: value.ops as Op[], ...(answer ? { answer } : {}), ...(searched ? { searched } : {}) } };
}

/** Extract a JSON object from a possibly-noisy model response, then validate it. */
export function parsePlan(raw: string): ValidationResult {
  const json = extractJsonObject(raw);
  if (!json) return { ok: false, error: "no JSON object found in response" };
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return { ok: false, error: "response was not valid JSON" };
  }
  return validatePlan(parsed);
}

function extractJsonObject(raw: string): string | null {
  let s = raw.trim();
  const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) s = fence[1].trim();
  const start = s.indexOf("{");
  const end = s.lastIndexOf("}");
  if (start === -1 || end === -1 || end < start) return null;
  return s.slice(start, end + 1);
}
