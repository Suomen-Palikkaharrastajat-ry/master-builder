"""Recipes: built in the stage, replayed on a changed page, and by the headless runner."""
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from helpers import ROOT, BrowserCase, decode_png

BUILD = """() => {
  const s = Palikkashot.ui.current;
  const id = (orig) => s.displayRoot.querySelector(`[data-ps-orig-id="${orig}"]`).dataset.psId;
  const rect = (orig) => s._rectOf(s.displayRoot.querySelector(`[data-ps-orig-id="${orig}"]`));
  const name = rect('user-name'), card = rect('profile');
  s.commit('build', (st) => {
    st.annotations.push(s._anchorFor({ id: 'box', type: 'rect', x: name.x - 6, y: name.y - 6, w: name.w + 12, h: name.h + 12, color: '#F2705E', width: 3 },
                                     s.displayRoot.querySelector('[data-ps-orig-id=user-name]'), 'wrap'));
    st.annotations.push(s._anchorFor({ id: 'step', type: 'callout', cx: name.x, cy: name.y, r: 24, color: '#FAC80A', number: 1 },
                                     s.displayRoot.querySelector('[data-ps-orig-id=user-name]'), 'pin'));
    st.keep = [id('form')];
    st.filters = ['wireframe'];
    st.ops.push({ op: 'anonymize', id: id('user-name') });
    st.frame = { x: card.x - 16, y: card.y - 16, w: card.w + 32, h: card.h + 32,
                 target: Palikkashot.anchor.describe(document.getElementById('profile')), pad: 16 };
  });
  return Palikkashot.recipe.fromState(s.scene, s.state);
}"""


class RecipeTest(BrowserCase):
    with_ui = True

    def build_recipe(self):
        self.load()
        self.js("() => Palikkashot.ui.open({ photo: null, restore: false })")
        return self.js(BUILD)

    def test_recipe_is_plain_json_with_anchors(self):
        recipe = self.build_recipe()
        json.dumps(recipe)  # serializable
        self.assertEqual(recipe["keep"][0]["id"], "form")
        self.assertEqual(recipe["ops"][0]["target"]["id"], "user-name")
        self.assertNotIn("id", recipe["ops"][0])  # clone ids never leak into recipes
        self.assertEqual(recipe["annotations"][0]["anchor"]["target"]["id"], "user-name")

    def test_replay_follows_layout_changes(self):
        recipe = self.build_recipe()
        before = recipe["annotations"][0]
        self.page.goto(f"{self.base}/tests/fixtures/app.html?shift", wait_until="load")
        for p in __import__("helpers").engine_paths(False):
            self.page.add_script_tag(path=str(p))
        r = self.js("""(recipe) => { const s = Palikkashot.snapshot.snapshot();
            const { state, warnings } = Palikkashot.recipe.toState(s, recipe);
            const live = document.getElementById('user-name').getBoundingClientRect();
            return { state, warnings, nameY: live.top + scrollY, nameW: live.width,
                     cardY: document.getElementById('profile').getBoundingClientRect().top + scrollY }; }""", recipe)
        self.assertEqual(r["warnings"], [])
        box = r["state"]["annotations"][0]
        self.assertAlmostEqual(box["y"], r["nameY"] - 6, delta=1, msg="box follows the element down")
        self.assertAlmostEqual(box["w"], r["nameW"] + 12, delta=1, msg="wrap box follows the new text width")
        self.assertGreater(box["y"], before["y"] + 100)
        self.assertAlmostEqual(r["state"]["frame"]["y"], r["cardY"] - 16, delta=1)

        out = self.js("(recipe) => Palikkashot.recipe.run(recipe)", recipe)
        self.assertEqual(out["warnings"], [])
        w, h, _ = decode_png(out["dataUrl"])
        self.assertEqual((w, h), (round(recipe["frame"]["w"]), round(recipe["frame"]["h"])))

    def test_headless_runner_cli(self):
        recipe = self.build_recipe()
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "profile.recipe.json"
            path.write_text(json.dumps(recipe), encoding="utf-8")
            proc = subprocess.run([sys.executable, str(ROOT / "runner" / "palikkashot_run.py"), str(path), "--strict"],
                                  capture_output=True, text=True, timeout=120)
            self.assertEqual(proc.returncode, 0, proc.stderr)
            png = Path(tmp) / "profile.png"
            self.assertTrue(png.exists())
            w, h, _ = decode_png(png.read_bytes())
            self.assertEqual((w, h), (round(recipe["frame"]["w"]), round(recipe["frame"]["h"])))
            proc = subprocess.run([sys.executable, str(ROOT / "runner" / "palikkashot_run.py"), str(path), "--format", "svg"],
                                  capture_output=True, text=True, timeout=120)
            self.assertEqual(proc.returncode, 0, proc.stderr)
            self.assertIn("<svg", (Path(tmp) / "profile.svg").read_text(encoding="utf-8"))


if __name__ == "__main__":
    unittest.main()


class AmbiguousAnchorTest(BrowserCase):
    """Several elements with the same role and name: replay must not pick a hidden or distant one."""

    def test_prefers_rendered_then_nearest_to_recorded_position(self):
        self.load()
        r = self.js("""() => {
          const mk = (style) => { const a = document.createElement('button'); a.textContent = 'Join now';
            a.style.cssText = 'position:absolute;' + style; document.body.appendChild(a); return a; };
          const hidden = mk('left:10px;top:10px;display:none');
          const far = mk('left:20px;top:2000px');
          const near = mk('left:600px;top:300px');
          const d = { tag: 'button', role: 'button', name: 'Join now' };
          const A = Palikkashot.anchor;
          const noRef = A.resolveWith(d).el;
          const withRef = A.resolveWith(d, { ref: { x: 590, y: 290, w: 80, h: 30 } }).el;
          return { noRef: noRef === far, notHidden: noRef !== hidden, withRef: withRef === near };
        }""")
        self.assertTrue(r["notHidden"], "a hidden duplicate must never win")
        self.assertTrue(r["noRef"], "without a recorded position: first rendered match")
        self.assertTrue(r["withRef"], "with a recorded position: the nearest rendered match")
