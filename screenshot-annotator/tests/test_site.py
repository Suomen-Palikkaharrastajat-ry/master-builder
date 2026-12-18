"""Smoke test of the website: build it, serve it under the GitHub Pages path prefix, crawl it and try the demo.

Which site is tested:
- default: site/build.py builds into a temporary folder (packages from `make dist ARTIFACTS=<tmp>`), without
  docs screenshots, so the docs show their "generated in CI" placeholders;
- PS_SITE_DIR=path: an already built site (CI checks the exact folder it deploys);
- PS_SITE_URL=https://…/master-builder/: the deployed site (after a deploy).
PS_SITE_FULL=1 additionally requires the full build (`make pages`): every docs screenshot and snippet present,
no placeholders.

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

from helpers import LAUNCH_ARGS, ROOT, _Server, decode_png, diff_ratio, fixture_png

sys.path.insert(0, str(ROOT / "site"))
sys.path.insert(0, str(ROOT / "site" / "tools"))
import build  # noqa: E402
import shots  # noqa: E402  (site/tools/shots.py: the clip used for UI screenshots)
import variants as V  # noqa: E402  (runner/variants.py: images per recipe; helpers put runner/ on the path)

PREFIX = "/master-builder/"
DOCS = ["index", "annotate", "simplify", "privacy", "recipes", "guides", "styles", "shortcuts"]
PAGES = ["index.html", "demo/index.html", "demo/image.html"] + [f"docs/{d}.html" for d in DOCS]
FULL = os.environ.get("PS_SITE_FULL") == "1"
# Visible elements (not the frame's element, its ancestors or descendants, nor hidden by the recipe) whose box
# intersects the recipe's resolved frame. Returns their CSS paths.
NEIGHBOURS = """([recipe, lang]) => {
  const PS = Palikkashot;
  const { state } = PS.recipe.toState(PS.snapshot.snapshot(), recipe, { lang });
  const f = state.frame, target = PS.anchor.resolve(recipe.frame.target);
  const skip = (recipe.ops || []).filter((o) => o.op === 'hide').map((o) => PS.anchor.resolve(o.target)).filter(Boolean);
  const bad = [];
  for (const el of document.body.querySelectorAll('*')) {
    if (el === target || el.contains(target) || target.contains(el) || skip.some((k) => k === el || k.contains(el))) continue;
    const r = el.getBoundingClientRect(), cs = getComputedStyle(el);
    if (r.width < 1 || r.height < 1 || cs.visibility !== 'visible' || Number(cs.opacity) === 0) continue;
    const b = { x: r.left + scrollX, y: r.top + scrollY, w: r.width, h: r.height };
    // Rounded frames may grow by a fraction of a pixel; only real overlap counts.
    const ox = Math.min(b.x + b.w, f.x + f.w) - Math.max(b.x, f.x), oy = Math.min(b.y + b.h, f.y + f.h) - Math.max(b.y, f.y);
    if (ox > 0.5 && oy > 0.5) bad.push(PS.anchor.cssPath(el));
  }
  return bad;
}"""
# The same for a clip box around a cloned element in the open stage (client coordinates).
CLONE_NEIGHBOURS = """([sel, clip]) => {
  const s = Palikkashot.ui.current;
  const target = s.displayRoot.querySelector(`[data-ps-id="${s.scene.idForLive(document.querySelector(sel))}"]`);
  const bad = [];
  for (const el of s.displayRoot.querySelectorAll('*')) {
    if (el === target || el.contains(target) || target.contains(el)) continue;
    const r = el.getBoundingClientRect(), cs = getComputedStyle(el);
    if (r.width < 1 || r.height < 1 || cs.visibility !== 'visible' || Number(cs.opacity) === 0) continue;
    const ox = Math.min(r.right, clip.x + clip.width) - Math.max(r.left, clip.x), oy = Math.min(r.bottom, clip.y + clip.height) - Math.max(r.top, clip.y);
    if (ox > 0.5 && oy > 0.5) bad.push(el.tagName + '.' + el.className);
  }
  return bad;
}"""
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


class _QuietHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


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

    def test_tools_table_comes_from_the_stage(self):
        table = build.tools_table()
        self.assertEqual(table.count("<tr><td><kbd>"), 15)
        self.assertIn("<kbd>M</kbd></td><td>Zoom-in inset", table)
        self.assertIn("<kbd>X</kbd></td><td>Redact area", table)

    def test_links_to_the_page_itself_are_marked_current(self):
        text = '<a href="../docs/guides.html">G</a> <a href="index.html">I</a> <a href="guides.html#x">X</a>'
        out = build.mark_current(text, Path("docs/guides.html"))
        self.assertIn('<a href="../docs/guides.html" aria-current="page">', out)
        self.assertIn('<a href="index.html">', out)
        self.assertIn('<a href="guides.html#x">', out)

    def test_docs_screenshots_are_placeholders_or_required(self):
        page = "<!-- @shot one | The first shot | Caption --> <!-- @snippet notes.md -->"
        rel = Path("docs/x.html")
        placeholder = build.render_page_text(page, rel, {}, build.Shots(None))
        self.assertIn("Screenshot generated in CI", placeholder)
        self.assertIn('aria-label="The first shot"', placeholder)
        with tempfile.TemporaryDirectory() as tmp:
            shots = build.Shots(Path(tmp))
            with self.assertRaisesRegex(build.BuildError, "one.png was not generated"):
                build.render_page_text(page, rel, {}, shots)
            (Path(tmp) / "one.png").write_bytes(b"\x89PNG\r\n\x1a\n" + b"\0\0\0\rIHDR" + (640).to_bytes(4, "big") + (480).to_bytes(4, "big"))
            (Path(tmp) / "notes.md").write_text("# a <b>", encoding="utf-8")
            (Path(tmp) / "spare.png").write_bytes((Path(tmp) / "one.png").read_bytes())
            shots = build.Shots(Path(tmp))
            out = build.render_page_text(page, rel, {}, shots)
            self.assertIn('<img src="../docs/img/one.png" alt="The first shot" width="640" height="480"', out)
            self.assertIn("<figcaption>Caption</figcaption>", out)
            self.assertIn("# a &lt;b&gt;", out)
            with self.assertRaisesRegex(build.BuildError, "spare.png"):
                shots.copy_used(Path(tmp) / "out")

    def test_docs_shot_can_be_an_animated_gif(self):
        page = "<!-- @shot anim | An animated guide -->"
        with tempfile.TemporaryDirectory() as tmp:
            (Path(tmp) / "anim.gif").write_bytes(b"GIF89a" + (560).to_bytes(2, "little") + (391).to_bytes(2, "little") + b"\xf7\0\0")
            shots = build.Shots(Path(tmp))
            out = build.render_page_text(page, Path("docs/x.html"), {}, shots)
            self.assertIn('<img src="../docs/img/anim.gif" alt="An animated guide" width="560" height="391"', out)
            shots.copy_used(Path(tmp) / "out")
            self.assertTrue((Path(tmp) / "out/docs/img/anim.gif").is_file())
            (Path(tmp) / "spare.gif").write_bytes(b"GIF89a")
            with self.assertRaisesRegex(build.BuildError, "spare.gif"):
                build.Shots(Path(tmp)).copy_used(Path(tmp) / "out2")
            (Path(tmp) / "bad.gif").write_bytes(b"\x89PNG\r\n\x1a\n")
            with self.assertRaisesRegex(build.BuildError, "not a GIF"):
                build.render_page_text("<!-- @shot bad | Not really a GIF -->", Path("docs/x.html"), {}, build.Shots(Path(tmp)))

    def test_demo_loads_content_scripts_in_extension_order(self):
        from extension_files import content_files
        self.assertEqual(build.demo_scripts(), [f for f in content_files() if f != "ui/main.js"])

    def test_editor_page_loads_content_scripts_in_extension_order(self):
        """editor.html is packaged as is (no build step), so its static script list must follow CONTENT_FILES."""
        from extension_files import content_files
        text = (ROOT / "editor.html").read_text(encoding="utf-8")
        scripts = re.findall(r'<script src="([^"]+)"', text)
        self.assertEqual(scripts, [f for f in content_files() if f != "ui/main.js"] + ["ui/editor.js"])
        self.assertNotRegex(text, r"<script(?![^>]*\bsrc=)", "no inline scripts in an extension page")
        self.assertNotRegex(text, r"\son[a-z]+=", "no inline event handlers in an extension page")
        self.assertEqual(build.EDITOR_FILES, ["ui/editor.js", "ui/editor.css"])
        self.assertIn('href="ui/editor.css"', text)

    def test_annotate_docs_show_the_image_editor(self):
        text = (ROOT / "site/pages/docs/annotate.html").read_text(encoding="utf-8")
        self.assertRegex(text, r"<!-- @shot ui-image-editor \| ")
        self.assertIn('id="image"', text)
        self.assertIn("ui-image-editor.png", (ROOT / "site/tools/shots.py").read_text(encoding="utf-8"))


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
                for f in build.demo_scripts() + build.EDITOR_FILES + ["background.js", "ui/main.js", "editor.html"]:
                    self.assertIn(f, z.namelist())
        status, sums, _ = fetch(self.base + "download/SHA256SUMS")
        self.assertEqual(status, 200)
        self.assertEqual(len(sums.decode().strip().splitlines()), 2)

    def serve_at_root(self) -> str:
        """Recipes keep the demo's path (/demo/…), so serve the site at the root, as site/tools/shots.py does."""
        if self.site_dir is None:
            self.skipTest("PS_SITE_URL: the deployed site is not re-rendered")
        srv = _Server(("127.0.0.1", 0), functools.partial(_QuietHandler, directory=str(self.site_dir)))
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        self.addCleanup(srv.server_close)
        self.addCleanup(srv.shutdown)
        return f"http://127.0.0.1:{srv.server_address[1]}"

    def test_docs_frames_do_not_cut_neighbours(self):
        """No docs image shows a sliver of a neighbouring element: every recipe frame (in every colour scheme and
        language it is rendered in), and the clip of the personal-data screenshot, stays clear of elements that are
        not part of the framed element."""
        base = self.serve_at_root()
        recipes = sorted((ROOT / "site/shots").glob("*.recipe.json")) + sorted((ROOT / "site/shots-styled").glob("*.recipe.json"))
        self.assertGreaterEqual(len(recipes), 10)
        checked_variants = 0
        for path in recipes:
            recipe = json.loads(path.read_text(encoding="utf-8"))
            cfg = V.config(recipe)
            for variant in V.expand(recipe):
                with self.subTest(recipe=path.name, variant=variant.label):
                    self.assertEqual(recipe["frame"].get("padMode"), "clear")
                    url = urlsplit(V.lang_url(recipe["url"], cfg["lang"], variant.lang, variant.default_lang))
                    ctx = self.browser.new_context(viewport={"width": 1280, "height": 800}, device_scale_factor=1,
                                                   color_scheme=variant.scheme, **({"locale": variant.lang} if variant.lang else {}))
                    page = ctx.new_page()
                    page.goto(base + url.path + (f"?{url.query}" if url.query else "") + "#" + url.fragment, wait_until="networkidle")
                    page.evaluate("document.fonts.ready")
                    bad = page.evaluate(NEIGHBOURS, [recipe, variant.lang])
                    self.assertEqual(bad, [], f"{path.name} {variant.label}: the frame cuts into neighbouring elements")
                    checked_variants += bool(variant.suffix)
                    ctx.close()
        self.assertGreaterEqual(checked_variants, 3, "the variants recipe is checked in dark and in Finnish too")
        # The personal-data image is a screenshot of the stage, clipped around the cloned profile card.
        page = self.context.new_page()
        page.goto(base + "/demo/index.html#/members", wait_until="networkidle")
        page.evaluate("document.fonts.ready")
        page.click("#try-palikkashot")
        page.wait_for_selector("#palikkashot-host .ps-dock")
        clip = page.evaluate(shots.CLONE_CLIP, ["#profile", 12])
        bad = page.evaluate(CLONE_NEIGHBOURS, ["#profile", clip])
        self.assertEqual(bad, [], "ui-pii clip cuts into neighbouring elements")
        self.assertGreater(clip["width"], 300)
        page.close()

    def test_committed_docs_recipes_still_match_the_demo(self):
        """The docs recipes render with --strict: every anchor still resolves on the current demo, in every
        variant (colour scheme and language) a recipe lists."""
        root = self.serve_at_root()
        with tempfile.TemporaryDirectory() as out:
            proc = subprocess.run(
                [sys.executable, str(ROOT / "runner/palikkashot_run.py"), str(ROOT / "site/shots"), "--strict",
                 "--base-url", root, "--out-dir", out,
                 "--freeze-time", "2026-01-01T12:00:00Z"],
                capture_output=True, text=True, timeout=300)
            self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)
            paths = sorted((ROOT / "site/shots").glob("*.recipe.json"))
            self.assertGreaterEqual(len(paths), 5)
            expected = sorted(V.output_name(p, v, "png") for p in paths
                              for v in V.expand(json.loads(p.read_text(encoding="utf-8"))))
            self.assertIn("variants-signup.fi.dark.png", expected)
            self.assertEqual(sorted(p.name for p in Path(out).glob("*.png")), expected)
            # The team style example: recipes without colours, rendered with --style.
            proc = subprocess.run(
                [sys.executable, str(ROOT / "runner/palikkashot_run.py"), str(ROOT / "site/shots-styled"), "--strict",
                 "--style", str(ROOT / "site/shots-styled/team-style.json"), "--base-url", root, "--out-dir", out,
                 "--freeze-time", "2026-01-01T12:00:00Z"],
                capture_output=True, text=True, timeout=300)
            self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)
            self.assertNotIn("warning", proc.stderr)
            self.assertTrue((Path(out) / "styles-team.png").exists())

    def test_docs_screenshots(self):
        for doc in DOCS:
            page = self.open(f"docs/{doc}.html")
            figures = page.locator("figure.shot").count()
            # Docs images are loading="lazy" (they don't block `load`); force and await each one, which
            # matters over a real network (PS_SITE_URL).
            images = page.evaluate("""async () => Promise.all([...document.querySelectorAll('figure.shot img')].map(async (i) => {
                i.loading = 'eager';
                try { await i.decode(); } catch (_) { /* reported via ok below */ }
                return { src: i.src, alt: i.alt, ok: i.complete && i.naturalWidth > 0 };
              }))""")
            placeholders = page.locator(".shot-placeholder").count()
            if FULL:
                self.assertEqual(placeholders, 0, f"{doc}: placeholders left in a full build")
                self.assertEqual(len(images), figures, doc)
                for img in images:
                    self.assertTrue(img["ok"], img["src"])
                    self.assertGreaterEqual(len(img["alt"]), 15, f"{img['src']}: alt text too short")
            else:
                self.assertEqual(placeholders + len(images), figures + page.locator("div.shot-placeholder[role=note]").count(), doc)
                if placeholders:
                    self.assertIn("Screenshot generated in CI", page.text_content("main"))
            page.close()
        if FULL:
            page = self.open("docs/recipes.html")
            shots_on_page = page.evaluate("[...document.querySelectorAll('#variants ~ .pair img')].map((i) => i.dataset.shot)")
            self.assertEqual(sorted(shots_on_page), sorted(["variants-signup", "variants-signup.dark",
                                                                "variants-signup.fi", "variants-signup.fi.dark"]))
            page.close()
            status, gif, _ = fetch(self.base + "docs/img/guide-animation.gif")
            self.assertEqual(status, 200)
            self.assertEqual(gif[:6], b"GIF89a")
            self.assertLess(len(gif), 400 * 1024, "guide-animation.gif must stay under 400 KB")
            for doc, snippet in [("recipes", "drift-summary.md"), ("guides", "guide-example.md")]:
                page = self.open(f"docs/{doc}.html")
                self.assertGreater(len(page.text_content(f'pre[data-snippet="{snippet}"]') or ""), 40, snippet)
                page.close()
        self.assertEqual(self.errors, [])
        self.assertEqual(self.outside, [])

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
        page.click("[data-route=activity]")
        page.wait_for_selector("[data-view=activity]", state="visible")
        self.assertRegex(page.text_content("[data-testid=stat-members] .stat-value"), r"^\d{3}$")
        self.assertEqual(page.locator("[data-testid=activity-log] .log-row").count(), 6)
        self.assertEqual(self.errors, [])
        self.assertEqual(self.outside, [])

    def test_demo_in_finnish_keeps_test_ids_and_ids(self):
        ids = """() => ({ test: [...document.querySelectorAll('[data-testid]')].map((e) => e.dataset.testid).sort(),
                          ids: [...document.querySelectorAll('[id]')].map((e) => e.id).sort() })"""
        en = self.open("demo/index.html#/signup")
        fi = self.open("demo/index.html?lang=fi#/signup")
        self.assertEqual(fi.evaluate(ids), en.evaluate(ids))
        self.assertEqual(fi.get_attribute("html", "lang"), "fi")
        self.assertEqual(fi.text_content("[data-route=events]"), "Tapahtumat")
        self.assertEqual(fi.text_content("label[for=su-name]"), "Koko nimi")
        self.assertEqual(fi.text_content("#su-submit"), "Ilmoittaudu")
        self.assertEqual(en.text_content("#su-submit"), "Sign up")
        # Untranslated English texts left in the Finnish page (other than names and kbd keys).
        left = fi.evaluate("""() => [...document.querySelectorAll('[data-i18n]')].filter((e) => !e.textContent.trim()).length""")
        self.assertEqual(left, 0)
        fi.click("#su-submit")
        self.assertIn("sähköpostiosoite", fi.text_content("#su-message"))
        self.assertEqual(self.errors, [])

    def test_neutral_data_shot_does_not_follow_the_data(self):
        """The Simplify docs' claim: the activity page's values change with ?seed (like live data), and the same
        recipe with Neutral data renders the identical image at another seed."""
        recipes = {n: json.loads((ROOT / f"site/shots/{n}.recipe.json").read_text(encoding="utf-8"))
                   for n in ("simplify-activity", "simplify-neutral")}
        self.assertEqual(recipes["simplify-neutral"]["filters"], ["neutral"])
        out = {}
        for seed in (1, 2):
            page = self.open(f"demo/index.html?seed={seed}#/activity")
            page.wait_for_selector("[data-view=activity]", state="visible")
            for name, recipe in recipes.items():
                res = page.evaluate("async (r) => { const o = await Palikkashot.recipe.run(r, {}); return { url: o.dataUrl, w: o.warnings }; }", recipe)
                self.assertEqual(res["w"], [], name)
                out[(name, seed)] = decode_png(res["url"])
            page.close()
        self.assertGreater(diff_ratio(out[("simplify-activity", 1)], out[("simplify-activity", 2)]), 0.002,
                           "the seed changes the activity values")
        self.assertEqual(diff_ratio(out[("simplify-neutral", 1)], out[("simplify-neutral", 2)]), 0.0,
                         "Neutral data renders the same image whatever the data")
        self.assertEqual(self.errors, [])

    def test_demo_follows_dark_mode(self):
        lum = """() => { const m = getComputedStyle(document.body).backgroundColor.match(/\\d+/g).map(Number);
                         return (m[0] + m[1] + m[2]) / (3 * 255); }"""
        page = self.open("demo/index.html#/signup")
        self.assertGreater(page.evaluate(lum), 0.8)
        page.emulate_media(color_scheme="dark")
        self.assertLess(page.evaluate(lum), 0.2)
        # The primary button keeps dark text on yellow; other text turns light.
        self.assertEqual(page.evaluate("getComputedStyle(document.getElementById('su-submit')).color"), "rgb(5, 19, 29)")
        self.assertEqual(page.evaluate("getComputedStyle(document.querySelector('label[for=su-name]')).color"), "rgb(249, 250, 251)")
        self.assertEqual(self.errors, [])

    def test_web_image_editor_works_offline(self):
        origin = "{0.scheme}://{0.netloc}".format(urlsplit(self.base))
        self.context.grant_permissions(["clipboard-read", "clipboard-write"], origin=origin)
        page = self.open("demo/image.html")
        self.assertIn("Your image never leaves the browser", page.text_content("main"))
        self.assertFalse(page.evaluate("Palikkashot.platform.isExtension"))
        page.set_input_files("[data-ps-file]", files=[{"name": "shot.png", "mimeType": "image/png", "buffer": fixture_png()}])
        page.wait_for_selector("#palikkashot-host .ps-dock")
        with page.expect_download() as dl:
            page.keyboard.press("Control+s")
        self.assertTrue(dl.value.suggested_filename.startswith("shot-"), dl.value.suggested_filename)
        with open(dl.value.path(), "rb") as fh:
            self.assertEqual(decode_png(fh.read())[:2], (400, 300))
        page.keyboard.press("Escape")
        page.wait_for_selector("#palikkashot-host", state="detached")
        self.assertTrue(page.is_visible("[data-ps-drop]"))
        # The demo and the landing page link to it.
        for path in ("demo/index.html", "index.html"):
            status, body, _ = fetch(self.base + path)
            self.assertIn('image.html"', body.decode("utf-8"), path)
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
