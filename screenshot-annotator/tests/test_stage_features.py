"""Stage: zoom-in insets, setups (one-click presets) and team styles, driven with mouse and keyboard."""
import json
import tempfile
import unittest
from pathlib import Path

from test_stage_ui import StageCase

INSETS = "() => Palikkashot.ui.current.state.annotations.filter((a) => a.type === 'inset')"
PREVIEW_PIXEL = """async ({ id, fx, fy }) => {
  const img = document.getElementById('palikkashot-host').shadowRoot.querySelector(`.ps-ann image[data-inset="${id}"]`);
  if (!img) return null;
  const el = new Image(); el.src = img.getAttribute('href'); await el.decode();
  const c = document.createElement('canvas'); c.width = el.naturalWidth; c.height = el.naturalHeight;
  const ctx = c.getContext('2d'); ctx.drawImage(el, 0, 0);
  const d = ctx.getImageData(Math.round(fx * c.width), Math.round(fy * c.height), 1, 1).data;
  return { href: img.getAttribute('href'), rgb: [d[0], d[1], d[2]] };
}"""


class StageInsetTest(StageCase):
    def draw_inset(self):
        self.page.keyboard.press("m")
        r = self.rect_of("contact")
        self.drag(r["x"], r["y"], r["x"] + 160, r["y"] + r["h"])
        return r

    def test_draw_zoom_move_and_undo(self):
        self.draw_inset()
        insets = self.js(INSETS)
        self.assertEqual(len(insets), 1)
        a = insets[0]
        self.assertEqual((a["zoom"], a["shape"], a["connector"]), (2, "rounded", "cone"))
        f = self.state()["frame"]
        self.assertTrue(f["x"] <= a["x"] and a["x"] + a["sw"] * 2 <= f["x"] + f["w"] + 0.5, "bubble inside the frame")
        self.assertFalse(a["x"] < a["sx"] + a["sw"] and a["sx"] < a["x"] + a["sw"] * 2 and a["y"] < a["sy"] + a["sh"] and a["sy"] < a["y"] + a["sh"] * 2,
                         "bubble does not cover the source")
        self.page.keyboard.press("+")
        self.assertEqual(self.js(INSETS)[0]["zoom"], 2.5)
        self.page.keyboard.press("-")
        self.assertEqual(self.js(INSETS)[0]["zoom"], 2)
        # Select tool: drag inside the bubble moves only the bubble.
        self.page.keyboard.press("s")
        a = self.js(INSETS)[0]
        bx, by = a["x"] + a["sw"], a["y"] + a["sh"]
        self.drag(bx, by, bx + 30, by + 20)
        b = self.js(INSETS)[0]
        self.assertEqual((round(b["x"] - a["x"]), round(b["y"] - a["y"]), b["sx"], b["sy"]), (30, 20, a["sx"], a["sy"]))
        # Dragging the source outline moves the pair.
        self.drag(b["sx"], b["sy"] + b["sh"] / 2, b["sx"] + 10, b["sy"] + b["sh"] / 2 + 15)
        c = self.js(INSETS)[0]
        self.assertEqual((round(c["sx"] - b["sx"]), round(c["sy"] - b["sy"]), round(c["x"] - b["x"]), round(c["y"] - b["y"])), (10, 15, 10, 15))
        self.page.keyboard.press("Control+z")
        self.assertEqual(self.js(INSETS)[0]["sx"], b["sx"])
        self.assertEqual(self.js("() => window.__pageKeys"), 0)
        self.assertEqual(self.fingerprint, self.page_fingerprint())
        self.assertEqual(self.errors, [])

    def test_ctrl_click_wraps_an_element(self):
        self.page.keyboard.press("m")
        r = self.rect_of("user-name")
        self.page.keyboard.down("Control")
        self.page.mouse.click(r["x"] + 5, r["y"] + 5)
        self.page.keyboard.up("Control")
        a = self.js(INSETS)[0]
        self.assertEqual(a["anchor"]["mode"], "wrap")
        self.assertEqual(a["anchor"]["target"]["id"], "user-name")
        self.assertAlmostEqual(a["sx"], r["x"] - 4, delta=1)

    def test_preview_is_rendered_and_redacted(self):
        self.draw_inset()
        a = self.js(INSETS)[0]
        self.page.wait_for_function("() => !!document.getElementById('palikkashot-host').shadowRoot.querySelector('.ps-ann image[data-inset]')")
        # The left part of the source is text on white: some pixel there is dark before redaction.
        before = self.js(PREVIEW_PIXEL, {"id": a["id"], "fx": 0.5, "fy": 0.5})
        self.assertIsNotNone(before)
        contact = self.rect_of("contact")
        # Synchronously after the redaction is added, the stale (unredacted) preview must be gone.
        stale = self.js("""(r) => { Palikkashot.ui.current.commit('redact', (s) => { s.annotations.push({ id: 'red', type: 'redact', style: 'solid', ...r }); });
            const i = document.getElementById('palikkashot-host').shadowRoot.querySelector('.ps-ann image[data-inset]');
            return i ? i.getAttribute('href') : null; }""", contact)
        self.assertNotEqual(stale, before["href"], "unredacted preview must not stay on screen while re-rendering")
        self.page.wait_for_function("""(old) => { const i = document.getElementById('palikkashot-host').shadowRoot.querySelector('.ps-ann image[data-inset]');
                                       return i && i.getAttribute('href') !== old; }""", arg=before["href"])
        for fx in (0.2, 0.5, 0.8):
            after = self.js(PREVIEW_PIXEL, {"id": a["id"], "fx": fx, "fy": 0.5})
            self.assertEqual(after["rgb"], [5, 19, 29], f"preview at {fx} shows the redaction")

    def test_style_menu_sets_inset_options(self):
        self.draw_inset()
        self.page.click("[data-menu=style]")
        self.page.click("[data-inset-shape=circle]")
        self.page.click("[data-inset-connector=line]")
        self.page.click("[data-inset-zoom='3']")
        a = self.js(INSETS)[0]
        self.assertEqual((a["shape"], a["connector"], a["zoom"], a["sw"]), ("circle", "line", 3, a["sh"]))


