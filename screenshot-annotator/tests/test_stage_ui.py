"""Stage UI driven like a user would (mouse + keyboard) in headless Chromium, without the extension."""
import base64
import json
import unittest
from pathlib import Path

from helpers import BrowserCase, decode_png

STATE = "() => JSON.parse(JSON.stringify(Palikkashot.ui.current.state))"
DISPLAY_HTML = "() => Palikkashot.ui.current.displayRoot.innerHTML"


class StageCase(BrowserCase):
    with_ui = True

    def setUp(self):
        super().setUp()
        self.context.grant_permissions(["clipboard-read", "clipboard-write"], origin=self.base)
        self.load()
        self.js("() => { window.__pageKeys = 0; document.addEventListener('keydown', () => window.__pageKeys++); }")
        self.fingerprint = self.page_fingerprint()
        self.open_stage()

    def open_stage(self, restore=False):
        self.js("(restore) => Palikkashot.ui.open({ photo: null, restore })", restore)
        self.page.wait_for_selector("#palikkashot-host")

    def tool(self, name):
        self.page.click(f"[data-tool={name}]")

    def state(self):
        return self.js(STATE)

    def rect_of(self, element_id):
        return self.js(f"""() => {{ const r = document.getElementById('{element_id}').getBoundingClientRect();
                         return {{ x: r.left, y: r.top, w: r.width, h: r.height }}; }}""")

    def drag(self, x1, y1, x2, y2, snap=False):
        m = self.page.mouse
        if not snap:
            self.page.keyboard.down("Alt")
        m.move(x1, y1)
        m.down()
        m.move((x1 + x2) / 2, (y1 + y2) / 2, steps=3)
        m.move(x2, y2, steps=3)
        m.up()
        if not snap:
            self.page.keyboard.up("Alt")


class StageBasicsTest(StageCase):
    def test_open_close_leaves_page_untouched(self):
        self.assertEqual(self.js("() => !!document.getElementById('palikkashot-host').shadowRoot"), True)
        self.assertEqual(self.fingerprint, self.page_fingerprint())
        self.page.keyboard.press("Escape")
        self.assertFalse(self.js("() => !!document.getElementById('palikkashot-host')"))
        self.assertEqual(self.fingerprint, self.page_fingerprint())
        self.assertEqual(self.errors, [])

    def test_draw_undo_redo(self):
        self.tool("rect")
        self.drag(600, 420, 760, 500)
        st = self.state()
        self.assertEqual(len(st["annotations"]), 1)
        a = st["annotations"][0]
        self.assertEqual((a["type"], round(a["w"]), round(a["h"])), ("rect", 160, 80))
        self.page.keyboard.press("Control+z")
        self.assertEqual(len(self.state()["annotations"]), 0)
        self.page.keyboard.press("Control+Shift+z")
        self.assertEqual(len(self.state()["annotations"]), 1)
        self.page.click("[data-action=undo]")
        self.assertEqual(len(self.state()["annotations"]), 0)

    def test_shortcuts_switch_tools_and_never_reach_the_page(self):
        for key, tool in (("a", "arrow"), ("n", "callout"), ("x", "redact"), ("s", "select")):
            self.page.keyboard.press(key)
            self.assertEqual(self.js("() => Palikkashot.ui.current.tool"), tool)
        self.page.keyboard.press("f")  # unbound printable keys are swallowed too
        self.assertEqual(self.js("() => window.__pageKeys"), 0)

    def test_ctrl_click_wraps_element_with_anchor(self):
        self.tool("rect")
        r = self.rect_of("user-name")
        self.page.keyboard.down("Control")
        self.page.mouse.click(r["x"] + 5, r["y"] + r["h"] / 2)
        self.page.keyboard.up("Control")
        a = self.state()["annotations"][0]
        self.assertAlmostEqual(a["x"], r["x"] - 6, delta=1)
        self.assertAlmostEqual(a["w"], r["w"] + 12, delta=1)
        self.assertEqual(a["anchor"]["target"]["id"], "user-name")
        self.assertEqual(a["anchor"]["mode"], "wrap")

    def test_text_and_callout_numbering(self):
        self.tool("text")
        self.page.mouse.click(620, 450)
        self.page.keyboard.type("Click here")
        self.page.keyboard.press("Enter")
        self.tool("callout")
        for x in (600, 650, 700):
            self.page.mouse.click(x, 520)
        st = self.state()["annotations"]
        self.assertEqual([a["text"] for a in st if a["type"] == "text"], ["Click here"])
        self.assertEqual([a["number"] for a in st if a["type"] == "callout"], [1, 2, 3])
        self.assertEqual(self.js("() => window.__pageKeys"), 0, "typing must not leak to the page")

    def test_select_move_and_delete(self):
        self.tool("rect")
        self.drag(600, 420, 760, 500)
        self.tool("select")
        self.page.mouse.click(600, 460)  # on the left edge
        self.drag(600, 460, 640, 480)
        a = self.state()["annotations"][0]
        self.assertEqual((round(a["x"]), round(a["y"])), (640, 440))
        self.page.keyboard.press("ArrowRight")
        self.assertEqual(round(self.state()["annotations"][0]["x"]), 641)
        self.page.keyboard.press("Delete")
        self.assertEqual(self.state()["annotations"], [])


