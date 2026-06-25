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
  labelSixtPills();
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
    if (SKIP_TAGS.has(tag)) {
      // Icons (<svg>) are stripped, but their accessible label often carries meaning the
      // model needs to disambiguate adjacent values — e.g. a seat icon vs a luggage icon
      // sitting next to bare numbers. Preserve just that label (no children, no aug id) so
      // the model can tell which number is which.
      if (tag === "svg") {
        const label = accessibleLabel(el);
        if (label) {
          const indent = "  ".repeat(Math.min(depth, MAX_INDENT));
          const line = `${indent}<svg aria-label="${escapeAttr(truncate(label, 40))}">\n`;
          if (used + line.length <= maxChars) {
            out.push(line);
            used += line.length;
          }
        }
      }
      return;
    }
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

/** Best-effort accessible name for an icon-like element: aria-label, title attribute, or a
 *  child <title> (the standard SVG accessibility pattern). Returns "" if none. */
function accessibleLabel(el: Element): string {
  const aria = el.getAttribute("aria-label");
  if (aria && aria.trim()) return aria.trim();
  const title = el.getAttribute("title");
  if (title && title.trim()) return title.trim();
  const titleChild = el.querySelector("title");
  if (titleChild?.textContent && titleChild.textContent.trim()) return titleChild.textContent.trim();
  return "";
}

// DEMO HARDCODE [remove after the hackathon]: SIXT renders passenger/luggage counts as icon
// "pills" whose SVGs are aria-hidden and unlabeled, and both pills share the same hashed class —
// so a text-only model can't tell them apart and swaps them. We identify each pill by its icon's
// distinctive SVG path and stamp an explicit aria-label on the pill container, making the outline
// unambiguous so the model can target each value by label (see the SIXT block in prompt.ts).
function labelSixtPills(): void {
  if (!/(^|\.)sixt\.com$/i.test(location.hostname)) return;
  for (const svg of Array.from(document.querySelectorAll("svg"))) {
    const d = svg.querySelector("path")?.getAttribute("d") ?? "";
    let label = "";
    if (d.includes("M12 12c2.21")) label = "Passengers (seats)"; // person icon
    else if (d.includes("M14.608 6.866")) label = "Luggage (bags)"; // suitcase icon
    else continue;
    const pill = svg.closest("span")?.parentElement;
    if (pill && !pill.hasAttribute("aria-label")) pill.setAttribute("aria-label", label);
  }
}

function truncate(s: string, max: number): string {
  return s.length > max ? s.slice(0, max) + "…" : s;
}

function escapeAttr(s: string): string {
  return s.replace(/"/g, "'");
}
