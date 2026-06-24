// Produces a compact, token-budgeted outline of the live DOM for the planning LLM.
// Goals: keep enough structure + identifiers (id/class/role/text) for the model to
// write good selectors, while stripping noise (scripts, styles, svg, hidden nodes)
// and capping total size.

const SKIP_TAGS = new Set([
  "script",
  "style",
  "noscript",
  "svg",
  "path",
  "canvas",
  "template",
  "link",
  "meta",
  "iframe",
  "object",
  "embed",
]);

const ALLOWED_ATTRS = [
  "id",
  "class",
  "role",
  "type",
  "name",
  "placeholder",
  "alt",
  "title",
  "href",
  "aria-label",
  "data-testid",
];

const MAX_CLASS_TOKENS = 6;
const MAX_TEXT = 120;
// Traverse deep enough to reach content buried in SPA wrapper chains (React /
// styled-components often nest card titles 15-25 levels down). Indentation is capped
// separately (MAX_INDENT) so the extra depth doesn't waste budget on whitespace.
const MAX_DEPTH = 30;
const MAX_INDENT = 12;

export interface DomSerializeResult {
  html: string;
  meta: {
    totalElements: number;
    serializedElements: number;
    totalChars: number;
    maxChars: number;
    truncated: boolean;
  };
}

export function serializeDom(maxChars = 60000): DomSerializeResult {
  const out: string[] = [];
  let used = 0;
  let truncated = false;
  let serializedElements = 0;
  let refId = 0;

  const push = (s: string): boolean => {
    if (used + s.length > maxChars) {
      truncated = true;
      return false;
    }
    out.push(s);
    used += s.length;
    return true;
  };

  const walk = (el: Element, depth: number): void => {
    if (truncated) return;
    const tag = el.tagName.toLowerCase();
    if (SKIP_TAGS.has(tag)) return;
    if (el.hasAttribute("data-augment-injected")) return; // skip our own injected UI
    if (isHidden(el)) return;

    // Assign a stable reference id on the live element so the model can target it
    // reliably with [aug="N"] even when classes are hashed/obfuscated. We expose it under
    // the same short `aug` name printed in the outline (what the model copies) and also as
    // data-augment-id, so a selector using either alias resolves to this element.
    const id = refId++;
    el.setAttribute("aug", String(id));
    el.setAttribute("data-augment-id", String(id));

    const indent = "  ".repeat(Math.min(depth, MAX_INDENT));
    const attrs = collectAttrs(el);
    const text = directText(el);
    const line = `${indent}<${tag} aug="${id}"${attrs}>${text ? " " + truncate(text, MAX_TEXT) : ""}\n`;
    if (!push(line)) return;
    serializedElements++;

    if (depth >= MAX_DEPTH) return;
    for (const child of Array.from(el.children)) {
      if (truncated) break;
      walk(child, depth + 1);
    }
  };

  const totalElements = document.body ? document.body.querySelectorAll("*").length : 0;
  if (document.body) walk(document.body, 0);
  let result = out.join("");
  if (truncated) result += "<!-- …DOM truncated… -->\n";
  return {
    html: result,
    meta: {
      totalElements,
      serializedElements,
      totalChars: used,
      maxChars,
      truncated,
    },
  };
}

function isHidden(el: Element): boolean {
  try {
    const style = getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden") return true;
  } catch {
    /* getComputedStyle can throw on detached nodes; treat as visible */
  }
  return false;
}

function collectAttrs(el: Element): string {
  const parts: string[] = [];
  for (const name of ALLOWED_ATTRS) {
    const raw = el.getAttribute(name);
    if (raw == null || raw === "") continue;
    let value = raw;
    if (name === "class") {
      value = raw.trim().split(/\s+/).slice(0, MAX_CLASS_TOKENS).join(" ");
    }
    parts.push(`${name}="${escapeAttr(truncate(value, 80))}"`);
  }
  return parts.length ? " " + parts.join(" ") : "";
}

function directText(el: Element): string {
  let text = "";
  for (const node of Array.from(el.childNodes)) {
    if (node.nodeType === Node.TEXT_NODE) text += node.textContent ?? "";
  }
  return text.replace(/\s+/g, " ").trim();
}

function truncate(s: string, max: number): string {
  return s.length > max ? s.slice(0, max) + "…" : s;
}

function escapeAttr(s: string): string {
  return s.replace(/"/g, "'");
}
