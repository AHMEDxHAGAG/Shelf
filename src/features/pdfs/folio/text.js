// Adapted for Shelf on 28 December 2026 from Folio's text.js and words.js, d973579.
// Copyright (C) 2026 proclus381, GPL-3.0-only.
// Use the reader's PDF.js page, centered sheet geometry and in-memory cache only.
// (Chinese runs on from line to line without a space)
const LONG = /([\u3000-\u30ff\u3400-\u9fff\uf900-\ufaff\uff00-\uff60]) *\n *(?=[\u3000-\u30ff\u3400-\u9fff\uf900-\ufaff\uff00-\uff60])/g;
/** Text as it is copied: a word broken at a line's end whole again, the lines run on. */
export const plain = (s) => s.replace(/(\p{L})[-\u2010\u00ad¬]\n(?=\p{Ll})/gu, '$1').replace(/\u00ad\n/g, '').replace(/[\u00ad\u2060]/g, '').replace(LONG, '$1').replace(/\s*\n\s*/g, ' ').replace(/ {2,}/g, ' ').trim();

// ------------------------------------------------------------------ a page's words
// Apply the viewport to the PDF text matrix without importing PDF.js a second time.
function textTransform([a, b, c, d, e, f], [x, y, u, v, tx, ty]) {
  return [a * x + c * y, b * x + d * y, a * u + c * v, b * u + d * v, a * tx + c * ty + e, b * tx + d * ty + f];
}

let ruler = null;
const FACE = 100;
/** How far each letter of a run reaches (0 … 1 of the run), measured in a type like its own. */
function reach(str, family) {
  ruler ||= typeof document !== 'undefined' && document.createElement('canvas').getContext('2d');
  // Bound the cost of measuring long runs in unusual or malformed PDFs.
  if (!ruler?.measureText || str.length > 256)
    return Float32Array.from({ length: str.length + 1 }, (_, i) => i / str.length);
  const font = `${FACE}px ${/mono/.test(family) ? 'monospace' : /sans/.test(family) ? 'sans-serif' : "serif"}`;
  if (ruler.font !== font) ruler.font = font;
  const all = ruler.measureText(str).width || 1;
  const out = new Float32Array(str.length + 1);
  for (let i = 1; i < str.length; i++) out[i] = ruler.measureText(str.slice(0, i)).width / all;
  out[str.length] = 1;
  return out;
}

/**
 * A page's text, its lines ending in '\n'. With `place` (the page box's width against its height) also where it stands:
 * for every letter its left and right (xs, xe), and the lines: { a, b (from which letter to which), x0, x1, y0, y1, base,
 * h (the size of its type), pitch (to the next line) }. All in the page box: u from its left edge, v from its head, both
 * 0 … 1, as marks are kept.
 */
