"""Drift check for the headless runner: compare fresh renders with committed screenshots.

Used by `palikkashot_run.py --compare` / `--update`. Pixel work happens in headless Chromium
(`compare.js`): native PNG/SVG decoding and a JIT-compiled loop, which keeps large full-page
images fast without numpy/Pillow. Everything else here is plain stdlib and browser-free, so the
report and exit-code logic can be unit-tested directly.

Exit codes: 0 clean, 1 drift (changed or missing baseline; anchor warnings only with --strict),
2 errors (errors outrank drift).
"""
from __future__ import annotations

import base64
import json
import os
from pathlib import Path

MARKER = ".palikkashot-report"
REPORT_JSON = "report.json"
SUMMARY_MD = "summary.md"
OWNED_SUFFIXES = (".diff.png", ".actual.png", ".actual.svg")
COMPARE_JS = Path(__file__).resolve().parent / "compare.js"
DRIFT = ("changed", "missing")


class ReportDirError(Exception):
    """The report directory holds files this tool did not create."""


# ── Report directory ────────────────────────────────────────────────────────

def prepare_report_dir(path: Path) -> None:
    """Create or clean the report dir. Only files this tool owns are removed, and only from a
    directory carrying the marker; a non-empty directory without it is refused."""
    if path.exists() and not path.is_dir():
        raise ReportDirError(f"{path} is not a directory")
    if path.is_dir() and not (path / MARKER).exists():
        if any(path.iterdir()):
            raise ReportDirError(
                f"{path} is not a Palikkashot report directory (no {MARKER} marker) and is not empty; "
                "choose another --report-dir or empty it")
    path.mkdir(parents=True, exist_ok=True)
    (path / MARKER).write_text("Created by palikkashot_run.py --compare; owned files are replaced on each run.\n",
                               encoding="utf-8")
    for name in (REPORT_JSON, SUMMARY_MD):
        (path / name).unlink(missing_ok=True)
    for f in path.rglob("*"):
        if f.is_file() and not f.is_symlink() and f.name.endswith(OWNED_SUFFIXES):
            f.unlink()


# ── Pure helpers ────────────────────────────────────────────────────────────

def rel_name(image: Path, root: Path) -> str:
    """Report name of an image: its path below the common root, without the extension."""
    try:
        rel = image.relative_to(root)
    except ValueError:
        rel = Path(image.name)
    return rel.with_suffix("").as_posix()


def common_root(images: list[Path]) -> Path:
    parents = [str(p.resolve().parent) for p in images]
    return Path(os.path.commonpath(parents)) if parents else Path.cwd()


def classify(cmp: dict, threshold: float) -> str:
    if list(cmp["aSize"]) != list(cmp["bSize"]):
        return "changed"
    ratio = cmp["diffPixels"] / cmp["totalPixels"] if cmp["totalPixels"] else 0.0
    return "changed" if ratio > threshold else "unchanged"


def exit_code(results: list[dict], strict: bool, update: bool) -> int:
    if any(r["status"] == "error" for r in results):
        return 2
    if strict and any(r.get("warnings") for r in results):
        return 1
    if not update and any(r["status"] in DRIFT for r in results):
        return 1
    return 0


def totals(results: list[dict]) -> dict:
    t = {k: sum(1 for r in results if r["status"] == k) for k in ("unchanged", "changed", "missing", "error")}
    t["warnings"] = sum(len(r.get("warnings") or []) for r in results)
    return t


def _fmt_size(size) -> str:
    return f"{size[0]}x{size[1]}" if size else "—"


def _fmt_ratio(r: dict) -> str:
    return f"{r['diffRatio'] * 100:.2f}%" if r.get("diffRatio") is not None else "—"


def recipe_label(r: dict) -> str:
    """The recipe of a result, with its variant (`shot.recipe.json [fi, dark]`) when the recipe has several."""
    v = r.get("variant")
    return f"{r['recipe']} [{v['label']}]" if v else r["recipe"]


def console_line(r: dict) -> str:
    line = f"{r['status'].upper():9} {recipe_label(r)}"
    if r["status"] == "changed":
        line += f"  {_fmt_ratio(r)}"
        if r.get("baselineSize") != r.get("actualSize"):
            line += f"  {_fmt_size(r.get('baselineSize'))}→{_fmt_size(r.get('actualSize'))}"
    if r.get("updated"):
        line += "  (updated)"
    if r.get("warnings"):
        line += f"  [{len(r['warnings'])} warning(s)]"
    if r.get("error"):
        line += f"  {r['error']}"
    return line


def markdown_summary(report: dict) -> str:
    t = report["totals"]
    n = sum(t[k] for k in ("unchanged", "changed", "missing", "error"))
    out = ["### Palikkashot screenshot check", ""]
    if not (t["changed"] or t["missing"] or t["error"] or t["warnings"]):
        out.append(f"All {n} screenshots unchanged.")
        return "\n".join(out) + "\n"
    parts = [f"{t[k]} {k}" for k in ("changed", "missing", "error") if t[k]]
    parts.append(f"{t['unchanged']} unchanged")
    if t["warnings"]:
        parts.append(f"{t['warnings']} anchor warning(s)")
    out.append(" · ".join(parts) + ("  (baselines updated)" if report.get("updated") else ""))
    out += ["", "| Status | Recipe | Diff | Size | Warnings |", "|---|---|---|---|---|"]
    for r in report["results"]:
        if r["status"] == "unchanged" and not r.get("warnings"):
            continue
        size = _fmt_size(r.get("actualSize"))
        if r.get("baselineSize") and r.get("baselineSize") != r.get("actualSize"):
            size = f"{_fmt_size(r['baselineSize'])} → {size}"
        status = r["status"] + (" (updated)" if r.get("updated") else "")
        v = f" [{r['variant']['label']}]" if r.get("variant") else ""
        out.append(f"| {status} | `{r['recipe']}`{v} | {_fmt_ratio(r)} | {size} | {len(r.get('warnings') or [])} |")
    notes = [(r["recipe"] + (f"` [{r['variant']['label']}]" if r.get("variant") else "`"), m) for r in report["results"] for m in ([r["error"]] if r.get("error") else []) + (r.get("warnings") or [])]
    if notes:
        out += ["", "<details><summary>Errors and warnings</summary>", ""]
        out += [f"- `{rec}: {m}" for rec, m in notes]
        out += ["", "</details>"]
    if (t["changed"] or t["missing"]) and not report.get("updated"):
        out += ["", "Review the `*.diff.png` and `*.actual.png` files in the report directory; accept the new "
                    "images with `--update` (e.g. `make shots-check R=docs/shots ARGS=--update`)."]
    return "\n".join(out) + "\n"