class StageSetupsTest(StageCase):
    viewport = {"width": 1280, "height": 800}

    def test_keyboard_applies_setups_and_one_undo_reverts(self):
        before = self.state()
        self.page.keyboard.press("q")
        self.page.wait_for_selector(".ps-menu[data-menu=presets]:not([hidden])")
        self.page.keyboard.press("ArrowDown")  # first item is focused on open; down → Inline detail
        self.page.keyboard.press("Enter")
        self.assertEqual(self.js("() => Palikkashot.ui.current.tool"), "frame")
        self.assertEqual(self.state()["scale"], 2)
        self.page.keyboard.press("q")
        self.page.keyboard.press("1")
        st = self.state()
        self.assertEqual((st["scale"], st["frame"]["w"], st["frame"]["h"], st["frameStyle"]["padding"]), (2, 1280, 800, 24))
        self.page.keyboard.press("Control+z")
        self.page.keyboard.press("Control+z")
        self.assertEqual({k: self.state()[k] for k in ("scale", "frameStyle", "frame", "filters")},
                         {k: before[k] for k in ("scale", "frameStyle", "frame", "filters")})
        self.page.keyboard.press("q")
        self.page.keyboard.press("3")
        self.assertEqual((self.state()["filters"], self.js("() => Palikkashot.ui.current.tool")), (["wireframe"], "keep"))
        self.assertEqual(self.js("() => window.__pageKeys"), 0)

    def test_save_reopen_and_delete_custom_setups(self):
        self.page.click("[data-menu=size]")
        self.page.click("[data-scale='3']")
        self.page.keyboard.press("Escape")
        self.page.keyboard.press("q")
        self.page.click("[data-setup-save]")
        self.page.keyboard.type("Big <img src=x>")
        self.page.keyboard.press("Enter")
        self.assertEqual(self.js("() => window.__pageKeys"), 0, "typing a setup name never reaches the page")
        stored = self.js("() => JSON.parse(localStorage.getItem('palikkashot:presets'))")
        self.assertEqual((stored[0]["name"], stored[0]["scale"]), ("Big <img src=x>", 3))
        self.page.keyboard.press("Escape")
        self.page.keyboard.press("Escape")
        self.page.keyboard.press("Escape")  # close the stage
        self.open_stage()
        self.page.keyboard.press("q")
        item = self.page.locator("[data-setup='m:0']")
        self.assertIn("Big <img src=x>", item.text_content())
        self.assertEqual(self.page.locator(".ps-menu img").count(), 0, "names are rendered as text")
        self.page.click("[data-setup-del='0']")
        self.assertEqual(self.js("() => JSON.parse(localStorage.getItem('palikkashot:presets'))"), [])
        # Undo from the toast, then delete with the Delete key.
        self.page.click(".ps-toast [data-toast='0']")
        self.page.keyboard.press("Escape")
        self.page.keyboard.press("q")
        self.page.focus("[data-setup='m:0']")
        self.page.keyboard.press("Delete")
        self.assertEqual(self.js("() => Palikkashot.ui.current.presets.length"), 0)
        self.assertEqual(self.errors, [])


