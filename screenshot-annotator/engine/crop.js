/* Palikkashot engine — crop: "Crop to essentials", horizontal bands cut out of the rendered frame.
 *
 * The essentials are the Keep elements and every annotation (redactions included), each with some padding.
 * A gap between essentials taller than `gap` is cut out of the image and replaced by a short marker (a torn
 * edge or three dots); with `edges`, the space above the first and below the last essential goes too.
 *
 * It is pure geometry on scene coordinates: plan() picks the segments to keep, mapAnnotation() moves an
 * annotation with its segment. render.js cuts the bands after redactions are burned into the pixels, so a
 * cut only ever removes pixels; an annotation (or redaction) never crosses a cut because its box is
 * essential by construction.
 */
"use strict";

(function (PS) {
  const MARKER = 24;            // CSS px between two kept segments
  const MARKERS = ["torn", "dots"];
  const DEFAULTS = { gap: 48, pad: 16, marker: "torn", edges: true };

  const num = (v, min, max, d) => (typeof v === "number" && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : d);

  /** Validated crop options (null when off). */
  function normalize(c) {
    if (!c || typeof c !== "object") return null;
    return {
      gap: num(c.gap, MARKER + 8, 2000, DEFAULTS.gap),
      pad: num(c.pad, 0, 200, DEFAULTS.pad),
      marker: MARKERS.includes(c.marker) ? c.marker : DEFAULTS.marker,
      edges: c.edges !== false,
    };
  }

  /** The vertical extent an annotation needs (inset: source and bubble; spotlight: its hole). */
  function annotationSpan(a) {
    const A = PS.annotations;
    if (a.type === "inset") {
      const s = A.sourceRect(a), b = A.bubbleRect(a);
      return { y0: Math.min(s.y, b.y), y1: Math.max(s.y + s.h, b.y + b.h) };
    }
    const b = A.bbox(a);
    return { y0: b.y, y1: b.y + b.h };
  }

  function merge(spans, gap) {
    const sorted = spans.filter((s) => s.y1 > s.y0).sort((a, b) => a.y0 - b.y0);
    const out = [];
    for (const s of sorted) {
      const last = out[out.length - 1];
      if (last && s.y0 - last.y1 <= gap) { last.y1 = Math.max(last.y1, s.y1); last.n += s.n || 1; }
      else out.push({ y0: s.y0, y1: s.y1, n: s.n || 1 });
    }
    return out;
  }

  /**
   * Plan the cut. region: the frame {x,y,w,h}; keepRects: [{x,y,w,h}] of the Keep elements (as displayed);
   * annotations: the shot's annotations; opts: crop options. Returns
   *   { segments: [{ y0, y1, dy }], height, removed: [{ y0, y1 }], marker, cut, warnings }
   * `cut` is false when nothing changes (no essentials, or no gap big enough).
   */
  function plan(region, keepRects, annotations, opts) {
    const o = normalize(opts) || DEFAULTS;
    const top = region.y, bottom = region.y + region.h;
    const clip = (s) => ({ y0: Math.max(top, s.y0 - o.pad), y1: Math.min(bottom, s.y1 + o.pad), n: 1 });
    const keepSpans = (keepRects || []).filter((r) => r && r.h > 0).map((r) => clip({ y0: r.y, y1: r.y + r.h }));
    const annSpans = (annotations || []).map((a) => ({ a, s: clip(annotationSpan(a)) }));
    const identity = { segments: [{ y0: top, y1: bottom, dy: 0 }], height: region.h, removed: [], marker: o.marker, cut: false, warnings: [] };
    const all = keepSpans.concat(annSpans.map((x) => x.s)).filter((s) => s.y1 > s.y0);
    if (!all.length) return { ...identity, warnings: ["Crop to essentials needs Keep elements or annotations"] };
    const groups = merge(all, o.gap);
    const warnings = [];
    // An annotation that joins two Keep groups which would otherwise be cut apart: say so.
    const keepGroups = merge(keepSpans.map((s) => ({ ...s })), o.gap);
    if (keepGroups.length > 1) {
      for (const { a, s } of annSpans) {
        const touched = keepGroups.filter((g) => s.y0 < g.y1 + o.gap && g.y0 - o.gap < s.y1);
        if (touched.length > 1) warnings.push(`annotation ${a.id || a.type} spans the gap between Keep elements; nothing removed there`);
      }
    }
    const segs = groups.map((g) => ({ y0: g.y0, y1: g.y1 }));
    if (!o.edges) { segs[0].y0 = top; segs[segs.length - 1].y1 = bottom; }
    const removed = [];
    if (segs[0].y0 > top) removed.push({ y0: top, y1: segs[0].y0, edge: true });
    for (let i = 1; i < segs.length; i++) removed.push({ y0: segs[i - 1].y1, y1: segs[i].y0 });
    if (segs[segs.length - 1].y1 < bottom) removed.push({ y0: segs[segs.length - 1].y1, y1: bottom, edge: true });
    if (!removed.length) return { ...identity, warnings };
    let y = top;
    const segments = segs.map((s, i) => {
      const out = { y0: s.y0, y1: s.y1, dy: y - s.y0 };
      y += s.y1 - s.y0 + (i < segs.length - 1 ? MARKER : 0);
      return out;
    });
    return { segments, height: y - top, removed, marker: o.marker, cut: true, warnings };
  }

  /** The segment an annotation belongs to (the one holding the middle of its span). */
  function segmentOf(p, a) {
    const s = annotationSpan(a);
    const mid = (s.y0 + s.y1) / 2;
    let best = p.segments[0], bestD = Infinity;
    for (const seg of p.segments) {
      const d = mid < seg.y0 ? seg.y0 - mid : mid > seg.y1 ? mid - seg.y1 : 0;
      if (d < bestD) { best = seg; bestD = d; }
    }
    return best;
  }

  /** An annotation moved with its segment. */
  function mapAnnotation(p, a) {
    if (!p || !p.cut) return a;
    const seg = segmentOf(p, a);
    return seg.dy ? PS.annotations.translate(a, 0, seg.dy) : a;
  }

  /** Scene y → output y (for points inside a kept segment). */
  function mapY(p, y) {
    if (!p || !p.cut) return y;
    for (const s of p.segments) if (y >= s.y0 && y <= s.y1) return y + s.dy;
    return null;
  }

  /**
   * Rects of the Keep elements as laid out in `root` (a displayed clone). A detached root is mounted
   * offscreen for the measurement, like the stage mounts it, and removed again.
   */
  function measure(root, keepIds) {
    if (!keepIds || !keepIds.length) return [];
    let host = null;
    if (!root.isConnected) {
      host = document.createElement("palikkashot-offscreen");
      host.style.cssText = "all:initial;position:absolute;left:-200000px;top:0;";
      host.attachShadow({ mode: "open" }).appendChild(root);
      document.documentElement.appendChild(host);
    }
    try {
      const base = root.getBoundingClientRect();
      const out = [];
      for (const id of keepIds) {
        const el = root.querySelector(`[data-ps-id="${CSS.escape(id)}"]`);
        if (!el) continue;
        const r = el.getBoundingClientRect();
        out.push({ x: r.left - base.left, y: r.top - base.top, w: r.width, h: r.height });
      }
      return out;
    } finally {
      if (host) { host.shadowRoot.removeChild(root); host.remove(); }
    }
  }

  const COLORS = {
    light: { band: "#F9FAFB", line: "#9CA3AF", rule: "#E5E7EB", dot: "#9CA3AF" },
    dark: { band: "#0B1F2D", line: "rgba(255,255,255,0.35)", rule: "rgba(255,255,255,0.18)", dot: "rgba(255,255,255,0.5)" },
  };

  /** Draw a marker band on ctx at canvas y (px), full width, `h` px tall. */
  function drawMarker(ctx, y, w, h, scale, marker, scheme) {
    const c = COLORS[scheme === "dark" ? "dark" : "light"];
    ctx.save();
    ctx.fillStyle = c.band;
    ctx.fillRect(0, y, w, h);
    if (marker === "dots") {
      ctx.strokeStyle = c.rule;
      ctx.lineWidth = Math.max(1, scale);
      ctx.setLineDash([4 * scale, 4 * scale]);
      ctx.beginPath();
      ctx.moveTo(0, y + h / 2);
      ctx.lineTo(w, y + h / 2);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = c.band;
      ctx.fillRect(w / 2 - 22 * scale, y + 2, 44 * scale, h - 4);
      ctx.fillStyle = c.dot;
      for (const dx of [-12, 0, 12]) {
        ctx.beginPath();
        ctx.arc(w / 2 + dx * scale, y + h / 2, 2.5 * scale, 0, Math.PI * 2);
        ctx.fill();
      }
    } else {
      // Torn: two zig-zag edges, the page "torn off" above and resumed below.
      const amp = 3 * scale, period = 12 * scale;
      ctx.strokeStyle = c.line;
      ctx.lineWidth = Math.max(1, scale);
      for (const yy of [y + 4 * scale, y + h - 4 * scale]) {
        ctx.beginPath();
        for (let x = 0, i = 0; x <= w + period; x += period / 2, i++) {
          const py = yy + (i % 2 ? amp : -amp);
          if (i === 0) ctx.moveTo(x, py); else ctx.lineTo(x, py);
        }
        ctx.stroke();
      }
    }
    ctx.restore();
  }

  /**
   * Stitch a rendered region canvas into the cropped image. `canvas` covers `region` at `scale`.
   * Returns the new canvas (plan.height tall).
   */
  function stitch(canvas, region, p, scale, scheme) {
    const out = document.createElement("canvas");
    out.width = canvas.width;
    out.height = Math.max(1, Math.round(p.height * scale));
    const ctx = out.getContext("2d");
    p.segments.forEach((s, i) => {
      const sy = Math.round((s.y0 - region.y) * scale), sh = Math.round((s.y1 - s.y0) * scale);
      const dy = Math.round((s.y0 + s.dy - region.y) * scale);
      if (sh > 0) ctx.drawImage(canvas, 0, sy, canvas.width, sh, 0, dy, canvas.width, sh);
      if (i < p.segments.length - 1) {
        const my = dy + sh;
        const next = Math.round((p.segments[i + 1].y0 + p.segments[i + 1].dy - region.y) * scale);
        drawMarker(ctx, my, out.width, Math.max(1, next - my), scale, p.marker, scheme);
      }
    });
    return out;
  }

  PS.crop = { MARKER, MARKERS, DEFAULTS, normalize, plan, mapAnnotation, mapY, annotationSpan, measure, stitch, drawMarker, COLORS };
})((globalThis.Palikkashot = globalThis.Palikkashot || {}));
