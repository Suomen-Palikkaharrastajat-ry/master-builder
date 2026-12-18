/* Palikkashot UI — stage styles (one shadow-root stylesheet).
 *
 * Never use bare element or * selectors at the start of a rule: the cloned page lives in the same
 * shadow root, so every rule starts with a .ps- class or :host (tests/test_layout.py checks this).
 */
"use strict";

(function (PS) {
  const CSS = `
  :host { all: initial; }
  /* Never use bare element or * selectors: the cloned page lives in this same shadow root. */
  .ps-ui, .ps-ui *, .ps-editor { box-sizing: border-box; }
  .ps-viewport { position: fixed; inset: 0; overflow: auto; overscroll-behavior: contain; background: #9CA3AF; }
  .ps-canvas { position: relative; }
  .ps-scene-slot { position: absolute; left: 0; top: 0; }
  .ps-ann, .ps-overlay { position: absolute; left: 0; top: 0; overflow: visible; pointer-events: none; }
  .ps-hit { position: absolute; left: 0; top: 0; }
  .ps-hit[data-cursor=crosshair] { cursor: crosshair; }
  .ps-hit[data-cursor=move] { cursor: move; }
  .ps-hit[data-cursor=pointer] { cursor: pointer; }
  .ps-hit[data-cursor=text] { cursor: text; }
  .ps-hit[data-cursor=nwse-resize] { cursor: nwse-resize; }
  .ps-hit[data-cursor=nesw-resize] { cursor: nesw-resize; }
  .ps-hit[data-cursor=ew-resize] { cursor: ew-resize; }
  .ps-editor { position: absolute; z-index: 3; resize: none; overflow: hidden; margin: 0; padding: 0;
    border: 1px dashed #FAC80A; outline: none; background: rgba(255,255,255,.85); font-weight: 600;
    font-family: ${PS.annotations.FONT_STACK.replace(/"/g, "'")}; line-height: 1.25; white-space: pre; }
  .ps-ui { font: 500 13px/1.3 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Ubuntu, "Noto Sans", "DejaVu Sans", Arial, sans-serif; color: #F9FAFB; }
  .ps-ui button, .ps-ui small { font: inherit; }
  .ps-ui small { font-weight: 400; font-size: 12px; }
  .ps-dock { position: fixed; top: 12px; left: 50%; translate: -50% 0; width: max-content; display: flex; flex-wrap: wrap;
    align-items: center; gap: 1px; padding: 4px 5px; max-width: calc(100vw - 24px); background: rgba(5,19,29,.96);
    border: 1px solid rgba(255,255,255,.12); border-radius: 10px; box-shadow: 0 8px 28px rgba(5,19,29,.45); user-select: none; z-index: 10; }
  .ps-dock.ps-hidden, .ps-status.ps-hidden { display: none; }
  .ps-sep { width: 1px; height: 20px; background: rgba(255,255,255,.16); margin: 0 3px; }
  .ps-btn { all: unset; box-sizing: border-box; position: relative; display: inline-flex; align-items: center; justify-content: center;
    min-width: 28px; height: 28px; padding: 0 5px; border-radius: 6px; color: rgba(249,250,251,.82); cursor: pointer; gap: 4px; }
  .ps-btn:hover { background: rgba(255,255,255,.1); color: #fff; }
  .ps-btn:focus-visible { outline: 2px solid #FAC80A; outline-offset: 1px; }
  .ps-btn[aria-pressed=true] { background: #FAC80A; color: #05131D; }
  .ps-btn[aria-disabled=true] { opacity: .35; pointer-events: none; }
  .ps-btn.ps-primary { background: #237841; color: #fff; padding: 0 9px 0 7px; margin: 0 2px; }
  .ps-btn.ps-primary:hover { background: #2c9150; }
  .ps-btn svg { width: 16px; height: 16px; fill: none; stroke: currentColor; stroke-width: 1.6; stroke-linecap: round; stroke-linejoin: round; }
  .ps-btn .ps-caret svg { width: 10px; height: 10px; }
  .ps-btn.ps-has-filters::after { content: ""; position: absolute; top: 4px; right: 4px; width: 6px; height: 6px; border-radius: 50%; background: #73DCA1; }
  .ps-grip { cursor: grab; color: rgba(255,255,255,.4); }
  .ps-dot { width: 14px; height: 14px; border-radius: 50%; border: 2px solid rgba(255,255,255,.85); }
  .ps-menu { position: fixed; z-index: 20; min-width: 220px; max-width: 320px; padding: 6px; background: #0B1F2D;
    border: 1px solid rgba(255,255,255,.14); border-radius: 10px; box-shadow: 0 12px 32px rgba(5,19,29,.5); }
  .ps-menu[hidden] { display: none; }
  .ps-menu { max-height: calc(100vh - 24px); overflow: auto; }
  .ps-menu .ps-kbd { flex: 0 0 auto; min-width: 16px; padding: 0 4px; border-radius: 4px; background: rgba(255,255,255,.12);
    color: #FAC80A; font: 600 11px/16px ui-monospace, monospace; text-align: center; }
  .ps-setup-row { display: flex; align-items: flex-start; gap: 4px; }
  .ps-setup-row .ps-item { flex: 1; min-width: 0; }
  .ps-chip.ps-setup-del { flex: 0 0 auto; margin: 6px 4px 0 0; padding: 2px 9px; }
  .ps-field { all: unset; box-sizing: border-box; flex: 1; min-width: 0; padding: 5px 8px; border-radius: 6px;
    background: rgba(255,255,255,.06); border: 1px solid rgba(255,255,255,.2); color: #F9FAFB; font: inherit; }
  .ps-field:focus-visible { outline: 2px solid #FAC80A; outline-offset: 1px; }
  .ps-dialog { position: fixed; inset: 0; display: flex; align-items: center; justify-content: center; background: rgba(5,19,29,.55); z-index: 42; }
  .ps-dialog[hidden] { display: none; }
  .ps-dialog-card { width: min(560px, calc(100vw - 32px)); padding: 18px 20px; background: #0B1F2D; border-radius: 12px;
    border: 1px solid rgba(255,255,255,.14); box-shadow: 0 12px 32px rgba(5,19,29,.5); }
  .ps-dialog-card h3 { margin: 0 0 6px; font-size: 16px; }
  .ps-dialog-hint { margin: 0 0 10px; color: #9CA3AF; font-size: 12px; }
  .ps-field.ps-dialog-text { display: block; width: 100%; height: 220px; white-space: pre; overflow: auto;
    font: 12px/1.45 ui-monospace, SFMono-Regular, Menlo, Consolas, 'DejaVu Sans Mono', 'Liberation Mono', monospace; }
  .ps-dialog-msg { margin: 8px 0 0; color: #FCA5A5; font-size: 12px; }
  .ps-dialog-msg ul { margin: 4px 0 0; padding-left: 18px; }
  .ps-dialog-actions { display: flex; gap: 8px; margin-top: 12px; }
  .ps-menu h4 { margin: 6px 8px 4px; font-size: 11px; font-weight: 600; letter-spacing: .06em; text-transform: uppercase; color: #9CA3AF; }
  .ps-item { all: unset; box-sizing: border-box; display: flex; gap: 8px; align-items: flex-start; width: 100%; padding: 7px 8px;
    border-radius: 6px; cursor: pointer; color: #F9FAFB; }
  .ps-item:hover, .ps-item:focus-visible { background: rgba(255,255,255,.08); outline: none; }
  .ps-item small { display: block; color: #9CA3AF; font-weight: 400; margin-top: 2px; }
  .ps-item .ps-check { flex: 0 0 16px; height: 16px; border: 1.5px solid #9CA3AF; border-radius: 4px; margin-top: 1px; }
  .ps-item[aria-checked=true] .ps-check { background: #FAC80A; border-color: #FAC80A; box-shadow: inset 0 0 0 2px #0B1F2D; }
  .ps-item[aria-checked=true].ps-radio .ps-check { border-radius: 50%; }
  .ps-item.ps-radio .ps-check { border-radius: 50%; }
  .ps-swatches { display: grid; grid-template-columns: repeat(5, 28px); gap: 6px; padding: 4px 8px 8px; }
  .ps-swatch { all: unset; width: 28px; height: 28px; border-radius: 6px; cursor: pointer; border: 2px solid transparent; box-sizing: border-box; }
  .ps-swatch[aria-pressed=true] { border-color: #fff; box-shadow: 0 0 0 2px #FAC80A; }
  .ps-swatch:focus-visible { outline: 2px solid #FAC80A; }
  .ps-row { display: flex; gap: 4px; padding: 2px 8px 6px; flex-wrap: wrap; }
  .ps-chip { all: unset; padding: 4px 9px; border-radius: 999px; border: 1px solid rgba(255,255,255,.2); cursor: pointer; }
  .ps-chip[aria-pressed=true] { background: #FAC80A; color: #05131D; border-color: #FAC80A; }
  .ps-chip:focus-visible { outline: 2px solid #FAC80A; }
  .ps-status { position: fixed; left: 12px; bottom: 12px; padding: 6px 10px; border-radius: 8px; background: rgba(5,19,29,.9);
    color: #E5E7EB; font-size: 12px; z-index: 10; pointer-events: none; max-width: calc(100vw - 24px); }
  .ps-status b { color: #FAC80A; font-weight: 600; }
  .ps-toast { position: fixed; left: 50%; bottom: 52px; transform: translateX(-50%); display: flex; gap: 10px; align-items: center;
    padding: 9px 14px; border-radius: 10px; background: #05131D; color: #fff; box-shadow: 0 8px 24px rgba(5,19,29,.45);
    z-index: 45; max-width: min(560px, calc(100vw - 24px)); }
  .ps-toast[hidden] { display: none; }
  .ps-toast.ps-error { background: #C91A09; }
  .ps-toast.ps-success { background: #237841; }
  .ps-toast .ps-chip { border-color: rgba(255,255,255,.5); }
  .ps-help { position: fixed; inset: 0; display: flex; align-items: center; justify-content: center; background: rgba(5,19,29,.55); z-index: 40; }
  .ps-help[hidden] { display: none; }
  .ps-help-card { width: min(720px, calc(100vw - 32px)); max-height: calc(100vh - 64px); overflow: auto; padding: 20px 24px;
    background: #0B1F2D; border-radius: 12px; border: 1px solid rgba(255,255,255,.14); }
  .ps-help-card h3 { margin: 0 0 12px; font-size: 18px; }
  .ps-help-card dl { display: grid; grid-template-columns: max-content 1fr; gap: 6px 16px; margin: 0; }
  .ps-help-card dt { font-family: ui-monospace, monospace; color: #FAC80A; }
  .ps-help-card dd { margin: 0; color: #E5E7EB; }
  .ps-pill { position: fixed; right: 16px; bottom: 16px; display: flex; gap: 8px; align-items: center; padding: 8px 10px 8px 14px;
    background: #05131D; color: #fff; border-radius: 999px; box-shadow: 0 8px 24px rgba(5,19,29,.45); z-index: 50; }
  .ps-pill[hidden] { display: none; }
  .ps-btn[hidden] { display: none; }
  .ps-chip[aria-disabled=true] { opacity: .35; pointer-events: none; }
  .ps-chip.ps-chip-primary { background: #237841; border-color: #237841; color: #fff; }
  .ps-pill.ps-pill-left { right: auto; left: 16px; }
  .ps-pill .ps-rec-dot { flex: 0 0 10px; width: 10px; height: 10px; border-radius: 50%; background: #C91A09; }
  .ps-pill .ps-rec-count { min-width: 9.5em; white-space: nowrap; }
  .ps-pill.ps-flash { box-shadow: 0 0 0 3px #FAC80A, 0 8px 24px rgba(5,19,29,.45); }
  .ps-stepbar { position: fixed; left: 12px; top: 60px; display: flex; gap: 6px; align-items: center; padding: 5px 8px;
    border-radius: 10px; background: rgba(5,19,29,.92); border: 1px solid rgba(255,255,255,.12); z-index: 10; }
  .ps-stepbar[hidden] { display: none; }
  .ps-stepbar .ps-stepbar-label { padding: 0 4px; font-weight: 600; }
  .ps-guide { position: fixed; inset: 0; display: flex; justify-content: center; align-items: flex-start; padding: 24px 16px;
    overflow: auto; background: rgba(5,19,29,.6); z-index: 35; }
  .ps-guide[hidden] { display: none; }
  .ps-guide-card { width: min(780px, 100%); padding: 16px 18px; background: #0B1F2D; border: 1px solid rgba(255,255,255,.14);
    border-radius: 12px; box-shadow: 0 12px 32px rgba(5,19,29,.5); }
  .ps-guide-head { display: flex; gap: 8px; align-items: center; }
  .ps-guide-title, .ps-guide-text { all: unset; box-sizing: border-box; flex: 1; min-width: 0; padding: 6px 8px; border-radius: 6px;
    background: rgba(255,255,255,.06); border: 1px solid rgba(255,255,255,.16); color: #F9FAFB; font: inherit; }
  .ps-guide-title { font-size: 16px; font-weight: 600; }
  .ps-guide-title:focus-visible, .ps-guide-text:focus-visible { outline: 2px solid #FAC80A; outline-offset: 1px; }
  .ps-guide-text.ps-guide-missing { color: #9CA3AF; font-style: italic; border-style: dashed; }
  .ps-guide-hint { margin: 8px 0 12px; color: #9CA3AF; font-size: 12px; }
  .ps-guide-list { list-style: none; margin: 0; padding: 0; display: grid; gap: 8px; }
  .ps-guide-row { display: grid; grid-template-columns: 120px auto minmax(0, 1fr) auto; gap: 10px; align-items: center; padding: 6px;
    border-radius: 8px; background: rgba(255,255,255,.04); }
  .ps-guide-thumb { all: unset; box-sizing: border-box; display: flex; align-items: center; justify-content: center; width: 120px;
    height: 76px; overflow: hidden; border-radius: 6px; background: #05131D; cursor: pointer; }
  .ps-guide-thumb:focus-visible { outline: 2px solid #FAC80A; }
  .ps-guide-img { display: block; max-width: 100%; max-height: 100%; }
  .ps-guide-img.ps-guide-pending { width: 100%; height: 100%; background: rgba(255,255,255,.08); }
  .ps-guide-num { font-weight: 700; color: #FAC80A; }
  .ps-guide-field { display: flex; gap: 6px; align-items: center; min-width: 0; }
  .ps-guide-tools { display: flex; gap: 4px; }
  .ps-guide-actions { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin-top: 14px; }
  .ps-guide-spacer { flex: 1; }
  .ps-guide-opt { display: inline-flex; gap: 6px; align-items: center; color: #E5E7EB; cursor: pointer; }
  .ps-guide-check { accent-color: #FAC80A; width: 16px; height: 16px; margin: 0; }
  .ps-guide-anim { display: flex; flex-wrap: wrap; gap: 8px 14px; align-items: center; margin-top: 10px; padding: 10px 12px;
    border-radius: 8px; background: rgba(255,255,255,.04); border: 1px solid rgba(255,255,255,.12); }
  .ps-guide-select { min-height: 32px; padding: 4px 6px; border-radius: 6px; background: #05131D; color: #F9FAFB;
    border: 1px solid rgba(255,255,255,.24); font: inherit; }
  .ps-guide-select:focus-visible { outline: 2px solid #FAC80A; outline-offset: 1px; }
  .ps-guide-progress { flex: 1; min-width: 120px; height: 10px; accent-color: #FAC80A; }
  .ps-guide-anim-label { color: #E5E7EB; font-variant-numeric: tabular-nums; min-width: 9em; }
  @media (max-width: 560px) {
    .ps-guide-row { grid-template-columns: 80px minmax(0, 1fr); }
    .ps-guide-thumb { width: 80px; height: 50px; }
    .ps-guide-num { display: none; }
  }
  @media (prefers-reduced-motion: no-preference) { .ps-btn, .ps-item, .ps-chip { transition: background-color .12s, color .12s; } }
  `;

  PS.styles = { CSS };
})((globalThis.Palikkashot = globalThis.Palikkashot || {}));
