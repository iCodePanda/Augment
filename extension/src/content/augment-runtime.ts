// The Augment runtime: applies an Augmentation Plan to the page using ordinary DOM
// APIs (no eval), and records an undo for every mutation so the whole session can be
// reset cleanly. Injected nodes/styles are tagged with data-augment-injected.

import type { AugmentationPlan, CollectField, CollectOp, Op } from "../shared/plan";

/** Undo closures, newest last. resetAll() runs them in reverse. */
const undoStack: Array<() => void> = [];

const BAD_TAGS = new Set([
  "script",
  "iframe",
  "object",
  "embed",
  "link",
  "meta",
  "base",
  "form",
  "frame",
  "frameset",
]);

export function applyPlan(plan: AugmentationPlan): { appliedCount: number; errors: string[] } {
  const errors: string[] = [];
  let appliedCount = 0;
  for (const op of plan.ops) {
    try {
      applyOp(op);
      appliedCount++;
    } catch (e) {
      errors.push(`${op.op}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return { appliedCount, errors };
}

export function resetAll(): void {
  while (undoStack.length) {
    const undo = undoStack.pop();
    try {
      undo?.();
    } catch {
      /* best-effort restore */
    }
  }
  augmentsEnabled = true;
  // Safety net for anything still tagged as injected.
  document.querySelectorAll("[data-augment-injected]").forEach((n) => n.remove());
}

/** Toggle all augmentations on/off without destroying the undo stack. */
export function toggleAugments(enabled: boolean): void {
  augmentsEnabled = enabled;
  // Toggle injected nodes: <style> elements disable their rules; other injected
  // elements (appendHTML badges, banners, etc.) hide/show via display.
  document.querySelectorAll<HTMLElement>("[data-augment-injected]").forEach((el) => {
    if (el instanceof HTMLStyleElement) {
      el.disabled = !enabled;
    } else if (enabled) {
      el.style.display = el.getAttribute("data-augment-prev-display") ?? "";
      el.removeAttribute("data-augment-prev-display");
    } else {
      el.setAttribute("data-augment-prev-display", el.style.display);
      el.style.display = "none";
    }
  });
  // Toggle inline style overrides stored on elements.
  document.querySelectorAll<HTMLElement>("[data-augment-original-style]").forEach((el) => {
    if (enabled) {
      // Re-apply the augmented style.
      const augmented = el.getAttribute("data-augment-style") ?? "";
      el.setAttribute("style", augmented);
    } else {
      // Store current augmented style and restore original.
      el.setAttribute("data-augment-style", el.getAttribute("style") ?? "");
      el.setAttribute("style", el.getAttribute("data-augment-original-style") ?? "");
    }
  });
}

let augmentsEnabled = true;

/** Save original style attribute on first modification so toggle can restore it. */
function saveOriginalStyle(el: HTMLElement): void {
  if (!el.hasAttribute("data-augment-original-style")) {
    el.setAttribute("data-augment-original-style", el.getAttribute("style") ?? "");
  }
}

function applyOp(op: Op): void {
  switch (op.op) {
    case "insertCSS": {
      const style = document.createElement("style");
      style.setAttribute("data-augment-injected", "");
      style.textContent = sanitizeCss(op.css);
      (document.head ?? document.documentElement).appendChild(style);
      undoStack.push(() => style.remove());
      return;
    }
    case "hide": {
      for (const el of matches(op.selector, op.all ?? true)) {
        const he = el as HTMLElement;
        saveOriginalStyle(he);
        const prev = he.style.getPropertyValue("display");
        const prevPriority = he.style.getPropertyPriority("display");
        he.style.setProperty("display", "none", "important");
        undoStack.push(() => restoreProp(he, "display", prev, prevPriority));
      }
      return;
    }
    case "show": {
      for (const el of matches(op.selector, op.all ?? true)) {
        const he = el as HTMLElement;
        saveOriginalStyle(he);
        const prev = he.style.getPropertyValue("display");
        const prevPriority = he.style.getPropertyPriority("display");
        he.style.setProperty("display", "revert");
        undoStack.push(() => restoreProp(he, "display", prev, prevPriority));
      }
      return;
    }
    case "remove": {
      for (const el of matches(op.selector, op.all ?? true)) {
        const parent = el.parentNode;
        const next = el.nextSibling;
        el.remove();
        if (parent) undoStack.push(() => parent.insertBefore(el, next));
      }
      return;
    }
    case "setText": {
      for (const el of matches(op.selector, op.all ?? false)) {
        const prev = el.textContent;
        el.textContent = op.text;
        undoStack.push(() => {
          el.textContent = prev;
        });
      }
      return;
    }
    case "setStyle": {
      for (const el of matches(op.selector, op.all ?? true)) {
        const he = el as HTMLElement;
        saveOriginalStyle(he);
        for (const [prop, value] of Object.entries(op.styles)) {
          const cssProp = toKebab(prop);
          const prev = he.style.getPropertyValue(cssProp);
          const prevPriority = he.style.getPropertyPriority(cssProp);
          he.style.setProperty(cssProp, value);
          undoStack.push(() => restoreProp(he, cssProp, prev, prevPriority));
        }
      }
      return;
    }
    case "addClass": {
      for (const el of matches(op.selector, op.all ?? true)) {
        const added = op.classes.filter((c) => c && !el.classList.contains(c));
        el.classList.add(...added);
        undoStack.push(() => el.classList.remove(...added));
      }
      return;
    }
    case "removeClass": {
      for (const el of matches(op.selector, op.all ?? true)) {
        const removed = op.classes.filter((c) => el.classList.contains(c));
        el.classList.remove(...removed);
        undoStack.push(() => el.classList.add(...removed));
      }
      return;
    }
    case "appendHTML": {
      const target = document.querySelector(op.selector);
      if (!target) throw new Error(`no element matches "${op.selector}"`);
      const fragment = buildSanitizedFragment(op.html);
      const injected = Array.from(fragment.childNodes);
      for (const node of injected) {
        if (node instanceof Element) node.setAttribute("data-augment-injected", "");
      }
      insertFragment(target, fragment, op.position ?? "append");
      undoStack.push(() => injected.forEach((n) => n.parentNode?.removeChild(n)));
      return;
    }
    case "collect": {
      applyCollect(op);
      return;
    }
  }
}

function matches(selector: string, all: boolean): Element[] {
  const els = all
    ? Array.from(document.querySelectorAll(selector))
    : [document.querySelector(selector)].filter((e): e is Element => e !== null);
  if (els.length === 0) throw new Error(`no elements match "${selector}"`);
  return els;
}

function insertFragment(
  target: Element,
  fragment: DocumentFragment,
  position: "append" | "prepend" | "before" | "after"
): void {
  switch (position) {
    case "prepend":
      target.prepend(fragment);
      break;
    case "before":
      target.parentNode?.insertBefore(fragment, target);
      break;
    case "after":
      target.parentNode?.insertBefore(fragment, target.nextSibling);
      break;
    case "append":
    default:
      target.append(fragment);
      break;
  }
}

function restoreProp(el: HTMLElement, prop: string, prev: string, priority: string): void {
  if (prev) el.style.setProperty(prop, prev, priority);
  else el.style.removeProperty(prop);
}

function toKebab(prop: string): string {
  return prop.replace(/[A-Z]/g, (m) => "-" + m.toLowerCase());
}

// ---- Interactive "collect" primitive (Milestone 4) ------------------------------------------
// Makes a set of repeated items (cards/rows/listings) selectable: each item gets an injected
// button, and clicking it adds/removes that item's extracted fields from a floating panel
// (e.g. a side-by-side car compare list, or a running grocery list). ALL behavior lives here in
// the trusted runtime — the model only supplies selectors and labels, never executable code.

const AUG_ACCENT = "#1f6feb";
const AUG_Z = "2147483646";

// Scoped stylesheet for the collect panel: @keyframes + :hover can't be done with inline styles.
// Class names are uniquely prefixed (augc-) so page CSS won't collide; a few props use !important
// to win against aggressive host-page resets. Honors prefers-reduced-motion.
const AUGC_CSS = `
@keyframes augc-slide-up { from { opacity:0; transform: translateY(26px) } to { opacity:1; transform:none } }
@keyframes augc-pop-in { from { opacity:0; transform: translateY(10px) scale(.95) } to { opacity:1; transform:none } }
@keyframes augc-pop-out { to { opacity:0; transform: scale(.88) translateY(6px) } }
@keyframes augc-bump { 0%{transform:scale(1)} 30%{transform:scale(1.28)} 100%{transform:scale(1)} }
@keyframes augc-btn-pop { 0%{transform:scale(1)} 40%{transform:scale(1.14)} 100%{transform:scale(1)} }
.augc-tray { background: rgba(255,255,255,.94) !important; border:1px solid rgba(0,0,0,.12) !important; box-shadow:0 16px 48px rgba(0,0,0,.30) !important; -webkit-backdrop-filter: blur(12px) saturate(1.1); backdrop-filter: blur(12px) saturate(1.1); animation: augc-slide-up .38s cubic-bezier(.22,1,.36,1) both; }
.augc-header { background: linear-gradient(135deg,#1f6feb,#7b46f0) !important; }
.augc-count { display:inline-block; }
.augc-count.augc-bump { animation: augc-bump .4s ease; }
.augc-clear { font:inherit; font-size:12px; cursor:pointer; color:#fff; background:rgba(255,255,255,.18); border:1px solid rgba(255,255,255,.45); border-radius:7px; padding:4px 9px; transition: background .15s ease, transform .1s ease; }
.augc-clear:hover { background:rgba(255,255,255,.32) !important; }
.augc-clear:active { transform: scale(.95); }
.augc-empty { color:#6b7280; padding:8px 4px; animation: augc-pop-in .3s ease both; }
.augc-card { animation: augc-pop-in .44s cubic-bezier(.22,1,.36,1) both; transition: transform .16s ease, box-shadow .16s ease, border-color .16s ease; }
.augc-card:hover { transform: translateY(-3px) !important; box-shadow: 0 10px 26px rgba(0,0,0,.16) !important; border-color: rgba(31,111,235,.5) !important; }
.augc-card.augc-out { animation: augc-pop-out .26s ease forwards !important; pointer-events:none; }
.augc-listrow { animation: augc-pop-in .36s ease both; transition: transform .14s ease, box-shadow .14s ease; }
.augc-listrow:hover { transform: translateX(3px) !important; box-shadow: 0 4px 14px rgba(0,0,0,.12) !important; }
.augc-listrow.augc-out { animation: augc-pop-out .24s ease forwards !important; pointer-events:none; }
.augc-remove { transition: transform .14s ease, color .14s ease; }
.augc-remove:hover { transform: scale(1.3) rotate(90deg) !important; color:#ef4444 !important; }
.augc-btn { transition: transform .12s ease, box-shadow .14s ease, background .18s ease, border-color .18s ease !important; }
.augc-btn:hover { transform: translateY(-1px) scale(1.04) !important; box-shadow: 0 3px 12px rgba(0,0,0,.35) !important; }
.augc-btn:active { transform: scale(.96) !important; }
.augc-btn.augc-btn-pop { animation: augc-btn-pop .32s ease; }
@media (prefers-reduced-motion: reduce) {
  .augc-tray,.augc-card,.augc-listrow,.augc-empty,.augc-count.augc-bump,.augc-btn.augc-btn-pop { animation: none !important; }
  .augc-card:hover,.augc-listrow:hover,.augc-btn:hover,.augc-remove:hover,.augc-clear:active,.augc-btn:active { transform: none !important; }
  .augc-card.augc-out,.augc-listrow.augc-out { animation: none !important; }
}`;

/** Inject the collect panel stylesheet once per page (tagged so reset/toggle handle it). */
function injectCollectStyles(cleanups: Array<() => void>): void {
  if (document.getElementById("augc-styles")) return;
  const style = document.createElement("style");
  style.id = "augc-styles";
  style.setAttribute("data-augment-injected", "");
  style.textContent = AUGC_CSS;
  (document.head ?? document.documentElement).appendChild(style);
  cleanups.push(() => style.remove());
}

interface CollectedItem {
  title: string;
  fields: Array<{ label: string; value: string }>;
}

function applyCollect(op: CollectOp): void {
  const items = Array.from(document.querySelectorAll<HTMLElement>(op.itemSelector));
  if (items.length === 0) throw new Error(`no elements match "${op.itemSelector}"`);

  const mode = op.mode ?? "compare";
  const buttonLabel = op.buttonLabel ?? (mode === "compare" ? "Compare" : "Add");
  const cleanups: Array<() => void> = [];

  const selected = new Map<string, CollectedItem>();
  const buttons = new Map<string, HTMLButtonElement>();
  const cards = new Map<string, HTMLElement>();

  injectCollectStyles(cleanups);

  // Floating panel ("tray") pinned to the bottom of the viewport.
  const tray = document.createElement("div");
  tray.className = "augc-tray";
  tray.setAttribute("data-augment-injected", "");
  tray.setAttribute("role", "region");
  tray.setAttribute("aria-label", op.panelTitle);
  Object.assign(tray.style, {
    position: "fixed",
    left: "16px",
    right: "16px",
    bottom: "16px",
    zIndex: AUG_Z,
    maxHeight: "45vh",
    display: "flex",
    flexDirection: "column",
    color: "#111827",
    borderRadius: "14px",
    overflow: "hidden",
    font: "14px system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif",
  });

  const header = document.createElement("div");
  header.className = "augc-header";
  Object.assign(header.style, {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: "12px",
    padding: "11px 16px",
    color: "#fff",
  });

  const heading = document.createElement("strong");
  heading.textContent = op.panelTitle;
  Object.assign(heading.style, { fontSize: "14px", letterSpacing: ".2px" });

  const right = document.createElement("div");
  Object.assign(right.style, { display: "flex", alignItems: "center", gap: "10px" });

  const count = document.createElement("span");
  count.className = "augc-count";
  Object.assign(count.style, { fontSize: "12px", opacity: "0.95", fontWeight: "600" });

  const clearBtn = document.createElement("button");
  clearBtn.type = "button";
  clearBtn.className = "augc-clear";
  clearBtn.textContent = "Clear all";
  clearBtn.addEventListener("click", () => {
    // Staggered removal for a pleasant cascade.
    Array.from(selected.keys()).forEach((id, i) => setTimeout(() => removeItem(id), i * 60));
  });

  right.append(count, clearBtn);
  header.append(heading, right);

  const body = document.createElement("div");
  body.className = "augc-body";
  Object.assign(body.style, {
    padding: "12px 14px",
    overflow: "auto",
    display: "flex",
    gap: "10px",
    flexDirection: mode === "list" ? "column" : "row",
  });

  const empty = document.createElement("div");
  empty.className = "augc-empty";
  empty.textContent = `Click “${buttonLabel}” on an item to add it here.`;

  tray.append(header, body);
  document.body.appendChild(tray);
  cleanups.push(() => tray.remove());

  function updateCount(): void {
    count.textContent = `${selected.size} selected`;
    count.classList.remove("augc-bump");
    void count.offsetWidth; // restart the bump animation
    count.classList.add("augc-bump");
  }

  function showEmptyIfNeeded(): void {
    if (selected.size === 0 && !empty.isConnected) body.appendChild(empty);
  }

  /** Animate an element out, then remove it and run an optional callback. */
  function animateOutAndRemove(el: HTMLElement, done?: () => void): void {
    el.classList.add("augc-out");
    let finished = false;
    const finish = (): void => {
      if (finished) return;
      finished = true;
      el.remove();
      done?.();
    };
    el.addEventListener("animationend", finish, { once: true });
    setTimeout(finish, 320); // fallback if animationend doesn't fire (reduced motion, etc.)
  }

  function addItem(id: string, item: CollectedItem): void {
    empty.remove();
    const el = mode === "list" ? renderListRow(id, item) : renderCompareCard(id, item);
    cards.set(id, el);
    body.appendChild(el);
    updateCount();
  }

  function removeItem(id: string): void {
    if (!selected.has(id)) return;
    selected.delete(id);
    const btn = buttons.get(id);
    if (btn) updateButton(btn, false, buttonLabel);
    const el = cards.get(id);
    cards.delete(id);
    if (el) animateOutAndRemove(el, showEmptyIfNeeded);
    updateCount();
  }

  function fieldRow(label: string, value: string): HTMLElement {
    const row = document.createElement("div");
    Object.assign(row.style, { fontSize: "12px", margin: "3px 0", display: "flex", justifyContent: "space-between", gap: "10px" });
    if (label) {
      const l = document.createElement("span");
      l.textContent = label;
      l.style.color = "#6b7280";
      row.appendChild(l);
    }
    const v = document.createElement("span");
    v.textContent = value || "—";
    Object.assign(v.style, { color: "#111827", fontWeight: "600", textAlign: "right" });
    row.appendChild(v);
    return row;
  }

  function titleEl(text: string): HTMLElement {
    const t = document.createElement("div");
    t.textContent = text || "(untitled)";
    Object.assign(t.style, {
      fontWeight: "700",
      marginBottom: "8px",
      paddingRight: "18px",
      lineHeight: "1.3",
      color: "#0f172a",
    });
    return t;
  }

  function removeBadge(id: string): HTMLElement {
    const x = document.createElement("button");
    x.type = "button";
    x.className = "augc-remove";
    x.textContent = "✕";
    x.setAttribute("aria-label", "Remove");
    Object.assign(x.style, {
      position: "absolute",
      top: "6px",
      right: "6px",
      cursor: "pointer",
      border: "none",
      background: "transparent",
      color: "#9ca3af",
      fontSize: "13px",
      lineHeight: "1",
      padding: "2px",
    });
    x.addEventListener("click", () => removeItem(id));
    return x;
  }

  function renderCompareCard(id: string, item: CollectedItem): HTMLElement {
    const card = document.createElement("div");
    card.className = "augc-card";
    Object.assign(card.style, {
      minWidth: "168px",
      maxWidth: "240px",
      flex: "0 0 auto",
      border: "1px solid rgba(0,0,0,.1)",
      borderTop: `3px solid ${AUG_ACCENT}`,
      borderRadius: "12px",
      padding: "12px 12px 10px",
      position: "relative",
      background: "#fff",
    });
    card.append(removeBadge(id), titleEl(item.title));
    for (const f of item.fields) card.appendChild(fieldRow(f.label, f.value));
    return card;
  }

  function renderListRow(id: string, item: CollectedItem): HTMLElement {
    const row = document.createElement("div");
    row.className = "augc-listrow";
    Object.assign(row.style, {
      display: "flex",
      alignItems: "center",
      gap: "10px",
      padding: "8px 10px",
      borderRadius: "10px",
      background: "#fff",
      border: "1px solid rgba(0,0,0,.08)",
      borderLeft: `3px solid ${AUG_ACCENT}`,
    });
    const main = document.createElement("div");
    main.style.flex = "1";
    main.appendChild(titleEl(item.title));
    const summary = item.fields.map((f) => (f.label ? `${f.label}: ${f.value}` : f.value)).join("  ·  ");
    if (summary) {
      const sub = document.createElement("div");
      sub.textContent = summary;
      Object.assign(sub.style, { color: "#6b7280", fontSize: "12px" });
      main.appendChild(sub);
    }
    const x = document.createElement("button");
    x.type = "button";
    x.className = "augc-remove";
    x.textContent = "✕";
    Object.assign(x.style, {
      cursor: "pointer",
      border: "none",
      background: "transparent",
      color: "#9ca3af",
      fontSize: "14px",
      lineHeight: "1",
      padding: "4px",
    });
    x.addEventListener("click", () => removeItem(id));
    row.append(main, x);
    return row;
  }

  showEmptyIfNeeded();
  updateCount();

  // Inject a selectable button into each item.
  items.forEach((item, i) => {
    const id = `c${i}`;
    item.setAttribute("data-augment-collect-id", id);
    cleanups.push(() => item.removeAttribute("data-augment-collect-id"));

    // Ensure the card is a positioning context for the absolutely-placed button.
    if (getComputedStyle(item).position === "static") {
      const prev = item.style.position;
      item.style.position = "relative";
      cleanups.push(() => {
        item.style.position = prev;
      });
    }

    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "augc-btn";
    btn.setAttribute("data-augment-injected", "");
    Object.assign(btn.style, {
      position: "absolute",
      top: "8px",
      right: "8px",
      zIndex: AUG_Z,
      cursor: "pointer",
      borderRadius: "7px",
      padding: "6px 11px",
      font: "600 12px system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif",
      boxShadow: "0 1px 4px rgba(0,0,0,.3)",
    });
    updateButton(btn, false, buttonLabel);

    btn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (selected.has(id)) {
        selected.delete(id);
        updateButton(btn, false, buttonLabel);
        const el = cards.get(id);
        cards.delete(id);
        if (el) animateOutAndRemove(el, showEmptyIfNeeded);
        updateCount();
      } else {
        selected.set(id, {
          title: readField(item, op.titleField),
          fields: (op.fields ?? []).map((f) => ({ label: f.label ?? "", value: readField(item, f) })),
        });
        updateButton(btn, true, buttonLabel);
        btn.classList.remove("augc-btn-pop");
        void btn.offsetWidth;
        btn.classList.add("augc-btn-pop");
        addItem(id, selected.get(id)!);
      }
    });

    buttons.set(id, btn);
    item.appendChild(btn);
    cleanups.push(() => btn.remove());
  });

  undoStack.push(() => {
    for (const c of cleanups.reverse()) c();
  });
}

/** Toggle a per-item button between its "add" and "added" appearance. */
function updateButton(btn: HTMLButtonElement, added: boolean, label: string): void {
  btn.textContent = added ? "✓ Added" : label;
  btn.style.background = added ? "#16a34a" : AUG_ACCENT;
  btn.style.color = "#fff";
  btn.style.border = `1px solid ${added ? "#16a34a" : AUG_ACCENT}`;
}

/** Read one field's value from an item via text content or an attribute. Always returns plain
 *  text (never HTML), so page content can't inject markup into our panel. */
function readField(item: Element, field: CollectField): string {
  const el = field.selector ? item.querySelector(field.selector) : item;
  if (!el) return "";
  const raw = field.attr ? el.getAttribute(field.attr) ?? "" : el.textContent ?? "";
  return raw.replace(/\s+/g, " ").trim().slice(0, 200);
}

function sanitizeCss(css: string): string {
  return css.replace(/expression\s*\(/gi, "/*blocked*/(").replace(/javascript:/gi, "blocked:");
}

// Conservative allowlist-style sanitizer for model-authored HTML. This is sufficient
// for Milestone 1's threat model (our own LLM, rendered only in the user's local view).
// For production, replace with a vetted library such as DOMPurify.
function buildSanitizedFragment(html: string): DocumentFragment {
  const tpl = document.createElement("template");
  tpl.innerHTML = html;
  for (const node of Array.from(tpl.content.querySelectorAll("*"))) {
    if (BAD_TAGS.has(node.tagName.toLowerCase())) {
      node.remove();
      continue;
    }
    for (const attr of Array.from(node.attributes)) {
      const name = attr.name.toLowerCase();
      const value = attr.value;
      if (name.startsWith("on")) node.removeAttribute(attr.name);
      else if ((name === "href" || name === "src" || name === "xlink:href") && /^\s*javascript:/i.test(value))
        node.removeAttribute(attr.name);
      else if (name === "style" && /expression\s*\(|javascript:/i.test(value)) node.removeAttribute(attr.name);
      else if (name === "srcdoc") node.removeAttribute(attr.name);
    }
  }
  return tpl.content;
}
