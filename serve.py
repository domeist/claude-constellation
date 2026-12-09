#!/usr/bin/env python3
"""Local Claude Constellation page: http://localhost:4747
Serves the page, rebuilds the data when the Refresh button is pressed,
and rebuilds on its own once a day."""
import http.server, urllib.parse, re, json, os, subprocess, sys, threading, time
import restore

HERE = os.path.dirname(os.path.abspath(__file__))
PORT = 4747
DAY = 24 * 3600
lock = threading.Lock()
STAR = os.path.join(HERE, "constellation")
DATA = os.path.join(STAR, "data.js")
# Constellation page files that may be served; everything else under it (scripts, tests) stays private.
STAR_FILES = re.compile(r"/constellation/(index\.html|data\.js|js/[a-z]+\.js|css/[a-z]+\.css)?")

def build():
    with lock:
        try:
            c = subprocess.run(["node", os.path.join(STAR, "scripts", "build.mjs"), "--keep-name", "--show-hook-code"],
                               cwd=STAR, capture_output=True, text=True, timeout=300)
        except FileNotFoundError:
            return False, "Constellation needs Node.js, which wasn't found."
        return c.returncode == 0, (c.stderr or c.stdout)[-500:]

def daily():
    while True:
        try:
            if not os.path.exists(DATA) or time.time() - os.path.getmtime(DATA) > DAY:
                build()
        except Exception as e:
            print("daily refresh failed:", e, flush=True)
        time.sleep(3600)

class H(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *a, **k):
        super().__init__(*a, directory=HERE, **k)

    def do_GET(self):
        # Host check: stops another website reading your data by pointing its domain here.
        if self.headers.get("Host") not in (f"localhost:{PORT}", f"127.0.0.1:{PORT}"):
            return self.send_error(403)
        if self.path == "/sessions":
            return self.reply(200, restore.closed())
        route = self.path.split("?")[0]
        if route == "/constellation":
            self.send_response(301); self.send_header("Location", "/constellation/"); self.end_headers(); return
        if route.startswith("/constellation/"):
            if not STAR_FILES.fullmatch(route):
                return self.send_error(404)
            if route == "/constellation/":
                self.path = "/constellation/index.html"
            elif route == "/constellation/data.js":
                build()  # every page load rescans ~/.claude; on failure the last good data.js is served
            return super().do_GET()
        if route in ("/", "/index.html"):
            self.send_response(302); self.send_header("Location", "/constellation/"); self.end_headers(); return
        self.send_error(404)

    def reply(self, code, obj):
        body = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):
        # Only accept requests from this page, not from other websites.
        origin = self.headers.get("Origin", "")
        if origin not in (f"http://localhost:{PORT}", f"http://127.0.0.1:{PORT}"):
            return self.send_error(403)
        if self.path == "/reopen":
            try:
                ids = json.loads(self.rfile.read(min(int(self.headers["Content-Length"]), 20000)))
                return self.reply(200, {"opened": restore.reopen([i for i in ids if isinstance(i, str)])})
            except Exception as e:
                return self.reply(500, {"error": str(e)})
        if self.path != "/refresh":
            return self.send_error(404)
        ok, msg = build()
        body = json.dumps({"ok": ok, "error": None if ok else msg}).encode()
        self.send_response(200 if ok else 500)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def log_message(self, *a):
        pass

if __name__ == "__main__":
    threading.Thread(target=daily, daemon=True).start()
    threading.Thread(target=restore.watch, daemon=True).start()
    http.server.ThreadingHTTPServer(("127.0.0.1", PORT), H).serve_forever()
