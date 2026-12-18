"""Neutral data: volatile values become fixed demo values that never follow the live data."""
import re
import unittest

from helpers import BrowserCase

SETUP = """() => {
  const PS = Palikkashot;
  window.__snap = () => {
    const scene = PS.snapshot.snapshot();
    PS.snapshot.mountOffscreen(scene)();
    return scene;
  };
  window.__byOrig = (root, id) => root.querySelector(`[data-ps-orig-id="${id}"]`);
  window.__neutral = (opts = {}, keepIds = []) => {
    const scene = __snap();
    const root = scene.el.cloneNode(true);
    const keep = keepIds.map((id) => __byOrig(scene.el, id).dataset.psId);
    PS.filters.apply(root, ['neutral'], keep, { salt: 's', ...opts });
    const text = {};
    for (const el of root.querySelectorAll('[data-ps-orig-id]')) {
      text[el.getAttribute('data-ps-orig-id')] = el.tagName === 'INPUT' ? el.getAttribute('value') : el.textContent.replace(/\\s+/g, ' ').trim();
    }
    const avatar = root.querySelector('[alt^="Avatar"]');
    return { text, avatarIsPlaceholder: !!(avatar && avatar.hasAttribute('data-ps-placeholder')), xml: new XMLSerializer().serializeToString(root) };
  };
}"""

ORIGINAL = {
    "stat-members": "1,284", "stat-uptime": "99.5%", "stat-balance": "€12,480.50", "ago": "5 minutes ago",
    "d1": "14.11.2026", "t1": "09:12", "o1": "INV-2026-0187", "n1": "Aino Esimerkki", "m1": "12,50 €", "c1": "214",
    "r1": "2 h ago", "e1": "Sat 7 March 2026 · Library", "e3": "2026-04-19T10:00:00Z", "e4": "March 14, 2026 at 3:05 PM",
    "fi1": "la 7.3.2026 klo 18.45", "fi2": "7. maaliskuuta 2026", "fi3": "Päivitetty 5 minuuttia sitten",
    "fi4": "Ilmoittautuminen (7.3.)", "ver": "v2.14.3", "sha": "3f9a2c1", "uuid": "550e8400-e29b-41d4-a716-446655440000",
}

FORMATS = {
    "stat-members": r"^\d,\d{3}$",
    "stat-uptime": r"^9\d\.\d%$",  # percentages keep their leading digit: still a plausible uptime
    "stat-balance": r"^€\d{2},\d{3}\.\d{2}$",
    "ago": r"^\d+ (minutes?|hours?|days?|weeks?) ago$",
    "d1": r"^\d{1,2}\.\d{1,2}\.\d{4}$",
    "t1": r"^\d{2}:\d{2}$",
    "o1": r"^INV-\d{4}-\d{4}$",
    "m1": r"^\d{2},\d{2} €$",
    "c1": r"^\d{3}$",
    "r1": r"^\d+ (minutes?|hours?|days?|weeks?) ago$",  # always the long form: live ones change style as they age
    "e1": r"^(Mon|Tue|Wed|Thu|Fri|Sat|Sun) \d{1,2} [A-Z][a-z]+ \d{4} · Library$",
    "e3": r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$",
    "e4": r"^[A-Z][a-z]+ \d{1,2}, \d{4} at \d{1,2}:\d{2} (AM|PM)$",
    "fi1": r"^(ma|ti|ke|to|pe|la|su) \d{1,2}\.\d{1,2}\.\d{4} klo \d{2}\.\d{2}$",
    "fi2": r"^\d{1,2}\. [a-zä]+kuuta \d{4}$",
    "fi3": r"^Päivitetty \d+ [a-zä]+ sitten$",
    "fi4": r"^Ilmoittautuminen \(\d{1,2}\.\d{1,2}\.\)$",
    "ver": r"^v\d+\.\d+\.\d+$",
    "sha": r"^[0-9a-f]{7}$",
    "uuid": r"^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[0-9a-f]{4}-[0-9a-f]{12}$",
}

