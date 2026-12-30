import { detectCorners, fullCorners, OUTSIDE,warpSize, warpPerspective, applySteps, defaultSteps, newStep, paperTone, STEPS } from './imaging.js';
import * as PDFLib from './lib/pdf-lib.esm.min.js';
import { compareVersions, latestRelease, updateBlocker, installUpdate, finishUpdate, exePath, loadSettings, saveSetting } from './updater.js';
import { openViewer } from './viewer.js';
import { TEXT_EXT, PAGE, embedFonts, parseDoc, layoutDoc, imageSources, imagePath, decodeDataUrl, imageType, drawPdf, drawCanvas } from './textdoc.js';

const MAX_SRC = 3000;   // lato massimo dell'immagine sorgente tenuta in memoria
const MAX_OUT = 2400;   // lato massimo della pagina finale
const DETECT = 800;     // lato dell'immagine usata per il rilevamento
const PREVIEW = 900;    // lato della sorgente usata per l'anteprima nell'editor
const THUMB = 360;      // lato delle miniature

const IMAGE_EXT = ['jpg', 'jpeg', 'png', 'webp', 'bmp', 'gif'];
const ALL_EXT = [...IMAGE_EXT, 'pdf', ...TEXT_EXT];

const $ = (id) => document.getElementById(id);
/** Voci dell'elenco. kind: 'image' (foto da ritagliare), 'pdf' (pagina di un PDF), 'text' (testo/Markdown, una o più pagine). */
const pages = [];
/** PDF sorgente caricati: chiave (percorso o id in memoria) → { bytes, doc } */
const pdfSources = new Map();
let nextId = 1;
let projectPath = null;

const extOf = (name) => name.split('.').pop().toLowerCase();
function kindOf(name) {
  const ext = extOf(name);
  if (IMAGE_EXT.includes(ext)) return 'image';
  if (ext === 'pdf') return 'pdf';
  if (TEXT_EXT.includes(ext)) return 'text';
  return null;
}

/** Font per misurare il testo durante l'impaginazione (stesse metriche di quelli incorporati nel PDF finale). */
let measureFonts = null;
const getMeasureFonts = () => (measureFonts ||= PDFLib.PDFDocument.create().then(embedFonts));

// ---------- Neutralino (se l'app gira dentro Neutralino) ----------

const isNeu = !!window.NL_PORT;
const neuReady = new Promise((resolve) => {
  if (!isNeu) return resolve();
  const s = document.createElement('script');
  s.src = 'js/neutralino.js';
  s.onload = () => { Neutralino.init(); resolve(); };
  document.head.appendChild(s);
});

const basename = (p) => p.split(/[\\/]/).pop();

// ---------- utilità canvas ----------

function makeCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

function scaled(src, maxSide) {
  const s = Math.min(1, maxSide / Math.max(src.width, src.height));
  const c = makeCanvas(Math.round(src.width * s), Math.round(src.height * s));
  const ctx = c.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(src, 0, 0, c.width, c.height);
  return c;
}

function rotate(c, quarter) {
  const q = ((quarter % 4) + 4) % 4;
  if (!q) return c;
  const r = q % 2 ? makeCanvas(c.height, c.width) : makeCanvas(c.width, c.height);
  const ctx = r.getContext('2d');
  ctx.translate(r.width / 2, r.height / 2);
  ctx.rotate((q * Math.PI) / 2);
  ctx.drawImage(c, -c.width / 2, -c.height / 2);
  return r;
}

const nextFrame = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r)));

function busy(text) {
  $('busy-text').textContent = text || '';
  $('busy').hidden = !text;
}

// ---------- elaborazione ----------

function autoCorners(src) {
  const small = scaled(src, DETECT);
  const found = detectCorners(small.getContext('2d').getImageData(0, 0, small.width, small.height));
  if (!found) return fullCorners(src.width, src.height);
  const k = src.width / small.width;
  return found.map((p) => ({ x: p.x * k, y: p.y * k }));
}

/** Ritaglia e raddrizza. source può essere una versione ridotta di page.src. */
function warpPage(page, corners, source, maxSide) {
  const k = source.width / page.src.width;
  const scaledCorners = corners.map((p) => ({ x: p.x * k, y: p.y * k }));
  const src = source.getContext('2d').getImageData(0, 0, source.width, source.height);
  const { width, height } = warpSize(scaledCorners, maxSide);
  return warpPerspective(src, scaledCorners, new ImageData(width, height));
}

/** Applica i passi di miglioramento (sul posto) e ruota. */
function finish(img, state) {
  applySteps(img, state.steps);
  const c = makeCanvas(img.width, img.height);
  c.getContext('2d').putImageData(img, 0, 0);
  return rotate(c, state.rotation);
}

const cloneSteps = (steps) => steps.map((s) => ({ ...s }));

/** Passi salvati nel progetto (o convertiti dal vecchio formato filter/brightness/contrast). */
function savedSteps(s) {
  if (Array.isArray(s.steps)) return s.steps.filter((x) => STEPS[x.type]).map((x) => ({ ...newStep(x.type), ...x }));
  const steps = s.filter === 'none' ? [] : defaultSteps();
  if (s.filter === 'gray') steps.push(newStep('gray'));
  if (s.filter === 'bw') steps.push({ ...newStep('bw'), threshold: s.brightness || 0 });
  if (s.filter !== 'bw' && s.brightness) steps.push({ ...newStep('brightness'), value: s.brightness });
  if (s.filter !== 'bw' && s.contrast) steps.push({ ...newStep('contrast'), value: s.contrast });
  return steps;
}

