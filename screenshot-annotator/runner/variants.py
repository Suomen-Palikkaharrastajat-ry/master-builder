"""Variants for the headless runner: several images (colour scheme × language) from one recipe.

A recipe may declare which variants it wants:

    "variants": {
      "schemes": ["light", "dark"],          # prefers-color-scheme to emulate
      "langs": ["en", "fi"],                 # languages to render
      "defaultLang": "en",                   # the language the recipe was recorded in (default: first of langs)
      "lang": {"mode": "query", "param": "lang"},   # how a language is reached: query | path | subdomain | locale
      "setup": {"dark": [{"localStorage": "theme", "value": "dark"}, {"htmlClass": "dark"}]}
    }

Setup steps are a closed, declarative vocabulary (storage keys, cookies, a class or an attribute on <html>):
nothing in a recipe is ever executed. The CLI may replace `schemes` and `langs` (see palikkashot_run.py).

File names: `name[.<lang>][.<scheme>].<fmt>`. The language part is left out for the default language and the
scheme part for light, so a recipe without variants still writes `name.png`.

Standard library only and browser-free, so everything here is unit-tested directly.
"""
from __future__ import annotations

import re
from dataclasses import dataclass
from pathlib import Path
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

SCHEMES = ("light", "dark")
LANG_RE = re.compile(r"^[a-z]{2,3}(-[A-Z]{2})?$")
LANG_MODES = ("query", "path", "subdomain", "locale")
PARAM_RE = re.compile(r"^[A-Za-z0-9_-]{1,32}$")
CLASS_RE = re.compile(r"^[A-Za-z0-9_-]{1,64}$")
ATTR_RE = re.compile(r"^[a-z][a-z0-9-]{0,63}$")
# Attributes that load, navigate or style: never set from a recipe (on* handlers are refused separately).
BLOCKED_ATTRS = {"style", "src", "href", "srcdoc", "action", "formaction", "srcset", "poster", "background"}
# action → does it take a "value"?
SETUP_ACTIONS = {"localStorage": True, "sessionStorage": True, "cookie": True, "htmlClass": False, "htmlAttr": True}
VARIANT_KEYS = {"schemes", "langs", "defaultLang", "lang", "setup"}
LANG_KEYS = {"mode", "param", "prefixDefault", "urls"}
MAX_STEPS = 16
MAX_KEY = 128
MAX_VALUE = 1024
DEFAULT_MAX_VARIANTS = 8


class VariantError(ValueError):
    """A recipe's variants (or the CLI's) cannot be rendered."""


@dataclass(frozen=True)
class Variant:
    scheme: str = "light"
    lang: str | None = None
    default_lang: str | None = None

    @property
    def suffix(self) -> str:
        out = ""
        if self.lang and self.lang != self.default_lang:
            out += f".{self.lang}"
        if self.scheme != "light":
            out += f".{self.scheme}"
        return out

    @property
    def label(self) -> str:
        return ", ".join(p for p in (self.lang, self.scheme) if p)

    def as_dict(self) -> dict:
        return {"scheme": self.scheme, "lang": self.lang, "suffix": self.suffix, "label": self.label}


# ── Validation ──────────────────────────────────────────────────────────────

def _str(v, path: str, limit: int) -> str:
    if not isinstance(v, str) or not v or len(v) > limit:
        raise VariantError(f"{path}: must be a non-empty string of at most {limit} characters")
    return v


def _list(v, path: str, kind: str) -> list[str]:
    if not isinstance(v, list) or not v:
        raise VariantError(f"{path}: must be a non-empty list")
    return [check_item(x, f"{path}[{i}]", kind) for i, x in enumerate(v)]


def check_item(v, path: str, kind: str) -> str:
    if kind == "scheme":
        if v not in SCHEMES:
            raise VariantError(f"{path}: {v!r} is not a colour scheme ({', '.join(SCHEMES)})")
    elif not isinstance(v, str) or not LANG_RE.match(v):
        raise VariantError(f"{path}: {v!r} is not a language code like en, fi or pt-BR")
    return v


