"""The image editor (editor.html + ui/editor.js): paste, drop or pick an image and annotate it in the stage.

Runs the extension's own editor.html as a plain page, so platform.js uses its web fallbacks.
"""
import base64
import json
import unittest

from helpers import CHECKER, QUADRANTS, BrowserCase, decode_png, fixture_png

HOST = "#palikkashot-host"
SCENE = """() => { const s = Palikkashot.ui.current; return s ? { title: s.scene.title, width: s.scene.width, height: s.scene.height,
  density: s.scene.image.density, imageMode: s.imageMode, scale: s.state.scale } : null; }"""
# Synthetic paste and drop: a DataTransfer with an image File (or only a URL), dispatched like the browser does.
TRANSFER = """const transfer = (b64, name, type, uri) => {
  const dt = new DataTransfer();
  if (b64 !== null) dt.items.add(new File([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], name, { type }));
  if (uri) dt.setData('text/uri-list', uri);
  if (b64 === null && !uri) dt.setData('text/plain', 'just some text');
  return dt;
};"""
PASTE = "([b64, name, type, uri]) => { " + TRANSFER + """
  document.dispatchEvent(new ClipboardEvent('paste', { clipboardData: transfer(b64, name, type, uri), bubbles: true, cancelable: true })); }"""
DROP = "([b64, name, type, uri]) => { " + TRANSFER + """
  const dt = transfer(b64, name, type, uri), zone = document.querySelector('[data-ps-drop]');
  zone.dispatchEvent(new DragEvent('dragover', { dataTransfer: dt, bubbles: true, cancelable: true }));
  zone.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true })); }"""


def b64(data: bytes) -> str:
    return base64.b64encode(data).decode("ascii")


class EditorCase(BrowserCase):
    def setUp(self):
        super().setUp()
        self.context.grant_permissions(["clipboard-read", "clipboard-write"], origin=self.base)
        self.page.goto(f"{self.base}/editor.html", wait_until="load")
        self.page.wait_for_function("() => !!(window.Palikkashot && Palikkashot.editor && Palikkashot.editor.mounted)")

    def pick(self, data: bytes, name: str = "shot.png", mime: str = "image/png"):
        self.page.set_input_files("[data-ps-file]", files=[{"name": name, "mimeType": mime, "buffer": data}])

    def wait_stage(self):
        self.page.wait_for_selector(f"{HOST} .ps-dock")
        return self.js(SCENE)

    def error_text(self):
        self.page.wait_for_selector("[data-ps-error]:not([hidden])")
        return self.page.text_content("[data-ps-error]")

    def drag(self, x1, y1, x2, y2):
        m = self.page.mouse
        self.page.keyboard.down("Alt")
        m.move(x1, y1)
        m.down()
        m.move((x1 + x2) / 2, (y1 + y2) / 2, steps=3)
        m.move(x2, y2, steps=3)
        m.up()
        self.page.keyboard.up("Alt")

    def canvas_origin(self):
        return self.js("() => { const r = Palikkashot.ui.current.canvasEl.getBoundingClientRect(); return [r.left, r.top]; }")


