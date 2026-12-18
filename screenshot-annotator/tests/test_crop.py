"""Crop to essentials: bands between Keep elements and annotations cut out at render time.

The fixture is solid colour blocks (no text), so every pixel assertion is independent of font metrics:
top 0–100 (blue), gap1 100–500 (green), mid 500–600 (yellow), gap2 600–900 (green), bottom 900–1000 (orange),
tail 1000–1200 (green). Green is the "uninteresting" sentinel.
"""
import json
import unittest

from helpers import BrowserCase, decode_png
from test_stage_ui import StageCase

SETUP = """() => {
  const PS = Palikkashot;
  window.__scene = PS.snapshot.snapshot();
  PS.snapshot.mountOffscreen(window.__scene)();
  window.__id = (orig) => __scene.el.querySelector(`[data-ps-orig-id="${orig}"]`).dataset.psId;
  window.__region = { x: 0, y: 0, w: 640, h: 1200 };
  /** Render the scene with a crop of the given Keep elements and annotations. */
  window.__cropRender = async (keepOrig, annotations, opts = {}) => {
    const root = __scene.el.cloneNode(true);
    const keep = keepOrig.map(__id);
    const plan = PS.crop.plan(__region, PS.crop.measure(root, keep), annotations, opts.crop || {});
    const ro = { root, region: __region, scale: 1, annotations, crop: plan, scheme: opts.scheme };
    if (opts.svg) return { plan, svg: await PS.render.renderSvg(__scene, ro) };
    const out = await PS.render.render(__scene, ro);
    return { plan, png: out.canvas.toDataURL('image/png'), w: out.canvas.width, h: out.canvas.height };
  };
}"""

BLUE, GREEN, YELLOW, ORANGE, DARK = (37, 99, 235), (0, 255, 0), (255, 255, 0), (255, 136, 0), (5, 19, 29)
MAGENTA = (255, 0, 255)


def column(img, x):
    w, h, px = img
    return [tuple(px[(y * w + x) * 4:(y * w + x) * 4 + 3]) for y in range(h)]


def near(c, ref, tol=12):
    return all(abs(a - b) <= tol for a, b in zip(c, ref))


def rows(col, ref):
    return [y for y, c in enumerate(col) if near(c, ref)]


