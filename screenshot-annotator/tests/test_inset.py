"""Zoom-in insets ("magnifier"): model, crisp rendering, redaction safety, SVG export and recipe anchoring."""
import base64
import json
import re
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from helpers import ROOT, BrowserCase, decode_png, diff_ratio, engine_paths

RENDER = """async ({ annotations, scale, ops, filters, svg }) => {
  const PS = Palikkashot;
  const scene = PS.snapshot.snapshot();
  const unmount = PS.snapshot.mountOffscreen(scene);
  const state = { ...PS.recipe.emptyState(), ops: (ops || []).map((o) => ({ ...o,
    id: o.orig ? scene.el.querySelector(`[data-ps-orig-id="${o.orig}"]`).dataset.psId : undefined })), filters: filters || [] };
  const root = PS.recipe.derive(scene, state);
  const assets = await PS.snapshot.inlineAssets(PS.snapshot.collectAssetUrls(root));
  await PS.snapshot.collectFontCss(scene);
  const opts = { root, region: { x: 0, y: 0, w: 1000, h: 700 }, scale: scale || 1, annotations, assets };
  unmount();
  if (svg) return { svg: await PS.render.renderSvg(scene, opts) };
  const out = await PS.render.render(scene, opts);
  return { png: out.canvas.toDataURL('image/png'), w: out.canvas.width, h: out.canvas.height };
}"""

RECT = """(id) => { const r = document.getElementById(id).getBoundingClientRect();
  return { x: Math.round(r.left + scrollX), y: Math.round(r.top + scrollY), w: Math.round(r.width), h: Math.round(r.height) }; }"""


def crop(img, x, y, w, h):
    iw, _, px = img
    out = bytearray()
    for yy in range(y, y + h):
        out += px[(yy * iw + x) * 4:(yy * iw + x + w) * 4]
    return w, h, bytes(out)


def colors(img):
    _, _, px = img
    return {px[i:i + 3] for i in range(0, len(px), 4)}


def dark(img):
    _, _, px = img
    return sum(1 for i in range(0, len(px), 4) if max(px[i:i + 3]) < 90)


