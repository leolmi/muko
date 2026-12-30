# muko

Crea un unico PDF da più fonti: file PDF, immagini (JPG, PNG), testo (TXT) e Markdown (MD). Le cartelle vengono lette in ordine di nome.

```
npm install
node src/cli.js -o unito.pdf documento.pdf foto.jpg note.md cartella/
```

## App (Neutralino.js)

Carichi immagini, PDF, file di testo o Markdown: l'app ritaglia, raddrizza (prospettiva) e migliora le foto; i PDF entrano pagina per pagina (riordinabili, ruotabili, eliminabili), testo e Markdown sono impaginati in A4 con testo vettoriale. Puoi riordinare tutto (trascinamento), ingrandire le pagine per controllarle (lente: rotellina per lo zoom, trascinamento per spostarsi, frecce per cambiare pagina) e scaricare un unico PDF.

`muko.exe progetto.muko.json` apre un progetto; [sila](https://github.com/leolmi/sila) lo usa per inviare le scansioni.

```
npm install
npm run setup     # neu update (binari Neutralino e resources/js/neutralino.js) + copia pdf-lib in resources/js/lib
npm run dev       # app desktop
npm run dev:web   # oppure nel browser: http://localhost:5173
npm run build     # pacchetto in dist/
```
