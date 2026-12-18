"""Shared test harness: static servers, headless Chromium, engine injection.

Run everything with `make test` (playwright-python -m unittest discover -s tests).
"""
from __future__ import annotations

import functools
import http.server
import os
import socketserver
import sys
import threading
import unittest
from pathlib import Path

from playwright.sync_api import Browser, Page, sync_playwright

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "runner"))
from palikkashot_run import content_files  # noqa: E402  (background.js CONTENT_FILES is the single source)

CONTENT_FILES = content_files()
ENGINE_FILES = [f.removeprefix("engine/") for f in CONTENT_FILES if f.startswith("engine/")]
# Everything but the content-script entry, which wires extension messages and is not needed in plain pages.
UI_FILES = [f for f in CONTENT_FILES if not f.startswith("engine/") and f != "ui/main.js"]
LAUNCH_ARGS = ["--no-sandbox", "--disable-dev-shm-usage", "--font-render-hinting=none"]


class _Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *args):  # noqa: D401 - silence request log
        pass

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        if self.server.cors:  # type: ignore[attr-defined]
            self.send_header("Access-Control-Allow-Origin", "*")
        super().end_headers()


class _Server(socketserver.ThreadingMixIn, http.server.HTTPServer):
    daemon_threads = True
    allow_reuse_address = True


def start_server(cors: bool = False) -> tuple[_Server, str]:
    handler = functools.partial(_Quiet, directory=str(ROOT))
    srv = _Server(("127.0.0.1", 0), handler)
    srv.cors = cors  # type: ignore[attr-defined]
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv, f"http://127.0.0.1:{srv.server_address[1]}"


def engine_paths(with_ui: bool = False) -> list[Path]:
    files = [ROOT / "engine" / f for f in ENGINE_FILES if (ROOT / "engine" / f).exists()]
    if with_ui:
        files += [ROOT / f for f in UI_FILES if (ROOT / f).exists()]
    return files


class BrowserCase(unittest.TestCase):
    """One Chromium + two static servers (same-origin and a CORS-enabled 'other' origin) per class."""

    browser: Browser
    base: str
    other: str
    with_ui = False
    viewport = {"width": 1000, "height": 700}

    @classmethod
    def setUpClass(cls):
        cls._pw = sync_playwright().start()
        cls.browser = cls._pw.chromium.launch(headless=True, args=LAUNCH_ARGS)
        cls._srv, cls.base = start_server()
        cls._srv2, cls.other = start_server(cors=True)

    @classmethod
    def tearDownClass(cls):
        cls.browser.close()
        cls._pw.stop()
        cls._srv.shutdown()
        cls._srv2.shutdown()

    def setUp(self):
        self.context = self.browser.new_context(viewport=self.viewport, device_scale_factor=1)
        self.page: Page = self.context.new_page()
        self.errors: list[str] = []
        self.page.on("pageerror", lambda e: self.errors.append(str(e)))
        self.page.on("console", lambda m: self.errors.append(m.text) if m.type == "error" else None)

    def tearDown(self):
        self.context.close()
        if os.environ.get("PS_SHOW_ERRORS"):
            for e in self.errors:
                print("page error:", e)

    def load(self, fixture: str = "app.html", inject: bool = True) -> Page:
        self.page.goto(f"{self.base}/tests/fixtures/{fixture}", wait_until="load")
        self.page.evaluate("document.fonts.ready")
        if inject:
            for p in engine_paths(self.with_ui):
                self.page.add_script_tag(path=str(p))
        return self.page

    def js(self, expr: str, arg=None):
        return self.page.evaluate(expr, arg)

    def page_fingerprint(self) -> str:
        """Hash of the live page's body DOM + form values + scroll — must survive any engine op."""
        return self.js("""() => {
          const vals = [...document.querySelectorAll('input,textarea,select')].map(e => e.type === 'checkbox' ? e.checked : e.value);
          const scroll = [...document.querySelectorAll('*')].filter(e => e.scrollTop || e.scrollLeft).map(e => e.scrollTop + ',' + e.scrollLeft);
          return Palikkashot.hashString(document.body.outerHTML + JSON.stringify(vals) + JSON.stringify(scroll) + scrollX + ',' + scrollY);
        }""")


