"""
Rendering audio di patch Surge XT tramite il plugin VST3 installato (pedalboard).

Lo stato VST3 che JUCE espone è:  "VC2!" | uint32 LE lunghezza | XML
  <VST3PluginState><IComponent>{base64 JUCE del chunk Surge "sub3"}</IComponent></VST3PluginState>
Il chunk dentro IComponent è identico a quello salvato nei .fxp di Surge.
"""
import io
import os
import struct
import threading
import wave

import numpy as np
from pedalboard import load_plugin

DEFAULT_PLUGIN = r"C:\Program Files\Common Files\VST3\Surge Synth Team\Surge XT.vst3\Contents\x86_64-win\Surge XT.vst3"
SAMPLE_RATE = 44100
ALPH = ".ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+"


def juce_b64_encode(data: bytes) -> str:
    n = len(data)
    nchars = (n * 8 + 5) // 6
    bits = int.from_bytes(data, "little")
    out = [ALPH[(bits >> (i * 6)) & 63] for i in range(nchars)]
    return f"{n}." + "".join(out)


def state_for_chunk(chunk: bytes) -> bytes:
    xml = ('<?xml version="1.0" encoding="UTF-8"?>\n\n<VST3PluginState><IComponent>'
           + juce_b64_encode(chunk) + "</IComponent></VST3PluginState>").encode("utf-8")
    return b"VC2!" + struct.pack("<I", len(xml)) + xml + b"\0"


def juce_b64_decode(s: str) -> bytes:
    size_s, data = s.split(".", 1)
    n = int(size_s)
    bits = 0
    for i, ch in enumerate(data):
        bits |= ALPH.index(ch) << (i * 6)
    return (bits & ((1 << (n * 8)) - 1)).to_bytes(n, "little")


def chunk_from_state(state: bytes) -> bytes:
    import re
    m = re.search(rb"<IComponent>([^<]*)</IComponent>", state)
    if not m:
        raise ValueError("Stato del plugin senza IComponent.")
    return juce_b64_decode(m.group(1).decode("ascii"))


def fxp_from_chunk(chunk: bytes, name: str) -> bytes:
    """Avvolge un chunk Surge in un .fxp (FPCh, Plugin ID cjs3, come fa Surge)."""
    nm = name.encode("latin-1", "replace")[:28].ljust(28, b"\0")
    body = struct.pack(">4si4si4sii", b"CcnK", 0, b"FPCh", 1, b"cjs3", 1, 0) + nm + struct.pack(">i", len(chunk)) + chunk
    return body


def chunk_from_fxp(data: bytes) -> bytes:
    if data[:4] != b"CcnK" or data[8:12] != b"FPCh":
        raise ValueError("Non è un .fxp a chunk.")
    size = struct.unpack(">i", data[56:60])[0]
    chunk = data[60:60 + size]
    if chunk[:3] != b"sub":
        raise ValueError("Il .fxp non contiene una patch Surge XT.")
    return chunk


# Frasi di prova: (nota MIDI, inizio s, durata s, velocity)
PHRASES = {
    "note": [(48, 0.0, 1.2, 100)],
    "chord": [(48, 0.0, 1.6, 90), (55, 0.0, 1.6, 85), (60, 0.0, 1.6, 85), (64, 0.0, 1.6, 85)],
    "bass": [(36, 0.0, 0.22, 110), (36, 0.3, 0.22, 100), (39, 0.6, 0.22, 105), (43, 0.9, 0.4, 110)],
    "lead": [(60, 0.0, 0.25, 100), (63, 0.25, 0.25, 95), (67, 0.5, 0.25, 100), (70, 0.75, 0.6, 105)],
}
PRE_ROLL = 0.15   # tempo perché Surge applichi la patch prima delle note
TAIL = 1.4        # coda per il release e gli effetti


class SurgeRenderer:
    def __init__(self, plugin_path: str = DEFAULT_PLUGIN):
        self.plugin_path = plugin_path
        self.plugin = None
        self.lock = threading.Lock()
        self.error = None

    def load(self):
        try:
            self.plugin = load_plugin(self.plugin_path)
        except Exception as e:  # noqa: BLE001
            self.error = str(e)
            raise

    def render(self, chunk: bytes, phrase: str = "note", gain_db: float = -1.0, ref_peak: float = 0.0) -> bytes:
        if self.plugin is None:
            raise RuntimeError("Surge XT non è ancora caricato.")
        if phrase.startswith("key:") and phrase[4:].isdigit():
            # tasto della tastiera a schermo: una sola nota MIDI
            notes = [(min(127, int(phrase[4:])), 0.0, 1.2, 100)]
        else:
            notes = PHRASES.get(phrase, PHRASES["note"])
        end = max(s + d for _, s, d, _ in notes)
        duration = PRE_ROLL + end + TAIL
        msgs = []
        for n, s, d, v in notes:
            msgs.append((bytes([0x90, n, v]), PRE_ROLL + s))
            msgs.append((bytes([0x80, n, 0]), PRE_ROLL + s + d))
        with self.lock:
            self.plugin.reset()
            self.plugin.raw_state = state_for_chunk(chunk)
            # un breve passaggio a vuoto fa applicare la patch al motore audio
            self.plugin([], duration=0.3, sample_rate=SAMPLE_RATE, reset=False)
            audio = self.plugin(msgs, duration=duration, sample_rate=SAMPLE_RATE, reset=False)
        audio = np.asarray(audio, dtype=np.float32)
        if audio.ndim == 1:
            audio = audio[None, :]
        audio = audio[:, int(PRE_ROLL * SAMPLE_RATE * 0.5):]
        # normalizza il picco (le patch hanno volumi molto diversi), con limite
        peak = float(np.max(np.abs(audio))) if audio.size else 0.0
        if peak > 1e-6:
            target = 10 ** (gain_db / 20)
            if ref_peak > 1e-6:
                # stesso guadagno dell'originale: i cambi di livello si sentono; mai oltre il fondo scala
                audio = audio * min(target / ref_peak, 1.0 / peak)
            else:
                audio = audio * (target / peak)
        # piccolo fade-out
        f = min(audio.shape[1], int(0.05 * SAMPLE_RATE))
        if f:
            audio[:, -f:] *= np.linspace(1, 0, f, dtype=np.float32)
        return to_wav(audio, SAMPLE_RATE), peak


def to_wav(audio: np.ndarray, sr: int) -> bytes:
    ch = audio.shape[0]
    pcm = (np.clip(audio.T, -1, 1) * 32767).astype("<i2").tobytes()
    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        w.setnchannels(ch)
        w.setsampwidth(2)
        w.setframerate(sr)
        w.writeframes(pcm)
    return buf.getvalue()
