"""Variants: several images (colour scheme × language) from one recipe, in the runner, the engine and the stage."""
from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from helpers import ROOT, BrowserCase, decode_png, diff_ratio, engine_paths

sys.path.insert(0, str(ROOT / "runner"))
import drift  # noqa: E402
import variants as V  # noqa: E402

RUNNER = ROOT / "runner" / "palikkashot_run.py"
FIXTURE = "/tests/fixtures/variants.html"


def pixel(img, x: int, y: int) -> tuple[int, int, int]:
    w, _, data = img
    i = (y * w + x) * 4
    return data[i], data[i + 1], data[i + 2]


def luminance(img) -> float:
    w, h, data = img
    total = sum(data[i] + data[i + 1] + data[i + 2] for i in range(0, len(data), 4))
    return total / (3 * 255 * w * h)


# ── Pure helpers (no browser) ────────────────────────────────────────────────

class VariantHelpersTest(unittest.TestCase):
    R = {"url": "http://x.test/app/page.html?a=1#/signup",
         "variants": {"schemes": ["light", "dark"], "langs": ["en", "fi"], "lang": {"mode": "query"}}}

    def test_expand_without_variants_is_the_single_default(self):
        self.assertEqual(V.expand({"url": "u"}), [V.Variant("light", None, None)])
        self.assertEqual(V.expand({"url": "u"})[0].suffix, "")

    def test_expand_recipe_lists_in_order(self):
        got = [(v.lang, v.scheme) for v in V.expand(self.R)]
        self.assertEqual(got, [("en", "light"), ("en", "dark"), ("fi", "light"), ("fi", "dark")])

    def test_cli_replaces_each_axis_and_no_variants_wins(self):
        self.assertEqual([(v.lang, v.scheme) for v in V.expand(self.R, schemes=["dark"])], [("en", "dark"), ("fi", "dark")])
        self.assertEqual([(v.lang, v.scheme) for v in V.expand(self.R, langs=["fi"])], [("fi", "light"), ("fi", "dark")])
        self.assertEqual([(v.lang, v.scheme) for v in V.expand(self.R, ["dark"], ["fi"], no_variants=True)], [("en", "light")])
        # Schemes need no recipe config; languages do.
        self.assertEqual([v.scheme for v in V.expand({"url": "u"}, schemes=["light", "dark"])], ["light", "dark"])
        with self.assertRaisesRegex(V.VariantError, "no variants.lang; cannot render fi"):
            V.expand({"url": "u"}, langs=["fi"])

    def test_matrix_guard(self):
        with self.assertRaisesRegex(V.VariantError, "4 variants exceed --max-variants 3"):
            V.expand(self.R, max_variants=3)

    def test_suffixes_and_names(self):
        p = Path("shots/signup.recipe.json")
        names = [V.output_name(p, v, "png") for v in V.expand(self.R)]
        self.assertEqual(names, ["signup.png", "signup.dark.png", "signup.fi.png", "signup.fi.dark.png"])
        fi_default = {"variants": {**self.R["variants"], "defaultLang": "fi"}}
        self.assertEqual([V.output_name(p, v, "svg") for v in V.expand(fi_default)],
                         ["signup.en.svg", "signup.en.dark.svg", "signup.svg", "signup.dark.svg"])
        self.assertEqual(V.Variant("dark", "fi", "en").label, "fi, dark")
        self.assertEqual(V.Variant("dark", "fi", "en").as_dict()["suffix"], ".fi.dark")

    def test_lang_url_modes(self):
        q = {"mode": "query", "param": "lang", "prefixDefault": True, "urls": {}}
        self.assertEqual(V.lang_url("http://x/p.html?a=1#/signup", q, "fi", "en"), "http://x/p.html?a=1&lang=fi#/signup")
        self.assertEqual(V.lang_url("http://x/p.html?lang=en#h", q, "fi", "en"), "http://x/p.html?lang=fi#h")
        self.assertEqual(V.lang_url("http://x/p.html?a=1", q, "en", "en"), "http://x/p.html?a=1", "default keeps the URL")
        path = {**q, "mode": "path"}
        self.assertEqual(V.lang_url("http://x/en/docs/a?b=1#c", path, "fi", "en"), "http://x/fi/docs/a?b=1#c")
        self.assertEqual(V.lang_url("http://x/docs/a", {**path, "prefixDefault": False}, "fi", "en"), "http://x/fi/docs/a")
        with self.assertRaisesRegex(V.VariantError, "cannot find /en/"):
            V.lang_url("http://x/docs/a", path, "fi", "en")
        sub = {**q, "mode": "subdomain"}
        self.assertEqual(V.lang_url("https://en.example.org:8443/a", sub, "fi", "en"), "https://fi.example.org:8443/a")
        self.assertEqual(V.lang_url("https://example.org/a", {**sub, "prefixDefault": False}, "fi", "en"), "https://fi.example.org/a")
        self.assertEqual(V.lang_url("http://x/a?b=1", {**q, "mode": "locale"}, "fi", "en"), "http://x/a?b=1")
        self.assertEqual(V.lang_url("http://x/a", {**q, "urls": {"fi": "https://y/fi"}}, "fi", "en"), "https://y/fi")

    def test_validation_refuses_bad_config(self):
        bad = [
            ({"schemes": ["sepia"]}, "not a colour scheme"),
            ({"langs": ["Finnish"]}, "not a language code"),
            ({"colors": 1}, "unknown key"),
            ({"lang": {"mode": "cookie"}, "langs": ["en"]}, "mode"),
            ({"lang": {"mode": "query"}}, "needs variants.defaultLang"),
            ({"setup": {"dark": [{"script": "alert(1)"}]}}, "needs exactly one of"),
            ({"setup": {"dark": [{"htmlAttr": "onload", "value": "x"}]}}, "cannot be set"),
            ({"setup": {"dark": [{"htmlAttr": "style", "value": "x"}]}}, "cannot be set"),
            ({"setup": {"dark": [{"htmlClass": "a b"}]}}, "plain class name"),
            ({"setup": {"dark": [{"localStorage": "k", "value": "x" * 2000}]}}, "at most 1024"),
            ({"setup": {"dark": [{"localStorage": "k"}]}}, "value"),
            ({"setup": {"__proto__": []}}, "colour schemes or language codes"),
            ({"lang": {"mode": "query", "urls": {"fi": "javascript:alert(1)"}}, "langs": ["en"]}, "http"),
        ]
        for cfg, msg in bad:
            with self.subTest(cfg=cfg), self.assertRaisesRegex(V.VariantError, msg):
                V.config({"variants": cfg})

    def test_setup_steps_language_then_scheme(self):
        cfg = V.config({"variants": {"langs": ["en", "fi"], "lang": {"mode": "query"}, "setup": {
            "dark": [{"htmlClass": "dark"}], "fi": [{"cookie": "lang", "value": "fi"}]}}})
        self.assertEqual(V.setup_steps(cfg, V.Variant("dark", "fi", "en")),
                         [{"cookie": "lang", "value": "fi"}, {"htmlClass": "dark"}])
        self.assertEqual(V.setup_steps(cfg, V.Variant("light", "en", "en")), [])

    def test_cli_lists_and_collisions(self):
        self.assertEqual(V.parse_cli_list("light, dark", "scheme"), ["light", "dark"])
        self.assertIsNone(V.parse_cli_list(None, "lang"))
        with self.assertRaises(V.VariantError):
            V.parse_cli_list("en,xx_YY", "lang")
        self.assertEqual(V.collisions([Path("/a/x.fi.png"), Path("/a/y.png"), Path("/a/x.fi.png")]), ["/a/x.fi.png"])

    def test_name_only_anchors(self):
        r = {"frame": {"target": {"tag": "div", "testId": "f"}},
             "annotations": [{"anchor": {"target": {"tag": "button", "name": "Save"}}}, {"type": "rect"}],
             "keep": [{"tag": "p", "id": "x"}]}
        self.assertEqual(V.name_only_anchors(r), 1)

    def test_report_rows_show_the_variant(self):
        v = V.Variant("dark", "fi", "en").as_dict()
        r = {"recipe": "s/a.recipe.json", "variant": v, "status": "missing", "warnings": [], "error": None}
        self.assertIn("a.recipe.json [fi, dark]", drift.console_line(r))
        md = drift.markdown_summary({"totals": {"unchanged": 0, "changed": 0, "missing": 1, "error": 0, "warnings": 0},
                                     "results": [r], "exitCode": 1, "updated": False})
        self.assertIn("`s/a.recipe.json` [fi, dark]", md)


