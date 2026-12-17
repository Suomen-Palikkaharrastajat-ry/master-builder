"""Smoke test of the website: build it, serve it under the GitHub Pages path prefix, crawl it and try the demo.

Which site is tested:
- default: site/build.py builds into a temporary folder (packages from `make dist ARTIFACTS=<tmp>`);
- PS_SITE_DIR=path: an already built site (CI checks the exact folder it deploys);
- PS_SITE_URL=https://…/master-builder/: the deployed site (after a deploy).

Local sites are served as http://127.0.0.1:<port>/master-builder/, like
https://suomen-palikkaharrastajat-ry.github.io/master-builder/, so a root-absolute URL breaks here too.
"""
from __future__ import annotations

import functools
import hashlib
import html.parser
import http.server
import io
import json
import os
import re
import subprocess
import sys
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
import zipfile
from pathlib import Path
from urllib.parse import urldefrag, urljoin, urlsplit

from playwright.sync_api import sync_playwright

from helpers import LAUNCH_ARGS, ROOT, _Server

sys.path.insert(0, str(ROOT / "site"))
import build  # noqa: E402

PREFIX = "/master-builder/"
PAGES = ["index.html", "demo/index.html"]
BODY_HASH = "() => [...document.body.outerHTML].reduce((h, c) => (h * 31 + c.charCodeAt(0)) | 0, 0)"


class _PrefixHandler(http.server.SimpleHTTPRequestHandler):
    """Serve the site only below PREFIX; everything else is a 404, like project Pages."""

    def log_message(self, *args):
        pass

    def translate_path(self, path):
        clean = path.split("?", 1)[0].split("#", 1)[0]
        if not clean.startswith(PREFIX):
            return str(Path(self.directory) / "__outside_prefix__")
        return super().translate_path("/" + clean[len(PREFIX):])


class _Links(html.parser.HTMLParser):
    def __init__(self):
        super().__init__()
        self.links: list[tuple[str, str, dict]] = []  # (tag, url, attrs)
        self.ids: set[str] = set()

    def handle_starttag(self, tag, attrs):
        a = dict(attrs)
        if a.get("id"):
            self.ids.add(a["id"])
        for key in ("href", "src"):
            if a.get(key):
                self.links.append((tag, a[key], a))


def fetch(url: str) -> tuple[int, bytes, str]:
    try:
        with urllib.request.urlopen(url, timeout=20) as res:
            return res.status, res.read(), res.headers.get("content-type", "")
    except urllib.error.HTTPError as err:
        return err.code, b"", ""


class SiteBuildTest(unittest.TestCase):
    def test_root_absolute_urls_are_rejected(self):
        for bad in ['<a href="/demo/">', '<img src="/logo.svg">', 'src: url("/fonts/x.woff2")', "@import url(/x.css);"]:
            with self.assertRaises(build.BuildError, msg=bad):
                build.check_output(bad, "t.html")
        build.check_output('<a href="https://example.org/"> <a href="//cdn.example/x"> <a href="../x">', "ok.html")

    def test_unresolved_placeholders_are_rejected(self):
        with self.assertRaises(build.BuildError):
            build.check_output("<p>{{chrome.size}}</p>", "t.html")
        with self.assertRaises(build.BuildError):
            build.check_output("<!-- @scripts -->", "t.html")

    def test_demo_loads_content_scripts_in_extension_order(self):
        from extension_files import content_files
        self.assertEqual(build.demo_scripts(), [f for f in content_files() if f != "ui/main.js"])


