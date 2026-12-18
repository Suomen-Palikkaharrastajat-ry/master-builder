/* Palikkashot engine — anonymize: PII detectors, value classifier, deterministic fake data.
 *
 * Fake values are seeded by a hash of the original value (plus an optional salt), so the same
 * real person maps to the same fake person in every screenshot and on every re-capture.
 * Text replacement happens on the Scene clone only — never on the live page.
 */
"use strict";

(function (PS) {
  const FIRST = ["Matti", "Maija", "Liisa", "Pekka", "Aino", "Juha", "Sanna", "Teemu", "Kaisa", "Ville",
    "Anna", "Mikko", "Laura", "Antti", "Emilia", "Jussi", "Noora", "Olli", "Riikka", "Eero"];
  const LAST = ["Meikäläinen", "Virtanen", "Korhonen", "Nieminen", "Mäkinen", "Hämäläinen", "Laine",
    "Heikkinen", "Koskinen", "Järvinen", "Lehtonen", "Saarinen", "Salminen", "Tuominen", "Rantanen"];
  const STREETS = ["Palikkatie", "Nuppikuja", "Rakennuspolku", "Tiilikatu", "Legokuja", "Studikatu"];
  const CITIES = ["Helsinki", "Tampere", "Turku", "Oulu", "Espoo", "Jyväskylä", "Kuopio", "Lahti"];
  const LOREM = ("lorem ipsum dolor sit amet consectetur adipiscing elit sed do eiusmod tempor " +
    "incididunt ut labore et dolore magna aliqua enim ad minim veniam quis nostrud exercitation " +
    "ullamco laboris nisi aliquip ex ea commodo consequat").split(" ");

  // ── Validators ───────────────────────────────────────────────────────────

  const HETU_CHARS = "0123456789ABCDEFHJKLMNPRSTUVWXY";
  function isValidHetu(s) {
    const m = /^(\d{6})[-+AaBCDEFYXWVU](\d{3})([0-9A-Ya-y])$/.exec(s);
    if (!m) return false;
    return HETU_CHARS[Number(m[1] + m[2]) % 31] === m[3].toUpperCase();
  }

  function isValidIban(s) {
    const v = s.replace(/\s+/g, "").toUpperCase();
    if (!/^[A-Z]{2}\d{2}[A-Z0-9]{10,30}$/.test(v)) return false;
    const re = v.slice(4) + v.slice(0, 4);
    let rem = 0;
    for (const ch of re) {
      const code = ch >= "A" ? String(ch.charCodeAt(0) - 55) : ch;
      for (const d of code) rem = (rem * 10 + Number(d)) % 97;
    }
    return rem === 1;
  }

  function isValidIpv4(s) {
    return s.split(".").every((p) => p.length <= 3 && Number(p) <= 255);
  }

  /** Detectors, most specific first. Each finds spans inside free text. */
  const DETECTORS = [
    { kind: "email", re: /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g },
    { kind: "url-secret", re: /https?:\/\/[^\s"'<>]*[?&](?:token|key|secret|sig|signature|auth|code|session|sid)=[^\s"'<>&]+[^\s"'<>]*/gi },
    { kind: "iban", re: /\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){2,7}(?: ?[A-Z0-9]{1,4})?\b/g, valid: isValidIban },
    { kind: "hetu", re: /\b\d{6}[-+AaBCDEFYXWVU]\d{3}[0-9A-Ya-y]\b/g, valid: isValidHetu },
    { kind: "card", re: /\b(?:\d[ -]?){13,19}\b/g, valid: luhn },
    { kind: "ipv4", re: /\b(?:\d{1,3}\.){3}\d{1,3}\b/g, valid: isValidIpv4 },
    { kind: "ipv6", re: /\b(?:[0-9a-f]{1,4}:){7}[0-9a-f]{1,4}\b/gi },
    { kind: "phone", re: /(?:\+\d{1,3}[ -]?)?\(?0?\d{1,4}\)?(?:[ -]?\d{2,4}){2,4}\b/g, valid: isPhone },
  ];

  function luhn(s) {
    const digits = s.replace(/\D/g, "");
    if (digits.length < 13 || digits.length > 19) return false;
    let sum = 0;
    for (let i = 0; i < digits.length; i++) {
      let d = Number(digits[digits.length - 1 - i]);
      if (i % 2 === 1) { d *= 2; if (d > 9) d -= 9; }
      sum += d;
    }
    return sum % 10 === 0;
  }

  function isPhone(s) {
    const digits = s.replace(/\D/g, "");
    if (digits.length < 7 || digits.length > 15) return false;
    // Reject things that look like dates, years or plain counters.
    if (/^\d{4}-\d{2}-\d{2}$/.test(s.trim())) return false;
    return /^\+/.test(s.trim()) || /^0/.test(s.trim()) || /[ -]/.test(s.trim());
  }

  /** Find PII spans in a string: [{ kind, start, end, value }], non-overlapping. */
  function detect(text) {
    const found = [];
    const taken = (s, e) => found.some((f) => s < f.end && f.start < e);
    for (const det of DETECTORS) {
      det.re.lastIndex = 0;
      let m;
      while ((m = det.re.exec(text))) {
        const value = m[0];
        const start = m.index, end = start + value.length;
        if (!value.trim()) continue;
        if (det.valid && !det.valid(value)) continue;
        if (taken(start, end)) continue;
        found.push({ kind: det.kind, start, end, value });
      }
    }
    return found.sort((a, b) => a.start - b.start);
  }

  // ── Classification of a whole value (used for click-to-anonymize) ────────

  const NAME_TOKEN = /^\p{Lu}[\p{Ll}'’-]+$/u;
  function classify(value, hint = "") {
    const v = String(value).trim();
    const h = String(hint).toLowerCase();
    if (!v) return "empty";
    const spans = detect(v);
    if (spans.length === 1 && spans[0].start === 0 && spans[0].end === v.length) return spans[0].kind;
    if (/password/.test(h)) return "password";
    if (/e-?mail/.test(h)) return "email";
    if (/tel|phone|puhelin/.test(h)) return "phone";
    if (/name|nimi/.test(h)) return "name";
    if (/^\d{1,4}[./-]\d{1,2}[./-]\d{1,4}$/.test(v)) return "date";
    if (/^[-+]?\d[\d\s.,]*$/.test(v)) return "number";
    const words = v.split(/\s+/);
    if (words.length >= 2 && words.length <= 4 && words.every((w) => NAME_TOKEN.test(w))) return "name";
    if (/^\p{L}[\p{L}\s.-]*\s\d+\s?[A-Za-z]?(?:\s?\d+)?,?/u.test(v)) return "address";
    return "text";
  }

  // ── Fake generators ──────────────────────────────────────────────────────

  function scrambleShape(value, rand) {
    // Keep length, case, digits-vs-letters and punctuation; randomize the rest.
    const lower = "abcdefghijklmnoprstuvy";
    let out = "";
    for (const ch of String(value)) {
      if (/\d/.test(ch)) out += String(Math.floor(rand() * 10));
      else if (/\p{Lu}/u.test(ch)) out += PS.pick(rand, lower).toUpperCase();
      else if (/\p{Ll}/u.test(ch)) out += PS.pick(rand, lower);
      else out += ch;
    }
    return out;
  }

  function fakeName(rand, original) {
    const parts = String(original).trim().split(/\s+/);
    const first = PS.pick(rand, FIRST), last = PS.pick(rand, LAST);
    if (parts.length === 1) return first;
    if (parts.length >= 3) return `${first} ${PS.pick(rand, FIRST)} ${last}`;
    return `${first} ${last}`;
  }

  function hetuFor(rand) {
    const d = 1 + Math.floor(rand() * 28), mo = 1 + Math.floor(rand() * 12), y = 50 + Math.floor(rand() * 49);
    const date = `${String(d).padStart(2, "0")}${String(mo).padStart(2, "0")}${String(y).padStart(2, "0")}`;
    const ind = String(900 + Math.floor(rand() * 99)); // 900–999: reserved for test/temporary IDs
    return `${date}-${ind}${HETU_CHARS[Number(date + ind) % 31]}`;
  }

  /**
   * Draw candidates until one is no longer than the original: snapshots keep element sizes, so a
   * longer fake would wrap or overflow into neighbouring content. Falls back to the shortest draw.
   */
  function fitting(original, draw, fallback, maxLen) {
    const max = maxLen ?? String(original).trim().length;
    let best = null;
    for (let i = 0; i < 16; i++) {
      const c = draw();
      if (c !== original && c.length <= max) return c;
      if (!best || c.length < best.length) best = c;
    }
    return fallback && best.length > max ? fallback(best) : best;
  }

  /** Seeded, checksum-valid Finnish IBAN that never equals the original. */
  function fakeIban(rand, original) {
    const norm = (v) => v.replace(/\s/g, "").toUpperCase();
    for (let attempt = 0; attempt < 5; attempt++) {
      let bban = "";
      for (let i = 0; i < 14; i++) bban += String(Math.floor(rand() * 10));
      let rem = 0;
      for (const d of `${bban}151800`) rem = (rem * 10 + Number(d)) % 97; // "FI00" → 15 18 00
      const iban = `FI${String(98 - rem).padStart(2, "0")}${bban}`;
      if (iban !== norm(original)) return iban.replace(/(.{4})(?=.)/g, "$1 ");
    }
    return "FI21 1234 5600 0007 85";
  }

  /** Deterministic replacement for `value` of the given kind. */
  function fake(value, kind, salt = "") {
    return fakeWith(value, kind, PS.prng(`${salt}|${kind}|${value}`));
  }

  /**
   * A replacement of `kind` drawn from `rand`. `maxLen` caps the length (default: the original's), so a caller
   * that seeds by slot instead of by value (neutral data) can keep the size coarse.
   */
  function fakeWith(value, kind, rand, maxLen) {
    switch (kind) {
      case "empty": return value;
      case "email": return fitting(value, () => {
        const ascii = (s) => s.normalize("NFD").replace(/[^\x00-\x7f]/g, "");
        const f = ascii(PS.pick(rand, FIRST).toLowerCase()), l = ascii(PS.pick(rand, LAST).toLowerCase());
        return rand() < 0.5 ? `${f}.${l}@example.com` : `${f[0]}.${l}@example.com`;
      }, (v) => {
        // Too short for example.com: use the reserved .test TLD (RFC 6761), trimmed to fit.
        const room = Math.max(1, (maxLen ?? String(value).trim().length) - 7);
        return `${v[0] || "x"}@${"example".slice(0, room)}.test`;
      }, maxLen);
      case "name": return fitting(value, () => fakeName(rand, value), null, maxLen);
      case "phone": {
        // Keep the country code / leading zero so the number still reads as local.
        const keep = (/^\s*(?:\+\d{1,3}[ -]?|0)/.exec(value) || [""])[0].length;
        return value.slice(0, keep) + value.slice(keep).replace(/\d/g, () => String(Math.floor(rand() * 10)));
      }
      case "hetu": return hetuFor(rand);
      case "iban": return fakeIban(rand, value);
      case "card": return "4242 4242 4242 4242";
      case "ipv4": return `192.0.2.${1 + Math.floor(rand() * 254)}`; // TEST-NET-1
      case "ipv6": return `2001:db8::${Math.floor(rand() * 0xffff).toString(16)}`;
      case "url-secret": return value.replace(/([?&](?:token|key|secret|sig|signature|auth|code|session|sid)=)[^&\s]+/gi, "$1REDACTED");
      case "password": return "••••••••"; // fixed length: never reveal the real length
      case "address": return fitting(value, () => `${PS.pick(rand, STREETS)} ${1 + Math.floor(rand() * 40)}, ${PS.pick(rand, CITIES)}`, null, maxLen);
      case "date":
      case "number": return scrambleShape(value, rand);
      default: return scrambleShape(value, rand);
    }
  }

  /** Same-shape lorem text (keeps word lengths roughly, punctuation and case). */
  function lorem(value, salt = "") {
    const rand = PS.prng(`lorem|${salt}|${value}`);
    return String(value).replace(/\p{L}+/gu, (word) => {
      let w = PS.pick(rand, LOREM);
      while (w.length < word.length) w += PS.pick(rand, LOREM);
      w = w.slice(0, Math.max(1, word.length));
      return /^\p{Lu}/u.test(word) ? w[0].toUpperCase() + w.slice(1) : w;
    });
  }

  /** Replace all detected PII spans in a string. Returns { text, hits }. */
  function anonymizeText(text, salt = "") {
    const hits = detect(text);
    if (!hits.length) return { text, hits };
    let out = "", pos = 0;
    for (const h of hits) {
      out += text.slice(pos, h.start) + fake(h.value, h.kind, salt);
      pos = h.end;
    }
    return { text: out + text.slice(pos), hits };
  }

  PS.anonymize = { detect, classify, fake, fakeWith, lorem, anonymizeText, isValidHetu, isValidIban, luhn };
})((globalThis.Palikkashot = globalThis.Palikkashot || {}));