NEGATIVES = ["h404", "pager", "step", "steptext", "btn", "title", "prose", "copy", "lbl", "keys", "ratio", "today"]


class NeutralDataTest(BrowserCase):
    def setUp(self):
        super().setUp()
        self.load("neutral.html")
        self.js(SETUP)

    def neutral(self, opts=None, keep=None):
        return self.js("([o, k]) => __neutral(o, k)", [opts or {}, keep or []])

    def test_volatile_values_keep_their_format_but_change(self):
        t = self.neutral()["text"]
        for key, pattern in FORMATS.items():
            with self.subTest(key=key, value=t[key]):
                self.assertRegex(t[key], pattern)
                if key not in ("ago", "fi3"):  # relative times become a fixed phrase, which may be the live one
                    self.assertNotEqual(t[key], ORIGINAL[key])

    def test_weekday_matches_the_generated_date(self):
        r = self.js("""() => {
          const t = __neutral().text;
          const m = /^(\\w+) (\\d+) (\\w+) (\\d{4})/.exec(t.e1);
          const d = new Date(Date.UTC(+m[4], ['January','February','March','April','May','June','July','August','September','October','November','December'].indexOf(m[3]), +m[2]));
          const f = /^(\\w+) (\\d+)\\.(\\d+)\\.(\\d{4})/.exec(t.fi1);
          const g = new Date(Date.UTC(+f[4], +f[3] - 1, +f[2]));
          return { en: [m[1], ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'][d.getUTCDay()]], fi: [f[1], ['su','ma','ti','ke','to','pe','la'][g.getUTCDay()]] };
        }""")
        self.assertEqual(r["en"][0], r["en"][1])
        self.assertEqual(r["fi"][0], r["fi"][1])

    def test_base_date_is_used_and_configurable(self):
        t = self.neutral()["text"]
        self.assertTrue(t["e3"].startswith("2026-03-14T"), t["e3"])  # the default base date, first in its list
        t2 = self.neutral({"neutral": {"date": "2025-06-02"}})["text"]
        self.assertTrue(t2["e3"].startswith("2025-06-02T"), t2["e3"])

    def test_ui_labels_and_prose_numbers_stay(self):
        r = self.js("""() => {
          const before = {};
          for (const id of %s) before[id] = document.getElementById(id).textContent.replace(/\\s+/g, ' ').trim();
          return { before, after: __neutral().text };
        }""" % NEGATIVES)
        for key in NEGATIVES:
            with self.subTest(key=key):
                self.assertEqual(r["after"][key], r["before"][key])

    def test_deterministic(self):
        a, b = self.neutral(), self.neutral()
        self.assertEqual(a["xml"], b["xml"])

    def test_stable_when_the_live_data_changes(self):
        before = self.neutral()
        fp = self.page_fingerprint()
        raw_before = self.js("() => __snap().el.textContent")
        self.js("() => mutate()")
        raw_after = self.js("() => __snap().el.textContent")
        after = self.neutral()
        self.assertNotEqual(raw_before, raw_after)  # the data really changed …
        self.assertNotEqual(fp, self.page_fingerprint())
        # … the neutral values did not. (Box sizes the snapshot measured on the live page stay live: layouts that
        # size to their text are the documented limit; the demo's site test checks a whole image.)
        self.assertEqual(before["text"], after["text"])

    def test_live_page_is_not_modified(self):
        fp = self.page_fingerprint()
        self.neutral()
        self.assertEqual(fp, self.page_fingerprint())

    def test_slots_are_local_to_their_anchor(self):
        before = self.neutral()["text"]
        self.js("""() => {
          const row = document.createElement('tr');
          row.innerHTML = '<td>10.11.2026</td><td>12:00</td><td>INV-2026-0184</td><td class="author">Olli Esim</td><td>3,00 €</td><td>5</td><td>4 days ago</td>';
          document.querySelector('#orders tbody').append(row);
          const p = document.createElement('p');
          p.textContent = 'Inserted 2026-01-01 and 999';
          document.querySelector('main').prepend(p);
        }""")
        after = self.neutral()["text"]
        for key in list(ORIGINAL) + ["n1", "n2", "n3", "pname", "pmail", "f-name"]:
            with self.subTest(key=key):
                self.assertEqual(after[key], before[key])

    def test_values_do_not_depend_on_other_values(self):
        # Equal live values are not linked: making two people the same changes nothing in the shot.
        before = self.neutral()["text"]
        self.js("() => { document.getElementById('n2').textContent = 'Aino Esimerkki'; document.getElementById('c2').textContent = '21'; }")
        after = self.neutral()["text"]
        self.assertEqual(after, before)
        self.assertNotIn("Esimerkki", before["pname"])

    def test_nothing_of_the_originals_leaks(self):
        r = self.neutral()
        out = r["xml"]
        for v in ["Aino", "Esimerkki", "Veikko", "Testinen", "Kaisa", "aino.esimerkki", "veikko.testinen", "3f9a2c1",
                  "550e8400", "0187", "12,480", "1,284", "14.11.2026", "09:12", "17:40", "2026-01-20"]:
            with self.subTest(value=v):
                self.assertFalse(v in out, f"{v} leaks into the neutral clone")
        self.assertTrue(r["avatarIsPlaceholder"])

    def test_list_direction_is_kept(self):
        r = self.js("""() => {
          const mk = (tid, dates) => {
            const ul = document.createElement('ul');
            ul.setAttribute('data-testid', tid);
            ul.innerHTML = dates.map((d) => `<li>${d}</li>`).join('');
            document.querySelector('main').append(ul);
          };
          mk('desc', ['14.11.2026', '13.11.2026', '11.11.2026']);
          mk('asc', ['2026-04-01', '2026-04-08', '2026-04-15']);
          const scene = __snap();
          const root = scene.el.cloneNode(true);
          Palikkashot.filters.apply(root, ['neutral'], []);
          const get = (tid) => [...root.querySelectorAll(`[data-testid=${tid}] li`)].map((li) => li.textContent);
          return { desc: get('desc'), asc: get('asc') };
        }""")
        self.assertEqual(r["desc"], ["14.3.2026", "13.3.2026", "12.3.2026"])
        self.assertEqual(r["asc"], ["2026-03-14", "2026-03-15", "2026-03-16"])

    def test_keep_is_exempt_unless_asked(self):
        t = self.neutral(keep=["kept"])["text"]
        self.assertEqual(t["kdate"], "1.1.2025")
        self.assertEqual(t["kcount"], "77")
        self.assertNotEqual(t["d1"], ORIGINAL["d1"])
        t2 = self.neutral({"neutral": {"inKeep": True}}, keep=["kept"])["text"]
        self.assertNotEqual(t2["kdate"], "1.1.2025")
        self.assertRegex(t2["kdate"], r"^\d{1,2}\.\d{1,2}\.\d{4}$")
        self.assertNotEqual(t2["kcount"], "77")

    def test_form_fields(self):
        t = self.neutral()["text"]
        self.assertRegex(t["f-date"], r"^\d{4}-\d{2}-\d{2}$")
        self.assertNotEqual(t["f-date"], "2026-01-20")
        self.assertRegex(t["f-count"], r"^\d{2}$")
        self.assertNotEqual(t["f-count"], "42")
        self.assertRegex(t["f-email"], r"@example\.(com|test)$")

    def test_recipe_and_style_options(self):
        r = self.js("""() => {
          const PS = Palikkashot;
          const scene = __snap();
          const base = { palikkashot: 1, url: location.href, viewport: { w: 1000, h: 700 }, filters: ['neutral'], annotations: [] };
          const ok = PS.recipe.toState(scene, { ...base, options: { neutral: { date: '2025-12-24', inKeep: true } } });
          const bad = PS.recipe.toState(scene, { ...base, options: { neutral: { date: '24.12.2025' } } });
          const back = PS.recipe.fromState(scene, ok.state);
          const style = PS.style.validate({ palikkashotStyle: 1, neutral: { date: '2025-01-31' } });
          const badStyle = PS.style.validate({ palikkashotStyle: 1, neutral: { date: '2025-02-31' } });
          const filled = PS.style.applyToRecipe(base, style.style);
          const kept = PS.style.applyToRecipe({ ...base, options: { neutral: { date: '2024-01-01' } } }, style.style);
          const over = PS.style.applyToRecipe({ ...base, options: { neutral: { date: '2024-01-01' } } }, style.style, 'override');
          return { ok: ok.state.options, bad: bad.state.options, badWarn: bad.warnings, back: back.options, filters: back.filters,
                   styleErr: badStyle.errors, filled: filled.options, kept: kept.options, over: over.options, filledFilters: filled.filters };
        }""")
        self.assertEqual(r["ok"]["neutral"], {"date": "2025-12-24", "inKeep": True})
        self.assertNotIn("neutral", r["bad"])
        self.assertTrue(any("options.neutral.date" in w for w in r["badWarn"]))
        self.assertEqual(r["back"]["neutral"]["date"], "2025-12-24")
        self.assertEqual(r["filters"], ["neutral"])
        self.assertTrue(r["styleErr"])
        self.assertEqual(r["filled"]["neutral"]["date"], "2025-01-31")
        self.assertEqual(r["kept"]["neutral"]["date"], "2024-01-01")
        self.assertEqual(r["over"]["neutral"]["date"], "2025-01-31")
        self.assertEqual(r["filledFilters"], ["neutral"])  # a style never switches filters on


