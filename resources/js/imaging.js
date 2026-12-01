// Elaborazione immagini in puro JS su oggetti {data, width, height} (compatibili con ImageData).

/** Luminanza 0..255 */
export function toGray({ data, width, height }) {
  const g = new Float32Array(width * height);
  for (let i = 0, p = 0; i < g.length; i++, p += 4) g[i] = 0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2];
  return g;
}

/** "Bianchezza": alta per pixel chiari e poco saturi (la carta), bassa per sfondi scuri o colorati. */
function toWhiteness({ data, width, height }) {
  const g = new Float32Array(width * height);
  for (let i = 0, p = 0; i < g.length; i++, p += 4) {
    const r = data[p], gr = data[p + 1], b = data[p + 2];
    const chroma = Math.max(r, gr, b) - Math.min(r, gr, b);
    g[i] = Math.max(0, 0.299 * r + 0.587 * gr + 0.114 * b - 1.3 * chroma);
  }
  return g;
}

/** Media su finestra quadrata (2r+1) tramite immagine integrale. */
export function boxMean(src, w, h, r) {
  const W = w + 1;
  const integral = new Float64Array(W * (h + 1));
  for (let y = 0; y < h; y++) {
    let row = 0;
    for (let x = 0; x < w; x++) {
      row += src[y * w + x];
      integral[(y + 1) * W + x + 1] = integral[y * W + x + 1] + row;
    }
  }
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - r), y1 = Math.min(h, y + r + 1);
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - r), x1 = Math.min(w, x + r + 1);
      const s = integral[y1 * W + x1] - integral[y0 * W + x1] - integral[y1 * W + x0] + integral[y0 * W + x0];
      out[y * w + x] = s / ((x1 - x0) * (y1 - y0));
    }
  }
  return out;
}

function otsu(values) {
  const hist = new Float64Array(256);
  for (const v of values) hist[Math.min(255, v | 0)]++;
  const total = values.length;
  let sum = 0;
  for (let i = 0; i < 256; i++) sum += i * hist[i];
  let sumB = 0, wB = 0, best = 0, t = 127;
  for (let i = 0; i < 256; i++) {
    wB += hist[i];
    if (!wB) continue;
    const wF = total - wB;
    if (!wF) break;
    sumB += i * hist[i];
    const mB = sumB / wB, mF = (sum - sumB) / wF;
    const between = wB * wF * (mB - mF) ** 2;
    if (between > best) { best = between; t = i; }
  }
  return t;
}

// ---------- rilevamento del foglio ----------

/** Apertura morfologica (erosione + dilatazione): stacca il foglio da zone chiare attaccate con sottili ponti. */
function openMask(mask, w, h, r) {
  const m1 = boxMean(mask, w, h, r);
  const eroded = new Float32Array(w * h);
  for (let i = 0; i < m1.length; i++) eroded[i] = m1[i] > 0.999 ? 1 : 0;
  const m2 = boxMean(eroded, w, h, r);
  const out = new Uint8Array(w * h);
  for (let i = 0; i < m2.length; i++) out[i] = m2[i] > 0.001 ? 1 : 0;
  return out;
}

/** Le (al massimo 3) componenti connesse più grandi, con i punti estremi di ogni riga. */
function components(mask, w, h, minCount) {
  const label = new Int32Array(w * h);
  const stack = new Int32Array(w * h);
  const counts = [0];
  for (let start = 0; start < mask.length; start++) {
    if (!mask[start] || label[start]) continue;
    const id = counts.length;
    let sp = 0, count = 0;
    stack[sp++] = start;
    label[start] = id;
    while (sp) {
      const p = stack[--sp];
      count++;
      const x = p % w;
      if (x > 0 && mask[p - 1] && !label[p - 1]) { label[p - 1] = id; stack[sp++] = p - 1; }
      if (x < w - 1 && mask[p + 1] && !label[p + 1]) { label[p + 1] = id; stack[sp++] = p + 1; }
      if (p >= w && mask[p - w] && !label[p - w]) { label[p - w] = id; stack[sp++] = p - w; }
      if (p < w * (h - 1) && mask[p + w] && !label[p + w]) { label[p + w] = id; stack[sp++] = p + w; }
    }
    counts.push(count);
  }
  const ids = counts.map((c, id) => ({ id, c })).filter((o) => o.id && o.c >= minCount).sort((a, b) => b.c - a.c).slice(0, 3);
  const comps = ids.map(({ id, c }) => ({ id, count: c, pts: [] }));
  const index = new Map(comps.map((c, i) => [c.id, i]));
  const min = new Int32Array(comps.length), max = new Int32Array(comps.length);
  for (let y = 0; y < h; y++) {
    min.fill(-1);
    for (let x = 0; x < w; x++) {
      const k = index.get(label[y * w + x]);
      if (k === undefined) continue;
      if (min[k] < 0) min[k] = x;
      max[k] = x;
    }
    for (let k = 0; k < comps.length; k++) if (min[k] >= 0) comps[k].pts.push([min[k], y], [max[k] + 1, y]);
  }
  return comps;
}

