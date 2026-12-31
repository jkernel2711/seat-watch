(async () => {
  if (!/seat-layout/.test(location.pathname) || window.__seatWatch) return;
  window.__seatWatch = true;

  // --- status pill (shadow DOM so the site's CSS can't touch it)
  const host = document.createElement("div");
  host.style.cssText = "position:fixed;right:16px;bottom:16px;z-index:2147483647";
  const root = host.attachShadow({ mode: "closed" });
  root.innerHTML = `<style>
    .p{font:600 12.5px system-ui,sans-serif;background:#12121a;color:#eceaf4;border:1px solid #333;border-radius:14px;padding:9px 14px;display:flex;gap:10px;align-items:center;box-shadow:0 8px 30px #0008;max-width:360px}
    i{flex:none;width:9px;height:9px;border-radius:50%;background:#888}
    .ok i{background:#3ddc97;animation:b 2s infinite}.warn i{background:#f5a524}.bad i{background:#ff5d6c}.new i{background:#f5a524;animation:b .6s infinite}
    .new{border-color:#f5a524;background:#2a1d08}
    @keyframes b{50%{opacity:.35}}
    span{line-height:1.35}
  </style><div class="p" id="p"><i></i><span id="t">Seat Watch…</span></div>`;
  document.documentElement.appendChild(host);
  const pill = (text, kind) => { root.getElementById("p").className = "p " + kind; root.getElementById("t").textContent = text; };
  const ask = (msg) => new Promise((res) => chrome.runtime.sendMessage(msg, (r) => res(r || { ok: false, error: "Extension was reloaded. Refresh this tab." })));
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  let last = null;   // last reader result, for the popup

  // --- messages from the popup
  chrome.runtime.onMessage.addListener((m, _s, reply) => {
    if (m.type === "diagnose") {
      window.SeatReader.read().then((r) => { last = r; reply({ ok: r.ok, error: r.error, needsTeach: r.needsTeach, diag: r.diag }); });
      return true;
    }
    if (m.type === "teach") {
      pill(m.kind === "free" ? "Click a FREE seat (one you could book)…" : "Click a SOLD seat (greyed out / taken)…", "new");
      window.SeatReader.teach(m.kind, (r) => { pill(r.ok ? "Learned. Seat Watch will use this from now on." : r.error, r.ok ? "ok" : "bad"); });
      reply({ ok: true });
    }
    if (m.type === "reset") { window.SeatReader.resetTeach().then(() => reply({ ok: true })); return true; }
  });

  // --- ask the server what this tab is
  let cfg;
  for (;;) {
    const r = await ask({ type: "config", url: location.href, reader: false });
    if (r.ok) { cfg = r.data; break; }
    pill(r.error, "bad");
    await sleep(20000);
  }
  if (!cfg.matched) return pill("Seat Watch: this show isn't on your watchlist", "warn");
  if (cfg.stop) return pill(`Seat Watch: ${cfg.name} (${cfg.reason})`, "warn");

  // --- read the seats (give the page time to draw the map)
  let res = { ok: false, error: "Seat map didn't appear" };
  for (let i = 0; i < 25; i++) {
    res = await window.SeatReader.read();
    if (res.ok || res.needsTeach) break;
    await sleep(1000);
  }
  last = res;
  const rep = await ask({ type: "report", payload: { show_id: cfg.show_id, ok: res.ok, error: res.error, seats: res.seats, diag: res.diag } });
  if (!rep.ok) pill(rep.error, "bad");
  else if (!res.ok) pill("Seat Watch: " + res.error, res.needsTeach ? "warn" : "bad");

  // --- reload on the server's schedule
  const next = Date.now() + cfg.interval_s * 1000;
  const free = res.ok ? res.seats.filter((s) => s.free).length : 0;
  const tick = () => {
    const left = Math.max(0, Math.round((next - Date.now()) / 1000));
    if (res.ok && rep.ok)
      pill(`Watching ${cfg.name} · ${free} free · next check ${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}`, "ok");
    if (left <= 0) location.reload();
  };
  tick(); setInterval(tick, 1000);
})();