def decode_png(data_url_or_bytes) -> tuple[int, int, bytes]:
    """Decode an 8-bit RGB/RGBA PNG to (w, h, RGBA bytes) using only the stdlib."""
    import base64
    import struct
    import zlib

    data = data_url_or_bytes
    if isinstance(data, str):
        data = base64.b64decode(data.split(",", 1)[1])
    assert data[:8] == b"\x89PNG\r\n\x1a\n"
    pos, idat, w = 8, b"", 0
    while pos < len(data):
        (length,) = struct.unpack(">I", data[pos:pos + 4])
        ctype = data[pos + 4:pos + 8]
        body = data[pos + 8:pos + 8 + length]
        if ctype == b"IHDR":
            w, h, depth, color = struct.unpack(">IIBB", body[:10])
            assert depth == 8 and color in (2, 6), (depth, color)
            bpp = 4 if color == 6 else 3
        elif ctype == b"IDAT":
            idat += body
        pos += 12 + length
    raw = zlib.decompress(idat)
    stride = w * bpp
    out = bytearray()
    prev = bytearray(stride)
    i = 0
    for _ in range(h):
        f = raw[i]
        line = bytearray(raw[i + 1:i + 1 + stride])
        i += 1 + stride
        for x in range(stride):
            a = line[x - bpp] if x >= bpp else 0
            b = prev[x]
            c = prev[x - bpp] if x >= bpp else 0
            if f == 1:
                line[x] = (line[x] + a) & 255
            elif f == 2:
                line[x] = (line[x] + b) & 255
            elif f == 3:
                line[x] = (line[x] + ((a + b) >> 1)) & 255
            elif f == 4:
                p = a + b - c
                pa, pb, pc = abs(p - a), abs(p - b), abs(p - c)
                line[x] = (line[x] + (a if pa <= pb and pa <= pc else b if pb <= pc else c)) & 255
        if bpp == 3:
            for x in range(w):
                out += line[x * 3:x * 3 + 3] + b"\xff"
        else:
            out += line
        prev = line
    return w, h, bytes(out)


def diff_ratio(a: tuple[int, int, bytes], b: tuple[int, int, bytes], tol: int = 40) -> float:
    """Fraction of pixels whose max channel difference exceeds tol."""
    (wa, ha, pa), (wb, hb, pb) = a, b
    assert (wa, ha) == (wb, hb), f"size mismatch {wa}x{ha} vs {wb}x{hb}"
    bad = 0
    for i in range(0, len(pa), 4):
        if max(abs(pa[i] - pb[i]), abs(pa[i + 1] - pb[i + 1]), abs(pa[i + 2] - pb[i + 2])) > tol:
            bad += 1
    return bad / (wa * ha)


def encode_png(w: int, h: int, fn, phys: tuple[int, int] | None = None) -> bytes:
    """Encode an 8-bit RGB PNG with the stdlib. fn(x, y) → (r, g, b). phys = (pixels per unit, unit) adds a pHYs
    chunk (unit 1 = metre, so 5669 is 144 dpi)."""
    import struct
    import zlib

    def chunk(kind: bytes, body: bytes) -> bytes:
        return struct.pack(">I", len(body)) + kind + body + struct.pack(">I", zlib.crc32(kind + body) & 0xFFFFFFFF)

    raw = bytearray()
    for y in range(h):
        raw.append(0)
        for x in range(w):
            raw += bytes(fn(x, y)[:3])
    out = b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0))
    if phys is not None:
        out += chunk(b"pHYs", struct.pack(">IIB", phys[0], phys[0], phys[1]))
    return out + chunk(b"IDAT", zlib.compress(bytes(raw), 6)) + chunk(b"IEND", b"")


# The image fixture: 400×300 in four solid quadrants, with a 40×40 one-pixel checkerboard in the middle.
QUADRANTS = {"tl": (230, 40, 40), "tr": (40, 160, 60), "bl": (40, 80, 220), "br": (250, 200, 10)}
CHECKER = (180, 130, 40, 40)  # x, y, w, h


def fixture_pixel(x: int, y: int) -> tuple[int, int, int]:
    cx, cy, cw, ch = CHECKER
    if cx <= x < cx + cw and cy <= y < cy + ch:
        return (0, 0, 0) if (x + y) % 2 else (255, 255, 255)
    return QUADRANTS[("t" if y < 150 else "b") + ("l" if x < 200 else "r")]


def fixture_png(phys: tuple[int, int] | None = None) -> bytes:
    return encode_png(400, 300, fixture_pixel, phys)


def _lzw_decode(data: bytes, min_size: int, count: int) -> bytearray:
    """GIF LZW (LSB-first codes) → at most `count` palette indices."""
    clear, eoi = 1 << min_size, (1 << min_size) + 1
    size, nxt = min_size + 1, eoi + 1
    table: list[bytes] = [bytes([i]) for i in range(clear)] + [b"", b""]
    out = bytearray()
    acc = bits = pos = 0
    prev: bytes | None = None
    n = len(data)
    while True:
        while bits < size:
            if pos >= n:
                return out
            acc |= data[pos] << bits
            pos += 1
            bits += 8
        code = acc & ((1 << size) - 1)
        acc >>= size
        bits -= size
        if code == clear:
            size, nxt = min_size + 1, eoi + 1
            del table[eoi + 1:]
            prev = None
            continue
        if code == eoi:
            return out
        if prev is None:
            entry = table[code]
        else:
            if code < len(table):
                entry = table[code]
            elif code == len(table):
                entry = prev + prev[:1]
            else:
                raise ValueError(f"bad LZW code {code} (table {len(table)})")
            if len(table) < 4096:
                table.append(prev + entry[:1])
                nxt = len(table)
                if nxt >= (1 << size) and size < 12:
                    size += 1
        out += entry
        prev = entry
        if len(out) >= count:
            return out


