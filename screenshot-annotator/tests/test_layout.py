"""Repository invariants that need no browser: one script list, scoped stage CSS."""
import re
import sys
import unittest

from helpers import CONTENT_FILES, ENGINE_FILES, ROOT, UI_FILES

sys.path.insert(0, str(ROOT / "runner"))
import palikkashot_run  # noqa: E402


def css_rules(css: str) -> list[str]:
    """Selectors of every style rule (nested @media blocks included)."""
    out, depth, buf, stack = [], 0, "", []
    for ch in css:
        if ch == "{":
            head = buf.strip()
            stack.append(head.startswith("@"))
            if not head.startswith("@"):
                out.append(head)
            buf = ""
        elif ch == "}":
            stack.pop()
            buf = ""
        elif ch == ";" and (not stack or stack[-1]):
            buf = ""
        else:
            buf += ch
    return out


class LayoutTest(unittest.TestCase):
    def test_one_content_script_list(self):
        for f in CONTENT_FILES:
            self.assertTrue((ROOT / f).is_file(), f"listed but missing: {f}")
        listed = set(CONTENT_FILES)
        # The image editor's drop-zone script runs only in editor.html and demo/image.html, never in a page.
        page_only = {"ui/editor.js"}
        self.assertTrue(page_only.isdisjoint(listed))
        for sub in ("engine", "ui"):
            for path in sorted((ROOT / sub).glob("*.js")):
                if f"{sub}/{path.name}" in page_only:
                    continue
                self.assertIn(f"{sub}/{path.name}", listed, f"{sub}/{path.name} is not in background.js CONTENT_FILES")
        self.assertEqual(palikkashot_run.ENGINE, ENGINE_FILES)
        self.assertEqual(CONTENT_FILES[-1], "ui/main.js")
        self.assertLess(CONTENT_FILES.index("ui/styles.js"), CONTENT_FILES.index("ui/stage.js"))
        self.assertNotIn("ui/main.js", UI_FILES)

    def test_stage_css_never_uses_bare_or_universal_selectors(self):
        # The cloned page lives in the same shadow root: every rule must be scoped to our classes.
        src = (ROOT / "ui" / "styles.js").read_text(encoding="utf-8")
        m = re.search(r"const CSS = `(.*?)`;", src, re.S)
        self.assertIsNotNone(m)
        css = re.sub(r"\$\{[^}]*\}", "x", m.group(1))
        css = re.sub(r"/\*.*?\*/", "", css, flags=re.S)
        selectors = [s.strip() for rule in css_rules(css) for s in rule.split(",")]
        self.assertGreater(len(selectors), 50)
        for sel in selectors:
            self.assertRegex(sel, r"^(\.ps-|:host)", f"unscoped selector: {sel!r}")


if __name__ == "__main__":
    unittest.main()
