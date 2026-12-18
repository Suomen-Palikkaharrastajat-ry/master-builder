"""Brand colours: recolour a clone to the palette, every text at WCAG AA, Keep untouched."""
import unittest

from helpers import BrowserCase

PALETTE = {"#FFFFFF", "#F9FAFB", "#E5E7EB", "#9CA3AF", "#6B7280", "#05131D", "#FAC80A", "#C91A09", "#237841"}

SETUP = """() => {
  const PS = Palikkashot;
  window.__scene = PS.snapshot.snapshot();
  PS.snapshot.mountOffscreen(window.__scene)();
  window.__byOrig = (root, id) => root.querySelector(`[data-ps-orig-id="${id}"]`);
  /** Mount a clone in an isolated shadow root (as the stage does) and run fn(root); then remove it. */
  window.__mounted = (root, fn) => {
    const host = document.createElement('div');
    host.style.cssText = 'position:absolute;left:-30000px;top:0';
    host.attachShadow({ mode: 'open' }).appendChild(root);
    document.body.appendChild(host);
    try { return fn(root); } finally { host.remove(); }
  };
  const parse = (s) => { const m = /rgba?\\(([^)]+)\\)/.exec(s); if (!m) return null; const p = m[1].split(/[ ,/]+/).filter(Boolean).map(Number); return [p[0], p[1], p[2], p[3] ?? 1]; };
  const lin = (c) => { c /= 255; return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); };
  const lum = (c) => 0.2126 * lin(c[0]) + 0.7152 * lin(c[1]) + 0.0722 * lin(c[2]);
  const over = (t, b) => [0, 1, 2].map((i) => t[i] * t[3] + b[i] * (1 - t[3])).concat([1]);
  /** Independent check: computed colours of a mounted root, background composited up the ancestor chain. */
  window.__contrasts = (root, skip) => {
    const bgOf = (el) => {
      const chain = [];
      for (let e = el; e; e = e.parentElement) { chain.push(e); if (e === root) break; }
      let bg = [255, 255, 255, 1];
      for (const e of chain.reverse()) {
        const cs = getComputedStyle(e);
        // A gradient without a background colour: its first stop stands in (the same approximation as brand.js).
        const c = parse(cs.backgroundColor) && parse(cs.backgroundColor)[3] > 0 ? parse(cs.backgroundColor)
          : (/gradient/.test(cs.backgroundImage) ? parse(cs.backgroundImage) : null);
        if (c && c[3] > 0) bg = over(c, bg);
      }
      return bg;
    };
    const out = [];
    const owners = new Set();
    const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let n;
    while ((n = w.nextNode())) if (n.nodeValue.trim() && !n.parentElement.closest('svg')) owners.add(n.parentElement);
    for (const el of owners) {
      if (skip && skip(el)) continue;
      const cs = getComputedStyle(el);
      const bg = bgOf(el);
      const fg = over(parse(cs.webkitTextFillColor) || parse(cs.color), bg);
      const a = lum(fg), b = lum(bg);
      const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
      const size = parseFloat(cs.fontSize), weight = parseFloat(cs.fontWeight);
      const need = size >= 24 || (size >= 18.66 && weight >= 700) ? 3 : 4.5;
      out.push({ id: el.getAttribute('data-ps-orig-id') || el.tagName, text: el.textContent.trim().slice(0, 30), ratio, need });
    }
    return out;
  };
  window.__hex = (s) => { const c = parse(s); return c ? '#' + c.slice(0, 3).map((v) => Math.round(v).toString(16).padStart(2, '0')).join('').toUpperCase() : null; };
  window.__brand = (keepIds = [], opts = {}) => {
    const root = __scene.el.cloneNode(true);
    const keep = keepIds.map((id) => __byOrig(root, id).dataset.psId);
    Palikkashot.filters.apply(root, ['brand'], keep, opts);
    return root;
  };
}"""