function convexHull(points) {
  const p = points.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower = [], upper = [];
  for (const pt of p) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], pt) <= 0) lower.pop();
    lower.push(pt);
  }
  for (let i = p.length - 1; i >= 0; i--) {
    const pt = p[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], pt) <= 0) upper.pop();
    upper.push(pt);
  }
  return lower.slice(0, -1).concat(upper.slice(0, -1));
}

const triArea = (a, b, c) => Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) / 2;

/** Riduce un poligono convesso a n vertici togliendo ogni volta quello che fa perdere meno area. */
function simplify(hull, n) {
  const poly = hull.slice();
  while (poly.length > n) {
    let min = Infinity, idx = 0;
    for (let i = 0; i < poly.length; i++) {
      const a = triArea(poly[(i - 1 + poly.length) % poly.length], poly[i], poly[(i + 1) % poly.length]);
      if (a < min) { min = a; idx = i; }
    }
    poly.splice(idx, 1);
  }
  return poly;
}

/** Quadrilatero di area massima con vertici sul poligono convesso. */
function maxQuad(poly) {
  const n = poly.length;
  if (n <= 4) return poly;
  let best = -1, quad = null;
  for (let i = 0; i < n; i++) {
    for (let k = i + 2; k < n && k - i <= n - 2; k++) {
      let a1 = -1, j = -1;
      for (let m = i + 1; m < k; m++) { const a = triArea(poly[i], poly[m], poly[k]); if (a > a1) { a1 = a; j = m; } }
      let a2 = -1, l = -1;
      for (let m = k + 1; m < i + n; m++) { const a = triArea(poly[k], poly[m % n], poly[i]); if (a > a2) { a2 = a; l = m % n; } }
      if (a1 + a2 > best) { best = a1 + a2; quad = [poly[i], poly[j], poly[k], poly[l]]; }
    }
  }
  return quad;
}

/** Ordina 4 punti in alto-sx, alto-dx, basso-dx, basso-sx. */
export function orderCorners(pts) {
  const cx = pts.reduce((s, p) => s + p.x, 0) / 4;
  const cy = pts.reduce((s, p) => s + p.y, 0) / 4;
  const sorted = pts.slice().sort((a, b) => Math.atan2(a.y - cy, a.x - cx) - Math.atan2(b.y - cy, b.x - cx));
  let tl = 0;
  sorted.forEach((p, i) => { if (p.x + p.y < sorted[tl].x + sorted[tl].y) tl = i; });
  return sorted.slice(tl).concat(sorted.slice(0, tl));
}

/** Quanto gli angoli possono uscire dalla foto (frazione di larghezza/altezza per lato). */
export const OUTSIDE = 0.2;

export const fullCorners =(w, h) => [{ x: 0, y: 0 }, { x: w, y: 0 }, { x: w, y: h }, { x: 0, y: h }];

const quadArea = (q) => Math.abs(q.reduce((s, p, i) => { const n = q[(i + 1) % 4]; return s + p.x * n.y - n.x * p.y; }, 0)) / 2;

/** Valore del canale nel punto (NaN fuori immagine). */
function sample(ch, w, h, x, y) {
  const xi = Math.round(x), yi = Math.round(y);
  if (xi < 0 || yi < 0 || xi >= w || yi >= h) return NaN;
  return ch[yi * w + xi];
}

/** Lati del quadrilatero (ordinato in senso orario): punto iniziale, direzione, normale verso l'esterno. */
function sides(q) {
  return q.map((a, i) => {
    const b = q[(i + 1) % 4];
    const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    const d = { x: (b.x - a.x) / len, y: (b.y - a.y) / len };
    return { a, b, len, d, n: { x: d.y, y: -d.x } };
  });
}

/**
 * Quanto il perimetro coincide con un bordo reale "dentro chiaro / fuori scuro".
 * Restituisce { score (0..1), real: numero di lati con un bordo reale ben visibile }.
 */
function edgeSupport(q, ch, w, h, dist) {
  let s = 0, cnt = 0, real = 0;
  for (const { a, b, n } of sides(q)) {
    let ss = 0, measured = 0;
    for (let k = 0; k < 30; k++) {
      const t = 0.05 + (0.9 * k) / 29;
      const x = a.x + (b.x - a.x) * t, y = a.y + (b.y - a.y) * t;
      const inside = sample(ch, w, h, x - n.x * dist, y - n.y * dist);
      const outside = sample(ch, w, h, x + n.x * dist, y + n.y * dist);
      cnt++;
      if (Number.isNaN(inside)) continue;
      if (Number.isNaN(outside)) { s += 0.5; continue; } // foglio che esce dalla foto
      const v = Math.min(1, Math.max(0, (inside - outside) / 25));
      s += v; ss += v; measured++;
    }
    if (measured >= 18 && ss / measured >= 0.5) real++;
  }
  return { score: s / cnt, real };
}

