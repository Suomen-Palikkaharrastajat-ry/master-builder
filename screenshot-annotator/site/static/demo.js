/* The fictional club portal: hash routes (#/events) and forms that never leave the page (no network). */
"use strict";

(function () {
  const ROUTES = ["members", "events", "signup", "settings"];

  function show(route) {
    if (!ROUTES.includes(route)) route = ROUTES[0];
    for (const view of document.querySelectorAll("[data-view]")) view.hidden = view.dataset.view !== route;
    for (const link of document.querySelectorAll("[data-route]")) {
      if (link.dataset.route === route) link.setAttribute("aria-current", "page");
      else link.removeAttribute("aria-current");
    }
  }

  function route() {
    return location.hash.replace(/^#\/?/, "");
  }

  function message(el, text, isError) {
    el.textContent = text;
    el.classList.toggle("error", !!isError);
    el.hidden = false;
  }

  // ?variant=changed: the same portal after a UI change (cards reordered, a button renamed). The docs use it
  // to show the drift check and how annotations stay anchored to elements that moved.
  function applyVariant() {
    const cards = document.querySelector("[data-view=events] .cards");
    const brickdays = document.querySelector("[data-testid=event-brickdays]");
    if (cards && brickdays) cards.append(brickdays);
    const button = document.getElementById("signup-brickdays");
    if (button) button.textContent = "Register";
  }

  document.addEventListener("DOMContentLoaded", () => {
    if (new URLSearchParams(location.search).get("variant") === "changed") applyVariant();
    window.addEventListener("hashchange", () => {
      show(route());
      const main = document.getElementById("main");
      if (main && document.activeElement && document.activeElement.closest(".app-nav")) main.focus({ preventScroll: true });
    });
    show(route());

    // "Sign up" on an event card preselects that event.
    for (const a of document.querySelectorAll("[data-event]")) {
      a.addEventListener("click", () => { document.getElementById("su-event").value = a.dataset.event; });
    }

    const signup = document.getElementById("signup-form");
    signup.addEventListener("submit", (e) => {
      e.preventDefault();
      const msg = document.getElementById("su-message");
      const name = signup.elements.fullname.value.trim();
      const email = signup.elements.email.value.trim();
      if (!name || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
        message(msg, "Please fill in your name and a valid email address.", true);
        return;
      }
      const ev = signup.elements.event.selectedOptions[0].textContent;
      message(msg, `Thanks! You're signed up for ${ev}. (Demo: nothing was sent anywhere.)`);
    });

    const settings = document.getElementById("settings-form");
    settings.addEventListener("submit", (e) => {
      e.preventDefault();
      message(document.getElementById("st-message"), "Settings saved. (Demo: nothing was sent anywhere.)");
    });
  });
})();