class NeutralDetectTest(BrowserCase):
    """String-level detection: positives with their class, negatives with none."""

    def setUp(self):
        super().setUp()
        self.page.set_content("<html lang='en'><body></body></html>")
        from helpers import engine_paths
        for p in engine_paths():
            self.page.add_script_tag(path=str(p))

    def classes(self, text, lang="en"):
        return self.js("([t, l]) => Palikkashot.neutral.detect(t, { lang: l }).map((h) => h.cls + ':' + h.value)", [text, lang])

    def dates(self, text, lang="en"):
        return [c for c in self.classes(text, lang) if c.startswith("date:")]

    def test_positives(self):
        cases = {
            "14.3.2026": "date", "2026-03-14": "date", "14 March 2026": "date", "Mar 14": "date", "3/14/2026": "date",
            "10:30": "time", "3:05 PM": "time", "klo 10.30": "time", "5 minutes ago": "relative", "2 h ago": "relative",
            "in 3 days": "relative", "5 minuuttia sitten": "relative", "€12.50": "money", "1 299 kr": "money",
            "v2.14.3": "version", "2.14.3-beta.1": "version", "3f9a2c1": "hash", "INV-2026-0042": "id", "#1234": "id",
            "1,284": "number", "45%": "number", "+358 40 123 4567": "phone",
        }
        for text, cls in cases.items():
            with self.subTest(text=text):
                self.assertEqual(self.classes(text), [f"{cls}:{text}"])
        self.assertEqual(self.dates("14.3.", "fi"), ["date:14.3."])
        self.assertEqual(self.dates("14.3.", "en"), [])

    def test_no_false_dates_or_versions(self):
        for text in ["Step 2 of 3", "Windows 11", "COVID-19", "Brick Days 2026", "© 2024", "1.2", "3:2", "16:9", "May I help",
                     "deadbeef", "ISBN"]:
            with self.subTest(text=text):
                self.assertFalse([c for c in self.classes(text) if c.split(":")[0] in ("date", "time", "version", "hash", "id", "money", "relative")],
                                 self.classes(text))


if __name__ == "__main__":
    unittest.main()