/** Retta che approssima i punti (minimi quadrati totali), scartando il 30% dei punti peggiori. */
function fitLine(pts) {
  const fit = (P) => {
    const cx = P.reduce((s, p) => s + p.x, 0) / P.length, cy = P.reduce((s, p) => s + p.y, 0) / P.length;
    let sxx = 0, syy = 0, sxy = 0;
    for (const p of P) { sxx += (p.x - cx) ** 2; syy += (p.y - cy) ** 2; sxy += (p.x - cx) * (p.y - cy); }
    const ang = 0.5 * Math.atan2(2 * sxy, sxx - syy);
    return { p: { x: cx, y: cy }, d: { x: Math.cos(ang), y: Math.sin(ang) } };
  };
  let line = fit(pts);
  const res = (p) => Math.abs((p.x - line.p.x) * line.d.y - (p.y - line.p.y) * line.d.x);
  const kept = pts.slice().sort((a, b) => res(a) - res(b)).slice(0, Math.max(4, Math.round(pts.length * 0.7)));
  line = fit(kept);
  return line;
}

function intersect(l1, l2) {
  const cross = l1.d.x * l2.d.y - l1.d.y * l2.d.x;
  if (Math.abs(cross) < 1e-6) return null;
  const t = ((l2.p.x - l1.p.x) * l2.d.y - (l2.p.y - l1.p.y) * l2.d.x) / cross;
  return { x: l1.p.x + l1.d.x * t, y: l1.p.y + l1.d.y * t };
}

/** Affina i lati cercando, perpendicolarmente a ciascuno, il punto di massimo contrasto, poi interseca le rette. */
function refine(q, ch, w, h) {
  const diag = Math.hypot(w, h);
  const R = Math.max(4, Math.round(diag * 0.025));
  const lines = sides(q).map(({ a, b, d, n }) => {
    const pts = [];
    for (let k = 0; k < 25; k++) {
      const t = 0.08 + (0.84 * k) / 24;
      const x = a.x + (b.x - a.x) * t, y = a.y + (b.y - a.y) * t;
      // contrasto per ogni scostamento; si prende il bordo valido più esterno
      // (all'interno ci sono testo e righe, che hanno contrasti anche più forti del bordo del foglio)
      const cs = [];
      let max = 0;
      for (let s = -R; s <= R; s++) {
        const inside = sample(ch, w, h, x + n.x * (s - 2), y + n.y * (s - 2));
        const outside = sample(ch, w, h, x + n.x * (s + 2), y + n.y * (s + 2));
        const c = Number.isNaN(inside) || Number.isNaN(outside) ? -Infinity : inside - outside;
        cs.push(c);
        if (c > max) max = c;
      }
      if (max <= 10) continue;
      let i = cs.length - 1;
      while (cs[i] < Math.max(10, max * 0.4)) i--;
      while (i > 0 && cs[i - 1] > cs[i]) i--; // risale al picco locale
      const bs = i - R;
      pts.push({ x: x + n.x * bs, y: y + n.y * bs });
    }
    return pts.length >= 6 ? fitLine(pts) : { p: a, d };
  });
  return q.map((orig, i) => {
    const p = intersect(lines[(i + 3) % 4], lines[i]);
    if (!p || Math.hypot(p.x - orig.x, p.y - orig.y) > R * 2) return orig;
    return { x: Math.min(Math.max(p.x, 0), w), y: Math.min(Math.max(p.y, 0), h) };
  });
}

/**
 * Rileva i 4 angoli del documento.
 * Prova più soglie su luminosità e "bianchezza", sceglie il quadrilatero meglio sostenuto dai bordi reali
 * e lo affina sui lati. Restituisce null se non trova un foglio credibile (es. scansione già ritagliata).
 */
export function detectCorners(img) {
  const { width: w, height: h } = img;
  const total = w * h;
  const channels = [boxMean(toGray(img), w, h, 1), boxMean(toWhiteness(img), w, h, 1)];
  const r = Math.max(2, Math.round(Math.min(w, h) / 120));
  const dist = Math.max(3, Math.round(Math.hypot(w, h) / 150));
  let best = null;
  for (const ch of channels) {
    const t = otsu(ch);
    for (const dt of [-25, 0, 25]) {
      const th = t + dt;
      if (th < 10 || th > 245) continue;
      const mask = new Float32Array(total);
      for (let i = 0; i < total; i++) mask[i] = ch[i] > th ? 1 : 0;
      for (const comp of components(openMask(mask, w, h, r), w, h, total * 0.08)) {
        const hull = convexHull(comp.pts);
        if (hull.length < 4) continue;
        const quad = orderCorners(maxQuad(simplify(hull, 40)).map(([x, y]) => ({ x, y })));
        const area = quadArea(quad);
        const ratio = area / total;
        if (ratio < 0.08 || ratio > 0.995) continue;
        const fill = Math.min(1, comp.count / area);
        if (fill < 0.75) continue;
        const sup = channels.map((c) => edgeSupport(quad, c, w, h, dist));
        if (Math.max(sup[0].real, sup[1].real) < 2) continue; // nessun bordo vero (es. scansione già ritagliata)
        const score = Math.max(sup[0].score, sup[1].score) * fill + 0.15 * ratio;
        if (!best || score > best.score) best = { score, quad };
      }
    }
  }
  if (!best || best.score < 0.45) return detectByLines(img);
  const sup = channels.map((c) => edgeSupport(best.quad, c, w, h, dist));
  return refine(best.quad, channels[sup[1].score > sup[0].score ? 1 : 0], w, h);
}

