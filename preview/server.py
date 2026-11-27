"""
Server locale di FXP Forge con anteprima audio di Surge XT.

  preview\\.venv\\Scripts\\python.exe preview\\server.py [--port 8766]

Serve l'app (cartella fxp-forge) e due API, solo su 127.0.0.1:
  GET  /api/status                 -> {"ready": bool, "error": str|null}
  POST /api/render?phrase=chord    corpo = file .fxp Surge  -> audio/wav
"""
import argparse
import json
import os
import sys
import threading
import time
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

HERE = os.path.dirname(os.path.abspath(__file__))
APP_DIR = os.path.dirname(HERE)
sys.path.insert(0, HERE)
import surge_render  # noqa: E402

MAX_BODY = 64 * 1024 * 1024
renderer = surge_render.SurgeRenderer(os.environ.get("SURGE_VST3", surge_render.DEFAULT_PLUGIN))
ALLOWED_ORIGINS = {"null"}  # app aperta da file:// (doppio clic su index.html)
INIT_FXP = None  # patch iniziale di Surge XT, letta dal plugin all'avvio


def load_in_background():
    t = time.time()
    print("Carico Surge XT (la prima volta può richiedere fino a un minuto)…", flush=True)
    try:
        renderer.load()
        # Riscaldamento: il primo cambio di patch è lento (Surge prepara le sue risorse),
        # quindi lo si fa qui, prima di dichiararsi pronti.
        plugin = renderer.plugin
        renderer.plugin = None
        st = plugin.raw_state
        try:
            global INIT_FXP
            INIT_FXP = surge_render.fxp_from_chunk(surge_render.chunk_from_state(st), "Init Saw")
        except Exception as e:  # noqa: BLE001
            print("Patch iniziale non disponibile:", e, flush=True)
        plugin.raw_state = st
        plugin([(bytes([0x90, 60, 100]), 0.0), (bytes([0x80, 60, 0]), 0.3)], duration=0.6, sample_rate=surge_render.SAMPLE_RATE)
        renderer.plugin = plugin
        print(f"Surge XT pronto in {time.time() - t:.0f} s.", flush=True)
    except Exception as e:  # noqa: BLE001
        print("ERRORE: impossibile caricare Surge XT:", e, flush=True)


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *a, **kw):
        super().__init__(*a, directory=APP_DIR, **kw)

    def log_message(self, fmt, *args):
        if "/api/" in (self.path or ""):
            sys.stderr.write("%s\n" % (fmt % args))

    def _cors(self):
        origin = self.headers.get("Origin")
        if origin in ALLOWED_ORIGINS or (origin or "").startswith(("http://127.0.0.1:", "http://localhost:")):
            self.send_header("Access-Control-Allow-Origin", origin)
            self.send_header("Vary", "Origin")

    def _json(self, code, obj):
        body = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self._cors()
        self.end_headers()
        self.wfile.write(body)

    def end_headers(self):
        if not self.path.startswith("/api/"):
            self.send_header("Cache-Control", "no-cache")
        super().end_headers()

    def do_OPTIONS(self):
        self.send_response(204)
        self._cors()
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.end_headers()

    def do_GET(self):
        if urlparse(self.path).path == "/api/status":
            return self._json(200, {"ready": renderer.plugin is not None, "error": renderer.error,
                                    "phrases": list(surge_render.PHRASES)})
        if urlparse(self.path).path == "/api/init-patch":
            if INIT_FXP is None:
                return self._json(503, {"error": "Surge XT si sta ancora caricando."})
            self.send_response(200)
            self.send_header("Content-Type", "application/octet-stream")
            self.send_header("Content-Length", str(len(INIT_FXP)))
            self.send_header("Cache-Control", "no-store")
            self._cors()
            self.end_headers()
            self.wfile.write(INIT_FXP)
            return
        if self.path.startswith("/preview/"):
            return self.send_error(404)
        return super().do_GET()

    def do_POST(self):
        u = urlparse(self.path)
        if u.path != "/api/render":
            return self._json(404, {"error": "API sconosciuta"})
        if renderer.plugin is None:
            return self._json(503, {"error": renderer.error or "Surge XT si sta ancora caricando, riprova tra qualche secondo."})
        n = int(self.headers.get("Content-Length") or 0)
        if n <= 0 or n > MAX_BODY:
            return self._json(400, {"error": "Corpo della richiesta vuoto o troppo grande."})
        data = self.rfile.read(n)
        phrase = (parse_qs(u.query).get("phrase") or ["note"])[0]
        try:
            chunk = surge_render.chunk_from_fxp(data)
            t = time.time()
            try:
                ref = float((parse_qs(u.query).get("ref") or ["0"])[0])
            except ValueError:
                ref = 0.0
            wav, peak = renderer.render(chunk, phrase, ref_peak=ref if 0 < ref < 1e6 else 0.0)
            ms = int((time.time() - t) * 1000)
        except ValueError as e:
            return self._json(400, {"error": str(e)})
        except Exception as e:  # noqa: BLE001
            return self._json(500, {"error": "Rendering non riuscito: %s" % e})
        self.send_response(200)
        self.send_header("Content-Type", "audio/wav")
        self.send_header("Content-Length", str(len(wav)))
        self.send_header("X-Render-Ms", str(ms))
        self.send_header("X-Peak", "%.6g" % peak)
        self.send_header("Access-Control-Expose-Headers", "X-Render-Ms, X-Peak")
        self.send_header("Cache-Control", "no-store")
        self._cors()
        self.end_headers()
        self.wfile.write(wav)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=8766)
    ap.add_argument("--open", action="store_true", help="apri l'app nel browser")
    args = ap.parse_args()
    srv = ThreadingHTTPServer(("127.0.0.1", args.port), Handler)
    url = f"http://127.0.0.1:{args.port}/"
    print(f"FXP Forge: {url}  (chiudi questa finestra per fermare)", flush=True)
    threading.Thread(target=load_in_background, daemon=True).start()
    if args.open:
        import webbrowser
        webbrowser.open(url)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
