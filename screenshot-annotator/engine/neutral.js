/* Palikkashot engine — neutral: volatile values (dates, times, counts, money, versions, IDs) → fixed demo values.
 *
 * String level only: detect() finds volatile spans in a text, generate() makes the replacement. The DOM pass
 * (which text is eligible, slot seeding, Keep) lives in filters.js.
 *
 * Replacements never derive from the original characters: a value is drawn from a PRNG seeded by its *slot*
 * (stable anchor + value class + ordinal, see filters.js), and only the format is kept (date field order,
 * separators, digit count, currency symbol, case). So the shot stays the same when the live data changes,
 * and the original value can never be read from it.
 */
"use strict";

(function (PS) {
  const DEFAULT_DATE = "2026-03-14";
  const DEFAULT_TIME = "10:30";
  const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
  const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

  const MONTHS_EN = ["January", "February", "March", "April", "May", "June", "July", "August", "September",
    "October", "November", "December"];
  const MONTHS_FI = ["tammikuuta", "helmikuuta", "maaliskuuta", "huhtikuuta", "toukokuuta", "kesäkuuta",
    "heinäkuuta", "elokuuta", "syyskuuta", "lokakuuta", "marraskuuta", "joulukuuta"];
  const WD_EN = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
  const WD_FI = ["sunnuntai", "maanantai", "tiistai", "keskiviikko", "torstai", "perjantai", "lauantai"];
  const WD_FI_SHORT = ["su", "ma", "ti", "ke", "to", "pe", "la"];

  const MON_EN = "(?:January|February|March|April|May|June|July|August|September|October|November|December|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sept|Sep|Oct|Nov|Dec)";
  const MON_FI = `(?:${MONTHS_FI.join("|")})`;
  const WDAY_EN = "(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday|Mon|Tue|Wed|Thu|Fri|Sat|Sun)";
  const WDAY_FI = "(?:[Mm]aanantai|[Tt]iistai|[Kk]eskiviikko|[Tt]orstai|[Pp]erjantai|[Ll]auantai|[Ss]unnuntai|[Mm]a|[Tt]i|[Kk]e|[Tt]o|[Pp]e|[Ll]a|[Ss]u)";
  const WDAY_ANY = `(?:${WDAY_EN}|${WDAY_FI})`;
  const NUM = "(?:\\d{1,3}(?:[,\\u00a0\\u202f ]\\d{3})+|\\d+)(?:[.,]\\d{1,2})?";
  const EN_UNIT = "(?:seconds?|minutes?|hours?|days?|weeks?|months?|years?|secs?|mins?|hrs?|wks?|yrs?|mo|s|m|h|d|w|y)";
  const FI_UNIT = "(?:sekunti\\p{L}*|minuutti\\p{L}*|tunti\\p{L}*|päivä\\p{L}*|viikko\\p{L}*|kuukau\\p{L}*|vuo\\p{L}*|s|min|t|h|pv|vk|kk|v)";
  const RE_END = "(?![\\p{L}\\d])";

  /** Value classes. PII classes come from anonymize.detect; the rest are detected here. */
  const NUMERIC = new Set(["money", "version", "hash", "uuid", "id", "number"]);

  // ── Config ───────────────────────────────────────────────────────────────

  /** Validated neutral options: { date: "YYYY-MM-DD", time: "HH:MM", inKeep: bool }. */
  function config(o) {
    const out = { date: DEFAULT_DATE, time: DEFAULT_TIME, inKeep: false };
    if (!o || typeof o !== "object") return out;
    if (validDate(o.date)) out.date = o.date;
    if (typeof o.time === "string" && TIME_RE.test(o.time)) out.time = o.time;
    out.inKeep = o.inKeep === true;
    return out;
  }

  function validDate(s) {
    const m = typeof s === "string" && DATE_RE.exec(s);
    if (!m) return false;
    const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
    return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3];
  }

  // ── Detection ────────────────────────────────────────────────────────────

  function monthIndex(name) {
    const n = name.toLowerCase();
    let i = MONTHS_FI.indexOf(n);
    if (i >= 0) return { i, lang: "fi", style: "long" };
    i = MONTHS_EN.findIndex((m) => m.toLowerCase() === n);
    if (i >= 0) return { i, lang: "en", style: "long" };
    i = MONTHS_EN.findIndex((m) => n.startsWith(m.slice(0, 3).toLowerCase()));
    return { i, lang: "en", style: "short", len: name.length };
  }

  function weekdayStyle(w) {
    if (!w) return null;
    const lower = w.toLowerCase();
    const cap = /^\p{Lu}/u.test(w);
    if (WD_FI.includes(lower)) return { lang: "fi", style: "long", cap };
    if (WD_FI_SHORT.includes(lower)) return { lang: "fi", style: "short", cap };
    if (WD_EN.some((d) => d.toLowerCase() === lower)) return { lang: "en", style: "long", cap };
    return { lang: "en", style: "short", cap };
  }

  const validDmy = (d, m) => d >= 1 && d <= 31 && m >= 1 && m <= 12;
  const fullYear = (y) => (y.length === 2 ? 2000 + Number(y) : Number(y));
  const utc = (y, m, d) => Date.UTC(y, m - 1, d);

  /**
   * Detectors in priority order. Each: { cls, re, parse(m, ctx) → fmt | null }. fmt carries what generate()
   * needs to rebuild the same format, plus `t` (UTC ms) for dates so filters.js can keep a list's order.
   */
  const DETECTORS = [
    { cls: "date", re: /(?<![\d-])(\d{4})-(\d{2})-(\d{2})(?:([T ])(\d{2}):(\d{2})(?::(\d{2})(\.\d{1,9})?)?(Z|[+-]\d{2}:?\d{2})?)?(?![\d-])/g,
      parse(m) {
        const y = +m[1], mo = +m[2], d = +m[3];
        if (y < 1900 || y > 2099 || !validDmy(d, mo)) return null;
        if (m[4] && (+m[5] > 23 || +m[6] > 59)) return null;
        return { kind: "iso", sep: m[4] || "", sec: m[7] !== undefined, frac: m[8] || "", zone: m[9] || "", t: utc(y, mo, d) };
      } },
    // Weekday prefix (optional) is always groups 1–2: the name and what follows it ("Sat ", "la ").
    { cls: "date", re: new RegExp(`(?:\\b(${WDAY_EN})(\\.?,?\\s+))?\\b(\\d{1,2})(st|nd|rd|th)?(\\s+)(${MON_EN})(\\.?)(?:(,?\\s+)(\\d{4}))?${RE_END}`, "gu"),
      parse(m) {
        const mi = monthIndex(m[6]);
        const d = +m[3];
        if (mi.i < 0 || !validDmy(d, mi.i + 1)) return null;
        return { kind: "en-dm", wd: weekdayStyle(m[1]), wdSep: m[2] || "", suffix: !!m[4], sp: m[5], month: mi, dot: m[7],
          yearSep: m[9] ? m[8] : null, t: utc(m[9] ? +m[9] : 2000, mi.i + 1, d) };
      } },
    { cls: "date", re: new RegExp(`(?:\\b(${WDAY_EN})(\\.?,?\\s+))?\\b(${MON_EN})(\\.?)(\\s+)(\\d{1,2})(st|nd|rd|th)?(?:(,?\\s+)(\\d{4}))?${RE_END}`, "gu"),
      parse(m) {
        const mi = monthIndex(m[3]);
        const d = +m[6];
        if (mi.i < 0 || !validDmy(d, mi.i + 1)) return null;
        return { kind: "en-md", wd: weekdayStyle(m[1]), wdSep: m[2] || "", dot: m[4], sp: m[5], suffix: !!m[7], month: mi,
          yearSep: m[9] ? m[8] : null, t: utc(m[9] ? +m[9] : 2000, mi.i + 1, d) };
      } },
    { cls: "date", re: new RegExp(`(?:\\b(${WDAY_FI})(\\.?,?\\s+))?(?<![\\d.])(\\d{1,2})\\.(\\s?)(${MON_FI})(?:(\\s+)(\\d{4}))?${RE_END}`, "gu"),
      parse(m) {
        const mi = monthIndex(m[5]);
        const d = +m[3];
        if (mi.i < 0 || !validDmy(d, mi.i + 1)) return null;
        return { kind: "fi-text", wd: weekdayStyle(m[1]), wdSep: m[2] || "", sp: m[4], yearSep: m[7] ? m[6] : null,
          t: utc(m[7] ? +m[7] : 2000, mi.i + 1, d) };
      } },
    { cls: "date", re: new RegExp(`(?:\\b(${WDAY_ANY})(\\.?,?\\s+))?(?<![\\d.])(\\d{1,2})([./])(\\d{1,2})\\4(\\d{4}|\\d{2})(?![\\d])(?!\\.\\d)`, "gu"),
      parse(m, ctx) {
        const a = +m[3], b = +m[5];
        let mdy;
        if (a > 12) mdy = false;
        else if (b > 12) mdy = true;
        else mdy = m[4] === "/" && /^en-US/i.test((ctx && ctx.lang) || "");
        const d = mdy ? b : a, mo = mdy ? a : b;
        if (!validDmy(d, mo)) return null;
        // Zero padding is only certain when a field shows a leading zero (09.11. vs 9.11.); then both fields get it.
        const pad = /^0/.test(m[3]) || /^0/.test(m[5]);
        return { kind: "num", wd: weekdayStyle(m[1]), wdSep: m[2] || "", mdy, sep: m[4], padA: pad, padB: pad, yLen: m[6].length,
          t: utc(fullYear(m[6]), mo, d) };
      } },
    { cls: "date", re: new RegExp(`(?:\\b(${WDAY_FI})(\\.?\\s+))?(?<![\\d.])(\\d{1,2})\\.(\\d{1,2})\\.(?![\\d])`, "gu"),
      parse(m, ctx) {
        if (!/^fi/i.test((ctx && ctx.lang) || "")) return null;
        const d = +m[3], mo = +m[4];
        if (!validDmy(d, mo)) return null;
        const pad = /^0/.test(m[3]) || /^0/.test(m[4]);
        return { kind: "fi-dm", wd: weekdayStyle(m[1]), wdSep: m[2] || "", padA: pad, padB: pad, t: utc(2000, mo, d) };
      } },
    { cls: "time", re: /\b([Kk]lo)\s+(\d{1,2})[.:](\d{2})\b/g,
      parse(m) {
        if (+m[2] > 23 || +m[3] > 59) return null;
        return { kind: "klo", prefix: m[0].slice(0, m[0].indexOf(m[2])), sep: m[0][m[0].indexOf(m[2]) + m[2].length], pad: m[2].length === 2 };
      } },
    { cls: "time", re: /(?<![\d:.])(\d{1,2}):(\d{2})(?::(\d{2}))?(?:(\s?)([AaPp])(\.?)([Mm])(\.?))?(?![\d:])/g,
      parse(m) {
        const h = +m[1], mi = +m[2];
        if (mi > 59 || (m[3] && +m[3] > 59)) return null;
        if (m[5] ? h < 1 || h > 12 : h > 23) return null;
        return { kind: "clock", sec: m[3] !== undefined, pad: m[1].length === 2,
          ampm: m[5] ? { sp: m[4], upper: m[5] === m[5].toUpperCase(), dot: m[6], m: m[7], dot2: m[8] } : null };
      } },
    { cls: "relative", re: new RegExp(`\\b(?:(just now|yesterday|today|tomorrow)|(?:an?|\\d+)\\s?(${EN_UNIT})\\s+ago|in\\s+(?:an?|\\d+)\\s?(${EN_UNIT}))${RE_END}`, "giu"),
      parse(m) {
        const word = m[1];
        const unit = m[2] || m[3] || "";
        return { lang: "en", short: !!unit && !/^(seconds?|minutes?|hours?|days?|weeks?|months?|years?)$/i.test(unit),
          future: !!m[3] || /tomorrow/i.test(word || ""), cap: /^\p{Lu}/u.test(m[0]), standaloneOnly: !!word };
      } },
    { cls: "relative", re: new RegExp(`(?<![\\p{L}\\d])(?:(juuri nyt|eilen|tänään|huomenna)|\\d+\\s?(${FI_UNIT})\\s+sitten|\\d+\\s(?:minuutin|tunnin|päivän|viikon|kuukauden|vuoden)\\s+päästä)${RE_END}`, "giu"),
      parse(m) {
        const word = m[1];
        return { lang: "fi", short: !!m[2] && !/^(sekunti|minuutti|tunti|päivä|viikko|kuukau|vuo)/i.test(m[2]),
          future: /päästä|huomenna/i.test(m[0]), cap: /^\p{Lu}/u.test(m[0]), standaloneOnly: !!word };
      } },
    { cls: "version", re: /(?<![\w.])v\d+(?:\.\d+){0,3}(?:-[0-9A-Za-z]+(?:\.[0-9A-Za-z]+)*)?(?:\+[0-9A-Za-z.]+)?(?![\w])/g, parse: () => ({}) },
    { cls: "version", re: /(?<![\w.])\d+\.\d+\.\d+(?:\.\d+)?(?:-[0-9A-Za-z]+(?:\.[0-9A-Za-z]+)*)?(?:\+[0-9A-Za-z.]+)?(?![\w]|\.\d)/g, parse: () => ({}) },
    { cls: "uuid", re: /(?<![\w-])[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}(?![\w-])/g, parse: () => ({}) },
    { cls: "hash", re: /(?<![\w-])(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{7,64}(?![\w-])/g, parse: () => ({}) },
    { cls: "hash", re: /(?<![\w-])(?=[0-9A-F]*\d)(?=[0-9A-F]*[A-F])[0-9A-F]{7,64}(?![\w-])/g, parse: () => ({}) },
    { cls: "id", re: /(?<![\w#])#\d{2,}(?!\w)/g, parse: () => ({}) },
    { cls: "id", re: /\b[A-Z]{2,6}-(?=[\d-]*\d{3})\d[\d-]*\d\b/g, parse: () => ({}) },
    { cls: "money", re: new RegExp(`(?:[€$£¥]\\s?|\\b(?:EUR|USD|GBP|SEK|NOK|DKK)\\s?)[-−]?${NUM}(?![\\d])`, "gu"), parse: () => ({}) },
    { cls: "money", re: new RegExp(`(?<![\\p{L}\\d.,])[-−]?${NUM}[\\s\\u00a0]?(?:€|kr|EUR|USD|GBP|\\$|£)(?![\\p{L}])`, "gu"), parse: () => ({}) },
    { cls: "number", re: /(?<![\p{L}\d.,])[-+−]?(?:\d{1,3}(?:[,\u00a0\u202f ]\d{3})+|\d+)(?:[.,]\d+)?(?:[\s\u00a0]?(?:%|kg|g|cm|mm|km|m|MB|GB|KB|kB|TB|pcs|kpl|ms|min|h|s)(?![\p{L}]))?(?![\p{L}\d])/gu, parse: () => ({}) },
  ];

  /**
   * Volatile spans in a string: [{ cls, start, end, value, fmt }], non-overlapping, sorted.
   * ctx: { lang } (date field order for d/m vs m/d, the fi "14.3." form). PII (anonymize.detect) goes first,
   * phone numbers last so dates, times and amounts are never read as phones.
   */
  function detect(text, ctx = {}) {
    const found = [];
    const taken = (s, e) => found.some((f) => s < f.end && f.start < e);
    const pii = PS.anonymize ? PS.anonymize.detect(text) : [];
    for (const h of pii) if (h.kind !== "phone") found.push({ cls: h.kind, start: h.start, end: h.end, value: h.value, fmt: {} });
    const scan = (det) => {
      det.re.lastIndex = 0;
      let m;
      while ((m = det.re.exec(text))) {
        if (!m[0]) { det.re.lastIndex++; continue; }
        const start = m.index, end = start + m[0].length;
        if (taken(start, end)) continue;
        const fmt = det.parse(m, ctx);
        if (!fmt) continue;
        found.push({ cls: det.cls, start, end, value: m[0], fmt });
      }
    };
    // Phone numbers after dates, times and amounts, before plain numbers (which would split them up).
    for (const det of DETECTORS) if (det.cls !== "number") scan(det);
    for (const h of pii) if (h.kind === "phone" && !taken(h.start, h.end)) found.push({ cls: "phone", start: h.start, end: h.end, value: h.value, fmt: {} });
    for (const det of DETECTORS) if (det.cls === "number") scan(det);
    return found.sort((a, b) => a.start - b.start);
  }

  // ── Generation ───────────────────────────────────────────────────────────

  const pad2 = (n) => String(n).padStart(2, "0");
  const cap = (s, on) => (on ? s[0].toUpperCase() + s.slice(1) : s);

  function digitsOf(rand, n, nonZeroFirst = true) {
    let s = "";
    for (let i = 0; i < n; i++) s += String(i === 0 && nonZeroFirst && n > 1 ? 1 + Math.floor(rand() * 9) : Math.floor(rand() * 10));
    return s;
  }

  /** Same digit count, separators and decimals; never the original digits on purpose (drawn from rand). */
  function numberLike(str, rand, opts = {}) {
    return str.replace(/\d+(?:[,\u00a0\u202f .]\d{3})*(?:[.,]\d+)?/, (num) => {
      const m = /^(\d{1,3}(?:([,\u00a0\u202f .])\d{3})+|\d+)(?:([.,])(\d+))?$/.exec(num);
      if (!m) return num.replace(/\d/g, () => String(Math.floor(rand() * 10)));
      const intDigits = m[1].replace(/\D/g, "").length;
      let int = digitsOf(rand, intDigits);
      // Percentages keep the original's leading digit (a coarse bucket, like the length buckets), so
      // "99.0% uptime" stays a plausible 9x.x% instead of an alarming 59.8%.
      if (opts.keepLead && intDigits > 1) int = m[1].replace(/\D/g, "")[0] + int.slice(1);
      if (opts.max !== undefined && Number(int) > opts.max) int = String(opts.max).padStart(intDigits, "0").slice(-intDigits);
      if (m[2]) int = int.replace(/\B(?=(\d{3})+(?!\d))/g, m[2]);
      return int + (m[3] ? m[3] + digitsOf(rand, m[4].length, false) : "");
    });
  }

  function formatWeekday(wd, date) {
    const day = date.getUTCDay();
    let s;
    if (wd.lang === "fi") s = wd.style === "long" ? WD_FI[day] : WD_FI_SHORT[day];
    else s = wd.style === "long" ? WD_EN[day] : WD_EN[day].slice(0, 3);
    return cap(s, wd.cap);
  }

  function ordSuffix(d) {
    if (d % 100 >= 11 && d % 100 <= 13) return "th";
    return ["th", "st", "nd", "rd"][d % 10] || "th";
  }

  function formatMonth(mi, i) {
    if (mi.lang === "fi") return MONTHS_FI[i];
    if (mi.style === "long") return MONTHS_EN[i];
    return mi.len === 4 && i === 8 ? "Sept" : MONTHS_EN[i].slice(0, 3);
  }

  function timeParts(cfg, minutesOffset) {
    const [h, m] = cfg.time.split(":").map(Number);
    const t = (((h * 60 + m + minutesOffset) % 1440) + 1440) % 1440;
    return { h: Math.floor(t / 60), m: t % 60 };
  }

  function genDate(hit, info) {
    const f = hit.fmt;
    const [by, bm, bd] = info.cfg.date.split("-").map(Number);
    const date = new Date(Date.UTC(by, bm - 1, bd) + (info.dayOffset || 0) * 86400000);
    const Y = date.getUTCFullYear(), M = date.getUTCMonth() + 1, D = date.getUTCDate();
    const wd = f.wd ? formatWeekday(f.wd, date) + f.wdSep : "";
    switch (f.kind) {
      case "iso": {
        let s = `${Y}-${pad2(M)}-${pad2(D)}`;
        if (f.sep) {
          const t = timeParts(info.cfg, info.minuteOffset || 0);
          s += `${f.sep}${pad2(t.h)}:${pad2(t.m)}${f.sec ? ":00" : ""}${f.frac ? "." + "0".repeat(f.frac.length - 1) : ""}${f.zone}`;
        }
        return s;
      }
      case "en-dm":
        return `${wd}${D}${f.suffix ? ordSuffix(D) : ""}${f.sp}${formatMonth(f.month, M - 1)}${f.dot}${f.yearSep !== null ? f.yearSep + Y : ""}`;
      case "en-md":
        return `${wd}${formatMonth(f.month, M - 1)}${f.dot}${f.sp}${D}${f.suffix ? ordSuffix(D) : ""}${f.yearSep !== null ? f.yearSep + Y : ""}`;
      case "fi-text":
        return `${wd}${D}.${f.sp}${MONTHS_FI[M - 1]}${f.yearSep !== null ? f.yearSep + Y : ""}`;
      case "num": {
        const a = f.mdy ? M : D, b = f.mdy ? D : M;
        const y = f.yLen === 2 ? pad2(Y % 100) : String(Y);
        return `${wd}${f.padA ? pad2(a) : a}${f.sep}${f.padB ? pad2(b) : b}${f.sep}${y}`;
      }
      case "fi-dm":
        return `${wd}${f.padA ? pad2(D) : D}.${f.padB ? pad2(M) : M}.`;
      default:
        return hit.value;
    }
  }

  function genTime(hit, info) {
    const f = hit.fmt;
    const t = timeParts(info.cfg, info.minuteOffset || 0);
    if (f.kind === "klo") return `${f.prefix}${f.pad ? pad2(t.h) : t.h}${f.sep}${pad2(t.m)}`;
    if (f.ampm) {
      const a = f.ampm, h12 = t.h % 12 || 12;
      const letter = t.h < 12 ? "a" : "p";
      return `${f.pad ? pad2(h12) : h12}:${pad2(t.m)}${f.sec ? ":00" : ""}${a.sp}${a.upper ? letter.toUpperCase() : letter}${a.dot}${a.m}${a.dot2}`;
    }
    return `${f.pad ? pad2(t.h) : t.h}:${pad2(t.m)}${f.sec ? ":00" : ""}`;
  }

  const REL_POOL = [[5, "minute"], [12, "minute"], [1, "hour"], [3, "hour"], [1, "day"], [2, "day"], [4, "day"], [1, "week"]];
  const REL_FI = { minute: ["minuutti", "minuuttia", "minuutin"], hour: ["tunti", "tuntia", "tunnin"],
    day: ["päivä", "päivää", "päivän"], week: ["viikko", "viikkoa", "viikon"] };

  /**
   * Relative times always use the long form ("5 minutes ago", "5 minuuttia sitten"): live relative times switch
   * style as they age ("just now" → "5 min ago" → "yesterday"), so following the original style would drift.
   */
  function genRelative(hit, info) {
    const f = hit.fmt;
    // In a list (one anchor) the pool goes forward with the ordinal: recent first. A lone value (its own
    // anchor) draws from the first entries, so rows that each have an id still differ.
    const i = info.ordinal ? info.ordinal : Math.floor(info.rand() * 4);
    const [n, unit] = REL_POOL[Math.min(i, REL_POOL.length - 1)];
    let s;
    if (f.lang === "fi") {
      const u = REL_FI[unit];
      s = f.future ? `${n} ${u[2]} päästä` : `${n} ${n === 1 ? u[0] : u[1]} sitten`;
    } else {
      const u = unit + (n === 1 ? "" : "s");
      s = f.future ? `in ${n} ${u}` : `${n} ${u} ago`;
    }
    return cap(s, f.cap);
  }

  function genHex(value, rand) {
    return value.replace(/[0-9a-fA-F]/g, (ch) => {
      const c = "0123456789abcdef"[Math.floor(rand() * 16)];
      return /[A-F]/.test(ch) || (/\d/.test(ch) && value === value.toUpperCase() && /[A-F]/.test(value)) ? c.toUpperCase() : c;
    });
  }

  /** Same number of components (and suffix shape); each number independent of the live digits. */
  function genVersion(value, rand) {
    let first = true;
    return value.replace(/\d+/g, () => {
      const out = first ? String(1 + Math.floor(rand() * 4)) : String(Math.floor(rand() * 10));
      first = false;
      return out;
    });
  }

  /**
   * The length cap for a fake name or email: a few coarse classes, so ordinary data changes (Aino Esimerkki →
   * Ilmari Malli) keep the same replacement; only a much shorter or longer value picks another one.
   */
  function lengthBucket(n) {
    return n < 10 ? 8 : n < 20 ? 12 : n < 32 ? 20 : 32;
  }

  /**
   * The neutral replacement for a detected hit. info: { rand, cfg, ordinal, dayOffset, minuteOffset }.
   */
  function generate(hit, info) {
    const rand = info.rand;
    const once = () => {
      switch (hit.cls) {
        case "date": return genDate(hit, info);
        case "time": return genTime(hit, info);
        case "relative": return genRelative(hit, info);
        case "version": return genVersion(hit.value, rand);
        case "uuid": {
          const s = genHex(hit.value, rand);
          return s.slice(0, 14) + "4" + s.slice(15);
        }
        case "hash": return genHex(hit.value, rand);
        case "id": return hit.value.replace(/\d+/g, (d) => digitsOf(rand, d.length));
        case "money": return numberLike(hit.value, rand);
        case "number": return numberLike(hit.value, rand, /%/.test(hit.value) ? { max: 100, keepLead: true } : {});
        default: {
          const v = hit.value;
          return PS.anonymize.fakeWith(v, hit.cls, rand, lengthBucket(v.trim().length));
        }
      }
    };
    // Never redrawn when it happens to equal the live value: the replacement must not depend on the data at all
    // (a fixed demo value that coincides with the live one reveals nothing).
    const out = once();
    return out;
  }

  /** Same-shape group key of a class: dates with dates (list order), numbers per class. */
  function group(cls) {
    return cls;
  }

  PS.neutral = { DEFAULT_DATE, DEFAULT_TIME, NUMERIC, config, validDate, detect, generate, group, lengthBucket };
})((globalThis.Palikkashot = globalThis.Palikkashot || {}));