export function pageWords({ items, styles }, vp, place) {
  // Excessively dense text layers can make grouping and measuring glyphs
  // expensive. Keep freehand drawing available for those pages.
  if (items.length > 12000 || items.some(it => typeof it.str !== 'string') ||
      items.reduce((n, it) => n + it.str.length, 0) > 60000) return null;
  // PDF.js transforms positions using /UserUnit, but returns text widths and
  // heights in unscaled page units. Keep our adjustments local to this reader.
  const scale = (vp.userUnit || 1) * (vp.scale || 1);
  items = items.map(it => ({ ...it, width: it.width * scale, height: it.height * scale }));
  let down = 0;
  let all = 0;
  for (const it of items) {
    const k = it.str.trim().length;
    all += k;
    if (styles[it.fontName] && styles[it.fontName].vertical) down += k;
  }
  if (down > 0.5 * all) {
    return readColumns(items, styles, vp, place);
  }
  let sx = 1 / vp.width;
  let sy = 1 / vp.height;
  let ox = 0;
  let oy = 0;
  if (place) {
    // (the page lies in the box as renderPageToCanvas puts it there)
    const own = vp.width / vp.height;
    if (own > place) {
      sy *= place / own;
      oy = (1 - place / own) / 2;
    } else {
      sx *= own / place;
      ox = (1 - own / place) / 2;
    }
  }
  let str = '';
  const xs = [];
  const xe = [];
  const lines = [];
  let L = null;
  let big = null;
  const add = (s, a, b) => {
    for (let i = 0; i < s.length; i++) {
      xs.push(a);
      xe.push(b);
    }
    str += s;
  };
  const close = () => {
    if (!L) return;
    L.b = str.length;
    if (str.slice(L.a).trim()) lines.push(L);
    // (a large initial begins the word that goes on beside it)
    big = L.b - L.a < 3 && /^\p{Lu}\u00ad?$/u.test(str.slice(L.a)) ? L : null;
    add('\n', L.x1, L.x1);
    L = null;
  };
  let ours = 0;
  for (const it of items) if (OURS.test(it.str)) ours += it.str.trim().length;
  const fromRight = ours > 0.5 * all;
  let sign = ''; // (Hebrew, Arabic: the vowel of a word's last letter, which comes by itself before the word)
  for (let k = 0; k < items.length; k++) {
    const it = items[k];
    if (!it.width && /^\s*\p{M}+$/u.test(it.str)) {
      let next = k + 1;
      while (next < items.length && !items[next].str.trim()) next++;
      if (next < items.length && OURS.test(items[next].str)) {
        sign = it.str.trim();
        continue;
      }
    }
    if (sign && it.str.trim()) {
      it.str += sign;
      sign = '';
    }
    // (type/compose.js: a soft hyphen before the last letter says that the word goes on in the next line)
    if (/\u00ad.$/u.test(it.str)) it.str = it.str.replace(/\u00ad(.)$/u, '$1\u00ad');
    if (!it.str) {
      if (it.hasEOL) close();
      continue;
    }
    const m = textTransform(vp.transform, it.transform);
    const h = Math.hypot(m[2], m[3]) || 1;
    const turned = m[0] < 0 || Math.abs(m[1]) > 0.2 * Math.abs(m[0]);
    const x0 = m[4];
    const x1 = turned ? x0 + h : x0 + it.width;
    const base = m[5];
    const left = !turned && (it.dir === 'rtl' || OURS.test(it.str)); // (Hebrew, Arabic: read from the right)
    if (L) {
      const level = Math.abs(base - L.by) < 0.5 * Math.max(h, L.hy) && !turned && !L.turned;
      // (a line from the right goes on at its left; a few Latin words in it begin further on, and come back)
      const back = level && (left || L.left) && x1 < L.qx + 0.6 * L.hy;
      if (back || (level && L.left && x0 > L.wx - 0.6 * L.hy && x1 < L.px)) {
        if ((back ? L.qx - x1 : x0 - L.wx) > 0.16 * Math.min(h, L.hy)) if (!/[\s\u00ad]$/.test(str) && !/^\s/.test(it.str)) add(' ', ox + x1 * sx, ox + Math.max(x1, L.qx) * sx);
      } else if (!level || x0 <= L.px - 0.6 * L.hy || x0 >= L.px + 2.6 * Math.max(h, L.hy)) close();
      else if (x0 - L.px > 0.16 * Math.min(h, L.hy) && !/[\s\u00ad]$/.test(str) && !/^\s/.test(it.str)) add(' ', ox + L.px * sx, ox + x0 * sx);
    }
    if (!it.str.trim()) {
      if (L && !/\u00ad$/.test(str)) add(it.str, ox + x0 * sx, ox + x1 * sx);
      if (it.hasEOL) close();
      continue;
    }
    if (!L && big && big.hy > 1.7 * h && x0 - big.px < 1.2 * h && x0 > big.px - 0.3 * big.hy && /^\p{L}/u.test(it.str)) {
      str = str.slice(0, -1);
      xs.pop();
      xe.pop();
    }
    big = L ? big : null;
    if (!L) L = { a: str.length, b: 0, x0: Infinity, x1: 0, y0: Infinity, y1: 0, base: 0, h: 0, by: base, hy: h, px: x1, qx: x0, wx: x1, left: fromRight, turned };
    const st = styles[it.fontName] || {};
    const up = Math.min(0.95, Math.max(0.68, st.ascent || 0.8));
    const down = Math.min(0.34, Math.max(0.16, -(st.descent || -0.2)));
    if (h > L.hy) {
      L.by = base;
      L.hy = h;
    }
    L.left ||= left;
    L.px = Math.max(L.px, x1);
    L.qx = Math.min(L.qx, x0);
    L.wx = x1; // (where the last word ends)
    L.x0 = Math.min(L.x0, ox + x0 * sx);
    L.x1 = Math.max(L.x1, ox + x1 * sx);
    L.y0 = Math.min(L.y0, oy + (base - up * h) * sy);
    L.y1 = Math.max(L.y1, oy + (base + down * h) * sy);
    L.base = oy + L.by * sy;
    L.h = L.hy * sy;
    if (place && !turned && it.str.length > 1) {
      const r = reach(it.str, st.fontFamily || '');
      for (let i = 0; i < it.str.length; i++) {
        const [a, b] = left ? [1 - r[i + 1], 1 - r[i]] : [r[i], r[i + 1]];
        xs.push(ox + (x0 + a * it.width) * sx);
        xe.push(ox + (x0 + b * it.width) * sx);
      }
      str += it.str;
    } else add(it.str, ox + x0 * sx, ox + x1 * sx);
    if (it.hasEOL) close();
  }
  close();
  if (lines.length > 2000) return null;
  // from each line to the one under it
  for (const l of lines) {
    let d = Infinity;
    for (const o of lines) if (o !== l && Math.min(o.x1, l.x1) > Math.max(o.x0, l.x0)) d = Math.min(d, Math.abs(o.base - l.base) || Infinity);
    l.pitch = Number.isFinite(d) ? Math.max(d, 0.7 * l.h) : 1.3 * l.h;
  }
  return { str, xs, xe, lines, place };
}

