const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
let S = null, fetchedAt = 0, fails = 0, settingsFilled = false, logFilter = "all";
let view = "lobby", viewId = null, detail = null, seenAlerts = null;
let mapMode = "all", lastTotal = null, flipUntil = 0;
const dealt = new Set();
const store = {
  get: (k, d) => { try { const v = localStorage.getItem("sw_" + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set: (k, v) => { try { localStorage.setItem("sw_" + k, JSON.stringify(v)); } catch {} },
};
let soundOn = store.get("sound", true), deskOn = store.get("desk", false);

const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const setHTML = (el, html) => { if (el._h !== html) { el._h = html; el.innerHTML = html; return true; } return false; };

async function api(path, method = "GET", body) {
  let r;
  try { r = await fetch(path, { method, headers: { "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined }); }
  catch { throw new Error("Can't reach Seat Watch. Is OPEN.command still running?"); }
  const data = await r.json().catch(() => null);
  if (!data) throw new Error(`Unexpected reply from the server (${r.status})`);
  if (!r.ok) throw new Error(data.error || r.statusText);
  return data;
}
function toast(msg, kind = "") {
  const t = document.createElement("div"); t.className = "toast " + kind; t.textContent = msg;
  $("#toasts").appendChild(t); setTimeout(() => t.remove(), 4800);
}
async function busy(btn, fn) {
  btn?.classList.add("busy");
  try { return await fn(); } catch (e) { toast(e.message, "err"); } finally { btn?.classList.remove("busy"); }
}

/* ---------- formatting ---------- */
function dur(sec) {
  if (sec == null) return "–";
  sec = Math.max(0, Math.round(sec));
  const d = Math.floor(sec / 86400), h = Math.floor(sec % 86400 / 3600), m = Math.floor(sec % 3600 / 60), s = sec % 60;
  if (d) return `${d}d ${h}h`; if (h) return `${h}h ${String(m).padStart(2, "0")}m`;
  if (m) return `${m}m ${String(s).padStart(2, "0")}s`; return `${s}s`;
}
function stubTime(sec) {
  if (sec == null) return ["–", ""]; if (sec <= 0) return ["NOW", "started"];
  const d = Math.floor(sec / 86400), h = Math.floor(sec % 86400 / 3600), m = Math.floor(sec % 3600 / 60), s = Math.floor(sec % 60);
  return d ? [`${d}d`, `${h}h left`] : h ? [`${h}h`, `${m}m left`] : [`${m}m`, `${s}s left`];
}
const ago = (sec) => (sec < 5 ? "just now" : sec < 60 ? `${sec}s ago` : sec < 3600 ? `${Math.round(sec / 60)} min ago` : `${Math.round(sec / 3600)}h ago`);
const clock = (iso) => iso ? new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" }) : "–";
const stamp = (iso) => new Date(iso).toLocaleString([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
function showWhen(iso) {
  const d = new Date(iso), t0 = new Date(); t0.setHours(0, 0, 0, 0);
  const days = Math.round((new Date(d).setHours(0, 0, 0, 0) - t0) / 86400000);
  return { day: days === 0 ? "Today" : days === 1 ? "Tomorrow" : d.toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" }),
           time: d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) };
}
function wishChips(s) {
  const c = [`<span class="chip">${esc(s.category || "Any category")}</span>`];
  if (s.seats?.length) c.push(`<span class="chip">seats ${esc(s.seats.join(", "))}</span>`);
  else if (s.rows?.length) c.push(`<span class="chip">rows ${esc(s.rows.join(", "))}</span>`);
  if (s.together > 1) c.push(`<span class="chip">${s.together} together</span>`);
  return c.join("");
}
const STATUS = { ok: "Live", waiting: "Waiting for Chrome", error: "Needs attention", paused: "Paused", ended: "Ended" };
function bars(id) {
  let h = 7; for (const c of id) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return `<div class="bars">${Array.from({ length: 22 }, () => { h = (h * 1103515245 + 12345) >>> 0; return `<span style="width:${1 + (h >>> 16) % 3}px"></span>`; }).join("")}</div>`;
}
function spark(vals) {
  if (!vals || vals.length < 2) return `<svg class="spark" viewBox="0 0 96 36"><line x1="0" y1="28" x2="96" y2="28" stroke="var(--line)" stroke-dasharray="3 4"/></svg>`;
  const max = Math.max(1, ...vals), W = 96, H = 36, st = W / (vals.length - 1);
  const pts = vals.map((v, i) => [(i * st).toFixed(1), (H - 4 - (v / max) * (H - 10)).toFixed(1)]), line = pts.map((p) => p.join(",")).join(" ");
  return `<svg class="spark" viewBox="0 0 ${W} ${H}"><polyline points="${line}" fill="none" stroke="var(--a)" stroke-width="2" stroke-linejoin="round"/><circle cx="${pts.at(-1)[0]}" cy="${pts.at(-1)[1]}" r="3" fill="var(--a)"/></svg>`;
}
function ring(id) {
  const c = 2 * Math.PI * 22;
  return `<div class="ring"><svg viewBox="0 0 54 54"><circle cx="27" cy="27" r="22" fill="none" stroke="var(--line)" stroke-width="4"/><circle data-ring-of="${id}" cx="27" cy="27" r="22" fill="none" stroke="var(--ok)" stroke-width="4" stroke-linecap="round" stroke-dasharray="${c}" stroke-dashoffset="${c}" transform="rotate(-90 27 27)"/></svg><b data-age-of="${id}"></b></div>`;
}

/* ---------- effects ---------- */
function chime() {
  if (!soundOn) return;
  try {
    const ac = new (window.AudioContext || window.webkitAudioContext)();
    [659.25, 783.99, 1046.5, 1318.5].forEach((f, i) => {
      const o = ac.createOscillator(), g = ac.createGain(), t = ac.currentTime + i * 0.13;
      o.type = "triangle"; o.frequency.value = f; o.connect(g); g.connect(ac.destination);
      g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.2, t + 0.02); g.gain.exponentialRampToValueAtTime(0.001, t + 0.55);
      o.start(t); o.stop(t + 0.6);
    });
  } catch {}
}
function confetti() {
  const cv = $("#confetti"), cx = cv.getContext("2d"); cv.width = innerWidth; cv.height = innerHeight;
  const css = getComputedStyle(document.documentElement), cols = [css.getPropertyValue("--a"), css.getPropertyValue("--a2"), "#fff", css.getPropertyValue("--ok")];
  const ps = Array.from({ length: 140 }, () => ({ x: innerWidth / 2 + (Math.random() - .5) * 300, y: innerHeight * .35, vx: (Math.random() - .5) * 16, vy: -Math.random() * 16 - 4,
    r: Math.random() * 6 + 3, c: cols[(Math.random() * cols.length) | 0], a: Math.random() * 6, va: (Math.random() - .5) * .4 }));
  let f = 0;
  (function frame() {
    cx.clearRect(0, 0, cv.width, cv.height);
    for (const p of ps) { p.vy += .35; p.x += p.vx; p.y += p.vy; p.a += p.va; cx.save(); cx.translate(p.x, p.y); cx.rotate(p.a); cx.fillStyle = p.c; cx.globalAlpha = Math.max(0, 1 - f / 110); cx.fillRect(-p.r, -p.r / 2, p.r * 2, p.r); cx.restore(); }
    if (++f < 110) requestAnimationFrame(frame); else cx.clearRect(0, 0, cv.width, cv.height);
  })();
}
function alertFx(title, body) {
  chime(); confetti();
  const f = $("#flash"); f.hidden = false; f.style.animation = "none"; void f.offsetWidth; f.style.animation = "";
  document.body.classList.add("alarm"); setTimeout(() => { f.hidden = true; document.body.classList.remove("alarm"); }, 4000);
  toast(`${title}: ${body}`, "hot");
  if (deskOn && "Notification" in window && Notification.permission === "granted") new Notification(title, { body });
}

/* ---------- router ---------- */
const TITLES = { lobby: ["Seat Watch", "The Lobby"], feed: ["Everything that happened", "The Feed"], setup: ["Wire it up", "Backstage"] };
function route() {
  const h = location.hash.replace(/^#\/?/, "") || "lobby", [v, id] = h.split("/");
  view = ["lobby", "feed", "setup", "show"].includes(v) ? v : "lobby"; viewId = id || null; detail = null;
  $$(".view").forEach((x) => x.classList.toggle("on", x.id === "v-" + view));
  $$("#nav a").forEach((a) => a.classList.toggle("on", a.dataset.v === (view === "show" ? "lobby" : view)));
  if (view !== "show") { $("#kicker").textContent = TITLES[view][0]; $("#pageTitle").textContent = TITLES[view][1]; }
  scrollTo(0, 0); if (view === "show") loadDetail(); render();
}
addEventListener("hashchange", route);
$$("[data-go]").forEach((b) => b.addEventListener("click", () => (location.hash = b.dataset.go)));

/* ---------- LOBBY ---------- */
function flaps(n, flip) {
  const s = String(n).padStart(2, "0");
  return [...s].map((d) => `<span class="fl ${flip ? "flip" : ""}">${d}</span>`).join("");
}
function setupState() {
  const e = S.extension, tgOk = S.telegram.has_token && S.telegram.chat_id;
  return [["Add a show", S.shows.some((s) => !s.demo)], ["Connect Chrome", e.connected], ["Reader works", e.reader_ready], ["Connect Telegram", tgOk]];
}
function catBars(s) {
  if (!s.layout) return "";
  const want = (s.category || "").toLowerCase();
  return `<div class="cats">${Object.entries(s.layout).map(([n, c]) =>
    `<div class="cat"><span class="nm ${want && n.toLowerCase().includes(want) ? "want" : ""}" title="${esc(n)}">${esc(n)}</span><div class="bar"><i style="width:${c.total ? (100 * c.free / c.total).toFixed(0) : 0}%"></i></div><span class="v">${c.free}/${c.total}</span></div>`).join("")}</div>`;
}
function ticketInner(s, mock) {
  const w = showWhen(s.showtime), hot = s.new?.length > 0 && s.status === "ok";
  const bad = s.status === "error" ? `<div class="err">${esc(s.error)}${/Teach/.test(s.error || "") ? " Click the extension icon on the seat page." : ""}</div>`
    : s.status === "waiting" && !s.demo ? `<div class="warnbox">Waiting for your Chrome tab. Open the seat page and keep it open.</div>`
    : s.stale ? `<div class="warnbox">No update for a while. Is the Chrome tab still open and the PC awake?</div>` : "";
  const chips = (s.matching || []).slice(0, 8).map((id) => `<span class="sc ${s.new?.includes(id) ? "new" : ""}">${esc(id)}</span>`).join("") + (s.matching?.length > 8 ? `<span class="sc">+${s.matching.length - 8}</span>` : "");
  const main = `<div class="tk-main">
      <div class="badges"><span class="badge b-${hot ? "hot" : s.status}"><i></i>${hot ? "Seats open!" : STATUS[s.status]}</span>${s.demo ? `<span class="badge b-demo">Demo</span>` : ""}</div>
      <h3>${esc(s.name)}</h3>
      <div class="when"><b>${w.day}</b> · ${w.time}</div>
      <div class="chips">${wishChips(s)}</div>
      ${mock ? "" : `<div class="metric"><div class="num">${s.matching?.length ?? 0}</div><div class="lbl">matching seats<br>open right now</div>${spark(s.spark)}</div>
      <div class="seatchips">${chips}</div>${bad}${catBars(s)}
      <div class="acts">
        <a class="btn sm" href="#/show/${s.id}">Seat map</a>
        ${s.demo ? `<button class="btn sm primary" data-act="sim" data-id="${s.id}">Simulate release</button>` : `<a class="btn sm" href="${esc(s.url)}" target="_blank" rel="noopener">Open page</a>`}
        ${s.status === "ended" ? "" : `<button class="btn sm" data-act="${s.paused ? "resume" : "pause"}" data-id="${s.id}">${s.paused ? "Resume" : "Pause"}</button>`}
      </div>`}</div>`;
  const stub = `<div class="tk-stub"><div class="stub-l">ADMIT ONE</div><div class="stub-t" data-stub-of="${s.id}">${mock ? "3h<small>00m left</small>" : ""}</div>${mock ? "" : ring(s.id)}${bars(s.id || "mock")}</div>`;
  return { main, stub, hot };
}
function ticketHTML(s, i) {
  const t = ticketInner(s), first = !dealt.has(s.id);
  return `<div class="tkw ${t.hot ? "hot" : ""}" ${first ? `style="animation-delay:${i * 70}ms"` : `style="animation:${t.hot ? "heat 1.8s ease-in-out infinite" : "none"}"`}><article class="ticket st-${t.hot ? "hot" : s.status}">${t.main}${t.stub}</article></div>`;
}
function renderLobby() {
  const live = S.shows.filter((x) => !["paused", "ended"].includes(x.status)), total = S.stats.matching, e = S.extension;
  const now = Date.now();
  if (lastTotal !== null && total !== lastTotal) { flipUntil = now + 800; setTimeout(render, 850); }
  lastTotal = total;
  const nHot = live.filter((x) => x.matching?.length).length;
  const steps = setupState(), done = steps.filter((x) => x[1]).length;
  const blips = e.connected ? live.slice(0, 4).map((_, i) => `<i style="left:${[62, 30, 70, 38][i]}%;top:${[28, 58, 66, 24][i]}%;animation-delay:${i * .7}s"></i>`).join("") : "";
  const hero = `<div class="hero">
    <div class="board ${total ? "has" : ""}"><small>Seats open for you</small>
      <div class="flaps">${flaps(total, now < flipUntil)}</div>
      <p>${total ? `<b>${total}</b> matching seat${total === 1 ? " is" : "s are"} open across ${nHot} show${nHot === 1 ? "" : "s"}. <b>Go book.</b>` : "Nothing matching yet. I'm watching, and you'll be pinged the second a seat opens."}</p>
      <div class="kpis"><div class="kpi"><b>${S.stats.watching}</b><span>watching</span></div><div class="kpi"><b>${S.stats.alerts}</b><span>alerts sent</span></div><div class="kpi"><b>${S.shows.length}</b><span>tickets</span></div></div></div>
    <div class="radar-box"><div class="radar ${e.connected ? "" : "off"}">${blips}</div>
      <div><small>Status</small><h3>${e.connected ? "Scanning" : "Chrome offline"}</h3>
        <div class="muted small">${e.connected ? "Your Chrome tab is feeding live seat data." : "Open the seat page in Chrome with the extension on."}</div>
        <div style="margin-top:10px"><small>Next show in</small><div class="cd" data-next>–</div></div></div></div></div>`;
  const nudge = done < steps.length ? `<div class="nudge"><b>Setup ${done}/${steps.length}</b><div class="st">${steps.map((x) => `<span class="${x[1] ? "d" : ""}">${x[0]}</span>`).join("")}</div><a class="btn sm" href="#/setup">Open backstage →</a></div>` : "";
  const list = S.shows.length ? S.shows.map(ticketHTML).join("") : `<div class="empty"><h3>No tickets yet</h3><p>Print a ticket for the show you want and Seat Watch pings you the moment the seats you want open.</p><div class="btns"><button class="btn primary" data-act="add">+ New ticket</button><button class="btn" data-act="demo">Try the demo</button></div></div>`;
  const anyLive = live.length > 0;
  const head = `<div class="sec-head"><h2>Your tickets</h2><div>${S.shows.length ? `<button class="btn sm ghost" data-act="pauseall">${anyLive ? "Pause all" : "Resume all"}</button>` : ""}${S.shows.some((x) => x.status === "ended") ? `<button class="btn sm ghost" data-act="clear">Clear ended</button>` : ""}</div></div>`;
  setHTML($("#v-lobby"), hero + nudge + head + `<div class="tickets">${list}</div>`);
  S.shows.forEach((s) => dealt.add(s.id));
}

/* ---------- FEED ---------- */
function renderFeed() {
  const h = S.history;
  $("#feedCount").hidden = !h.length; $("#feedCount").textContent = h.length;
  const tl = h.length ? h.map((x) => `<div class="tl"><h3>${esc(x.show)}</h3><div style="margin:6px 0">${x.seats.map((q) => `<span class="sc" style="margin-right:4px">${esc(q)}</span>`).join("")}</div><small>${stamp(x.t)} · ${x.sent ? "Telegram sent ✓" : esc(x.demo ? "demo" : x.info)}</small></div>`).join("")
    : `<p class="muted">No alerts yet. When matching seats open, they show up here and on Telegram.</p>`;
  const lines = S.log.filter((l) => logFilter === "all" || (logFilter === "alert" ? l.level === "alert" : ["warn", "error"].includes(l.level)));
  setHTML($("#v-feed"), `<div class="feed-grid"><div class="card"><h4>Alerts</h4><div class="timeline">${tl}</div></div>
    <div class="term"><div class="term-bar"><i></i><i></i><i></i><div class="seg">${[["all", "All"], ["alert", "Alerts"], ["warn", "Problems"]].map(([k, n]) => `<button data-act="logf" data-v="${k}" class="${logFilter === k ? "on" : ""}">${n}</button>`).join("")}</div></div>
      <div class="log">${lines.length ? lines.map((l) => `<div class="${l.level}"><time>${clock(l.t)}</time><span>${esc(l.msg)}</span></div>`).join("") : "<div>nothing here</div>"}</div></div></div>`);
}

/* ---------- SHOW PAGE ---------- */
function mapHTML(d, s) {
  if (!d?.map) return `<p class="muted">No seat map yet. It appears after the Chrome tab (or the demo) reports once.</p>`;
  const want = (s.category || "").toLowerCase();
  const body = d.map.cats.map((c) => {
    const free = c.rows.reduce((a, r) => a + r.seats.filter((x) => x[1] > 0).length, 0), tot = c.rows.reduce((a, r) => a + r.seats.length, 0);
    return `<div class="mcat"><h5 class="${want && c.name.toLowerCase().includes(want) ? "want" : ""}"><b>${esc(c.name)}</b> · ${free}/${tot} free</h5>${c.rows.map((r) =>
      `<div class="mrow"><em>${esc(r.row)}</em>${r.seats.map(([n, st]) => `<span class="s ${["", "f", "m", "n"][st]} ${mapMode === "match" && st < 2 ? "dim" : ""}" data-t="${esc(r.row)}${n} · ${["taken", "free", "free · yours", "just opened!"][st]}" ${st >= 2 ? `data-act="seat" data-id="${esc(r.row)}${n}"` : ""}></span>`).join("")}<em>${esc(r.row)}</em></div>`).join("")}</div>`;
  }).join("");
  return `<div class="toolbar"><div class="legend"><span><i class="sx"></i>taken</span><span><i class="sx f"></i>free</span><span><i class="sx m"></i>yours</span><span><i class="sx n"></i>just opened</span></div>
    <div class="seg"><button data-act="mapmode" data-v="all" class="${mapMode === "all" ? "on" : ""}">All seats</button><button data-act="mapmode" data-v="match" class="${mapMode === "match" ? "on" : ""}">Only mine</button></div></div>
    <div class="theatre-wrap"><div class="theatre"><div class="screen"></div><div class="screen-l">SCREEN</div>${body}</div></div>
    <p class="muted small" style="margin:10px 0 0">As of ${clock(d.map.at)} · click a highlighted seat to copy its number.</p>`;
}
function chartHTML(tl) {
  if (!tl || tl.length < 2) return `<p class="muted">Collecting data. The timeline fills in as checks come in.</p>`;
  const W = 520, H = 150, P = 8, t0 = tl[0][0], t1 = tl.at(-1)[0], span = Math.max(1, t1 - t0);
  const maxF = Math.max(1, ...tl.map((p) => p[2])), maxM = Math.max(1, ...tl.map((p) => p[1]));
  const x = (t) => P + ((t - t0) / span) * (W - 2 * P), y = (v, m) => H - 24 - (v / m) * (H - 44);
  const path = (i, m) => tl.map((p, k) => `${k ? "L" : "M"}${x(p[0]).toFixed(1)},${y(p[i], m).toFixed(1)}`).join(" ");
  const lab = (t) => new Date(t * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  return `<svg class="chart" viewBox="0 0 ${W} ${H}"><line x1="${P}" y1="${H - 24}" x2="${W - P}" y2="${H - 24}" stroke="var(--line)"/>
    <path d="${path(2, maxF)}" fill="none" stroke="var(--info)" stroke-width="2" opacity=".7"/><path d="${path(1, maxM)}" fill="none" stroke="var(--a)" stroke-width="2.6" stroke-linejoin="round"/>
    <text x="${P}" y="${H - 7}" fill="var(--muted)" font-size="11">${lab(t0)}</text><text x="${W - P}" y="${H - 7}" fill="var(--muted)" font-size="11" text-anchor="end">${lab(t1)}</text>
    <text x="${P}" y="14" fill="var(--a)" font-size="11">● matching (peak ${maxM})</text><text x="${P + 150}" y="14" fill="var(--info)" font-size="11">● all free (peak ${maxF})</text></svg>`;
}
function renderShow() {
  const s = S.shows.find((x) => x.id === viewId);
  if (!s) { setHTML($("#v-show"), `<a class="back" href="#/lobby">← Lobby</a><div class="empty"><h3>Ticket not found</h3></div>`); return; }
  $("#kicker").textContent = "Ticket"; $("#pageTitle").textContent = s.name.length > 28 ? s.name.slice(0, 27) + "…" : s.name;
  const w = showWhen(s.showtime);
  const hist = (detail?.history || []).map((x) => `<div class="hist"><div class="ic">🎟</div><div><b>${x.seats.length} seat${x.seats.length === 1 ? "" : "s"}</b>${x.seats.map((q) => `<span class="sc" style="margin:0 4px 0 0">${esc(q)}</span>`).join("")}<br><small>${stamp(x.t)}</small></div></div>`).join("");
  setHTML($("#v-show"), `<a class="back" href="#/lobby">← Back to lobby</a><div class="show-grid"><div class="side" style="gap:22px">
      <div class="card s-head"><div class="badges"><span class="badge b-${s.status}"><i></i>${STATUS[s.status]}</span>${s.demo ? `<span class="badge b-demo">Demo</span>` : ""}</div>
        <h2>${esc(s.name)}</h2><div class="when"><b>${w.day}</b> · ${w.time}</div><div class="chips">${wishChips(s)}</div>
        <div class="mini-stats"><div><small>Matching</small><b>${s.matching?.length ?? 0}</b></div><div><small>Free seats</small><b>${s.free ?? "–"}</b></div><div><small>Total</small><b>${s.total ?? "–"}</b></div><div><small>Alerts</small><b>${s.alerts}</b></div></div></div>
      <div class="card"><h4>Seat map</h4>${mapHTML(detail, s)}</div></div>
    <div class="side"><div class="card"><h4>Showtime in</h4><div class="d-cd" data-stub-big="${s.id}"></div></div>
      <div class="card"><h4>Availability over time</h4>${chartHTML(detail?.timeline)}</div>
      <div class="card"><h4>Alerts for this show</h4>${hist || `<p class="muted">None yet.</p>`}</div>
      <div class="card"><h4>Actions</h4><div class="btns" style="margin:0">
        ${s.demo ? `<button class="btn primary" data-act="sim" data-id="${s.id}">Simulate release</button>` : `<a class="btn" href="${esc(s.url)}" target="_blank" rel="noopener">Open seat page ↗</a><button class="btn" data-act="edit" data-id="${s.id}">Edit</button><button class="btn" data-act="dup" data-id="${s.id}">Duplicate</button>`}
        <button class="btn danger" data-act="del" data-id="${s.id}">Delete</button></div></div></div></div>`);
}
async function loadDetail() {
  if (view !== "show" || !viewId) return;
  const id = viewId;
  try { const d = await api(`/api/shows/${id}/detail`); if (viewId === id) { detail = d; renderShow(); tick(); } } catch {}
}

/* ---------- header, tape, settings ---------- */
function renderChrome() {
  const e = S.extension, tgOk = S.telegram.has_token && S.telegram.chat_id;
  const set = (el, ok, text) => { el.className = "pill " + (ok ? "ok" : "bad"); el.querySelector("span").textContent = text; };
  set($("#pillExt"), e.connected, e.connected ? "Chrome connected" : "Chrome offline");
  set($("#pillTg"), tgOk, tgOk ? "Telegram ready" : "Telegram off");
  $("#soundBtn").classList.toggle("on", soundOn);
  document.title = (S.stats.matching > 0 ? `(${S.stats.matching}) ` : "") + "Seat Watch";
  const lines = S.log.slice(0, 8).map((l) => `${clock(l.t)}  ${l.msg}`);
  $("#tape").hidden = !lines.length;
  const html = lines.map((t) => `<span>${esc(t)}</span>`).join(""), dbl = html + html;
  if ($("#tapeIn")._h !== dbl) { $("#tapeIn")._h = dbl; $("#tapeIn").innerHTML = dbl; }
}
function renderSettings() {
  $("#extPath").textContent = S.extension_path;
  $("#tokHint").textContent = S.telegram.has_token ? `(saved, ends …${S.telegram.token_tail})` : "";
  const e = S.extension, tgOk = S.telegram.has_token && S.telegram.chat_id;
  const tag = (el, ok) => { el.className = "tag " + (ok ? "ok" : "todo"); el.textContent = ok ? "connected" : "to do"; };
  tag($("#tExt"), e.connected && e.reader_ready); tag($("#tTg"), tgOk);
  const r = e.reader;
  $("#readerInfo").innerHTML = r && r.seats ? `<div class="box"><b>Last reader check</b> · ${stamp(r.at)}<br>Saw <b>${r.seats}</b> seats in <b>${r.rows}</b> rows` + (r.cats?.length ? ": " + r.cats.map((c) => `${esc(c.name)} ${c.free}/${c.count} free`).join(", ") : "") + `</div>` : "";
  if (!settingsFilled) {
    settingsFilled = true; $("#setChat").value = S.telegram.chat_id || "";
    $("#setSlow").value = S.schedule.slow_every_min; $("#setWin").value = S.schedule.fast_window_hours; $("#setFast").value = S.schedule.fast_every_min;
    $("#optSound").checked = soundOn; $("#optDesk").checked = deskOn;
  }
  const cats = new Set(); S.shows.forEach((s) => s.layout && Object.keys(s.layout).forEach((c) => cats.add(c)));
  $("#catList").innerHTML = [...cats].map((c) => `<option value="${esc(c)}">`).join("");
}

/* ---------- ticking (countdowns, rings) without re-rendering ---------- */
function tick() {
  if (!S) return;
  const el = (Date.now() - fetchedAt) / 1000, C = 2 * Math.PI * 22;
  for (const s of S.shows) {
    const left = s.seconds_left == null ? null : s.seconds_left - el, [a, b] = stubTime(left);
    $$(`[data-stub-of="${s.id}"]`).forEach((n) => { if (!n.closest(".mock")) n.innerHTML = `${a}<small>${b}</small>`; });
    $$(`[data-stub-big="${s.id}"]`).forEach((n) => (n.textContent = left == null ? "–" : left <= 0 ? "Started" : dur(left)));
    const age = s.report_age == null ? null : s.report_age + el;
    $$(`[data-age-of="${s.id}"]`).forEach((n) => (n.innerHTML = s.status === "paused" ? "paused" : s.status === "ended" ? "over" : age == null ? "no<br>data" : age < 5 ? "now" : ago(Math.round(age)).replace(" ago", "<br>ago")));
    $$(`[data-ring-of="${s.id}"]`).forEach((n) => { if (age != null && s.expect_every) n.setAttribute("stroke-dashoffset", C * Math.min(1, age / s.expect_every)); });
  }
  const nx = S.shows.filter((s) => !["paused", "ended"].includes(s.status) && s.seconds_left > 0).sort((a, b) => a.seconds_left - b.seconds_left)[0];
  $$("[data-next]").forEach((n) => (n.textContent = nx ? dur(nx.seconds_left - el) : "–"));
}
setInterval(tick, 1000);

function render() {
  if (!S) return;
  renderChrome(); renderSettings();
  if (view === "lobby") renderLobby(); else if (view === "feed") renderFeed(); else if (view === "show") renderShow();
  tick();
}

/* ---------- actions ---------- */
async function act(kind, btn) {
  const id = btn.dataset.id, s = S?.shows.find((x) => x.id === id), v = btn.dataset.v;
  if (kind === "add") return openModal();
  if (kind === "demo") return busy(btn, async () => { await api("/api/demo", "POST", {}); toast("Demo ticket added", "ok"); await poll(); });
  if (kind === "logf") { logFilter = v; return renderFeed(); }
  if (kind === "mapmode") { mapMode = v; return renderShow(); }
  if (kind === "seat") { try { await navigator.clipboard.writeText(id); toast(`${id} copied`, "ok"); } catch { toast(id); } return; }
  if (kind === "pauseall") { const live = S.shows.some((x) => !["paused", "ended"].includes(x.status)); return busy(btn, async () => { await api(live ? "/api/shows/pause-all" : "/api/shows/resume-all", "POST", {}); await poll(); }); }
  if (kind === "clear") return busy(btn, async () => { const r = await api("/api/shows/clear-ended", "POST", {}); toast(`Removed ${r.removed}`, "ok"); await poll(); });
  if (!s) return;
  if (kind === "edit") return openModal(s);
  if (kind === "pause" || kind === "resume") return busy(btn, async () => { await api(`/api/shows/${id}/${kind}`, "POST", {}); await poll(); });
  if (kind === "sim") return busy(btn, async () => { await api(`/api/demo/${id}/release`, "POST", {}); await poll(); loadDetail(); });
  if (kind === "dup") return busy(btn, async () => { await api(`/api/shows/${id}/duplicate`, "POST", {}); toast("Duplicated", "ok"); location.hash = "#/lobby"; await poll(); });
  if (kind === "del") { if (!confirm(`Delete “${s.name}”?`)) return; return busy(btn, async () => { await api(`/api/shows/${id}`, "DELETE"); location.hash = "#/lobby"; await poll(); }); }
}
document.addEventListener("click", (e) => { const b = e.target.closest("[data-act]"); if (b) act(b.dataset.act, b); });
$("#addBtn").onclick = () => openModal();

/* ---------- ticket builder ---------- */
const mod = $("#modal");
function setTog(n) {
  n = Number(n) || 1; $("#fTog").value = n;
  let b = $(`#fTogSeg [data-n="${n}"]`);
  if (!b) { b = document.createElement("button"); b.type = "button"; b.dataset.n = n; b.textContent = n; $("#fTogSeg").appendChild(b); }
  $$("#fTogSeg button").forEach((x) => x.classList.toggle("on", x === b)); updatePreview();
}
$("#fTogSeg").addEventListener("click", (e) => { const b = e.target.closest("button"); if (b) setTog(b.dataset.n); });
function openModal(show) {
  $("#showForm").reset(); $("#fId").value = show?.id || "";
  $("#modalTitle").textContent = show ? "Edit ticket" : "New ticket"; $("#saveShow").textContent = show ? "Save ticket" : "Print ticket";
  if (show) {
    $("#fUrl").value = show.url; $("#fName").value = show.name; const [d, t] = show.showtime.split("T"); $("#fDate").value = d; $("#fTime").value = t;
    $("#fCat").value = show.category || ""; $("#fRows").value = (show.rows || []).join(", "); $("#fSeats").value = (show.seats || []).join(", ");
    $("#fExisting").checked = show.alert_existing !== false; setTog(show.together || 1);
  } else { $("#fExisting").checked = true; setTog(1); }
  checkUrl(); updatePreview(); mod.hidden = false; setTimeout(() => $(show ? "#fName" : "#fUrl").focus(), 30);
}
const closeModal = () => (mod.hidden = true);
$("#cancelModal").onclick = closeModal;
mod.addEventListener("mousedown", (e) => { if (e.target === mod) closeModal(); });
function checkUrl() {
  const u = $("#fUrl").value.trim(), h = $("#urlHint");
  const mt = u.match(/seat-layout\/[A-Za-z0-9]+\/[A-Za-z0-9]+\/\d+\/(\d{4})(\d{2})(\d{2})/);
  if (!u) { h.className = "hint"; h.textContent = "Open the show on BookMyShow, go to the seat map, copy the address bar."; return; }
  if (!mt) { h.className = "hint bad"; h.textContent = "That doesn't look like a seat-layout link (it should contain /seat-layout/…)"; return; }
  h.className = "hint good"; h.textContent = `Looks right. Show date in the link: ${mt[3]}/${mt[2]}/${mt[1]}.`;
  if (!$("#fDate").value) $("#fDate").value = `${mt[1]}-${mt[2]}-${mt[3]}`;
  updatePreview();
}
function updatePreview() {
  const cat = $("#fCat").value.trim(), n = Number($("#fTog").value) || 1, rows = $("#fRows").value.trim(), seats = $("#fSeats").value.trim();
  const d = $("#fDate").value, t = $("#fTime").value, iso = d && t ? `${d}T${t}` : new Date(Date.now() + 36e5).toISOString().slice(0, 16);
  const fake = { id: "mock", name: $("#fName").value.trim() || "Your show here", showtime: iso, category: cat, rows: rows ? rows.toUpperCase().split(/[,\s]+/) : [], seats: seats ? seats.toUpperCase().split(/[,\s]+/) : [], together: n, status: "waiting" };
  const t2 = ticketInner(fake, true);
  setHTML($("#tkPrev"), `${t2.main}${t2.stub}`);
  let p = `You'll be alerted when ${n > 1 ? `<b>${n} seats side by side</b>` : "<b>any seat</b>"} open in <b>${esc(cat || "any category")}</b>`;
  if (seats) p += `, only <b>${esc(seats.toUpperCase())}</b>`; else if (rows) p += `, rows <b>${esc(rows.toUpperCase())}</b>`;
  $("#preview").innerHTML = p + ".";
}
$("#fUrl").addEventListener("input", checkUrl);
["#fCat", "#fRows", "#fSeats", "#fName", "#fDate", "#fTime"].forEach((s) => $(s).addEventListener("input", updatePreview));
$("#showForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  await busy($("#saveShow"), async () => {
    await api("/api/shows", "POST", { id: $("#fId").value || undefined, url: $("#fUrl").value.trim(), name: $("#fName").value.trim(),
      showtime: `${$("#fDate").value}T${$("#fTime").value}`, category: $("#fCat").value.trim(), rows: $("#fRows").value, seats: $("#fSeats").value,
      together: Number($("#fTog").value) || 1, alert_existing: $("#fExisting").checked });
    closeModal(); toast("Ticket saved", "ok"); await poll();
  });
});

/* ---------- backstage actions ---------- */
$("#copyPath").onclick = async () => { try { await navigator.clipboard.writeText(S.extension_path); toast("Path copied", "ok"); } catch { toast("Select the path and copy it manually", "err"); } };
async function saveTg(btn, quiet) {
  return busy(btn, async () => {
    await api("/api/settings", "POST", { telegram: { bot_token: $("#setToken").value, chat_id: $("#setChat").value } });
    $("#setToken").value = ""; if (!quiet) toast("Telegram saved", "ok"); await poll();
  });
}
$("#saveTg").onclick = (e) => saveTg(e.currentTarget);
$("#findChat").onclick = (e) => busy(e.currentTarget, async () => {
  const r = await api("/api/telegram/find-chat", "POST", { bot_token: $("#setToken").value });
  if (r.ok) { $("#setChat").value = r.chat_id; $("#setToken").value = ""; toast(`Found chat with ${r.info}`, "ok"); await poll(); } else toast(r.info, "err");
});
$("#testTg").onclick = (e) => busy(e.currentTarget, async () => {
  if ($("#setToken").value || $("#setChat").value !== (S.telegram.chat_id || "")) await saveTg(e.currentTarget, true);
  const r = await api("/api/telegram/test", "POST", {}); toast(r.ok ? "Test message sent. Check Telegram." : r.info, r.ok ? "ok" : "err");
});
$("#saveSch").onclick = (e) => busy(e.currentTarget, async () => {
  await api("/api/settings", "POST", { schedule: { slow_every_min: $("#setSlow").value, fast_window_hours: $("#setWin").value, fast_every_min: $("#setFast").value } });
  toast("Schedule saved", "ok"); await poll();
});
$("#optSound").onchange = (e) => { soundOn = e.target.checked; store.set("sound", soundOn); renderChrome(); };
$("#optDesk").onchange = async (e) => {
  if (e.target.checked && "Notification" in window) {
    if ((await Notification.requestPermission()) !== "granted") { e.target.checked = false; return toast("Notifications are blocked in this browser", "err"); }
  }
  deskOn = e.target.checked; store.set("desk", deskOn);
};
$("#soundBtn").onclick = () => { soundOn = !soundOn; store.set("sound", soundOn); $("#optSound").checked = soundOn; renderChrome(); if (soundOn) chime(); };
$("#testFx").onclick = () => alertFx("Seats opened (test)", "G7, G8 in Platinum");
$("#demoBtn").onclick = (e) => act("demo", e.currentTarget).then(() => (location.hash = "#/lobby"));
function setTheme(t) { document.documentElement.dataset.theme = t; store.set("theme", t); $$("#swatches button").forEach((b) => b.classList.toggle("on", b.dataset.t === t)); }
$("#swatches").addEventListener("click", (e) => { const b = e.target.closest("button"); if (b) setTheme(b.dataset.t); });
setTheme(store.get("theme", "marquee"));

/* ---------- command palette ---------- */
const pal = $("#pal"); let palItems = [], palSel = 0;
function palCommands() {
  const c = [
    { t: "New ticket", k: "N", f: () => openModal() }, { t: "Go to Lobby", k: "1", f: () => (location.hash = "#/lobby") },
    { t: "Go to Feed", k: "2", f: () => (location.hash = "#/feed") }, { t: "Go to Backstage", k: "3", f: () => (location.hash = "#/setup") },
    { t: soundOn ? "Mute chime" : "Unmute chime", k: "S", f: () => $("#soundBtn").click() }, { t: "Add demo show", k: "", f: () => $("#demoBtn").click() },
    { t: "Theme: Marquee", f: () => setTheme("marquee") }, { t: "Theme: Neon", f: () => setTheme("neon") }, { t: "Theme: Mint", f: () => setTheme("mint") },
    { t: "Test the alert effect", f: () => $("#testFx").click() },
  ];
  (S?.shows || []).forEach((s) => c.push({ t: "Open: " + s.name, k: "ticket", f: () => (location.hash = "#/show/" + s.id) }));
  return c;
}
function palRender() {
  const q = $("#palIn").value.toLowerCase(); palItems = palCommands().filter((c) => c.t.toLowerCase().includes(q)); palSel = Math.min(palSel, Math.max(0, palItems.length - 1));
  $("#palList").innerHTML = palItems.map((c, i) => `<div class="pi ${i === palSel ? "on" : ""}" data-i="${i}">${esc(c.t)}<small>${esc(c.k || "")}</small></div>`).join("") || `<div class="pi muted">No match</div>`;
}
function palOpen() { pal.hidden = false; $("#palIn").value = ""; palSel = 0; palRender(); $("#palIn").focus(); }
function palRun(i) { const c = palItems[i]; pal.hidden = true; c && c.f(); }
$("#paletteBtn").onclick = palOpen;
$("#palIn").addEventListener("input", () => { palSel = 0; palRender(); });
$("#palIn").addEventListener("keydown", (e) => {
  if (e.key === "ArrowDown") { palSel = Math.min(palItems.length - 1, palSel + 1); palRender(); e.preventDefault(); }
  else if (e.key === "ArrowUp") { palSel = Math.max(0, palSel - 1); palRender(); e.preventDefault(); }
  else if (e.key === "Enter") palRun(palSel);
});
$("#palList").addEventListener("click", (e) => { const i = e.target.closest(".pi[data-i]"); if (i) palRun(Number(i.dataset.i)); });
pal.addEventListener("mousedown", (e) => { if (e.target === pal) pal.hidden = true; });

document.addEventListener("keydown", (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") { e.preventDefault(); return pal.hidden ? palOpen() : (pal.hidden = true); }
  if (e.key === "Escape") { if (!pal.hidden) pal.hidden = true; else if (!mod.hidden) closeModal(); else if (view === "show") location.hash = "#/lobby"; return; }
  if (/INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName) || e.metaKey || e.ctrlKey || e.altKey) return;
  const k = e.key.toLowerCase();
  if (k === "n") { e.preventDefault(); openModal(); } else if (k === "/") { e.preventDefault(); palOpen(); }
  else if (k === "1") location.hash = "#/lobby"; else if (k === "2") location.hash = "#/feed"; else if (k === "3") location.hash = "#/setup"; else if (k === "s") $("#soundBtn").click();
});

/* ---------- polling ---------- */
function detectAlerts() {
  const keys = new Set(S.history.map((h) => h.t + h.sid));
  if (seenAlerts) {
    const fresh = S.history.filter((h) => !seenAlerts.has(h.t + h.sid));
    if (fresh.length) { const h = fresh[0]; alertFx(`Seats opened: ${h.show}`, h.seats.slice(0, 6).join(", ") + (h.seats.length > 6 ? ` +${h.seats.length - 6}` : "")); }
  }
  seenAlerts = keys;
}
async function poll() {
  try { S = await api("/api/state"); fetchedAt = Date.now(); fails = 0; $("#banner").hidden = true; }
  catch { if (++fails >= 2) $("#banner").hidden = false; return; }
  detectAlerts(); render(); if (view === "show") loadDetail();
}
route(); poll(); setInterval(poll, 2500);
