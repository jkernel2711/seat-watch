const BASE = "http://127.0.0.1:7990";

// Every call returns {ok, data} or {ok:false, error}. Never throws, never feeds HTML into JSON.parse.
async function call(path, opts) {
  try {
    const r = await fetch(BASE + path, opts);
    const text = await r.text();
    let data;
    try { data = JSON.parse(text); }
    catch { return { ok: false, error: `Seat Watch sent an unexpected reply (${r.status}). Close it and open OPEN.command again.` }; }
    if (!r.ok) return { ok: false, error: data.error || `Error ${r.status}` };
    return { ok: true, data };
  } catch {
    return { ok: false, error: "Seat Watch isn't running. Double-click OPEN.command." };
  }
}
const post = (path, body) => call(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

chrome.runtime.onMessage.addListener((m, _s, reply) => {
  if (m.type === "config") call(`/api/extension/config?url=${encodeURIComponent(m.url)}&reader=${m.reader ? 1 : 0}`).then(reply);
  else if (m.type === "report") post("/api/report", m.payload).then(reply);
  else if (m.type === "capture") post("/api/capture", m.payload).then(reply);
  else return false;
  return true;
});

// heartbeat so the website can show "extension connected"
chrome.alarms.create("ping", { periodInMinutes: 1 });
chrome.alarms.onAlarm.addListener((a) => { if (a.name === "ping") call("/api/extension/config?url="); });
chrome.runtime.onInstalled.addListener(() => call("/api/extension/config?url="));