// ---------- rilevamento per linee (foglio chiaro su sfondo chiaro) ----------

/** Retta dalla forma normale (theta in gradi, rho): punto, direzione, posizione a metà immagine. */
function houghLine(t, rho, w, h) {
  const th = (t * Math.PI) / 180, n = { x: Math.cos(th), y: Math.sin(th) };
  const horiz = Math.abs(t - 90) <= 45;
  const m = horiz ? (rho - (w / 2) * n.x) / n.y : (rho - (h / 2) * n.y) / n.x;
  return { p: { x: n.x * rho, y: n.y * rho }, d: { x: -n.y, y: n.x }, t, rho, m, horiz };
}

/**
 * Candidati per i 4 lati: trasformata di Hough guidata dalla direzione del gradiente (anche bordi deboli),
 * per ogni metà immagine le rette più votate più le più esterne.
 */
function lineCandidates(g, w, h) {
  const diag = Math.ceil(Math.hypot(w, h)), RH = 2 * diag + 1;
  const acc = new Float32Array(180 * RH);
  const cos = [], sin = [];
  for (let t = 0; t < 180; t++) { cos[t] = Math.cos((t * Math.PI) / 180); sin[t] = Math.sin((t * Math.PI) / 180); }
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const a = g[i - w - 1], b = g[i - w], c = g[i - w + 1], d = g[i - 1], f = g[i + 1], p = g[i + w - 1], q = g[i + w], r = g[i + w + 1];
      const gx = (c + 2 * f + r - a - 2 * d - p) / 8, gy = (p + 2 * q + r - a - 2 * b - c) / 8;
      if (gx * gx + gy * gy < 2.25) continue;
      let th = Math.atan2(gy, gx);
      if (th < 0) th += Math.PI;
      const t0 = Math.round((th * 180) / Math.PI);
      for (let dt = -2; dt <= 2; dt++) {
        const t = (t0 + dt + 180) % 180;
        acc[t * RH + Math.round(x * cos[t] + y * sin[t]) + diag]++;
      }
    }
  }
  const minVotes = Math.max(20, Math.min(w, h) * 0.065);
  const peaks = [];
  for (let t = 0; t < 180; t++) {
    if (Math.min(t, 180 - t, Math.abs(t - 90)) > 30) continue; // lati inclinati al massimo di 30°
    for (let r = 0; r < RH; r++) if (acc[t * RH + r] >= minVotes) peaks.push({ t, r: r - diag, v: acc[t * RH + r] });
  }
  peaks.sort((a, b) => b.v - a.v);
  const groups = { top: [], bottom: [], left: [], right: [] };
  for (const pk of peaks) {
    const l = houghLine(pk.t, pk.r, w, h);
    const key = l.horiz ? (l.m < h / 2 ? 'top' : 'bottom') : (l.m < w / 2 ? 'left' : 'right');
    const G = groups[key];
    if (G.length >= 60) continue;
    const near = G.some((o) => {
      const dt = Math.min(Math.abs(o.t - l.t), 180 - Math.abs(o.t - l.t));
      return dt <= 4 && Math.abs(o.m - l.m) <= 6;
    });
    if (!near) G.push(l);
  }
  for (const key in groups) {
    const G = groups[key];
    const outer = G.slice().sort((a, b) => (key === 'top' || key === 'left' ? a.m - b.m : b.m - a.m)).slice(0, 6);
    groups[key] = [...new Set([...G.slice(0, 10), ...outer])];
  }
  return groups;
}

/**
 * Quanto il lato a→b (senso orario) è un bordo di foglio: a tratti c'è un salto di luminosità
 * e, appena dentro, il margine è pulito (esclude i bordi dei blocchi di testo). null se quasi tutto fuori immagine.
 */
function sideCoverage(a, b, g, w, h) {
  const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
  const out = { x: (b.y - a.y) / len, y: -(b.x - a.x) / len };
  const at = (x, y) => {
    const xi = Math.round(x), yi = Math.round(y);
    return xi < 0 || yi < 0 || xi >= w || yi >= h ? NaN : g[yi * w + xi];
  };
  const N = 60, C = 5;
  let hit = 0, chunks = 0;
  for (let c = 0; c < N / C; c++) {
    let step = 0, range = 0, m = 0;
    for (let k = c * C; k < (c + 1) * C; k++) {
      const t = 0.03 + (0.94 * k) / (N - 1);
      const x = a.x + (b.x - a.x) * t, y = a.y + (b.y - a.y) * t;
      let o = 0, i = 0, mn = Infinity, mx = -Infinity;
      for (let j = 3; j <= 12; j++) {
        const vi = at(x - out.x * j, y - out.y * j);
        if (vi < mn) mn = vi;
        if (vi > mx) mx = vi;
        if (j <= 6) { o += at(x + out.x * j, y + out.y * j); i += vi; }
      }
      if (Number.isNaN(o) || Number.isNaN(mn + mx)) continue;
      step += (o - i) / 4; range += mx - mn; m++;
    }
    if (m < 3) continue;
    chunks++;
    if (Math.abs(step / m) >= 3 && range / m < 25) hit++;
  }
  return chunks < 4 ? null : hit / chunks;
}