function render(page) {
  page.out = finish(warpPage(page, page.corners, page.src, MAX_OUT), page);
  page.thumb = scaled(page.out, THUMB).toDataURL('image/jpeg', 0.8);
}

/** Miniatura di una pagina PDF: segnaposto con le proporzioni e l'orientamento della pagina. */
function renderPdfThumb(page) {
  const p = pdfSources.get(page.src).doc.getPage(page.index);
  const { width, height } = p.getSize();
  const k = THUMB / Math.max(width, height);
  let c = makeCanvas(Math.round(width * k), Math.round(height * k));
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.fillStyle = '#c62828';
  ctx.textAlign = 'center';
  ctx.font = `bold ${Math.round(c.width / 5)}px sans-serif`;
  ctx.fillText('PDF', c.width / 2, c.height / 2);
  ctx.fillStyle = '#555';
  ctx.font = `${Math.round(c.width / 14)}px sans-serif`;
  ctx.fillText(`pagina ${page.index + 1} di ${page.count}`, c.width / 2, c.height / 2 + c.width / 7);
  c = rotate(c, Math.round(p.getRotation().angle / 90) + page.rotation);
  page.thumb = c.toDataURL('image/jpeg', 0.8);
}

/** Una pagina di una voce di testo disegnata con l'altezza data. */
function textCanvas(page, ops, height) {
  const k = height / PAGE.h;
  const c = makeCanvas(Math.round(PAGE.w * k), height);
  drawCanvas(c.getContext('2d'), ops, k, new Map([...page.images].map(([src, im]) => [src, im.bmp])));
  return c;
}

function renderTextThumb(page) {
  page.thumb = textCanvas(page, page.layout[0], THUMB).toDataURL('image/jpeg', 0.85);
}

async function addImage(item) {
  const bmp = await createImageBitmap(await item.getBlob());
  const src = scaled(bmp, MAX_SRC);
  bmp.close?.();
  const page = { id: nextId++, kind: 'image', name: item.name, path: item.path || null, src, rotation: 0, steps: defaultSteps() };
  const s = item.saved;
  if (s) {
    page.corners = s.corners.map((p) => ({ x: p.x * src.width, y: p.y * src.height }));
    page.rotation = s.rotation || 0;
    page.steps = savedSteps(s);
  } else {
    page.corners = autoCorners(src);
  }
  render(page);
  pages.push(page);
}

/** Aggiunge tutte le pagine del PDF (o solo quella salvata nel progetto). */
async function addPdf(item) {
  const key = item.saved?.embed || item.path || `mem${nextId++}`;
  let source = pdfSources.get(key);
  if (!source) {
    const bytes = new Uint8Array(await (await item.getBlob()).arrayBuffer());
    source = { bytes, doc: await PDFLib.PDFDocument.load(bytes, { ignoreEncryption: true }) };
    pdfSources.set(key, source);
  }
  const count = source.doc.getPageCount();
  const indices = item.saved ? [item.saved.page] : [...Array(count).keys()];
  for (const index of indices) {
    if (!(index >= 0 && index < count)) throw new Error(`pagina ${index + 1} inesistente`);
    const page = { id: nextId++, kind: 'pdf', name: item.name, path: item.path || null, src: key, index, count, rotation: item.saved?.rotation || 0 };
    renderPdfThumb(page);
    pages.push(page);
  }
}

/**
 * Immagini del Markdown: data URL, o file locali relativi al documento (solo in Neutralino).
 * Restituisce Map sorgente → { bmp (anteprima), bytes, type ('png' | 'jpg' | null = da convertire) }.
 */
async function loadTextImages(blocks, docPath) {
  const images = new Map();
  for (const src of imageSources(blocks)) {
    try {
      const data = decodeDataUrl(src);
      const path = !data && isNeu && docPath ? imagePath(src, docPath.replace(/[^\\/]*$/, '')) : null;
      if (!data && !path) continue;
      const bytes = data ? data.bytes : new Uint8Array(await Neutralino.filesystem.readBinaryFile(path));
      const bmp = await createImageBitmap(new Blob([bytes]));
      images.set(src, { bmp, bytes, type: imageType(bytes) });
    } catch (err) {
      console.warn(`Immagine non leggibile: ${src}`, err);
    }
  }
  return images;
}

async function addText(item) {
  const text = await (await item.getBlob()).text();
  const markdown = extOf(item.name) !== 'txt';
  const page = { id: nextId++, kind: 'text', name: item.name, path: item.path || null, text, markdown };
  const blocks = parseDoc(text, markdown);
  if (markdown && isNeu) await neuReady;
  page.images = await loadTextImages(blocks, page.path);
  const sizes = new Map([...page.images].map(([src, im]) => [src, { width: im.bmp.width, height: im.bmp.height }]));
  page.layout = layoutDoc(blocks, await getMeasureFonts(), sizes);
  renderTextThumb(page);
  pages.push(page);
}

/**
 * Aggiunge voci. Ogni item: { name, path?, getBlob(): Promise<Blob>, saved? }
 * saved = impostazioni salvate nel progetto (kind, angoli normalizzati 0..1, rotazione, passi, pagina del PDF).
 */