class InsetModelTest(BrowserCase):
    def setUp(self):
        super().setUp()
        self.load()

    def test_sanitize(self):
        r = self.js("""() => {
          const S = Palikkashot.annotations.sanitize;
          const base = { type: 'inset', sx: 10, sy: 20, sw: 30, sh: 20, x: 100, y: 20 };
          return [S({ ...base, zoom: 9 }), S({ ...base, zoom: 0.5, shape: 'circle' }), S({ ...base, shape: 'star' }),
                  S({ ...base, sx: undefined }), S({ ...base, connector: 'zigzag' }), S({ ...base, sw: 'x' })];
        }""")
        self.assertEqual(r[0]["zoom"], 4)
        self.assertEqual((r[0]["shape"], r[0]["connector"], r[0]["width"], r[0]["color"]), ("rounded", "cone", 3, "#F2705E"))
        self.assertEqual(r[1]["zoom"], 1.25)
        self.assertEqual((r[1]["sw"], r[1]["sh"]), (30, 30), "circle insets have a square source")
        self.assertEqual(r[2:], [None, None, None, None])

    def test_geometry(self):
        r = self.js("""() => {
          const A = Palikkashot.annotations;
          const a = { id: 'i', type: 'inset', sx: 10, sy: 20, sw: 40, sh: 20, x: 100, y: 10, zoom: 2, shape: 'rounded', connector: 'cone', color: '#F2705E', width: 3 };
          return { bbox: A.bbox(a), bubble: A.hitPart(a, 150, 30), edge: A.hitPart(a, 10, 30), inside: A.hitPart(a, 30, 30),
                   miss: A.hitPart(a, 400, 400), moved: A.translate(a, 5, 6), bub: A.moveBubble(a, 5, 6),
                   zoom: A.resize(a, 'zoom', 40, 0).zoom, src: A.resize(a, 's-se', 10, 10),
                   up: A.stepZoom(2, 1), down: A.stepZoom(2, -1), top: A.stepZoom(4, 1),
                   handles: A.handles(a).map((h) => h.id), trivial: A.isTrivial({ ...a, sw: 5 }) };
        }""")
        self.assertEqual(r["bbox"], {"x": 100, "y": 10, "w": 80, "h": 40})
        self.assertEqual((r["bubble"], r["edge"], r["inside"], r["miss"]), ("bubble", "source", None, None))
        self.assertEqual([r["moved"][k] for k in ("sx", "sy", "x", "y")], [15, 26, 105, 16])
        self.assertEqual([r["bub"][k] for k in ("sx", "sy", "x", "y")], [10, 20, 105, 16])
        self.assertEqual(r["zoom"], 3)
        self.assertEqual((r["src"]["sw"], r["src"]["sh"], r["src"]["x"]), (50, 30, 100))
        self.assertEqual((r["up"], r["down"], r["top"]), (2.5, 1.5, 4))
        self.assertEqual(r["handles"], ["s-nw", "s-ne", "s-sw", "s-se", "zoom"])
        self.assertTrue(r["trivial"])

    def test_place_bubble(self):
        r = self.js("""() => {
          const A = Palikkashot.annotations;
          const frame = { x: 0, y: 0, w: 600, h: 400 };
          const right = A.placeBubble({ x: 50, y: 50, w: 50, h: 30 }, 2, frame);
          const below = A.placeBubble({ x: 500, y: 20, w: 50, h: 30 }, 2, frame);
          const left = A.placeBubble({ x: 500, y: 350, w: 50, h: 30 }, 2, frame);
          const none = A.placeBubble({ x: 0, y: 0, w: 500, h: 300 }, 4, frame);
          return { right, below, left, none };
        }""")
        self.assertEqual((r["right"]["x"], r["right"]["fits"]), (124, True))
        self.assertEqual((r["below"]["y"], r["below"]["fits"]), (74, True))
        self.assertEqual((r["left"]["x"], r["left"]["fits"]), (500 - 24 - 100, True))
        self.assertFalse(r["none"]["fits"])
        for k in ("right", "below", "left"):
            b = r[k]
            self.assertTrue(0 <= b["x"] and b["x"] + 100 <= 600 and 0 <= b["y"] and b["y"] + 60 <= 400, k)

    def test_markup_layers_and_escaping(self):
        r = self.js("""() => {
          const A = Palikkashot.annotations;
          const a = { id: 'x"<y', type: 'inset', sx: 10, sy: 20, sw: 40, sh: 20, x: 100, y: 10, zoom: 2, shape: 'circle', connector: 'line', color: '#F2705E', width: 3 };
          const spot = { id: 's', type: 'spotlight', x: 0, y: 0, w: 50, h: 50 };
          return { under: A.toSvgMarkup([a], { layer: 'under' }), content: A.toSvgMarkup([a], { layer: 'content', insetImages: { 'x"<y': 'data:image/png;base64,AA' } }),
                   pending: A.toSvgMarkup([a], { layer: 'content' }), over: A.toSvgMarkup([a, spot], { layer: 'over' }) };
        }""")
        self.assertIn("<line", r["under"])
        self.assertNotIn("<image", r["under"])
        self.assertIn('clip-path="url(#ps-inset-clip-x__y)"', r["content"])
        self.assertNotIn('x"<y', r["content"])
        self.assertIn("data-inset-pending", r["pending"])
        self.assertIn("data-inset-border", r["over"])
        spot_path = re.search(r'<path data-spotlight="1" d="([^"]+)"', r["over"]).group(1)
        self.assertIn("M100,10v40h80v-40z", spot_path, "the bubble is a hole in the spotlight dimming")