/**
 * Rileva il foglio combinando 4 rette (sopra, destra, sotto, sinistra); un lato può coincidere con il bordo
 * della foto (foglio che esce dall'inquadratura). Sceglie la combinazione con lati più sostenuti e area maggiore.
 */
function detectByLines(img) {
  const { width: w, height: h } = img;
  const g = boxMean(toGray(img), w, h, 1);
  const groups = lineCandidates(g, w, h);
  const edge = (p, d) => ({ p, d, border: true });
  groups.top.push(edge({ x: 0, y: 0 }, { x: 1, y: 0 }));
  groups.right.push(edge({ x: w, y: 0 }, { x: 0, y: 1 }));
  groups.bottom.push(edge({ x: 0, y: h }, { x: 1, y: 0 }));
  groups.left.push(edge({ x: 0, y: 0 }, { x: 0, y: 1 }));
  const margin = 0.06 * Math.hypot(w, h);
  const cache = new Map();
  // copertura del lato s (0..3) della retta L, delimitato dalle rette adiacenti P (precedente) e N (successiva)
  const cover = (s, L, P, N, a, b) => {
    if (L.border) return 0.4;
    const key = `${s}|${L.t},${L.rho}|${P.t},${P.rho}|${N.t},${N.rho}`;
    if (!cache.has(key)) cache.set(key, sideCoverage(a, b, g, w, h) ?? 0.4);
    return cache.get(key);
  };
  let best = null;
  for (const T of groups.top) for (const R of groups.right) for (const B of groups.bottom) for (const L of groups.left) {
    const lines = [T, R, B, L];
    if (lines.filter((l) => l.border).length > 2) continue;
    const q = [intersect(L, T), intersect(T, R), intersect(R, B), intersect(B, L)];
    if (q.some((p) => !p || p.x < -margin || p.y < -margin || p.x > w + margin || p.y > h + margin)) continue;
    const ratio = quadArea(q) / (w * h);
    if (ratio < 0.2) continue;
    const cov = lines.map((l, s) => cover(s, l, lines[(s + 3) % 4], lines[(s + 1) % 4], q[s], q[(s + 1) % 4]));
    if (Math.min(...cov) < 0.3) continue;
    const score = (cov.reduce((s, c) => s + c, 0) / 4) * Math.sqrt(ratio);
    if (!best || score > best.score) best = { score, q };
  }
  if (!best || best.score < 0.5) return null;
  // gli angoli possono restare fuori dalla foto (foglio tagliato), entro il margine consentito
  return best.q.map((p) => ({
    x: Math.min(Math.max(p.x, -OUTSIDE * w), (1 + OUTSIDE) * w),
    y: Math.min(Math.max(p.y, -OUTSIDE * h), (1 + OUTSIDE) * h),
  }));
}

// ---------- raddrizzamento ----------

/** Risolve A x = b (8x8) con eliminazione di Gauss. */
function solve(A, b) {
  const n = b.length;
  for (let i = 0; i < n; i++) {
    let max = i;
    for (let r = i + 1; r < n; r++) if (Math.abs(A[r][i]) > Math.abs(A[max][i])) max = r;
    [A[i], A[max]] = [A[max], A[i]];
    [b[i], b[max]] = [b[max], b[i]];
    for (let r = i + 1; r < n; r++) {
      const k = A[r][i] / A[i][i];
      for (let c = i; c < n; c++) A[r][c] -= k * A[i][c];
      b[r] -= k * b[i];
    }
  }
  const x = new Array(n);
  for (let i = n - 1; i >= 0; i--) {
    let s = b[i];
    for (let c = i + 1; c < n; c++) s -= A[i][c] * x[c];
    x[i] = s / A[i][i];
  }
  return x;
}

/** Omografia che porta i punti from[i] in to[i]. */
function homography(from, to) {
  const A = [], b = [];
  for (let i = 0; i < 4; i++) {
    const { x, y } = from[i], { x: u, y: v } = to[i];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]); b.push(u);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]); b.push(v);
  }
  return [...solve(A, b), 1];
}

const dist2 = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

/** Dimensioni di uscita del raddrizzamento. */
export function warpSize(c, maxSide) {
  const w = Math.max(dist2(c[0], c[1]), dist2(c[3], c[2]));
  const h = Math.max(dist2(c[0], c[3]), dist2(c[1], c[2]));
  const s = Math.min(1, maxSide / Math.max(w, h));
  return { width: Math.max(1, Math.round(w * s)), height: Math.max(1, Math.round(h * s)) };
}