def write_report(report: dict, report_dir: Path) -> str:
    (report_dir / REPORT_JSON).write_text(json.dumps(report, indent=2), encoding="utf-8")
    md = markdown_summary(report)
    (report_dir / SUMMARY_MD).write_text(md, encoding="utf-8")
    step = os.environ.get("GITHUB_STEP_SUMMARY")
    if step:
        with open(step, "a", encoding="utf-8") as fh:
            fh.write(md)
    return md


# ── Comparison in Chromium ──────────────────────────────────────────────────

def mime_for(path: Path) -> str:
    return "image/svg+xml" if path.suffix.lower() == ".svg" else "image/png"


def data_url(data: bytes, mime: str) -> str:
    return f"data:{mime};base64,{base64.b64encode(data).decode()}"


def png_size(data: bytes):
    if data[:8] == b"\x89PNG\r\n\x1a\n" and data[12:16] == b"IHDR":
        return [int.from_bytes(data[16:20], "big"), int.from_bytes(data[20:24], "big")]
    return None


class Comparator:
    """One reusable blank page with compare.js loaded."""

    def __init__(self, browser):
        self.page = browser.new_page()
        self.page.add_script_tag(path=str(COMPARE_JS))

    def compare(self, baseline: bytes, actual: bytes, mime: str, tolerance: int, want_diff: bool = True) -> dict:
        if baseline == actual and png_size(actual):
            size = png_size(actual)
            return {"diffPixels": 0, "totalPixels": size[0] * size[1], "bbox": None, "aSize": size, "bSize": size,
                    "diffDataUrl": None}
        return self.page.evaluate(
            "([a, b, o]) => PalikkashotDiff.compare(a, b, o)",
            [data_url(baseline, mime), data_url(actual, mime), {"tolerance": tolerance, "wantDiff": want_diff}])

    def close(self):
        self.page.close()


def check_one(comparator: Comparator | None, *, recipe: Path, image: Path, actual: bytes | None, warnings: list[str],
              error: str | None, args, report_dir: Path, root: Path, variant: dict | None = None) -> dict:
    """Compare one rendered recipe (in one variant) with its baseline, write review images and, with --update,
    the baseline. `variant` ({scheme, lang, suffix, label}) is None for recipes without variants."""
    name = rel_name(image.resolve(), root)
    res = {"recipe": str(recipe), "variant": variant, "image": str(image), "status": "error", "diffPixels": None, "totalPixels": None,
           "diffRatio": None, "baselineSize": None, "actualSize": None, "bbox": None, "warnings": list(warnings),
           "error": error, "diff": None, "actual": None, "updated": False}
    if error is not None or actual is None:
        res["error"] = ((error or "").strip().splitlines() or ["render failed"])[0]
        return res
    mime = mime_for(image)
    actual_ext = ".actual.svg" if mime == "image/svg+xml" else ".actual.png"

    def save_actual():
        out = report_dir / f"{name}{actual_ext}"
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_bytes(actual)
        res["actual"] = out.relative_to(report_dir).as_posix()

    if not image.exists():
        res["status"] = "missing"
        res["actualSize"] = png_size(actual)
        save_actual()
    else:
        try:
            cmp = comparator.compare(image.read_bytes(), actual, mime, args.channel_tolerance)
        except Exception as err:  # noqa: BLE001 - unreadable baseline, oversized image, ...
            res["error"] = f"compare failed: {(str(err).strip().splitlines() or [type(err).__name__])[0]}"
            return res
        res.update(diffPixels=cmp["diffPixels"], totalPixels=cmp["totalPixels"],
                   diffRatio=round(cmp["diffPixels"] / cmp["totalPixels"], 6) if cmp["totalPixels"] else 0.0,
                   baselineSize=list(cmp["aSize"]), actualSize=list(cmp["bSize"]), bbox=cmp["bbox"])
        res["status"] = classify(cmp, args.threshold)
        if res["status"] == "changed":
            save_actual()
            if cmp.get("diffDataUrl"):
                out = report_dir / f"{name}.diff.png"
                out.parent.mkdir(parents=True, exist_ok=True)
                out.write_bytes(base64.b64decode(cmp["diffDataUrl"].split(",", 1)[1]))
                res["diff"] = out.relative_to(report_dir).as_posix()
    if args.update and res["status"] in DRIFT:
        image.parent.mkdir(parents=True, exist_ok=True)
        image.write_bytes(actual)
        res["updated"] = True
    return res


def build_report(results: list[dict], args) -> dict:
    code = exit_code(results, args.strict, args.update)
    return {"version": 2, "threshold": args.threshold, "channelTolerance": args.channel_tolerance,
            "strict": bool(args.strict), "updated": any(r["updated"] for r in results), "exitCode": code,
            "totals": totals(results), "results": results}
