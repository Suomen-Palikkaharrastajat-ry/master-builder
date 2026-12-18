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
- `<!-- @editor-scripts -->` becomes the image editor's stylesheet and script (EDITOR_FILES), after `@scripts`.
- `<!-- @tools -->` becomes the table of stage tools and their keys, read from ui/stage.js TOOLS.
- Docs screenshots: `<!-- @shot NAME | alt text | optional caption -->` and `<!-- @snippet NAME.md -->`.
  With `--shots DIR` (made by site/tools/shots.py, see `make pages`) they become an image in docs/img/
  (NAME.png, or NAME.gif for an animation) and a code block, and every marker must have its file and every file must be used. Without it
  (`make site`) each becomes a visible "generated in CI" placeholder, so the site is still complete.
- Links to the page itself get aria-current="page".

The build fails when an output page still holds a placeholder or a root-absolute URL.
"""
from __future__ import annotations

import argparse
import hashlib
import html
import json
import re
import shutil
import struct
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
# The image editor (demo/image.html; the extension's editor.html loads the same files), copied next to the scripts.
EDITOR_FILES = ["ui/editor.js", "ui/editor.css"]
ABSOLUTE_URL = re.compile(r"""\b(?:href|src|action|srcset)\s*=\s*["']/(?!/)|url\(\s*["']?/(?!/)""")


SHOT = re.compile(r"<!-- @shot ([\w.-]+) \| ([^|]+?)(?: \| ([^|]+?))? -->")  # names may hold variant parts: x.fi.dark
SNIPPET = re.compile(r"<!-- @snippet ([\w.-]+) -->")
TOOL = re.compile(r'\{ id: "(\w+)", key: "(\w)", label: "([^"]+)" \}')


class BuildError(Exception):
    pass


class Shots:
    """Generated docs images and snippets (or placeholders when there are none)."""

    def __init__(self, folder: Path | None):
        self.folder = folder
        self.used: set[str] = set()
        if folder is not None and not folder.is_dir():
            raise BuildError(f"no screenshots folder {folder}: run `make site-shots` first")

    def _file(self, name: str, where: str) -> Path | None:
        if self.folder is None:
            return None
        path = self.folder / name
        if not path.is_file():
            raise BuildError(f"{where}: screenshot {name} was not generated (site/tools/shots.py)")
        self.used.add(name)
        return path

    def shot(self, m: re.Match, root: str, where: str) -> str:
        name, alt, caption = m.group(1), m.group(2).strip(), (m.group(3) or "").strip()
        # A shot is a PNG, or an animated GIF (guide-animation) when only that was generated.
        ext = "gif" if self.folder is not None and not (self.folder / f"{name}.png").is_file() \
            and (self.folder / f"{name}.gif").is_file() else "png"
        path = self._file(f"{name}.{ext}", where)
        if path is None:
            body = (f'<div class="shot-placeholder" role="img" aria-label="{html.escape(alt)}">'
                    f'<strong>Screenshot generated in CI</strong><span>{html.escape(alt)}</span>'
                    f'<span>Run <code>make pages</code> to generate it locally.</span></div>')
        else:
            w, h = gif_size(path) if ext == "gif" else png_size(path)
            body = (f'<img src="{root}docs/img/{name}.{ext}" alt="{html.escape(alt)}" width="{w}" height="{h}" '
                    f'loading="lazy" data-shot="{name}">')
        cap = f"<figcaption>{caption}</figcaption>" if caption else ""
        return f'<figure class="shot">{body}{cap}</figure>'

    def snippet(self, m: re.Match, where: str) -> str:
        name = m.group(1)
        path = self._file(name, where)
        if path is None:
            return (f'<div class="shot-placeholder" role="note"><strong>Generated in CI</strong>'
                    f'<span>{html.escape(name)}</span><span>Run <code>make pages</code> to generate it locally.</span></div>')
        return f'<pre class="snippet" data-snippet="{name}"><code>{html.escape(path.read_text(encoding="utf-8").strip())}</code></pre>'

    def copy_used(self, out: Path) -> None:
        if self.folder is None:
            return
        made = {f.name for f in self.folder.iterdir() if f.suffix in (".png", ".gif", ".md")}
        unused = sorted(made - self.used)
        if unused:
            raise BuildError(f"generated but not used in any page: {unused} (remove them from shots.py or use them)")
        img = out / "docs/img"
        img.mkdir(parents=True, exist_ok=True)
        for name in sorted(self.used):
            if name.endswith((".png", ".gif")):
                shutil.copy2(self.folder / name, img / name)


def png_size(path: Path) -> tuple[int, int]:
    head = path.read_bytes()[:24]
    if head[:8] != b"\x89PNG\r\n\x1a\n":
        raise BuildError(f"{path} is not a PNG")
    return struct.unpack(">II", head[16:24])


def gif_size(path: Path) -> tuple[int, int]:
    head = path.read_bytes()[:10]
    if head[:6] not in (b"GIF87a", b"GIF89a"):
        raise BuildError(f"{path} is not a GIF")
    return struct.unpack("<HH", head[6:10])


def tools_table() -> str:
    tools = TOOL.findall((ROOT / "ui/stage.js").read_text(encoding="utf-8"))
    if len(tools) < 10:
        raise BuildError("could not read TOOLS from ui/stage.js")
    rows = "\n".join(f"<tr><td><kbd>{key.upper()}</kbd></td><td>{html.escape(label)}</td></tr>" for _id, key, label in tools)
    return f'<table class="keys"><thead><tr><th scope="col">Key</th><th scope="col">Tool</th></tr></thead>\n<tbody>\n{rows}\n</tbody></table>'


def mark_current(text: str, rel: Path) -> str:
    """aria-current="page" on links (without a fragment) that point at the page itself."""
    def sub(m: re.Match) -> str:
        href = m.group(2)
        if "#" in href or "://" in href:
            return m.group(0)
        target = (rel.parent / href).as_posix()
        parts: list[str] = []
        for part in target.split("/"):
            if part == "..":
                if parts:
                    parts.pop()
            elif part not in ("", "."):
                parts.append(part)
        if "/".join(parts) != rel.as_posix() or "aria-current" in m.group(0):
            return m.group(0)
        return f'{m.group(1)}href="{href}" aria-current="page"'
    return re.sub(r'(<a\b[^>]*?)href="([^"]+)"', sub, text)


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


def render_page(src: Path, rel: Path, values: dict[str, str], shots: Shots | None = None) -> str:
    return render_page_text(src.read_text(encoding="utf-8"), rel, values, shots)


def render_page_text(text: str, rel: Path, values: dict[str, str], shots: Shots | None = None) -> str:
    shots = shots or Shots(None)
    text = re.sub(r"<!-- @include ([\w-]+) -->",
                  lambda m: (SITE / "partials" / f"{m.group(1)}.html").read_text(encoding="utf-8").rstrip("\n"), text)
    root = "../" * (len(rel.parts) - 1) or "./"
    scripts = "\n".join(f'<script src="palikkashot/{f}" defer></script>' for f in demo_scripts())
    text = text.replace("<!-- @scripts -->", scripts)
    editor = "\n".join(f'<link rel="stylesheet" href="palikkashot/{f}">' if f.endswith(".css") else f'<script src="palikkashot/{f}" defer></script>'
                       for f in EDITOR_FILES)
    text = text.replace("<!-- @editor-scripts -->", editor)
    if "<!-- @tools -->" in text:
        text = text.replace("<!-- @tools -->", tools_table())
    text = SHOT.sub(lambda m: shots.shot(m, root, str(rel)), text)
    text = SNIPPET.sub(lambda m: shots.snippet(m, str(rel)), text)
    text = text.replace("{{root}}", root)
    for key, val in values.items():
        text = text.replace("{{" + key + "}}", val)
    text = mark_current(text, rel)
    check_output(text, str(rel))
    return text


def build(out: Path, artifacts: Path, shots_dir: Path | None = None) -> Path:
    ver = version()
    pkgs = package_info(artifacts, ver)
    shots = Shots(shots_dir)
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
        dest.write_text(render_page(src, rel, values, shots), encoding="utf-8")
    shots.copy_used(out)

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

    for f in demo_scripts() + EDITOR_FILES:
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
    ap.add_argument("--shots", help="generated docs screenshots (site/tools/shots.py); without it, placeholders")
    args = ap.parse_args(argv)
    try:
        out = build(Path(args.out), Path(args.artifacts), Path(args.shots) if args.shots else None)
    except BuildError as err:
        print(f"site build failed: {err}", file=sys.stderr)
        return 1
    print(f"site → {out}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