def _step(s, path: str) -> dict:
    if not isinstance(s, dict):
        raise VariantError(f"{path}: must be an object")
    actions = [k for k in s if k in SETUP_ACTIONS]
    if len(actions) != 1:
        raise VariantError(f"{path}: needs exactly one of {', '.join(SETUP_ACTIONS)}")
    action = actions[0]
    extra = set(s) - {action, "value"}
    if extra:
        raise VariantError(f"{path}: unknown key(s) {', '.join(sorted(extra))}")
    out = {action: _str(s[action], f"{path}.{action}", MAX_KEY)}
    if SETUP_ACTIONS[action]:
        if not isinstance(s.get("value"), str) or len(s["value"]) > MAX_VALUE:
            raise VariantError(f"{path}.value: must be a string of at most {MAX_VALUE} characters")
        out["value"] = s["value"]
    elif "value" in s:
        raise VariantError(f"{path}.value: {action} takes no value")
    if action == "htmlClass" and not CLASS_RE.match(out[action]):
        raise VariantError(f"{path}.htmlClass: {out[action]!r} is not a plain class name")
    if action == "htmlAttr":
        name = out[action]
        if not ATTR_RE.match(name) or name.startswith("on") or name in BLOCKED_ATTRS:
            raise VariantError(f"{path}.htmlAttr: {name!r} cannot be set (event handlers, style, src and links are refused)")
    if action == "cookie" and not re.match(r"^[A-Za-z0-9_.-]+$", out[action]):
        raise VariantError(f"{path}.cookie: {out[action]!r} is not a plain cookie name")
    return out


def config(recipe: dict) -> dict:
    """The recipe's validated variants config: {schemes, langs, default_lang, lang, setup}. Raises VariantError."""
    raw = recipe.get("variants")
    cfg = {"schemes": None, "langs": None, "default_lang": None, "lang": None, "setup": {}}
    if raw is None:
        return cfg
    if not isinstance(raw, dict):
        raise VariantError("variants: must be an object")
    unknown = set(raw) - VARIANT_KEYS
    if unknown:
        raise VariantError(f"variants: unknown key(s) {', '.join(sorted(unknown))}")
    if "schemes" in raw:
        cfg["schemes"] = _list(raw["schemes"], "variants.schemes", "scheme")
    if "langs" in raw:
        cfg["langs"] = _list(raw["langs"], "variants.langs", "lang")
    if "defaultLang" in raw:
        cfg["default_lang"] = check_item(raw["defaultLang"], "variants.defaultLang", "lang")
    elif cfg["langs"]:
        cfg["default_lang"] = cfg["langs"][0]
    if "lang" in raw:
        lang = raw["lang"]
        if not isinstance(lang, dict):
            raise VariantError("variants.lang: must be an object")
        unknown = set(lang) - LANG_KEYS
        if unknown:
            raise VariantError(f"variants.lang: unknown key(s) {', '.join(sorted(unknown))}")
        mode = lang.get("mode", "query")
        if mode not in LANG_MODES:
            raise VariantError(f"variants.lang.mode: {mode!r} must be one of {', '.join(LANG_MODES)}")
        param = lang.get("param", "lang")
        if not isinstance(param, str) or not PARAM_RE.match(param):
            raise VariantError(f"variants.lang.param: {param!r} is not a plain parameter name")
        prefix = lang.get("prefixDefault", True)
        if not isinstance(prefix, bool):
            raise VariantError("variants.lang.prefixDefault: must be true or false")
        urls = lang.get("urls", {})
        if not isinstance(urls, dict):
            raise VariantError("variants.lang.urls: must be an object")
        for k, u in urls.items():
            check_item(k, f"variants.lang.urls.{k}", "lang")
            if not isinstance(u, str) or not u.startswith(("http://", "https://")):
                raise VariantError(f"variants.lang.urls.{k}: must be an http(s) URL")
        cfg["lang"] = {"mode": mode, "param": param, "prefixDefault": prefix, "urls": dict(urls)}
        if not cfg["default_lang"]:
            raise VariantError("variants.lang needs variants.defaultLang (or variants.langs)")
    if "setup" in raw:
        setup = raw["setup"]
        if not isinstance(setup, dict):
            raise VariantError("variants.setup: must be an object")
        for key, steps in setup.items():
            if key not in SCHEMES and not LANG_RE.match(str(key)):
                raise VariantError(f"variants.setup.{key}: keys are colour schemes or language codes")
            if not isinstance(steps, list) or len(steps) > MAX_STEPS:
                raise VariantError(f"variants.setup.{key}: must be a list of at most {MAX_STEPS} steps")
            cfg["setup"][key] = [_step(s, f"variants.setup.{key}[{i}]") for i, s in enumerate(steps)]
    return cfg


def parse_cli_list(value: str | None, kind: str) -> list[str] | None:
    """`--schemes light,dark` / `--langs en,fi` → list (None when the flag is not given)."""
    if value is None:
        return None
    items = [x.strip() for x in value.split(",") if x.strip()]
    if not items:
        raise VariantError(f"--{kind}s: empty list")
    return [check_item(x, f"--{kind}s", kind) for x in items]