/**
 * Ritaglia e raddrizza il quadrilatero (prospettiva). out = {data,width,height} già allocato.
 * Gli angoli possono stare fuori dalla foto: la parte mancante è riempita con il colore della carta.
 */
export function warpPerspective(src, corners, out) {
  const { width: W, height: H } = out;
  const m = homography(fullCorners(W, H), corners);
  const sd = src.data, sw = src.width, sh = src.height, od = out.data;
  let missing = false;
  for (let y = 0; y < H; y++) {
    const yy = y + 0.5;
    for (let x = 0; x < W; x++) {
      const xx = x + 0.5;
      const z = m[6] * xx + m[7] * yy + m[8];
      let u = (m[0] * xx + m[1] * yy + m[2]) / z - 0.5;
      let v = (m[3] * xx + m[4] * yy + m[5]) / z - 0.5;
      if (u < -1 || v < -1 || u > sw || v > sh) { od[(y * W + x) * 4 + 3] = 0; missing = true; continue; }
      u = Math.min(Math.max(u, 0), sw - 1.001);
      v = Math.min(Math.max(v, 0), sh - 1.001);
      const x0 = u | 0, y0 = v | 0, fx = u - x0, fy = v - y0;
      const p = (y0 * sw + x0) * 4, q = p + sw * 4;
      const o = (y * W + x) * 4;
      for (let c = 0; c < 3; c++) {
        const top = sd[p + c] + (sd[p + 4 + c] - sd[p + c]) * fx;
        const bot = sd[q + c] + (sd[q + 4 + c] - sd[q + c]) * fx;
        od[o + c] = top + (bot - top) * fy;
      }
      od[o + 3] = 255;
    }
  }
  if (missing) fillMissing(out);
  return out;
}

/** Riempie i pixel trasparenti (fuori dalla foto) con il tono della carta (media del 40% più chiaro). */
function fillMissing({ data }) {
  const hist = new Uint32Array(256);
  let n = 0;
  for (let p = 0; p < data.length; p += 4) if (data[p + 3]) { hist[luma(data, p) | 0]++; n++; }
  let r = 255, g = 255, b = 255;
  if (n) {
    let acc = 0, th = 0;
    for (let i = 255; i >= 0; i--) { acc += hist[i]; if (acc >= n * 0.4) { th = i; break; } }
    let c = 0;
    r = g = b = 0;
    for (let p = 0; p < data.length; p += 4) {
      if (data[p + 3] && luma(data, p) >= th) { r += data[p]; g += data[p + 1]; b += data[p + 2]; c++; }
    }
    r /= c; g /= c; b /= c;
  }
  for (let p = 0; p < data.length; p += 4) {
    if (data[p + 3]) continue;
    data[p] = r; data[p + 1] = g; data[p + 2] = b; data[p + 3] = 255;
  }
}

// ---------- miglioramento ----------

/**
 * Stima il colore della carta su una griglia di blocchi (illuminazione locale) e se la carta è bianca.
 * Per ogni blocco prende la media dei pixel più chiari (sopra l'85° percentile): con testo o righe la carta
 * resta comunque la parte chiara. I blocchi che non somigliano alla carta (foto, macchie) vengono ricostruiti
 * dai vicini.
 */