async function addItems(items) {
  const errors = [];
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    busy(`Elaboro ${i + 1} di ${items.length}: ${item.name}`);
    await nextFrame();
    try {
      const kind = item.saved?.kind || kindOf(item.name);
      if (kind === 'image') await addImage(item);
      else if (kind === 'pdf') await addPdf(item);
      else if (kind === 'text') await addText(item);
      else throw new Error('formato non supportato');
      renderList();
    } catch (err) {
      errors.push(`${item.path || item.name}: ${err.message || err}`);
    }
  }
  busy();
  if (errors.length) alert(`Impossibile leggere:\n${errors.join('\n')}`);
}

const fileItem = (file) => ({ name: file.name, path: file.path || null, getBlob: async () => file });
const pathItem = (path, saved) => ({
  name: basename(path),
  path,
  saved,
  getBlob: async () => new Blob([await Neutralino.filesystem.readBinaryFile(path)]),
});

async function addFiles() {
  if (!isNeu) return $('file-input').click();
  await neuReady;
  const paths = await Neutralino.os.showOpenDialog('Aggiungi file', {
    multiSelections: true,
    filters: [
      { name: 'Immagini, PDF, testo e Markdown', extensions: ALL_EXT },
      { name: 'Immagini', extensions: IMAGE_EXT },
      { name: 'PDF', extensions: ['pdf'] },
      { name: 'Testo e Markdown', extensions: TEXT_EXT },
      { name: 'Tutti i file', extensions: ['*'] },
    ],
  });
  if (paths?.length) addItems(paths.map((p) => pathItem(p)));
}

// ---------- elenco pagine ----------

let dragId = null;

function renderList() {
  const ol = $('pages');
  ol.innerHTML = '';
  pages.forEach((p, i) => {
    const li = document.createElement('li');
    li.className = 'page';
    li.draggable = true;
    li.dataset.id = p.id;
    const btn = (a, title, icon) => `<button data-a="${a}" title="${title}"><span class="icon" style="--icon: url(icons/${icon}.svg)"></span></button>`;
    li.innerHTML = `
      <div class="thumb"><img alt="" /></div>
      <div class="bar">
        <span class="n" title=""></span>
        ${p.kind !== 'text' ? btn('left', 'Ruota a sinistra', 'rotate_left') + btn('right', 'Ruota a destra', 'rotate_right') : ''}
        ${btn('zoom', 'Ingrandisci', 'zoom_in')}
        ${p.kind === 'image' ? btn('edit', 'Modifica', 'edit') : ''}
        ${btn('del', 'Elimina', 'delete')}
      </div>`;
    li.querySelector('img').src = p.thumb;
    const n = li.querySelector('.n');
    const label = p.kind === 'pdf' ? `${p.name} · p. ${p.index + 1}`
      : p.kind === 'text' ? `${p.name} (${p.layout.length} ${p.layout.length === 1 ? 'pagina' : 'pagine'})` : p.name;
    n.textContent = `${i + 1}. ${label}`;
    n.title = label;
    li.querySelector('.thumb').onclick = () => (p.kind === 'image' ? openEditor(p) : zoomPage(p));
    li.querySelector('.bar').onclick = (e) => {
      const a = e.target.closest('button')?.dataset.a;
      if (a === 'edit') openEditor(p);
      if (a === 'zoom') zoomPage(p);
      if (a === 'del') { pages.splice(pages.indexOf(p), 1); renderList(); }
      if (a === 'left' || a === 'right') {
        p.rotation += a === 'left' ? -1 : 1;
        if (p.kind === 'pdf') renderPdfThumb(p);
        else render(p);
        renderList();
      }
    };
    li.ondragstart = (e) => { dragId = p.id; li.classList.add('dragging'); e.dataTransfer.effectAllowed = 'move'; };
    li.ondragend = () => { dragId = null; li.classList.remove('dragging'); clearTargets(); };
    li.ondragover = (e) => {
      if (dragId == null) return;
      e.preventDefault();
      clearTargets();
      if (dragId !== p.id) li.classList.add('target');
    };
    li.ondrop = (e) => {
      if (dragId == null) return;
      e.preventDefault();
      e.stopPropagation();
      const from = pages.findIndex((x) => x.id === dragId);
      const r = li.getBoundingClientRect();
      const after = e.clientX > r.left + r.width / 2;
      const [moved] = pages.splice(from, 1);
      let to = pages.indexOf(p) + (after ? 1 : 0);
      pages.splice(to, 0, moved);
      renderList();
    };
    ol.appendChild(li);
  });
  $('empty').hidden = pages.length > 0;
  $('download').disabled = pages.length === 0;
}

/** Ingrandisce una voce; le frecce scorrono tutte le pagine del PDF finale, con la posizione che avranno. */
function zoomPage(page) {
  const views = pages.flatMap((p) => (p.kind === 'text' ? p.layout.map((ops) => ({ p, ops })) : [{ p }]));
  openViewer(views.map(({ p, ops }, i) => ({
    label: `Pagina ${i + 1} di ${views.length} · ${p.name}`,
    load: () => (p.kind === 'image' ? p.out : p.kind === 'text' ? textCanvas(p, ops, MAX_OUT) : singlePagePdf(p)),
  })), views.findIndex((v) => v.p === page));
}

