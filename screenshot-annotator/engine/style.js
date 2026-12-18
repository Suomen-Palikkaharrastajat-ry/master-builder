/* Palikkashot engine — style: team style files and setups (one-click presets).
 *
 * A style file is plain JSON a team keeps in a repo: a colour palette, annotation defaults, the frame
 * style, the legend and shared setups. It is only ever JSON.parse'd and validated against a fixed schema:
 * unknown keys are warnings (and dropped), anything malformed (bad colours, out-of-range numbers, wrong
 * types) is an error that rejects the whole file. Nothing from it is executed, and colours must be
 * #RRGGBB, so values are safe to put into SVG and CSS.
 *
 * Precedence when a style restyles a recipe (applyToRecipe):
 *   complement (default): values written in the recipe win; the style fills only keys the recipe leaves
 *     out (an explicit null, such as frameStyle: null for "no border", is a value).
 *   override: the style wins for appearance only (colours, stroke width, callout and text size, text
 *     background, inset shape and connector, frameStyle, scale, legend).
 *   Never touched in either mode: geometry, text, numbers, labels, anchors, the frame region, filters,
 *   ops, and the redaction style (a style can never weaken a redaction). A style's `neutral.date` (Neutral
 *   data's base date) and `theme` (the Brand colours palette) fill options.neutral.date / options.brand.palette
 *   the same way; they only matter when the recipe has those filters on.
 *
 * A setup is a complete output + style setup: frame, scale, border, legend and filters, plus an optional
 * follow-up tool ("then"). presetPatch turns one into a state patch.
 */
"use strict";

