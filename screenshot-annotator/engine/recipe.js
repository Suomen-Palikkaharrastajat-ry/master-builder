/* Palikkashot engine — recipe: the whole screenshot as replayable data.
 *
 * Stage state (all plain data):
 *   { ops, filters, keep, annotations, frame, scale, frameStyle, salt, options, legend }
 *   ops:   [{ op: 'hide'|'anonymize'|'anonymizeAll'|'setText', id?, text?, collapse? }]
 *   keep:  [data-ps-id] — elements exempt from display filters
 *   legend: true → callout labels are listed in a band below the image (legend.js)
 *   crop:  null | { gap, pad, marker, edges } — Crop to essentials (crop.js), applied when rendering
 *   options: { keepHeadings, neutral?: { date, time, inKeep }, brand?: { palette } } — filter options
 *   variants, i18n: carried as opaque data for the headless runner (runner/variants.py): which colour schemes and
 *     languages to render, and per-language texts { <lang>: { text: { <annotation id>: "…" }, names: { "Save": "Tallenna" } } }.
 *     The stage never renders them; toState(…, { lang }) applies a language's texts and anchor names.
 * The displayed DOM is always derive(scene, state): pristine clone → ops → filters. Undo/redo just
 * swaps state objects.
 *
 * A recipe is the same state with clone ids replaced by anchors (anchor.js), plus the URL and
 * viewport, so `run(recipe)` can regenerate the image later — in the extension or headless.
 * An image scene's recipe (image.js) has `url: null` and `source: { kind: "image", name, width, height,
 * density, sha256 }` instead: it restores annotations on the same image in the image editor, and run() rejects it.
 */
"use strict";

