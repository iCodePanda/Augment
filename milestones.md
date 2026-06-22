# Augment — Project Milestones

---

## Milestone 1: Basic Extension + HTML/CSS Editing

- Set up Chrome extension scaffolding (manifest v3, content script, popup UI)
- Build the prompt input UI (sidebar or popup)
- Connect to LLM API from the background service worker
- Agent reads the page DOM and generates HTML/CSS edits
- Inject edits into the active page
- Demo: simple visual changes (hide elements, restyle, add text)

---

## Milestone 2: Data Augmentation via Web Search

- Integrate web/Google search for information not on the page
- Agent plans what data is missing and fetches it
- Inject fetched data into the page (e.g., fuel economy on car cards)
- Demo: rental car fuel economy use case

---

## Milestone 3: Re-prompting & Refinement Loop

- Allow follow-up prompts to iterate on changes
- Agent tracks what it previously modified
- Undo / reset augmentations
- Graceful refusal when request can't be fulfilled

---

## Milestone 4: JavaScript Editing

- Agent can inject/modify JS behavior on the page
- Handle event listeners, click handlers, dynamic interactions
- Demo: grocery list builder (clicking items adds to a list)

---

## Milestone 5: Persistence

- Store augmentations in IndexedDB
- Survive back-button / click-through navigation
- Optional: re-apply augmentations on return visits
- Clear/manage stored augmentations

---

## Milestone 6: Polish & Stretch Goals

- Accessibility / simplification use case
- Guardrails & scoping (prevent full-UI rewrites)
- Shareable / exportable augments
- Augment Marketplace concept
