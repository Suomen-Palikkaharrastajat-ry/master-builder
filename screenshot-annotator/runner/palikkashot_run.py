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

Variants: one recipe can regenerate several images, by colour scheme (light, dark: prefers-color-scheme is
emulated) and language (the URL is rewritten per `variants.lang`, and the browser locale is set). A recipe
lists them in `variants` (see variants.py); --schemes and --langs replace the recipe's lists, --no-variants
renders only the default. Files are `name[.<lang>][.<scheme>].png`: `name.png`, `name.dark.png`, `name.fi.png`,
`name.fi.dark.png` (no part for the default language or light). With --compare each variant is its own report
row with its own baseline. More variants than --max-variants (default 8) is an error for that recipe; two
recipes or variants writing the same file exit 2 before anything is rendered.

Annotations saved in the image editor (`url: null`, `source.kind: "image"`) have no page to replay: each is
reported as a failed recipe.

--animate OUT.gif renders the recipes (in the order given; files of a directory sorted) as the steps of one animated
GIF instead of one image each: borders and legends are left out, the default variant only. Each step's caption is the
label of the callout `guide.markerId` names (recipes saved by Export folder carry it), else of the lowest-numbered
callout; the pulse ring goes around that callout. --step-seconds, --anim-width, --no-caption, --no-pulse and --loop
shape it. It cannot be combined with --compare, --update, --format svg, --schemes or --langs (exit 2). A recipe that
fails to render exits 1 and nothing is written.

--init-script FILE runs a JavaScript file in every page before its own scripts, with
`globalThis.PALIKKASHOT_VARIANT = { scheme, lang }` set, for sites whose theme or language switch needs more
than a recipe's declarative setup steps. It is a CLI option only: recipes are shared data and never carry code.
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
import variants as V  # noqa: E402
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

# Declarative setup steps (variants.py validates them): storage keys before page scripts run, a class or
# attribute on <html> as soon as it exists. Runner-owned code; a recipe only supplies the JSON data.
SETUP_FN = """(steps) => {
  if (window !== window.top) return;
  for (const s of steps) {
    try {
      if ('localStorage' in s) localStorage.setItem(s.localStorage, s.value);
      else if ('sessionStorage' in s) sessionStorage.setItem(s.sessionStorage, s.value);
    } catch (_) { /* storage blocked */ }
  }
  const dom = () => {
    const de = document.documentElement;
    for (const s of steps) {
      if ('htmlClass' in s) de.classList.add(s.htmlClass);
      else if ('htmlAttr' in s) de.setAttribute(s.htmlAttr, s.value);
    }
  };
  if (document.documentElement) dom();
  else new MutationObserver((_, o) => { if (document.documentElement) { o.disconnect(); dom(); } })
    .observe(document, { childList: true });
}"""


IMAGE_RECIPE_ERROR = "image recipe: there is no URL to replay; load it in the image editor"


def is_image_recipe(recipe: dict) -> bool:
    """Annotations saved in the image editor: there is no page to load (url null, source.kind "image")."""
    source = recipe.get("source")
    return not isinstance(recipe.get("url"), str) or not recipe["url"] or (
        isinstance(source, dict) and source.get("kind") == "image")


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


def output_path(recipe_path: Path, out_dir: Path | None, fmt: str, variant: V.Variant | None = None) -> Path:
    return (out_dir or recipe_path.parent) / V.output_name(recipe_path, variant or V.Variant(), fmt)


@dataclass
class Rendered:
    data: bytes | None = None
    warnings: list[str] = field(default_factory=list)
    error: str | None = None
    spots: list[dict] = field(default_factory=list)   # callouts in output pixels (--animate renders only)


@dataclass
class Job:
    """One image to render: a recipe in one variant (or a recipe that failed before rendering)."""
    path: Path
    image: Path
    recipe: dict | None = None
    variant: V.Variant | None = None
    cfg: dict | None = None
    error: str | None = None
    labelled: bool = False   # show the variant in console lines and the report

    def report_variant(self) -> dict | None:
        return self.variant.as_dict() if self.variant and self.labelled else None


