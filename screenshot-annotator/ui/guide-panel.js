/* Palikkashot UI — guide panel: review the recorded steps, edit their instructions, export.
 *
 * Each row is one step: thumbnail (click to edit the step with all stage tools), its instruction
 * (the label of the step's marker callout, so it is undoable in that step), reorder and delete.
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
        `<button class="ps-chip ps-chip-primary" data-guide-act="export"${n ? "" : ' aria-disabled="true"'}>Export folder</button>` +
        `</div></div>`;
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
      if (t.classList.contains("ps-guide-text")) {
        this.stage.setInstruction(Number(t.dataset.i), t.value);
        void this._renderThumbs();
      }
    }

    _onKey(e) {
      const t = e.target;
      // Keys in panel fields stay in the panel: they never reach the page.
      e.stopPropagation();
      if (!t || !t.dataset || t.dataset.psInput === undefined || t.type === "checkbox") {
        if (e.key === "Escape") { e.preventDefault(); this.stage.closeGuidePanel(); }
        return;
      }
      if (e.key === "Enter") { e.preventDefault(); t.blur(); }
      else if (e.key === "Escape") { e.preventDefault(); t.value = t.defaultValue; t.blur(); }
    }
  }

  PS.GuidePanel = GuidePanel;
})((globalThis.Palikkashot = globalThis.Palikkashot || {}));
