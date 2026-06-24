// The Augment runtime: applies an Augmentation Plan to the page using ordinary DOM
// APIs (no eval), and records an undo for every mutation so the whole session can be
// reset cleanly. Injected nodes/styles are tagged with data-augment-injected.

import type { AugmentationPlan, Op } from "../shared/plan";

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
