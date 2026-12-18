/* Palikkashot UI — the stage: a frozen, editable copy of the page in a shadow root.
 *
 * Opening the stage snapshots the page (engine/snapshot.js) and mounts the clone in a shadow root
 * that exactly covers the viewport. All annotating, simplifying and anonymizing happens on that
 * clone; the live page is never modified. Closing the stage removes one host element.
 *
 * State is a plain object (engine/recipe.js). Every user action is a commit: old/new state go on the
 * undo stack, and the displayed DOM is re-derived from the pristine clone when needed.
 *
 * Image mode: `open({ scene })` with an image scene (engine/image.js, from the image editor) skips the
 * capture and snapshot. Tools and menus that work on page elements (anonymize, keep, hide, edit, find
 * personal data, Simplify, retake, record, Ctrl/⌘+click, recipe variants) are left out, the output scale
 * starts at the image's density, and annotations are remembered per image (by its SHA-256, never its pixels).
 */
"use strict";

(function (PS) {
  const A = () => PS.annotations;
  const HOST_ID = "palikkashot-host";
  const SNAP = 8;
  const WRAP_PAD = 6;
  const SETTINGS_KEY = "settings";
  const PRESETS_KEY = "presets";
  const MAX_SETUPS = 20;
  const INSET_PREVIEW_DELAY = 120;
  const INSET_CACHE_MAX = 24;
  const INTERRUPTED_KEY = "guide:interrupted";
  const SLOW_SNAPSHOT_MS = 1500;
  const recipeKey = () => `recipe:${location.origin}${location.pathname}`;
  // Image mode: tools that need page elements, and the per-image annotations index (most recent first).
  const IMAGE_HIDDEN_TOOLS = new Set(["anonymize", "keep", "hide", "edit"]);
  const IMAGE_INDEX_KEY = "image-recipes";
  const MAX_IMAGE_RECIPES = 30;

  const TOOLS = [
    { id: "select", key: "s", label: "Select & move" },
    { id: "rect", key: "r", label: "Rectangle" },
    { id: "ellipse", key: "o", label: "Ellipse" },
    { id: "arrow", key: "a", label: "Arrow" },
    { id: "text", key: "t", label: "Text label" },
    { id: "callout", key: "n", label: "Numbered step" },
    { id: "highlight", key: "h", label: "Highlighter" },
    { id: "spotlight", key: "l", label: "Spotlight (dim the rest)" },
    { id: "inset", key: "m", label: "Zoom-in inset (magnifier)" },
    { id: "redact", key: "x", label: "Redact area" },
    { id: "anonymize", key: "p", label: "Anonymize: click text to swap in fake data" },
    { id: "keep", key: "k", label: "Keep detail: exempt from Simplify" },
    { id: "hide", key: "d", label: "Hide element" },
    { id: "edit", key: "e", label: "Edit text" },
    { id: "frame", key: "c", label: "Frame (what gets exported)" },
  ];
  const DRAW_TOOLS = new Set(["rect", "ellipse", "arrow", "highlight", "spotlight", "redact", "inset"]);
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
    ["neutral", "Neutral data", "Dates, counts, money, IDs and names become fixed demo values"],
    ["brand", "Brand colours", "Recolour to the club palette, text kept readable (WCAG AA)"],
  ];

  /** Filter options from a team style: Neutral data's base date and the Brand colours palette. */
  function styleOptions(options, style) {
    const o = { ...(options || {}) };
    if (style.neutral && style.neutral.date) o.neutral = { ...(o.neutral || {}), date: style.neutral.date };
    if (style.theme && Object.keys(style.theme).length) o.brand = { palette: { ...style.theme } };
    return o;
  }

  const clone = (o) => (typeof structuredClone === "function" ? structuredClone(o) : JSON.parse(JSON.stringify(o)));


  // ── Stage ────────────────────────────────────────────────────────────────

  class Stage {
    constructor(opts = {}) {
      this.opts = opts;
      this.tool = "rect";
      this.color = "#F2705E";
      this.width = 3;
      this.redactStyle = "solid";
      this.textBg = "#05131D";
      this.textSize = 18;
      this.textColor = null;    // team style: text label colour (else the current colour)
      this.calloutColor = null; // team style: callout colour (else the current colour)
      this.highlightColor = null;
      this.insetZoom = 2;
      this.insetShape = "rounded";
      this.insetConnector = "cone";
      this.teamStyle = null;    // validated style.js style (Colour & stroke ▸ Team style)
      this.palette = null;      // team palette (else PS.COLORS)
      this.presets = [];        // the user's own setups
      this.framePad = 16;       // padding for Ctrl/⌘+click framing (setups may change it)
      this.variantDark = false; // Save ▸ Recipe variants: the runner also renders a dark image
      this.variantLangs = null; // … and these languages ("en, fi"); null → the page's language
      this._insetCache = new Map();  // preview key → { url } (blob URLs of inset previews)
      this._insetLast = new Map();   // inset id → { url, privacy } of the last preview (see _insetPreviews)
      this._insetQueue = new Map();
      this.selected = null;     // annotation id
      this.drag = null;         // current gesture
      this.hover = null;        // { rect, color } for pick hint
      this.hits = [];           // PII scan results (scene rects)
      this.editing = null;      // { id, isNew }
      // The document being edited: the shot itself, or one guide step. Each has its own scene, state,
      // undo stack and asset cache; `this.scene`/`state`/`stack`/`assets` always refer to the active one.
      this._doc = { scene: null, state: PS.recipe.emptyState(), stack: new PS.CommandStack(() => this._updateButtons()), assets: new Map() };
      this._baseDoc = null;     // the shot that was open when a guide was started
      this.guide = null;        // { id, title, steps: [Step], options, assets }
      this.recorder = null;
      this._fetchCache = new Map();
      this._fetch = (url) => {
        if (!this._fetchCache.has(url)) this._fetchCache.set(url, PS.platform.fetchAsset(url));
        return this._fetchCache.get(url);
      };
      this._listeners = [];
    }

    get scene() { return this._doc.scene; }
    set scene(v) { this._doc.scene = v; }
    get state() { return this._doc.state; }
    set state(v) { this._doc.state = v; }
    get stack() { return this._doc.stack; }
    set stack(v) { this._doc.stack = v; }
    get assets() { return this._doc.assets; }
    set assets(v) { this._doc.assets = v; }

    /** Annotating an image (opened with `{ scene }` from the image editor), not a page. */
    get imageMode() { return !!(this.opts.scene && PS.image && PS.image.isImageScene(this.opts.scene)); }

    /** Tools available here: all of them on a page, the ones that need no page elements on an image. */
    _tools() { return this.imageMode ? TOOLS.filter((t) => !IMAGE_HIDDEN_TOOLS.has(t.id)) : TOOLS; }

    // ── Lifecycle ──────────────────────────────────────────────────────────

    async open() {
      const settings = (await PS.platform.storage.get(SETTINGS_KEY)) || {};
      Object.assign(this, pickSettings(settings));
      if (settings.style) {
        const { style } = PS.style.validate(settings.style);
        if (style) { this.teamStyle = style; this.palette = style.colors || null; }
      }
      this.presets = await this._loadSetups();
      this.state.scale = this.imageMode ? this.opts.scene.image.density : settings.scale || 1;
      this.saveAs = settings.saveAs !== false;
      this.state.frameStyle = settings.frameStyle || null;
      if (this.teamStyle && this.teamStyle.legend !== undefined) this.state.legend = this.teamStyle.legend;
      if (this.teamStyle) this.state.options = styleOptions(this.state.options, this.teamStyle);
      this.state.salt = settings.salt || randomSalt();
      if (!settings.salt) PS.platform.storage.set(SETTINGS_KEY, { ...settings, salt: this.state.salt });

      if (this.imageMode) {
        this.scene = this.opts.scene;
        this.snapshotMs = 0;
      } else {
        const photo = this.opts.photo !== undefined ? this.opts.photo : await PS.platform.captureVisible();
        this._snapshot(photo ? { dataUrl: photo } : null);
      }
      this._buildDom();
      this.state.frame = { ...this.scene.viewport };
      this._renderDisplay();
      this._renderAll();
      this.viewportEl.scrollLeft = this.scene.viewport.x;
      this.viewportEl.scrollTop = this.scene.viewport.y;
      this._bindEvents();
      this._setTool(this.tool);
      this._loadAssets();
      this._startupNotices();
      return this;
    }

    _snapshot(photo) {
      const t0 = performance.now();
      this.scene = PS.snapshot.snapshot({ photo });
      PS.snapshot.mountOffscreen(this.scene)(); // align fixed/sticky, then detach again
      this.scene._aligned = true;
      this.snapshotMs = Math.round(performance.now() - t0);
    }

    /** Close the stage. With a guide open, ask first (returns false) unless `force`. */
    close(force = false) {
      if (!force && this.guide && this.guide.steps.length) {
        if (this.recorder) this.stopRecording();
        this.toast(`Close and discard the guide (${plural(this.guide.steps.length, "step")})?`, "info", 8000, [
          ["Discard", () => this.close(true)], ["Keep", () => {}],
        ]);
        return false;
      }
      if (this.recorder) { this.recorder.stop(); this.recorder = null; }
      // An image never records: an interrupted recording on a page stays for that page's next stage.
      if (!this.imageMode) PS.platform.storage.set(INTERRUPTED_KEY, null);
      const base = this._baseDoc || this._doc;
      if (base.state.annotations.length || base.state.ops.length || base.state.filters.length) this._persist(true, base);
      this._unbindEvents();
      clearTimeout(this._insetTimer);
      for (const v of this._insetCache.values()) if (v.url) URL.revokeObjectURL(v.url);
      this._insetCache.clear();
      this._insetLast.clear();
      if (this.host) this.host.remove();
      PS.snapshot.cleanupDefaults();
      this.host = null;
      if (PS.ui.current === this) PS.ui.current = null;
      if (typeof this.opts.onClose === "function") {
        try { this.opts.onClose(); } catch (err) { console.warn("[Palikkashot] onClose", err); }
      }
    }

    _loadAssets() {
      const urls = PS.snapshot.collectAssetUrls(this.scene.el);
      this.assetsReady = Promise.all([
        PS.snapshot.inlineAssets(urls, this._fetch, this.assets),
        this.scene.fontCss != null ? this.scene.fontCss : PS.snapshot.collectFontCss(this.scene, this._fetch).catch(() => ""),
      ]);
    }

    /** Size the canvas layers for a scene (layout fix-ups of recorded scenes happen here, lazily). */
    _mountScene(scene) {
      if (!scene._aligned) { PS.snapshot.mountOffscreen(scene)(); scene._aligned = true; }
      const { width: w, height: h } = scene;
      for (const el of [this.canvasEl, this.hitEl]) { el.style.width = `${w}px`; el.style.height = `${h}px`; }
      for (const el of [this.annEl, this.overlayEl]) {
        el.setAttribute("width", w); el.setAttribute("height", h); el.setAttribute("viewBox", `0 0 ${w} ${h}`);
      }
      this.viewportEl.style.background = scene.background;
    }

    // ── DOM ────────────────────────────────────────────────────────────────

    _buildDom() {
      const host = document.createElement("div");
      host.id = HOST_ID;
      host.setAttribute("style", "all:initial;position:fixed;inset:0;z-index:2147483647;display:block;");
      const sr = host.attachShadow({ mode: "open" });
      sr.innerHTML = `<style>${PS.styles.CSS}</style>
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
          <div class="ps-stepbar" hidden></div>
          <div class="ps-guide" hidden></div>
          <div class="ps-pill" hidden></div>
          <div class="ps-dialog" hidden role="dialog" aria-modal="true" aria-label="Paste team style"></div>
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
      this.stepbarEl = $(".ps-stepbar");
      this.dialogEl = $(".ps-dialog");
      this.guidePanel = new PS.GuidePanel(this, $(".ps-guide"));
      this._mountScene(this.scene);
      this._buildDock();
    }

    _buildDock() {
      const ic = PS.icons.icon;
      const t = (id) => TOOLS.find((x) => x.id === id);
      const toolBtn = (id) => `<button class="ps-btn" data-tool="${id}" aria-pressed="false" title="${t(id).label} (${t(id).key.toUpperCase()})" aria-label="${t(id).label}">${ic(id === "frame" ? "frame" : id)}</button>`;
      const btn = (action, iconName, label, extra = "") => `<button class="ps-btn" data-action="${action}" title="${label}" aria-label="${label}" ${extra}>${ic(iconName)}</button>`;
      const menuBtn = (menu, inner, label) => `<button class="ps-btn" data-menu="${menu}" title="${label}" aria-label="${label}" aria-haspopup="menu">${inner}<span class="ps-caret">${ic("chevron")}</span></button>`;
      const page = !this.imageMode; // element tools, Simplify, retake and record need a page
      this.dockEl.innerHTML = [
        `<span class="ps-btn ps-grip" data-grip title="Drag to move">${ic("grip")}</span>`,
        `<span class="ps-sep"></span>`,
        ...["select", "rect", "ellipse", "arrow", "text", "callout", "highlight", "spotlight", "inset"].map(toolBtn),
        `<span class="ps-sep"></span>`,
        menuBtn("style", `<span class="ps-dot"></span>`, "Colour & stroke"),
        `<span class="ps-sep"></span>`,
        toolBtn("redact"),
        ...(page ? [
          toolBtn("anonymize"),
          btn("scan", "scan", "Find personal data (emails, phones, HETU, IBAN, names…)"),
          `<span class="ps-sep"></span>`,
          menuBtn("simplify", ic("simplify"), "Simplify: wireframe, skeleton text, placeholders…"),
          toolBtn("keep"), toolBtn("hide"), toolBtn("edit"),
        ] : []),
        `<span class="ps-sep"></span>`,
        btn("undo", "undo", "Undo (Ctrl+Z)"), btn("redo", "redo", "Redo (Ctrl+Shift+Z)"),
        `<span class="ps-sep"></span>`,
        toolBtn("frame"), menuBtn("size", `<span data-size-label>1×</span>`, "Frame size, scale and border"),
        menuBtn("presets", ic("presets"), "Setups: one-click frame, scale, border and filters (Q)"),
        `<span class="ps-sep"></span>`,
        `<button class="ps-btn ps-primary" data-action="copy" title="Copy image (Ctrl+C)" aria-label="Copy image">${ic("copy")}<span>Copy</span></button>`,
        menuBtn("save", ic("save"), "Save PNG / SVG / recipe"),
        ...(page ? [
          btn("retake", "retake", "Retake: interact with the live page, then snapshot again"),
          btn("record", "record", "Record a guide: use the page, every click becomes a step"),
          btn("guide", "guide", "Guide: review, edit and export the recorded steps", "hidden"),
        ] : []),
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
      if (simplify) simplify.classList.toggle("ps-has-filters", this.state.filters.length > 0 || !!this.state.crop);
      const size = this.dockEl.querySelector("[data-size-label]");
      if (size) size.textContent = `${this.state.scale}×`;
      const inStep = !!this._doc.isStep;
      const guideBtn = this.dockEl.querySelector("[data-action=guide]");
      if (guideBtn) guideBtn.hidden = !this.guide;
      const retake = this.dockEl.querySelector("[data-action=retake]");
      if (retake) retake.hidden = inStep;
    }

    // ── State ──────────────────────────────────────────────────────────────

    /** Apply a change as one undoable step. `fn(draft)` mutates a copy of the state. */
    commit(label, fn) {
      return this._commitOn(this._doc, label, fn);
    }

    /** Commit to any document (the active one, or a guide step edited from the guide panel). */
    _commitOn(doc, label, fn) {
      const before = clone(doc.state);
      const draft = clone(doc.state);
      fn(draft);
      if (JSON.stringify(draft) === JSON.stringify(before)) return false;
      const after = clone(draft);
      const apply = (next) => {
        if (doc === this._doc) this._setState(next);
        else doc.state = next;
      };
      doc.stack.push({ label, do: () => apply(clone(after)), undo: () => apply(clone(before)) });
      apply(draft);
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

    /** Storage key of the remembered setup: per page, or per image (its SHA-256) in image mode. */
    _recipeKey() {
      return this.imageMode ? `recipe:image:${String(this.opts.scene.image.sha256).slice(0, 16)}` : recipeKey();
    }

    _persist(now = false, doc = this._doc) {
      if (doc.isStep) return; // guide steps are not remembered per page
      clearTimeout(this._persistTimer);
      const key = this._recipeKey();
      const save = () => {
        try {
          const recipe = PS.recipe.fromState(doc.scene, doc.state);
          PS.platform.storage.set(key, { savedAt: Date.now(), recipe });
          if (this.imageMode) void this._rememberImage(key);
        } catch (_) { /* never let persistence break editing */ }
      };
      if (now) save(); else this._persistTimer = setTimeout(save, 400);
    }

    /** Image mode: keep the annotations of the last MAX_IMAGE_RECIPES images; older ones are dropped. */
    async _rememberImage(key) {
      const raw = await PS.platform.storage.get(IMAGE_INDEX_KEY);
      const list = [key].concat((Array.isArray(raw) ? raw : []).filter((k) => typeof k === "string" && k !== key));
      for (const old of list.slice(MAX_IMAGE_RECIPES)) await PS.platform.storage.set(old, null);
      await PS.platform.storage.set(IMAGE_INDEX_KEY, list.slice(0, MAX_IMAGE_RECIPES));
    }

    async _offerRestore() {
      if (this.opts.restore === false) return;
      const saved = await PS.platform.storage.get(this._recipeKey());
      if (!saved || !saved.recipe) return;
      const r = saved.recipe;
      const n = (r.annotations || []).length + (r.ops || []).length + (r.filters || []).length;
      if (!n) return;
      this.toast(`Restore your last setup for this ${this.imageMode ? "image" : "page"} (${(r.annotations || []).length} annotations)?`, "info", 9000, [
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
      if (this.editing && this.editing.field !== "label") list = list.filter((a) => a.id !== this.editing.id);
      return this._numbered(list, this._doc);
    }

    /** Guide steps show their position as the marker number (and 3a, 3b… on extra callouts). */
    _numbered(list, doc) {
      if (!doc.isStep || !this.guide) return list;
      return PS.guide.numbered(list, doc.markerId, this.guide.steps.indexOf(doc) + 1);
    }

    _displayAnnotationsFor(doc) {
      return this._numbered(doc.state.annotations, doc);
    }

    _renderAnnotations() {
      const list = this._visibleAnnotations();
      this.annEl.innerHTML = A().toSvgMarkup(list, {
        mode: "stage", bounds: { x: 0, y: 0, w: this.scene.width, h: this.scene.height }, insetImages: this._insetPreviews(list),
      });
    }

    // ── Inset previews: the export pipeline (redactions burned in), rendered off the main path ──

    _insetPreviews(list) {
      const out = {};
      const insets = list.filter((a) => a.type === "inset").slice(0, PS.render.MAX_INSETS);
      if (!insets.length) return out;
      const redactions = list.filter((a) => a.type === "redact");
      if (!this._doc.uid) this._doc.uid = PS.uid("doc");
      const dom = JSON.stringify([this._doc.uid, this.state.ops, this.state.filters, this.state.keep, this.state.options, this.state.salt]);
      for (const a of insets) {
        const src = A().sourceRect(a);
        const touching = redactions.filter((r) => PS.rectsIntersect(r, src)).map((r) => [r.x, r.y, r.w, r.h, r.style]);
        const key = JSON.stringify([src, a.zoom, dom, touching]);
        // Privacy key: a stale preview may only stand in while the redactions over the source and the
        // DOM operations (anonymize, hide, filters) are unchanged — never flash unredacted pixels.
        const privacy = JSON.stringify([dom, touching]);
        const hit = this._insetCache.get(key);
        if (hit && hit.url) {
          out[a.id] = hit.url;
          this._insetLast.set(a.id, { url: hit.url, privacy });
          continue;
        }
        if (!hit) {
          this._insetCache.set(key, { url: null });
          this._insetQueue.set(key, { a, redactions, dom });
          clearTimeout(this._insetTimer);
          this._insetTimer = setTimeout(() => { void this._flushInsets(); }, INSET_PREVIEW_DELAY);
        }
        const last = this._insetLast.get(a.id);
        if (last && last.privacy === privacy) out[a.id] = last.url;
      }
      return out;
    }

    async _flushInsets() {
      const jobs = [...this._insetQueue.entries()];
      this._insetQueue.clear();
      if (!jobs.length) return;
      await this.assetsReady;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      for (const [key, job] of jobs) {
        if (!this.host) return;
        try {
          if (!this._insetXml || this._insetXml.dom !== job.dom || this._insetXml.root !== this.displayRoot) {
            const xml = this.imageMode ? null : PS.render.prepareXml(this.displayRoot, this.assets); // images draw pixels
            this._insetXml = { dom: job.dom, root: this.displayRoot, xml };
          }
          const canvas = await PS.render.renderRegion(this.scene, {
            xml: this._insetXml.xml, region: A().sourceRect(job.a), scale: PS.render.insetScale(job.a, dpr),
            redactions: job.redactions, fontCss: this.scene.fontCss,
          });
          const blob = await PS.render.canvasToBlob(canvas);
          if (!this.host) return;
          this._insetCache.set(key, { url: URL.createObjectURL(blob) });
        } catch (err) {
          console.warn("[Palikkashot] inset preview failed", err);
          this._insetCache.set(key, { url: null, failed: true });
        }
      }
      this._evictInsets();
      if (this.host) this._renderAnnotations();
    }

    _evictInsets() {
      if (this._insetCache.size <= INSET_CACHE_MAX) return;
      const shown = new Set(Array.from(this._insetLast.values(), (l) => l.url));
      for (const [key, v] of this._insetCache) {
        if (this._insetCache.size <= INSET_CACHE_MAX) break;
        if (v.url && shown.has(v.url)) continue;
        if (v.url) URL.revokeObjectURL(v.url);
        this._insetCache.delete(key);
      }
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
      // Crop to essentials: the bands the export cuts out (the stage page itself stays whole).
      const crop = this._cropPlan();
      if (crop && crop.cut) {
        s += `<defs><pattern id="ps-crop-hatch" width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">` +
          `<rect width="8" height="8" fill="#05131D" fill-opacity=".35"/><line x1="0" y1="0" x2="0" y2="8" stroke="#FAC80A" stroke-opacity=".7" stroke-width="3"/></pattern></defs>`;
        for (const b of crop.removed) {
          const h = b.y1 - b.y0;
          s += `<rect data-crop-band="1" x="${f.x}" y="${b.y0}" width="${f.w}" height="${h}" fill="url(#ps-crop-hatch)"/>`;
          if (h >= 16) {
            s += `<text x="${f.x + f.w / 2}" y="${b.y0 + h / 2 + 4}" text-anchor="middle" fill="#FAC80A" font-size="12" font-weight="600" font-family="sans-serif" paint-order="stroke" stroke="#05131D" stroke-width="3">⋯ ${Math.round(h)} px removed</text>`;
          }
        }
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
        if (sel.type === "inset") {
          const src = A().sourceRect(sel);
          s += `<rect x="${src.x - 3}" y="${src.y - 3}" width="${src.w + 6}" height="${src.h + 6}" fill="none" stroke="#3B82F6" stroke-width="1" stroke-dasharray="4 3"/>`;
        }
        for (const hd of A().handles(sel)) s += handleMarkup(hd.x, hd.y);
        if (sel.type === "callout" && sel.label && !(this.editing && this.editing.field === "label")) {
          // Stage-only chip: the label goes to the legend, not onto the image.
          s += `<text x="${b.x + b.w + 8}" y="${b.y + b.h / 2 + 4}" fill="#F9FAFB" font-size="12" font-weight="600" font-family="sans-serif" paint-order="stroke" stroke="#05131D" stroke-width="3">${escapeXml(PS.legend.plain(sel.label).slice(0, 80))}</text>`;
        }
      }
      this.overlayEl.innerHTML = s;
    }

    _renderStatus() {
      const f = this._frame();
      const tool = TOOLS.find((t) => t.id === this.tool);
      let hint = {
        select: "Click to select · drag to move · Del removes · arrows nudge",
        rect: "Drag to draw · Ctrl/⌘+click wraps an element · Shift = square · Alt = no snapping",
        ellipse: "Drag to draw · Ctrl/⌘+click wraps an element · Shift = circle",
        arrow: "Drag from label to target · Ctrl/⌘+click points at an element",
        text: "Click to type · Enter commits · Shift+Enter new line",
        callout: "Click to place the next number · drag to size it",
        highlight: "Drag over text to highlight · Ctrl/⌘+click an element",
        spotlight: "Drag the area to keep bright · Ctrl/⌘+click an element",
        inset: `Drag over a small area to magnify it (${this.insetZoom}×) · Ctrl/⌘+click an element · Shift = square · +/− zoom`,
        redact: `Drag to redact (${this.redactStyle}) · Ctrl/⌘+click an element`,
        anonymize: "Click text or a field to swap in realistic fake data · Shift = parent",
        keep: "Click an element to keep it detailed when simplifying · Shift = parent",
        hide: "Click an element to hide it from the shot · Shift = parent",
        edit: "Click an element to rewrite its text",
        frame: "Drag to set the export frame · Ctrl/⌘+click an element to frame it",
      }[this.tool] || "";
      // On an image there are no elements to wrap or point at.
      if (this.imageMode) hint = hint.replace(/ · Ctrl\/⌘\+click[^·]*?(?= ·|$)/g, "").replace(/ · Alt = no snapping/, "");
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
      if (this.imageMode) return null; // an image has no elements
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
      const key = a.type === "arrow" ? { x: a.x2, y: a.y2 } : a.type === "callout" ? { x: a.cx, y: a.cy }
        : a.type === "inset" ? { x: a.sx + a.sw / 2, y: a.sy + a.sh / 2 } : { x: b.x + b.w / 2, y: b.y + b.h / 2 };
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
      this._on(this.menuEl, "keydown", (e) => this._onMenuKeyDown(e));
      this._on(this.menuEl, "input", (e) => {
        if (e.target.dataset && e.target.dataset.variantLangs !== undefined) this.variantLangs = e.target.value;
      });
      this._on(this.menuEl, "change", (e) => {
        if (e.target.dataset && e.target.dataset.variantLangs !== undefined) this._saveSettings();
      });
      for (const type of ["keyup", "keypress"]) {
        this._on(this.menuEl, type, (e) => { if (e.target.dataset && e.target.dataset.psInput !== undefined) e.stopPropagation(); });
        this._on(this.dialogEl, type, (e) => e.stopPropagation());
      }
      this._on(this.dialogEl, "click", (e) => this._onDialogClick(e));
      this._on(this.dialogEl, "keydown", (e) => {
        e.stopPropagation();
        if (e.key === "Escape") { e.preventDefault(); this._closeDialog(); }
      });
      this._on(this.toastEl, "click", (e) => this._onToastClick(e));
      this._on(this.pillEl, "click", (e) => this._onPillClick(e));
      this._on(this.stepbarEl, "click", (e) => this._onStepBarClick(e));
      this.guidePanel.bind((target, type, fn, opts) => this._on(target, type, fn, opts));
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
        if (hit) this.drag = { kind: "move", start: p, orig: hit, part: A().hitPart(hit, p.x, p.y) };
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
      if (d.kind === "move") {
        // An inset's bubble moves alone; its source outline moves the pair.
        d.preview = d.part === "bubble" ? A().moveBubble(d.orig, dx, dy) : A().translate(d.orig, dx, dy);
        this._renderAnnotationsAndOverlay(d.preview);
        return;
      }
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
        ...A().fromDrag(this.tool, d.start.x, d.start.y, end.x, end.y, this._drawOpts({ square: e.shiftKey })),
      };
      if (d.preview.type === "inset") d.fits = this._placeInset(d.preview);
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
        if (a.type === "inset" && !this._insetAllowed()) { this._renderAll(); return; }
        if (a.type === "inset" && d.fits === false) this.toast("No room for the bubble inside the frame: drag it where it fits.", "info", 3000);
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
      else if (hit && hit.type === "callout") this._editLabel(hit);
    }

    /** Change the selected callout's number, or the selected inset's zoom (+1 / −1). */
    _bumpNumber(delta) {
      const sel = this._selectedAnnotation();
      if (sel && sel.type === "inset") {
        const zoom = A().stepZoom(sel.zoom, delta);
        this.insetZoom = zoom;
        this.commit("Zoom", (s) => {
          const a = s.annotations.find((x) => x.id === sel.id);
          if (a) a.zoom = zoom;
        });
        this._saveSettings();
        return;
      }
      if (!sel || sel.type !== "callout") return;
      if (this._doc.isStep) { this.toast("Callout numbers follow the step order in a guide.", "info", 2500); return; }
      if (typeof sel.number !== "number") return;
      this.commit("Renumber", (s) => {
        const a = s.annotations.find((x) => x.id === sel.id);
        if (a) a.number = Math.max(1, a.number + delta);
      });
    }

    /** Inline editor for a callout's legend label, next to the brick. */
    _editLabel(a) {
      this._finishEdit();
      this.selected = a.id;
      const bw = a.r * A().BRICK_W_RATIO;
      const ta = this._makeEditor(a.cx + bw / 2 + 6, a.cy - 11, 160, 14, a.label || "");
      ta.setAttribute("aria-label", "Callout label");
      ta.dataset.mode = "label";
      this.editing = { id: a.id, ta, annotation: a, field: "label" };
      this._renderAll();
      ta.focus({ preventScroll: true });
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

    /** Options for annotations.fromDrag from the current tool settings (and team style). */
    _drawOpts(extra = {}) {
      return {
        color: this.tool === "callout" ? (this.calloutColor || this.color) : this.tool === "text" ? (this.textColor || this.color) : this.color,
        width: this.width, redactStyle: this.redactStyle, number: this._nextNumber(), calloutSize: this.lastCalloutSize,
        highlightColor: this.highlightColor || this.color, textSize: this.textSize, textBg: this.textBg,
        insetZoom: this.insetZoom, insetShape: this.insetShape, insetConnector: this.insetConnector, ...extra,
      };
    }

    /** Put a new inset's bubble next to its source, inside the frame. Returns whether it fits. */
    _placeInset(a) {
      const others = this.state.annotations.filter((x) => x.type === "inset" && x.id !== a.id).map((x) => A().bubbleRect(x));
      const pos = A().placeBubble(A().sourceRect(a), a.zoom, this._frame(), others);
      a.x = pos.x;
      a.y = pos.y;
      return pos.fits;
    }

    _insetAllowed() {
      if (this.state.annotations.filter((a) => a.type === "inset").length < PS.render.MAX_INSETS) return true;
      this.toast(`At most ${PS.render.MAX_INSETS} insets per shot.`, "info", 2500);
      return false;
    }

    _wrapElement(e) {
      const el = this._elementAt(e.clientX, e.clientY, e.shiftKey ? 1 : 0);
      if (!el) return;
      const r = this._rectOf(el);
      const tool = this.tool;
      const id = PS.uid("ann");
      let a;
      if (tool === "inset") {
        if (!this._insetAllowed()) return;
        const box = PS.padRect(r, 4);
        a = { id, ...A().fromDrag("inset", box.x, box.y, box.x + box.w, box.y + box.h, this._drawOpts()) };
        if (!this._placeInset(a)) this.toast("No room for the bubble inside the frame: drag it where it fits.", "info", 3000);
        a = this._anchorFor(a, el, "wrap");
      } else if (tool === "callout") {
        const size = this.lastCalloutSize || 28;
        a = { id, type: "callout", cx: r.x, cy: r.y, r: size, color: this.calloutColor || this.color, number: this._nextNumber() };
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
      const pad = this.framePad;
      // Padding never reaches into neighbouring elements (no slivers of a heading above).
      const sides = PS.anchor.clearPad(el, pad, { root: this.displayRoot });
      const r = clampFrame(PS.anchor.padSides(this._rectOf(el), sides), this.scene);
      const live = this.scene.orig(el.dataset.psId);
      this.commit("Frame element", (s) => {
        s.frame = { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.w), h: Math.round(r.h) };
        if (live) s.frame.target = PS.anchor.describe(live);
        s.frame.pad = pad;
        s.frame.padMode = "clear";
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
      return 1 + this.state.annotations.filter((a) => a.type === "callout" && typeof a.number === "number")
        .reduce((m, a) => Math.max(m, a.number), 0);
    }

    // ── Text annotations ───────────────────────────────────────────────────

    _startText(p) {
      const a = { id: PS.uid("ann"), type: "text", x: p.x, y: p.y - 10, text: "", color: this.textColor || this.color, size: this.textSize || 18, bg: this.textBg };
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
      if (ed.field === "label") {
        const label = value.replace(/\s+/g, " ").trim();
        if (!cancel) {
          this.commit("Label", (s) => {
            const a = s.annotations.find((x) => x.id === ed.id);
            if (!a) return;
            if (label) a.label = label; else delete a.label;
          });
        }
        this._renderAll();
        return;
      }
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
      const inEditor = path.some((n) => n && ((n.classList && n.classList.contains("ps-editor")) ||
        (n.dataset && n.dataset.psInput !== undefined)));
      if (inEditor) return; // editors and panel fields stop propagation towards the page themselves
      const mod = e.ctrlKey || e.metaKey;
      const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
      if (this.guidePanel.visible) {
        if (key === "Escape") { e.preventDefault(); if (!this.cancelGuideAnimation()) this.closeGuidePanel(); }
        e.stopImmediatePropagation();
        return;
      }
      if (!this.dialogEl.hidden) {
        if (key === "Escape") { e.preventDefault(); this._closeDialog(); }
        e.stopImmediatePropagation();
        return;
      }
      let handled = true;
      if (!mod && !this.menuEl.hidden && this._menuKey(e, key)) {
        // handled by the open menu
      } else if (key === "Escape") {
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
        else if (sel && sel.type === "callout") this._editLabel(sel);
      } else if ((key === "+" || key === "=" || key === "-") && this.selected) this._bumpNumber(key === "-" ? -1 : 1);
      else if (key === "q") this._toggleMenu("presets", this.dockEl.querySelector("[data-menu=presets]"));
      else if (key === "Control" || key === "Meta" || key === "Shift" || key === "Alt") handled = false;
      else {
        const tool = this._tools().find((t) => t.key === key);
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
      const available = this._tools().some((t) => t.id === id);
      this.tool = available ? id : "rect";
      if (id !== "select") this.selected = null;
      this.hover = null;
      // A page-only tool replaced on an image stays the remembered tool for pages.
      if (available) this._saveSettings();
      this._renderAll();
    }

    _saveSettings() {
      PS.platform.storage.get(SETTINGS_KEY).then((cur) => {
        PS.platform.storage.set(SETTINGS_KEY, {
          ...(cur || {}), tool: this.tool, color: this.color, width: this.width, redactStyle: this.redactStyle,
          textBg: this.textBg, scale: this.imageMode ? (cur || {}).scale : this.state.scale, frameStyle: this.state.frameStyle, dockPos: this.dockPos || null, saveAs: this.saveAs,
          insetZoom: this.insetZoom, insetShape: this.insetShape, insetConnector: this.insetConnector, textSize: this.textSize,
          textColor: this.textColor, calloutColor: this.calloutColor, highlightColor: this.highlightColor,
          calloutSize: this.lastCalloutSize || null, style: this.teamStyle,
          variantDark: this.variantDark, variantLangs: this.variantLangs,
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
      else if (action === "record") this.startRecording();
      else if (action === "guide") this.openGuide();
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
      this._namingSetup = false;
    }

    _menuMarkup(name) {
      const item = (attrs, label, small, checked, radio) =>
        `<button class="ps-item${radio ? " ps-radio" : ""}" role="${radio ? "menuitemradio" : checked === undefined ? "menuitem" : "menuitemcheckbox"}" ${attrs}` +
        `${checked !== undefined ? ` aria-checked="${checked}"` : ""}>` +
        `${checked !== undefined ? '<span class="ps-check"></span>' : ""}<span>${label}${small ? `<small>${small}</small>` : ""}</span></button>`;
      if (name === "style") {
        const palette = this.palette ? this.palette.map((hex) => ({ hex, label: hex })) : PS.COLORS;
        const sw = palette.map((c) => `<button class="ps-swatch" data-color="${c.hex}" title="${c.label}" aria-label="${c.label}" aria-pressed="${c.hex === this.color}" style="background:${c.hex}"></button>`).join("");
        const widths = [2, 3, 5, 8].map((w) => `<button class="ps-chip" data-width="${w}" aria-pressed="${w === this.width}">${w}px</button>`).join("");
        const bgs = [["#05131D", "Dark label"], ["#FFFFFF", "Light label"], ["", "No background"]]
          .map(([c, l]) => `<button class="ps-chip" data-textbg="${c}" aria-pressed="${(this.textBg || "") === c}">${l}</button>`).join("");
        const sel = this._selectedAnnotation();
        const callout = sel && sel.type === "callout"
          ? `<h4>Callout</h4><div class="ps-row"><button class="ps-chip" data-callout-num="-1" aria-label="Lower number">−</button>` +
            `<button class="ps-chip" data-callout-num="1" aria-label="Higher number">+</button></div>` +
            item(`data-callout-label="1"`, "Label…", "Shown in the legend · double-click a callout")
          : "";
        const insetSel = sel && sel.type === "inset" ? sel : null;
        const inset = insetSel || this.tool === "inset" ? this._insetMenu(insetSel) : "";
        const team = this.teamStyle;
        const teamItems = `<h4>Team style</h4>` +
          item(`data-team="import"`, "Import style file…", team ? `Current: ${escapeXml(team.name || "unnamed")}` : "JSON from your team's repo") +
          item(`data-team="paste"`, "Paste style JSON…") +
          item(`data-team="export"`, "Export current style", "Download palikkashot-style.json (also copied)") +
          (team ? item(`data-team="restyle"`, "Restyle annotations", "Apply the team style to this shot (undoable)") +
            item(`data-team="reset"`, "Reset to built-in style") : "");
        return `<h4>Colour</h4><div class="ps-swatches">${sw}</div><h4>Stroke</h4><div class="ps-row">${widths}</div><h4>Text labels</h4><div class="ps-row">${bgs}</div>${callout}${inset}${teamItems}`;
      }
      if (name === "presets") {
        const n = { i: 0 };
        const row = (key, p, own) => {
          n.i += 1;
          const num = n.i <= 9 ? `<span class="ps-kbd">${n.i}</span>` : "";
          const btn = `<button class="ps-item" role="menuitem" data-setup="${key}">${num}<span>${escapeXml(p.name)}<small>${escapeXml(p.hint || setupSummary(p))}</small></span></button>`;
          return own
            ? `<div class="ps-setup-row">${btn}<button class="ps-chip ps-setup-del" data-setup-del="${key.slice(2)}" aria-label="Delete setup ${escapeXml(p.name)}" title="Delete (Del)">×</button></div>`
            : btn;
        };
        const lists = this._setupLists();
        let out = `<h4>Built-in setups</h4>` + lists.builtin.map((p, i) => row(`b:${i}`, p, false)).join("");
        if (lists.team.length) out += `<h4>Team setups</h4>` + lists.team.map((p, i) => row(`t:${i}`, p, false)).join("");
        out += `<h4>My setups</h4>` + lists.mine.map((p, i) => row(`m:${i}`, p, true)).join("");
        if (this._namingSetup) {
          out += `<div class="ps-row"><input class="ps-field" data-ps-input data-setup-name maxlength="40" aria-label="Setup name" placeholder="Setup name">` +
            `<button class="ps-chip ps-chip-primary" data-setup-save-ok="1">Save</button></div>`;
        } else {
          out += item(`data-setup-save="1"`, "Save current as setup…", "Frame size, scale, border, legend and filters");
        }
        return out;
      }
      if (name === "simplify") {
        const f = new Set(this.state.filters);
        return `<h4>Simplify the page</h4>` +
          FILTER_LABELS.map(([id, label, small]) => item(`data-filter="${id}"`, label, small, f.has(id))).join("") +
          item(`data-option="keepHeadings"`, "Keep headings & buttons readable", "Skeleton leaves UI labels as text", !!this.state.options.keepHeadings) +
          item(`data-neutral-inkeep="1"`, "Neutral data also inside Keep", "Keep elements get demo values too", !!(this.state.options.neutral && this.state.options.neutral.inKeep)) +
          `<h4>Crop to essentials</h4>` +
          item(`data-crop="toggle"`, "Crop to essentials", "Cut the space between Keep elements and annotations", !!this.state.crop) +
          `<div class="ps-row">${[["torn", "Torn edge"], ["dots", "Dots"]].map(([m, l]) =>
            `<button class="ps-chip" data-crop-marker="${m}" aria-pressed="${!!this.state.crop && this.state.crop.marker === m}">${l}</button>`).join("")}</div>` +
          `<h4>Tips</h4><div class="ps-row" style="color:#9CA3AF">Mark the important part with Keep (K) to exempt it.</div>` +
          item(`data-action="clear-filters"`, "Clear all filters");
      }
      if (name === "size") {
        const sc = [1, 2, 3].map((s) => `<button class="ps-chip" data-scale="${s}" aria-pressed="${this.state.scale === s}">${s}×</button>`).join("");
        const presets = SIZE_PRESETS.map(([w, h]) => `<button class="ps-chip" data-preset="${w}x${h}">${w}×${h}</button>`).join("");
        const fs = this.state.frameStyle;
        return `<h4>Frame</h4>` +
          item(`data-frame="viewport"`, "Visible area") +
          item(`data-frame="full"`, this.imageMode ? "Whole image" : "Full page", `${this.scene.width}×${this.scene.height}`) +
          (this.imageMode ? "" : item(`data-frame="pick"`, "Element…", "Then click an element (or Ctrl/⌘+click with any tool)")) +
          `<h4>Fixed size</h4><div class="ps-row">${presets}</div>` +
          `<h4>Output scale</h4><div class="ps-row">${sc}</div>` +
          `<h4>Border</h4>` +
          item(`data-framestyle="none"`, "None", null, !fs, true) +
          item(`data-framestyle="shadow"`, "Padding + rounded shadow", "Polished look for docs", !!fs && fs.background !== "transparent", true) +
          item(`data-framestyle="transparent"`, "Rounded shadow, transparent", null, !!fs && fs.background === "transparent", true) +
          `<h4>Legend</h4>` +
          item(`data-legend="1"`, "Legend below image", "Numbered callout labels under the shot", !!this.state.legend);
      }
      if (name === "save") {
        if (this.imageMode) {
          // No page to replay: the file restores these annotations on the same image (no pixels in it).
          return item(`data-save="png"`, "Save PNG", "Ctrl+S") + item(`data-save="svg"`, "Save SVG", "Vector annotations over the image · Ctrl+Shift+S") +
            `<h4>Annotations</h4>` +
            item(`data-save="recipe"`, "Save annotations (.json)", "Reopen them on the same image later; the image is not included") +
            item(`data-save="load"`, "Load annotations…") +
            `<h4>Legend</h4>` +
            item(`data-save="legend"`, "Copy legend (Markdown)", "Numbered list of callout labels") +
            `<h4>Options</h4>` +
            item(`data-saveas="1"`, "Ask where to save each file", "Off: straight to Downloads/palikkashot/", this.saveAs);
        }
        return item(`data-save="png"`, "Save PNG", "Ctrl+S") + item(`data-save="svg"`, "Save SVG", "Vector annotations over the image · Ctrl+Shift+S") +
          `<h4>Recipe</h4>` +
          item(`data-save="recipe"`, "Save recipe (.json)", "Re-generate this shot later, also headless in CI") +
          item(`data-save="load"`, "Load recipe…") +
          item(`data-save="copy-recipe"`, "Copy recipe to clipboard") +
          `<h4>Recipe variants</h4>` +
          item(`data-variant-dark="1"`, "Also dark", "The headless runner renders a dark-mode image too", this.variantDark) +
          `<div class="ps-row" style="color:#9CA3AF">Languages, e.g. en, fi. With several, translate the labels in the recipe JSON (i18n).</div>` +
          `<div class="ps-row"><input class="ps-field" data-ps-input data-variant-langs maxlength="60" aria-label="Recipe languages" ` +
          `placeholder="en, fi" value="${escapeXml(this._variantLangsText())}"></div>` +
          `<h4>Legend</h4>` +
          item(`data-save="legend"`, "Copy legend (Markdown)", "Numbered list of callout labels") +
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

    _insetMenu(sel) {
      const zoom = sel ? sel.zoom : this.insetZoom, shape = sel ? sel.shape : this.insetShape, conn = sel ? sel.connector : this.insetConnector;
      const chips = (attr, list, cur) => list.map(([v, l]) => `<button class="ps-chip" data-${attr}="${v}" aria-pressed="${String(v) === String(cur)}">${l}</button>`).join("");
      return `<h4>Inset</h4><div class="ps-row">${chips("inset-zoom", [[1.5, "1.5×"], [2, "2×"], [3, "3×"], [4, "4×"]], zoom)}</div>` +
        `<div class="ps-row">${chips("inset-shape", [["rounded", "Rounded"], ["circle", "Circle"]], shape)}</div>` +
        `<div class="ps-row">${chips("inset-connector", [["cone", "Cone"], ["line", "Line"], ["none", "No connector"]], conn)}</div>`;
    }

    /** Keys while a menu is open: arrows/Home/End move focus, digits apply setups, Del deletes one. */
    _menuKey(e, key) {
      const focusables = [...this.menuEl.querySelectorAll("button, input")];
      const active = this.shadow.activeElement;
      const i = focusables.indexOf(active);
      const focus = (j) => { const el = focusables[(j + focusables.length) % focusables.length]; if (el) el.focus({ preventScroll: true }); };
      if (key === "ArrowDown") { focus(i + 1); return true; }
      if (key === "ArrowUp") { focus(i < 0 ? -1 : i - 1); return true; }
      if (key === "Home") { focus(0); return true; }
      if (key === "End") { focus(-1); return true; }
      if (key === "ArrowLeft" || key === "ArrowRight") return true;
      if (this.menuEl.dataset.menu !== "presets") return false;
      if (/^[1-9]$/.test(key)) {
        const keys = this._setupKeys();
        const k = keys[Number(key) - 1];
        if (k) { this._closeMenu(); this.applySetup(this._setupByKey(k)); }
        return true;
      }
      if ((key === "Delete" || key === "Backspace") && active && active.dataset && /^m:\d+$/.test(active.dataset.setup || "")) {
        this.deleteSetup(Number(active.dataset.setup.slice(2)));
        return true;
      }
      return false;
    }

    _onMenuClick(e) {
      const b = e.target.closest("button");
      if (!b) return;
      const d = b.dataset;
      if (d.setup) { this._closeMenu(); this.applySetup(this._setupByKey(d.setup)); return; }
      if (d.setupDel !== undefined) { this.deleteSetup(Number(d.setupDel)); return; }
      if (d.setupSave) { this._namingSetup = true; this._refreshMenu(); const f = this.menuEl.querySelector("[data-setup-name]"); if (f) f.focus(); return; }
      if (d.setupSaveOk) { this._saveSetupFromField(); return; }
      if (d.team) {
        this._closeMenu();
        if (d.team === "import") this.pickStyle();
        else if (d.team === "paste") this._openDialog();
        else if (d.team === "export") this.exportStyle();
        else if (d.team === "restyle") this.restyle();
        else if (d.team === "reset") this.resetStyle();
        return;
      }
      if (d.insetZoom || d.insetShape || d.insetConnector) { this._setInsetOption(d); this._refreshMenu(); return; }
      if (d.color) { this.color = d.color; this._applyToSelected({ color: d.color }); this._saveSettings(); this._refreshMenu(); this._updateButtons(); return; }
      if (d.width) { this.width = Number(d.width); this._applyToSelected({ width: this.width }); this._saveSettings(); this._refreshMenu(); return; }
      if (d.textbg !== undefined) { this.textBg = d.textbg || null; this._applyToSelected({ bg: this.textBg }, "text"); this._saveSettings(); this._refreshMenu(); return; }
      if (d.filter) { this.toggleFilter(d.filter); this._refreshMenu(); return; }
      if (d.option) {
        this.commit("Option", (s) => { s.options = { ...s.options, [d.option]: !s.options[d.option] }; });
        this._refreshMenu();
        return;
      }
      if (d.neutralInkeep) { this.toggleNeutralInKeep(); this._refreshMenu(); return; }
      if (d.crop) { this.toggleCrop(); this._refreshMenu(); return; }
      if (d.cropMarker) { this.setCropMarker(d.cropMarker); this._refreshMenu(); return; }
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
      if (d.calloutNum) { this._bumpNumber(Number(d.calloutNum)); this._refreshMenu(); return; }
      if (d.calloutLabel) { this._closeMenu(); const sel = this._selectedAnnotation(); if (sel && sel.type === "callout") this._editLabel(sel); return; }
      if (d.legend) { this.commit("Legend", (s) => { s.legend = !s.legend; }); this._refreshMenu(); return; }
      if (d.saveas) { this.saveAs = !this.saveAs; this._saveSettings(); this._refreshMenu(); return; }
      if (d.variantDark) { this.variantDark = !this.variantDark; this._saveSettings(); this._refreshMenu(); return; }
      if (d.save) { this._closeMenu(); if (d.save === "load") this.pickRecipe(); else if (d.save === "copy-recipe") this.copyRecipe(); else if (d.save === "legend") this.copyLegend(); else this.save(d.save); return; }
      if (d.pii) {
        this._closeMenu();
        if (d.pii === "anonymize") this.anonymizeAll();
        else if (d.pii === "redact") this.redactHits();
        else { this.hits = []; this._renderOverlay(); }
      }
    }

    _setInsetOption(d) {
      if (d.insetZoom) this.insetZoom = A().clampZoom(Number(d.insetZoom));
      if (d.insetShape) this.insetShape = d.insetShape;
      if (d.insetConnector) this.insetConnector = d.insetConnector;
      const sel = this._selectedAnnotation();
      if (sel && sel.type === "inset") {
        this.commit("Inset", (s) => {
          const a = s.annotations.find((x) => x.id === sel.id);
          if (!a) return;
          if (d.insetZoom) a.zoom = this.insetZoom;
          if (d.insetConnector) a.connector = this.insetConnector;
          if (d.insetShape) {
            a.shape = this.insetShape;
            if (a.shape === "circle") a.sw = a.sh = Math.max(a.sw, a.sh);
          }
        });
      }
      this._saveSettings();
      this._renderStatus();
    }

    _onMenuKeyDown(e) {
      const t = e.target;
      if (!t || !t.dataset || t.dataset.psInput === undefined) return;
      e.stopPropagation(); // typed text never reaches the page
      if (t.dataset.variantLangs !== undefined) {
        if (e.key === "Enter") e.preventDefault();
        else if (e.key === "Escape") { e.preventDefault(); this._closeMenu(); }
        return;
      }
      if (e.key === "Enter") { e.preventDefault(); this._saveSetupFromField(); }
      else if (e.key === "Escape") { e.preventDefault(); this._namingSetup = false; this._refreshMenu(); }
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
      if (this.imageMode) return; // filters work on page elements
      this.commit(`Filter ${name}`, (s) => {
        s.filters = s.filters.includes(name) ? s.filters.filter((f) => f !== name) : s.filters.concat([name]);
      });
      if (name === "focus" && this.state.filters.includes("focus") && !this.state.keep.length) {
        this.toast("Focus needs Keep elements: press K and click what matters.", "info", 3500);
      }
    }

    toggleNeutralInKeep() {
      this.commit("Neutral data in Keep", (s) => {
        const n = { ...((s.options && s.options.neutral) || {}) };
        if (n.inKeep) delete n.inKeep; else n.inKeep = true;
        s.options = { ...s.options, neutral: n };
        if (!Object.keys(n).length) delete s.options.neutral;
      });
    }

    toggleCrop() {
      this.commit("Crop to essentials", (s) => { s.crop = s.crop ? null : PS.crop.normalize({}); });
      if (this.state.crop) {
        const p = this._cropPlan();
        if (p && !p.cut) this.toast(p.warnings[0] || "Nothing to crop: no gap between Keep elements and annotations is big enough.", "info", 3500);
      }
    }

    setCropMarker(marker) {
      this.commit("Crop marker", (s) => { s.crop = PS.crop.normalize({ ...(s.crop || {}), marker }); });
    }

    /** Crop plan of the current state (null when off): Keep rects as displayed in the stage. */
    _cropPlan(doc = this._doc) {
      const st = doc.state;
      if (!st.crop) return null;
      const rects = doc === this._doc
        ? st.keep.map((id) => this._displayed(id)).filter(Boolean).map((el) => this._rectOf(el))
        : null;
      const region = st.frame || doc.scene.viewport;
      if (rects) return PS.crop.plan(region, rects, this._displayAnnotationsFor(doc), st.crop);
      return null;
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
      if (this.imageMode) return;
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
        root: this.displayRoot, region: this._frame(), scale: this.state.scale, annotations: this._displayAnnotationsFor(this._doc),
        assets: this.assets, frame: this.state.frameStyle, legend: !!this.state.legend, crop: this._cropPlan(),
      };
      if (format === "svg") return PS.render.renderSvg(this.scene, opts);
      if (this.imageMode) return (await PS.render.render(this.scene, opts)).canvas; // no page to capture instead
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
        // An image is named after its file (never the editor page's host: an extension id or the site).
        const name = this.imageMode ? this.scene.title || "image" : this.scene.title || location.hostname;
        const base = `${PS.slug(name)}-${PS.timestamp()}`;
        if (format === "recipe") {
          const json = JSON.stringify(this.recipe(), null, 2);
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

    /** Copy the callout legend as a Markdown list. */
    copyLegend() {
      const md = PS.legend.markdown(PS.legend.items(this._displayAnnotationsFor(this._doc)));
      if (!md) { this.toast("No callout labels yet: double-click a callout to label it.", "info", 3000); return Promise.resolve(false); }
      return navigator.clipboard.writeText(md).then(() => { this.toast("Legend copied.", "success", 1500); return true; },
        () => { this.toast("Copy failed.", "error", 2000); return false; });
    }

    /** The recipe for Save / Copy recipe, with the variants chosen in the Save menu (and an i18n skeleton). */
    recipe() {
      if (this.imageMode) return PS.recipe.fromState(this.scene, this.state); // no page to render variants of
      const langs = this._variantLangsText().split(/[\s,;]+/).filter(Boolean)
        .map((l) => l.replace(/^([A-Za-z]{2,3})(?:[-_]([A-Za-z]{2}))?$/, (_, a, b) => a.toLowerCase() + (b ? `-${b.toUpperCase()}` : "")));
      return PS.recipe.withVariants(PS.recipe.fromState(this.scene, this.state), { dark: this.variantDark, langs, defaultLang: pageLang() });
    }

    _variantLangsText() {
      return this.variantLangs !== null ? this.variantLangs : pageLang();
    }

    copyRecipe() {
      const json = JSON.stringify(this.recipe(), null, 2);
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
      if (this.imageMode) {
        // A page recipe on an image: filters, Keep, element edits and crop need page elements.
        if (state.filters.length || state.keep.length || state.ops.length || state.crop) warnings.push("page-only settings (Simplify, Keep, anonymize, crop) were skipped on this image");
        Object.assign(state, { filters: [], keep: [], ops: [], crop: null, variants: null });
        const src = recipe && recipe.source;
        if (src && src.kind === "image" && src.sha256 && src.sha256 !== this.scene.image.sha256) {
          warnings.unshift("these annotations were saved for a different image");
        }
      }
      if (state.variants) {
        this.variantDark = Array.isArray(state.variants.schemes) && state.variants.schemes.includes("dark");
        if (Array.isArray(state.variants.langs)) this.variantLangs = state.variants.langs.filter((l) => typeof l === "string").join(", ");
      }
      state.salt = recipe.salt || this.state.salt;
      this.commit("Load recipe", (s) => Object.assign(s, state, { frame: state.frame || s.frame }));
      this.toast(warnings.length ? `Restored with ${warnings.length} warning(s): ${warnings[0]}` : "Restored.", warnings.length ? "info" : "success", 4000);
      return warnings;
    }

    // ── Setups (one-click presets) ─────────────────────────────────────────

    async _loadSetups() {
      const raw = await PS.platform.storage.get(PRESETS_KEY);
      if (!Array.isArray(raw)) return [];
      return raw.map((p) => PS.style.validatePreset(p).preset).filter(Boolean).slice(0, MAX_SETUPS);
    }

    _setupLists() {
      const lists = { builtin: PS.style.BUILTIN_PRESETS, team: (this.teamStyle && this.teamStyle.presets) || [], mine: this.presets };
      if (!this.imageMode) return lists;
      // On an image, setups that frame an element or ask for Keep elements cannot work.
      const fits = (p) => p.then !== "keep" && p.then !== "frame-element" && p.frame !== "element";
      return { builtin: lists.builtin.filter(fits), team: lists.team.filter(fits), mine: lists.mine.filter(fits) };
    }

    _setupKeys() {
      const l = this._setupLists();
      return l.builtin.map((_, i) => `b:${i}`).concat(l.team.map((_, i) => `t:${i}`), l.mine.map((_, i) => `m:${i}`));
    }

    _setupByKey(key) {
      const l = this._setupLists();
      const list = { b: l.builtin, t: l.team, m: l.mine }[key[0]] || [];
      return list[Number(key.slice(2))] || null;
    }

    /** Frame rect for a fixed size, centred on the current frame and kept on the page. */
    _sizedFrame(w, h) {
      const f = this._frame();
      const cx = f.x + f.w / 2, cy = f.y + f.h / 2;
      const nf = clampFrame({ x: cx - w / 2, y: cy - h / 2, w: Math.min(w, this.scene.width), h: Math.min(h, this.scene.height) }, this.scene, true);
      return { x: Math.round(nf.x), y: Math.round(nf.y), w: Math.round(nf.w), h: Math.round(nf.h) };
    }

    /** Apply a setup as one undoable step: frame, scale, border, legend and filters, then its follow-up tool. */
    applySetup(preset) {
      if (!preset) return;
      const patch = PS.style.presetPatch(preset);
      if (this.imageMode) {
        // Filters, Keep elements and crop work on page elements: an image keeps only the output settings.
        delete patch.state.filters;
        if (patch.then === "keep" || patch.then === "frame-element") patch.then = null;
        if (patch.frame === "element") patch.frame = undefined;
      }
      const vp = { x: this.viewportEl.scrollLeft, y: this.viewportEl.scrollTop, w: this.viewportEl.clientWidth, h: this.viewportEl.clientHeight };
      let frame = null;
      if (patch.frame && typeof patch.frame === "object") frame = this._sizedFrame(patch.frame.w, patch.frame.h);
      else if (patch.frame === "viewport") frame = vp;
      else if (patch.frame === "full") frame = { x: 0, y: 0, w: this.scene.width, h: this.scene.height };
      this.commit(`Setup: ${preset.name}`, (s) => {
        const opts = s.options;
        Object.assign(s, JSON.parse(JSON.stringify(patch.state)));
        if (patch.state.options) s.options = { ...opts, ...patch.state.options }; // keep the neutral/brand options
        if (frame) s.frame = frame;
      });
      this.framePad = patch.pad ?? 16;
      this._saveSettings();
      if (patch.frame && typeof patch.frame === "object" && (patch.frame.w > this.scene.width || patch.frame.h > this.scene.height)) {
        this.toast(`The page is only ${this.scene.width}×${this.scene.height}; resize the window to fit ${patch.frame.w}×${patch.frame.h}.`, "info", 3500);
      } else if (patch.then === "frame-element") {
        this._setTool("frame");
        this.toast(`${preset.name}: Ctrl/⌘+click the element to frame.`, "info", 3500);
      } else if (patch.then === "keep") {
        this._setTool("keep");
        this.toast(`${preset.name}: click what should stay detailed.`, "info", 3500);
      } else if (patch.then === "callout") {
        this._setTool("callout");
        this.toast(`${preset.name}: click to place numbered steps; double-click one to label it.`, "info", 3500);
      } else {
        this.toast(`Setup: ${preset.name}`, "success", 1500);
      }
    }

    /** The current output settings as a setup. */
    currentSetup(name) {
      const f = this._frame();
      const vp = { w: this.viewportEl.clientWidth, h: this.viewportEl.clientHeight };
      const frame = f.w === this.scene.width && f.h === this.scene.height ? "full"
        : Math.round(f.w) === vp.w && Math.round(f.h) === vp.h ? "viewport" : { w: Math.round(f.w), h: Math.round(f.h) };
      return {
        name, frame, scale: this.state.scale, frameStyle: this.state.frameStyle, legend: !!this.state.legend,
        filters: this.state.filters.slice(), keepHeadings: !!(this.state.options && this.state.options.keepHeadings),
      };
    }

    saveSetup(name) {
      const { preset, errors } = PS.style.validatePreset(this.currentSetup(String(name || "").trim()));
      if (!preset) { this.toast(`Cannot save: ${errors[0]}`, "error", 3500); return false; }
      const i = this.presets.findIndex((p) => p.name === preset.name);
      if (i < 0 && this.presets.length >= MAX_SETUPS) { this.toast(`At most ${MAX_SETUPS} setups: delete one first.`, "error", 3500); return false; }
      if (i >= 0) this.presets[i] = preset; else this.presets.push(preset);
      PS.platform.storage.set(PRESETS_KEY, this.presets);
      this.toast(i >= 0 ? `Setup “${preset.name}” updated.` : `Setup “${preset.name}” saved.`, "success", 2000);
      return true;
    }

    _saveSetupFromField() {
      const field = this.menuEl.querySelector("[data-setup-name]");
      if (!field || !field.value.trim()) { if (field) field.focus(); return; }
      if (this.saveSetup(field.value)) { this._namingSetup = false; this._refreshMenu(); }
    }

    deleteSetup(i) {
      const gone = this.presets[i];
      if (!gone) return;
      this.presets = this.presets.filter((_, j) => j !== i);
      PS.platform.storage.set(PRESETS_KEY, this.presets);
      this._refreshMenu();
      const first = this.menuEl.querySelector("[data-setup]");
      if (!this.menuEl.hidden && first) first.focus({ preventScroll: true });
      this.toast(`Setup “${gone.name}” deleted.`, "info", 5000, [["Undo", () => {
        this.presets.splice(Math.min(i, this.presets.length), 0, gone);
        PS.platform.storage.set(PRESETS_KEY, this.presets);
      }]]);
    }

    // ── Team style ─────────────────────────────────────────────────────────

    /** Import a team style (JSON text or object). Returns { errors, warnings }; nothing changes on errors. */
    importStyle(input) {
      const { style, errors, warnings } = PS.style.validate(input);
      if (!style) return { errors, warnings };
      this.teamStyle = style;
      this.palette = style.colors || null;
      const d = PS.style.toolDefaults(style);
      if (d.calloutSize !== undefined) { this.lastCalloutSize = d.calloutSize; delete d.calloutSize; }
      Object.assign(this, d);
      if (style.frame || style.legend !== undefined || style.neutral || style.theme) {
        this.commit("Team style", (s) => {
          if (style.frame && style.frame.style !== undefined) s.frameStyle = PS.style.resolveFrameStyle(style.frame.style);
          if (style.frame && style.frame.scale !== undefined) s.scale = style.frame.scale;
          if (style.legend !== undefined) s.legend = style.legend;
          s.options = styleOptions(s.options, style);
        });
      }
      this._saveSettings();
      this._renderAll();
      const name = style.name ? `“${style.name}”` : "";
      this.toast(`Team style ${name} imported${warnings.length ? ` (${warnings.length} warning${warnings.length === 1 ? "" : "s"}: ${warnings[0]})` : "."}`,
        warnings.length ? "info" : "success", warnings.length ? 6000 : 2500);
      return { errors, warnings };
    }

    pickStyle() {
      const input = document.createElement("input");
      input.type = "file";
      input.accept = ".json,application/json";
      input.addEventListener("change", async () => {
        const file = input.files && input.files[0];
        if (!file) return;
        if (file.size > PS.style.MAX_BYTES) { this.toast("Style file is larger than 64 KB.", "error", 3500); return; }
        const res = this.importStyle(await file.text());
        if (res.errors.length) this.toast(`Invalid style: ${res.errors[0]}`, "error", 6000);
      });
      input.click();
    }

    /** The current defaults, palette, border and own setups as a style file: downloaded and copied. */
    currentStyle() {
      return PS.style.exportStyle({
        name: this.teamStyle && this.teamStyle.name, palette: this.palette || PS.COLORS.map((c) => c.hex),
        color: this.color, width: this.width, textBg: this.textBg, textSize: this.textSize, textColor: this.textColor || undefined,
        calloutSize: this.lastCalloutSize || undefined, calloutColor: this.calloutColor || undefined,
        highlightColor: this.highlightColor || undefined, insetZoom: this.insetZoom, insetShape: this.insetShape,
        insetConnector: this.insetConnector, frameStyle: this.state.frameStyle, scale: this.state.scale, legend: !!this.state.legend,
        presets: this.presets, neutral: this.teamStyle ? this.teamStyle.neutral : undefined, theme: this.teamStyle ? this.teamStyle.theme : undefined,
      });
    }

    async exportStyle() {
      const json = JSON.stringify(this.currentStyle(), null, 2) + "\n";
      try { await navigator.clipboard.writeText(json); } catch (_) { /* download still works */ }
      await PS.platform.download(`data:application/json;charset=utf-8,${encodeURIComponent(json)}`, "palikkashot/palikkashot-style.json", this.saveAs);
      this.toast("Style exported (and copied).", "success", 2000);
      return json;
    }

    restyle() {
      if (!this.teamStyle) return;
      const style = this.teamStyle;
      this.commit("Restyle", (s) => { s.annotations = PS.style.applyToAnnotations(s.annotations, style, "override"); });
    }

    resetStyle() {
      this.teamStyle = null;
      this.palette = null;
      this.calloutColor = this.highlightColor = this.textColor = null;
      this._saveSettings();
      this.toast("Built-in style restored.", "info", 1800);
    }

    _openDialog() {
      this.dialogEl.innerHTML = `<div class="ps-dialog-card"><h3>Paste team style</h3>` +
        `<p class="ps-dialog-hint">A Palikkashot style file (JSON): palette, defaults, border, legend and setups. It is only validated and stored, never run.</p>` +
        `<textarea class="ps-field ps-dialog-text" data-ps-input aria-label="Style JSON" spellcheck="false" placeholder='{ "palikkashotStyle": 1, … }'></textarea>` +
        `<div class="ps-dialog-msg" role="alert"></div>` +
        `<div class="ps-dialog-actions"><button class="ps-chip ps-chip-primary" data-dialog="import">Import</button><button class="ps-chip" data-dialog="cancel">Cancel</button></div></div>`;
      this.dialogEl.hidden = false;
      this.dialogEl.querySelector("textarea").focus();
    }

    _closeDialog() {
      this.dialogEl.hidden = true;
      this.dialogEl.innerHTML = "";
    }

    _onDialogClick(e) {
      const b = e.target.closest("[data-dialog]");
      if (!b) return;
      if (b.dataset.dialog === "cancel") { this._closeDialog(); return; }
      const text = this.dialogEl.querySelector("textarea").value;
      const res = this.importStyle(text);
      if (res.errors.length) {
        const msg = this.dialogEl.querySelector(".ps-dialog-msg");
        const head = document.createElement("b");
        head.textContent = "Not imported.";
        const ul = document.createElement("ul");
        for (const m of res.errors.slice(0, 6)) { const li = document.createElement("li"); li.textContent = m; ul.appendChild(li); }
        msg.replaceChildren(head, ul);
        return;
      }
      this._closeDialog();
    }

    // ── Suspend: the live page is usable, only the corner pill remains ─────

    _suspend(mode) {
      this._finishEdit();
      this._closeMenu();
      this._suspended = true;
      this._pillMode = mode;
      // Shrink the host to the corner pill so the live page is usable again.
      this.host.style.cssText = "all:initial;position:fixed;right:0;bottom:0;width:0;height:0;z-index:2147483647;display:block;";
      this.viewportEl.style.display = "none";
      this.dockEl.classList.add("ps-hidden");
      this.statusEl.classList.add("ps-hidden");
      this.helpEl.hidden = true;
      this.guidePanel.hide();
      this.stepbarEl.hidden = true;
      this.toastEl.hidden = true;
      this._renderPill();
      // Recording keeps the pill bottom-left: bottom-right is where pages put their action buttons.
      this.pillEl.classList.toggle("ps-pill-left", mode === "record");
      this.pillEl.hidden = false;
    }

    _resume() {
      this.pillEl.hidden = true;
      this.pillEl.classList.remove("ps-flash");
      this._pillMode = null;
      this.host.style.cssText = "all:initial;position:fixed;inset:0;z-index:2147483647;display:block;";
      this.viewportEl.style.display = "";
      this.dockEl.classList.remove("ps-hidden");
      this.statusEl.classList.remove("ps-hidden");
      this._suspended = false;
      this._updateStepBar();
    }

    _renderPill() {
      if (this._pillMode === "retake") {
        this.pillEl.innerHTML = `<span>Use the page, then</span><button class="ps-chip" data-retake="go">Snapshot again</button><button class="ps-chip" data-retake="cancel">Back</button>`;
        return;
      }
      if (this._pillMode !== "record" || !this.guide) return;
      const n = this.guide.steps.length;
      const o = this.guide.options;
      const status = this.recorder && this.recorder.limited ? `Limit reached · ${plural(n, "step")}: stop to review`
        : this._pillFlash || `Recording · ${plural(n, "step")}`;
      this.pillEl.innerHTML = `<span class="ps-rec-dot" aria-hidden="true"></span><span class="ps-rec-count" data-rec-count>${escapeXml(status)}</span>` +
        `<button class="ps-chip" data-rec="frame" title="Frame of new steps: the clicked element's container, or the whole viewport">Frame: ${o.frameMode === "viewport" ? "Viewport" : "Auto"}</button>` +
        `<button class="ps-chip" data-rec="anon" aria-pressed="${o.anonymizeTyped}" title="Swap typed text for fake data in the screenshots">Anonymize typed</button>` +
        `<button class="ps-chip" data-rec="stop">Stop</button><button class="ps-chip" data-rec="discard">Discard</button>`;
    }

    _flashPill(text) {
      clearTimeout(this._flashTimer);
      this._pillFlash = text;
      this.pillEl.classList.add("ps-flash");
      this._renderPill();
      this._flashTimer = setTimeout(() => {
        this._pillFlash = null;
        this.pillEl.classList.remove("ps-flash");
        this._renderPill();
      }, 1200);
    }

    async _onPillClick(e) {
      const rec = e.target.closest("[data-rec]");
      if (rec) { this._onRecordPill(rec.dataset.rec); return; }
      const b = e.target.closest("[data-retake]");
      if (!b) return;
      const go = b.dataset.retake === "go";
      this._resume();
      if (!go) return;
      this.host.style.visibility = "hidden";
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const photo = await PS.platform.captureVisible();
      this.host.remove();
      this._snapshot(photo ? { dataUrl: photo } : null);
      document.documentElement.appendChild(this.host);
      this.host.style.visibility = "";
      this._mountScene(this.scene);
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

    /** Let the user interact with the live page, then snapshot again and re-anchor everything. */
    retake() {
      if (this._doc.isStep || this.imageMode) return;
      this._retakeRecipe = PS.recipe.fromState(this.scene, this.state);
      this._suspend("retake");
    }

    // ── Guide: recording ───────────────────────────────────────────────────

    /** Start (or continue) recording a guide. opts go to PS.Recorder (maxSteps, maxElements, …). */
    startRecording(opts = {}) {
      if (this.recorder || this.imageMode) return;
      const base = this._baseDoc || this._doc;
      const st = this._doc.state;
      if (!this._doc.isStep && (st.annotations.length || st.ops.length || st.filters.length)) this._persist(true);
      if (!this.guide) {
        this.guide = {
          id: PS.uid("guide"), title: document.title || location.hostname, steps: [], assets: new Map(),
          options: { frameMode: "auto", anonymizeTyped: true, includeRecipes: false },
        };
        this._baseDoc = base;
      }
      const g = this.guide;
      this._recordFrom = g.steps.length;
      this._slowWarned = false;
      const scenes = new Set(g.steps.map((st) => st.scene));
      this.recorder = new PS.Recorder({
        host: this.host, color: this.color, frameMode: g.options.frameMode, anonymizeTyped: g.options.anonymizeTyped,
        startCount: g.steps.length, startElements: [...scenes].reduce((n, sc) => n + sc.origMap.size, 0), ...opts,
        onStep: (raw) => this._onRecordedStep(raw),
        onLimit: () => this._renderPill(),
      });
      this._suspend("record");
      this.recorder.start();
    }

    _onRecordedStep(raw) {
      const g = this.guide;
      const base = (this._baseDoc || this._doc).state;
      const draft = PS.guide.instruction(raw.action);
      const marker = { id: PS.uid("ann"), ...raw.marker, label: draft, anchor: { target: raw.target, ref: raw.rect, mode: "pin" } };
      const state = {
        ...PS.recipe.emptyState(), scale: base.scale, frameStyle: clone(base.frameStyle), salt: base.salt,
        frame: raw.frame, ops: raw.ops, annotations: [marker],
      };
      const step = {
        isStep: true, id: PS.uid("step"), scene: raw.scene, state, stack: new PS.CommandStack(() => this._updateButtons()),
        assets: g.assets, markerId: marker.id, marker: clone(marker), draft, action: raw.action, target: raw.target,
        url: raw.url, title: raw.title, at: raw.at, snapshotMs: raw.snapshotMs, thumb: null, thumbKey: null,
      };
      g.steps.push(step);
      // Written on every step: if the page unloads mid-recording, the next stage tells the user why.
      PS.platform.storage.set(INTERRUPTED_KEY, { title: g.title, steps: g.steps.length, at: Date.now() });
      const n = g.steps.length;
      // After the synchronous snapshot, never during it.
      setTimeout(() => {
        if (this._pillMode === "record") this._flashPill(`Step ${n} recorded`);
        if (raw.snapshotMs > SLOW_SNAPSHOT_MS && !this._slowWarned) {
          this._slowWarned = true;
          this.toast(`Snapshots are slow on this page (${(raw.snapshotMs / 1000).toFixed(1)} s per click). ` +
            "Set Frame: Viewport or record fewer steps.", "info", 7000);
        }
      }, 0);
    }

    _onRecordPill(action) {
      const g = this.guide;
      if (!g) return;
      if (action === "stop") this.stopRecording();
      else if (action === "discard") {
        const n = g.steps.length - this._recordFrom;
        this.toast(`Discard ${plural(n, "recorded step")}?`, "info", 8000, [["Discard", () => this.discardRecording()], ["Keep", () => {}]]);
      } else if (action === "frame") {
        g.options.frameMode = g.options.frameMode === "viewport" ? "auto" : "viewport";
        if (this.recorder) this.recorder.opts.frameMode = g.options.frameMode;
        this._renderPill();
      } else if (action === "anon") {
        g.options.anonymizeTyped = !g.options.anonymizeTyped;
        if (this.recorder) this.recorder.opts.anonymizeTyped = g.options.anonymizeTyped;
        this._renderPill();
      }
    }

    stopRecording() {
      if (!this.recorder) return;
      this.recorder.stop();
      this.recorder = null;
      PS.platform.storage.set(INTERRUPTED_KEY, null);
      this._resume();
      if (!this.guide.steps.length) {
        this.discardGuide();
        this.toast("No steps recorded: click buttons, links or fields while recording.", "info", 3500);
        return;
      }
      this.openGuide();
    }

    /** Drop the steps of the current recording (earlier steps of the guide stay). */
    discardRecording() {
      if (this.recorder) { this.recorder.stop(); this.recorder = null; }
      PS.platform.storage.set(INTERRUPTED_KEY, null);
      this._resume();
      if (!this.guide) return;
      this.guide.steps.splice(this._recordFrom);
      if (!this.guide.steps.length) { this.discardGuide(); this.toast("Recording discarded.", "info", 1500); return; }
      this.openGuide();
    }

    // ── Guide: steps ───────────────────────────────────────────────────────

    _activateDoc(doc) {
      this._finishEdit();
      this._closeMenu();
      this._doc = doc;
      this.selected = null;
      this.hover = null;
      this.hits = [];
      this.drag = null;
      this._mountScene(doc.scene);
      this._renderDisplay();
      this._renderAll();
      this.viewportEl.scrollLeft = doc.scene.viewport.x;
      this.viewportEl.scrollTop = doc.scene.viewport.y;
      this._loadAssets();
      this._updateStepBar();
      this._updateButtons();
    }

    _updateStepBar() {
      const doc = this._doc;
      if (!doc.isStep || !this.guide || this._suspended) { this.stepbarEl.hidden = true; return; }
      const i = this.guide.steps.indexOf(doc), n = this.guide.steps.length;
      this.stepbarEl.innerHTML = `<button class="ps-chip" data-step-nav="prev" aria-label="Previous step" ${i <= 0 ? 'aria-disabled="true"' : ""}>‹</button>` +
        `<span class="ps-stepbar-label">Step ${i + 1} of ${n}</span>` +
        `<button class="ps-chip" data-step-nav="next" aria-label="Next step" ${i >= n - 1 ? 'aria-disabled="true"' : ""}>›</button>` +
        `<button class="ps-chip" data-step-nav="guide">Guide</button>`;
      this.stepbarEl.hidden = false;
    }

    _onStepBarClick(e) {
      const b = e.target.closest("[data-step-nav]");
      if (!b || !this.guide) return;
      const i = this.guide.steps.indexOf(this._doc);
      if (b.dataset.stepNav === "guide") this.openGuide();
      else if (b.dataset.stepNav === "prev" && i > 0) this.openStep(i - 1);
      else if (b.dataset.stepNav === "next" && i < this.guide.steps.length - 1) this.openStep(i + 1);
    }

    openGuide() {
      if (!this.guide) return;
      if (!this._doc.isStep && this.guide.steps.length) this._activateDoc(this.guide.steps[0]);
      this._closeMenu();
      this.helpEl.hidden = true;
      this.guidePanel.show();
    }

    closeGuidePanel() {
      this.guidePanel.hide();
      if (this.guide && !this._doc.isStep && this.guide.steps.length) this._activateDoc(this.guide.steps[0]);
    }

    openStep(i) {
      const step = this.guide && this.guide.steps[i];
      if (!step) return;
      this.guidePanel.hide();
      if (step !== this._doc) this._activateDoc(step);
    }

    _markerOf(step) {
      return step.state.annotations.find((a) => a.id === step.markerId) || null;
    }

    /** The step's instruction: its marker's label (the same text as the legend), else the recorded draft. */
    stepInstruction(step) {
      const m = this._markerOf(step);
      const label = m && typeof m.label === "string" ? m.label.replace(/\s+/g, " ").trim() : "";
      return label || step.draft;
    }

    setInstruction(i, value) {
      const step = this.guide && this.guide.steps[i];
      if (!step) return;
      const text = String(value).replace(/\s+/g, " ").trim();
      this._commitOn(step, "Instruction", (s) => {
        const m = s.annotations.find((a) => a.id === step.markerId);
        if (!m) return;
        if (text) m.label = text; else delete m.label;
      });
    }

    readdMarker(i) {
      const step = this.guide && this.guide.steps[i];
      if (!step || this._markerOf(step)) return;
      this._commitOn(step, "Re-add marker", (s) => { s.annotations.push(clone(step.marker)); });
      this.guidePanel.render();
    }

    moveStep(i, delta) {
      const steps = this.guide && this.guide.steps;
      const j = i + delta;
      if (!steps || j < 0 || j >= steps.length) return;
      [steps[i], steps[j]] = [steps[j], steps[i]];
      this.guidePanel.render();
      this._updateStepBar();
      this._renderAnnotations();
    }

    deleteStep(i) {
      const steps = this.guide && this.guide.steps;
      if (!steps || !steps[i]) return;
      const [removed] = steps.splice(i, 1);
      if (removed === this._doc) {
        if (steps.length) this._activateDoc(steps[Math.min(i, steps.length - 1)]);
        else this._activateDoc(this._baseDoc);
      }
      this.guidePanel.render();
      this._updateStepBar();
      this.toast(`Step ${i + 1} deleted.`, "info", 8000, [["Undo", () => {
        if (!this.guide) return;
        this.guide.steps.splice(Math.min(i, this.guide.steps.length), 0, removed);
        this.guidePanel.render();
        this._updateStepBar();
      }]]);
    }

    confirmDiscardGuide() {
      if (!this.guide) return;
      this.toast(`Discard the guide (${plural(this.guide.steps.length, "step")})?`, "info", 8000,
        [["Discard", () => this.discardGuide()], ["Keep", () => {}]]);
    }

    discardGuide() {
      this.guide = null;
      this.guidePanel.hide();
      const base = this._baseDoc;
      this._baseDoc = null;
      if (base && base !== this._doc) this._activateDoc(base);
      this._updateStepBar();
      this._updateButtons();
    }

    // ── Guide: output ──────────────────────────────────────────────────────

    /**
     * Render one step to a canvas (the active step included, from its state).
     * opts: { scale, thumb, plain (no border, no legend; crop kept), full (return the whole render result) }
     */
    async renderStep(step, opts = {}) {
      const scene = step.scene;
      if (!scene._aligned) { PS.snapshot.mountOffscreen(scene)(); scene._aligned = true; }
      const root = PS.recipe.derive(scene, step.state);
      const crop = opts.thumb ? null : PS.recipe.cropPlan(root, { ...step.state, annotations: this._displayAnnotationsFor(step) }, step.state.frame || scene.viewport);
      await PS.snapshot.inlineAssets(PS.snapshot.collectAssetUrls(root), this._fetch, this.guide.assets);
      if (scene.fontCss == null) await PS.snapshot.collectFontCss(scene, this._fetch).catch(() => "");
      const bare = opts.thumb || opts.plain;
      const out = await PS.render.render(scene, {
        root, region: step.state.frame || scene.viewport, scale: opts.scale || step.state.scale,
        annotations: this._displayAnnotationsFor(step), assets: this.guide.assets,
        frame: bare ? null : step.state.frameStyle, legend: !bare && !!step.state.legend, crop,
      });
      return opts.full ? out : out.canvas;
    }

    /** Animation settings of the guide panel (g.options.animation), validated. */
    guideAnimationOptions() {
      const a = (this.guide && this.guide.options.animation) || {};
      const width = PS.animate.WIDTHS.includes(Number(a.width)) ? Number(a.width) : PS.animate.DEFAULTS.width;
      const seconds = [1.5, 2.5, 4].includes(Number(a.seconds)) ? Number(a.seconds) : 2.5;
      return { width, seconds, caption: a.caption !== false, pulse: a.pulse !== false };
    }

    get animating() { return !!this._animCtl; }

    /** Cancel a running GIF export. True when there was one. */
    cancelGuideAnimation() {
      if (!this._animCtl) return false;
      this._animCtl.abort();
      return true;
    }

    /**
     * Export the guide as one animated GIF: palikkashot/<guide>-<time>.gif. opts: PS.animate options (width, stepMs,
     * pulse, caption, …). ctl: { signal, onProgress(fraction, stepLabel) }: 0–50% renders the steps, 50–100% encodes.
     * Resolves to { name, bytes } when saved, null when cancelled, not started or failed (a toast says which).
     */
    async exportGuideAnimation(opts = {}, ctl = {}) {
      const g = this.guide;
      if (!g || !g.steps.length || this._exporting) return null;
      this._exporting = true;
      const ac = new AbortController();
      if (ctl.signal) {
        if (ctl.signal.aborted) ac.abort();
        else ctl.signal.addEventListener("abort", () => ac.abort(), { once: true });
      }
      this._animCtl = ac;
      const report = (v, label) => { if (ctl.onProgress) ctl.onProgress(v, label); };
      const freeSteps = () => { for (const s of steps.splice(0)) { s.canvas.width = 0; s.canvas.height = 0; } };
      const name = `palikkashot/${PS.slug(g.title || location.hostname)}-${PS.timestamp()}.gif`;
      // The steps as they are now: the panel stays usable (reorder, delete) while the GIF is made.
      const list = g.steps.slice();
      const steps = [];
      try {
        const n = list.length;
        PS.animate.checkBudget(n, opts);
        for (let i = 0; i < n; i++) {
          if (ac.signal.aborted || this.guide !== g) throw new DOMException("Cancelled", "AbortError");
          report(i / n / 2, `Step ${i + 1}/${n}`);
          const st = list[i];
          const out = await this.renderStep(st, { plain: true, full: true });
          const m = out.annotations.find((a) => a.id === st.markerId && a.type === "callout");
          const small = PS.animate.shrink(out.canvas, opts);
          if (small.canvas !== out.canvas) { out.canvas.width = 0; out.canvas.height = 0; }
          const k = out.scale * small.k;
          steps.push({
            canvas: small.canvas, caption: this.stepInstruction(st),
            spot: m ? { x: (m.cx - out.region.x) * k, y: (m.cy - out.region.y) * k, r: m.r * k } : null,
          });
        }
        report(0.5, "Encoding");
        const res = await PS.animate.animateSteps(steps, opts, {
          signal: ac.signal, onProgress: (v) => report(0.5 + v / 2, "Encoding"),
        });
        freeSteps();
        const dataUrl = await new Promise((resolve, reject) => {
          const r = new FileReader();
          r.onload = () => resolve(r.result);
          r.onerror = () => reject(r.error);
          r.readAsDataURL(res.blob);
        });
        if (ac.signal.aborted) throw new DOMException("Cancelled", "AbortError");
        if (!(await PS.platform.download(dataUrl, name, this.saveAs))) {
          this.toast("Save cancelled.", "info", 1500);
          return null;
        }
        this.toast(`Saved ${name.split("/").pop()} (${Math.max(1, Math.round(res.bytes.length / 1024))} KB)`, "success", 4000);
        return { name, bytes: res.bytes.length };
      } catch (err) {
        if (err && err.name === "AbortError") this.toast("GIF export cancelled.", "info", 2000);
        else if (err && err.code === "too-large") this.toast(`${err.message} (Export folder has no size limit.)`, "error", 6000);
        else {
          console.error("[Palikkashot] GIF export failed", err);
          this.toast(`GIF export failed: ${err && err.message}`, "error", 4000);
        }
        return null;
      } finally {
        freeSteps();
        this._exporting = false;
        this._animCtl = null;
      }
    }

    guideMarkdown() {
      const g = this.guide;
      if (!g) return "";
      const n = g.steps.length;
      return PS.guide.markdown({
        title: g.title,
        steps: g.steps.map((st, i) => ({
          instruction: this.stepInstruction(st),
          image: PS.guide.fileName(i + 1, n),
          legend: PS.legend.items(this._displayAnnotationsFor(st)).filter((it) => it.id !== st.markerId),
        })),
      });
    }

    copyGuideMarkdown() {
      return navigator.clipboard.writeText(this.guideMarkdown()).then(
        () => { this.toast("Guide Markdown copied.", "success", 1500); return true; },
        () => { this.toast("Copy failed.", "error", 2000); return false; });
    }

    /** Download palikkashot/<guide>-<time>/guide.md + step-NN.png (+ recipes): no Save As dialogs. */
    async exportGuide() {
      const g = this.guide;
      if (!g || !g.steps.length || this._exporting) return false;
      this._exporting = true;
      try {
        const n = g.steps.length;
        const dir = `palikkashot/${PS.slug(g.title || location.hostname)}-${PS.timestamp()}/`;
        for (let i = 0; i < n; i++) {
          this.toast(`Exporting ${i + 1}/${n}…`, "info", 60000);
          const st = g.steps[i];
          const canvas = await this.renderStep(st);
          await PS.platform.download(canvas.toDataURL("image/png"), dir + PS.guide.fileName(i + 1, n), false);
          canvas.width = 0;
          canvas.height = 0;
          if (g.options.includeRecipes) {
            const recipe = PS.recipe.fromState(st.scene, { ...st.state, annotations: this._displayAnnotationsFor(st) },
              { guide: { step: i + 1, of: n, markerId: st.markerId } });
            const json = JSON.stringify(recipe, null, 2);
            await PS.platform.download(`data:application/json;charset=utf-8,${encodeURIComponent(json)}`,
              dir + PS.guide.fileName(i + 1, n, "recipe.json"), false);
          }
        }
        await PS.platform.download(`data:text/markdown;charset=utf-8,${encodeURIComponent(this.guideMarkdown())}`, `${dir}guide.md`, false);
        this.toast(`Saved to Downloads/${dir}`, "success", 4000);
        return true;
      } catch (err) {
        console.error("[Palikkashot] guide export failed", err);
        this.toast(`Export failed: ${err.message}`, "error", 4000);
        return false;
      } finally {
        this._exporting = false;
      }
    }

    async _startupNotices() {
      const gone = this.imageMode ? null : await PS.platform.storage.get(INTERRUPTED_KEY);
      if (gone && gone.steps) {
        PS.platform.storage.set(INTERRUPTED_KEY, null);
        this.toast(`Recording on “${gone.title}” ended when the page navigated away (${plural(gone.steps, "step")} lost). ` +
          "Guides cover one page; navigation inside an app is fine.", "info", 10000);
        return;
      }
      await this._offerRestore();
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
      const image = this.imageMode;
      const rows = this._tools().map((t) => [t.key.toUpperCase(), t.label]).concat([
        ...(image ? [] : [["Ctrl/⌘+click", "Wrap, point at or frame the element under the cursor (Shift: its parent)"]]),
        ["Shift+drag", "Square / circle"],
        ["Del", "Delete selection"], ["Arrows", "Nudge (Shift: 10 px)"], ["Ctrl+D", "Duplicate"],
        ["Ctrl+Z / Ctrl+Shift+Z", "Undo / redo"], ["Ctrl+C", "Copy image"], ["Ctrl+S / Ctrl+Shift+S", "Save PNG / SVG"],
        ["[", "Cycle redaction style (solid, pixelate, blur)"], ["Double-click", "Edit a text label, or a callout's legend label"],
        ["+ / −", "Change the selected callout's number, or the selected inset's zoom"],
        ["Q", "Setups: one-click frame, scale, border and filters (1–9 applies one)"],
        ...(image ? [] : [["Record (dock)", "Record a guide: use the page, every click becomes a step"]]),
        ["Esc", "Cancel, deselect, then close"],
      ]);
      this.helpEl.firstElementChild.innerHTML = (image
        ? `<h3>Palikkashot: annotate an image</h3>` +
          `<p style="color:#9CA3AF;margin:0 0 12px">The image stays in this browser. Redactions are burned into the exported pixels.</p>`
        : `<h3>Palikkashot: frozen copy of the page</h3>` +
          `<p style="color:#9CA3AF;margin:0 0 12px">Everything happens on a snapshot; the real page is never changed. Recipes remember elements, not pixels, so shots can be regenerated after UI changes.</p>`) +
        `<dl>${rows.map(([k, v]) => `<dt>${escapeXml(k)}</dt><dd>${escapeXml(v)}</dd>`).join("")}</dl>`;
      this.helpEl.hidden = false;
    }
  }

  // ── Small helpers ────────────────────────────────────────────────────────

  /** One-line description of a setup for the menu. */
  function setupSummary(p) {
    const parts = [];
    if (p.frame && typeof p.frame === "object") parts.push(`${p.frame.w}×${p.frame.h}`);
    else if (p.frame) parts.push({ viewport: "Visible area", full: "Full page", element: "Element" }[p.frame]);
    if (p.scale) parts.push(`${p.scale}×`);
    if (p.frameStyle !== undefined) parts.push(p.frameStyle ? "border" : "no border");
    if (p.legend) parts.push("legend");
    if (p.filters && p.filters.length) parts.push(p.filters.join(", "));
    return parts.join(" · ");
  }

  function pickSettings(s) {
    const out = {};
    if (Number.isFinite(s.insetZoom)) out.insetZoom = PS.annotations.clampZoom(s.insetZoom);
    if (PS.annotations.INSET_SHAPES.includes(s.insetShape)) out.insetShape = s.insetShape;
    if (PS.annotations.INSET_CONNECTORS.includes(s.insetConnector)) out.insetConnector = s.insetConnector;
    if (Number.isFinite(s.textSize)) out.textSize = s.textSize;
    if (Number.isFinite(s.calloutSize)) out.lastCalloutSize = s.calloutSize;
    for (const k of ["textColor", "calloutColor", "highlightColor"]) if (typeof s[k] === "string" && /^#[0-9A-Fa-f]{6}$/.test(s[k])) out[k] = s[k];
    if (TOOLS.some((t) => t.id === s.tool)) out.tool = s.tool;
    if (typeof s.color === "string") out.color = s.color;
    if (Number.isFinite(s.width)) out.width = s.width;
    if (PS.annotations.REDACT_STYLES.includes(s.redactStyle)) out.redactStyle = s.redactStyle;
    if (s.textBg !== undefined) out.textBg = s.textBg;
    if (s.dockPos && typeof s.dockPos.left === "string") out.dockPos = s.dockPos;
    if (typeof s.variantDark === "boolean") out.variantDark = s.variantDark;
    if (typeof s.variantLangs === "string") out.variantLangs = s.variantLangs.slice(0, 60);
    return out;
  }

  /** The live page's language (primary subtag of <html lang>), or "". */
  function pageLang() {
    const l = (document.documentElement.getAttribute("lang") || "").split(/[-_]/)[0].toLowerCase();
    return /^[a-z]{2,3}$/.test(l) ? l : "";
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
    return globalThis.CSS && globalThis.CSS.escape ? globalThis.CSS.escape(s) : String(s).replace(/"/g, '\\"');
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

  function plural(n, word) {
    return `${n} ${word}${n === 1 ? "" : "s"}`;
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
    /** Toolbar icon / shortcut: stop a recording, else close (a guide asks first), else open. */
    async toggle(opts) {
      const cur = PS.ui.current;
      if (cur) {
        if (cur.recorder) { cur.stopRecording(); return cur; }
        return cur.close() === false ? cur : null;
      }
      return PS.ui.open(opts);
    },
  };
})((globalThis.Palikkashot = globalThis.Palikkashot || {}));
