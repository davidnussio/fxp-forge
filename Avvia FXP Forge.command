#!/bin/bash
# Avvia FXP Forge su macOS con l'anteprima audio di Surge XT e apre il browser.
# Doppio clic dal Finder, oppure:  ./"Avvia FXP Forge.command"
cd "$(dirname "$0")" || exit 1

pausa() { echo; read -n 1 -s -r -p "Premi un tasto per chiudere…"; echo; }

# Ambiente Python separato da quello di Windows (preview/.venv non funziona su macOS).
VENV="preview/.venv-mac"
if [ ! -x "$VENV/bin/python" ]; then
  echo "Prima installazione dell'anteprima audio..."
  PY="$(command -v python3.12 || command -v python3)"
  if [ -z "$PY" ]; then
    echo "Serve Python 3: installalo da python.org oppure con 'brew install python'."
    pausa; exit 1
  fi
  "$PY" -m venv "$VENV" || { pausa; exit 1; }
  "$VENV/bin/python" -m pip install --quiet pedalboard numpy || { rm -rf "$VENV"; pausa; exit 1; }
fi

# Surge XT: prima la variabile SURGE_VST3 se già impostata, poi le cartelle standard.
if [ -z "$SURGE_VST3" ]; then
  for p in "/Library/Audio/Plug-Ins/VST3/Surge XT.vst3" "$HOME/Library/Audio/Plug-Ins/VST3/Surge XT.vst3"; do
    if [ -e "$p" ]; then SURGE_VST3="$p"; break; fi
  done
fi
if [ -z "$SURGE_VST3" ]; then
  echo "Surge XT (VST3) non trovato: l'app si apre lo stesso, ma senza Ascolta."
  echo "Installalo da https://surge-synthesizer.github.io oppure imposta SURGE_VST3 con il percorso del .vst3."
  SURGE_VST3="/Library/Audio/Plug-Ins/VST3/Surge XT.vst3"
fi
export SURGE_VST3

"$VENV/bin/python" preview/server.py --open
pausa
