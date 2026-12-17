/* Palikkashot engine — legend: callout labels as a numbered list (Markdown) or a band below the image.
 *
 * A callout may carry a `label` ("Open the menu"). The legend lists labelled callouts in number order;
 * numbers may be integers or short strings such as "3a" (guide steps use letter suffixes for extra
 * callouts). The same layout is drawn onto a canvas (PNG export) and as SVG vectors (SVG export).
 */
"use strict";

(function (PS) {
  const SIZE = 14;          // label font size (CSS px)
  const BADGE_H = 22;
  const PAD = 12;
  const GAP = 8;
  const ROW_GAP = 6;
  // Band colours per colour scheme (the runner's dark variants get a dark band).
  const THEMES = {
    light: { text: "#05131D", band: "#FFFFFF", rule: "#E5E7EB" },
    dark: { text: "#F9FAFB", band: "#05131D", rule: "#1F2937" },
  };
  const theme = (scheme) => THEMES[scheme] || THEMES.light;

  function esc(s) {
    return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }

  /** Markdown → plain text: drop emphasis and code markers, keep escaped characters literally. */
  function plain(md) {
    const kept = [];
    let s = String(md == null ? "" : md).replace(/\\([\\`*_[\]{}()#+\-.!<>|~])/g, (_, c) => {
      kept.push(c);
      return `\u0000${kept.length - 1}\u0000`;
    });
    s = s.replace(/\*\*|__|`|\*/g, "");
    s = s.replace(/\u0000(\d+)\u0000/g, (_, i) => kept[Number(i)]);
    return s.replace(/\s+/g, " ").trim();
  }

  function cleanLabel(label) {
    return typeof label === "string" ? label.replace(/\s+/g, " ").trim() : "";
  }

  /** Natural order for callout numbers: 2 < "2a" < "2b" < 10. */
  function compareNumbers(a, b) {
    const pa = /^(\d*)(.*)$/.exec(String(a)), pb = /^(\d*)(.*)$/.exec(String(b));
    const na = pa[1] === "" ? Infinity : Number(pa[1]), nb = pb[1] === "" ? Infinity : Number(pb[1]);
    if (na !== nb) return na - nb;
    return pa[2] < pb[2] ? -1 : pa[2] > pb[2] ? 1 : 0;
  }

  /** Labelled callouts, sorted by number: [{ id, number, label, color }]. */
  function items(annotations) {
    return (annotations || [])
      .filter((a) => a && a.type === "callout" && cleanLabel(a.label))
      .map((a) => ({ id: a.id, number: a.number, label: cleanLabel(a.label), color: a.color || "#F2705E" }))
      .sort((a, b) => compareNumbers(a.number, b.number));
  }

  /**
   * Markdown list. An ordered list only when the numbers are consecutive integers: Markdown renumbers
   * ordered lists from the first item, so gaps or "3a" would come out wrong.
   */
  function markdown(list) {
    if (!list || !list.length) return "";
    const ints = list.every((it, i) => Number.isInteger(it.number) && (i === 0 || it.number === list[i - 1].number + 1));
    return list.map((it) => (ints ? `${it.number}. ${it.label}` : `- **${it.number}** ${it.label}`)).join("\n") + "\n";
  }

  function wrap(text, maxW) {
    const words = text.split(" ");
    const lines = [];
    let line = "";
    const width = (s) => PS.annotations.measureText(s, SIZE).w;
    for (const w of words) {
      const next = line ? `${line} ${w}` : w;
      if (line && width(next) > maxW) { lines.push(line); line = w; } else line = next;
    }
    if (line) lines.push(line);
    return lines.length ? lines : [""];
  }

  /** Geometry of the legend band for a given width (CSS px). Height is an integer; 0 when empty. */
  function layout(list, width) {
    if (!list || !list.length) return { width, height: 0, rows: [] };
    const lineH = SIZE * 1.25;
    let y = PAD;
    const rows = list.map((it) => {
      const num = String(it.number);
      const badgeW = Math.max(BADGE_H + 2, PS.annotations.measureText(num, SIZE).w + 12);
      const textX = PAD + badgeW + GAP;
      const lines = wrap(plain(it.label), Math.max(40, width - textX - PAD));
      const h = Math.max(BADGE_H, lines.length * lineH);
      const row = { number: num, color: it.color, badgeW, textX, lines, y, h, lineH };
      y += h + ROW_GAP;
      return row;
    });
    return { width, height: Math.ceil(y - ROW_GAP + PAD), rows };
  }

  /** Draw a layout onto a 2D context at (ox, oy) device pixels. */
  function drawCanvas(ctx, lay, ox, oy, scale, scheme) {
    if (!lay.height) return;
    const { text: TEXT, band: BAND, rule: RULE } = theme(scheme);
    ctx.save();
    ctx.translate(ox, oy);
    ctx.scale(scale, scale);
    ctx.fillStyle = BAND;
    ctx.fillRect(0, 0, lay.width, lay.height);
    ctx.fillStyle = RULE;
    ctx.fillRect(0, 0, lay.width, 1);
    ctx.textBaseline = "middle";
    for (const r of lay.rows) {
      const by = r.y + (Math.min(r.h, r.lineH * 1.2) - BADGE_H) / 2;
      ctx.beginPath();
      ctx.roundRect(PAD, Math.max(r.y, by), r.badgeW, BADGE_H, 5);
      ctx.fillStyle = r.color;
      ctx.fill();
      ctx.strokeStyle = TEXT;
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.font = `700 ${SIZE}px ${PS.annotations.FONT_STACK}`;
      ctx.textAlign = "center";
      ctx.fillStyle = PS.annotations.contrastText(r.color);
      ctx.fillText(r.number, PAD + r.badgeW / 2, Math.max(r.y, by) + BADGE_H / 2 + 1);
      ctx.font = `600 ${SIZE}px ${PS.annotations.FONT_STACK}`;
      ctx.textAlign = "left";
      ctx.fillStyle = TEXT;
      r.lines.forEach((line, i) => ctx.fillText(line, r.textX, r.y + BADGE_H / 2 + i * r.lineH + 1));
    }
    ctx.restore();
  }

  /** The same layout as SVG markup, placed at (x, y) in the drawing's coordinates. */
  function svgMarkup(lay, x, y, scheme) {
    if (!lay.height) return "";
    const { text: TEXT, band: BAND, rule: RULE } = theme(scheme);
    const font = esc(PS.annotations.FONT_STACK);
    let s = `<g data-legend="1" transform="translate(${x} ${y})">` +
      `<rect x="0" y="0" width="${lay.width}" height="${lay.height}" fill="${BAND}"/>` +
      `<rect x="0" y="0" width="${lay.width}" height="1" fill="${RULE}"/>`;
    for (const r of lay.rows) {
      const by = Math.max(r.y, r.y + (Math.min(r.h, r.lineH * 1.2) - BADGE_H) / 2);
      s += `<rect x="${PAD}" y="${by}" width="${r.badgeW}" height="${BADGE_H}" rx="5" fill="${esc(r.color)}" stroke="${TEXT}" stroke-width="1"/>`;
      s += `<text x="${PAD + r.badgeW / 2}" y="${by + BADGE_H / 2 + 1}" text-anchor="middle" dominant-baseline="middle" ` +
        `font-size="${SIZE}" font-weight="700" font-family="${font}" fill="${PS.annotations.contrastText(r.color)}">${esc(r.number)}</text>`;
      s += `<text font-size="${SIZE}" font-weight="600" font-family="${font}" fill="${TEXT}" dominant-baseline="middle">` +
        r.lines.map((line, i) => `<tspan x="${r.textX}" y="${r.y + BADGE_H / 2 + i * r.lineH + 1}">${esc(line)}</tspan>`).join("") +
        `</text>`;
    }
    return s + "</g>";
  }

  PS.legend = { items, markdown, layout, drawCanvas, svgMarkup, plain, compareNumbers };
})((globalThis.Palikkashot = globalThis.Palikkashot || {}));
