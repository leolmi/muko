// Copia nel frontend (resources/js/lib) le librerie usate dall'app, prese da node_modules.
import { copyFile, mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const files = [['node_modules/pdf-lib/dist/pdf-lib.esm.min.js', 'resources/js/lib/pdf-lib.esm.min.js']];

await mkdir(root + 'resources/js/lib', { recursive: true });
for (const [from, to] of files) {
  await copyFile(root + from, root + to);
  console.log(`copiato ${to}`);
}
