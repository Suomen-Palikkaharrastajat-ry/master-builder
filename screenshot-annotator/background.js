/* Palikkashot — background (Chrome MV3 service worker / Firefox MV3 event page).
 *
 * Responsibilities: inject the stage on demand (no always-on content script), take viewport
 * captures, fetch cross-origin assets for inlining, save files through the downloads API, and open the
 * image editor (editor.html) from the context menus: "Annotate an image…" on the toolbar icon, and
 * "Annotate image with Palikkashot" on any image in a page.
 */
"use strict";

const api = globalThis.browser ?? globalThis.chrome;

// The single list of content scripts, in load order. tests/helpers.py and runner/ parse it.
const CONTENT_FILES = [
  "engine/core.js",
  "engine/annotations.js",
  "engine/anonymize.js",
  "engine/neutral.js",
  "engine/snapshot.js",
  "engine/brand.js",
  "engine/filters.js",
  "engine/crop.js",
  "engine/render.js",
  "engine/image.js",
  "engine/anchor.js",
  "engine/recipe.js",
  "engine/legend.js",
  "engine/style.js",
  "engine/guide.js",
  "engine/animate.js",
  "platform.js",
  "ui/icons.js",
  "ui/styles.js",
  "ui/recorder.js",
  "ui/guide-panel.js",
  "ui/stage.js",
  "ui/main.js",
];

async function toggle(tab) {
  if (!tab || typeof tab.id !== "number") return;
  try {
    const [probe] = await api.scripting.executeScript({
      target: { tabId: tab.id },
      func: () => Boolean(globalThis.Palikkashot && globalThis.Palikkashot.ui && globalThis.__palikkashotMain),
    });
    if (!probe || !probe.result) {
      await api.scripting.executeScript({ target: { tabId: tab.id }, files: CONTENT_FILES });
    }
    await api.tabs.sendMessage(tab.id, { type: "PS_TOGGLE" });
  } catch (err) {
    // Restricted pages (browser settings, extension galleries, PDF viewer…) cannot be scripted.
    console.warn("[Palikkashot] cannot open on this page:", err);
    try {
      await api.action.setBadgeText({ tabId: tab.id, text: "×" });
      await api.action.setBadgeBackgroundColor({ tabId: tab.id, color: "#C91A09" });
      setTimeout(() => api.action.setBadgeText({ tabId: tab.id, text: "" }), 2500);
    } catch (_) { /* ignore */ }
  }
}

// Exposed for end-to-end tests (Playwright evaluates in the service worker).
globalThis.palikkashotToggle = toggle;

api.action.onClicked.addListener((tab) => { void toggle(tab); });

// ── Image editor ─────────────────────────────────────────────────────────

const MENU_EDITOR = "palikkashot-image-editor";   // toolbar icon (action) context menu
const MENU_IMAGE = "palikkashot-annotate-image";  // right-click on an image

/** (Re)create the context menus. Called on install/update and on browser start (menus may not persist). */
async function createMenus() {
  if (!api.contextMenus) return;
  try { await api.contextMenus.removeAll(); } catch (_) { /* none yet */ }
  const ignore = () => void api.runtime.lastError;
  api.contextMenus.create({ id: MENU_EDITOR, title: "Annotate an image…", contexts: ["action"] }, ignore);
  api.contextMenus.create({ id: MENU_IMAGE, title: "Annotate image with Palikkashot", contexts: ["image"] }, ignore);
}

/**
 * Open the image editor in a new tab next to `tab`. An http(s) image goes in the URL (#src=…; the editor
 * fetches it through PS_FETCH_ASSET, with host permissions). A data: image can be too long for a URL, so it
 * waits in storage.session for the editor (platform.takePendingImage). Any other address (blob:, file:, …)
 * goes in the URL too: the editor opens only http(s) and data: and explains how to copy anything else.
 */
