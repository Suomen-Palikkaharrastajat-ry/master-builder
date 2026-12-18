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
