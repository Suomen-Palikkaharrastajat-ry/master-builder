"""Drift check: the runner's --compare / --update mode, its report and the in-page comparator."""
import hashlib
import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from helpers import ROOT, BrowserCase, decode_png

sys.path.insert(0, str(ROOT / "runner"))
import drift  # noqa: E402

RUNNER = ROOT / "runner" / "palikkashot_run.py"


def sha(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


class DriftCliTest(BrowserCase):
    """Runs the real CLI in a subprocess against the class's static server."""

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

    def recipe(self, name="view", query="", **extra) -> Path:
        data = {"palikkashot": 1, "url": f"{self.base}/tests/fixtures/app.html{query}",
                "viewport": {"w": 1000, "h": 700}, "annotations": [], **extra}
        path = self.shots / f"{name}.recipe.json"
        path.write_text(json.dumps(data), encoding="utf-8")
        return path

    def cli(self, *args, env=None):
        full_env = {k: v for k, v in os.environ.items() if k != "GITHUB_STEP_SUMMARY"}
        full_env.update(env or {})
        return subprocess.run([sys.executable, str(RUNNER), *map(str, args)],
                              capture_output=True, text=True, timeout=180, env=full_env)

    def check(self, *args, env=None):
        return self.cli(self.shots, "--compare", "--report-dir", self.report, *args, env=env)

    def baseline(self):
        proc = self.cli(self.shots)
        self.assertEqual(proc.returncode, 0, proc.stderr)

    def load_report(self) -> dict:
        return json.loads((self.report / "report.json").read_text(encoding="utf-8"))

    def result(self, name="view") -> dict:
        return next(r for r in self.load_report()["results"] if r["recipe"].endswith(f"{name}.recipe.json"))

    # ── scenarios ────────────────────────────────────────────────────────

    def test_baseline_then_unchanged(self):
        self.recipe()
        self.baseline()
        self.assertTrue((self.shots / "view.png").exists())
        proc = self.check()
        self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)
        r = self.result()
        self.assertEqual(r["status"], "unchanged")
        self.assertEqual(r["diffPixels"], 0)
        self.assertEqual(list(self.report.glob("*.diff.png")), [])
        self.assertTrue((self.report / drift.MARKER).exists())
        self.assertIn("unchanged", (self.report / "summary.md").read_text(encoding="utf-8"))

    def test_missing_baseline_is_drift_even_without_strict(self):
        self.recipe()
        proc = self.check()
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        r = self.result()
        self.assertEqual(r["status"], "missing")
        self.assertTrue((self.report / "view.actual.png").exists())
        self.assertFalse((self.shots / "view.png").exists(), "check mode must not create baselines")

    def test_shift_is_detected_with_diff_image_and_report(self):
        self.recipe()
        self.baseline()
        before = sha(self.shots / "view.png")
        self.recipe(query="?shift")  # "new release" of the app: everything moves down
        proc = self.check()
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        r = self.result()
        self.assertEqual(r["status"], "changed")
        self.assertGreater(r["diffRatio"], 0.05)
        self.assertIsNotNone(r["bbox"])
        self.assertEqual(r["baselineSize"], [1000, 700])
        self.assertEqual(r["actualSize"], [1000, 700])
        self.assertEqual(sha(self.shots / "view.png"), before, "baseline untouched without --update")
        w, h, px = decode_png((self.report / "view.diff.png").read_bytes())
        self.assertEqual((w, h), (1000, 700))
        magenta = sum(1 for i in range(0, len(px), 4) if px[i] == 255 and px[i + 1] == 0 and px[i + 2] == 255)
        self.assertGreater(magenta, 1000)
        self.assertTrue((self.report / "view.actual.png").exists())
        md = (self.report / "summary.md").read_text(encoding="utf-8")
        self.assertIn("changed", md)
        self.assertIn("view.recipe.json", md)
        self.assertIn("CHANGED", proc.stdout)

        # A loose threshold accepts the same drift, but still reports the ratio.
        proc = self.check("--threshold", "0.9")
        self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)
        r = self.result()
        self.assertEqual(r["status"], "unchanged")
        self.assertGreater(r["diffRatio"], 0.05)
        self.assertEqual(list(self.report.glob("*.diff.png")), [], "stale diff images are removed")

        # --update rewrites the baseline; the next check is clean.
        proc = self.check("--update")
        self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)
        self.assertTrue(self.result()["updated"])
        self.assertNotEqual(sha(self.shots / "view.png"), before)
        proc = self.check()
        self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)
        self.assertEqual(self.result()["status"], "unchanged")

    def test_update_creates_missing_baseline(self):
        self.recipe()
        proc = self.cli(self.shots, "--update", "--report-dir", self.report)
        self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)
        self.assertTrue((self.shots / "view.png").exists())
        self.assertTrue(self.result()["updated"])

    def test_missing_anchor_is_reported_and_fails_only_with_strict(self):
        self.recipe(ops=[{"op": "hide", "target": {"tag": "div", "id": "nope", "css": "#nope"}}])
        self.baseline()
        proc = self.check()
        self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)
        r = self.result()
        self.assertEqual(len(r["warnings"]), 1)
        self.assertIn("element not found", r["warnings"][0])
        self.assertIn("element not found", (self.report / "summary.md").read_text(encoding="utf-8"))
        proc = self.check("--strict")
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)

    def test_errors_exit_2_and_outrank_drift(self):
        self.recipe()  # no baseline → drift
        (self.shots / "broken.recipe.json").write_text(json.dumps({"palikkashot": 99, "url": f"{self.base}/tests/fixtures/app.html"}),
                                                     encoding="utf-8")
        proc = self.check()
        self.assertEqual(proc.returncode, 2, proc.stdout + proc.stderr)
        r = self.result("broken")
        self.assertEqual(r["status"], "error")
        self.assertTrue(r["error"])
        self.assertEqual(self.load_report()["exitCode"], 2)

    def test_step_summary_is_appended(self):
        self.recipe()
        self.baseline()
        summary = self.tmp / "step-summary.md"
        summary.write_text("previous step\n", encoding="utf-8")
        proc = self.check(env={"GITHUB_STEP_SUMMARY": str(summary)})
        self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)
        text = summary.read_text(encoding="utf-8")
        self.assertTrue(text.startswith("previous step\n"))
        self.assertIn("unchanged", text)

    def test_report_dir_without_marker_is_refused(self):
        self.recipe()
        self.baseline()
        self.report.mkdir()
        precious = self.report / "notes.txt"
        precious.write_text("keep me", encoding="utf-8")
        (self.report / "report.json").write_text("{}", encoding="utf-8")
        proc = self.check()
        self.assertEqual(proc.returncode, 2, proc.stdout + proc.stderr)
        self.assertIn("not a Palikkashot report directory", proc.stderr)
        self.assertEqual(precious.read_text(encoding="utf-8"), "keep me")
        self.assertEqual((self.report / "report.json").read_text(encoding="utf-8"), "{}")

    def test_report_dir_cleanup_keeps_foreign_files(self):
        self.recipe()
        self.baseline()
        self.recipe(query="?shift")
        self.assertEqual(self.check().returncode, 1)
        self.assertTrue((self.report / "view.diff.png").exists())
        foreign = self.report / "notes.txt"
        foreign.write_text("mine", encoding="utf-8")
        self.recipe()  # back to the baseline's page
        proc = self.check()
        self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)
        self.assertFalse((self.report / "view.diff.png").exists())
        self.assertFalse((self.report / "view.actual.png").exists())
        self.assertEqual(foreign.read_text(encoding="utf-8"), "mine")


