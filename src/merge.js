import { readFile, readdir, stat } from 'node:fs/promises';
import { dirname, extname, join, resolve } from 'node:path';
import { PDFDocument, rgb } from 'pdf-lib';
import { embedFonts, parseDoc, layoutDoc, imageSources, imagePath, decodeDataUrl, imageType, drawPdf } from '../resources/js/textdoc.js';

const SUPPORTED = new Set(['.pdf', '.jpg', '.jpeg', '.png', '.md', '.markdown', '.txt']);

/** Espande le cartelle nei file supportati (ordinati per nome). */
export async function resolveSources(inputs) {
  const files = [];
  for (const input of inputs) {
    const info = await stat(input);
    if (info.isDirectory()) {
      const names = (await readdir(input)).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
      for (const name of names) {
        if (SUPPORTED.has(extname(name).toLowerCase())) files.push(join(input, name));
      }
    } else {
      if (!SUPPORTED.has(extname(input).toLowerCase())) throw new Error(`Formato non supportato: ${input}`);
      files.push(input);
    }
  }
  return files;
}

/** Incorpora le immagini del Markdown (PNG/JPEG locali o data URL); quelle non leggibili restano segnaposto. */
async function embedImages(out, sources, base) {
  const images = new Map();
  for (const src of sources) {
    try {
      const data = decodeDataUrl(src);
      const path = data ? null : imagePath(src, base);
      if (!data && !path) continue; // indirizzi web: non scaricati
      const bytes = data ? data.bytes : await readFile(path);
      const type = imageType(bytes);
      if (type) images.set(src, type === 'png' ? await out.embedPng(bytes) : await out.embedJpg(bytes));
      else console.warn(`Immagine non PNG/JPEG, omessa: ${src}`);
    } catch (err) {
      console.warn(`Immagine non leggibile: ${src} (${err.message})`);
    }
  }
  return images;
}

/** Unisce PDF, immagini, testo e Markdown in un unico PDF; restituisce i byte. */
export async function mergeToPdf(files) {
  const out = await PDFDocument.create();
  let fonts = null;
  for (const file of files) {
    const bytes = await readFile(file);
    const ext = extname(file).toLowerCase();
    if (ext === '.pdf') {
      const src = await PDFDocument.load(bytes, { ignoreEncryption: true });
      const pages = await out.copyPages(src, src.getPageIndices());
      pages.forEach((p) => out.addPage(p));
    } else if (ext === '.md' || ext === '.markdown' || ext === '.txt') {
      fonts ||= await embedFonts(out);
      const blocks = parseDoc(new TextDecoder().decode(bytes), ext !== '.txt');
      const images = await embedImages(out, imageSources(blocks), dirname(resolve(file)));
      const sizes = new Map([...images].map(([src, img]) => [src, { width: img.width, height: img.height }]));
      drawPdf(out, layoutDoc(blocks, fonts, sizes), fonts, { rgb }, images);
    } else {
      const img = ext === '.png' ? await out.embedPng(bytes) : await out.embedJpg(bytes);
      const page = out.addPage([img.width, img.height]);
      page.drawImage(img, { x: 0, y: 0, width: img.width, height: img.height });
    }
  }
  return out.save();
}
