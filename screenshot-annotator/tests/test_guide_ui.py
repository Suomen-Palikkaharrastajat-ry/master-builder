"""Guide panel (review, edit, reorder, export) and callout legends in the stage."""
import json
import re
import unittest
from urllib.parse import unquote

import base64

from helpers import BrowserCase, decode_gif, decode_png
from test_recorder import RecorderCase

CAPTURE_DOWNLOADS = """() => { window.__dl = [];
  Palikkashot.platform.download = async (url, name, saveAs) => { window.__dl.push({ url, name, saveAs }); return true; }; }"""
STATE = "() => JSON.parse(JSON.stringify(Palikkashot.ui.current.state))"


class GuidePanelTest(RecorderCase):
    def record_three(self):
        self.record()
        self.page.click("#email")
        self.page.keyboard.type("asko@example.org")
        self.page.click("#next1")
        self.page.click("#monthly")
        self.wait_steps(3)
        self.page.click(".ps-pill [data-rec=stop]")
        self.page.wait_for_selector(".ps-guide:not([hidden]) .ps-guide-row")
        self.js("() => { window.__pageKeys = 0; }")  # typing while recording reached the page, as it should

    def row_texts(self):
        return self.js("() => [...document.getElementById('palikkashot-host').shadowRoot.querySelectorAll('.ps-guide-row .ps-guide-text')].map((e) => e.value ?? e.textContent)")

    def test_panel_lists_steps_with_thumbnails(self):
        self.record_three()
        self.assertEqual(self.page.locator(".ps-guide-row").count(), 3)
        self.assertEqual(self.row_texts(), ["Type in **Email**", "Click **Next**", "Select **Monthly**"])
        self.page.wait_for_function("""() => { const imgs = document.getElementById('palikkashot-host').shadowRoot.querySelectorAll('.ps-guide-row img.ps-guide-img');
            return imgs.length === 3 && [...imgs].every((i) => i.src.startsWith('data:image/png')); }""", timeout=20000)
        self.assertEqual(self.page.locator("[data-action=guide]").count(), 1)
        self.assertEqual(self.errors, [])

    def test_edit_instruction_then_undo_in_the_step(self):
        self.record_three()
        field = self.page.locator(".ps-guide-text").nth(1)
        field.fill("Press **Next** again")
        field.press("Enter")
        self.assertEqual(self.js("() => window.__pageKeys"), 0, "panel keys never reach the page")
        self.assertEqual(self.js("() => { const s = Palikkashot.ui.current; return s.stepInstruction(s.guide.steps[1]); }"), "Press **Next** again")
        self.page.click(".ps-guide-row[data-i='1'] [data-guide-act=open]")
        self.page.wait_for_selector(".ps-guide", state="hidden")
        self.assertIn("Step 2 of 3", self.page.inner_text(".ps-stepbar"))
        self.page.click("[data-tool=rect]")
        self.page.keyboard.down("Alt")
        self.page.mouse.move(600, 420)
        self.page.mouse.down()
        self.page.mouse.move(700, 480, steps=4)
        self.page.mouse.up()
        self.page.keyboard.up("Alt")
        self.assertEqual(len(self.js(STATE)["annotations"]), 2)
        label = "() => { const s = Palikkashot.ui.current; return s._markerOf(s.guide.steps[1]).label; }"
        self.page.keyboard.press("Control+z")
        self.assertEqual(len(self.js(STATE)["annotations"]), 1)
        self.page.keyboard.press("Control+z")
        self.assertEqual(self.js(label), "Click **Next**", "the panel edit is undoable in the step")
        self.page.keyboard.press("Control+Shift+z")
        self.assertEqual(self.js(label), "Press **Next** again")
        self.page.click("[data-step-nav=prev]")
        self.assertIn("Step 1 of 3", self.page.inner_text(".ps-stepbar"))
        self.assertFalse(self.js("() => Palikkashot.ui.current.stack.canUndo"), "each step has its own undo stack")
        self.assertEqual(len(self.js(STATE)["annotations"]), 1)
        self.assertEqual(self.js("() => window.__pageKeys"), 0)

    def test_reorder_delete_and_readd_marker(self):
        self.record_three()
        self.page.click(".ps-guide-row[data-i='0'] [data-guide-act=down]")
        self.assertEqual(self.row_texts(), ["Click **Next**", "Type in **Email**", "Select **Monthly**"])
        r = self.js("""() => { const s = Palikkashot.ui.current;
          return { shown: s.guide.steps.map((st) => s._displayAnnotationsFor(st).find((a) => a.id === st.markerId).number),
                   stored: s.guide.steps.map((st) => s._markerOf(st).number) }; }""")
        self.assertEqual(r["shown"], [1, 2, 3])
        self.assertEqual(r["stored"], [2, 1, 3], "numbers are derived, stored ones never rewritten")
        md = self.js("() => Palikkashot.ui.current.guideMarkdown()")
        self.assertIn("1. Click **Next**", md)
        self.assertIn("![Click Next](step-01.png)", md)

        self.page.click(".ps-guide-row[data-i='2'] [data-guide-act=delete]")
        self.assertEqual(self.page.locator(".ps-guide-row").count(), 2)
        self.page.click(".ps-toast [data-toast='0']")
        self.assertEqual(self.page.locator(".ps-guide-row").count(), 3)

        self.page.click(".ps-guide-row[data-i='0'] [data-guide-act=open]")
        self.js("() => { const s = Palikkashot.ui.current; s.selected = s._doc.markerId; }")
        self.page.keyboard.press("Delete")
        self.page.click("[data-step-nav=guide]")
        self.page.wait_for_selector(".ps-guide-row[data-i='0'] [data-guide-act=readd]")
        self.assertEqual(self.js("() => { const s = Palikkashot.ui.current; return s.stepInstruction(s.guide.steps[0]); }"), "Click **Next**")
        self.page.click(".ps-guide-row[data-i='0'] [data-guide-act=readd]")
        self.assertEqual(self.page.locator(".ps-guide-row[data-i='0'] input.ps-guide-text").count(), 1)
        self.assertEqual(len(self.js(STATE)["annotations"]), 1)

    def test_export_folder_and_copy_markdown(self):
        self.record()
        self.page.click("#password")
        self.page.keyboard.type("hunter2-SECRET")
        self.page.click("#next1")
        self.wait_steps(2)
        self.page.click(".ps-pill [data-rec=stop]")
        self.page.wait_for_selector(".ps-guide:not([hidden])")
        self.js(CAPTURE_DOWNLOADS)
        self.page.click(".ps-guide-check")
        self.page.click("[data-guide-act=export]")
        self.page.wait_for_function("() => window.__dl.length === 5", timeout=20000)
        dl = self.js("() => window.__dl")
        names = [d["name"] for d in dl]
        folder = re.match(r"^palikkashot/(signup-wizard-\d{8}-\d{6})/", names[0])
        self.assertIsNotNone(folder, names[0])
        self.assertEqual([n.split("/", 2)[2] for n in names],
                         ["step-01.png", "step-01.recipe.json", "step-02.png", "step-02.recipe.json", "guide.md"])
        self.assertTrue(all(n.startswith(f"palikkashot/{folder.group(1)}/") for n in names))
        self.assertEqual({d["saveAs"] for d in dl}, {False})
        frames = self.js("() => Palikkashot.ui.current.guide.steps.map((s) => s.state.frame)")
        for d, f in ((dl[0], frames[0]), (dl[2], frames[1])):
            self.assertEqual(decode_png(d["url"])[:2], (f["w"], f["h"]))
        md = unquote(dl[4]["url"].split(",", 1)[1])
        self.assertEqual(md, self.js("() => Palikkashot.ui.current.guideMarkdown()"))
        self.assertIn("![Enter your password in Password](step-01.png)", md)
        recipe = json.loads(unquote(dl[1]["url"].split(",", 1)[1]))
        self.assertEqual(recipe["palikkashot"], 1)
        self.assertEqual(recipe["annotations"][0]["number"], 1)
        self.assertEqual(recipe["guide"]["step"], 1)
        self.assertEqual(recipe["guide"]["of"], 2)
        self.assertIn(recipe["guide"]["markerId"], [a["id"] for a in recipe["annotations"]])
        for d in dl:
            if not d["url"].startswith("data:image"):
                self.assertNotIn("hunter2", unquote(d["url"]))
        self.page.click("[data-guide-act=copy-md]")
        self.page.wait_for_selector(".ps-toast.ps-success")
        self.assertEqual(self.js("() => navigator.clipboard.readText()"), md)

    def record_two_secret(self):
        self.record()
        self.page.click("#password")
        self.page.keyboard.type("hunter2-SECRET")
        self.page.click("#next1")
        self.wait_steps(2)
        self.page.click(".ps-pill [data-rec=stop]")
        self.page.wait_for_selector(".ps-guide:not([hidden])")
        self.js(CAPTURE_DOWNLOADS)

    def test_export_gif(self):
        self.record_two_secret()
        before = self.page_fingerprint()
        self.page.click("[data-guide-act=animate]")
        self.page.wait_for_selector(".ps-guide-anim [data-guide-act=anim-save]")
        self.page.select_option("[data-anim-opt=width]", "640")
        self.assertEqual(self.js("() => Palikkashot.ui.current.guide.options.animation.width"), 640)
        self.page.click("[data-guide-act=anim-save]")
        self.page.wait_for_function("() => window.__dl.length === 1", timeout=30000)
        dl = self.js("() => window.__dl")[0]
        self.assertRegex(dl["name"], r"^palikkashot/signup-wizard-\d{8}-\d{6}\.gif$")
        self.assertTrue(dl["url"].startswith("data:image/gif;base64,"), dl["url"][:40])
        data = base64.b64decode(dl["url"].split(",", 1)[1])
        self.assertNotIn(b"hunter2", data)
        g = decode_gif(data)
        self.assertEqual(g["w"], 640)
        self.assertEqual(g["loop"], 0)
        self.assertGreaterEqual(len(g["frames"]), 2)
        self.assertEqual((g["frames"][0]["w"], g["frames"][0]["h"]), (g["w"], g["h"]), "the first frame is whole")
        self.assertAlmostEqual(sum(f["delay_cs"] for f in g["frames"]), 2 * 250, delta=1, msg="2 steps × 2.5 s")
        self.page.wait_for_selector(".ps-toast.ps-success:has-text('.gif')")
        self.page.wait_for_selector(".ps-guide-anim [data-guide-act=anim-save]")
        self.assertEqual(self.page_fingerprint(), before)
        self.assertEqual(self.errors, [])

    def test_cancel_gif(self):
        self.record_two_secret()
        # Slow each step's render down, so the export is still running when Cancel is pressed.
        self.js("""() => { const s = Palikkashot.ui.current; const orig = s.renderStep.bind(s);
            s.renderStep = async (...a) => { await new Promise((r) => setTimeout(r, 400)); return orig(...a); }; }""")
        self.page.click("[data-guide-act=animate]")
        self.page.click("[data-guide-act=anim-save]")
        self.page.wait_for_selector(".ps-guide-progress")
        self.page.click("[data-guide-act=anim-cancel]")
        self.page.wait_for_selector(".ps-toast:not(.ps-error):not(.ps-success):has-text('cancelled')")
        self.page.wait_for_selector(".ps-guide-anim [data-guide-act=anim-save]")
        self.assertFalse(self.js("() => Palikkashot.ui.current.animating"))
        self.page.wait_for_timeout(1000)
        self.assertEqual(self.js("() => window.__dl.length"), 0)
        # Esc cancels a running export before it closes the panel.
        self.page.click("[data-guide-act=anim-save]")
        self.page.wait_for_selector(".ps-guide-progress")
        self.page.keyboard.press("Escape")
        self.page.wait_for_selector(".ps-guide-anim [data-guide-act=anim-save]")
        self.assertTrue(self.page.locator(".ps-guide").is_visible(), "the panel stays open")
        self.assertEqual(self.js("() => window.__dl.length"), 0)
        self.page.click("[data-guide-act=copy-md]")
        self.page.wait_for_selector(".ps-toast.ps-success")

    def test_escape_closes_panel_then_stage_asks(self):
        self.record_three()
        self.page.keyboard.press("Escape")
        self.page.wait_for_selector(".ps-guide", state="hidden")
        self.assertIn("Step 1 of 3", self.page.inner_text(".ps-stepbar"))
        self.page.keyboard.press("Escape")
        self.page.wait_for_selector(".ps-toast:not([hidden]) [data-toast='1']")
        self.page.click(".ps-toast [data-toast='1']")  # Keep
        self.assertTrue(self.js("() => !!document.getElementById('palikkashot-host')"))
        self.page.click("[data-action=guide]")
        self.page.wait_for_selector(".ps-guide:not([hidden])")