class StageSimplifyPrivacyTest(StageCase):
    def test_wireframe_with_keep_via_menu(self):
        self.tool("keep")
        r = self.rect_of("form")
        self.page.mouse.click(r["x"] + 4, r["y"] + 4)
        self.assertEqual(len(self.state()["keep"]), 1)
        self.page.click("[data-menu=simplify]")
        self.page.click("[data-filter=wireframe]")
        self.page.keyboard.press("Escape")  # close menu
        html = self.js(DISPLAY_HTML)
        self.assertIn("data-ps-skel", html)
        form_skel = self.js("""() => Palikkashot.ui.current.displayRoot
            .querySelector('[data-ps-orig-id=form]').querySelectorAll('[data-ps-skel]').length""")
        self.assertEqual(form_skel, 0)
        self.page.keyboard.press("Control+z")
        self.assertNotIn("data-ps-skel", self.js(DISPLAY_HTML))
        self.assertEqual(self.fingerprint, self.page_fingerprint())

    def test_scan_then_fake_all(self):
        self.page.click("[data-action=scan]")
        hits = self.js("() => Palikkashot.ui.current.hits.map(h => h.kind)")
        self.assertIn("email", hits)
        self.page.click(".ps-toast [data-toast='0']")  # "Fake all"
        html = self.js(DISPLAY_HTML)
        for secret in ("asko.esimerkki@example.org", "131052-308T", "Asko Esimerkki"):
            self.assertNotIn(secret, html)
        self.assertEqual(self.state()["ops"], [{"op": "anonymizeAll"}])

    def test_click_to_anonymize_is_consistent(self):
        self.tool("anonymize")
        r = self.rect_of("user-name")
        self.page.mouse.click(r["x"] + 5, r["y"] + r["h"] / 2)
        name = self.js("() => Palikkashot.ui.current.displayRoot.querySelector('[data-ps-orig-id=user-name]').textContent")
        self.assertNotEqual(name, "Asko Esimerkki")
        f = self.rect_of("f-name")
        self.page.mouse.click(f["x"] + 5, f["y"] + f["h"] / 2)
        field = self.js("() => Palikkashot.ui.current.displayRoot.querySelector('[data-ps-orig-id=f-name]').getAttribute('value')")
        self.assertEqual(field, name, "same real name → same fake name everywhere")

    def test_hide_element(self):
        self.tool("hide")
        r = self.rect_of("hetu")
        self.page.mouse.click(r["x"] + 5, r["y"] + 5)
        vis = self.js("() => Palikkashot.ui.current.displayRoot.querySelector('[data-ps-orig-id=hetu]').style.visibility")
        self.assertEqual(vis, "hidden")


