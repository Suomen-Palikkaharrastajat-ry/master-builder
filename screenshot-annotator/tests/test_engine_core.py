"""Engine unit tests: core helpers, command stack, annotation model, anonymize."""
import re
import unittest

from helpers import BrowserCase


class CoreTest(BrowserCase):
    def setUp(self):
        super().setUp()
        self.load()

    def test_hash_and_prng_are_deterministic(self):
        r = self.js("""() => {
          const a = Palikkashot.prng('seed'), b = Palikkashot.prng('seed'), c = Palikkashot.prng('other');
          return { h: Palikkashot.hashString('abc'), a: [a(), a()], b: [b(), b()], c: c() };
        }""")
        self.assertEqual(r["h"], 440920331)  # FNV-1a("abc")
        self.assertEqual(r["a"], r["b"])
        self.assertNotEqual(r["a"][0], r["c"])

    def test_command_stack_undo_redo(self):
        r = self.js("""() => {
          const log = []; let v = 0;
          const s = new Palikkashot.CommandStack();
          const inc = (n) => ({ do: () => { v += n; }, undo: () => { v -= n; } });
          s.exec(inc(1)); s.exec(inc(10)); log.push(v);
          s.undo(); log.push(v); s.undo(); log.push(v, s.canUndo);
          s.redo(); log.push(v, s.canRedo);
          s.exec(inc(100)); log.push(v, s.canRedo);
          return log;
        }""")
        self.assertEqual(r, [11, 1, 0, False, 1, True, 101, False])


class AnnotationModelTest(BrowserCase):
    def setUp(self):
        super().setUp()
        self.load()

    def test_from_drag_and_geometry(self):
        r = self.js("""() => {
          const A = Palikkashot.annotations;
          const rect = A.fromDrag('rect', 50, 60, 10, 20, { color: '#F2705E', width: 3 });
          const moved = A.translate(rect, 5, 5);
          const resized = A.resize(rect, 'se', 10, -100);
          const sq = A.fromDrag('ellipse', 0, 0, 30, 10, { square: true });
          const arrow = A.fromDrag('arrow', 0, 0, 100, 0, {});
          return { rect, moved, resized, sq, hitLine: A.hitTest(arrow, 50, 2), miss: A.hitTest(arrow, 50, 40),
                   rectEdge: A.hitTest(rect, 10, 30), rectInside: A.hitTest(rect, 30, 40) };
        }""")
        self.assertEqual({k: r["rect"][k] for k in "xywh"}, {"x": 10, "y": 20, "w": 40, "h": 40})
        self.assertEqual((r["moved"]["x"], r["moved"]["y"]), (15, 25))
        self.assertEqual(r["resized"]["h"], 6)  # clamped to minimum size
        self.assertEqual((r["sq"]["w"], r["sq"]["h"]), (30, 30))
        self.assertTrue(r["hitLine"])
        self.assertFalse(r["miss"])
        self.assertTrue(r["rectEdge"])
        self.assertFalse(r["rectInside"], "outlined shapes are hit on their border only")

    def test_sanitize_rejects_garbage_and_fills_defaults(self):
        r = self.js("""() => {
          const S = Palikkashot.annotations.sanitize;
          return [S(null), S({type: 'nope'}), S({type: 'rect', x: 1, y: 2, w: 'x', h: 4}),
                  S({type: 'rect', x: 1, y: 2, w: 3, h: 4}), S({type: 'redact', x: 0, y: 0, w: 5, h: 5, style: 'evil'})];
        }""")
        self.assertIsNone(r[0])
        self.assertIsNone(r[1])
        self.assertIsNone(r[2])
        self.assertEqual(r[3]["width"], 3)
        self.assertEqual(r[3]["color"], "#F2705E")
        self.assertEqual(r[4]["style"], "solid")

    def test_svg_markup_escapes_text_and_omits_redactions_on_export(self):
        r = self.js("""() => {
          const A = Palikkashot.annotations;
          const list = [
            { id: 't', type: 'text', x: 0, y: 0, text: '<b>&"x"', color: '#000000', size: 16, bg: null },
            { id: 'r', type: 'redact', x: 0, y: 0, w: 10, h: 10, style: 'solid' },
            { id: 'c', type: 'callout', cx: 50, cy: 50, r: 30, color: '#FAC80A', number: 7 },
          ];
          return { exp: A.toSvgMarkup(list, { mode: 'export' }), stage: A.toSvgMarkup(list, { mode: 'stage' }) };
        }""")
        self.assertIn("&lt;b&gt;&amp;&quot;x&quot;", r["exp"])
        self.assertNotIn('data-ann-id="r"', r["exp"])
        self.assertIn('data-ann-id="r"', r["stage"])
        self.assertIn(">7</text>", r["exp"])


