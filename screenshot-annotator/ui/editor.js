/* Palikkashot UI — the image editor: paste, drop or pick any image and annotate it in the stage.
 *
 * Mounted on an element with [data-ps-editor] (the extension's editor.html, and the website's demo/image.html)
 * that holds a drop zone [data-ps-drop], a file input [data-ps-file], a density select [data-ps-density]
 * ("auto", "1", "2", "3"; remembered in settings) and an alert [data-ps-error]. The image becomes a scene
 * (engine/image.js) and opens in the stage in image mode; closing the stage returns to the drop zone.
 *
 * Sources: Ctrl/⌘+V anywhere on the page, a dropped file, the file picker, `#src=<url>` in the page URL (the
 * extension's image context menu), and an image the background left in storage.session (data: URLs).
 * A dropped link is fetched only in the extension (host permissions); a web page cannot read other sites.
 * Nothing is uploaded. Messages shown to the user are set with textContent only.
 */
"use strict";

(function (PS) {
  const SETTINGS_KEY = "settings";
  const DENSITIES = ["auto", "1", "2", "3"];
  const MESSAGES = {
    noImage: "No image on the clipboard. Copy an image or take a screenshot, then paste again.",
    noDrop: "Nothing to open: drop an image file here.",
    webUrl: "This page cannot fetch images from other sites: copy and paste the image instead.",
    blob: "That image exists only inside the page it came from: copy it there (right-click, Copy image) and paste it here.",
    fetch: "Could not load the image from that address. Copy and paste the image instead.",
    tooLarge: "That image is too large to hand over from the page: copy it there (right-click, Copy image) and paste it here.",
  };

  const isField = (t) => !!(t && t.closest && t.closest("input, textarea, select, [contenteditable]"));

  /** The first image file in a DataTransfer (clipboard or drop), else null. */
  function imageFile(dt) {
    if (!dt) return null;
    for (const item of Array.from(dt.items || [])) {
      if (item.kind === "file" && /^image\//.test(item.type)) {
        const f = item.getAsFile();
        if (f) return f;
      }
    }
    return Array.from(dt.files || []).find((f) => /^image\//.test(f.type)) || null;
  }

  function firstUri(dt) {
    const list = (dt && dt.getData("text/uri-list")) || "";
    return list.split(/\r?\n/).map((l) => l.trim()).find((l) => l && !l.startsWith("#")) || null;
  }

  function mount(root) {
    if (!root) return null;
    if (root.__psEditor) return root.__psEditor;
    const drop = root.querySelector("[data-ps-drop]");
    const file = root.querySelector("[data-ps-file]");
    const density = root.querySelector("[data-ps-density]");
    const errorEl = root.querySelector("[data-ps-error]");
    let busy = false;

    function showError(message) {
      if (!errorEl) return;
      errorEl.textContent = String(message);
      errorEl.hidden = false;
    }

    function clearError() {
      if (!errorEl) return;
      errorEl.textContent = "";
      errorEl.hidden = true;
    }

    const stageOpen = () => !!(PS.ui && PS.ui.current);
    const chosenDensity = () => (density && DENSITIES.includes(density.value) ? density.value : "auto");

    async function withScene(makeScene) {
      if (busy || stageOpen()) return null;
      busy = true;
      root.setAttribute("aria-busy", "true");
      clearError();
      try {
        const scene = await makeScene();
        root.dataset.psState = "open";
        return await PS.ui.open({
          scene,
          onClose: () => {
            delete root.dataset.psState;
            if (drop && typeof drop.focus === "function") drop.focus({ preventScroll: true });
          },
        });
      } catch (err) {
        delete root.dataset.psState;
        showError((err && err.message) || String(err));
        return null;
      } finally {
        busy = false;
        root.removeAttribute("aria-busy");
      }
    }

    /** Open an image file or blob. `name` gives the title and download names (null: "pasted-image"). */
    function open(blob, name) {
      return withScene(() => PS.image.fromBlob(blob, { name, density: chosenDensity() }));
    }

    /** Open an image by URL: data: directly, http(s) through the platform fetcher (the extension's background). */
    function openUrl(url, name) {
      const u = String(url || "");
      if (u.startsWith("blob:")) { showError(MESSAGES.blob); return Promise.resolve(null); }
      if (u === "too-large") { showError(MESSAGES.tooLarge); return Promise.resolve(null); }
      if (!/^(https?:|data:)/i.test(u)) { showError(MESSAGES.fetch); return Promise.resolve(null); }
      return withScene(async () => {
        try {
          return await PS.image.fromUrl(u, (x) => PS.platform.fetchAsset(x), { name, density: chosenDensity() });
        } catch (err) {
          // A decoded file that is not an image says so; a failed fetch gets the copy-and-paste advice.
          if (err && /image|SVG|large/i.test(err.message || "")) throw err;
          throw new Error(MESSAGES.fetch);
        }
      });
    }

    const on = (target, type, fn) => target.addEventListener(type, fn);

    on(document, "paste", (e) => {
      if (stageOpen()) return;
      const dt = e.clipboardData;
      const img = imageFile(dt);
      if (img) {
        e.preventDefault();
        // Browsers call every pasted bitmap "image.png": that is not a name worth keeping.
        void open(img, img.name && img.name !== "image.png" ? img.name : null);
        return;
      }
      if (isField(e.target)) return;
      const f = dt && dt.files && dt.files[0];
      e.preventDefault();
      if (f) void open(f, f.name);
      else showError(MESSAGES.noImage);
    });

    // A file dropped anywhere else would make the browser open it in this tab, leaving the editor (and,
    // with the stage open, the annotations in progress): files are always caught, and ignored while annotating.
    const hasFiles = (e) => !!(e.dataTransfer && Array.from(e.dataTransfer.types || []).includes("Files"));

    on(document, "dragover", (e) => {
      if (stageOpen()) {
        if (hasFiles(e)) { e.preventDefault(); e.dataTransfer.dropEffect = "none"; }
        return;
      }
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
      if (drop) drop.classList.add("ps-drop-active");
    });
    on(document, "dragleave", (e) => {
      if (drop && (!e.relatedTarget || !drop.contains(e.relatedTarget))) drop.classList.remove("ps-drop-active");
    });
    on(document, "drop", (e) => {
      if (stageOpen()) { if (hasFiles(e)) e.preventDefault(); return; }
      e.preventDefault();
      if (drop) drop.classList.remove("ps-drop-active");
      const dt = e.dataTransfer;
      const f = imageFile(dt) || (dt && dt.files && dt.files[0]);
      if (f) { void open(f, f.name); return; }
      const uri = firstUri(dt);
      if (!uri) { showError(MESSAGES.noDrop); return; }
      if (PS.platform.isExtension || uri.startsWith("data:")) void openUrl(uri);
      else showError(MESSAGES.webUrl);
    });

    if (file) {
      on(file, "change", () => {
        const f = file.files && file.files[0];
        file.value = "";
        if (f) void open(f, f.name);
      });
    }
    if (drop && file) {
      on(drop, "keydown", (e) => {
        if ((e.key === "Enter" || e.key === " ") && e.target === drop) { e.preventDefault(); file.click(); }
      });
    }

    if (density) {
      on(density, "change", async () => {
        const cur = (await PS.platform.storage.get(SETTINGS_KEY)) || {};
        await PS.platform.storage.set(SETTINGS_KEY, { ...cur, imageDensity: chosenDensity() });
      });
      void PS.platform.storage.get(SETTINGS_KEY).then((s) => {
        const v = s && String(s.imageDensity);
        if (DENSITIES.includes(v)) density.value = v;
      });
    }

    const api = { open, openUrl, showError, clearError, root };
    root.__psEditor = api;
    PS.editor.mounted = true;

    // Handed over by the extension: #src=<url> from the image context menu, or a data: URL in storage.session.
    const m = /^#src=(.+)$/.exec(location.hash);
    if (m) {
      let src = "";
      try { src = decodeURIComponent(m[1]); } catch (_) { /* malformed */ }
      void openUrl(src);
    } else {
      void PS.platform.takePendingImage().then((p) => (p ? openUrl(p.dataUrl, p.name) : null));
    }
    return api;
  }

  PS.editor = { mount, MESSAGES, mounted: false };

  function auto() {
    const root = document.querySelector("[data-ps-editor]");
    if (root) mount(root);
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", auto);
  else auto();
})((globalThis.Palikkashot = globalThis.Palikkashot || {}));
