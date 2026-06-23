# Augment — Architecture Design

> Companion to [proposal.md](proposal.md). This document reasons from the proposal's goals to a
> concrete, buildable architecture: **what** we can do, **how** we'll do it, and **why** that way.
> No code yet — this is the blueprint we agree on before building.

**Status:** Draft for review · **Target:** Microsoft Intern Hackathon Week

---

## 1. What we're actually building (distilled requirements)

A browser extension where a user types natural language ("add fuel economy to each car") and an AI
agent **rewrites the current page's content, style, and behavior in place**, pulling in outside data
via web search when needed — without the user seeing code.

**Functional requirements**

| # | Requirement | Source |
|---|-------------|--------|
| F1 | Natural-language → page edit, no code shown to user | §1, §6 |
| F2 | Agent inspects the live DOM and plans a scoped change | §4 |
| F3 | Enrich with web-searched data when the page lacks it | §4, §5.1 |
| F4 | Apply edits to HTML/CSS/JS locally (view-only, private) | §4 |
| F5 | Re-prompt / refine loop | §6 |
| F6 | Graceful refusal when a request is not legitimately satisfiable | §6 |
| F7 | Persist augmentations across click-through + back-navigation; optional return-visit persistence | §7 |
| F8 | Augment **interactions**, not just content (grocery-list use case) | §5.2 |
| F9 | Accessibility / simplification mode | §5.3 |

**Non-functional requirements**

- **Surgical, not sweeping** — minimal additive diffs; never silently rewrite the whole UI (§9).
- **Reliable enough to demo live** — the rental-car flow must work on stage every time.
- **Private & non-destructive** — changes affect only this user's view; original page untouched.
- **Secure** — we are injecting AI-generated changes into arbitrary, untrusted pages (see §8).