function estimatePaper({ data, width: w, height: h }) {
  const B = Math.max(8, Math.round(Math.max(w, h) / 32));
  const gw = Math.ceil(w / B), gh = Math.ceil(h / B), G = gw * gh;
  const R = new Float32Array(G), Gc = new Float32Array(G), Bc = new Float32Array(G), L = new Float32Array(G);
  const hist = new Uint32Array(256);
  for (let by = 0; by < gh; by++) {
    for (let bx = 0; bx < gw; bx++) {
      const x0 = bx * B, y0 = by * B, x1 = Math.min(w, x0 + B), y1 = Math.min(h, y0 + B);
      hist.fill(0);
      let n = 0;
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
        const p = (y * w + x) * 4;
        hist[(0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2]) | 0]++;
        n++;
      }
      let acc = 0, th = 255;
      for (let i = 255; i >= 0; i--) { acc += hist[i]; if (acc >= n * 0.15) { th = i; break; } }
      let r = 0, g = 0, b = 0, c = 0;
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
        const p = (y * w + x) * 4;
        if ((0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2]) >= th) { r += data[p]; g += data[p + 1]; b += data[p + 2]; c++; }
      }
      const k = by * gw + bx;
      R[k] = r / c; Gc[k] = g / c; Bc[k] = b / c;
      L[k] = 0.299 * R[k] + 0.587 * Gc[k] + 0.114 * Bc[k];
    }
  }
  // colore della carta: mediana dei blocchi più chiari (metà superiore)
  const order = [...L.keys()].sort((a, b) => L[b] - L[a]).slice(0, Math.max(1, Math.ceil(G / 2)));
  const med = (arr) => { const v = order.map((k) => arr[k]).sort((a, b) => a - b); return v[v.length >> 1]; };
  const paper = { r: med(R), g: med(Gc), b: med(Bc) };
  paper.l = 0.299 * paper.r + 0.587 * paper.g + 0.114 * paper.b;
  const mx = Math.max(paper.r, paper.g, paper.b), mn = Math.min(paper.r, paper.g, paper.b);
  // bianca anche se fotografata con luce calda/fredda: saturazione contenuta
  const white = paper.l > 70 && (mx - mn) / Math.max(mx, 1) < 0.3;

  // blocchi validi = simili alla carta (anche se in ombra); gli altri ricostruiti dai vicini
  const valid = new Uint8Array(G);
  const pc = [paper.r / paper.l, paper.g / paper.l, paper.b / paper.l];
  for (let k = 0; k < G; k++) {
    const l = Math.max(L[k], 1);
    const dc = Math.max(Math.abs(R[k] / l - pc[0]), Math.abs(Gc[k] / l - pc[1]), Math.abs(Bc[k] / l - pc[2]));
    valid[k] = L[k] >= paper.l * 0.45 && dc < 0.18 ? 1 : 0;
  }
  if (!valid.some(Boolean)) { R.fill(paper.r); Gc.fill(paper.g); Bc.fill(paper.b); valid.fill(1); }
  for (let iter = 0; iter < gw + gh && valid.some((v) => !v); iter++) {
    const add = [];
    for (let k = 0; k < G; k++) {
      if (valid[k]) continue;
      const x = k % gw, y = (k / gw) | 0;
      let r = 0, g = 0, b = 0, c = 0;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1], [1, -1], [-1, 1]]) {
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= gw || ny >= gh) continue;
        const j = ny * gw + nx;
        if (valid[j]) { r += R[j]; g += Gc[j]; b += Bc[j]; c++; }
      }
      if (c) add.push([k, r / c, g / c, b / c]);
    }
    for (const [k, r, g, b] of add) { R[k] = r; Gc[k] = g; Bc[k] = b; valid[k] = 1; }
  }
  // leggera sfocatura della griglia (3x3)
  const blur = (A) => {
    const out = new Float32Array(G);
    for (let y = 0; y < gh; y++) for (let x = 0; x < gw; x++) {
      let s = 0, c = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const nx = x + dx, ny = y + dy;
        if (nx >= 0 && ny >= 0 && nx < gw && ny < gh) { s += A[ny * gw + nx]; c++; }
      }
      out[y * gw + x] = s / c;
    }
    return out;
  };
  return { white, paper, B, gw, gh, grid: [blur(R), blur(Gc), blur(Bc)] };
}

const luma = (d, p) => 0.299 * d[p] + 0.587 * d[p + 1] + 0.114 * d[p + 2];

function applyLut(data, lut) {
  for (let p = 0; p < data.length; p += 4) { data[p] = lut[data[p]]; data[p + 1] = lut[data[p + 1]]; data[p + 2] = lut[data[p + 2]]; }
}

/** Tono della carta = media dei pixel più chiari (40%). white = carta bianca (anche con luce calda/fredda). */
export function paperTone({ data }) {
  const hist = new Uint32Array(256);
  const n = data.length / 4;
  for (let p = 0; p < data.length; p += 4) hist[luma(data, p) | 0]++;
  let acc = 0, th = 0;
  for (let i = 255; i >= 0; i--) { acc += hist[i]; if (acc >= n * 0.4) { th = i; break; } }
  let r = 0, g = 0, b = 0, c = 0;
  for (let p = 0; p < data.length; p += 4) if (luma(data, p) >= th) { r += data[p]; g += data[p + 1]; b += data[p + 2]; c++; }
  r /= c; g /= c; b /= c;
  const l = 0.299 * r + 0.587 * g + 0.114 * b;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
  return { r, g, b, l, white: l > 70 && (mx - mn) / Math.max(mx, 1) < 0.3 };
}

/**
 * Uniforma la luce: divide per la mappa di illuminazione stimata sulla carta.
 * Carta bianca → anche bilanciamento del bianco locale; colorata → solo luminosità (il colore resta).
 */