class EditorOpenTest(EditorCase):
    def test_file_input_opens_the_stage(self):
        self.assertTrue(self.page.is_visible("[data-ps-drop]"))
        self.assertIn("never leaves", self.page.text_content("body"))
        self.pick(fixture_png(), "Release notes.png")
        s = self.wait_stage()
        self.assertEqual(s, {"title": "Release notes", "width": 400, "height": 300, "density": 1, "imageMode": True, "scale": 1})
        self.assertEqual(self.errors, [])

    def test_paste_opens_the_stage(self):
        self.js(PASTE, [b64(fixture_png(phys=(5669, 1))), "image.png", "image/png", None])
        s = self.wait_stage()
        self.assertEqual((s["width"], s["height"], s["density"], s["scale"]), (200, 150, 2, 2))
        # Pasting again while the stage is open does nothing.
        self.js(PASTE, [b64(fixture_png()), "other.png", "image/png", None])
        self.page.wait_for_timeout(200)
        self.assertEqual(self.js(SCENE)["width"], 200)
        self.assertEqual(self.page.locator(HOST).count(), 1)
        self.assertEqual(self.errors, [])

    def test_drop_opens_the_stage(self):
        self.js(DROP, [b64(fixture_png()), "dropped.png", "image/png", None])
        s = self.wait_stage()
        self.assertEqual((s["title"], s["width"]), ("dropped", 400))
        self.assertEqual(self.errors, [])

    def test_density_choice_is_used_and_remembered(self):
        self.page.select_option("[data-ps-density]", "2")
        self.pick(fixture_png())
        s = self.wait_stage()
        self.assertEqual((s["width"], s["height"], s["density"]), (200, 150, 2))
        self.page.reload(wait_until="load")
        self.page.wait_for_function("() => !!(window.Palikkashot && Palikkashot.editor && Palikkashot.editor.mounted)")
        self.page.wait_for_function("() => document.querySelector('[data-ps-density]').value === '2'")

    def test_errors_are_shown_as_text(self):
        self.pick(b"hello", "<img src=x onerror=alert(1)>.txt", "text/plain")
        self.assertIn("Not an image", self.error_text())
        self.assertEqual(self.js("() => document.querySelector('[data-ps-error]').children.length"), 0)
        self.assertEqual(self.page.locator(HOST).count(), 0)
        self.pick(b'<svg xmlns="http://www.w3.org/2000/svg"/>', "logo.svg", "image/svg+xml")
        self.page.wait_for_function("() => /SVG/.test(document.querySelector('[data-ps-error]').textContent)")
        # Text on the clipboard, not an image.
        self.js(PASTE, [None, "", "", None])
        self.page.wait_for_function("() => /No image/.test(document.querySelector('[data-ps-error]').textContent)")
        # A link dragged from another site: the web editor cannot fetch it.
        self.js(DROP, [None, "", "", "https://example.org/cat.png"])
        self.page.wait_for_function("() => /copy and paste the image instead/.test(document.querySelector('[data-ps-error]').textContent)")
        # The context menu could not hand over a data: image (storage.session is full).
        self.page.goto(f"{self.base}/editor.html#src=too-large", wait_until="load")
        self.page.reload(wait_until="load")  # a hash change alone does not reload the page
        self.assertIn("too large to hand over", self.error_text())
        # A good image clears the error.
        self.pick(fixture_png())
        self.wait_stage()
        self.assertTrue(self.js("() => document.querySelector('[data-ps-error]').hidden"))


