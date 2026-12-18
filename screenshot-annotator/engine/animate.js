/* Palikkashot engine — animate: a recorded guide as one animated GIF.
 *
 * Every step becomes a fixed-size frame: the step's image contain-fitted (never upscaled) on a #F9FAFB letterbox,
 * with an optional caption band ("2/5  Click Save") below. A short expanding ring around the step's marker
 * ("pulse") opens each step, then the step holds. Cuts only, no crossfades.
 *
 * Encoding is a plain GIF89a writer: one global palette (exact when the frames hold at most 255 colours, otherwise
 * the brand colours and the most frequent colours plus a median cut, never dithered), frame differencing to the
 * changed rectangle, and LZW. The cores (quantize, lzwEncode, GifWriter) are synchronous and pure; encode() runs
 * them in chunks on the main thread, yielding about every 30 ms, and stops with an AbortError when its signal aborts.
 *
 * No extension APIs: it runs in the stage, the headless runner and tests alike.
 */
"use strict";

(function (PS) {
  const DEFAULTS = Object.freeze({
    width: 800, maxHeightRatio: 0.75, stepMs: 2500, pulse: true, pulseFrames: 3, pulseMs: 140, caption: true, loop: 0,
    background: "#F9FAFB", captionBg: "#FFFFFF", captionColor: "#05131D", pulseColor: "#FAC80A",
    maxPixels: 40e6, maxBytes: 15e6,
  });
  const WIDTHS = [640, 800, 1024];
  const MAX_WIDTH = 1280;
  const MIN_WIDTH = 64;
  const CAPTION_H = 36;     // caption band height at 800 px wide
  const CAPTION_PAD = 16;   // caption text inset (left and right) at 800 px wide
  const MIN_DELAY_CS = 2;   // browsers stretch shorter GIF delays to 10 cs
  const YIELD_MS = 30;
  const HEX = /^#[0-9A-Fa-f]{6}$/;

  class AnimateError extends Error {
    /** code: "too-large" (pixel or byte budget) | "empty" (no steps) */
    constructor(code, message) {
      super(message);
      this.name = "AnimateError";
      this.code = code;
    }
  }

  const abortError = () => new DOMException("The animation was cancelled.", "AbortError");

  /** Options with defaults, clamped to sane ranges. */
  function options(o = {}) {
    const out = { ...DEFAULTS };
    for (const k of Object.keys(DEFAULTS)) if (o[k] !== undefined && o[k] !== null) out[k] = o[k];
    const num = (v, d, lo, hi) => (Number.isFinite(Number(v)) ? Math.min(hi, Math.max(lo, Number(v))) : d);
    out.width = Math.round(num(out.width, DEFAULTS.width, MIN_WIDTH, MAX_WIDTH));
    out.maxHeightRatio = num(out.maxHeightRatio, DEFAULTS.maxHeightRatio, 0.1, 4);
    out.stepMs = num(out.stepMs, DEFAULTS.stepMs, 100, 60000);
    out.pulseFrames = Math.round(num(out.pulseFrames, DEFAULTS.pulseFrames, 1, 10));
    out.pulseMs = num(out.pulseMs, DEFAULTS.pulseMs, 20, 2000);
    out.loop = Math.round(num(out.loop, 0, 0, 65535));
    out.maxPixels = num(out.maxPixels, DEFAULTS.maxPixels, 1, Infinity);
    out.maxBytes = num(out.maxBytes, DEFAULTS.maxBytes, 1, Infinity);
    out.pulse = !!out.pulse;
    out.caption = !!out.caption;
    for (const k of ["background", "captionBg", "captionColor", "pulseColor"]) if (!HEX.test(out[k])) out[k] = DEFAULTS[k];
    return out;
  }

  // ── Layout and timing ────────────────────────────────────────────────────

  const unit = (o) => o.width / 800;
  const captionHeight = (o) => (o.caption ? Math.max(24, Math.round(CAPTION_H * unit(o))) : 0);
  const contentCap = (o) => Math.max(1, Math.round(o.width * o.maxHeightRatio));

  /** The scale that fits a w×h image in the frame's content box: never upscaled, at most maxHeightRatio×width tall. */
  function fitScale(w, h, opts) {
    const o = options(opts);
    return Math.min(1, o.width / Math.max(1, w), contentCap(o) / Math.max(1, h));
  }

  /**
   * One frame size for every step. sizes: [{ w, h }] of the step images. Returns { width, height, contentH,
   * captionH, boxes: [{ x, y, w, h, k }] } where each box is where its image goes (scaled by k, centred).
   */
  function layout(sizes, opts) {
    const o = options(opts);
    if (!sizes || !sizes.length) throw new AnimateError("empty", "There are no steps to animate.");
    const width = o.width;
    const tallest = Math.max(...sizes.map((s) => Math.round(s.h * Math.min(1, width / Math.max(1, s.w)))));
    const contentH = Math.max(1, Math.min(contentCap(o), tallest));
    const captionH = captionHeight(o);
    const boxes = sizes.map((s) => {
      const k = Math.min(1, width / Math.max(1, s.w), contentH / Math.max(1, s.h));
      const w = Math.max(1, Math.min(width, Math.round(s.w * k))), h = Math.max(1, Math.min(contentH, Math.round(s.h * k)));
      return { x: Math.floor((width - w) / 2), y: Math.floor((contentH - h) / 2), w, h, k };
    });
    return { width, height: contentH + captionH, contentH, captionH, boxes };
  }

  /** Delays in centiseconds from millisecond durations: rounding errors carry over, so the total stays exact. */
  function delays(msList) {
    let ideal = 0, done = 0;
    return msList.map((ms) => {
      ideal += ms;
      const d = Math.max(MIN_DELAY_CS, Math.round(ideal / 10) - done);
      done += d;
      return d;
    });
  }

  /**
   * The frames of the animation. steps: [{ spot: { x, y, r } | null }] with spots in frame pixels. Each step is
   * pulseFrames short frames with an expanding ring (when there is a spot and pulse is on), then one hold frame.
   * Returns [{ step, kind: "pulse" | "hold", delayMs, delayCs, ring? }].
   */
  function timeline(steps, opts) {
    const o = options(opts);
    const out = [];
    steps.forEach((st, i) => {
      const spot = st && st.spot;
      const pulse = o.pulse && spot && o.pulseFrames * o.pulseMs < o.stepMs;
      if (pulse) {
        for (let j = 0; j < o.pulseFrames; j++) {
          out.push({ step: i, kind: "pulse", delayMs: o.pulseMs,
            ring: { cx: spot.x, cy: spot.y, r: Math.max(4, spot.r) * (1.5 + 0.5 * j), alpha: 1 - 0.25 * j } });
        }
      }
      out.push({ step: i, kind: "hold", delayMs: pulse ? o.stepMs - o.pulseFrames * o.pulseMs : o.stepMs });
    });
    const cs = delays(out.map((f) => f.delayMs));
    out.forEach((f, i) => { f.delayCs = cs[i]; });
    return out;
  }

  // ── Frames ───────────────────────────────────────────────────────────────

  function canvas(w, h) {
    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    return c;
  }

  /** `text` shortened with "…" to fit maxWidth in the context's font. */
  function ellipsize(ctx, text, maxWidth) {
    if (ctx.measureText(text).width <= maxWidth) return text;
    const chars = Array.from(text);
    let lo = 0, hi = chars.length;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (ctx.measureText(chars.slice(0, mid).join("").trimEnd() + "…").width <= maxWidth) lo = mid; else hi = mid - 1;
    }
    return lo ? chars.slice(0, lo).join("").trimEnd() + "…" : "";
  }

  /** The caption line: "2/5  " and the instruction as plain text (Markdown emphasis dropped). */
  function captionText(caption, index, total) {
    const plain = PS.legend && PS.legend.plain ? PS.legend.plain(String(caption || "")) : String(caption || "");
    return `${index}/${total}  ${plain.replace(/\s+/g, " ").trim()}`.trim();
  }

  /**
   * One step's base frame: src drawn into its box on the letterbox, plus the caption band.
   * cap: { caption, index (1-based), total }. Returns a new canvas of layout.width × layout.height.
   */
  function compose(src, box, lay, cap, opts) {
    const o = options(opts);
    const out = canvas(lay.width, lay.height);
    const ctx = out.getContext("2d");
    ctx.fillStyle = o.background;
    ctx.fillRect(0, 0, lay.width, lay.contentH);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    if (src) ctx.drawImage(src, box.x, box.y, box.w, box.h);
    if (lay.captionH) {
      ctx.fillStyle = o.captionBg;
      ctx.fillRect(0, lay.contentH, lay.width, lay.captionH);
      const u = unit(o);
      const size = Math.max(11, Math.round(15 * u));
      const pad = Math.max(CAPTION_PAD, Math.round(CAPTION_PAD * u));
      ctx.font = `600 ${size}px Outfit, "DejaVu Sans", system-ui, sans-serif`;
      ctx.textBaseline = "middle";
      ctx.fillStyle = o.captionColor;
      const text = ellipsize(ctx, captionText(cap && cap.caption, (cap && cap.index) || 1, (cap && cap.total) || 1),
        lay.width - 2 * pad);
      // Clip so that no glyph overhang reaches the right padding.
      ctx.save();
      ctx.beginPath();
      ctx.rect(pad, lay.contentH, lay.width - 2 * pad, lay.captionH);
      ctx.clip();
      ctx.fillText(text, pad, lay.contentH + lay.captionH / 2);
      ctx.restore();
    }
    return out;
  }

  /** Draw a pulse ring onto ctx, clipped to the step's content box. */
  function drawRing(ctx, ring, box, opts) {
    const o = options(opts);
    ctx.save();
    ctx.beginPath();
    ctx.rect(box.x, box.y, box.w, box.h);
    ctx.clip();
    ctx.globalAlpha = Math.max(0, Math.min(1, ring.alpha));
    ctx.strokeStyle = o.pulseColor;
    ctx.lineWidth = Math.max(3, Math.round(4 * unit(o)));
    ctx.beginPath();
    ctx.arc(ring.cx, ring.cy, ring.r, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  // ── Palette ──────────────────────────────────────────────────────────────

  const hexKey = (hex) => parseInt(hex.slice(1), 16);

  /** Colours kept exact in a reduced palette: the brand palette, the callout salmon and white, plus `extra`. */
  function brandColors(extra = []) {
    const P = (PS.brand && PS.brand.PALETTE) || { neutrals: [] };
    const list = [...P.neutrals, P.accent, P.highlight, P.danger, P.success, "#F2705E", "#FFFFFF", ...extra];
    return [...new Set(list.filter((c) => typeof c === "string" && HEX.test(c)).map((c) => c.toUpperCase()))];
  }

  /**
   * One global palette for all frames. imageDatas: [{ data, width, height }]. At most maxColors (255; index 255 is
   * kept free) colours: when the frames hold no more than that, the palette is exactly their colours (plus the reserved
   * ones while there is room). Otherwise:
   * `reserved` colours (hex), the 64 most frequent colours, and a median cut of the rest over a 15-bit histogram.
   * Returns { palette: Uint8Array(768), count, exact, index(r, g, b) }.
   */
  function quantize(imageDatas, opts = {}) {
    const maxColors = Math.max(2, Math.min(255, opts.maxColors || 255));
    const total = imageDatas.reduce((n, d) => n + d.width * d.height, 0);

    // Exact? Count distinct colours over every pixel, giving up past maxColors.
    let distinct = new Map();
    let last = -1;
    scan: for (const im of imageDatas) {
      const d = im.data;
      for (let i = 0; i < d.length; i += 4) {
        const key = (d[i] << 16) | (d[i + 1] << 8) | d[i + 2];
        if (key === last) continue;
        last = key;
        if (!distinct.has(key)) {
          distinct.set(key, distinct.size);
          if (distinct.size > maxColors) { distinct = null; break scan; }
        }
      }
    }
    if (distinct) {
      // Reserved colours ride along while there is room: frames drawn later (pulse rings) stay exact too.
      const keys = [...distinct.keys()];
      for (const hex of opts.reserved || []) {
        if (keys.length >= maxColors) break;
        if (typeof hex === "string" && HEX.test(hex) && !distinct.has(hexKey(hex))) { distinct.set(hexKey(hex), 0); keys.push(hexKey(hex)); }
      }
      if (!keys.length) keys.push(0);
      return build(keys, true);
    }

    // Sampled frequencies and the 15-bit histogram.
    const stride = Math.max(1, Math.ceil(total / 1e6));
    const freq = new Map();
    let n = 0;
    for (const im of imageDatas) {
      const d = im.data;
      for (let p = n % stride ? stride - (n % stride) : 0; p < im.width * im.height; p += stride) {
        const i = p * 4;
        const key = (d[i] << 16) | (d[i + 1] << 8) | d[i + 2];
        const c = freq.get(key);
        if (c !== undefined) freq.set(key, c + 1); else if (freq.size < 200000) freq.set(key, 1);
      }
      n += im.width * im.height;
    }
    const chosen = [];
    const have = new Set();
    const add = (key) => { if (!have.has(key) && chosen.length < maxColors) { have.add(key); chosen.push(key); } };
    for (const hex of opts.reserved || []) if (typeof hex === "string" && HEX.test(hex)) add(hexKey(hex));
    [...freq.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0]).slice(0, 64).forEach(([key]) => add(key));

    const hist = new Float64Array(32768), sr = new Float64Array(32768), sg = new Float64Array(32768), sb = new Float64Array(32768);
    for (const [key, count] of freq) {
      if (have.has(key)) continue;
      const r = key >> 16, g = (key >> 8) & 255, b = key & 255;
      const bin = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
      hist[bin] += count; sr[bin] += r * count; sg[bin] += g * count; sb[bin] += b * count;
    }
    for (const c of medianCut(hist, sr, sg, sb, maxColors - chosen.length)) add(c);
    return build(chosen, false);

    function build(keys, exact) {
      const palette = new Uint8Array(768);
      const lookup = new Map();
      keys.forEach((key, i) => {
        palette[i * 3] = key >> 16; palette[i * 3 + 1] = (key >> 8) & 255; palette[i * 3 + 2] = key & 255;
        lookup.set(key, i);
      });
      const count = keys.length;
      const cache = new Int16Array(32768).fill(-1);
      const nearest = (r, g, b) => {
        let best = 0, bd = Infinity;
        for (let i = 0; i < count; i++) {
          const dr = palette[i * 3] - r, dg = palette[i * 3 + 1] - g, db = palette[i * 3 + 2] - b;
          const dist = 2 * dr * dr + 4 * dg * dg + 3 * db * db;
          if (dist < bd) { bd = dist; best = i; }
        }
        return best;
      };
      function index(r, g, b) {
        const hit = lookup.get((r << 16) | (g << 8) | b);
        if (hit !== undefined) return hit;
        const bin = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
        let v = cache[bin];
        if (v < 0) { v = nearest(((r >> 3) << 3) | 4, ((g >> 3) << 3) | 4, ((b >> 3) << 3) | 4); cache[bin] = v; }
        return v;
      }
      return { palette, count, exact, index };
    }
  }

  /** Median cut over a 15-bit histogram: up to `n` colours (weighted means of each box). */
  function medianCut(hist, sr, sg, sb, n) {
    if (n <= 0) return [];
    const bins = [];
    for (let i = 0; i < 32768; i++) if (hist[i] > 0) bins.push(i);
    if (!bins.length) return [];
    const ch = (bin, c) => (c === 0 ? bin >> 10 : c === 1 ? (bin >> 5) & 31 : bin & 31);
    const mkBox = (list) => {
      const lo = [31, 31, 31], hi = [0, 0, 0];
      let count = 0;
      for (const b of list) {
        for (let c = 0; c < 3; c++) { const v = ch(b, c); if (v < lo[c]) lo[c] = v; if (v > hi[c]) hi[c] = v; }
        count += hist[b];
      }
      return { list, lo, hi, count };
    };
    const boxes = [mkBox(bins)];
    while (boxes.length < n) {
      let pick = -1, best = -1;
      boxes.forEach((b, i) => {
        if (b.list.length < 2) return;
        const span = Math.max(b.hi[0] - b.lo[0], b.hi[1] - b.lo[1], b.hi[2] - b.lo[2]) + 1;
        const score = b.count * span;
        if (score > best) { best = score; pick = i; }
      });
      if (pick < 0) break;
      const b = boxes[pick];
      const spans = [0, 1, 2].map((c) => (b.hi[c] - b.lo[c]) * (c === 1 ? 1.2 : 1));
      const axis = spans.indexOf(Math.max(...spans));
      const sorted = b.list.slice().sort((x, y) => ch(x, axis) - ch(y, axis) || x - y);
      let acc = 0, cut = 1;
      for (let i = 0; i < sorted.length - 1; i++) {
        acc += hist[sorted[i]];
        cut = i + 1;
        if (acc >= b.count / 2) break;
      }
      boxes.splice(pick, 1, mkBox(sorted.slice(0, cut)), mkBox(sorted.slice(cut)));
    }
    return boxes.map((b) => {
      let w = 0, r = 0, g = 0, bl = 0;
      for (const i of b.list) { w += hist[i]; r += sr[i]; g += sg[i]; bl += sb[i]; }
      return (Math.round(r / w) << 16) | (Math.round(g / w) << 8) | Math.round(bl / w);
    });
  }

  /** Palette indices of an ImageData (alpha ignored: frames are opaque). */
  function indexPixels(im, q) {
    const d = im.data, out = new Uint8Array(im.width * im.height);
    let lastKey = -1, lastIdx = 0;
    for (let p = 0, i = 0; p < out.length; p++, i += 4) {
      const key = (d[i] << 16) | (d[i + 1] << 8) | d[i + 2];
      if (key !== lastKey) { lastKey = key; lastIdx = q.index(d[i], d[i + 1], d[i + 2]); }
      out[p] = lastIdx;
    }
    return out;
  }

  // ── LZW and the GIF writer ───────────────────────────────────────────────

  /** A growable byte buffer. */
  class Bytes {
    constructor(size = 65536) { this.buf = new Uint8Array(size); this.length = 0; }
    _grow(extra) {
      if (this.length + extra <= this.buf.length) return;
      let size = this.buf.length * 2;
      while (size < this.length + extra) size *= 2;
      const next = new Uint8Array(size);
      next.set(this.buf.subarray(0, this.length));
      this.buf = next;
    }
    byte(b) { this._grow(1); this.buf[this.length++] = b & 255; }
    word(w) { this._grow(2); this.buf[this.length++] = w & 255; this.buf[this.length++] = (w >> 8) & 255; }
    bytes(arr) { this._grow(arr.length); this.buf.set(arr, this.length); this.length += arr.length; }
    str(s) { for (let i = 0; i < s.length; i++) this.byte(s.charCodeAt(i)); }
    result() { return this.buf.slice(0, this.length); }
  }

  const HSIZE = 5003;

  /** GIF LZW: the packed code stream (clear first, a clear whenever the table fills at 4096, end code last). */
  function lzwEncode(indices, minCodeSize = 8) {
    const clear = 1 << minCodeSize, eoi = clear + 1;
    const out = new Bytes(Math.max(1024, indices.length >> 1));
    const keys = new Int32Array(HSIZE).fill(-1);
    const codes = new Int16Array(HSIZE);
    let size = minCodeSize + 1, next = eoi + 1;
    let acc = 0, bits = 0;
    const emit = (code) => {
      acc |= code << bits;
      bits += size;
      while (bits >= 8) { out.byte(acc & 255); acc >>>= 8; bits -= 8; }
      // The decoder grows its code size one code later than the table grows (its table lags one entry).
      if (next > (1 << size) - 1 && size < 12) size++;
    };
    const reset = () => { keys.fill(-1); size = minCodeSize + 1; next = eoi + 1; };
    emit(clear);
    if (!indices.length) { emit(eoi); if (bits) out.byte(acc & 255); return out.result(); }
    let prefix = indices[0];
    for (let p = 1; p < indices.length; p++) {
      const c = indices[p];
      const key = (prefix << 8) | c;
      let h = ((c << 4) ^ prefix) % HSIZE;
      const step = h === 0 ? 1 : HSIZE - h;
      let found = -1;
      while (keys[h] !== -1) {
        if (keys[h] === key) { found = codes[h]; break; }
        h -= step;
        if (h < 0) h += HSIZE;
      }
      if (found >= 0) { prefix = found; continue; }
      emit(prefix);
      if (next < 4096) {
        keys[h] = key;
        codes[h] = next++;
      } else {
        emit(clear);
        reset();
      }
      prefix = c;
    }
    emit(prefix);
    emit(eoi);
    if (bits) out.byte(acc & 255);
    return out.result();
  }

  /** GIF89a with one global 256-colour table. loop: 0 = forever, 1 = once (no NETSCAPE block), n = n times. */
  class GifWriter {
    constructor(width, height, palette, opts = {}) {
      this.width = width;
      this.height = height;
      this.out = new Bytes(Math.max(65536, width * height));
      this.frames = 0;
      const o = this.out;
      o.str("GIF89a");
      o.word(width);
      o.word(height);
      o.byte(0xf7);          // global colour table, 8-bit colour resolution, 256 entries
      o.byte(0);             // background colour index
      o.byte(0);             // pixel aspect ratio
      const table = new Uint8Array(768);
      table.set(palette.subarray(0, 768));
      o.bytes(table);
      const loop = Math.max(0, Math.round(opts.loop || 0));
      if (loop !== 1) {
        o.byte(0x21); o.byte(0xff); o.byte(11);
        o.str("NETSCAPE2.0");
        o.byte(3); o.byte(1);
        o.word(loop === 0 ? 0 : loop - 1);   // repetitions after the first play
        o.byte(0);
      }
    }

    get length() { return this.out.length; }

    /** indices: the frame's w×h palette indices; placed at x, y. */
    addFrame(indices, f) {
      const o = this.out;
      const disposal = f.disposal === undefined ? 1 : f.disposal;
      o.byte(0x21); o.byte(0xf9); o.byte(4);
      o.byte((disposal & 7) << 2);
      o.word(Math.max(0, Math.round(f.delayCs || 0)));
      o.byte(0);
      o.byte(0);
      o.byte(0x2c);
      o.word(f.x || 0); o.word(f.y || 0); o.word(f.w); o.word(f.h);
      o.byte(0);             // no local colour table, not interlaced
      o.byte(8);             // LZW minimum code size
      const data = lzwEncode(indices, 8);
      for (let i = 0; i < data.length; i += 255) {
        const n = Math.min(255, data.length - i);
        o.byte(n);
        o.bytes(data.subarray(i, i + n));
      }
      o.byte(0);
      this.frames++;
      return this;
    }

    bytes() {
      const o = this.out;
      const done = new Uint8Array(o.length + 1);
      done.set(o.buf.subarray(0, o.length));
      done[o.length] = 0x3b;
      return done;
    }
  }

  /** The rectangle where two index frames differ (null when equal). */
  function changedRect(a, b, w, h) {
    let x0 = w, y0 = h, x1 = -1, y1 = -1;
    for (let y = 0; y < h; y++) {
      const row = y * w;
      let l = 0;
      while (l < w && a[row + l] === b[row + l]) l++;
      if (l === w) continue;
      let r = w - 1;
      while (r > l && a[row + r] === b[row + r]) r--;
      if (l < x0) x0 = l;
      if (r > x1) x1 = r;
      if (y < y0) y0 = y;
      y1 = y;
    }
    return x1 < 0 ? null : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
  }

  function crop(indices, w, r) {
    if (r.x === 0 && r.y === 0 && r.w === w && r.h * w === indices.length) return indices;
    const out = new Uint8Array(r.w * r.h);
    for (let y = 0; y < r.h; y++) out.set(indices.subarray((r.y + y) * w + r.x, (r.y + y) * w + r.x + r.w), y * r.w);
    return out;
  }

  // ── Encoding ─────────────────────────────────────────────────────────────

  /** Yields to the event loop about every YIELD_MS and throws AbortError once the signal aborts. */
  function ticker(signal) {
    let t = Date.now();
    return async (force = false) => {
      if (signal && signal.aborted) throw abortError();
      if (force || Date.now() - t >= YIELD_MS) {
        await new Promise((r) => setTimeout(r, 0));
        t = Date.now();
        if (signal && signal.aborted) throw abortError();
      }
    };
  }

  function imageDataOf(f) {
    if (f.imageData) return f.imageData;
    const c = f.canvas;
    return c.getContext("2d").getImageData(0, 0, c.width, c.height);
  }

  /**
   * The shared encoder. sources: ImageDatas the palette is built from; count frames, each from
   * `await frame(i)` → { imageData, delayCs } (drawn on demand, so only the sources stay in memory).
   */
  async function writeGif(sources, count, frame, o, ctl) {
    const tick = ticker(ctl.signal);
    const progress = (v) => { if (ctl.onProgress) ctl.onProgress(Math.max(0, Math.min(1, v))); };
    const { width, height } = sources[0];
    const q = quantize(sources, { reserved: brandColors([o.background, o.captionBg, o.captionColor, o.pulseColor, ...(o.reserved || [])]) });
    await tick();
    progress(0.1);
    const gif = new GifWriter(width, height, q.palette, { loop: o.loop });
    const tooLarge = () => new AnimateError("too-large",
      `The GIF would be larger than ${Math.round(o.maxBytes / 1e6)} MB: use fewer steps or a smaller width.`);
    let prev = null, pending = null;
    const flush = () => {
      if (!pending) return;
      gif.addFrame(pending.data, { ...pending.rect, delayCs: pending.delayCs, disposal: 1 });
      pending = null;
      if (gif.length > o.maxBytes) throw tooLarge();
    };
    for (let i = 0; i < count; i++) {
      const f = await frame(i);
      const im = f.imageData;
      if (im.width !== width || im.height !== height) throw new Error("All frames must be the same size.");
      const idx = indexPixels(im, q);
      await tick();
      let rect = prev ? changedRect(prev, idx, width, height) : { x: 0, y: 0, w: width, h: height };
      // Nothing changed: the previous frame shows longer (a 1×1 repeat once its delay would overflow 16 bits).
      if (!rect && pending.delayCs + f.delayCs <= 65535) pending.delayCs += f.delayCs;
      else {
        rect = rect || { x: 0, y: 0, w: 1, h: 1 };
        flush();
        pending = { rect, data: crop(idx, width, rect), delayCs: f.delayCs };
      }
      prev = idx;
      await tick();
      progress(0.1 + 0.899 * ((i + 1) / count));
    }
    flush();
    const bytes = gif.bytes();
    if (bytes.length > o.maxBytes) throw tooLarge();
    progress(1);
    return { blob: new Blob([bytes], { type: "image/gif" }), bytes, width, height, frames: gif.frames };
  }

  /**
   * Encode frames into a GIF. frames: [{ canvas | imageData, delayMs | delayCs }], all the same size.
   * opts: { loop, maxBytes, reserved (extra exact colours) }. ctl: { signal, onProgress(fraction 0..1) }.
   * Returns { blob, bytes, width, height, frames } (frames written, after merging unchanged ones).
   */
  async function encode(frames, opts = {}, ctl = {}) {
    const o = { ...options(opts), reserved: opts.reserved || [] };
    if (!frames || !frames.length) throw new AnimateError("empty", "There are no frames to encode.");
    const tick = ticker(ctl.signal);
    await tick();
    if (ctl.onProgress) ctl.onProgress(0);
    const ims = [];
    for (const f of frames) { ims.push(imageDataOf(f)); await tick(); }
    const cs = frames.some((f) => f.delayCs === undefined) ? delays(frames.map((f) => Number(f.delayMs) || 0))
      : frames.map((f) => Math.max(MIN_DELAY_CS, Math.round(f.delayCs)));
    return writeGif(ims, ims.length, async (i) => ({ imageData: ims[i], delayCs: cs[i] }), o, ctl);
  }

  /** Throws AnimateError("too-large") if the pixel budget (summed base frames) is exceeded. sizes: frame count or [{w,h}]. */
  function checkBudget(steps, opts) {
    const o = options(opts);
    const n = typeof steps === "number" ? steps : steps.length;
    if (!n) throw new AnimateError("empty", "There are no steps to animate.");
    const pixels = n * o.width * (contentCap(o) + captionHeight(o));
    if (pixels > o.maxPixels) {
      throw new AnimateError("too-large", `${n} steps at ${o.width} px wide are too many pixels: use fewer steps or a smaller width.`);
    }
  }

  /**
   * A copy of `src` scaled to fit the frame (fitScale), so the full-size render can be freed early.
   * Returns { canvas, k } (k: the scale applied; the same canvas when k is 1).
   */
  function shrink(src, opts) {
    const k = fitScale(src.width, src.height, opts);
    if (k >= 1) return { canvas: src, k: 1 };
    const out = canvas(Math.max(1, Math.round(src.width * k)), Math.max(1, Math.round(src.height * k)));
    const ctx = out.getContext("2d");
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(src, 0, 0, out.width, out.height);
    return { canvas: out, k: out.width / src.width };
  }

  /**
   * The whole pipeline. steps: [{ canvas, caption, spot: { x, y, r } | null }] with spots in the canvas's pixels.
   * ctl: { signal, onProgress }. Returns encode()'s result.
   */
  async function animateSteps(steps, opts = {}, ctl = {}) {
    const o = { ...options(opts), reserved: opts.reserved || [] };
    checkBudget(steps.length, o);
    const tick = ticker(ctl.signal);
    const progress = ctl.onProgress || (() => {});
    const lay = layout(steps.map((s) => ({ w: s.canvas.width, h: s.canvas.height })), o);
    const plan = timeline(steps.map((s, i) => {
      const b = lay.boxes[i], sp = s.spot;
      return { spot: sp && Number.isFinite(sp.x) && Number.isFinite(sp.y)
        ? { x: b.x + sp.x * b.k, y: b.y + sp.y * b.k, r: (Number(sp.r) || 12) * b.k } : null };
    }), o);
    // Base frames only: pulse frames are drawn from them while encoding.
    const bases = [];
    for (let i = 0; i < steps.length; i++) {
      const c = compose(steps[i].canvas, lay.boxes[i], lay, { caption: steps[i].caption, index: i + 1, total: steps.length }, o);
      bases.push(c.getContext("2d").getImageData(0, 0, lay.width, lay.height));
      c.width = 0;
      c.height = 0;
      await tick();
      progress(0.2 * (i + 1) / steps.length);
    }
    const scratch = canvas(lay.width, lay.height);
    const sctx = scratch.getContext("2d");
    try {
      return await writeGif(bases, plan.length, async (n) => {
        const f = plan[n];
        if (f.kind === "hold") return { imageData: bases[f.step], delayCs: f.delayCs };
        sctx.putImageData(bases[f.step], 0, 0);
        drawRing(sctx, f.ring, lay.boxes[f.step], o);
        return { imageData: sctx.getImageData(0, 0, lay.width, lay.height), delayCs: f.delayCs };
      }, o, { signal: ctl.signal, onProgress: (v) => progress(0.2 + 0.8 * v) });
    } finally {
      scratch.width = 0;
      scratch.height = 0;
    }
  }

  function loadImage(src) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error("Could not load a step image."));
      img.src = src;
    });
  }

  function toBase64(bytes) {
    let bin = "";
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(bin);
  }

  /** For the headless runner: items [{ dataUrl, caption, spot }] → { base64, width, height, frames }. */
  async function fromImages(items, opts = {}) {
    checkBudget(items.length, opts);
    const steps = [];
    for (const it of items) {
      const img = await loadImage(it.dataUrl);
      const c = canvas(img.naturalWidth, img.naturalHeight);
      c.getContext("2d").drawImage(img, 0, 0);
      const s = shrink(c, opts);
      if (s.canvas !== c) { c.width = 0; c.height = 0; }
      const sp = it.spot;
      steps.push({ canvas: s.canvas, caption: it.caption, spot: sp ? { x: sp.x * s.k, y: sp.y * s.k, r: sp.r * s.k } : null });
    }
    const res = await animateSteps(steps, opts);
    return { base64: toBase64(res.bytes), width: res.width, height: res.height, frames: res.frames, bytes: res.bytes.length };
  }

  PS.animate = {
    DEFAULTS, WIDTHS, MAX_WIDTH, AnimateError, options, fitScale, layout, timeline, delays, compose, drawRing, captionText,
    brandColors, quantize, indexPixels, lzwEncode, GifWriter, changedRect, encode, checkBudget, shrink, animateSteps, fromImages,
  };
})((globalThis.Palikkashot = globalThis.Palikkashot || {}));
