# Augment — Vibecoding for Browser Users

> An AI browser agent that edits the HTML/CSS/JS of any page you visit, so you can reshape the web with a prompt instead of code.

**Event:** Microsoft Intern Hackathon Week
**Status:** Proposal / Draft
**Working title:** *Augment* (placeholder)

---

## 1. Overview

**Augment** is a browser extension that lets anyone modify the web page they're currently
looking at using plain natural language. The user types what they want ("show me the fuel
economy of each car"), and an AI agent rewrites the page's HTML/CSS/JS in the background to
make it happen — pulling in outside data via web search when the page doesn't already have it.

The user never sees code. They describe an outcome, the agent produces it, and they can
re-prompt to refine the result. It's **vibecoding, one layer abstracted**: instead of
software engineers vibecoding apps, everyday browser users get to vibecode the pages they're
already on.

---

## 2. Motivation

Today, when you want information that *isn't* on a page, you break your flow: you copy text
into ChatGPT, open new tabs, search around, and mentally stitch the answer back to what you
were looking at.

We want that augmentation to happen **in place**. The page you're on should be able to become
the page you *wish* you had — without waiting for the site owner to build the feature, and
without you needing any technical skill.

The guiding constraint: **the agent can only do things the user could do themselves, just
without the effort.** It augments and reorganizes information that is available (on the page
or via search); it is not a magic backend that invents data it cannot obtain.

---

## 3. Inspiration

The idea was sparked by Apple's WWDC 2026 Safari announcements and the broader shift toward
AI-native browsing. If browsers are becoming intelligent surfaces, the natural next step is
letting users *direct* that intelligence at the page in front of them.

---

## 4. How It Works

1. **You're on a page** (e.g., a rental-car listing site).
2. **You open Augment** and type a prompt: *"Add the fuel economy to each car."*
3. **The agent plans the change** — it inspects the page's DOM and decides what to modify.
4. **It gathers missing data** using its own knowledge plus web/Google search when needed
   (e.g., looking up MPG for each listed model).
5. **It edits the page** by injecting/altering HTML, CSS, and JS directly in your browser.
6. **You see the result instantly.** If it's wrong, you re-prompt to refine it.
7. **The agent refuses** requests it genuinely cannot fulfill, rather than hallucinating.

Changes are **local and private** — they affect only your view of the page, never the live
site for anyone else. By default they disappear on refresh, with optional persistence (see
[§7](#7-persistence)).

---

## 5. Example Use Cases

### 5.1 Rental car fuel economy (primary demo)
Browsing a page of rental cars (Sentra, Jetta, RAV4, etc.), you ask Augment to surface the
**fuel economy** of each vehicle. The agent looks up the MPG/L-per-100km for each model and
injects it directly into every car card — turning a generic listing into a
decision-ready comparison.

### 5.2 Grocery list builder (Flipp)
On a flyer/deals site like Flipp, clicking an item **adds it to a running grocery list**,
automatically capturing extra context like **price and store**. The agent augments the page's
interactions, not just its content.

### 5.3 Accessibility & simplification
Ask Augment to **simplify a cluttered page**, increase contrast, strip distractions, or
restructure content for easier reading. This makes the web more navigable for users with
accessibility needs — a high-impact, broadly relatable application.

---

## 6. Key Features

- **Natural-language page editing** — describe the outcome, get the result; no code shown.
- **Background generation** — the agent writes and applies the code invisibly.
- **Re-prompting loop** — iterate until the page is right.
- **Web-augmented data** — fills gaps using LLM knowledge + live search.
- **Graceful refusal** — declines requests it can't legitimately satisfy.
- **Private & non-destructive** — changes are visible only to you and never touch the source site.

---

## 7. Persistence

By default, augmentations vanish on refresh. But users will often click into a result and
**back-navigate**, expecting their changes to still be there.

- **Goal:** persist augmentations at least until the user leaves the page (surviving
  click-through and back-button navigation).
- **Approach:** store applied augmentations in **IndexedDB** rather than cookies — cookies are
  too small and awkward for storing page-modification payloads.
- **Optional:** longer-term persistence so a user's augmentations re-apply on return visits.

---

## 8. Technical Architecture

| Layer | Approach |
|-------|----------|
| **Delivery** | Browser/Chrome extension with access to the active tab's page |
| **Agent** | LLM (e.g., Claude-class models, which can one-shot solid UI) that plans and generates DOM edits |
| **Data fetching** | LLM knowledge + web/Google search for information not present on the page |
| **Page modification** | Programmatic edits to the page's HTML/CSS/JS (DOM injection & manipulation) |
| **Persistence** | IndexedDB for storing and re-applying augmentations |
| **Guardrails** | A `copilot-instructions.md`-style ruleset telling the agent what it may and may not touch |

---

## 9. Risks & Mitigations

| Risk | Mitigation |
|------|------------|
| **LLM accuracy when editing the DOM** — especially JavaScript; it could "uncenter a div" or break layout | Constrain scope of edits; prefer additive/targeted changes; validate before applying |
| **Agent redoes the whole UI** instead of the one requested change | Prompt engineering + a guardrail instructions file scoping allowed changes; favor minimal diffs |
| **Quality depends heavily on the prompt** | Provide strong, detailed prompts during the demo; offer templates/suggestions to guide users |
| **Storage volume** | Use IndexedDB instead of cookies |
| **Chrome extension dev friction** | Accept as a known cost; keep the extension thin and push logic into the agent layer |

> Core principle: *the result is only as good as the prompt.* A well-scoped instructions file
> plus detailed prompting keeps edits surgical rather than sweeping.

---

## 10. Future Milestones

- **Augment Marketplace** — a store where users publish the augments they create, and others
  download/import them into their own browser. For example, build an augment for Flipp, share
  it on the marketplace, and let anyone install it into their own Flipp experience.
- **Shareable, composable augments** — augments become reusable community assets, not one-offs.
- **Deeper interaction rewrites** — beyond content, augmenting click and event behavior
  (as in the grocery-list use case).

---

## 11. Why It Resonates

- **Accessibility angle** — simplifying and restructuring pages on demand is genuinely
  empowering and judge-friendly.
- **Universally relatable** — everyone has wished a web page showed *one more thing*.
- **Demo-able** — the rental-car fuel-economy flow is concrete, visual, and immediately
  understandable.
- **A product we'd actually use** — built for real daily browsing, not just the stage.

---

## 12. Open Questions

- How reliably can an LLM modify live HTML/CSS/JS in-browser — particularly the JS behavior?
- What's the right guardrail format to keep edits scoped and prevent full-UI rewrites?
- What exactly should persist, and for how long, before an augmentation is cleared?
- Will the hackathon provide model credits for the agent?

---

