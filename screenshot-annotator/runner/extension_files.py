"""The extension's content scripts in load order, parsed from background.js CONTENT_FILES (the single source).

Standard library only, so build tools without Playwright (site/build.py) can use it too.
"""
from __future__ import annotations

import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def content_files() -> list[str]:
    """Extension content scripts in load order. background.js CONTENT_FILES is the single source."""
    src = (ROOT / "background.js").read_text(encoding="utf-8")
    m = re.search(r"const CONTENT_FILES = \[(.*?)\];", src, re.S)
    if not m:
        raise RuntimeError("CONTENT_FILES not found in background.js")
    return re.findall(r'"([^"]+)"', m.group(1))