class SiteTest(unittest.TestCase):
    base: str

    @classmethod
    def setUpClass(cls):
        cls._tmp = None
        cls._srv = None
        url = os.environ.get("PS_SITE_URL")
        if url:
            cls.base = url if url.endswith("/") else url + "/"
            cls.site_dir = None
        else:
            site = os.environ.get("PS_SITE_DIR")
            if site:
                cls.site_dir = Path(site).resolve()
            else:
                cls._tmp = tempfile.TemporaryDirectory()
                tmp = Path(cls._tmp.name)
                subprocess.run(["make", "-s", "-C", str(ROOT), "dist", f"ARTIFACTS={tmp / 'art'}"], check=True,
                               stdout=subprocess.DEVNULL)
                cls.site_dir = build.build(tmp / "site", tmp / "art")
            handler = functools.partial(_PrefixHandler, directory=str(cls.site_dir))
            cls._srv = _Server(("127.0.0.1", 0), handler)
            threading.Thread(target=cls._srv.serve_forever, daemon=True).start()
            cls.base = f"http://127.0.0.1:{cls._srv.server_address[1]}{PREFIX}"
        cls._pw = sync_playwright().start()
        cls.browser = cls._pw.chromium.launch(headless=True, args=LAUNCH_ARGS)

    @classmethod
    def tearDownClass(cls):
        cls.browser.close()
        cls._pw.stop()
        if cls._srv:
            cls._srv.shutdown()
            cls._srv.server_close()
        if cls._tmp:
            cls._tmp.cleanup()

    def setUp(self):
        self.context = self.browser.new_context(viewport={"width": 1280, "height": 800}, device_scale_factor=1)
        self.errors: list[str] = []
        self.outside: list[str] = []

    def tearDown(self):
        self.context.close()

    def open(self, path: str):
        page = self.context.new_page()
        page.on("pageerror", lambda e: self.errors.append(f"pageerror: {e}"))
        page.on("console", lambda m: self.errors.append(f"console.{m.type}: {m.text}") if m.type in ("error", "warning") else None)
        page.on("requestfailed", lambda r: self.errors.append(f"request failed: {r.url} {r.failure}"))
        page.on("request", lambda r: self.outside.append(r.url)
                if not r.url.startswith(self.base) and not r.url.startswith(("data:", "blob:")) else None)
        page.goto(self.base + path, wait_until="load")
        page.evaluate("document.fonts.ready")
        return page

    # ── Static crawl ──────────────────────────────────────────────────────

    def test_links_resolve_under_the_prefix(self):
        seen: dict[str, int] = {}
        external: set[str] = set()
        pages: dict[str, _Links] = {}
        queue = [self.base + p for p in PAGES]
        anchors: list[tuple[str, str, str]] = []
        while queue:
            url = queue.pop()
            if url in seen:
                continue
            status, body, ctype = fetch(url)
            seen[url] = status
            self.assertEqual(status, 200, url)
            if "text/html" in ctype:
                parser = _Links()
                parser.feed(body.decode("utf-8"))
                pages[url] = parser
                for _tag, link, _attrs in parser.links:
                    target, frag = urldefrag(urljoin(url, link))
                    if not target.startswith(("http://", "https://")):
                        continue
                    if not target.startswith(self.base):
                        if urlsplit(target).netloc == urlsplit(self.base).netloc:
                            self.fail(f"{url}: {link!r} leaves the site prefix {PREFIX}")
                        external.add(target)
                        continue
                    if frag and not frag.startswith("/"):  # "#/events" is a demo route, not an element id
                        anchors.append((url, target, frag))
                    queue.append(target)
            elif "text/css" in ctype:
                for link in re.findall(r"""url\(\s*["']?([^"')]+)""", body.decode("utf-8")):
                    if not link.startswith("data:"):
                        queue.append(urljoin(url, link))
        for page, target, frag in anchors:
            self.assertIn(frag, pages[target].ids, f"{page}: #{frag} does not exist in {target}")
        self.assertTrue(any(u.endswith(".woff2") for u in seen), "the Outfit font is never referenced")
        self.assertTrue(all(u.startswith(("https://github.com/", "https://palikkaharrastajat.fi/")) for u in external),
                        sorted(external))

    def test_downloads_match_the_published_size_and_checksum(self):
        status, body, _ = fetch(self.base + "index.html")
        parser = _Links()
        parser.feed(body.decode("utf-8"))
        html_text = body.decode("utf-8")
        downloads = [(link, a) for tag, link, a in parser.links if tag == "a" and "download" in a]
        self.assertEqual(sorted(Path(link).suffix for link, _ in downloads), [".xpi", ".zip"])
        version = json.loads((ROOT / "manifest.json").read_text(encoding="utf-8"))["version"]
        for link, attrs in downloads:
            status, data, _ = fetch(urljoin(self.base, link))
            self.assertEqual(status, 200, link)
            self.assertEqual(len(data), int(attrs["data-bytes"]), link)
            self.assertIn(version, link)
            name = Path(link).name
            digest = re.search(rf'data-sha256="{re.escape(name)}">([0-9a-f]{{64}})<', html_text).group(1)
            self.assertEqual(hashlib.sha256(data).hexdigest(), digest, link)
            with zipfile.ZipFile(io.BytesIO(data)) as z:
                self.assertIn("manifest.json", z.namelist(), "manifest.json must be at the root (Load unpacked)")
                self.assertEqual(json.loads(z.read("manifest.json"))["version"], version)
                for f in build.demo_scripts() + ["background.js", "ui/main.js"]:
                    self.assertIn(f, z.namelist())
        status, sums, _ = fetch(self.base + "download/SHA256SUMS")
        self.assertEqual(status, 200)
        self.assertEqual(len(sums.decode().strip().splitlines()), 2)

    # ── Pages in a browser ───────────────────────────────────────────────

    def test_pages_render_without_errors(self):
        for path in PAGES:
            page = self.open(path)
            self.assertEqual(page.locator("h1:visible").count(), 1, path)
            self.assertTrue(page.evaluate("document.fonts.check('16px Outfit')"), f"{path}: Outfit not loaded")
            self.assertEqual(page.evaluate("getComputedStyle(document.body).fontFamily").split(",")[0].strip('"'), "Outfit")
            missing_alt = page.evaluate("[...document.images].filter(i => !i.hasAttribute('alt')).map(i => i.src)")
            self.assertEqual(missing_alt, [], path)
            broken = page.evaluate("[...document.images].filter(i => i.complete && i.naturalWidth === 0).map(i => i.src)")
            self.assertEqual(broken, [], path)
            # No horizontal scroll at phone width.
            page.set_viewport_size({"width": 360, "height": 740})
            self.assertLessEqual(page.evaluate("document.documentElement.scrollWidth"), 360, path)
            page.close()
        self.assertEqual(self.errors, [])
        self.assertEqual(self.outside, [])

    def test_demo_routes_and_forms_work_offline(self):
        page = self.open("demo/index.html")
        self.assertTrue(page.is_visible("[data-view=members]"))
        page.click("[data-route=events]")
        page.wait_for_selector("[data-view=events]", state="visible")
        self.assertFalse(page.is_visible("[data-view=members]"))
        self.assertEqual(page.get_attribute("[data-route=events]", "aria-current"), "page")
        page.click("[data-event=buildnight]")
        page.wait_for_selector("#signup-form", state="visible")
        self.assertEqual(page.input_value("#su-event"), "buildnight")
        page.click("#su-submit")
        self.assertIn("valid email", page.text_content("#su-message"))
        page.fill("#su-name", "Testi Henkilö")
        page.fill("#su-email", "testi@example.org")
        page.click("#su-submit")
        self.assertIn("signed up for Build night", page.text_content("#su-message"))
        self.assertEqual(self.errors, [])
        self.assertEqual(self.outside, [])

    def test_demo_opens_palikkashot_without_the_extension(self):
        origin = "{0.scheme}://{0.netloc}".format(urlsplit(self.base))
        self.context.grant_permissions(["clipboard-read", "clipboard-write"], origin=origin)
        page = self.open("demo/index.html")
        before = page.evaluate(BODY_HASH)
        self.assertFalse(page.evaluate("Palikkashot.platform.isExtension"))

        page.click("#try-palikkashot")
        page.wait_for_selector("#palikkashot-host .ps-dock")
        self.assertFalse(page.is_visible("[data-testid=demo-launcher]"), "the launcher must not be in the shot")
        self.assertNotIn("Try Palikkashot", page.evaluate("Palikkashot.ui.current.displayRoot.textContent"))

        # The fictional personal data is realistic enough to be found.
        page.click("#palikkashot-host [data-action=scan]")
        kinds = set(page.evaluate("Palikkashot.ui.current.hits.map(h => h.kind)"))
        self.assertTrue({"email", "phone", "hetu", "iban"} <= kinds, kinds)
        page.keyboard.press("Escape")  # dismiss the hits

        page.click("#palikkashot-host [data-menu=simplify]")
        page.click("#palikkashot-host [data-filter=wireframe]")
        self.assertIn("wireframe", page.evaluate("Palikkashot.ui.current.state.filters"))
        page.keyboard.press("Escape")  # close the menu

        with page.expect_download() as dl:
            page.keyboard.press("Control+s")
        self.assertTrue(dl.value.suggested_filename.endswith(".png"), dl.value.suggested_filename)

        page.click("#palikkashot-host [data-action=copy]")
        page.wait_for_function("() => /Copied/.test(document.getElementById('palikkashot-host').shadowRoot.querySelector('.ps-toast').textContent)")

        page.click("#palikkashot-host [data-action=close]")
        page.wait_for_selector("#palikkashot-host", state="detached")
        page.wait_for_selector("[data-testid=demo-launcher]", state="visible")
        self.assertEqual(page.evaluate(BODY_HASH), before, "the live page must be unchanged")

        # The extension's shortcut works on the demo too, both ways.
        page.keyboard.press("Alt+Shift+S")
        page.wait_for_selector("#palikkashot-host .ps-dock")
        page.keyboard.press("Alt+Shift+S")
        page.wait_for_selector("#palikkashot-host", state="detached")
        self.assertEqual(self.errors, [])
        self.assertEqual(self.outside, [])


if __name__ == "__main__":
    unittest.main()