/** PDF con la sola pagina della voce, già ruotata. */
async function singlePagePdf(p) {
  const out = await PDFLib.PDFDocument.create();
  const [copy] = await out.copyPages(pdfSources.get(p.src).doc, [p.index]);
  copy.setRotation(PDFLib.degrees((copy.getRotation().angle + 90 * quarter(p.rotation)) % 360));
  out.addPage(copy);
  return new Blob([await out.save()], { type: 'application/pdf' });
}

function clearTargets() {
  document.querySelectorAll('.page.target').forEach((el) => el.classList.remove('target'));
}

// ---------- editor ----------

const ed = { page: null, state: null, view: null, warp: null, scale: 1, ox: 0, oy: 0, drag: -1 };

function openEditor(page) {
  ed.page = page;
  ed.state = {
    corners: page.corners.map((p) => ({ ...p })),
    rotation: page.rotation,
    steps: cloneSteps(page.steps),
  };
  ed.view = scaled(page.src, PREVIEW);
  ed.warp = null;
  $('ed-all').checked = false;
  renderSteps();
  $('editor').showModal();
  layoutEditor();
  updatePreview();
}

function layoutEditor() {
  const box = document.querySelector('.ed-canvas');
  const { src } = ed.page;
  const k = 1 + 2 * OUTSIDE; // la foto più il margine esterno su ogni lato
  ed.scale = Math.min((box.clientWidth - 40) / (src.width * k), (box.clientHeight - 40) / (src.height * k));
  ed.ox = Math.round(src.width * OUTSIDE * ed.scale);
  ed.oy = Math.round(src.height * OUTSIDE * ed.scale);
  const c = $('ed-canvas');
  c.width = Math.round(src.width * ed.scale) + 2 * ed.ox;
  c.height = Math.round(src.height * ed.scale) + 2 * ed.oy;
  drawEditor();
}

/** Scacchiera: il margine fuori dalla foto è "vuoto" (sarà riempito col colore della carta). */
let checker = null;
function checkerPattern(ctx) {
  if (!checker) {
    const t = makeCanvas(16, 16), g = t.getContext('2d');
    g.fillStyle = '#3a3a3a'; g.fillRect(0, 0, 16, 16);
    g.fillStyle = '#4a4a4a'; g.fillRect(0, 0, 8, 8); g.fillRect(8, 8, 8, 8);
    checker = t;
  }
  return ctx.createPattern(checker, 'repeat');
}

function drawEditor() {
  const c = $('ed-canvas');
  const ctx = c.getContext('2d');
  ctx.fillStyle = checkerPattern(ctx);
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.drawImage(ed.view, ed.ox, ed.oy, c.width - 2 * ed.ox, c.height - 2 * ed.oy);
  const pts = ed.state.corners.map((p) => ({ x: ed.ox + p.x * ed.scale, y: ed.oy + p.y * ed.scale }));
  // oscura l'esterno del ritaglio
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, c.width, c.height);
  pts.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
  ctx.closePath();
  ctx.fillStyle = '#0008';
  ctx.fill('evenodd');
  ctx.restore();
  ctx.beginPath();
  pts.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
  ctx.closePath();
  ctx.strokeStyle = '#3b82f6';
  ctx.lineWidth = 2;
  ctx.stroke();
  pts.forEach((p) => {
    ctx.beginPath();
    ctx.arc(p.x, p.y, 9, 0, Math.PI * 2);
    ctx.fillStyle = '#3b82f6aa';
    ctx.fill();
    ctx.strokeStyle = '#fff';
    ctx.stroke();
  });
}

/** Anteprima: il raddrizzamento è ricalcolato solo se cambiano gli angoli (rewarp), il resto è veloce. */
function updatePreview(rewarp = false) {
  if (rewarp || !ed.warp) {
    ed.warp = warpPage(ed.page, ed.state.corners, ed.view, 600);
    $('ed-paper').textContent = paperTone(ed.warp).white ? 'Carta bianca rilevata' : 'Carta colorata o immagine';
  }
  const copy = new ImageData(new Uint8ClampedArray(ed.warp.data), ed.warp.width, ed.warp.height);
  const canvas = finish(copy, ed.state);
  const pv = $('ed-preview');
  pv.width = canvas.width;
  pv.height = canvas.height;
  pv.getContext('2d').drawImage(canvas, 0, 0);
}

// ---------- passi di miglioramento (in sequenza, riordinabili) ----------

const fmt = (v) => (v > 0 ? `+${v}` : String(v));
let stepDrag = -1;

