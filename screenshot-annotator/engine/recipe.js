/* Palikkashot engine — recipe: the whole screenshot as replayable data.
 *
 * Stage state (all plain data):
 *   { ops, filters, keep, annotations, frame, scale, frameStyle, salt, options, legend }
 *   ops:   [{ op: 'hide'|'anonymize'|'anonymizeAll'|'setText', id?, text?, collapse? }]
 *   keep:  [data-ps-id] — elements exempt from display filters
 *   legend: true → callout labels are listed in a band below the image (legend.js)
 * The displayed DOM is always derive(scene, state): pristine clone → ops → filters. Undo/redo just
 * swaps state objects.
 *
 * A recipe is the same state with clone ids replaced by anchors (anchor.js), plus the URL and
 * viewport, so `run(recipe)` can regenerate the image later — in the extension or headless.
 */
"use strict";

(function (PS) {
  const FORMAT = 1;

  function emptyState() {
    return {
      ops: [], filters: [], keep: [], annotations: [], frame: null, scale: 1,
      frameStyle: null, salt: "", options: { keepHeadings: false }, legend: false,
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

  function describeId(scene, id) {
    const live = scene.orig(id);
    return live ? PS.anchor.describe(live) : null;
  }

  function fromState(scene, state, extra = {}) {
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
      filters: state.filters.slice(),
      keep: state.keep.map((id) => describeId(scene, id)).filter(Boolean),
      ops,
      annotations: state.annotations.map((a) => ({ ...a })),
      ...extra,
    };
  }

  /**
   * Resolve a recipe against a fresh scene of the (possibly changed) page.
   * opts.style (a validated style.js style) and opts.styleMode ("complement" | "override") restyle the
   * recipe first; see PS.style.applyToRecipe for the precedence.
   * A frame with `padMode: "clear"` pads its element without reaching into neighbours (anchor.clearPad).
   * Returns { state, warnings }.
   */
  function toState(scene, recipe, opts = {}) {
    if (opts.style && PS.style) recipe = PS.style.applyToRecipe(recipe, opts.style, opts.styleMode);
    const warnings = [];
    const idFor = (anchor, what) => {
      const live = PS.anchor.resolve(anchor);
      const id = live ? scene.idForLive(live) : null;
      if (!id) warnings.push(`${what}: element not found (${anchor && (anchor.name || anchor.css)})`);
      return id;
    };
    const state = emptyState();
    state.filters = Array.isArray(recipe.filters) ? recipe.filters.filter((f) => PS.filters.FILTERS.includes(f) || PS.filters.PRESETS[f]) : [];
    state.salt = typeof recipe.salt === "string" ? recipe.salt : "";
    state.scale = Number(recipe.scale) || 1;
    state.frameStyle = recipe.frameStyle || null;
    state.legend = !!recipe.legend;
    state.options = { keepHeadings: !!(recipe.options && recipe.options.keepHeadings) };
    state.keep = (recipe.keep || []).map((k) => idFor(k, "keep")).filter(Boolean);
    for (const op of recipe.ops || []) {
      if (op.op === "anonymizeAll") { state.ops.push({ op: "anonymizeAll" }); continue; }
      const id = idFor(op.target, op.op);
      if (id) state.ops.push({ op: op.op, id, text: op.text, collapse: op.collapse });
    }
    for (const raw of recipe.annotations || []) {
      let a = PS.annotations.sanitize(raw);
      if (!a) continue;
      if (a.anchor && a.anchor.target) {
        const live = PS.anchor.resolve(a.anchor.target);
        if (live) a = PS.anchor.reanchor(a, PS.anchor.docRect(live));
        else warnings.push(`annotation ${a.type}: anchor not found, kept at original position`);
      }
      state.annotations.push(a);
    }
    if (recipe.frame && recipe.frame.target) {
      const live = PS.anchor.resolve(recipe.frame.target);
      const pad = recipe.frame.pad || 0;
      if (live && recipe.frame.padMode === "clear") {
        // Elements the recipe hides are not neighbours.
        const skip = (recipe.ops || []).filter((o) => o.op === "hide" && o.target).map((o) => PS.anchor.resolve(o.target));
        const sides = PS.anchor.clearPad(live, pad, { skip });
        state.frame = { ...PS.anchor.padSides(PS.anchor.docRect(live), sides), target: recipe.frame.target, pad, padMode: "clear" };
      } else if (live) {
        state.frame = { ...PS.padRect(PS.anchor.docRect(live), pad), target: recipe.frame.target, pad };
      } else warnings.push("frame: anchor not found, using stored rectangle");
    }
    if (!state.frame && recipe.frame) state.frame = { x: recipe.frame.x, y: recipe.frame.y, w: recipe.frame.w, h: recipe.frame.h };
    return { state, warnings };
  }

  /**
   * Regenerate a screenshot from a recipe in the current page (used by the headless runner).
   * opts: { fetcher, format: 'png'|'svg', style?, styleMode? } → { dataUrl | svg, warnings, width, height }
   */
  async function run(recipe, opts = {}) {
    if (!recipe || recipe.palikkashot !== FORMAT) throw new Error("Not a Palikkashot recipe");
    if (recipe.scroll) window.scrollTo(recipe.scroll.x || 0, recipe.scroll.y || 0);
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const scene = PS.snapshot.snapshot();
    const unmount = PS.snapshot.mountOffscreen(scene);
    unmount();
    const { state, warnings } = toState(scene, recipe, { style: opts.style, styleMode: opts.styleMode });
    const root = derive(scene, state);
    const assets = await PS.snapshot.inlineAssets(PS.snapshot.collectAssetUrls(root), opts.fetcher);
    await PS.snapshot.collectFontCss(scene, opts.fetcher);
    const region = state.frame || scene.viewport;
    const renderOpts = { root, region, scale: state.scale, annotations: state.annotations, assets,
      frame: state.frameStyle, legend: state.legend };
    if (opts.format === "svg") {
      return { svg: await PS.render.renderSvg(scene, renderOpts), warnings };
    }
    const out = await PS.render.render(scene, renderOpts);
    return { dataUrl: out.canvas.toDataURL("image/png"), warnings, width: out.canvas.width, height: out.canvas.height };
  }

  PS.recipe = { FORMAT, emptyState, applyOps, derive, fromState, toState, run };
})((globalThis.Palikkashot = globalThis.Palikkashot || {}));
