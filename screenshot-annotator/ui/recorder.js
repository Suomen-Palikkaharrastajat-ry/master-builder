/* Palikkashot UI — recorder: turns clicks on the live page into guide steps.
 *
 * Only passive capture listeners on window (pointerdown, click, change). The recorder never calls
 * preventDefault or stopPropagation, never handles keys, and never throws into the page.
 *
 * Timing: a click step's snapshot is taken synchronously in the pointerdown capture listener, before
 * the page reacts (focus, :active, checkbox toggling, mousedown-opened menus), and committed on the
 * matching click. Text fields and selects give one step on `change`; when that change fires because
 * the user pressed the next button, the snapshot just taken for that still pending press is reused (the
 * field is shown filled). A snapshot already committed as a step is never reused: it shows the page as
 * it was before that click. Only `PS.snapshot.snapshot()` runs during the gesture: no photo, no layout fix-ups
 * (deferred to the stage), and the defaults probe is removed right away so the live DOM stays clean.
 */
"use strict";

(function (PS) {
  const HOLD_MS = 2000;     // a pointerdown without a click within this is dropped (drag, cancelled press)
  const DOUBLE_MS = 400;    // a second press on the same element within this is a double-click: no new step
  const REUSE_MS = 150;     // change right after a pending press's snapshot reuses that scene

  class Recorder {
    /**
     * opts: { host, onStep(raw), onLimit(), maxSteps, maxElements, frameMode: 'auto'|'viewport',
     *         anonymizeTyped, color, startCount, startElements }
     */
    constructor(opts = {}) {
      this.opts = { maxSteps: 40, maxElements: 250000, frameMode: "auto", anonymizeTyped: true, color: "#F2705E", ...opts };
      this.count = opts.startCount || 0;
      this.elements = opts.startElements || 0;
      this.limited = false;
      this.active = false;
      this.pending = null;   // { el, snap, preChecked, expanded }
      this.last = null;      // { el, t } of the last committed step
      this.typed = [];       // WeakRefs of fields typed into during this recording
      this._listeners = [];
      this._failed = false;
    }

    start() {
      if (this.active) return;
      this.active = true;
      this._on("pointerdown", this._onPointerDown);
      this._on("click", this._onClick);
      this._on("change", this._onChange);
    }

    stop() {
      this.active = false;
      for (const off of this._listeners) off();
      this._listeners = [];
      this.pending = null;
      try { PS.snapshot.cleanupDefaults(); } catch (_) { /* ignore */ }
    }

    _on(type, method) {
      const handler = (e) => {
        if (!this.active) return;
        try { method.call(this, e); } catch (err) { this._fail(err); }
      };
      const opts = { capture: true, passive: true };
      window.addEventListener(type, handler, opts);
      this._listeners.push(() => window.removeEventListener(type, handler, opts));
    }

    _fail(err) {
      if (this._failed) return;
      this._failed = true;
      console.warn("[Palikkashot] recorder skipped a step:", err);
    }

    _ours(e) {
      const host = this.opts.host;
      return !!host && typeof e.composedPath === "function" && e.composedPath().includes(host);
    }

    _origin(e) {
      const p = typeof e.composedPath === "function" ? e.composedPath() : [];
      return p[0] && p[0].nodeType === 1 ? p[0] : e.target;
    }

    _hasCapacity() {
      if (this.count < this.opts.maxSteps && this.elements < this.opts.maxElements) return true;
      if (!this.limited) {
        this.limited = true;
        if (this.opts.onLimit) this.opts.onLimit();
      }
      return false;
    }

    _isDouble(el) {
      return !!this.last && this.last.el === el && performance.now() - this.last.t < DOUBLE_MS;
    }

    /** Everything a step needs from the live page, read synchronously before the page reacts. */
    _measure(el, scene, ms) {
      let fixed = false;
      for (let e = el; e && e.nodeType === 1; e = e.parentElement) {
        if (getComputedStyle(e).position === "fixed") { fixed = true; break; }
      }
      return {
        scene, ms, at: performance.now(), url: location.href, title: document.title,
        rect: PS.anchor.docRect(el), target: PS.anchor.describe(el), fixed,
        candidates: PS.guide.frameCandidates(el),
      };
    }

    _snap(el) {
      const t0 = performance.now();
      const scene = PS.snapshot.snapshot();
      PS.snapshot.cleanupDefaults();
      const ms = Math.round(performance.now() - t0);
      this.elements += scene.origMap.size;
      return this._measure(el, scene, ms);
    }

    _checkedNow(el) {
      return el.tagName === "INPUT" ? !!el.checked : el.getAttribute("aria-checked") === "true";
    }

    _onPointerDown(e) {
      if (this._ours(e) || e.button !== 0 || e.isPrimary === false) return;
      const el = PS.guide.meaningfulTarget(this._origin(e));
      if (!el || PS.guide.isField(el) || this._isDouble(el)) { this.pending = null; return; }
      if (!this._hasCapacity()) { this.pending = null; return; }
      const role = PS.guide.actionFor(el, "click").role;
      const pending = {
        el, snap: this._snap(el),
        preChecked: role === "checkbox" || role === "switch" ? this._checkedNow(el) : undefined,
        expanded: el.tagName === "SUMMARY" ? !!(el.parentElement && el.parentElement.open) : undefined,
      };
      this.pending = pending;
      setTimeout(() => { if (this.pending === pending) this.pending = null; }, HOLD_MS);
    }

    _onClick(e) {
      if (this._ours(e) || e.button !== 0) return;
      const el = PS.guide.meaningfulTarget(this._origin(e));
      if (!el || PS.guide.isField(el) || this._isDouble(el)) return;
      const p = this.pending;
      if (p && (p.el === el || p.el.contains(el) || el.contains(p.el))) {
        this.pending = null;
        // The click toggles a checkbox after this listener (label clicks) or already did: use the press state.
        this._commit("click", p.el, p.snap, { checked: p.preChecked === undefined ? undefined : !p.preChecked, expanded: p.expanded });
        return;
      }
      if (e.detail !== 0 || !this._hasCapacity()) return;
      // Keyboard activation (Enter/Space): no press came first. A checkbox has already toggled here.
      const expanded = el.tagName === "SUMMARY" ? !!(el.parentElement && el.parentElement.open) : undefined;
      this._commit("click", el, this._snap(el), { expanded });
    }

    _onChange(e) {
      if (this._ours(e)) return;
      const el = this._origin(e);
      if (!PS.guide.isField(el) || !this._hasCapacity()) return;
      const p = this.pending;
      const recent = p && performance.now() - p.snap.at < REUSE_MS ? p.snap : null;
      const snap = recent ? this._measure(el, recent.scene, recent.ms) : this._snap(el);
      if (PS.guide.isTextField(el) && !PS.guide.isSensitive(el) && !this.typed.some((r) => r.deref() === el)) {
        this.typed.push(new WeakRef(el));
      }
      this._commit("change", el, snap, {});
    }

    _commit(kind, el, snap, extra) {
      const action = PS.guide.actionFor(el, kind, extra);
      this.count += 1;
      this.last = { el, t: performance.now() };
      const ops = [];
      if (this.opts.anonymizeTyped) {
        for (const ref of this.typed) {
          const field = ref.deref();
          const id = field && snap.scene.liveMap.get(field);
          if (id) ops.push({ op: "anonymize", id });
        }
      }
      const doc = { w: snap.scene.width, h: snap.scene.height };
      const frame = PS.guide.autoFrame(snap.rect, snap.candidates, snap.scene.viewport, doc,
        { mode: this.opts.frameMode, fixed: snap.fixed });
      const marker = PS.guide.markerFor(snap.rect, frame, this.count, { color: this.opts.color });
      if (this.opts.onStep) {
        this.opts.onStep({
          scene: snap.scene, snapshotMs: snap.ms, url: snap.url, title: snap.title, at: Date.now(),
          action, target: snap.target, rect: snap.rect, frame, marker, ops,
        });
      }
    }
  }

  PS.Recorder = Recorder;
})((globalThis.Palikkashot = globalThis.Palikkashot || {}));
