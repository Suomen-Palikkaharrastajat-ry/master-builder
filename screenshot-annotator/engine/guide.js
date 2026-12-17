/* Palikkashot engine — guide: step-by-step guides recorded from clicks.
 *
 * Instruction text ("Click **Save**") from an element's role and accessible name, the automatic frame
 * for a step (the clicked element's nearest meaningful container), the step marker callout, numbering,
 * file names and the guide's Markdown. No extension APIs. `actionFor` and `meaningfulTarget` read the
 * live DOM; everything else is plain data in, plain data out.
 *
 * Privacy: `actionFor` never reads a field's value. Instructions never contain typed text.
 */
"use strict";

(function (PS) {
  const NAME_MAX = 60;
  const MARKER_R = 28;
  const MARKER_GAP = 6;
  const FRAME_PAD = 16;
  const MIN_FRAME = { w: 120, h: 60 };
  const MAX_VIEWPORT_SHARE = 0.85;

  const CLICK_ROLES = new Set(["button", "link", "tab", "menuitem", "menuitemcheckbox", "menuitemradio", "option",
    "checkbox", "radio", "switch", "combobox", "treeitem", "textbox", "searchbox", "slider", "spinbutton"]);
  const CHOOSE_ROLES = new Set(["menuitem", "menuitemcheckbox", "menuitemradio", "option", "treeitem"]);
  const TEXT_INPUTS = new Set(["text", "email", "search", "tel", "url", "password", "number", "date", "time",
    "datetime-local", "month", "week", "color", "range", ""]);
  const CONTAINER_TAGS = new Set(["FORM", "FIELDSET", "SECTION", "ARTICLE", "NAV", "ASIDE", "HEADER", "FOOTER", "TABLE", "UL", "OL"]);
  const CONTAINER_ROLES = new Set(["region", "toolbar", "menu", "menubar", "listbox", "tabpanel", "navigation", "group",
    "form", "list", "grid", "tree", "tablist"]);
  const SENSITIVE_NAME = /pass(word|wd|code)?|pin\b|secret|token|otp|cvv|cvc|iban|card.?number/i;
  const SENSITIVE_AUTOCOMPLETE = /(^|\s)(cc-[a-z-]+|one-time-code|current-password|new-password)(\s|$)/i;

  // ── Names ──────────────────────────────────────────────────────────────

  function cleanName(name) {
    let s = String(name == null ? "" : name).replace(/\s+/g, " ").trim();
    s = s.replace(/\s*[:*]+$/, "").trim();
    if (s.length > NAME_MAX) s = `${s.slice(0, NAME_MAX - 1).trimEnd()}…`;
    return s;
  }

  function mdEscape(s) {
    return String(s).replace(/[\\`*_[\]<>]/g, "\\$&");
  }

  function humanize(s) {
    return String(s || "").replace(/[_-]+/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2").trim();
  }

  /** Text of a <label> without the form controls inside it (a wrapped <select> lists all its options). */
  function labelText(label) {
    const copy = label.cloneNode(true);
    for (const c of copy.querySelectorAll("input, select, textarea, button, option, datalist")) c.remove();
    return copy.textContent || "";
  }

  /** Accessible-ish name of a control. Never reads a field's value. */
  function controlName(el) {
    const aria = el.getAttribute("aria-label");
    if (aria && aria.trim()) return cleanName(aria);
    const by = el.getAttribute("aria-labelledby");
    if (by) {
      const t = by.split(/\s+/).map((id) => {
        const ref = document.getElementById(id);
        return ref ? labelText(ref) : "";
      }).join(" ");
      if (t.trim()) return cleanName(t);
    }
    const tag = el.tagName;
    if ((tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA" || tag === "BUTTON") && el.labels && el.labels.length) {
      const t = labelText(el.labels[0]);
      if (t.trim()) return cleanName(t);
    }
    if (tag === "INPUT" && /^(submit|button|reset)$/i.test(el.type)) {
      // The caption of a push button is its value attribute (not user data).
      const v = el.getAttribute("value");
      if (v && v.trim()) return cleanName(v);
    }
    if (tag !== "INPUT" && tag !== "SELECT" && tag !== "TEXTAREA") {
      const text = (el.textContent || "").trim();
      if (text) return cleanName(text);
      const img = el.querySelector && el.querySelector("img[alt], [aria-label]");
      if (img) return cleanName(img.getAttribute("alt") || img.getAttribute("aria-label"));
    }
    const other = el.getAttribute("title") || el.getAttribute("alt") || el.getAttribute("placeholder");
    if (other && other.trim()) return cleanName(other);
    if (el.getAttribute("name")) return cleanName(humanize(el.getAttribute("name")));
    return "";
  }

  // ── Targets and actions (live DOM) ─────────────────────────────────────

  function isTextField(el) {
    if (!el || el.nodeType !== 1) return false;
    if (el.tagName === "TEXTAREA") return true;
    if (el.tagName === "INPUT") return TEXT_INPUTS.has((el.getAttribute("type") || "").toLowerCase());
    return el.isContentEditable === true;
  }

  /** Fields whose step comes from `change` (typing, choosing an option), not from the click. */
  function isField(el) {
    return !!el && (el.tagName === "SELECT" || isTextField(el));
  }

  function isSensitive(el) {
    if (!el || el.nodeType !== 1) return false;
    if (el.tagName === "INPUT" && (el.getAttribute("type") || "").toLowerCase() === "password") return true;
    if (SENSITIVE_AUTOCOMPLETE.test(el.getAttribute("autocomplete") || "")) return true;
    return SENSITIVE_NAME.test(`${el.getAttribute("name") || ""} ${el.id || ""}`);
  }

  function roleOf(el) {
    if (el.tagName === "SUMMARY") return "disclosure";
    const r = PS.anchor.implicitRole(el);
    if (r === "checkbox" && el.getAttribute("role") === "switch") return "switch";
    if (r) return r.split(/\s+/)[0];
    if (el.tagName === "INPUT" && (el.type === "reset" || el.type === "image")) return "button";
    if (el.isContentEditable) return "textbox";
    return null;
  }

  function isMeaningful(el) {
    if (!el || el.nodeType !== 1) return false;
    const tag = el.tagName;
    if (tag === "BUTTON" || tag === "SELECT" || tag === "TEXTAREA" || tag === "SUMMARY") return true;
    if (tag === "INPUT") return (el.getAttribute("type") || "").toLowerCase() !== "hidden";
    if (tag === "A" && el.hasAttribute("href")) return true;
    const role = el.getAttribute("role");
    if (role && CLICK_ROLES.has(role.split(/\s+/)[0])) return true;
    if (el.isContentEditable && (!el.parentElement || !el.parentElement.isContentEditable)) return true;
    const ti = el.getAttribute("tabindex");
    return ti !== null && ti !== "" && Number(ti) >= 0 && tag !== "BODY" && tag !== "HTML";
  }

  /** The interactive element a click on `node` is about, or null for plain content. */
  function meaningfulTarget(node) {
    let el = node && node.nodeType === 1 ? node : node && node.parentElement;
    for (; el && el.nodeType === 1; el = el.parentElement || (el.getRootNode && el.getRootNode().host) || null) {
      if (el.tagName === "HTML" || el.tagName === "BODY") return null;
      if (el.tagName === "LABEL") {
        if (el.control) return el.control;
        continue;
      }
      if (isMeaningful(el)) return el;
    }
    return null;
  }

  /**
   * Describe what the user did with `el`. kind: "click" | "change".
   * For clicks, `opts.checked` is the state after the click (the caller knows whether it already toggled)
   * and `opts.expanded` the disclosure state before it.
   */
  function actionFor(el, kind, opts = {}) {
    const role = el.tagName === "SELECT" ? "combobox" : (isTextField(el) ? (roleOf(el) === "searchbox" ? "searchbox" : "textbox") : roleOf(el));
    const action = { kind, role, tag: el.tagName.toLowerCase(), name: controlName(el), sensitive: isSensitive(el) };
    if (role === "checkbox" || role === "switch" || role === "radio") {
      action.checked = opts.checked !== undefined ? !!opts.checked
        : el.tagName === "INPUT" ? !!el.checked : el.getAttribute("aria-checked") === "true";
    }
    if (role === "disclosure") {
      const details = el.parentElement;
      action.expanded = opts.expanded !== undefined ? !!opts.expanded : !!(details && details.open);
    }
    if (el.tagName === "SELECT" && !action.sensitive) {
      const opt = el.selectedOptions && el.selectedOptions[0];
      const text = opt ? cleanName(opt.label || opt.textContent) : "";
      if (text) action.optionText = text;
    }
    return action;
  }

  /** Draft instruction (Markdown) for an action. Never includes a typed value. */
  function instruction(action) {
    const a = action || {};
    const name = cleanName(a.name);
    const b = (s) => `**${mdEscape(cleanName(s))}**`;
    const role = a.role || null;
    if (a.kind === "change" && (role === "textbox" || role === "searchbox" || a.sensitive)) {
      if (a.sensitive) return name ? `Enter your password in ${b(name)}` : "Enter your password";
      return name ? `Type in ${b(name)}` : "Type in the highlighted field";
    }
    if (role === "combobox" || role === "listbox") {
      if (a.optionText && name) return `Select ${b(a.optionText)} in ${b(name)}`;
      if (a.optionText) return `Select ${b(a.optionText)}`;
      return name ? `Select ${b(name)}` : "Select the highlighted field";
    }
    if (!name) return role === "button" ? "Click the highlighted button" : "Click the highlighted element";
    switch (role) {
      case "link": return `Open ${b(name)}`;
      case "tab": return `Select the ${b(name)} tab`;
      case "checkbox": return `${a.checked === false ? "Uncheck" : "Check"} ${b(name)}`;
      case "switch": return `Turn ${a.checked === false ? "off" : "on"} ${b(name)}`;
      case "radio": return `Select ${b(name)}`;
      case "disclosure": return `${a.expanded ? "Collapse" : "Expand"} ${b(name)}`;
      default:
        if (CHOOSE_ROLES.has(role)) return `Choose ${b(name)}`;
        return `Click ${b(name)}`;
    }
  }

  // ── Frame and marker (pure) ────────────────────────────────────────────

  /** Candidate frames around a live element, nearest first: [{ kind: 'dialog'|'container', rect }]. */
  function frameCandidates(el) {
    const out = [];
    for (let e = el.parentElement; e && e.tagName !== "BODY" && e.tagName !== "HTML"; e = e.parentElement) {
      const role = (e.getAttribute("role") || "").split(/\s+/)[0];
      const dialog = e.tagName === "DIALOG" || role === "dialog" || role === "alertdialog" || e.getAttribute("aria-modal") === "true";
      let container = CONTAINER_TAGS.has(e.tagName) || CONTAINER_ROLES.has(role);
      if (!dialog && !container) {
        const cs = getComputedStyle(e);
        const bg = cs.backgroundColor;
        const filled = bg && bg !== "transparent" && !/rgba\([^)]*,\s*0\)$/.test(bg);
        const edged = cs.boxShadow !== "none" || parseFloat(cs.borderTopWidth) > 0 || parseFloat(cs.borderLeftWidth) > 0;
        container = filled && edged;
      }
      if (dialog || container) out.push({ kind: dialog ? "dialog" : "container", rect: PS.anchor.docRect(e) });
    }
    return out;
  }

  /**
   * Frame for a step. Nearest dialog wins; otherwise the nearest container of at least 120×60. Padded,
   * clamped to the document. Falls back to the viewport when nothing fits, when the frame would cover
   * more than 85% of the viewport, for fixed targets outside a dialog, or in 'viewport' mode.
   */
  function autoFrame(target, candidates, viewport, doc, opts = {}) {
    const vp = { x: viewport.x, y: viewport.y, w: viewport.w, h: viewport.h };
    if (opts.mode === "viewport") return vp;
    const list = candidates || [];
    const contains = (r) => r.x <= target.x + 1 && r.y <= target.y + 1 &&
      r.x + r.w >= target.x + target.w - 1 && r.y + r.h >= target.y + target.h - 1;
    // Dialogs are usually fixed themselves; other fixed targets (toolbars, buttons) get the viewport.
    const pick = list.find((c) => c.kind === "dialog" && contains(c.rect)) ||
      (opts.fixed ? null : list.find((c) => c.rect.w >= MIN_FRAME.w && c.rect.h >= MIN_FRAME.h && contains(c.rect)));
    if (!pick) return vp;
    const r = PS.padRect(pick.rect, FRAME_PAD);
    const x1 = Math.max(0, Math.round(r.x)), y1 = Math.max(0, Math.round(r.y));
    const x2 = Math.min(doc.w, Math.round(r.x + r.w)), y2 = Math.min(doc.h, Math.round(r.y + r.h));
    const f = { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
    if (f.w * f.h > MAX_VIEWPORT_SHARE * vp.w * vp.h) return vp;
    return f;
  }

  /** The step marker: a callout left of the target (or on its top-left corner), kept inside the frame. */
  function markerFor(target, frame, number, opts = {}) {
    const r = opts.r || MARKER_R;
    const bw = r * PS.annotations.BRICK_W_RATIO;
    let cx = target.x - MARKER_GAP - bw / 2;
    let cy = target.y + target.h / 2;
    if (cx - bw / 2 < frame.x) { cx = target.x; cy = target.y; }
    cx = PS.clamp(cx, frame.x + bw / 2, Math.max(frame.x + bw / 2, frame.x + frame.w - bw / 2));
    cy = PS.clamp(cy, frame.y + r / 2, Math.max(frame.y + r / 2, frame.y + frame.h - r / 2));
    return { type: "callout", cx, cy, r, color: opts.color || "#F2705E", number };
  }

  // ── Numbering, files, Markdown ─────────────────────────────────────────

  function letters(i) {
    let s = "";
    let n = i;
    do { s = String.fromCharCode(97 + (n % 26)) + s; n = Math.floor(n / 26) - 1; } while (n >= 0);
    return s;
  }

  /** Display numbers for a step: its marker shows n, other callouts n + a, b, c… in drawing order. */
  function numbered(annotations, markerId, n) {
    let extra = 0;
    return (annotations || []).map((a) => {
      if (a.type !== "callout") return a;
      if (a.id === markerId) return { ...a, number: n };
      return { ...a, number: `${n}${letters(extra++)}` };
    });
  }

  function fileName(n, total, ext = "png") {
    return `step-${String(n).padStart(total > 99 ? 3 : 2, "0")}.${ext}`;
  }

  function altText(md) {
    return PS.legend.plain(md).replace(/[[\]]/g, "\\$&");
  }

  /** guide: { title, steps: [{ instruction, image, legend: [{ number, label }] }] } → Markdown. */
  function markdown(guide) {
    let out = `# ${String(guide.title || "Guide").replace(/\s+/g, " ").trim()}\n`;
    guide.steps.forEach((s, i) => {
      out += `\n${i + 1}. ${s.instruction.replace(/\s+/g, " ").trim()}\n\n   ![${altText(s.instruction)}](${s.image})\n`;
      if (s.legend && s.legend.length) {
        out += "\n" + s.legend.map((it) => `   - **${it.number}** ${String(it.label).replace(/\s+/g, " ").trim()}`).join("\n") + "\n";
      }
    });
    return out;
  }

  PS.guide = {
    cleanName, mdEscape, controlName, isField, isTextField, isSensitive, meaningfulTarget, actionFor, instruction,
    frameCandidates, autoFrame, markerFor, numbered, fileName, altText, markdown,
  };
})((globalThis.Palikkashot = globalThis.Palikkashot || {}));