class CropPlanTest(BrowserCase):
    def setUp(self):
        super().setUp()
        self.page.set_content("<html><body></body></html>")
        from helpers import engine_paths
        for p in engine_paths():
            self.page.add_script_tag(path=str(p))

    def plan(self, keep, annotations=None, opts=None):
        return self.js("([k, a, o]) => Palikkashot.crop.plan({ x: 0, y: 0, w: 640, h: 1200 }, k, a, o)", [keep, annotations or [], opts or {}])

    def test_two_keeps_far_apart(self):
        p = self.plan([{"x": 20, "y": 0, "w": 600, "h": 100}, {"x": 20, "y": 900, "w": 600, "h": 100}])
        self.assertTrue(p["cut"])
        self.assertEqual([(s["y0"], s["y1"]) for s in p["segments"]], [(0, 116), (884, 1016)])
        self.assertEqual(p["height"], 116 + 24 + 132)
        self.assertEqual(p["segments"][1]["dy"], 140 - 884)
        self.assertEqual([(b["y0"], b["y1"]) for b in p["removed"]], [(116, 884), (1016, 1200)])

    def test_small_gaps_stay_and_edges_option(self):
        p = self.plan([{"x": 0, "y": 100, "w": 10, "h": 100}, {"x": 0, "y": 250, "w": 10, "h": 100}])
        self.assertEqual(len(p["segments"]), 1)  # 50 px apart, padded to 18 < gap 48
        self.assertEqual([(b["y0"], b["y1"]) for b in p["removed"]], [(0, 84), (366, 1200)])
        q = self.plan([{"x": 0, "y": 100, "w": 10, "h": 100}, {"x": 0, "y": 700, "w": 10, "h": 100}], opts={"edges": False})
        self.assertEqual((q["segments"][0]["y0"], q["segments"][-1]["y1"]), (0, 1200))
        self.assertEqual(len(q["removed"]), 1)

    def test_nothing_essential_means_no_cut(self):
        p = self.plan([])
        self.assertFalse(p["cut"])
        self.assertEqual(p["height"], 1200)
        self.assertTrue(p["warnings"])

    def test_annotations_and_redactions_are_essential(self):
        keep = [{"x": 20, "y": 0, "w": 600, "h": 100}, {"x": 20, "y": 900, "w": 600, "h": 100}]
        redact = {"id": "r", "type": "redact", "style": "solid", "x": 20, "y": 300, "w": 600, "h": 40}
        p = self.plan(keep, [redact])
        self.assertEqual([(s["y0"], s["y1"]) for s in p["segments"]], [(0, 116), (284, 356), (884, 1016)])
        inset = {"id": "i", "type": "inset", "sx": 20, "sy": 700, "sw": 40, "sh": 20, "zoom": 2, "x": 100, "y": 520,
                 "shape": "rounded", "connector": "cone", "color": "#C91A09", "width": 3}
        q = self.plan(keep, [inset])
        # Source (700–720) and bubble (520–560) are one span: the connector never crosses a cut.
        self.assertIn((504, 736), [(s["y0"], s["y1"]) for s in q["segments"]])

    def test_an_annotation_bridging_a_gap_is_reported(self):
        keep = [{"x": 20, "y": 0, "w": 600, "h": 100}, {"x": 20, "y": 900, "w": 600, "h": 100}]
        arrow = {"id": "a1", "type": "arrow", "x1": 40, "y1": 60, "x2": 40, "y2": 950, "color": "#C91A09", "width": 3}
        p = self.plan(keep, [arrow])
        self.assertFalse(p["cut"] and any(b["y0"] < 950 and b["y1"] > 60 and not b.get("edge") for b in p["removed"]))
        self.assertTrue(any("a1" in w for w in p["warnings"]))

    def test_annotations_move_with_their_segment(self):
        r = self.js("""() => {
          const p = Palikkashot.crop.plan({ x: 0, y: 0, w: 640, h: 1200 }, [{ x: 20, y: 0, w: 600, h: 100 }, { x: 20, y: 900, w: 600, h: 100 }], [], {});
          return [Palikkashot.crop.mapAnnotation(p, { type: 'rect', x: 10, y: 895, w: 620, h: 110 }).y,
                  Palikkashot.crop.mapAnnotation(p, { type: 'callout', cx: 30, cy: 20, r: 20 }).cy,
                  Palikkashot.crop.mapAnnotation(p, { type: 'arrow', x1: 0, y1: 910, x2: 50, y2: 990 }).y2];
        }""")
        self.assertEqual(r, [151, 20, 246])

    def test_options_normalized(self):
        r = self.js("""() => [Palikkashot.crop.normalize(null), Palikkashot.crop.normalize({ gap: -5, pad: 'x', marker: 'zap' }),
                             Palikkashot.crop.normalize({ gap: 100, pad: 8, marker: 'dots', edges: false })]""")
        self.assertIsNone(r[0])
        self.assertEqual(r[1], {"gap": 32, "pad": 16, "marker": "torn", "edges": True})
        self.assertEqual(r[2], {"gap": 100, "pad": 8, "marker": "dots", "edges": False})