class FreezeScriptTest(BrowserCase):
    def test_animations_finish_instead_of_vanishing(self):
        sys.path.insert(0, str(ROOT / "runner"))
        from palikkashot_run import FREEZE_SCRIPT
        self.context.add_init_script(FREEZE_SCRIPT)
        self.load("app.html?fade", inject=False)
        self.assertEqual(self.js("() => getComputedStyle(document.getElementById('fade')).opacity"), "1")
        self.assertEqual(self.js("() => getComputedStyle(document.getElementById('f-name')).caretColor"), "rgba(0, 0, 0, 0)")


class ComparatorTest(BrowserCase):
    """runner/compare.js on tiny synthetic images, in page."""

    def compare(self, a_spec, b_spec, tolerance=16):
        self.load(inject=False)
        self.page.add_script_tag(path=str(ROOT / "runner" / "compare.js"))
        return self.js("""async ([a, b, tol]) => {
          const make = ([w, h, pts, delta]) => {
            const c = document.createElement('canvas'); c.width = w; c.height = h;
            const x = c.getContext('2d'); x.fillStyle = 'rgb(100,100,100)'; x.fillRect(0, 0, w, h);
            const d = x.getImageData(0, 0, w, h);
            for (const [px, py] of pts) { const i = (py * w + px) * 4; d.data[i] += delta; }
            x.putImageData(d, 0, 0); return c.toDataURL('image/png');
          };
          return PalikkashotDiff.compare(make(a), make(b), { tolerance: tol, wantDiff: true });
        }""", [a_spec, b_spec, tolerance])

    def test_counts_pixels_beyond_tolerance_with_bbox(self):
        r = self.compare([10, 10, [], 0], [10, 10, [[1, 2], [5, 5], [7, 3]], 50])
        self.assertEqual(r["diffPixels"], 3)
        self.assertEqual(r["totalPixels"], 100)
        self.assertEqual(r["bbox"], {"x": 1, "y": 2, "w": 7, "h": 4})
        self.assertTrue(r["diffDataUrl"].startswith("data:image/png"))

    def test_small_deltas_within_tolerance_are_equal(self):
        r = self.compare([10, 10, [], 0], [10, 10, [[1, 2], [5, 5]], 5])
        self.assertEqual(r["diffPixels"], 0)
        self.assertIsNone(r["bbox"])

    def test_size_change_compares_union(self):
        r = self.compare([10, 10, [], 0], [10, 12, [], 0])
        self.assertEqual(r["totalPixels"], 120)
        self.assertEqual(r["diffPixels"], 20)
        self.assertEqual(r["aSize"], [10, 10])
        self.assertEqual(r["bSize"], [10, 12])