class InsetRenderTest(BrowserCase):
    def setUp(self):
        super().setUp()
        self.load()
        self.contact = self.js(RECT, "contact")
        # The first ~240 px of the contact line, magnified 3× into a bubble lower on the page.
        self.src = {"sx": self.contact["x"], "sy": self.contact["y"] - 2, "sw": 240, "sh": self.contact["h"] + 4}
        self.zoom = 3
        self.bubble = {"x": 200, "y": 420}

    def inset(self, **kw):
        return {"id": "mag", "type": "inset", **self.src, **self.bubble, "zoom": self.zoom, "shape": "rounded",
                "connector": "cone", "color": "#F2705E", "width": 3, **kw}

    def bubble_px(self, img, margin=14):
        bw, bh = self.src["sw"] * self.zoom, self.src["sh"] * self.zoom
        return crop(img, self.bubble["x"] + margin, self.bubble["y"] + margin, bw - 2 * margin, bh - 2 * margin)

    def in_bubble(self, img, rect, margin=4):
        """Crop the part of the bubble that shows scene rect `rect` (shrunk by margin)."""
        z = self.zoom
        x = self.bubble["x"] + round((rect["x"] - self.src["sx"]) * z) + margin
        y = self.bubble["y"] + round((rect["y"] - self.src["sy"]) * z) + margin
        return crop(img, x, y, round(rect["w"] * z) - 2 * margin, round(rect["h"] * z) - 2 * margin)

    def render(self, annotations, **kw):
        return self.js(RENDER, {"annotations": annotations, **kw})

    def test_inset_is_a_crisp_rerender_not_upscaled_pixels(self):
        out = decode_png(self.render([self.inset()])["png"])
        direct = self.js("""async ({ region }) => { const PS = Palikkashot; const s = PS.snapshot.snapshot();
            const un = PS.snapshot.mountOffscreen(s); const assets = await PS.snapshot.inlineAssets(PS.snapshot.collectAssetUrls(s.el));
            await PS.snapshot.collectFontCss(s); un();
            const big = await PS.render.render(s, { region, scale: 3, assets });
            const small = await PS.render.render(s, { region, scale: 1, assets });
            return { big: big.canvas.toDataURL('image/png'), small: small.canvas.toDataURL('image/png') }; }""",
                         {"region": {"x": self.src["sx"], "y": self.src["sy"], "w": self.src["sw"], "h": self.src["sh"]}})
        big = decode_png(direct["big"])
        sw, sh, spx = decode_png(direct["small"])
        up = bytearray()
        for y in range(sh * 3):
            row = spx[(y // 3) * sw * 4:((y // 3) + 1) * sw * 4]
            for x in range(sw * 3):
                up += row[(x // 3) * 4:(x // 3) * 4 + 4]
        upscaled = (sw * 3, sh * 3, bytes(up))
        m = 14
        ours = self.bubble_px(out, m)
        crisp = diff_ratio(ours, crop(big, m, m, big[0] - 2 * m, big[1] - 2 * m), tol=40)
        blocky = diff_ratio(ours, crop(upscaled, m, m, upscaled[0] - 2 * m, upscaled[1] - 2 * m), tol=40)
        self.assertLess(crisp, 0.01, f"inset differs from a 3× render in {crisp:.2%} of pixels")
        self.assertGreater(dark(ours), 200, "the magnified text is visible")
        self.assertGreater(blocky, crisp * 3, f"upscaled pixels would differ more ({blocky:.2%} vs {crisp:.2%})")

    def test_solid_redaction_holds_inside_the_inset(self):
        red = {"id": "r", "type": "redact", "style": "solid", **self.contact}
        out = decode_png(self.render([red, self.inset()])["png"])
        self.assertEqual(colors(self.in_bubble(out, self.contact)) & {b"\x05\x13\x1d"}, {b"\x05\x13\x1d"})
        # Every pixel of the redacted area within the bubble's source window is the solid fill.
        window = dict(self.contact, w=min(self.contact["w"], self.src["sw"] - 4))
        self.assertEqual(colors(self.in_bubble(out, window)), {b"\x05\x13\x1d"})

    def test_pixelate_and_blur_hold_inside_the_inset(self):
        window = dict(self.contact, w=self.src["sw"] - 4)
        for style in ("pixelate", "blur"):
            with self.subTest(style=style):
                red = {"id": "r", "type": "redact", "style": style, **self.contact}
                area = self.in_bubble(decode_png(self.render([red, self.inset()])["png"]), window, margin=6)
                self.assertEqual(dark(area), 0, "no near-black text pixels may survive inside the magnifier")
                if style == "pixelate":
                    self.assertLess(len(colors(area)), 80)

    def test_without_redaction_the_text_is_visible(self):
        """Negative control: the leak tests above would see text if it were there."""
        area = self.in_bubble(decode_png(self.render([self.inset()])["png"]), dict(self.contact, w=self.src["sw"] - 4), margin=6)
        self.assertGreater(dark(area), 200)

    def test_partial_redaction(self):
        half = dict(self.contact, w=120)
        red = {"id": "r", "type": "redact", "style": "solid", **half}
        out = decode_png(self.render([red, self.inset()])["png"])
        self.assertEqual(colors(self.in_bubble(out, half)), {b"\x05\x13\x1d"})
        rest = dict(self.contact, x=self.contact["x"] + 124, w=self.src["sw"] - 128)
        self.assertGreater(dark(self.in_bubble(out, rest)), 50, "the unredacted half stays readable")

    def test_svg_embeds_redacted_inset_pixels_at_full_resolution(self):
        red = {"id": "r", "type": "redact", "style": "solid", **self.contact}
        svg = self.js(RENDER, {"annotations": [red, self.inset()], "scale": 2, "svg": True})["svg"]
        self.assertNotIn("foreignObject", svg)
        self.assertNotIn("asko", svg.lower())
        m = re.search(r'<image data-inset="mag"[^>]*href="(data:image/png;base64,[^"]+)"', svg)
        self.assertIsNotNone(m, "inset pixels are an embedded image")
        w, h, px = decode_png(m.group(1))
        self.assertEqual((w, h), (self.src["sw"] * 3 * 2, self.src["sh"] * 3 * 2))
        s = 6  # scale × zoom
        x0, y0 = (self.contact["x"] - self.src["sx"]) * s + 8, (self.contact["y"] - self.src["sy"]) * s + 8
        area = crop((w, h, px), x0, y0, self.src["sw"] * s - 24, self.contact["h"] * s - 16)
        self.assertEqual(colors(area), {b"\x05\x13\x1d"})
        self.assertIn("ps-inset-clip-mag", svg)

    def test_ops_and_filters_reach_the_inset(self):
        out = decode_png(self.render([self.inset()], ops=[{"op": "hide", "orig": "contact"}])["png"])
        self.assertEqual(dark(self.bubble_px(out)), 0, "a hidden element is hidden in the magnifier too")

    def test_layer_order(self):
        callout = {"id": "c", "type": "callout", "cx": self.bubble["x"] + 300, "cy": self.bubble["y"] + 40, "r": 30,
                   "color": "#C91A09", "number": 1}
        spot = {"id": "s", "type": "spotlight", "x": 10, "y": 10, "w": 50, "h": 50}
        plain = decode_png(self.render([self.inset()])["png"])
        out = decode_png(self.render([self.inset(), callout, spot])["png"])
        cx, cy = callout["cx"] - 14, callout["cy"] + 6  # brick body, beside the number
        w = out[0]
        self.assertEqual(out[2][(cy * w + cx) * 4:(cy * w + cx) * 4 + 3], b"\xc9\x1a\x09", "annotations draw over the bubble")
        px = (self.bubble["y"] + 20) * w + self.bubble["x"] + 20
        self.assertEqual(out[2][px * 4:px * 4 + 3], plain[2][px * 4:px * 4 + 3], "the spotlight never dims the bubble")


class InsetRecipeTest(BrowserCase):
    def setUp(self):
        super().setUp()
        self.load()

    def recipe(self):
        return self.js("""() => { const PS = Palikkashot;
          const el = document.getElementById('user-name'); const r = PS.anchor.docRect(el);
          const a = PS.anchor.attach({ id: 'mag', type: 'inset', sx: r.x - 4, sy: r.y - 4, sw: r.w + 8, sh: r.h + 8,
                                      x: r.x + 300, y: r.y + 10, zoom: 2, shape: 'rounded', connector: 'cone', color: '#F2705E', width: 3 }, el, 'wrap');
          return { palikkashot: 1, url: location.href, viewport: { w: innerWidth, h: innerHeight }, scroll: { x: 0, y: 0 },
                   frame: { x: 0, y: 0, w: 1000, h: 700 }, scale: 1, frameStyle: null, salt: 's', options: {}, legend: false,
                   filters: [], keep: [], ops: [], annotations: [a] }; }""")

    def test_source_follows_the_element_and_bubble_keeps_its_offset(self):
        recipe = self.recipe()
        before = recipe["annotations"][0]
        self.page.goto(f"{self.base}/tests/fixtures/app.html?shift", wait_until="load")
        for p in engine_paths(False):
            self.page.add_script_tag(path=str(p))
        r = self.js("""(recipe) => { const s = Palikkashot.snapshot.snapshot();
          const { state, warnings } = Palikkashot.recipe.toState(s, JSON.parse(JSON.stringify(recipe)));
          return { a: state.annotations[0], warnings, live: Palikkashot.anchor.docRect(document.getElementById('user-name')) }; }""", recipe)
        a = r["a"]
        self.assertEqual(r["warnings"], [])
        self.assertAlmostEqual(a["sx"], r["live"]["x"] - 4, delta=1)
        self.assertAlmostEqual(a["sy"], r["live"]["y"] - 4, delta=1)
        self.assertAlmostEqual(a["sw"], r["live"]["w"] + 8, delta=1, msg="wrap: the source follows the new width")
        self.assertGreater(a["sy"], before["sy"] + 100)
        self.assertAlmostEqual(a["x"] - a["sx"], before["x"] - before["sx"], delta=0.01)
        self.assertAlmostEqual(a["y"] - a["sy"], before["y"] - before["sy"], delta=0.01)
        self.assertEqual(a["zoom"], 2)

    def test_runner_renders_inset_recipes(self):
        recipe = self.recipe()
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "mag.recipe.json"
            path.write_text(json.dumps(recipe), encoding="utf-8")
            for fmt in ("png", "svg"):
                proc = subprocess.run([sys.executable, str(ROOT / "runner" / "palikkashot_run.py"), str(path), "--strict", "--format", fmt],
                                      capture_output=True, text=True, timeout=120)
                self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)
            self.assertEqual(decode_png((Path(tmp) / "mag.png").read_bytes())[:2], (1000, 700))
            self.assertIn('data-inset="mag"', (Path(tmp) / "mag.svg").read_text(encoding="utf-8"))


class ClearPadTest(BrowserCase):
    def test_frame_padding_stops_short_of_neighbours(self):
        self.page.set_content("""<body style="margin:0;font:16px sans-serif">
          <div style="padding:40px 60px"><h1 id="h" style="margin:0 0 16px;font-size:30px;line-height:36px">Events</h1>
          <div style="display:flex;gap:10px"><nav id="nav" style="width:100px;height:200px;background:#eee"></nav>
          <div id="t" style="width:300px;height:100px;background:#ddd"><p style="margin:0">child</p></div></div>
          <p id="hidden" style="visibility:hidden;margin:0">hidden</p><p id="skip" style="margin:0">skipped</p></div></body>""")
        for p in engine_paths(False):
            self.page.add_script_tag(path=str(p))
        r = self.js("""() => { const PS = Palikkashot, t = document.getElementById('t');
          return { pads: PS.anchor.clearPad(t, 28), skipped: PS.anchor.clearPad(t, 28, { skip: [document.getElementById('skip')] }),
                   zero: PS.anchor.clearPad(t, 0) }; }""")
        # h1 is 16 px above, the nav 10 px left, the hidden paragraph doesn't count, "skipped" is 100 px below.
        self.assertEqual(r["pads"], {"top": 12, "right": 28, "bottom": 28, "left": 6})
        self.assertEqual(r["skipped"], r["pads"])
        self.assertEqual(r["zero"], {"top": 0, "right": 0, "bottom": 0, "left": 0})


if __name__ == "__main__":
    unittest.main()
