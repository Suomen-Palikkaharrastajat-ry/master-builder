/* Palikkashot engine — render: Scene (+ annotations) → canvas / PNG / SVG.
 *
 * The clone is serialized into an SVG <foreignObject> and drawn onto a canvas at an explicit
 * scale, so output resolution never depends on the display's devicePixelRatio and a full page
 * renders in one pass (no scroll-and-stitch). Redactions are burned into the pixels before the
 * vector annotations are drawn on top.
 */
"use strict";

(function (PS) {
  const SVG_NS = "http://www.w3.org/2000/svg";

  function loadImage(src) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.decoding = "sync";
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error("Could not load rendered SVG image"));
      img.src = src;
    });
  }

  function svgDataUrl(markup) {
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(markup)}`;
  }

  /**
   * Serialize a scene root (already asset-inlined) into a standalone SVG string cropped to region.
   */
  function sceneSvg(rootEl, scene, region, scale, fontCss) {
    const xml = new XMLSerializer().serializeToString(rootEl);
    const w = region.w, h = region.h;
    return `<svg xmlns="${SVG_NS}" width="${Math.round(w * scale)}" height="${Math.round(h * scale)}" ` +
      `viewBox="${region.x} ${region.y} ${w} ${h}">` +
      (fontCss ? `<defs><style>${fontCss.replace(/</g, "\\3c ")}</style></defs>` : "") +
      `<foreignObject x="0" y="0" width="${scene.width}" height="${scene.height}">${xml}</foreignObject></svg>`;
  }

  function annotationsSvg(annotations, region, scale, bounds) {
    const inner = PS.annotations.toSvgMarkup(annotations, { mode: "export", bounds });
    return `<svg xmlns="${SVG_NS}" width="${Math.round(region.w * scale)}" height="${Math.round(region.h * scale)}" ` +
      `viewBox="${region.x} ${region.y} ${region.w} ${region.h}">${inner}</svg>`;
  }

  // ── Redaction burn-in ────────────────────────────────────────────────────

  /** Burn redactions into ctx. `toPx` maps a scene rect to canvas pixels. */
  function burnRedactions(ctx, redactions, toPx, scale) {
    for (const a of redactions) {
      const r = toPx(a);
      const x = Math.max(0, Math.floor(r.x)), y = Math.max(0, Math.floor(r.y));
      const w = Math.min(ctx.canvas.width - x, Math.ceil(r.w)), h = Math.min(ctx.canvas.height - y, Math.ceil(r.h));
      if (w <= 0 || h <= 0) continue;
      if (a.style === "pixelate" || a.style === "blur") {
        // Both styles first destroy detail by averaging into coarse blocks, so the original text
        // cannot be recovered; blur then smooths the blocks for a softer look.
        const block = Math.max(10 * scale, Math.round(Math.min(w, h) / (a.style === "blur" ? 3 : 4)));
        const sw = Math.max(1, Math.round(w / block)), sh = Math.max(1, Math.round(h / block));
        const small = document.createElement("canvas");
        small.width = sw; small.height = sh;
        const sctx = small.getContext("2d");
        sctx.imageSmoothingEnabled = true;
        sctx.imageSmoothingQuality = "high";
        sctx.drawImage(ctx.canvas, x, y, w, h, 0, 0, sw, sh);
        ctx.save();
        ctx.beginPath();
        ctx.rect(x, y, w, h);
        ctx.clip();
        if (a.style === "pixelate") {
          ctx.imageSmoothingEnabled = false;
          ctx.drawImage(small, 0, 0, sw, sh, x, y, w, h);
        } else {
          ctx.imageSmoothingEnabled = true;
          ctx.filter = `blur(${Math.round(block / 2)}px)`;
          // Overdraw beyond the edges so the blur does not fade to transparent at the border.
          ctx.drawImage(small, 0, 0, sw, sh, x - block, y - block, w + block * 2, h + block * 2);
          ctx.filter = "none";
        }
        ctx.restore();
      } else {
        ctx.fillStyle = "#05131D";
        ctx.fillRect(x, y, w, h);
      }
    }
  }

  /**
   * Render a region of a scene.
   * opts:
   *   region      {x, y, w, h} in scene coordinates (default: the snapshot viewport)
   *   scale       output pixels per CSS pixel (default 1)
   *   root        the element to serialize (default scene.el — pass the displayed/filtered root)
   *   annotations list of annotations (default [])
   *   vector      false → annotations rasterized into the PNG (default); true → left out (for SVG export)
   *   assets      Map url → dataUrl (from snapshot.inlineAssets)
   *   frame       { padding, radius, shadow, background } decorative frame around the shot
   *   legend      true → labelled callouts listed in a band below the shot (inside the frame)
   * Returns { canvas, region, scale }.
   */
  async function render(scene, opts = {}) {
    const region = normalizeRegion(opts.region || scene.viewport, scene);
    const scale = opts.scale || 1;
    const annotations = opts.annotations || [];
    const source = opts.root || scene.el;

    // Detached copy with assets inlined; strip stage-only attributes.
    const copy = source.cloneNode(true);
    if (opts.assets) PS.snapshot.rewriteAssets(copy, opts.assets);
    copy.removeAttribute("contenteditable");
    for (const el of copy.querySelectorAll("[contenteditable]")) el.removeAttribute("contenteditable");

    const pw = Math.round(region.w * scale), ph = Math.round(region.h * scale);
    const canvas = document.createElement("canvas");
    canvas.width = pw;
    canvas.height = ph;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = scene.background || "#ffffff";
    ctx.fillRect(0, 0, pw, ph);

    const img = await loadImage(svgDataUrl(sceneSvg(copy, scene, region, scale, opts.fontCss ?? scene.fontCss)));
    ctx.drawImage(img, 0, 0, pw, ph);

    const toPx = (r) => ({ x: (r.x - region.x) * scale, y: (r.y - region.y) * scale, w: r.w * scale, h: r.h * scale });
    burnRedactions(ctx, annotations.filter((a) => a.type === "redact"), toPx, scale);

    if (!opts.vector) {
      const visible = annotations.filter((a) => a.type !== "redact");
      if (visible.length) {
        const aimg = await loadImage(svgDataUrl(annotationsSvg(visible, region, scale, region)));
        ctx.drawImage(aimg, 0, 0, pw, ph);
      }
    }

    const withLegend = opts.legend ? appendLegend(canvas, annotations, region, scale) : canvas;
    const out = opts.frame ? applyFrame(withLegend, opts.frame, scale) : withLegend;
    return { canvas: out, region, scale };
  }

  function legendLayout(annotations, region) {
    return PS.legend.layout(PS.legend.items(annotations), region.w);
  }

  /** A taller canvas: the shot, then the legend band (labelled callouts) below it. */
  function appendLegend(canvas, annotations, region, scale) {
    const lay = legendLayout(annotations, region);
    if (!lay.height) return canvas;
    const out = document.createElement("canvas");
    out.width = canvas.width;
    out.height = canvas.height + Math.round(lay.height * scale);
    const ctx = out.getContext("2d");
    ctx.drawImage(canvas, 0, 0);
    PS.legend.drawCanvas(ctx, lay, 0, canvas.height, scale);
    return out;
  }

  function normalizeRegion(r, scene) {
    const x = PS.clamp(Math.round(r.x), 0, Math.max(0, scene.width - 1));
    const y = PS.clamp(Math.round(r.y), 0, Math.max(0, scene.height - 1));
    return { x, y, w: Math.max(1, Math.min(Math.round(r.w), scene.width - x)), h: Math.max(1, Math.min(Math.round(r.h), scene.height - y)) };
  }

  /** Decorative frame: padding, rounded corners and a soft shadow on a background. */
  function applyFrame(canvas, frame, scale) {
    const pad = Math.round((frame.padding ?? 24) * scale);
    const radius = (frame.radius ?? 8) * scale;
    const out = document.createElement("canvas");
    out.width = canvas.width + pad * 2;
    out.height = canvas.height + pad * 2;
    const ctx = out.getContext("2d");
    if (frame.background && frame.background !== "transparent") {
      ctx.fillStyle = frame.background;
      ctx.fillRect(0, 0, out.width, out.height);
    }
    ctx.save();
    if (frame.shadow !== false) {
      ctx.shadowColor = "rgba(5,19,29,0.25)";
      ctx.shadowBlur = 18 * scale;
      ctx.shadowOffsetY = 4 * scale;
    }
    ctx.beginPath();
    ctx.roundRect(pad, pad, canvas.width, canvas.height, radius);
    ctx.fillStyle = "#ffffff";
    ctx.fill();
    ctx.restore();
    ctx.save();
    ctx.beginPath();
    ctx.roundRect(pad, pad, canvas.width, canvas.height, radius);
    ctx.clip();
    ctx.drawImage(canvas, pad, pad);
    ctx.restore();
    if (frame.border !== false) {
      ctx.beginPath();
      ctx.roundRect(pad + 0.5, pad + 0.5, canvas.width - 1, canvas.height - 1, radius);
      ctx.strokeStyle = "rgba(5,19,29,0.12)";
      ctx.lineWidth = Math.max(1, scale);
      ctx.stroke();
    }
    return out;
  }

  function canvasToBlob(canvas, type = "image/png") {
    return new Promise((resolve, reject) => {
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("toBlob failed"))), type);
    });
  }

  /**
   * SVG export: the page (with redactions burned in) as an embedded PNG, annotations as real
   * vectors on top — crisp at any zoom, and no hidden text left in the file.
   */
  async function renderSvg(scene, opts = {}) {
    const scale = opts.scale || 1;
    const { canvas, region } = await render(scene, { ...opts, vector: true, frame: null, legend: false });
    const png = canvas.toDataURL("image/png");
    const visible = (opts.annotations || []).filter((a) => a.type !== "redact");
    const inner = PS.annotations.toSvgMarkup(visible, { mode: "export", bounds: region });
    const lay = opts.legend ? legendLayout(opts.annotations || [], region) : { height: 0 };
    const h = region.h + lay.height;
    void scale;
    return `<?xml version="1.0" encoding="UTF-8"?>\n` +
      `<svg xmlns="${SVG_NS}" xmlns:xlink="http://www.w3.org/1999/xlink" width="${region.w}" height="${h}" viewBox="${region.x} ${region.y} ${region.w} ${h}">` +
      `<image x="${region.x}" y="${region.y}" width="${region.w}" height="${region.h}" href="${png}"/>` +
      `${inner}${lay.height ? PS.legend.svgMarkup(lay, region.x, region.y + region.h) : ""}</svg>`;
  }

  PS.render = { render, renderSvg, canvasToBlob, burnRedactions, sceneSvg, applyFrame, normalizeRegion };
})((globalThis.Palikkashot = globalThis.Palikkashot || {}));
