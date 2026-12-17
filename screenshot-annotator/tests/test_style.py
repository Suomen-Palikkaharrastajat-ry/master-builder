"""Team style files and setups: strict validation, precedence, and the runner's --style."""
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from helpers import ROOT, BrowserCase, decode_png

EXAMPLE = {
    "palikkashotStyle": 1,
    "name": "Brickton docs",
    "colors": ["#F2705E", "#FAC80A", "#237841", "#05131D", "#FFFFFF"],
    "defaults": {
        "color": "#237841", "width": 4,
        "callout": {"size": 26, "color": "#FAC80A"},
        "text": {"size": 16, "color": "#FFFFFF", "background": "#05131D"},
        "highlight": {"color": "#FAC80A"},
        "inset": {"zoom": 3, "shape": "circle", "connector": "line"},
    },
    "frame": {"style": "shadow", "scale": 2},
    "legend": True,
    "presets": [{"name": "Team hero", "frame": {"w": 1280, "h": 800}, "scale": 2, "frameStyle": "shadow", "filters": []}],
}


class StyleEngineTest(BrowserCase):
    def setUp(self):
        super().setUp()
        self.load()

    def validate(self, obj):
        return self.js("(o) => Palikkashot.style.validate(o)", obj)

    def test_example_is_valid_and_normalised(self):
        r = self.validate(EXAMPLE)
        self.assertEqual(r["errors"], [])
        self.assertEqual(r["warnings"], [])
        self.assertEqual(r["style"]["defaults"]["inset"], {"zoom": 3, "shape": "circle", "connector": "line"})
        self.assertEqual(r["style"]["presets"][0]["name"], "Team hero")
        # A JSON string validates the same way.
        self.assertEqual(self.js("(t) => Palikkashot.style.validate(t).style", json.dumps(EXAMPLE)), r["style"])

    def test_bad_values_are_errors_with_paths(self):
        cases = [
            ({"colors": ["red"]}, "style.colors[0]"),
            ({"defaults": {"color": "#fff;background:url(x)"}}, "style.defaults.color"),
            ({"defaults": {"callout": {"color": "#12345"}}}, "style.defaults.callout.color"),
            ({"defaults": {"width": 50}}, "style.defaults.width"),
            ({"frame": {"scale": 4}}, "style.frame.scale"),
            ({"frame": {"style": "glow"}}, "style.frame.style"),
            ({"presets": [{"name": "x", "filters": ["evil"]}]}, "style.presets[0].filters[0]"),
            ({"presets": [{"scale": 2}]}, "style.presets[0].name"),
            ({"legend": "yes"}, "style.legend"),
        ]
        for extra, path in cases:
            with self.subTest(path=path):
                r = self.validate({"palikkashotStyle": 1, **extra})
                self.assertIsNone(r["style"])
                self.assertTrue(any(e.startswith(path + ":") for e in r["errors"]), r["errors"])

    def test_roots_size_and_unknown_keys(self):
        self.assertIsNone(self.validate([1, 2])["style"])
        self.assertIsNone(self.js("() => Palikkashot.style.validate('{nope').style"))
        self.assertIsNone(self.validate({"palikkashotStyle": 2})["style"])
        big = self.js("() => Palikkashot.style.validate(JSON.stringify({ palikkashotStyle: 1, name: 'x'.repeat(66000) }))")
        self.assertIsNone(big["style"])
        self.assertIn("64 KB", big["errors"][0])
        r = self.js("""() => Palikkashot.style.validate(JSON.parse('{"palikkashotStyle":1,"extra":1,"__proto__":{"polluted":1},"defaults":{"glow":2}}'))""")
        self.assertEqual(r["errors"], [])
        self.assertEqual(sorted(r["warnings"]), sorted(["style.extra: unknown key, ignored", "style.__proto__: ignored",
                                                        "style.defaults.glow: unknown key, ignored"]))
        self.assertNotIn("extra", r["style"])
        self.assertIsNone(self.js("() => ({}).polluted ?? null"))

    def test_complement_fills_only_missing_keys(self):
        r = self.js("""(style) => { const S = Palikkashot.style; const st = S.validate(style).style;
          const recipe = { palikkashot: 1, frameStyle: null, annotations: [
            { type: 'rect', x: 0, y: 0, w: 5, h: 5, color: '#C91A09' }, { type: 'callout', cx: 1, cy: 1, number: 1 },
            { type: 'redact', x: 0, y: 0, w: 5, h: 5, style: 'blur' },
            { type: 'inset', sx: 0, sy: 0, sw: 10, sh: 20, x: 50, y: 0 } ] };
          return S.applyToRecipe(recipe, st); }""", EXAMPLE)
        a = r["annotations"]
        self.assertEqual((a[0]["color"], a[0]["width"]), ("#C91A09", 4), "explicit colour kept, missing width filled")
        self.assertEqual((a[1]["color"], a[1]["r"]), ("#FAC80A", 26))
        self.assertEqual(a[2], {"type": "redact", "x": 0, "y": 0, "w": 5, "h": 5, "style": "blur"})
        self.assertEqual((a[3]["zoom"], a[3]["shape"], a[3]["sw"], a[3]["sh"]), (3, "circle", 20, 20))
        self.assertIsNone(r["frameStyle"], "an explicit null border is a value")
        self.assertEqual((r["scale"], r["legend"]), (2, True))

    def test_override_replaces_appearance_only(self):
        r = self.js("""(style) => { const S = Palikkashot.style; const st = S.validate(style).style;
          const recipe = { palikkashot: 1, frameStyle: null, scale: 1, legend: false, annotations: [
            { type: 'rect', x: 3, y: 4, w: 5, h: 6, color: '#C91A09', width: 2, anchor: { mode: 'wrap' } },
            { type: 'callout', cx: 1, cy: 1, r: 40, number: 7, label: 'L', color: '#C91A09' },
            { type: 'redact', x: 0, y: 0, w: 5, h: 5, style: 'blur' },
            { type: 'inset', sx: 0, sy: 0, sw: 10, sh: 10, x: 50, y: 0, zoom: 2, shape: 'rounded', connector: 'cone' } ] };
          return S.applyToRecipe(recipe, st, 'override'); }""", EXAMPLE)
        a = r["annotations"]
        self.assertEqual({k: a[0][k] for k in ("x", "y", "w", "h", "color", "width")},
                         {"x": 3, "y": 4, "w": 5, "h": 6, "color": "#237841", "width": 4})
        self.assertEqual(a[0]["anchor"], {"mode": "wrap"})
        self.assertEqual((a[1]["color"], a[1]["r"], a[1]["number"], a[1]["label"]), ("#FAC80A", 26, 7, "L"))
        self.assertEqual(a[2]["style"], "blur", "a style never changes a redaction")
        self.assertEqual((a[3]["zoom"], a[3]["shape"], a[3]["connector"]), (2, "circle", "line"), "zoom is geometry")
        self.assertEqual((r["scale"], r["legend"], r["frameStyle"]["background"]), (2, True, "#F3F4F6"))

    def test_export_round_trips(self):
        r = self.js("""() => { const S = Palikkashot.style;
          const st = S.exportStyle({ name: 'Mine', palette: ['#F2705E', '#05131D'], color: '#F2705E', width: 3, textBg: null,
            textSize: 18, calloutSize: 28, calloutColor: '#FAC80A', insetZoom: 2, insetShape: 'rounded', insetConnector: 'cone',
            frameStyle: null, scale: 2, legend: false });
          const again = S.validate(JSON.parse(JSON.stringify(st)));
          return { st, again }; }""")
        self.assertEqual(r["again"]["errors"], [])
        self.assertEqual(r["again"]["style"], r["st"])
        self.assertEqual(r["st"]["defaults"]["text"], {"size": 18, "background": None})
        self.assertEqual(r["st"]["frame"], {"style": "none", "scale": 2})

    def test_builtin_setups_are_valid_complete_patches(self):
        r = self.js("""() => { const S = Palikkashot.style;
          return S.BUILTIN_PRESETS.map((p) => { const { id, ...rest } = p; return { id, v: S.validatePreset(rest), patch: S.presetPatch(p) }; }); }""")
        self.assertEqual([p["id"] for p in r], ["hero", "detail", "wireframe", "steps"])
        for p in r:
            self.assertEqual(p["v"]["errors"], [], p["id"])
            self.assertEqual(sorted(p["patch"]["state"]), ["filters", "frameStyle", "legend", "options", "scale"], p["id"])
        hero, detail, wire, steps = (p["patch"] for p in r)
        self.assertEqual((hero["frame"], hero["state"]["scale"], hero["state"]["frameStyle"]["padding"]), ({"w": 1280, "h": 800}, 2, 24))
        self.assertEqual((detail["frame"], detail["pad"], detail["then"], detail["state"]["frameStyle"]), ("element", 12, "frame-element", None))
        self.assertEqual((wire["state"]["filters"], wire["then"]), (["wireframe"], "keep"))
        self.assertEqual((steps["state"]["legend"], steps["then"]), (True, "callout"))


