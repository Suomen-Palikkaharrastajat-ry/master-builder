"""Image engine (engine/image.js): any image as a scene, rendered pixel-exact, with redactions, insets and recipes."""
import argparse
import contextlib
import io
import base64
import hashlib
import json
import struct
import tempfile
import unittest
from pathlib import Path

from helpers import CHECKER, QUADRANTS, ROOT, BrowserCase, decode_png, diff_ratio, fixture_pixel, fixture_png

import palikkashot_run  # noqa: E402  (helpers put runner/ on the path)

IMAGE_RECIPE_ERROR = "image recipe: there is no URL to replay; load it in the image editor"

# Bytes (base64) → Blob in the page, then a scene; the scene stays in window.__scene for later calls.
OPEN = """async ([b64, type, opts]) => {
  const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  try {
    const s = await Palikkashot.image.fromBlob(new Blob([bytes], { type }), opts);
    window.__scene = s;
    const img = s.el.querySelector('img');
    return { width: s.width, height: s.height, title: s.title, url: s.url, kind: s.kind, viewport: s.viewport,
             fontCss: s.fontCss, aligned: s._aligned, background: s.background, rootId: s.el.dataset.psId,
             imgId: img && img.dataset.psId, imgW: img && img.getAttribute('width'), origs: s.origMap.size,
             isImage: Palikkashot.image.isImageScene(s),
             image: { density: s.image.density, naturalWidth: s.image.naturalWidth, naturalHeight: s.image.naturalHeight,
                      sha256: s.image.sha256, type: s.image.type, name: s.image.name, decoded: s.image.el.naturalWidth } };
  } catch (err) { return { error: String(err && err.message || err) }; }
}"""
RENDER = """async (opts) => {
  const out = await Palikkashot.render.render(window.__scene, opts);
  return out.canvas.toDataURL('image/png');
}"""


def b64(data: bytes) -> str:
    return base64.b64encode(data).decode("ascii")


def pixel(img, x, y):
    w, _h, px = img
    i = (y * w + x) * 4
    return tuple(px[i:i + 3])


class ImageEngineCase(BrowserCase):
    def setUp(self):
        super().setUp()
        self.load("app.html")
        self.fingerprint = self.page_fingerprint()

    def tearDown(self):
        self.assertEqual(self.fingerprint, self.page_fingerprint(), "the live page must be unchanged")
        super().tearDown()

    def open(self, data: bytes, type_: str = "image/png", **opts):
        return self.js(OPEN, [b64(data), type_, opts])

    def render(self, **opts):
        return decode_png(self.js(RENDER, opts))


class ImageSceneTest(ImageEngineCase):
    def test_from_blob_builds_an_image_scene(self):
        png = fixture_png()
        s = self.open(png, name="Release notes.png")
        self.assertNotIn("error", s)
        self.assertEqual((s["width"], s["height"]), (400, 300))
        self.assertEqual(s["viewport"], {"x": 0, "y": 0, "w": 400, "h": 300})
        self.assertEqual(s["title"], "Release notes")
        self.assertIsNone(s["url"])
        self.assertEqual(s["kind"], "image")
        self.assertTrue(s["isImage"])
        self.assertEqual(s["fontCss"], "")
        self.assertTrue(s["aligned"])
        self.assertEqual(s["origs"], 0)
        self.assertEqual((s["rootId"], s["imgId"], s["imgW"]), ("img-root", "img", "400"))
        img = s["image"]
        self.assertEqual((img["density"], img["naturalWidth"], img["naturalHeight"], img["decoded"]), (1, 400, 300, 400))
        self.assertEqual(img["sha256"], hashlib.sha256(png).hexdigest())
        self.assertEqual((img["type"], img["name"]), ("image/png", "Release notes.png"))
        self.assertEqual(self.errors, [])

    def test_density_from_phys_or_forced(self):
        s = self.open(fixture_png(phys=(5669, 1)))  # 144 dpi: a 2× screenshot
        self.assertEqual((s["width"], s["height"], s["image"]["density"]), (200, 150, 2))
        self.assertEqual(s["title"], "pasted-image")
        s = self.open(fixture_png(phys=(5669, 1)), density=1)
        self.assertEqual((s["width"], s["height"]), (400, 300))
        s = self.open(fixture_png(), density=3)
        self.assertEqual((s["width"], s["height"], s["image"]["density"]), (133, 100, 3))
        s = self.open(fixture_png(), density="auto")
        self.assertEqual(s["image"]["density"], 1)
        self.assertFalse(self.js("() => Palikkashot.image.isImageScene(Palikkashot.snapshot.snapshot())"))

    def test_png_density(self):
        def density(data):
            return self.js("(b) => Palikkashot.image.pngDensity(Uint8Array.from(atob(b), (c) => c.charCodeAt(0)))", b64(data))
        self.assertIsNone(density(fixture_png()))
        self.assertEqual(density(fixture_png(phys=(2835, 1))), 1)    # 72 dpi
        self.assertEqual(density(fixture_png(phys=(5669, 1))), 2)    # 144 dpi
        self.assertEqual(density(fixture_png(phys=(5500, 1))), 2)
        self.assertEqual(density(fixture_png(phys=(8000, 1))), 3)
        self.assertEqual(density(fixture_png(phys=(11811, 1))), 3)   # 300 dpi
        self.assertEqual(density(fixture_png(phys=(9000, 0))), 1)    # unit unknown: aspect ratio only
        self.assertIsNone(density(b"GIF89a" + b"\0" * 40))