class CropRenderTest(BrowserCase):
    def setUp(self):
        super().setUp()
        self.load("crop.html")
        self.js(SETUP)

    def render(self, keep, annotations=None, **opts):
        return self.js("([k, a, o]) => __cropRender(k, a, o)", [keep, annotations or [], opts])

    def test_bands_are_cut_and_stitched(self):
        r = self.render(["top", "bottom"])
        img = decode_png(r["png"])
        self.assertEqual((img[0], img[1]), (640, 272))
        col = column(img, 300)
        self.assertEqual(rows(col, BLUE), list(range(0, 100)))
        self.assertEqual(rows(col, ORANGE), list(range(156, 256)))
        self.assertEqual(rows(col, YELLOW), [])                       # mid was cut out
        self.assertEqual(len(rows(col, GREEN)), 48)                   # only the 16 px paddings remain
        self.assertTrue(near(col[128], (249, 250, 251), 3))          # torn-edge marker band (#F9FAFB)

    def test_annotation_moves_with_its_content(self):
        rect = {"id": "m", "type": "rect", "x": 10, "y": 895, "w": 620, "h": 110, "color": "#FF00FF", "width": 4}
        r = self.render(["top", "bottom"], [rect])
        img = decode_png(r["png"])
        # The rect is essential too: its padded box (879–1021) joins the bottom Keep's segment.
        dy = r["plan"]["segments"][-1]["dy"]
        self.assertEqual(dy, 140 - 879)
        hits = rows(column(img, 10), MAGENTA)
        self.assertTrue(hits)
        self.assertLessEqual(abs(hits[0] - (895 + dy)), 3)            # top edge at the moved y …
        self.assertLessEqual(abs(hits[-1] - (1005 + dy)), 3)          # … and the bottom edge too
        self.assertEqual(rows(column(img, 300), YELLOW), [])

    def test_redactions_are_kept_whole(self):
        redact = {"id": "r", "type": "redact", "style": "solid", "x": 20, "y": 300, "w": 600, "h": 40}
        r = self.render(["top", "bottom"], [redact])
        img = decode_png(r["png"])
        col = column(img, 300)
        dark = rows(col, DARK)
        self.assertEqual(len(dark), 40)                               # the whole redaction box, nothing cut from it
        self.assertEqual(dark, list(range(dark[0], dark[0] + 40)))
        self.assertEqual(rows(col, YELLOW), [])

    def test_dots_marker_and_dark_scheme(self):
        r = self.render(["top", "bottom"], crop={"marker": "dots"}, scheme="dark")
        img = decode_png(r["png"])
        col = column(img, 100)
        self.assertTrue(near(col[121], (11, 31, 45), 3))             # dark band (#0B1F2D) above the dashed rule
        self.assertEqual(img[1], 272)

    def test_svg_export_matches(self):
        rect = {"id": "m", "type": "rect", "x": 10, "y": 895, "w": 620, "h": 110, "color": "#FF00FF", "width": 4}
        r = self.render(["top", "bottom"], [rect], svg=True)
        svg = r["svg"]
        self.assertEqual(r["plan"]["height"], 282)
        self.assertIn('height="282"', svg.split(">", 2)[1])
        self.assertIn('viewBox="0 0 640 282"', svg)
        self.assertIn('y="156"', svg)                                  # 895 moved up by 739

    def test_deterministic(self):
        a = self.render(["top", "mid", "bottom"])["png"]
        b = self.render(["top", "mid", "bottom"])["png"]
        self.assertEqual(a, b)

    def test_recipe_round_trip_and_run(self):
        r = self.js("""async () => {
          const PS = Palikkashot;
          const state = { ...PS.recipe.emptyState(), keep: [__id('top'), __id('bottom')], frame: { x: 0, y: 0, w: 640, h: 1200 },
                          crop: PS.crop.normalize({ marker: 'dots' }) };
          const recipe = PS.recipe.fromState(__scene, state);
          const back = PS.recipe.toState(__scene, JSON.parse(JSON.stringify(recipe))).state;
          const out = await PS.recipe.run(recipe, {});
          const off = await PS.recipe.run({ ...recipe, crop: null }, {});
          return { crop: recipe.crop, back: back.crop, h: out.height, notes: out.notes, warnings: out.warnings, offH: off.height };
        }""")
        self.assertEqual(r["crop"], {"gap": 48, "pad": 16, "marker": "dots", "edges": True})
        self.assertEqual(r["back"], r["crop"])
        self.assertEqual(r["h"], 272)
        self.assertEqual(r["offH"], 1200)
        self.assertEqual(r["warnings"], [])


