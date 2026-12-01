#!/usr/bin/env node
import { writeFile } from 'node:fs/promises';
import { resolveSources, mergeToPdf } from './merge.js';

const USAGE = 'Uso: muko -o <output.pdf> <file|cartella> [altri...]\nFonti: .pdf, .jpg, .jpeg, .png (le cartelle sono lette in ordine di nome).';

const args = process.argv.slice(2);
const oIdx = args.findIndex((a) => a === '-o' || a === '--output');
if (oIdx === -1 || !args[oIdx + 1]) {
  console.error(USAGE);
  process.exit(1);
}
const output = args[oIdx + 1];
const inputs = args.filter((_, i) => i !== oIdx && i !== oIdx + 1);
if (inputs.length === 0) {
  console.error(USAGE);
  process.exit(1);
}

try {
  const files = await resolveSources(inputs);
  if (files.length === 0) throw new Error('Nessun file supportato trovato.');
  await writeFile(output, await mergeToPdf(files));
  console.log(`Creato ${output} da ${files.length} fonti.`);
} catch (err) {
  console.error(`Errore: ${err.message}`);
  process.exit(1);
}