function renderSteps() {
  const ol = $('ed-steps');
  ol.innerHTML = '';
  ed.state.steps.forEach((s, i) => {
    const def = STEPS[s.type];
    const li = document.createElement('li');
    li.className = 'step' + (s.on ? '' : ' off');
    li.draggable = true;
    li.innerHTML = `
      <div class="step-head">
        <span class="icon handle" style="--icon: url(icons/drag_indicator.svg)" title="Trascina per riordinare"></span>
        <label><input type="checkbox" /> <span class="name"></span></label>
        <output></output>
        <button class="del" title="Rimuovi"><span class="icon" style="--icon: url(icons/delete.svg)"></span></button>
      </div>`;
    li.querySelector('.name').textContent = `${i + 1}. ${def.label}`;
    const box = li.querySelector('input');
    box.checked = s.on;
    box.onchange = () => { s.on = box.checked; li.classList.toggle('off', !s.on); updatePreview(); };
    li.querySelector('.del').onclick = () => { ed.state.steps.splice(i, 1); renderSteps(); updatePreview(); };
    const out = li.querySelector('output');
    if (def.param) {
      const { key, min, max } = def.param;
      out.textContent = fmt(s[key]);
      const range = document.createElement('input');
      Object.assign(range, { type: 'range', min, max, step: 1, value: s[key], title: def.param.label });
      // il cursore non deve avviare il trascinamento della riga
      range.addEventListener('pointerdown', () => { li.draggable = false; });
      range.addEventListener('pointerup', () => { li.draggable = true; });
      range.oninput = () => { s[key] = Number(range.value); out.textContent = fmt(s[key]); updatePreview(); };
      li.appendChild(range);
    }
    li.ondragstart = (e) => { stepDrag = i; li.classList.add('dragging'); e.dataTransfer.effectAllowed = 'move'; };
    li.ondragend = () => { stepDrag = -1; li.classList.remove('dragging'); };
    li.ondragover = (e) => { if (stepDrag >= 0) e.preventDefault(); };
    li.ondrop = (e) => {
      if (stepDrag < 0 || stepDrag === i) return;
      e.preventDefault();
      const [moved] = ed.state.steps.splice(stepDrag, 1);
      ed.state.steps.splice(i, 0, moved);
      renderSteps();
      updatePreview();
    };
    ol.appendChild(li);
  });
  $('ed-steps-empty').hidden = ed.state.steps.length > 0;
}

// elenco dei passi aggiungibili
for (const [type, def] of Object.entries(STEPS)) {
  const o = document.createElement('option');
  o.value = type;
  o.textContent = def.label;
  $('ed-add-step').appendChild(o);
}
$('ed-add-step').onchange = (e) => {
  if (!e.target.value) return;
  ed.state.steps.push(newStep(e.target.value));
  e.target.value = '';
  renderSteps();
  updatePreview();
};
$('ed-reset').onclick = () => { ed.state.steps = defaultSteps(); renderSteps(); updatePreview(); };

function pointerPos(e) {
  const r = $('ed-canvas').getBoundingClientRect();
  // il canvas può essere ridimensionato via CSS: converte in pixel del canvas
  const sx = $('ed-canvas').width / r.width, sy = $('ed-canvas').height / r.height;
  return { x: ((e.clientX - r.left) * sx - ed.ox) / ed.scale, y: ((e.clientY - r.top) * sy - ed.oy) / ed.scale };
}

$('ed-canvas').addEventListener('pointerdown', (e) => {
  const p = pointerPos(e);
  let best = -1, bestD = 30 / ed.scale;
  ed.state.corners.forEach((c, i) => {
    const d = Math.hypot(c.x - p.x, c.y - p.y);
    if (d < bestD) { best = i; bestD = d; }
  });
  ed.drag = best;
  if (best >= 0) e.target.setPointerCapture(e.pointerId);
});
$('ed-canvas').addEventListener('pointermove', (e) => {
  if (ed.drag < 0) return;
  const p = pointerPos(e);
  const { width, height } = ed.page.src;
  const mx = width * OUTSIDE, my = height * OUTSIDE;
  ed.state.corners[ed.drag] = { x: Math.min(Math.max(p.x, -mx), width + mx), y: Math.min(Math.max(p.y, -my), height + my) };
  drawEditor();
});
$('ed-canvas').addEventListener('pointerup', () => {
  if (ed.drag >= 0) updatePreview(true);
  ed.drag = -1;
});

const setCorners = (corners) => { ed.state.corners = corners; drawEditor(); updatePreview(true); };
$('ed-auto').onclick = () => setCorners(autoCorners(ed.page.src));
$('ed-full').onclick = () => setCorners(fullCorners(ed.page.src.width, ed.page.src.height));
$('ed-rot-l').onclick = () => { ed.state.rotation--; updatePreview(); };
$('ed-rot-r').onclick = () => { ed.state.rotation++; updatePreview(); };
$('ed-preview').onclick = () => openViewer([{
  label: ed.page.name,
  load: () => finish(warpPage(ed.page, ed.state.corners, ed.page.src, MAX_OUT), ed.state),
}]);
$('ed-cancel').onclick = () => $('editor').close();
$('ed-ok').onclick = async () => {
  Object.assign(ed.page, ed.state);
  const others = $('ed-all').checked ? pages.filter((p) => p !== ed.page && p.kind === 'image') : [];
  $('editor').close();
  busy('Elaborazione…');
  await nextFrame();
  render(ed.page);
  for (let i = 0; i < others.length; i++) {
    busy(`Applico la sequenza: pagina ${i + 1} di ${others.length}`);
    await nextFrame();
    others[i].steps = cloneSteps(ed.state.steps);
    render(others[i]);
  }
  renderList();
  busy();
};
window.addEventListener('resize', () => { if ($('editor').open) layoutEditor(); });

// ---------- caricamento file ----------

$('add').onclick = addFiles;
$('file-input').onchange = (e) => { addItems([...e.target.files].map(fileItem)); e.target.value = ''; };
const drop = $('drop');
drop.addEventListener('dragover', (e) => {
  if (!e.dataTransfer.types.includes('Files')) return;
  e.preventDefault();
  drop.classList.add('over');
});
drop.addEventListener('dragleave', () => drop.classList.remove('over'));
const isSupported = (name) => !!kindOf(name);
const byName = (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });

