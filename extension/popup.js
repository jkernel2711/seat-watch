const $ = (s) => document.querySelector(s);
const li = (cls, text) => `<li class="${cls}">${text}</li>`;
let tabId = null;

async function toTab(msg) {
  try { return await chrome.tabs.sendMessage(tabId, msg); }
  catch { return { ok: false, error: "Refresh the BookMyShow tab once, then try again." }; }
}

function showReader(r) {
  const d = r.diag || {};
  let h = "";
  if (d.seats) {
    h += `<div class="stat"><span class="chip"><b>${d.seats}</b> seats</span><span class="chip"><b>${d.rows}</b> rows</span>` +
         (d.cats || []).map((c) => `<span class="chip">${c.name}: <b>${c.free}</b>/${c.count} free</span>`).join("") + `</div>`;
    h += (d.states || []).map((s) =>
      `<div class="state"><span>${s.count} seats look like this${s.why && s.why !== "unknown" ? " · by " + s.why : ""}</span>` +
      `<i class="${s.free === true ? "f" : s.free === false ? "t" : "u"}">${s.free === true ? "free" : s.free === false ? "sold" : "unsure"}</i></div>`).join("");
  }
  if (!r.ok) h += `<p class="tip" style="color:#f5a524">${r.error || ""}</p>`;
  else h += `<p class="tip" style="color:#3ddc97">Reader works. You're set.</p>`;
  $("#rd").innerHTML = h || "No seats found on this page yet.";
}

async function status() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  tabId = tab?.id;
  const url = tab?.url || "";
  let html = "", onSeats = /seat-layout/.test(url);
  const r = await chrome.runtime.sendMessage({ type: "config", url, reader: false });
  if (!r.ok) html += li("bad", r.error);
  else {
    html += li("ok", "Connected to Seat Watch");
    if (!onSeats) html += li("warn", "Open a BookMyShow seat-layout page to use the reader");
    else if (!r.data.matched) html += li("warn", "This show isn't on your watchlist yet. Add it in the app.");
    else html += li("ok", `Watching: ${r.data.name}` + (r.data.stop ? ` (${r.data.reason})` : ""));
  }
  $("#st").innerHTML = html;
  $("#reader").hidden = !(r.ok && onSeats);
  return { tab, ok: r.ok, onSeats };
}

async function check() {
  $("#rd").textContent = "Reading this page…";
  showReader(await toTab({ type: "diagnose" }));
}

$("#teachFree").onclick = async () => { await toTab({ type: "teach", kind: "free" }); window.close(); };
$("#teachTaken").onclick = async () => { await toTab({ type: "teach", kind: "taken" }); window.close(); };
$("#recheck").onclick = check;
$("#reset").onclick = async () => { await toTab({ type: "reset" }); check(); };

$("#go").onclick = async () => {
  const msg = $("#msg"), btn = $("#go");
  btn.disabled = true; msg.textContent = "Capturing…";
  try {
    const { tab, ok } = await status();
    if (!ok) throw new Error("Seat Watch isn't running. Double-click OPEN.command.");
    const [res] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: grab });
    const r = await chrome.runtime.sendMessage({ type: "capture", payload: res.result });
    msg.textContent = r.ok ? `Done. Found ${res.result.numericLeaves} numbered items.` : r.error;
  } catch (e) { msg.textContent = "Couldn't capture: " + e.message; }
  btn.disabled = false;
};

// runs inside the BookMyShow page
function grab() {
  const leaves = [...document.querySelectorAll("body *")].filter(
    (e) => e.children.length === 0 && /^\d{1,2}$/.test((e.textContent || "").trim()));
  let node = document.body;
  for (;;) {
    const next = [...node.children].find((c) => leaves.filter((l) => c.contains(l)).length >= leaves.length * 0.8);
    if (!next) break; node = next;
  }
  const cap = (s, n) => (s.length > n ? s.slice(0, n) : s);
  return { url: location.href, title: document.title, numericLeaves: leaves.length,
           seatmapHtml: cap(node.outerHTML, 3000000), pageHtml: cap(document.documentElement.outerHTML, 6000000),
           text: cap(document.body.innerText, 20000) };
}
status().then((s) => { if (s.ok && s.onSeats) check(); });