class EditorStageTest(EditorCase):
    def setUp(self):
        super().setUp()
        self.pick(fixture_png(), "shot.png")
        self.wait_stage()

    def test_dom_only_controls_are_hidden(self):
        sr = "document.getElementById('palikkashot-host').shadowRoot"
        for sel in ["[data-tool=anonymize]", "[data-tool=keep]", "[data-tool=hide]", "[data-tool=edit]", "[data-action=scan]",
                    "[data-action=retake]", "[data-action=record]", "[data-menu=simplify]"]:
            self.assertEqual(self.js(f"() => {sr}.querySelectorAll('{sel}').length"), 0, sel)
        for sel in ["[data-tool=rect]", "[data-tool=redact]", "[data-tool=inset]", "[data-tool=frame]", "[data-action=copy]"]:
            self.assertEqual(self.js(f"() => {sr}.querySelectorAll('{sel}').length"), 1, sel)
        # Keys of hidden tools do nothing.
        self.page.keyboard.press("a")
        for key in "kdep":
            self.page.keyboard.press(key)
            self.assertEqual(self.js("() => Palikkashot.ui.current.tool"), "arrow", key)
        self.page.keyboard.press("r")
        # Ctrl+click wraps nothing: there are no elements in an image.
        x0, y0 = self.canvas_origin()
        self.page.keyboard.down("Control")
        self.page.mouse.click(x0 + 50, y0 + 50)
        self.page.keyboard.up("Control")
        self.assertEqual(self.js("() => Palikkashot.ui.current.state.annotations.length"), 0)
        # Setups: Wireframe overview adds no filters; setups that need elements are not offered.
        self.js("() => Palikkashot.ui.current.applySetup(Palikkashot.style.BUILTIN_PRESETS.find((p) => p.id === 'wireframe'))")
        self.js("() => Palikkashot.ui.current.toggleFilter('mute')")
        st = self.js("() => Palikkashot.ui.current.state")
        self.assertEqual((st["filters"], st["keep"], st["crop"]), ([], [], None))
        self.page.keyboard.press("q")
        menu = self.page.text_content(f"{HOST} .ps-menu")
        self.assertIn("Doc hero shot", menu)
        self.assertNotIn("Wireframe overview", menu)
        self.assertNotIn("Inline detail", menu)
        self.page.keyboard.press("Escape")
        # Size and Save menus.
        self.page.click(f"{HOST} [data-menu=size]")
        menu = self.page.text_content(f"{HOST} .ps-menu")
        self.assertIn("Whole image", menu)
        self.assertNotIn("Element…", menu)
        self.assertNotIn("Full page", menu)
        self.page.keyboard.press("Escape")
        self.page.click(f"{HOST} [data-menu=save]")
        menu = self.page.text_content(f"{HOST} .ps-menu")
        self.assertIn("Save annotations (.json)", menu)
        self.assertNotIn("Recipe variants", menu)
        self.page.keyboard.press("Escape")
        self.assertIsNone(self.js("() => Palikkashot.ui.current.recipe().variants || null"))
        # Help lists only what works on an image.
        self.page.keyboard.press("?")
        helptext = self.page.text_content(f"{HOST} .ps-help")
        self.assertIn("Rectangle", helptext)
        for gone in ["Anonymize", "Keep detail", "Hide element", "Edit text", "Record", "Ctrl/⌘+click"]:
            self.assertNotIn(gone, helptext)
        self.assertEqual(self.errors, [])

    def test_a_page_recipe_loads_only_what_works_on_an_image(self):
        warnings = self.js("""() => Palikkashot.ui.current.loadRecipe({ palikkashot: Palikkashot.recipe.FORMAT, url: 'https://example.org/',
          filters: ['wireframe'], crop: {}, ops: [{ op: 'anonymizeAll' }], keep: [{ css: 'main' }],
          variants: { schemes: ['dark'] }, annotations: [{ id: 'a1', type: 'rect', x: 10, y: 10, w: 40, h: 30 }] })""")
        st = self.js("() => { const s = Palikkashot.ui.current.state; return [s.filters, s.keep, s.ops, s.crop, s.annotations.length]; }")
        self.assertEqual(st, [[], [], [], None, 1])
        self.assertTrue(any("page-only" in w for w in warnings), warnings)
        self.assertIsNone(self.js("() => Palikkashot.ui.current.recipe().variants || null"))
        self.assertEqual(self.errors, [])

    def test_annotate_save_png_svg_and_copy(self):
        x0, y0 = self.canvas_origin()
        self.page.keyboard.press("r")
        self.drag(x0 + 250, y0 + 180, x0 + 350, y0 + 260)
        self.page.keyboard.press("x")
        self.drag(x0 + 20, y0 + 20, x0 + 80, y0 + 60)
        self.assertEqual(len(self.js("() => Palikkashot.ui.current.state.annotations")), 2)
        with self.page.expect_download() as dl:
            self.page.keyboard.press("Control+s")
        self.assertRegex(dl.value.suggested_filename, r"^shot-\d{8}-\d{6}\.png$")
        with open(dl.value.path(), "rb") as fh:
            img = decode_png(fh.read())
        self.assertEqual(img[:2], (400, 300))
        w, _h, px = img
        at = lambda x, y: tuple(px[(y * w + x) * 4:(y * w + x) * 4 + 3])  # noqa: E731
        self.assertEqual(at(50, 40), (5, 19, 29), "the redaction is burned in")
        self.assertEqual(at(150, 250), QUADRANTS["bl"])
        cx, cy, _cw, _ch = CHECKER
        self.assertNotEqual(at(cx + 1, cy + 1), at(cx + 2, cy + 1), "untouched pixels stay exact")
        with self.page.expect_download() as dl:
            self.page.keyboard.press("Control+Shift+s")
        self.assertTrue(dl.value.suggested_filename.endswith(".svg"))
        with open(dl.value.path(), encoding="utf-8") as fh:
            svg = fh.read()
        self.assertIn('width="400" height="300"', svg)
        self.page.click(f"{HOST} [data-action=copy]")
        self.page.wait_for_function(f"() => /Copied/.test(document.querySelector('{HOST}').shadowRoot.querySelector('.ps-toast').textContent)")
        data = self.js("""async () => { const it = await navigator.clipboard.read(); const b = await it[0].getType('image/png');
          return await new Promise(r => { const f = new FileReader(); f.onload = () => r(f.result); f.readAsDataURL(b); }); }""")
        self.assertEqual(decode_png(data)[:2], (400, 300))
        # The annotations file has no pixels and no URL.
        with self.page.expect_download() as dl:
            self.js("() => Palikkashot.ui.current.save('recipe')")
        with open(dl.value.path(), encoding="utf-8") as fh:
            recipe = json.load(fh)
        self.assertIsNone(recipe["url"])
        self.assertEqual(recipe["source"]["kind"], "image")
        self.assertNotIn("base64", json.dumps(recipe))
        self.assertEqual(self.errors, [])

    def test_a_file_dropped_on_the_stage_does_not_leave_the_editor(self):
        prevented = self.js("""([b64]) => { """ + TRANSFER + """
          const dt = transfer(b64, 'other.png', 'image/png', null);
          const over = new DragEvent('dragover', { dataTransfer: dt, bubbles: true, cancelable: true });
          const drop = new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true });
          document.getElementById('palikkashot-host').dispatchEvent(over);
          document.getElementById('palikkashot-host').dispatchEvent(drop);
          return [over.defaultPrevented, drop.defaultPrevented]; }""", [b64(fixture_png())])
        self.assertEqual(prevented, [True, True], "the browser must not open the dropped file in this tab")
        self.page.wait_for_timeout(200)
        self.assertEqual(self.js(SCENE)["title"], "shot")
        self.assertEqual(self.errors, [])

    def test_annotations_of_another_image_load_with_a_warning(self):
        warnings = self.js("""() => Palikkashot.ui.current.loadRecipe({ palikkashot: Palikkashot.recipe.FORMAT, url: null,
          source: { kind: 'image', width: 400, height: 300, density: 1, sha256: '0'.repeat(64) },
          annotations: [{ id: 'a1', type: 'rect', x: 10, y: 10, w: 40, h: 30 }] })""")
        self.assertTrue(warnings and "different image" in warnings[0], warnings)
        self.assertEqual(len(self.js("() => Palikkashot.ui.current.state.annotations")), 1)
        same = self.js("""() => { const ui = Palikkashot.ui.current;
          return ui.loadRecipe(Palikkashot.recipe.fromState(ui.scene, ui.state)); }""")
        self.assertEqual(same, [])
        self.assertEqual(self.errors, [])

    def test_an_interrupted_page_recording_survives_the_image_editor(self):
        gone = {"title": "Wizard", "steps": 2, "at": 1}
        self.js("(g) => localStorage.setItem('palikkashot:guide:interrupted', JSON.stringify(g))", gone)
        self.page.keyboard.press("Escape")
        self.page.wait_for_selector(HOST, state="detached")
        self.pick(fixture_png(), "again.png")
        self.wait_stage()
        self.page.wait_for_timeout(300)
        self.assertNotIn("Recording", self.js(f"() => document.querySelector('{HOST}').shadowRoot.querySelector('.ps-toast').textContent"))
        self.assertEqual(self.js("() => JSON.parse(localStorage.getItem('palikkashot:guide:interrupted'))"), gone)
        self.assertEqual(self.errors, [])

    def test_close_returns_to_the_drop_zone(self):
        self.page.keyboard.press("Escape")
        self.page.wait_for_selector(HOST, state="detached")
        self.assertTrue(self.page.is_visible("[data-ps-drop]"))
        self.assertIsNone(self.js("() => Palikkashot.ui.current"))
        # Another image can be opened.
        self.pick(fixture_png(), "second.png")
        self.assertEqual(self.wait_stage()["title"], "second")
        self.assertEqual(self.errors, [])