class LegendStageTest(BrowserCase):
    with_ui = True

    def setUp(self):
        super().setUp()
        self.context.grant_permissions(["clipboard-read", "clipboard-write"], origin=self.base)
        self.load()
        self.js("() => Palikkashot.ui.open({ photo: null, restore: false })")
        self.page.wait_for_selector("#palikkashot-host")
        self.page.click("[data-tool=callout]")
        self.page.mouse.click(620, 450)
        self.page.keyboard.press("s")

    def callout(self):
        return [a for a in self.js(STATE)["annotations"] if a["type"] == "callout"][0]

    def label(self, text):
        self.page.mouse.dblclick(620, 450)
        self.page.wait_for_selector(".ps-editor[data-mode=label]")
        self.page.keyboard.type(text)
        self.page.keyboard.press("Enter")

    def test_double_click_edits_label_and_keys_renumber(self):
        self.label("Open the menu")
        a = self.callout()
        self.assertEqual((a["label"], a["number"]), ("Open the menu", 1), "double-click no longer bumps the number")
        self.page.keyboard.press("Control+z")
        self.assertNotIn("label", self.callout())
        self.page.keyboard.press("Control+Shift+z")
        self.assertEqual(self.callout()["label"], "Open the menu")
        self.page.keyboard.press("+")
        self.assertEqual(self.callout()["number"], 2)
        self.page.keyboard.press("-")
        self.page.keyboard.press("-")
        self.assertEqual(self.callout()["number"], 1)
        self.page.keyboard.press("?")
        help_text = self.page.inner_text(".ps-help-card")
        self.assertNotIn("bump", help_text)
        self.assertIn("legend label", help_text)

    def test_style_menu_number_and_label(self):
        self.page.mouse.click(620, 450)  # select
        self.page.click("[data-menu=style]")
        self.page.click("[data-callout-num='1']")
        self.assertEqual(self.callout()["number"], 2)
        self.page.click("[data-callout-label]")
        self.page.keyboard.type("Via menu")
        self.page.keyboard.press("Enter")
        self.assertEqual(self.callout()["label"], "Via menu")

    def test_copy_legend_and_legend_in_image(self):
        self.page.click("[data-menu=save]")
        self.page.click("[data-save=legend]")
        self.page.wait_for_selector(".ps-toast:has-text('double-click')")
        self.label("Open the menu")
        self.page.click("[data-menu=save]")
        self.page.click("[data-save=legend]")
        self.page.wait_for_selector(".ps-toast.ps-success")
        self.assertEqual(self.js("() => navigator.clipboard.readText()"), "1. Open the menu\n")

        self.page.click("[data-menu=size]")
        self.page.click("[data-legend]")
        self.page.keyboard.press("Escape")
        self.assertTrue(self.js(STATE)["legend"])
        band = self.js("() => Palikkashot.legend.layout(Palikkashot.legend.items(Palikkashot.ui.current.state.annotations), 1000).height")
        self.assertGreater(band, 0)
        with self.page.expect_download() as dl:
            self.page.keyboard.press("Control+s")
        w, h, _ = decode_png(open(dl.value.path(), "rb").read())
        self.assertEqual((w, h), (1000, 700 + band))
        with self.page.expect_download() as dl:
            self.page.keyboard.press("Control+Shift+s")
        svg = open(dl.value.path(), encoding="utf-8").read()
        self.assertIn("Open the menu", svg)
        self.assertIn(f'viewBox="0 0 1000 {700 + band}"', svg)


if __name__ == "__main__":
    unittest.main()
