"""MeeCam server: serves the web/ folder with caching off.

    python3 meebit-selfie/serve.py [port]            this Mac only
    python3 meebit-selfie/serve.py [port] --wifi     also phones on the same Wi-Fi
"""
import functools, http.server, os, socket, sys

args = [a for a in sys.argv[1:] if not a.startswith("--")]
PORT = int(args[0]) if args else 8463
WIFI = "--wifi" in sys.argv
ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "web")


class Handler(http.server.SimpleHTTPRequestHandler):
    extensions_map = {**http.server.SimpleHTTPRequestHandler.extensions_map,
                      ".mjs": "text/javascript", ".wasm": "application/wasm"}

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def log_message(self, *a):
        pass


def wifi_address():
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        s.connect(("192.0.2.1", 9))          # sends nothing: only asks the Mac which address it would use
        return s.getsockname()[0]
    finally:
        s.close()


if __name__ == "__main__":
    print(f"MeeCam on http://localhost:{PORT}", flush=True)
    if WIFI:
        print(f"On your phone (same Wi-Fi): http://{wifi_address()}:{PORT}", flush=True)
    http.server.ThreadingHTTPServer(("0.0.0.0" if WIFI else "127.0.0.1", PORT),
                                    functools.partial(Handler, directory=ROOT)).serve_forever()
