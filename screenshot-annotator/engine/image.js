/* Palikkashot engine — image: any image (pasted, dropped, picked, or from a URL) as a scene.
 *
 * The scene has the same shape as a page snapshot, so the stage, renderer and recipes work on it unchanged:
 * `el` is a root div holding one <img> at the image's CSS size, and there are no live elements behind it
 * (origMap is empty), so element tools have nothing to pick. `scene.image` keeps the decoded image: the
 * renderer draws it directly (render.js renderRegion), so output at scale = density is pixel-exact.
 *
 * Density: a 2× screenshot (Retina) is shown at half its pixel size. "auto" reads the PNG pHYs chunk
 * (≥ 5500 px/m → 2, ≥ 8000 → 3), else 1. W × H = natural size / density.
 *
 * Accepts PNG, JPEG, WebP, GIF, AVIF and BMP; an animation is frozen at its first frame. SVG is rejected (it is
 * a document, not pixels), and so is anything above MAX_SIDE per side or MAX_PIXELS in all, checked from the file header before decoding
 * where the format allows. Pure engine code: no extension APIs.
 */
"use strict";

(function (PS) {
  const MAX_SIDE = 16384;
  const MAX_PIXELS = 64e6;
  const ACCEPT = ["image/png", "image/jpeg", "image/webp", "image/gif", "image/avif", "image/bmp"];
  const NOT_IMAGE = "Not an image Palikkashot can open. Use PNG, JPEG, WebP, GIF, AVIF or BMP.";
  const NO_SVG = "SVG images are not supported: open the SVG in a browser tab and take a screenshot, or export it as PNG.";

  const u16be = (b, i) => (b[i] << 8) | b[i + 1];
  const u32be = (b, i) => ((b[i] << 24) >>> 0) + (b[i + 1] << 16) + (b[i + 2] << 8) + b[i + 3];
  const u16le = (b, i) => b[i] | (b[i + 1] << 8);
  const i32le = (b, i) => b[i] | (b[i + 1] << 8) | (b[i + 2] << 16) | (b[i + 3] << 24);
  const ascii = (b, i, n) => String.fromCharCode.apply(null, Array.from(b.subarray(i, i + n)));

  function isPng(b) {
    return b.length >= 8 && b[0] === 0x89 && ascii(b, 1, 3) === "PNG" && b[4] === 0x0d && b[5] === 0x0a;
  }

  /** Device pixels per CSS pixel from a PNG's pHYs chunk: 1, 2 or 3; null without the chunk (or not a PNG). */
  function pngDensity(bytes) {
    const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    if (!isPng(b)) return null;
    let i = 8;
    while (i + 8 <= b.length) {
      const len = u32be(b, i);
      const type = ascii(b, i + 4, 4);
      if (type === "pHYs" && len >= 9 && i + 17 <= b.length) {
        if (b[i + 16] !== 1) return 1; // unit unknown: only the aspect ratio
        const ppm = Math.max(u32be(b, i + 8), u32be(b, i + 12));
        return ppm >= 8000 ? 3 : ppm >= 5500 ? 2 : 1;
      }
      if (type === "IDAT" || type === "IEND") return null; // pHYs must come before the image data
      i += 12 + len;
    }
    return null;
  }

  /** The format from the first bytes (magic numbers), or null. */
  function sniff(b) {
    if (isPng(b)) return "image/png";
    if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
    if (b.length >= 6 && /^GIF8[79]a$/.test(ascii(b, 0, 6))) return "image/gif";
    if (b.length >= 12 && ascii(b, 0, 4) === "RIFF" && ascii(b, 8, 4) === "WEBP") return "image/webp";
    if (b.length >= 12 && ascii(b, 4, 4) === "ftyp" && /^avi[fs]$/.test(ascii(b, 8, 4))) return "image/avif";
    if (b.length >= 26 && ascii(b, 0, 2) === "BM") return "image/bmp";
    return null;
  }

  function looksLikeSvg(b) {
    const head = ascii(b, 0, Math.min(b.length, 1024)).replace(/^﻿|^\xEF\xBB\xBF/, "").trimStart();
    return head.startsWith("<") && /<svg[\s>]/i.test(head);
  }

  /** Width and height from the file header, without decoding; null when the format does not say (AVIF). */
  function headerSize(b, type) {
    try {
      if (type === "image/png" && b.length >= 24) return { w: u32be(b, 16), h: u32be(b, 20) };
      if (type === "image/gif" && b.length >= 10) return { w: u16le(b, 6), h: u16le(b, 8) };
      if (type === "image/bmp" && b.length >= 26) return { w: Math.abs(i32le(b, 18)), h: Math.abs(i32le(b, 22)) };
      if (type === "image/webp" && b.length >= 30) {
        const kind = ascii(b, 12, 4);
        if (kind === "VP8X") return { w: 1 + (b[24] | (b[25] << 8) | (b[26] << 16)), h: 1 + (b[27] | (b[28] << 8) | (b[29] << 16)) };
        if (kind === "VP8 ") return { w: u16le(b, 26) & 0x3fff, h: u16le(b, 28) & 0x3fff };
        if (kind === "VP8L") {
          return { w: 1 + (((b[22] & 0x3f) << 8) | b[21]), h: 1 + (((b[24] & 0x0f) << 10) | (b[23] << 2) | ((b[22] & 0xc0) >> 6)) };
        }
      }
      if (type === "image/jpeg") {
        let i = 2;
        while (i + 9 < b.length) {
          if (b[i] !== 0xff) { i++; continue; }
          const m = b[i + 1];
          if (m === 0xff) { i++; continue; }
          if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { i += 2; continue; }
          if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { w: u16be(b, i + 7), h: u16be(b, i + 5) };
          i += 2 + u16be(b, i + 2);
        }
      }
    } catch (_) { /* truncated header: the decoder decides */ }
    return null;
  }

  /** An animation (GIF, APNG, animated WebP, AVIF sequence): it is frozen at its first frame. */
  function isAnimated(b, type) {
    if (type === "image/gif") return true; // a one-frame GIF loses nothing
    if (type === "image/webp") return b.length > 20 && ascii(b, 12, 4) === "VP8X" && (b[20] & 0x02) !== 0;
    if (type === "image/avif") return ascii(b, 8, 4) === "avis";
    if (type === "image/png") {
      for (let i = 8; i + 8 <= b.length; i += 12 + u32be(b, i)) {
        const t = ascii(b, i + 4, 4);
        if (t === "acTL") return true;
        if (t === "IDAT" || t === "IEND") return false;
      }
    }
    return false;
  }

  /** The first frame of an animation as a PNG data URL, so the stage shows exactly what is exported. */
  async function firstFrame(blob, w, h) {
    const bmp = await createImageBitmap(blob);
    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    c.getContext("2d").drawImage(bmp, 0, 0, w, h);
    if (bmp.close) bmp.close();
    return c.toDataURL("image/png");
  }

  function checkSize(w, h) {
    if (w > MAX_SIDE || h > MAX_SIDE || w * h > MAX_PIXELS) {
      throw new Error(`This image is too large (${w}×${h} pixels). Palikkashot opens images up to ${MAX_SIDE} pixels ` +
        `per side and ${MAX_PIXELS / 1e6} megapixels.`);
    }
  }

  function blobToDataUrl(blob) {
    return new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(String(r.result));
      r.onerror = () => reject(r.error);
      r.readAsDataURL(blob);
    });
  }

  function dataUrlToBlob(dataUrl) {
    const m = /^data:([^;,]*)((?:;[^;,]*)*?)(;base64)?,(.*)$/s.exec(dataUrl);
    if (!m) throw new Error(NOT_IMAGE);
    const raw = m[3] ? atob(m[4]) : decodeURIComponent(m[4]);
    const bytes = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
    return new Blob([bytes], { type: m[1] || "" });
  }

  /** SHA-256 hex of the file (crypto.subtle), or a 64-bit FNV-1a hex where that is unavailable (insecure pages). */
  async function digest(bytes) {
    try {
      if (globalThis.crypto && crypto.subtle) {
        const d = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
        return Array.from(d, (x) => x.toString(16).padStart(2, "0")).join("");
      }
    } catch (_) { /* fall through */ }
    let a = 0x811c9dc5, c = PS.hashString(String(bytes.length));
    for (let i = 0; i < bytes.length; i++) {
      a = Math.imul(a ^ bytes[i], 0x01000193);
      c = Math.imul(c ^ bytes[bytes.length - 1 - i], 0x01000193);
    }
    return (a >>> 0).toString(16).padStart(8, "0") + (c >>> 0).toString(16).padStart(8, "0");
  }

  function decode(dataUrl) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.decoding = "sync";
      const fail = () => reject(new Error("Could not decode the image: the file may be damaged or in a format this browser cannot read."));
      img.onload = () => {
        const done = img.decode ? img.decode() : Promise.resolve();
        done.then(() => resolve(img), fail);
      };
      img.onerror = fail;
      img.src = dataUrl;
    });
  }

  function stem(name) {
    const base = String(name || "").split(/[\\/]/).pop().replace(/\.[A-Za-z0-9]{1,5}$/, "").trim();
    return base || "pasted-image";
  }

  function chooseDensity(want, bytes) {
    const n = Number(want);
    if (n === 1 || n === 2 || n === 3) return n;
    return pngDensity(bytes) || 1;
  }

  /**
   * A scene from an image file. opts: { name, density: "auto" | 1 | 2 | 3 }. Rejects (with a message for the
   * user) SVG, non-images, oversized and undecodable files.
   */
  async function fromBlob(blob, opts = {}) {
    if (!blob || typeof blob.arrayBuffer !== "function") throw new Error(NOT_IMAGE);
    const declared = String(blob.type || "").toLowerCase();
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const sniffed = sniff(bytes);
    if (declared.includes("svg") || (!sniffed && looksLikeSvg(bytes))) throw new Error(NO_SVG);
    const type = sniffed || (ACCEPT.includes(declared) ? declared : null);
    if (!type) throw new Error(NOT_IMAGE);
    const head = headerSize(bytes, type);
    if (head) checkSize(head.w, head.h);

    const file = new Blob([bytes], { type });
    let dataUrl = await blobToDataUrl(file);
    let el = await decode(dataUrl);
    const nw = el.naturalWidth, nh = el.naturalHeight;
    if (!nw || !nh) throw new Error("Could not decode the image: it has no pixels.");
    checkSize(nw, nh);
    if (isAnimated(bytes, type) && typeof createImageBitmap === "function") {
      // An <img> in the stage would keep playing while the export draws whichever frame is current.
      try {
        dataUrl = await firstFrame(file, nw, nh);
        el = await decode(dataUrl);
      } catch (_) { /* keep the original: still an image */ }
    }
    const density = chooseDensity(opts.density, bytes);
    const W = Math.max(1, Math.round(nw / density)), H = Math.max(1, Math.round(nh / density));

    const root = document.createElement("div");
    root.setAttribute("data-ps-id", "img-root");
    root.setAttribute("style", `position:relative;display:block;width:${W}px;height:${H}px;margin:0;padding:0;` +
      "overflow:hidden;background-color:#ffffff");
    const img = document.createElement("img");
    img.setAttribute("data-ps-id", "img");
    img.setAttribute("alt", "");
    img.setAttribute("width", String(W));
    img.setAttribute("height", String(H));
    img.setAttribute("style", `display:block;width:${W}px;height:${H}px;max-width:none;margin:0;padding:0;border:0`);
    img.setAttribute("src", dataUrl);
    root.appendChild(img);

    const scene = new PS.snapshot.Scene();
    Object.assign(scene, {
      el: root, width: W, height: H, viewport: { x: 0, y: 0, w: W, h: H }, background: "#ffffff",
      url: null, title: stem(opts.name), fontCss: "", _aligned: true, kind: "image",
      image: { el, dataUrl, naturalWidth: nw, naturalHeight: nh, density, sha256: await digest(bytes), type, name: opts.name ? String(opts.name) : null },
    });
    return scene;
  }

  /** A scene from an image URL: `fetcher(url)` → data URL (the extension's background fetch, or a page fetch). */
  async function fromUrl(url, fetcher, opts = {}) {
    const u = String(url);
    const dataUrl = u.startsWith("data:") ? u : await (fetcher || PS.snapshot.pageFetcher)(u);
    let name = opts.name;
    if (!name && !u.startsWith("data:")) {
      try { name = decodeURIComponent(new URL(u).pathname.split("/").pop() || "") || null; } catch (_) { name = null; }
    }
    return fromBlob(dataUrlToBlob(dataUrl), { ...opts, name });
  }

  function isImageScene(scene) {
    return !!(scene && scene.kind === "image" && scene.image && scene.image.el);
  }

  PS.image = { MAX_SIDE, MAX_PIXELS, ACCEPT, pngDensity, headerSize, fromBlob, fromUrl, isImageScene, dataUrlToBlob };
})((globalThis.Palikkashot = globalThis.Palikkashot || {}));
