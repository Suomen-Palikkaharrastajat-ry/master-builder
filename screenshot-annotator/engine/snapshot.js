/* Palikkashot engine — snapshot: clone the live document into a self-contained Scene.
 *
 * The live page is only *read*: computed styles, form values, scroll offsets, pseudo-elements.
 * The resulting clone has every relevant style inlined, so it renders identically inside a
 * shadow root (the stage) or inside an SVG <foreignObject> (the renderer), with no page CSS.
 *
 * Every cloned element gets `data-ps-id`; `scene.orig(id)` returns the live element it came from.
 */
"use strict";

(function (PS) {
  const SKIP_TAGS = new Set(["SCRIPT", "NOSCRIPT", "STYLE", "LINK", "META", "TEMPLATE", "BASE", "TITLE", "HEAD"]);
  const SKIP_PROP_PREFIX = ["transition", "animation", "will-change", "view-transition", "content-visibility",
    "-webkit-transition", "-webkit-animation", "scroll-", "overscroll-", "cursor", "pointer-events",
    "user-select", "-webkit-user-select", "touch-action", "caret-color", "speak", "contain-intrinsic"];
  // Properties inherited by default (CSS spec). For these, a child only needs an inline value when it
  // differs from its parent's computed value; otherwise inheritance inside the clone reproduces it.
  const INHERITED = new Set([
    "color", "font-family", "font-size", "font-style", "font-variant", "font-weight", "font-stretch",
    "font-size-adjust", "font-kerning", "font-feature-settings", "font-variation-settings",
    "font-variant-caps", "font-variant-east-asian", "font-variant-ligatures", "font-variant-numeric",
    "font-variant-alternates", "font-variant-position", "font-optical-sizing", "font-synthesis",
    "font-synthesis-weight", "font-synthesis-style", "font-synthesis-small-caps", "font-palette",
    "line-height", "letter-spacing", "word-spacing", "text-align", "text-align-last", "text-indent",
    "text-transform", "text-shadow", "text-rendering", "text-size-adjust", "text-wrap", "text-wrap-mode",
    "text-wrap-style", "white-space", "white-space-collapse", "word-break", "overflow-wrap", "hyphens",
    "tab-size", "direction", "writing-mode", "text-orientation", "visibility", "list-style-type",
    "list-style-position", "list-style-image", "quotes", "border-collapse", "border-spacing",
    "caption-side", "empty-cells", "orphans", "widows", "line-break", "text-underline-position",
    "text-underline-offset", "text-decoration-skip-ink", "text-emphasis-color", "text-emphasis-position",
    "text-emphasis-style", "paint-order", "-webkit-text-fill-color", "-webkit-text-stroke-color",
    "-webkit-text-stroke-width", "-webkit-font-smoothing", "-moz-osx-font-smoothing", "image-rendering",
    "color-scheme", "accent-color", "fill", "fill-opacity", "fill-rule", "stroke", "stroke-width",
    "stroke-opacity", "stroke-dasharray", "stroke-dashoffset", "stroke-linecap", "stroke-linejoin",
    "stroke-miterlimit", "marker", "marker-start", "marker-mid", "marker-end", "clip-rule",
    "color-interpolation", "color-interpolation-filters", "shape-rendering", "text-anchor",
    "dominant-baseline", "math-depth", "math-style", "ruby-position", "forced-color-adjust",
    "print-color-adjust", "-webkit-print-color-adjust", "-webkit-locale", "-webkit-rtl-ordering",
    "-webkit-text-security", "-webkit-hyphenate-character", "hyphenate-character", "-webkit-line-break",
    "-webkit-tap-highlight-color", "dynamic-range-limit", "interpolate-size", "text-spacing-trim",
    "text-autospace", "font-language-override",
  ]);
  const KEEP_ATTRS = new Set(["role", "alt", "title", "type", "href", "src", "colspan", "rowspan", "dir",
    "lang", "viewBox", "viewbox", "d", "points", "x", "y", "x1", "y1", "x2", "y2", "cx", "cy", "r", "rx", "ry",
    "width", "height", "transform", "preserveAspectRatio", "preserveaspectratio", "fill", "stroke",
    "stroke-width", "xlink:href", "offset", "stop-color", "stop-opacity", "gradientUnits", "gradientTransform",
    "fill-rule", "clip-rule", "opacity", "placeholder", "value", "checked", "selected", "disabled", "readonly",
    "start", "reversed", "data-testid", "data-test", "data-qa", "name", "for", "open", "label", "span",
    "patternUnits", "patterncontentunits", "maskUnits", "clipPathUnits", "id", "class",
    "text-anchor", "dominant-baseline", "font-size", "font-family", "font-weight", "rows", "cols", "size",
    "multiple", "autocomplete", "inputmode", "aria-label", "aria-hidden", "aria-checked", "aria-selected",
    "aria-expanded", "aria-current", "aria-pressed"]);
  const RENAME = { HTML: "div", BODY: "div" };
  const SVG_NS = "http://www.w3.org/2000/svg";
  const XHTML_NS = "http://www.w3.org/1999/xhtml";

  // ── Default style cache ──────────────────────────────────────────────────
  // Computed inside an isolated shadow root (all: initial) — the same environment the clone is
  // mounted in — so "default" means "what this tag looks like with no author CSS".

  let defaultsHost = null;
  let defaultsScheme = "";
  const defaultsCache = new Map();

  /** The page's colour scheme (`color-scheme` of <html>). Form controls look different in dark pages. */
  function pageScheme() {
    const de = document.documentElement;
    return (de && getComputedStyle(de).colorScheme) || "normal";
  }

  /** Called once per snapshot: defaults follow the page's colour scheme, so a scheme change drops them.
   * Otherwise every native control of a dark page differs from its (light) default, gets explicit borders
   * inlined and loses its native look. */
  let defaultsKey = "";
  function syncDefaultsScheme() {
    const scheme = pageScheme();
    // "light dark" resolves by the preferred scheme, so that is part of the key too.
    const key = `${scheme}|${!!(window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches)}`;
    if (key === defaultsKey) return;
    defaultsCache.clear();
    cleanupDefaults();
    defaultsScheme = scheme;
    defaultsKey = key;
  }

  function defaultsRoot() {
    const scheme = defaultsScheme || "normal";
    if (defaultsHost && defaultsHost.isConnected) return defaultsHost.shadowRoot;
    defaultsHost = document.createElement("palikkashot-defaults");
    defaultsHost.style.cssText = "all:initial;position:absolute;left:-99999px;top:0;width:0;height:0;overflow:hidden;visibility:hidden;" +
      `color-scheme:${/^[a-z ]+$/.test(scheme) ? scheme : "normal"}`;
    const sr = defaultsHost.attachShadow({ mode: "open" });
    (document.documentElement || document).appendChild(defaultsHost);
    return sr;
  }

  // Computed-style property list, shared by all elements of a document (same order everywhere in
  // practice). Values are read once per element into arrays aligned with it: children compare
  // against their parent's array instead of re-reading live CSSStyleDeclarations.
  let PROPS = null;
  let PROP_INDEX = null;
  let PROP_SKIP = null;
  let PROP_INH = null;

  function ensureProps(cs) {
    if (PROPS) return;
    PROPS = Array.from(cs);
    PROP_INDEX = new Map(PROPS.map((p, i) => [p, i]));
    PROP_SKIP = PROPS.map(skipProp);
    PROP_INH = PROPS.map((p) => INHERITED.has(p));
  }

  function aligned(cs) {
    return cs.length === PROPS.length && cs[0] === PROPS[0] && cs[cs.length - 1] === PROPS[PROPS.length - 1];
  }

  /** Values of cs as an array aligned with PROPS (missing properties → undefined). */
  function readVals(cs) {
    ensureProps(cs);
    const n = PROPS.length;
    const vals = new Array(n);
    if (aligned(cs)) {
      for (let i = 0; i < n; i++) vals[i] = PROP_SKIP[i] ? "" : cs.getPropertyValue(PROPS[i]);
    } else {
      for (let i = 0; i < cs.length; i++) {
        const idx = PROP_INDEX.get(cs[i]);
        if (idx !== undefined) vals[idx] = cs.getPropertyValue(cs[i]);
      }
    }
    return vals;
  }

  function defaultStyle(tag, ns) {
    const key = `${ns}|${tag}`;
    if (defaultsCache.has(key)) return defaultsCache.get(key);
    const root = defaultsRoot();
    let probe;
    if (ns === SVG_NS) {
      const svg = document.createElementNS(SVG_NS, "svg");
      probe = tag === "svg" ? svg : svg.appendChild(document.createElementNS(SVG_NS, tag));
      root.appendChild(svg);
    } else {
      probe = document.createElement(tag);
      root.appendChild(probe);
    }
    const vals = readVals(getComputedStyle(probe));
    (probe.ownerSVGElement || probe).remove();
    const plain = key === `${XHTML_NS}|span` ? vals : plainDefaults().vals;
    // Inherited properties the UA stylesheet sets for this tag (font on inputs, weight on <b>, …):
    // inheritance would not reproduce them, so they are compared against the tag default instead.
    const uaSet = PROPS.map((p, i) => PROP_INH[i] && vals[i] !== plain[i]);
    const entry = { vals, uaSet };
    defaultsCache.set(key, entry);
    return entry;
  }

  function plainDefaults() {
    return defaultStyle("span", XHTML_NS);
  }

  function cleanupDefaults() {
    if (defaultsHost) defaultsHost.remove();
    defaultsHost = null;
  }

  function skipProp(p) {
    for (const pre of SKIP_PROP_PREFIX) if (p.startsWith(pre)) return true;
    return false;
  }

  /**
   * Inline-style text for computed values `vals`, diffed against the output tag's defaults and,
   * for inherited properties, against the parent's computed values.
   */
  function styleText(vals, defaults, parentVals, overrides) {
    const parts = [];
    for (let i = 0; i < PROPS.length; i++) {
      if (PROP_SKIP[i]) continue;
      const v = vals[i];
      if (v === undefined) continue;
      const p = PROPS[i];
      if (overrides && p in overrides) continue;
      if (PROP_INH[i] && parentVals && !defaults.uaSet[i]) {
        if (parentVals[i] === v) continue;
      } else if (defaults.vals[i] === v) {
        continue;
      }
      parts.push(`${p}:${v}`);
    }
    if (overrides) for (const [p, v] of Object.entries(overrides)) if (v !== null) parts.push(`${p}:${v}`);
    return parts.join(";");
  }

  function absUrl(u) {
    try { return new URL(u, document.baseURI).href; } catch (_) { return u; }
  }

  function parseContent(content) {
    // Returns { text } or { url } or null for pseudo-element `content` values we can reproduce.
    if (!content || content === "none" || content === "normal") return null;
    const url = /^url\(["']?(.*?)["']?\)$/.exec(content);
    if (url) return { url: absUrl(url[1]) };
    const strings = content.match(/"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'/g);
    if (!strings) return { text: "" };
    const text = strings.map((s) => s.slice(1, -1).replace(/\\([0-9a-fA-F]{1,6})\s?/g,
      (_, hex) => String.fromCodePoint(parseInt(hex, 16))).replace(/\\(.)/g, "$1")).join("");
    return { text };
  }

  // ── Scene ────────────────────────────────────────────────────────────────

  class Scene {
    constructor() {
      this.el = null;            // root element of the clone (a div, document-sized)
      this.width = 0;
      this.height = 0;
      this.viewport = { x: 0, y: 0, w: 0, h: 0 };
      this.background = "#ffffff";
      this.origMap = new Map();  // data-ps-id → live element
      this.liveMap = new Map();  // live element → data-ps-id
      this.patches = [];         // { id, rect } regions that need a photo (iframes, tainted canvas)
      this.fixups = [];          // { id, kind: 'fixed'|'sticky', rect } aligned after mounting
      this.url = location.href;
      this.title = document.title;
      this.fontCss = null;       // filled by collectFontCss()
    }
    orig(id) { return this.origMap.get(id) || null; }
    /** Find the clone element (inside `root`, default this.el) for a data-ps-id. */
    find(id, root = this.el) {
      return root.querySelector(`[data-ps-id="${CSS.escape(id)}"]`);
    }
    /** Map a live element to its clone id (walks up to the nearest cloned ancestor). */
    idForLive(el) {
      for (let e = el; e; e = e.parentElement || (e.getRootNode && e.getRootNode().host) || null) {
        const id = this.liveMap.get(e);
        if (id) return id;
      }
      return null;
    }
  }

  /**
   * Snapshot the whole document. Returns a Scene whose `el` is a document-sized clone.
   * Options:
   *   photo: { dataUrl, scale } — a captureVisibleTab image of the current viewport used to fill
   *          regions that cannot be cloned (cross-origin iframes, tainted canvases, plugins).
   */
  function snapshot(opts = {}) {
    syncDefaultsScheme();
    const scene = new Scene();
    const docEl = document.documentElement;
    const body = document.body;
    const sx = window.scrollX, sy = window.scrollY;
    scene.viewport = { x: sx, y: sy, w: window.innerWidth, h: window.innerHeight };
    scene.width = Math.max(docEl.scrollWidth, body ? body.scrollWidth : 0, window.innerWidth);
    scene.height = Math.max(docEl.scrollHeight, body ? body.scrollHeight : 0, window.innerHeight);

    // Canvas background propagation: html background, else body background, else white.
    const htmlBg = getComputedStyle(docEl).backgroundColor;
    const bodyBg = body ? getComputedStyle(body).backgroundColor : "transparent";
    const transparent = (c) => c === "transparent" || /rgba\([^)]*,\s*0\)$/.test(c);
    let propagatedFromBody = false;
    if (!transparent(htmlBg)) scene.background = htmlBg;
    else if (!transparent(bodyBg)) { scene.background = bodyBg; propagatedFromBody = true; }

    let counter = 0;
    const nextId = () => `n${(counter++).toString(36)}`;

    function cloneTree(src, parentVals, overridesFor) {
      if (src.nodeType === Node.TEXT_NODE) return document.createTextNode(src.nodeValue);
      if (src.nodeType !== Node.ELEMENT_NODE) return null;
      if (SKIP_TAGS.has(src.tagName) && src.namespaceURI === XHTML_NS) return null;
      if (src.id === "palikkashot-host" || src.tagName === "PALIKKASHOT-DEFAULTS") return null;

      const cs = getComputedStyle(src);
      if (cs.display === "none") return null;

      const isSvg = src.namespaceURI === SVG_NS;
      // Custom elements are renamed: creating them would upgrade them and run page code.
      const outTag = isSvg ? src.localName
        : (RENAME[src.tagName] || (src.localName.includes("-") ? (cs.display.startsWith("inline") ? "span" : "div") : src.localName));
      const id = nextId();
      scene.origMap.set(id, src);
      scene.liveMap.set(src, id);

      const overrides = overridesFor ? overridesFor(src, cs) || {} : {};
      const pos = cs.position;
      const tagName = src.tagName;
      const needsRect = pos === "fixed" || pos === "sticky" || tagName === "CANVAS" || tagName === "VIDEO" ||
        tagName === "IFRAME" || tagName === "FRAME" || tagName === "EMBED" || tagName === "OBJECT";
      let docRect = null;
      if (needsRect) {
        const rect = src.getBoundingClientRect();
        docRect = { x: rect.left + sx, y: rect.top + sy, w: rect.width, h: rect.height };
      }

      // position: fixed → absolute at its current place in the document; sticky → relative,
      // corrected after mounting (see alignFixups).
      if (pos === "fixed") {
        overrides.position = "absolute";
        overrides.top = `${docRect.y}px`;
        overrides.left = `${docRect.x}px`;
        overrides.bottom = "auto";
        overrides.right = "auto";
        overrides.margin = "0px";
        scene.fixups.push({ id, kind: "fixed", rect: docRect });
      } else if (pos === "sticky") {
        overrides.position = "relative";
        overrides.top = "0px"; overrides.left = "0px"; overrides.bottom = "auto"; overrides.right = "auto";
        scene.fixups.push({ id, kind: "sticky", rect: docRect });
      }

      // Clones are pictures: scroll offsets are emulated with `translate` on the children (below),
      // so scrollable overflow becomes a plain clip and no scrollbars are painted.
      if (src.tagName !== "HTML" && src.tagName !== "BODY") {
        for (const axis of ["overflow-x", "overflow-y"]) {
          const v = cs.getPropertyValue(axis);
          if (v === "auto" || v === "scroll") overrides[axis] = "hidden";
        }
      }

      // Replaced/unclonable content.
      let el;
      const tag = src.tagName;
      if (!isSvg && (tag === "CANVAS" || tag === "VIDEO")) {
        const dataUrl = rasterize(src);
        if (dataUrl) {
          el = document.createElement("img");
          el.setAttribute("src", dataUrl);
        } else {
          el = document.createElement("div");
          el.setAttribute("data-ps-patch", "1");
          scene.patches.push({ id, rect: docRect });
        }
      } else if (!isSvg && (tag === "IFRAME" || tag === "FRAME" || tag === "EMBED" || tag === "OBJECT")) {
        const inner = sameOriginDoc(src);
        if (inner) {
          el = document.createElement("div");
          el.setAttribute("data-ps-frame", "1");
          const innerRoot = snapshotFrame(inner, nextId, scene);
          if (innerRoot) el.appendChild(innerRoot);
          overrides.overflow = "hidden";
        } else {
          el = document.createElement("div");
          el.setAttribute("data-ps-patch", "1");
          scene.patches.push({ id, rect: docRect });
        }
      } else if (isSvg) {
        el = document.createElementNS(SVG_NS, outTag);
      } else {
        el = document.createElement(outTag);
      }

      // Attributes
      for (const attr of Array.from(src.attributes)) {
        const n = attr.name;
        if (n.startsWith("on") || n === "style" || n === "srcset" || n === "sizes" || n === "loading") continue;
        if (!(KEEP_ATTRS.has(n) || n.startsWith("aria-") || n.startsWith("data-test"))) continue;
        if (el.tagName === "IMG" && n === "src" && el.hasAttribute("src")) continue;
        if (n === "id") { el.setAttribute("data-ps-orig-id", attr.value); continue; }
        if (n === "class") { el.setAttribute("data-ps-class", attr.value); continue; }
        try {
          if (n === "href" || n === "src" || n === "xlink:href") el.setAttribute(n, isSvg && attr.value.startsWith("#") ? attr.value : absUrl(attr.value));
          else el.setAttribute(n, attr.value);
        } catch (_) { /* invalid attribute name for this namespace */ }
      }
      if (tag === "IMG" && !isSvg) {
        const cur = src.currentSrc || src.src;
        if (cur) el.setAttribute("src", absUrl(cur));
      }
      if (tag === "A") el.removeAttribute("href"); // clones are pictures, never links

      // Form state
      if (tag === "INPUT") {
        if (src.type === "checkbox" || src.type === "radio") {
          if (src.checked) el.setAttribute("checked", ""); else el.removeAttribute("checked");
        } else if (src.type !== "file" && src.type !== "password") {
          el.setAttribute("value", src.value);
        } else if (src.type === "password") {
          // Fixed-length mask: never reveal how long the password is.
          el.setAttribute("value", src.value ? "••••••••" : "");
          el.setAttribute("type", "text");
        }
      }

      el.setAttribute("data-ps-id", id);
      const defaults = defaultStyle(isSvg ? outTag : el.localName, isSvg ? SVG_NS : XHTML_NS);
      // html/body are renamed to div: give them block layout explicitly.
      if (RENAME[tag] && !isSvg) {
        overrides.display = cs.display === "inline" ? "block" : cs.display;
        if (tag === "HTML") overrides["background-color"] = "transparent";
        if (tag === "BODY" && propagatedFromBody) overrides["background-color"] = "transparent";
        if (tag === "HTML") { overrides["min-height"] = `${scene.height}px`; overrides.overflow = "visible"; }
      }
      const vals = readVals(cs);
      el.setAttribute("style", styleText(vals, defaults, parentVals, overrides));

      if (tag === "TEXTAREA") {
        el.textContent = src.value;
        return el;
      }
      if (tag === "SELECT") {
        for (const opt of Array.from(src.options)) {
          const o = document.createElement("option");
          o.textContent = opt.textContent;
          if (opt.selected) o.setAttribute("selected", "");
          el.appendChild(o);
        }
        return el;
      }
      if (el.tagName === "IMG" || el.hasAttribute("data-ps-patch") || el.hasAttribute("data-ps-frame")) return el;

      // Pseudo-elements become real spans.
      const before = pseudo(src, "::before", vals);
      if (before) el.appendChild(before);

      // Children: composed tree (open shadow roots and slots are flattened).
      const kids = composedChildren(src);
      for (const child of kids) {
        const c = cloneTree(child, vals, null);
        if (c) el.appendChild(c);
      }

      const after = pseudo(src, "::after", vals);
      if (after) el.appendChild(after);

      // Inner scroll offsets: move the children, since clones never keep scroll positions.
      if ((src.scrollTop || src.scrollLeft) && tag !== "HTML" && tag !== "BODY") {
        const t = `${-src.scrollLeft}px ${-src.scrollTop}px`;
        for (const child of Array.from(el.children)) {
          child.style.setProperty("translate", t);
        }
      }
      return el;
    }

    function pseudo(src, which, parentVals) {
      const pcs = getComputedStyle(src, which);
      const content = parseContent(pcs.content);
      if (!content || pcs.display === "none") return null;
      const span = document.createElement("span");
      span.setAttribute("data-ps-pseudo", which.slice(2));
      const overrides = { content: null };
      if (content.url) {
        overrides["background-image"] = `url("${content.url}")`;
        overrides["background-size"] = "contain";
        overrides["background-repeat"] = "no-repeat";
        if (pcs.display === "inline") overrides.display = "inline-block";
      }
      span.setAttribute("style", styleText(readVals(pcs), defaultStyle("span", XHTML_NS), parentVals, overrides));
      if (content.text) span.textContent = content.text;
      return span;
    }

    const root = document.createElement("div");
    root.setAttribute("data-ps-scene", "1");
    root.setAttribute("style", [
      "position:relative", `width:${scene.width}px`, `height:${scene.height}px`, "overflow:hidden",
      `background-color:${scene.background}`, "contain:paint", "isolation:isolate", "margin:0", "padding:0",
      "display:block", "text-align:left",
      // Native controls are drawn for the page's colour scheme (defaults are computed with it, see defaultsRoot).
      ...(defaultsScheme && defaultsScheme !== "normal" && /^[a-z ]+$/.test(defaultsScheme) ? [`color-scheme:${defaultsScheme}`] : []),
    ].join(";"));
    const htmlClone = cloneTree(docEl, null, null);
    if (htmlClone) root.appendChild(htmlClone);
    scene.el = root;

    if (opts.photo) applyPhotoPatches(scene, opts.photo);
    return scene;
  }

  function snapshotFrame(doc, nextId, scene) {
    // Minimal same-origin iframe support: clone its body with its own computed styles.
    try {
      const win = doc.defaultView;
      const src = doc.body;
      if (!src || !win) return null;
      const walk = (n, parentVals) => {
        if (n.nodeType === Node.TEXT_NODE) return document.createTextNode(n.nodeValue);
        if (n.nodeType !== Node.ELEMENT_NODE || SKIP_TAGS.has(n.tagName)) return null;
        const cs = win.getComputedStyle(n);
        if (cs.display === "none") return null;
        const out = n.namespaceURI === SVG_NS ? document.createElementNS(SVG_NS, n.localName)
          : document.createElement(RENAME[n.tagName] || n.localName);
        const id = nextId();
        scene.origMap.set(id, n);
        scene.liveMap.set(n, id);
        out.setAttribute("data-ps-id", id);
        if (n.tagName === "IMG") out.setAttribute("src", absUrlIn(doc, n.currentSrc || n.src));
        const ns = out.namespaceURI === SVG_NS ? SVG_NS : XHTML_NS;
        const vals = readVals(cs);
        out.setAttribute("style", styleText(vals, defaultStyle(out.localName, ns), parentVals, null));
        for (const c of Array.from(n.childNodes)) {
          const cc = walk(c, vals);
          if (cc) out.appendChild(cc);
        }
        return out;
      };
      return walk(src, null);
    } catch (_) {
      return null;
    }
  }

  function absUrlIn(doc, u) {
    try { return new URL(u, doc.baseURI).href; } catch (_) { return u; }
  }

  function sameOriginDoc(frame) {
    try {
      const d = frame.contentDocument;
      return d && d.body ? d : null;
    } catch (_) {
      return null;
    }
  }

  function rasterize(el) {
    try {
      if (el.tagName === "CANVAS") return el.toDataURL("image/png");
      const c = document.createElement("canvas");
      c.width = el.videoWidth || el.clientWidth;
      c.height = el.videoHeight || el.clientHeight;
      if (!c.width || !c.height) return null;
      c.getContext("2d").drawImage(el, 0, 0, c.width, c.height);
      return c.toDataURL("image/png");
    } catch (_) {
      return null; // tainted
    }
  }

  function composedChildren(el) {
    if (el.shadowRoot) return Array.from(el.shadowRoot.childNodes).flatMap(flattenSlot);
    return Array.from(el.childNodes);
  }

  function flattenSlot(n) {
    if (n.nodeType === Node.ELEMENT_NODE && n.tagName === "SLOT") {
      const assigned = n.assignedNodes({ flatten: true });
      return assigned.length ? assigned : Array.from(n.childNodes);
    }
    return [n];
  }

  /** Fill unclonable regions from a viewport photo (captureVisibleTab), where visible. */
  function applyPhotoPatches(scene, photo) {
    const vp = scene.viewport;
    const scale = photo.scale || window.devicePixelRatio || 1;
    for (const p of scene.patches) {
      const el = scene.find(p.id);
      if (!el) continue;
      const visible = p.rect.x >= vp.x - 1 && p.rect.y >= vp.y - 1 &&
        p.rect.x + p.rect.w <= vp.x + vp.w + 1 && p.rect.y + p.rect.h <= vp.y + vp.h + 1;
      if (visible) {
        el.style.setProperty("background-image", `url("${photo.dataUrl}")`);
        el.style.setProperty("background-size", `${vp.w}px ${vp.h}px`);
        el.style.setProperty("background-position", `${-(p.rect.x - vp.x)}px ${-(p.rect.y - vp.y)}px`);
        el.style.setProperty("background-repeat", "no-repeat");
        el.setAttribute("data-ps-patch", "photo");
      } else {
        el.style.setProperty("background", "repeating-linear-gradient(45deg,#E5E7EB 0 8px,#F3F4F6 8px 16px)");
      }
      void scale;
    }
  }

  /**
   * After the clone is in the DOM (stage or an offscreen host), nudge fixed/sticky elements so
   * their clone rect matches the live rect captured at snapshot time.
   */
  function alignFixups(scene) {
    const base = scene.el.getBoundingClientRect();
    for (const f of scene.fixups) {
      const el = scene.find(f.id);
      if (!el) continue;
      const r = el.getBoundingClientRect();
      const dx = f.rect.x - (r.left - base.left);
      const dy = f.rect.y - (r.top - base.top);
      if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) continue;
      const top = parseFloat(el.style.top) || 0, left = parseFloat(el.style.left) || 0;
      el.style.setProperty("top", `${top + dy}px`);
      el.style.setProperty("left", `${left + dx}px`);
    }
  }

  /** Mount the scene into a hidden offscreen host (for headless rendering without the stage). */
  function mountOffscreen(scene) {
    const host = document.createElement("palikkashot-offscreen");
    host.style.cssText = "all:initial;position:absolute;left:-200000px;top:0;";
    const sr = host.attachShadow({ mode: "open" });
    sr.appendChild(scene.el);
    document.documentElement.appendChild(host);
    alignFixups(scene);
    return () => host.remove();
  }

  // ── Assets ───────────────────────────────────────────────────────────────

  const URL_IN_CSS = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)\s]*))\s*\)/g;

  /** All external asset URLs referenced by a clone (img src, svg image href, CSS url()). */
  function collectAssetUrls(root) {
    const urls = new Set();
    const add = (u) => { if (u && !u.startsWith("data:") && !u.startsWith("#") && !u.startsWith("blob:")) urls.add(u); };
    for (const img of root.querySelectorAll("img[src]")) add(img.getAttribute("src"));
    for (const im of root.querySelectorAll("image")) add(im.getAttribute("href") || im.getAttribute("xlink:href"));
    for (const el of root.querySelectorAll("[style*='url(']")) {
      const s = el.getAttribute("style");
      URL_IN_CSS.lastIndex = 0;
      let m;
      while ((m = URL_IN_CSS.exec(s))) add(m[1] || m[2] || m[3]);
    }
    for (const u of urls) if (u.startsWith("blob:")) urls.delete(u);
    return urls;
  }

  function blobToDataUrl(blob) {
    return new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(String(r.result));
      r.onerror = () => reject(r.error);
      r.readAsDataURL(blob);
    });
  }

  /** Default fetcher: page-context fetch (same-origin or CORS-enabled resources). */
  async function pageFetcher(url) {
    const res = await fetch(url, { credentials: "include" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return blobToDataUrl(await res.blob());
  }

  function fromLoadedImage(url) {
    // Already-decoded same-origin <img> on the page → canvas → data URL (no network).
    for (const img of document.images) {
      if ((img.currentSrc || img.src) === url && img.complete && img.naturalWidth) {
        try {
          const c = document.createElement("canvas");
          c.width = img.naturalWidth; c.height = img.naturalHeight;
          c.getContext("2d").drawImage(img, 0, 0);
          return c.toDataURL("image/png");
        } catch (_) { return null; }
      }
    }
    return null;
  }

  /** Resolve asset URLs to data URLs. Returns Map url → dataUrl (failed ones are absent). */
  async function inlineAssets(urls, fetcher = pageFetcher, cache = new Map()) {
    await Promise.all(Array.from(urls).map(async (u) => {
      if (cache.has(u)) return;
      if (/\.svg(\?|#|$)/i.test(u) === false) {
        const local = fromLoadedImage(u);
        if (local) { cache.set(u, local); return; }
      }
      try { cache.set(u, await fetcher(u)); } catch (_) {
        try { if (fetcher !== pageFetcher) cache.set(u, await pageFetcher(u)); } catch (__) { /* give up */ }
      }
    }));
    return cache;
  }

  /** Rewrite asset URLs inside a (detached) clone subtree using the cache. */
  function rewriteAssets(root, cache) {
    const sub = (u) => cache.get(u) || u;
    for (const img of root.querySelectorAll("img[src]")) img.setAttribute("src", sub(img.getAttribute("src")));
    for (const im of root.querySelectorAll("image")) {
      for (const a of ["href", "xlink:href"]) if (im.hasAttribute(a)) im.setAttribute(a, sub(im.getAttribute(a)));
    }
    for (const el of root.querySelectorAll("[style*='url(']")) {
      const s = el.getAttribute("style");
      el.setAttribute("style", s.replace(URL_IN_CSS, (all, a, b, c) => {
        const u = a || b || c;
        const d = cache.get(u);
        return d ? `url("${d}")` : all;
      }));
    }
    if (root.getAttribute && root.getAttribute("style")) {
      root.setAttribute("style", root.getAttribute("style").replace(URL_IN_CSS, (all, a, b, c) => {
        const d = cache.get(a || b || c);
        return d ? `url("${d}")` : all;
      }));
    }
  }

  /**
   * @font-face CSS for the font families used in the clone, with font files inlined as data URLs
   * (SVG images cannot load external fonts, so the renderer needs them embedded).
   */
  async function collectFontCss(scene, fetcher = pageFetcher) {
    const used = new Set();
    for (const el of [scene.el, ...scene.el.querySelectorAll("[style*='font-family']")]) {
      const ff = el.style && el.style.getPropertyValue("font-family");
      if (ff) for (const f of ff.split(",")) used.add(f.trim().replace(/^["']|["']$/g, "").toLowerCase());
    }
    const rules = [];
    const visit = async (sheet) => {
      let list;
      try { list = sheet.cssRules; } catch (_) {
        if (!sheet.href) return;
        try {
          const text = await (await fetch(sheet.href)).text();
          for (const m of text.matchAll(/@font-face\s*{[^}]*}/g)) rules.push({ css: m[0], base: sheet.href });
        } catch (__) { /* cross-origin sheet without CORS */ }
        return;
      }
      for (const r of Array.from(list)) {
        if (r.type === CSSRule.FONT_FACE_RULE) rules.push({ css: r.cssText, base: sheet.href || document.baseURI });
        else if (r.type === CSSRule.IMPORT_RULE && r.styleSheet) await visit(r.styleSheet);
        else if (r.cssRules) {
          for (const rr of Array.from(r.cssRules)) {
            if (rr.type === CSSRule.FONT_FACE_RULE) rules.push({ css: rr.cssText, base: sheet.href || document.baseURI });
          }
        }
      }
    };
    for (const sheet of Array.from(document.styleSheets)) await visit(sheet);
    const out = [];
    for (const { css, base } of rules) {
      const fam = /font-family:\s*(?:"([^"]+)"|'([^']+)'|([^;]+));/i.exec(css);
      const name = fam ? (fam[1] || fam[2] || fam[3]).trim().toLowerCase() : "";
      if (!used.has(name)) continue;
      let text = css;
      const urls = [...css.matchAll(URL_IN_CSS)].map((m) => m[1] || m[2] || m[3]).filter((u) => !u.startsWith("data:"));
      for (const u of urls) {
        const absolute = new URL(u, base).href;
        try {
          const data = await fetcher(absolute);
          text = text.split(u).join(data);
        } catch (_) { /* leave remote url; the renderer falls back to system fonts */ }
      }
      out.push(text);
    }
    scene.fontCss = out.join("\n");
    return scene.fontCss;
  }

  PS.snapshot = {
    Scene,
    snapshot,
    alignFixups,
    mountOffscreen,
    collectAssetUrls,
    inlineAssets,
    rewriteAssets,
    collectFontCss,
    pageFetcher,
    blobToDataUrl,
    cleanupDefaults,
  };
})((globalThis.Palikkashot = globalThis.Palikkashot || {}));
