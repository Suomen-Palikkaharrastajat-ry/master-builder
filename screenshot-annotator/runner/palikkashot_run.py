#!/usr/bin/env python3
"""Regenerate documentation screenshots from Palikkashot recipes in headless Chromium.

    playwright-python runner/palikkashot_run.py docs/shots/*.recipe.json
    playwright-python runner/palikkashot_run.py shots/ --base-url http://localhost:1234 --out-dir build/shots
    playwright-python runner/palikkashot_run.py shots/ --compare --report-dir shots-report

Each recipe (saved from the extension: Save ▸ Save recipe) remembers the page URL, viewport, filters,
anonymization and annotations anchored to elements. The output image is written next to the recipe
(`name.recipe.json` → `name.png`) unless --out-dir is given. Exit status is 1 if any recipe fails,
or if anchors could not be resolved and --strict is set.

With --compare the image is not written; it is compared with the existing one (the baseline) and a
report (report.json, summary.md, *.diff.png, *.actual.png) goes to --report-dir. Exit status:
0 nothing changed, 1 drift (changed or missing baseline, or anchor warnings with --strict),
2 errors. --update implies --compare and rewrites changed or missing baselines.

--style FILE applies a team style file (engine/style.js) to every recipe: by default it only fills what a
recipe leaves out (recipe values win); with --style-override its appearance values (colours, stroke widths,
sizes, text background, inset shape and connector, border, scale, legend) win. Geometry, text, anchors,
filters, privacy operations and redaction styles are never changed. An invalid style file exits 2 before
any image is written.
"""
from __future__ import annotations

import argparse
import base64
import json
import sys
from dataclasses import dataclass, field
from pathlib import Path
from urllib.parse import parse_qs, urlsplit, urlunsplit

from playwright.sync_api import sync_playwright

sys.path.insert(0, str(Path(__file__).resolve().parent))
import drift  # noqa: E402
from extension_files import content_files  # noqa: E402  (tests/helpers.py imports it from here)

ROOT = Path(__file__).resolve().parent.parent


ENGINE = [f.removeprefix("engine/") for f in content_files() if f.startswith("engine/")]
# Same-origin path the in-page fetcher uses; the runner answers it (see render_recipe).
ASSET_PROXY = "/__palikkashot_asset__"
LAUNCH_ARGS = ["--no-sandbox", "--disable-dev-shm-usage", "--font-render-hinting=none"]

# Determinism: finish CSS animations/transitions instantly and hide text carets before any page script runs,
# so a shot never catches an element mid-animation.
FREEZE_SCRIPT = """(() => {
  // Finish animations instantly instead of removing them: fade-ins that start at opacity:0 with
  // fill-mode forwards must still reach their end state.
  const css = '*,*::before,*::after{animation-duration:0s!important;animation-delay:0s!important;' +
    'animation-iteration-count:1!important;transition-duration:0s!important;transition-delay:0s!important;' +
    'caret-color:transparent!important}';
  const add = () => {
    const s = document.createElement('style');
    s.setAttribute('data-palikkashot-freeze', '');
    s.textContent = css;
    (document.head || document.documentElement).appendChild(s);
  };
  if (document.documentElement) add();
  else new MutationObserver((_, o) => { if (document.documentElement) { o.disconnect(); add(); } })
    .observe(document, { childList: true });
})();"""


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


@dataclass
class Rendered:
    data: bytes | None = None
    warnings: list[str] = field(default_factory=list)
    error: str | None = None