/** File supportati contenuti in una voce trascinata (cartelle lette ricorsivamente, in ordine di nome). */
async function entryFiles(entry) {
  if (entry.isFile) {
    if (!isSupported(entry.name)) return [];
    return [await new Promise((res, rej) => entry.file(res, rej))];
  }
  if (!entry.isDirectory) return [];
  const reader = entry.createReader();
  const children = [];
  for (;;) {
    const batch = await new Promise((res, rej) => reader.readEntries(res, rej));
    if (!batch.length) break;
    children.push(...batch);
  }
  children.sort(byName);
  const files = [];
  for (const c of children) files.push(...(await entryFiles(c)));
  return files;
}

drop.addEventListener('drop', async (e) => {
  drop.classList.remove('over');
  if (!e.dataTransfer.files.length) return;
  e.preventDefault();
  // le entry vanno lette subito: dopo il primo await dataTransfer non è più valido
  const entries = [...e.dataTransfer.items].map((it) => it.webkitGetAsEntry?.()).filter(Boolean);
  let files;
  if (entries.length) {
    files = [];
    for (const en of entries) files.push(...(await entryFiles(en)));
  } else {
    files = [...e.dataTransfer.files].filter((f) => isSupported(f.name));
  }
  if (files.length) addItems(files.map(fileItem));
});

// ---------- titolo ----------

