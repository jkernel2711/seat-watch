"""Seat Watch brain: config, seat matching, diffing, alerts, watchdog, demo.

The Chrome extension reads the seat map in your own browser and POSTs it here.
Nothing in this file talks to BookMyShow.
"""
import json
import os
import random
import re
import threading
import time
import uuid
from collections import deque
from datetime import datetime, timedelta
from pathlib import Path

import notify

ROOT = Path(__file__).resolve().parent.parent
DATA = Path(os.environ.get("SEATWATCH_DATA") or ROOT / "data")
DATA.mkdir(exist_ok=True)
CFG_FILE, STATE_FILE, HISTORY_FILE = DATA / "config.json", DATA / "state.json", DATA / "history.json"
MAPS_FILE, TIMELINE_FILE = DATA / "maps.json", DATA / "timeline.json"
CAPTURE_DIR = DATA / "capture"

DEFAULTS = {
    "telegram": {"bot_token": "", "chat_id": ""},
    "schedule": {"slow_every_min": 15, "fast_window_hours": 6, "fast_every_min": 2},
    "shows": [],
}
KEY_RE = re.compile(r"/seat-layout/([A-Za-z0-9]+)/([A-Za-z0-9]+)/(\d+)/(\d{8})")
TL_MAX = 600


def _read(path, default):
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return default


def _write(path, obj):
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(obj, indent=1), encoding="utf-8")
    tmp.replace(path)


def now_iso():
    return datetime.now().isoformat(timespec="seconds")


def url_key(url):
    m = KEY_RE.search(url or "")
    return m.groups() if m else None


def split_list(v):
    if isinstance(v, str):
        v = re.split(r"[,\s]+", v)
    return [str(x).strip().upper() for x in (v or []) if str(x).strip()]


# ---------------------------------------------------------------- matching
def matching_seats(show, seats):
    """Free seats that satisfy the show's wishes, as a sorted list of ids.

    category: case-insensitive match on the seat category name
    seats:    if given, only these exact seats count
    rows:     if given (and no exact seats), only these rows count
    together: need at least this many consecutive free seats in one row
    """
    cat = (show.get("category") or "").strip().lower()
    rows, want = set(show.get("rows") or []), set(show.get("seats") or [])
    pool = []
    for s in seats:
        if not s.get("free"):
            continue
        if cat and cat not in str(s.get("cat", "")).lower():
            continue
        if want:
            if s["id"] not in want:
                continue
        elif rows and s.get("row") not in rows:
            continue
        pool.append(s)
    need = max(1, int(show.get("together") or 1))
    if need == 1:
        return sorted(s["id"] for s in pool)
    by_row = {}
    for s in pool:
        by_row.setdefault(s["row"], []).append(s)
    out = []
    for row_seats in by_row.values():
        row_seats.sort(key=lambda s: s["num"])
        run = [row_seats[0]]
        for s in row_seats[1:] + [None]:
            if s is not None and s["num"] == run[-1]["num"] + 1:
                run.append(s)
                continue
            if len(run) >= need:
                out += [x["id"] for x in run]
            run = [s] if s is not None else []
    return sorted(out)


def summarize(seats):
    cats = {}
    for s in seats:
        c = cats.setdefault(s.get("cat") or "Seats", {"total": 0, "free": 0, "rows": {}})
        c["total"] += 1
        if s.get("free"):
            c["free"] += 1
            c["rows"][s["row"]] = c["rows"].get(s["row"], 0) + 1
    return cats


def clean_seats(raw):
    out = []
    for s in (raw or [])[:8000]:
        try:
            row, num = str(s["row"]).upper(), int(s["num"])
            sid = f"{row}{num}"
            out.append({"id": sid, "row": row, "num": num,
                        "cat": str(s.get("cat") or "Seats"), "free": bool(s.get("free"))})
        except Exception:
            continue
    return out


def build_map(seats, match, new):
    """Compact seat map for the website: categories -> rows (in page order) -> [num, state].
    state: 0 taken, 1 free, 2 free + matches your wishes, 3 newly opened."""
    match, new = set(match), set(new)
    cats, order = {}, []
    for s in seats:
        c = s["cat"]
        if c not in cats:
            cats[c] = {"rows": {}, "order": []}
            order.append(c)
        rows = cats[c]["rows"]
        if s["row"] not in rows:
            rows[s["row"]] = []
            cats[c]["order"].append(s["row"])
        st = 3 if s["id"] in new else 2 if s["id"] in match else 1 if s["free"] else 0
        rows[s["row"]].append([s["num"], st])
    return [{"name": c, "rows": [{"row": r, "seats": sorted(cats[c]["rows"][r])} for r in cats[c]["order"]]}
            for c in order]


