"""Snapshot fidelity + rendering: the clone must look like the page, and the page must not change."""
import unittest

from helpers import BrowserCase, decode_png, diff_ratio

SNAP_AND_RENDER = """async ({ region, scale, annotations, frame }) => {
  const PS = Palikkashot;
  const scene = PS.snapshot.snapshot();
  const unmount = PS.snapshot.mountOffscreen(scene);
  const assets = await PS.snapshot.inlineAssets(PS.snapshot.collectAssetUrls(scene.el));
  await PS.snapshot.collectFontCss(scene);
  const out = await PS.render.render(scene, { region: region || scene.viewport, scale: scale || 1,
                                              annotations: annotations || [], assets, frame });
  unmount();
  return { png: out.canvas.toDataURL('image/png'), w: out.canvas.width, h: out.canvas.height,
           scene: { w: scene.width, h: scene.height } };
}"""


class SnapshotTest(BrowserCase):
    def setUp(self):
        super().setUp()
        self.load()

    def test_snapshot_does_not_touch_the_page(self):
        self.page.mouse.wheel(0, 300)
        self.page.wait_for_timeout(100)
        before = self.page_fingerprint()
        self.js(SNAP_AND_RENDER, {})
        self.assertEqual(before, self.page_fingerprint())
        self.assertEqual(self.errors, [])

    def test_clone_keeps_state_the_dom_does_not_show(self):
        r = self.js("""() => {
          const s = Palikkashot.snapshot.snapshot();
          const q = (sel) => s.el.querySelector(sel);
          const byOrig = (id) => s.el.querySelector(`[data-ps-orig-id="${id}"]`);
          return {
            note: byOrig('f-note').getAttribute('value'),
            checked: byOrig('f-check').hasAttribute('checked'),
            pseudo: q('[data-ps-pseudo="before"]')?.textContent,
            shadow: byOrig('shadow-text')?.textContent,
            canvasIsImg: byOrig('canvas')?.tagName,
            scripts: s.el.querySelectorAll('script,style,link').length,
            links: s.el.querySelectorAll('a[href]').length,
            origMapped: s.orig(byOrig('user-name').dataset.psId) === document.getElementById('user-name'),
            scrolledKid: byOrig('scroller').firstElementChild.style.translate,
            scrollerOverflow: [byOrig('scroller').style.overflowX, byOrig('scroller').style.overflowY],
          };
        }""")
        self.assertEqual(r["note"], "Typed by user")
        self.assertTrue(r["checked"])
        self.assertIn("■", r["pseudo"])
        self.assertEqual(r["shadow"], "Shadow content")
        self.assertEqual(r["canvasIsImg"], "IMG")
        self.assertEqual(r["scripts"], 0)
        self.assertEqual(r["links"], 0)
        self.assertTrue(r["origMapped"])
        self.assertEqual(r["scrolledKid"], "0px -40px")
        self.assertEqual(r["scrollerOverflow"], ["hidden", "hidden"], "clones never paint scrollbars")

    def test_ua_styled_inherited_props_survive(self):
        r = self.js("""() => {
          const s = Palikkashot.snapshot.snapshot(); const un = Palikkashot.snapshot.mountOffscreen(s);
          const out = ['f-name', 'brand'].map(id => {
            const c = getComputedStyle(s.el.querySelector(`[data-ps-orig-id="${id}"]`));
            const l = getComputedStyle(document.getElementById(id));
            return [c.fontFamily === l.fontFamily, c.fontSize === l.fontSize, c.color === l.color];
          });
          un(); return out;
        }""")
        self.assertEqual(r, [[True, True, True]] * 2)

    def test_viewport_render_matches_real_screenshot(self):
        for scroll in (0, 420):
            with self.subTest(scroll=scroll):
                self.js(f"window.scrollTo(0, {scroll})")
                self.page.wait_for_timeout(100)
                real = decode_png(self.page.screenshot())
                out = self.js(SNAP_AND_RENDER, {})
                ours = decode_png(out["png"])
                ratio = diff_ratio(real, ours)
                self.assertLess(ratio, 0.02, f"{ratio:.2%} of pixels differ at scroll {scroll}")

    def test_scale_and_full_page(self):
        out = self.js(SNAP_AND_RENDER, {"scale": 2})
        self.assertEqual((out["w"], out["h"]), (2000, 1400))
        full = self.js("""async () => { const PS = Palikkashot; const s = PS.snapshot.snapshot();
          const un = PS.snapshot.mountOffscreen(s);
          const o = await PS.render.render(s, { region: { x: 0, y: 0, w: s.width, h: s.height } }); un();
          const ctx = o.canvas.getContext('2d');
          // Sticky header colour (#05131D) must appear exactly once at the top of a full-page render.
          let bands = 0, prev = false;
          for (let y = 0; y < o.canvas.height; y++) {
            const d = ctx.getImageData(5, y, 1, 1).data;
            const dark = d[0] < 20 && d[1] < 30 && d[2] < 40;
            if (dark && !prev) bands++;
            prev = dark;
          }
          return { h: o.canvas.height, sh: s.height, bands };
        }""")
        self.assertEqual(full["h"], full["sh"])
        self.assertGreater(full["h"], 1500)
        self.assertEqual(full["bands"], 1)

    def test_frame_adds_padding(self):
        out = self.js(SNAP_AND_RENDER, {"region": {"x": 0, "y": 0, "w": 300, "h": 200},
                                        "frame": {"padding": 20, "background": "#ffffff"}})
        self.assertEqual((out["w"], out["h"]), (340, 240))


class RedactionTest(BrowserCase):
    def setUp(self):
        super().setUp()
        self.load()

    def _region_stats(self, style):
        rect = self.js("""() => { const r = document.getElementById('contact').getBoundingClientRect();
                         return { x: r.left + scrollX, y: r.top + scrollY, w: r.width, h: r.height }; }""")
        ann = [{"id": "r", "type": "redact", "style": style, **rect}]
        out = self.js(SNAP_AND_RENDER, {"annotations": ann})
        w, h, px = decode_png(out["png"])
        colors = set()
        x0, y0 = int(rect["x"]) + 2, int(rect["y"]) + 2
        for y in range(y0, y0 + int(rect["h"]) - 4):
            for x in range(x0, x0 + int(rect["w"]) - 4):
                i = (y * w + x) * 4
                colors.add(px[i:i + 3])
        return colors

    def test_solid_redaction_is_uniform(self):
        self.assertEqual(self._region_stats("solid"), {b"\x05\x13\x1d"})

    def test_pixelate_destroys_text_detail(self):
        colors = self._region_stats("pixelate")
        # Text has hundreds of anti-aliased shades; coarse blocks leave at most one colour per block,
        # and averaging a block never keeps text-dark pixels.
        self.assertLess(len(colors), 80)
        self.assertEqual([c for c in colors if max(c) < 90], [])

    def test_blur_destroys_text_detail(self):
        colors = self._region_stats("blur")
        dark = [c for c in colors if max(c) < 90]
        self.assertEqual(dark, [], "no near-black text pixels may survive the blur")


if __name__ == "__main__":
    unittest.main()