const title = () => $('title').value.trim();
/** Nome file dal titolo (senza caratteri non validi su Windows). */
const fileBase = () => title().replace(/[\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim() || 'documento';

function updateWindowTitle() {
  const t = title() ? `${title()} — muko` : 'muko';
  document.title = t;
  if (isNeu) neuReady.then(() => Neutralino.window.setTitle(t)).catch(() => {});
}
$('title').addEventListener('input', updateWindowTitle);

// ---------- progetto ----------

const PROJECT_EXT = 'muko.json';

const dataUrl = (bytes, type) => new Promise((res, rej) => {
  const r = new FileReader();
  r.onload = () => res(r.result);
  r.onerror = () => rej(r.error);
  r.readAsDataURL(new Blob([bytes], { type }));
});
const quarter = (r) => ((r % 4) + 4) % 4;

/**
 * I file senza percorso (trascinati o scelti nel browser) vengono incorporati nel progetto:
 * immagini e testi nella pagina (data), i PDF una volta sola in "embedded" (riferiti da embed).
 */
async function projectJson() {
  const embedded = {};
  for (const p of pages) {
    if (p.kind === 'pdf' && !p.path && !embedded[p.src]) embedded[p.src] = await dataUrl(pdfSources.get(p.src).bytes, 'application/pdf');
  }
  return JSON.stringify({
    app: 'muko',
    version: 3,
    title: title(),
    format: $('format').value,
    pages: pages.map((p) => {
      const base = { kind: p.kind, name: p.name, path: p.path || undefined };
      if (p.kind === 'pdf') return { ...base, embed: p.path ? undefined : p.src, page: p.index, rotation: quarter(p.rotation) };
      if (p.kind === 'text') return { ...base, data: p.path ? undefined : p.text };
      return {
        ...base,
        data: p.path ? undefined : p.src.toDataURL('image/jpeg', 0.92),
        corners: p.corners.map((c) => ({ x: round(c.x / p.src.width), y: round(c.y / p.src.height) })),
        rotation: quarter(p.rotation),
        steps: p.steps,
      };
    }),
    embedded: Object.keys(embedded).length ? embedded : undefined,
  }, null, 2);
}
const round = (n) => Math.round(n * 1e5) / 1e5;

async function saveProject() {
  if (!pages.length) return alert('Il progetto non ha pagine.');
  const name = `${fileBase()}.${PROJECT_EXT}`;
  try {
    busy('Salvo il progetto…');
    await nextFrame();
    const json = await projectJson();
    if (isNeu) {
      await neuReady;
      const dir = projectPath ? projectPath.replace(/[^\/]+$/, '') : '';
      const path = await Neutralino.os.showSaveDialog('Salva progetto', {
        defaultPath: dir + name,
        filters: [{ name: 'Progetto muko', extensions: ['json'] }],
      });
      if (!path) return;
      await Neutralino.filesystem.writeFile(path, json);
      projectPath = path;
    } else {
      download(new Blob([json], { type: 'application/json' }), name);
    }
  } catch (err) {
    alert(`Errore nel salvataggio: ${err.message || err}`);
  } finally {
    busy();
  }
}

async function openProject() {
  if (!isNeu) return $('project-input').click();
  await neuReady;
  const [path] = (await Neutralino.os.showOpenDialog('Apri progetto', {
    filters: [{ name: 'Progetto muko', extensions: ['json'] }],
  })) || [];
  if (!path) return;
  try {
    await loadProject(await Neutralino.filesystem.readFile(path));
    projectPath = path;
  } catch (err) {
    alert(`Errore nell'apertura: ${err.message || err}`);
  }
}

async function loadProject(text) {
  const prj = JSON.parse(text);
  // 'topdf' = vecchio nome dell'app
  if (!['muko', 'topdf'].includes(prj.app) || !Array.isArray(prj.pages)) throw new Error('Non è un progetto muko.');
  if (pages.length && !confirm('Sostituire le pagine attuali con quelle del progetto?')) return;
  pages.length = 0;
  pdfSources.clear();
  renderList();
  $('title').value = prj.title || '';
  $('format').value = prj.format === 'image' ? 'image' : 'a4';
  updateWindowTitle();
  const items = prj.pages.map((p) => {
    const saved = { ...p, kind: p.kind || 'image' };
    if (p.data && saved.kind === 'text') return { name: p.name, saved, getBlob: async () => new Blob([p.data]) };
    if (p.data) return { name: p.name, saved, getBlob: () => fetch(p.data).then((r) => r.blob()) };
    const embedded = p.embed && prj.embedded?.[p.embed];
    if (embedded) return { name: p.name, saved, getBlob: () => fetch(embedded).then((r) => r.blob()) };
    if (p.path && isNeu) return pathItem(p.path, saved);
    return { name: p.name, path: p.path, saved, getBlob: async () => { throw new Error('file non accessibile dal browser'); } };
  });
  await addItems(items);
}

function newProject() {
  if ((pages.length || title()) && !confirm('Iniziare un nuovo progetto? Le modifiche non salvate andranno perse.')) return;
  pages.length = 0;
  pdfSources.clear();
  projectPath = null;
  $('title').value = '';
  $('format').value = 'a4';
  updateWindowTitle();
  renderList();
}

$('new').onclick = newProject;
$('save').onclick = saveProject;
$('open').onclick = openProject;
$('project-input').onchange = async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  try {
    await loadProject(await file.text());
  } catch (err) {
    alert(`Errore nell'apertura: ${err.message || err}`);
  }
};

// ---------- esportazione PDF ----------

const toJpeg = (c) => new Promise((res, rej) =>
  c.toBlob((b) => (b ? b.arrayBuffer().then((a) => res(new Uint8Array(a)), rej) : rej(new Error('JPEG non creato'))), 'image/jpeg', 0.85));

/** Immagine in formato non supportato da pdf-lib (webp, gif, bmp…) → PNG. */
function toPng(bmp) {
  const c = makeCanvas(bmp.width, bmp.height);
  c.getContext('2d').drawImage(bmp, 0, 0);
  return new Promise((res, rej) =>
    c.toBlob((b) => (b ? b.arrayBuffer().then((a) => res(new Uint8Array(a)), rej) : rej(new Error('PNG non creato'))), 'image/png'));
}

const A4 = [PAGE.w, PAGE.h];

/** Copia nel PDF finale le pagine prese da altri PDF, raggruppate per sorgente (risorse condivise copiate una volta). */
async function copyPdfPages(out) {
  const copied = new Map(); // id voce → PDFPage
  const bySource = new Map();
  for (const p of pages) if (p.kind === 'pdf') (bySource.get(p.src) || bySource.set(p.src, []).get(p.src)).push(p);
  for (const [key, list] of bySource) {
    let rest = list;
    while (rest.length) {
      // la stessa pagina presente più volte va copiata in giri separati
      const seen = new Set(), batch = [], again = [];
      for (const p of rest) (seen.has(p.index) ? again : (seen.add(p.index), batch)).push(p);
      const got = await out.copyPages(pdfSources.get(key).doc, batch.map((p) => p.index));
      batch.forEach((p, k) => copied.set(p.id, got[k]));
      rest = again;
    }
  }
  return copied;
}

async function buildPdf() {
  const { PDFDocument, degrees } = PDFLib;
  const out = await PDFDocument.create();
  if (title()) out.setTitle(title());
  out.setProducer('muko');
  out.setCreator('muko');
  const copied = await copyPdfPages(out);
  let fonts = null;
  const embeddedImages = new Map(); // immagine del Markdown → PDFImage (incorporata una volta)
  for (let i = 0; i < pages.length; i++) {
    const p = pages[i];
    busy(`Creo il PDF: ${i + 1} di ${pages.length}`);
    await nextFrame();
    if (p.kind === 'pdf') {
      const page = out.addPage(copied.get(p.id));
      if (quarter(p.rotation)) page.setRotation(degrees((page.getRotation().angle + 90 * quarter(p.rotation)) % 360));
    } else if (p.kind === 'text') {
      fonts ||= await embedFonts(out);
      const images = new Map();
      for (const [src, im] of p.images) {
        if (!embeddedImages.has(im)) {
          const pdfImg = im.type === 'jpg' ? await out.embedJpg(im.bytes)
            : await out.embedPng(im.type === 'png' ? im.bytes : await toPng(im.bmp));
          embeddedImages.set(im, pdfImg);
        }
        images.set(src, embeddedImages.get(im));
      }
      drawPdf(out, p.layout, fonts, PDFLib, images);
    } else {
      const c = p.out;
      const img = await out.embedJpg(await toJpeg(c));
      const landscape = c.width > c.height;
      let pw, ph;
      if ($('format').value === 'image') {
        pw = landscape ? A4[1] : A4[0];
        ph = (pw * c.height) / c.width;
      } else {
        [pw, ph] = landscape ? [A4[1], A4[0]] : A4;
      }
      // l'immagine riempie tutta la pagina (in A4 si adatta alle proporzioni del foglio: niente margini)
      out.addPage([pw, ph]).drawImage(img, { x: 0, y: 0, width: pw, height: ph });
    }
  }
  return out.save();
}

$('download').onclick = async () => {
  try {
    const pdf = await buildPdf();
    await savePdf(pdf, `${fileBase()}.pdf`);
  } catch (err) {
    alert(`Errore: ${err.message || err}`);
  } finally {
    busy();
  }
};

async function savePdf(bytes, name) {
  if (isNeu) {
    await neuReady;
    const dir = projectPath ? projectPath.replace(/[^\/]+$/, '') : '';
    const path = await Neutralino.os.showSaveDialog('Salva PDF', { defaultPath: dir + name, filters: [{ name: 'PDF', extensions: ['pdf'] }] });
    if (path) await Neutralino.filesystem.writeBinaryFile(path, bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
    return;
  }
  download(new Blob([bytes], { type: 'application/pdf' }), name);
}

function download(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

// ---------- impostazioni e aggiornamenti (solo in Neutralino, updater.js) ----------

const UPDATE_STARTUP_DELAY = 3000;
let checkingUpdates = false;

/** manual: chiesto dall'utente, che vede l'esito anche se non c'è nulla di nuovo e a cui si ripropone una versione saltata. */
async function checkForUpdates(manual) {
  if (checkingUpdates) return;
  checkingUpdates = true;
  const btn = $('btn-check-updates');
  btn.disabled = true;
  btn.textContent = 'Verifica in corso…';
  let release = null;
  try {
    release = await latestRelease();
  } catch (err) {
    if (manual) Neutralino.os.showMessageBox('Aggiornamenti', `Impossibile verificare gli aggiornamenti:\n${err.message || err}`, 'OK', 'ERROR');
    else console.warn('Verifica degli aggiornamenti non riuscita', err);
    return;
  } finally {
    checkingUpdates = false;
    btn.disabled = false;
    btn.textContent = 'Verifica ora';
  }
  if (!release || compareVersions(release.version, NL_APPVERSION) <= 0) {
    if (manual) Neutralino.os.showMessageBox('Aggiornamenti', `muko ${NL_APPVERSION} è la versione più recente.`, 'OK', 'INFO');
    return;
  }
  if (!manual && (await loadSettings()).skippedVersion === release.version) return;
  await offerUpdate(release);
}

async function offerUpdate(release) {
  const blocker = await updateBlocker();
  $('update-text').textContent = `È disponibile muko ${release.version} (in uso la ${NL_APPVERSION}, `
    + `${(release.download.size / 1048576).toFixed(1)} MB). Installandola muko si chiude e si riapre`
    + (projectPath ? ' con il progetto aperto.' : '.');
  $('update-notes').textContent = release.notes.trim();
  $('update-blocker').textContent = blocker || '';
  $('btn-install-update').disabled = !!blocker;
  if ($('settings').open) $('settings').close();
  const dlg = $('update');
  dlg.returnValue = '';
  dlg.showModal();
  const choice = await new Promise((resolve) => dlg.addEventListener('close', () => resolve(dlg.returnValue), { once: true }));
  if (choice === 'skip') saveSetting('skippedVersion', release.version);
  if (choice === 'page') Neutralino.os.open(release.page);
  if (choice === 'install') await startUpdate(release);
}

/** Le modifiche non salvate si perdono (chiesto prima); il progetto salvato si riapre nella nuova versione. */
async function startUpdate(release) {
  if (pages.length && !confirm('muko si chiude per aggiornarsi: le modifiche non salvate al progetto andranno perse. Continuare?')) return;
  busy(`Download di muko ${release.version}…`);
  try {
    await installUpdate(release, projectPath ? [projectPath] : []);
  } catch (err) {
    busy();
    Neutralino.os.showMessageBox('Aggiornamenti', `Impossibile installare l'aggiornamento:\n${err.message || err}`, 'OK', 'ERROR');
  }
}

/** Progetto passato come argomento (sila lo usa per inviare le scansioni). draft = nuovo, da salvare altrove. */
async function openArgument() {
  await neuReady;
  const path = NL_ARGS.slice(1).find((a) => a.toLowerCase().endsWith(`.${PROJECT_EXT}`));
  if (!path) return;
  try {
    const text = await Neutralino.filesystem.readFile(path);
    await loadProject(text);
    if (!JSON.parse(text).draft) projectPath = path;
  } catch (err) {
    alert(`Errore nell'apertura: ${err.message || err}`);
  }
}

async function initUpdates() {
  await neuReady;
  const settings = await loadSettings();
  $('settings-btn').hidden = false;
  $('app-version').textContent = NL_APPVERSION;
  $('setting-check-updates').checked = settings.checkUpdates !== false;
  $('setting-check-updates').onchange = (e) => saveSetting('checkUpdates', e.target.checked);
  $('btn-check-updates').onclick = () => checkForUpdates(true);
  $('settings-btn').onclick = () => $('settings').showModal();

  const updated = await finishUpdate().catch(() => null);
  if (updated?.paths?.[0]) {
    try {
      await loadProject(await Neutralino.filesystem.readFile(updated.paths[0]));
      projectPath = updated.paths[0];
    } catch (err) {
      console.warn('Progetto non riaperto dopo l\'aggiornamento', err);
    }
  }
  if (NL_RESMODE === 'embedded' && settings.exe !== (await exePath())) await saveSetting('exe', await exePath());
  if (updated) Neutralino.os.showMessageBox('Aggiornamenti', `muko aggiornato alla versione ${updated.to}.`, 'OK', 'INFO');
  if (settings.checkUpdates !== false) setTimeout(() => checkForUpdates(false), UPDATE_STARTUP_DELAY);
}

renderList();
if (isNeu) {
  openArgument();
  initUpdates();
}