(function (PS) {
  const FORMAT = 1;

  function emptyState() {
    return {
      ops: [], filters: [], keep: [], annotations: [], frame: null, scale: 1,
      frameStyle: null, salt: "", options: { keepHeadings: false }, legend: false, variants: null, i18n: null, crop: null,
    };
  }

  function applyOps(root, ops, salt) {
    const find = (id) => (id ? root.querySelector(`[data-ps-id="${CSS.escape(id)}"]`) : null);
    for (const op of ops) {
      if (op.op === "anonymizeAll") { PS.filters.anonymizeAll(root, salt); continue; }
      const el = find(op.id);
      if (!el) continue;
      if (op.op === "hide") PS.filters.hide(el, !!op.collapse);
      else if (op.op === "anonymize") PS.filters.anonymizeElement(el, salt);
      else if (op.op === "setText") {
        if (el.tagName === "INPUT") el.setAttribute("value", op.text);
        else el.textContent = op.text;
      }
    }
    return root;
  }

  /** Displayed clone root for a state (detached; scene.el stays pristine). */
  function derive(scene, state, opts = {}) {
    const root = scene.el.cloneNode(true);
    applyOps(root, state.ops || [], state.salt || "");
    if (!opts.skipFilters) PS.filters.apply(root, state.filters || [], state.keep || [], { salt: state.salt, ...(state.options || {}) });
    return root;
  }

  // ── Recipe <-> state ─────────────────────────────────────────────────────

  const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
  const own = (o, k) => isObj(o) && Object.prototype.hasOwnProperty.call(o, k);
  const clone = (v) => JSON.parse(JSON.stringify(v));
  const LANG_RE = /^[a-z]{2,3}(-[A-Z]{2})?$/;

  /** The language a recipe was recorded in: variants.defaultLang, else the first of variants.langs, else null. */
  function defaultLang(recipe) {
    const v = recipe && recipe.variants;
    if (!isObj(v)) return null;
    if (typeof v.defaultLang === "string") return v.defaultLang;
    return Array.isArray(v.langs) && typeof v.langs[0] === "string" ? v.langs[0] : null;
  }

  /** A language's texts and anchor names from recipe.i18n (string values only). */
  function i18nFor(recipe, lang, warnings) {
    const out = { text: {}, names: {} };
    const entry = isObj(recipe.i18n) ? recipe.i18n[lang] : undefined;
    if (!own(recipe.i18n, lang) || !isObj(entry)) return out;
    for (const part of ["text", "names"]) {
      if (entry[part] === undefined) continue;
      if (!isObj(entry[part])) { warnings.push(`i18n.${lang}.${part}: must be an object, ignored`); continue; }
      for (const [k, v] of Object.entries(entry[part])) {
        if (typeof v === "string") out[part][k] = v;
        else warnings.push(`i18n.${lang}.${part}.${k}: must be a string, ignored`);
      }
    }
    return out;
  }

  /** The annotation field a translation replaces: a callout's label (also in the legend), a text's text. */
  function textField(a) {
    return a && a.type === "callout" ? "label" : a && a.type === "text" ? "text" : null;
  }

  /**
   * The recipe with variants requested in the stage's Save menu: { dark, langs: ["en", "fi"], defaultLang }.
   * Keeps what the recipe already says (setup steps, the language URL mode, translations) and adds an i18n
   * skeleton: an empty string for every labelled callout and text annotation not yet translated, ready to
   * fill in the JSON. Nothing requested → the recipe's schemes and languages are removed (setup steps and translations are kept).
   */
  function withVariants(recipe, req = {}) {
    const out = clone(recipe);
    const langs = [];
    for (const l of req.langs || []) if (LANG_RE.test(l) && !langs.includes(l)) langs.push(l);
    const base = langs.includes(req.defaultLang) ? req.defaultLang : langs[0];
    const v = isObj(out.variants) ? out.variants : {};
    if (!req.dark && langs.length <= 1) {
      // Nothing requested: drop the matrix, keep anything else the recipe says (setup steps).
      for (const k of ["schemes", "langs", "defaultLang", "lang"]) delete v[k];
      if (Object.keys(v).length) out.variants = v; else delete out.variants;
      return out;
    }
    v.schemes = req.dark ? ["light", "dark"] : ["light"];
    if (langs.length > 1) {
      v.langs = [base, ...langs.filter((l) => l !== base)];
      v.defaultLang = base;
      if (!isObj(v.lang)) v.lang = { mode: "query", param: "lang" };
      const i18n = isObj(out.i18n) ? out.i18n : {};
      for (const l of v.langs.slice(1)) {
        const e = isObj(i18n[l]) ? i18n[l] : {};
        const text = isObj(e.text) ? e.text : {};
        for (const a of out.annotations || []) {
          const f = textField(a);
          if (f && typeof a[f] === "string" && a[f].trim() && typeof a.id === "string" && !own(text, a.id)) text[a.id] = "";
        }
        i18n[l] = { ...e, text, names: isObj(e.names) ? e.names : {} };
      }
      out.i18n = i18n;
    } else {
      delete v.langs; delete v.defaultLang; delete v.lang;
    }
    out.variants = v;
    return out;
  }

  /** Validated filter options of a recipe: keepHeadings, neutral { date, time, inKeep }, brand { palette }. */
  function options(o, warnings = []) {
    const out = { keepHeadings: !!(isObj(o) && o.keepHeadings) };
    if (!isObj(o)) return out;
    if (isObj(o.neutral)) {
      const n = {};
      if (o.neutral.date !== undefined) {
        if (PS.neutral && PS.neutral.validDate(o.neutral.date)) n.date = o.neutral.date;
        else warnings.push(`options.neutral.date: ${JSON.stringify(o.neutral.date)} is not a YYYY-MM-DD date, ignored`);
      }
      if (typeof o.neutral.time === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(o.neutral.time)) n.time = o.neutral.time;
      if (o.neutral.inKeep === true) n.inKeep = true;
      if (Object.keys(n).length) out.neutral = n;
    }
    if (isObj(o.brand) && isObj(o.brand.palette) && PS.brand) out.brand = { palette: PS.brand.palette(o.brand.palette) };
    return out;
  }

  function describeId(scene, id) {
    const live = scene.orig(id);
    return live ? PS.anchor.describe(live) : null;
  }

  const IMAGE_RECIPE_ERROR = "image recipe: there is no URL to replay; load it in the image editor";

  /** The recipe of an image scene (image.js): annotations and output settings, the image described, never its pixels. */
  function fromImageState(scene, state, extra) {
    const im = scene.image;
    return {
      palikkashot: FORMAT,
      url: null,
      title: scene.title,
      source: { kind: "image", name: im.name, width: scene.width, height: scene.height, density: im.density, sha256: im.sha256 },
      frame: state.frame,
      scale: state.scale,
      frameStyle: state.frameStyle,
      salt: state.salt,
      options: state.options,
      legend: !!state.legend,
      ...(state.crop ? { crop: { ...state.crop } } : {}),
      filters: [],
      keep: [],
      ops: [],
      annotations: state.annotations.map((a) => ({ ...a })),
      ...(state.i18n ? { i18n: clone(state.i18n) } : {}),
      ...extra,
    };
  }

  function fromState(scene, state, extra = {}) {
    if (PS.image && PS.image.isImageScene(scene)) return fromImageState(scene, state, extra);
    const ops = [];
    for (const op of state.ops) {
      if (op.op === "anonymizeAll") { ops.push({ op: op.op }); continue; }
      const { id, ...rest } = op;
      const target = describeId(scene, id);
      if (target) ops.push({ ...rest, target });
    }
    return {
      palikkashot: FORMAT,
      url: scene.url,
      title: scene.title,
      viewport: { w: scene.viewport.w, h: scene.viewport.h },
      scroll: { x: scene.viewport.x, y: scene.viewport.y },
      frame: state.frame,
      scale: state.scale,
      frameStyle: state.frameStyle,
      salt: state.salt,
      options: state.options,
      legend: !!state.legend,
      ...(state.crop ? { crop: { ...state.crop } } : {}),
      filters: state.filters.slice(),
      keep: state.keep.map((id) => describeId(scene, id)).filter(Boolean),
      ops,
      annotations: state.annotations.map((a) => ({ ...a })),
      ...(state.variants ? { variants: clone(state.variants) } : {}),
      ...(state.i18n ? { i18n: clone(state.i18n) } : {}),
      ...extra,
    };
  }

  /**
   * Resolve a recipe against a fresh scene of the (possibly changed) page.
   * opts.style (a validated style.js style) and opts.styleMode ("complement" | "override") restyle the
   * recipe first; see PS.style.applyToRecipe for the precedence.
   * A frame with `padMode: "clear"` pads its element without reaching into neighbours (anchor.clearPad).
   * opts.lang renders the recipe in another language than it was recorded in (defaultLang): annotation texts
   * come from recipe.i18n[lang].text and anchors may match translated names (i18n[lang].names). A missing
   * translation, and an anchor found only by its CSS path or text (or not at all), are warnings.
   * Returns { state, warnings }.
   */
  function toState(scene, recipe, opts = {}) {
    if (opts.style && PS.style) recipe = PS.style.applyToRecipe(recipe, opts.style, opts.styleMode);
    const warnings = [];
    const lang = typeof opts.lang === "string" && LANG_RE.test(opts.lang) ? opts.lang : null;
    const translating = !!lang && lang !== defaultLang(recipe);
    const tr = translating ? i18nFor(recipe, lang, warnings) : { text: {}, names: {} };
    const hint = `give the element a data-testid or id (or add i18n.${lang}.names)`;
    /** Resolve an anchor; in another language, warn when only fragile strategies found it. */
    const find = (anchor, what, ref) => {
      const hit = PS.anchor.resolveWith(anchor, { ...(translating ? { names: tr.names } : {}), ref });
      if (translating && hit.el && (hit.via === "css" || hit.via === "name")) {
        warnings.push(`${what}: anchor "${anchor.name || anchor.css}" was found in ${lang} only by its ${hit.via === "css" ? "CSS path" : "text"}; ${hint}`);
      }
      return hit.el;
    };
    const notFound = (what, anchor) => `${what}: element not found (${anchor && (anchor.name || anchor.css)})` +
      (translating ? ` in ${lang}; ${hint}` : "");
    const idFor = (anchor, what) => {
      const live = find(anchor, what);
      const id = live ? scene.idForLive(live) : null;
      if (!id) warnings.push(notFound(what, anchor));
      return id;
    };
    const state = emptyState();
    state.filters = Array.isArray(recipe.filters) ? recipe.filters.filter((f) => PS.filters.FILTERS.includes(f) || PS.filters.PRESETS[f]) : [];
    state.salt = typeof recipe.salt === "string" ? recipe.salt : "";
    state.scale = Number(recipe.scale) || 1;
    state.frameStyle = recipe.frameStyle || null;
    state.legend = !!recipe.legend;
    state.options = options(recipe.options, warnings);
    state.crop = PS.crop ? PS.crop.normalize(recipe.crop) : null;
    state.variants = isObj(recipe.variants) ? clone(recipe.variants) : null;
    state.i18n = isObj(recipe.i18n) ? clone(recipe.i18n) : null;
    state.keep = (recipe.keep || []).map((k) => idFor(k, "keep")).filter(Boolean);
    for (const op of recipe.ops || []) {
      if (op.op === "anonymizeAll") { state.ops.push({ op: "anonymizeAll" }); continue; }
      const id = idFor(op.target, op.op);
      if (id) state.ops.push({ op: op.op, id, text: op.text, collapse: op.collapse });
    }
    const ids = new Set();
    for (let raw of recipe.annotations || []) {
      const field = translating ? textField(raw) : null;
      if (field && typeof raw.id === "string") {
        ids.add(raw.id);
        const t = own(tr.text, raw.id) ? tr.text[raw.id] : "";
        if (t.trim()) raw = { ...raw, [field]: t };
        else if (typeof raw[field] === "string" && raw[field].trim()) warnings.push(`annotation ${raw.id}: no ${lang} translation, kept the original text`);
      }
      let a = PS.annotations.sanitize(raw);
      if (!a) continue;
      if (a.anchor && a.anchor.target) {
        const live = find(a.anchor.target, `annotation ${a.type}`, a.anchor.ref);
        if (live) a = PS.anchor.reanchor(a, PS.anchor.docRect(live));
        else warnings.push(`annotation ${a.type}: anchor not found, kept at original position` + (translating ? ` in ${lang}; ${hint}` : ""));
      }
      state.annotations.push(a);
    }
    for (const id of Object.keys(tr.text)) if (!ids.has(id)) warnings.push(`i18n.${lang}.text.${id}: no such callout or text annotation`);
    if (recipe.frame && recipe.frame.target) {
      const live = find(recipe.frame.target, "frame");
      const pad = recipe.frame.pad || 0;
      if (live && recipe.frame.padMode === "clear") {
        // Elements the recipe hides are not neighbours.
        const skip = (recipe.ops || []).filter((o) => o.op === "hide" && o.target)
          .map((o) => PS.anchor.resolveWith(o.target, translating ? { names: tr.names } : {}).el);
        const sides = PS.anchor.clearPad(live, pad, { skip });
        state.frame = { ...PS.anchor.padSides(PS.anchor.docRect(live), sides), target: recipe.frame.target, pad, padMode: "clear" };
      } else if (live) {
        state.frame = { ...PS.padRect(PS.anchor.docRect(live), pad), target: recipe.frame.target, pad };
      } else warnings.push("frame: anchor not found, using stored rectangle" + (translating ? ` in ${lang}; ${hint}` : ""));
    }
    if (!state.frame && recipe.frame) state.frame = { x: recipe.frame.x, y: recipe.frame.y, w: recipe.frame.w, h: recipe.frame.h };
    return { state, warnings };
  }

  /**
   * The Crop to essentials plan for a displayed root (null when the state has no crop). Keep rects are measured
   * on the displayed clone, so hidden (collapsed) elements and neutral values are laid out as rendered.
   */
  function cropPlan(root, state, region, warnings = []) {
    if (!state.crop || !PS.crop) return null;
    const p = PS.crop.plan(region, PS.crop.measure(root, state.keep || []), state.annotations || [], state.crop);
    for (const w of p.warnings) warnings.push(`crop: ${w}`);
    return p;
  }

  /**
   * Regenerate a screenshot from a recipe in the current page (used by the headless runner).
   * opts: { fetcher, format: 'png'|'svg', style?, styleMode?, lang?, scheme?, plain? } → { dataUrl | svg, warnings, width, height, spots }
   * lang: render in this language (see toState). scheme "dark": the border and legend use dark colours.
   * plain: no border and no legend (a crop still applies), for animation frames; the result then also has spots:
   * the callouts in output pixels, [{ id, x, y, r, number, label }] (PNG only).
   */
  async function run(recipe, opts = {}) {
    if (!recipe || recipe.palikkashot !== FORMAT) throw new Error("Not a Palikkashot recipe");
    if (!recipe.url || (isObj(recipe.source) && recipe.source.kind === "image")) throw new Error(IMAGE_RECIPE_ERROR);
    if (recipe.scroll) window.scrollTo(recipe.scroll.x || 0, recipe.scroll.y || 0);
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const scene = PS.snapshot.snapshot();
    const unmount = PS.snapshot.mountOffscreen(scene);
    unmount();
    const { state, warnings } = toState(scene, recipe, { style: opts.style, styleMode: opts.styleMode, lang: opts.lang });
    const scheme = opts.scheme === "dark" ? "dark" : "light";
    const root = derive(scene, state);
    const assets = await PS.snapshot.inlineAssets(PS.snapshot.collectAssetUrls(root), opts.fetcher);
    await PS.snapshot.collectFontCss(scene, opts.fetcher);
    const region = state.frame || scene.viewport;
    // Crop notes (nothing to crop, an annotation bridging a gap) are informational: not anchor warnings.
    const notes = [];
    const crop = cropPlan(root, state, region, notes);
    const renderOpts = { root, region, scale: state.scale, annotations: state.annotations, assets,
      frame: opts.plain ? null : PS.render.themedFrame(state.frameStyle, scheme), legend: !opts.plain && state.legend, scheme, crop };
    if (opts.format === "svg") {
      return { svg: await PS.render.renderSvg(scene, renderOpts), warnings, notes };
    }
    const out = await PS.render.render(scene, renderOpts);
    const res = { dataUrl: out.canvas.toDataURL("image/png"), warnings, notes, width: out.canvas.width, height: out.canvas.height };
    if (opts.plain) {
      res.spots = (out.annotations || []).filter((a) => a.type === "callout").map((a) => ({
        id: a.id || null, x: (a.cx - out.region.x) * out.scale, y: (a.cy - out.region.y) * out.scale, r: a.r * out.scale,
        number: a.number, label: typeof a.label === "string" ? a.label : "",
      }));
    }
    return res;
  }

  PS.recipe = { FORMAT, IMAGE_RECIPE_ERROR, emptyState, applyOps, derive, fromState, toState, run, withVariants, defaultLang, options, cropPlan };
})((globalThis.Palikkashot = globalThis.Palikkashot || {}));
