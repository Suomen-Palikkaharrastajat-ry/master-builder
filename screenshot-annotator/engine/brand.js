/* Palikkashot engine — brand: recolour a Scene clone to the club palette with WCAG AA text contrast.
 *
 * The snapshot inlines computed colours on every element, so the theme is a walk over inline styles: each
 * rgb()/rgba() colour (text, backgrounds, borders, shadows, gradient stops, SVG fill/stroke) maps to the
 * nearest palette colour. Greys map by lightness onto the neutral scale and colours map by hue onto the
 * accents (red → danger, orange/yellow → highlight, green → success, blue/purple/teal → brand). A contrast
 * pass then gives every text element at least 4.5:1 against its background (3:1 for large text).
 *
 * Images, canvases and photo patches are untouched. Keep elements keep their original look: their effective
 * colour and background are pinned inline first, then the walk skips them.
 */
"use strict";

(function (PS) {
  /** Design tokens (master-builder AGENTS.md): neutral scale light → dark, then the accents. */
  const PALETTE = Object.freeze({
    neutrals: ["#FFFFFF", "#F9FAFB", "#E5E7EB", "#9CA3AF", "#6B7280", "#05131D"],
    accent: "#05131D",
    highlight: "#FAC80A",
    danger: "#C91A09",
    success: "#237841",
  });
  const COLOR_RE = /^#[0-9A-Fa-f]{6}$/;
  const RGB_TOKEN = /rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)/g;
  const COLOR_PROP = /(^|-)color$|^fill$|^stroke$|shadow$|^background-image$/;
  const TEXT_SKIP = "svg title, style, script";

  // ── Colour maths ─────────────────────────────────────────────────────────

  function hexToRgb(hex) {
    const n = parseInt(hex.slice(1), 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }

  function parseColor(s) {
    if (!s) return null;
    s = String(s).trim();
    if (/^#[0-9a-f]{6}$/i.test(s)) return [...hexToRgb(s), 1];
    if (/^#[0-9a-f]{3}$/i.test(s)) return [...hexToRgb(`#${s[1]}${s[1]}${s[2]}${s[2]}${s[3]}${s[3]}`), 1];
    RGB_TOKEN.lastIndex = 0;
    const m = RGB_TOKEN.exec(s);
    RGB_TOKEN.lastIndex = 0;
    if (!m) return null;
    const a = m[4] === undefined ? 1 : m[4].endsWith("%") ? parseFloat(m[4]) / 100 : Number(m[4]);
    return [Number(m[1]), Number(m[2]), Number(m[3]), a];
  }

  const lin = (c) => { c /= 255; return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); };

  /** OKLab lightness, chroma and hue (degrees). */
  function oklch([r, g, b]) {
    const R = lin(r), G = lin(g), B = lin(b);
    const l = Math.cbrt(0.4122214708 * R + 0.5363325363 * G + 0.0514459929 * B);
    const m = Math.cbrt(0.2119034982 * R + 0.6806995451 * G + 0.1073969566 * B);
    const s = Math.cbrt(0.0883024619 * R + 0.2817188376 * G + 0.6299787005 * B);
    const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
    const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
    const Bb = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
    const C = Math.hypot(A, Bb);
    let H = (Math.atan2(Bb, A) * 180) / Math.PI;
    if (H < 0) H += 360;
    return { L, C, H };
  }

  function luminance([r, g, b]) {
    return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
  }

  /** WCAG 2 contrast ratio of two opaque colours. */
  function contrast(a, b) {
    const x = luminance(a), y = luminance(b);
    return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
  }

  /** `top` (with alpha) over opaque `bottom`. */
  function over(top, bottom) {
    const a = top[3] ?? 1;
    return [0, 1, 2].map((i) => top[i] * a + bottom[i] * (1 - a)).concat([1]);
  }

  const css = ([r, g, b, a = 1]) => (a >= 1 ? `rgb(${Math.round(r)}, ${Math.round(g)}, ${Math.round(b)})` :
    `rgba(${Math.round(r)}, ${Math.round(g)}, ${Math.round(b)}, ${Number(a.toFixed(3))})`);

  // ── Palette ──────────────────────────────────────────────────────────────

  /** A validated palette (falls back to the tokens for anything missing or malformed). */
  function palette(p) {
    const ok = (c) => typeof c === "string" && COLOR_RE.test(c);
    const out = { ...PALETTE, neutrals: PALETTE.neutrals.slice() };
    if (!p || typeof p !== "object") return out;
    if (Array.isArray(p.neutrals) && p.neutrals.length >= 2 && p.neutrals.length <= 8 && p.neutrals.every(ok)) {
      out.neutrals = p.neutrals.map((c) => c.toUpperCase());
    }
    for (const k of ["accent", "highlight", "danger", "success"]) if (ok(p[k])) out[k] = p[k].toUpperCase();
    return out;
  }

  function prepared(p) {
    const pal = palette(p);
    const rgb = (hex) => hexToRgb(hex);
    return {
      pal,
      neutrals: pal.neutrals.map((hex) => ({ hex, rgb: rgb(hex), L: oklch(rgb(hex)).L })),
      accent: rgb(pal.accent), highlight: rgb(pal.highlight), danger: rgb(pal.danger), success: rgb(pal.success),
      all: new Set([...pal.neutrals, pal.accent, pal.highlight, pal.danger, pal.success]),
    };
  }

  function nearestNeutral(P, L, only) {
    let best = null;
    for (const n of only || P.neutrals) if (!best || Math.abs(n.L - L) < Math.abs(best.L - L)) best = n;
    return best.rgb;
  }

  /** Map one colour [r,g,b,a] to the palette (alpha kept). */
  function mapRgb(c, P) {
    const { L, C, H } = oklch(c);
    let rgb;
    if (C < 0.04 || L < 0.2) rgb = nearestNeutral(P, L);
    else if (L > 0.86 && !(H >= 60 && H < 125)) rgb = nearestNeutral(P, L, P.neutrals.filter((n) => n.L > 0.85));
    else if (H < 45 || H >= 345) rgb = P.danger;
    else if (H < 125) rgb = P.highlight;
    else if (H < 175) rgb = P.success;
    else rgb = P.accent;
    return [...rgb, c[3] ?? 1];
  }

  /** Map a colour string (hex or rgb[a]) to the palette, as a CSS colour; null when it cannot be parsed. */
  function mapColor(s, p) {
    const c = parseColor(s);
    return c ? css(mapRgb(c, p && p.neutrals ? p : prepared(p))) : null;
  }

  /** Every rgb()/rgba() token in a CSS value (shadows, gradients, borders) mapped. */
  function mapValue(v, P) {
    if (!v || /url\(/i.test(v)) return v;
    return v.replace(RGB_TOKEN, (tok) => css(mapRgb(parseColor(tok), P)));
  }

  // ── DOM ──────────────────────────────────────────────────────────────────

  function inlineChain(el, prop, stop) {
    for (let e = el; e && e !== stop; e = e.parentElement) {
      const v = e.style && e.style.getPropertyValue(prop);
      if (v) return v;
    }
    if (stop && stop.style) return stop.style.getPropertyValue(prop) || "";
    return "";
  }

  /** Effective opaque background behind `el`: background colours composited from the root down. */
  function backgroundOf(el, root, memo) {
    if (memo && memo.has(el)) return memo.get(el);
    const own = parseColor(el.style && el.style.getPropertyValue("background-color"));
    let base;
    if (el === root || !el.parentElement) base = [255, 255, 255, 1];
    else base = backgroundOf(el.parentElement, root, memo);
    let out = base;
    if (own && own[3] > 0) out = over(own, base);
    else {
      // A gradient with no background colour: its first stop stands in for the background.
      const img = el.style && el.style.getPropertyValue("background-image");
      const stop = img && !/url\(/i.test(img) ? parseColor(img) : null;
      if (stop && stop[3] > 0) out = over(stop, base);
    }
    if (memo) memo.set(el, out);
    return out;
  }

  function fontInfo(el, root) {
    const size = parseFloat(inlineChain(el, "font-size", root)) || 16;
    const w = inlineChain(el, "font-weight", root);
    const weight = w === "bold" ? 700 : parseFloat(w) || 400;
    return { size, weight };
  }

  function isLarge(f) {
    return f.size >= 24 || (f.size >= 18.66 && f.weight >= 700);
  }

  /**
   * Recolour `root` (a clone) in place. isKept(node) → true for Keep subtrees; keepEls are their roots.
   * opts.palette: { neutrals, accent, highlight, danger, success } (#RRGGBB; defaults to the tokens).
   */
  function apply(root, isKept, keepEls = [], opts = {}) {
    const P = prepared(opts.palette);
    // 1. Pin the Keep elements' effective colours so the page behind them can change.
    const memo0 = new Map();
    for (const k of keepEls) {
      const bg = backgroundOf(k, root, memo0);
      const fg = parseColor(inlineChain(k, "color", root)) || [0, 0, 0, 1];
      k.style.setProperty("color", css(fg));
      const own = parseColor(k.style.getPropertyValue("background-color"));
      if (!own || own[3] === 0) k.style.setProperty("background-color", css(bg));
    }
    // 2. Remap every inline colour outside Keep. Text with no inline colour inherits black: make it explicit.
    if (!root.style.getPropertyValue("color")) root.style.setProperty("color", "rgb(0, 0, 0)");
    const els = [root, ...root.querySelectorAll("*")];
    for (const el of els) {
      // Images keep their pixels (url() values are never touched); their border colours are mapped like any other.
      if (isKept(el) || !el.style) continue;
      for (const prop of Array.from(el.style)) {
        if (!COLOR_PROP.test(prop)) continue;
        const v = el.style.getPropertyValue(prop);
        const nv = mapValue(v, P);
        if (nv !== v) el.style.setProperty(prop, nv, el.style.getPropertyPriority(prop));
      }
      for (const attr of ["fill", "stroke", "stop-color"]) {
        const v = el.getAttribute(attr);
        if (!v) continue;
        const c = parseColor(v);
        if (c) el.setAttribute(attr, css(mapRgb(c, P)));
      }
    }
    // 3. Contrast: every text-owning element (and form field) reaches AA against its background.
    const memo = new Map();
    const owners = new Set();
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let n;
    while ((n = walker.nextNode())) {
      const p = n.parentElement;
      if (!p || !n.nodeValue.trim() || p.closest(TEXT_SKIP) || p.closest("svg")) continue;
      owners.add(p);
    }
    for (const f of root.querySelectorAll("input, textarea")) owners.add(f);
    for (const el of owners) {
      if (isKept(el)) continue;
      fixContrast(el, root, P, memo);
    }
    return root;
  }

  function fixContrast(el, root, P, memo) {
    const fgRaw = parseColor(inlineChain(el, "-webkit-text-fill-color", root)) || parseColor(inlineChain(el, "color", root)) || [0, 0, 0, 1];
    if (fgRaw[3] === 0) return; // transparent text (skeleton bars, hidden labels)
    const bg = backgroundOf(el, root, memo);
    const fg = over(fgRaw, bg);
    const need = isLarge(fontInfo(el, root)) ? 3 : 4.5;
    if (contrast(fg, bg) >= need - 1e-6) return;
    const L = oklch(fg).L;
    const cands = P.neutrals.slice().sort((a, b) => Math.abs(a.L - L) - Math.abs(b.L - L));
    let pick = cands.find((c) => contrast(c.rgb, bg) >= need);
    if (!pick) pick = cands.reduce((best, c) => (contrast(c.rgb, bg) > contrast(best.rgb, bg) ? c : best));
    el.style.setProperty("color", css(pick.rgb));
    if (el.style.getPropertyValue("-webkit-text-fill-color") || inlineChain(el, "-webkit-text-fill-color", root)) {
      el.style.setProperty("-webkit-text-fill-color", css(pick.rgb));
    }
  }

  PS.brand = { PALETTE, palette, parseColor, mapColor, mapValue, contrast, oklch, backgroundOf, apply, isLarge, fontInfo, over };
})((globalThis.Palikkashot = globalThis.Palikkashot || {}));