def fmt_seats(ids):
    """['G7','G8','H2'] -> 'G: 7, 8  ·  H: 2'"""
    rows = {}
    for i in ids:
        m = re.fullmatch(r"([A-Z]+)(\d+)", i)
        if m:
            rows.setdefault(m.group(1), []).append(int(m.group(2)))
    return "  ·  ".join(f"{r}: {', '.join(map(str, sorted(n)))}" for r, n in sorted(rows.items())) or ", ".join(ids)


def demo_layout():
    seats = []
    spec = [("Platinum", "ABC", 14), ("Gold", "DEFGH", 18), ("Silver", "IJKLM", 20)]
    for cat, rows, n in spec:
        for r in rows:
            for k in range(1, n + 1):
                seats.append({"row": r, "num": k, "cat": cat, "free": random.random() > 0.72})
    return seats


# ---------------------------------------------------------------- engine
class Engine:
    def __init__(self):
        self.lock = threading.RLock()
        cfg = _read(CFG_FILE, {})
        self.cfg = {k: cfg.get(k, v) for k, v in DEFAULTS.items()}
        for k in ("telegram", "schedule"):
            self.cfg[k] = {**DEFAULTS[k], **(self.cfg[k] or {})}
        self.known = _read(STATE_FILE, {})        # show_id -> matching seat ids last time
        self.history = _read(HISTORY_FILE, [])
        self.maps = _read(MAPS_FILE, {})           # show_id -> {"at", "cats"}
        self.timeline = _read(TIMELINE_FILE, {})   # show_id -> [[epoch, matching, free], ...]
        self.rt = {}                               # show_id -> runtime info
        self.demo_seats = {}                       # show_id -> list of raw seats (demo only)
        self.log = deque(maxlen=300)
        self.ext_seen = 0.0
        self.reader_ready = False
        self.reader_info = None                    # last diagnosis from the extension
        self.started = time.time()
        self.say("Seat Watch started")

    def say(self, msg, level="info", sid=None):
        self.log.appendleft({"t": now_iso(), "level": level, "msg": msg, "sid": sid})

    def save(self):
        _write(CFG_FILE, self.cfg)

    def find(self, sid):
        return next((s for s in self.cfg["shows"] if s["id"] == sid), None)

    # ---- shows
    def upsert_show(self, d):
        name, url = str(d.get("name", "")).strip(), str(d.get("url", "")).strip()
        if not name:
            raise ValueError("Give the show a name")
        if not url.startswith("http"):
            raise ValueError("Paste the full https:// seat-layout link")
        if not url_key(url):
            raise ValueError("That doesn't look like a seat-layout link (it should contain /seat-layout/…)")
        try:
            datetime.fromisoformat(str(d.get("showtime")))
        except Exception:
            raise ValueError("Pick the showtime")
        with self.lock:
            fields = {
                "name": name, "url": url, "showtime": str(d["showtime"])[:16],
                "category": str(d.get("category") or "").strip(),
                "rows": split_list(d.get("rows")), "seats": split_list(d.get("seats")),
                "together": max(1, min(10, int(d.get("together") or 1))),
                "alert_existing": bool(d.get("alert_existing", True)),
            }
            show = self.find(d.get("id")) if d.get("id") else None
            if show:
                show.update(fields)
                self.known.pop(show["id"], None)       # wishes changed, start a fresh baseline
                self.say(f"Updated: {name}", sid=show["id"])
            else:
                show = {"id": uuid.uuid4().hex[:8], "paused": False, "added": now_iso(), **fields}
                self.cfg["shows"].append(show)
                self.say(f"Added: {name}", sid=show["id"])
            self.save()
            _write(STATE_FILE, self.known)
            return show

    def delete_show(self, sid):
        with self.lock:
            self.cfg["shows"] = [s for s in self.cfg["shows"] if s["id"] != sid]
            for store in (self.known, self.rt, self.demo_seats, self.maps, self.timeline):
                store.pop(sid, None)
            self.save()
            _write(STATE_FILE, self.known)
            _write(MAPS_FILE, self.maps)
            _write(TIMELINE_FILE, self.timeline)

    def duplicate_show(self, sid):
        with self.lock:
            s = self.find(sid)
            if not s:
                raise ValueError("Show not found")
            c = {**s, "id": uuid.uuid4().hex[:8], "name": s["name"] + " (copy)", "paused": False, "added": now_iso()}
            self.cfg["shows"].append(c)
            self.save()
            return c

    def set_paused(self, sid, paused):
        with self.lock:
            s = self.find(sid)
            if not s:
                raise ValueError("Show not found")
            s["paused"] = bool(paused)
            self.say(("Paused: " if paused else "Resumed: ") + s["name"], sid=sid)
            self.save()

    def pause_all(self, paused):
        with self.lock:
            for s in self.cfg["shows"]:
                s["paused"] = bool(paused)
            self.save()

    def clear_ended(self):
        with self.lock:
            gone = [s["id"] for s in self.cfg["shows"] if self._left(s) is not None and self._left(s) <= 0]
        for sid in gone:
            self.delete_show(sid)
        return len(gone)

    def update_settings(self, d):
        with self.lock:
            t = d.get("telegram") or {}
            if str(t.get("bot_token") or "").strip():
                self.cfg["telegram"]["bot_token"] = t["bot_token"].strip()
            if str(t.get("chat_id") or "").strip():
                self.cfg["telegram"]["chat_id"] = str(t["chat_id"]).strip()
            for k, v in (d.get("schedule") or {}).items():
                if k in DEFAULTS["schedule"]:
                    self.cfg["schedule"][k] = max(1, int(v))
            self.save()

    # ---- schedule (the extension asks how long to wait before reloading)
    @staticmethod
    def _left(show):
        try:
            return (datetime.fromisoformat(show["showtime"]) - datetime.now()).total_seconds()
        except Exception:
            return None

    def interval(self, show):
        left = self._left(show)
        left_h = 99 if left is None else left / 3600
        if left is not None and left <= 0:
            return None
        s = self.cfg["schedule"]
        base = s["fast_every_min"] if left_h <= s["fast_window_hours"] else s["slow_every_min"]
        return int(base * 60 * random.uniform(0.85, 1.2))

    def extension_config(self, tab_url, reader_ready=None):
        self.ext_seen = time.time()
        if reader_ready is not None:
            self.reader_ready = self.reader_ready or bool(reader_ready)
        key = url_key(tab_url)
        show = next((s for s in self.cfg["shows"] if key and url_key(s["url"]) == key), None)
        if not show:
            return {"matched": False}
        wait = self.interval(show)
        return {"matched": True, "show_id": show["id"], "name": show["name"],
                "stop": bool(show.get("paused")) or wait is None,
                "reason": "paused" if show.get("paused") else ("show has started" if wait is None else ""),
                "interval_s": wait or 0}

    # ---- reports from the extension
    def report(self, d):
        show = self.find(d.get("show_id"))
        if not show:
            raise ValueError("Unknown show")
        sid = show["id"]
        with self.lock:
            rt = self.rt.setdefault(sid, {})
            rt["last_report"] = time.time()
            rt["last_report_iso"] = now_iso()
            if d.get("diag"):
                self.reader_info = {**d["diag"], "at": now_iso()}
            if not d.get("ok"):
                err = str(d.get("error") or "The extension couldn't read the seat map")[:240]
                if rt.get("error") != err:
                    self.say(f"{show['name']}: {err}", "warn", sid)
                rt.update(status="error", error=err)
                return {"ok": True}
            seats = clean_seats(d.get("seats"))
            if not seats:
                rt.update(status="error", error="Seat map was empty")
                return {"ok": True}
            self.reader_ready = True
            self._ingest(show, seats)
        return {"ok": True}

    def _ingest(self, show, seats):
        sid = show["id"]
        rt = self.rt.setdefault(sid, {})
        match = matching_seats(show, seats)
        prev = self.known.get(sid)
        prev_set = set(prev or [])
        first = prev is None
        new = [x for x in match if x not in prev_set] if not first else (match if show.get("alert_existing", True) else [])
        gone = [] if first else [x for x in prev if x not in set(match)]
        self.known[sid] = match
        _write(STATE_FILE, self.known)
        free = sum(1 for s in seats if s["free"])
        rt.update(status="ok", error=None, matching=match, new=new, gone=gone, layout=summarize(seats),
                  total=len(seats), free=free, stale_alerted=False)
        if new:
            rt["last_new_at"] = now_iso()
        self.maps[sid] = {"at": now_iso(), "cats": build_map(seats, match, new)}
        _write(MAPS_FILE, self.maps)
        tl = self.timeline.setdefault(sid, [])
        tl.append([int(time.time()), len(match), free])
        del tl[:-TL_MAX]
        _write(TIMELINE_FILE, self.timeline)
        bits = f"{len(match)} matching"
        if new:
            bits += f", {len(new)} NEW"
        if gone:
            bits += f", {len(gone)} taken"
        self.say(f"{show['name']}: {bits} · {free}/{len(seats)} free", "info", sid)
        if new:
            self.alert(show, new, first=first)

    def alert(self, show, new, first=False):
        try:
            t = datetime.fromisoformat(show["showtime"]).strftime("%a %d %b, %I:%M %p")
        except Exception:
            t = show["showtime"]
        e = notify.esc
        cat = show.get("category") or "seats"
        head = "Seats already open" if first else "Seats just opened"
        text = (f"🎟 <b>{head}!</b>\n<b>{e(show['name'])}</b>\n🕒 {e(t)}\n"
                f"💺 <b>{len(new)}</b> {e(cat)} seat{'s' if len(new) != 1 else ''}\n"
                f"<code>{e(fmt_seats(new))}</code>")
        demo = bool(show.get("demo"))
        if demo:
            ok, info = False, "demo show: not sent to Telegram"
        else:
            ok, info = notify.send(self.cfg, text, ("Open seat page", show["url"]))
        self.history.insert(0, {"t": now_iso(), "sid": show["id"], "show": show["name"], "seats": new,
                                "cat": show.get("category") or "", "sent": ok, "info": info, "demo": demo})
        del self.history[200:]
        _write(HISTORY_FILE, self.history)
        self.say(f"ALERT {show['name']}: {fmt_seats(new)} " + ("(Telegram sent)" if ok else f"({info})"), "alert", show["id"])

    # ---- watchdog: tell the user if the Chrome tab silently stops reporting
    def watchdog(self):
        now = time.time()
        for s in list(self.cfg["shows"]):
            if s.get("paused") or s.get("demo"):
                continue
            left = self._left(s)
            rt = self.rt.get(s["id"])
            if left is None or left <= 0 or not rt or not rt.get("last_report") or rt.get("stale_alerted"):
                continue
            expect = (self.cfg["schedule"]["fast_every_min"] if left / 3600 <= self.cfg["schedule"]["fast_window_hours"]
                      else self.cfg["schedule"]["slow_every_min"]) * 60
            if now - rt["last_report"] > max(expect * 3, 600):
                rt["stale_alerted"] = True
                mins = int((now - rt["last_report"]) / 60)
                self.say(f"{s['name']}: no report for {mins} min. Is the Chrome tab still open?", "warn", s["id"])
                notify.send(self.cfg, f"⚠️ <b>Seat Watch has gone quiet</b>\n{notify.esc(s['name'])}\n"
                            f"No update for {mins} min. Is the Chrome tab still open and the PC awake?")

    # ---- demo mode (fake show so you can see the whole thing work)
    def demo_create(self):
        with self.lock:
            for s in self.cfg["shows"]:
                if s.get("demo"):
                    return s
            show = {"id": "demo" + uuid.uuid4().hex[:4], "name": "Demo · Blockbuster, Screen 1", "url": "",
                    "showtime": (datetime.now() + timedelta(hours=5)).isoformat(timespec="minutes"),
                    "category": "Platinum", "rows": [], "seats": [], "together": 2, "paused": False,
                    "alert_existing": False, "demo": True, "added": now_iso()}
            self.cfg["shows"].append(show)
            self.demo_seats[show["id"]] = demo_layout()
            self.known.pop(show["id"], None)
            self.save()
            self.say("Demo show added. Hit “Simulate release” to see an alert.", sid=show["id"])
            self._ingest(show, clean_seats(self.demo_seats[show["id"]]))
            return show

    def demo_release(self, sid):
        with self.lock:
            show = self.find(sid)
            if not show or not show.get("demo"):
                raise ValueError("Not a demo show")
            raw = self.demo_seats.setdefault(sid, demo_layout())
            want = (show.get("category") or "").lower()
            taken = [s for s in raw if not s["free"] and want in s["cat"].lower()]
            anchor = random.choice(taken) if taken else None
            n = 0
            if anchor:   # open a small contiguous block so "together" matches
                for s in raw:
                    if s["row"] == anchor["row"] and abs(s["num"] - anchor["num"]) <= 2 and not s["free"]:
                        s["free"] = True
                        n += 1
            frees = [s for s in raw if s["free"] and s is not anchor]
            for s in random.sample(frees, min(4, len(frees))):
                s["free"] = False                       # and some get booked, like real life
            self.demo_seats[sid] = raw
            self._ingest(show, clean_seats(raw))
            self.rt[sid]["last_report"] = time.time()
            return n

    def capture(self, d):
        CAPTURE_DIR.mkdir(exist_ok=True)
        (CAPTURE_DIR / "seatmap.html").write_text(str(d.get("seatmapHtml", "")), encoding="utf-8")
        (CAPTURE_DIR / "page.html").write_text(str(d.get("pageHtml", "")), encoding="utf-8")
        meta = {k: d.get(k) for k in ("url", "title", "numericLeaves", "text")}
        meta["at"] = now_iso()
        _write(CAPTURE_DIR / "meta.json", meta)
        self.say(f"Seat map captured from Chrome ({d.get('numericLeaves')} numbered items)")

    # ---- views for the website
    def _spark(self, sid, n=48):
        return [p[1] for p in self.timeline.get(sid, [])[-n:]]

    def snapshot(self):
        now = time.time()
        shows = []
        alerts_by = {}
        for h in self.history:
            alerts_by[h.get("sid")] = alerts_by.get(h.get("sid"), 0) + 1
        for s in self.cfg["shows"]:
            rt = self.rt.get(s["id"], {})
            left = self._left(s)
            if s.get("paused"):
                status = "paused"
            elif left is not None and left <= 0:
                status = "ended"
            else:
                status = rt.get("status") or "waiting"
            age = int(now - rt["last_report"]) if rt.get("last_report") else None
            exp = self.interval(s) if status in ("ok", "error", "waiting") else None
            stale = bool(age is not None and exp and age > max(exp * 2.5, 420) and not s.get("demo"))
            shows.append({**s, "status": status, "seconds_left": left, "report_age": age, "stale": stale,
                          "error": rt.get("error"), "matching": rt.get("matching", []),
                          "new": rt.get("new", []), "layout": rt.get("layout"),
                          "total": rt.get("total"), "free": rt.get("free"),
                          "spark": self._spark(s["id"]), "alerts": alerts_by.get(s["id"], 0),
                          "last_new_at": rt.get("last_new_at"), "expect_every": exp,
                          "has_map": s["id"] in self.maps})
        shows.sort(key=lambda s: (s["status"] == "ended", s["showtime"]))
        tg = self.cfg["telegram"]
        cap = _read(CAPTURE_DIR / "meta.json", None)
        live = [s for s in shows if s["status"] not in ("paused", "ended")]
        return {
            "shows": shows, "log": list(self.log)[:120], "history": self.history[:60],
            "schedule": self.cfg["schedule"],
            "stats": {"watching": len(live), "matching": sum(len(s["matching"]) for s in live),
                      "alerts": len(self.history), "uptime": int(now - self.started)},
            "telegram": {"has_token": bool(tg["bot_token"]), "token_tail": tg["bot_token"][-4:],
                         "chat_id": tg["chat_id"]},
            "extension": {"connected": now - self.ext_seen < 180, "reader_ready": self.reader_ready,
                          "captured_at": cap["at"] if cap else None, "reader": self.reader_info},
            "extension_path": str(ROOT / "extension"),
            "now": now_iso(),
        }

    def detail(self, sid):
        s = self.find(sid)
        if not s:
            raise ValueError("Show not found")
        return {"map": self.maps.get(sid), "timeline": self.timeline.get(sid, [])[-300:],
                "history": [h for h in self.history if h.get("sid") == sid][:30],
                "log": [l for l in self.log if l.get("sid") == sid][:40],
                "layout": self.rt.get(sid, {}).get("layout")}
