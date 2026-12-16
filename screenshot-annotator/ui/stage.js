/* Palikkashot UI — the stage: a frozen, editable copy of the page in a shadow root.
 *
 * Opening the stage snapshots the page (engine/snapshot.js) and mounts the clone in a shadow root
 * that exactly covers the viewport. All annotating, simplifying and anonymizing happens on that
 * clone; the live page is never modified. Closing the stage removes one host element.
 *
 * State is a plain object (engine/recipe.js). Every user action is a commit: old/new state go on the
 * undo stack, and the displayed DOM is re-derived from the pristine clone when needed.
 */
"use strict";

(function (PS) {
  const A = () => PS.annotations;
  const HOST_ID = "palikkashot-host";
  const SNAP = 8;
  const WRAP_PAD = 6;
  const SETTINGS_KEY = "settings";
  const recipeKey = () => `recipe:${location.origin}${location.pathname}`;

  const TOOLS = [
    { id: "select", key: "s", label: "Select & move" },
    { id: "rect", key: "r", label: "Rectangle" },
    { id: "ellipse", key: "o", label: "Ellipse" },
    { id: "arrow", key: "a", label: "Arrow" },
    { id: "text", key: "t", label: "Text label" },
    { id: "callout", key: "n", label: "Numbered step" },
    { id: "highlight", key: "h", label: "Highlighter" },
    { id: "spotlight", key: "l", label: "Spotlight (dim the rest)" },
    { id: "redact", key: "x", label: "Redact area" },
    { id: "anonymize", key: "p", label: "Anonymize: click text to swap in fake data" },
    { id: "keep", key: "k", label: "Keep detail: exempt from Simplify" },
    { id: "hide", key: "d", label: "Hide element" },
    { id: "edit", key: "e", label: "Edit text" },
    { id: "frame", key: "c", label: "Frame (what gets exported)" },
  ];
  const DRAW_TOOLS = new Set(["rect", "ellipse", "arrow", "highlight", "spotlight", "redact"]);
  const PICK_TOOLS = new Set(["anonymize", "keep", "hide", "edit"]);
  const PICK_COLORS = { anonymize: "#AC78BA", keep: "#237841", hide: "#C91A09", edit: "#3B82F6", wrap: "#FAC80A", frame: "#FAC80A" };
  const SIZE_PRESETS = [[1280, 800], [1024, 640], [800, 600], [800, 450], [600, 400]];
  const FILTER_LABELS = [
    ["wireframe", "Wireframe preset", "Skeleton + placeholders + mute + flat"],
    ["skeleton", "Skeleton text", "Text becomes bars, so copy changes don't break the shot"],
    ["lorem", "Lorem text", "Same-length placeholder words"],
    ["placeholders", "Placeholder media", "Images and avatars become neutral boxes"],
    ["mute", "Mute colours", "Greyscale everything except Keep elements"],
    ["focus", "Focus Keep elements", "Blur and fade everything else"],
    ["flat", "Flat", "Remove shadows"],
  ];

  const clone = (o) => (typeof structuredClone === "function" ? structuredClone(o) : JSON.parse(JSON.stringify(o)));

  const CSS = `
  :host { all: initial; }
  /* Never use bare element or * selectors: the cloned page lives in this same shadow root. */
  .ps-ui, .ps-ui *, .ps-editor { box-sizing: border-box; }
  .ps-viewport { position: fixed; inset: 0; overflow: auto; overscroll-behavior: contain; background: #9CA3AF; }
  .ps-canvas { position: relative; }
  .ps-scene-slot { position: absolute; left: 0; top: 0; }
  .ps-ann, .ps-overlay { position: absolute; left: 0; top: 0; overflow: visible; pointer-events: none; }
  .ps-hit { position: absolute; left: 0; top: 0; }
  .ps-hit[data-cursor=crosshair] { cursor: crosshair; }
  .ps-hit[data-cursor=move] { cursor: move; }
  .ps-hit[data-cursor=pointer] { cursor: pointer; }
  .ps-hit[data-cursor=text] { cursor: text; }
  .ps-hit[data-cursor=nwse-resize] { cursor: nwse-resize; }
  .ps-hit[data-cursor=nesw-resize] { cursor: nesw-resize; }
  .ps-hit[data-cursor=ew-resize] { cursor: ew-resize; }
  .ps-editor { position: absolute; z-index: 3; resize: none; overflow: hidden; margin: 0; padding: 0;
    border: 1px dashed #FAC80A; outline: none; background: rgba(255,255,255,.85); font-weight: 600;
    font-family: ${PS.annotations.FONT_STACK.replace(/"/g, "'")}; line-height: 1.25; white-space: pre; }
  .ps-ui { font: 500 13px/1.3 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Ubuntu, "Noto Sans", "DejaVu Sans", Arial, sans-serif; color: #F9FAFB; }
  .ps-ui button, .ps-ui small { font: inherit; }
  .ps-ui small { font-weight: 400; font-size: 12px; }
  .ps-dock { position: fixed; top: 12px; left: 50%; translate: -50% 0; width: max-content; display: flex; flex-wrap: wrap;
    align-items: center; gap: 1px; padding: 4px 5px; max-width: calc(100vw - 24px); background: rgba(5,19,29,.96);
    border: 1px solid rgba(255,255,255,.12); border-radius: 10px; box-shadow: 0 8px 28px rgba(5,19,29,.45); user-select: none; z-index: 10; }
  .ps-dock.ps-hidden, .ps-status.ps-hidden { display: none; }
  .ps-sep { width: 1px; height: 20px; background: rgba(255,255,255,.16); margin: 0 3px; }
  .ps-btn { all: unset; box-sizing: border-box; position: relative; display: inline-flex; align-items: center; justify-content: center;
    min-width: 28px; height: 28px; padding: 0 5px; border-radius: 6px; color: rgba(249,250,251,.82); cursor: pointer; gap: 4px; }
  .ps-btn:hover { background: rgba(255,255,255,.1); color: #fff; }
  .ps-btn:focus-visible { outline: 2px solid #FAC80A; outline-offset: 1px; }
  .ps-btn[aria-pressed=true] { background: #FAC80A; color: #05131D; }
  .ps-btn[aria-disabled=true] { opacity: .35; pointer-events: none; }
  .ps-btn.ps-primary { background: #237841; color: #fff; padding: 0 9px 0 7px; margin: 0 2px; }
  .ps-btn.ps-primary:hover { background: #2c9150; }
  .ps-btn svg { width: 16px; height: 16px; fill: none; stroke: currentColor; stroke-width: 1.6; stroke-linecap: round; stroke-linejoin: round; }
  .ps-btn .ps-caret svg { width: 10px; height: 10px; }
  .ps-btn.ps-has-filters::after { content: ""; position: absolute; top: 4px; right: 4px; width: 6px; height: 6px; border-radius: 50%; background: #73DCA1; }
  .ps-grip { cursor: grab; color: rgba(255,255,255,.4); }
  .ps-dot { width: 14px; height: 14px; border-radius: 50%; border: 2px solid rgba(255,255,255,.85); }
  .ps-menu { position: fixed; z-index: 20; min-width: 220px; max-width: 320px; padding: 6px; background: #0B1F2D;
    border: 1px solid rgba(255,255,255,.14); border-radius: 10px; box-shadow: 0 12px 32px rgba(5,19,29,.5); }
  .ps-menu[hidden] { display: none; }
  .ps-menu h4 { margin: 6px 8px 4px; font-size: 11px; font-weight: 600; letter-spacing: .06em; text-transform: uppercase; color: #9CA3AF; }
  .ps-item { all: unset; box-sizing: border-box; display: flex; gap: 8px; align-items: flex-start; width: 100%; padding: 7px 8px;
    border-radius: 6px; cursor: pointer; color: #F9FAFB; }
  .ps-item:hover, .ps-item:focus-visible { background: rgba(255,255,255,.08); outline: none; }
  .ps-item small { display: block; color: #9CA3AF; font-weight: 400; margin-top: 2px; }
  .ps-item .ps-check { flex: 0 0 16px; height: 16px; border: 1.5px solid #9CA3AF; border-radius: 4px; margin-top: 1px; }
  .ps-item[aria-checked=true] .ps-check { background: #FAC80A; border-color: #FAC80A; box-shadow: inset 0 0 0 2px #0B1F2D; }
  .ps-item[aria-checked=true].ps-radio .ps-check { border-radius: 50%; }
  .ps-item.ps-radio .ps-check { border-radius: 50%; }
  .ps-swatches { display: grid; grid-template-columns: repeat(5, 28px); gap: 6px; padding: 4px 8px 8px; }
  .ps-swatch { all: unset; width: 28px; height: 28px; border-radius: 6px; cursor: pointer; border: 2px solid transparent; box-sizing: border-box; }
  .ps-swatch[aria-pressed=true] { border-color: #fff; box-shadow: 0 0 0 2px #FAC80A; }
  .ps-swatch:focus-visible { outline: 2px solid #FAC80A; }
  .ps-row { display: flex; gap: 4px; padding: 2px 8px 6px; flex-wrap: wrap; }
  .ps-chip { all: unset; padding: 4px 9px; border-radius: 999px; border: 1px solid rgba(255,255,255,.2); cursor: pointer; }
  .ps-chip[aria-pressed=true] { background: #FAC80A; color: #05131D; border-color: #FAC80A; }
  .ps-chip:focus-visible { outline: 2px solid #FAC80A; }
  .ps-status { position: fixed; left: 12px; bottom: 12px; padding: 6px 10px; border-radius: 8px; background: rgba(5,19,29,.9);
    color: #E5E7EB; font-size: 12px; z-index: 10; pointer-events: none; max-width: calc(100vw - 24px); }
  .ps-status b { color: #FAC80A; font-weight: 600; }
  .ps-toast { position: fixed; left: 50%; bottom: 52px; transform: translateX(-50%); display: flex; gap: 10px; align-items: center;
    padding: 9px 14px; border-radius: 10px; background: #05131D; color: #fff; box-shadow: 0 8px 24px rgba(5,19,29,.45);
    z-index: 30; max-width: min(560px, calc(100vw - 24px)); }
  .ps-toast[hidden] { display: none; }
  .ps-toast.ps-error { background: #C91A09; }
  .ps-toast.ps-success { background: #237841; }
  .ps-toast .ps-chip { border-color: rgba(255,255,255,.5); }
  .ps-help { position: fixed; inset: 0; display: flex; align-items: center; justify-content: center; background: rgba(5,19,29,.55); z-index: 40; }
  .ps-help[hidden] { display: none; }
  .ps-help-card { width: min(720px, calc(100vw - 32px)); max-height: calc(100vh - 64px); overflow: auto; padding: 20px 24px;
    background: #0B1F2D; border-radius: 12px; border: 1px solid rgba(255,255,255,.14); }
  .ps-help-card h3 { margin: 0 0 12px; font-size: 18px; }
  .ps-help-card dl { display: grid; grid-template-columns: max-content 1fr; gap: 6px 16px; margin: 0; }
  .ps-help-card dt { font-family: ui-monospace, monospace; color: #FAC80A; }
  .ps-help-card dd { margin: 0; color: #E5E7EB; }
  .ps-pill { position: fixed; right: 16px; bottom: 16px; display: flex; gap: 8px; align-items: center; padding: 8px 10px 8px 14px;
    background: #05131D; color: #fff; border-radius: 999px; box-shadow: 0 8px 24px rgba(5,19,29,.45); z-index: 50; }
  .ps-pill[hidden] { display: none; }
  @media (prefers-reduced-motion: no-preference) { .ps-btn, .ps-item, .ps-chip { transition: background-color .12s, color .12s; } }
  `;

  // ── Stage ────────────────────────────────────────────────────────────────

  class Stage {
    constructor(opts = {}) {
      this.opts = opts;
      this.tool = "rect";
      this.color = "#F2705E";
      this.width = 3;
      this.redactStyle = "solid";
      this.textBg = "#05131D";
      this.selected = null;     // annotation id
      this.drag = null;         // current gesture
      this.hover = null;        // { rect, color } for pick hint
      this.hits = [];           // PII scan results (scene rects)
      this.editing = null;      // { id, isNew }
      this.state = PS.recipe.emptyState();
      this.stack = new PS.CommandStack(() => this._updateButtons());
      this.assets = new Map();
      this._listeners = [];
    }

    // ── Lifecycle ──────────────────────────────────────────────────────────

    async open() {
      const settings = (await PS.platform.storage.get(SETTINGS_KEY)) || {};
      Object.assign(this, pickSettings(settings));
      this.state.scale = settings.scale || 1;
      this.saveAs = settings.saveAs !== false;
      this.state.frameStyle = settings.frameStyle || null;
      this.state.salt = settings.salt || randomSalt();
      if (!settings.salt) PS.platform.storage.set(SETTINGS_KEY, { ...settings, salt: this.state.salt });

      const photo = this.opts.photo !== undefined ? this.opts.photo : await PS.platform.captureVisible();
      this._snapshot(photo ? { dataUrl: photo } : null);
      this._buildDom();
      this.state.frame = { ...this.scene.viewport };
      this._renderDisplay();
      this._renderAll();
      this.viewportEl.scrollLeft = this.scene.viewport.x;
      this.viewportEl.scrollTop = this.scene.viewport.y;
      this._bindEvents();
      this._setTool(this.tool);
      this._loadAssets();
      this._offerRestore();
      return this;
    }

    _snapshot(photo) {
      const t0 = performance.now();
      this.scene = PS.snapshot.snapshot({ photo });
      PS.snapshot.mountOffscreen(this.scene)(); // align fixed/sticky, then detach again
      this.snapshotMs = Math.round(performance.now() - t0);
    }

    close() {
      if (this.state.annotations.length || this.state.ops.length || this.state.filters.length) this._persist(true);
      this._unbindEvents();
      if (this.host) this.host.remove();
      PS.snapshot.cleanupDefaults();
      this.host = null;
      if (PS.ui.current === this) PS.ui.current = null;
    }

    _loadAssets() {
      const urls = PS.snapshot.collectAssetUrls(this.scene.el);
      this.assetsReady = Promise.all([
        PS.snapshot.inlineAssets(urls, PS.platform.fetchAsset, this.assets),
        PS.snapshot.collectFontCss(this.scene, PS.platform.fetchAsset).catch(() => ""),
      ]);
    }

    // ── DOM ────────────────────────────────────────────────────────────────

    _buildDom() {
      const host = document.createElement("div");
      host.id = HOST_ID;
      host.setAttribute("style", "all:initial;position:fixed;inset:0;z-index:2147483647;display:block;");
      const sr = host.attachShadow({ mode: "open" });
      sr.innerHTML = `<style>${CSS}</style>
        <div class="ps-viewport" part="viewport">
          <div class="ps-canvas">
            <div class="ps-scene-slot"></div>
            <svg class="ps-ann" xmlns="http://www.w3.org/2000/svg"></svg>
            <svg class="ps-overlay" xmlns="http://www.w3.org/2000/svg"></svg>
            <div class="ps-hit" data-cursor="crosshair"></div>
          </div>
        </div>
        <div class="ps-ui">
          <div class="ps-dock" role="toolbar" aria-label="Palikkashot"></div>
          <div class="ps-menu" hidden role="menu"></div>
          <div class="ps-status" aria-live="polite"></div>
          <div class="ps-toast" hidden role="status"></div>
          <div class="ps-help" hidden><div class="ps-help-card"></div></div>
          <div class="ps-pill" hidden></div>
        </div>`;
      document.documentElement.appendChild(host);
      this.host = host;
      this.shadow = sr;
      const $ = (s) => sr.querySelector(s);
      this.viewportEl = $(".ps-viewport");
      this.canvasEl = $(".ps-canvas");
      this.slotEl = $(".ps-scene-slot");
      this.annEl = $(".ps-ann");
      this.overlayEl = $(".ps-overlay");
      this.hitEl = $(".ps-hit");
      this.dockEl = $(".ps-dock");
      this.menuEl = $(".ps-menu");
      this.statusEl = $(".ps-status");
      this.toastEl = $(".ps-toast");
      this.helpEl = $(".ps-help");
      this.pillEl = $(".ps-pill");
      const { width: w, height: h } = this.scene;
      for (const el of [this.canvasEl, this.hitEl]) { el.style.width = `${w}px`; el.style.height = `${h}px`; }
      for (const el of [this.annEl, this.overlayEl]) {
        el.setAttribute("width", w); el.setAttribute("height", h); el.setAttribute("viewBox", `0 0 ${w} ${h}`);
      }
      this.viewportEl.style.background = this.scene.background;
      this._buildDock();
    }

    _buildDock() {
      const ic = PS.icons.icon;
      const t = (id) => TOOLS.find((x) => x.id === id);
      const toolBtn = (id) => `<button class="ps-btn" data-tool="${id}" aria-pressed="false" title="${t(id).label} (${t(id).key.toUpperCase()})" aria-label="${t(id).label}">${ic(id === "frame" ? "frame" : id)}</button>`;
      const btn = (action, iconName, label, extra = "") => `<button class="ps-btn" data-action="${action}" title="${label}" aria-label="${label}" ${extra}>${ic(iconName)}</button>`;
      const menuBtn = (menu, inner, label) => `<button class="ps-btn" data-menu="${menu}" title="${label}" aria-label="${label}" aria-haspopup="menu">${inner}<span class="ps-caret">${ic("chevron")}</span></button>`;
      this.dockEl.innerHTML = [
        `<span class="ps-btn ps-grip" data-grip title="Drag to move">${ic("grip")}</span>`,
        `<span class="ps-sep"></span>`,
        ...["select", "rect", "ellipse", "arrow", "text", "callout", "highlight", "spotlight"].map(toolBtn),
        `<span class="ps-sep"></span>`,
        menuBtn("style", `<span class="ps-dot"></span>`, "Colour & stroke"),
        `<span class="ps-sep"></span>`,
        toolBtn("redact"), toolBtn("anonymize"),
        btn("scan", "scan", "Find personal data (emails, phones, HETU, IBAN, names…)"),
        `<span class="ps-sep"></span>`,
        menuBtn("simplify", ic("simplify"), "Simplify: wireframe, skeleton text, placeholders…"),
        toolBtn("keep"), toolBtn("hide"), toolBtn("edit"),
        `<span class="ps-sep"></span>`,
        btn("undo", "undo", "Undo (Ctrl+Z)"), btn("redo", "redo", "Redo (Ctrl+Shift+Z)"),
        `<span class="ps-sep"></span>`,
        toolBtn("frame"), menuBtn("size", `<span data-size-label>1×</span>`, "Frame size, scale and border"),
        `<span class="ps-sep"></span>`,
        `<button class="ps-btn ps-primary" data-action="copy" title="Copy image (Ctrl+C)" aria-label="Copy image">${ic("copy")}<span>Copy</span></button>`,
        menuBtn("save", ic("save"), "Save PNG / SVG / recipe"),
        btn("retake", "retake", "Retake: interact with the live page, then snapshot again"),
        btn("help", "help", "Shortcuts (?)"),
        btn("close", "close", "Close (Esc)"),
      ].join("");
      if (this.dockPos && this.dockPos.left) {
        Object.assign(this.dockEl.style, { translate: "none", left: this.dockPos.left, top: this.dockPos.top });
      }
      this._updateButtons();
    }

    _updateButtons() {
      if (!this.dockEl) return;
      for (const b of this.dockEl.querySelectorAll("[data-tool]")) b.setAttribute("aria-pressed", String(b.dataset.tool === this.tool));
      const undo = this.dockEl.querySelector("[data-action=undo]");
      const redo = this.dockEl.querySelector("[data-action=redo]");
      if (undo) undo.setAttribute("aria-disabled", String(!this.stack.canUndo));
      if (redo) redo.setAttribute("aria-disabled", String(!this.stack.canRedo));
      const dot = this.dockEl.querySelector(".ps-dot");
      if (dot) dot.style.background = this.color;
      const simplify = this.dockEl.querySelector("[data-menu=simplify]");
      if (simplify) simplify.classList.toggle("ps-has-filters", this.state.filters.length > 0);
      const size = this.dockEl.querySelector("[data-size-label]");
      if (size) size.textContent = `${this.state.scale}×`;
    }

    // ── State ──────────────────────────────────────────────────────────────

    /** Apply a change as one undoable step. `fn(draft)` mutates a copy of the state. */
    commit(label, fn) {
      const before = clone(this.state);
      const draft = clone(this.state);
      fn(draft);
      if (JSON.stringify(draft) === JSON.stringify(before)) return false;
      const after = clone(draft);
      this.stack.push({ label, do: () => this._setState(clone(after)), undo: () => this._setState(clone(before)) });
      this._setState(draft);
      return true;
    }

    _setState(next) {
      const prev = this.state;
      this.state = next;
      const domKey = (s) => JSON.stringify([s.ops, s.filters, s.keep, s.options, s.salt]);
      if (domKey(prev) !== domKey(next)) this._renderDisplay();
      if (this.selected && !next.annotations.some((a) => a.id === this.selected)) this.selected = null;
      this._renderAll();
      this._persist();
    }

    undo() { this._finishEdit(); this.stack.undo(); }
    redo() { this._finishEdit(); this.stack.redo(); }

    _persist(now = false) {
      clearTimeout(this._persistTimer);
      const save = () => {
        try {
          const recipe = PS.recipe.fromState(this.scene, this.state);
          PS.platform.storage.set(recipeKey(), { savedAt: Date.now(), recipe });
        } catch (_) { /* never let persistence break editing */ }
      };
      if (now) save(); else this._persistTimer = setTimeout(save, 400);
    }

    async _offerRestore() {
      if (this.opts.restore === false) return;
      const saved = await PS.platform.storage.get(recipeKey());
      if (!saved || !saved.recipe) return;
      const r = saved.recipe;
      const n = (r.annotations || []).length + (r.ops || []).length + (r.filters || []).length;
      if (!n) return;
      this.toast(`Restore your last setup for this page (${(r.annotations || []).length} annotations)?`, "info", 9000, [
        ["Restore", () => this.loadRecipe(r)],
      ]);
    }

    // ── Rendering ──────────────────────────────────────────────────────────

    _renderDisplay() {
      const root = PS.recipe.derive(this.scene, this.state);
      this.slotEl.replaceChildren(root);
      this.displayRoot = root;
      this.hits = [];
    }

    _renderAll() {
      this._renderAnnotations();
      this._renderOverlay();
      this._renderStatus();
      this._updateButtons();
    }

    _visibleAnnotations() {
      let list = this.state.annotations;
      if (this.drag && this.drag.preview) {
        list = list.filter((a) => a.id !== this.drag.preview.id).concat([this.drag.preview]);
      }
      if (this.editing) list = list.filter((a) => a.id !== this.editing.id);
      return list;
    }

    _renderAnnotations() {
      this.annEl.innerHTML = A().toSvgMarkup(this._visibleAnnotations(), {
        mode: "stage", bounds: { x: 0, y: 0, w: this.scene.width, h: this.scene.height },
      });
    }

    _renderOverlay() {
      const { width: W, height: H } = this.scene;
      const f = this._frame();
      let s = "";
      // Frame: dim outside, dashed border, size label.
      s += `<path d="M0,0h${W}v${H}h${-W}zM${f.x},${f.y}v${f.h}h${f.w}v${-f.h}z" fill="#05131D" fill-opacity="${this.tool === "frame" ? 0.45 : 0.28}" fill-rule="evenodd"/>`;
      s += `<rect x="${f.x}" y="${f.y}" width="${f.w}" height="${f.h}" fill="none" stroke="#FAC80A" stroke-width="1.5" stroke-dasharray="6 4"/>`;
      if (this.tool === "frame") {
        for (const hd of frameHandles(f)) s += handleMarkup(hd.x, hd.y);
        s += `<text x="${f.x + 6}" y="${f.y - 8 < 12 ? f.y + 18 : f.y - 8}" fill="#FAC80A" font-size="12" font-weight="600" font-family="sans-serif" paint-order="stroke" stroke="#05131D" stroke-width="3">${Math.round(f.w)} × ${Math.round(f.h)}</text>`;
      }
      // Keep markers (stage only).
      for (const id of this.state.keep) {
        const el = this._displayed(id);
        if (!el) continue;
        const r = this._rectOf(el);
        s += `<rect x="${r.x - 2}" y="${r.y - 2}" width="${r.w + 4}" height="${r.h + 4}" fill="none" stroke="#237841" stroke-width="2" stroke-dasharray="5 3"/>`;
        s += `<circle cx="${r.x + r.w}" cy="${r.y}" r="7" fill="#237841"/><path d="M${r.x + r.w - 3},${r.y} l2,2.5 4,-5" stroke="#fff" stroke-width="1.6" fill="none"/>`;
      }
      // PII scan hits.
      for (const hit of this.hits) {
        s += `<rect x="${hit.rect.x - 2}" y="${hit.rect.y - 2}" width="${hit.rect.w + 4}" height="${hit.rect.h + 4}" rx="3" fill="#AC78BA" fill-opacity=".18" stroke="#AC78BA" stroke-width="1.5"/>`;
      }
      // Hover hint for pick tools / Ctrl+wrap / snapping.
      if (this.hover) {
        const r = this.hover.rect;
        s += `<rect x="${r.x}" y="${r.y}" width="${r.w}" height="${r.h}" fill="${this.hover.color}" fill-opacity=".1" stroke="${this.hover.color}" stroke-width="2" stroke-dasharray="${this.hover.dashed ? "4 3" : ""}"/>`;
        if (this.hover.label) {
          s += `<text x="${r.x}" y="${r.y > 18 ? r.y - 6 : r.y + r.h + 14}" fill="${this.hover.color}" font-size="12" font-weight="600" font-family="sans-serif" paint-order="stroke" stroke="#05131D" stroke-width="3">${escapeXml(this.hover.label)}</text>`;
        }
      }
      // Selection.
      const sel = this._selectedAnnotation();
      if (sel) {
        const b = A().bbox(sel);
        s += `<rect x="${b.x - 4}" y="${b.y - 4}" width="${b.w + 8}" height="${b.h + 8}" fill="none" stroke="#3B82F6" stroke-width="1" stroke-dasharray="4 3"/>`;
        for (const hd of A().handles(sel)) s += handleMarkup(hd.x, hd.y);
      }
      this.overlayEl.innerHTML = s;
    }

    _renderStatus() {
      const f = this._frame();
      const tool = TOOLS.find((t) => t.id === this.tool);
      const hint = {
        select: "Click to select · drag to move · Del removes · arrows nudge",
        rect: "Drag to draw · Ctrl/⌘+click wraps an element · Shift = square · Alt = no snapping",
        ellipse: "Drag to draw · Ctrl/⌘+click wraps an element · Shift = circle",
        arrow: "Drag from label to target · Ctrl/⌘+click points at an element",
        text: "Click to type · Enter commits · Shift+Enter new line",
        callout: "Click to place the next number · drag to size it",
        highlight: "Drag over text to highlight · Ctrl/⌘+click an element",
        spotlight: "Drag the area to keep bright · Ctrl/⌘+click an element",
        redact: `Drag to redact (${this.redactStyle}) · Ctrl/⌘+click an element`,
        anonymize: "Click text or a field to swap in realistic fake data · Shift = parent",
        keep: "Click an element to keep it detailed when simplifying · Shift = parent",
        hide: "Click an element to hide it from the shot · Shift = parent",
        edit: "Click an element to rewrite its text",
        frame: "Drag to set the export frame · Ctrl/⌘+click an element to frame it",
      }[this.tool] || "";
      const px = `${Math.round(f.w * this.state.scale)}×${Math.round(f.h * this.state.scale)} px`;
      this.statusEl.innerHTML = `<b>${escapeXml(tool ? tool.label : "")}</b> · ${escapeXml(hint)} · Frame ${Math.round(f.w)}×${Math.round(f.h)} @${this.state.scale}× → ${px}`;
    }

    // ── Geometry helpers ───────────────────────────────────────────────────

    _frame() {
      const f = this.state.frame || this.scene.viewport;
      return { x: f.x, y: f.y, w: f.w, h: f.h };
    }

    _toScene(e) {
      const r = this.canvasEl.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    }

    _rectOf(el) {
      const c = this.canvasEl.getBoundingClientRect();
      const r = el.getBoundingClientRect();
      return { x: r.left - c.left, y: r.top - c.top, w: r.width, h: r.height };
    }

    _displayed(id) {
      return this.displayRoot ? this.displayRoot.querySelector(`[data-ps-id="${CSS_escape(id)}"]`) : null;
    }

    /** Deepest scene element under a client point (skipping html/body clones and pseudo spans). */
    _elementAt(clientX, clientY, parentLevels = 0) {
      const stack = this.shadow.elementsFromPoint(clientX, clientY);
      for (const el of stack) {
        if (!this.displayRoot.contains(el) || el === this.displayRoot) continue;
        let target = el.closest("[data-ps-id]");
        if (!target) continue;
        for (let i = 0; i < parentLevels && target.parentElement && target.parentElement.closest("[data-ps-id]"); i++) {
          target = target.parentElement.closest("[data-ps-id]");
        }
        const live = this.scene.orig(target.dataset.psId);
        if (live && (live.tagName === "HTML" || live.tagName === "BODY")) return null;
        return target;
      }
      return null;
    }

    _snapPoint(p, clientX, clientY, noSnap = false) {
      if (noSnap) return { ...p, rect: null };
      const el = this._elementAt(clientX, clientY);
      if (!el) return { ...p, rect: null };
      const r = this._rectOf(el);
      let { x, y } = p;
      let snapped = false;
      for (const ex of [r.x, r.x + r.w]) if (Math.abs(x - ex) < SNAP) { x = ex; snapped = true; }
      for (const ey of [r.y, r.y + r.h]) if (Math.abs(y - ey) < SNAP) { y = ey; snapped = true; }
      return { x, y, rect: snapped ? r : null };
    }

    _selectedAnnotation() {
      return this.selected ? this.state.annotations.find((a) => a.id === this.selected) || null : null;
    }

    _annotationAt(p) {
      const list = this.state.annotations;
      for (let i = list.length - 1; i >= 0; i--) if (A().hitTest(list[i], p.x, p.y)) return list[i];
      return null;
    }

    _anchorFor(a, el, mode) {
      const id = el.dataset.psId;
      const live = this.scene.orig(id);
      if (!live) return a;
      return { ...a, anchor: { target: PS.anchor.describe(live), ref: this._rectOf(el), mode } };
    }

    /** Freehand annotations anchor (pin) to the deepest element under their key point. */
    _autoAnchor(a) {
      const b = A().bbox(a);
      const key = a.type === "arrow" ? { x: a.x2, y: a.y2 } : a.type === "callout" ? { x: a.cx, y: a.cy } : { x: b.x + b.w / 2, y: b.y + b.h / 2 };
      const c = this.canvasEl.getBoundingClientRect();
      const el = this._elementAt(key.x + c.left, key.y + c.top);
      if (!el) return a;
      return this._anchorFor(a, el, "pin");
    }

    // ── Events ─────────────────────────────────────────────────────────────

    _on(target, type, fn, opts) {
      target.addEventListener(type, fn, opts);
      this._listeners.push(() => target.removeEventListener(type, fn, opts));
    }

    _bindEvents() {
      this._on(this.hitEl, "pointerdown", (e) => this._onDown(e));
      this._on(this.hitEl, "pointermove", (e) => this._onMove(e));
      this._on(this.hitEl, "pointerup", (e) => this._onUp(e));
      this._on(this.hitEl, "pointercancel", () => { this.drag = null; this._renderAll(); });
      this._on(this.hitEl, "dblclick", (e) => this._onDblClick(e));
      this._on(this.hitEl, "contextmenu", (e) => e.preventDefault());
      this._on(this.dockEl, "click", (e) => this._onDockClick(e));
      this._on(this.dockEl, "pointerdown", (e) => this._onGrip(e));
      this._on(this.menuEl, "click", (e) => this._onMenuClick(e));
      this._on(this.toastEl, "click", (e) => this._onToastClick(e));
      this._on(this.pillEl, "click", (e) => this._onPillClick(e));
      this._on(this.helpEl, "click", () => { this.helpEl.hidden = true; });
      this._on(this.viewportEl, "scroll", () => this._closeMenu(), { passive: true });
      // Keyboard: capture phase on window so page shortcuts never fire while the stage is open.
      this._on(window, "keydown", (e) => this._onKey(e), true);
      this._on(window, "keyup", (e) => this._onKeyUp(e), true);
      this._on(window, "keypress", (e) => { if (this._isStageEvent(e)) e.stopImmediatePropagation(); }, true);
      this._on(window, "resize", () => this._renderAll());
      if (document.activeElement && document.activeElement !== document.body) {
        try { document.activeElement.blur(); } catch (_) { /* ignore */ }
      }
    }

    _unbindEvents() {
      for (const off of this._listeners) off();
      this._listeners = [];
    }

    _isStageEvent() {
      return !!this.host && !this._suspended;
    }

    _onDown(e) {
      if (e.button !== 0) return;
      this._closeMenu();
      if (this.editing) { this._finishEdit(); return; }
      e.preventDefault();
      this.hitEl.setPointerCapture(e.pointerId);
      const p = this._toScene(e);
      const mod = e.ctrlKey || e.metaKey;
      const tool = this.tool;

      if (tool === "select") {
        const sel = this._selectedAnnotation();
        const handle = sel && A().handles(sel).find((h) => Math.hypot(h.x - p.x, h.y - p.y) <= 8);
        if (handle) { this.drag = { kind: "resize", start: p, orig: sel, handle: handle.id }; return; }
        const hit = this._annotationAt(p);
        this.selected = hit ? hit.id : null;
        if (hit) this.drag = { kind: "move", start: p, orig: hit };
        this._renderAll();
        return;
      }
      if (tool === "frame") {
        const f = this._frame();
        const handle = frameHandles(f).find((h) => Math.hypot(h.x - p.x, h.y - p.y) <= 9);
        if (mod) { this._frameElement(e); return; }
        if (handle) { this.drag = { kind: "frame-resize", start: p, orig: f, handle: handle.id }; return; }
        if (inside(p, f)) { this.drag = { kind: "frame-move", start: p, orig: f }; return; }
        this.drag = { kind: "frame-new", start: p };
        return;
      }
      if (PICK_TOOLS.has(tool)) { this._pick(e); return; }
      if (mod && (DRAW_TOOLS.has(tool) || tool === "callout")) { this._wrapElement(e); return; }
      if (tool === "text") { this._startText(p); return; }

      // Drawing: a quick click on an existing annotation selects it instead of drawing.
      const hit = this._annotationAt(p);
      if (hit && tool !== "callout") {
        this.drag = { kind: "maybe-select", start: p, hit };
        return;
      }
      const start = DRAW_TOOLS.has(tool) && tool !== "arrow" ? this._snapPoint(p, e.clientX, e.clientY, e.altKey) : p;
      this.drag = { kind: "draw", start: { x: start.x, y: start.y }, preview: null };
      if (tool === "callout") this._updateDraw(p, e);
    }

    _onMove(e) {
      const p = this._toScene(e);
      const d = this.drag;
      if (!d) { this._updateHover(e); return; }
      if (d.kind === "maybe-select") {
        if (Math.hypot(p.x - d.start.x, p.y - d.start.y) > 4) {
          this.drag = { kind: "draw", start: d.start, preview: null };
          this._updateDraw(p, e);
        }
        return;
      }
      if (d.kind === "draw") { this._updateDraw(p, e); return; }
      const dx = p.x - d.start.x, dy = p.y - d.start.y;
      if (d.kind === "move") { d.preview = A().translate(d.orig, dx, dy); this._renderAnnotationsAndOverlay(d.preview); return; }
      if (d.kind === "resize") { d.preview = A().resize(d.orig, d.handle, dx, dy); this._renderAnnotationsAndOverlay(d.preview); return; }
      if (d.kind === "frame-new") { d.frame = clampFrame(PS.normRect(d.start.x, d.start.y, p.x, p.y), this.scene); this._previewFrame(d.frame); return; }
      if (d.kind === "frame-move") { d.frame = clampFrame({ ...d.orig, x: d.orig.x + dx, y: d.orig.y + dy }, this.scene, true); this._previewFrame(d.frame); return; }
      if (d.kind === "frame-resize") { d.frame = clampFrame(resizeRect(d.orig, d.handle, dx, dy), this.scene); this._previewFrame(d.frame); }
    }

    _renderAnnotationsAndOverlay(preview) {
      this._renderAnnotations();
      const keep = this.selected;
      this._renderOverlay();
      if (preview && keep) {
        const b = A().bbox(preview);
        this.overlayEl.insertAdjacentHTML("beforeend", `<rect x="${b.x - 4}" y="${b.y - 4}" width="${b.w + 8}" height="${b.h + 8}" fill="none" stroke="#3B82F6" stroke-dasharray="4 3"/>`);
      }
    }

    _previewFrame(f) {
      const saved = this.state.frame;
      this.state.frame = f;
      this._renderOverlay();
      this._renderStatus();
      this.state.frame = saved;
    }

    _updateDraw(p, e) {
      const d = this.drag;
      let end = p;
      if (DRAW_TOOLS.has(this.tool) && this.tool !== "arrow") {
        const s = this._snapPoint(p, e.clientX, e.clientY, e.altKey);
        end = s;
        this.hover = s.rect ? { rect: s.rect, color: PICK_COLORS.wrap, dashed: true } : null;
      }
      const id = d.preview ? d.preview.id : PS.uid("ann");
      d.preview = {
        id,
        ...A().fromDrag(this.tool, d.start.x, d.start.y, end.x, end.y, {
          color: this.color, width: this.width, square: e.shiftKey, redactStyle: this.redactStyle,
          number: this._nextNumber(), calloutSize: this.lastCalloutSize, highlightColor: this.color,
        }),
      };
      this._renderAnnotations();
      this._renderOverlay();
    }

    _onUp(e) {
      const d = this.drag;
      this.drag = null;
      try { this.hitEl.releasePointerCapture(e.pointerId); } catch (_) { /* not captured */ }
      if (!d) return;
      if (d.kind === "maybe-select") {
        this.selected = d.hit.id;
        this._setTool("select");
        return;
      }
      if (d.kind === "draw" && d.preview) {
        const a = d.preview;
        this.hover = null;
        if (A().isTrivial(a)) { this._renderAll(); return; }
        if (a.type === "callout") this.lastCalloutSize = a.r;
        const anchored = this._autoAnchor(a);
        this.commit(`Add ${a.type}`, (s) => { s.annotations.push(anchored); });
        this.selected = a.id;
        this._renderAll();
        return;
      }
      if ((d.kind === "move" || d.kind === "resize") && d.preview) {
        const next = d.preview;
        this.commit(d.kind === "move" ? "Move" : "Resize", (s) => {
          const i = s.annotations.findIndex((x) => x.id === next.id);
          if (i >= 0) s.annotations[i] = next.anchor && d.kind === "resize" ? { ...next, anchor: { ...next.anchor, mode: "pin" } } : next;
        });
        this._renderAll();
        return;
      }
      if (d.kind && d.kind.startsWith("frame") && d.frame) {
        if (d.frame.w < 16 || d.frame.h < 16) { this._renderAll(); return; }
        const f = d.frame;
        this.commit("Frame", (s) => { s.frame = { x: Math.round(f.x), y: Math.round(f.y), w: Math.round(f.w), h: Math.round(f.h) }; });
      }
      this._renderAll();
    }

    _onDblClick(e) {
      const p = this._toScene(e);
      const hit = this._annotationAt(p);
      if (hit && hit.type === "text") this._editText(hit, false);
      else if (hit && hit.type === "callout") {
        this.commit("Renumber", (s) => {
          const a = s.annotations.find((x) => x.id === hit.id);
          if (a) a.number = a.number + 1;
        });
      }
    }

    _updateHover(e) {
      const mod = e.ctrlKey || e.metaKey;
      const tool = this.tool;
      let hover = null;
      let cursor = "crosshair";
      if (PICK_TOOLS.has(tool) || (mod && (DRAW_TOOLS.has(tool) || tool === "callout" || tool === "frame"))) {
        const el = this._elementAt(e.clientX, e.clientY, e.shiftKey ? 1 : 0);
        if (el) {
          const kind = PICK_TOOLS.has(tool) ? tool : (tool === "frame" ? "frame" : "wrap");
          const live = this.scene.orig(el.dataset.psId);
          hover = { rect: this._rectOf(el), color: PICK_COLORS[kind], label: live ? describeShort(live) : "" };
        }
        cursor = "pointer";
      } else if (tool === "select") {
        const p = this._toScene(e);
        const sel = this._selectedAnnotation();
        const h = sel && A().handles(sel).find((x) => Math.hypot(x.x - p.x, x.y - p.y) <= 8);
        cursor = h ? h.cursor : (this._annotationAt(p) ? "move" : "default");
      } else if (tool === "text") {
        cursor = "text";
      } else if (tool === "frame") {
        const p = this._toScene(e);
        const h = frameHandles(this._frame()).find((x) => Math.hypot(x.x - p.x, x.y - p.y) <= 9);
        cursor = h ? h.cursor : (inside(p, this._frame()) ? "move" : "crosshair");
      }
      this.hitEl.dataset.cursor = cursor;
      const changed = JSON.stringify(hover) !== JSON.stringify(this.hover);
      this.hover = hover;
      if (changed) this._renderOverlay();
    }

    // ── Element actions ────────────────────────────────────────────────────

    _wrapElement(e) {
      const el = this._elementAt(e.clientX, e.clientY, e.shiftKey ? 1 : 0);
      if (!el) return;
      const r = this._rectOf(el);
      const tool = this.tool;
      const id = PS.uid("ann");
      let a;
      if (tool === "callout") {
        const size = this.lastCalloutSize || 28;
        a = { id, type: "callout", cx: r.x, cy: r.y, r: size, color: this.color, number: this._nextNumber() };
        a = this._anchorFor(a, el, "pin");
      } else if (tool === "arrow") {
        const fromLeft = r.x > 120;
        const tip = fromLeft ? { x: r.x - 4, y: r.y + r.h / 2 } : { x: r.x + r.w + 4, y: r.y + r.h / 2 };
        a = { id, type: "arrow", x1: tip.x + (fromLeft ? -90 : 90), y1: tip.y - 50, x2: tip.x, y2: tip.y, color: this.color, width: this.width };
        a = this._anchorFor(a, el, "pin");
      } else {
        const pad = tool === "redact" || tool === "highlight" ? 2 : WRAP_PAD;
        const box = PS.padRect(r, pad);
        a = { id, ...A().fromDrag(tool, box.x, box.y, box.x + box.w, box.y + box.h, {
          color: this.color, width: this.width, redactStyle: this.redactStyle, highlightColor: this.color,
        }) };
        a = this._anchorFor(a, el, "wrap");
      }
      this.commit(`Wrap ${tool}`, (s) => { s.annotations.push(a); });
      this.selected = a.id;
      this._renderAll();
    }

    _frameElement(e) {
      const el = this._elementAt(e.clientX, e.clientY, e.shiftKey ? 1 : 0);
      if (!el) return;
      const pad = 16;
      const r = clampFrame(PS.padRect(this._rectOf(el), pad), this.scene);
      const live = this.scene.orig(el.dataset.psId);
      this.commit("Frame element", (s) => {
        s.frame = { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.w), h: Math.round(r.h) };
        if (live) s.frame.target = PS.anchor.describe(live);
        s.frame.pad = pad;
      });
    }

    _pick(e) {
      const el = this._elementAt(e.clientX, e.clientY, e.shiftKey ? 1 : 0);
      if (!el) return;
      const id = el.dataset.psId;
      const tool = this.tool;
      if (tool === "keep") {
        this.commit("Keep detail", (s) => {
          s.keep = s.keep.includes(id) ? s.keep.filter((k) => k !== id) : s.keep.concat([id]);
        });
        if (!this.state.filters.length && this.state.keep.length === 1) {
          this.toast("Marked as Keep. Now open Simplify ▸ Wireframe or Focus.", "info", 4000);
        }
      } else if (tool === "hide") {
        this.commit("Hide element", (s) => { s.ops.push({ op: "hide", id }); });
      } else if (tool === "anonymize") {
        const probe = this.displayRoot.querySelector(`[data-ps-id="${CSS_escape(id)}"]`);
        const kind = probe ? PS.anonymize.classify(probe.textContent || probe.getAttribute("value") || "") : "text";
        this.commit("Anonymize", (s) => { s.ops.push({ op: "anonymize", id }); });
        this.toast(`Replaced with fake ${kind === "text" ? "text" : kind}. Same input → same fake everywhere.`, "success", 2200);
      } else if (tool === "edit") {
        this._editElementText(el);
      }
      this.hover = null;
      this._renderOverlay();
    }

    _editElementText(el) {
      const id = el.dataset.psId;
      const isField = el.tagName === "INPUT" || el.tagName === "TEXTAREA";
      const current = isField ? (el.getAttribute("value") ?? el.textContent) : el.textContent.trim();
      const r = this._rectOf(el);
      const ta = this._makeEditor(r.x, r.y, Math.max(120, r.w), parseFloat(getComputedStyle(el).fontSize) || 16, current);
      ta.dataset.mode = "element";
      this.editing = { elementId: id, ta, original: current };
      ta.focus();
      ta.select();
    }

    _nextNumber() {
      return 1 + this.state.annotations.filter((a) => a.type === "callout").reduce((m, a) => Math.max(m, a.number), 0);
    }

    // ── Text annotations ───────────────────────────────────────────────────

    _startText(p) {
      const a = { id: PS.uid("ann"), type: "text", x: p.x, y: p.y - 10, text: "", color: this.color, size: 18, bg: this.textBg };
      this._editText(a, true);
    }

    _makeEditor(x, y, w, size, value) {
      const ta = document.createElement("textarea");
      ta.className = "ps-editor";
      ta.value = value;
      ta.style.left = `${x}px`;
      ta.style.top = `${y}px`;
      ta.style.minWidth = `${w}px`;
      ta.style.fontSize = `${size}px`;
      ta.setAttribute("aria-label", "Text");
      const fit = () => {
        const m = A().measureText(ta.value || " ", size);
        ta.style.width = `${Math.max(w, m.w + size)}px`;
        ta.style.height = `${m.h + 4}px`;
      };
      ta.addEventListener("input", fit);
      ta.addEventListener("keydown", (ev) => {
        if (ev.key === "Enter" && !ev.shiftKey) { ev.preventDefault(); this._finishEdit(); }
        else if (ev.key === "Escape") { ev.preventDefault(); this._finishEdit(true); }
        ev.stopPropagation();
      });
      fit();
      this.canvasEl.appendChild(ta);
      return ta;
    }

    _editText(a, isNew) {
      this._finishEdit();
      const pad = a.bg ? a.size * 0.35 : 0;
      const ta = this._makeEditor(a.x + pad, a.y + pad, 60, a.size, a.text);
      ta.style.color = a.bg ? A().contrastText(a.bg) : a.color;
      if (a.bg) ta.style.background = a.bg;
      this.editing = { id: a.id, isNew, ta, annotation: a };
      this._renderAnnotations();
      ta.focus({ preventScroll: true }); // synchronous: typing may start right after the click
    }

    _finishEdit(cancel = false) {
      const ed = this.editing;
      if (!ed) return;
      this.editing = null;
      const value = ed.ta.value;
      ed.ta.remove();
      if (ed.elementId) {
        if (!cancel && value !== ed.original) {
          this.commit("Edit text", (s) => { s.ops.push({ op: "setText", id: ed.elementId, text: value }); });
        }
        this._renderAll();
        return;
      }
      if (cancel && ed.isNew) { this._renderAll(); return; }
      const text = cancel ? ed.annotation.text : value;
      if (!text.trim()) {
        if (!ed.isNew) this.commit("Delete text", (s) => { s.annotations = s.annotations.filter((x) => x.id !== ed.id); });
        this._renderAll();
        return;
      }
      const next = { ...ed.annotation, text };
      this.commit(ed.isNew ? "Add text" : "Edit text", (s) => {
        const i = s.annotations.findIndex((x) => x.id === ed.id);
        if (i >= 0) s.annotations[i] = next; else s.annotations.push(this._autoAnchor(next));
      });
      this.selected = next.id;
      this._renderAll();
    }

    // ── Keyboard ───────────────────────────────────────────────────────────

    _onKey(e) {
      if (!this._isStageEvent()) return;
      const path = e.composedPath ? e.composedPath() : [];
      const inEditor = path.some((n) => n && n.classList && (n.classList.contains("ps-editor")));
      if (inEditor) return; // the editor's own handler stops propagation towards the page
      const mod = e.ctrlKey || e.metaKey;
      const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
      let handled = true;
      if (key === "Escape") {
        if (!this.helpEl.hidden) this.helpEl.hidden = true;
        else if (!this.menuEl.hidden) this._closeMenu();
        else if (this.drag) { this.drag = null; this._renderAll(); }
        else if (this.selected) { this.selected = null; this._renderAll(); }
        else if (this.hits.length) { this.hits = []; this._renderAll(); }
        else this.close();
      } else if (mod && key === "z" && !e.shiftKey) this.undo();
      else if (mod && ((key === "z" && e.shiftKey) || key === "y")) this.redo();
      else if (mod && key === "c") this.copy();
      else if (mod && key === "s") this.save(e.shiftKey ? "svg" : "png");
      else if (mod && key === "d" && this.selected) this._duplicateSelected();
      else if (mod) handled = false; // leave other browser shortcuts alone
      else if ((key === "Delete" || key === "Backspace") && this.selected) this._deleteSelected();
      else if (key.startsWith("Arrow") && this.selected) this._nudge(key, e.shiftKey ? 10 : 1);
      else if (key === "?") this._toggleHelp();
      else if (key === "Enter" && this.selected) {
        const sel = this._selectedAnnotation();
        if (sel && sel.type === "text") this._editText(sel, false);
      } else if (key === "Control" || key === "Meta" || key === "Shift" || key === "Alt") handled = false;
      else {
        const tool = TOOLS.find((t) => t.key === key);
        if (tool) this._setTool(tool.id);
        else if (key === "[") this._cycleRedact();
        else handled = !e.altKey && key.length === 1; // swallow other printable keys from the page
      }
      if (handled) { e.preventDefault(); }
      e.stopImmediatePropagation();
    }

    _onKeyUp(e) {
      if (!this._isStageEvent()) return;
      e.stopImmediatePropagation();
      if (e.key === "Control" || e.key === "Meta") { this.hover = null; this._renderOverlay(); }
    }

    _deleteSelected() {
      const id = this.selected;
      this.selected = null;
      this.commit("Delete", (s) => { s.annotations = s.annotations.filter((a) => a.id !== id); });
    }

    _duplicateSelected() {
      const sel = this._selectedAnnotation();
      if (!sel) return;
      const copy = { ...A().translate(sel, 16, 16), id: PS.uid("ann") };
      if (copy.type === "callout") copy.number = this._nextNumber();
      this.commit("Duplicate", (s) => { s.annotations.push(copy); });
      this.selected = copy.id;
      this._renderAll();
    }

    _nudge(key, step) {
      const sel = this._selectedAnnotation();
      if (!sel) return;
      const dx = key === "ArrowLeft" ? -step : key === "ArrowRight" ? step : 0;
      const dy = key === "ArrowUp" ? -step : key === "ArrowDown" ? step : 0;
      const next = A().translate(sel, dx, dy);
      this.commit("Nudge", (s) => {
        const i = s.annotations.findIndex((a) => a.id === sel.id);
        if (i >= 0) s.annotations[i] = next;
      });
    }

    _cycleRedact() {
      const styles = A().REDACT_STYLES;
      this._setRedactStyle(styles[(styles.indexOf(this.redactStyle) + 1) % styles.length]);
    }

    _setRedactStyle(style) {
      this.redactStyle = style;
      const sel = this._selectedAnnotation();
      if (sel && sel.type === "redact") {
        this.commit("Redaction style", (s) => {
          const a = s.annotations.find((x) => x.id === sel.id);
          if (a) a.style = style;
        });
      }
      this._saveSettings();
      this.toast(`Redaction: ${style}`, "info", 1200);
      this._renderStatus();
    }

    _setTool(id) {
      this._finishEdit();
      this.tool = id;
      if (id !== "select") this.selected = null;
      this.hover = null;
      this._saveSettings();
      this._renderAll();
    }

    _saveSettings() {
      PS.platform.storage.get(SETTINGS_KEY).then((cur) => {
        PS.platform.storage.set(SETTINGS_KEY, {
          ...(cur || {}), tool: this.tool, color: this.color, width: this.width, redactStyle: this.redactStyle,
          textBg: this.textBg, scale: this.state.scale, frameStyle: this.state.frameStyle, dockPos: this.dockPos || null, saveAs: this.saveAs,
        });
      });
    }

    // ── Dock & menus ───────────────────────────────────────────────────────

    _onGrip(e) {
      if (!e.target.closest("[data-grip]")) return;
      e.preventDefault();
      const dock = this.dockEl;
      const r = dock.getBoundingClientRect();
      const ox = e.clientX - r.left, oy = e.clientY - r.top;
      const move = (ev) => {
        dock.style.translate = "none";
        dock.style.left = `${PS.clamp(ev.clientX - ox, 0, window.innerWidth - r.width)}px`;
        dock.style.top = `${PS.clamp(ev.clientY - oy, 0, window.innerHeight - 40)}px`;
      };
      const up = () => {
        window.removeEventListener("pointermove", move, true);
        window.removeEventListener("pointerup", up, true);
        this.dockPos = { left: dock.style.left, top: dock.style.top };
        this._saveSettings();
      };
      window.addEventListener("pointermove", move, true);
      window.addEventListener("pointerup", up, true);
    }

    _onDockClick(e) {
      const b = e.target.closest("button");
      if (!b) return;
      if (b.dataset.tool) { this._closeMenu(); this._setTool(b.dataset.tool); return; }
      if (b.dataset.menu) { this._toggleMenu(b.dataset.menu, b); return; }
      this._closeMenu();
      const action = b.dataset.action;
      if (action === "undo") this.undo();
      else if (action === "redo") this.redo();
      else if (action === "copy") this.copy();
      else if (action === "scan") this.scanPii();
      else if (action === "retake") this.retake();
      else if (action === "help") this._toggleHelp();
      else if (action === "close") this.close();
    }

    _toggleMenu(name, anchor) {
      if (!this.menuEl.hidden && this.menuEl.dataset.menu === name) { this._closeMenu(); return; }
      this.menuEl.dataset.menu = name;
      this.menuEl.innerHTML = this._menuMarkup(name);
      this.menuEl.hidden = false;
      const r = anchor.getBoundingClientRect();
      const mw = this.menuEl.offsetWidth, mh = this.menuEl.offsetHeight;
      this.menuEl.style.left = `${PS.clamp(r.left, 8, window.innerWidth - mw - 8)}px`;
      this.menuEl.style.top = `${r.bottom + 6 + mh > window.innerHeight ? Math.max(8, r.top - mh - 6) : r.bottom + 6}px`;
      const first = this.menuEl.querySelector("button");
      if (first) first.focus({ preventScroll: true });
    }

    _closeMenu() {
      if (this.menuEl) this.menuEl.hidden = true;
    }

    _menuMarkup(name) {
      const item = (attrs, label, small, checked, radio) =>
        `<button class="ps-item${radio ? " ps-radio" : ""}" role="${radio ? "menuitemradio" : checked === undefined ? "menuitem" : "menuitemcheckbox"}" ${attrs}` +
        `${checked !== undefined ? ` aria-checked="${checked}"` : ""}>` +
        `${checked !== undefined ? '<span class="ps-check"></span>' : ""}<span>${label}${small ? `<small>${small}</small>` : ""}</span></button>`;
      if (name === "style") {
        const sw = PS.COLORS.map((c) => `<button class="ps-swatch" data-color="${c.hex}" title="${c.label}" aria-label="${c.label}" aria-pressed="${c.hex === this.color}" style="background:${c.hex}"></button>`).join("");
        const widths = [2, 3, 5, 8].map((w) => `<button class="ps-chip" data-width="${w}" aria-pressed="${w === this.width}">${w}px</button>`).join("");
        const bgs = [["#05131D", "Dark label"], ["#FFFFFF", "Light label"], ["", "No background"]]
          .map(([c, l]) => `<button class="ps-chip" data-textbg="${c}" aria-pressed="${(this.textBg || "") === c}">${l}</button>`).join("");
        return `<h4>Colour</h4><div class="ps-swatches">${sw}</div><h4>Stroke</h4><div class="ps-row">${widths}</div><h4>Text labels</h4><div class="ps-row">${bgs}</div>`;
      }
      if (name === "simplify") {
        const f = new Set(this.state.filters);
        return `<h4>Simplify the page</h4>` +
          FILTER_LABELS.map(([id, label, small]) => item(`data-filter="${id}"`, label, small, f.has(id))).join("") +
          item(`data-option="keepHeadings"`, "Keep headings & buttons readable", "Skeleton leaves UI labels as text", !!this.state.options.keepHeadings) +
          `<h4>Tips</h4><div class="ps-row" style="color:#9CA3AF">Mark the important part with Keep (K) to exempt it.</div>` +
          item(`data-action="clear-filters"`, "Clear all filters");
      }
      if (name === "size") {
        const sc = [1, 2, 3].map((s) => `<button class="ps-chip" data-scale="${s}" aria-pressed="${this.state.scale === s}">${s}×</button>`).join("");
        const presets = SIZE_PRESETS.map(([w, h]) => `<button class="ps-chip" data-preset="${w}x${h}">${w}×${h}</button>`).join("");
        const fs = this.state.frameStyle;
        return `<h4>Frame</h4>` +
          item(`data-frame="viewport"`, "Visible area") + item(`data-frame="full"`, "Full page", `${this.scene.width}×${this.scene.height}`) +
          item(`data-frame="pick"`, "Element…", "Then click an element (or Ctrl/⌘+click with any tool)") +
          `<h4>Fixed size</h4><div class="ps-row">${presets}</div>` +
          `<h4>Output scale</h4><div class="ps-row">${sc}</div>` +
          `<h4>Border</h4>` +
          item(`data-framestyle="none"`, "None", null, !fs, true) +
          item(`data-framestyle="shadow"`, "Padding + rounded shadow", "Polished look for docs", !!fs && fs.background !== "transparent", true) +
          item(`data-framestyle="transparent"`, "Rounded shadow, transparent", null, !!fs && fs.background === "transparent", true);
      }
      if (name === "save") {
        return item(`data-save="png"`, "Save PNG", "Ctrl+S") + item(`data-save="svg"`, "Save SVG", "Vector annotations over the image · Ctrl+Shift+S") +
          `<h4>Recipe</h4>` +
          item(`data-save="recipe"`, "Save recipe (.json)", "Re-generate this shot later, also headless in CI") +
          item(`data-save="load"`, "Load recipe…") +
          item(`data-save="copy-recipe"`, "Copy recipe to clipboard") +
          `<h4>Options</h4>` +
          item(`data-saveas="1"`, "Ask where to save each file", "Off: straight to Downloads/palikkashot/", this.saveAs);
      }
      if (name === "pii") {
        return `<h4>${this.hits.length} personal detail${this.hits.length === 1 ? "" : "s"} found</h4>` +
          item(`data-pii="anonymize"`, "Replace all with fake data", "Realistic, consistent fakes") +
          item(`data-pii="redact"`, "Redact all", `Style: ${this.redactStyle}`) +
          item(`data-pii="clear"`, "Dismiss");
      }
      return "";
    }

    _onMenuClick(e) {
      const b = e.target.closest("button");
      if (!b) return;
      const d = b.dataset;
      if (d.color) { this.color = d.color; this._applyToSelected({ color: d.color }); this._saveSettings(); this._refreshMenu(); this._updateButtons(); return; }
      if (d.width) { this.width = Number(d.width); this._applyToSelected({ width: this.width }); this._saveSettings(); this._refreshMenu(); return; }
      if (d.textbg !== undefined) { this.textBg = d.textbg || null; this._applyToSelected({ bg: this.textBg }, "text"); this._saveSettings(); this._refreshMenu(); return; }
      if (d.filter) { this.toggleFilter(d.filter); this._refreshMenu(); return; }
      if (d.option) {
        this.commit("Option", (s) => { s.options = { ...s.options, [d.option]: !s.options[d.option] }; });
        this._refreshMenu();
        return;
      }
      if (d.action === "clear-filters") { this.commit("Clear filters", (s) => { s.filters = []; }); this._closeMenu(); return; }
      if (d.scale) { this.commit("Scale", (s) => { s.scale = Number(d.scale); }); this._saveSettings(); this._refreshMenu(); return; }
      if (d.preset) { const [w, h] = d.preset.split("x").map(Number); this.setFrameSize(w, h); this._closeMenu(); return; }
      if (d.frame) { this._closeMenu(); this.setFrame(d.frame); return; }
      if (d.framestyle) {
        const fs = d.framestyle === "none" ? null : { padding: 24, radius: 10, shadow: true, background: d.framestyle === "transparent" ? "transparent" : "#F3F4F6" };
        this.commit("Border", (s) => { s.frameStyle = fs; });
        this._saveSettings();
        this._refreshMenu();
        return;
      }
      if (d.saveas) { this.saveAs = !this.saveAs; this._saveSettings(); this._refreshMenu(); return; }
      if (d.save) { this._closeMenu(); if (d.save === "load") this.pickRecipe(); else if (d.save === "copy-recipe") this.copyRecipe(); else this.save(d.save); return; }
      if (d.pii) {
        this._closeMenu();
        if (d.pii === "anonymize") this.anonymizeAll();
        else if (d.pii === "redact") this.redactHits();
        else { this.hits = []; this._renderOverlay(); }
      }
    }

    _refreshMenu() {
      if (this.menuEl.hidden) return;
      const focused = this.shadow.activeElement;
      const key = focused && Object.entries(focused.dataset || {}).map(([k, v]) => `[data-${k.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)}="${v}"]`).join("");
      this.menuEl.innerHTML = this._menuMarkup(this.menuEl.dataset.menu);
      const again = key && this.menuEl.querySelector(key);
      if (again) again.focus({ preventScroll: true });
    }

    _applyToSelected(patch, onlyType) {
      const sel = this._selectedAnnotation();
      if (!sel || (onlyType && sel.type !== onlyType)) return;
      this.commit("Style", (s) => {
        const a = s.annotations.find((x) => x.id === sel.id);
        if (!a) return;
        for (const [k, v] of Object.entries(patch)) if (k in a || k === "bg") a[k] = v;
      });
    }

    // ── Commands (public: used by the dock, keyboard, tests) ───────────────

    toggleFilter(name) {
      this.commit(`Filter ${name}`, (s) => {
        s.filters = s.filters.includes(name) ? s.filters.filter((f) => f !== name) : s.filters.concat([name]);
      });
      if (name === "focus" && this.state.filters.includes("focus") && !this.state.keep.length) {
        this.toast("Focus needs Keep elements: press K and click what matters.", "info", 3500);
      }
    }

    setFrame(kind) {
      if (kind === "pick") { this._setTool("frame"); this.toast("Ctrl/⌘+click an element to frame it, or drag a frame.", "info", 3000); return; }
      const vp = { x: this.viewportEl.scrollLeft, y: this.viewportEl.scrollTop, w: this.viewportEl.clientWidth, h: this.viewportEl.clientHeight };
      const f = kind === "full" ? { x: 0, y: 0, w: this.scene.width, h: this.scene.height } : vp;
      this.commit("Frame", (s) => { s.frame = f; });
    }

    setFrameSize(w, h) {
      const f = this._frame();
      const cx = f.x + f.w / 2, cy = f.y + f.h / 2;
      const nf = clampFrame({ x: cx - w / 2, y: cy - h / 2, w: Math.min(w, this.scene.width), h: Math.min(h, this.scene.height) }, this.scene, true);
      this.commit("Frame size", (s) => { s.frame = { x: Math.round(nf.x), y: Math.round(nf.y), w: Math.round(nf.w), h: Math.round(nf.h) }; });
      if (w > this.scene.width || h > this.scene.height) this.toast(`The page is only ${this.scene.width}×${this.scene.height}; resize the window to fit ${w}×${h}.`, "info", 3500);
    }

    scanPii() {
      const hits = PS.filters.scan(this.displayRoot);
      this.hits = hits.map((h) => {
        let rect;
        if (h.field) rect = this._rectOf(h.field);
        else {
          const range = document.createRange();
          range.setStart(h.node, h.start);
          range.setEnd(h.node, h.end);
          const c = this.canvasEl.getBoundingClientRect();
          const r = range.getBoundingClientRect();
          rect = { x: r.left - c.left, y: r.top - c.top, w: r.width, h: r.height };
        }
        return { kind: h.kind, value: h.value, rect };
      }).filter((h) => h.rect.w > 0 && h.rect.h > 0);
      this._renderOverlay();
      if (!this.hits.length) {
        this.toast("No personal data detected. Use Anonymize (P) to swap names by clicking.", "info", 3500);
        return;
      }
      const kinds = [...new Set(this.hits.map((h) => h.kind))].join(", ");
      this.toast(`Found ${this.hits.length}: ${kinds}`, "info", 12000, [
        ["Fake all", () => this.anonymizeAll()],
        ["Redact all", () => this.redactHits()],
      ]);
    }

    anonymizeAll() {
      this.hits = [];
      this.commit("Anonymize all", (s) => { s.ops.push({ op: "anonymizeAll" }); });
      this.toast("Personal data replaced with consistent fake data.", "success", 2200);
    }

    redactHits() {
      const hits = this.hits.length ? this.hits : [];
      if (!hits.length) return;
      this.commit("Redact all", (s) => {
        for (const h of hits) s.annotations.push({ id: PS.uid("ann"), type: "redact", style: this.redactStyle, ...PS.padRect(h.rect, 2) });
      });
      this.hits = [];
      this._renderOverlay();
    }

    async renderOutput(format = "png") {
      await this.assetsReady;
      const opts = {
        root: this.displayRoot, region: this._frame(), scale: this.state.scale, annotations: this.state.annotations,
        assets: this.assets, frame: this.state.frameStyle,
      };
      if (format === "svg") return PS.render.renderSvg(this.scene, opts);
      try {
        return (await PS.render.render(this.scene, opts)).canvas;
      } catch (err) {
        console.warn("[Palikkashot] vector render failed, falling back to a screen capture", err);
        return this._captureFallback();
      }
    }

    /** Fallback: hide the UI, captureVisibleTab of the stage, crop the frame. */
    async _captureFallback() {
      const f = this._frame();
      const left = f.x - this.viewportEl.scrollLeft, top = f.y - this.viewportEl.scrollTop;
      if (left < 0 || top < 0 || left + f.w > window.innerWidth || top + f.h > window.innerHeight) {
        throw new Error("Frame must be fully visible for the fallback capture");
      }
      const ui = this.shadow.querySelector(".ps-ui");
      ui.style.visibility = "hidden";
      this.overlayEl.style.visibility = "hidden";
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      let dataUrl;
      try { dataUrl = await PS.platform.captureVisible(); } finally { ui.style.visibility = ""; this.overlayEl.style.visibility = ""; }
      if (!dataUrl) throw new Error("capture unavailable");
      const img = new Image();
      img.src = dataUrl;
      await img.decode();
      const k = img.naturalWidth / window.innerWidth;
      const c = document.createElement("canvas");
      c.width = Math.round(f.w * this.state.scale);
      c.height = Math.round(f.h * this.state.scale);
      c.getContext("2d").drawImage(img, left * k, top * k, f.w * k, f.h * k, 0, 0, c.width, c.height);
      return c;
    }

    /** Copy the framed shot as PNG. Must start synchronously inside the user gesture. */
    copy() {
      const blobPromise = this.renderOutput("png").then((c) => PS.render.canvasToBlob(c));
      let write;
      try {
        write = navigator.clipboard.write([new ClipboardItem({ "image/png": blobPromise })]);
      } catch (_) {
        write = blobPromise.then((b) => navigator.clipboard.write([new ClipboardItem({ "image/png": b })]));
      }
      return write.then(
        () => { this.toast("Copied to clipboard.", "success", 1800); return true; },
        (err) => { console.warn("[Palikkashot] clipboard", err); this.toast("Copy failed. Use Save instead.", "error", 3000); return false; },
      );
    }

    async save(format = "png") {
      try {
        const base = `${slug(this.scene.title || location.hostname)}-${timestamp()}`;
        if (format === "recipe") {
          const json = JSON.stringify(PS.recipe.fromState(this.scene, this.state), null, 2);
          await PS.platform.download(`data:application/json;charset=utf-8,${encodeURIComponent(json)}`, `palikkashot/${base}.recipe.json`, this.saveAs);
          return;
        }
        if (format === "svg") {
          const svg = await this.renderOutput("svg");
          await PS.platform.download(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`, `palikkashot/${base}.svg`, this.saveAs);
        } else {
          const canvas = await this.renderOutput("png");
          if (!(await PS.platform.download(canvas.toDataURL("image/png"), `palikkashot/${base}.png`, this.saveAs))) {
            this.toast("Save cancelled.", "info", 1500);
            return;
          }
        }
        this.toast("Saved.", "success", 1500);
      } catch (err) {
        console.error("[Palikkashot] save failed", err);
        this.toast(`Save failed: ${err.message}`, "error", 3500);
      }
    }

    copyRecipe() {
      const json = JSON.stringify(PS.recipe.fromState(this.scene, this.state), null, 2);
      navigator.clipboard.writeText(json).then(() => this.toast("Recipe copied.", "success", 1500),
        () => this.toast("Copy failed.", "error", 2000));
    }

    pickRecipe() {
      const input = document.createElement("input");
      input.type = "file";
      input.accept = ".json,application/json";
      input.addEventListener("change", async () => {
        const file = input.files && input.files[0];
        if (!file) return;
        try { this.loadRecipe(JSON.parse(await file.text())); } catch (err) { this.toast(`Invalid recipe: ${err.message}`, "error", 3500); }
      });
      input.click();
    }

    loadRecipe(recipe) {
      const { state, warnings } = PS.recipe.toState(this.scene, recipe);
      state.salt = recipe.salt || this.state.salt;
      this.commit("Load recipe", (s) => Object.assign(s, state, { frame: state.frame || s.frame }));
      this.toast(warnings.length ? `Restored with ${warnings.length} warning(s): ${warnings[0]}` : "Restored.", warnings.length ? "info" : "success", 4000);
      return warnings;
    }

    /** Let the user interact with the live page, then snapshot again and re-anchor everything. */
    retake() {
      this._finishEdit();
      this._closeMenu();
      this._retakeRecipe = PS.recipe.fromState(this.scene, this.state);
      this._suspended = true;
      // Shrink the host to the corner pill so the live page is usable again.
      this.host.style.cssText = "all:initial;position:fixed;right:0;bottom:0;width:0;height:0;z-index:2147483647;display:block;";
      this.viewportEl.style.display = "none";
      this.dockEl.classList.add("ps-hidden");
      this.statusEl.classList.add("ps-hidden");
      this.toastEl.hidden = true;
      this.pillEl.innerHTML = `<span>Use the page, then</span><button class="ps-chip" data-retake="go">Snapshot again</button><button class="ps-chip" data-retake="cancel">Back</button>`;
      this.pillEl.hidden = false;
    }

    async _onPillClick(e) {
      const b = e.target.closest("[data-retake]");
      if (!b) return;
      const go = b.dataset.retake === "go";
      this.pillEl.hidden = true;
      this.host.style.cssText = "all:initial;position:fixed;inset:0;z-index:2147483647;display:block;";
      this.viewportEl.style.display = "";
      this.dockEl.classList.remove("ps-hidden");
      this.statusEl.classList.remove("ps-hidden");
      this._suspended = false;
      if (!go) return;
      this.host.style.visibility = "hidden";
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const photo = await PS.platform.captureVisible();
      this.host.remove();
      this._snapshot(photo ? { dataUrl: photo } : null);
      document.documentElement.appendChild(this.host);
      this.host.style.visibility = "";
      const { width: w, height: h } = this.scene;
      for (const el of [this.canvasEl, this.hitEl]) { el.style.width = `${w}px`; el.style.height = `${h}px`; }
      for (const el of [this.annEl, this.overlayEl]) { el.setAttribute("width", w); el.setAttribute("height", h); el.setAttribute("viewBox", `0 0 ${w} ${h}`); }
      const { state, warnings } = PS.recipe.toState(this.scene, this._retakeRecipe);
      state.salt = this.state.salt;
      if (!this._retakeRecipe.frame || !this._retakeRecipe.frame.target) state.frame = this._retakeRecipe.frame;
      this.stack.clear();
      this.state = state;
      this._renderDisplay();
      this._renderAll();
      this.viewportEl.scrollLeft = this.scene.viewport.x;
      this.viewportEl.scrollTop = this.scene.viewport.y;
      this._loadAssets();
      if (warnings.length) this.toast(`${warnings.length} anchor(s) not found: ${warnings[0]}`, "info", 4000);
    }

    // ── Toast & help ───────────────────────────────────────────────────────

    toast(message, kind = "info", ms = 2200, actions = []) {
      clearTimeout(this._toastTimer);
      this._toastActions = actions;
      this.toastEl.className = `ps-toast${kind === "error" ? " ps-error" : kind === "success" ? " ps-success" : ""}`;
      this.toastEl.innerHTML = `<span>${escapeXml(message)}</span>` +
        actions.map(([label], i) => `<button class="ps-chip" data-toast="${i}">${escapeXml(label)}</button>`).join("");
      this.toastEl.hidden = false;
      this._toastTimer = setTimeout(() => { this.toastEl.hidden = true; }, ms);
    }

    _onToastClick(e) {
      const b = e.target.closest("[data-toast]");
      if (!b) return;
      this.toastEl.hidden = true;
      const action = this._toastActions[Number(b.dataset.toast)];
      if (action) action[1]();
    }

    _toggleHelp() {
      if (!this.helpEl.hidden) { this.helpEl.hidden = true; return; }
      const rows = TOOLS.map((t) => [t.key.toUpperCase(), t.label]).concat([
        ["Ctrl/⌘+click", "Wrap, point at or frame the element under the cursor (Shift: its parent)"],
        ["Shift+drag", "Square / circle"],
        ["Del", "Delete selection"], ["Arrows", "Nudge (Shift: 10 px)"], ["Ctrl+D", "Duplicate"],
        ["Ctrl+Z / Ctrl+Shift+Z", "Undo / redo"], ["Ctrl+C", "Copy image"], ["Ctrl+S / Ctrl+Shift+S", "Save PNG / SVG"],
        ["[", "Cycle redaction style (solid, pixelate, blur)"], ["Double-click", "Edit text label / bump step number"],
        ["Esc", "Cancel, deselect, then close"],
      ]);
      this.helpEl.firstElementChild.innerHTML = `<h3>Palikkashot: frozen copy of the page</h3>` +
        `<p style="color:#9CA3AF;margin:0 0 12px">Everything happens on a snapshot; the real page is never changed. Recipes remember elements, not pixels, so shots can be regenerated after UI changes.</p>` +
        `<dl>${rows.map(([k, v]) => `<dt>${escapeXml(k)}</dt><dd>${escapeXml(v)}</dd>`).join("")}</dl>`;
      this.helpEl.hidden = false;
    }
  }

  // ── Small helpers ────────────────────────────────────────────────────────

  function pickSettings(s) {
    const out = {};
    if (TOOLS.some((t) => t.id === s.tool)) out.tool = s.tool;
    if (typeof s.color === "string") out.color = s.color;
    if (Number.isFinite(s.width)) out.width = s.width;
    if (PS.annotations.REDACT_STYLES.includes(s.redactStyle)) out.redactStyle = s.redactStyle;
    if (s.textBg !== undefined) out.textBg = s.textBg;
    if (s.dockPos && typeof s.dockPos.left === "string") out.dockPos = s.dockPos;
    return out;
  }

  function randomSalt() {
    const a = new Uint32Array(2);
    crypto.getRandomValues(a);
    return Array.from(a, (n) => n.toString(36)).join("");
  }

  function escapeXml(s) {
    return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }

  function CSS_escape(s) {
    return globalThis.CSS && CSS.escape ? CSS.escape(s) : String(s).replace(/"/g, '\\"');
  }

  function handleMarkup(x, y) {
    return `<rect x="${x - 4.5}" y="${y - 4.5}" width="9" height="9" rx="1.5" fill="#fff" stroke="#3B82F6" stroke-width="1.5"/>`;
  }

  function frameHandles(f) {
    return [
      { id: "nw", x: f.x, y: f.y, cursor: "nwse-resize" }, { id: "ne", x: f.x + f.w, y: f.y, cursor: "nesw-resize" },
      { id: "sw", x: f.x, y: f.y + f.h, cursor: "nesw-resize" }, { id: "se", x: f.x + f.w, y: f.y + f.h, cursor: "nwse-resize" },
    ];
  }

  function resizeRect(r, handle, dx, dy) {
    let { x, y, w, h } = r;
    if (handle.includes("n")) { y += dy; h -= dy; }
    if (handle.includes("s")) h += dy;
    if (handle.includes("w")) { x += dx; w -= dx; }
    if (handle.includes("e")) w += dx;
    return PS.normRect(x, y, x + w, y + h);
  }

  function clampFrame(r, scene, keepSize = false) {
    let { x, y, w, h } = r;
    w = Math.min(w, scene.width); h = Math.min(h, scene.height);
    if (keepSize) {
      x = PS.clamp(x, 0, scene.width - w); y = PS.clamp(y, 0, scene.height - h);
    } else {
      const x2 = Math.min(scene.width, x + w), y2 = Math.min(scene.height, y + h);
      x = Math.max(0, x); y = Math.max(0, y); w = x2 - x; h = y2 - y;
    }
    return { x, y, w, h };
  }

  function inside(p, r) {
    return p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h;
  }

  function describeShort(live) {
    const d = PS.anchor.describe(live);
    const name = d.name ? ` “${d.name.slice(0, 32)}${d.name.length > 32 ? "…" : ""}”` : "";
    return `${d.role || d.tag}${name}`;
  }

  function slug(s) {
    return String(s).toLowerCase().normalize("NFD").replace(/[^\w\s-]/g, "").trim().replace(/[\s_]+/g, "-").slice(0, 40) || "screenshot";
  }

  function timestamp() {
    const d = new Date();
    const p = (n) => String(n).padStart(2, "0");
    return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
  }

  // ── Public API ───────────────────────────────────────────────────────────

  PS.ui = {
    current: null,
    Stage,
    TOOLS,
    async open(opts) {
      if (PS.ui.current) return PS.ui.current;
      const stage = new Stage(opts);
      PS.ui.current = stage;
      try {
        await stage.open();
      } catch (err) {
        PS.ui.current = null;
        if (stage.host) stage.host.remove();
        throw err;
      }
      return stage;
    },
    async toggle(opts) {
      if (PS.ui.current) { PS.ui.current.close(); return null; }
      return PS.ui.open(opts);
    },
  };
})((globalThis.Palikkashot = globalThis.Palikkashot || {}));