class EditorPersistenceTest(EditorCase):
    def annotate_and_close(self):
        x0, y0 = self.canvas_origin()
        self.page.keyboard.press("r")
        self.drag(x0 + 40, y0 + 40, x0 + 120, y0 + 100)
        self.page.keyboard.press("Escape")  # deselect
        self.page.keyboard.press("Escape")  # close
        self.page.wait_for_selector(HOST, state="detached")

    def stored(self):
        return self.js("""() => Object.fromEntries(Object.keys(localStorage).filter((k) => k.startsWith('palikkashot:'))
            .map((k) => [k.slice(12), JSON.parse(localStorage.getItem(k))]))""")

    def test_restore_per_image_without_pixels(self):
        png = fixture_png()
        self.pick(png, "shot.png")
        self.wait_stage()
        self.annotate_and_close()
        store = self.stored()
        keys = [k for k in store if k.startswith("recipe:image:")]
        self.assertEqual(len(keys), 1)
        self.assertEqual(len(keys[0]), len("recipe:image:") + 16)
        self.assertEqual(store["image-recipes"], keys)
        self.assertNotIn("base64", json.dumps(store), "pixels are never stored")
        self.assertFalse(any(k.startswith("recipe:http") for k in store))
        # The same image again: restore is offered.
        self.pick(png, "shot.png")
        self.wait_stage()
        self.page.wait_for_selector(f"{HOST} .ps-toast:not([hidden]) [data-toast='0']")
        self.page.click(f"{HOST} .ps-toast [data-toast='0']")
        self.assertEqual(len(self.js("() => Palikkashot.ui.current.state.annotations")), 1)
        self.page.keyboard.press("Escape")
        self.page.keyboard.press("Escape")
        self.page.wait_for_selector(HOST, state="detached")
        # A different image: nothing to restore.
        self.pick(fixture_png(phys=(5669, 1)), "other.png")
        self.wait_stage()
        self.page.wait_for_timeout(300)
        self.assertFalse(self.js("() => !document.getElementById('palikkashot-host').shadowRoot.querySelector('.ps-toast').hidden"))
        self.assertEqual(self.errors, [])

    def test_only_the_last_30_images_are_remembered(self):
        old = [f"recipe:image:{i:016x}" for i in range(30)]
        self.js("""(keys) => { for (const k of keys) localStorage.setItem('palikkashot:' + k, JSON.stringify({ savedAt: 1, recipe: { annotations: [] } }));
                    localStorage.setItem('palikkashot:image-recipes', JSON.stringify(keys)); }""", old)
        self.pick(fixture_png(), "shot.png")
        self.wait_stage()
        self.annotate_and_close()
        store = self.stored()
        index = store["image-recipes"]
        self.assertEqual(len(index), 30)
        self.assertTrue(index[0].startswith("recipe:image:") and index[0] not in old)
        self.assertEqual(index[1:], old[:29])
        self.assertIsNone(store.get(old[29]), "the oldest image's annotations are dropped")
        self.assertEqual(self.errors, [])


if __name__ == "__main__":
    unittest.main()