class StageOutputTest(StageCase):
    def test_copy_puts_png_of_frame_on_clipboard(self):
        self.tool("rect")
        self.drag(600, 420, 760, 500)
        self.page.click("[data-action=copy]")
        self.page.wait_for_selector(".ps-toast.ps-success")
        data = self.js("""async () => { const items = await navigator.clipboard.read();
          const blob = await items[0].getType('image/png');
          return await new Promise(r => { const f = new FileReader(); f.onload = () => r(f.result); f.readAsDataURL(blob); }); }""")
        w, h, _ = decode_png(data)
        self.assertEqual((w, h), (1000, 700))

    def test_save_png_with_preset_and_scale(self):
        self.page.click("[data-menu=size]")
        self.page.click("[data-preset='800x450']")
        self.page.click("[data-menu=size]")
        self.page.click("[data-scale='2']")
        self.page.keyboard.press("Escape")
        with self.page.expect_download() as dl:
            self.page.keyboard.press("Control+s")
        path = dl.value.path()
        w, h, _ = decode_png(open(path, "rb").read())
        self.assertEqual((w, h), (1600, 900))
        self.assertTrue(dl.value.suggested_filename.endswith(".png"))

    def test_svg_export_has_vector_annotations_and_no_page_text(self):
        self.tool("callout")
        self.page.mouse.click(620, 450)
        with self.page.expect_download() as dl:
            self.page.keyboard.press("Control+Shift+s")
        svg = open(dl.value.path(), encoding="utf-8").read()
        self.assertIn("<image", svg)
        self.assertIn(">1</text>", svg)
        self.assertNotIn("Asko", svg, "page text only exists as pixels")

    def test_recipe_persists_and_restores(self):
        self.tool("rect")
        self.drag(600, 420, 760, 500)
        self.page.keyboard.press("Escape")  # deselect
        self.page.keyboard.press("Escape")  # close (persists)
        self.open_stage(restore=True)
        self.page.wait_for_selector(".ps-toast [data-toast='0']")
        self.page.click(".ps-toast [data-toast='0']")
        st = self.state()
        self.assertEqual(len(st["annotations"]), 1)

    def test_saved_recipe_round_trips(self):
        self.tool("keep")
        r = self.rect_of("form")
        self.page.mouse.click(r["x"] + 4, r["y"] + 4)
        self.js("() => Palikkashot.ui.current.toggleFilter('wireframe')")
        with self.page.expect_download() as dl:
            self.page.click("[data-menu=save]")
            self.page.click("[data-save=recipe]")
        recipe = json.loads(open(dl.value.path(), encoding="utf-8").read())
        self.assertEqual(recipe["palikkashot"], 1)
        self.assertEqual(recipe["filters"], ["wireframe"])
        self.assertEqual(recipe["keep"][0]["id"], "form")

    def test_save_menu_records_variants_and_a_translation_skeleton(self):
        self.tool("text")
        self.page.mouse.click(620, 450)
        self.page.keyboard.type("Click here")
        self.page.keyboard.press("Enter")
        text_id = self.state()["annotations"][0]["id"]
        self.page.click("[data-menu=save]")
        field = self.page.locator("[data-variant-langs]")
        self.assertEqual(field.input_value(), "en", "pre-filled with the page language")
        self.page.click("[data-variant-dark]")
        self.assertEqual(self.page.get_attribute("[data-variant-dark]", "aria-checked"), "true")
        field.fill("en, FI")
        self.assertEqual(self.js("() => window.__pageKeys"), 0, "typing must not leak to the page")
        with self.page.expect_download() as dl:
            self.page.click("[data-save=recipe]")
        recipe = json.loads(Path(dl.value.path()).read_text(encoding="utf-8"))
        self.assertEqual(recipe["variants"], {"schemes": ["light", "dark"], "langs": ["en", "fi"], "defaultLang": "en",
                                              "lang": {"mode": "query", "param": "lang"}})
        self.assertEqual(recipe["i18n"], {"fi": {"text": {text_id: ""}, "names": {}}})
        # Translations written in the JSON survive loading and saving again.
        recipe["i18n"]["fi"]["text"][text_id] = "Napsauta tästä"
        recipe["variants"]["setup"] = {"dark": [{"htmlClass": "dark"}]}
        again = self.js("(r) => { const ui = Palikkashot.ui.current; ui.loadRecipe(r); return ui.recipe(); }", recipe)
        self.assertEqual(again["i18n"]["fi"]["text"][text_id], "Napsauta tästä")
        self.assertEqual(again["variants"]["setup"], {"dark": [{"htmlClass": "dark"}]})
        self.assertEqual(again["variants"]["schemes"], ["light", "dark"])
        # Unchecking everything leaves a plain recipe (setup steps stay).
        self.js("() => { const ui = Palikkashot.ui.current; ui.variantDark = false; ui.variantLangs = 'en'; }")
        plain = self.js("() => Palikkashot.ui.current.recipe()")
        self.assertEqual(plain["variants"], {"setup": {"dark": [{"htmlClass": "dark"}]}})


if __name__ == "__main__":
    unittest.main()
