// Aggiornamenti dalle release GitHub del repository (Windows), come in w3r: la release si legge con l'API REST
// (aperta alle pagine), il manifest e il nuovo exe con curl.exe (i download di GitHub non consentono pagine di
// altre origini). L'exe è sostituito da uno script PowerShell avviato mentre l'app si chiude (UPDATE_SCRIPT);
// la nuova versione rimuove quello che l'aggiornamento ha lasciato (finishUpdate).

const UPDATE_REPO = 'leolmi/muko';
// Scritto dallo script prima di avviare la nuova versione, rimosso da questa all'avvio
const UPDATE_MARKER = 'muko-update.json';

export function compareVersions(a, b) {
  const [pa, pb] = [a, b].map((v) => String(v).replace(/^v/, '').split('.').map(Number));
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
  }
  return 0;
}

// Esegue un comando e ne restituisce l'output; eccezione se fallisce
async function runCommand(command) {
  const { stdOut, stdErr, exitCode } = await Neutralino.os.execCommand(command);
  if (exitCode !== 0) throw new Error(stdErr.trim() || `${command.split(' ')[0]}: codice di uscita ${exitCode}`);
  return stdOut;
}

const backslashes = (path) => path.replace(/\//g, '\\');

let appDirPromise = null;

// Cartella assoluta dell'exe (NL_PATH può essere relativo)
function appDir() {
  appDirPromise ??= Neutralino.filesystem.getAbsolutePath(NL_PATH).then(backslashes);
  return appDirPromise;
}

// Percorso dell'exe in uso: registrato nelle impostazioni, dove lo legge sila per aprire muko con le scansioni
export const exePath = async () => `${await appDir()}\\${exeName().replace(/(\.exe)?$/i, '.exe')}`;

const exeName = () => (NL_ARGS[0] || 'muko.exe').split(/[\\/]/).pop();

// Ultima release con un pacchetto di aggiornamento, null se non c'è; eccezione se GitHub non risponde.
// { version, notes, page, download: { url, size, sha256 } }
export async function latestRelease() {
  const response = await fetch(`https://api.github.com/repos/${UPDATE_REPO}/releases/latest`, {
    headers: { Accept: 'application/vnd.github+json' },
    signal: AbortSignal.timeout(15000),
  });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`GitHub: ${response.status} ${response.statusText}`);
  const release = await response.json();
  const manifestAsset = release.assets.find((a) => a.name === 'manifest.json');
  if (!manifestAsset) return null;
  const manifest = JSON.parse(await runCommand(`curl.exe -sSfL --max-time 20 "${manifestAsset.browser_download_url}"`));
  const exe = release.assets.find((a) => a.name === manifest.package.name);
  if (!exe) return null;
  return {
    version: manifest.version,
    notes: release.body || '',
    page: release.html_url,
    download: { url: exe.browser_download_url, size: exe.size, sha256: manifest.package.sha256 },
  };
}

// Perché la release non si può installare qui, null se si può
export async function updateBlocker() {
  // Dai sorgenti (neu run) l'exe è il binario di Neutralino: niente da sostituire
  if (NL_RESMODE !== 'embedded') return 'Aggiornamento non disponibile: muko è avviato dai sorgenti.';
  const dir = await appDir();
  const probe = `${dir}\\.muko-write-test`;
  try {
    await Neutralino.filesystem.writeFile(probe, '');
    await Neutralino.filesystem.remove(probe);
  } catch {
    return `Aggiornamento non disponibile: la cartella di muko non è scrivibile (${dir}).`;
  }
  return null;
}

// Scarica il nuovo exe, avvia lo script di installazione e chiude l'app.
// paths: progetti da riaprire nella nuova versione
export async function installUpdate(release, paths) {
  const work = `${backslashes(await Neutralino.os.getPath('temp'))}\\muko-update`;
  await Neutralino.filesystem.createDirectory(work).catch(() => {});
  // Scaricato con l'app ancora aperta: un errore si vede qui, senza aver chiuso nulla
  const exe = `${work}\\muko.exe`;
  await runCommand(`curl.exe -sSfL --max-time 600 -o "${exe}" "${release.download.url}"`);
  const config = {
    appDir: await appDir(),
    exe: exeName(),
    pid: NL_PID,
    file: exe,
    sha256: release.download.sha256,
    from: NL_APPVERSION,
    to: release.version,
    paths,
    title: 'Aggiornamento di muko',
    failed: 'Aggiornamento non riuscito: {message}\nResta la versione precedente.',
  };
  await Neutralino.filesystem.writeFile(`${work}\\update.ps1`, UPDATE_SCRIPT);
  await Neutralino.filesystem.writeFile(`${work}\\update.json`, JSON.stringify(config));
  await Neutralino.os.execCommand(
    `powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "${work}\\update.ps1" -Config "${work}\\update.json"`,
    { background: true });
  await Neutralino.app.exit();
}

