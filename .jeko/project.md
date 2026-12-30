# muko

Richiesta: crea un unico PDF da più fonti.
CLI e app che uniscono PDF, immagini, TXT e Markdown in un solo PDF; le cartelle sono lette in ordine di nome. DOCX scartato (deciso con Leo).

## Stack
- Node.js >= 18, JavaScript ESM (`"type": "module"`)
- `pdf-lib` per leggere/scrivere i PDF, sia in CLI sia nell'app (copiato da node_modules in `resources/js/lib/` da `scripts/vendor.js`, gitignorato)

## Struttura
- `src/cli.js` — entry point CLI (`muko -o <out.pdf> <file|cartella>...`)
- `src/merge.js` — `resolveSources` (espande cartelle, filtra formati) e `mergeToPdf`
- `neutralino.config.json` — app desktop Neutralino (come w3r/edimus/jeko: `neu` in devDependencies, binari in `bin/` via `npm run setup`)
- `resources/` — frontend dell'app (documentRoot)
  - `js/imaging.js` — rilevamento angoli (soglie; se fallisce, `detectByLines`: Hough + margine pulito, per foglio chiaro su sfondo chiaro), raddrizzamento prospettico, passi di miglioramento (`STEPS`, `applySteps`) (puro JS su `{data,width,height}`)
  - `js/textdoc.js` — TXT/Markdown → pagine A4 vettoriali (font standard PDF, solo WinAnsi: altri caratteri sostituiti/omessi): `parseMarkdown` (titoli, elenchi annidati, citazioni, codice, tabelle, hr, enfasi, link; immagini: un paragrafo fatto solo di immagini le disegna a blocco, PNG/JPEG locali relativi al file o data URL, nell'app anche altri formati convertiti in PNG; web, mancanti o in mezzo al testo = segnaposto), `imageSources`/`imagePath`/`decodeDataUrl`/`imageType`, `layoutDoc` → operazioni, `drawPdf` (pdf-lib) / `drawCanvas` (miniature). Usato anche dalla CLI
  - `js/main.js` — UI: elenco voci riordinabile (`kind`: image | pdf = una pagina di un PDF | text = file TXT/MD su più pagine), editor ritaglio (solo image), titolo, progetto, esportazione con pdf-lib
- Progetto `<titolo>.muko.json` v3: `{app, version, title, format, pages: [...], embedded?}`; image: `{kind, name, path | data, corners (0..1, fino a ±OUTSIDE=0.2), rotation, steps}`; pdf: `{kind, name, path | embed, page, rotation}` (embed = chiave in `embedded`, data URL del PDF salvato una volta); text: `{kind, name, path | data (testo)}`. Senza `kind` = image (v1/v2 compatibili)
- `draft: true` nel progetto = nuovo, non un file da risalvare (`projectPath` resta vuoto): lo scrive sila per inviare le scansioni e lo passa come argomento dell'exe (`openArgument`). All'avvio l'exe impacchettato registra il proprio percorso in `settings.json` (`exe`), dove sila lo cerca
- `js/viewer.js` — visualizzatore con zoom (`openViewer`): dall'elenco scorre le pagine del PDF finale mantenendo zoom e punto inquadrato; dall'editor mostra l'anteprima. Pagine PDF in un iframe, con il lettore di WebView2
- Icona app: `resources/icons/app.png` (Material Symbols `copy_all` filled, #2563eb, 256px), in `modes.window.icon`: neu la usa per la finestra e per l'icona dell'exe; anche favicon in index.html
- Miniature delle pagine PDF: segnaposto (servirebbe pdf.js per disegnarle)
- `scripts/serve.js` — server statico per provare l'app nel browser
- `scripts/vendor.js` — copia pdf-lib nel frontend (eseguito da `setup`/`postinstall`)
- Neutralino: servono `injectGlobals: true` (main.js carica neutralino.js solo se c'è `NL_PORT`) e `tokenSecurity: "none"` (con "one-time" NL_TOKEN arriva vuoto → NE_CL_IVCTOKN)
- `js/updater.js` — aggiornamenti dalle release GitHub `leolmi/muko`, copiato da w3r (manifest + exe con curl.exe, sostituzione con script PowerShell, marker `muko-update.json`, vecchio exe `*.<data>.old`); impostazioni (`checkUpdates`, `skippedVersion`) in `%APPDATA%\muko\settings.json`. UI in main.js (`initUpdates`, pulsante ⚙ visibile solo in Neutralino); dopo l'aggiornamento riapre il progetto salvato
- Rilascio: bump versione in `package.json` e `neutralino.config.json`, commit+push, `npm run package` (build `--embed-resources` → `release/muko-win_x64.exe` + `manifest.json`), `npm run release` (gh release create). Richiede il repo su GitHub
- ATTENZIONE: `neu build` usa `.tmp/` della radice come cartella di lavoro, la include nell'exe e poi la cancella: file di lavoro in `tmp/`, mai in `.tmp/`. `neutralino.config.json` senza BOM (neu lo rifiuta)
- Test nell'app vera: `tmp/neu-cdp.mjs` avvia `bin/neutralino-win_x64.exe` con `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9335`, sostituisce i dialoghi nativi e pilota via CDP; `tmp/neu-upd.mjs` lo stesso sull'exe di `dist/` (impostazioni, verifica aggiornamenti)
- Test headless: Edge con `--virtual-time-budget` si blocca sull'app; pilotarlo via CDP (`--remote-debugging-port`) in tempo reale
- `README.md`, `package.json`, `.gitignore`

## Convenzioni
- Messaggi utente e commenti in italiano
- Niente TypeScript né build: sorgenti eseguiti direttamente da Node
- Nuovi formati: CLI `SUPPORTED` + `mergeToPdf`; app `kindOf` + `addItems` + `buildPdf` + `projectJson`/`loadProject`
