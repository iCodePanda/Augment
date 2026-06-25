## Dark mode prompt is still not perfect
- Currently we don't invert the colour of images (which is ok for most images), but for logos, we might need to invert (if the logo has dark text (like wikipedia))
![alt text](mdimages/darkWiki.png)
- Some of the radio buttons are still bad when converted to dark mode
![alt text](mdimages/darkRadio.png)

## Possible enhancements — giving the model more page context
The model currently only sees a text outline of the DOM (no pixels, icons, or content behind
clicks). These would let it understand pages it currently can't (e.g. the SIXT seats-vs-luggage
icons, which are unlabeled and invisible to a text-only model — currently hardcoded by pill order
in the system prompt as a temporary demo hack).

- **Background card-click exploration.** When a card links to a detail page, open that URL in a
  background tab (`chrome.tabs.create({ active: false })`), inject the content script, serialize
  the detail page to pull richer specs (seats, bags, doors, transmission…), then close the tab.
  Mirrors what the user could do by clicking in. Costs: needs each card's detail URL (simulate
  clicks if navigation is JS-only), per-card latency, SPA render waits, orchestration + cleanup.
- **Visual screenshot → vision model.** Capture the page with `chrome.tabs.captureVisibleTab()`
  and feed the image to a vision-capable model alongside (or instead of) the outline, so it can
  read visual-only info — including which number sits next to a passenger icon vs a luggage icon.
  Generalizes beyond any single site. Costs: vision tokens, viewport-only (scroll + stitch for the
  full page), pipeline is text-only today so this is a real addition.
- **Give unlabeled SVGs meaning via classification.** When an `<svg>` has no `aria-label`/`title`/
  `<title>` to extract, render it to an image and pass it to a small image-classification model to
  derive a label (e.g. "passenger seat", "suitcase/luggage", "door"). Emit that synthetic label
  into the outline so the model can disambiguate adjacent values. Targets the exact gap behind the
  SIXT seats/luggage problem, without scraping or screenshots of the whole page.

