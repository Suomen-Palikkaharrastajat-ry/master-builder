"""End-to-end: the real unpacked MV3 extension in headless Chromium."""
import tempfile
import time
import unittest

from playwright.sync_api import sync_playwright

from helpers import LAUNCH_ARGS, ROOT, decode_png, start_server

BODY_HASH = "() => document.body.outerHTML.length + ':' + [...document.body.outerHTML].reduce((h, c) => (h * 31 + c.charCodeAt(0)) | 0, 0)"


class ExtensionE2ETest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls._pw = sync_playwright().start()
        cls._srv, cls.base = start_server()
        cls._srv3, cls.nocors = start_server(cors=False)  # cross-origin, no CORS headers
        cls._tmp = tempfile.TemporaryDirectory()
        ext = str(ROOT)
        cls.ctx = cls._pw.chromium.launch_persistent_context(
            cls._tmp.name, channel="chromium", headless=True, accept_downloads=True,
            viewport={"width": 1000, "height": 700}, device_scale_factor=1,
            args=LAUNCH_ARGS + [f"--disable-extensions-except={ext}", f"--load-extension={ext}"])
        cls.sw = cls.ctx.service_workers[0] if cls.ctx.service_workers else cls.ctx.wait_for_event("serviceworker", timeout=15000)
        cls.ctx.grant_permissions(["clipboard-read", "clipboard-write"], origin=cls.base)
        cls.sw.evaluate("chrome.storage.local.set({ settings: { saveAs: false, tool: 'rect' } })")

    @classmethod
    def tearDownClass(cls):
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
        self.page.keyboard.press("Control+s")
        item = None
        for _ in range(50):
            items = self.sw.evaluate("chrome.downloads.search({ orderBy: ['-startTime'] })")
            if items and items[0]["state"] == "complete":
                item = items[0]
                break
            time.sleep(0.1)
        self.assertIsNotNone(item, "download did not complete")
        self.assertEqual(item["mime"], "image/png")
        with open(item["filename"], "rb") as fh:  # Playwright stores downloads under a GUID name
            self.assertEqual(decode_png(fh.read())[:2], (1000, 700))

        # Esc (twice: deselect, then close) leaves the page exactly as it was.
        self.page.keyboard.press("Escape")
        self.page.keyboard.press("Escape")
        self.page.wait_for_selector("#palikkashot-host", state="detached")
        self.assertEqual(before, self.page.evaluate(BODY_HASH))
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
