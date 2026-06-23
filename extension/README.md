# Augment — Extension (Milestone 1)

Natural-language page editing, in your browser. Type what you want ("hide all images",
"make the text bigger", "add a banner at the top") and an AI agent rewrites your **local
view** of the current page. Changes are private, reversible, and disappear on reload.

This is **Milestone 1**: basic Chrome extension + HTML/CSS editing. See
[`../ARCHITECTURE.md`](../ARCHITECTURE.md) for the full design.

## How it works

```
Side Panel (UI)  ──Port──►  Service Worker (orchestrator + LLM call)
                                   │
                                   ├─► reads page via Content Script (DOM outline)
                                   ├─► asks the LLM for a JSON "Augmentation Plan"
                                   └─► Content Script applies the plan (reversibly)
```

The model never runs code on your page. It returns a small, validated set of operations
(`hide`, `setStyle`, `insertCSS`, `appendHTML`, …) that a trusted runtime applies — which is
also what Manifest V3 requires (no `eval` of generated code).

## Prerequisites

- Node.js 18+ and npm
- Google Chrome or Microsoft Edge (version 114+)
- An API key for an OpenAI-compatible endpoint **or** Anthropic

## Build

```powershell
cd extension
npm install
npm run build      # outputs the unpacked extension to dist/
# npm run dev      # watch mode (rebuild on change)
# npm run typecheck
```

## Load in the browser

1. Open `chrome://extensions` (or `edge://extensions`).
2. Enable **Developer mode** (top-right).
3. Click **Load unpacked** and select the `extension/dist` folder.
4. Pin **Augment** and click its toolbar icon to open the side panel.

## Configure

1. In the side panel, open **Settings** (gear icon).
2. Choose a provider:
   - **Backboard.io** (default) — Base URL `https://app.backboard.io/api`, underlying model provider (e.g. `openai`), and Model (e.g. `gpt-4o`). The key is the **X-API-Key** from the Backboard dashboard (Settings → API Keys).
   - **OpenAI-compatible** — Base URL `https://api.openai.com/v1` and Model (e.g. `gpt-4o`).
   - **Anthropic** — Model (e.g. `claude-3-5-sonnet-latest`).
3. Paste your API key and **Save settings**.

> The API key is stored in `chrome.storage.session` (trusted contexts only, never exposed to
> web pages) and must be re-entered after a full browser restart. For production, broker keys
> through a backend instead.

## Demo

Open any normal website, then try:

- "Hide all images on this page."
- "Make the body text larger and easier to read."
- "Add a friendly banner at the top that says Augmented by Augment."
- "Give the page a clean dark theme."

Use **Reset** to undo every change. Reloading the page also clears all augmentations
(persistence arrives in a later milestone). Press **Ctrl/Cmd+Enter** in the prompt box to run.

## Notes & limitations

- Won't run on browser pages (`chrome://`, the Web Store, `view-source:`, etc.).
- Injected HTML is sanitized with a conservative allowlist; swap in DOMPurify for production.
- `host_permissions` is `<all_urls>` so the worker can read any page and reach your LLM
  endpoint; this can be tightened to `activeTab` + specific API hosts later.

## Project layout

```
extension/
  static/            manifest.json, sidepanel.html, sidepanel.css  (copied as-is)
  build.mjs          esbuild bundler (+ static copy / watch)
  src/
    background/      service worker (orchestrator, owns the API key + LLM call)
    content/         DOM serializer + reversible Augment runtime
    sidepanel/       side panel controller
    shared/          plan schema/validation, settings, prompt, LLM gateway
```
