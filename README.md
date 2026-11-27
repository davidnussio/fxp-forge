# FXP Forge

> **Esperimento.** Progetto personale, senza garanzie né supporto.

Crea, modifica e genera preset VST2 (`.fxp`) e banchi (`.fxb`) nel browser,
senza aprire la DAW. Per le patch di Surge XT c'è un pannello da
sintetizzatore con manopole, grafici, tastiera e ascolto della patch.

![Editor di una patch Surge XT](docs/screenshots/surge-editor.webp)

## Cosa fa

- **Qualsiasi plugin VST2**: apre `.fxp` e `.fxb`, a parametri (`FxCk`/`FxBk`)
  o a chunk opaco (`FPCh`/`FBCh`). Modifica i parametri con manopole o in
  lista, li rinomina, li blocca, li varia (muta, casuale) e fa il morph verso
  un secondo preset.
- **Nuovo preset da zero**: Plugin ID, versione, numero di parametri e nome.
- **Banchi**: unisce più `.fxp` dello stesso plugin in un `.fxb` ed esporta un
  banco come ZIP di `.fxp`.
- **Generazione in serie**: varianti del preset attuale, come `.fxb` o ZIP.
- **Surge XT** (Plugin ID `cjs3`): legge l'XML della patch dentro il chunk e
  modifica oscillatori, filtri, inviluppi, LFO, effetti e meta. Wavetable e
  modulazioni restano identiche byte per byte. Le variazioni restano dentro gli
  intervalli osservati in 9024 patch di Surge XT (`surge-ranges.js`).
- **Ascolta** (facoltativo): un piccolo server Python suona la patch con il
  plugin Surge XT installato e mostra la forma d'onda.

| Generazione di varianti Surge XT | Plugin generico a parametri |
| --- | --- |
| ![Scheda Genera](docs/screenshots/surge-generate.webp) | ![Editor generico](docs/screenshots/generic-editor.webp) |

## Avvio

Senza ascolto basta aprire `index.html` nel browser: tutto gira in locale, i
file non lasciano il computer.

Con l'ascolto delle patch Surge XT servono Python 3 e
[Surge XT](https://surge-synthesizer.github.io) in formato VST3:

- **macOS**: doppio clic su `Avvia FXP Forge.command`
- **Windows**: doppio clic su `Avvia FXP Forge.bat` (Python 3.12)

Al primo avvio lo script crea un ambiente Python in `preview/` con
`pedalboard` e `numpy`, poi apre l'app su `http://127.0.0.1:8766/`. Se Surge XT
non è nella cartella standard, impostare `SURGE_VST3` con il percorso del
`.vst3`.

## File

| File | Contenuto |
| --- | --- |
| `index.html` | L'app: interfaccia e logica, senza build |
| `fxp-core.js` | Lettura e scrittura di `.fxp`/`.fxb` (specifica VST 2.4) |
| `surge-core.js` | Patch Surge XT dentro il chunk `.fxp` |
| `surge-ranges.js` | Intervalli dei parametri Surge XT, generati da `tools/build-surge-ranges.js` |
| `preview/` | Server locale e rendering audio con il plugin VST3 |
| `tools/screenshots.mjs` | Rifà le schermate di questo README |

## Licenza

[MIT](LICENSE). Surge XT è un progetto indipendente, con la sua licenza.
