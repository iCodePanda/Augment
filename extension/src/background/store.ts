// Durable per-URL store of applied Augmentation Plans, so changes survive a page refresh.
// The service worker replays the saved plans automatically the next time the same URL loads.
// Backed by chrome.storage.local (persists across reloads and browser restarts).

import type { AugmentationPlan } from "../shared/plan";

const KEY = "augment:saved:v1";
const MAX_PLANS_PER_URL = 25;
const MAX_URLS = 200;

export interface SavedEntry {
  url: string;
  title: string;
  /** Applied changes, oldest first. The last item is the most recent change (top of the stack). */
  plans: AugmentationPlan[];
  /** Changes that were undone and can be redone (top of the redo stack is the last item). */
  redo?: AugmentationPlan[];
  updatedAt: number;
}

/** Per-change summaries for the side panel's history view (and undo/redo button state). */
export interface HistoryState {
  /** Applied changes, oldest first; the last is the most recent (top of the undo stack). */
  undo: string[];
  /** Undone changes available to redo; the last is the most recently undone. */
  redo: string[];
}

type SavedMap = Record<string, SavedEntry>;

/** Normalize a URL into a storage key: drop the hash, keep origin/path/query. */
function urlKey(url: string): string {
  try {
    const u = new URL(url);
    u.hash = "";
    return u.toString();
  } catch {
    return url;
  }
}

async function readAll(): Promise<SavedMap> {
  const got = await chrome.storage.local.get(KEY);
  const map = got[KEY];
  return map && typeof map === "object" ? (map as SavedMap) : {};
}

async function writeAll(map: SavedMap): Promise<void> {
  await chrome.storage.local.set({ [KEY]: map });
}

/** Evict the least-recently-updated URLs if we exceed the cap. */
function enforceUrlCap(map: SavedMap): void {
  const keys = Object.keys(map);
  if (keys.length <= MAX_URLS) return;
  keys
    .sort((a, b) => (map[a].updatedAt ?? 0) - (map[b].updatedAt ?? 0))
    .slice(0, keys.length - MAX_URLS)
    .forEach((k) => delete map[k]);
}

/** Saved plans for a URL, or null if none. */
export async function getSavedEntry(url: string): Promise<SavedEntry | null> {
  const map = await readAll();
  return map[urlKey(url)] ?? null;
}

/** Append a successfully-applied plan for a URL (capped to the most recent N). A newly applied
 *  change invalidates the redo stack, matching standard undo/redo semantics. */
export async function appendSavedPlan(url: string, title: string, plan: AugmentationPlan): Promise<void> {
  const map = await readAll();
  const key = urlKey(url);
  const entry: SavedEntry = map[key] ?? { url: key, title, plans: [], updatedAt: Date.now() };
  entry.plans.push(plan);
  if (entry.plans.length > MAX_PLANS_PER_URL) entry.plans = entry.plans.slice(-MAX_PLANS_PER_URL);
  entry.redo = []; // a brand-new change clears anything that was available to redo
  entry.title = title || entry.title;
  entry.updatedAt = Date.now();
  map[key] = entry;
  enforceUrlCap(map);
  await writeAll(map);
}

/** Current undo/redo change summaries for a URL (empty when nothing is saved). */
export async function getHistoryState(url: string): Promise<HistoryState> {
  const entry = await getSavedEntry(url);
  const summarize = (p: AugmentationPlan): string => p.summary?.trim() || "Change";
  return {
    undo: (entry?.plans ?? []).map(summarize),
    redo: (entry?.redo ?? []).map(summarize),
  };
}

/** Pop the most recent change onto the redo stack. Returns the remaining plans to re-render,
 *  or null if there was nothing to undo. */
export async function undoLastPlan(url: string): Promise<AugmentationPlan[] | null> {
  const map = await readAll();
  const key = urlKey(url);
  const entry = map[key];
  if (!entry || entry.plans.length === 0) return null;
  const popped = entry.plans.pop()!;
  (entry.redo ??= []).push(popped);
  entry.updatedAt = Date.now();
  map[key] = entry;
  await writeAll(map);
  return entry.plans;
}

/** Move the most recently undone change back onto the applied stack. Returns the full plans to
 *  re-render, or null if there was nothing to redo. */
export async function redoLastPlan(url: string): Promise<AugmentationPlan[] | null> {
  const map = await readAll();
  const key = urlKey(url);
  const entry = map[key];
  if (!entry || !entry.redo || entry.redo.length === 0) return null;
  const plan = entry.redo.pop()!;
  entry.plans.push(plan);
  entry.updatedAt = Date.now();
  map[key] = entry;
  await writeAll(map);
  return entry.plans;
}

/** Forget all saved plans for a URL (used by Reset). */
export async function clearSavedPlans(url: string): Promise<void> {
  const map = await readAll();
  const key = urlKey(url);
  if (map[key]) {
    delete map[key];
    await writeAll(map);
  }
}