def plan_jobs(paths: list[Path], args: argparse.Namespace) -> list[Job]:
    """Every (recipe, variant) to render. Recipes that cannot be read or expanded become error jobs."""
    out_dir = Path(args.out_dir) if args.out_dir else None
    jobs: list[Job] = []
    for path in paths:
        try:
            recipe = json.loads(path.read_text(encoding="utf-8"))
            if not isinstance(recipe, dict):
                raise ValueError("not a JSON object")
            if is_image_recipe(recipe):
                raise ValueError(IMAGE_RECIPE_ERROR)
            cfg = V.config(recipe)
            matrix = V.expand(recipe, args.schemes_list, args.langs_list, args.no_variants, args.max_variants)
        except (OSError, ValueError) as err:
            jobs.append(Job(path, output_path(path, out_dir, args.format), error=f"{err}"))
            continue
        labelled = V.has_variants(recipe) or len(matrix) > 1 or any(v.suffix for v in matrix)
        if any(v.lang != v.default_lang for v in matrix):
            n = V.name_only_anchors(recipe)
            if n:
                print(f"note: {path}: {n} anchor(s) have no test id or id and rely on text, which changes between "
                      "languages; add data-testid attributes", file=sys.stderr)
        for v in matrix:
            jobs.append(Job(path, output_path(path, out_dir, args.format, v), recipe, v, cfg, labelled=labelled))
    return jobs


def render_recipe(browser, job: Job, args: argparse.Namespace) -> Rendered:
    """Load a recipe's page in a fresh context (with the variant's colour scheme, locale and setup) and render it
    to image bytes (PNG or SVG)."""
    if job.error is not None:
        return Rendered(error=job.error)
    ctx = None
    try:
        recipe, variant, cfg = job.recipe, job.variant, job.cfg
        url = rebase(V.lang_url(recipe["url"], cfg["lang"], variant.lang, variant.default_lang), args.base_url)
        vp = recipe.get("viewport") or {"w": 1280, "h": 800}
        ctx_opts = {"viewport": {"width": int(vp["w"]), "height": int(vp["h"])}, "device_scale_factor": 1,
                    "reduced_motion": "reduce", "color_scheme": variant.scheme}
        if variant.lang:
            ctx_opts["locale"] = variant.lang
        ctx = browser.new_context(**ctx_opts)
        ctx.add_init_script(FREEZE_SCRIPT)
        steps = V.setup_steps(cfg, variant)
        cookies = [{"name": s["cookie"], "value": s["value"], "url": url} for s in steps if "cookie" in s]
        if cookies:
            ctx.add_cookies(cookies)
        if args.init_script_text is not None:
            ctx.add_init_script(f"globalThis.PALIKKASHOT_VARIANT = Object.freeze({json.dumps({'scheme': variant.scheme, 'lang': variant.lang})});")
            ctx.add_init_script(args.init_script_text)
        if steps:
            ctx.add_init_script(f"({SETUP_FN})({json.dumps(steps)});")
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
        page.goto(url, wait_until="networkidle", timeout=args.timeout * 1000)
        if steps:
            page.evaluate(f"({SETUP_FN})", steps)  # again: page scripts may have reset <html> classes
        if args.wait_for:
            page.wait_for_selector(args.wait_for, timeout=args.timeout * 1000)
        page.evaluate("document.fonts.ready")
        for f in ENGINE:
            page.add_script_tag(path=str(ROOT / "engine" / f))
        result = page.evaluate(
            """([recipe, format, proxy, style, styleMode, lang, scheme, plain]) => Palikkashot.recipe.run(recipe, {
                 format, style, styleMode, lang, scheme, plain,
                 fetcher: (u) => Palikkashot.snapshot.pageFetcher(`${location.origin}${proxy}?u=${encodeURIComponent(u)}`) })""",
            [recipe, args.format, ASSET_PROXY, getattr(args, "style_obj", None),
             "override" if getattr(args, "style_override", False) else "complement", variant.lang, variant.scheme,
             bool(getattr(args, "animate", None))])
        data = (result["svg"].encode("utf-8") if args.format == "svg"
                else base64.b64decode(result["dataUrl"].split(",", 1)[1]))
        return Rendered(data, list(result.get("warnings") or []), spots=list(result.get("spots") or []))
    except Exception as err:  # noqa: BLE001 - report and continue with the next recipe
        return Rendered(error=str(err) or type(err).__name__)
    finally:
        if ctx is not None:
            ctx.close()