// All'avvio: rimuove il marker e il vecchio exe lasciati dall'ultimo aggiornamento; restituisce il marker
// ({ from, to, paths }) se l'aggiornamento è appena avvenuto
export async function finishUpdate() {
  if (NL_RESMODE !== 'embedded') return null;
  const dir = await appDir();
  const marker = `${dir}\\${UPDATE_MARKER}`;
  let done = null;
  try {
    done = JSON.parse((await Neutralino.filesystem.readFile(marker)).replace(/^﻿/, ''));
    // Rimosso subito: lo script, ancora in attesa, lo prende come segno di un avvio riuscito
    await Neutralino.filesystem.remove(marker).catch(() => {});
  } catch { /* nessun aggiornamento */ }
  const entries = await Neutralino.filesystem.readDirectory(dir).catch(() => []);
  for (const entry of entries) {
    if (entry.type === 'FILE' && /\.\d{14}\.old$/.test(entry.entry)) {
      await Neutralino.filesystem.remove(`${dir}\\${entry.entry}`).catch(() => {});
    }
  }
  return done;
}

// Impostazioni in %APPDATA%\muko\settings.json (l'origine della pagina cambia a ogni avvio: niente localStorage)
async function settingsFile() {
  const dir = `${backslashes(await Neutralino.os.getPath('data'))}\\muko`;
  await Neutralino.filesystem.createDirectory(dir).catch(() => {});
  return `${dir}\\settings.json`;
}

export async function loadSettings() {
  try {
    return JSON.parse(await Neutralino.filesystem.readFile(await settingsFile()));
  } catch {
    return {};
  }
}

export async function saveSetting(key, value) {
  const settings = await loadSettings();
  settings[key] = value;
  await Neutralino.filesystem.writeFile(await settingsFile(), JSON.stringify(settings, null, 2));
}

// Installatore (Windows PowerShell 5.1), scritto nella cartella temporanea e avviato dall'app appena prima di
// uscire; impostazioni dal JSON passato con -Config. Solo ASCII: PowerShell 5.1 legge uno script senza BOM nella
// code page ANSI (i testi arrivano dal JSON, letto come UTF-8).
// Verifica l'exe scaricato, aspetta la chiusura dell'app, rinomina l'exe attuale in *.<data>.old, copia il nuovo,
// scrive il marker e avvia la nuova versione, che rimuove marker e vecchio exe (finishUpdate).
// Se qualcosa va storto, o la nuova versione esce senza rimuovere il marker, rimette il vecchio exe e lo riavvia.
const UPDATE_SCRIPT = String.raw`
param([Parameter(Mandatory = $true)][string]$Config)
$ErrorActionPreference = 'Stop'
$cfg = Get-Content -Raw -Encoding UTF8 -LiteralPath $Config | ConvertFrom-Json
$work = Split-Path -Parent $Config
Start-Transcript -LiteralPath (Join-Path $work 'update.log') -Force | Out-Null
Add-Type -AssemblyName System.Windows.Forms

$appDir = $cfg.appDir
$exe = Join-Path $appDir $cfg.exe
$marker = Join-Path $appDir 'muko-update.json'
$backup = $null

try {
  $hash = (Get-FileHash -LiteralPath $cfg.file -Algorithm SHA256).Hash
  if ($hash -ne $cfg.sha256) { throw "checksum mismatch of the downloaded file" }

  Wait-Process -Id $cfg.pid -Timeout 60 -ErrorAction SilentlyContinue
  $backup = "$exe." + (Get-Date -Format 'yyyyMMddHHmmss') + '.old'
  Move-Item -LiteralPath $exe -Destination $backup -Force
  Copy-Item -LiteralPath $cfg.file -Destination $exe -Force
  Unblock-File -LiteralPath $exe

  [IO.File]::WriteAllText($marker, (@{ from = $cfg.from; to = $cfg.to; paths = @($cfg.paths) } | ConvertTo-Json))
  $proc = Start-Process -FilePath $exe -WorkingDirectory $appDir -PassThru
  $deadline = (Get-Date).AddSeconds(60)
  while ((Test-Path -LiteralPath $marker) -and -not $proc.HasExited -and (Get-Date) -lt $deadline) {
    Start-Sleep -Milliseconds 500
  }
  if ((Test-Path -LiteralPath $marker) -and $proc.HasExited) { throw "the new version did not start" }
  Remove-Item -LiteralPath $cfg.file -Force -ErrorAction SilentlyContinue
} catch {
  $message = $_.Exception.Message
  Write-Output "update failed: $message"
  if ($backup -and (Test-Path -LiteralPath $backup)) {
    if ($proc -and -not $proc.HasExited) { $proc | Stop-Process -Force -ErrorAction SilentlyContinue; Start-Sleep -Milliseconds 500 }
    Remove-Item -LiteralPath $exe -Force -ErrorAction SilentlyContinue
    Move-Item -LiteralPath $backup -Destination $exe -Force
  }
  Remove-Item -LiteralPath $marker -Force -ErrorAction SilentlyContinue
  [System.Windows.Forms.MessageBox]::Show($cfg.failed.Replace('{message}', $message), $cfg.title, 'OK', 'Error') | Out-Null
  Start-Process -FilePath $exe -WorkingDirectory $appDir
}
Stop-Transcript | Out-Null
`;
