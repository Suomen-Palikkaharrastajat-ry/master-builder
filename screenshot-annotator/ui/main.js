/* Palikkashot — content-script entry: wires background messages to the stage. Injected on demand. */
"use strict";

(function (PS) {
  if (globalThis.__palikkashotMain) return;
  globalThis.__palikkashotMain = true;

  PS.platform.onMessage((msg, _sender, sendResponse) => {
    if (!msg || msg.type !== "PS_TOGGLE") return false;
    PS.ui.toggle().then(
      () => sendResponse({ ok: true }),
      (err) => {
        console.error("[Palikkashot] could not open:", err);
        sendResponse({ error: String((err && err.message) || err) });
      },
    );
    return true;
  });
})(globalThis.Palikkashot);
