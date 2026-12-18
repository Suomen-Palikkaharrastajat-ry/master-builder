/* Palikkashot engine — anchor: describe a live element robustly and find it again later.
 *
 * Anchors make screenshots regenerable: annotations and filter targets remember *which element*
 * they belong to (not just pixel positions), so a recipe replayed after a UI change still puts the
 * callout on the Save button even if the button moved.
 */
"use strict";

(function (PS) {
  const TEST_ATTRS = ["data-testid", "data-test", "data-qa", "data-cy"];

  function accessibleName(el) {
    const label = el.getAttribute("aria-label") || el.getAttribute("alt") || el.getAttribute("title");
    if (label) return label.trim().slice(0, 80);
    const labelledBy = el.getAttribute("aria-labelledby");
    if (labelledBy) {
      const t = labelledBy.split(/\s+/).map((id) => document.getElementById(id)?.textContent || "").join(" ").trim();
      if (t) return t.slice(0, 80);
    }
    if (el.labels && el.labels.length) return el.labels[0].textContent.trim().replace(/\s+/g, " ").slice(0, 80);
    return (el.textContent || "").trim().replace(/\s+/g, " ").slice(0, 80);
  }

  function implicitRole(el) {
    const explicit = el.getAttribute("role");
    if (explicit) return explicit;
    const tag = el.tagName.toLowerCase();
    if (tag === "button") return "button";
    if (tag === "a" && el.hasAttribute("href")) return "link";
    if (/^h[1-6]$/.test(tag)) return "heading";
    if (tag === "input") {
      const t = (el.getAttribute("type") || "text").toLowerCase();
      if (t === "checkbox" || t === "radio") return t;
      if (t === "submit" || t === "button") return "button";
      return "textbox";
    }
    if (tag === "textarea") return "textbox";
    if (tag === "select") return "combobox";
    if (tag === "img") return "img";
    if (tag === "nav") return "navigation";
    if (tag === "main") return "main";
    return null;
  }

  function cssPath(el) {
    const parts = [];
    for (let e = el; e && e.nodeType === 1 && e !== document.documentElement; e = e.parentElement) {
      if (e.id && document.querySelectorAll(`#${CSS.escape(e.id)}`).length === 1) {
        parts.unshift(`#${CSS.escape(e.id)}`);
        break;
      }
      const tag = e.tagName.toLowerCase();
      const sibs = e.parentElement ? Array.from(e.parentElement.children).filter((c) => c.tagName === e.tagName) : [];
      parts.unshift(sibs.length > 1 ? `${tag}:nth-of-type(${sibs.indexOf(e) + 1})` : tag);
    }
    return parts.join(" > ");
  }

  /** Describe a live element: several independent ways to find it again. */
  function describe(el) {
    const d = { tag: el.tagName.toLowerCase() };
    if (el.id) d.id = el.id;
    for (const a of TEST_ATTRS) if (el.hasAttribute(a)) { d.testAttr = a; d.testId = el.getAttribute(a); break; }
    const role = implicitRole(el);
    if (role) d.role = role;
    const name = accessibleName(el);
    if (name) d.name = name;
    d.css = cssPath(el);
    return d;
  }

  function unique(list) {
    return list.length === 1 ? list[0] : null;
  }

  /**
   * Find the element an anchor describes, strategies from most to least stable, and say which one matched:
   * { el, via } with via "testId" | "id" | "role+name" | "names" | "css" | "name" (null when not found).
   * opts.names maps a recorded accessible name to a translated one ("Save" → "Tallenna"): tried after the
   * recorded name, before the CSS path.
   */
  function isRendered(el) {
    if (!el.getClientRects().length) return false;
    const cs = getComputedStyle(el);
    return cs.visibility !== "hidden" && cs.visibility !== "collapse";
  }

  function pickBest(hits, ref) {
    if (hits.length <= 1) return hits[0] || null;
    const shown = hits.filter(isRendered);
    const pool = shown.length ? shown : hits;
    if (!ref || pool.length === 1) return pool[0];
    const dist = (el) => {
      const r = docRect(el);
      return Math.hypot(r.x + r.w / 2 - (ref.x + ref.w / 2), r.y + r.h / 2 - (ref.y + ref.h / 2));
    };
    return pool.reduce((best, el) => (dist(el) < dist(best) ? el : best));
  }

  function resolveWith(d, opts = {}, root = document) {
    const none = { el: null, via: null };
    if (!d) return none;
    const names = opts.names || null;
    const translated = names && d.name && Object.prototype.hasOwnProperty.call(names, d.name) && typeof names[d.name] === "string"
      ? names[d.name] : null;
    // Several elements can share a role and name (a "Sign up" link per route or card). Prefer rendered
    // ones, then the one nearest to where the element was recorded (opts.ref), then document order.
    const byName = (name, withRole) => pickBest(Array.from(root.querySelectorAll(d.tag))
      .filter((e) => (!withRole || implicitRole(e) === d.role) && accessibleName(e) === name), opts.ref);
    try {
      if (d.testId) {
        const hit = unique(Array.from(root.querySelectorAll(`[${d.testAttr}="${CSS.escape(d.testId)}"]`)));
        if (hit) return { el: hit, via: "testId" };
      }
      if (d.id) {
        const hit = root.getElementById ? root.getElementById(d.id) : root.querySelector(`#${CSS.escape(d.id)}`);
        if (hit) return { el: hit, via: "id" };
      }
      if (d.role && d.name) {
        const hit = byName(d.name, true);
        if (hit) return { el: hit, via: "role+name" };
        if (translated) {
          const t = byName(translated, true);
          if (t) return { el: t, via: "names" };
        }
      }
      if (d.css) {
        const hit = root.querySelector(d.css);
        if (hit && hit.tagName.toLowerCase() === d.tag) return { el: hit, via: "css" };
      }
      if (d.name) {
        const hit = byName(d.name, false);
        if (hit) return { el: hit, via: "name" };
        if (translated) {
          const t = byName(translated, false);
          if (t) return { el: t, via: "names" };
        }
      }
    } catch (_) { /* invalid selector from an old recipe */ }
    return none;
  }

  /** Find the element an anchor describes (see resolveWith). */
  function resolve(d, root = document) {
    return resolveWith(d, {}, root).el;
  }

  /** Document-coordinate rect of a live element. */
  function docRect(el) {
    const r = el.getBoundingClientRect();
    return { x: r.left + window.scrollX, y: r.top + window.scrollY, w: r.width, h: r.height };
  }

  /** Attach an anchor to an annotation. mode 'wrap' keeps edge offsets; 'pin' keeps a point offset. */
  function attach(a, el, mode) {
    const ref = docRect(el);
    return { ...a, anchor: { target: describe(el), ref, mode: mode || (isBoxType(a) ? "wrap" : "pin") } };
  }

  function isBoxType(a) {
    return ["rect", "ellipse", "highlight", "redact", "spotlight"].includes(a.type);
  }

  /** Move/resize an anchored annotation so it fits the element's new rect. */
  function reanchor(a, rect) {
    if (!a.anchor || !a.anchor.ref) return a;
    const ref = a.anchor.ref;
    if (a.type === "inset" && a.anchor.mode === "wrap") {
      // The source wraps the element; the bubble keeps its offset from the source's top-left corner.
      const left = a.sx - ref.x, top = a.sy - ref.y;
      const right = (a.sx + a.sw) - (ref.x + ref.w), bottom = (a.sy + a.sh) - (ref.y + ref.h);
      const sx = rect.x + left, sy = rect.y + top;
      let sw = Math.max(8, rect.w + right - left), sh = Math.max(8, rect.h + bottom - top);
      if (a.shape === "circle") sw = sh = Math.max(sw, sh);
      return { ...a, sx, sy, sw, sh, x: a.x + (sx - a.sx), y: a.y + (sy - a.sy), anchor: { ...a.anchor, ref: rect } };
    }
    if (a.anchor.mode === "wrap" && isBoxType(a)) {
      const left = a.x - ref.x, top = a.y - ref.y;
      const right = (a.x + a.w) - (ref.x + ref.w), bottom = (a.y + a.h) - (ref.y + ref.h);
      return {
        ...a, x: rect.x + left, y: rect.y + top,
        w: Math.max(4, rect.w + right - left), h: Math.max(4, rect.h + bottom - top),
        anchor: { ...a.anchor, ref: rect },
      };
    }
    const moved = PS.annotations.translate(a, rect.x - ref.x, rect.y - ref.y);
    return { ...moved, anchor: { ...a.anchor, ref: rect } };
  }

  const CLEAR_MARGIN = 4; // px kept free between a frame and a neighbour (text ink can overhang its box)

  /**
   * Padding around `el` that never reaches into a neighbour: per side, the requested `pad`, reduced to the
   * gap to the nearest visible element on that side (minus CLEAR_MARGIN). Neighbours are elements in
   * `opts.root` (default: the document body) that are neither ancestors nor descendants of `el`; elements in
   * `opts.skip` (and their subtrees), invisible and empty boxes, and boxes that overlap `el` itself are
   * ignored. Uses client rects only, so it works on the live page and on the stage's clone alike.
   * Returns { top, right, bottom, left }.
   */
  function clearPad(el, pad, opts = {}) {
    const out = { top: pad, right: pad, bottom: pad, left: pad };
    if (!(pad > 0)) return { top: 0, right: 0, bottom: 0, left: 0 };
    const root = opts.root || el.ownerDocument.body;
    const skip = (opts.skip || []).filter(Boolean);
    const win = el.ownerDocument.defaultView;
    const t = el.getBoundingClientRect();
    const r = { x: t.left, y: t.top, w: t.width, h: t.height };
    const boxes = [];
    for (const other of root.querySelectorAll("*")) {
      if (other === el || other.contains(el) || el.contains(other)) continue;
      if (other.id === "palikkashot-host" || skip.some((s) => s === other || s.contains(other))) continue;
      const b = other.getBoundingClientRect();
      if (b.width < 1 || b.height < 1) continue;
      const cs = win.getComputedStyle(other);
      if (cs.visibility === "hidden" || cs.visibility === "collapse" || Number(cs.opacity) === 0) continue;
      boxes.push({ x: b.left, y: b.top, w: b.width, h: b.height });
    }
    const gap = (g) => Math.max(0, Math.floor(g - CLEAR_MARGIN));
    // Two passes: a shrink on one side can free up a diagonal neighbour on another.
    for (let pass = 0; pass < 2; pass++) {
      for (const b of boxes) {
        const e = { x: r.x - out.left, y: r.y - out.top, w: r.w + out.left + out.right, h: r.h + out.top + out.bottom };
        if (!PS.rectsIntersect(b, e) || PS.rectsIntersect(b, r)) continue;
        const above = b.y + b.h <= r.y + 0.5, below = b.y >= r.y + r.h - 0.5;
        const leftOf = b.x + b.w <= r.x + 0.5, rightOf = b.x >= r.x + r.w - 0.5;
        const vGap = above ? r.y - (b.y + b.h) : below ? b.y - (r.y + r.h) : null;
        const hGap = leftOf ? r.x - (b.x + b.w) : rightOf ? b.x - (r.x + r.w) : null;
        // Diagonal neighbours: shrink whichever side loses less.
        const useV = vGap !== null && (hGap === null || vGap >= hGap);
        if (useV) {
          if (above) out.top = Math.min(out.top, gap(vGap)); else out.bottom = Math.min(out.bottom, gap(vGap));
        } else if (hGap !== null) {
          if (leftOf) out.left = Math.min(out.left, gap(hGap)); else out.right = Math.min(out.right, gap(hGap));
        }
      }
    }
    return out;
  }

  /** `rect` grown by per-side padding ({ top, right, bottom, left }). */
  function padSides(rect, p) {
    return { x: rect.x - p.left, y: rect.y - p.top, w: rect.w + p.left + p.right, h: rect.h + p.top + p.bottom };
  }

  PS.anchor = { describe, resolve, resolveWith, attach, reanchor, docRect, accessibleName, implicitRole, cssPath, clearPad, padSides };
})((globalThis.Palikkashot = globalThis.Palikkashot || {}));