class ImageRenderTest(ImageEngineCase):
    def test_pixels_are_exact_at_the_image_density(self):
        expected = (400, 300, b"".join(bytes(fixture_pixel(x, y)) + b"\xff" for y in range(300) for x in range(400)))
        self.open(fixture_png())
        self.assertEqual(diff_ratio(self.render(scale=1), expected, tol=0), 0.0)
        self.open(fixture_png(phys=(5669, 1)))
        out = self.render(scale=2)
        self.assertEqual(out[:2], (400, 300))
        self.assertEqual(diff_ratio(out, expected, tol=0), 0.0)
        half = self.render(scale=1)
        self.assertEqual(half[:2], (200, 150))
        self.assertEqual(pixel(half, 20, 20), QUADRANTS["tl"])
        self.assertEqual(pixel(half, 180, 130), QUADRANTS["br"])
        # A region: the bottom-right quadrant only.
        part = self.render(scale=2, region={"x": 100, "y": 75, "w": 100, "h": 75})
        self.assertEqual(part[:2], (200, 150))
        self.assertEqual(pixel(part, 199, 149), QUADRANTS["br"])
        self.assertEqual(self.errors, [])

    def test_an_odd_pixel_size_fills_the_whole_output(self):
        # 401×301 at 2×: the scene rounds to 201×151, and the export must not end in a blank column or row.
        from helpers import encode_png
        self.open(encode_png(401, 301, lambda x, y: QUADRANTS["br"], (5669, 1)))
        out = self.render(scale=2)
        self.assertEqual(out[:2], (402, 302))
        for x, y in ((401, 150), (200, 301), (401, 301), (0, 0)):
            self.assertEqual(pixel(out, x, y), QUADRANTS["br"], (x, y))
        self.assertEqual(self.errors, [])

    def test_redactions_are_burned_in(self):
        self.open(fixture_png())
        cx, cy, cw, ch = CHECKER
        anns = [
            {"id": "a", "type": "redact", "style": "solid", "x": 20, "y": 20, "w": 60, "h": 40},
            {"id": "b", "type": "redact", "style": "pixelate", "x": cx, "y": cy, "w": cw // 2, "h": ch},
            {"id": "c", "type": "redact", "style": "blur", "x": cx + cw // 2, "y": cy, "w": cw // 2, "h": ch},
        ]
        out = self.render(scale=1, annotations=anns)
        self.assertEqual(pixel(out, 50, 40), (5, 19, 29))
        for x0, x1 in ((cx + 2, cx + cw // 2 - 2), (cx + cw // 2 + 2, cx + cw - 2)):
            jumps = 0
            for y in range(cy + 2, cy + ch - 2):
                for x in range(x0, x1):
                    a, b = pixel(out, x, y), pixel(out, x + 1, y)
                    jumps += max(abs(a[i] - b[i]) for i in range(3)) > 160
            self.assertEqual(jumps, 0, f"the checkerboard survived a redaction at x={x0}")
        self.assertEqual(pixel(out, 300, 250), QUADRANTS["br"])
        self.assertEqual(self.errors, [])

    def test_inset_magnifies_and_keeps_redactions(self):
        self.open(fixture_png())
        inset = {"id": "i", "type": "inset", "sx": 40, "sy": 30, "sw": 40, "sh": 30, "x": 250, "y": 180, "zoom": 2,
                 "shape": "rounded", "connector": "none", "color": "#F2705E", "width": 3}
        out = self.render(scale=1, annotations=[inset])
        self.assertEqual(pixel(out, 290, 210), QUADRANTS["tl"], "the bubble shows the source (red), not the page under it")
        out = self.render(scale=1, annotations=[inset, {"id": "r", "type": "redact", "style": "solid", "x": 30, "y": 20, "w": 70, "h": 50}])
        self.assertEqual(pixel(out, 290, 210), (5, 19, 29), "the magnifier never shows what a redaction hides")
        self.assertEqual(self.errors, [])

    def test_svg_export_embeds_the_burned_png_only(self):
        png = fixture_png()
        self.open(png)
        svg = self.js("""() => Palikkashot.render.renderSvg(window.__scene, { scale: 1, annotations: [
            { id: 'r', type: 'redact', style: 'solid', x: 10, y: 10, w: 50, h: 50 },
            { id: 'b', type: 'rect', x: 100, y: 100, w: 80, h: 40, color: '#F2705E', width: 3 }] })""")
        self.assertIn('<image x="0" y="0" width="400" height="300" href="data:image/png;base64,', svg)
        self.assertIn("<rect", svg)
        self.assertNotIn(b64(png)[60:200], svg, "the source image must not be in the SVG")
        self.assertNotIn("foreignObject", svg)
        image = svg.split('href="', 1)[1].split('"', 1)[0]
        self.assertEqual(pixel(decode_png(image), 30, 30), (5, 19, 29))
        self.assertEqual(self.errors, [])


def animated_gif(w: int, h: int, colors: list[tuple[int, int, int]], delay_cs: int = 2) -> bytes:
    """A looping GIF with one solid frame per colour (palette index i), `delay_cs` hundredths of a second each."""
    palette = (list(colors) + [(0, 0, 0)] * 4)[:4]
    out = b"GIF89a" + struct.pack("<HHBBB", w, h, 0xF1, 0, 0) + b"".join(bytes(c) for c in palette)
    out += b"\x21\xff\x0bNETSCAPE2.0\x03\x01\x00\x00\x00"  # loop forever
    for i in range(len(colors)):
        out += b"\x21\xf9\x04\x00" + struct.pack("<H", delay_cs) + b"\x00\x00"
        out += b"\x2c" + struct.pack("<HHHHB", 0, 0, w, h, 0)
        # LZW, minimum code size 2: a clear code (4) before every pixel keeps codes 3 bits wide; then end (5).
        codes = [c for _ in range(w * h) for c in (4, i)] + [5]
        bits = acc = 0
        data = bytearray()
        for c in codes:
            acc |= c << bits
            bits += 3
            while bits >= 8:
                data.append(acc & 0xFF)
                acc >>= 8
                bits -= 8
        if bits:
            data.append(acc & 0xFF)
        out += b"\x02" + b"".join(bytes([len(data[j:j + 255])]) + bytes(data[j:j + 255]) for j in range(0, len(data), 255)) + b"\x00"
    return out + b"\x3b"


class ImageGifTest(ImageEngineCase):
    def test_an_animated_gif_renders_its_first_frame(self):
        s = self.open(animated_gif(8, 6, [(255, 0, 0), (0, 0, 255)]), "image/gif", name="anim.gif")
        self.assertNotIn("error", s)
        self.assertEqual((s["width"], s["height"]), (8, 6))
        # Long enough for the animation to move on: the export and the stage still show the first frame.
        self.js("() => new Promise((r) => setTimeout(r, 400))")
        for _ in range(3):
            self.assertEqual(pixel(self.render(scale=1), 3, 3), (255, 0, 0))
            self.js("() => new Promise((r) => setTimeout(r, 130))")
        self.assertNotIn("image/gif", self.js("() => window.__scene.el.querySelector('img').src.slice(0, 40)"))


class ImageRejectTest(ImageEngineCase):
    def test_rejections(self):
        svg = self.open(b'<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>', "image/svg+xml")
        self.assertIn("SVG", svg["error"])
        svg = self.open(b'<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg"/>', "")
        self.assertIn("SVG", svg["error"])
        self.assertIn("Not an image", self.open(b"hello, world", "text/plain")["error"])
        self.assertIn("Not an image", self.open(b"%PDF-1.4 ....", "application/pdf")["error"])
        # Too large: the header says so, nothing is decoded.
        head = b"\x89PNG\r\n\x1a\n" + struct.pack(">I", 13) + b"IHDR" + struct.pack(">IIBBBBB", 20000, 10, 8, 2, 0, 0, 0) + b"\0" * 4
        self.assertIn("too large", self.open(head)["error"])
        head = b"\x89PNG\r\n\x1a\n" + struct.pack(">I", 13) + b"IHDR" + struct.pack(">IIBBBBB", 9000, 9000, 8, 2, 0, 0, 0) + b"\0" * 4
        self.assertIn("too large", self.open(head)["error"])
        gif = b"GIF89a" + struct.pack("<HH", 17000, 2) + b"\0" * 20
        self.assertIn("too large", self.open(gif, "image/gif")["error"])
        broken = b"\x89PNG\r\n\x1a\n" + struct.pack(">I", 13) + b"IHDR" + struct.pack(">IIBBBBB", 40, 30, 7, 2, 0, 0, 0) + b"\0" * 4  # bit depth 7
        self.assertIn("Could not decode", self.open(broken)["error"])
        self.assertEqual([e for e in self.errors if "Could not decode" not in e], [])


class ImageRecipeTest(ImageEngineCase):
    def test_recipe_has_a_source_and_no_url(self):
        png = fixture_png(phys=(5669, 1))
        self.open(png, name="shot.png")
        recipe = self.js("""() => Palikkashot.recipe.fromState(window.__scene, Object.assign(Palikkashot.recipe.emptyState(), {
            frame: { x: 0, y: 0, w: 200, h: 150 }, scale: 2,
            annotations: [{ id: 'b', type: 'rect', x: 10, y: 10, w: 50, h: 30, color: '#F2705E', width: 3 }] }))""")
        self.assertIsNone(recipe["url"])
        self.assertNotIn("viewport", recipe)
        self.assertNotIn("scroll", recipe)
        self.assertEqual(recipe["source"], {"kind": "image", "name": "shot.png", "width": 200, "height": 150, "density": 2,
                                            "sha256": hashlib.sha256(png).hexdigest()})
        self.assertNotIn("base64", json.dumps(recipe), "pixels are never part of a recipe")
        self.assertEqual(len(recipe["annotations"]), 1)
        # Back into a state, for restoring in the image editor.
        state = self.js("(r) => Palikkashot.recipe.toState(window.__scene, r)", recipe)
        self.assertEqual(state["warnings"], [])
        self.assertEqual(state["state"]["frame"], {"x": 0, "y": 0, "w": 200, "h": 150})
        # run() cannot replay it: no URL.
        err = self.js("(r) => Palikkashot.recipe.run(r).then(() => 'ok', (e) => e.message)", recipe)
        self.assertEqual(err, IMAGE_RECIPE_ERROR)
        err = self.js("(r) => Palikkashot.recipe.run({ ...r, source: undefined }).then(() => 'ok', (e) => e.message)", recipe)
        self.assertEqual(err, IMAGE_RECIPE_ERROR)

    def test_runner_reports_image_recipes_as_failed(self):
        with tempfile.TemporaryDirectory() as tmp:
            good = {"palikkashot": 1, "url": "http://localhost:1/x.html", "viewport": {"w": 800, "h": 600}, "annotations": []}
            image = {"palikkashot": 1, "url": None, "title": "shot",
                     "source": {"kind": "image", "name": "shot.png", "width": 10, "height": 10, "density": 1, "sha256": "0" * 64},
                     "variants": {"schemes": ["light", "dark"]}, "annotations": []}
            nourl = {"palikkashot": 1, "annotations": []}
            paths = []
            for name, r in (("good", good), ("image", image), ("nourl", nourl)):
                p = Path(tmp) / f"{name}.recipe.json"
                p.write_text(json.dumps(r), encoding="utf-8")
                paths.append(p)
            args = argparse.Namespace(out_dir=None, format="png", schemes_list=None, langs_list=None, no_variants=False,
                                      max_variants=8)
            jobs = palikkashot_run.plan_jobs(paths, args)
            self.assertEqual([j.error for j in jobs], [None, IMAGE_RECIPE_ERROR, IMAGE_RECIPE_ERROR])
            self.assertEqual(jobs[1].image.name, "image.png")
            # A failed recipe, not a crash: run_plain reports it without a browser.
            err = io.StringIO()
            with contextlib.redirect_stderr(err):
                self.assertEqual(palikkashot_run.run_plain(None, jobs[1:], argparse.Namespace(strict=False)), 1)
            self.assertIn(f"image.recipe.json: {IMAGE_RECIPE_ERROR}", err.getvalue())


if __name__ == "__main__":
    unittest.main()