async function openEditor(info = {}, tab = null) {
  let url = api.runtime.getURL("editor.html");
  const src = typeof info.srcUrl === "string" ? info.srcUrl : "";
  const session = api.storage && api.storage.session;
  if (src.startsWith("data:") && session) {
    // storage.session holds about 10 MB (Chrome): a bigger image cannot be handed over, the editor says so.
    try { await session.set({ pendingImage: { dataUrl: src, name: null } }); } catch (_) { url += "#src=too-large"; }
  } else if (src) url += `#src=${encodeURIComponent(src)}`;
  // A handover the editor never picked up (closed before it loaded) must not open later in an empty editor.
  if (session && !src.startsWith("data:")) { try { await session.remove("pendingImage"); } catch (_) { /* none */ } }
  const where = tab && typeof tab.index === "number" ? { windowId: tab.windowId, index: tab.index + 1, openerTabId: tab.id } : {};
  try {
    return await api.tabs.create({ url, ...where });
  } catch (_) {
    // Next to the tab is a nicety: an incognito window (spanning mode) cannot hold extension pages, for one.
    return api.tabs.create({ url });
  }
}

// Exposed for end-to-end tests, like palikkashotToggle.
globalThis.palikkashotOpenEditor = openEditor;

if (api.contextMenus) {
  api.runtime.onInstalled.addListener(() => { void createMenus(); });
  if (api.runtime.onStartup) api.runtime.onStartup.addListener(() => { void createMenus(); });
  api.contextMenus.onClicked.addListener((info, tab) => {
    if (info.menuItemId === MENU_EDITOR || info.menuItemId === MENU_IMAGE) void openEditor(info, tab);
  });
}

function arrayBufferToBase64(buf) {
  const bytes = new Uint8Array(buf);
  let bin = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  return btoa(bin);
}

async function fetchAsDataUrl(url) {
  if (!/^https?:/i.test(url)) throw new Error("Only http(s) assets can be fetched");
  const res = await fetch(url, { credentials: "include" });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const type = (res.headers.get("content-type") || "application/octet-stream").split(";")[0];
  return `data:${type};base64,${arrayBufferToBase64(await res.arrayBuffer())}`;
}

function dataUrlToBlob(dataUrl) {
  const m = /^data:([^;,]*)(;base64)?,(.*)$/s.exec(dataUrl);
  if (!m) throw new Error("Invalid data URL");
  const raw = m[2] ? atob(m[3]) : decodeURIComponent(m[3]);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return new Blob([bytes], { type: m[1] || "application/octet-stream" });
}

async function saveFile({ dataUrl, filename, saveAs }) {
  // Firefox refuses data: URLs in downloads.download; Chrome's service worker has no
  // URL.createObjectURL. Use a blob URL where possible, the data URL otherwise.
  let url = dataUrl;
  let revoke = null;
  if (typeof URL.createObjectURL === "function") {
    url = URL.createObjectURL(dataUrlToBlob(dataUrl));
    revoke = () => URL.revokeObjectURL(url);
  }
  try {
    const id = await api.downloads.download({ url, filename, saveAs: saveAs !== false, conflictAction: "uniquify" });
    return { id };
  } finally {
    if (revoke) setTimeout(revoke, 60000);
  }
}

api.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || typeof msg.type !== "string" || !msg.type.startsWith("PS_")) return false;
  const reply = (p) => {
    p.then((r) => sendResponse(r), (err) => sendResponse({ error: String((err && err.message) || err) }));
    return true; // keep the channel open for the async response (works in Chrome and Firefox)
  };
  if (msg.type === "PS_CAPTURE_VISIBLE") {
    return reply(api.tabs.captureVisibleTab(sender.tab.windowId, { format: "png" }).then((dataUrl) => ({ dataUrl })));
  }
  if (msg.type === "PS_FETCH_ASSET") {
    return reply(fetchAsDataUrl(String(msg.url)).then((dataUrl) => ({ dataUrl })));
  }
  if (msg.type === "PS_SAVE_FILE") {
    return reply(saveFile(msg));
  }
  return false;
});
