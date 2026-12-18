/* The fictional club portal: hash routes (#/events) and forms that never leave the page (no network).
 * ?lang=fi shows it in Finnish (same elements, test ids and ids; only texts change), and it follows the
 * system's dark mode (demo.css). The docs use both for the runner's variants (one recipe, four images). */
"use strict";

(function () {
  const ROUTES = ["members", "events", "signup", "settings", "activity"];

  // Texts by data-i18n key (data-i18n-alt for alt texts). English is in the page itself.
  const FI = {
    "skip": "Siirry sisältöön",
    "banner": "kuvitteellinen kerhoportaali. Kaikki tämän sivun nimet, numerot ja osoitteet on keksitty.",
    "banner-back": "Takaisin Palikkashotin sivustolle",
    "members": "Jäsenet", "events": "Tapahtumat", "nav-signup": "Ilmoittautuminen", "settings": "Asetukset",
    "avatar-alt": "Aino Esimerkin avatar",
    "role-line": "Kerhon sihteeri · jäsen vuodesta 2019",
    "email": "Sähköposti", "phone": "Puhelin", "personal-id": "Henkilötunnus", "fee-account": "Jäsenmaksutili",
    "active-members": "Aktiiviset jäsenet", "name": "Nimi", "town": "Paikkakunta", "sets": "Settejä",
    "ev1-meta": "La 14.3.2026 · Bricktonin kirjasto", "ev1-title": "Palikkapäivät 2026",
    "ev1-text": "Vuosittainen yleisönäyttelymme: kaupunkirakennelmia, Great Ball Contraption ja lasten rakennusnurkka.",
    "ev2-meta": "To 2.4.2026 · Kerhohuone", "ev2-title": "Rakenteluilta: modulaaritalot",
    "ev2-text": "Tuo keskeneräinen modulaaritalosi. Tarjolla kahvia ja osien lajittelupöytä.",
    "ev3-meta": "Su 19.4.2026 · Studvillen nuorisotalo", "ev3-title": "Osien vaihtotori",
    "ev3-text": "Vaihda irto-osia ja minifiguureja. Pöydät ovat jäsenille ilmaisia.",
    "sign-up": "Ilmoittaudu", "register": "Rekisteröidy",
    "signup-title": "Ilmoittautuminen tapahtumaan", "event": "Tapahtuma",
    "opt-brickdays": "Palikkapäivät 2026 (14.3.)", "opt-buildnight": "Rakenteluilta (2.4.)", "opt-swap": "Osien vaihtotori (19.4.)",
    "full-name": "Koko nimi", "coming-as": "Tulen", "visitor": "Vierailijana", "exhibitor": "Näytteilleasettajana",
    "volunteer": "Talkoolaisena", "table": "Pöytätilaa rakennelmalleni", "opt-none": "Ei mitään",
    "opt-1": "1 pöytä (80 × 160 cm)", "opt-2": "2 pöytää", "opt-3": "3 pöytää tai enemmän",
    "notes": "Viesti järjestäjille", "newsletter": "Lähetä minulle kerhon uutiskirje", "cancel": "Peruuta",
    "display-name": "Näyttönimi", "notifications": "Ilmoitukset", "new-events": "Uudet tapahtumat",
    "swap-reminders": "Vaihtotorimuistutukset", "save-settings": "Tallenna asetukset",
    "try": "Kokeile Palikkashotia", "or-press": "tai paina", "tab-only": "Toimii vain tässä välilehdessä; mitään ei lähetetä.",
    "launcher-image": "Merkitse oma kuvasi",
    "launcher-more": "Ohjeen vienti tallentaa useita tiedostoja, joten salli useat lataukset, jos selain kysyy.",
    "msg-invalid": "Täytä nimesi ja toimiva sähköpostiosoite.",
    "msg-thanks": "Kiitos! Olet ilmoittautunut tapahtumaan {event}. (Demo: mitään ei lähetetty.)",
    "msg-settings": "Asetukset tallennettu. (Demo: mitään ei lähetetty.)",
    "title": "Brickton Brick Club · jäsenportaali (Palikkashot-demo)",
    "activity": "Toiminta", "st-members": "Jäseniä", "st-sets": "Luetteloituja settejä", "st-balance": "Kerhon tili",
    "st-uptime": "Portaalin käytettävyys", "recent": "Viimeisimmät tapahtumat", "live": "Livenä", "next-event": "Seuraava tapahtuma",
    "filling": "Täyttymässä", "portal": "Portaali", "synced": "synkronoitu",
    "act-set": "lisäsi setin", "act-fee": "maksoi jäsenmaksun", "act-event": "ilmoittautui Palikkapäiville", "act-swap": "listasi osia vaihtotorille",
  };
  const EN = {
    "act-set": "added a set", "act-fee": "paid the membership fee", "act-event": "signed up for Brick Days",
    "act-swap": "listed parts for the swap meet",
    "register": "Register",
    "msg-invalid": "Please fill in your name and a valid email address.",
    "msg-thanks": "Thanks! You're signed up for {event}. (Demo: nothing was sent anywhere.)",
    "msg-settings": "Settings saved. (Demo: nothing was sent anywhere.)",
  };
  const LANG = new URLSearchParams(location.search).get("lang") === "fi" ? "fi" : "en";
  const t = (key) => (LANG === "fi" ? FI[key] : EN[key]) || key;

  function translate() {
    if (LANG !== "fi") return;
    document.documentElement.lang = "fi";
    document.title = FI.title;
    for (const el of document.querySelectorAll("[data-i18n]")) if (FI[el.dataset.i18n]) el.textContent = FI[el.dataset.i18n];
    for (const el of document.querySelectorAll("[data-i18n-alt]")) if (FI[el.dataset.i18nAlt]) el.alt = FI[el.dataset.i18nAlt];
  }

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

  // ── Activity: values that change all the time (a seeded stand-in for live data) ──
  // ?seed=N picks other values with the same shapes; without a seed they are fixed (seed 0), so the docs'
  // screenshots stay stable. The docs render one recipe at two seeds to show Neutral data cancelling the change.
  const NAMES = ["Aino Esimerkki", "Veikko Testinen", "Kaisa Kuvitelma", "Ilmari Malli", "Liisa Laine", "Pekka Virtanen"];
  const ACTIONS = ["act-set", "act-fee", "act-event", "act-swap"];
  const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  const WD = { en: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"], fi: ["su", "ma", "ti", "ke", "to", "pe", "la"] };

  function seeded(seed) {
    let a = (seed * 2654435761 + 1) >>> 0;
    return () => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = Math.imul(a ^ (a >>> 15), a | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function activityValues(seed, lang) {
    const r = seeded(seed);
    const int = (min, n) => min + Math.floor(r() * n);
    const fi = lang === "fi";
    const nbsp = "\u00a0";
    const group = (n) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, fi ? nbsp : ",");
    const money = (cents) => {
      const s = `${group(Math.floor(cents / 100))}${fi ? "," : "."}${String(cents % 100).padStart(2, "0")}`;
      return fi ? `${s}${nbsp}€` : `€${s}`;
    };
    const v = {};
    v.members = String(int(100, 100));
    v.sets = group(int(4000, 1000));
    v.balance = money(int(200000, 100000));
    const up = int(990, 10);
    v.uptime = fi ? `${Math.floor(up / 10)},${up % 10}${nbsp}%` : `${Math.floor(up / 10)}.${up % 10}%`;
    v.version = `v2.${int(10, 10)}.${int(0, 10)}`;
    let hex = "";
    for (let i = 0; i < 7; i++) hex += "0123456789abcdef"[int(0, 16)];
    v.build = `${int(1, 9)}${hex.slice(1, 6)}${"abcdef"[int(0, 6)]}`;
    v.synced = `2026-03-${int(10, 10)} ${String(int(8, 10)).padStart(2, "0")}:${String(int(0, 60)).padStart(2, "0")}`;
    const next = new Date(Date.UTC(2026, 2, 14 + int(0, 20)));
    v.next = fi ? `${WD.fi[next.getUTCDay()]} ${next.getUTCDate()}.${next.getUTCMonth() + 1}.2026`
      : `${WD.en[next.getUTCDay()]} ${next.getUTCDate()} ${MONTHS[next.getUTCMonth()]} 2026`;
    for (let i = 0; i < 6; i++) {
      const [unit, n] = i < 2 ? ["minute", int(2, 50)] : i < 4 ? ["hour", int(2, 10)] : ["day", int(2, 5)];
      v[`ago-${i}`] = fi ? `${n} ${{ minute: "minuuttia", hour: "tuntia", day: "päivää" }[unit]} sitten` : `${n} ${unit}s ago`;
      v[`who-${i}`] = NAMES[(i + seed) % NAMES.length];
      v[`what-${i}`] = t(ACTIONS[i % ACTIONS.length]); // copy, not data: the same for every seed
      v[`ref-${i}`] = `INV-2026-${String(int(100, 900)).padStart(4, "0")}`;
      v[`amount-${i}`] = money(int(1000, 9000));
    }
    return v;
  }

  function fillActivity() {
    const seed = Number.parseInt(new URLSearchParams(location.search).get("seed") || "0", 10) || 0;
    const v = activityValues(Math.abs(seed), LANG);
    for (const el of document.querySelectorAll("[data-v]")) if (v[el.dataset.v] !== undefined) el.textContent = v[el.dataset.v];
  }

  // ?variant=changed: the same portal after a UI change (cards reordered, a button renamed). The docs use it
  // to show the drift check and how annotations stay anchored to elements that moved.
  function applyVariant() {
    const cards = document.querySelector("[data-view=events] .cards");
    const brickdays = document.querySelector("[data-testid=event-brickdays]");
    if (cards && brickdays) cards.append(brickdays);
    const button = document.getElementById("signup-brickdays");
    if (button) button.textContent = t("register");
  }

  document.addEventListener("DOMContentLoaded", () => {
    translate();
    fillActivity();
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
        message(msg, t("msg-invalid"), true);
        return;
      }
      const ev = signup.elements.event.selectedOptions[0].textContent;
      message(msg, t("msg-thanks").replace("{event}", ev));
    });

    const settings = document.getElementById("settings-form");
    settings.addEventListener("submit", (e) => {
      e.preventDefault();
      message(document.getElementById("st-message"), t("msg-settings"));
    });
  });
})();