class BrandTest(BrowserCase):
    def setUp(self):
        super().setUp()
        self.load("brand.html")
        self.js(SETUP)

    def test_mapping_by_lightness_and_hue(self):
        r = self.js("""() => {
          const m = (c) => __hex(Palikkashot.brand.mapColor(c));
          return { blue: m('#2563eb'), violet: m('#7c3aed'), red: m('#dc2626'), green: m('#16a34a'), amber: m('#f59e0b'),
                   tint: m('#eff6ff'), grey: m('#9ca3af'), nearBlack: m('#1f2937'), white: m('#ffffff'), lightGrey: m('#f3f4f6'),
                   alpha: Palikkashot.brand.mapColor('rgba(37, 99, 235, 0.4)') };
        }""")
        self.assertEqual(r["blue"], "#05131D")
        self.assertEqual(r["violet"], "#05131D")
        self.assertEqual(r["red"], "#C91A09")
        self.assertEqual(r["green"], "#237841")
        self.assertEqual(r["amber"], "#FAC80A")
        self.assertIn(r["tint"], ("#F9FAFB", "#FFFFFF"))
        self.assertEqual(r["grey"], "#9CA3AF")
        self.assertEqual(r["nearBlack"], "#05131D")
        self.assertEqual(r["white"], "#FFFFFF")
        self.assertIn(r["lightGrey"], ("#F9FAFB", "#E5E7EB"))
        self.assertEqual(r["alpha"], "rgba(5, 19, 29, 0.4)")

    def test_every_text_passes_wcag_aa(self):
        r = self.js("""() => {
          const before = __mounted(__scene.el.cloneNode(true), (root) => __contrasts(root));
          const after = __mounted(__brand(), (root) => __contrasts(root));
          return { before: before.filter((c) => c.ratio < c.need).length, after: after.filter((c) => c.ratio < c.need - 0.01), n: after.length };
        }""")
        self.assertGreater(r["before"], 0, "the fixture starts with contrast problems")
        self.assertGreater(r["n"], 8)
        self.assertEqual(r["after"], [])

    def test_colours_come_from_the_palette(self):
        r = self.js("""() => __mounted(__brand(['kept']), (root) => {
          const kept = __byOrig(root, 'kept');
          const out = new Set();
          for (const el of [root, ...root.querySelectorAll('*')]) {
            if (kept.contains(el) || el.closest('svg') && el.tagName !== 'svg' && el.tagName !== 'circle') continue;
            const cs = getComputedStyle(el);
            for (const p of ['color', 'backgroundColor', 'borderTopColor']) {
              const v = cs[p];
              if (/rgba\\(0, 0, 0, 0\\)/.test(v)) continue;
              out.add(__hex(v));
            }
          }
          const circle = root.querySelector('circle');
          return { used: [...out], fill: __hex(circle.getAttribute('fill')), shadow: getComputedStyle(__byOrig(root, 'btn')).boxShadow,
                   header: __byOrig(root, 'head').style.backgroundImage };
        })""")
        self.assertEqual(set(r["used"]) - PALETTE, set())
        self.assertEqual(r["fill"], "#05131D")
        self.assertIn("rgba(5, 19, 29", r["shadow"])
        self.assertNotIn("124, 58, 237", r["header"])  # gradient stops mapped too

    def test_keep_looks_exactly_as_before(self):
        r = self.js("""() => {
          const look = (root) => [...__byOrig(root, 'kept').querySelectorAll('*'), __byOrig(root, 'kept')].map((el) => {
            const cs = getComputedStyle(el);
            return [cs.color, cs.borderTopColor, el.textContent];
          });
          const bgChain = (root) => { const el = __byOrig(root, 'kept'); return __contrasts(root, (e) => !__byOrig(root, 'kept').contains(e)).map((c) => c.ratio.toFixed(2)); };
          const a = __mounted(__scene.el.cloneNode(true), (root) => ({ look: look(root), ratios: bgChain(root) }));
          const b = __mounted(__brand(['kept']), (root) => ({ look: look(root), ratios: bgChain(root),
            violet: __hex(getComputedStyle(__byOrig(root, 'violet')).backgroundColor) }));
          return { a, b };
        }""")
        self.assertEqual(r["a"]["look"], r["b"]["look"])
        self.assertEqual(r["a"]["ratios"], r["b"]["ratios"])  # same text on the same (pinned) background
        self.assertIn(r["b"]["violet"], PALETTE)               # while the page around it was recoloured

    def test_images_untouched_and_live_page_unchanged(self):
        fp = self.page_fingerprint()
        r = self.js("""() => { const root = __brand(); const img = __byOrig(root, 'photo');
          return { tag: img.tagName, src: img.getAttribute('src'), filter: img.style.filter }; }""")
        self.assertEqual(r["tag"], "IMG")
        self.assertTrue(r["src"].endswith("photo.png"))  # the pixels are the photo's own: no filter, no swap
        self.assertIn(r["filter"], ("", "none"))
        self.assertEqual(fp, self.page_fingerprint())

    def test_deterministic(self):
        a = self.js("() => new XMLSerializer().serializeToString(__brand(['kept']))")
        b = self.js("() => new XMLSerializer().serializeToString(__brand(['kept']))")
        self.assertEqual(a, b)

    def test_custom_palette_from_options_and_style(self):
        r = self.js("""() => {
          const PS = Palikkashot;
          const palette = { accent: '#1D3557', highlight: '#FFB703', danger: '#9B2226', success: '#2A9D8F',
                            neutrals: ['#FFFFFF', '#F1FAEE', '#A8DADC', '#457B9D', '#1D3557'] };
          const root = __brand([], { brand: { palette } });
          const btn = __hex(__byOrig(root, 'btn').style.backgroundColor);
          const ok = PS.style.validate({ palikkashotStyle: 1, theme: palette });
          const bad = PS.style.validate({ palikkashotStyle: 1, theme: { accent: 'blue' } });
          const badList = PS.style.validate({ palikkashotStyle: 1, theme: { neutrals: ['#FFFFFF'] } });
          const base = { palikkashot: 1, url: location.href, viewport: { w: 1000, h: 700 }, filters: [], annotations: [] };
          const filled = PS.style.applyToRecipe(base, ok.style);
          const own = { ...base, options: { brand: { palette: { accent: '#000000' } } } };
          const kept = PS.style.applyToRecipe(own, ok.style);
          const over = PS.style.applyToRecipe(own, ok.style, 'override');
          const st = PS.recipe.toState(__scene, filled).state;
          return { btn, okErr: ok.errors, bad: bad.errors.length, badList: badList.errors.length, filled: filled.options.brand.palette.accent,
                   filters: filled.filters, kept: kept.options.brand.palette.accent, over: over.options.brand.palette.accent, state: st.options.brand.palette.accent };
        }""")
        self.assertEqual(r["btn"], "#1D3557")
        self.assertEqual(r["okErr"], [])
        self.assertEqual(r["bad"], 1)
        self.assertEqual(r["badList"], 1)
        self.assertEqual(r["filled"], "#1D3557")
        self.assertEqual(r["filters"], [])  # a style never switches the brand filter on
        self.assertEqual(r["kept"], "#000000")
        self.assertEqual(r["over"], "#1D3557")
        self.assertEqual(r["state"], "#1D3557")


if __name__ == "__main__":
    unittest.main()
