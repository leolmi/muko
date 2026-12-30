// Visualizzatore a tutta finestra con zoom: rotellina o +/−, trascinamento per spostarsi, frecce per cambiare pagina.
// Zoom e punto inquadrato restano gli stessi da una pagina all'altra: ingrandito l'angolo con il numero di pagina,
// basta scorrere per controllare l'ordine.

const $ = (id) => document.getElementById(id);
const MAX_ZOOM = 10;
const STEP = 1.25;
const CLICK_ZOOM = 3;   // doppio clic
const GAP = 24;         // margine attorno alla pagina adattata

const vw = { items: [], index: 0, zoom: 1, canvas: null, url: null, drag: null, turn: 0 };

const stage = () => $('vw-stage');

/** Centro della parte visibile, in frazioni della pagina. */
function viewCenter() {
  const s = stage().getBoundingClientRect(), c = vw.canvas.getBoundingClientRect();
  return { x: (s.left + s.width / 2 - c.left) / c.width, y: (s.top + s.height / 2 - c.top) / c.height };
}

/** Porta il punto rel (frazioni della pagina) sotto le coordinate at (predefinito: il centro). */
function scrollToPoint(rel, at) {
  const s = stage().getBoundingClientRect(), c = vw.canvas.getBoundingClientRect();
  stage().scrollLeft += c.left + rel.x * c.width - (at?.x ?? s.left + s.width / 2);
  stage().scrollTop += c.top + rel.y * c.height - (at?.y ?? s.top + s.height / 2);
}

function applySize() {
  const s = stage().getBoundingClientRect();
  const { width, height } = vw.canvas;
  const fit = Math.max(0.01, Math.min((s.width - GAP) / width, (s.height - GAP) / height));
  vw.canvas.style.width = `${width * fit * vw.zoom}px`;
  vw.canvas.style.height = `${height * fit * vw.zoom}px`;
  $('vw-zoom').textContent = `${Math.round(vw.zoom * 100)}%`;
}

/** at = punto dello schermo che resta fermo. */
function setZoom(zoom, at) {
  if (!vw.canvas) return;
  const c = vw.canvas.getBoundingClientRect();
  const rel = at ? { x: (at.x - c.left) / c.width, y: (at.y - c.top) / c.height } : viewCenter();
  vw.zoom = Math.min(MAX_ZOOM, Math.max(1, zoom));
  applySize();
  scrollToPoint(rel, at);
}

function clear() {
  stage().replaceChildren();
  vw.canvas = null;
  if (vw.url) URL.revokeObjectURL(vw.url);
  vw.url = null;
}

async function show(index) {
  if (index < 0 || index >= vw.items.length) return;
  const turn = ++vw.turn;
  vw.index = index;
  const item = vw.items[index];
  $('vw-label').textContent = item.label;
  $('vw-prev').disabled = index === 0;
  $('vw-next').disabled = index === vw.items.length - 1;
  const content = await item.load();
  if (turn !== vw.turn || !$('viewer').open) return; // nel frattempo si è cambiata pagina
  const center = vw.canvas ? viewCenter() : vw.center;
  clear();
  const isPdf = content instanceof Blob;
  for (const id of ['vw-out', 'vw-in', 'vw-zoom']) $(id).disabled = isPdf;
  if (isPdf) {
    // le pagine dei PDF le mostra il lettore del browser, con il suo zoom
    vw.center = center;
    vw.url = URL.createObjectURL(content);
    const frame = document.createElement('iframe');
    frame.src = `${vw.url}#navpanes=0&view=Fit`;
    stage().append(frame);
    return;
  }
  vw.canvas = content;
  stage().append(content);
  applySize();
  if (center) scrollToPoint(center);
}

/** items: [{ label, load(): canvas | Blob PDF (anche Promise) }] */
export function openViewer(items, index = 0) {
  Object.assign(vw, { items, zoom: 1, center: null, drag: null });
  $('vw-prev').hidden = $('vw-next').hidden = items.length < 2;
  $('viewer').showModal();
  show(index);
}

$('viewer').addEventListener('close', () => { vw.turn++; clear(); vw.items = []; });
$('vw-close').onclick = () => $('viewer').close();
$('vw-prev').onclick = () => show(vw.index - 1);
$('vw-next').onclick = () => show(vw.index + 1);
$('vw-in').onclick = () => setZoom(vw.zoom * STEP);
$('vw-out').onclick = () => setZoom(vw.zoom / STEP);
$('vw-zoom').onclick = () => setZoom(1);

// sul documento: un pulsante che si disabilita perde il focus, e i tasti non arriverebbero più alla finestra
document.addEventListener('keydown', (e) => {
  if (!$('viewer').open || e.ctrlKey || e.altKey) return;
  const action = {
    ArrowLeft: () => show(vw.index - 1), ArrowRight: () => show(vw.index + 1),
    '+': () => setZoom(vw.zoom * STEP), '-': () => setZoom(vw.zoom / STEP), 0: () => setZoom(1),
  }[e.key];
  if (!action) return;
  e.preventDefault();
  action();
});

stage().addEventListener('wheel', (e) => {
  if (!vw.canvas) return;
  e.preventDefault();
  setZoom(vw.zoom * Math.exp(-e.deltaY * 0.002), { x: e.clientX, y: e.clientY });
}, { passive: false });
stage().addEventListener('dblclick', (e) => setZoom(vw.zoom > 1 ? 1 : CLICK_ZOOM, { x: e.clientX, y: e.clientY }));
stage().addEventListener('pointerdown', (e) => {
  if (e.button || e.target !== vw.canvas) return;
  vw.drag = { x: e.clientX, y: e.clientY, left: stage().scrollLeft, top: stage().scrollTop };
  stage().setPointerCapture(e.pointerId);
});
stage().addEventListener('pointermove', (e) => {
  if (!vw.drag) return;
  stage().scrollLeft = vw.drag.left - (e.clientX - vw.drag.x);
  stage().scrollTop = vw.drag.top - (e.clientY - vw.drag.y);
});
for (const type of ['pointerup', 'pointercancel']) stage().addEventListener(type, () => { vw.drag = null; });
window.addEventListener('resize', () => { if ($('viewer').open) setZoom(vw.zoom); });