# ── Engine (in page) ─────────────────────────────────────────────────────────

ENGINE_RUN = """([recipe, lang]) => {
  const PS = Palikkashot;
  const scene = PS.snapshot.snapshot();
  const { state, warnings } = PS.recipe.toState(scene, recipe, { lang });
  return { warnings, texts: state.annotations.map((a) => a.label || a.text || null), frame: state.frame,
           variants: state.variants, i18n: state.i18n };
}"""


class VariantEngineTest(BrowserCase):
    def recipe(self, **extra):
        return {
            "palikkashot": 1, "url": "x", "viewport": {"w": 1000, "h": 700},
            "variants": {"langs": ["en", "fi"], "lang": {"mode": "query"}},
            "annotations": [
                {"id": "c1", "type": "callout", "cx": 10, "cy": 10, "r": 12, "number": 1, "label": "Save your name"},
                {"id": "t1", "type": "text", "x": 10, "y": 40, "size": 16, "text": "Settings page"},
                {"id": "r1", "type": "rect", "x": 0, "y": 0, "w": 10, "h": 10},
            ],
            "i18n": {"fi": {"text": {"c1": "Tallenna nimesi", "t1": "Asetussivu"}, "names": {}}},
            **extra,
        }

    def test_translations_replace_labels_and_texts(self):
        self.load("variants.html")
        out = self.js(ENGINE_RUN, [self.recipe(), "fi"])
        self.assertEqual(out["texts"], ["Tallenna nimesi", "Asetussivu", None])
        self.assertEqual(out["warnings"], [])
        # The default language keeps the recorded texts, without warnings.
        out = self.js(ENGINE_RUN, [self.recipe(), "en"])
        self.assertEqual(out["texts"], ["Save your name", "Settings page", None])
        self.assertEqual(out["warnings"], [])

    def test_legend_uses_the_translation(self):
        self.load("variants.html")
        md = self.js("""(recipe) => {
          const { state } = Palikkashot.recipe.toState(Palikkashot.snapshot.snapshot(), recipe, { lang: 'fi' });
          return Palikkashot.legend.markdown(Palikkashot.legend.items(state.annotations));
        }""", self.recipe())
        self.assertIn("Tallenna nimesi", md)

    def test_missing_and_unknown_translations_warn(self):
        self.load("variants.html")
        r = self.recipe(i18n={"fi": {"text": {"c1": "", "zz": "Ei ole"}}})
        out = self.js(ENGINE_RUN, [r, "fi"])
        self.assertEqual(out["texts"][0], "Save your name")
        self.assertIn("annotation c1: no fi translation, kept the original text", out["warnings"])
        self.assertIn("annotation t1: no fi translation, kept the original text", out["warnings"])
        self.assertIn("i18n.fi.text.zz: no such callout or text annotation", out["warnings"])

    def test_resolve_with_reports_the_strategy(self):
        self.load("variants.html")
        via = self.js("""() => {
          const A = Palikkashot.anchor;
          const d = (sel) => A.describe(document.querySelector(sel));
          const cancel = d('button.named');
          return {
            testId: A.resolveWith(d('[data-testid=save]')).via,
            id: A.resolveWith(d('#title')).via,
            role: A.resolveWith(cancel).via,
            css: A.resolveWith({ ...cancel, name: 'Gone' }).via,
            names: A.resolveWith({ ...cancel, name: 'Abbrechen', css: 'nope' }, { names: { Abbrechen: 'Cancel' } }).via,
            none: A.resolveWith({ tag: 'button', name: 'Gone' }).via,
            same: A.resolve(cancel) === document.querySelector('button.named'),
          };
        }""")
        self.assertEqual(via, {"testId": "testId", "id": "id", "role": "role+name", "css": "css", "names": "names",
                               "none": None, "same": True})

    def test_name_anchors_warn_in_another_language(self):
        self.page.goto(f"{self.base}{FIXTURE}", wait_until="load")
        for p in engine_paths():
            self.page.add_script_tag(path=str(p))
        cancel = self.js("() => Palikkashot.anchor.describe(document.querySelector('button.named'))")
        cancel_name_only = {k: v for k, v in cancel.items() if k != "css"}
        save = self.js("() => Palikkashot.anchor.describe(document.querySelector('[data-testid=save]'))")
        ann = lambda target, i: {"id": f"r{i}", "type": "rect", "x": 0, "y": 0, "w": 5, "h": 5,  # noqa: E731
                                 "anchor": {"target": target, "ref": {"x": 0, "y": 0, "w": 5, "h": 5}, "mode": "wrap"}}
        recipe = {"palikkashot": 1, "url": "x", "variants": {"langs": ["en", "fi"], "lang": {"mode": "query"}},
                  "annotations": [ann(save, 1), ann(cancel, 2), ann(cancel_name_only, 3)]}
        self.page.goto(f"{self.base}{FIXTURE}?lang=fi", wait_until="load")
        for p in engine_paths():
            self.page.add_script_tag(path=str(p))
        out = self.js(ENGINE_RUN, [recipe, "fi"])
        joined = "\n".join(out["warnings"])
        self.assertEqual(len(out["warnings"]), 2, joined)
        self.assertIn('anchor "Cancel" was found in fi only by its CSS path', joined)
        self.assertIn("anchor not found, kept at original position in fi; give the element a data-testid", joined)
        # A name map makes the text anchor resolve quietly.
        recipe["i18n"] = {"fi": {"names": {"Cancel": "Peruuta"}}}
        out = self.js(ENGINE_RUN, [recipe, "fi"])
        self.assertEqual(out["warnings"], [])

    def test_variants_and_i18n_survive_the_stage_round_trip(self):
        self.load("variants.html")
        r = self.recipe()
        out = self.js("""(recipe) => {
          const PS = Palikkashot;
          const scene = PS.snapshot.snapshot();
          const { state } = PS.recipe.toState(scene, recipe);
          const again = PS.recipe.fromState(scene, state);
          const plain = PS.recipe.fromState(scene, PS.recipe.emptyState());
          return { variants: again.variants, i18n: again.i18n, plainKeys: 'variants' in plain || 'i18n' in plain };
        }""", r)
        self.assertEqual(out["variants"], r["variants"])
        self.assertEqual(out["i18n"], r["i18n"])
        self.assertFalse(out["plainKeys"], "recipes without variants stay as before")

    def test_with_variants_builds_the_skeleton(self):
        self.load("variants.html")
        r = self.recipe(i18n={"fi": {"text": {"c1": "Tallenna nimesi"}}})
        del r["variants"]
        out = self.js("""(r) => {
          const W = Palikkashot.recipe.withVariants;
          return {
            both: W(r, { dark: true, langs: ['fi', 'en', 'bad lang', 'sv'], defaultLang: 'en' }),
            dark: W(r, { dark: true, langs: ['en'], defaultLang: 'en' }),
            none: W({ ...r, variants: { schemes: ['light', 'dark'] } }, { dark: false, langs: ['en'] }),
          };
        }""", r)
        both = out["both"]
        self.assertEqual(both["variants"], {"schemes": ["light", "dark"], "langs": ["en", "fi", "sv"], "defaultLang": "en",
                                            "lang": {"mode": "query", "param": "lang"}})
        self.assertEqual(both["i18n"]["fi"], {"text": {"c1": "Tallenna nimesi", "t1": ""}, "names": {}})
        self.assertEqual(both["i18n"]["sv"], {"text": {"c1": "", "t1": ""}, "names": {}})
        self.assertEqual(out["dark"]["variants"], {"schemes": ["light", "dark"]})
        self.assertNotIn("variants", out["none"])

    def test_native_controls_follow_the_page_colour_scheme(self):
        """Inputs, selects and buttons of a dark page keep their native dark look in the snapshot, and the
        defaults switch back when the page turns light again."""
        run = """async () => (await Palikkashot.recipe.run({ palikkashot: 1, url: location.href,
          viewport: { w: 1000, h: 700 }, annotations: [] }, { format: 'png' })).dataUrl"""
        self.page.emulate_media(color_scheme="dark")
        self.load("variants.html")
        for scheme in ("dark", "light"):
            self.page.emulate_media(color_scheme=scheme)
            live = decode_png(self.page.screenshot())
            shot = decode_png(self.js(run))
            with self.subTest(scheme=scheme):
                # Root cause, independent of fonts and rasterization: every control in the mounted clone
                # computes the same colours and borders as the live control.
                mismatches = self.js("""() => { const PS = Palikkashot; const s = PS.snapshot.snapshot(); const un = PS.snapshot.mountOffscreen(s);
                  const props = ['color', 'background-color', 'border-top-color', 'border-top-width', 'border-top-style', 'color-scheme'];
                  const out = [];
                  for (const live of document.querySelectorAll('input, select, textarea, button')) {
                    const id = s.idForLive(live); const c = id && s.find(id); if (!c) continue;
                    const a = getComputedStyle(live), b = getComputedStyle(c);
                    for (const p of props) if (p !== 'color-scheme' && a.getPropertyValue(p) !== b.getPropertyValue(p))
                      out.push(`${live.id || live.tagName}: ${p} ${a.getPropertyValue(p)} != ${b.getPropertyValue(p)}`);
                  }
                  un(); return out; }""")
                self.assertEqual(mismatches, [])
                # Pixels: the same bound as the general fidelity test (text anti-aliasing differs per machine).
                self.assertLess(diff_ratio(live, shot, tol=16), 0.02)

    def test_dark_frame_and_legend(self):
        self.load("variants.html")
        out = self.js("""() => {
          const R = Palikkashot.render;
          const shadow = { padding: 24, radius: 10, shadow: true, background: '#F3F4F6' };
          return {
            light: R.themedFrame(shadow, 'light'), dark: R.themedFrame(shadow, 'dark'),
            clear: R.themedFrame({ ...shadow, background: 'transparent' }, 'dark').background,
            named: R.themedFrame('shadow', 'dark').background, none: R.themedFrame(null, 'dark'),
            legend: Palikkashot.legend.svgMarkup({ height: 30, width: 100, rows: [] }, 0, 0, 'dark'),
          };
        }""")
        self.assertEqual(out["light"]["background"], "#F3F4F6")
        self.assertEqual(out["dark"]["background"], "#0B1F2D")
        self.assertEqual(out["clear"], "transparent")
        self.assertEqual(out["named"], "#0B1F2D")
        self.assertIsNone(out["none"])
        self.assertIn('fill="#05131D"', out["legend"])


