/* Palikkashot engine — core: namespace, hashing, seeded PRNG, command stack, rect helpers.
 *
 * Engine modules are classic scripts with no extension-API dependencies. They attach to
 * `globalThis.Palikkashot`, so they can be injected into any page (the extension's content
 * script, Playwright tests, the headless recipe runner).
 */
"use strict";

(function (PS) {
  /** 32-bit FNV-1a hash of a string. Deterministic across browsers. */
  function hashString(str) {
    let h = 0x811c9dc5;
    const s = String(str);
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    return h >>> 0;
  }

  /** mulberry32 PRNG: returns a function producing floats in [0, 1). */
  function prng(seed) {
    let a = (typeof seed === "number" ? seed : hashString(seed)) >>> 0;
    return function next() {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function pick(rand, list) {
    return list[Math.floor(rand() * list.length) % list.length];
  }

  function clamp(v, min, max) {
    return Math.min(max, Math.max(min, v));
  }

  /** Normalize two corner points into {x, y, w, h}. */
  function normRect(x1, y1, x2, y2) {
    return { x: Math.min(x1, x2), y: Math.min(y1, y2), w: Math.abs(x2 - x1), h: Math.abs(y2 - y1) };
  }

  function rectsIntersect(a, b) {
    return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
  }

  function padRect(r, pad) {
    return { x: r.x - pad, y: r.y - pad, w: r.w + pad * 2, h: r.h + pad * 2 };
  }

  /**
   * Undo/redo stack of commands `{ label, do(), undo() }`.
   * `exec` runs `do` and records it; redo history is dropped on a new command.
   */
  class CommandStack {
    constructor(onChange) {
      this.done = [];
      this.undone = [];
      this.onChange = onChange || null;
    }
    exec(cmd) {
      cmd.do();
      this.done.push(cmd);
      this.undone = [];
      this._changed();
      return cmd;
    }
    /** Record a command whose effect has already been applied. */
    push(cmd) {
      this.done.push(cmd);
      this.undone = [];
      this._changed();
      return cmd;
    }
    undo() {
      const cmd = this.done.pop();
      if (!cmd) return false;
      cmd.undo();
      this.undone.push(cmd);
      this._changed();
      return true;
    }
    redo() {
      const cmd = this.undone.pop();
      if (!cmd) return false;
      cmd.do();
      this.done.push(cmd);
      this._changed();
      return true;
    }
    clear() {
      this.done = [];
      this.undone = [];
      this._changed();
    }
    get canUndo() { return this.done.length > 0; }
    get canRedo() { return this.undone.length > 0; }
    _changed() { if (this.onChange) this.onChange(this); }
  }

  let idCounter = 0;
  function uid(prefix = "ps") {
    idCounter += 1;
    return `${prefix}-${Date.now().toString(36)}-${idCounter}`;
  }

  /** File-name-safe slug ("Sign up – Step 1" → "sign-up-step-1"). */
  function slug(s) {
    return String(s).toLowerCase().normalize("NFD").replace(/[^\w\s-]/g, "").trim().replace(/[\s_]+/g, "-")
      .replace(/-+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "screenshot";
  }

  /** Local time as 20250101-120000 (file names). */
  function timestamp(d = new Date()) {
    const p = (n) => String(n).padStart(2, "0");
    return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
  }

  /** Brand palette (packages/design-tokens rainbow + brand colours). */
  const COLORS = [
    { hex: "#F2705E", label: "Salmon" },
    { hex: "#F9BA61", label: "Light Orange" },
    { hex: "#FAC80A", label: "Yellow" },
    { hex: "#73DCA1", label: "Medium Green" },
    { hex: "#9FC3E9", label: "Bright Light Blue" },
    { hex: "#9195CA", label: "Light Lilac" },
    { hex: "#AC78BA", label: "Medium Lavender" },
    { hex: "#C91A09", label: "Red" },
    { hex: "#FFFFFF", label: "White" },
    { hex: "#05131D", label: "Black" },
  ];

  Object.assign(PS, {
    version: "2.1.0",
    hashString,
    prng,
    pick,
    clamp,
    normRect,
    rectsIntersect,
    padRect,
    CommandStack,
    uid,
    slug,
    timestamp,
    COLORS,
  });
})((globalThis.Palikkashot = globalThis.Palikkashot || {}));
