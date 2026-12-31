"""Telegram helpers (stdlib only)."""
import html
import json
import urllib.error
import urllib.parse
import urllib.request


def _call(token, method, params=None, timeout=20):
    url = f"https://api.telegram.org/bot{token}/{method}"
    data = urllib.parse.urlencode(params).encode() if params else None
    try:
        with urllib.request.urlopen(urllib.request.Request(url, data=data), timeout=timeout) as r:
            return json.loads(r.read())
    except urllib.error.HTTPError as e:
        try:
            return json.loads(e.read())
        except Exception:
            return {"ok": False, "description": f"HTTP {e.code}"}
    except Exception as e:
        return {"ok": False, "description": f"Network error: {e}"}


def esc(s):
    return html.escape(str(s), quote=False)


def send(cfg, text, button=None):
    """text is Telegram-HTML. button = (label, url) adds a tap-to-open button."""
    t = cfg.get("telegram") or {}
    token, chat = str(t.get("bot_token") or "").strip(), str(t.get("chat_id") or "").strip()
    if not token or not chat:
        return False, "Telegram isn't set up yet (Settings tab)"
    params = {"chat_id": chat, "text": text, "parse_mode": "HTML", "disable_web_page_preview": "true"}
    if button:
        params["reply_markup"] = json.dumps({"inline_keyboard": [[{"text": button[0], "url": button[1]}]]})
    res = _call(token, "sendMessage", params)
    return bool(res.get("ok")), "sent" if res.get("ok") else res.get("description", "failed")


def find_chat(token):
    """Discover the chat id from the latest message someone sent to the bot."""
    res = _call(token, "getUpdates")
    if not res.get("ok"):
        return None, res.get("description", "That token doesn't look right")
    for u in reversed(res.get("result", [])):
        m = u.get("message") or u.get("channel_post")
        if m:
            return str(m["chat"]["id"]), m["chat"].get("first_name") or "your chat"
    return None, "No messages found yet. Send any message to your bot first, then try again."