def where(job: Job) -> str:
    """A job in console messages: the recipe, plus the variant when it has several."""
    v = job.report_variant()
    return f"{job.path} [{v['label']}]" if v else str(job.path)


def run_plain(browser, jobs: list[Job], args: argparse.Namespace) -> int:
    failures = 0
    for job in jobs:
        r = render_recipe(browser, job, args)
        if r.error is not None:
            failures += 1
            print(f"error: {where(job)}: {r.error}", file=sys.stderr)
            continue
        job.image.parent.mkdir(parents=True, exist_ok=True)
        job.image.write_bytes(r.data)
        for w in r.warnings:
            print(f"warning: {where(job)}: {w}", file=sys.stderr)
        if r.warnings and args.strict:
            failures += 1
        print(f"{where(job)} → {job.image}")
    return 1 if failures else 0


def run_compare(browser, jobs: list[Job], args: argparse.Namespace, report_dir: Path) -> int:
    root = drift.common_root([j.image for j in jobs])
    comparator = drift.Comparator(browser)
    results = []
    try:
        for job in jobs:
            r = render_recipe(browser, job, args)
            res = drift.check_one(comparator, recipe=job.path, image=job.image, actual=r.data, warnings=r.warnings,
                                  error=r.error, args=args, report_dir=report_dir, root=root,
                                  variant=job.report_variant())
            for w in res["warnings"]:
                print(f"warning: {where(job)}: {w}", file=sys.stderr)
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


def step_marker(recipe: dict, spots: list[dict]) -> dict | None:
    """The callout a step is about: the one `guide.markerId` names, else the lowest integer-numbered one."""
    guide = recipe.get("guide") if isinstance(recipe.get("guide"), dict) else {}
    marker = guide.get("markerId")
    if isinstance(marker, str):
        hit = next((s for s in spots if s.get("id") == marker), None)
        if hit:
            return hit
    numbered = [s for s in spots if isinstance(s.get("number"), int) or str(s.get("number", "")).isdigit()]
    return min(numbered, key=lambda s: int(s["number"]), default=None)