(function (PS) {
  const FORMAT = 1;
  const MAX_BYTES = 64 * 1024;
  const COLOR_RE = /^#[0-9A-Fa-f]{6}$/;
  const FORBIDDEN = new Set(["__proto__", "constructor", "prototype"]);
  const FRAME_STYLES = {
    shadow: { padding: 24, radius: 10, shadow: true, background: "#F3F4F6" },
    transparent: { padding: 24, radius: 10, shadow: true, background: "transparent" },
  };
  const THEN = ["frame-element", "keep", "callout"];
  const BUILTIN_PRESETS = [
    { id: "hero", name: "Doc hero shot", hint: "1280×800 frame, 2×, padded shadow border",
      frame: { w: 1280, h: 800 }, scale: 2, frameStyle: "shadow", legend: false, filters: [], keepHeadings: false },
    { id: "detail", name: "Inline detail", hint: "Click an element: framed with padding, 2×, no border",
      frame: "element", pad: 12, scale: 2, frameStyle: null, legend: false, filters: [], keepHeadings: false, then: "frame-element" },
    { id: "wireframe", name: "Wireframe overview", hint: "Wireframe filter, then click what stays detailed",
      frame: "viewport", scale: 1, frameStyle: "shadow", legend: false, filters: ["wireframe"], keepHeadings: false, then: "keep" },
    { id: "steps", name: "Labelled steps", hint: "Numbered steps with a legend, 2×, shadow border",
      frame: "viewport", scale: 2, frameStyle: "shadow", legend: true, filters: [], keepHeadings: false, then: "callout" },
  ];

  const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

  /** Collects errors and warnings with JSON paths. */
  function checker() {
    const errors = [], warnings = [];
    const c = {
      errors, warnings,
      err: (path, msg) => { errors.push(`${path}: ${msg}`); },
      warn: (path, msg) => { warnings.push(`${path}: ${msg}`); },
      /** Only known keys of obj (unknown ones are warned about). */
      keys(obj, path, known) {
        const out = [];
        for (const k of Object.keys(obj)) {
          if (FORBIDDEN.has(k)) { c.warn(`${path}.${k}`, "ignored"); continue; }
          if (!known.includes(k)) { c.warn(`${path}.${k}`, "unknown key, ignored"); continue; }
          out.push(k);
        }
        return out;
      },
      color(v, path, allowNull = false) {
        if (allowNull && v === null) return null;
        if (typeof v === "string" && COLOR_RE.test(v)) return v.toUpperCase();
        c.err(path, `${JSON.stringify(v)} is not a #RRGGBB colour`);
        return undefined;
      },
      num(v, path, min, max, int = false) {
        if (typeof v !== "number" || !Number.isFinite(v) || v < min || v > max || (int && !Number.isInteger(v))) {
          c.err(path, `${JSON.stringify(v)} must be ${int ? "an integer" : "a number"} from ${min} to ${max}`);
          return undefined;
        }
        return v;
      },
      bool(v, path) {
        if (typeof v !== "boolean") { c.err(path, "must be true or false"); return undefined; }
        return v;
      },
      oneOf(v, path, list) {
        if (!list.includes(v)) { c.err(path, `${JSON.stringify(v)} must be one of ${list.join(", ")}`); return undefined; }
        return v;
      },
      str(v, path, max) {
        if (typeof v !== "string" || !v.trim() || v.length > max) { c.err(path, `must be a non-empty text of at most ${max} characters`); return undefined; }
        return v.trim();
      },
    };
    return c;
  }

  function set(out, key, v) {
    if (v !== undefined) out[key] = v;
  }

  /** frameStyle: null, "none", "shadow", "transparent" or { padding, radius, shadow, background, border }. */
  function checkFrameStyle(v, path, c) {
    if (v === null || v === "none") return null;
    if (typeof v === "string") return c.oneOf(v, path, ["none", "shadow", "transparent"]);
    if (!isObj(v)) { c.err(path, "must be none, shadow, transparent or an object"); return undefined; }
    const out = {};
    for (const k of c.keys(v, path, ["padding", "radius", "shadow", "background", "border"])) {
      const p = `${path}.${k}`;
      if (k === "padding") set(out, k, c.num(v[k], p, 0, 128));
      else if (k === "radius") set(out, k, c.num(v[k], p, 0, 64));
      else if (k === "background") set(out, k, v[k] === "transparent" ? "transparent" : c.color(v[k], p));
      else set(out, k, c.bool(v[k], p));
    }
    return out;
  }

  /** Resolve a validated frameStyle value to what render.js takes (null or an object). */
  function resolveFrameStyle(v) {
    if (v === null || v === undefined || v === "none") return null;
    if (typeof v === "string") return { ...FRAME_STYLES[v] };
    return { padding: 24, radius: 10, shadow: true, background: "#F3F4F6", ...v };
  }

  function knownFilters() {
    return PS.filters ? PS.filters.FILTERS.concat(Object.keys(PS.filters.PRESETS)) : ["wireframe"];
  }

  function checkPreset(v, path, c) {
    if (!isObj(v)) { c.err(path, "must be an object"); return undefined; }
    const before = c.errors.length;
    const out = {};
    if (v.name === undefined) c.err(`${path}.name`, "is required");
    for (const k of c.keys(v, path, ["name", "hint", "frame", "pad", "scale", "frameStyle", "legend", "filters", "keepHeadings", "then"])) {
      const p = `${path}.${k}`;
      const x = v[k];
      if (k === "name") set(out, k, c.str(x, p, 40));
      else if (k === "hint") set(out, k, c.str(x, p, 120));
      else if (k === "frame") {
        if (typeof x === "string") set(out, k, c.oneOf(x, p, ["viewport", "full", "element"]));
        else if (isObj(x)) {
          const f = {};
          for (const fk of c.keys(x, p, ["w", "h"])) set(f, fk, c.num(x[fk], `${p}.${fk}`, 16, 10000, true));
          if (f.w === undefined || f.h === undefined) c.err(p, "needs w and h");
          else out.frame = f;
        } else c.err(p, "must be viewport, full, element or { w, h }");
      } else if (k === "pad") set(out, k, c.num(x, p, 0, 128));
      else if (k === "scale") set(out, k, c.oneOf(x, p, [1, 2, 3]));
      else if (k === "frameStyle") set(out, k, checkFrameStyle(x, p, c));
      else if (k === "legend" || k === "keepHeadings") set(out, k, c.bool(x, p));
      else if (k === "filters") {
        if (!Array.isArray(x)) { c.err(p, "must be a list"); continue; }
        const ok = knownFilters();
        const list = x.map((f, i) => c.oneOf(f, `${p}[${i}]`, ok)).filter((f) => f !== undefined);
        out.filters = [...new Set(list)];
      } else if (k === "then") set(out, k, x === null ? null : c.oneOf(x, p, THEN));
    }
    return c.errors.length === before ? out : undefined;
  }

  /** Validate one setup (from storage or a style file). Returns { preset, errors, warnings }. */
  function validatePreset(v) {
    const c = checker();
    const preset = checkPreset(v, "preset", c);
    return { preset: c.errors.length ? null : preset, errors: c.errors, warnings: c.warnings };
  }

  /**
   * Validate a parsed style object (or a JSON string). Returns { style, errors, warnings }; style is
   * null when there is any error. The returned style is a fresh object built from known keys only.
   */
  function validate(input) {
    const c = checker();
    let v = input;
    if (typeof v === "string") {
      if (v.length > MAX_BYTES) return { style: null, errors: [`style: larger than ${MAX_BYTES / 1024} KB`], warnings: [] };
      try { v = JSON.parse(v); } catch (err) { return { style: null, errors: [`style: not valid JSON (${err.message})`], warnings: [] }; }
    } else {
      let size = 0;
      try { size = JSON.stringify(v).length; } catch (_) { size = Infinity; }
      if (size > MAX_BYTES) return { style: null, errors: [`style: larger than ${MAX_BYTES / 1024} KB`], warnings: [] };
    }
    if (!isObj(v)) return { style: null, errors: ["style: must be a JSON object"], warnings: [] };
    const out = { palikkashotStyle: FORMAT };
    if (v.palikkashotStyle !== FORMAT) c.err("style.palikkashotStyle", `must be ${FORMAT}`);
    for (const k of c.keys(v, "style", ["palikkashotStyle", "name", "colors", "defaults", "frame", "legend", "presets", "neutral", "theme"])) {
      const p = `style.${k}`;
      const x = v[k];
      if (k === "palikkashotStyle") continue;
      if (k === "name") set(out, k, c.str(x, p, 60));
      else if (k === "colors") {
        if (!Array.isArray(x) || !x.length || x.length > 12) { c.err(p, "must be a list of 1 to 12 colours"); continue; }
        const list = x.map((col, i) => c.color(col, `${p}[${i}]`));
        if (list.every((col) => col !== undefined)) out.colors = [...new Set(list)];
      } else if (k === "defaults") {
        if (!isObj(x)) { c.err(p, "must be an object"); continue; }
        const d = {};
        for (const dk of c.keys(x, p, ["color", "width", "callout", "text", "highlight", "inset"])) {
          const dp = `${p}.${dk}`;
          const y = x[dk];
          if (dk === "color") set(d, dk, c.color(y, dp));
          else if (dk === "width") set(d, dk, c.num(y, dp, 1, 20));
          else if (!isObj(y)) c.err(dp, "must be an object");
          else if (dk === "callout") {
            const o = {};
            for (const ok of c.keys(y, dp, ["size", "color"])) {
              if (ok === "size") set(o, ok, c.num(y[ok], `${dp}.size`, 12, 96));
              else set(o, ok, c.color(y[ok], `${dp}.color`));
            }
            d.callout = o;
          } else if (dk === "text") {
            const o = {};
            for (const ok of c.keys(y, dp, ["size", "color", "background"])) {
              if (ok === "size") set(o, ok, c.num(y[ok], `${dp}.size`, 8, 96));
              else if (ok === "color") set(o, ok, c.color(y[ok], `${dp}.color`));
              else set(o, ok, c.color(y[ok], `${dp}.background`, true));
            }
            d.text = o;
          } else if (dk === "highlight") {
            const o = {};
            for (const ok of c.keys(y, dp, ["color"])) set(o, ok, c.color(y[ok], `${dp}.color`));
            d.highlight = o;
          } else if (dk === "inset") {
            const o = {};
            for (const ok of c.keys(y, dp, ["zoom", "shape", "connector"])) {
              if (ok === "zoom") set(o, ok, c.num(y[ok], `${dp}.zoom`, 1.25, 4));
              else if (ok === "shape") set(o, ok, c.oneOf(y[ok], `${dp}.shape`, ["rounded", "circle"]));
              else set(o, ok, c.oneOf(y[ok], `${dp}.connector`, ["cone", "line", "none"]));
            }
            d.inset = o;
          }
        }
        out.defaults = d;
      } else if (k === "frame") {
        if (!isObj(x)) { c.err(p, "must be an object"); continue; }
        const f = {};
        for (const fk of c.keys(x, p, ["style", "scale"])) {
          if (fk === "style") { const fs = checkFrameStyle(x[fk], `${p}.style`, c); if (fs !== undefined) f.style = fs === null ? "none" : fs; }
          else set(f, fk, c.oneOf(x[fk], `${p}.scale`, [1, 2, 3]));
        }
        out.frame = f;
      } else if (k === "legend") set(out, k, c.bool(x, p));
      else if (k === "neutral") {
        if (!isObj(x)) { c.err(p, "must be an object"); continue; }
        const n = {};
        for (const nk of c.keys(x, p, ["date"])) {
          if (PS.neutral && PS.neutral.validDate(x[nk])) n.date = x[nk];
          else c.err(`${p}.date`, `${JSON.stringify(x[nk])} must be a YYYY-MM-DD date`);
        }
        out.neutral = n;
      } else if (k === "theme") {
        if (!isObj(x)) { c.err(p, "must be an object"); continue; }
        const t = {};
        for (const tk of c.keys(x, p, ["neutrals", "accent", "highlight", "danger", "success"])) {
          if (tk === "neutrals") {
            if (!Array.isArray(x[tk]) || x[tk].length < 2 || x[tk].length > 8) { c.err(`${p}.neutrals`, "must be a list of 2 to 8 colours, light to dark"); continue; }
            const list = x[tk].map((col, i) => c.color(col, `${p}.neutrals[${i}]`));
            if (list.every((col) => col !== undefined)) t.neutrals = list;
          } else set(t, tk, c.color(x[tk], `${p}.${tk}`));
        }
        out.theme = t;
      } else if (k === "presets") {
        if (!Array.isArray(x) || x.length > 20) { c.err(p, "must be a list of at most 20 setups"); continue; }
        out.presets = x.map((pr, i) => checkPreset(pr, `${p}[${i}]`, c)).filter(Boolean);
      }
    }
    return { style: c.errors.length ? null : out, errors: c.errors, warnings: c.warnings };
  }

  // ── Applying a style ─────────────────────────────────────────────────────

  /** Appearance fields per annotation type: [field, value from the style, override allowed]. */
  function fieldsFor(type, style) {
    const d = style.defaults || {};
    const text = d.text || {}, callout = d.callout || {}, inset = d.inset || {}, hl = d.highlight || {};
    switch (type) {
      case "rect": case "ellipse": case "arrow":
        return [["color", d.color, true], ["width", d.width, true]];
      case "text":
        return [["color", text.color ?? d.color, true], ["size", text.size, true], ["bg", text.background, true]];
      case "callout":
        return [["color", callout.color ?? d.color, true], ["r", callout.size, true]];
      case "highlight":
        return [["color", hl.color, true]];
      case "inset":
        return [["color", d.color, true], ["width", d.width, true], ["zoom", inset.zoom, false],
          ["shape", inset.shape, true], ["connector", inset.connector, true]];
      default:
        return []; // redact (never restyled), spotlight
    }
  }

  /** Restyle plain annotations. mode: "complement" (fill missing keys) or "override" (appearance wins). */
  function applyToAnnotations(list, style, mode = "complement") {
    const override = mode === "override";
    return (list || []).map((raw) => {
      if (!isObj(raw)) return raw;
      const a = { ...raw };
      for (const [k, v, canOverride] of fieldsFor(a.type, style)) {
        if (v === undefined) continue;
        if (a[k] === undefined || (override && canOverride)) a[k] = v;
      }
      if (a.type === "inset" && a.shape === "circle" && Number.isFinite(a.sw) && Number.isFinite(a.sh)) {
        a.sw = a.sh = Math.max(a.sw, a.sh);
      }
      return a;
    });
  }

  /** A restyled copy of a recipe (see the precedence at the top of this file). */
  function applyToRecipe(recipe, style, mode = "complement") {
    if (!style) return recipe;
    const override = mode === "override";
    const out = JSON.parse(JSON.stringify(recipe));
    const fill = (key, v) => {
      if (v === undefined) return;
      if (!(key in out) || override) out[key] = v;
    };
    if (style.frame && style.frame.style !== undefined) fill("frameStyle", resolveFrameStyle(style.frame.style));
    if (style.frame && style.frame.scale !== undefined) fill("scale", style.frame.scale);
    fill("legend", style.legend);
    // Filter options (never the filters themselves): the Neutral data base date and the Brand colours palette.
    const opts = isObj(out.options) ? out.options : {};
    if (style.neutral && style.neutral.date) {
      const n = isObj(opts.neutral) ? opts.neutral : {};
      if (n.date === undefined || override) opts.neutral = { ...n, date: style.neutral.date };
    }
    if (style.theme && Object.keys(style.theme).length) {
      const b = isObj(opts.brand) ? opts.brand : {};
      if (b.palette === undefined || override) opts.brand = { ...b, palette: { ...style.theme } };
    }
    if (Object.keys(opts).length) out.options = opts;
    out.annotations = applyToAnnotations(out.annotations, style, mode);
    return out;
  }

  /** Stage tool defaults from a style: only the keys the style sets. */
  function toolDefaults(style) {
    const d = (style && style.defaults) || {};
    const out = {};
    set(out, "color", d.color);
    set(out, "width", d.width);
    if (d.text) { set(out, "textBg", d.text.background); set(out, "textSize", d.text.size); set(out, "textColor", d.text.color); }
    if (d.callout) { set(out, "calloutSize", d.callout.size); set(out, "calloutColor", d.callout.color); }
    if (d.highlight) set(out, "highlightColor", d.highlight.color);
    if (d.inset) { set(out, "insetZoom", d.inset.zoom); set(out, "insetShape", d.inset.shape); set(out, "insetConnector", d.inset.connector); }
    return out;
  }

  /** A style file from the stage's current settings (validates to itself). */
  function exportStyle(s) {
    const style = { palikkashotStyle: FORMAT };
    set(style, "name", s.name);
    if (s.palette && s.palette.length) style.colors = s.palette.slice(0, 12);
    const d = {};
    set(d, "color", s.color);
    set(d, "width", s.width);
    const callout = {};
    set(callout, "size", s.calloutSize);
    set(callout, "color", s.calloutColor);
    if (Object.keys(callout).length) d.callout = callout;
    const text = {};
    set(text, "size", s.textSize);
    set(text, "color", s.textColor);
    if (s.textBg !== undefined) text.background = s.textBg || null;
    if (Object.keys(text).length) d.text = text;
    if (s.highlightColor) d.highlight = { color: s.highlightColor };
    const inset = {};
    set(inset, "zoom", s.insetZoom);
    set(inset, "shape", s.insetShape);
    set(inset, "connector", s.insetConnector);
    if (Object.keys(inset).length) d.inset = inset;
    style.defaults = d;
    const frame = {};
    if (s.frameStyle !== undefined) frame.style = s.frameStyle === null ? "none" : s.frameStyle;
    set(frame, "scale", s.scale);
    if (Object.keys(frame).length) style.frame = frame;
    set(style, "legend", s.legend);
    if (s.presets && s.presets.length) style.presets = s.presets;
    if (s.neutral && s.neutral.date) style.neutral = { date: s.neutral.date };
    if (s.theme && Object.keys(s.theme).length) style.theme = { ...s.theme };
    const { style: clean } = validate(style);
    return clean || { palikkashotStyle: FORMAT };
  }

  /**
   * What applying a setup changes: { state: {scale, frameStyle, legend, filters, options}, frame, pad, then }.
   * `frame` is "viewport" | "full" | "element" | { w, h } | undefined (unchanged).
   */
  function presetPatch(preset) {
    const state = {};
    if (preset.scale !== undefined) state.scale = preset.scale;
    if (preset.frameStyle !== undefined) state.frameStyle = resolveFrameStyle(preset.frameStyle);
    if (preset.legend !== undefined) state.legend = preset.legend;
    if (preset.filters !== undefined) state.filters = preset.filters.slice();
    if (preset.keepHeadings !== undefined) state.options = { keepHeadings: preset.keepHeadings };
    return { state, frame: preset.frame, pad: preset.pad, then: preset.then || null };
  }

  PS.style = {
    FORMAT, MAX_BYTES, FRAME_STYLES, BUILTIN_PRESETS, validate, validatePreset, applyToRecipe, applyToAnnotations,
    resolveFrameStyle, toolDefaults, exportStyle, presetPatch,
  };
})((globalThis.Palikkashot = globalThis.Palikkashot || {}));
