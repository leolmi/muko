// Pubblica il pacchetto di aggiornamento creato da `npm run package` come release GitHub v<versione> di questo
// repository (GitHub CLI, con `gh auth login` fatto): le app installate la trovano come ultima release.
// Note: `npm run release -- "testo"`, altrimenti l'oggetto dell'ultimo commit.
import { existsSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const releaseDir = join(root, 'release');
const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));

const manifestPath = join(releaseDir, 'manifest.json');
if (!existsSync(manifestPath)) throw new Error('manca release/manifest.json: eseguire "npm run package"');
const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
if (manifest.version !== version) {
  throw new Error(`release/ contiene la versione ${manifest.version}, package.json ${version}: eseguire di nuovo "npm run package"`);
}
const exePath = join(releaseDir, manifest.package.name);
if (!existsSync(exePath)) throw new Error(`manca ${exePath}: eseguire di nuovo "npm run package"`);

const run = (cmd, args) => execFileSync(cmd, args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }).trim();
try {
  run('gh', ['--version']);
} catch {
  throw new Error('GitHub CLI non trovata: installarla ("winget install GitHub.cli") ed eseguire "gh auth login"');
}
try {
  run('git', ['remote', 'get-url', 'origin']);
} catch {
  throw new Error('il repository non ha ancora un remote "origin" su GitHub (leolmi/muko): crearlo e fare push prima del rilascio');
}
const notes = process.argv[2] ?? run('git', ['log', '-1', '--format=%s']);
const tag = `v${version}`;
console.log(run('gh', ['release', 'create', tag, exePath, manifestPath, '--title', `muko ${version}`, '--notes', notes,
  '--target', run('git', ['rev-parse', 'HEAD'])]));
