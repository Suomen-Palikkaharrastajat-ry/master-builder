# Palikkashot

A browser extension (Chrome and Firefox, Manifest V3) for documentation screenshots that stay
useful after the UI changes.

**Website, downloads and live demo:** https://suomen-palikkaharrastajat-ry.github.io/master-builder/
(try it without installing: https://suomen-palikkaharrastajat-ry.github.io/master-builder/demo/index.html).
**Docs with screenshots:** https://suomen-palikkaharrastajat-ry.github.io/master-builder/docs/index.html

Press **Alt+Shift+S** (or click the toolbar icon). The page is **snapshotted**: a self-contained
copy with all styles inlined appears over the real page. All further work happens on that copy,
so the live page is never modified.

- **Annotate**: rectangle, ellipse, arrow, text label, numbered LEGO-brick steps, highlighter,
  spotlight. Ctrl/⌘+click wraps an element, points an arrow at it, or frames it (the frame's padding stops
  short of neighbouring elements, so no sliver of the heading above ends up in the shot).
- **Zoom-in insets (M)**: magnify a small area (1.25×–4×) in a rounded or round bubble with a cone or line
  back to the source. The bubble is rendered again at the higher scale, not stretched, so text stays sharp in
  PNG and SVG (where it is an embedded image at full resolution). Redactions, Simplify filters and fake data
  apply inside the bubble too: a magnifier never shows what a redaction hides. The source is anchored to its
  element like other annotations, and the bubble keeps its offset. At most 8 per shot.
- **Simplify**: turn detail into abstraction, so a screenshot does not go stale with every
  copy or data change. The filters are *Wireframe* (preset), *Skeleton text* (each line becomes a
  bar and the layout is kept), *Lorem text*, *Placeholder media*, *Mute*, *Focus*, *Flat*,
  *Neutral data* and *Brand colours*. Elements marked with **Keep (K)** stay fully detailed, so you
  can wireframe everything except the widget the doc is about.
  - *Neutral data* (`engine/neutral.js`) replaces volatile values (dates and times in en/fi/ISO formats,
    relative times, counts, amounts, versions, hashes, IDs, names, emails, phones, avatars) with fixed demo
    values in the same format. Each value is seeded by its slot (nearest test id/id, kind of value, position
    there), never by the live value, so the shot does not change when the data does. Buttons, labels,
    headings, navigation, code, years and numbers in running text stay. Base date 2026-03-14
    (`options.neutral.date`, or `neutral.date` in a team style); *also inside Keep* is `options.neutral.inKeep`.
  - *Brand colours* (`engine/brand.js`) maps every inlined colour to the club palette (greys by lightness, colours
    by hue: brand dark, yellow, red, green), then gives each text WCAG AA contrast. Images and Keep elements keep
    their colours. A team style's `theme` sets another palette (`options.brand.palette` in a recipe).
  - *Crop to essentials* (`engine/crop.js`, recipe field `crop: { gap, pad, marker, edges }`) cuts horizontal
    bands between the Keep elements and annotations (redactions included) out of the rendered image, with a
    torn-edge or dots marker. It runs after redactions are burned in and never cuts through an annotation; the
    stage shows the bands as a hatched preview.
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
- **Setups (Q)**: one-click frame, scale, border, legend and filters: *Doc hero shot* (1280×800, 2×,
  shadow border), *Inline detail* (frame an element, 2×, no border), *Wireframe overview* (wireframe, then
  Keep), *Labelled steps* (legend, 2×, then numbered steps). *Save current as setup…* stores your own (in the
  extension's storage); × or Del deletes one. ↑/↓ move through menus, 1–9 applies a setup.
- **Team styles**: a JSON style file (palette, default colours and sizes, text label background, inset look,
  border, legend, shared setups) that a team keeps in its repo. *Colour & stroke ▸ Team style* imports it
  (file or paste), exports the current style, or restyles the current shot. The file is only parsed and
  validated, never run: colours must be `#RRGGBB`, numbers in range, otherwise the whole file is rejected
  with the JSON path of the problem; unknown keys are ignored with a warning. Schema:
  [`site/shots-styled/team-style.json`](site/shots-styled/team-style.json) and the docs page *Setups and team styles*.
- **Recipes**: *Save ▸ Save recipe* stores the URL, viewport, filters, privacy operations and
  annotations, **anchored to elements** (test id, id, role and accessible name, then a CSS path),
  not to pixels. Replaying a recipe after a UI change puts the callout back on the right button,
  even if the button moved.
- **Retake**: interact with the live page (open a menu, fill a form), snapshot again, and every
  annotation is re-anchored.
- **Record a guide**: press *Record* in the dock and use the live page normally. Every click on a
  button, link, checkbox or option, and every field you type into or select from, becomes a
  step. A step is a snapshot taken just before the click, with a numbered marker on the element,
  a frame around its container (or the viewport), and a draft instruction such as
  "Click **Save**" or "Type in **Email**". Typed text never appears in instructions, passwords
  are never read, and typed values are swapped for fake data in the screenshots (*Anonymize
  typed*, on by default). *Stop* (or the toolbar shortcut) opens the guide panel:
  - Edit, reorder or delete steps. Click a thumbnail to edit that step with every tool and its
    own undo history.
  - *Export folder* saves `Downloads/palikkashot/<guide>-<time>/guide.md`, `step-01.png`, and so
    on, plus optional recipes (each names its step marker in `guide: { step, of, markerId }`). *Copy Markdown*
    copies the guide text.
  - *Export GIF…* saves the whole guide as one animated GIF (`palikkashot/<guide>-<time>.gif`, `engine/animate.js`):
    every step at the same size (width 640, 800 or 1024 px; smaller steps are centred on a light background, never
    enlarged; at most 0.75× the width tall), without border or legend, for 1.5, 2.5 or 4 seconds, with a short
    expanding yellow ring around the step's marker and the instruction in a caption band (both optional). One global
    palette: exact when the frames have at most 255 colours, otherwise the club colours stay exact and the rest is
    reduced without dithering. Only the changed rectangle of each frame is stored. A progress bar shows the work;
    *Cancel* or Esc stops it.

  A recording covers one page, including navigation inside a single-page app. A full page load
  ends it, and the next time Palikkashot opens it says so.
- **Legend**: double-click a callout (or select it and press Enter) to give it a label. *Save ▸
  Copy legend* copies the labels as a numbered Markdown list. *Frame size ▸ Legend below image*
  draws them under the shot, in PNG and SVG. In a guide, the step marker's label is the step's
  instruction.
- **Annotate any image**: right-click the toolbar icon ▸ *Annotate an image…* (or right-click an image on a
  page ▸ *Annotate image with Palikkashot*) opens the image editor (`editor.html`). Paste a screenshot from
  anywhere (Ctrl/⌘+V), drop a file or choose one: PNG, JPEG, WebP, GIF, AVIF or BMP up to 16384 px per side and
  64 megapixels (no SVG). The same stage opens on the image, without the tools that need page elements
  (Simplify, anonymize, keep, hide, edit text, find personal data, Ctrl/⌘+click, retake, record). *Pixel density*
  (auto from a PNG's pHYs, or 1×/2×/3×) shows a 2× screenshot at half size; the output scale starts at the
  density, so the export keeps every original pixel. Transparent areas get a white background. Annotations are
  remembered for the last 30 images, keyed by the file's SHA-256 (never the pixels); *Save ▸ Save annotations*
  writes them as a recipe with `url: null` and `source: { kind: "image", … }`, which the headless runner reports
  as a failed recipe (there is no page to replay). The website has the same editor without installing anything:
  `demo/image.html`.
- Annotations are remembered per page (per image in the image editor); reopening offers to restore the last setup.

Press `?` in the stage for all shortcuts. `+` and `−` change the selected callout's number. Tool
letters only work while the stage is open, and key presses never reach the page underneath.
While a guide is recording, the stage is out of the way and the page gets every key and click.

Permissions: `activeTab` and `scripting` inject the stage when you open it (there is no always-on content
script), `<all_urls>` host access lets the background read cross-origin images and fonts for the copy and the
image editor, `storage` keeps settings, setups and remembered annotations, `downloads` and `clipboardWrite` save
and copy images, and `contextMenus` adds *Annotate an image…* to the toolbar icon's menu and *Annotate image with
Palikkashot* to images. Nothing is sent anywhere.

## Regenerating screenshots headless

```sh
make shots R=docs/shots                                    # *.recipe.json → *.png next to each recipe
make shots R=docs/shots ARGS="--base-url http://localhost:1234 --format svg --strict"
```

`runner/palikkashot_run.py` loads each recipe's URL in headless Chromium, injects the same engine
the extension uses, and writes the image. `--strict` fails when an anchored element is missing.
That is useful in CI to notice that a doc screenshot needs attention.

`--style team-style.json` applies a team style file to every recipe. Precedence:

| | `--style` | `--style --style-override` |
|---|---|---|
| Colours, stroke width, step and text size, text background, inset shape and connector, border (`frameStyle`), scale, legend | filled in where the recipe leaves them out (recipe values win; an explicit `"frameStyle": null` is a value) | the style wins |
| Inset zoom | filled in where missing | the recipe's zoom stays |
| Neutral data base date (`neutral.date`), Brand colours palette (`theme`) | filled in where the recipe leaves them out | the style wins |
| Positions, text, numbers, labels, anchors, frame, filters, privacy operations | never changed | never changed |
| Redaction styles | never changed | never changed |

An invalid style file exits 2 before any image is written; warnings (unknown keys) are printed once.

The runner finishes CSS animations and transitions instantly (end states, such as fade-ins, still apply) and hides text carets on the page (and emulates
reduced motion) before page scripts run, so a shot never catches an element mid-animation.
`--freeze-time 2025-01-01T12:00:00Z` also fixes `Date.now()` for pages that show dates or
"5 minutes ago".

### Variants: light, dark and other languages

One recipe can regenerate several images. The recipe lists them, and translations of callout labels and text
labels go in `i18n`, keyed by annotation id:

```json
"variants": {
  "schemes": ["light", "dark"],
  "langs": ["en", "fi"],
  "defaultLang": "en",
  "lang": { "mode": "query", "param": "lang" },
  "setup": { "dark": [{ "localStorage": "theme", "value": "dark" }] }
},
"i18n": { "fi": { "text": { "ann-1": "Valitse tapahtuma" }, "names": { "Sign up": "Ilmoittaudu" } } }
```

- **Files:** `name[.<lang>][.<scheme>].png`, with no part for the default language and for light: `name.png`,
  `name.dark.png`, `name.fi.png`, `name.fi.dark.png`. A recipe without `variants` writes `name.png` as before.
- **Colour scheme:** `prefers-color-scheme` is emulated. Dark images get a dark border (when the border has a
  background) and a dark legend.
- **Language:** `lang.mode` is `query` (`?lang=fi`), `path` (`/en/…` → `/fi/…`; `"prefixDefault": false` when
  the default has no prefix), `subdomain` (`en.` → `fi.`) or `locale` (same URL); `lang.urls` gives a URL per
  language. The browser locale and `Accept-Language` are set in every mode. `--base-url` applies after the rewrite.
- **Setup steps** for sites that switch theme or language themselves, per scheme or language: `localStorage`,
  `sessionStorage` and `cookie` (key and `value`), `htmlClass`, and `htmlAttr` (name and `value`; event handlers,
  `style`, `src` and links are refused). Recipes never carry code.
- **CLI:** `--schemes light,dark` and `--langs en,fi` replace the recipe's lists; `--no-variants` renders only the
  default; `--max-variants N` (default 8) caps images per recipe. Two recipes or variants that would write the same
  file exit 2 before anything is rendered.
- **`--init-script FILE`** runs a JavaScript file in every page before its scripts, with
  `PALIKKASHOT_VARIANT = { scheme, lang }` set. It is a command-line option only: whoever runs the runner already
  controls the command line and the repository, while recipes are shared data.
- **Anchors and translations:** test ids and ids resolve in every language; a role and accessible name does not once
  the text changes. In another language the runner warns about anchors found only by CSS path or text (or not at
  all) and suggests a `data-testid` (or `i18n.<lang>.names`). A label without a translation keeps its text and is a
  warning. With `--strict` these warnings fail the run.
- **Extension:** *Save ▸ Recipe variants* has *Also dark* and a *Languages* field. With several languages the saved
  recipe gets an `i18n` entry with an empty string per label, to translate in the JSON.

### Animated guide (GIF)

```sh
make shots R=docs/guide ARGS="--animate docs/guide.gif"          # recipes → the steps of one GIF
make shots R=docs/guide ARGS="--animate docs/guide.gif --step-seconds 2 --anim-width 640 --no-pulse --loop 1"
```

`--animate OUT.gif` renders the recipes (in the order given; a directory's recipes sorted by file name) as the
steps of one animated GIF, the same one *Export GIF…* makes: no border or legend, default variant only. A step's
caption is the label of the callout its `guide.markerId` names (recipes from *Export folder ▸ Include recipes* carry
it), else of the lowest-numbered callout, else none; the ring goes around that callout. `--step-seconds S` (2.5),
`--anim-width PX` (800, 64–1280), `--no-caption`, `--no-pulse`, `--loop N` (times to play, 0 = forever).
It cannot be combined with `--compare`, `--update`, `--format svg`, `--schemes` or `--langs` (exit 2). A recipe that
fails to render exits 1 and writes nothing; `--strict` makes anchor warnings fail the run, like a normal run.

## Checking screenshots for drift

After a UI change, find out which committed screenshots went stale without overwriting them:

```sh
make shots-check R=docs/shots                         # compare, write shots-report/
make shots-check R=docs/shots ARGS=--update           # accept: rewrite changed and missing images
make shots-check R=docs/shots REPORT=build/drift ARGS="--base-url http://localhost:1234 --threshold 0.002"
```

`--compare` renders every recipe the same way as `make shots`, but compares the result with the
image that would have been written (next to the recipe, or in `--out-dir`). `--update` does the same
and then rewrites only the images that changed or are missing. Each recipe is reported as
`unchanged`, `changed`, `missing` (no committed image yet) or `error`, plus any anchor warnings.

| Flag | Default | Meaning |
|---|---|---|
| `--threshold R` | `0.001` | Fraction of differing pixels still counted as unchanged. One changed word is about 0.08% of a 1280×800 shot. A size change always counts as changed |
| `--channel-tolerance N` | `16` | A pixel differs when any RGBA channel differs by more than N (0–255) |
| `--report-dir DIR` | `shots-report` | Where the report goes (see below) |
| `--strict` | off | Also fail on anchor warnings |

Exit status:
- `0`: nothing changed. With `--update`, everything that changed has been rewritten.
- `1`: drift. An image changed or has no baseline, or, with `--strict`, an anchor could not be
  resolved.
- `2`: an error. A recipe failed to render, a baseline could not be read, or the report directory
  was refused. Errors take precedence over drift.

With variants, each variant is checked against its own baseline (`name.fi.dark.png`) and is its own row,
shown as `name.recipe.json [fi, dark]`; `--update` rewrites only the variant files that changed or are missing.

The report directory gets `report.json` (version 2; machine-readable, one entry per recipe and variant with
status, `variant` (`{scheme, lang, suffix, label}`, or null for recipes without variants), diff ratio, sizes, the
bounding box of the change, warnings and errors), `summary.md` (a Markdown
table suitable for a PR comment), and for each changed recipe `name.diff.png` (the old image
dimmed, changed pixels in magenta, area only one image covers in cyan) and `name.actual.png`.
Images keep the recipes' folder structure. When `GITHUB_STEP_SUMMARY` is set, the summary is
appended to it.
The runner marks report directories it creates with a `.palikkashot-report` file and only ever
deletes its own `report.json`, `summary.md`, `*.diff.png` and `*.actual.*` files there. It refuses
to use a non-empty directory without that marker.

Images are decoded and compared inside the same headless Chromium (canvas `getImageData`), so
there is no numpy/Pillow dependency, and a 1280×20000 page compares in about a second.
Rendering differs between machines (fonts, hinting), so generate the baselines in the same
environment that checks them, for example the nix invocation below. Raise `--threshold` or
`--channel-tolerance` only if the same commit shows noise.

### Python and Playwright

`make shots` and `make shots-check` run `$(PYTHON)`, which defaults to `playwright-python`. That
wrapper exists only on the agent sandbox image; the repo's `devenv.nix` does not provide Python
or Playwright. Elsewhere, point `PYTHON` at Python 3 with Playwright and matching browsers from
nixpkgs:

```sh
export PLAYWRIGHT_BROWSERS_PATH=$(nix build --impure --no-link --print-out-paths \
  --expr '(builtins.getFlake "nixpkgs").legacyPackages.${builtins.currentSystem}.playwright-driver.browsers')
make shots-check R=docs/shots PYTHON="nix shell --impure --expr 'with builtins.getAttr builtins.currentSystem (builtins.getFlake \"nixpkgs\").legacyPackages; python3.withPackages (ps: [ ps.playwright ])' --command python3"
```

(The `PYTHON` expression avoids `${…}`, which make would expand itself.)

The commands above were checked locally: `runner/palikkashot_run.py --help` runs this way. The
Python package and the browsers come from the same nixpkgs, so their versions match.

Example GitHub Actions job for a site's doc screenshots. It is **untested** and is not wired into any
workflow (the extension's own CI, `palikkashot-pages.yml`, installs Playwright with pip instead). It uses this
repo family's `setup-nix` composite action and assumes the site under test is already being
served on port 1234:

```yaml
  screenshots:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: ./.github/actions/setup-nix
        with:
          github-token: ${{ secrets.GITHUB_TOKEN }}
          cachix-auth-token: ${{ secrets.CACHIX_AUTH_TOKEN }}
      # … start the site on http://localhost:1234 here …
      - name: Check doc screenshots for drift
        run: |
          export PLAYWRIGHT_BROWSERS_PATH=$(nix build --impure --no-link --print-out-paths \
            --expr '(builtins.getFlake "nixpkgs").legacyPackages.${builtins.currentSystem}.playwright-driver.browsers')
          nix shell --impure --expr \
            'with (builtins.getFlake "nixpkgs").legacyPackages.${builtins.currentSystem}; python3.withPackages (ps: [ ps.playwright ])' \
            --command python3 screenshot-annotator/runner/palikkashot_run.py docs/shots \
              --compare --report-dir shots-report --base-url http://localhost:1234
      - uses: actions/upload-artifact@v4
        if: failure()
        with:
          name: screenshot-drift
          path: shots-report/
```

## Layout

| Path | Purpose |
|---|---|
| `engine/` | Pure engine, with no extension APIs, injectable into any page: `snapshot` (clone + style inlining), `filters`, `anonymize`, `neutral` (volatile values → demo values), `brand` (palette + contrast), `crop` (crop to essentials), `annotations`, `render` (foreignObject → canvas, redaction burn-in, insets, SVG), `image` (any image file → scene, density, size limits), `anchor` (incl. neighbour-safe frame padding), `legend` (callout labels), `style` (team style files, setups), `guide` (instruction text, step frames, guide Markdown), `animate` (a guide as an animated GIF: frame layout, palette, LZW, GIF writer), `recipe` |
| `ui/` | The stage: shadow-root overlay, dock, tools, menus (`stage.js`), its CSS (`styles.js`), the guide recorder (`recorder.js`) and panel (`guide-panel.js`), icons, content entry (`main.js`), the image editor's drop zone (`editor.js`, `editor.css`) |
| `editor.html` | The extension's image editor page: static script tags in `CONTENT_FILES` order (without `ui/main.js`) plus `ui/editor.js`; `tests/test_site.py` checks the list |
| `background.js` `CONTENT_FILES` | The one list of content scripts in load order. The tests and the runner read it |
| `platform.js` | The only content-side file that touches `chrome.*`/`browser.*`; falls back to web APIs in tests |
| `background.js` | Injection on demand, `captureVisibleTab`, cross-origin asset fetch, downloads, the image context menus |
| `runner/` | Headless recipe runner (`palikkashot_run.py`, also `--animate` for a GIF), drift check (`drift.py`, `compare.js`), variants (`variants.py`) |
| `tests/` | `unittest` + Playwright suites and fixtures |
| `site/` | The website: `build.py` (stdlib), page templates, CSS, the live demo app and the docs. Built into `_site/` |
| `site/shots/` | Committed recipes for the docs' result images, written by `site/tools/author_recipes.py` |
| `site/shots-styled/` | Recipes without colours or sizes plus `team-style.json`: rendered with `--style` for the team style docs |
| `site/tools/` | `shots.py` generates every docs screenshot from the built demo (never committed) |

## Development

```sh
make test          # all suites in headless Chromium (playwright-python, from nixpkgs)
make lint          # web-ext lint
make dist          # web-ext-artifacts/palikkashot-<v>.xpi and -chrome.zip
make site          # the website into _site/ (packages, landing page, live demo, docs with placeholders)
make pages         # the deployed site: make site + docs screenshots generated into _shots/ (Playwright)
make site-serve    # preview the last build at http://127.0.0.1:8000/master-builder/
make site-recipes  # rewrite site/shots/*.recipe.json after a demo change breaks an anchor
```

The site is deployed to GitHub Pages by `.github/workflows/palikkashot-pages.yml` on every push to `main`
that touches this folder. That workflow also runs `make lint` and `make test` (Python and Playwright from
pip, pinned in the workflow). CI sets `PS_E2E=optional`: if that Chromium cannot load the unpacked
extension, the end-to-end suite is skipped with the launch error as the reason and a warning annotation.
Locally the default is `PS_E2E=require`, so the same problem fails. `tests/test_site.py` builds the site, serves it under the same
`/master-builder/` prefix as Pages, checks every link and download, and opens Palikkashot on the demo.
The demo loads the extension's content scripts directly (in `CONTENT_FILES` order, without `ui/main.js`),
so `platform.js` uses its web fallbacks: localStorage, `<a download>` and no viewport photo.

The docs' screenshots are generated on every deploy and never committed. `site/tools/shots.py` drives
Palikkashot on the built demo for the UI images (dock, menus, guide panel) and renders the committed recipes
in `site/shots/` with the runner (`--strict`, `--freeze-time`), plus a drift check against the demo's
`?variant=changed`. `make site` alone puts a visible "generated in CI" placeholder where each image goes;
CI checks the full build with `PS_SITE_FULL=1`, which fails on any placeholder. Because `test_site.py` also
renders the recipes with `--strict`, a demo change that breaks an anchor fails `make test`.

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
- While a guide is recording, each recorded click waits for a synchronous snapshot: about 0.1 s on
  small pages, up to about a second on very large ones. A guide holds at most 40 steps. Cross-origin
  iframes appear as placeholders in guide steps, because there is no viewport photo.
- Firefox is covered by `web-ext lint` and manual testing only, because Playwright's Firefox
  cannot load extensions.
- Older versions of the extension or runner skip `inset` annotations and ignore a frame's
  `padMode: "clear"` (they pad symmetrically).
- An animated guide holds at most 40 megapixels of frames (steps × width × height) and 15 MB; past that the export
  stops with a hint (fewer steps or a smaller width). It is encoded on the page's main thread in short slices, so a
  long guide takes a few seconds; there is no WebM or APNG, no crossfade, and the GIF is not part of *Export folder*.
- Each inset renders the page once more (at its own scale); a shot holds at most 8, an inset at most 6 output
  pixels per CSS pixel and 4096 pixels per side. The stage preview of an inset follows a moment after an edit.
