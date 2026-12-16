/* Palikkashot runner — pixel comparison for the drift check (not part of the extension).
 *
 * Runs in headless Chromium so PNG/SVG decoding and the diff image encoding are native, and the
 * per-pixel loop is JIT-compiled: a 1280×20000 full page compares in well under a second.
 *
 *   PalikkashotDiff.compare(baselineUrl, actualUrl, { tolerance, wantDiff })
 *     → { diffPixels, totalPixels, bbox: {x,y,w,h}|null, aSize: [w,h], bSize: [w,h], diffDataUrl|null }
 *
 * The images are compared over the union of both sizes; pixels only one image covers always differ.
 * A pixel differs when any RGBA channel differs by more than `tolerance` (0–255).
 * The diff image is the baseline in dimmed grey, changed pixels in magenta, and area that only one
 * image covers in light cyan.
 */
"use strict";

(function () {
  const MAX_SIDE = 32767, MAX_AREA = 268435456;

  async function decode(url) {
    const blob = await (await fetch(url)).blob();
    if (blob.type === "image/svg+xml") {
      // createImageBitmap cannot decode SVG blobs; go through an <img>.
      const img = new Image();
      img.src = url;
      await img.decode();
      return img;
    }
    return createImageBitmap(blob);
  }

  function pixels(img, w, h) {
    const c = new OffscreenCanvas(w, h);
    const ctx = c.getContext("2d", { willReadFrequently: true });
    ctx.drawImage(img, 0, 0);
    return ctx.getImageData(0, 0, w, h).data;
  }

  async function compare(aUrl, bUrl, opts = {}) {
    const tol = opts.tolerance ?? 16;
    const [a, b] = await Promise.all([decode(aUrl), decode(bUrl)]);
    const aw = a.width, ah = a.height, bw = b.width, bh = b.height;
    const w = Math.max(aw, bw), h = Math.max(ah, bh);
    if (w > MAX_SIDE || h > MAX_SIDE || w * h > MAX_AREA) throw new Error(`image too large to compare (${w}x${h})`);
    // Draw both onto canvases of the union size; uncovered area stays transparent.
    const pa = pixels(a, w, h), pb = pixels(b, w, h);
    const out = opts.wantDiff ? new ImageData(w, h) : null;
    const od = out ? out.data : null;
    let diff = 0, x0 = w, y0 = h, x1 = -1, y1 = -1;
    for (let y = 0; y < h; y++) {
      const inA = y < ah, inB = y < bh;
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        const covered = inA && inB && x < aw && x < bw;
        let changed = !covered;
        if (covered) {
          changed = Math.abs(pa[i] - pb[i]) > tol || Math.abs(pa[i + 1] - pb[i + 1]) > tol ||
            Math.abs(pa[i + 2] - pb[i + 2]) > tol || Math.abs(pa[i + 3] - pb[i + 3]) > tol;
        }
        if (changed) {
          diff++;
          if (x < x0) x0 = x;
          if (x > x1) x1 = x;
          if (y < y0) y0 = y;
          if (y > y1) y1 = y;
        }
        if (od) {
          if (!covered) {
            od[i] = 170; od[i + 1] = 230; od[i + 2] = 240;
          } else if (changed) {
            od[i] = 255; od[i + 1] = 0; od[i + 2] = 255;
          } else {
            // Baseline luminance over white, blended 70% toward white.
            const al = pa[i + 3] / 255;
            const lum = (0.299 * pa[i] + 0.587 * pa[i + 1] + 0.114 * pa[i + 2]) * al + 255 * (1 - al);
            const v = Math.round(lum * 0.3 + 255 * 0.7);
            od[i] = v; od[i + 1] = v; od[i + 2] = v;
          }
          od[i + 3] = 255;
        }
      }
    }
    let diffDataUrl = null;
    if (out && diff) {
      const c = new OffscreenCanvas(w, h);
      c.getContext("2d").putImageData(out, 0, 0);
      const blob = await c.convertToBlob({ type: "image/png" });
      diffDataUrl = await new Promise((resolve, reject) => {
        const r = new FileReader();
        r.onload = () => resolve(r.result);
        r.onerror = () => reject(r.error);
        r.readAsDataURL(blob);
      });
    }
    return {
      diffPixels: diff, totalPixels: w * h,
      bbox: diff ? { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 } : null,
      aSize: [aw, ah], bSize: [bw, bh], diffDataUrl,
    };
  }

  globalThis.PalikkashotDiff = { compare };
})();