# ── Runner CLI (subprocess) ──────────────────────────────────────────────────

class VariantCliTest(BrowserCase):
    """The real CLI in a subprocess against the class's static server."""

    def setUp(self):
        super().setUp()
        self._tmp = tempfile.TemporaryDirectory()
        self.tmp = Path(self._tmp.name)
        self.shots = self.tmp / "shots"
        self.shots.mkdir()
        self.report = self.tmp / "report"

    def tearDown(self):
        self._tmp.cleanup()
        super().tearDown()

    def recipe(self, name="v", variants=None, **extra) -> Path:
        data = {"palikkashot": 1, "url": f"{self.base}{FIXTURE}", "viewport": {"w": 600, "h": 400}, "annotations": [],
                **({"variants": variants} if variants is not None else {}), **extra}
        path = self.shots / f"{name}.recipe.json"
        path.write_text(json.dumps(data), encoding="utf-8")
        return path

    def cli(self, *args):
        env = {k: v for k, v in os.environ.items() if k != "GITHUB_STEP_SUMMARY"}
        return subprocess.run([sys.executable, str(RUNNER), *map(str, args)], capture_output=True, text=True,
                              timeout=240, env=env)

    def images(self) -> list[str]:
        return sorted(p.name for p in self.shots.glob("*.png"))

    def img(self, name):
        return decode_png((self.shots / name).read_bytes())

    FULL = {"schemes": ["light", "dark"], "langs": ["en", "fi"], "lang": {"mode": "query"}}

    def test_one_recipe_four_images(self):
        self.recipe(variants=self.FULL)
        proc = self.cli(self.shots, "--strict")
        self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)
        self.assertEqual(self.images(), ["v.dark.png", "v.fi.dark.png", "v.fi.png", "v.png"])
        light, dark, fi = self.img("v.png"), self.img("v.dark.png"), self.img("v.fi.png")
        self.assertLess(luminance(dark), luminance(light) - 0.3)
        self.assertGreater(luminance(self.img("v.fi.dark.png")), 0)
        self.assertNotEqual(fi[2], light[2], "fi is rendered from ?lang=fi")
        self.assertIn("[fi, dark]", proc.stdout)

    def test_cli_overrides_and_no_variants(self):
        self.recipe(variants=self.FULL)
        proc = self.cli(self.shots, "--schemes", "dark", "--langs", "fi")
        self.assertEqual(proc.returncode, 0, proc.stderr)
        self.assertEqual(self.images(), ["v.fi.dark.png"])
        (self.shots / "v.fi.dark.png").unlink()
        proc = self.cli(self.shots, "--no-variants")
        self.assertEqual(proc.returncode, 0, proc.stderr)
        self.assertEqual(self.images(), ["v.png"])

    def test_setup_steps_switch_the_theme(self):
        # The page reads localStorage.theme before first paint; scheme stays light.
        self.recipe("ls", variants={"setup": {"light": [{"localStorage": "theme", "value": "dark"}]}})
        self.recipe("attr", variants={"setup": {"light": [{"htmlAttr": "data-theme", "value": "dark"}]}})
        proc = self.cli(self.shots)
        self.assertEqual(proc.returncode, 0, proc.stderr)
        self.assertEqual(pixel(self.img("ls.png"), 590, 390), (0x40, 0x20, 0x20))
        self.assertEqual(pixel(self.img("attr.png"), 590, 390), (0x05, 0x13, 0x1D))

    def test_unsafe_setup_is_refused(self):
        self.recipe(variants={"setup": {"dark": [{"htmlAttr": "onclick", "value": "alert(1)"}]}, "schemes": ["dark"]})
        proc = self.cli(self.shots, "--compare", "--report-dir", self.report)
        self.assertEqual(proc.returncode, 2, proc.stdout + proc.stderr)
        self.assertIn("cannot be set", proc.stdout + proc.stderr)
        self.assertEqual(self.images(), [])

    def test_init_script_sees_the_variant(self):
        self.recipe(variants={"schemes": ["light"], "langs": ["en", "fi"], "lang": {"mode": "locale"}})
        script = self.tmp / "init.js"
        script.write_text("globalThis.PALIKKASHOT_SHOW_MARKER = true;", encoding="utf-8")
        proc = self.cli(self.shots, "--init-script", script)
        self.assertEqual(proc.returncode, 0, proc.stderr)
        # The marker (yellow) appears only with the init script.
        self.assertEqual(pixel(self.img("v.fi.png"), 580, 20)[:2], (0xFA, 0xC8))
        before = self.img("v.png")
        for p in self.shots.glob("*.png"):
            p.unlink()
        proc = self.cli(self.shots)
        self.assertNotEqual(self.img("v.png")[2], before[2])
        self.assertNotEqual(pixel(self.img("v.png"), 580, 20)[:2], (0xFA, 0xC8))

    def test_compare_per_variant(self):
        self.recipe(variants=self.FULL)
        self.assertEqual(self.cli(self.shots).returncode, 0)
        proc = self.cli(self.shots, "--compare", "--report-dir", self.report)
        self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)
        report = json.loads((self.report / "report.json").read_text(encoding="utf-8"))
        self.assertEqual(report["version"], 2)
        self.assertEqual([(r["variant"]["label"], r["status"]) for r in report["results"]],
                         [("en, light", "unchanged"), ("en, dark", "unchanged"), ("fi, light", "unchanged"),
                          ("fi, dark", "unchanged")])
        # One baseline missing: only that row is drift, and --update writes only that file.
        (self.shots / "v.fi.png").unlink()
        shas = {p.name: p.read_bytes() for p in self.shots.glob("*.png")}
        proc = self.cli(self.shots, "--compare", "--report-dir", self.report)
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        rows = json.loads((self.report / "report.json").read_text(encoding="utf-8"))["results"]
        self.assertEqual([r["variant"]["label"] for r in rows if r["status"] == "missing"], ["fi, light"])
        self.assertIn("[fi, light]", (self.report / "summary.md").read_text(encoding="utf-8"))
        self.assertTrue((self.report / "v.fi.actual.png").exists())
        proc = self.cli(self.shots, "--update", "--report-dir", self.report)
        self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)
        self.assertTrue((self.shots / "v.fi.png").exists())
        for name, data in shas.items():
            self.assertEqual((self.shots / name).read_bytes(), data, name)

    def test_dark_only_change_is_reported_for_dark_rows(self):
        self.recipe(variants={"schemes": ["light", "dark"]})
        self.assertEqual(self.cli(self.shots).returncode, 0)
        # Same recipe, but dark now comes from a site setting too (a darker body): only dark changes.
        self.recipe(variants={"schemes": ["light", "dark"], "setup": {"dark": [{"htmlClass": "dark"}]}})
        proc = self.cli(self.shots, "--compare", "--report-dir", self.report)
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        rows = json.loads((self.report / "report.json").read_text(encoding="utf-8"))["results"]
        self.assertEqual([(r["variant"]["scheme"], r["status"]) for r in rows], [("light", "unchanged"), ("dark", "changed")])
        self.assertTrue((self.report / "v.dark.diff.png").exists())

    def test_matrix_guard_and_lang_without_config(self):
        self.recipe(variants=self.FULL)
        self.recipe("plain")
        proc = self.cli(self.shots, "--max-variants", "2", "--compare", "--report-dir", self.report)
        self.assertEqual(proc.returncode, 2, proc.stdout + proc.stderr)
        self.assertIn("exceed --max-variants 2", proc.stdout + proc.stderr)
        proc = self.cli(self.shots, "--langs", "fi")
        self.assertEqual(proc.returncode, 1)
        self.assertIn("plain.recipe.json: recipe has no variants.lang; cannot render fi", proc.stderr)
        self.assertIn("v.fi.png", self.images())

    def test_collisions_exit_2_before_rendering(self):
        self.recipe("a", variants={"langs": ["en", "fi"], "lang": {"mode": "query"}})
        self.recipe("a.fi")
        proc = self.cli(self.shots)
        self.assertEqual(proc.returncode, 2, proc.stdout + proc.stderr)
        self.assertIn("a.fi.png", proc.stderr)
        self.assertEqual(self.images(), [])

    def test_name_anchor_in_another_language_fails_strict(self):
        target = {"tag": "button", "role": "button", "name": "Cancel"}
        self.recipe(variants={"langs": ["en", "fi"], "lang": {"mode": "query"}}, annotations=[
            {"id": "r1", "type": "rect", "x": 0, "y": 0, "w": 5, "h": 5,
             "anchor": {"target": target, "ref": {"x": 0, "y": 0, "w": 5, "h": 5}, "mode": "wrap"}}])
        proc = self.cli(self.shots, "--strict")
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        self.assertIn("note:", proc.stderr)
        self.assertIn("[fi, light]", proc.stderr)
        self.assertIn("data-testid", proc.stderr)


if __name__ == "__main__":
    unittest.main()
