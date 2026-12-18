#!/usr/bin/env python3
"""(Re)write the committed docs recipes in site/shots/ from the specs below.

    make site && playwright-python site/tools/author_recipes.py [--site _site]

The recipes are what the extension's *Save recipe* would produce: filters, privacy operations,
annotations and the frame, each anchored to an element of the demo (test id or id, never pixel
positions alone). CI only renders them (site/tools/shots.py with the runner's --strict), so this script
is needed again only when the demo changes so much that an anchor no longer resolves, or to add a shot.
Annotation positions are derived from the anchored element's box here, then stored as the recipe's
coordinates plus anchor, like a hand-drawn annotation.

Frames use `padMode: "clear"`: the padding stops short of neighbouring elements (anchor.clearPad), so a
shot never shows a sliver of the heading above it, also when the recipe is replayed on a changed page.
Specs with `variants` and `i18n` are copied into the recipe as they are: CI renders such a recipe in every
colour scheme and language it lists (the demo follows dark mode and has a Finnish version at ?lang=fi).

Specs marked `styled` leave colours and sizes out and go to site/shots-styled/: CI renders them with
`--style site/shots-styled/team-style.json`, which fills those in (the docs' team style example).
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

from playwright.sync_api import sync_playwright

import common

OUT = common.SITE_SRC / "shots"
OUT_STYLED = common.SITE_SRC / "shots-styled"
LAUNCHER = "[data-testid=demo-launcher]"
FRAME = "shadow"

# Each spec: route (+ optional query), frame (selector + padding), filters, keep, crop, ops and annotations.
# Annotation placement: `sel` is the anchor element; see BUILD below for `at`, `pad`, `dx`/`dy`.
SPECS: dict[str, dict] = {
    "annotate-events": {
        "route": "events", "frame": ["[data-view=events] .cards", 28], "legend": True,
        "annotations": [
            {"type": "callout", "sel": "[data-testid=event-brickdays]", "at": "top-left", "number": 1,
             "label": "Each event card shows the date and place"},
            {"type": "rect", "sel": "#signup-brickdays", "pad": 6},
            {"type": "callout", "sel": "#signup-brickdays", "at": "right", "number": 2,
             "label": "Sign up opens the form with this event selected"},
        ],
    },
    "annotate-spotlight": {
        "route": "members", "frame": ["#main", 8],
        "annotations": [
            {"type": "spotlight", "sel": "#profile", "pad": 8},
            {"type": "highlight", "sel": "#contact-email", "pad": 2},
            {"type": "callout", "sel": "#contact-email", "at": "right", "number": 1},
            {"type": "arrow", "sel": "#iban", "dx": 110, "dy": -36},
            {"type": "text", "sel": "#iban", "dx": 118, "dy": -54, "text": "Fee account"},
        ],
    },
    "simplify-original": {"route": "members", "frame": ["#main", 8]},
    "simplify-wireframe": {
        "route": "members", "frame": ["#main", 20], "filters": ["wireframe"],
        "keep": ["[data-testid=member-list]"],
        "annotations": [{"type": "callout", "sel": "[data-testid=member-list]", "at": "top-left", "number": 1,
                         "label": "Marked Keep: stays detailed"}],
        "legend": True,
    },
    "simplify-skeleton": {"route": "members", "frame": ["#main", 8], "filters": ["skeleton"]},
    "privacy-original": {"route": "members", "frame": ["#profile", 12]},
    "privacy-anonymized": {"route": "members", "frame": ["#profile", 12], "ops": [{"op": "anonymizeAll"}]},
    "privacy-redact": {
        "route": "members", "frame": ["#profile", 12], "legend": True,
        "annotations": [
            {"type": "redact", "sel": "#contact-email", "style": "solid", "pad": 2},
            {"type": "redact", "sel": "#contact-phone", "style": "pixelate", "pad": 2},
            {"type": "redact", "sel": "#hetu", "style": "blur", "pad": 2},
            {"type": "callout", "sel": "#contact-email", "at": "right", "number": 1, "label": "Solid"},
            {"type": "callout", "sel": "#contact-phone", "at": "right", "number": 2, "label": "Pixelate"},
            {"type": "callout", "sel": "#hetu", "at": "right", "number": 3, "label": "Blur"},
        ],
    },
    "annotate-inset": {
        "route": "members", "frame": ["[data-testid=member-list]", 12],
        "annotations": [
            {"type": "inset", "sel": "[data-testid=member-list] .pill", "pad": 4, "zoom": 3, "shape": "circle", "connector": "line"},
            {"type": "inset", "sel": "[data-testid=member-list] tbody tr:nth-child(3) img", "pad": 4, "zoom": 3,
             "shape": "rounded", "connector": "cone"},
        ],
    },
    "privacy-inset-redact": {
        "route": "members", "frame": ["#profile", 12],
        "annotations": [
            {"type": "redact", "sel": "#contact-email", "style": "pixelate", "pad": 2},
            {"type": "inset", "sel": "#contact-email", "pad": 6, "zoom": 2, "shape": "rounded", "connector": "cone"},
        ],
    },
    "styles-team": {
        "route": "signup", "frame": ["#signup-form", 56], "styled": True,
        "annotations": [
            {"type": "callout", "sel": "#su-name", "at": "right", "number": 1, "label": "Your full name"},
            {"type": "rect", "sel": "#su-email", "pad": 6},
            # No shape or colour here: the team style makes it a circle with a line connector.
            {"type": "inset", "sel": "#su-submit", "pad": 6, "zoom": 2, "square": True},
        ],
    },
    # One recipe, four images: en/fi × light/dark (docs: Recipes and CI ▸ Variants).
    "variants-signup": {
        "route": "signup", "frame": ["#signup-form", 56], "legend": True,
        "annotations": [
            {"type": "callout", "sel": "#su-event", "at": "right", "number": 1, "label": "Choose the event"},
            {"type": "callout", "sel": "#su-name", "at": "right", "number": 2, "label": "Your full name"},
            {"type": "callout", "sel": "#su-submit", "at": "top-left", "number": 3, "label": "Send the sign-up"},
        ],
        "variants": {"schemes": ["light", "dark"], "langs": ["en", "fi"], "defaultLang": "en",
                     "lang": {"mode": "query", "param": "lang"}},
        "i18n": {"fi": {"text": {"ann-1": "Valitse tapahtuma", "ann-2": "Koko nimesi", "ann-3": "Lähetä ilmoittautuminen"},
                        "names": {}}},
    },
    # The activity dashboard at ?seed=1 (its values change with the seed, like live data): the original, then
    # Neutral data, Crop to essentials and Brand colours. test_site renders simplify-neutral at two seeds.
    "simplify-activity": {"route": "activity", "query": "seed=1", "frame": ["#main", 8]},
    "simplify-neutral": {"route": "activity", "query": "seed=1", "frame": ["#main", 8], "filters": ["neutral"]},
    "simplify-crop": {
        "route": "activity", "query": "seed=1", "frame": ["#main", 8], "legend": True,
        "keep": ["#activity-title", "[data-testid=activity-stats]", "[data-testid=activity-footer]"],
        "crop": {"gap": 48, "pad": 16, "marker": "torn", "edges": True},
        "annotations": [{"type": "callout", "sel": "[data-testid=activity-footer] .timestamp", "at": "right", "number": 1,
                         "label": "Kept: the version line, right below the totals"}],
    },
    "simplify-brand": {
        "route": "activity", "query": "seed=1", "frame": ["#main", 8], "filters": ["brand"], "legend": True,
        "keep": ["[data-testid=activity-next]"],
        # Right of the card's button so the callout stays inside the frame (the card is at its left edge). The
        # button has a test id: anchored by role+name it would match the first "Sign up" link on another route.
        "annotations": [{"type": "callout", "sel": "[data-testid=activity-signup]", "at": "right", "number": 1,
                         "label": "Marked Keep: original colours"}],
    },
    "guides-legend": {
        "route": "signup", "frame": ["#signup-form", 56], "legend": True,
        "annotations": [
            {"type": "callout", "sel": "#su-event", "at": "right", "number": 1, "label": "Choose the event"},
            {"type": "callout", "sel": "#su-name", "at": "right", "number": 2, "label": "Your full name"},
            {"type": "callout", "sel": "#su-email", "at": "right", "number": 3, "label": "Where the confirmation goes"},
            {"type": "callout", "sel": "#su-submit", "at": "top-left", "number": 4, "label": "Send the sign-up"},
        ],
    },
}

BUILD = """([spec, meta]) => {
  const PS = Palikkashot;
  const el = (sel) => { const e = document.querySelector(sel); if (!e) throw new Error('no element ' + sel); return e; };
  const pad = (r, p) => PS.padRect(r, p);
  const rectOf = (sel) => PS.anchor.docRect(el(sel));
  const R = 26, GAP = 12;
  const [fsel, fpad] = spec.frame;
  const skip = (spec.ops || []).filter((o) => o.op === 'hide' && o.sel).map((o) => el(o.sel));
  const padded = PS.anchor.padSides(rectOf(fsel), PS.anchor.clearPad(el(fsel), fpad, { skip }));
  // What render.js will actually draw: the frame clamped to the page (insets are placed inside it).
  const de = document.documentElement;
  const frameRect = { ...padded, w: Math.min(padded.w, de.scrollWidth - padded.x), h: Math.min(padded.h, de.scrollHeight - padded.y) };
  const styled = !!spec.styled;
  // Styled specs leave appearance to the team style file (the runner's --style fills it in).
  const look = (o, fields) => { if (!styled) Object.assign(o, fields); return o; };
  const placed = [];
  const annotations = (spec.annotations || []).map((a, i) => {
    const target = el(a.sel), r = rectOf(a.sel);
    const id = `ann-${i + 1}`;
    let out;
    if (['rect', 'ellipse', 'highlight', 'spotlight', 'redact'].includes(a.type)) {
      const p = pad(r, a.pad ?? 0);
      out = { id, type: a.type, ...p };
      if (a.type === 'rect' || a.type === 'ellipse') look(out, { color: '#F2705E', width: 3 });
      if (a.type === 'highlight') out.color = '#FAC80A';
      if (a.type === 'redact') out.style = a.style || 'solid';
      return PS.anchor.attach(out, target, 'wrap');
    }
    if (a.type === 'callout') {
      const w = R * PS.annotations.BRICK_W_RATIO;
      const at = a.at || 'right';
      const cx = at === 'right' ? r.x + r.w + GAP + w / 2 : r.x;
      const cy = at === 'right' ? r.y + r.h / 2 : r.y;
      out = look({ id, type: 'callout', cx, cy, number: a.number }, { r: R, color: '#FAC80A' });
      if (a.label) out.label = a.label;
      return PS.anchor.attach(out, target, 'pin');
    }
    if (a.type === 'inset') {
      const src = pad(r, a.pad ?? 4);
      const circle = a.shape === 'circle' || a.square;
      if (circle) { const s = Math.max(src.w, src.h); src.x -= (s - src.w) / 2; src.y -= (s - src.h) / 2; src.w = src.h = s; }
      const zoom = a.zoom || 2;
      const pos = PS.annotations.placeBubble(src, zoom, frameRect, placed);
      if (!pos.fits) throw new Error('no room for the inset bubble of ' + a.sel);
      placed.push({ x: pos.x, y: pos.y, w: src.w * zoom, h: src.h * zoom });
      out = { id, type: 'inset', sx: src.x, sy: src.y, sw: src.w, sh: src.h, x: pos.x, y: pos.y, zoom };
      if (a.shape) out.shape = a.shape;
      if (a.connector) out.connector = a.connector;
      if (!styled) Object.assign(out, { shape: a.shape || 'rounded', connector: a.connector || 'cone', color: '#F2705E', width: 3 });
      return PS.anchor.attach(out, target, 'wrap');
    }
    // Arrows and text labels are placed relative to the right middle of the element.
    if (a.type === 'arrow') {
      const x2 = r.x + r.w + 6, y2 = r.y + r.h / 2;
      out = { id, type: 'arrow', x1: x2 + a.dx, y1: y2 + a.dy, x2, y2, color: '#F2705E', width: 3 };
      return PS.anchor.attach(out, target, 'pin');
    }
    if (a.type === 'text') {
      out = { id, type: 'text', x: r.x + r.w + 6 + a.dx, y: r.y + r.h / 2 + a.dy, text: a.text, size: 16, color: '#FFFFFF', bg: '#05131D' };
      return PS.anchor.attach(out, target, 'pin');
    }
    throw new Error('unknown annotation type ' + a.type);
  });
  const frame = { ...frameRect, target: PS.anchor.describe(el(fsel)), pad: fpad, padMode: 'clear' };
  const ops = (spec.ops || []).map((o) => (o.sel ? { op: o.op, target: PS.anchor.describe(el(o.sel)) } : { op: o.op }));
  return {
    palikkashot: PS.recipe.FORMAT,
    url: meta.url,
    title: document.title,
    viewport: { w: innerWidth, h: innerHeight },
    scroll: { x: scrollX, y: scrollY },
    frame,
    scale: 1,
    ...(styled ? {} : { frameStyle: meta.frameStyle }),
    salt: meta.salt,
    options: { keepHeadings: false },
    ...(styled ? {} : { legend: !!spec.legend }),
    filters: spec.filters || [],
    ...(spec.crop ? { crop: spec.crop } : {}),
    keep: (spec.keep || []).map((s) => PS.anchor.describe(el(s))),
    ops,
    annotations,
    ...(spec.variants ? { variants: spec.variants } : {}),
    ...(spec.i18n ? { i18n: spec.i18n } : {}),
  };
}"""

FRAME_STYLE = {"padding": 24, "radius": 10, "shadow": True, "background": "#F3F4F6"}  # stage: "Padding + rounded shadow"


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--site", default=str(common.ROOT / "_site"), help="built site (make site)")
    ap.add_argument("names", nargs="*", help="only these specs (default: all)")
    args = ap.parse_args(argv)
    site = Path(args.site)
    if not (site / "demo/index.html").is_file():
        print(f"no built site in {site}: run `make site` first", file=sys.stderr)
        return 1
    names = args.names or list(SPECS)
    OUT.mkdir(exist_ok=True)
    with common.serve(site) as base, sync_playwright() as p:
        browser = p.chromium.launch(headless=True, args=common.LAUNCH_ARGS)
        for name in names:
            spec = dict(SPECS[name])
            # Every docs shot hides the demo's launcher pill: the docs use Hide (D) too.
            spec["ops"] = [{"op": "hide", "sel": LAUNCHER}] + list(spec.get("ops", []))
            page = common.new_page(browser, base)
            path = f"/demo/index.html{'?' + spec['query'] if spec.get('query') else ''}#/{spec['route']}"
            common.goto(page, base + path)
            meta = {"url": common.RECIPE_ORIGIN + path, "frameStyle": FRAME_STYLE, "salt": common.SALT}
            recipe = page.evaluate(BUILD, [spec, meta])
            if page.errors or page.blocked:
                print(f"{name}: page errors {page.errors} blocked {page.blocked}", file=sys.stderr)
                return 1
            out_dir = OUT_STYLED if spec.get("styled") else OUT
            out_dir.mkdir(exist_ok=True)
            out = out_dir / f"{name}.recipe.json"
            out.write_text(json.dumps(recipe, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
            print(f"{name} → {out.relative_to(common.ROOT)}")
            page.context.close()
        browser.close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