def render_recipe(browser, path: Path, args: argparse.Namespace) -> Rendered:
    """Load a recipe's page in a fresh context and render it to image bytes (PNG or SVG)."""
    ctx = None
    try:
        recipe = json.loads(path.read_text(encoding="utf-8"))
        vp = recipe.get("viewport") or {"w": 1280, "h": 800}
        ctx = browser.new_context(viewport={"width": int(vp["w"]), "height": int(vp["h"])}, device_scale_factor=1,
                                  reduced_motion="reduce")
        ctx.add_init_script(FREEZE_SCRIPT)
        page = ctx.new_page()
        if args.freeze_time:
            page.clock.set_fixed_time(args.freeze_time)

        def fetch_asset(route) -> None:
            # Assets (images, SVGs, fonts) are fetched outside the page, so CORS doesn't apply, with the
            # page's cookies. The page asks for same-origin ASSET_PROXY?u=<url> and this route answers it.
            # (A sync API call inside an exposed function deadlocks, so this is a route, not expose_function.)
            target = parse_qs(urlsplit(route.request.url).query).get("u", [""])[0]
            if not target.startswith(("http://", "https://")):
                route.fulfill(status=400, body="only http(s) assets")
                return
            route.fulfill(response=route.fetch(url=target, method="GET"))

        page.route(f"**{ASSET_PROXY}?*", fetch_asset)
        page.goto(rebase(recipe["url"], args.base_url), wait_until="networkidle", timeout=args.timeout * 1000)
        if args.wait_for:
            page.wait_for_selector(args.wait_for, timeout=args.timeout * 1000)
        page.evaluate("document.fonts.ready")
        for f in ENGINE:
            page.add_script_tag(path=str(ROOT / "engine" / f))
        result = page.evaluate(
            """([recipe, format, proxy, style, styleMode]) => Palikkashot.recipe.run(recipe, { format, style, styleMode,
                 fetcher: (u) => Palikkashot.snapshot.pageFetcher(`${location.origin}${proxy}?u=${encodeURIComponent(u)}`) })""",
            [recipe, args.format, ASSET_PROXY, getattr(args, "style_obj", None),
             "override" if getattr(args, "style_override", False) else "complement"])
        data = (result["svg"].encode("utf-8") if args.format == "svg"
                else base64.b64decode(result["dataUrl"].split(",", 1)[1]))
        return Rendered(data, list(result.get("warnings") or []))
    except Exception as err:  # noqa: BLE001 - report and continue with the next recipe
        return Rendered(error=str(err) or type(err).__name__)
    finally:
        if ctx is not None:
            ctx.close()


def run_plain(browser, recipes: list[Path], args: argparse.Namespace) -> int:
    failures = 0
    out_dir = Path(args.out_dir) if args.out_dir else None
    for path in recipes:
        r = render_recipe(browser, path, args)
        if r.error is not None:
            failures += 1
            print(f"error: {path}: {r.error}", file=sys.stderr)
            continue
        out = output_path(path, out_dir, args.format)
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_bytes(r.data)
        for w in r.warnings:
            print(f"warning: {path}: {w}", file=sys.stderr)
        if r.warnings and args.strict:
            failures += 1
        print(f"{path} → {out}")
    return 1 if failures else 0


def run_compare(browser, recipes: list[Path], args: argparse.Namespace, report_dir: Path) -> int:
    out_dir = Path(args.out_dir) if args.out_dir else None
    images = [output_path(p, out_dir, args.format) for p in recipes]
    root = drift.common_root(images)
    comparator = drift.Comparator(browser)
    results = []
    try:
        for path, image in zip(recipes, images):
            r = render_recipe(browser, path, args)
            res = drift.check_one(comparator, recipe=path, image=image, actual=r.data, warnings=r.warnings,
                                  error=r.error, args=args, report_dir=report_dir, root=root)
            for w in res["warnings"]:
                print(f"warning: {path}: {w}", file=sys.stderr)
            print(drift.console_line(res))
            results.append(res)
    finally:
        comparator.close()
    report = drift.build_report(results, args)
    drift.write_report(report, report_dir)
    t = report["totals"]
    print(f"{t['unchanged']} unchanged, {t['changed']} changed, {t['missing']} missing, {t['error']} error(s), "
          f"{t['warnings']} warning(s) — report: {report_dir / drift.REPORT_JSON}")
    return report["exitCode"]


class StyleError(Exception):
    pass