/**
 * A page of Chinese in columns, from the right to the left, its small remarks in two rows. The signs come in any order (a
 * column's signs are of several faces): they are put together by where they stand. As readPage gives it, but that a line
 * runs down (`down`), and ys, ye say how far each letter reaches there.
 */
function readColumns(items, styles, vp, place) {
  const W = vp.width;
  const H = vp.height;
  let [kx, ky, ox, oy] = [1 / W, 1 / H, 0, 0];
  if (place) {
    const own = W / H;
    if (own > place) (ky *= place / own), (oy = (1 - place / own) / 2);
    else (kx *= own / place), (ox = (1 - own / place) / 2);
  }
  const bits = []; // { s, x (its middle), y0, y1, h (its size) }
  for (const it of items) {
    if (!it.str.trim()) continue;
    const m = textTransform(vp.transform, it.transform);
    const h = Math.hypot(m[2], m[3]) || 1;
    if (styles[it.fontName] && styles[it.fontName].vertical) bits.push({ s: it.str, x: m[4], y0: m[5], y1: m[5] + it.height, h });
    else if (Math.abs(m[1]) > 0.2 * Math.abs(m[0])) bits.push({ s: it.str, x: m[4] + 0.28 * h, y0: m[5], y1: m[5] + it.width, h: h / 0.92, word: 1 });
    else bits.push({ s: it.str, x: m[4] + it.width / 2, y0: m[5] - 0.88 * h, y1: m[5] + 0.12 * h, h });
  }
  // the size most of it has; what is much smaller is a remark
  const sizes = new Map();
  for (const b of bits) if (!b.word) sizes.set(Math.round(b.h * 4), (sizes.get(Math.round(b.h * 4)) || 0) + b.s.length);
  const most = [...sizes].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0];
  let S = most ? most[0] / 4 : 12;
  const larger = [...sizes].filter(([h, n]) => h / 4 > 1.4 * S && h / 4 < 2.1 * S && n > 0.06 * most[1]); // (a page that is mostly remarks)
  if (larger.length) S = larger.sort((a, b) => b[1] - a[1])[0][0] / 4;
  bits.sort((a, b) => b.x - a.x || a.y0 - b.y0);
  if (bits.length > 5000) return null;
  const cols = []; // { x, h, bits }
  for (const b of bits) {
    const c = cols.find((q) => Math.abs(q.x - b.x) < 0.17 * Math.max(b.h, q.h) && (b.word || q.word || Math.abs(q.h - b.h) < 0.12 * q.h));
    if (c) c.bits.push(b), b.word || (c.word = 0);
    else cols.push({ x: b.x, h: b.h, bits: [b], word: b.word });
  }
  const main = cols.filter((c) => c.h > 0.72 * S);
  const small = cols.filter((c) => c.h <= 0.72 * S);
  const xs0 = main.map((c) => c.x).sort((a, b) => a - b);
  const gaps = xs0.slice(1).map((x, i) => x - xs0[i]).filter((g) => g > 0.6 * S).sort((a, b) => a - b);
  const cw = gaps.length ? gaps[gaps.length >> 1] : 1.5 * S;
  for (const c of cols) c.rows = [];
  const alone = [];
  for (const c of small) {
    const to = main.reduce((q, k) => (Math.abs(k.x - c.x) < 0.45 * cw && (!q || Math.abs(k.x - c.x) < Math.abs(q.x - c.x)) ? k : q), null);
    if (to) to.rows.push(c);
    else alone.push(c);
  }
  let str = '';
  const [xs, xe, ys, ye] = [[], [], [], []];
  const lines = [];
  const put = (list, x, h) => {
    const L = { a: str.length, b: 0, x0: ox + (x - 0.56 * h) * kx, x1: ox + (x + 0.56 * h) * kx, y0: 1, y1: 0, base: 0, h: h * ky, pitch: (h > 0.72 * S ? cw : 0.47 * cw) * ky, down: true };
    let last = null;
    const add = (c, y0, y1) => {
      for (let k = 0; k < c.length; k++) {
        xs.push(L.x0);
        xe.push(L.x1);
        ys.push(oy + y0 * ky);
        ye.push(oy + y1 * ky);
      }
      str += c;
    };
    for (const b of list) {
      if (last && last.word && b.word) add(' ', last.y1, b.y0);
      const cs = [...b.s];
      const each = (b.y1 - b.y0) / cs.length;
      cs.forEach((c, k) => add(c, b.y0 + k * each, b.y0 + (k + 1) * each));
      last = b;
    }
    L.b = str.length;
    L.y0 = ys[L.a];
    L.y1 = ye[L.b - 1];
    L.base = L.y1;
    lines.push(L);
    add('\n', last.y1, last.y1);
  };
  for (const c of [...main, ...alone].sort((a, b) => b.x - a.x)) {
    put(c.bits.sort((a, b) => a.y0 - b.y0), c.x, c.h);
    // its remarks, from the top: of each the right row, then the left one
    const notes = [];
    for (const r of c.rows) {
      let part = null;
      for (const b of r.bits.sort((p, q) => p.y0 - q.y0)) {
        if (!part || b.y0 - part.y1 > 0.7 * r.h) notes.push((part = { x: r.x, h: r.h, y0: b.y0, y1: b.y1, bits: [] }));
        part.bits.push(b);
        part.y1 = b.y1;
      }
    }
    notes.sort((a, b) => (Math.abs(a.y0 - b.y0) < 0.5 * a.h ? b.x - a.x : a.y0 - b.y0));
    for (const n of notes) put(n.bits, n.x, n.h);
  }
  return { str, xs, xe, ys, ye, lines, place, down: true };
}

