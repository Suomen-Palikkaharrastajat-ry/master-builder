"""engine/animate.js: frame layout, timing, palette, LZW and the GIF writer, checked with a stdlib GIF decoder
(helpers.decode_gif) and Chromium's own ImageDecoder. No text pixels are asserted anywhere."""
import base64
import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from helpers import ROOT, BrowserCase, decode_gif, rgba_at
from palikkashot_run import step_marker

RUNNER = ROOT / "runner" / "palikkashot_run.py"

# Test-only helpers in the page: synthetic frames and bytes → base64.
SETUP = """() => {
  const PS = Palikkashot;
  window.T = {
    b64(bytes) { let s = ''; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000)); return btoa(s); },
    // ImageData w×h from fn(x, y) → [r, g, b]
    image(w, h, fn) {
      const im = new ImageData(w, h);
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const [r, g, b] = fn(x, y), o = (y * w + x) * 4;
        im.data[o] = r; im.data[o + 1] = g; im.data[o + 2] = b; im.data[o + 3] = 255;
      }
      return im;
    },
    solid(w, h, rgb) { return T.image(w, h, () => rgb); },
    // n distinct colours (seeded), as a noise image
    noise(w, h, n, seed = 7) {
      const rand = PS.prng(seed);
      const cols = []; const seen = new Set();
      while (cols.length < n) { const c = [Math.floor(rand() * 256), Math.floor(rand() * 256), Math.floor(rand() * 256)];
        const k = c.join(','); if (!seen.has(k)) { seen.add(k); cols.push(c); } }
      return T.image(w, h, () => cols[Math.floor(rand() * n)]);
    },
    canvasOf(w, h, css) { const c = document.createElement('canvas'); c.width = w; c.height = h;
      const x = c.getContext('2d'); x.fillStyle = css; x.fillRect(0, 0, w, h); return c; },
    raw(im) { return T.b64(new Uint8Array(im.data.buffer)); },
  };
}"""


def b64(s: str) -> bytes:
    return base64.b64decode(s)


