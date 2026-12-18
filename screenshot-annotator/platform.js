/* Palikkashot — platform adapter: the only file (besides background.js) that touches extension APIs.
 *
 * Works in Chrome (chrome.*, promise-based MV3) and Firefox (browser.*). When loaded into a plain
 * page (tests, demos) every call falls back to web-platform equivalents, so the stage UI is fully
 * test-drivable in headless Chromium without the extension.
 */
"use strict";

(function (PS) {
  const ext = (typeof globalThis.browser !== "undefined" && globalThis.browser.runtime && globalThis.browser.runtime.id)
    ? globalThis.browser
    : (typeof globalThis.chrome !== "undefined" && globalThis.chrome.runtime && globalThis.chrome.runtime.id ? globalThis.chrome : null);

  async function send(msg) {
    if (!ext) throw new Error("No extension runtime");
    const res = await ext.runtime.sendMessage(msg);
    if (res && res.error) throw new Error(res.error);
    return res;
  }

  /** captureVisibleTab of the current tab as a PNG data URL, or null outside the extension. */
  async function captureVisible() {
    if (!ext) return null;
    try {
      const res = await send({ type: "PS_CAPTURE_VISIBLE" });
      return res && res.dataUrl ? res.dataUrl : null;
    } catch (_) {
      return null;
    }
  }

  /** Asset fetcher: the background worker can read cross-origin images (host permissions). */
  async function fetchAsset(url) {
    if (ext) {
      const res = await send({ type: "PS_FETCH_ASSET", url });
      if (res && res.dataUrl) return res.dataUrl;
      throw new Error("asset fetch failed");
    }
    return PS.snapshot.pageFetcher(url);
  }

  /** Save a file. In the extension this goes through downloads (optional Save As dialog). */
  async function download(dataUrl, filename, saveAs = true) {
    if (ext) {
      try {
        await send({ type: "PS_SAVE_FILE", dataUrl, filename, saveAs });
        return true;
      } catch (err) {
        if (/cancel/i.test(String(err && err.message))) return false;
        // fall through to the anchor fallback
      }
    }
    const a = document.createElement("a");
    a.href = dataUrl.startsWith("data:") ? URL.createObjectURL(await (await fetch(dataUrl)).blob()) : dataUrl;
    a.download = filename.split("/").pop();
    a.style.display = "none";
    (document.body || document.documentElement).appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => { try { URL.revokeObjectURL(a.href); } catch (_) { /* ignore */ } }, 30000);
    return true;
  }

  const storage = {
    async get(key) {
      try {
        if (ext && ext.storage && ext.storage.local) {
          const r = await ext.storage.local.get(key);
          return r ? r[key] : undefined;
        }
        const v = localStorage.getItem(`palikkashot:${key}`);
        return v === null ? undefined : JSON.parse(v);
      } catch (_) {
        return undefined;
      }
    },
    async set(key, value) {
      try {
        if (ext && ext.storage && ext.storage.local) return await ext.storage.local.set({ [key]: value });
        localStorage.setItem(`palikkashot:${key}`, JSON.stringify(value));
      } catch (_) { /* storage full or blocked */ }
      return undefined;
    },
  };

  /**
   * An image handed over by the background's context menu (a data: URL it could not put in the editor's URL):
   * { dataUrl, name } read once from storage.session and cleared. Always null outside the extension.
   */
  async function takePendingImage() {
    if (!ext || !ext.storage || !ext.storage.session) return null;
    try {
      const r = await ext.storage.session.get("pendingImage");
      const img = r && r.pendingImage;
      if (img) await ext.storage.session.remove("pendingImage");
      return img && typeof img.dataUrl === "string" ? img : null;
    } catch (_) {
      return null;
    }
  }

  function onMessage(handler) {
    if (ext) ext.runtime.onMessage.addListener(handler);
  }

  PS.platform = { isExtension: !!ext, captureVisible, fetchAsset, download, storage, takePendingImage, onMessage };
})((globalThis.Palikkashot = globalThis.Palikkashot || {}));
