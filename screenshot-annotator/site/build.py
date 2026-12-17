#!/usr/bin/env python3
"""Build the Palikkashot website (landing page, downloads, live demo) into a static folder.

    python3 site/build.py --out _site [--artifacts web-ext-artifacts]

Standard library only, so it runs anywhere `make` does. It copies files and fills a few placeholders:

- `<!-- @include NAME -->` inserts `site/partials/NAME.html`.
- `{{root}}` is the relative path from a page to the site root ("./" or "../"). Pages are served under a
  path prefix on GitHub Pages (/master-builder/), so every internal URL must be relative.
- `{{version}}`, `{{chrome.file}}`, `{{chrome.size}}`, `{{chrome.sha256}}` (and `firefox.*`) describe
  the packages that `make dist` built.
- `<!-- @scripts -->` becomes one <script> per extension content script, in the order of
  background.js CONTENT_FILES (the single source), without the extension-only entry ui/main.js.

The build fails when an output page still holds a placeholder or a root-absolute URL.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import re
import shutil
import sys
from pathlib import Path

SITE = Path(__file__).resolve().parent
ROOT = SITE.parent                      # screenshot-annotator/
REPO = ROOT.parent                      # master-builder/
sys.path.insert(0, str(ROOT / "runner"))
from extension_files import content_files  # noqa: E402

FONT_FILES = ["Outfit-VariableFont_wght.woff2", "Outfit-VariableFont_wght.ttf", "OFL.txt"]
LOGOS = {
    "logo/horizontal-full-dark.svg": REPO / "public/logo/horizontal/svg/horizontal-full-dark.svg",
    "logo/square-basic.svg": REPO / "public/logo/square/svg/square-basic.svg",
    "logo/palikkashot-128.png": ROOT / "icons/icon-128.png",
}
# Not needed in a plain page: wires extension messages only.
EXTENSION_ONLY = {"ui/main.js"}
ABSOLUTE_URL = re.compile(r"""\b(?:href|src|action|srcset)\s*=\s*["']/(?!/)|url\(\s*["']?/(?!/)""")


class BuildError(Exception):
    pass


def version() -> str:
    return json.loads((ROOT / "manifest.json").read_text(encoding="utf-8"))["version"]


def demo_scripts() -> list[str]:
    return [f for f in content_files() if f not in EXTENSION_ONLY]


def human_size(n: int) -> str:
    return f"{n / 1024:.0f} KB" if n < 1024 * 1024 else f"{n / 1024 / 1024:.1f} MB"


def package_info(artifacts: Path, ver: str) -> dict[str, dict[str, str]]:
    names = {"chrome": f"palikkashot-{ver}-chrome.zip", "firefox": f"palikkashot-{ver}.xpi"}
    info = {}
    for key, name in names.items():
        path = artifacts / name
        if not path.is_file():
            raise BuildError(f"missing package {path}: run `make dist` first")
        data = path.read_bytes()
        info[key] = {"file": name, "path": str(path), "bytes": str(len(data)), "size": human_size(len(data)),
                     "sha256": hashlib.sha256(data).hexdigest()}
    return info


def check_output(text: str, where: str) -> None:
    left = re.findall(r"\{\{[^}]*\}\}|<!-- @\w+[^>]*-->", text)
    if left:
        raise BuildError(f"{where}: unresolved placeholders {sorted(set(left))}")
    m = ABSOLUTE_URL.search(text)
    if m:
        line = text.count("\n", 0, m.start()) + 1
        raise BuildError(f"{where}:{line}: root-absolute URL ({m.group(0)!r}); use a relative URL")


def render_page(src: Path, rel: Path, values: dict[str, str]) -> str:
    text = src.read_text(encoding="utf-8")
    text = re.sub(r"<!-- @include (\w+) -->",
                  lambda m: (SITE / "partials" / f"{m.group(1)}.html").read_text(encoding="utf-8").rstrip("\n"), text)
    root = "../" * (len(rel.parts) - 1) or "./"
    scripts = "\n".join(f'<script src="palikkashot/{f}" defer></script>' for f in demo_scripts())
    text = text.replace("<!-- @scripts -->", scripts)
    text = text.replace("{{root}}", root)
    for key, val in values.items():
        text = text.replace("{{" + key + "}}", val)
    check_output(text, str(rel))
    return text


def build(out: Path, artifacts: Path) -> Path:
    ver = version()
    pkgs = package_info(artifacts, ver)
    if out.exists():
        shutil.rmtree(out)
    out.mkdir(parents=True)

    values = {"version": ver}
    for key, info in pkgs.items():
        for field in ("file", "size", "bytes", "sha256"):
            values[f"{key}.{field}"] = info[field]

    for src in sorted((SITE / "pages").rglob("*.html")):
        rel = src.relative_to(SITE / "pages")
        dest = out / rel
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_text(render_page(src, rel, values), encoding="utf-8")

    shutil.copytree(SITE / "static", out / "assets")
    for f in (out / "assets").rglob("*.css"):
        check_output(f.read_text(encoding="utf-8"), f"assets/{f.relative_to(out / 'assets')}")

    # Fonts: the family's single @font-face uses root-absolute URLs (/fonts/…), which break under the
    # Pages path prefix. The site's copy points at the font files next to it instead.
    fonts = out / "fonts"
    fonts.mkdir()
    for name in FONT_FILES:
        shutil.copy2(REPO / "public/fonts" / name, fonts / name)
    css = (REPO / "public/fonts/outfit.css").read_text(encoding="utf-8").replace('url("/fonts/', 'url("')
    check_output(css, "fonts/outfit.css")
    (fonts / "outfit.css").write_text(css, encoding="utf-8")

    for dest, src in LOGOS.items():
        (out / dest).parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(src, out / dest)

    for f in demo_scripts():
        (out / "demo/palikkashot" / f).parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(ROOT / f, out / "demo/palikkashot" / f)

    dl = out / "download"
    dl.mkdir()
    for info in pkgs.values():
        shutil.copy2(info["path"], dl / info["file"])
    (dl / "SHA256SUMS").write_text("".join(f"{i['sha256']}  {i['file']}\n" for i in pkgs.values()), encoding="utf-8")
    (out / ".nojekyll").write_text("", encoding="utf-8")
    return out


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--out", default=str(ROOT / "_site"), help="output folder (replaced)")
    ap.add_argument("--artifacts", default=str(ROOT / "web-ext-artifacts"), help="where `make dist` put the packages")
    args = ap.parse_args(argv)
    try:
        out = build(Path(args.out), Path(args.artifacts))
    except BuildError as err:
        print(f"site build failed: {err}", file=sys.stderr)
        return 1
    print(f"site → {out}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
