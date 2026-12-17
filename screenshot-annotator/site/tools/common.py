"""Shared plumbing for the docs tools: serve a built site locally and open deterministic browser pages.

Determinism (the docs screenshots are regenerated on every deploy and must not depend on the day or the
machine's state): a fixed 1280×800 viewport at device scale 1, reduced motion, the runner's animation and
caret freeze, a fixed clock, a fixed anonymization salt, and no requests outside the local server.
"""
from __future__ import annotations

import contextlib
import functools
import http.server
import socketserver
import sys
import threading
from pathlib import Path

TOOLS = Path(__file__).resolve().parent
SITE_SRC = TOOLS.parent
ROOT = SITE_SRC.parent                     # screenshot-annotator/
sys.path.insert(0, str(ROOT / "runner"))
import palikkashot_run  # noqa: E402

VIEWPORT = {"width": 1280, "height": 800}
FROZEN_TIME = "2026-01-01T12:00:00Z"
SALT = "palikkashot-docs"
# Recipes are committed with this origin; the runner's --base-url points them at the real server.
RECIPE_ORIGIN = "http://localhost:8000"
LAUNCH_ARGS = palikkashot_run.LAUNCH_ARGS


class _Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()


class _Server(socketserver.ThreadingMixIn, http.server.HTTPServer):
    daemon_threads = True
    allow_reuse_address = True


@contextlib.contextmanager
def serve(directory: Path):
    """Serve `directory` at the root of http://127.0.0.1:<free port>/ while the block runs."""
    srv = _Server(("127.0.0.1", 0), functools.partial(_Quiet, directory=str(directory)))
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    try:
        yield f"http://127.0.0.1:{srv.server_address[1]}"
    finally:
        srv.shutdown()
        srv.server_close()


def new_page(browser, base: str, viewport: dict | None = None):
    """A page in a fresh, deterministic context. Requests that leave `base` fail the caller (see blocked)."""
    ctx = browser.new_context(viewport=viewport or VIEWPORT, device_scale_factor=1, reduced_motion="reduce",
                              accept_downloads=True)
    ctx.add_init_script(palikkashot_run.FREEZE_SCRIPT)
    # Palikkashot's own settings, as if saved earlier: a fixed salt makes fake data identical on every run.
    ctx.add_init_script(f"""try {{ localStorage.setItem('palikkashot:settings',
      JSON.stringify({{ salt: {SALT!r}, saveAs: false, tool: 'rect' }})); }} catch (_) {{}}""")
    blocked: list[str] = []

    def route(r):
        if r.request.url.startswith((base, "data:", "blob:")):
            r.continue_()
        else:
            blocked.append(r.request.url)
            r.abort()

    ctx.route("**/*", route)
    page = ctx.new_page()
    page.clock.set_fixed_time(FROZEN_TIME)
    errors: list[str] = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
    page.blocked = blocked  # type: ignore[attr-defined]
    page.errors = errors  # type: ignore[attr-defined]
    return page


def goto(page, url: str):
    page.goto(url, wait_until="networkidle")
    page.evaluate("document.fonts.ready")
