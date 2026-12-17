#!/usr/bin/env python3
"""(Re)write the committed docs recipes in site/shots/ from the specs below.

    make site && playwright-python site/tools/author_recipes.py [--site _site]

The recipes are what the extension's *Save recipe* would produce: filters, privacy operations,
annotations and the frame, each anchored to an element of the demo (test id or id, never pixel
positions alone). CI only renders them (site/tools/shots.py with the runner's --strict), so this script
is needed again only when the demo changes so much that an anchor no longer resolves, or to add a shot.
Annotation positions are derived from the anchored element's box here, then stored as the recipe's
coordinates plus anchor, like a hand-drawn annotation.
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

from playwright.sync_api import sync_playwright

import common

OUT = common.SITE_SRC / "shots"
LAUNCHER = "[data-testid=demo-launcher]"
FRAME = "shadow"

# Each spec: route, frame (selector + padding), filters, keep, ops and annotations.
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
  const annotations = (spec.annotations || []).map((a, i) => {
    const target = el(a.sel), r = rectOf(a.sel);
    const id = `ann-${i + 1}`;
    let out;
    if (['rect', 'ellipse', 'highlight', 'spotlight', 'redact'].includes(a.type)) {
      const p = pad(r, a.pad ?? 0);
      out = { id, type: a.type, ...p };
      if (a.type === 'rect' || a.type === 'ellipse') Object.assign(out, { color: '#F2705E', width: 3 });
      if (a.type === 'highlight') out.color = '#FAC80A';
      if (a.type === 'redact') out.style = a.style || 'solid';
      return PS.anchor.attach(out, target, 'wrap');
    }
    if (a.type === 'callout') {
      const w = R * PS.annotations.BRICK_W_RATIO;
      const at = a.at || 'right';
      const cx = at === 'right' ? r.x + r.w + GAP + w / 2 : r.x;
      const cy = at === 'right' ? r.y + r.h / 2 : r.y;
      out = { id, type: 'callout', cx, cy, r: R, color: '#FAC80A', number: a.number };
      if (a.label) out.label = a.label;
      return PS.anchor.attach(out, target, 'pin');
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
  const [fsel, fpad] = spec.frame;
  const frame = { ...pad(rectOf(fsel), fpad), target: PS.anchor.describe(el(fsel)), pad: fpad };
  const ops = (spec.ops || []).map((o) => (o.sel ? { op: o.op, target: PS.anchor.describe(el(o.sel)) } : { op: o.op }));
  return {
    palikkashot: PS.recipe.FORMAT,
    url: meta.url,
    title: document.title,
    viewport: { w: innerWidth, h: innerHeight },
    scroll: { x: scrollX, y: scrollY },
    frame,
    scale: 1,
    frameStyle: meta.frameStyle,
    salt: meta.salt,
    options: { keepHeadings: false },
    legend: !!spec.legend,
    filters: spec.filters || [],
    keep: (spec.keep || []).map((s) => PS.anchor.describe(el(s))),
    ops,
    annotations,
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
            path = f"/demo/index.html#/{spec['route']}"
            common.goto(page, base + path)
            meta = {"url": common.RECIPE_ORIGIN + path, "frameStyle": FRAME_STYLE, "salt": common.SALT}
            recipe = page.evaluate(BUILD, [spec, meta])
            if page.errors or page.blocked:
                print(f"{name}: page errors {page.errors} blocked {page.blocked}", file=sys.stderr)
                return 1
            out = OUT / f"{name}.recipe.json"
            out.write_text(json.dumps(recipe, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
            print(f"{name} → {out.relative_to(common.ROOT)}")
            page.context.close()
        browser.close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