class RunnerStyleTest(BrowserCase):
    def recipe(self, annotations):
        return {"palikkashot": 1, "url": f"{self.base}/tests/fixtures/app.html", "viewport": {"w": 1000, "h": 700},
                "scroll": {"x": 0, "y": 0}, "frame": {"x": 0, "y": 0, "w": 1000, "h": 700}, "scale": 1, "frameStyle": None,
                "salt": "s", "options": {}, "legend": False, "filters": [], "keep": [], "ops": [], "annotations": annotations}

    def run_runner(self, tmp, recipe, style, *flags):
        rp = Path(tmp) / "shot.recipe.json"
        rp.write_text(json.dumps(recipe), encoding="utf-8")
        sp = Path(tmp) / "style.json"
        sp.write_text(style if isinstance(style, str) else json.dumps(style), encoding="utf-8")
        return subprocess.run([sys.executable, str(ROOT / "runner/palikkashot_run.py"), str(rp), "--style", str(sp), *flags],
                              capture_output=True, text=True, timeout=120)

    def pixel(self, tmp, x, y):
        w, _, px = decode_png((Path(tmp) / "shot.png").read_bytes())
        i = (y * w + x) * 4
        return "#" + px[i:i + 3].hex().upper()

    def test_style_fills_and_overrides(self):
        callout = {"id": "c", "type": "callout", "cx": 500, "cy": 400, "r": 40, "number": 1}
        style = {**EXAMPLE, "extra": True}
        with tempfile.TemporaryDirectory() as tmp:
            proc = self.run_runner(tmp, self.recipe([callout]), style)
            self.assertEqual(proc.returncode, 0, proc.stderr)
            self.assertEqual(proc.stderr.count("style.extra: unknown key"), 1, "warnings are printed once")
            self.assertEqual(self.pixel(tmp, 482, 406), "#FAC80A", "the style fills the missing callout colour")
            # Complement keeps an explicit colour; override replaces it.
            explicit = dict(callout, color="#C91A09")
            self.assertEqual(self.run_runner(tmp, self.recipe([explicit]), EXAMPLE).returncode, 0)
            self.assertEqual(self.pixel(tmp, 482, 406), "#C91A09")
            # (Without the style's frame: override would also apply its 2× scale.)
            no_frame = {k: v for k, v in EXAMPLE.items() if k != "frame"}
            proc = self.run_runner(tmp, self.recipe([explicit]), no_frame, "--style-override")
            self.assertEqual(proc.returncode, 0, proc.stderr)
            self.assertEqual(self.pixel(tmp, 486, 406), "#FAC80A", "override: the style's colour (and callout size) win")

    def test_invalid_style_exits_2_before_rendering(self):
        with tempfile.TemporaryDirectory() as tmp:
            for bad in ('{"palikkashotStyle": 1, "colors": ["red"]}', "{nope", "[]"):
                with self.subTest(bad=bad):
                    proc = self.run_runner(tmp, self.recipe([]), bad)
                    self.assertEqual(proc.returncode, 2, proc.stdout + proc.stderr)
                    self.assertIn("error: style:", proc.stderr)
                    self.assertFalse((Path(tmp) / "shot.png").exists())
            proc = self.run_runner(tmp, self.recipe([]), '{"palikkashotStyle": 1, "colors": ["red"]}')
            self.assertIn("style.colors[0]", proc.stderr)


if __name__ == "__main__":
    unittest.main()
