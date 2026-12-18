/* Palikkashot UI — guide panel: review the recorded steps, edit their instructions, export.
 *
 * Each row is one step: thumbnail (click to edit the step with all stage tools), its instruction
 * (the label of the step's marker callout, so it is undoable in that step), reorder and delete.
 * "Export GIF…" opens a row of animation options (stored in guide.options.animation) and, while the GIF
 * is made, a progress bar with Cancel (Esc cancels too).
 * Thumbnails render after recording, one at a time in idle time. Form fields carry data-ps-input:
 * the stage lets their keys through and the panel stops them before they reach the page.
 */
"use strict";

(function (PS) {
  const THUMB_W = 240;

  function esc(s) {
    return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }

  const idle = () => new Promise((r) => (typeof requestIdleCallback === "function"
    ? requestIdleCallback(() => r(), { timeout: 200 }) : setTimeout(r, 0)));

  class GuidePanel {
    constructor(stage, el) {
      this.stage = stage;
      this.el = el;
      this._thumbRun = 0;
    }

    /** Attach listeners through the stage's `_on`, so closing the stage removes them. */
    bind(on) {
      on(this.el, "click", (e) => this._onClick(e));
      on(this.el, "change", (e) => this._onChange(e));
      on(this.el, "keydown", (e) => this._onKey(e));
      on(this.el, "keyup", (e) => e.stopPropagation());
      on(this.el, "keypress", (e) => e.stopPropagation());
    }

    get visible() { return !!this.el && !this.el.hidden; }

    show() {
      this.el.hidden = false;
      this.render();
      void this._renderThumbs();
    }

    hide() {
      if (this.el) this.el.hidden = true;
      this._thumbRun++;
    }

    render() {
      const s = this.stage, g = s.guide;
      if (!g) { this.hide(); return; }
      if (this.el.hidden) return;
      const n = g.steps.length;
      const rows = g.steps.map((st, i) => {
        const marker = s._markerOf(st);
        const field = marker
          ? `<input class="ps-guide-text" type="text" data-ps-input data-i="${i}" value="${esc(s.stepInstruction(st))}" aria-label="Step ${i + 1} instruction">`
          : `<span class="ps-guide-text ps-guide-missing" title="The step marker was deleted">${esc(st.draft)}</span>` +
            `<button class="ps-chip" data-guide-act="readd" data-i="${i}">Re-add marker</button>`;
        const thumb = st.thumb && st.thumbKey === this._thumbKey(st, i)
          ? `<img class="ps-guide-img" src="${st.thumb}" alt="">` : `<span class="ps-guide-img ps-guide-pending"></span>`;
        return `<li class="ps-guide-row" data-i="${i}">` +
          `<button class="ps-guide-thumb" data-guide-act="open" data-i="${i}" title="Edit step ${i + 1} with all tools" aria-label="Edit step ${i + 1}">${thumb}</button>` +
          `<span class="ps-guide-num">${i + 1}.</span>` +
          `<span class="ps-guide-field">${field}</span>` +
          `<span class="ps-guide-tools">` +
          `<button class="ps-chip" data-guide-act="up" data-i="${i}" aria-label="Move step ${i + 1} up"${i === 0 ? ' aria-disabled="true"' : ""}>↑</button>` +
          `<button class="ps-chip" data-guide-act="down" data-i="${i}" aria-label="Move step ${i + 1} down"${i === n - 1 ? ' aria-disabled="true"' : ""}>↓</button>` +
          `<button class="ps-chip" data-guide-act="delete" data-i="${i}" aria-label="Delete step ${i + 1}">✕</button>` +
          `</span></li>`;
      }).join("");
      this.el.innerHTML = `<div class="ps-guide-card" role="dialog" aria-label="Guide">` +
        `<div class="ps-guide-head"><input class="ps-guide-title" type="text" data-ps-input data-guide="title" value="${esc(g.title)}" aria-label="Guide title">` +
        `<button class="ps-btn" data-guide-act="close" title="Close (Esc)" aria-label="Close guide panel">${PS.icons.icon("close")}</button></div>` +
        `<p class="ps-guide-hint">${n} step${n === 1 ? "" : "s"} · click a thumbnail to edit that step with all tools; the instruction is the step marker's label.</p>` +
        `<ol class="ps-guide-list">${rows}</ol>` +
        `<div class="ps-guide-actions">` +
        `<button class="ps-chip" data-guide-act="record">Record more</button>` +
        `<label class="ps-guide-opt"><input class="ps-guide-check" type="checkbox" data-ps-input data-guide-opt="includeRecipes"${g.options.includeRecipes ? " checked" : ""}> Include recipes</label>` +
        `<span class="ps-guide-spacer"></span>` +
        `<button class="ps-chip" data-guide-act="discard">Discard guide</button>` +
        `<button class="ps-chip" data-guide-act="copy-md"${n ? "" : ' aria-disabled="true"'}>Copy Markdown</button>` +
        `<button class="ps-chip" data-guide-act="animate" aria-expanded="${this._animOpen ? "true" : "false"}"${n ? "" : ' aria-disabled="true"'}>Export GIF…</button>` +
        `<button class="ps-chip ps-chip-primary" data-guide-act="export"${n ? "" : ' aria-disabled="true"'}>Export folder</button>` +
        `</div>${this._animOpen && n ? this._animRow() : ""}</div>`;
    }

    /** The GIF row: options, or progress and Cancel while a GIF is being made. */
    _animRow() {
      const s = this.stage;
      if (s.animating) {
        return `<div class="ps-guide-anim" role="group" aria-label="Animated GIF">` +
          `<progress class="ps-guide-progress" max="1" value="0" aria-label="GIF export progress"></progress>` +
          `<span class="ps-guide-anim-label" aria-live="polite">Preparing…</span>` +
          `<button class="ps-chip" data-guide-act="anim-cancel">Cancel</button></div>`;
      }
      const o = s.guideAnimationOptions();
      const select = (key, label, values, cur, fmt) => `<label class="ps-guide-opt">${label} ` +
        `<select class="ps-guide-select" data-ps-input data-anim-opt="${key}">` +
        values.map((v) => `<option value="${v}"${v === cur ? " selected" : ""}>${fmt(v)}</option>`).join("") + `</select></label>`;
      const check = (key, label) => `<label class="ps-guide-opt"><input class="ps-guide-check" type="checkbox" data-ps-input ` +
        `data-anim-opt="${key}"${o[key] ? " checked" : ""}> ${label}</label>`;
      return `<div class="ps-guide-anim" role="group" aria-label="Animated GIF">` +
        select("width", "Width", PS.animate.WIDTHS, o.width, (v) => `${v} px`) +
        select("seconds", "Seconds per step", [1.5, 2.5, 4], o.seconds, (v) => `${v} s`) +
        check("caption", "Caption") + check("pulse", "Pulse") +
        `<span class="ps-guide-spacer"></span>` +
        `<button class="ps-chip ps-chip-primary" data-guide-act="anim-save">Save GIF</button></div>`;
    }

    /** Make and save the GIF with the row's options, showing progress in the row. */
    async _saveGif() {
      const s = this.stage;
      const o = s.guideAnimationOptions();
      const run = s.exportGuideAnimation({ width: o.width, stepMs: o.seconds * 1000, caption: o.caption, pulse: o.pulse }, {
        onProgress: (v, label) => {
          const bar = this.el.querySelector(".ps-guide-progress");
          const text = this.el.querySelector(".ps-guide-anim-label");
          if (bar) bar.value = v;
          if (text) text.textContent = `${label} · ${Math.round(v * 100)}%`;
        },
      });
      this.render();
      const cancel = this.el.querySelector("[data-guide-act=anim-cancel]");
      if (cancel) cancel.focus();
      await run;
      if (this.stage.guide && !this.el.hidden) {
        this.render();
        const save = this.el.querySelector("[data-guide-act=anim-save]");
        if (save) save.focus();
      }
    }

    _thumbKey(step, i) {
      return `${i}:${PS.hashString(JSON.stringify(step.state))}`;
    }

    /** Render missing or stale thumbnails one by one; a newer run (or hiding) cancels this one. */
    async _renderThumbs() {
      const run = ++this._thumbRun;
      const s = this.stage;
      for (;;) {
        await idle();
        if (run !== this._thumbRun || !s.guide || this.el.hidden) return;
        const steps = s.guide.steps;
        const i = steps.findIndex((st, k) => st.thumbKey !== this._thumbKey(st, k));
        if (i < 0) return;
        const st = steps[i];
        const key = this._thumbKey(st, i);
        try {
          const f = st.state.frame || st.scene.viewport;
          const canvas = await s.renderStep(st, { scale: Math.min(1, THUMB_W / Math.max(1, f.w)), thumb: true });
          st.thumb = canvas.toDataURL("image/png");
        } catch (err) {
          console.warn("[Palikkashot] thumbnail failed", err);
          st.thumb = null;
        }
        st.thumbKey = key;
        if (run !== this._thumbRun) return;
        const slot = this.el.querySelector(`.ps-guide-row[data-i="${i}"] .ps-guide-thumb`);
        if (slot && st.thumb && s.guide.steps[i] === st) slot.innerHTML = `<img class="ps-guide-img" src="${st.thumb}" alt="">`;
      }
    }

    _onClick(e) {
      const b = e.target.closest("[data-guide-act]");
      if (!b || b.getAttribute("aria-disabled") === "true") return;
      const s = this.stage;
      const i = Number(b.dataset.i);
      switch (b.dataset.guideAct) {
        case "open": s.openStep(i); break;
        case "up": s.moveStep(i, -1); void this._renderThumbs(); break;
        case "down": s.moveStep(i, 1); void this._renderThumbs(); break;
        case "delete": s.deleteStep(i); break;
        case "readd": s.readdMarker(i); void this._renderThumbs(); break;
        case "close": s.closeGuidePanel(); break;
        case "record": s.startRecording(); break;
        case "copy-md": s.copyGuideMarkdown(); break;
        case "export": s.exportGuide(); break;
        case "animate": this._animOpen = !this._animOpen; this.render(); break;
        case "anim-save": void this._saveGif(); break;
        // e.detail > 1: the second click of a double-click on Save GIF lands on Cancel, which took its place.
        case "anim-cancel": if (e.detail < 2) s.cancelGuideAnimation(); break;
        case "discard": s.confirmDiscardGuide(); break;
        default: break;
      }
    }

    _onChange(e) {
      const t = e.target;
      const g = this.stage.guide;
      if (!g || !t || !t.dataset) return;
      if (t.dataset.guide === "title") { g.title = t.value.replace(/\s+/g, " ").trim() || g.title; return; }
      if (t.dataset.guideOpt) { g.options[t.dataset.guideOpt] = !!t.checked; return; }
      if (t.dataset.animOpt) {
        const a = g.options.animation = { ...this.stage.guideAnimationOptions() };
        a[t.dataset.animOpt] = t.type === "checkbox" ? !!t.checked : Number(t.value);
        return;
      }
      if (t.classList.contains("ps-guide-text")) {
        this.stage.setInstruction(Number(t.dataset.i), t.value);
        void this._renderThumbs();
      }
    }

    _onKey(e) {
      const t = e.target;
      // Keys in panel fields stay in the panel: they never reach the page.
      e.stopPropagation();
      if (e.key === "Escape" && this.stage.cancelGuideAnimation()) { e.preventDefault(); return; }
      if (!t || !t.dataset || t.dataset.psInput === undefined || t.type === "checkbox" || t.tagName === "SELECT") {
        if (e.key === "Escape") { e.preventDefault(); this.stage.closeGuidePanel(); }
        return;
      }
      if (e.key === "Enter") { e.preventDefault(); t.blur(); }
      else if (e.key === "Escape") { e.preventDefault(); t.value = t.defaultValue; t.blur(); }
    }
  }

  PS.GuidePanel = GuidePanel;
})((globalThis.Palikkashot = globalThis.Palikkashot || {}));
