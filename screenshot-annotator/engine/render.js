/* Palikkashot engine — render: Scene (+ annotations) → canvas / PNG / SVG.
 *
 * The clone is serialized into an SVG <foreignObject> and drawn onto a canvas at an explicit
 * scale, so output resolution never depends on the display's devicePixelRatio and a full page
 * renders in one pass (no scroll-and-stitch). Redactions are burned into the pixels before the
 * vector annotations are drawn on top.
 *
 * Zoom-in insets re-render their source rect from the same serialized clone at scale × zoom (vector,
 * so text stays crisp) and burn every redaction that touches the source into those pixels too, so a
 * magnifier can never show what a redaction hides. Layers: page → redactions → inset connectors →
 * inset pixels → all other annotations.
 *
 * An image scene (image.js: a pasted, dropped or picked image) has no markup: its decoded pixels are drawn
 * directly, so at scale = density the output is a pixel-exact copy, with everything else unchanged.
 *
 * Crop to essentials (crop.js) cuts horizontal bands out of the page pixels after the redactions are burned
 * in, then draws the annotations moved with their segments: a cut only ever removes pixels.
 */
"use strict";

(function (PS) {
  const SVG_NS = "http://www.w3.org/2000/svg";
  const MAX_INSETS = 8;
  const MAX_INSET_SCALE = 6;     // output px per CSS px inside a bubble
  const MAX_INSET_SIDE = 4096;   // device px per bubble side

  function loadImage(src) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.decoding = "sync";
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error("Could not load rendered SVG image"));
      img.src = src;
    });
  }

  /** An image scene (image.js) renders its decoded pixels instead of serialized markup. */
  function isImage(scene) {
    return !!(PS.image && PS.image.isImageScene(scene));
  }

  function svgDataUrl(markup) {
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(markup)}`;
  }

  /** Detached copy of a displayed root, assets inlined and stage-only attributes stripped, serialized. */
  function prepareXml(source, assets) {
    const copy = source.cloneNode(true);
    if (assets) PS.snapshot.rewriteAssets(copy, assets);
    copy.removeAttribute("contenteditable");
    for (const el of copy.querySelectorAll("[contenteditable]")) el.removeAttribute("contenteditable");
    return new XMLSerializer().serializeToString(copy);
  }

  /**
   * Serialize a scene root (already asset-inlined) into a standalone SVG string cropped to region.
   * `rootEl` may also be the already serialized XML string.
   */
  function sceneSvg(rootEl, scene, region, scale, fontCss) {
    const xml = typeof rootEl === "string" ? rootEl : new XMLSerializer().serializeToString(rootEl);
    const w = region.w, h = region.h;
    return `<svg xmlns="${SVG_NS}" width="${Math.round(w * scale)}" height="${Math.round(h * scale)}" ` +
      `viewBox="${region.x} ${region.y} ${w} ${h}">` +
      (fontCss ? `<defs><style>${fontCss.replace(/</g, "\\3c ")}</style></defs>` : "") +
      `<foreignObject x="0" y="0" width="${scene.width}" height="${scene.height}">${xml}</foreignObject></svg>`;
  }

  function annotationsSvg(annotations, region, scale, bounds, layer) {
    const inner = PS.annotations.toSvgMarkup(annotations, { mode: "export", bounds, layer });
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
   * Render one region of a serialized scene at `scale`, with `redactions` burned in. Used for the page
   * and for every inset (the stage preview too), so redactions apply wherever pixels come from.
   * opts: { xml, region, scale, redactions, fontCss, background } → canvas
   */
  async function renderRegion(scene, opts) {
    const region = opts.region, scale = opts.scale;
    const pw = Math.max(1, Math.round(region.w * scale)), ph = Math.max(1, Math.round(region.h * scale));
    const canvas = document.createElement("canvas");
    canvas.width = pw;
    canvas.height = ph;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = opts.background || scene.background || "#ffffff";
    ctx.fillRect(0, 0, pw, ph);
    if (isImage(scene)) {
      // An image scene (image.js): draw the decoded pixels directly. At scale = density this is a 1:1 copy.
      // Natural size / scene size rather than the density: an odd pixel size rounds the scene size, and the
      // source rect must stay inside the image (no blank edge).
      const im = scene.image;
      const kx = im.naturalWidth / scene.width, ky = im.naturalHeight / scene.height;
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(im.el, region.x * kx, region.y * ky, region.w * kx, region.h * ky, 0, 0, pw, ph);
    } else {
      const img = await loadImage(svgDataUrl(sceneSvg(opts.xml, scene, region, scale, opts.fontCss ?? scene.fontCss)));
      ctx.drawImage(img, 0, 0, pw, ph);
    }
    const sx = pw / region.w, sy = ph / region.h;
    const toPx = (r) => ({ x: (r.x - region.x) * sx, y: (r.y - region.y) * sy, w: r.w * sx, h: r.h * sy });
    const touching = (opts.redactions || []).filter((a) => PS.rectsIntersect(a, region));
    burnRedactions(ctx, touching, toPx, scale);
    return canvas;
  }

  /** Output px per CSS px for an inset's pixels: scale × zoom, capped (MAX_INSET_SCALE, MAX_INSET_SIDE). */
  function insetScale(a, scale) {
    return Math.max(0.01, Math.min(scale * a.zoom, MAX_INSET_SCALE, MAX_INSET_SIDE / Math.max(1, a.sw), MAX_INSET_SIDE / Math.max(1, a.sh)));
  }

  /** Render the pixels of each inset (at most MAX_INSETS): Map id → canvas. */
  async function renderInsets(scene, xml, annotations, scale, fontCss) {
    const insets = annotations.filter((a) => a.type === "inset").slice(0, MAX_INSETS);
    const redactions = annotations.filter((a) => a.type === "redact");
    const out = new Map();
    for (const a of insets) {
      const region = PS.annotations.sourceRect(a);
      out.set(a.id, await renderRegion(scene, { xml, region, scale: insetScale(a, scale), redactions, fontCss }));
    }
    return out;
  }

  /** Draw inset pixels onto ctx, clipped to each bubble's shape. `toPx` maps scene rects to canvas px. */
  function drawInsets(ctx, annotations, insetCanvases, toPx, scale) {
    for (const a of annotations) {
      const c = a.type === "inset" && insetCanvases.get(a.id);
      if (!c) continue;
      const b = toPx(PS.annotations.bubbleRect(a));
      ctx.save();
      ctx.beginPath();
      if (a.shape === "circle") ctx.arc(b.x + b.w / 2, b.y + b.h / 2, Math.min(b.w, b.h) / 2, 0, Math.PI * 2);
      else ctx.roundRect(b.x, b.y, b.w, b.h, PS.annotations.bubbleRadius(PS.annotations.bubbleRect(a)) * scale);
      ctx.clip();
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(c, b.x, b.y, b.w, b.h);
      ctx.restore();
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
   * Returns { canvas, region, scale, insets } (insets: Map id → canvas of each inset's pixels).
   */
  async function render(scene, opts = {}) {
    const region = normalizeRegion(opts.region || scene.viewport, scene);
    const scale = opts.scale || 1;
    const source = opts.root || scene.el;
    const fontCss = opts.fontCss ?? scene.fontCss;
    const cut = opts.crop && opts.crop.cut ? opts.crop : null;
    // Crop to essentials: annotations move with their segment; pixels are cut after redactions are burned in.
    const annotations = cut ? (opts.annotations || []).map((a) => PS.crop.mapAnnotation(cut, a)) : (opts.annotations || []);
    const outRegion = cut ? { x: region.x, y: region.y, w: region.w, h: cut.height } : region;

    // Serialized once: the page and every inset render from the same markup (an image scene has none).
    const xml = isImage(scene) ? null : prepareXml(source, opts.assets);
    const redactions = (opts.annotations || []).filter((a) => a.type === "redact");
    let canvas = await renderRegion(scene, { xml, region, scale, redactions, fontCss });
    if (cut) canvas = PS.crop.stitch(canvas, region, cut, scale, opts.scheme);
    const ctx = canvas.getContext("2d");
    const pw = canvas.width, ph = canvas.height;
    const toPx = (r) => ({ x: (r.x - outRegion.x) * scale, y: (r.y - outRegion.y) * scale, w: r.w * scale, h: r.h * scale });

    // Inset pixels come from each inset's original source (keyed by id), drawn at the moved bubble.
    const insets = await renderInsets(scene, xml, opts.annotations || [], scale, fontCss);
    if (!opts.vector) {
      // Insets beyond MAX_INSETS are left out entirely (renderSvg does the same).
      const visible = annotations.filter((a) => a.type !== "redact" && (a.type !== "inset" || insets.has(a.id)));
      if (insets.size) {
        const under = await loadImage(svgDataUrl(annotationsSvg(visible, outRegion, scale, outRegion, "under")));
        ctx.drawImage(under, 0, 0, pw, ph);
        drawInsets(ctx, visible, insets, toPx, scale);
      }
      if (visible.length) {
        const aimg = await loadImage(svgDataUrl(annotationsSvg(visible, outRegion, scale, outRegion, "over")));
        ctx.drawImage(aimg, 0, 0, pw, ph);
      }
    }

    const withLegend = opts.legend ? appendLegend(canvas, annotations, outRegion, scale, opts.scheme) : canvas;
    const out = opts.frame ? applyFrame(withLegend, opts.frame, scale) : withLegend;
    return { canvas: out, region: outRegion, scale, insets, annotations };
  }

  function legendLayout(annotations, region) {
    return PS.legend.layout(PS.legend.items(annotations), region.w);
  }

  /** A taller canvas: the shot, then the legend band (labelled callouts) below it. */
  function appendLegend(canvas, annotations, region, scale, scheme) {
    const lay = legendLayout(annotations, region);
    if (!lay.height) return canvas;
    const out = document.createElement("canvas");
    out.width = canvas.width;
    out.height = canvas.height + Math.round(lay.height * scale);
    const ctx = out.getContext("2d");
    ctx.drawImage(canvas, 0, 0);
    PS.legend.drawCanvas(ctx, lay, 0, canvas.height, scale, scheme);
    return out;
  }

  function normalizeRegion(r, scene) {
    const x = PS.clamp(Math.round(r.x), 0, Math.max(0, scene.width - 1));
    const y = PS.clamp(Math.round(r.y), 0, Math.max(0, scene.height - 1));
    return { x, y, w: Math.max(1, Math.min(Math.round(r.w), scene.width - x)), h: Math.max(1, Math.min(Math.round(r.h), scene.height - y)) };
  }

  // Border colours for a dark shot (the runner's dark variants): a dark background instead of light grey.
  const DARK_FRAME = { background: "#0B1F2D", card: "#05131D", shadow: "rgba(0,0,0,0.55)", border: "rgba(255,255,255,0.14)" };

  /** The frame style for a colour scheme: in "dark", a non-transparent background becomes the dark border. */
  function themedFrame(frame, scheme) {
    if (!frame || scheme !== "dark") return frame;
    const f = typeof frame === "string" ? (PS.style ? PS.style.resolveFrameStyle(frame) : null) : frame;
    if (!f) return f;
    const opaque = f.background && f.background !== "transparent";
    return { ...f, scheme: "dark", ...(opaque ? { background: DARK_FRAME.background } : {}) };
  }

  /** Decorative frame: padding, rounded corners and a soft shadow on a background (dark colours with scheme "dark"). */
  function applyFrame(canvas, frame, scale) {
    const dark = frame.scheme === "dark";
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
      ctx.shadowColor = dark ? DARK_FRAME.shadow : "rgba(5,19,29,0.25)";
      ctx.shadowBlur = 18 * scale;
      ctx.shadowOffsetY = 4 * scale;
    }
    ctx.beginPath();
    ctx.roundRect(pad, pad, canvas.width, canvas.height, radius);
    ctx.fillStyle = dark ? DARK_FRAME.card : "#ffffff";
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
      ctx.strokeStyle = dark ? DARK_FRAME.border : "rgba(5,19,29,0.12)";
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
    const { canvas, region, insets, annotations } = await render(scene, { ...opts, vector: true, frame: null, legend: false });
    const png = canvas.toDataURL("image/png");
    const visible = annotations.filter((a) => a.type !== "redact");
    // Insets: their pixels (redactions burned in) as embedded PNGs at scale × zoom resolution.
    const insetImages = {};
    for (const [id, c] of insets) insetImages[id] = c.toDataURL("image/png");
    const inner = PS.annotations.toSvgMarkup(visible.filter((a) => a.type !== "inset" || insetImages[a.id]),
      { mode: "export", bounds: region, insetImages });
    const lay = opts.legend ? legendLayout(annotations, region) : { height: 0 };
    const h = region.h + lay.height;
    return `<?xml version="1.0" encoding="UTF-8"?>\n` +
      `<svg xmlns="${SVG_NS}" xmlns:xlink="http://www.w3.org/1999/xlink" width="${region.w}" height="${h}" viewBox="${region.x} ${region.y} ${region.w} ${h}">` +
      `<image x="${region.x}" y="${region.y}" width="${region.w}" height="${region.h}" href="${png}"/>` +
      `${inner}${lay.height ? PS.legend.svgMarkup(lay, region.x, region.y + region.h, opts.scheme) : ""}</svg>`;
  }

  PS.render = {
    render, renderSvg, renderRegion, renderInsets, insetScale, prepareXml, canvasToBlob, burnRedactions, sceneSvg,
    applyFrame, themedFrame, normalizeRegion, MAX_INSETS, DARK_FRAME,
  };
})((globalThis.Palikkashot = globalThis.Palikkashot || {}));
