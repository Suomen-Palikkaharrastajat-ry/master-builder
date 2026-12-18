/* Palikkashot engine — filters: abstraction + anonymization transforms on a Scene clone.
 *
 * Everything here mutates a *clone* root (never the live page). Display filters are pure
 * functions of (edited clone, enabled filters, keep set), so the stage re-derives the displayed
 * DOM from the edited clone whenever a toggle changes; that makes undo/redo trivial.
 *
 * "Keep" elements (data-ps-id in keepIds) are exempt from every display filter: mark the widget a
 * doc page is about, wireframe the rest.
 */
"use strict";

(function (PS) {
  const PUA = /^[\s-\u{F0000}-\u{FFFFD}\u{1F300}-\u{1FAFF}☀-➿]+$/u; // icon fonts, emoji
  const PLACEHOLDER_BG = "#E5E7EB";
  const PLACEHOLDER_FG = "#9CA3AF";
  const ICON_IMAGE = svgUri(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="${PLACEHOLDER_FG}" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="2"/><path d="M21 17l-5-5-9 8"/></svg>`);
  const ICON_PERSON = svgUri(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="${PLACEHOLDER_FG}"><circle cx="12" cy="9" r="4"/><path d="M4 21c1-4.5 4.5-6.5 8-6.5s7 2 8 6.5z"/></svg>`);
  const FILTERS = ["skeleton", "lorem", "placeholders", "mute", "focus", "flat", "neutral", "brand"];
  const PRESETS = { wireframe: ["skeleton", "placeholders", "mute", "flat"] };

  function svgUri(svg) {
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  }

  // ── Helpers ──────────────────────────────────────────────────────────────

  function keepElements(root, keepIds) {
    const els = [];
    if (!keepIds) return els;
    for (const id of keepIds) {
      const el = root.querySelector(`[data-ps-id="${CSS.escape(id)}"]`);
      if (el) els.push(el);
    }
    return els;
  }

  function makeIsKept(root, keepEls) {
    const memo = new WeakMap();
    return function isKept(node) {
      let el = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
      const chain = [];
      let result = false;
      while (el && el !== root) {
        if (memo.has(el)) { result = memo.get(el); break; }
        chain.push(el);
        if (keepEls.includes(el)) { result = true; break; }
        el = el.parentElement;
      }
      for (const c of chain) memo.set(c, result);
      return result;
    };
  }

  function textNodes(root, isKept) {
    const out = [];
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let n;
    while ((n = walker.nextNode())) {
      if (!n.nodeValue.trim()) continue;
      const p = n.parentElement;
      if (!p || p.closest("svg title, textarea, option, style")) continue;
      if (isKept && isKept(n)) continue;
      out.push(n);
    }
    return out;
  }

  /** Nearest inline colour up the ancestor chain (clones carry colours inline). */
  function inheritedColor(el) {
    for (let e = el; e; e = e.parentElement) {
      const c = e.style && e.style.getPropertyValue("color");
      if (c) return c;
    }
    return "rgb(0, 0, 0)";
  }

  function withAlpha(color, alpha) {
    const m = /rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)/.exec(color);
    if (!m) return `rgba(5, 19, 29, ${alpha})`;
    let a = m[4] === undefined ? 1 : (m[4].endsWith("%") ? parseFloat(m[4]) / 100 : Number(m[4]));
    a = Math.max(0.18, a * alpha);
    return `rgba(${m[1]}, ${m[2]}, ${m[3]}, ${a.toFixed(3)})`;
  }

  function isFormField(el) {
    return el.tagName === "INPUT" || el.tagName === "TEXTAREA";
  }

  function formFields(root, isKept) {
    return Array.from(root.querySelectorAll("input[value], textarea"))
      .filter((el) => !isKept(el) && !["checkbox", "radio", "range", "color", "submit", "button", "hidden"].includes(el.getAttribute("type")));
  }

  function fieldValue(el) {
    return el.tagName === "TEXTAREA" ? el.textContent : el.getAttribute("value") || "";
  }

  function setFieldValue(el, v) {
    if (el.tagName === "TEXTAREA") el.textContent = v;
    else el.setAttribute("value", v);
  }

  function px(v) {
    const n = parseFloat(v);
    return Number.isFinite(n) ? n : 0;
  }

  // ── Display filters ──────────────────────────────────────────────────────

  /** Text → rounded bars, one per line box. Layout is unchanged (text stays, just invisible). */
  function skeleton(root, isKept, opts = {}) {
    const keepSel = opts.keepHeadings ? "h1,h2,h3,h4,h5,h6,button,[role=button],label,th,legend" : null;
    for (const n of textNodes(root, isKept)) {
      if (PUA.test(n.nodeValue)) continue;
      const parent = n.parentElement;
      if (keepSel && parent.closest(keepSel)) continue;
      const span = document.createElement("span");
      span.setAttribute("data-ps-skel", "1");
      const color = withAlpha(inheritedColor(parent), 0.32);
      span.setAttribute("style", `color:transparent;-webkit-text-fill-color:transparent;text-shadow:none;` +
        `background-color:${color};border-radius:0.3em;-webkit-box-decoration-break:clone;box-decoration-break:clone;` +
        `text-decoration:none`);
      parent.insertBefore(span, n);
      span.appendChild(n);
    }
    for (const f of formFields(root, isKept)) {
      const v = fieldValue(f);
      const len = Math.min(40, v.length);
      if (!len) continue;
      const bar = withAlpha(inheritedColor(f), 0.32);
      f.style.setProperty("color", "transparent");
      f.style.setProperty("-webkit-text-fill-color", "transparent");
      f.style.setProperty("background-image", `linear-gradient(${bar},${bar})`);
      f.style.setProperty("background-repeat", "no-repeat");
      f.style.setProperty("background-size", `min(80%, ${len * 0.55}em) 0.85em`);
      f.style.setProperty("background-position", `${px(f.style.getPropertyValue("padding-left")) || 4}px ${f.tagName === "TEXTAREA" ? "0.4em" : "center"}`);
    }
  }

  function lorem(root, isKept, opts = {}) {
    const salt = opts.salt || "";
    for (const n of textNodes(root, isKept)) {
      if (PUA.test(n.nodeValue)) continue;
      n.nodeValue = PS.anonymize.lorem(n.nodeValue, salt);
    }
    for (const f of formFields(root, isKept)) setFieldValue(f, PS.anonymize.lorem(fieldValue(f), salt));
  }

  function placeholderStyle(el, round) {
    const s = el.style;
    s.setProperty("background-color", PLACEHOLDER_BG);
    s.setProperty("background-image", `url("${round ? ICON_PERSON : ICON_IMAGE}")`);
    s.setProperty("background-repeat", "no-repeat");
    s.setProperty("background-position", "center");
    s.setProperty("background-size", round ? "70% 70%" : "min(40%, 48px) min(40%, 48px)");
    s.setProperty("box-shadow", "none");
  }

  function isRound(el) {
    const r = el.style.getPropertyValue("border-radius") || el.style.getPropertyValue("border-top-left-radius");
    return /50%|9999|1000/.test(r) || (px(r) > 0 && px(r) * 2 >= Math.min(px(el.style.width), px(el.style.height)) - 1);
  }

  /** Swap an <img> (or photo patch) for a neutral box of the same size; round ones get the person icon. */
  function boxFor(img, forceRound, alt) {
    const box = document.createElement("span");
    for (const a of ["data-ps-id", "style", "alt"]) if (img.hasAttribute(a)) box.setAttribute(a, img.getAttribute(a));
    if (alt !== undefined) box.setAttribute("alt", alt);
    const disp = box.style.getPropertyValue("display");
    if (!disp || disp === "inline") box.style.setProperty("display", "inline-block");
    if (!box.style.width && img.getAttribute("width")) box.style.setProperty("width", `${img.getAttribute("width")}px`);
    if (!box.style.height && img.getAttribute("height")) box.style.setProperty("height", `${img.getAttribute("height")}px`);
    box.style.setProperty("vertical-align", box.style.getPropertyValue("vertical-align") || "middle");
    box.setAttribute("data-ps-placeholder", "1");
    placeholderStyle(box, forceRound || isRound(box));
    img.replaceWith(box);
    return box;
  }

  /** Images, media and big background images → neutral boxes (avatars → person circles). */
  function placeholders(root, isKept) {
    for (const img of Array.from(root.querySelectorAll("img, [data-ps-patch]"))) {
      if (isKept(img)) continue;
      const w = px(img.style.width), h = px(img.style.height);
      if (img.tagName === "IMG" && w && h && w <= 24 && h <= 24) continue; // keep small icons
      boxFor(img, false);
    }
    for (const svg of Array.from(root.querySelectorAll("svg"))) {
      if (isKept(svg) || svg.parentElement.closest("svg")) continue;
      const w = px(svg.style.width) || px(svg.getAttribute("width")), h = px(svg.style.height) || px(svg.getAttribute("height"));
      if (w * h <= 48 * 48) continue; // icons carry UI meaning; keep them
      svg.style.setProperty("opacity", "0");
      const wrap = document.createElement("span");
      wrap.setAttribute("data-ps-placeholder", "1");
      wrap.setAttribute("style", `display:inline-block;position:relative;width:${w}px;height:${h}px;vertical-align:middle`);
      placeholderStyle(wrap, false);
      svg.replaceWith(wrap);
    }
    for (const el of Array.from(root.querySelectorAll("[style*='url(']"))) {
      if (isKept(el) || el.hasAttribute("data-ps-placeholder")) continue;
      const bg = el.style.getPropertyValue("background-image");
      if (!/url\(/.test(bg)) continue;
      const w = px(el.style.width), h = px(el.style.height);
      if (w && h && w * h <= 32 * 32) continue;
      placeholderStyle(el, isRound(el));
    }
  }

  /** Apply fn to every element not containing and not inside a kept element (top-most only). */
  function forComplement(root, keepEls, fn) {
    if (!keepEls.length) { fn(root); return; }
    const visit = (node) => {
      for (const child of Array.from(node.children)) {
        if (keepEls.includes(child)) continue;
        if (keepEls.some((k) => child.contains(k))) visit(child);
        else fn(child);
      }
    };
    visit(root);
  }

  function addFilter(el, f) {
    const cur = el.style.getPropertyValue("filter");
    el.style.setProperty("filter", cur && cur !== "none" ? `${cur} ${f}` : f);
  }

  function mute(root, keepEls) {
    forComplement(root, keepEls, (el) => addFilter(el, "grayscale(1)"));
  }

  function focus(root, keepEls) {
    if (!keepEls.length) return;
    forComplement(root, keepEls, (el) => {
      addFilter(el, "grayscale(0.8) blur(1.5px)");
      el.style.setProperty("opacity", String(0.45 * (Number(el.style.getPropertyValue("opacity")) || 1)));
    });
  }

  function flat(root, isKept) {
    for (const el of root.querySelectorAll("[style*='shadow']")) {
      if (isKept(el)) continue;
      el.style.removeProperty("box-shadow");
      el.style.removeProperty("text-shadow");
    }
  }

  /**
   * Apply enabled display filters to `root` (mutates it). `enabled` is an iterable of filter or
   * preset names. Order is fixed so results are deterministic: neutral → lorem → placeholders → brand →
   * skeleton → flat → mute → focus. opts: { salt, keepHeadings, neutral: { date, time, inKeep }, brand: { palette } }.
   */
  function apply(root, enabled, keepIds, opts = {}) {
    const set = new Set();
    for (const name of enabled || []) {
      if (PRESETS[name]) PRESETS[name].forEach((f) => set.add(f));
      else set.add(name);
    }
    const keepEls = keepElements(root, keepIds);
    const isKept = makeIsKept(root, keepEls);
    if (set.has("neutral")) neutral(root, isKept, opts);
    if (set.has("lorem")) lorem(root, isKept, opts);
    if (set.has("placeholders")) placeholders(root, isKept);
    if (set.has("brand") && PS.brand) PS.brand.apply(root, isKept, keepEls, { palette: opts.brand && opts.brand.palette });
    if (set.has("skeleton")) skeleton(root, isKept, opts);
    if (set.has("flat")) flat(root, isKept);
    if (set.has("mute")) mute(root, keepEls);
    if (set.has("focus")) focus(root, keepEls);
    return root;
  }

  // ── Neutral data ─────────────────────────────────────────────────────────

  // Text that is UI, not data: never neutralized.
  const NEUTRAL_EXCLUDE = "button,[role=button],label,legend,th,nav,[role=navigation],[role=tab],[role=tablist]," +
    "[role=progressbar],select,option,kbd,code,pre,samp,var,textarea";
  const NEUTRAL_EXCLUDE_CLASS = /(?:^|[\s_-])(?:step|stepper|pager|pagination|breadcrumbs?|page-?num|shortcut)(?:$|[\s_-])/i;
  // Where numbers are data: table cells, definitions, <data>/<time>/<output>, live status, badges and stats.
  const NEUTRAL_DATA = "td,dd,data,output,time,meter,[role=status],[role=cell],[role=gridcell]";
  const NEUTRAL_DATA_CLASS = /count|badge|pill|stat|total|metric|kpi|amount|price|balance|version|build|sha|hash|timestamp|date|time|ago/i;
  const STABLE_ATTRS = ["data-testid", "data-test", "data-qa"];
  const LANDMARKS = new Set(["MAIN", "NAV", "HEADER", "FOOTER", "ASIDE", "FORM", "TABLE", "UL", "OL", "DL"]);

  function classChain(el, levels) {
    let s = "";
    for (let e = el, i = 0; e && i < levels; e = e.parentElement, i++) s += ` ${e.getAttribute("data-ps-class") || ""}`;
    return s;
  }

  /**
   * The slot anchor of a node: the nearest element with a test id, an id or a form name, else the nearest
   * landmark/list/table tag. Identifiers are stable across data changes; indexes would not be.
   */
  function anchorKey(el, root) {
    for (let e = el; e && e !== root; e = e.parentElement) {
      for (const a of STABLE_ATTRS) { const v = e.getAttribute(a); if (v) return `t:${v}`; }
      const id = e.getAttribute("data-ps-orig-id");
      if (id) return `#${id}`;
      const name = e.getAttribute("name");
      if (name && /^(INPUT|TEXTAREA|SELECT)$/.test(e.tagName)) return `n:${name}`;
    }
    for (let e = el; e && e !== root; e = e.parentElement) if (LANDMARKS.has(e.tagName)) return `l:${e.tagName}`;
    return "root";
  }

  function langOf(el) {
    const l = el.closest("[lang]");
    return l ? l.getAttribute("lang") : (document.documentElement.lang || "");
  }

  /** Whether a detected hit is replaced in this context (UI labels and prose numbers stay). */
  function neutralAllowed(hit, ctx) {
    const standalone = ctx.trimmed === hit.value;
    if (hit.fmt && hit.fmt.standaloneOnly && !standalone) return false;
    if (["date", "time", "relative"].includes(hit.cls)) return true;
    if (hit.cls === "number") {
      if (!standalone || ctx.heading) return false;
      return true;
    }
    if (PS.neutral.NUMERIC.has(hit.cls)) return !ctx.heading && (standalone || ctx.data);
    return true; // PII
  }

  /**
   * Neutral data: volatile values → fixed demo values (see neutral.js). Seeded by slot: (anchor, class,
   * ordinal within the anchor), so values never follow the live data. Dates keep their list's direction
   * (ascending or descending). Equal live values are deliberately not linked (the same person in the header
   * and in a list may get two demo names): linking would make each slot depend on who else is on the page.
   */
  function neutral(root, isKept, opts = {}) {
    const N = PS.neutral;
    const cfg = N.config(opts.neutral);
    const kept = cfg.inKeep ? () => false : isKept;
    const salt = opts.salt || "";
    const items = []; // { node | field, hit, key }
    for (const n of textNodes(root, kept)) {
      if (PUA.test(n.nodeValue)) continue;
      const p = n.parentElement;
      if (p.closest(NEUTRAL_EXCLUDE) || NEUTRAL_EXCLUDE_CLASS.test(classChain(p, 3))) continue;
      const text = n.nodeValue;
      const trimmed = text.trim();
      const ctx = { trimmed, heading: /^H[1-6]$/.test(p.tagName), data: !!p.closest(NEUTRAL_DATA) || NEUTRAL_DATA_CLASS.test(classChain(p, 3)), lang: langOf(p) };
      const hits = N.detect(text, { lang: ctx.lang }).filter((h) => neutralAllowed(h, ctx));
      // Names next to identity hints, as the PII scan finds them.
      if (CONTEXT_HINT.test(contextHint(p)) && PS.anonymize.classify(trimmed) === "name") {
        const start = text.indexOf(trimmed);
        if (!hits.some((h) => h.start < start + trimmed.length && start < h.end)) hits.push({ cls: "name", start, end: start + trimmed.length, value: trimmed, fmt: {} });
      }
      const key = anchorKey(p, root);
      for (const h of hits.sort((a, b) => a.start - b.start)) items.push({ node: n, hit: h, key });
    }
    for (const f of formFields(root, kept)) {
      const v = fieldValue(f);
      const trimmed = v.trim();
      if (!trimmed) continue;
      let hits = N.detect(v, { lang: langOf(f) }).filter((h) => neutralAllowed(h, { trimmed, heading: false, data: true }));
      if (!hits.length) {
        const kind = PS.anonymize.classify(v, contextHint(f));
        if (["name", "email", "phone", "address"].includes(kind)) {
          const start = v.indexOf(trimmed);
          hits = [{ cls: kind, start, end: start + trimmed.length, value: trimmed, fmt: {} }];
        }
      }
      const key = anchorKey(f, root);
      for (const h of hits) items.push({ field: f, hit: h, key });
    }
    // Slots: ordinal per (anchor, class); date direction per (anchor, date).
    const count = new Map(), firstDates = new Map();
    for (const it of items) {
      const g = `${it.key}|${N.group(it.hit.cls)}`;
      it.ordinal = count.get(g) || 0;
      count.set(g, it.ordinal + 1);
      it.group = g;
      if (it.hit.cls === "date" && it.hit.fmt.t !== undefined) {
        const list = firstDates.get(g) || [];
        if (list.length < 2) list.push(it.hit.fmt.t);
        firstDates.set(g, list);
      }
    }
    const out = new Map(); // node/field → [{ start, end, text }]
    for (const it of items) {
      const h = it.hit;
      const d = firstDates.get(it.group);
      const dir = d && d.length === 2 && d[1] < d[0] ? -1 : 1;
      const text = N.generate(h, {
        rand: PS.prng(`neutral|${salt}|${it.group}|${it.ordinal}`), cfg, ordinal: it.ordinal,
        dayOffset: dir * it.ordinal, minuteOffset: -37 * it.ordinal,
      });
      const target = it.node || it.field;
      if (!out.has(target)) out.set(target, []);
      out.get(target).push({ start: h.start, end: h.end, text });
    }
    for (const [target, list] of out) {
      let t = target.nodeType === Node.TEXT_NODE ? target.nodeValue : fieldValue(target);
      for (const r of list.sort((a, b) => b.start - a.start)) t = t.slice(0, r.start) + r.text + t.slice(r.end);
      if (target.nodeType === Node.TEXT_NODE) target.nodeValue = t; else setFieldValue(target, t);
    }
    // Avatars: a person placeholder (photos of people are volatile data too).
    for (const img of Array.from(root.querySelectorAll("img"))) {
      if (kept(img)) continue;
      const hint = `${img.getAttribute("alt") || ""} ${img.getAttribute("data-ps-class") || ""}`;
      const w = px(img.style.width) || px(img.getAttribute("width")), h = px(img.style.height) || px(img.getAttribute("height"));
      const round = isRound(img);
      if ((round || /avatar|profile|user|portrait/i.test(hint)) && (!w || w <= 160) && (!h || h <= 160)) boxFor(img, true, "Avatar");
    }
    return items.length;
  }

  // ── Anonymization (on the edited clone) ──────────────────────────────────

  const CONTEXT_HINT = /user|author|name|nimi|profile|account|owner|member|customer|contact|person|assignee|avatar|email|phone/i;

  function contextHint(el) {
    let hint = "";
    for (let e = el, i = 0; e && i < 4; e = e.parentElement, i++) {
      hint += ` ${e.getAttribute("data-ps-class") || ""} ${e.getAttribute("aria-label") || ""} ${e.getAttribute("name") || ""}` +
        ` ${e.getAttribute("autocomplete") || ""} ${e.getAttribute("data-testid") || ""}`;
      if (e.tagName === "INPUT") hint += ` ${e.getAttribute("type") || ""} ${e.getAttribute("placeholder") || ""}`;
    }
    return hint;
  }

  const SENSITIVE = new Set(["email", "phone", "name", "password", "hetu", "iban", "card", "address", "ipv4", "ipv6", "url-secret"]);

  /**
   * Find PII in a clone root. Returns hits [{ node, start, end, kind, value, field }]:
   * text hits refer to a text node range; field hits (inputs) have `field` set.
   */
  function scan(root, isKept = null) {
    const hits = [];
    for (const n of textNodes(root, isKept)) {
      const text = n.nodeValue;
      for (const h of PS.anonymize.detect(text)) hits.push({ node: n, start: h.start, end: h.end, kind: h.kind, value: h.value });
      // Names next to identity hints (class/aria/testid mentions user, author, name, …).
      const trimmed = text.trim();
      const hint = contextHint(n.parentElement);
      if (CONTEXT_HINT.test(hint) && PS.anonymize.classify(trimmed) === "name") {
        const start = text.indexOf(trimmed);
        if (!hits.some((h) => h.node === n && h.start < start + trimmed.length && start < h.end)) {
          hits.push({ node: n, start, end: start + trimmed.length, kind: "name", value: trimmed });
        }
      }
    }
    for (const f of formFields(root, isKept || (() => false))) {
      const v = fieldValue(f);
      if (!v.trim()) continue;
      const kind = PS.anonymize.classify(v, contextHint(f));
      if (SENSITIVE.has(kind)) hits.push({ field: f, kind, value: v });
    }
    return hits;
  }

  /** Replace every scan hit with deterministic fake data. Returns number of replacements. */
  function anonymizeAll(root, salt = "") {
    const hits = scan(root);
    // Group text hits per node; replace right-to-left so offsets stay valid.
    const byNode = new Map();
    for (const h of hits) {
      if (h.field) { setFieldValue(h.field, PS.anonymize.fake(h.value, h.kind, salt)); continue; }
      if (!byNode.has(h.node)) byNode.set(h.node, []);
      byNode.get(h.node).push(h);
    }
    for (const [node, list] of byNode) {
      let t = node.nodeValue;
      for (const h of list.sort((a, b) => b.start - a.start)) {
        t = t.slice(0, h.start) + PS.anonymize.fake(h.value, h.kind, salt) + t.slice(h.end);
      }
      node.nodeValue = t;
    }
    return hits.length;
  }

  /**
   * Click-to-anonymize: replace the text of one element (and its descendants) with fake data of
   * the same kind. Returns the kind used.
   */
  function anonymizeElement(el, salt = "") {
    if (isFormField(el)) {
      const v = fieldValue(el);
      const kind = PS.anonymize.classify(v, contextHint(el));
      setFieldValue(el, PS.anonymize.fake(v, kind, salt));
      return kind;
    }
    const nodes = textNodes(el, null);
    const whole = nodes.map((n) => n.nodeValue).join(" ").trim();
    const wholeKind = PS.anonymize.classify(whole, contextHint(el));
    let used = wholeKind;
    for (const n of nodes) {
      const text = n.nodeValue;
      const trimmed = text.trim();
      if (!trimmed || PUA.test(trimmed)) continue;
      const lead = text.slice(0, text.indexOf(trimmed));
      const trail = text.slice(text.indexOf(trimmed) + trimmed.length);
      let kind = nodes.length === 1 ? wholeKind : PS.anonymize.classify(trimmed, contextHint(el));
      if (kind === "text") {
        // Free text: replace embedded PII if any, otherwise scramble the shape.
        const r = PS.anonymize.anonymizeText(trimmed, salt);
        n.nodeValue = lead + (r.hits.length ? r.text : PS.anonymize.fake(trimmed, "text", salt)) + trail;
      } else {
        n.nodeValue = lead + PS.anonymize.fake(trimmed, kind, salt) + trail;
      }
      used = kind;
    }
    return used;
  }

  /** Hide an element in the clone; keeps its box unless collapse is requested. */
  function hide(el, collapse = false) {
    if (collapse) el.style.setProperty("display", "none");
    else el.style.setProperty("visibility", "hidden");
  }

  PS.filters = {
    FILTERS,
    PRESETS,
    apply,
    scan,
    anonymizeAll,
    anonymizeElement,
    hide,
    skeleton: (root, opts) => skeleton(root, () => false, opts),
    placeholders: (root) => placeholders(root, () => false),
    neutral: (root, opts) => neutral(root, () => false, opts),
  };
})((globalThis.Palikkashot = globalThis.Palikkashot || {}));