class AnimateEngineTest(BrowserCase):
    def setUp(self):
        super().setUp()
        self.load()
        self.js(SETUP)

    def gif(self, expr: str, arg=None) -> dict:
        """Run an async expression returning encode()'s result; decode the bytes."""
        data = b64(self.js(f"async (arg) => T.b64((await ({expr})).bytes)", arg))
        return decode_gif(data)

    # 1
    def test_layout_fits_without_upscaling(self):
        lay = self.js("() => Palikkashot.animate.layout([{ w: 1600, h: 1000 }, { w: 400, h: 300 }], { width: 800 })")
        self.assertEqual((lay["width"], lay["contentH"], lay["captionH"], lay["height"]), (800, 500, 36, 536))
        self.assertEqual(lay["boxes"][0], {"x": 0, "y": 0, "w": 800, "h": 500, "k": 0.5})
        self.assertEqual(lay["boxes"][1], {"x": 200, "y": 100, "w": 400, "h": 300, "k": 1})
        tall = self.js("() => Palikkashot.animate.layout([{ w: 800, h: 4000 }], { width: 800, caption: false })")
        self.assertEqual((tall["contentH"], tall["captionH"], tall["height"]), (600, 0, 600), "capped at 0.75 × width")
        self.assertEqual((tall["boxes"][0]["w"], tall["boxes"][0]["h"], tall["boxes"][0]["x"]), (120, 600, 340))
        small = self.js("() => Palikkashot.animate.layout([{ w: 100, h: 50 }], { width: 640 })")
        self.assertEqual((small["contentH"], small["boxes"][0]["k"]), (50, 1))
        self.assertEqual(self.js("() => Palikkashot.animate.options({ width: 99999 }).width"), 1280)
        err = self.js("() => { try { Palikkashot.animate.layout([], {}); } catch (e) { return [e.name, e.code]; } }")
        self.assertEqual(err, ["AnimateError", "empty"])

    # 2
    def test_timeline_counts_and_delays(self):
        tl = self.js("""() => Palikkashot.animate.timeline([{ spot: { x: 10, y: 20, r: 8 } }, { spot: null }, { spot: { x: 1, y: 1, r: 4 } }],
            { stepMs: 2500 })""")
        self.assertEqual([f["kind"] for f in tl], ["pulse"] * 3 + ["hold", "hold"] + ["pulse"] * 3 + ["hold"])
        self.assertEqual([f["step"] for f in tl], [0, 0, 0, 0, 1, 2, 2, 2, 2])
        self.assertAlmostEqual(sum(f["delayCs"] for f in tl), 750, delta=1)
        self.assertEqual(tl[0]["ring"]["r"], 12, "first ring at 1.5 × r")
        self.assertGreater(tl[2]["ring"]["r"], tl[1]["ring"]["r"])
        self.assertTrue(all("ring" not in f for f in tl if f["kind"] == "hold"))
        odd = self.js("() => Palikkashot.animate.timeline([{ spot: null }, { spot: null }, { spot: null }], { stepMs: 1333 })")
        self.assertAlmostEqual(sum(f["delayCs"] for f in odd), 400, delta=1)
        off = self.js("() => Palikkashot.animate.timeline([{ spot: { x: 1, y: 1, r: 4 } }], { pulse: false })")
        self.assertEqual([f["kind"] for f in off], ["hold"])
        self.assertEqual(self.js("() => Palikkashot.animate.delays([5, 5, 5, 5])"), [2, 2, 2, 2], "at least 2 cs")

    # 3
    def test_gif_structure(self):
        g = self.gif("""Palikkashot.animate.encode([
            { imageData: T.solid(20, 10, [255, 0, 0]), delayMs: 100 },
            { imageData: T.solid(20, 10, [0, 255, 0]), delayMs: 200 },
            { imageData: T.solid(20, 10, [0, 0, 255]), delayMs: 300 }], { loop: 0 })""")
        self.assertEqual((g["w"], g["h"], g["loop"]), (20, 10, 0))
        self.assertEqual([f["delay_cs"] for f in g["frames"]], [10, 20, 30])
        self.assertEqual({f["disposal"] for f in g["frames"]}, {1})
        self.assertEqual(len(g["global_palette"]), 256)
        self.assertEqual([rgba_at(f, 20, 5, 5) for f in g["frames"]], [(255, 0, 0), (0, 255, 0), (0, 0, 255)])
        once = self.gif("Palikkashot.animate.encode([{ imageData: T.solid(4, 4, [1, 2, 3]), delayMs: 100 }], { loop: 1 })")
        self.assertIsNone(once["loop"], "loop: 1 plays once: no NETSCAPE block")
        thrice = self.gif("Palikkashot.animate.encode([{ imageData: T.solid(4, 4, [1, 2, 3]), delayMs: 100 }], { loop: 3 })")
        self.assertEqual(thrice["loop"], 2, "repetitions after the first play")
        raw = b64(self.js("async () => T.b64((await Palikkashot.animate.encode([{ imageData: T.solid(4, 4, [1, 2, 3]), delayMs: 100 }])).bytes)"))
        self.assertEqual(raw[:6], b"GIF89a")
        self.assertEqual(raw[-1], 0x3B)

    def test_unchanged_frames_merge_and_changes_are_sub_rectangles(self):
        g = self.gif("""(() => { const a = T.solid(40, 30, [10, 20, 30]); const b = T.solid(40, 30, [10, 20, 30]);
            for (let y = 5; y < 9; y++) for (let x = 12; x < 20; x++) { const o = (y * 40 + x) * 4; b.data[o] = 200; }
            return Palikkashot.animate.encode([{ imageData: a, delayMs: 100 }, { imageData: a, delayMs: 100 }, { imageData: b, delayMs: 50 }]); })()""")
        self.assertEqual(len(g["frames"]), 2)
        self.assertEqual(g["frames"][0]["delay_cs"], 20, "identical frames merge their delays")
        f = g["frames"][1]
        self.assertEqual((f["x"], f["y"], f["w"], f["h"]), (12, 5, 8, 4))
        self.assertEqual(rgba_at(f, 40, 13, 6), (200, 20, 30))
        self.assertEqual(rgba_at(f, 40, 0, 0), (10, 20, 30))

    def test_merged_delay_never_overflows_16_bits(self):
        g = self.gif("""(() => { const a = T.solid(4, 4, [10, 20, 30]);
            return Palikkashot.animate.encode([0, 1, 2].map(() => ({ imageData: a, delayCs: 30000 }))); })()""")
        self.assertEqual([f["delay_cs"] for f in g["frames"]], [60000, 30000])
        self.assertEqual((g["frames"][1]["w"], g["frames"][1]["h"]), (1, 1))

    # 4
    def test_exact_palette_is_lossless(self):
        data = self.js("""async () => { const im = T.noise(300, 300, 200);
            const res = await Palikkashot.animate.encode([{ imageData: im, delayMs: 100 }]);
            const q = Palikkashot.animate.quantize([im]);
            return { gif: T.b64(res.bytes), raw: T.raw(im), exact: q.exact, count: q.count }; }""")
        self.assertTrue(data["exact"])
        self.assertGreaterEqual(data["count"], 200)
        g = decode_gif(b64(data["gif"]))
        self.assertEqual(g["frames"][0]["rgba_full"], b64(data["raw"]), "≤255 colours: pixel-identical (many LZW clears)")

    # 5
    def test_many_colours_keep_brand_colours_exact(self):
        brand = [(0xFA, 0xC8, 0x0A), (0xC9, 0x1A, 0x09), (0x23, 0x78, 0x41), (0x05, 0x13, 0x1D), (0xF2, 0x70, 0x5E)]
        data = self.js("""async (brand) => { const im = T.image(256, 256, (x, y) => (y % 32 === 0 && x < 64) ? brand[(y / 32) % brand.length] : [x, y, 128]);
            const res = await Palikkashot.animate.encode([{ imageData: im, delayMs: 100 }]);
            return { gif: T.b64(res.bytes), raw: T.raw(im), exact: Palikkashot.animate.quantize([im]).exact }; }""", brand)
        self.assertFalse(data["exact"])
        g = decode_gif(b64(data["gif"]))
        src, out = b64(data["raw"]), g["frames"][0]["rgba_full"]
        worst = 0
        for y in range(256):
            for x in range(256):
                o = (y * 256 + x) * 4
                if y % 32 == 0 and x < 64:
                    self.assertEqual(tuple(out[o:o + 3]), brand[(y // 32) % len(brand)], (x, y))
                else:
                    worst = max(worst, *(abs(out[o + c] - src[o + c]) for c in range(3)))
        self.assertLessEqual(worst, 24)

    # 6
    def test_lzw_edges(self):
        one = self.gif("Palikkashot.animate.encode([{ imageData: T.solid(1, 1, [9, 8, 7]), delayMs: 100 }])")
        self.assertEqual(rgba_at(one["frames"][0], 1, 0, 0), (9, 8, 7))
        big = self.js("""async () => { const res = await Palikkashot.animate.encode([{ imageData: T.solid(1000, 1000, [40, 80, 220]), delayMs: 100 }]);
            return { gif: T.b64(res.bytes), n: res.bytes.length }; }""")
        self.assertLess(big["n"], 20000, "a single colour compresses")
        g = decode_gif(b64(big["gif"]))
        self.assertEqual(g["frames"][0]["rgba_full"], bytes((40, 80, 220, 255)) * 1000000)
        wide = self.js("""async () => { const im = T.noise(4097, 1, 255, 3);
            return { gif: T.b64((await Palikkashot.animate.encode([{ imageData: im, delayMs: 100 }])).bytes), raw: T.raw(im) }; }""")
        self.assertEqual(decode_gif(b64(wide["gif"]))["frames"][0]["rgba_full"], b64(wide["raw"]))

    # 7
    def test_letterbox_caption_band_and_content(self):
        g = self.gif("""Palikkashot.animate.animateSteps([
            { canvas: T.canvasOf(400, 200, 'rgb(40,80,220)'), caption: 'Click **Save**', spot: null },
            { canvas: T.canvasOf(200, 100, 'rgb(230,40,40)'), caption: 'A very long instruction '.repeat(20), spot: null }],
            { width: 800, pulse: false })""")
        self.assertEqual((g["w"], g["h"]), (800, 200 + 36))
        self.assertEqual(len(g["frames"]), 2)
        f0, f1 = g["frames"]
        self.assertEqual(rgba_at(f0, 800, 10, 10), (0xF9, 0xFA, 0xFB), "letterbox")
        for x, y in [(200, 0), (599, 0), (200, 199), (599, 199)]:
            self.assertEqual(rgba_at(f0, 800, x, y), (40, 80, 220), (x, y))
        self.assertEqual(rgba_at(f0, 800, 199, 100), (0xF9, 0xFA, 0xFB))
        for x, y in [(300, 50), (499, 50), (300, 149), (499, 149)]:
            self.assertEqual(rgba_at(f1, 800, x, y), (230, 40, 40), (x, y))
        self.assertEqual(rgba_at(f1, 800, 299, 50), (0xF9, 0xFA, 0xFB))
        self.assertEqual(rgba_at(f1, 800, 400, 49), (0xF9, 0xFA, 0xFB))
        # The ellipsized caption leaves the right padding white, on every row of the band.
        for frame in (f0, f1):
            for y in range(200, 236):
                for x in range(784, 800):
                    self.assertEqual(rgba_at(frame, 800, x, y), (255, 255, 255), (x, y))
        no_cap = self.gif("""Palikkashot.animate.animateSteps([{ canvas: T.canvasOf(400, 200, 'rgb(40,80,220)'), caption: 'x', spot: null }],
            { width: 640, caption: false })""")
        self.assertEqual((no_cap["w"], no_cap["h"]), (640, 200))

    # 8
    def test_pulse_frames_ring_and_hold(self):
        steps = """[{ canvas: T.canvasOf(400, 300, 'rgb(40,80,220)'), caption: '', spot: { x: 200, y: 150, r: 20 } }]"""
        g = self.gif(f"Palikkashot.animate.animateSteps({steps}, {{ width: 400, caption: false, pulseMs: 100, stepMs: 2000 }})")
        frames = g["frames"]
        self.assertEqual(len(frames), 4)
        self.assertEqual([f["delay_cs"] for f in frames], [10, 10, 10, 170])
        self.assertEqual((frames[0]["w"], frames[0]["h"]), (400, 300))
        for f in frames[1:]:
            self.assertLess(f["w"] * f["h"], 400 * 300 / 4, "only the ring area changes")
        self.assertEqual(rgba_at(frames[0], 400, 200 + 30, 150), (0xFA, 0xC8, 0x0A), "ring at 1.5 × r")
        self.assertEqual(rgba_at(frames[0], 400, 200, 150), (40, 80, 220))
        plain = self.gif(f"Palikkashot.animate.animateSteps({steps}, {{ width: 400, caption: false, pulse: false }})")
        self.assertEqual(frames[3]["rgba_full"], plain["frames"][0]["rgba_full"], "the hold frame is the base frame")

    # 9
    def test_chromium_image_decoder_agrees(self):
        r = self.js("""async () => {
            const steps = [{ canvas: T.canvasOf(300, 200, 'rgb(40,80,220)'), caption: 'One', spot: { x: 100, y: 100, r: 12 } },
                           { canvas: T.canvasOf(300, 200, 'rgb(250,200,10)'), caption: 'Two', spot: null }];
            const res = await Palikkashot.animate.animateSteps(steps, { width: 320 });
            const dec = new ImageDecoder({ data: res.bytes, type: 'image/gif' });
            await dec.tracks.ready;
            const track = dec.tracks.selectedTrack;
            const { image } = await dec.decode({ frameIndex: 0 });
            const c = new OffscreenCanvas(image.displayWidth, image.displayHeight);
            const ctx = c.getContext('2d');
            ctx.drawImage(image, 0, 0);
            image.close();
            const px = ctx.getImageData(0, 0, c.width, c.height);
            return { gif: T.b64(res.bytes), frames: track.frameCount, rep: track.repetitionCount, w: c.width, h: c.height, raw: T.raw(px) };
        }""")
        g = decode_gif(b64(r["gif"]))
        self.assertEqual(r["frames"], len(g["frames"]))
        self.assertEqual(r["rep"], float("inf"))
        self.assertEqual((r["w"], r["h"]), (g["w"], g["h"]))
        self.assertEqual(b64(r["raw"]), g["frames"][0]["rgba_full"])

    # 10
    def test_abort_and_progress(self):
        r = self.js("""async () => {
            const steps = Array.from({ length: 4 }, (_, i) => ({ canvas: T.canvasOf(600, 400, `rgb(${i * 50},80,220)`), caption: 'x', spot: { x: 50, y: 50, r: 10 } }));
            const seen = [];
            await Palikkashot.animate.animateSteps(steps, { width: 640 }, { onProgress: (v) => seen.push(v) });
            const ac = new AbortController();
            let err = null;
            try { await Palikkashot.animate.animateSteps(steps, { width: 640 }, { signal: ac.signal, onProgress: (v) => { if (v > 0.3) ac.abort(); } }); }
            catch (e) { err = [e.name, e instanceof DOMException]; }
            return { seen, err };
        }""")
        seen = r["seen"]
        self.assertGreater(len(seen), 4)
        self.assertEqual(seen, sorted(seen), "progress is monotonic")
        self.assertEqual(seen[-1], 1)
        self.assertEqual(r["err"], ["AbortError", True])

    # 11
    def test_limits(self):
        r = self.js("""async () => {
            const out = {};
            try { await Palikkashot.animate.animateSteps([{ canvas: T.canvasOf(100, 100, '#000'), caption: '', spot: null }], { width: 640, maxPixels: 1000 }); }
            catch (e) { out.pixels = [e.name, e.code]; }
            try { await Palikkashot.animate.encode([{ imageData: T.noise(200, 200, 200), delayMs: 100 }], { maxBytes: 500 }); }
            catch (e) { out.bytes = [e.name, e.code]; }
            try { Palikkashot.animate.checkBudget(40, { width: 1280 }); } catch (e) { out.budget = e.code; }
            Palikkashot.animate.checkBudget(40, { width: 800 });
            return out;
        }""")
        self.assertEqual(r["pixels"], ["AnimateError", "too-large"])
        self.assertEqual(r["bytes"], ["AnimateError", "too-large"])
        self.assertEqual(r["budget"], "too-large")


class AnimateCliTest(BrowserCase):
    """runner/palikkashot_run.py --animate in a subprocess against the class's static server."""

    def setUp(self):
        super().setUp()
        self._tmp = tempfile.TemporaryDirectory()
        self.tmp = Path(self._tmp.name)

    def tearDown(self):
        self._tmp.cleanup()
        super().tearDown()

    def recipe(self, name, annotations, **extra) -> Path:
        data = {"palikkashot": 1, "url": f"{self.base}/tests/fixtures/app.html", "viewport": {"w": 1000, "h": 700},
                "frameStyle": {"padding": 24}, "legend": True, "annotations": annotations, **extra}
        path = self.tmp / f"{name}.recipe.json"
        path.write_text(json.dumps(data), encoding="utf-8")
        return path

    def cli(self, *args):
        env = {k: v for k, v in os.environ.items() if k != "GITHUB_STEP_SUMMARY"}
        return subprocess.run([sys.executable, str(RUNNER), *map(str, args)], capture_output=True, text=True, timeout=300, env=env)

    @staticmethod
    def callout(id_, cx, cy, number, label):
        return {"id": id_, "type": "callout", "cx": cx, "cy": cy, "r": 20, "color": "#F2705E", "number": number, "label": label}

    def test_two_recipes_make_one_gif(self):
        first = self.recipe("b-first", [self.callout("a", 100, 100, 1, "Open **Menu**"), self.callout("b", 500, 300, 2, "Click **Save**")],
                            guide={"step": 1, "of": 2, "markerId": "b"})
        second = self.recipe("a-second", [self.callout("c", 800, 200, 1, "Done")])
        out = self.tmp / "out" / "guide.gif"
        proc = self.cli(first, second, "--animate", out, "--anim-width", "500", "--strict")
        self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)
        g = decode_gif(out.read_bytes())
        # Plain renders (no border, no legend): 1000×700 at half size; the caption band is 24 px.
        self.assertEqual((g["w"], g["h"]), (500, 350 + 24))
        self.assertEqual(g["loop"], 0)
        self.assertAlmostEqual(sum(f["delay_cs"] for f in g["frames"]), 500, delta=1)
        self.assertEqual(len(g["frames"]), 8, "two steps × (3 pulse frames + hold)")
        # The ring goes around the guide.markerId callout (b at 500, 300 → 250, 150; r 20 → 10; ring at 1.5 r).
        self.assertEqual(rgba_at(g["frames"][0], 500, 250 + 15, 150), (0xFA, 0xC8, 0x0A))
        self.assertNotEqual(rgba_at(g["frames"][0], 500, 50 + 15, 50), (0xFA, 0xC8, 0x0A), "not around callout a")
        # Step 2 (second recipe given) rings c at 800, 200 → 400, 100.
        self.assertEqual(rgba_at(g["frames"][4], 500, 400 + 15, 100), (0xFA, 0xC8, 0x0A))
        self.assertIn("2 steps", proc.stdout)

    def test_animate_refuses_other_modes(self):
        r = self.recipe("x", [])
        for extra in (["--compare"], ["--update"], ["--format", "svg"], ["--schemes", "light,dark"], ["--langs", "en,fi"]):
            proc = self.cli(r, "--animate", self.tmp / "x.gif", *extra)
            self.assertEqual(proc.returncode, 2, (extra, proc.stderr))
            self.assertIn("--animate cannot be combined", proc.stderr)
        self.assertFalse((self.tmp / "x.gif").exists())
        for bad in ("-1", "65536"):
            proc = self.cli(r, "--animate", self.tmp / "x.gif", "--loop", bad)
            self.assertEqual(proc.returncode, 2, (bad, proc.stderr))
        self.assertFalse((self.tmp / "x.gif").exists())

    def test_failed_recipe_writes_nothing(self):
        good = self.recipe("good", [])
        bad = self.tmp / "bad.recipe.json"
        bad.write_text("{ not json", encoding="utf-8")
        out = self.tmp / "g.gif"
        proc = self.cli(good, bad, "--animate", out)
        self.assertEqual(proc.returncode, 1, proc.stderr)
        self.assertFalse(out.exists())

    def test_step_marker_choice(self):
        spots = [{"id": "x", "number": 3}, {"id": "y", "number": "2"}, {"id": "z", "number": "1a"}]
        self.assertEqual(step_marker({"guide": {"markerId": "x"}}, spots)["id"], "x")
        self.assertEqual(step_marker({"guide": {"markerId": "gone"}}, spots)["id"], "y")
        self.assertEqual(step_marker({}, spots)["id"], "y")
        self.assertIsNone(step_marker({}, [{"id": "z", "number": "1a"}]))
        self.assertIsNone(step_marker({}, []))


if __name__ == "__main__":
    unittest.main()
