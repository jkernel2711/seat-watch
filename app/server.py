"""Seat Watch server (stdlib only). Run via OPEN.command -> http://127.0.0.1:7990"""
import json
import mimetypes
import os
import re
import sys
import traceback
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

import engine as eng
import notify

PORT = int(os.environ.get("SEATWATCH_PORT") or 7990)
WEB = (Path(__file__).resolve().parent.parent / "web").resolve()
E = eng.Engine()


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    # ---- helpers
    def send_json(self, obj, code=200):
        body = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def body(self):
        n = int(self.headers.get("Content-Length") or 0)
        try:
            return json.loads(self.rfile.read(n) or b"{}")
        except Exception:
            return {}

    def static(self, rel):
        target = (WEB / rel).resolve()
        if WEB not in target.parents or not target.is_file():
            return self.send_json({"error": "Not found"}, 404)
        data = target.read_bytes()
        ctype = mimetypes.guess_type(target.name)[0] or "application/octet-stream"
        self.send_response(200)
        self.send_header("Content-Type", ctype + ("; charset=utf-8" if ctype.startswith("text") or "javascript" in ctype else ""))
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(data)

    def guarded(self, fn):
        try:
            fn()
        except ValueError as e:
            self.send_json({"error": str(e)}, 400)
        except Exception as e:
            E.say(f"Server error: {e}", "error")
            traceback.print_exc()
            self.send_json({"error": f"Server error: {e}"}, 500)

    # ---- routes
    def do_GET(self):
        self.guarded(self._get)

    def do_POST(self):
        self.guarded(self._post)

    def do_DELETE(self):
        self.guarded(self._delete)

    def _get(self):
        u = urlparse(self.path)
        p = u.path
        if p == "/api/state":
            return self.send_json(E.snapshot())
        if p == "/api/extension/config":
            q = parse_qs(u.query)
            ready = q.get("reader", [None])[0]
            return self.send_json(E.extension_config(q.get("url", [""])[0],
                                                     None if ready is None else ready == "1"))
        m = re.fullmatch(r"/api/shows/(\w+)/detail", p)
        if m:
            return self.send_json(E.detail(m.group(1)))
        if p.startswith("/api/"):
            return self.send_json({"error": "Unknown endpoint"}, 404)
        self.static("index.html" if p in ("/", "") else p.lstrip("/"))

    def _post(self):
        p, d = self.path, self.body()
        if p == "/api/shows":
            return self.send_json(E.upsert_show(d))
        m = re.fullmatch(r"/api/shows/(\w+)/(pause|resume)", p)
        if p == "/api/shows/pause-all" or p == "/api/shows/resume-all":
            E.pause_all(p.endswith("/pause-all"))
            return self.send_json({"ok": True})
        if p == "/api/shows/clear-ended":
            return self.send_json({"ok": True, "removed": E.clear_ended()})
        m2 = re.fullmatch(r"/api/shows/(\w+)/duplicate", p)
        if m2:
            return self.send_json(E.duplicate_show(m2.group(1)))
        if p == "/api/demo":
            return self.send_json(E.demo_create())
        m3 = re.fullmatch(r"/api/demo/(\w+)/release", p)
        if m3:
            return self.send_json({"ok": True, "opened": E.demo_release(m3.group(1))})
        if m:
            E.set_paused(m.group(1), m.group(2) == "pause")
            return self.send_json({"ok": True})
        if p == "/api/settings":
            E.update_settings(d)
            return self.send_json({"ok": True})
        if p == "/api/telegram/test":
            ok, info = notify.send(E.cfg, "Seat Watch test: notifications work.")
            E.say("Telegram test: " + info, "info" if ok else "error")
            return self.send_json({"ok": ok, "info": info})
        if p == "/api/telegram/find-chat":
            tok = (d.get("bot_token") or E.cfg["telegram"]["bot_token"] or "").strip()
            if not tok:
                return self.send_json({"ok": False, "info": "Paste your bot token first"})
            chat, info = notify.find_chat(tok)
            if chat:
                E.update_settings({"telegram": {"bot_token": tok, "chat_id": chat}})
            return self.send_json({"ok": bool(chat), "chat_id": chat, "info": info})
        if p == "/api/report":
            return self.send_json(E.report(d))
        if p == "/api/diag":
            E.reader_info = {**(d or {}), "at": eng.now_iso()}
            E.ext_seen = __import__("time").time()
            return self.send_json({"ok": True})
        if p == "/api/capture":
            E.capture(d)
            return self.send_json({"ok": True})
        self.send_json({"error": "Unknown endpoint"}, 404)

    def _delete(self):
        m = re.fullmatch(r"/api/shows/(\w+)", self.path)
        if not m:
            return self.send_json({"error": "Unknown endpoint"}, 404)
        E.delete_show(m.group(1))
        self.send_json({"ok": True})


if __name__ == "__main__":
    try:
        srv = ThreadingHTTPServer(("127.0.0.1", PORT), Handler)
    except OSError:
        print(f"Port {PORT} is already in use. Seat Watch may already be running.")
        sys.exit(1)
    def _dog():
        import time
        while True:
            time.sleep(30)
            try:
                E.watchdog()
            except Exception:
                traceback.print_exc()
    import threading
    threading.Thread(target=_dog, daemon=True).start()
    print(f"Seat Watch is running at http://127.0.0.1:{PORT}\nKeep this window open. Close it to stop.")
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass
