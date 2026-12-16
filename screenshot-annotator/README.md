# Palikkashot

A browser extension (Chrome and Firefox, Manifest V3) for documentation screenshots that stay
useful after the UI changes.

Press **Alt+Shift+S** (or click the toolbar icon). The page is **snapshotted**: a self-contained
copy with all styles inlined appears over the real page. All further work happens on that copy,
so the live page is never modified.

- **Annotate**: rectangle, ellipse, arrow, text label, numbered LEGO-brick steps, highlighter,
  spotlight. Ctrl/⌘+click wraps an element, points an arrow at it, or frames it.
- **Simplify**: turn detail into abstraction, so a screenshot does not go stale with every
  copy or data change. The filters are *Wireframe* (preset), *Skeleton text* (each line becomes a
  bar and the layout is kept), *Lorem text*, *Placeholder media*, *Mute*, *Focus* and *Flat*.
  Elements marked with **Keep (K)** stay fully detailed, so you can wireframe everything except
  the widget the doc is about.
- **Privacy**:
  - *Find personal data* detects emails, phone numbers, Finnish HETU (checksum-validated), IBAN
    (mod-97), card numbers (Luhn), IPs, URLs with tokens, sensitive form fields, and names in
    "user/author/profile" contexts. *Fake all* replaces each with **realistic fake data** of the
    same shape. Fakes are seeded by the original value, so the same person gets the same fake
    name everywhere and on every re-capture.
  - *Anonymize (P)*: click any text or field to swap it for fake data.
  - *Redact (X)*: solid, pixelate or blur. The effect is burned into the exported pixels after
    the detail has been destroyed, so it cannot be reversed, and SVG exports contain the page
    only as pixels.
  - *Hide (D)* removes an element from the shot; *Edit (E)* rewrites a label.
- **Output**:
  - Copy to clipboard (Ctrl+C), PNG (Ctrl+S) or SVG (Ctrl+Shift+S), where annotations stay vectors.
  - Fixed scale (1×/2×/3×) regardless of display DPR, fixed frame sizes (1280×800, …), and an
    optional padded, rounded, shadowed border.
  - Full-page shots render in one pass: no scroll stitching and no duplicated sticky headers.
- **Recipes**: *Save ▸ Save recipe* stores the URL, viewport, filters, privacy operations and
  annotations, **anchored to elements** (test id, id, role and accessible name, then a CSS path),
  not to pixels. Replaying a recipe after a UI change puts the callout back on the right button,
  even if the button moved.
- **Retake**: interact with the live page (open a menu, fill a form), snapshot again, and every
  annotation is re-anchored.
- Annotations are remembered per page; reopening offers to restore the last setup.

Press `?` in the stage for all shortcuts. Tool letters only work while the stage is open, and
key presses never reach the page underneath.

## Regenerating screenshots headless

```sh
make shots R=docs/shots                                    # *.recipe.json → *.png next to each recipe
make shots R=docs/shots ARGS="--base-url http://localhost:1234 --format svg --strict"
```

`runner/palikkashot_run.py` loads each recipe's URL in headless Chromium, injects the same engine
the extension uses, and writes the image. `--strict` fails when an anchored element is missing.
That is useful in CI to notice that a doc screenshot needs attention.

## Layout

| Path | Purpose |
|---|---|
| `engine/` | Pure engine, with no extension APIs, injectable into any page: `snapshot` (clone + style inlining), `filters`, `anonymize`, `annotations`, `render` (foreignObject → canvas, redaction burn-in, SVG), `anchor`, `recipe` |
| `ui/` | The stage: shadow-root overlay, dock, tools, menus (`stage.js`), icons, content entry (`main.js`) |
| `platform.js` | The only content-side file that touches `chrome.*`/`browser.*`; falls back to web APIs in tests |
| `background.js` | Injection on demand, `captureVisibleTab`, cross-origin asset fetch, downloads |
| `runner/` | Headless recipe runner |
| `tests/` | `unittest` + Playwright suites and fixtures |

## Development

```sh
make test          # all suites in headless Chromium (playwright-python, from nixpkgs)
make lint          # web-ext lint
make dist          # web-ext-artifacts/palikkashot-<v>.xpi and -chrome.zip
```

- Chrome: `chrome://extensions` → Developer mode → *Load unpacked* → this folder.
- Firefox (140+): `about:debugging` → *This Firefox* → *Load Temporary Add-on* → `manifest.json`.

The tests drive the engine directly (snapshot fidelity is compared with a real screenshot, at
under 2% differing pixels), the stage with mouse and keyboard, and the real unpacked extension
end to end (clipboard, downloads, cross-origin assets). Every engine and stage test also checks
that the live page's DOM, form values and scroll positions are unchanged.

Known limits:
- Cross-origin iframes, and canvases or videos that cannot be read back, become a "photo patch"
  from the visible viewport, or a hatched placeholder when they are off-screen.
- Fixed elements are frozen where they were at snapshot time.
- Firefox is covered by `web-ext lint` and manual testing only, because Playwright's Firefox
  cannot load extensions.
