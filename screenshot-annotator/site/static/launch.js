/* Live demo launcher: opens Palikkashot from the page itself, the way the extension's toolbar icon and
 * Alt+Shift+S command do. Without an extension runtime, platform.js uses web fallbacks: localStorage for
 * settings and recipes, an <a download> for saved files, and no viewport photo (photo: null). */
"use strict";

(function () {
  function showError(err) {
    console.error("[Palikkashot demo] could not open:", err);
    const el = document.getElementById("launcher-error");
    if (el) {
      el.textContent = "Palikkashot could not open in this browser. Try a current Chrome or Firefox.";
      el.hidden = false;
    }
  }

  // The launcher is part of the page, so the snapshot would show it in every shot. Hide it while the
  // stage is open and bring it back when the stage host goes away (close button, Esc or the shortcut).
  function setLauncherHidden(hidden) {
    const el = document.querySelector("[data-testid=demo-launcher]");
    if (el) el.hidden = hidden;
  }

  function showLauncherWhenClosed() {
    const watcher = new MutationObserver(() => {
      if (!document.getElementById("palikkashot-host")) {
        watcher.disconnect();
        setLauncherHidden(false);
      }
    });
    watcher.observe(document.documentElement, { childList: true, subtree: true });
  }

  function toggle() {
    const PS = globalThis.Palikkashot;
    if (!PS || !PS.ui) {
      showError(new Error("Palikkashot scripts did not load"));
      return Promise.resolve(null);
    }
    const opening = !PS.ui.current;
    if (opening) setLauncherHidden(true);
    return PS.ui.toggle({ photo: null }).then((stage) => {
      if (opening && stage && document.getElementById("palikkashot-host")) showLauncherWhenClosed();
      else if (opening) setLauncherHidden(false);
      return stage;
    }, (err) => {
      setLauncherHidden(false);
      showError(err);
      return null;
    });
  }

  globalThis.palikkashotDemoToggle = toggle;

  document.addEventListener("DOMContentLoaded", () => {
    document.getElementById("try-palikkashot").addEventListener("click", () => { void toggle(); });
  });

  // Same shortcut as the extension. Registered in the capture phase before the stage exists, so it still
  // runs while the stage swallows every other key.
  window.addEventListener("keydown", (e) => {
    if (e.altKey && e.shiftKey && !e.ctrlKey && !e.metaKey && e.code === "KeyS") {
      e.preventDefault();
      e.stopImmediatePropagation();
      void toggle();
    }
  }, true);
})();
