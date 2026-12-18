"""End-to-end: the real unpacked MV3 extension in headless Chromium.

PS_E2E controls what happens when Chromium cannot load the unpacked extension at all:
- `require` (default): the suite fails.
- `optional`: the suite is skipped with the launch error as the reason, also printed as a GitHub Actions
  warning annotation, so a skip is never silent. Failures after the extension has loaded always fail.
"""
import base64
import os
import sys
import tempfile
import time
import unittest

from playwright.sync_api import sync_playwright

from helpers import LAUNCH_ARGS, ROOT, decode_png, fixture_png, start_server

BODY_HASH = "() => document.body.outerHTML.length + ':' + [...document.body.outerHTML].reduce((h, c) => (h * 31 + c.charCodeAt(0)) | 0, 0)"


class ExtensionE2ETest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls._pw = sync_playwright().start()
        cls._srv, cls.base = start_server()
        cls._srv3, cls.nocors = start_server(cors=False)  # cross-origin, no CORS headers
        cls._tmp = tempfile.TemporaryDirectory()
        ext = str(ROOT)
        cls.ctx = None
        try:
            cls.ctx = cls._pw.chromium.launch_persistent_context(
                cls._tmp.name, channel="chromium", headless=True, accept_downloads=True,
                viewport={"width": 1000, "height": 700}, device_scale_factor=1,
                args=LAUNCH_ARGS + [f"--disable-extensions-except={ext}", f"--load-extension={ext}"])
            cls.sw = cls.ctx.service_workers[0] if cls.ctx.service_workers else cls.ctx.wait_for_event("serviceworker", timeout=15000)
        except Exception as err:  # noqa: BLE001 - decide below whether this may skip
            mode = os.environ.get("PS_E2E", "require")
            cls._cleanup()
            if mode != "optional":
                raise
            first = (str(err).strip().splitlines() or [type(err).__name__])[0]
            reason = f"PS_E2E=optional: Chromium could not load the unpacked extension: {first}"
            print(f"::warning title=Extension e2e skipped::{reason}", file=sys.stdout, flush=True)
            raise unittest.SkipTest(reason) from err
        cls.ctx.grant_permissions(["clipboard-read", "clipboard-write"], origin=cls.base)
        cls.sw.evaluate("chrome.storage.local.set({ settings: { saveAs: false, tool: 'rect' } })")

    @classmethod
    def tearDownClass(cls):
        cls._cleanup()

    @classmethod
    def _cleanup(cls):
        if cls.ctx is not None:
            cls.ctx.close()
        cls._pw.stop()
        cls._srv.shutdown()
        cls._srv3.shutdown()
        cls._tmp.cleanup()

    def setUp(self):
        self.page = self.ctx.new_page()
        self.errors = []
        self.page.on("pageerror", lambda e: self.errors.append(str(e)))
        self.page.goto(f"{self.base}/tests/fixtures/app.html", wait_until="load")
        # A cross-origin image the page itself could not read back (no CORS): the background worker must fetch it.
        self.page.evaluate("""(src) => new Promise(r => { const i = document.createElement('img'); i.id = 'xorigin';
            i.src = src; i.width = 160; i.height = 100; i.onload = r; document.getElementById('profile').prepend(i); })""",
                           f"{self.nocors}/tests/fixtures/photo.png")

    def tearDown(self):
        self.page.close()

    def toggle(self):
        self.page.bring_to_front()
        ok = self.sw.evaluate("""async (url) => { const [tab] = await chrome.tabs.query({ url });
            await palikkashotToggle(tab); return !!tab; }""", self.page.url)
        self.assertTrue(ok)

    def test_open_annotate_copy_save_close(self):
        before = self.page.evaluate(BODY_HASH)
        self.toggle()
        self.page.wait_for_selector("#palikkashot-host .ps-dock")
        self.page.keyboard.down("Alt")
        self.page.mouse.move(600, 420)
        self.page.mouse.down()
        self.page.mouse.move(700, 470, steps=4)
        self.page.mouse.up()
        self.page.keyboard.up("Alt")
        self.assertEqual(self.page.locator(".ps-ann [data-ann-id]").count(), 1)

        # Copy → clipboard has a PNG of the frame (viewport).
        self.page.click("[data-action=copy]")
        self.page.wait_for_selector(".ps-toast.ps-success")
        data = self.page.evaluate("""async () => { const it = await navigator.clipboard.read();
          const b = await it[0].getType('image/png');
          return await new Promise(r => { const f = new FileReader(); f.onload = () => r(f.result); f.readAsDataURL(b); }); }""")
        w, h, px = decode_png(data)
        self.assertEqual((w, h), (1000, 700))
        # The cross-origin photo was inlined through the background worker (gradient, not a broken image).
        r = self.page.evaluate("() => { const b = document.getElementById('xorigin').getBoundingClientRect(); return [b.left, b.top]; }")
        x, y = int(r[0]) + 150, int(r[1]) + 5  # right edge of the gradient: strong red
        i = (y * w + x) * 4
        self.assertGreater(px[i], 200, "cross-origin image must be rendered")

        # Save PNG through the downloads API.
        after = self.last_download_id()
        self.page.keyboard.press("Control+s")
        [item] = self.wait_downloads(after, 1)
        self.assertEqual(item["mime"], "image/png")
        with open(item["filename"], "rb") as fh:  # Playwright stores downloads under a GUID name
            self.assertEqual(decode_png(fh.read())[:2], (1000, 700))

        # Esc (twice: deselect, then close) leaves the page exactly as it was.
        self.page.keyboard.press("Escape")
        self.page.keyboard.press("Escape")
        self.page.wait_for_selector("#palikkashot-host", state="detached")
        self.assertEqual(before, self.page.evaluate(BODY_HASH))
        self.assertEqual(self.errors, [])

    def test_record_guide_and_export_folder(self):
        self.page.goto(f"{self.base}/tests/fixtures/wizard.html", wait_until="load")
        # Log the file names the extension asks the downloads API for (Playwright saves under GUID names).
        self.sw.evaluate("""() => { globalThis.__dlNames = [];
          if (!globalThis.__dlOrig) globalThis.__dlOrig = chrome.downloads.download.bind(chrome.downloads);
          chrome.downloads.download = (o) => { globalThis.__dlNames.push(o.filename); return globalThis.__dlOrig(o); }; }""")
        self.toggle()
        self.page.wait_for_selector("#palikkashot-host .ps-dock")
        self.page.click("[data-action=record]")
        self.page.wait_for_selector(".ps-pill [data-rec=stop]")
        self.page.click("#next1")
        self.page.click("#monthly")
        self.page.wait_for_function("() => window.__clicks.monthly === 1")
        self.toggle()  # the toolbar shortcut stops the recording
        self.page.wait_for_selector(".ps-guide:not([hidden]) .ps-guide-row")
        self.assertEqual(self.page.locator(".ps-guide-row").count(), 2)
        after = self.last_download_id()
        self.page.click("[data-guide-act=export]")
        items = self.wait_downloads(after, 3)
        names = self.sw.evaluate("globalThis.__dlNames")
        self.assertEqual(len(names), 3, names)
        folder = names[0].rsplit("/", 1)[0]
        self.assertRegex(folder, r"^palikkashot/signup-wizard-\d{8}-\d{6}$")
        self.assertEqual(names, [f"{folder}/step-01.png", f"{folder}/step-02.png", f"{folder}/guide.md"])
        self.assertTrue(all(i["state"] == "complete" for i in items))
        pngs = [i for i in items if i["mime"] == "image/png"]
        self.assertEqual(len(pngs), 2, [i["mime"] for i in items])
        for i in pngs:
            with open(i["filename"], "rb") as fh:
                self.assertGreater(decode_png(fh.read())[0], 100)
        md = [i for i in items if i not in pngs][0]
        with open(md["filename"], encoding="utf-8") as fh:
            text = fh.read()
        self.assertIn("1. Click **Next**", text)
        self.assertIn("![Click Next](step-01.png)", text)
        self.assertIn("![Select Monthly](step-02.png)", text)
        # Closing asks first while a guide is open; discarding leaves the page as it was.
        self.page.keyboard.press("Escape")
        self.page.keyboard.press("Escape")
        self.page.click(".ps-toast [data-toast='0']")
        self.page.wait_for_selector("#palikkashot-host", state="detached")
        self.assertFalse(self.page.evaluate("() => document.getElementById('step2').hidden"), "the page handled the clicks")
        self.assertEqual(self.errors, [])

    def last_download_id(self):
        """The id of the newest download so far (0: none). Download ids only grow, so later ones are this test's."""
        return self.sw.evaluate("chrome.downloads.search({}).then((l) => l.reduce((m, i) => Math.max(m, i.id), 0))")

    def wait_downloads(self, after, count):
        """The `count` downloads started after id `after`, oldest first, once all of them are complete."""
        items = []
        for _ in range(150):
            items = self.sw.evaluate("(after) => chrome.downloads.search({}).then((l) => l.filter((i) => i.id > after)"
                                     ".sort((a, b) => a.id - b.id))", after)
            if len(items) >= count and all(i["state"] == "complete" for i in items):
                break
            time.sleep(0.1)
        self.assertEqual(len(items), count, f"expected {count} new download(s): {items}")
        self.assertTrue(all(i["state"] == "complete" for i in items), f"download did not complete: {items}")
        return items

    def test_image_editor_page_opens_a_file_and_saves(self):
        ext_id = self.sw.url.split("/")[2]
        editor = self.ctx.new_page()
        editor.on("pageerror", lambda e: self.errors.append(str(e)))
        editor.goto(f"chrome-extension://{ext_id}/editor.html", wait_until="load")
        self.assertTrue(editor.evaluate("Palikkashot.platform.isExtension"))
        editor.set_input_files("[data-ps-file]", files=[{"name": "shot.png", "mimeType": "image/png", "buffer": fixture_png()}])
        editor.wait_for_selector("#palikkashot-host .ps-dock")
        after = self.last_download_id()
        editor.keyboard.press("Control+s")
        [item] = self.wait_downloads(after, 1)
        self.assertEqual(item["mime"], "image/png")
        with open(item["filename"], "rb") as fh:
            self.assertEqual(decode_png(fh.read())[:2], (400, 300))
        editor.close()
        self.assertEqual(self.errors, [])

    def test_context_menu_opens_a_cross_origin_image_in_the_editor(self):
        src = f"{self.nocors}/tests/fixtures/photo.png"
        with self.ctx.expect_page() as info:
            self.sw.evaluate("(src) => palikkashotOpenEditor({ srcUrl: src, menuItemId: 'palikkashot-annotate-image' })", src)
        editor = info.value
        editor.on("pageerror", lambda e: self.errors.append(str(e)))
        editor.wait_for_selector("#palikkashot-host .ps-dock", timeout=15000)
        scene = editor.evaluate("() => { const s = Palikkashot.ui.current.scene; return [s.title, s.width, s.image.naturalWidth]; }")
        self.assertEqual(scene[0], "photo")
        self.assertGreater(scene[2], 0)
        editor.close()
        self.assertEqual(self.errors, [])

    def test_context_menu_hands_a_data_image_over_once(self):
        src = "data:image/png;base64," + base64.b64encode(fixture_png()).decode("ascii")
        with self.ctx.expect_page() as info:
            self.sw.evaluate("(src) => palikkashotOpenEditor({ srcUrl: src, menuItemId: 'palikkashot-annotate-image' })", src)
        editor = info.value
        editor.on("pageerror", lambda e: self.errors.append(str(e)))
        editor.wait_for_selector("#palikkashot-host .ps-dock", timeout=15000)
        self.assertEqual(editor.evaluate("() => Palikkashot.ui.current.scene.width"), 400)
        self.assertIsNone(self.sw.evaluate("chrome.storage.session.get('pendingImage').then((r) => r.pendingImage || null)"))
        editor.close()
        # A handover nobody picked up is dropped when the editor opens for something else.
        self.sw.evaluate("chrome.storage.session.set({ pendingImage: { dataUrl: 'data:image/png;base64,AAAA', name: null } })")
        with self.ctx.expect_page() as info:
            self.sw.evaluate("palikkashotOpenEditor({ menuItemId: 'palikkashot-image-editor' })")
        editor = info.value
        editor.wait_for_function("() => !!(window.Palikkashot && Palikkashot.editor && Palikkashot.editor.mounted)")
        self.assertIsNone(self.sw.evaluate("chrome.storage.session.get('pendingImage').then((r) => r.pendingImage || null)"))
        self.assertTrue(editor.evaluate("() => document.querySelector('[data-ps-error]').hidden"))
        self.assertEqual(editor.locator("#palikkashot-host").count(), 0)
        editor.close()
        self.assertEqual(self.errors, [])

    def test_context_menu_explains_an_image_it_cannot_open(self):
        for src, text in (("blob:https://example.org/1", "exists only inside the page"), ("file:///tmp/a.png", "Could not load the image")):
            with self.ctx.expect_page() as info:
                self.sw.evaluate("(src) => palikkashotOpenEditor({ srcUrl: src, menuItemId: 'palikkashot-annotate-image' })", src)
            editor = info.value
            editor.on("pageerror", lambda e: self.errors.append(str(e)))
            editor.wait_for_selector("[data-ps-error]:not([hidden])")
            self.assertIn(text, editor.text_content("[data-ps-error]"), src)
            self.assertEqual(editor.locator("#palikkashot-host").count(), 0)
            editor.close()
        self.assertEqual(self.errors, [])

    def test_toolbar_icon_toggle_twice_reuses_injection(self):
        self.toggle()
        self.page.wait_for_selector("#palikkashot-host")
        self.toggle()
        self.page.wait_for_selector("#palikkashot-host", state="detached")
        self.toggle()
        self.page.wait_for_selector("#palikkashot-host")
        self.assertEqual(self.page.locator("#palikkashot-host").count(), 1)


if __name__ == "__main__":
    unittest.main()
