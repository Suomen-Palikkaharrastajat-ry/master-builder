/* Palikkashot — background (Chrome MV3 service worker / Firefox MV3 event page).
 *
 * Responsibilities: inject the stage on demand (no always-on content script), take viewport
 * captures, fetch cross-origin assets for inlining, and save files through the downloads API.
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
  "engine/anchor.js",
  "engine/recipe.js",
  "engine/legend.js",
  "engine/style.js",
  "engine/guide.js",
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