def decode_gif(data: bytes) -> dict:
    """Decode a GIF89a with the stdlib: {w, h, loop (None without a NETSCAPE block), global_palette (list of
    (r, g, b)), frames: [{x, y, w, h, delay_cs, disposal, indices, rgba_full}]}. rgba_full is the whole canvas
    after compositing that frame (disposal 0/1 keep, 2 clears to transparent, 3 restores)."""
    import struct

    assert data[:6] in (b"GIF89a", b"GIF87a"), data[:6]
    w, h, packed, _bg, _aspect = struct.unpack("<HHBBB", data[6:13])
    pos = 13
    palette: list[tuple[int, int, int]] = []
    if packed & 0x80:
        n = 2 << (packed & 7)
        palette = [tuple(data[pos + i * 3:pos + i * 3 + 3]) for i in range(n)]  # type: ignore[misc]
        pos += 3 * n
    canvas = bytearray(w * h * 4)
    frames: list[dict] = []
    loop = None
    gce = {"delay_cs": 0, "disposal": 0, "transparent": None}
    trailer = False
    while pos < len(data):
        b = data[pos]
        if b == 0x3B:
            trailer = True
            pos += 1
            break
        if b == 0x21:
            label = data[pos + 1]
            pos += 2
            blocks = []
            while data[pos]:
                blocks.append(data[pos + 1:pos + 1 + data[pos]])
                pos += 1 + data[pos]
            pos += 1
            if label == 0xF9:
                body = blocks[0]
                flags, delay, tidx = body[0], struct.unpack("<H", body[1:3])[0], body[3]
                gce = {"delay_cs": delay, "disposal": (flags >> 2) & 7, "transparent": tidx if flags & 1 else None}
            elif label == 0xFF and blocks and blocks[0] == b"NETSCAPE2.0":
                loop = struct.unpack("<H", blocks[1][1:3])[0]
            continue
        assert b == 0x2C, f"unexpected block 0x{b:02x} at {pos}"
        x, y, fw, fh, fpacked = struct.unpack("<HHHHB", data[pos + 1:pos + 10])
        pos += 10
        pal = palette
        if fpacked & 0x80:
            n = 2 << (fpacked & 7)
            pal = [tuple(data[pos + i * 3:pos + i * 3 + 3]) for i in range(n)]  # type: ignore[misc]
            pos += 3 * n
        min_size = data[pos]
        pos += 1
        raw = bytearray()
        while data[pos]:
            raw += data[pos + 1:pos + 1 + data[pos]]
            pos += 1 + data[pos]
        pos += 1
        indices = _lzw_decode(bytes(raw), min_size, fw * fh)
        assert len(indices) == fw * fh, f"frame {len(frames)}: {len(indices)} indices for {fw}x{fh}"
        before = bytes(canvas)
        t = gce["transparent"]
        for j in range(fh):
            row = (y + j) * w
            for i in range(fw):
                k = indices[j * fw + i]
                if k == t:
                    continue
                r, g, bl = pal[k]
                o = (row + x + i) * 4
                canvas[o:o + 4] = bytes((r, g, bl, 255))
        frames.append({"x": x, "y": y, "w": fw, "h": fh, "delay_cs": gce["delay_cs"], "disposal": gce["disposal"],
                       "indices": bytes(indices), "rgba_full": bytes(canvas)})
        if gce["disposal"] == 2:
            for j in range(fh):
                o = ((y + j) * w + x) * 4
                canvas[o:o + fw * 4] = bytes(fw * 4)
        elif gce["disposal"] == 3:
            canvas = bytearray(before)
        gce = {"delay_cs": 0, "disposal": 0, "transparent": None}
    assert trailer, "no GIF trailer"
    return {"w": w, "h": h, "loop": loop, "global_palette": palette, "frames": frames}


def rgba_at(frame_or_bytes, w: int, x: int, y: int) -> tuple[int, int, int]:
    """(r, g, b) at x, y of a decoded frame's rgba_full (or any RGBA bytes w pixels wide)."""
    buf = frame_or_bytes["rgba_full"] if isinstance(frame_or_bytes, dict) else frame_or_bytes
    o = (y * w + x) * 4
    return buf[o], buf[o + 1], buf[o + 2]
