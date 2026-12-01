// Testo e Markdown impaginati in pagine A4 vettoriali (font standard PDF), senza dipendenze.
// Usato dall'app (anteprima su canvas + esportazione con pdf-lib) e dalla CLI.
// Flusso: parseMarkdown/parseText → blocchi → layoutDoc → pagine di operazioni (testo, rettangoli, linee)
// → drawPdf (pdf-lib) o drawCanvas (anteprima).

export const TEXT_EXT = ['md', 'markdown', 'txt'];
export const PAGE = { w: 595.28, h: 841.89, margin: 56 };

const BODY = 10.5;
const MONO = 9;
const LH = 1.45;
const HEAD = [0, 20, 16, 13.5, 12, 11, 10.5];
const COLOR = { text: [0.12, 0.12, 0.12], dim: [0.42, 0.42, 0.42], link: [0.1, 0.33, 0.75], codeBg: [0.95, 0.95, 0.95], rule: [0.82, 0.82, 0.82], headBg: [0.93, 0.93, 0.93] };

const FONT_NAMES = {
  regular: 'Helvetica', bold: 'Helvetica-Bold', italic: 'Helvetica-Oblique', boldItalic: 'Helvetica-BoldOblique',
  mono: 'Courier', monoBold: 'Courier-Bold',
};
const CSS_FONT = {
  regular: ['', 'Helvetica, Arial, sans-serif'], bold: ['bold ', 'Helvetica, Arial, sans-serif'],
  italic: ['italic ', 'Helvetica, Arial, sans-serif'], boldItalic: ['italic bold ', 'Helvetica, Arial, sans-serif'],
  mono: ['', '"Courier New", Courier, monospace'], monoBold: ['bold ', '"Courier New", Courier, monospace'],
};

/** Incorpora i 6 font standard (nessun file da caricare). */
export async function embedFonts(pdfDoc) {
  const fonts = {};
  for (const [k, name] of Object.entries(FONT_NAMES)) fonts[k] = await pdfDoc.embedFont(name);
  return fonts;
}

// ---------- caratteri: i font standard coprono solo WinAnsi ----------

const charsets = new WeakMap();
const REPLACE = { '→': '->', '←': '<-', '⇒': '=>', '↔': '<->', '≤': '<=', '≥': '>=', '≠': '!=', '✓': 'v', '✔': 'v', '✗': 'x', '✘': 'x', '☐': '[ ]', '☑': '[x]', '◦': '-', '▪': '•', ' ': ' ', ' ': ' ', '​': '' };

function clean(text, font) {
  let set = charsets.get(font);
  if (!set) charsets.set(font, (set = new Set(font.getCharacterSet())));
  let out = '';
  for (const ch of text) {
    const cp = ch.codePointAt(0);
    if (set.has(cp)) out += ch;
    else if (ch in REPLACE) out += REPLACE[ch];
    // emoji e simboli non rappresentabili: omessi (selettori di variante, joiner, dingbat, simboli vari)
    else if (cp >= 0x1f000 || (cp >= 0x2600 && cp <= 0x27bf) || (cp >= 0xfe00 && cp <= 0xfe0f) || cp === 0x200d) continue;
    else out += '?';
  }
  return out;
}

// ---------- parsing ----------

/** Testo semplice: paragraphi separati da righe vuote, a capo mantenuti. */
export function parseText(src) {
  return normalize(src).split(/\n\s*\n/).filter((p) => p.trim())
    .map((p) => ({ type: 'para', inlines: p.split('\n').flatMap((line, i) => (i ? [{ br: true }, { text: line }] : [{ text: line }])) }));
}

const normalize = (s) => s.replace(/^﻿/, '').replace(/\r\n?/g, '\n').replace(/\t/g, '    ');