**The guiding constraint (the product's soul).** The agent may only do what the *user could do
themselves, just without the effort*: reorganize and augment information that is **on the page** or
**obtainable via search**. It is not a backend that invents data. This single principle drives the
guardrails, the refusal behavior, and the security model.

---

## 2. Platform reality that shapes everything (research findings)

Before choosing an architecture, three platform facts (verified against current 2026 docs) constrain
the design. **The first one is decisive.**

### 2.1 Manifest V3 forbids running arbitrary generated code in extension contexts ⚠️

This is the single most important finding. In MV3:

- `eval()`, `new Function()`, and string-based `executeScript({code})` are **blocked** in extension
  pages and the service worker. The `script-src` CSP for `extension_pages` may only be
  `'self'`, `'none'`, `'wasm-unsafe-eval'` — you **cannot** add `'unsafe-eval'`.
- `chrome.scripting.executeScript` only accepts a **packaged file** or a **referenced function**
  (serialized at call time) — *not* an arbitrary string of model-generated JS.
- Escape hatches that *do* exist:
  - **`chrome.userScripts` API** — the MV3-sanctioned "Tampermonkey" path: it can execute
    arbitrary code **strings** in a separate `USER_SCRIPT` world with its own CSP. This is the
    legitimate way to run model-generated JS, behind a permission.
  - **Sandboxed iframe** — `eval`/`new Function` are allowed, *but* it has **no DOM access** to the
    host page and no extension APIs (good for running logic that returns data/ops, not for touching
    the page directly).

> **Why this matters:** The naive design — "ask the LLM for JavaScript and `eval` it on the page" —
> is essentially fighting the platform. MV3 actively pushes us toward **emitting structured data the
> extension's own audited code interprets**, with code-execution as a guarded, opt-in escape hatch.
> This constraint is a *feature*: it's also the safest, most reliable, most persistable design.

### 2.2 The Side Panel is the right home for the UI (and the agent)

`chrome.sidePanel` (Chrome 114+) gives a persistent companion UI that **stays open across tab
navigation**, has access to all extension APIs, and is a **real, long-lived extension page**.

> **Why this matters:** MV3 service workers are ephemeral (terminated after ~30s idle), which is
> hostile to multi-step agent loops. The side panel page is *not* ephemeral — so we host the
> **orchestrator/agent loop in the side panel page** and use the service worker only as a thin event
> router. This sidesteps the SW-lifetime problem entirely.

### 2.3 There are two tiers of AI available — use both

- **Cloud frontier model** (Claude-class, per the proposal; reachable via Anthropic API or Azure AI
  Foundry given the Microsoft context). Strong at planning + one-shotting UI/structured output.
- **On-device `Prompt API` (Gemini Nano)** — available to Chrome **extensions**, runs locally, free,
  private, offline, supports **JSON-schema structured output**. *But* it's a small model, gated by
  hardware (~22 GB storage, >4 GB VRAM or 16 GB RAM), with a small context window.

> **Why this matters:** Don't pick one. Use a **tiered model strategy**: the frontier model does the
> heavy generation; on-device Nano handles cheap, private, fast sub-tasks (intent routing,
> feasibility/refusal pre-check, PII/sensitive-page detection, short summarization) and acts as an
> offline fallback. This lowers cost/latency and improves privacy.

### 2.4 Data augmentation / web search

The standalone Bing Search API was retired (2025); the current Microsoft-aligned path is
**"Grounding with Bing Search"** in Azure AI Foundry Agent Service (or any search tool behind our
gateway). Retrieval is a **sub-agent**: formulate queries → search → extract structured answers →
build a typed table keyed by each item's identifier, with provenance and "unknown" for misses.

### 2.5 Prior art (this is feasible, and others validate the shape)

- **Arc Boosts** (The Browser Company) — users restyle/modify sites with CSS/JS. Augment is the
  *AI-authored, natural-language* version of this.
- **Tampermonkey / Greasemonkey / Stylus** — the manual userscript/userstyle ecosystem; proves the
  injection model and motivates the `userScripts` escape hatch and the future Marketplace.
- **Readability.js** (Mozilla) — battle-tested DOM distillation; informs our context extractor.
- **"Set-of-marks" / ref-tagged web agents** — modern agents address DOM nodes by injected stable
  handles; we adopt this for precise, resilient targeting.

---

## 3. The central design decision: how AI output becomes DOM changes

Everything hinges on this. Three candidate models, evaluated against MV3 reality, reliability,
security, and persistability:

| Approach | Expressiveness | MV3 fit | Safety | Persistable | Demo reliability |
|----------|---------------|---------|--------|-------------|------------------|
| **A. Structured Augmentation Plan (JSON DSL) + packaged interpreter** | Bounded by op set | Native (no eval) | High (bounded ops) | Excellent (store JSON) | High |
| **B. Raw LLM-generated JS executed on page** | Unlimited | Needs `userScripts`; fragile via MAIN-world CSP | Low (full DOM access, exfiltration) | Poor (opaque code) | Medium |
| **C. Hybrid: declarative-first, guarded script escape hatch** | High | Native + opt-in `userScripts` | High (default safe; code is gated) | Excellent | High |

### Decision: **C — Declarative-first with a guarded escape hatch.**

- **Primary path (covers ~80% incl. the whole car demo): a structured _Augmentation Plan_** — the
  LLM emits **data** describing operations (annotate-each-item, set-style, hide, reorder, add-panel,
  simplify), which our **own audited "Augment Runtime"** interprets using normal DOM APIs in the
  content-script isolated world. No `eval`, no CSP fight, fully deterministic, trivially reversible,
  trivially persistable.
- **Escape hatch (for open-ended behavior like the grocery-list interactions): a guarded _Behavior
  Module_** — model-generated JS run via the **`chrome.userScripts`** sandbox against a
  **capability-limited API**, only after validation + (for risky changes) preview, and only on
  allow-listed sites.

**Why this is the right call**

- It honors the proposal's "surgical, additive, no full-UI-rewrites" principle *by construction*,
  not just by prompt-wishing.
- It's the design MV3 is nudging us toward anyway — we get safety and platform-fit for free.
- It gives judges a strong story: *"We don't blindly run AI code on your bank page. We compile intent
  into safe, reviewable operations, with a sandboxed escape hatch for advanced cases."*
- The DSL doubles as the **persistence format** (§6) and the future **Marketplace artifact** (§11).

> The risk of Approach A — "the op set is too limiting" — is mitigated because the common,
> high-value patterns (per-item enrichment, styling, simplification, hide/reorder, summary panels)
> are *exactly* what a small, well-chosen op vocabulary expresses. Anything beyond it falls through
> to the escape hatch.

---

## 4. System architecture

```mermaid
flowchart TB
  subgraph Browser
    subgraph Ext["Augment Extension (MV3)"]
      SP["Side Panel UI (React)\nChat · Preview · History · Settings"]
      ORC["Orchestrator / Agent Core\nplan → retrieve → generate → validate"]
      SW["Service Worker\nevent routing · userScripts reg · lifecycle"]
      CS["Content Script + Augment Runtime\n(isolated world)"]
      SBX["Sandbox Executor\nuserScripts USER_SCRIPT world / sandboxed iframe"]
      DB[("IndexedDB + chrome.storage\naugmentations · data cache · policy")]
    end
    PAGE["Active Web Page DOM"]
  end

  subgraph Cloud["External — behind AgentGateway seam"]
    BE["(Optional) Backend Proxy\nsecrets · tools · evals · Marketplace"]
    LLM["Frontier LLM\nClaude-class / Azure AI Foundry"]
    SEARCH["Web grounding / search\nGrounding with Bing"]
  end

  ODA["On-device AI\nPrompt API / Gemini Nano"]

  SP <--> ORC
  ORC <--> SW
  SW <--> CS
  CS <--> PAGE
  CS <--> SBX
  SBX --> PAGE
  ORC <--> DB
  CS <--> DB
  ORC <--> ODA
  ORC -->|AgentGateway| BE
  BE --> LLM
  BE --> SEARCH
  ORC -. direct calls in demo mode .-> LLM
  ORC -. direct calls in demo mode .-> SEARCH
```

### Component responsibilities

1. **Side Panel UI (React).** Chat, streaming status ("inspecting page… looking up MPG… applying…"),
   change **preview + undo/reset**, history of augmentations for this page, persistence toggle,
   settings (keys/provider/site policy).
2. **Orchestrator / Agent Core** (hosted in the side-panel page; see §2.2). Runs the agent loop and
   routes model/tool calls through a single **`AgentGateway`** interface.
3. **Service Worker.** Thin event hub: action/side-panel wiring, message routing between panel and
   content scripts, `userScripts` registration, alarms, lifecycle.
4. **Content Script + Augment Runtime** (isolated world). Context extraction, ref-tagging, repeating-
   structure detection, **interpretation of Augmentation Plans**, reversible transactions/undo, and
   persistence re-application on load.
5. **Sandbox Executor.** Runs guarded **Behavior Modules** (the escape hatch) via `userScripts`
   against a capability-limited DOM/event API.
6. **Storage.** IndexedDB (augmentations, data cache) + `chrome.storage` (settings, site policy).
7. **(Optional) Backend Proxy.** Secret broker, agent logic, search/grounding, evals, and the future
   Marketplace API — introduced behind the `AgentGateway` seam without touching the rest of the system.

### Where does the agent run? (compute placement)

| Option | Pros | Cons | Verdict |
|--------|------|------|---------|
| **Side-panel-hosted, provider calls direct** | No backend to deploy; fast to build; long-lived page | Keys on client (demo-acceptable); CORS/rate-limit | **Hackathon MVP** |
| **Thin backend proxy** | Secrets server-side; iterate agent without re-publishing; server tools; Marketplace foundation | Hosting friction; extra hop | **Productionization** |

**Decision:** Build the MVP **side-panel-hosted with direct provider calls**, but put every external
call behind a narrow **`AgentGateway`** so a backend can be slotted in later with zero changes
elsewhere. Keys for the demo live in `chrome.storage.session`, never exposed to content scripts or
untrusted page code.

---

## 5. The augmentation pipeline (end-to-end)

```mermaid
sequenceDiagram
  actor U as User
  participant SP as Side Panel
  participant OR as Orchestrator
  participant CS as Content Script
  participant AI as LLM
  participant WS as Web Search
  participant RT as Augment Runtime
  participant DB as IndexedDB

  U->>SP: "Add fuel economy to each car"
  SP->>OR: prompt + request tab context
  OR->>CS: extract distilled, ref-tagged DOM
  CS-->>OR: simplified tree + detected collection (car cards)
  OR->>AI: PLAN(prompt, context)
  AI-->>OR: intent = enrich-collection; key = model; needs MPG
  OR->>WS: RETRIEVE MPG per model
  WS-->>OR: rows (model → mpg, unit, source)
  OR->>AI: GENERATE Augmentation Plan (structured / JSON schema)
  AI-->>OR: Augmentation Plan (JSON DSL)
  OR->>OR: VALIDATE (schema · selectors exist · policy · budget)
  OR->>RT: APPLY plan
  RT->>CS: resolve refs + inject fields (reversible txn)
  RT-->>SP: applied + preview/undo
  OR->>DB: PERSIST plan + data + provenance + page fingerprint
  U->>SP: re-prompt to refine → loop
```

**Stage detail**

1. **Extract & distill.** Strip scripts/styles/comments/hidden nodes; collapse whitespace; truncate
   long text; keep semantic attributes (id, role, aria-*, data-*, headings, key classes). Inject
   short stable handles (`data-aug-ref="r17"`) so the model can address nodes precisely and we can
   resolve them deterministically. Token-budget the result; optionally attach a screenshot for vision
   models.
2. **Detect repetition (first-class subsystem).** Find repeating sibling structures (lists of cards)
   via structural similarity/hashing → expose them as **collections** with a representative template
   + a per-item key field (e.g., the car title). *This is the linchpin of "add X to each item."*
3. **Plan.** Frontier model classifies intent (content-enrich / style / simplify / interaction /
   refuse), identifies target collection/elements, and determines which data is missing.
4. **Retrieve (if needed).** Per-item search → structured rows with provenance; cache results;
   **"unknown" on miss, never hallucinate** (enforces the guiding constraint).
5. **Generate.** Model emits an **Augmentation Plan** (structured output / JSON schema) — or, for the
   escape hatch, a **Behavior Module**.
6. **Validate.** Schema-check the plan; confirm selectors resolve; enforce site policy and an op
   budget; scan for forbidden targets (password/payment fields) and exfiltration patterns.
7. **Apply.** Runtime resolves refs and applies ops **idempotently and reversibly**, namespacing all
   injected nodes/styles (shadow DOM or a unique prefix) so changes are isolatable and removable.
8. **Persist & feedback.** Store the plan; stream result + preview/undo to the panel; await re-prompt.

### The Augmentation Plan DSL (illustrative, for the car demo)

```jsonc
{
  "version": 1,
  "intent": "enrich-collection",
  "summary": "Add EPA combined fuel economy to each rental car card.",
  "target": {
    "collectionRef": "r12",                      // resolved from ref-tagged DOM
    "itemSelector": ".car-card",
    "itemKey": { "fromSelector": ".car-title", "as": "model" }
  },
  "data": {
    "source": "web-search",
    "schema": { "model": "string", "mpgCombined": "number", "unit": "string", "source": "url" },
    "rows": [
      { "model": "Nissan Sentra", "mpgCombined": 34, "unit": "mpg", "source": "https://…" },
      { "model": "Toyota RAV4",   "mpgCombined": 30, "unit": "mpg", "source": "https://…" }
    ],
    "onMissing": "label-unknown"
  },
  "render": {
    "op": "appendChild",
    "template": "<div class='aug-field'><span class='aug-label'>Fuel economy</span><span class='aug-value'>{{mpgCombined}} {{unit}} combined</span></div>",
    "style": { "scope": "shadow", "css": ".aug-field{display:flex;gap:.5rem;font-weight:600}" }
  },
  "reversible": true,
  "provenance": { "prompt": "Add fuel economy…", "model": "…", "createdAt": "…" }
}
```

A small **op vocabulary** covers the proposal's use cases:
`enrich-collection` · `annotate-element` · `set-style` / `inject-css` · `hide` · `reorder` ·
`add-panel` (summary/aggregate) · `simplify` (accessibility) · `attach-behavior` (→ escape hatch).

---

## 6. Data & persistence model

**Store:** IndexedDB, keyed by a **URL signature** (normalized origin + path), with a **DOM
fingerprint** to detect when a page changed too much to safely re-apply.

```
Augmentation {
  id, urlSignature, domFingerprint,
  prompts[], plan (JSON DSL), dataTable, provenance,
  persistenceTier, createdAt, updatedAt
}
DataCacheEntry { key (e.g. "mpg:Toyota RAV4"), value, source, fetchedAt, ttl }
SitePolicy { origin, mode: allow | block | ask }
```

**Persistence tiers** (the proposal explicitly wants click-through + back-navigation to survive):

| Tier | Lifetime | Default |
|------|----------|---------|
| Session-only | Until tab/page truly unloads | — |
| **Until-I-leave** | Survives click-through + back-button to this URL | **✅ default** |
| Always-on | Re-applies on every return visit to this URL | opt-in |
| Off | Vanishes on refresh | opt-in |

**Re-application on load:** the content script looks up matching augmentations, checks the DOM
fingerprint, and re-applies the plan (re-resolving selectors). If resolution fails (page changed),
**degrade gracefully** — notify and offer one-click re-run rather than breaking the page. We store
the **plan (data)**, not opaque code, so re-application stays inspectable and safe.

---

## 7. Guardrails (keeping edits surgical)

A layered system so scoping is enforced, not merely requested:

1. **Augment policy file** — a `copilot-instructions.md`-style ruleset: prefer additive/minimal
   diffs; never restructure the whole page; never touch forms/auth/payment; preserve layout.
2. **Capability model** — the runtime simply *cannot* do disallowed things (no ad-hoc network from
   injected behavior except via a brokered allow-listed fetch; no access to password fields).
   Guardrails by construction.
3. **Validator** — static checks on every plan/module before applying (selectors exist, op budget,
   forbidden targets, exfiltration patterns).
4. **Preview + undo** — risky/large changes preview first; **undo/reset always available**.
5. **Site policy** — block/allow lists; auto-disable on sensitive origins.

> Core principle from the proposal, now enforceable: *the result is only as good as the prompt* — so
> we pair strong default prompts/templates with a guardrail layer that keeps edits surgical.

---

## 8. Security & privacy model (we are injecting AI output into untrusted pages)

This deserves first-class attention; the proposal under-specifies it and it's where this class of
product most often goes wrong.

| Threat | Mitigation |
|--------|------------|
| **Prompt injection from page content** — a malicious page embeds text that hijacks the agent | Treat **all page text + search results as untrusted data, never instructions**. Strong delimiting + instruction hierarchy; on-device pre-filter flags injection; page-derived text can never expand agent capabilities. *(General practice: stay alert to injection in any tool output.)* |
| **Generated-code exfiltration / DOM abuse** | Default to non-code structured ops; gate the code path behind `userScripts` sandbox + validator + **capability-limited API** + site allow-list; brokered, allow-listed network only |
| **Secret leakage** | Keys never reach content scripts or untrusted page code; prefer backend proxy; demo uses `chrome.storage.session` with minimal exposure |
| **Sensitive pages** (banking, health, gov, auth) | Auto-disable; never capture or transmit DOM from these; redact PII on-device before any cloud call |
| **Over-broad permissions** | Least privilege: prefer **`activeTab` + `scripting`** over broad `host_permissions`; request `userScripts` only when the escape hatch is enabled |
| **Data minimization** | Send **distilled** DOM, not the full page; redact input values; explicit user action gates each cloud call |

**Privacy posture:** changes are local to the user's view; page content is sent to a model **only on
an explicit augment action**, distilled and PII-scrubbed; on-device AI keeps eligible tasks entirely
local.

---

## 9. Recommended tech stack

| Concern | Choice | Why |
|--------|--------|-----|
| Platform | **Manifest V3**, TypeScript | Required; types tame the message-passing surface |
| UI | **React + Vite** (e.g. `@crxjs/vite-plugin`), Tailwind | Fast iteration; side-panel friendly |
| Messaging | Typed message bus over `chrome.runtime` (optionally Comlink) | Safe panel ⇄ SW ⇄ content-script RPC |
| Storage | **IndexedDB** via `idb` | Right tool for plan payloads (cookies too small — per proposal) |
| AI | Provider SDK behind **`AgentGateway`**; **structured outputs / JSON schema**; optional **Prompt API** on-device | Tiered model strategy; swappable provider |
| Search | **Grounding with Bing** (Azure AI Foundry) or a search tool, behind the gateway | Microsoft-aligned; provenance-friendly |
| Validation | **zod** schema for the Augmentation Plan DSL | Validator + persisted-format contract |

---

## 10. Build phases (hackathon-friendly)

| Phase | Deliverable | Proves |
|------|-------------|--------|
| **0 — Skeleton** | MV3 + side panel + content script + typed messaging + read/echo DOM | Plumbing works |
| **1 — Declarative core** | Augmentation Plan DSL + runtime for `enrich-collection`/`set-style`/`simplify`; one cloud model with structured output; car demo using **on-page** data | The core mechanic |
| **2 — Retrieval** | Search sub-agent → per-item MPG enrichment + data cache | The "web-augmented" wow |
| **3 — Persistence** | IndexedDB + re-apply lifecycle (survive click-through/back) | §7 of proposal |
| **4 — Guardrails** | Validator + undo/preview + sensitive-site policy | Surgical + safe |
| **5 — Stretch** | `userScripts` behavior escape hatch (grocery list) · on-device pre-filters · Marketplace stub | Breadth + future |

**Recommendation:** go **deep on the rental-car flow (Phases 0–3)** before breadth. A flawless,
visual, relatable demo beats three shaky ones. Keep a **controlled demo page** as a reliability
fallback alongside one real third-party site (real sites bring CSP + DOM volatility).

---

## 11. Future: the Marketplace (why the DSL choice pays off)

Because augmentations are **declarative JSON plans** (not opaque code), they are naturally
**shareable, inspectable, and composable** — exactly what a Marketplace needs. A user builds a Flipp
augment, publishes the plan, and others import it. The validator + capability model that keep *our*
edits safe also make **third-party** augments safe to install. The escape-hatch Behavior Modules
would need stricter review/signing before they're shareable.

---

## 12. Risks (expanded from proposal §9)

| Risk | Mitigation |
|------|------------|
| LLM breaks layout / "uncenters a div" | Declarative ops + namespaced/shadow-scoped injection + reversible txns + preview |
| Agent redoes the whole UI | Bounded op vocabulary + op budget + guardrail policy + validator |
| Quality depends on the prompt | Strong default prompts + templates/suggested actions; tiered models |
| **MV3 blocks dynamic code** | Structured-ops-first design; `userScripts` for the gated escape hatch |
| Real-site DOM volatility / CSP | Ref-tagging + graceful re-apply degradation; controlled demo page as fallback |
| SW ephemerality kills long loops | Host orchestrator in the **side-panel page**, not the SW |
| Prompt injection from pages | Untrusted-data handling + on-device pre-filter (see §8) |
| Storage volume | IndexedDB (per proposal) |

---

## 13. Open questions / decisions needed before building

1. **Target browser:** Chrome-only (simplest; full side panel + `userScripts`), Edge (same engine,
   Microsoft-aligned), or cross-browser? *Recommendation: Chrome/Edge (Chromium) for the hackathon.*
2. **Model + credits:** Does the hackathon provide Azure AI Foundry / Anthropic credits? This decides
   provider and whether a backend proxy is worth standing up.
3. **Backend or client-only** for the demo? *Recommendation: client-only MVP behind `AgentGateway`,
   backend as productionization.*
4. **Demo surface:** controlled demo page (reliable) vs. a real rental site (impressive, riskier)?
   *Recommendation: both, with the controlled page as the safety net.*
5. **Scope priority:** go deep on the car flow, or cover all three use cases? *Recommendation: deep.*
6. **Escape hatch in scope?** Is the `userScripts` Behavior Module needed for the demo (grocery list)
   or a stretch goal? *Recommendation: stretch.*

---

### TL;DR

Build a **Manifest-V3 Chromium extension** with a **side-panel-hosted agent** that distills + ref-tags
the page, **plans** a scoped change, **retrieves** missing data via search, and emits a **structured
Augmentation Plan (JSON DSL)** that our **own audited runtime** applies — reversibly, privately, and
persistently via IndexedDB. Reserve **model-generated JavaScript** for a **guarded `userScripts`
escape hatch**. This is reliable, secure, MV3-native, and sets up the Marketplace — and it directly
honors the proposal's principle of *surgical, additive, do-only-what-the-user-could-do* edits.