class StageCropTest(StageCase):
    def test_menu_toggle_preview_bands_export_and_undo(self):
        self.js("""() => {
          const ui = Palikkashot.ui.current;
          ui.setFrame('full');
          const id = (o) => ui.displayRoot.querySelector(`[data-ps-orig-id="${o}"]`).dataset.psId;
          ui.commit('Keep', (s) => { s.keep = [id('profile'), id('text')]; });
        }""")
        self.page.click("[data-menu=simplify]")
        self.page.click("[data-crop=toggle]")
        st = self.state()
        self.assertEqual(st["crop"]["marker"], "torn")
        bands = self.js("() => document.getElementById('palikkashot-host').shadowRoot.querySelectorAll('[data-crop-band]').length")
        self.assertGreaterEqual(bands, 1)
        self.page.click("[data-crop-marker=dots]")
        self.assertEqual(self.state()["crop"]["marker"], "dots")
        h = self.js("async () => (await Palikkashot.ui.current.renderOutput('png')).height")
        self.assertLess(h, self.state()["frame"]["h"])
        recipe = self.js("() => Palikkashot.recipe.fromState(Palikkashot.ui.current.scene, Palikkashot.ui.current.state)")
        self.assertEqual(recipe["crop"]["marker"], "dots")
        self.page.keyboard.press("Escape")
        self.page.keyboard.press("Control+z")
        self.page.keyboard.press("Control+z")
        self.assertIsNone(self.state()["crop"])
        bands = self.js("() => document.getElementById('palikkashot-host').shadowRoot.querySelectorAll('[data-crop-band]').length")
        self.assertEqual(bands, 0)
        self.assertEqual(self.fingerprint, self.page_fingerprint())
        self.assertEqual(self.errors, [])

    def test_neutral_and_brand_are_in_the_simplify_menu(self):
        self.page.click("[data-menu=simplify]")
        self.page.click("[data-filter=neutral]")
        self.page.click("[data-filter=brand]")
        self.assertEqual(self.state()["filters"], ["neutral", "brand"])
        self.page.click("[data-neutral-inkeep]")
        self.assertEqual(self.state()["options"]["neutral"], {"inKeep": True})
        txt = self.js("() => Palikkashot.ui.current.displayRoot.querySelector('[data-ps-orig-id=text]').textContent")
        self.assertNotIn("2024-05-01", txt)  # the date in the fixture's About card is neutral now
        self.assertEqual(self.fingerprint, self.page_fingerprint())
        self.assertEqual(self.errors, [])

    def test_team_style_sets_the_neutral_date_and_brand_palette(self):
        r = self.js("""() => {
          const ui = Palikkashot.ui.current;
          const res = ui.importStyle({ palikkashotStyle: 1, neutral: { date: '2025-05-05' }, theme: { accent: '#112233' } });
          const exported = ui.currentStyle();
          return { errors: res.errors, options: JSON.parse(JSON.stringify(ui.state.options)), neutral: exported.neutral, theme: exported.theme };
        }""")
        self.assertEqual(r["errors"], [])
        self.assertEqual(r["options"]["neutral"], {"date": "2025-05-05"})
        self.assertEqual(r["options"]["brand"], {"palette": {"accent": "#112233"}})
        self.assertEqual(r["neutral"], {"date": "2025-05-05"})
        self.assertEqual(r["theme"], {"accent": "#112233"})
        self.page.keyboard.press("Control+z")
        self.assertNotIn("brand", self.state()["options"])


if __name__ == "__main__":
    unittest.main()