const OURS = /[\p{Script=Hebrew}\p{Script=Arabic}]/u;
const LETTER = /[\p{L}\p{M}\p{N}\p{Sk}'’ʼ\u00ad]/u;
const ONE = /[\u3400-\u9fff\uf900-\ufaff\ud840-\udfff]/;
let words = null; // (which Chinese signs make a word, where the browser knows)

/** The letter at a spot of the page: { line, i } (i between a line's a and b), or null further from any line than `slack` line heights. */
export function letterAt(t, u, v, slack = Infinity, keep = null) {
  if (!t || !t.lines.length) return null;
  let best = null;
  let far = Infinity;
  for (const l of t.lines) {
    if (l.turned) continue;
    if (l.down) {
      const dx = (Math.max(0, Math.abs(u - (l.x0 + l.x1) / 2) - (l === keep ? 0.72 : 0.5) * (l.pitch / t.place)) * t.place) / l.h;
      const d = dx * 3 + Math.max(0, l.y0 - v, v - l.y1) / l.h;
      if (d < far) [far, best] = [d, l];
      continue;
    }
    const mid = (l.y0 + l.y1) / 2;
    const half = (l.y1 - l.y0) / 2;
    const dy = Math.max(0, Math.abs(v - mid) - (l === keep ? 0.72 * l.pitch : Math.min(half, 0.5 * l.pitch))) / l.h;
    const dx = (Math.max(0, l.x0 - u, u - l.x1) * t.place) / l.h;
    const d = dy * 3 + dx;
    if (d < far) {
      far = d;
      best = l;
    }
  }
  if (!best || far > slack) return null;
  let i = best.a;
  if (best.left) {
    // (its letters come in no order from left to right: the nearest one)
    let near = Infinity;
    for (let k = best.a; k < best.b; k++) {
      const d = Math.max(0, t.xs[k] - u, u - t.xe[k]) + (/\s/.test(t.str[k]) ? 1e-4 : 0);
      if (d < near) [near, i] = [d, k];
    }
    return { line: best, i };
  }
  while (i < best.b - 1 && (best.down ? t.ye[i] < v : t.xe[i] < u)) i++;
  return { line: best, i };
}

/** The word around letter i: [from, to), or null between words. */
export function wordAt(t, i) {
  if (!LETTER.test(t.str[i] || '')) {
    if (i > 0 && LETTER.test(t.str[i - 1])) i--;
    else return null;
  }
  let a = i;
  let b = i + 1;
  while (a > 0 && LETTER.test(t.str[a - 1])) a--;
  while (b < t.str.length && LETTER.test(t.str[b])) b++;
  if (ONE.test(t.str[i]) && b - a > 1) {
    // (Chinese has no spaces between its words)
    const from = Math.max(a, i - 24);
    try {
      words ||= new Intl.Segmenter('zh', { granularity: 'word' });
      for (const w of words.segment(t.str.slice(from, Math.min(b, i + 24)))) if (from + w.index <= i && from + w.index + w.segment.length > i) return [from + w.index, from + w.index + w.segment.length];
    } catch {
      return [i, i + String.fromCodePoint(t.str.codePointAt(i)).length];
    }
  }
  return [a, b];
}

/** Where letters a … b stand: one box a line, { line, x0, x1, y0, y1, a, b }. */
export function boxes(t, a, b) {
  const out = [];
  for (const line of t.lines) {
    let i = Math.max(a, line.a);
    let j = Math.min(b, line.b);
    while (i < j && /\s/.test(t.str[i])) i++;
    while (j > i && /\s/.test(t.str[j - 1])) j--;
    if (i >= j) continue;
    if (line.left) {
      let [x0, x1] = [Infinity, -Infinity];
      for (let k = i; k < j; k++) [x0, x1] = [Math.min(x0, t.xs[k]), Math.max(x1, t.xe[k])];
      out.push({ line, x0, x1, y0: line.y0, y1: line.y1, a: i, b: j });
      continue;
    }
    out.push(line.down ? { line, x0: line.x0, x1: line.x1, y0: t.ys[i], y1: t.ye[j - 1], a: i, b: j } : { line, x0: t.xs[i], x1: t.xe[j - 1], y0: line.y0, y1: line.y1, a: i, b: j });
  }
  return out;
}

/** The words a highlighter's stroke lies on (one drawn free, or before strokes kept their words). */
export function wordsUnder(t, s) {
  let x0 = 1;
  let x1 = 0;
  let y0 = 1;
  let y1 = 0;
  for (let i = 0; i < s.pts.length; i += 2) {
    x0 = Math.min(x0, s.pts[i]);
    x1 = Math.max(x1, s.pts[i]);
    y0 = Math.min(y0, s.pts[i + 1]);
    y1 = Math.max(y1, s.pts[i + 1]);
  }
  const out = [];
  for (const l of t.lines) {
    if (l.turned) continue;
    const mid = l.down ? (l.x0 + l.x1) / 2 : l.base - 0.25 * l.h;
    const near = (0.45 * l.h) / (l.down ? t.place : 1);
    if (l.down ? mid < x0 - near || mid > x1 + near : mid < y0 - near || mid > y1 + near) continue;
    let a = -1;
    let b = -1;
    for (let i = l.a; i < l.b; i++) {
      const c = l.down ? (t.ys[i] + t.ye[i]) / 2 : (t.xs[i] + t.xe[i]) / 2;
      if (l.down ? c < y0 || c > y1 : c < x0 || c > x1) continue;
      if (a < 0) a = i;
      b = i + 1;
    }
    if (a >= 0) out.push(t.str.slice(a, b));
  }
  return out.join('\n');
}

/** Where a page's own text begins and ends (letters of it): without a running head, a page number or a note's far foot. */
export function bodyOf(t) {
  const all = t.lines.filter((l) => l.b > l.a);
  if (!all.length) return [0, 0];
  // (by where they stand: in the file a page number may well come first)
  let ls = all.slice().sort((a, b) => a.base - b.base);
  if (ls.length >= 6 && !ls[0].down) {
    const gap = (i) => ls[i + 1].base - ls[i].base;
    const gaps = ls.slice(1).map((_, i) => gap(i)).filter((g) => g > 0.2 * ls[0].h);
    const usual = gaps.sort((a, b) => a - b)[Math.floor(gaps.length / 3)] || 0;
    const last = ls.length - 1;
    const foot = gap(last - 1) > 1.5 * usual && ls[last].x1 - ls[last].x0 < 0.3;
    ls = ls.slice(gap(0) > 1.5 * usual ? 1 : 0, foot ? last : last + 1);
  }
  return [Math.min(...ls.map((l) => l.a)), Math.max(...ls.map((l) => l.b))];
}
