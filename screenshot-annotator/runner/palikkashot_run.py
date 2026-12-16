#!/usr/bin/env python3
"""Regenerate documentation screenshots from Palikkashot recipes in headless Chromium.

    playwright-python runner/palikkashot_run.py docs/shots/*.recipe.json
    playwright-python runner/palikkashot_run.py shots/ --base-url http://localhost:1234 --out-dir build/shots

Each recipe (saved from the extension: Save ▸ Save recipe) remembers the page URL, viewport, filters,
anonymization and annotations anchored to elements. The output image is written next to the recipe
(`name.recipe.json` → `name.png`) unless --out-dir is given. Exit status is 1 if any recipe fails,
or if anchors could not be resolved and --strict is set.
"""
from __future__ import annotations

import argparse
import base64
import json
import sys
from pathlib import Path
from urllib.parse import urlsplit, urlunsplit

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
ENGINE = ["core.js", "annotations.js", "anonymize.js", "snapshot.js", "filters.js", "render.js", "anchor.js", "recipe.js"]


def find_recipes(paths: list[str]) -> list[Path]:
    out: list[Path] = []
    for p in map(Path, paths):
        out += sorted(p.rglob("*.recipe.json")) if p.is_dir() else [p]
    return out


def rebase(url: str, base: str | None) -> str:
    """Point a recorded URL at another host (e.g. production → local dev server)."""
    if not base:
        return url
    u, b = urlsplit(url), urlsplit(base)
    return urlunsplit((b.scheme, b.netloc, u.path, u.query, u.fragment))


def output_path(recipe_path: Path, out_dir: Path | None, fmt: str) -> Path:
    name = recipe_path.name.removesuffix(".recipe.json").removesuffix(".json") + f".{fmt}"
    return (out_dir or recipe_path.parent) / name


def run(args: argparse.Namespace) -> int:
    recipes = find_recipes(args.recipes)
    if not recipes:
        print("no recipes found", file=sys.stderr)
        return 1
    failures = 0
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True, args=["--no-sandbox", "--disable-dev-shm-usage", "--font-render-hinting=none"])
        for path in recipes:
            recipe = json.loads(path.read_text(encoding="utf-8"))
            vp = recipe.get("viewport") or {"w": 1280, "h": 800}
            ctx = browser.new_context(viewport={"width": int(vp["w"]), "height": int(vp["h"])}, device_scale_factor=1)
            page = ctx.new_page()

            def fetch_asset(url: str, _ctx=ctx) -> str:
                # Fetch with Playwright's request API: no CORS limits, same cookies as the page.
                res = _ctx.request.get(url)
                if not res.ok:
                    raise RuntimeError(f"HTTP {res.status} for {url}")
                mime = (res.headers.get("content-type") or "application/octet-stream").split(";")[0]
                return f"data:{mime};base64,{base64.b64encode(res.body()).decode()}"

            page.expose_function("__psFetch", fetch_asset)
            try:
                page.goto(rebase(recipe["url"], args.base_url), wait_until="networkidle", timeout=args.timeout * 1000)
                if args.wait_for:
                    page.wait_for_selector(args.wait_for, timeout=args.timeout * 1000)
                page.evaluate("document.fonts.ready")
                for f in ENGINE:
                    page.add_script_tag(path=str(ROOT / "engine" / f))
                result = page.evaluate(
                    "([recipe, format]) => Palikkashot.recipe.run(recipe, { format, fetcher: window.__psFetch })",
                    [recipe, args.format])
                out = output_path(path, Path(args.out_dir) if args.out_dir else None, args.format)
                out.parent.mkdir(parents=True, exist_ok=True)
                if args.format == "svg":
                    out.write_text(result["svg"], encoding="utf-8")
                else:
                    out.write_bytes(base64.b64decode(result["dataUrl"].split(",", 1)[1]))
                for w in result.get("warnings", []):
                    print(f"warning: {path}: {w}", file=sys.stderr)
                if result.get("warnings") and args.strict:
                    failures += 1
                print(f"{path} → {out}")
            except Exception as err:  # noqa: BLE001 - report and continue with the next recipe
                failures += 1
                print(f"error: {path}: {err}", file=sys.stderr)
            finally:
                ctx.close()
        browser.close()
    return 1 if failures else 0


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("recipes", nargs="+", help="recipe files or directories (searched for *.recipe.json)")
    ap.add_argument("--out-dir", help="write images here instead of next to each recipe")
    ap.add_argument("--base-url", help="replace scheme+host of recorded URLs, e.g. http://localhost:1234")
    ap.add_argument("--format", choices=["png", "svg"], default="png")
    ap.add_argument("--wait-for", help="CSS selector to wait for before snapshotting")
    ap.add_argument("--timeout", type=int, default=30, help="seconds per page (default 30)")
    ap.add_argument("--strict", action="store_true", help="fail when an anchor cannot be resolved")
    return run(ap.parse_args(argv))


if __name__ == "__main__":
    sys.exit(main())
