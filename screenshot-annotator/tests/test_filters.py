"""Abstraction filters and DOM anonymization on Scene clones."""
import unittest

from helpers import BrowserCase, decode_png

SETUP = """() => {
  const PS = Palikkashot;
  window.__scene = PS.snapshot.snapshot();
  window.__unmount = PS.snapshot.mountOffscreen(window.__scene);
  window.__byOrig = (root, id) => root.querySelector(`[data-ps-orig-id="${id}"]`);
}"""


class FilterTest(BrowserCase):
    def setUp(self):
        super().setUp()
        self.load()
        self.js(SETUP)

    def test_skeleton_makes_one_bar_per_line_and_keeps_layout(self):
        r = self.js("""() => {
          const s = __scene, root = s.el;
          const para = __byOrig(root, 'para');
          const before = para.getBoundingClientRect().height;
          const lines = document.getElementById('para').getClientRects().length; // block → 1
          const range = document.createRange(); range.selectNodeContents(document.getElementById('para'));
          const liveLines = new Set([...range.getClientRects()].map(r => Math.round(r.top))).size;
          Palikkashot.filters.apply(root, ['skeleton'], []);
          const spans = para.querySelectorAll('[data-ps-skel]');
          const barLines = new Set([...spans].flatMap(sp => [...sp.getClientRects()].map(r => Math.round(r.top)))).size;
          return { before, after: para.getBoundingClientRect().height, liveLines, barLines,
                   transparent: getComputedStyle(spans[0]).color, input: __byOrig(root, 'f-name').style.color };
        }""")
        self.assertGreaterEqual(r["liveLines"], 2)
        self.assertEqual(r["barLines"], r["liveLines"])
        self.assertEqual(r["before"], r["after"])
        self.assertEqual(r["transparent"], "rgba(0, 0, 0, 0)")
        self.assertEqual(r["input"], "transparent")

    def test_keep_exempts_elements_from_filters(self):
        r = self.js("""() => {
          const root = __scene.el;
          const keep = __byOrig(root, 'form').dataset.psId;
          Palikkashot.filters.apply(root, ['wireframe'], [keep]);
          return { keptSkel: __byOrig(root, 'form').querySelectorAll('[data-ps-skel]').length,
                   otherSkel: __byOrig(root, 'text').querySelectorAll('[data-ps-skel]').length,
                   keptFilter: __byOrig(root, 'form').style.filter,
                   otherFilter: __byOrig(root, 'text').style.filter,
                   photo: __byOrig(root, 'media').querySelectorAll('[data-ps-placeholder]').length,
                   avatarRound: root.querySelector('[alt=avatar]')?.style.backgroundImage.includes('circle') };
        }""")
        self.assertEqual(r["keptSkel"], 0)
        self.assertGreater(r["otherSkel"], 0)
        self.assertIn(r["keptFilter"], ("", "none"))
        self.assertIn("grayscale", r["otherFilter"])
        self.assertGreaterEqual(r["photo"], 2)  # photo + canvas image
        self.assertTrue(r["avatarRound"])

    def test_lorem_is_deterministic(self):
        r = self.js("""() => {
          const a = __scene.el.cloneNode(true), b = __scene.el.cloneNode(true);
          Palikkashot.filters.apply(a, ['lorem'], []);
          Palikkashot.filters.apply(b, ['lorem'], []);
          return { same: a.innerHTML === b.innerHTML, text: __byOrig(a, 'para').textContent.trim().slice(0, 30) };
        }""")
        self.assertTrue(r["same"])
        self.assertNotIn("Lorem text that", r["text"])

    def test_scan_and_anonymize_all(self):
        before = self.page_fingerprint()
        r = self.js("""() => {
          const root = __scene.el;
          const kinds = Palikkashot.filters.scan(root).map(h => h.kind).sort();
          const n = Palikkashot.filters.anonymizeAll(root, 'salt');
          return { kinds, n, html: root.innerHTML, note: __byOrig(root, 'f-note').getAttribute('value') };
        }""")
        for kind in ("email", "phone", "hetu", "iban", "name"):
            self.assertIn(kind, r["kinds"])
        for secret in ("asko.esimerkki@example.org", "123 4567", "131052-308T", "FI49 5000", "Asko Esimerkki",
                       "asko@example.org", "765 4321"):
            self.assertNotIn(secret, r["html"], f"{secret} survived anonymization")
        self.assertEqual(r["note"], "Typed by user")  # not PII, untouched
        self.assertEqual(before, self.page_fingerprint(), "live page must be untouched")

    def test_anonymize_element_by_click(self):
        r = self.js("""() => {
          const el = __byOrig(__scene.el, 'user-name');
          const kind = Palikkashot.filters.anonymizeElement(el, 's');
          return { kind, text: el.textContent };
        }""")
        self.assertEqual(r["kind"], "name")
        self.assertNotEqual(r["text"], "Asko Esimerkki")
        self.assertEqual(len(r["text"].split()), 2)

    def test_wireframe_render_has_no_original_text_pixels(self):
        png = self.js("""async () => {
          const PS = Palikkashot, s = __scene;
          PS.filters.apply(s.el, ['wireframe'], []);
          const o = await PS.render.render(s, { region: { x: 0, y: 0, w: 1000, h: 700 } });
          return o.canvas.toDataURL('image/png');
        }""")
        w, h, px = decode_png(png)
        saturated = sum(1 for i in range(0, len(px), 4) if max(px[i:i + 3]) - min(px[i:i + 3]) > 30)
        self.assertEqual(saturated, 0, "mute must leave no coloured pixels")


if __name__ == "__main__":
    unittest.main()