def run_animate(browser, jobs: list[Job], args: argparse.Namespace) -> int:
    """Render every recipe plain, then encode them as the steps of one GIF (engine/animate.js in a blank page)."""
    items, failures = [], 0
    for job in jobs:
        r = render_recipe(browser, job, args)
        if r.error is not None:
            print(f"error: {where(job)}: {r.error}", file=sys.stderr)
            return 1
        for w in r.warnings:
            print(f"warning: {where(job)}: {w}", file=sys.stderr)
        if r.warnings and args.strict:
            failures += 1
        m = step_marker(job.recipe, r.spots)
        items.append({"dataUrl": "data:image/png;base64," + base64.b64encode(r.data).decode("ascii"),
                      "caption": (m or {}).get("label") or "",
                      "spot": {"x": m["x"], "y": m["y"], "r": m["r"]} if m else None})
        print(f"{where(job)} → step {len(items)}")
    opts = {"width": args.anim_width, "stepMs": round(args.step_seconds * 1000), "caption": not args.no_caption,
            "pulse": not args.no_pulse, "loop": args.loop}
    ctx = browser.new_context()
    try:
        page = ctx.new_page()
        page.set_content("<!doctype html><title>animate</title>")
        for f in ENGINE:
            page.add_script_tag(path=str(ROOT / "engine" / f))
        res = page.evaluate("""async ([items, opts]) => {
            try { return await Palikkashot.animate.fromImages(items, opts); }
            catch (e) { return { error: e.message || String(e) }; } }""", [items, opts])
    finally:
        ctx.close()
    if res.get("error"):
        print(f"error: --animate: {res['error']}", file=sys.stderr)
        return 1
    out = Path(args.animate)
    out.parent.mkdir(parents=True, exist_ok=True)
    tmp = out.with_name(out.name + ".part")   # never a half-written GIF under the real name
    tmp.write_bytes(base64.b64decode(res["base64"]))
    tmp.replace(out)
    print(f"{len(items)} steps → {out} ({res['width']}×{res['height']}, {res['frames']} frames, {res['bytes'] // 1024} KB)")
    return 1 if failures else 0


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
    if args.animate:
        bad = [flag for flag, on in (("--compare", args.compare), ("--update", args.update), ("--format svg", args.format == "svg"),
                                     ("--schemes", args.schemes), ("--langs", args.langs)) if on]
        if bad:
            print(f"error: --animate cannot be combined with {', '.join(bad)}", file=sys.stderr)
            return 2
        args.no_variants = True
    recipes = find_recipes(args.recipes)
    if not recipes:
        print("no recipes found", file=sys.stderr)
        return 2 if compare else 1
    try:
        args.schemes_list = V.parse_cli_list(args.schemes, "scheme")
        args.langs_list = V.parse_cli_list(args.langs, "lang")
    except V.VariantError as err:
        print(f"error: {err}", file=sys.stderr)
        return 2
    args.init_script_text = None
    if args.init_script:
        try:
            args.init_script_text = Path(args.init_script).read_text(encoding="utf-8")
        except (OSError, UnicodeDecodeError) as err:
            print(f"error: --init-script: {err}", file=sys.stderr)
            return 2
    jobs = plan_jobs(recipes, args)
    clash = [] if args.animate else V.collisions([j.image for j in jobs])
    if clash:
        print("error: several recipes or variants would write " + ", ".join(clash), file=sys.stderr)
        return 2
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
            if args.animate:
                return run_animate(browser, jobs, args)
            return run_compare(browser, jobs, args, report_dir) if compare else run_plain(browser, jobs, args)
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


def seconds(value: str) -> float:
    v = float(value)
    if not 0.2 <= v <= 60:
        raise argparse.ArgumentTypeError("must be between 0.2 and 60")
    return v


def loop_count(value: str) -> int:
    v = int(value)
    if not 0 <= v <= 65535:
        raise argparse.ArgumentTypeError("must be between 0 (forever) and 65535")
    return v


def anim_width(value: str) -> int:
    v = int(value)
    if not 64 <= v <= 1280:
        raise argparse.ArgumentTypeError("must be between 64 and 1280")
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
    v = ap.add_argument_group("variants")
    v.add_argument("--schemes", metavar="LIST", help="colour schemes to render, e.g. light,dark (replaces the recipe's)")
    v.add_argument("--langs", metavar="LIST", help="languages to render, e.g. en,fi (replaces the recipe's)")
    v.add_argument("--no-variants", action="store_true", help="render only the default variant of each recipe")
    v.add_argument("--max-variants", type=int, default=V.DEFAULT_MAX_VARIANTS, metavar="N",
                   help=f"most images per recipe (default {V.DEFAULT_MAX_VARIANTS})")
    v.add_argument("--init-script", metavar="FILE",
                   help="JavaScript run in every page before its scripts (PALIKKASHOT_VARIANT = {scheme, lang})")
    a = ap.add_argument_group("animated GIF")
    a.add_argument("--animate", metavar="OUT.gif", help="render the recipes as the steps of one animated GIF")
    a.add_argument("--step-seconds", type=seconds, default=2.5, metavar="S", help="seconds per step (default 2.5)")
    a.add_argument("--anim-width", type=anim_width, default=800, metavar="PX", help="GIF width, 64-1280 (default 800)")
    a.add_argument("--no-caption", action="store_true", help="no caption band under each step")
    a.add_argument("--no-pulse", action="store_true", help="no expanding ring around each step's marker")
    a.add_argument("--loop", type=loop_count, default=0, metavar="N", help="times to play, 0 = forever (default 0)")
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
