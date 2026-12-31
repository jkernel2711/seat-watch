// Seat reader: figures out the seat map from the page's structure, no hard-coded BookMyShow class names.
//
// Walks the page in reading order and tracks three things:
//   price / category heading  ("Rs. 750 PLATINUM")  -> current category
//   row label                 ("G")                 -> current row
//   numbered seat             ("7")                 -> a seat in that row
// Then it works out which seats are free by comparing how the seats LOOK (class names, colours, cursor).
// If it can't tell, "Teach" in the popup lets you click one free seat and one sold seat and it remembers.
//
// read() -> { ok:true, seats:[{row,num,cat,free}], diag } | { ok:false, error, needsTeach, diag }
(() => {
  const NUM = /^\d{1,3}$/, ROW = /^[A-Z]{1,2}$/, PRICE = /(?:₹|rs\.?|inr)\s*[\d,]+/i;
  const NEG = /sold|unavail|booked|blocked|disabled|occupied|taken|reserved|inactive|not-?avail|\bna\b|bought/i;
  const POS = /avail|open|free|empty|vacant|\bseat-?free/i;
  const KEY = "sw_calib";

  const store = {
    get: () => new Promise((r) => { try { chrome.storage.local.get(KEY, (v) => r((v && v[KEY]) || { free: [], taken: [] })); } catch { r({ free: [], taken: [] }); } }),
    set: (c) => new Promise((r) => { try { chrome.storage.local.set({ [KEY]: c }, r); } catch { r(); } }),
  };

  const shown = (e) => e.getClientRects().length > 0;

  // the seat's visual wrapper: the leaf plus parents that contain nothing else and are seat-sized
  function wrappers(leaf) {
    const out = [leaf], txt = (leaf.textContent || "").trim();
    let e = leaf;
    for (let i = 0; i < 3; i++) {
      const p = e.parentElement;
      if (!p || p === document.body || (p.textContent || "").trim() !== txt) break;
      const r = p.getBoundingClientRect();
      if (r.width > 90 || r.height > 90) break;
      out.push(p); e = p;
    }
    return out;
  }

  function look(leaf) {
    const parts = [], classes = [];
    for (const e of wrappers(leaf)) {
      const cs = getComputedStyle(e);
      const cls = [...(e.classList || [])].map((c) => c.replace(/\d+/g, "#")).sort().join(".");
      const aria = (e.getAttribute("aria-label") || "").replace(/\d+/g, "#");
      classes.push(cls, aria, e.getAttribute("title") || "");
      parts.push([e.tagName, cls, e.hasAttribute("disabled") ? "dis" : "", e.getAttribute("aria-disabled") || "",
        cs.backgroundColor, cs.borderTopWidth + cs.borderTopColor, cs.color, cs.cursor, cs.opacity,
        cs.pointerEvents, cs.backgroundImage !== "none" ? "img" : ""].join("|"));
    }
    const top = leaf.parentElement && wrappers(leaf).slice(-1)[0];
    const cs = getComputedStyle(top);
    return { sig: parts.join(">"), text: classes.join(" "), cursor: cs.cursor, pe: cs.pointerEvents,
             opacity: parseFloat(cs.opacity), bg: cs.backgroundColor, sample: (parts[parts.length - 1] || "").split("|").slice(0, 2).join(" ") };
  }

  function scan() {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT, {
      acceptNode: (n) => /^(SCRIPT|STYLE|NOSCRIPT|SVG|PATH)$/i.test(n.tagName) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT });
    let cat = "", row = "", wantName = false;
    const seats = [];
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if (n.children.length) continue;
      const t = (n.textContent || "").trim();
      if (!t || !shown(n)) continue;
      if (PRICE.test(t) && t.length < 60) {
        const rest = t.replace(PRICE, "").replace(/^[\s\-·:|]+|[\s\-·:|]+$/g, "");
        cat = rest || t; wantName = !rest; row = ""; continue;
      }
      if (wantName && /^[A-Za-z][A-Za-z &\-]{2,30}$/.test(t)) { cat = t; wantName = false; continue; }
      if (ROW.test(t)) { row = t; continue; }
      if (NUM.test(t) && row) {
        const r = n.getBoundingClientRect();
        if (r.width < 4 || r.height < 4 || r.width > 90) continue;
        seats.push({ el: n, row, num: parseInt(t, 10), cat: cat || "Seats", ...look(n) });
      }
    }
    return seats;
  }

  function classify(seats, calib) {
    const groups = new Map();
    for (const s of seats) {
      if (!groups.has(s.sig)) groups.set(s.sig, { sig: s.sig, count: 0, sample: s.sample, s0: s, free: null, why: "" });
      groups.get(s.sig).count++;
    }
    const gs = [...groups.values()];
    for (const g of gs) {
      if (calib.free.includes(g.sig)) { g.free = true; g.why = "taught"; }
      else if (calib.taken.includes(g.sig)) { g.free = false; g.why = "taught"; }
    }
    for (const g of gs) {
      if (g.free !== null) continue;
      const s = g.s0;
      if (NEG.test(s.text)) { g.free = false; g.why = "class name"; }
      else if (POS.test(s.text)) { g.free = true; g.why = "class name"; }
    }
    const left = gs.filter((g) => g.free === null);
    if (left.length) {
      const clickable = (g) => g.s0.cursor === "pointer" && g.s0.pe !== "none" && g.s0.opacity > 0.6;
      const anyCursorSignal = gs.some((g) => g.s0.cursor === "pointer") && gs.some((g) => g.s0.cursor !== "pointer");
      for (const g of left) {
        if (g.s0.pe === "none" || g.s0.opacity < 0.5) { g.free = false; g.why = "greyed out"; }
        else if (anyCursorSignal) { g.free = clickable(g); g.why = "clickable"; }
      }
    }
    return gs;
  }

  async function read() {
    const calib = await store.get();
    let seats;
    try { seats = scan(); } catch (e) { return { ok: false, error: "Reader crashed: " + e.message, diag: { seats: 0 } }; }
    const diag = { seats: seats.length, rows: new Set(seats.map((s) => s.cat + s.row)).size, cats: [], states: [],
                   taught: calib.free.length + calib.taken.length > 0 };
    if (seats.length < 8)
      return { ok: false, needsTeach: false, error: "Couldn't find a seat map on this page yet (found " + seats.length + " numbered seats).", diag };
    const gs = classify(seats, calib);
    const byCat = {};
    for (const g of gs) diag.states.push({ count: g.count, free: g.free, why: g.why || "unknown", sample: g.sample });
    const free = new Map(gs.map((g) => [g.sig, g.free]));
    const unknown = gs.filter((g) => g.free === null);
    for (const s of seats) {
      const c = (byCat[s.cat] = byCat[s.cat] || { name: s.cat, count: 0, free: 0 });
      c.count++; if (free.get(s.sig)) c.free++;
    }
    diag.cats = Object.values(byCat);
    const dupes = seats.length - new Set(seats.map((s) => s.cat + "|" + s.row + s.num)).size;
    if (dupes > seats.length * 0.15)
      return { ok: false, error: "Seat numbers repeat; the reader is confused by this layout. Use Teach or Capture.", diag };
    if (unknown.length) {
      const n = unknown.reduce((a, g) => a + g.count, 0);
      return { ok: false, needsTeach: true, diag,
        error: `Can't tell free from sold seats yet (${n} seats look unfamiliar). Open the extension and click Teach.` };
    }
    return { ok: true, diag, seats: seats.map((s) => ({ row: s.row, num: s.num, cat: s.cat, free: !!free.get(s.sig) })) };
  }

  // ---- Teach: click a free seat, then a sold seat; the reader remembers how each looks
  let teaching = null;
  function seatUnder(target) {
    let e = target;
    for (let i = 0; i < 5 && e && e !== document.body; i++, e = e.parentElement) {
      const leaf = [e, ...e.querySelectorAll("*")].find((x) => !x.children.length && NUM.test((x.textContent || "").trim()));
      if (leaf && (e.textContent || "").trim().length <= 3) return leaf;
    }
    return null;
  }
  function teach(kind, onDone) {
    if (teaching) teaching.stop();
    document.documentElement.style.cursor = "crosshair";
    const block = (ev) => {
      const leaf = seatUnder(ev.target);
      ev.preventDefault(); ev.stopPropagation(); ev.stopImmediatePropagation();
      if (ev.type !== "click") return;
      if (!leaf) return onDone({ ok: false, error: "That wasn't a numbered seat. Try again." });
      stop();
      store.get().then(async (c) => {
        const sig = look(leaf).sig, other = kind === "free" ? "taken" : "free";
        c[other] = c[other].filter((x) => x !== sig);
        if (!c[kind].includes(sig)) c[kind].push(sig);
        await store.set(c);
        onDone({ ok: true });
      });
    };
    const evs = ["click", "mousedown", "mouseup", "pointerdown", "pointerup", "touchstart", "touchend"];
    const stop = () => { evs.forEach((t) => window.removeEventListener(t, block, true)); document.documentElement.style.cursor = ""; teaching = null; };
    evs.forEach((t) => window.addEventListener(t, block, true));
    teaching = { stop };
    setTimeout(() => teaching && teaching.stop(), 60000);
  }

  window.SeatReader = {
    read, teach,
    cancelTeach: () => teaching && teaching.stop(),
    resetTeach: () => store.set({ free: [], taken: [] }),
  };
})();