TEAM = {
    "palikkashotStyle": 1, "name": "Brickton docs", "colors": ["#237841", "#FAC80A", "#05131D"],
    "defaults": {"color": "#237841", "width": 5, "callout": {"color": "#FAC80A", "size": 30}},
    "frame": {"style": "shadow", "scale": 2}, "unknown": 1,
    "presets": [{"name": "Team hero", "frame": {"w": 800, "h": 600}, "scale": 2, "frameStyle": "shadow"}],
}


class StageStyleTest(StageCase):
    def paste(self, text):
        self.page.click("[data-menu=style]")
        self.page.click("[data-team=paste]")
        self.page.fill(".ps-dialog textarea", text)
        self.page.click("[data-dialog=import]")

    def test_paste_valid_style(self):
        self.paste(json.dumps(TEAM))
        self.page.wait_for_selector(".ps-dialog", state="hidden")
        self.page.click("[data-menu=style]")
        swatches = self.page.eval_on_selector_all(".ps-swatch", "els => els.map(e => e.dataset.color)")
        self.assertEqual(swatches, ["#237841", "#FAC80A", "#05131D"])
        self.page.keyboard.press("Escape")
        self.page.keyboard.press("n")
        self.page.mouse.click(620, 450)
        callout = [a for a in self.state()["annotations"] if a["type"] == "callout"][0]
        self.assertEqual((callout["color"], callout["r"]), ("#FAC80A", 30))
        self.assertEqual((self.state()["scale"], self.state()["frameStyle"]["padding"]), (2, 24))
        # Team setups appear in the setups menu.
        self.page.keyboard.press("q")
        self.assertIn("Team hero", self.page.text_content(".ps-menu"))
        self.page.keyboard.press("Escape")
        # Restyle: one undo step.
        self.js("() => Palikkashot.ui.current.commit('x', (s) => { s.annotations.push({ id: 'r1', type: 'rect', x: 10, y: 10, w: 50, h: 50, color: '#C91A09', width: 2 }); })")
        self.js("() => Palikkashot.ui.current.restyle()")
        r1 = [a for a in self.state()["annotations"] if a["id"] == "r1"][0]
        self.assertEqual((r1["color"], r1["width"]), ("#237841", 5))
        self.page.keyboard.press("Control+z")
        r1 = [a for a in self.state()["annotations"] if a["id"] == "r1"][0]
        self.assertEqual(r1["color"], "#C91A09")
        # Persisted: a new stage uses the palette.
        self.js("() => Palikkashot.ui.current.close(true)")
        self.open_stage()
        self.assertEqual(self.js("() => Palikkashot.ui.current.palette"), ["#237841", "#FAC80A", "#05131D"])
        self.assertEqual(self.js("() => window.__pageKeys"), 0)

    def test_invalid_style_is_rejected_inline(self):
        self.paste('{"palikkashotStyle": 1, "colors": ["red"]}')
        self.assertIn("style.colors[0]", self.page.text_content(".ps-dialog-msg"))
        self.assertIsNone(self.js("() => Palikkashot.ui.current.teamStyle"))
        self.page.keyboard.press("Escape")
        self.page.wait_for_selector(".ps-dialog", state="hidden")
        self.assertEqual(self.js("() => window.__pageKeys"), 0)

    def test_file_import_and_export_round_trip(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "team.json"
            path.write_text(json.dumps(TEAM), encoding="utf-8")
            self.page.click("[data-menu=style]")
            with self.page.expect_file_chooser() as fc:
                self.page.click("[data-team=import]")
            fc.value.set_files(str(path))
            self.page.wait_for_function("() => !!Palikkashot.ui.current.teamStyle")
        with self.page.expect_download() as dl:
            self.page.click("[data-menu=style]")
            self.page.click("[data-team=export]")
        exported = json.loads(Path(dl.value.path()).read_text(encoding="utf-8"))
        again = self.js("(o) => Palikkashot.style.validate(o)", exported)
        self.assertEqual(again["errors"], [])
        self.assertEqual(again["style"], exported)
        self.assertEqual((exported["name"], exported["colors"], exported["defaults"]["callout"]),
                         ("Brickton docs", TEAM["colors"], {"size": 30, "color": "#FAC80A"}))


if __name__ == "__main__":
    unittest.main()