function flatten(img, strength) {
  const { data, width: w, height: h } = img;
  const s = strength / 100;
  if (s <= 0) return;
  const { white, paper, B, gw, gh, grid } = estimatePaper(img);
  const row = [new Float32Array(w), new Float32Array(w), new Float32Array(w)];
  for (let y = 0; y < h; y++) {
    const gy = Math.min(Math.max((y + 0.5) / B - 0.5, 0), gh - 1);
    const y0 = gy | 0, y1 = Math.min(y0 + 1, gh - 1), fy = gy - y0;
    for (let x = 0; x < w; x++) {
      const gx = Math.min(Math.max((x + 0.5) / B - 0.5, 0), gw - 1);
      const x0 = gx | 0, x1 = Math.min(x0 + 1, gw - 1), fx = gx - x0;
      for (let c = 0; c < 3; c++) {
        const A = grid[c];
        const top = A[y0 * gw + x0] + (A[y0 * gw + x1] - A[y0 * gw + x0]) * fx;
        const bot = A[y1 * gw + x0] + (A[y1 * gw + x1] - A[y1 * gw + x0]) * fx;
        row[c][x] = Math.max(top + (bot - top) * fy, 1);
      }
    }
    for (let x = 0, p = y * w * 4; x < w; x++, p += 4) {
      const k = white ? null : paper.l / (0.299 * row[0][x] + 0.587 * row[1][x] + 0.114 * row[2][x]);
      for (let c = 0; c < 3; c++) {
        const v = data[p + c];
        const f = white ? (v * 255) / row[c][x] : v * k;
        data[p + c] = v + (f - v) * s;
      }
    }
  }
}

/** Livelli automatici: nero dai pixel più scuri, bianco dalla carta (carta bianca) o dal canale più alto. */
function autoLevels(img) {
  const { data } = img;
  const n = data.length / 4;
  const hist = new Uint32Array(256);
  for (let p = 0; p < data.length; p += 4) hist[luma(data, p) | 0]++;
  const pct = (q) => { let acc = 0; for (let i = 0; i < 256; i++) { acc += hist[i]; if (acc >= q * n) return i; } return 255; };
  const bp = Math.min(pct(0.005), 90);
  const tone = paperTone(img);
  let wp;
  if (tone.white) {
    wp = tone.l * 0.94;
  } else {
    hist.fill(0);
    for (let p = 0; p < data.length; p += 4) hist[Math.max(data[p], data[p + 1], data[p + 2])]++;
    wp = pct(0.99);
  }
  wp = Math.max(bp + 40, wp);
  const lut = new Uint8ClampedArray(256);
  for (let v = 0; v < 256; v++) lut[v] = ((v - bp) * 255) / (wp - bp);
  applyLut(data, lut);
}

function grayscale({ data }) {
  for (let p = 0; p < data.length; p += 4) data[p] = data[p + 1] = data[p + 2] = luma(data, p);
}

/** Bianco e nero con soglia adattiva; value > 0 = più bianco, < 0 = più nero. */
function threshold({ data, width: w, height: h }, value) {
  const N = w * h;
  const gray = new Float32Array(N);
  for (let i = 0; i < N; i++) gray[i] = luma(data, i * 4);
  const mean = boxMean(gray, w, h, Math.max(6, Math.round(Math.max(w, h) / 50)));
  const k = 0.9 - value / 500;
  const cap = 215 - value * 0.6;
  for (let i = 0, p = 0; i < N; i++, p += 4) data[p] = data[p + 1] = data[p + 2] = gray[i] < Math.min(mean[i] * k, cap) ? 0 : 255;
}

/** Luminosità come gamma: bianco e nero restano tali. */
function brightness({ data }, value) {
  const g = Math.pow(2, -value / 70);
  const lut = new Uint8ClampedArray(256);
  for (let v = 0; v < 256; v++) lut[v] = 255 * Math.pow(v / 255, g);
  applyLut(data, lut);
}

/** Contrasto: con carta bianca fa perno sul bianco (la carta resta bianca, cambia il testo), altrimenti sul grigio medio. */
function contrast(img, value) {
  const pivot = paperTone(img).white ? 255 : 128;
  const c = Math.pow(3, value / 100);
  const lut = new Uint8ClampedArray(256);
  for (let v = 0; v < 256; v++) lut[v] = pivot + (v - pivot) * c;
  applyLut(img.data, lut);
}

/** Passi disponibili. param = eventuale parametro regolabile. */
export const STEPS = {
  flatten: { label: 'Uniforma luce', param: { key: 'strength', label: 'Intensità', min: 0, max: 100, def: 100 }, run: (img, s) => flatten(img, s.strength) },
  levels: { label: 'Livelli automatici', run: (img) => autoLevels(img) },
  gray: { label: 'Scala di grigi', run: (img) => grayscale(img) },
  bw: { label: 'Bianco e nero', param: { key: 'threshold', label: 'Soglia', min: -100, max: 100, def: 0 }, run: (img, s) => threshold(img, s.threshold) },
  brightness: { label: 'Luminosità', param: { key: 'value', label: 'Valore', min: -100, max: 100, def: 20 }, run: (img, s) => brightness(img, s.value) },
  contrast: { label: 'Contrasto', param: { key: 'value', label: 'Valore', min: -100, max: 100, def: 20 }, run: (img, s) => contrast(img, s.value) },
};

export function newStep(type) {
  const p = STEPS[type].param;
  return { type, on: true, ...(p ? { [p.key]: p.def } : {}) };
}

export const defaultSteps = () => [newStep('flatten'), newStep('levels')];

/** Applica (sul posto) i passi attivi, in ordine. */
export function applySteps(img, steps) {
  for (const s of steps) if (s.on && STEPS[s.type]) STEPS[s.type].run(img, s);
  return img;
}
