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

  /** Find the element an anchor describes. Strategies from most to least stable. */
  function resolve(d, root = document) {
    if (!d) return null;
    try {
      if (d.testId) {
        const hit = unique(Array.from(root.querySelectorAll(`[${d.testAttr}="${CSS.escape(d.testId)}"]`)));
        if (hit) return hit;
      }
      if (d.id) {
        const hit = root.getElementById ? root.getElementById(d.id) : root.querySelector(`#${CSS.escape(d.id)}`);
        if (hit) return hit;
      }
      if (d.role && d.name) {
        const hits = Array.from(root.querySelectorAll(d.tag)).filter((e) => implicitRole(e) === d.role && accessibleName(e) === d.name);
        if (hits.length >= 1) return hits[0];
      }
      if (d.css) {
        const hit = root.querySelector(d.css);
        if (hit && hit.tagName.toLowerCase() === d.tag) return hit;
      }
      if (d.name) {
        const hits = Array.from(root.querySelectorAll(d.tag)).filter((e) => accessibleName(e) === d.name);
        if (hits.length) return hits[0];
      }
    } catch (_) { /* invalid selector from an old recipe */ }
    return null;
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

  PS.anchor = { describe, resolve, attach, reanchor, docRect, accessibleName, implicitRole, cssPath };
})((globalThis.Palikkashot = globalThis.Palikkashot || {}));