const RE = {
  fence: /^\s{0,3}(`{3,}|~{3,})/,
  heading: /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/,
  hr: /^\s{0,3}([-*_])(\s*\1){2,}\s*$/,
  quote: /^\s{0,3}>\s?(.*)$/,
  item: /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/,
  tableSep: /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/,
  setext: /^\s{0,3}(=+|-+)\s*$/,
};

const splitRow = (line) => {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
  return s.split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, '|'));
};

export function parseMarkdown(src) {
  const lines = normalize(src).split('\n');
  const blocks = [];
  let para = null;     // righe del paragrafo in corso
  let indents = [];    // rientri degli elenchi aperti
  let lastItem = null; // ultima voce d'elenco (per le righe di continuazione)

  const joinLines = (ls) => ls.map((l, i) => (i < ls.length - 1 && /( {2,}|\\)$/.test(l) ? l.replace(/( {2,}|\\)$/, '\n') : l.trim() + ' ')).join('').trim();
  const flush = () => {
    if (para) blocks.push({ type: 'para', inlines: parseInline(joinLines(para)) });
    para = null;
  };
  const endList = () => { indents = []; lastItem = null; };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim()) { flush(); if (lastItem) lastItem.blank = true; continue; }

    const fence = RE.fence.exec(line);
    if (fence) {
      flush(); endList();
      const body = [];
      while (++i < lines.length && !lines[i].trim().startsWith(fence[1])) body.push(lines[i]);
      blocks.push({ type: 'code', lines: body });
      continue;
    }
    if (para && !lastItem && RE.setext.test(line)) {
      const level = line.trim()[0] === '=' ? 1 : 2;
      blocks.push({ type: 'heading', level, inlines: parseInline(joinLines(para)) });
      para = null;
      continue;
    }
    const h = RE.heading.exec(line);
    if (h) { flush(); endList(); blocks.push({ type: 'heading', level: h[1].length, inlines: parseInline(h[2]) }); continue; }
    if (RE.hr.test(line)) { flush(); endList(); blocks.push({ type: 'hr' }); continue; }
    if (RE.quote.test(line)) {
      flush(); endList();
      const inner = [];
      for (; i < lines.length && RE.quote.test(lines[i]); i++) inner.push(RE.quote.exec(lines[i])[1]);
      i--;
      blocks.push({ type: 'quote', blocks: parseMarkdown(inner.join('\n')) });
      continue;
    }
    if (line.includes('|') && i + 1 < lines.length && RE.tableSep.test(lines[i + 1]) && lines[i + 1].includes('-')) {
      flush(); endList();
      const header = splitRow(line);
      const align = splitRow(lines[i + 1]).map((c) => (c.endsWith(':') ? (c.startsWith(':') ? 'center' : 'right') : 'left'));
      const rows = [];
      for (i += 2; i < lines.length && lines[i].trim() && lines[i].includes('|'); i++) rows.push(splitRow(lines[i]));
      i--;
      const n = header.length;
      const fit = (r) => Array.from({ length: n }, (_, k) => parseInline(r[k] || ''));
      blocks.push({ type: 'table', align, header: fit(header), rows: rows.map(fit) });
      continue;
    }
    const it = RE.item.exec(line);
    if (it) {
      flush();
      const indent = it[1].length;
      while (indents.length && indent < indents[indents.length - 1]) indents.pop();
      if (!indents.length || indent > indents[indents.length - 1]) indents.push(indent);
      const ordered = /\d/.test(it[2]);
      lastItem = { type: 'item', depth: indents.length - 1, marker: ordered ? it[2].replace(')', '.') : null, text: [it[3]] };
      blocks.push(lastItem);
      continue;
    }
    // continuazione di una voce d'elenco (riga rientrata, o subito sotto senza riga vuota)
    if (lastItem && (/^\s{2,}/.test(line) || !lastItem.blank)) {
      if (lastItem.blank) {
        lastItem = { type: 'item', depth: lastItem.depth, marker: '', text: [line] };
        blocks.push(lastItem);
      } else lastItem.text.push(line);
      continue;
    }
    endList();
    if (!para && /^ {4,}/.test(line)) {
      const body = [];
      for (; i < lines.length && (/^ {4,}/.test(lines[i]) || !lines[i].trim()); i++) body.push(lines[i].slice(4));
      i--;
      while (body.length && !body[body.length - 1].trim()) body.pop();
      blocks.push({ type: 'code', lines: body });
      continue;
    }
    (para ||= []).push(line);
  }
  flush();
  for (const b of blocks) if (b.type === 'item') { b.inlines = parseInline(joinLines(b.text)); delete b.text; delete b.blank; }
  return blocks;
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', copy: '©', reg: '®', euro: '€', hellip: '…', mdash: '—', ndash: '–' };
const decode = (s) => s.replace(/&(#\d+|#x[\da-f]+|\w+);/gi, (m, e) => {
  if (e[0] === '#') return String.fromCodePoint(e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : Number(e.slice(1)));
  return ENTITIES[e.toLowerCase()] ?? m;
});

/** Chiusura del delimitatore d (non preceduta da spazio, non dentro un codice). */
function findClose(s, d, from) {
  for (let j = from; j < s.length; j++) {
    if (s[j] === '\\') { j++; continue; }
    if (s[j] === '`') { const k = s.indexOf('`', j + 1); if (k > 0) { j = k; continue; } }
    if (s.startsWith(d, j) && j > from && !/\s/.test(s[j - 1]) && s[j - 1] !== d[0] && s[j + d.length] !== d[0]) {
      if (d[0] === '_' && /\w/.test(s[j + d.length] || '')) continue;
      return j;
    }
  }
  return -1;
}

/** Testo in linea: **grassetto**, *corsivo*, `codice`, ~~barrato~~, [link](url), immagini, <br>. */
export function parseInline(s, st = {}, out = []) {
  let buf = '';
  const push = () => { if (buf) out.push({ ...st, text: decode(buf) }); buf = ''; };
  for (let i = 0; i < s.length;) {
    const c = s[i];
    const rest = () => s.slice(i);
    let m;
    if (c === '\\' && /[\\`*_{}[\]()#+\-.!|>~<]/.test(s[i + 1] || '')) { buf += s[i + 1]; i += 2; continue; }
    if (c === '\n') { push(); out.push({ br: true }); i++; continue; }
    if (c === '`' && (m = /^(`+)([\s\S]*?[^`])\1(?!`)/.exec(rest()))) {
      push(); out.push({ ...st, code: true, text: m[2].replace(/^ ([\s\S]*) $/, '$1') }); i += m[0].length; continue;
    }
    if (c === '!' && (m = /^!\[([^\]]*)\]\(\s*<?([^)\s>]*)>?(?:\s+["'][^"']*["'])?\s*\)/.exec(rest()))) {
      // text = segnaposto, usato se l'immagine non è caricata o è in mezzo al testo
      push(); out.push({ ...st, italic: true, dim: true, image: m[2], alt: m[1], text: `[immagine${m[1] ? `: ${m[1]}` : ''}]` }); i += m[0].length; continue;
    }
    if (c === '[' && (m = /^\[((?:[^\][]|\[[^\]]*\])*)\]\(\s*<?([^)\s>]*)>?(?:\s+["'][^"']*["'])?\s*\)/.exec(rest()))) {
      push(); parseInline(m[1], { ...st, link: m[2] }, out); i += m[0].length; continue;
    }
    if (c === '<') {
      if ((m = /^<(https?:\/\/[^>\s]+|[^@>\s]+@[^>\s]+)>/.exec(rest()))) { push(); out.push({ ...st, link: m[1], text: m[1] }); i += m[0].length; continue; }
      if ((m = /^<br\s*\/?>/i.exec(rest()))) { push(); out.push({ br: true }); i += m[0].length; continue; }
      if ((m = /^<\/?[a-z][^>]*>/i.exec(rest()))) { i += m[0].length; continue; } // altro HTML: ignorato
    }
    if (c === '*' || c === '_' || c === '~') {
      const run = /^(\*+|_+|~+)/.exec(rest())[0];
      const len = c === '~' ? 2 : Math.min(run.length, 3);
      const d = c.repeat(len);
      const ok = run.length >= len && !(c === '_' && /\w/.test(s[i - 1] || '')) && s[i + len] && !/\s/.test(s[i + len]);
      const close = ok ? findClose(s, d, i + len) : -1;
      if (close > 0) {
        push();
        const ns = { ...st };
        if (c === '~') ns.strike = true;
        else { if (len !== 2) ns.italic = true; if (len >= 2) ns.bold = true; }
        parseInline(s.slice(i + len, close), ns, out);
        i = close + len;
        continue;
      }
      buf += run; i += run.length; continue;
    }
    buf += c; i++;
  }
  push();
  return out;
}

/** Sorgenti delle immagini usate nei blocchi (solo quelle disegnabili: paragrafi fatti di sole immagini). */
export function imageSources(blocks, out = new Set()) {
  for (const b of blocks) {
    if (b.type === 'quote') imageSources(b.blocks, out);
    else if (b.type === 'para' && onlyImages(b.inlines)) b.inlines.forEach((r) => r.image && out.add(r.image));
  }
  return out;
}

const onlyImages = (inlines) => inlines.some((r) => r.image) && inlines.every((r) => r.image || r.br || !r.text?.trim());

/**
 * Percorso locale di un'immagine rispetto alla cartella del file (base, separatori / o \).
 * null per indirizzi web e data URL (gestiti a parte).
 */
export function imagePath(src, base) {
  if (!src || /^(https?:|data:)/i.test(src)) return null;
  let p = src.replace(/[?#].*$/, '');
  try { p = decodeURI(p); } catch { /* lasciato com'è */ }
  if (/^file:/i.test(p)) return p.replace(/^file:\/*/i, '').replace(/^(?![a-z]:)/i, '/');
  if (/^([a-z]:)?[\\/]/i.test(p)) return p;
  const parts = (base || '').replace(/[\\/]+$/, '').split(/[\\/]/);
  for (const seg of p.split(/[\\/]/)) {
    if (seg === '..') parts.length > 1 && parts.pop();
    else if (seg && seg !== '.') parts.push(seg);
  }
  return parts.join('/');
}

/** Byte e tipo di un data URL base64 (null se non lo è). */
export function decodeDataUrl(src) {
  const m = /^data:([^;,]*)(;base64)?,(.*)$/is.exec(src || '');
  if (!m) return null;
  const raw = m[2] ? atob(m[3]) : decodeURIComponent(m[3]);
  return { type: m[1].toLowerCase(), bytes: Uint8Array.from(raw, (ch) => ch.charCodeAt(0)) };
}

/** Tipo dell'immagine dai primi byte: 'png' | 'jpg' | null. */
export function imageType(bytes) {
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'png';
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return 'jpg';
  return null;
}

// ---------- impaginazione ----------

function fontKey(st, base) {
  if (st.code) return base === 'bold' || st.bold ? 'monoBold' : 'mono';
  const bold = st.bold || base === 'bold', italic = st.italic || base === 'italic';
  return bold && italic ? 'boldItalic' : bold ? 'bold' : italic ? 'italic' : 'regular';
}

/**
 * Impagina i blocchi. Restituisce le pagine: array di operazioni
 * {t:'text', x, y (linea di base dall'alto), size, font, color, text} | {t:'rect', x, y, w, h, color} | {t:'line', x1, y1, x2, y2, w, color}
 * | {t:'image', x, y, w, h, src}. sizes: Map sorgente → {width, height} in pixel delle immagini caricate.
 */
export function layoutDoc(blocks, fonts, sizes = new Map()) {
  const M = PAGE.margin, W = PAGE.w - 2 * M, BOTTOM = PAGE.h - M;
  const pages = [];
  let ops, y;
  const newPage = () => { ops = []; pages.push(ops); y = M; };
  newPage();
  const ensure = (h) => { if (y + h > BOTTOM && y > M) newPage(); };
  const atTop = () => y === M;

  /** Spezza il testo in righe di larghezza massima width. */
  function breakLines(inlines, width, size, base = 'regular', color = COLOR.text) {
    const lines = [];
    let line = { items: [], w: 0 };
    let pendingSpace = 0;
    const endLine = () => { lines.push(line); line = { items: [], w: 0 }; pendingSpace = 0; };
    const add = (item) => {
      line.items.push({ ...item, x: line.w + pendingSpace });
      line.w += pendingSpace + item.w;
      pendingSpace = 0;
    };
    // parole: pezzi consecutivi senza spazi in mezzo (anche con stili diversi) restano insieme
    const words = [];
    let word = null;
    for (const r of inlines) {
      if (r.br) { words.push({ br: true }); word = null; continue; }
      const key = fontKey(r, base);
      const font = fonts[key];
      const sz = r.code ? size * 0.92 : size;
      const col = r.link ? COLOR.link : r.dim ? COLOR.dim : color;
      for (const part of clean(r.text, font).split(/(\s+)/)) {
        if (!part) continue;
        if (/^\s+$/.test(part)) { words.push({ space: font.widthOfTextAtSize(' ', sz) }); word = null; continue; }
        if (!word) words.push((word = { pieces: [], w: 0 }));
        const w = font.widthOfTextAtSize(part, sz);
        word.pieces.push({ text: part, font: key, size: sz, color: col, w, code: r.code, strike: r.strike, link: r.link });
        word.w += w;
      }
    }
    for (const wd of words) {
      if (wd.br) { endLine(); continue; }
      if (wd.space != null) { if (line.items.length) pendingSpace = Math.max(pendingSpace, wd.space); continue; }
      if (line.items.length && line.w + pendingSpace + wd.w > width) endLine();
      if (wd.w <= width) { wd.pieces.forEach(add); continue; }
      // parola più lunga della riga: spezzata per caratteri
      for (const p of wd.pieces) {
        const font = fonts[p.font];
        let chunk = '';
        for (const ch of p.text) {
          if (line.w + font.widthOfTextAtSize(chunk + ch, p.size) > width && (chunk || line.items.length)) {
            if (chunk) add({ ...p, text: chunk, w: font.widthOfTextAtSize(chunk, p.size) });
            endLine();
            chunk = '';
          }
          chunk += ch;
        }
        if (chunk) add({ ...p, text: chunk, w: font.widthOfTextAtSize(chunk, p.size) });
      }
    }
    if (line.items.length || !lines.length) lines.push(line);
    return lines;
  }

  /** Disegna una riga con linea di base baseline. */
  function emitLine(line, x, baseline, size) {
    for (const it of line.items) {
      const ix = x + it.x;
      if (it.code) ops.push({ t: 'rect', x: ix - 1.5, y: baseline - it.size * 0.85, w: it.w + 3, h: it.size * 1.15, color: COLOR.codeBg });
      ops.push({ t: 'text', x: ix, y: baseline, size: it.size, font: it.font, color: it.color, text: it.text });
      if (it.strike) ops.push({ t: 'line', x1: ix, y1: baseline - size * 0.3, x2: ix + it.w, y2: baseline - size * 0.3, w: 0.6, color: it.color });
      if (it.link) ops.push({ t: 'line', x1: ix, y1: baseline + 1.2, x2: ix + it.w, y2: baseline + 1.2, w: 0.4, color: it.color });
    }
  }

  const baselineOf = (top, size, lh) => top + (lh - size) / 2 + size * 0.8;

  /** Barre verticali delle citazioni per l'altezza h a partire da y. */
  const bars = (ctx, h) => ctx.bars.forEach((bx) => ops.push({ t: 'rect', x: bx, y, w: 2.5, h, color: COLOR.rule }));

  function flow(inlines, ctx, { size = BODY, base = 'regular', align = 'left', first } = {}) {
    const lh = size * LH;
    const lines = breakLines(inlines, ctx.w, size, base, ctx.color);
    lines.forEach((ln, i) => {
      ensure(lh);
      bars(ctx, lh);
      const bl = baselineOf(y, size, lh);
      if (i === 0 && first) first(bl);
      const dx = align === 'right' ? ctx.w - ln.w : align === 'center' ? (ctx.w - ln.w) / 2 : 0;
      emitLine(ln, ctx.x + dx, bl, size);
      y += lh;
    });
  }

  function code(lines, ctx) {
    const font = fonts.mono, lh = MONO * 1.35, pad = 6;
    const cw = font.widthOfTextAtSize('M', MONO);
    const perLine = Math.max(10, Math.floor((ctx.w - 2 * pad) / cw));
    const chunks = [];
    for (const l of lines.length ? lines : ['']) {
      const t = clean(l, font).replace(/\s+$/, '');
      if (!t) chunks.push('');
      for (let k = 0; k < t.length; k += perLine) chunks.push(t.slice(k, k + perLine));
    }
    ensure(lh + pad);
    bars(ctx, pad);
    ops.push({ t: 'rect', x: ctx.x, y, w: ctx.w, h: pad, color: COLOR.codeBg });
    y += pad;
    for (const c of chunks) {
      if (y + lh > BOTTOM) newPage();
      bars(ctx, lh);
      ops.push({ t: 'rect', x: ctx.x, y, w: ctx.w, h: lh, color: COLOR.codeBg });
      if (c) ops.push({ t: 'text', x: ctx.x + pad, y: baselineOf(y, MONO, lh), size: MONO, font: 'mono', color: COLOR.text, text: c });
      y += lh;
    }
    bars(ctx, pad);
    ops.push({ t: 'rect', x: ctx.x, y, w: ctx.w, h: pad, color: COLOR.codeBg });
    y += pad;
  }

  function table(b, ctx) {
    const n = b.header.length, pad = 4, size = BODY * 0.92, lh = size * LH;
    const natural = (cell, base) => breakLines(cell, 1e6, size, base)[0].w;
    const longest = (cell, base) => Math.max(0, ...breakLines(cell, 1e6, size, base)[0].items.map((it) => it.w));
    const nat = [], min = [];
    for (let k = 0; k < n; k++) {
      nat[k] = Math.max(natural(b.header[k], 'bold'), ...b.rows.map((r) => natural(r[k], 'regular'))) + 2 * pad;
      min[k] = Math.min(Math.max(longest(b.header[k], 'bold'), ...b.rows.map((r) => longest(r[k], 'regular'))) + 2 * pad, ctx.w / n);
    }
    const total = nat.reduce((a, v) => a + v, 0);
    let cols = nat;
    if (total > ctx.w) {
      // spazio extra oltre il minimo distribuito in proporzione alla larghezza naturale
      const minSum = min.reduce((a, v) => a + v, 0);
      const extra = Math.max(0, ctx.w - minSum);
      const over = nat.reduce((a, v, k) => a + Math.max(0, v - min[k]), 0) || 1;
      cols = min.map((m, k) => m + (extra * Math.max(0, nat[k] - m)) / over);
    }
    const tw = cols.reduce((a, v) => a + v, 0);
    const xs = cols.reduce((acc, v) => [...acc, acc[acc.length - 1] + v], [ctx.x]);

    const row = (cells, head) => {
      const laid = cells.map((c, k) => breakLines(c, cols[k] - 2 * pad, size, head ? 'bold' : 'regular'));
      const h = Math.max(...laid.map((l) => l.length)) * lh + 2 * pad;
      if (y + h > BOTTOM && y > M) { newPage(); if (!head) { row(b.header, true); } }
      bars(ctx, h);
      if (head) ops.push({ t: 'rect', x: ctx.x, y, w: tw, h, color: COLOR.headBg });
      laid.forEach((lines, k) => lines.forEach((ln, j) => {
        const a = b.align[k] || 'left', free = cols[k] - 2 * pad - ln.w;
        const dx = a === 'right' ? free : a === 'center' ? free / 2 : 0;
        emitLine(ln, xs[k] + pad + dx, baselineOf(y + pad + j * lh, size, lh), size);
      }));
      const line = (x1, y1, x2, y2) => ops.push({ t: 'line', x1, y1, x2, y2, w: 0.6, color: COLOR.rule });
      line(ctx.x, y, ctx.x + tw, y);
      line(ctx.x, y + h, ctx.x + tw, y + h);
      xs.forEach((x) => line(x, y, x, y + h));
      y += h;
    };
    ensure(lh * 2 + 4 * pad);
    row(b.header, true);
    b.rows.forEach((r) => row(r, false));
  }

  /** Immagine a blocco: dimensione naturale (96 dpi), ridotta per stare nella colonna e nella pagina. */
  function picture(r, ctx) {
    const size = sizes.get(r.image);
    if (!size) return flow([r], ctx);
    const k = Math.min(0.75, ctx.w / size.width, (BOTTOM - M) / size.height);
    const w = size.width * k, h = size.height * k;
    ensure(h);
    bars(ctx, h);
    ops.push({ t: 'image', x: ctx.x, y, w, h, src: r.image });
    y += h + 4;
  }

  function render(list, ctx) {
    list.forEach((b, i) => {
      const prev = list[i - 1];
      if (prev?.type === 'item' && b.type !== 'item') y += BODY * 0.45;
      switch (b.type) {
        case 'heading': {
          const size = HEAD[b.level];
          if (!atTop()) y += size * 0.8;
          ensure(size * LH + BODY * LH * 2); // niente titolo in fondo alla pagina
          flow(b.inlines, ctx, { size, base: 'bold' });
          if (b.level <= 2) {
            y += 2;
            ops.push({ t: 'line', x1: ctx.x, y1: y, x2: ctx.x + ctx.w, y2: y, w: b.level === 1 ? 1 : 0.6, color: COLOR.rule });
            y += 4;
          }
          y += size * 0.35;
          break;
        }
        case 'para':
          if (onlyImages(b.inlines)) {
            for (const r of b.inlines) if (r.image) picture(r, ctx);
          } else flow(b.inlines, ctx);
          y += BODY * 0.7;
          break;
        case 'item': {
          const indent = 16 * b.depth;
          const marker = b.marker == null ? ['•', '–', '•'][b.depth % 3] : b.marker;
          const font = fonts.regular;
          const mw = Math.max(12, font.widthOfTextAtSize(marker, BODY) + 6);
          const inner = { ...ctx, x: ctx.x + indent + mw, w: ctx.w - indent - mw };
          flow(b.inlines, inner, { first: (bl) => marker && ops.push({ t: 'text', x: ctx.x + indent, y: bl, size: BODY, font: 'regular', color: ctx.color, text: marker }) });
          y += BODY * 0.25;
          break;
        }
        case 'code':
          code(b.lines, ctx);
          y += BODY * 0.7;
          break;
        case 'quote':
          render(b.blocks, { x: ctx.x + 14, w: ctx.w - 14, color: COLOR.dim, bars: [...ctx.bars, ctx.x + 2] });
          break;
        case 'table':
          table(b, ctx);
          y += BODY * 0.9;
          break;
        case 'hr':
          ensure(14);
          y += 6;
          ops.push({ t: 'line', x1: ctx.x, y1: y, x2: ctx.x + ctx.w, y2: y, w: 0.8, color: COLOR.rule });
          y += 8;
          break;
      }
    });
  }

  render(blocks, { x: M, w: W, color: COLOR.text, bars: [] });
  if (pages.length > 1 && !pages[pages.length - 1].length) pages.pop();
  return pages;
}

/** Testo o Markdown → blocchi. */
export const parseDoc = (text, markdown) => (markdown ? parseMarkdown(text) : parseText(text));

/** Testo o Markdown → pagine impaginate. */
export function layoutText(text, fonts, markdown, sizes) {
  return layoutDoc(parseDoc(text, markdown), fonts, sizes);
}

// ---------- disegno ----------

/** Aggiunge le pagine al documento pdf-lib. lib = { rgb } di pdf-lib; images: Map sorgente → PDFImage incorporata. */
export function drawPdf(pdfDoc, pages, fonts, { rgb }, images = new Map()) {
  const H = PAGE.h;
  const col = (c) => rgb(c[0], c[1], c[2]);
  for (const list of pages) {
    const page = pdfDoc.addPage([PAGE.w, PAGE.h]);
    for (const o of list) {
      if (o.t === 'text') page.drawText(o.text, { x: o.x, y: H - o.y, size: o.size, font: fonts[o.font], color: col(o.color) });
      else if (o.t === 'rect') page.drawRectangle({ x: o.x, y: H - o.y - o.h, width: o.w, height: o.h, color: col(o.color) });
      else if (o.t === 'line') page.drawLine({ start: { x: o.x1, y: H - o.y1 }, end: { x: o.x2, y: H - o.y2 }, thickness: o.w, color: col(o.color) });
      else if (o.t === 'image' && images.get(o.src)) page.drawImage(images.get(o.src), { x: o.x, y: H - o.y - o.h, width: o.w, height: o.h });
    }
  }
}

/** Disegna una pagina su canvas (anteprima), scala = pixel per punto PDF; images: Map sorgente → immagine disegnabile. */
export function drawCanvas(ctx, ops, scale, images = new Map()) {
  const css = (c) => `rgb(${c.map((v) => Math.round(v * 255)).join(',')})`;
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, PAGE.w * scale, PAGE.h * scale);
  ctx.textBaseline = 'alphabetic';
  for (const o of ops) {
    if (o.t === 'text') {
      const [style, family] = CSS_FONT[o.font];
      ctx.font = `${style}${o.size * scale}px ${family}`;
      ctx.fillStyle = css(o.color);
      ctx.fillText(o.text, o.x * scale, o.y * scale);
    } else if (o.t === 'rect') {
      ctx.fillStyle = css(o.color);
      ctx.fillRect(o.x * scale, o.y * scale, o.w * scale, o.h * scale);
    } else if (o.t === 'line') {
      ctx.strokeStyle = css(o.color);
      ctx.lineWidth = Math.max(0.5, o.w * scale);
      ctx.beginPath();
      ctx.moveTo(o.x1 * scale, o.y1 * scale);
      ctx.lineTo(o.x2 * scale, o.y2 * scale);
      ctx.stroke();
    } else if (o.t === 'image' && images.get(o.src)) {
      ctx.drawImage(images.get(o.src), o.x * scale, o.y * scale, o.w * scale, o.h * scale);
    }
  }
}
