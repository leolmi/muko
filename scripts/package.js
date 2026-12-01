// Prepara il pacchetto di aggiornamento pubblicato come release GitHub (npm run release): release/muko-win_x64.exe,
// l'exe con le risorse incorporate creato da `npm run build`, e release/manifest.json che lo descrive.
import { existsSync, rmSync, mkdirSync, copyFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const releaseDir = join(root, 'release');
const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const config = JSON.parse(readFileSync(join(root, 'neutralino.config.json'), 'utf8').replace(/^﻿/, ''));
if (config.version !== version) {
  throw new Error(`neutralino.config.json ha la versione ${config.version}, package.json ${version}: allinearle`);
}

const name = 'muko-win_x64.exe';
const exe = join(root, 'dist', 'muko', name);
if (!existsSync(exe)) throw new Error(`manca ${exe}: eseguire "npm run build"`);

rmSync(releaseDir, { recursive: true, force: true });
mkdirSync(releaseDir, { recursive: true });
copyFileSync(exe, join(releaseDir, name));
const data = readFileSync(exe);
const manifest = {
  version,
  package: { name, size: data.length, sha256: createHash('sha256').update(data).digest('hex').toUpperCase() },
};
writeFileSync(join(releaseDir, 'manifest.json'), JSON.stringify(manifest, null, 2));
console.log(`pacchetto di aggiornamento pronto: ${releaseDir} (${(data.length / 1048576).toFixed(1)} MB)`);