# ── Matrix ──────────────────────────────────────────────────────────────────

def expand(recipe: dict, schemes: list[str] | None = None, langs: list[str] | None = None,
           no_variants: bool = False, max_variants: int = DEFAULT_MAX_VARIANTS) -> list[Variant]:
    """Variants to render for a recipe. Per axis the CLI list replaces the recipe's, which replaces the default
    (light; the default language). --no-variants renders only the default variant. Raises VariantError."""
    cfg = config(recipe)
    default = cfg["default_lang"]
    if no_variants:
        return [Variant("light", default, default)]
    s_list = schemes or cfg["schemes"] or ["light"]
    l_list = langs or cfg["langs"] or [default]
    if langs and any(lang != default for lang in langs) and cfg["lang"] is None:
        other = next(lang for lang in langs if lang != default)
        raise VariantError(f"recipe has no variants.lang; cannot render {other}")
    out: list[Variant] = []
    for lang in dict.fromkeys(l_list):
        for scheme in dict.fromkeys(s_list):
            out.append(Variant(scheme, lang, default))
    if len(out) > max_variants:
        raise VariantError(f"{len(out)} variants exceed --max-variants {max_variants}")
    return out


def output_name(recipe_path: Path, variant: Variant, fmt: str) -> str:
    stem = recipe_path.name.removesuffix(".recipe.json").removesuffix(".json")
    return f"{stem}{variant.suffix}.{fmt}"


def has_variants(recipe: dict) -> bool:
    return isinstance(recipe.get("variants"), dict)


# ── URLs and setup ──────────────────────────────────────────────────────────

def lang_url(url: str, lang_cfg: dict | None, lang: str | None, default_lang: str | None) -> str:
    """The recorded URL rewritten for `lang`. The default language keeps the recorded URL."""
    if not lang or not lang_cfg or lang == default_lang:
        return url
    if lang in lang_cfg.get("urls", {}):
        return lang_cfg["urls"][lang]
    mode = lang_cfg["mode"]
    u = urlsplit(url)
    if mode == "locale":
        return url
    if mode == "query":
        q = [(k, v) for k, v in parse_qsl(u.query, keep_blank_values=True) if k != lang_cfg["param"]]
        q.append((lang_cfg["param"], lang))
        return urlunsplit((u.scheme, u.netloc, u.path, urlencode(q), u.fragment))
    if mode == "path":
        parts = u.path.split("/")
        if default_lang in parts:
            parts[parts.index(default_lang)] = lang
            path = "/".join(parts)
        elif not lang_cfg["prefixDefault"]:
            path = f"/{lang}{u.path if u.path.startswith('/') else '/' + u.path}"
        else:
            raise VariantError(f"cannot find /{default_lang}/ in the URL path {u.path!r}")
        return urlunsplit((u.scheme, u.netloc, path, u.query, u.fragment))
    # subdomain
    host = u.hostname or ""
    port = f":{u.port}" if u.port else ""
    labels = host.split(".")
    if labels and labels[0] == default_lang:
        labels[0] = lang
    elif not lang_cfg["prefixDefault"]:
        labels.insert(0, lang)
    else:
        raise VariantError(f"cannot find the {default_lang}. subdomain in {host!r}")
    return urlunsplit((u.scheme, ".".join(labels) + port, u.path, u.query, u.fragment))


def setup_steps(cfg: dict, variant: Variant) -> list[dict]:
    """Setup steps for a variant: the language's, then the scheme's."""
    out: list[dict] = []
    if variant.lang:
        out += cfg["setup"].get(variant.lang, [])
    out += cfg["setup"].get(variant.scheme, [])
    return out


def name_only_anchors(recipe: dict) -> int:
    """Anchors with neither a test id nor an id: they rely on text, which changes between languages."""
    anchors = [k for k in recipe.get("keep") or []]
    anchors += [o.get("target") for o in recipe.get("ops") or [] if isinstance(o, dict)]
    anchors += [(a.get("anchor") or {}).get("target") for a in recipe.get("annotations") or [] if isinstance(a, dict)]
    frame = recipe.get("frame")
    if isinstance(frame, dict):
        anchors.append(frame.get("target"))
    return sum(1 for a in anchors if isinstance(a, dict) and not a.get("testId") and not a.get("id"))


def collisions(images: list[Path]) -> list[str]:
    """Output files that more than one recipe or variant would write."""
    seen: dict[Path, int] = {}
    for p in images:
        key = p.resolve()
        seen[key] = seen.get(key, 0) + 1
    return sorted(str(p) for p, n in seen.items() if n > 1)