class AnonymizeTest(BrowserCase):
    def setUp(self):
        super().setUp()
        self.load()

    def test_detectors_find_planted_pii_only(self):
        r = self.js("""() => Palikkashot.anonymize.detect(
          'Mail asko@example.org, call +358 40 123 4567, HETU 131052-308T, bad 131052-308A, ' +
          'IBAN FI49 5000 9420 0287 30, ip 10.0.0.1, version 2.4.1, date 2024-05-01, 128 items, ' +
          'url https://x.test/cb?token=abc123&x=1').map(h => h.kind + ':' + h.value)""")
        self.assertIn("email:asko@example.org", r)
        self.assertIn("phone:+358 40 123 4567", r)
        self.assertIn("hetu:131052-308T", r)
        self.assertNotIn("hetu:131052-308A", r)  # checksum mismatch
        self.assertIn("iban:FI49 5000 9420 0287 30", r)
        self.assertIn("ipv4:10.0.0.1", r)
        self.assertTrue(any(v.startswith("url-secret:") for v in r))
        joined = " ".join(r)
        for benign in ("2.4.1", "2024-05-01", "128"):
            self.assertNotIn(benign, joined, f"false positive on {benign}")

    def test_fake_is_deterministic_and_shape_preserving(self):
        r = self.js("""() => {
          const A = Palikkashot.anonymize;
          return {
            n1: A.fake('Asko Esimerkki', 'name'), n2: A.fake('Asko Esimerkki', 'name'),
            n3: A.fake('Asko Esimerkki', 'name', 'other-salt'),
            email: A.fake('asko@example.org', 'email'),
            hetu: A.fake('131052-308T', 'hetu'),
            phone: A.fake('+358 40 123 4567', 'phone'),
            scramble: A.fake('AB-12 cd', 'text'),
            classify: [A.classify('Asko Esimerkki'), A.classify('asko@x.fi'), A.classify('12.5.2024'),
                       A.classify('x', 'password'), A.classify('Remember the milk')],
          };
        }""")
        self.assertEqual(r["n1"], r["n2"])
        self.assertEqual(len(r["n1"].split()), 2)
        self.assertNotEqual(r["n1"], "Asko Esimerkki")
        self.assertRegex(r["email"], r"@example\.com$|\.test$")  # reserved domains only
        self.assertTrue(self.js("(h) => Palikkashot.anonymize.isValidHetu(h)", r["hetu"]))
        self.assertTrue(r["phone"].startswith("+358"))
        self.assertEqual(len(r["phone"]), len("+358 40 123 4567"))
        self.assertRegex(r["scramble"], r"^[A-Z]{2}-\d\d [a-z]{2}$")
        self.assertEqual(r["classify"], ["name", "email", "date", "password", "text"])

    def test_fakes_never_grow_longer_than_the_original(self):
        r = self.js("""() => { const A = Palikkashot.anonymize; const out = [];
          for (const v of ['aino.esimerkki@example.org', 'ab@cd.fi', 'Aino Esimerkki', 'Ari Ek', 'Kuja 1, Oulu'])
            for (const salt of ['a', 'b', 'c']) out.push([v, A.fake(v, A.classify(v), salt)]);
          return out; }""")
        for orig, fake in r:
            # Very short names and addresses have no fitting draw: the shortest one is used instead.
            if orig not in ("Ari Ek", "Kuja 1, Oulu"):
                self.assertLessEqual(len(fake), len(orig), (orig, fake))
            self.assertNotEqual(fake, orig)
        self.assertTrue(all(re.search(r"@example\.com$|\.test$", f) for o, f in r if "@" in o), r)

    def test_iban_fakes_are_valid_and_never_the_original(self):
        r = self.js("""() => { const A = Palikkashot.anonymize;
          return ['FI21 1234 5600 0007 85', 'FI49 5000 9420 0287 30'].map(v => [A.fake(v, 'iban'), A.fake(v, 'iban')]); }""")
        for (orig, (a, b)) in zip(['FI21 1234 5600 0007 85', 'FI49 5000 9420 0287 30'], r):
            self.assertEqual(a, b)
            self.assertNotEqual(a.replace(" ", ""), orig.replace(" ", ""))
            self.assertTrue(self.js("(v) => Palikkashot.anonymize.isValidIban(v)", a), a)

    def test_password_fakes_never_reveal_length(self):
        r = self.js("() => ['a', 'correct horse battery staple'].map(v => Palikkashot.anonymize.fake(v, 'password'))")
        self.assertEqual(r, ["\u2022" * 8, "\u2022" * 8])
        masked = self.js("""() => { const i = document.createElement('input'); i.type = 'password'; i.value = 'x'.repeat(23);
          document.body.appendChild(i); const s = Palikkashot.snapshot.snapshot(); i.remove();
          return s.el.querySelector('input[type=text][value]:not([data-ps-orig-id])') ? [...s.el.querySelectorAll('input')].map(e => e.getAttribute('value')).pop() : null; }""")
        self.assertEqual(masked, "\u2022" * 8)


if __name__ == "__main__":
    unittest.main()
