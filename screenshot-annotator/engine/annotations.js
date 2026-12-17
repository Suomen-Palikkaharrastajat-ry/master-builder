/* Palikkashot engine — annotations: plain-data model, geometry and SVG markup.
 *
 * Annotation shapes (all coordinates are Scene/document CSS pixels):
 *   rect      { x, y, w, h, color, width }
 *   ellipse   { x, y, w, h, color, width }
 *   arrow     { x1, y1, x2, y2, color, width }
 *   text      { x, y, text, color, size, bg }          (bg: fill colour or null)
 *   callout   { cx, cy, r, color, number, label? }     (LEGO-brick badge; number may be "3a"; label → legend)
 *   highlight { x, y, w, h, color }                    (translucent marker)
 *   redact    { x, y, w, h, style }                    (solid | pixelate | blur; burned in at render)
 *   spotlight { x, y, w, h }                           (dims everything outside)
 * Every annotation also has `id` and `type`, and may have `anchor` (see anchor.js).
 */
"use strict";

(function (PS) {
  const BRICK_W_RATIO = 6.4161444 / 4.5640707; // width : height of icons/brick.svg
  const MIN_SIZE = 6;
  const FONT_STACK = "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Ubuntu, 'Noto Sans', 'DejaVu Sans', Arial, sans-serif";
  const TYPES = ["rect", "ellipse", "arrow", "text", "callout", "highlight", "redact", "spotlight"];
  const REDACT_STYLES = ["solid", "pixelate", "blur"];

  /** Black or white, whichever reads better on the given hex fill. */
  function contrastText(hex) {
    const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || ""));
    if (!m) return "#05131D";
    const n = parseInt(m[1], 16);
    const lin = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
    const L = 0.2126 * lin(((n >> 16) & 255) / 255) + 0.7152 * lin(((n >> 8) & 255) / 255) +
      0.0722 * lin((n & 255) / 255);
    return L > 0.179 ? "#05131D" : "#FFFFFF";
  }

  function esc(s) {
    return String(s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  let measureCtx = null;
  function measureText(text, size) {
    const lines = String(text || "").split("\n");
    if (!measureCtx) {
      try {
        measureCtx = (typeof OffscreenCanvas !== "undefined"
          ? new OffscreenCanvas(1, 1)
          : document.createElement("canvas")).getContext("2d");
      } catch (_) { measureCtx = null; }
    }
    let w = 0;
    for (const line of lines) {
      let lw;
      if (measureCtx) {
        measureCtx.font = `600 ${size}px ${FONT_STACK}`;
        lw = measureCtx.measureText(line).width;
      } else {
        lw = line.length * size * 0.6;
      }
      w = Math.max(w, lw);
    }
    const lineH = size * 1.25;
    return { w: Math.ceil(w), h: Math.ceil(lines.length * lineH), lineH, lines };
  }

  const TEXT_PAD = 0.35; // em padding inside a text label's background

  // ── Geometry ─────────────────────────────────────────────────────────────

  function bbox(a) {
    switch (a.type) {
      case "arrow":
        return PS.normRect(a.x1, a.y1, a.x2, a.y2);
      case "callout": {
        const w = a.r * BRICK_W_RATIO;
        return { x: a.cx - w / 2, y: a.cy - a.r / 2, w, h: a.r };
      }
      case "text": {
        const m = measureText(a.text || " ", a.size);
        const pad = a.bg ? a.size * TEXT_PAD : 0;
        return { x: a.x, y: a.y, w: m.w + pad * 2, h: m.h + pad * 2 };
      }
      default:
        return { x: a.x, y: a.y, w: a.w, h: a.h };
    }
  }

  function translate(a, dx, dy) {
    switch (a.type) {
      case "arrow":
        return { ...a, x1: a.x1 + dx, y1: a.y1 + dy, x2: a.x2 + dx, y2: a.y2 + dy };
      case "callout":
        return { ...a, cx: a.cx + dx, cy: a.cy + dy };
      default:
        return { ...a, x: a.x + dx, y: a.y + dy };
    }
  }

  function handles(a) {
    if (a.type === "arrow") {
      return [{ id: "start", x: a.x1, y: a.y1, cursor: "move" }, { id: "end", x: a.x2, y: a.y2, cursor: "move" }];
    }
    if (a.type === "callout") {
      return [{ id: "e", x: a.cx + (a.r * BRICK_W_RATIO) / 2, y: a.cy, cursor: "ew-resize" }];
    }
    if (a.type === "text") {
      const b = bbox(a);
      return [{ id: "se", x: b.x + b.w, y: b.y + b.h, cursor: "nwse-resize" }];
    }
    const b = bbox(a);
    return [
      { id: "nw", x: b.x, y: b.y, cursor: "nwse-resize" },
      { id: "ne", x: b.x + b.w, y: b.y, cursor: "nesw-resize" },
      { id: "sw", x: b.x, y: b.y + b.h, cursor: "nesw-resize" },
      { id: "se", x: b.x + b.w, y: b.y + b.h, cursor: "nwse-resize" },
    ];
  }

  function resize(a, handle, dx, dy) {
    if (a.type === "arrow") {
      if (handle === "start") return { ...a, x1: a.x1 + dx, y1: a.y1 + dy };
      if (handle === "end") return { ...a, x2: a.x2 + dx, y2: a.y2 + dy };
      return a;
    }
    if (a.type === "callout") {
      return { ...a, r: Math.max(12, a.r + dx / (BRICK_W_RATIO / 2)) };
    }
    if (a.type === "text") {
      // Scale font size with the drag distance.
      const b = bbox(a);
      const factor = Math.max(0.3, (b.w + dx) / Math.max(1, b.w));
      return { ...a, size: Math.max(8, Math.round(a.size * factor)) };
    }
    let { x, y, w, h } = a;
    if (handle.includes("n")) { y += dy; h -= dy; }
    if (handle.includes("s")) { h += dy; }
    if (handle.includes("w")) { x += dx; w -= dx; }
    if (handle.includes("e")) { w += dx; }
    if (w < MIN_SIZE) { if (handle.includes("w")) x += w - MIN_SIZE; w = MIN_SIZE; }
    if (h < MIN_SIZE) { if (handle.includes("n")) y += h - MIN_SIZE; h = MIN_SIZE; }
    return { ...a, x, y, w, h };
  }

  /** Build a shape from a drag gesture (start → current point). */
  function fromDrag(type, x1, y1, x2, y2, opts = {}) {
    const color = opts.color || "#F2705E";
    const width = opts.width || 3;
    let r = PS.normRect(x1, y1, x2, y2);
    if (opts.square && (type === "ellipse" || type === "rect")) {
      const s = Math.max(r.w, r.h);
      r = { x: x2 < x1 ? x1 - s : x1, y: y2 < y1 ? y1 - s : y1, w: s, h: s };
    }
    switch (type) {
      case "arrow":
        return { type, x1, y1, x2, y2, color, width };
      case "callout": {
        const dragR = Math.hypot(x2 - x1, y2 - y1);
        return { type, cx: x1, cy: y1, r: dragR > 8 ? dragR : (opts.calloutSize || 28), color, number: opts.number || 1 };
      }
      case "text":
        return { type, x: x1, y: y1, text: opts.text || "", color, size: opts.textSize || 18, bg: opts.textBg ?? null };
      case "highlight":
        return { type, ...r, color: opts.highlightColor || "#FAC80A" };
      case "redact":
        return { type, ...r, style: opts.redactStyle || "solid" };
      case "spotlight":
        return { type, ...r };
      default:
        return { type, ...r, color, width };
    }
  }

  /** Is this annotation big enough to keep after a drag? */
  function isTrivial(a) {
    if (a.type === "callout") return false;
    if (a.type === "text") return !String(a.text || "").trim();
    if (a.type === "arrow") return Math.hypot(a.x2 - a.x1, a.y2 - a.y1) < 6;
    return a.w < 4 || a.h < 4;
  }

  function hitTest(a, x, y, tolerance = 6) {
    if (a.type === "arrow") {
      const { x1, y1, x2, y2 } = a;
      const len2 = (x2 - x1) ** 2 + (y2 - y1) ** 2 || 1;
      const t = PS.clamp(((x - x1) * (x2 - x1) + (y - y1) * (y2 - y1)) / len2, 0, 1);
      return Math.hypot(x - (x1 + t * (x2 - x1)), y - (y1 + t * (y2 - y1))) <= tolerance + a.width;
    }
    const b = bbox(a);
    const inside = x >= b.x - tolerance && x <= b.x + b.w + tolerance &&
      y >= b.y - tolerance && y <= b.y + b.h + tolerance;
    if (!inside) return false;
    if (a.type === "rect" || a.type === "ellipse" || a.type === "spotlight") {
      // Outlined shapes are hit on (near) their border only, so clicks inside reach the page.
      const nearEdge = Math.abs(x - b.x) <= tolerance || Math.abs(x - (b.x + b.w)) <= tolerance ||
        Math.abs(y - b.y) <= tolerance || Math.abs(y - (b.y + b.h)) <= tolerance;
      if (a.type === "ellipse") {
        const rx = b.w / 2, ry = b.h / 2;
        const d = Math.hypot((x - b.x - rx) / Math.max(1, rx), (y - b.y - ry) / Math.max(1, ry));
        return Math.abs(d - 1) * Math.min(rx, ry) <= tolerance + a.width;
      }
      return nearEdge;
    }
    return true;
  }

  // ── SVG markup ───────────────────────────────────────────────────────────

  function calloutMarkup(a) {
    const size = a.r;
    if (size < 2) return "";
    const bw = size * BRICK_W_RATIO, bh = size;
    const x0 = a.cx - bw / 2, y0 = a.cy - bh / 2;
    const bodyX = x0 + bw * 0.005, bodyY = y0 + bh * 0.123, bodyW = bw * 0.99, bodyH = bh * 0.869;
    const studW = bw * 0.289, studH = bh * 0.116, topStudY = y0 + bh * 0.007;
    const sw = Math.max(0.8, size * 0.025);
    const fill = esc(a.color);
    let s = `<g data-ann-id="${esc(a.id || "")}">`;
    s += `<rect x="${bodyX}" y="${bodyY}" width="${bodyW}" height="${bodyH}" fill="${fill}" stroke="#05131D" stroke-width="${sw}"/>`;
    for (const sx of [x0 + bw * 0.108, x0 + bw * 0.603]) {
      s += `<rect x="${sx}" y="${topStudY}" width="${studW}" height="${studH}" fill="${fill}" stroke="#05131D" stroke-width="${sw}"/>`;
    }
    const digits = String(a.number).length;
    const fontSize = Math.max(8, bodyH * 0.65 * (digits > 2 ? 2 / digits : 1));
    s += `<text x="${a.cx}" y="${bodyY + bodyH / 2 + 1}" text-anchor="middle" dominant-baseline="middle" ` +
      `fill="${contrastText(a.color)}" font-size="${fontSize}" font-weight="700" ` +
      `font-family="${esc(FONT_STACK)}">${esc(a.number)}</text></g>`;
    return s;
  }

  function arrowMarkup(a) {
    const w = a.width + 1;
    const ang = Math.atan2(a.y2 - a.y1, a.x2 - a.x1);
    const head = Math.max(10, w * 3.2);
    const len = Math.hypot(a.x2 - a.x1, a.y2 - a.y1);
    // Shaft ends where the head begins so the tip stays sharp.
    const shaft = Math.max(0, len - head * 0.8);
    const sx = a.x1 + Math.cos(ang) * shaft, sy = a.y1 + Math.sin(ang) * shaft;
    const p = (d, r) => `${a.x2 + Math.cos(ang + d) * r},${a.y2 + Math.sin(ang + d) * r}`;
    const left = p(Math.PI - 0.45, head), right = p(Math.PI + 0.45, head);
    const c = esc(a.color);
    return `<g data-ann-id="${esc(a.id || "")}">` +
      `<line x1="${a.x1}" y1="${a.y1}" x2="${sx}" y2="${sy}" stroke="${c}" stroke-width="${w}" stroke-linecap="round"/>` +
      `<polygon points="${a.x2},${a.y2} ${left} ${right}" fill="${c}" stroke="${c}" stroke-width="1" stroke-linejoin="round"/></g>`;
  }

  function textMarkup(a) {
    const m = measureText(a.text || "", a.size);
    const pad = a.bg ? a.size * TEXT_PAD : 0;
    let s = `<g data-ann-id="${esc(a.id || "")}">`;
    if (a.bg) {
      s += `<rect x="${a.x}" y="${a.y}" width="${m.w + pad * 2}" height="${m.h + pad * 2}" rx="${a.size * 0.3}" fill="${esc(a.bg)}"/>`;
    }
    const fill = a.bg ? contrastText(a.bg) : esc(a.color);
    const halo = a.bg ? "" : ` stroke="${contrastText(a.color) === "#FFFFFF" ? "#FFFFFF" : "#05131D"}" stroke-opacity="0.55" stroke-width="${Math.max(2, a.size / 7)}" paint-order="stroke" stroke-linejoin="round"`;
    s += `<text x="${a.x + pad}" y="${a.y + pad}" font-size="${a.size}" font-weight="600" ` +
      `font-family="${esc(FONT_STACK)}" fill="${fill}"${halo} dominant-baseline="hanging">`;
    m.lines.forEach((line, i) => {
      s += `<tspan x="${a.x + pad}" dy="${i === 0 ? 0 : m.lineH}">${esc(line || " ")}</tspan>`;
    });
    return s + "</text></g>";
  }

  /**
   * SVG markup (inner content, no <svg> wrapper) for a list of annotations.
   * opts.mode: "stage" (interactive preview) or "export" (redactions omitted; render.js burns them).
   * opts.bounds: {x, y, w, h} of the whole drawing, needed for spotlight dimming.
   */
  function toSvgMarkup(list, opts = {}) {
    const mode = opts.mode || "export";
    const bounds = opts.bounds || { x: 0, y: 0, w: 100000, h: 100000 };
    let out = "";
    // Spotlights first (they sit beneath other annotations); merged into one dimming path.
    const spots = list.filter((a) => a.type === "spotlight");
    if (spots.length) {
      let d = `M${bounds.x},${bounds.y}h${bounds.w}v${bounds.h}h${-bounds.w}z`;
      for (const r of spots) d += `M${r.x},${r.y}v${r.h}h${r.w}v${-r.h}z`;
      out += `<path data-spotlight="1" d="${d}" fill="#05131D" fill-opacity="0.55" fill-rule="evenodd"/>`;
      for (const r of spots) {
        out += `<rect data-ann-id="${esc(r.id || "")}" x="${r.x}" y="${r.y}" width="${r.w}" height="${r.h}" rx="4" fill="none" stroke="#FFFFFF" stroke-opacity="0.9" stroke-width="2"/>`;
      }
    }
    for (const a of list) {
      const id = esc(a.id || "");
      switch (a.type) {
        case "rect":
          out += `<rect data-ann-id="${id}" x="${a.x}" y="${a.y}" width="${a.w}" height="${a.h}" rx="3" fill="none" stroke="${esc(a.color)}" stroke-width="${a.width}"/>`;
          break;
        case "ellipse":
          out += `<ellipse data-ann-id="${id}" cx="${a.x + a.w / 2}" cy="${a.y + a.h / 2}" rx="${a.w / 2}" ry="${a.h / 2}" fill="none" stroke="${esc(a.color)}" stroke-width="${a.width}"/>`;
          break;
        case "highlight":
          out += `<rect data-ann-id="${id}" x="${a.x}" y="${a.y}" width="${a.w}" height="${a.h}" rx="2" fill="${esc(a.color)}" fill-opacity="0.38" style="mix-blend-mode:multiply"/>`;
          break;
        case "arrow":
          out += arrowMarkup(a);
          break;
        case "text":
          out += textMarkup(a);
          break;
        case "callout":
          out += calloutMarkup(a);
          break;
        case "redact":
          if (mode === "stage") out += redactPreviewMarkup(a);
          break;
        default:
          break;
      }
    }
    return out;
  }

  /** Stage-only preview of a redaction; the real effect is burned into pixels by render.js. */
  function redactPreviewMarkup(a) {
    const id = esc(a.id || "");
    if (a.style === "solid") {
      return `<rect data-ann-id="${id}" x="${a.x}" y="${a.y}" width="${a.w}" height="${a.h}" fill="#05131D"/>`;
    }
    const filter = a.style === "pixelate" ? "blur(5px) contrast(1.6)" : "blur(7px)";
    return `<foreignObject data-ann-id="${id}" x="${a.x}" y="${a.y}" width="${a.w}" height="${a.h}">` +
      `<div xmlns="http://www.w3.org/1999/xhtml" style="width:100%;height:100%;backdrop-filter:${filter};` +
      (a.style === "pixelate"
        ? "background-image:linear-gradient(90deg,rgba(0,0,0,.12) 1px,transparent 1px),linear-gradient(rgba(0,0,0,.12) 1px,transparent 1px);background-size:10px 10px;"
        : "background:rgba(255,255,255,.08);") +
      `"></div></foreignObject>`;
  }

  // ── Serialization ────────────────────────────────────────────────────────

  const NUM_FIELDS = ["x", "y", "w", "h", "x1", "y1", "x2", "y2", "cx", "cy", "r", "size", "width"];
  const LABEL_MAX = 500;

  /** Callout numbers: finite numbers, numeric strings, or short tokens such as "3a". */
  function sanitizeNumber(v) {
    if (typeof v === "number") return Number.isFinite(v) ? v : 1;
    if (typeof v !== "string") return 1;
    if (/^\d{1,6}$/.test(v)) return Number(v);
    return /^[0-9A-Za-z]{1,4}$/.test(v) ? v : 1;
  }

  /** Validate and normalize an annotation coming from JSON. Returns null when invalid. */
  function sanitize(raw) {
    if (!raw || typeof raw !== "object" || !TYPES.includes(raw.type)) return null;
    const a = { id: typeof raw.id === "string" ? raw.id : PS.uid("ann"), type: raw.type };
    for (const k of NUM_FIELDS) {
      if (raw[k] !== undefined) {
        const n = Number(raw[k]);
        if (!Number.isFinite(n)) return null;
        a[k] = n;
      }
    }
    if (typeof raw.color === "string") a.color = raw.color;
    if (typeof raw.bg === "string" || raw.bg === null) a.bg = raw.bg;
    if (typeof raw.text === "string") a.text = raw.text;
    if (raw.type === "callout" && raw.number !== undefined) a.number = sanitizeNumber(raw.number);
    if (raw.type === "callout" && typeof raw.label === "string") a.label = raw.label.slice(0, LABEL_MAX);
    if (raw.type === "redact") a.style = REDACT_STYLES.includes(raw.style) ? raw.style : "solid";
    if (raw.anchor && typeof raw.anchor === "object") a.anchor = raw.anchor;
    const need = {
      arrow: ["x1", "y1", "x2", "y2"], callout: ["cx", "cy", "r"], text: ["x", "y", "size"],
    }[a.type] || ["x", "y", "w", "h"];
    if (need.some((k) => a[k] === undefined)) return null;
    if (a.type === "text" && a.text === undefined) a.text = "";
    if (["rect", "ellipse", "arrow"].includes(a.type) && a.width === undefined) a.width = 3;
    if (a.type === "callout" && a.number === undefined) a.number = 1;
    if (!a.color && a.type !== "redact" && a.type !== "spotlight") a.color = "#F2705E";
    return a;
  }

  PS.annotations = {
    TYPES,
    REDACT_STYLES,
    BRICK_W_RATIO,
    FONT_STACK,
    contrastText,
    measureText,
    bbox,
    translate,
    resize,
    handles,
    fromDrag,
    isTrivial,
    hitTest,
    toSvgMarkup,
    sanitize,
  };
})((globalThis.Palikkashot = globalThis.Palikkashot || {}));
