/* Palikkashot UI — 16×16 stroke icons (currentColor). */
"use strict";

(function (PS) {
  const I = {
    grip: '<circle cx="6" cy="4" r="1"/><circle cx="10" cy="4" r="1"/><circle cx="6" cy="8" r="1"/><circle cx="10" cy="8" r="1"/><circle cx="6" cy="12" r="1"/><circle cx="10" cy="12" r="1"/>',
    select: '<path d="M3 2l9 5-4 1.2L6.5 13z"/>',
    rect: '<rect x="2" y="3.5" width="12" height="9" rx="1"/>',
    ellipse: '<ellipse cx="8" cy="8" rx="6" ry="4.6"/>',
    arrow: '<path d="M2.5 13.5L13 3M7 3h6v6"/>',
    text: '<path d="M3 3.5h10M8 3.5v9.5M6 13h4"/>',
    callout: '<rect x="2" y="5" width="12" height="8.5" rx="1"/><rect x="3.6" y="2.6" width="3.3" height="2.4"/><rect x="9.1" y="2.6" width="3.3" height="2.4"/>',
    highlight: '<path d="M2 13.5h12"/><path d="M4.5 11l1-3.5 5.5-5.5 2.5 2.5-5.5 5.5z"/>',
    spotlight: '<circle cx="8" cy="8" r="3.2"/><path d="M8 1.5v1.6M8 12.9v1.6M1.5 8h1.6M12.9 8h1.6M3.4 3.4l1.1 1.1M11.5 11.5l1.1 1.1M3.4 12.6l1.1-1.1M11.5 4.5l1.1-1.1"/>',
    redact: '<rect x="2" y="4" width="12" height="8" rx="1" fill="currentColor" fill-opacity=".35"/><path d="M4 8h8"/>',
    anonymize: '<circle cx="8" cy="5.5" r="2.7"/><path d="M3 14c.7-3 2.7-4.5 5-4.5s4.3 1.5 5 4.5"/><path d="M2 2l12 12"/>',
    scan: '<circle cx="7" cy="7" r="4.3"/><path d="M10.2 10.2L14 14"/><path d="M5.2 7h3.6"/>',
    simplify: '<rect x="2" y="2.5" width="12" height="11" rx="1.2"/><path d="M4.5 5.5h4M4.5 8h7M4.5 10.5h5.5"/>',
    keep: '<path d="M8 1.8l1.8 3.8 4.1.5-3 2.8.8 4.1L8 11 4.3 13l.8-4.1-3-2.8 4.1-.5z"/>',
    hide: '<path d="M1.8 8s2.3-4.3 6.2-4.3S14.2 8 14.2 8s-2.3 4.3-6.2 4.3S1.8 8 1.8 8z"/><circle cx="8" cy="8" r="1.8"/><path d="M2.5 13.5l11-11"/>',
    edit: '<path d="M10.5 2.5l3 3-7.5 7.5H3v-3z"/><path d="M9 4l3 3"/>',
    undo: '<path d="M4 6.5h6a3.5 3.5 0 010 7H7"/><path d="M6.5 3.5L3.5 6.5l3 3"/>',
    redo: '<path d="M12 6.5H6a3.5 3.5 0 000 7h3"/><path d="M9.5 3.5l3 3-3 3"/>',
    frame: '<path d="M4 1.5v10.5h10.5M1.5 4H12v10.5"/>',
    copy: '<rect x="5" y="5" width="9" height="9" rx="1.2"/><path d="M11 5V3a1 1 0 00-1-1H3a1 1 0 00-1 1v7a1 1 0 001 1h2"/>',
    save: '<path d="M8 2v8.5M4.5 7L8 10.5 11.5 7"/><path d="M2.5 12v1.5h11V12"/>',
    retake: '<path d="M13.5 8A5.5 5.5 0 113 5"/><path d="M2.5 1.8V5.3H6"/>',
    help: '<circle cx="8" cy="8" r="6.2"/><path d="M6.2 6.2a1.9 1.9 0 113 1.5c-.8.5-1.2.9-1.2 1.8"/><circle cx="8" cy="11.6" r=".4" fill="currentColor"/>',
    close: '<path d="M3.5 3.5l9 9M12.5 3.5l-9 9"/>',
    chevron: '<path d="M4.5 6.5L8 10l3.5-3.5"/>',
    guide: '<path d="M6 3.5h8M6 8h8M6 12.5h8"/><circle cx="2.8" cy="3.5" r=".9"/><circle cx="2.8" cy="8" r=".9"/><circle cx="2.8" cy="12.5" r=".9"/>',
    inset: '<rect x="1.5" y="9" width="5" height="5" rx=".6"/><circle cx="10.5" cy="5.5" r="4"/><path d="M6.5 9L7.7 8.3M5 9l2.4-2.6"/>',
    presets: '<path d="M2.5 4h11M2.5 8h11M2.5 12h11"/><circle cx="5.5" cy="4" r="1.3" fill="currentColor"/><circle cx="10.5" cy="8" r="1.3" fill="currentColor"/><circle cx="7" cy="12" r="1.3" fill="currentColor"/>',
    record: '<circle cx="8" cy="8" r="5.5"/><circle cx="8" cy="8" r="2.5" fill="currentColor"/>',
  };

  function icon(name) {
    return `<svg viewBox="0 0 16 16" aria-hidden="true">${I[name] || ""}</svg>`;
  }

  PS.icons = { icon, names: Object.keys(I) };
})((globalThis.Palikkashot = globalThis.Palikkashot || {}));