class DriftHelpersTest(unittest.TestCase):
    """Pure functions: no browser."""

    def res(self, status, warnings=()):
        return {"status": status, "warnings": list(warnings)}

    def test_exit_code_table(self):
        ec = drift.exit_code
        self.assertEqual(ec([self.res("unchanged")], strict=False, update=False), 0)
        self.assertEqual(ec([self.res("changed")], strict=False, update=False), 1)
        self.assertEqual(ec([self.res("missing")], strict=False, update=False), 1)
        self.assertEqual(ec([self.res("unchanged", ["w"])], strict=False, update=False), 0)
        self.assertEqual(ec([self.res("unchanged", ["w"])], strict=True, update=False), 1)
        self.assertEqual(ec([self.res("changed"), self.res("error")], strict=False, update=False), 2)
        self.assertEqual(ec([self.res("changed"), self.res("missing")], strict=False, update=True), 0)
        self.assertEqual(ec([self.res("changed", ["w"])], strict=True, update=True), 1)

    def test_classify(self):
        cl = drift.classify
        self.assertEqual(cl({"diffPixels": 0, "totalPixels": 100, "aSize": [10, 10], "bSize": [10, 10]}, 0.001), "unchanged")
        self.assertEqual(cl({"diffPixels": 1, "totalPixels": 100, "aSize": [10, 10], "bSize": [10, 10]}, 0.001), "changed")
        self.assertEqual(cl({"diffPixels": 1, "totalPixels": 100, "aSize": [10, 10], "bSize": [10, 10]}, 0.05), "unchanged")
        self.assertEqual(cl({"diffPixels": 0, "totalPixels": 120, "aSize": [10, 10], "bSize": [10, 12]}, 0.9), "changed")

    def test_rel_name_keeps_folders(self):
        root = Path("/x/docs")
        self.assertEqual(drift.rel_name(Path("/x/docs/a/b.png"), root), "a/b")
        self.assertEqual(drift.rel_name(Path("/x/docs/b.png"), root), "b")
        self.assertEqual(drift.rel_name(Path("/elsewhere/c.png"), root), "c")

    def test_summary_when_clean(self):
        md = drift.markdown_summary({"totals": {"unchanged": 2, "changed": 0, "missing": 0, "error": 0, "warnings": 0},
                                     "results": [], "exitCode": 0, "updated": False})
        self.assertIn("All 2 screenshots unchanged", md)


if __name__ == "__main__":
    unittest.main()