def load_style(browser, path: str) -> tuple[dict, list[str]]:
    """Read and validate a style file with the engine's own validator (in a blank page). Raises StyleError."""
    p = Path(path)
    try:
        raw = p.read_bytes()
    except OSError as err:
        raise StyleError(f"{path}: {err.strerror or err}") from err
    if len(raw) > 64 * 1024:
        raise StyleError(f"{path}: larger than 64 KB")
    try:
        text = raw.decode("utf-8")
    except UnicodeDecodeError as err:
        raise StyleError(f"{path}: not UTF-8") from err
    ctx = browser.new_context()
    try:
        page = ctx.new_page()
        page.set_content("<!doctype html><title>style</title>")
        for f in ENGINE:
            page.add_script_tag(path=str(ROOT / "engine" / f))
        res = page.evaluate("(text) => Palikkashot.style.validate(text)", text)
    finally:
        ctx.close()
    if res["errors"]:
        raise StyleError(f"{path}: " + "; ".join(res["errors"]))
    return res["style"], list(res["warnings"])


def run(args: argparse.Namespace) -> int:
    compare = args.compare or args.update
    args.update = bool(args.update)
    recipes = find_recipes(args.recipes)
    if not recipes:
        print("no recipes found", file=sys.stderr)
        return 2 if compare else 1
    report_dir = Path(args.report_dir)
    if compare:
        try:
            drift.prepare_report_dir(report_dir)
        except drift.ReportDirError as err:
            print(f"error: {err}", file=sys.stderr)
            return 2
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True, args=LAUNCH_ARGS)
        try:
            if args.style:
                try:
                    args.style_obj, warnings = load_style(browser, args.style)
                except StyleError as err:
                    print(f"error: style: {err}", file=sys.stderr)
                    return 2
                for w in warnings:
                    print(f"warning: {args.style}: {w}", file=sys.stderr)
            elif args.style_override:
                print("error: --style-override needs --style", file=sys.stderr)
                return 2
            return run_compare(browser, recipes, args, report_dir) if compare else run_plain(browser, recipes, args)
        finally:
            browser.close()


def ratio(value: str) -> float:
    v = float(value)
    if not 0 <= v <= 1:
        raise argparse.ArgumentTypeError("must be between 0 and 1")
    return v


def channel(value: str) -> int:
    v = int(value)
    if not 0 <= v <= 255:
        raise argparse.ArgumentTypeError("must be between 0 and 255")
    return v


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("recipes", nargs="+", help="recipe files or directories (searched for *.recipe.json)")
    ap.add_argument("--out-dir", help="write images here instead of next to each recipe (also where --compare looks)")
    ap.add_argument("--base-url", help="replace scheme+host of recorded URLs, e.g. http://localhost:1234")
    ap.add_argument("--format", choices=["png", "svg"], default="png")
    ap.add_argument("--wait-for", help="CSS selector to wait for before snapshotting")
    ap.add_argument("--timeout", type=int, default=30, help="seconds per page (default 30)")
    ap.add_argument("--strict", action="store_true", help="fail when an anchor cannot be resolved")
    ap.add_argument("--freeze-time", metavar="ISO", help="fix Date.now() to this time, e.g. 2025-01-01T12:00:00Z")
    ap.add_argument("--style", metavar="FILE", help="team style file (JSON): fills what recipes leave out")
    ap.add_argument("--style-override", action="store_true",
                    help="with --style: the style's appearance values win over the recipes'")
    g = ap.add_argument_group("drift check")
    g.add_argument("--compare", action="store_true", help="compare with the existing images instead of writing them")
    g.add_argument("--update", action="store_true", help="like --compare, but rewrite changed or missing images")
    g.add_argument("--threshold", type=ratio, default=0.001,
                   help="max fraction of differing pixels still counted as unchanged (default 0.001)")
    g.add_argument("--channel-tolerance", type=channel, default=16,
                   help="per-channel difference (0-255) below which a pixel counts as equal (default 16)")
    g.add_argument("--report-dir", default="shots-report", help="where the report and diff images go (default shots-report)")
    return run(ap.parse_args(argv))


if __name__ == "__main__":
    sys.exit(main())
