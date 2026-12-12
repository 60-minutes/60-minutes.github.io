/* =====================================================================
   60 דק׳. המרוץ נגד הקצב - אפליקציה
   כל הצלילים מגיעים מהקלטות (sounds.js). אין כאן אוסילטורים, מידי או סינתיסייזר.
   התוכן נטען מ-content/data.json ונערך בפאנל הניהול (/admin).
   ===================================================================== */
(function () {
  "use strict";

  /* ---------------- utils ---------------- */
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  // text with no Hebrew letters (like "3 + 2") is shown left-to-right so it is not flipped
  const bidi = (t) => /[\u0590-\u05FF]/.test(String(t)) ? esc(t) : `<span class="ltr" dir="ltr"${/[A-Za-z]/.test(String(t)) ? ' lang="en"' : ""}>${esc(t)}</span>`;
  // Hebrew text with English names inside (the credit line): each English run keeps its own left-to-right order
  const mixed = (t) => String(t || "").split(/(?<=\.)\s+/).map(mixedLine).join("<br>");
  const mixedLine = (t) => String(t || "").split(/([A-Za-z][A-Za-z0-9.\- ]*[A-Za-z0-9])/).map((x, k) => (k % 2 ? `<span class="en-run" dir="ltr" lang="en">${esc(x)}</span>` : esc(x))).join("");
  const rand = (n) => Math.floor(Math.random() * n);
  const shuffle = (a) => { a = a.slice(); for (let i = a.length - 1; i > 0; i--) { const j = rand(i + 1); [a[i], a[j]] = [a[j], a[i]]; } return a; };
  const ICON = {
    back: '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M9 6l6 6-6 6" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    chev: '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path d="M9 6l6 6-6 6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    play: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 5l12 7-12 7z"/></svg>',
    stop: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6h12v12H6z"/></svg>'
  };

  let toastTimer = null;
  function toast(msg) {
    const t = $("#toast");
    t.textContent = msg;
    t.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove("show"), 2600);
  }

  /* timers that belong to the current screen; cleared on every navigation */
  const timers = new Set();
  const later = (fn, ms) => { const id = setTimeout(() => { timers.delete(id); fn(); }, ms); timers.add(id); return id; };
  function clearTimers() { timers.forEach(clearTimeout); timers.clear(); }

  /* ---------------- audio engine (recorded samples only) ---------------- */
  const Sound = (() => {
    let ctx = null, master = null, limiter = null;
    const raw = new Map();      // url -> Promise<ArrayBuffer|null>  (downloaded, works before any tap)
    const decoded = new Map();  // url -> Promise<AudioBuffer|null>  (needs the audio engine)
    const ready = new Map();    // url -> AudioBuffer
    let overrides = {};

    // The audio engine is created only inside a tap/click, as iPhone and iPad require.
    function ensure() {
      if (!ctx) {
        const C = window.AudioContext || window.webkitAudioContext;
        if (!C) return null;
        try { ctx = new C({ latencyHint: "interactive" }); } catch (e) { ctx = new C(); }
        limiter = ctx.createDynamicsCompressor();
        // safety limiter only: touches nothing below about -1 dB and lets go fast, so the groove does not "pump"
        limiter.threshold.value = -1; limiter.knee.value = 0; limiter.ratio.value = 20;
        limiter.attack.value = 0.001; limiter.release.value = 0.05;
        limiter.connect(ctx.destination);
        master = ctx.createGain();
        master.connect(limiter);
        raw.forEach((_, url) => decode(url)); // decode everything that was already downloaded
      }
      if (ctx.state !== "running") ctx.resume().catch(() => {});
      return ctx;
    }
    const context = ensure;
    function now() { return ctx ? ctx.currentTime : 0; }
    // "heard time": the point of the music that comes out of the speaker at a given moment, on the same clock
    // as the notes are scheduled on. Phones (and above all Bluetooth earphones) play sound 50-250 ms after the
    // audio clock, so a tap has to be compared with what the child HEARS, not with the clock.
    // With an event, it uses the moment the finger touched the screen, even if the page was busy for a moment.
    function heard(ev) {
      if (!ctx) return 0;
      const pnow = performance.now();
      let tMs = ev && ev.timeStamp > 0 && ev.timeStamp <= pnow + 5 ? ev.timeStamp : pnow; // old Safari gave epoch time
      if (pnow - tMs > 500) tMs = pnow;
      const lat = ctx.outputLatency || ctx.baseLatency || 0;
      const byClock = ctx.currentTime - lat - (pnow - tMs) / 1000;
      try {
        const o = ctx.getOutputTimestamp && ctx.getOutputTimestamp();
        if (o && o.contextTime > 0 && o.performanceTime > 0) {
          const v = o.contextTime + (tMs - o.performanceTime) / 1000;
          // trust it only when it is sensible (some browsers report a stale stamp)
          if (Math.abs(v - byClock) < 0.35) return Math.min(v, byClock + lat);
        }
      } catch (e) {}
      return byClock;
    }

    function fetchRaw(url) {
      if (!url) return Promise.resolve(null);
      if (!raw.has(url)) {
        raw.set(url, fetch(url).then((r) => { if (!r.ok) throw new Error(r.status); return r.arrayBuffer(); }).catch(() => null));
      }
      return raw.get(url);
    }
    function decode(url) {
      if (!url) return Promise.resolve(null);
      if (!ctx) return fetchRaw(url).then(() => null);
      if (!decoded.has(url)) {
        decoded.set(url, fetchRaw(url)
          .then((ab) => ab ? new Promise((res) => {
            // callback form also works on older Safari
            const p = ctx.decodeAudioData(ab.slice(0), res, () => res(null));
            if (p && p.catch) p.catch(() => res(null));
          }) : null)
          .then((buf) => { if (buf) ready.set(url, buf); return buf; }));
      }
      return decoded.get(url);
    }

    function start(buf, o) {
      const t = Math.max(ctx.currentTime, o.when || 0);
      const src = ctx.createBufferSource();
      src.buffer = buf;
      const rate = o.rate || 1;
      src.playbackRate.value = rate;
      // played phrasing (all on the recording's own playback rate, no oscillator):
      // scoop = slide up into the note from below, vib = a late, gentle vibrato
      if (o.scoop) {
        src.playbackRate.setValueAtTime(rate * Math.pow(2, -o.scoop / 12), t);
        src.playbackRate.exponentialRampToValueAtTime(rate, t + (o.scoopTime || 0.06));
      }
      if (o.vib && o.dur && o.dur > o.vib.delay + 0.15) {
        const len = o.dur - o.vib.delay, n = 64, curve = new Float32Array(n);
        for (let k = 0; k < n; k++) {
          const x = k / (n - 1), depth = o.vib.depth * Math.min(1, x * 2.5);
          curve[k] = rate * Math.pow(2, depth * Math.sin(2 * Math.PI * o.vib.rate * x * len) / 12);
        }
        src.playbackRate.setValueCurveAtTime(curve, t + o.vib.delay, len);
      }
      const g = ctx.createGain();
      const vol = o.gain == null ? 1 : o.gain;
      if (o.attack) { g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(vol, t + o.attack); }
      else g.gain.value = vol;
      // trem = the vibraphone's motor: the recording's own volume gently pulsing (no oscillator)
      if (o.trem && o.dur && o.dur > 0.4) {
        const len = o.dur - 0.12, n = 96, curve = new Float32Array(n);
        for (let k = 0; k < n; k++) {
          const x = k / (n - 1), depth = o.trem.depth * Math.min(1, x * 3);
          curve[k] = vol * (1 - depth * (0.5 + 0.5 * Math.sin(2 * Math.PI * o.trem.rate * x * len)));
        }
        g.gain.setValueCurveAtTime(curve, t + 0.1, len - 0.02);
      }
      src.connect(g);
      g.connect(master);
      src.start(t, o.offset || 0);
      if (o.dur) {
        const rel = o.release || 0.08;
        g.gain.setValueAtTime(vol, t + o.dur);
        g.gain.linearRampToValueAtTime(0.0001, t + o.dur + rel);
        src.stop(t + o.dur + rel + 0.02);
      }
      return src;
    }

    function playUrl(url, o = {}) {
      if (!url || (o.when != null && o.when < 0) || !ensure()) return; // when < 0 = a skipped (missed) step
      const buf = ready.get(url);
      if (buf) { start(buf, o); return; }
      decode(url).then((b) => { if (b && (!o.when || o.when > now() - 0.05)) start(b, o); });
    }

    const percUrl = (key) => overrides[key] || (window.SAMPLES.perc || {})[key];
    function perc(key, o) { playUrl(percUrl(key), o); }

    function nearest(inst, pitch) {
      const set = window.SAMPLES[inst];
      let best = null, d = 1e9;
      for (const k in set) { const dd = Math.abs(Number(k) - pitch); if (dd < d) { d = dd; best = Number(k); } }
      return { url: set[best], rate: Math.pow(2, (pitch - best) / 12) };
    }
    function note(inst, pitch, o = {}) {
      const n = nearest(inst, pitch);
      playUrl(n.url, Object.assign({}, o, { rate: n.rate }));
    }
    function preload(list) {
      const urls = [];
      list.forEach((item) => {
        if (item.startsWith("perc:")) urls.push(percUrl(item.slice(5)));
        else if (window.SAMPLES[item]) urls.push(...Object.values(window.SAMPLES[item]));
        else urls.push(item);
      });
      return Promise.all(urls.map((u) => (ctx ? decode(u) : fetchRaw(u))));
    }
    function stopAll() {
      if (!ctx) return;
      try { master.disconnect(); } catch (e) {}
      master = ctx.createGain();
      master.connect(limiter);
    }
    function setOverrides(o) { overrides = {}; for (const k in o || {}) if (o[k]) overrides[k] = o[k]; }

    // Unlock on every kind of tap. iPhone/iPad count only touchend/click (not touchstart) as a real tap,
    // and may suspend audio again after a call, so the listeners stay on and retry until audio really runs.
    // A looping silent <audio> keeps the phone in "media playback" mode, so sound plays even with the silent switch on.
    let silent = null, sessionSet = false;
    function keepSilentPlaying() {
      try {
        if (!silent) {
          silent = new Audio("sounds/silence.mp3");
          silent.loop = true; silent.preload = "auto";
          silent.setAttribute("playsinline", ""); silent.setAttribute("webkit-playsinline", "");
        }
        if (silent.paused) { const p = silent.play(); if (p && p.catch) p.catch(() => {}); }
      } catch (e) {}
    }
    function unlock(ev) {
      // already running: nothing to do (this runs on every touch, so it must stay cheap)
      if (ctx && ctx.state === "running" && silent && !silent.paused) return;
      if (!sessionSet) {
        sessionSet = true;
        try { if (navigator.audioSession && navigator.audioSession.type !== "playback") navigator.audioSession.type = "playback"; } catch (e) {}
      }
      const real = !ev || ev.type !== "touchstart";
      if (real) keepSilentPlaying();
      const c = ensure();
      if (!c) return;
      if (c.state !== "running") { try { c.resume(); } catch (e) {} }
      try { const b = c.createBuffer(1, 1, 22050); const s = c.createBufferSource(); s.buffer = b; s.connect(c.destination); s.start(0); } catch (e) {}
    }
    ["touchstart", "touchend", "pointerdown", "pointerup", "mousedown", "click", "keydown"].forEach((ev) =>
      document.addEventListener(ev, unlock, { capture: true, passive: true }));
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) { if (silent) silent.pause(); }
      else if (ctx && ctx.state !== "running") { try { ctx.resume(); } catch (e) {} }
    });

    const bus = () => (ensure() ? limiter : null);
    // resolves when the engine is running and every sound downloaded so far is decoded (or after 3 s at most)
    function settled() {
      const c = ensure(); if (!c) return Promise.resolve();
      const run = c.state === "running" ? Promise.resolve() : c.resume().catch(() => {});
      const all = Promise.all([run].concat(Array.from(decoded.values())));
      return Promise.race([all, new Promise((r) => setTimeout(r, 3000))]);
    }
    return { context, now, heard, perc, note, playUrl, preload, stopAll, setOverrides, bus, url: percUrl, settled };
  })();

  /* step scheduler (Web Audio clock, so rhythms stay tight on phones too) */
  const loops = new Set();
  function makeLoop(onStep) {
    let timer = null, next = 0, i = 0, ahead = 0.15, lastTick = 0;
    function tick() {
      const c = Sound.context();
      // a busy phone runs the timer late: then plan further ahead (up to 0.35 s) so no note comes late or gets dropped
      const p = performance.now();
      if (lastTick && p - lastTick > 70) ahead = Math.min(0.35, Math.max(ahead, (p - lastTick) / 1000 + 0.08));
      lastTick = p;
      // if the browser paused the timer (busy tablet, screen lock), skip the missed steps instead of
      // firing them all at once, which garbles the rhythm
      while (next < c.currentTime - 0.03) { next += onStep(i, -1); i++; }
      // grid.t0 is on the audio clock; compare it with Sound.heard(), which already allows for the speaker delay
      while (next < c.currentTime + ahead) { const at = next; next += onStep(i, at); loop.grid = { t0: at, beat0: i % 5 }; i++; }
    }
    let wanted = false, gen = 0;
    const loop = {
      // the first press waits until every sound is decoded and the engine runs, so the first bar is in time
      start() {
        const c = Sound.context(); if (!c) return;
        wanted = true; const my = ++gen; clearInterval(timer); timer = null;
        Sound.settled().then(() => {
          if (!wanted || my !== gen) return;
          next = Sound.context().currentTime + 0.1; i = 0; lastTick = 0; timer = setInterval(tick, 25); tick();
        });
      },
      stop() { wanted = false; gen++; clearInterval(timer); timer = null; },
      get running() { return wanted; }
    };
    loops.add(loop);
    return loop;
  }
  // runs fn when the note scheduled at audio time t is HEARD (phones play sound a little after the audio clock),
  // so lit beats and counters on the screen match the music
  function atTime(t, fn) { later(fn, Math.max(0, (t - Sound.heard()) * 1000)); }
  function stopEverything() { loops.forEach((l) => l.stop()); loops.clear(); clearTimers(); Sound.stopAll(); }

  /* ---------------- data ---------------- */
  let DATA = null;

  async function loadData() {
    const r = await fetch("content/data.json?t=" + Date.now(), { cache: "no-store" });
    DATA = await r.json();
    DATA.units = (DATA.units || []).slice().sort((a, b) => (a.order || 0) - (b.order || 0));
    Sound.setOverrides(DATA.sounds);
    document.title = DATA.site.title;
  }
  const unitById = (id) => DATA.units.find((u) => u.id === id);

  /* ---------------- teacher mode ---------------- */
  const TEACHER_KEY = "yom_muzikali_teacher";
  const isTeacher = () => sessionStorage.getItem(TEACHER_KEY) === "1";
  // signed in to the admin panel (Sveltia CMS) in this browser: only then show buttons that save to the site
  const isAdmin = () => { try { const u = JSON.parse(localStorage.getItem("sveltia-cms.user") || "null"); return !!(u && u.token); } catch (e) { return false; } };

  /* ---------------- router ---------------- */
  let cleanup = null;
  function route() {
    if (cleanup) { try { cleanup(); } catch (e) {} cleanup = null; }
    stopEverything();
    const h = location.hash.replace(/^#\/?/, "");
    const parts = h.split("/").filter(Boolean);
    const app = $("#app");
    window.scrollTo(0, 0);

    if (parts[0] === "t") {
      if (!isTeacher()) return renderGate(app);
      if (parts[1] === "u" && unitById(parts[2])) return renderUnit(app, unitById(parts[2]), true);
      if (parts[1] === "bingo") return renderBingo(app, true);
      return renderTeacherHome(app);
    }
    if (parts[0] === "u" && unitById(parts[1])) return renderUnit(app, unitById(parts[1]), false);
    if (parts[0] === "bingo") return renderBingo(app, false);
    if (parts[0] === "access") return renderAccess(app);
    return renderHome(app);
  }

  // Top bar on every page: the site name, and a row of links to every page.
  function topbar(teacher) {
    const here = location.hash || "#/";
    const items = teacher
      ? [["#/t", "פאנל המורה"]].concat(DATA.units.map((u) => ["#/t/u/" + u.id, u.shortName || u.studentTitle || u.title]), [["#/t/bingo", DATA.site.bingoLabel], ["#/", "כניסת תלמידים"]])
      : [["#/", "בית"]].concat(DATA.units.map((u) => ["#/u/" + u.id, u.shortName || u.studentTitle || u.title]), [["#/bingo", DATA.site.bingoLabel], ["#/t", DATA.site.teacherLink]]);
    const isHere = (h) => h === here || (h === "#/" && (here === "#" || here === "#/" || here === ""));
    const links = items.map(([h, l]) => `<a class="navlink${isHere(h) ? " here" : ""}" href="${h}"${isHere(h) ? ' aria-current="page"' : ""}>${bidi(l)}</a>`).join("");
    const tag = teacher
      ? `<span class="row"><span class="mode-tag"><span class="rec-dot"></span>מצב מורה</span><button class="link" type="button" id="logout">יציאה</button></span>`
      : "";
    return `<header class="topbar"><div class="wrap topbar-row"><a class="brand" href="${teacher ? "#/t" : "#/"}">${esc(String(DATA.site.title).split(" - ")[0])}</a>${tag}</div>
      <nav class="wrap nav" aria-label="כל הדפים">${links}</nav></header>`;
  }
  function bindLogout(root) {
    const cur = root.querySelector(".navlink.here");
    if (cur && cur.scrollIntoView) cur.scrollIntoView({ block: "nearest", inline: "center" });
    const b = $("#logout", root);
    if (b) b.addEventListener("click", () => { sessionStorage.removeItem(TEACHER_KEY); location.hash = "#/"; });
  }

  /* ---------------- home (students) ---------------- */
  const SIGNATURE = {
    beethoven(t) { Sound.perc("b5-motif1-long", { when: t, gain: 1, dur: 2.2, release: 0.5 }); },
    samba(t) { Sound.perc("surdo", { when: t, gain: 1 }); Sound.perc("agogo-hi", { when: t + 0.12, gain: 0.7 }); Sound.perc("agogo-lo", { when: t + 0.24, gain: 0.7 }); },
    bumblebee(t) { [81, 80, 79, 78, 77, 76].forEach((n, i) => Sound.note("solo-vln", n, { when: t + i * 0.075, gain: 0.7, dur: 0.09 })); },
    takefive(t) { [63, 66, 70].forEach((n) => Sound.note("piano", n, { when: t, gain: 0.55, dur: 0.9, release: 0.4 })); Sound.note("piano", 39, { when: t, gain: 0.6, dur: 0.9, release: 0.4 }); Sound.perc("ride", { when: t, gain: 0.35 }); },
    pentatonic(t) { [72, 76, 79, 81].forEach((n, i) => Sound.note("vib", n, { when: t + i * 0.11, gain: 0.7 })); }
  };

  function stationList(teacher) {
    const base = teacher ? "#/t/u/" : "#/u/";
    return `<ul class="stations">
      ${DATA.units.map((u, i) => `
        <li data-unit="${esc(u.gameType)}"><a href="${base}${esc(u.id)}">
          <span class="num">${i + 1}</span>
          <span><span class="t">${esc(teacher ? u.title : u.studentTitle || u.title)}</span>
          <span class="s">${esc(teacher ? u.composer + (u.years ? " (" + u.years + ")" : "") : u.title + " - " + u.composer)}</span></span>
          <span class="chev">${ICON.chev}</span></a></li>`).join("")}
      <li data-unit="bingo"><a href="${teacher ? "#/t/bingo" : "#/bingo"}">
        <span class="num">${DATA.units.length + 1}</span>
        <span><span class="t">${esc(DATA.site.bingoLabel)}</span><span class="s">${teacher ? "20 שאלות להקראה ולוח 3x3" : "לוח 3x3 לסימון תשובות"}</span></span>
        <span class="chev">${ICON.chev}</span></a></li>
    </ul>`;
  }

  /* ---------------- the show poster on the home page, brought to life ---------------- */
  // Drawn in code (no picture): the title, and a screen with a 60-minute countdown,
  // the two chat messages typing in, a sound wave that moves, and seven locks the visitor opens by tapping them.
  const POSTER_LOCKS = 7;
  function posterHero() {
    const lock = (i) => `<button type="button" class="pz-lock" data-i="${i}" aria-label="מנעול ${i + 1}"><svg viewBox="0 0 24 28" aria-hidden="true">
        <path class="sh" d="M7 12 V8.5 a5 5 0 0 1 10 0 V12"/><rect class="bd" x="4" y="12" width="16" height="13" rx="2.5"/><path class="kh" d="M12 17 v3"/></svg></button>`;
    return `<section class="poster" aria-label="60 דק׳. המרוץ נגד הקצב">
      <div class="pz-title">
        <p class="pz-eyebrow">מופע כלי הקשה מוזיקלי לכיתות א'-ו'</p>
        <h2 class="pz-h"><span class="pz-60">60</span><span class="pz-min">דק׳</span></h2>
        <p class="pz-sub">המרוץ נגד הקצב</p>
        <p class="pz-credit">יוצרת האתר והמופע: ליאור טל</p>
      </div>
      <div class="pz-screen">
        <div class="pz-top">
          <div class="pz-ring" aria-hidden="true"><svg viewBox="0 0 100 100"><circle cx="50" cy="50" r="44" class="tr"/><circle cx="50" cy="50" r="44" class="ar" id="pz-arc"/></svg><span id="pz-time">60:00</span></div>
          <span class="pz-label">זמן שנותר</span>
        </div>
        <div class="pz-chat">
          <div class="pz-bubble b1" id="pz-b1"><p></p></div>
          <div class="pz-bubble b2" id="pz-b2"><span class="dots"><i></i><i></i><i></i></span><p></p></div>
        </div>
        <div class="pz-alert" id="pz-alert" role="status">
          <div class="pz-al-row"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3 L22 20 H2 Z"/><path d="M12 9.5 v5 M12 17.2 v.1"/></svg><b id="pz-al-t">מוחק את התיקייה "אמא ואבא"...</b><span id="pz-al-p">0%</span></div>
          <div class="pz-bar"><i id="pz-al-bar"></i></div>
        </div>
        <div class="pz-chat pz-chat2"><div class="pz-bubble b2" id="pz-b3"><span class="dots"><i></i><i></i><i></i></span><p></p></div></div>
        <div class="pz-wave" id="pz-wave" aria-hidden="true"></div>
        <div class="pz-locks" id="pz-locks">${Array.from({ length: POSTER_LOCKS }, (_, i) => lock(POSTER_LOCKS - 1 - i)).join("")}</div>
        <p class="pz-hint" id="pz-hint">הקישו על המנעולים</p>
      </div>
    </section>`;
  }
  function bindPoster(app) {
    const box = $(".poster", app); if (!box) return;
    const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
    const LINES = [
      [["צ'אט, תפנה לי מקום למשחק!", ""]],
      [["רעיון מצוין, אני מוחק את תיקיית ", ""], ["אמא ואבא", ""], [" - ", ""], ["חומרים חשובים ביותר", "r"]]
    ];
    const typeInto = (el, parts, done) => {
      const p = $("p", el); p.innerHTML = ""; el.classList.add("show");
      const spans = parts.map(([t, c]) => { const s = document.createElement(c === "br" ? "br" : "span"); if (c && c !== "br") s.className = c; p.appendChild(s); return [s, c === "br" ? "" : t]; }).filter(([, t]) => t);
      if (still) { spans.forEach(([s2, t]) => (s2.textContent = t)); done && done(); return; }
      let k = 0, j = 0;
      (function tick() {
        if (!box.isConnected) return;
        if (k >= spans.length) { done && later(done, 500); return; }
        const [s2, t] = spans[k]; s2.textContent = t.slice(0, ++j);
        if (j >= t.length) { k++; j = 0; }
        later(tick, 42);
      })();
    };
    const b1 = $("#pz-b1", box), b2 = $("#pz-b2", box);
    later(() => typeInto(b1, LINES[0], () => { b2.classList.add("show", "typing"); later(() => { b2.classList.remove("typing"); typeInto(b2, LINES[1], alarm); }, still ? 0 : 1300); }), still ? 0 : 700);
    // the warning: right after the reply, the screen flashes red and shakes, a bar shows the folder being deleted,
    // then "the folder was deleted" and the 60 minutes start running
    const al = $("#pz-alert", box), alT = $("#pz-al-t", box), alP = $("#pz-al-p", box), alBar = $("#pz-al-bar", box), scr = $(".pz-screen", box);
    function alarm() {
      if (!box.isConnected) return;
      scr.classList.add("alarm"); al.classList.add("show");
      const dur = still ? 0 : 2400, s0 = performance.now();
      (function fill() {
        if (!box.isConnected) return;
        const k = dur ? Math.min(1, (performance.now() - s0) / dur) : 1;
        alBar.style.width = `${Math.round(k * 100)}%`; alP.textContent = `${Math.round(k * 100)}%`;
        if (k < 1) { requestAnimationFrame(fill); return; }
        alT.textContent = "התיקייה נמחקה!"; alP.textContent = ""; al.classList.add("done");
        scr.classList.remove("alarm"); void scr.offsetWidth; scr.classList.add("alarm", "hit");
        t0 = Date.now(); box.classList.add("running");
        // and one more message from the chat
        const b3 = $("#pz-b3", box);
        later(() => { b3.classList.add("show", "typing"); later(() => { b3.classList.remove("typing"); typeInto(b3, [["כדי לשחזר את הקבצים יש לך 60 דק׳ לפענח את כל המנעולים של המשפחה.", ""]]); }, still ? 0 : 1200); }, still ? 0 : 700);
      })();
    }
    // the countdown: 60 minutes, in real time, the red ring empties as time runs out
    const arc = $("#pz-arc", box), tm = $("#pz-time", box), C = 2 * Math.PI * 44;
    let t0 = 0; // the countdown starts only after the folder is deleted
    arc.style.strokeDasharray = C;
    const clock = () => {
      const left = t0 ? Math.max(0, 3600 - (Date.now() - t0) / 1000) : 3600;
      tm.textContent = `${String(Math.floor(left / 60)).padStart(2, "0")}:${String(Math.floor(left % 60)).padStart(2, "0")}`;
      arc.style.strokeDashoffset = C * (1 - left / 3600);
    };
    // the sound wave
    const wave = $("#pz-wave", box), NB = 64;
    wave.innerHTML = Array.from({ length: NB }, () => "<i></i>").join("");
    const bars = $$("i", wave);
    let boost = 0;
    // the locks: each tap opens one, with a xylophone note; when all seven are open, the screen celebrates
    const NOTES = [60, 62, 64, 67, 69, 72, 76];
    const locks = $$(".pz-lock", box), hint = $("#pz-hint", box);
    let opened = 0;
    locks.forEach((b) => b.addEventListener("click", () => {
      if (b.classList.contains("open")) return;
      b.classList.add("open"); opened++; boost = 1;
      Sound.note("xylo", NOTES[Number(b.dataset.i)], { when: Sound.now() + 0.01, gain: 0.6 });
      sparks(b, 18);
      if (opened === POSTER_LOCKS) {
        hint.textContent = "כל המנעולים נפתחו! עכשיו בוחרים תחנה למטה"; hint.classList.add("win"); box.classList.add("won");
        [72, 76, 79, 84].forEach((n, q) => Sound.note("xylo", n, { when: Sound.now() + 0.15 + q * 0.1, gain: 0.55 }));
        locks.forEach((l2) => sparks(l2, 10));
        later(() => { locks.forEach((l2) => l2.classList.remove("open")); opened = 0; box.classList.remove("won"); hint.classList.remove("win"); hint.textContent = "הקישו על המנעולים"; }, 6000);
      } else hint.textContent = `נפתחו ${opened} מתוך ${POSTER_LOCKS}`;
    }));
    function sparks() {}
    let prev = performance.now(), seen = true;
    // the poster animates only while it is on the screen (phones: no work for it while scrolling the stations)
    if (window.IntersectionObserver) new IntersectionObserver((es) => { seen = es[es.length - 1].isIntersecting; }).observe(box);
    (function frame(now) {
      if (!box.isConnected) return;
      if (!seen) { prev = now; requestAnimationFrame(frame); return; }
      const dt = Math.min(0.05, (now - prev) / 1000); prev = now; const t = now / 1000;
      clock();
      boost *= Math.pow(0.15, dt);
      bars.forEach((b, q) => {
        const x = q / (NB - 1), env = Math.pow(Math.sin(Math.PI * x), 1.4);
        const v = still ? 0.5 : 0.35 + 0.35 * Math.sin(t * 5.3 + q * 0.7) * Math.sin(t * 2.1 + q * 0.23) + 0.3 * Math.sin(t * 9 + q * 1.9);
        b.style.transform = `scaleY(${Math.max(0.06, env * (0.25 + Math.abs(v) * (0.75 + boost)))})`;
      });
      requestAnimationFrame(frame);
    })(prev);
  }
  function renderHome(app) {
    const s = DATA.site;
    const words = String(s.title).split(" - ");
    app.innerHTML = `${topbar(false)}
      <main class="wrap">
        ${posterHero()}
        <h1 class="sr-only">${esc(words[0])}</h1>
        <h2 class="section-title">${esc(s.studentsHeading)}</h2>
        ${stationList(false)}
        <footer class="foot"><span class="credit">${mixed(s.credit)}</span><span class="foot-links"><a href="#/access">${esc(DATA.site.a11yLink || "הצהרת נגישות")}</a><a href="#/t">${esc(s.teacherLink)}</a></span></footer>
      </main>`;
    bindLogout(app);
    bindPoster(app);
    Sound.preload(["perc:b5-motif1-long", "vc-spic", "solo-vln", "vib", "perc:surdo", "perc:agogo-hi", "perc:agogo-lo", "perc:ride"]);
    $$(".strip button", app).forEach((b) => {
      b.addEventListener("pointerdown", () => {
        const g = b.dataset.g;
        Sound.preload(g === "takefive" ? ["piano", "vib"] : g === "pentatonic" ? ["vib"] : g === "bumblebee" ? ["solo-vln"] : g === "beethoven" ? ["perc:b5-motif1-long"] : []);
        if (SIGNATURE[g]) SIGNATURE[g](Sound.now() + 0.02);
        b.classList.add("hit");
        setTimeout(() => b.classList.remove("hit"), 140);
      });
    });
  }

  /* ---------------- accessibility statement (תקנות הנגישות 2013, ת"י 5568) ---------------- */
  function renderAccess(app) {
    const s = DATA.site;
    const tel = String(s.a11yContactPhone || "").replace(/[^\d+]/g, "");
    const contact = [
      s.a11yContactName ? `<li>שם: ${esc(s.a11yContactName)}</li>` : "",
      s.a11yContactPhone ? `<li>טלפון: <a href="tel:${esc(tel)}"><bdi>${esc(s.a11yContactPhone)}</bdi></a></li>` : "",
      s.a11yContactEmail ? `<li>דוא"ל: <a href="mailto:${esc(s.a11yContactEmail)}"><bdi>${esc(s.a11yContactEmail)}</bdi></a></li>` : ""].join("");
    app.innerHTML = `${topbar(isTeacher())}
      <main class="wrap"><article class="info a11y-page">
        <h1 class="section-title">${esc(s.a11yLink || "הצהרת נגישות")}</h1>
        <p>אנחנו רוצים שכל ילד, הורה ומורה יוכלו להשתמש באתר. האתר נבנה לפי תקנות שוויון זכויות לאנשים עם מוגבלות (התאמות נגישות לשירות), התשע"ג-2013, ולפי התקן הישראלי 5568 (המבוסס על הנחיות WCAG 2.0 ברמה AA).</p>
        <h2>מה עשינו באתר</h2>
        <ul>
          <li>האתר בעברית, מימין לשמאל, ועובד במחשב, בטלפון ובאייפד.</li>
          <li>אפשר להגדיל את הדף (זום) בלי שהתוכן ייחתך.</li>
          <li>כל הכפתורים, הקישורים והמחוונים פועלים גם במקלדת, ומסגרת זהב מסמנת איפה נמצאים.</li>
          <li>לכפתורים, למחוונים ולשדות יש שמות שקוראי מסך מקריאים.</li>
          <li>הטקסט בניגודיות מספקת מול הרקע הכהה.</li>
          <li>מי שהגדיר במכשיר "הפחתת תנועה" לא יקבל את האנימציות, הקונפטי וההבהוב.</li>
          <li>אין באתר הבהובים מהירים.</li>
        </ul>
        <h2>מה עדיין לא נגיש</h2>
        <ul>
          <li>האתר עוסק במוזיקה, ולכן רוב המשחקים מבוססים על שמיעה. לכל תחנה יש בפאנל המורה הסבר כתוב ופעילויות לכיתה שאפשר לעשות גם בלי המשחק.</li>
          <li>משחק הדבורה ומשחק הנסיעה מצוירים על המסך ואינם מתאימים לקוראי מסך. משחק הנסיעה עובד גם במקלדת (חיצים).</li>
          <li>בסרטון הפנדרו ובהקלטות המוזיקה אין דיבור, ולכן אין בהם כתוביות. מתחת לסרטון יש הסבר כתוב.</li>
        </ul>
        <h2>נתקלתם בבעיה?</h2>
        <p>נשמח לשמוע ולתקן. אפשר לפנות לרכזת הנגישות של האתר:</p>
        ${contact ? `<ul>${contact}</ul>` : ""}
        <p>הצהרה זו עודכנה בתאריך <bdi>${esc(s.a11yDate || "")}</bdi>.</p>
      </article>
      <footer class="foot"><span class="credit">${mixed(s.credit)}</span><span class="foot-links"><a href="#/">חזרה לדף הבית</a></span></footer></main>`;
    bindLogout(app);
  }

  /* ---------------- teacher gate + home ---------------- */
  function renderGate(app) {
    const s = DATA.site;
    app.innerHTML = `${topbar(false)}
      <main class="wrap"><form class="gate" id="gate">
        <h1 class="section-title">${esc(s.teacherGateTitle)}</h1>
        <p>${esc(s.teacherGateText)}</p>
        <label class="sr-only" for="code">קוד מורה</label>
        <input id="code" type="password" inputmode="text" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" required>
        <button class="btn big" type="submit">כניסה</button>
        <p class="status" id="gate-msg" hidden></p>
      </form></main>`;
    bindLogout(app);
    $("#code").focus();
    $("#gate").addEventListener("submit", (e) => {
      e.preventDefault();
      // spaces, geresh and quote marks are ignored, so "60דק", "60 דק" and "60 דק׳" all work
      const norm = (v) => String(v).replace(/[\s'"\u05F3\u05F4\u2018\u2019\u201C\u201D`]/g, "").toLowerCase();
      if (norm($("#code").value) === norm(s.teacherCode)) {
        sessionStorage.setItem(TEACHER_KEY, "1");
        route();
      } else {
        const m = $("#gate-msg");
        m.hidden = false; m.className = "status bad";
        m.textContent = "הקוד לא נכון. בדקו את הקוד ונסו שוב.";
      }
    });
  }

  function renderTeacherHome(app) {
    const s = DATA.site;
    app.innerHTML = `${topbar(true)}
      <main class="wrap">
        <section class="hero"><div class="hero-kicker"><span class="rec-dot"></span><span>${esc(DATA.site.title)}</span></div><h1><span class="gold">${esc(s.teacherGateTitle)}</span></h1><div class="hero-line" aria-hidden="true"></div><p>${esc(s.teacherIntro)}</p></section>
        ${stationList(true)}
        <p style="margin-top:22px"><a class="btn ghost" href="${esc(s.printFile)}" target="_blank" rel="noopener">${esc(s.printLabel)}</a></p>
        <footer class="foot"><span class="credit">${mixed(s.credit)}</span><span class="foot-links"><a href="#/access">${esc(DATA.site.a11yLink || "הצהרת נגישות")}</a></span></footer>
      </main>`;
    bindLogout(app);
  }

  /* ---------------- unit page ---------------- */
  function featureItem(text) {
    const i = String(text).indexOf(":");
    if (i > 0 && i < 70) return `<li><b>${esc(text.slice(0, i))}:</b>${esc(text.slice(i + 1))}</li>`;
    return `<li>${esc(text)}</li>`;
  }

  // a video section (Facebook or YouTube), embedded with the platform's own player, plus a link that always works
  function videoEmbed(url) {
    const u = String(url || "").trim();
    if (/\.(mp4|m4v|webm|mov)(\?|$)/i.test(u) && !/^https?:\/\/(www\.)?(facebook|youtube)/.test(u)) {
      const poster = u.replace(/\.[a-z0-9]+$/i, "-poster.jpg");
      return `<div class="video-frame local"><video controls playsinline preload="metadata" poster="${esc(poster)}" src="${esc(u)}"></video></div>`;
    }
    let m = u.match(/(?:youtube\.com\/(?:watch\?v=|shorts\/|embed\/)|youtu\.be\/)([\w-]{6,})/);
    // a segment only: "start=37&end=44" (or t=37) in the link plays just that part
    const st = (u.match(/[?&](?:start|t)=(\d+)/) || [])[1], en = (u.match(/[?&]end=(\d+)/) || [])[1];
    const seg = st || en ? `?${[st ? "start=" + st : "", en ? "end=" + en : ""].filter(Boolean).join("&")}&rel=0` : "";
    if (m) return `<div class="video-frame wide"><iframe src="https://www.youtube-nocookie.com/embed/${m[1]}${seg}" title="סרטון" allow="autoplay; encrypted-media; picture-in-picture" allowfullscreen loading="lazy"></iframe></div>`;
    // short "share" links cannot be embedded by Facebook, so those get only the link card
    if (/facebook\.com\/(reel|watch|[^/]+\/videos)|fb\.watch/.test(u) && !/\/share\//.test(u)) return `<div class="video-frame tall"><iframe src="https://www.facebook.com/plugins/video.php?href=${encodeURIComponent(u)}&show_text=false&width=360" title="סרטון" allow="autoplay; clipboard-write; encrypted-media; picture-in-picture; web-share" allowfullscreen loading="lazy"></iframe></div>`;
    return "";
  }
  // pandeiro guide next to Ricardo Perez's video: stroke 1 thumb (blue), 2 fingertips (green), 3 heel of the hand (red), 2 again.
  // Times (seconds in the video) taken from the beat marker inside the video itself.
  const PANDEIRO_VIDEO = "uploads/pandeiro2.mp4";
  const PANDEIRO_TIMES = [0.5, 1.267, 2.033, 2.767, 3.567, 4.3, 5.067, 5.8, 6.567, 6.967, 7.333, 7.667, 8.067, 8.467, 8.833, 9.167, 9.6, 10.0, 10.367, 10.7, 11.067, 11.467, 11.867, 12.2, 12.6, 12.967, 13.367, 13.7, 14.067, 14.467, 14.867, 15.2, 15.567, 15.933, 16.333, 16.667, 17.033, 17.433, 17.833, 18.167];
  function pandeiroGuide() {
    const jingles = Array.from({ length: 10 }, (_, k) => {
      const a = (k / 10) * Math.PI * 2 + 0.3, x = 100 + Math.cos(a) * 88, y = 100 + Math.sin(a) * 88;
      return `<rect x="${(x - 7).toFixed(1)}" y="${(y - 4).toFixed(1)}" width="14" height="8" rx="3" fill="#9a968e" transform="rotate(${(a * 180 / Math.PI + 90).toFixed(0)} ${x.toFixed(1)} ${y.toFixed(1)})"/>`;
    }).join("");
    const spot = (cx, cy, color, n, cls) => `<g class="pd-spot ${cls}"><circle cx="${cx}" cy="${cy}" r="21" fill="${color}"/><text x="${cx}" y="${cy + 8}" text-anchor="middle">${n}</text></g>`;
    // left hand traced from the video still: palm toward us under the rim, thumb (pad side, no nail) up on the skin,
    // the other fingers curled behind the frame so only their edge shows at the rim
    // left hand traced from Lior's sketch (drawn in the sketch's own coordinates, then scaled onto the drum):
    // palm toward us below the drum, thumb up on the skin, fingers curled over the bottom rim. Shaded to look real.
    const SIL = "M75 1270C110 1220 150 1160 170 1100C185 1040 195 980 225 920C255 870 300 815 340 785C360 775 382 790 377 813C370 846 345 881 323 915C313 935 306 950 306 962C330 972 420 984 498 990C506 1012 498 1046 480 1068C440 1110 395 1150 360 1200C335 1240 315 1280 305 1320L60 1320Z";
    const hand = `<g class="pd-hand" transform="rotate(26 100 100) translate(100 100) scale(0.2052) translate(-483 -515)">
      <defs>
        <linearGradient id="pdSkin" x1="0.9" y1="0" x2="0.1" y2="1"><stop offset="0" stop-color="#f3cba8"/><stop offset=".55" stop-color="#e6b089"/><stop offset="1" stop-color="#cf9470"/></linearGradient>
        <linearGradient id="pdFing" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#d79c76"/><stop offset="1" stop-color="#c4845f"/></linearGradient>
        <linearGradient id="pdNail" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#f6e2d7"/><stop offset="1" stop-color="#f0d3c4"/></linearGradient>
        <clipPath id="pdClip"><path d="${SIL}"/></clipPath>
        <filter id="pdBlur" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="14"/></filter>
        <filter id="pdSoft" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="5"/></filter>
      </defs>
      <path d="${SIL}" transform="translate(16 22)" fill="#000" opacity=".35" filter="url(#pdBlur)"/>
      <path d="${SIL}" fill="url(#pdSkin)"/>
      <g clip-path="url(#pdClip)">
        <path d="${SIL}" fill="none" stroke="#a5653f" stroke-width="40" opacity=".55" filter="url(#pdBlur)"/>
        <ellipse cx="245" cy="1030" rx="55" ry="90" fill="#f7d6b8" opacity=".7" filter="url(#pdBlur)" transform="rotate(25 245 1030)"/>
        <path d="M306 962C330 972 420 984 498 990C506 1014 496 1040 476 1052C430 1032 362 1002 314 980Z" fill="url(#pdFing)"/>
        <path d="M314 980C362 1002 430 1032 476 1052" fill="none" stroke="#9a5a37" stroke-width="10" opacity=".6" filter="url(#pdSoft)"/>
        <path d="M354 968C356 982 360 994 366 1004M406 978C408 994 412 1010 418 1024M456 986C457 1004 460 1022 464 1040" fill="none" stroke="#8d5232" stroke-width="5" stroke-linecap="round" opacity=".75"/>
        <path d="M300 975C284 1010 284 1060 300 1100" fill="none" stroke="#b0704a" stroke-width="14" opacity=".45" filter="url(#pdSoft)"/>
        <path d="M262 868C300 880 322 900 330 925" fill="none" stroke="#b77653" stroke-width="16" opacity=".4" filter="url(#pdSoft)"/>
      </g>
      <g fill="none" stroke="#9c6040" stroke-linecap="round" opacity=".55" stroke-width="4">
        <path d="M250 1000C270 985 290 978 304 975"/><path d="M292 1045C300 1080 315 1110 325 1135"/>
        <path d="M340 1012C355 1045 372 1070 390 1090"/><path d="M205 1160C235 1120 265 1085 300 1062"/>
        <path d="M268 880Q286 892 302 886"/>
      </g>
      <path transform="translate(351 816) rotate(36)" d="M-21 -8C-21 -23-12-29 0-29C12-29 21-23 21-8L21 18C21 25 17 28 11 28L-11 28C-17 28-21 25-21 18Z" fill="url(#pdNail)" stroke="#c9957a" stroke-width="2.5"/>
      <path d="${SIL}" fill="none" stroke="#7d4a2c" stroke-width="4" stroke-linejoin="round"/>
    </g>`;
    return `<div class="pd-guide" aria-label="איפה מכים על הפנדרו">
      <svg viewBox="-30 -8 240 246" role="img">
        <circle cx="100" cy="100" r="94" fill="#2a2620" stroke="#E5A93C" stroke-width="3"/>${jingles}
        <circle cx="100" cy="100" r="78" fill="#F2EEE6"/>
        ${spot(102, 98, "#d8b623", 4, "s4")}${spot(138, 62, "#2e9d55", 2, "s2")}${spot(157, 100, "#2f6fd6", 1, "s1")}${spot(132, 136, "#E0263A", 3, "s3")}
        <g aria-label="יד שמאל אוחזת בתוף, האגודל על העור">${hand}</g>
      </svg>
      <p class="pd-hold">אחזו ביד שמאל</p>
      <ol class="pd-steps"><li><b>1</b> אגודל</li><li><b>2</b> קצות האצבעות</li><li><b>3</b> עקב כף היד</li><li><b>2</b> קצות האצבעות</li></ol>
    </div>`;
  }
  function bindPandeiro(root) {
    const v = $(".video-frame.local video:not(.pd-race-video)", root), g = $(".pd-guide", root);
    const rv = $(".pd-race-video", root);
    if (!v || !g) return;
    const ORDER = ["s1", "s2", "s3", "s2"];
    // competition video is baked in advance (uploads/pandeiro2-race.mp4): 5 full 1-2-3-2 rounds looped,
    // every 10 s 5 BPM faster (80 -> 160, last stage 20 s). Playing one file straight means no seeks and no jumps.
    const RACE_LOOP = 7.5, RACE_FIRST = 6.5, BASE_BPM = 80;
    const RACE_STRIKES = PANDEIRO_TIMES.slice(8, 28).map((t) => t - RACE_FIRST);
    const stageAt = (t) => Math.min(17, Math.floor(t / 10) + 1);
    function raceIndex(t) {
      const k = stageAt(t) - 1, r = (BASE_BPM + 5 * k) / BASE_BPM;
      let src = 0; for (let i = 0; i < k; i++) src += 10 * (BASE_BPM + 5 * i) / BASE_BPM;
      const pos = ((src + (t - 10 * k) * r) % RACE_LOOP);
      let j = -1; for (let i = 0; i < RACE_STRIKES.length; i++) { if (RACE_STRIKES[i] <= pos) j = i; else break; }
      return j < 0 ? RACE_STRIKES.length - 1 : j;
    }
    let raf = 0, racing = false, stage = 0;
    function light(k) {
      const on = k < 0 ? "" : ORDER[k % 4];
      $$(".pd-spot", g).forEach((el) => el.classList.toggle("on", !!on && el.classList.contains(on)));
      $$(".pd-steps li", g).forEach((el, i) => el.classList.toggle("on", k >= 0 && i === k % 4));
    }
    function tick() {
      cancelAnimationFrame(raf);
      if (racing) {
        const t = rv.currentTime;
        light(t > 0 || !rv.paused ? raceIndex(t) : -1);
        const st = stageAt(t);
        if (st !== stage) { stage = st; showStage(st === 17 ? "השלב האחרון!" : ""); }
        if (!rv.paused) raf = requestAnimationFrame(tick);
        return;
      }
      const t = v.currentTime;
      let k = -1;
      for (let i = 0; i < PANDEIRO_TIMES.length; i++) { if (PANDEIRO_TIMES[i] <= t) k = i; else break; }
      light(k);
      if (!v.paused) raf = requestAnimationFrame(tick);
    }
    ["play", "seeked", "timeupdate"].forEach((ev) => { v.addEventListener(ev, tick); rv.addEventListener(ev, tick); });

    const raceBtn = $("#pd-race", root), stageBox = $(".pd-stage", root);
    function showStage(extra) {
      stageBox.hidden = false;
      stageBox.innerHTML = `<b>שלב ${stage}</b><span><bdi>${BASE_BPM + (stage - 1) * 5} BPM</bdi></span>${extra ? `<span>${extra}</span>` : ""}`;
      stageBox.classList.remove("pop"); void stageBox.offsetWidth; stageBox.classList.add("pop");
    }
    function stopRace(done) {
      racing = false; rv.pause(); rv.hidden = true; v.hidden = false; stageBox.hidden = !done;
      if (done) stageBox.innerHTML = `<b>כל הכבוד!</b><span>סיימתם את כל השלבים</span>`;
      raceBtn.innerHTML = `${ICON.play}<span>תחרות: כל 10 שניות מהר יותר</span>`;
      light(-1);
    }
    rv.addEventListener("ended", () => stopRace(true));
    // samba backing (the batteria from this page, baked in sync with every tempo stage) - on by default
    const RACE_SRC = { on: "uploads/pandeiro2-race-samba.mp4", off: "uploads/pandeiro2-race.mp4" };
    const backBtn = $("#pd-backing", root);
    let backing = true;
    backBtn.addEventListener("click", () => {
      backing = !backing;
      backBtn.classList.toggle("on", backing); backBtn.setAttribute("aria-pressed", backing);
      backBtn.textContent = `ליווי סמבה בתחרות: ${backing ? "פועל" : "כבוי"}`;
      const want = backing ? RACE_SRC.on : RACE_SRC.off;
      if (rv.getAttribute("src") === want) return;
      const t = rv.currentTime, playing = racing && !rv.paused;
      rv.setAttribute("src", want);
      if (racing) {
        rv.addEventListener("loadedmetadata", () => { rv.currentTime = t; if (playing) rv.play().catch(() => {}); }, { once: true });
        rv.load();
      }
    });
    raceBtn.addEventListener("click", () => {
      if (racing) { stopRace(); return; }
      v.pause(); v.hidden = true; rv.hidden = false;
      racing = true; stage = 0;
      try { rv.currentTime = 0; } catch (e) {}
      rv.play().catch(() => {}); taskDone("race");
      tick();
      raceBtn.innerHTML = `${ICON.stop}<span>עצירת התחרות</span>`;
    });
  }

  function videoSection(u) {
    if (!u.videoUrl) return "";
    if (u.videoUrl === PANDEIRO_VIDEO) return `<section class="panel video-panel"><h2>${esc(u.videoTitle || "סרטון")}</h2>${u.videoText ? `<p class="lead">${esc(u.videoText)}</p>` : ""}
      <div class="pd-wrap">${videoEmbed(u.videoUrl).replace('<video', '<div class="pd-stage" hidden></div><video class="pd-race-video" hidden playsinline preload="none" poster="uploads/pandeiro2-poster.jpg" src="uploads/pandeiro2-race-samba.mp4"></video><video')}${pandeiroGuide()}</div>
      <div class="row stretch" style="margin-top:14px"><button class="btn big" type="button" id="pd-race">${ICON.play}<span>תחרות: כל 10 שניות מהר יותר</span></button></div>
      <div class="row" style="margin-top:10px"><button class="btn ghost on" type="button" id="pd-backing" aria-pressed="true">ליווי סמבה בתחרות: פועל</button></div>
      ${u.videoCredit ? `<p class="credit-line">${bidi(u.videoCredit)}</p>` : ""}</section>`;
    return `<section class="panel video-panel"><h2>${esc(u.videoTitle || "סרטון")}</h2>${u.videoText ? `<p class="lead">${esc(u.videoText)}</p>` : ""}
      ${(() => { const e = videoEmbed(u.videoUrl); return e
        ? (/video-frame local/.test(e) ? e : `${e}<p style="margin-top:12px"><a class="btn ghost" href="${esc(u.videoUrl)}" target="_blank" rel="noopener">הסרטון לא מופיע? לצפייה ישירות</a></p>`)
        : `<a class="btn big" href="${esc(u.videoUrl)}" target="_blank" rel="noopener">${ICON.play}<span>לצפייה בסרטון</span></a>`; })()}
      ${u.videoCredit ? `<p class="credit-line">${bidi(u.videoCredit)}</p>` : ""}</section>`;
  }

  /* ---------------- the station lock: closed until the page's exercises are done ---------------- */
  // Each station has a few tasks. A game calls taskDone("key") when the child completes one.
  // When all are done the lock opens. Progress is kept until the browser is closed (sessionStorage),
  // so the next class on the same computer starts with closed locks.
  const UNIT_TASKS = {
    beethoven: [["count", "ניחשתם נכון כמה מוטיבים"], ["mood", "ניהלתם שיחה ללא מילים"], ["run", "השמעתם את הריצה"]],
    samba: [["groove", "הפעלתם את הַבָּטֶרִיָּה"], ["swing", "הפכתם רובוט לסמבה"], ["race", "התחלתם את תחרות הפנדרו"]],
    bumblebee: [["fly", "שחררתם את הדבורה"], ["tempo", "שיניתם את המהירות"], ["dist", "קירבתם או הרחקתם את הדבורה"]],
    takefive: [["tap", "מחאתם כף על הדגש"], ["drive", "סיימתם נסיעה בקצב 3+2"]],
    pentatonic: [["free", "ניגנתם חופשי"], ["echo", "עניתם נכון על שאלה"], ["ending", "המצאתם סיומת"]]
  };
  let taskDone = () => {};
  const LOCK_SVG = `<svg viewBox="0 0 24 28" aria-hidden="true"><path class="sh" d="M7 12 V8.5 a5 5 0 0 1 10 0 V12"/><rect class="bd" x="4" y="12" width="16" height="13" rx="2.5"/><path class="kh" d="M12 17 v3"/></svg>`;
  function unitLockHtml(u) {
    const tasks = UNIT_TASKS[u.gameType];
    if (!tasks) return "";
    return `<div class="u-lock" id="u-lock" role="status" aria-live="polite">
      <div class="u-lock-ic">${LOCK_SVG}</div>
      <div class="u-lock-txt"><b id="u-lock-title"></b><span class="u-lock-dots">${tasks.map(() => "<i></i>").join("")}</span></div>
    </div>`;
  }
  function bindUnitLock(app, u) {
    taskDone = () => {};
    const box = $("#u-lock", app), tasks = UNIT_TASKS[u.gameType];
    if (!box || !tasks) return;
    const KEY = "unit_lock_" + u.gameType;
    let done = [];
    try { done = JSON.parse(sessionStorage.getItem(KEY) || "[]"); } catch (e) {}
    function show(justOpened) {
      const n = tasks.filter(([k]) => done.includes(k)).length, open = n === tasks.length;
      $$(".u-lock-dots i", box).forEach((d, i) => d.classList.toggle("on", i < n)); // fills up in order, like a progress bar
      box.classList.toggle("open", open);
      $("#u-lock-title", box).textContent = open ? "המנעול נפתח!" : `המנעול נעול - ${n} מתוך ${tasks.length} משימות`;
      if (justOpened) { box.classList.remove("pop"); void box.offsetWidth; box.classList.add("pop"); }
    }
    show(false);
    taskDone = (k) => {
      if (done.includes(k) || !tasks.some(([t]) => t === k)) return;
      done.push(k);
      try { sessionStorage.setItem(KEY, JSON.stringify(done)); } catch (e) {}
      show(done.length === tasks.length);
    };
  }

  function renderUnit(app, u, teacher) {
    const back = teacher ? "#/t" : "#/";
    const info = teacher ? `
      <section class="info">
        ${u.image ? `<img class="unit-img" src="${esc(u.image)}" alt="">` : ""}
        <h2>על ${/עממי/.test(u.composer) ? "המסורת" : "המלחין"}</h2><p>${esc(u.aboutComposer)}</p>
        <h2>על היצירה</h2><p>${esc(u.aboutPiece)}</p>
        <h2>מאפיינים מוזיקליים</h2><ul>${(u.musicalFeatures || []).map(featureItem).join("")}</ul>
        <h2>פעילויות לכיתה</h2><ol>${(u.activities || []).map(featureItem).join("")}</ol>
        <h2>המשחק</h2>
      </section>` : "";
    app.innerHTML = `${topbar(teacher)}
      <main class="wrap" data-unit="${esc(u.gameType)}">
        <header class="unit-head">
          ${unitLockHtml(u)}
          <h1>${esc(teacher ? u.title : u.studentTitle || u.title)}</h1>
          <p class="who">${teacher ? "" : esc(u.title) + " - "}<bdi>${esc(u.composer)}</bdi>${/\d/.test(u.years || "") ? ` (<bdi>${esc(u.years)}</bdi>)` : ""}</p>
        </header>
        ${u.liveAudio ? `<section class="panel audio-row"><h2>${esc(DATA.site.listenTitle || "האזנה ליצירה")}</h2><audio controls preload="none" src="${esc(u.liveAudio)}" style="width:100%"></audio></section>` : ""}
        ${info}
        <div id="game"></div>
        ${videoSection(u)}
        <footer class="foot"><span class="credit">${mixed(DATA.site.credit)}</span><span class="foot-links"><a href="#/access">${esc(DATA.site.a11yLink || "הצהרת נגישות")}</a>${teacher ? "" : `<a href="#/">כל התחנות</a>`}</span></footer>
      </main>`;
    bindLogout(app);
    bindUnitLock(app, u);
    const game = GAMES[u.gameType];
    if (game) cleanup = game($("#game", app), u, teacher) || null;
    bindPandeiro(app);
    // number the activities on the page, in the order they appear
    let n = 0;
    $$("main section.panel", app).forEach((sec) => {
      const h = sec.querySelector("h2"); if (!h) return;
      n++; h.classList.add("step-h"); h.insertAdjacentHTML("afterbegin", `<span class="num">${n}</span>`);
    });
  }

  /* =====================================================================
     GAMES
     ===================================================================== */
  const GAMES = {};

  /* ---------- 1. Beethoven: emotion machine + motif counting ---------- */
  GAMES.beethoven = function (root) {
    Sound.preload(["perc:b5-motif1", "perc:b5-motif2", "perc:b5-motif1-long", "perc:mood-suspicion", "perc:mood-fight", "perc:mood-love", "perc:mood-laugh", "perc:b5-run", "perc:b5-count1", "perc:b5-count2", "perc:b5-count3", "perc:b5-count4", "perc:b5-count5", "perc:b5-count6", "perc:b5-count7", "perc:b5-count8", "perc:b5-count1b", "perc:b5-count3b"]);
    root.innerHTML = `
      <section class="panel">
        <h2>אתגר ספירת המוטיב</h2>
        <p class="lead">כמה פעמים שמעתם את המוטיב?</p>
        <button class="btn" type="button" id="count-start">${ICON.play}<span>התחילו אתגר הקשבה</span></button>
        <div class="guesses" id="guesses">
          ${[1, 2, 3, 4, 5, 6, 7, 8].map((n) => `<button class="btn ghost" type="button" data-n="${n}" disabled aria-label="${n} פעמים">${n}</button>`).join("")}
        </div>
        <p class="status" id="count-msg">מוכנים? לחצו על "התחילו אתגר הקשבה".</p>
      </section>
      <section class="panel">
        <h2>שיחה ללא מילים</h2>
        <p class="lead">בחרו רגש ונהלו דו-שיח. אסור להגיד אף מילה! מותר להשתמש רק ב"טה טה טה טם".</p>
        <div class="choice-grid" id="moods">
          <button class="choice" type="button" data-mood="suspicion"><b>חשד</b><span>שקט, מתגנב ומתוח</span></button>
          <button class="choice" type="button" data-mood="fight"><b>מריבה</b><span>חזק, מהיר וחד</span></button>
          <button class="choice" type="button" data-mood="love"><b>התאהבות</b><span>רך, איטי ועדין</span></button>
          <button class="choice" type="button" data-mood="laugh"><b>צחוק</b><span>קופצני וגבוה</span></button>
        </div>
      </section>
      <section class="panel">
        <h2>הריצה</h2>
        <p class="lead">המוטיב חוזר שוב ושוב, צפוף יותר וחזק יותר, עד שכל התזמורת מתפרצת בפורטה.</p>
        <button class="btn big" type="button" id="run">${ICON.play}<span>השמיעו את הריצה</span></button>
      </section>`;

    const dots = [];
    function light(t, idx) { atTime(t, () => { dots.forEach((d) => d.classList.remove("now")); if (idx >= 0) dots[idx].classList.add("now"); }); }

    // every sound here is cut from the orchestra recording (Barenboim), first minute of the first movement
    const HITS = [0.04, 0.25, 0.45, 0.66]; // the four notes inside a motif clip, in seconds
    function clip(key, t, o = {}) {
      const rate = o.rate || 1;
      Sound.perc(key, { when: t, gain: o.gain == null ? 1 : o.gain, rate });
      if (o.dots) { HITS.forEach((h, i) => light(t + h / rate, i)); light(t + (o.len || 1.4) / rate, -1); }
    }
    // Lior's own recordings of the motif "spoken" in four moods
    const MOODS = {
      suspicion: (t) => Sound.perc("mood-suspicion", { when: t }),
      fight: (t) => Sound.perc("mood-fight", { when: t }),
      love: (t) => Sound.perc("mood-love", { when: t }),
      laugh: (t) => Sound.perc("mood-laugh", { when: t })
    };
    $$("#moods .choice", root).forEach((b) => b.addEventListener("click", () => {
      $$("#moods .choice", root).forEach((x) => x.classList.toggle("on", x === b));
      Sound.stopAll();
      runIdle();
      MOODS[b.dataset.mood](Sound.now() + 0.05); taskDone("mood");
    }));

    // the same button plays and stops "the run"
    const runBtn = $("#run", root);
    let runTimer = 0;
    function runIdle() { clearTimeout(runTimer); runBtn.innerHTML = `${ICON.play}<span>השמיעו את הריצה</span>`; runBtn.dataset.on = ""; }
    runBtn.addEventListener("click", () => {
      $$("#moods .choice", root).forEach((x) => x.classList.remove("on"));
      Sound.stopAll();
      if (runBtn.dataset.on) { runIdle(); return; }
      clip("b5-run", Sound.now() + 0.05, { gain: 1 }); taskDone("run");
      runBtn.dataset.on = "1"; runBtn.innerHTML = `${ICON.stop}<span>עצרו את הריצה</span>`;
      clearTimeout(runTimer); runTimer = setTimeout(runIdle, 13731);
    });

    // excerpts that start exactly where a motif starts (bar 1, bar 3 or bar 6) and end only after a complete motif
    // (checked against the score): bars 1-2, 1-5, 6-9, 3-9, 1-9, 6-13, 3-13, 1-13 (+ 3-5 and 10-13 below)
    const COUNT = [{ n: 1, key: "b5-count1", len: 3.2 }, { n: 2, key: "b5-count2", len: 7.4 }, { n: 3, key: "b5-count3", len: 2.8 },
      { n: 4, key: "b5-count4", len: 6.9 }, { n: 5, key: "b5-count5", len: 10.1 }, { n: 6, key: "b5-count6", len: 5.3 },
      { n: 7, key: "b5-count7", len: 9.4 }, { n: 8, key: "b5-count8", len: 12.6 },
      // more starting points: bars 3-5 (the 2nd motif alone) and bars 10-13
      { n: 1, key: "b5-count1b", len: 4.2 }, { n: 3, key: "b5-count3b", len: 2.2 }];
    let target = 0, busy = false, lastKey = "";
    const msg = $("#count-msg", root);
    const guessBtns = $$("#guesses button", root);
    $("#count-start", root).addEventListener("click", () => {
      if (busy) return;
      busy = true;
      const opts = COUNT.filter((c) => c.key !== lastKey);
      const round = opts[rand(opts.length)];
      target = round.n; lastKey = round.key;
      guessBtns.forEach((b) => { b.disabled = true; b.classList.remove("on"); });
      msg.className = "status"; msg.textContent = "מקשיבים... ספרו בשקט.";
      Sound.stopAll();
      const t = Sound.now() + 0.1 + round.len;
      Sound.perc(round.key, { when: Sound.now() + 0.1, gain: 1 });
      atTime(t, () => { busy = false; guessBtns.forEach((b) => (b.disabled = false)); msg.textContent = "כמה פעמים שמעתם את המוטיב?"; });
    });
    guessBtns.forEach((b) => b.addEventListener("click", () => {
      const n = Number(b.dataset.n);
      guessBtns.forEach((x) => x.classList.toggle("on", x === b));
      if (n === target) { taskDone("count"); msg.className = "status good"; msg.textContent = `נכון! המוטיב הופיע ${target} פעמים.`; }
      else { msg.className = "status bad"; msg.textContent = `כמעט. הפעם המוטיב הופיע ${target} פעמים. נסו עוד סיבוב.`; }
      guessBtns.forEach((x) => (x.disabled = true));
    }));
  };

  /* ---------- 2. Samba groove lab ---------- */
  // the batteria pandeiro (mixer key stays "engine" so saved mixes keep working): recorded strokes from Ricardo Perez's video
  const PANDEIRO_HIT = ["pandeiro-thumb", "pandeiro-tips", "pandeiro-heel", "pandeiro-tips"];
  const MIX_LAYERS = [["surdo", "סורדו", 300], ["bass", "יד שמאל (בס)", 300], ["engine", "פנדרו", 150], ["agogo", "אגוגו", 150], ["harmony", "יד ימין (אקורדים)", 150]];
  const MIX_KEYS = MIX_LAYERS.map((l) => l[0]);
  // Saves the samba mix straight into content/data.json on GitHub, with the token the admin panel (Sveltia CMS)
  // keeps in this browser after "Sign In with Token". No server: the browser talks to the GitHub API directly.
  async function saveSambaMix(mix) {
    let user = null;
    try { user = JSON.parse(localStorage.getItem("sveltia-cms.user") || "null"); } catch (e) {}
    if (!user || !user.token) throw new Error("login");
    const api = "https://api.github.com/repos/60-minutes/60-minutes.github.io/contents/content/data.json";
    const headers = { Authorization: "token " + user.token, Accept: "application/vnd.github+json" };
    const r = await fetch(api + "?ref=main&t=" + Date.now(), { headers, cache: "no-store" });
    if (r.status === 401) throw new Error("login");
    if (!r.ok) throw new Error("get");
    const file = await r.json();
    const bytes = Uint8Array.from(atob(file.content.replace(/\n/g, "")), (c) => c.charCodeAt(0));
    const data = JSON.parse(new TextDecoder().decode(bytes));
    const unit = data.units.find((x) => x.id === "samba");
    if (!unit) throw new Error("get");
    unit.mix = mix;
    const out = new TextEncoder().encode(JSON.stringify(data, null, 2) + "\n");
    let bin = ""; out.forEach((b) => { bin += String.fromCharCode(b); });
    const put = await fetch(api, { method: "PUT", headers, body: JSON.stringify({ message: "מיקס הבטריה נשמר מהאתר", content: btoa(bin), sha: file.sha, branch: "main" }) });
    if (put.status === 401) throw new Error("login");
    if (!put.ok) throw new Error("put");
  }
  GAMES.samba = function (root, u, teacher) {
    Sound.preload(["perc:surdo-orig-1", "perc:surdo-orig-2", "perc:pandeiro-thumb", "perc:pandeiro-tips", "perc:pandeiro-heel", "perc:agogo-hi", "perc:agogo-lo", "piano"]);
    root.innerHTML = `
      <section class="panel">
        <h2>רובוט מול סמבה</h2>
        <p class="lead">הדליקו וכבו כל שכבה, שנו את המהירות ואת התנודה, ושמעו איך רובוט הופך לסמבה ברזילאית.</p>
        <div class="choice-grid" id="layers" style="grid-template-columns:1fr">
          <button class="choice on" type="button" data-l="surdo" aria-pressed="true"><b>1. סורדו (בס)</b><span>פעימה 1 רכה, פעימה 2 כבדה</span></button>
          <button class="choice on" type="button" data-l="shaker" aria-pressed="true"><b>2. פנדרו</b><span>אגודל, אצבעות, עקב, אצבעות (1-2-3-2)</span></button>
          <button class="choice on" type="button" data-l="agogo" aria-pressed="true"><b>3. פעמון אגוגו (פרטידו אלטו)</b><span>מקצב סינקופטי בשני צלילים</span></button>
          <button class="choice on" type="button" data-l="harmony" aria-pressed="true"><b>4. הרמוניה</b><span>פסנתר: יד שמאל בס, יד ימין אקורדים במקצב של גיטרת סמבה</span></button>
        </div>
        <details class="mixer" style="margin-top:14px">
          <summary class="btn ghost">מיקסר</summary>
          <div class="sub">
          <div class="mix-grid">${MIX_LAYERS.map(([k, name, max]) => `<label class="slider"><span class="top">${name} <span class="val" id="mx-${k}-val"></span></span>
            <input type="range" min="0" max="${max}" step="5" data-mx="${k}"></label>`).join("")}</div>
          ${teacher ? `<div class="row" style="margin-top:12px">${isAdmin() ? `<button class="btn ghost" type="button" id="mx-save">שמירת המיקס כברירת מחדל באתר</button>` : ""}
            <button class="btn ghost" type="button" id="mx-reset">חזרה למיקס השמור</button></div><p class="mx-msg" id="mx-msg" role="status"></p>` : ""}
          </div>
        </details>
        <div class="grid2" style="margin:18px 0">
          <label class="slider sub"><span class="top">תנודה (Suingue) <span class="val" id="sw-val"></span></span>
            <input type="range" id="sw" min="0" max="100" value="100">
            <span class="ends"><span>רובוט</span><span>סמבה חיה</span></span></label>
          <label class="slider sub"><span class="top">מהירות <span class="val" id="bpm-val"></span></span>
            <input type="range" id="bpm" min="70" max="150" value="107">
            <span class="ends"><span>איטי לתרגול</span><span>קרנבל</span></span></label>
        </div>
        <div class="row" style="margin-bottom:16px">
          <button class="btn ghost" type="button" id="robot">רובוט (0%)</button>
          <button class="btn ghost" type="button" id="groove">סמבה (100%)</button>
        </div>
        <div class="beats" aria-hidden="true" style="margin-bottom:16px">
          <div class="beat"><span class="n">1</span><span class="w">רך</span></div>
          <div class="beat acc"><span class="n" dir="ltr">2!</span><span class="w">כבד</span></div>
        </div>
        <button class="btn big" type="button" id="toggle">${ICON.play}<span>הפעילו את הַבָּטֶרִיָּה</span></button>
      </section>`;

    const layers = { surdo: true, shaker: true, agogo: true, harmony: true };
    // mixer: volume per layer in %, 100 = the original balance. The saved default lives in content/data.json (units[samba].mix).
    const savedMix = () => Object.assign({ surdo: 100, bass: 100, engine: 100, agogo: 100, harmony: 100 }, u && u.mix);
    const mix = savedMix();
    const mxIn = $$("[data-mx]", root);
    function mixLabels() { mxIn.forEach((el) => { $(`#mx-${el.dataset.mx}-val`, root).textContent = `${mix[el.dataset.mx]}%`; }); }
    function mixSet(m) { Object.assign(mix, m); mxIn.forEach((el) => { el.value = mix[el.dataset.mx]; }); mixLabels(); }
    mxIn.forEach((el) => el.addEventListener("input", () => { mix[el.dataset.mx] = Number(el.value); mixLabels(); }));
    mixSet(mix);
    // 0.55 = headroom: all the layers together stay under the safety limiter, so nothing gets squashed
    const g = (k) => (mix[k] / 100) * 0.55;
    if (teacher) {
      const msg = $("#mx-msg", root);
      $("#mx-reset", root).addEventListener("click", () => { mixSet(savedMix()); msg.textContent = ""; });
      if ($("#mx-save", root)) $("#mx-save", root).addEventListener("click", async () => {
        msg.textContent = "שומר...";
        const m = {}; MIX_KEYS.forEach((k) => { m[k] = mix[k]; });
        try {
          await saveSambaMix(m);
          u.mix = m;
          msg.textContent = "נשמר. בעוד דקה-שתיים כל מי שנכנס לאתר ישמע את המיקס הזה.";
        } catch (e) {
          msg.textContent = e && e.message === "login"
            ? "כדי לשמור צריך להיכנס קודם לפאנל הניהול (admin) במכשיר הזה, ואז לחזור לכאן וללחוץ שוב."
            : "השמירה לא הצליחה. בדקו את החיבור לאינטרנט ונסו שוב.";
        }
      });
    }
    const sw = $("#sw", root), bpm = $("#bpm", root);
    const swVal = $("#sw-val", root), bpmVal = $("#bpm-val", root);
    const beats = $$(".beat", root);
    let wasRobot = false; // "robot to samba" counts once the swing went down to robot and back up to samba
    function labels() {
      const v = Number(sw.value);
      if (v < 20) wasRobot = true; else if (wasRobot && v >= 80) taskDone("swing");
      swVal.textContent = `${v}% ${v < 20 ? "- רובוט ישר" : v < 60 ? "- מתחיל לזוז" : "- סמבה חיה"}`;
      bpmVal.innerHTML = `<bdi>${bpm.value} BPM</bdi>`;
    }
    sw.addEventListener("input", labels); bpm.addEventListener("input", labels); labels();
    $("#robot", root).addEventListener("click", () => { sw.value = 0; labels(); });
    $("#groove", root).addEventListener("click", () => { sw.value = 100; labels(); });
    $$("#layers .choice", root).forEach((b) => b.addEventListener("click", () => {
      layers[b.dataset.l] = !layers[b.dataset.l];
      b.classList.toggle("on", layers[b.dataset.l]);
      b.setAttribute("aria-pressed", layers[b.dataset.l]);
    }));

    // Partido alto agogo over 2 bars of 2/4 (16 sixteenths): H = high bell, L = low bell
    const HARM = [1, 4, 6, 8, 10, 13, 15];
    const HCH = [{ bass: [47, 41], notes: [62, 65, 68, 71] }, { bass: [46, 41], notes: [61, 65, 67, 70] }];
    const AGOGO = ["H", null, null, "L", null, null, "H", null, "L", null, "H", null, "L", null, "H", null];
    // Same timing and accents as Lior's original groove lab: at 0% everything is straight and even,
    // towards 100% the 2nd-4th sixteenths are pushed (0.28 / 0.455 / 0.705 of the beat) and "ta" + "mi" are accented hard.
    const loop = makeLoop((i, t) => {
      const beatDur = 60 / Number(bpm.value);
      const s = Number(sw.value) / 100;
      const sub = i % 4, beat = Math.floor(i / 4) % 2;
      const offs = [0, 0.25 + 0.03 * s, 0.5 - 0.045 * s, 0.75 - 0.045 * s];
      const when = t + (offs[sub] - sub * 0.25) * beatDur;
      if (sub === 0) {
        if (layers.surdo) Sound.perc(beat === 1 ? "surdo-orig-2" : "surdo-orig-1", { when, gain: (beat === 1 ? 1 : 0.28) * g("surdo") }); // steady 80 Hz surdo Lior approved; beat 1 soft
        atTime(when, () => beats.forEach((b, k) => b.classList.toggle("now", k === beat)));
      }
      if (layers.shaker) {
        const acc = sub === 3 ? 0.45 + 0.55 * s : sub === 0 ? 0.45 : 0.45 - 0.2 * s; // the downbeat stays soft: a loud thumb on top of the surdo made it sound harsh
        Sound.perc(PANDEIRO_HIT[sub], { when, gain: acc * g("engine") });
      }
      const bell = AGOGO[i % 16];
      if (layers.agogo && bell) Sound.perc(bell === "H" ? "agogo-hi" : "agogo-lo", { when, gain: 0.7 * g("agogo") });
      // harmony: samba guitar pattern over 4 beats (16 sixteenths). Thumb (bass) on every beat,
      // chord on sixteenths 2 | 1,3 | 1,3 | 2,4 of each beat
      // two chords, 8 beats each, as in the video: G7(b9) with the bass on B and F, then Bbm6 with the bass on Bb and F
      const h = i % 16, ch = Math.floor(i / 32) % 2 ? HCH[1] : HCH[0];
      if (layers.harmony) {
        // piano: left hand bass a little detached on every beat; right hand chords short or long like the guitar in
        // Lior's recording - a chord with the next one 2 sixteenths away is short and choked, before a 3-sixteenth gap it rings on
        if (h % 4 === 0) Sound.note("piano", h < 8 ? ch.bass[0] : ch.bass[1], { when, gain: 0.8 * g("bass"), dur: beatDur * 0.8, release: 0.06 });
        if (HARM.includes(h)) {
          const gap = (HARM[(HARM.indexOf(h) + 1) % HARM.length] - h + 16) % 16;
          const d = gap <= 2 ? beatDur * 0.2 : gap * beatDur / 4 * 0.95;
          ch.notes.forEach((n) => Sound.note("piano", n, { when, gain: 0.3 * g("harmony"), dur: d, release: 0.05 }));
        }
      }
      return beatDur / 4;
    });
    const btn = $("#toggle", root);
    btn.addEventListener("click", () => {
      if (loop.running) { loop.stop(); beats.forEach((b) => b.classList.remove("now")); btn.innerHTML = `${ICON.play}<span>הפעילו את הַבָּטֶרִיָּה</span>`; }
      else { loop.start(); taskDone("groove"); btn.innerHTML = `${ICON.stop}<span>עצרו את הַבָּטֶרִיָּה</span>`; }
    });
  };

  /* ---------- 3. Flight of the bumblebee ---------- */
  GAMES.bumblebee = function (root) {
    // the music: Lior's recording of a marimba duo playing the piece, looped. It is stored at six speeds,
    // each made in advance with a quality time-stretch, so the tempo slider changes the speed without
    // changing the pitch (only a tiny fine-tune between two stored speeds). The distance slider sets the volume.
    const BEE_RATES = [0.5, 0.65, 0.8, 1, 1.2, 1.4], BEE_SAMPLES = 609847, BEE_SR = 44100;
    const beeBufs = new Map(), beeLoading = new Map();
    let beeGain = null, beeSrc = null, beeR = 0, phase = 0, t0 = 0, speed = 0;
    const playing = { running: false };
    root.innerHTML = `
      <section class="panel">
        <h2>נצחו על הדבורה</h2>
        <p class="lead">אתם המנצחים: שלטו במהירות המעוף ובמרחק של הדבורה מהאוזן.</p>
        <canvas class="stage" id="bee" height="200" aria-label="הדבורה עפה"></canvas>
        <div class="grid2" style="margin:16px 0">
          <div class="sub">
            <label class="slider"><span class="top">מהירות (טמפו) <span class="val" id="t-val"></span></span>
              <input type="range" id="tempo" min="60" max="220" value="150">
              <span class="ends"><span>Largo</span><span>Presto</span></span></label>
            <div class="row stretch" style="margin-top:12px">
              <button class="btn ghost" type="button" id="accel">האצה (Accelerando)</button>
              <button class="btn ghost" type="button" id="rit">האטה (Ritardando)</button>
            </div>
          </div>
          <label class="slider sub"><span class="top">מרחק מהאוזן <span class="val" id="d-val"></span></span>
            <input type="range" id="dist" min="10" max="100" value="80">
            <span class="ends"><span>רחוק (פיאנו)</span><span>ליד האוזן (פורטה)</span></span></label>
        </div>
        <button class="btn big" type="button" id="fly">${ICON.play}<span>שחררו את הדבורה</span></button>
      </section>`;

    const tempo = $("#tempo", root), dist = $("#dist", root);
    function labels() {
      const v = Number(tempo.value);
      const name = v < 90 ? "Largo" : v < 130 ? "Allegro" : "Presto";
      $("#t-val", root).innerHTML = `<bdi>${v}</bdi> ${name}`;
      const d = Number(dist.value);
      $("#d-val", root).textContent = d < 40 ? "רחוק" : d < 70 ? "באמצע" : "קרוב מאוד";
    }
    tempo.addEventListener("input", labels); dist.addEventListener("input", labels); labels();

    let ramp = null;
    function rampTo(delta) {
      clearInterval(ramp);
      const target = Math.max(60, Math.min(220, Number(tempo.value) + delta));
      ramp = setInterval(() => {
        const v = Number(tempo.value);
        if (v === target) return clearInterval(ramp);
        tempo.value = v + Math.sign(target - v) * 2; labels();
      }, 60);
    }
    $("#accel", root).addEventListener("click", () => { rampTo(50); taskDone("tempo"); });
    $("#rit", root).addEventListener("click", () => { rampTo(-50); taskDone("tempo"); });
    tempo.addEventListener("change", () => taskDone("tempo")); dist.addEventListener("change", () => taskDone("dist"));

    // 150 on the slider = the recording's own speed; Largo is half speed, the top is one and a half
    const rate = () => { const v = Number(tempo.value); return v <= 150 ? 0.5 + (v - 60) / 90 * 0.5 : 1 + (v - 150) / 70 * 0.5; };
    const vol = () => 0.06 + (Number(dist.value) / 100) * 0.94;
    const nearest = (r) => BEE_RATES.reduce((a, x) => (Math.abs(x - r) < Math.abs(a - r) ? x : a));
    function loadRate(c, r) {
      if (beeBufs.has(r)) return Promise.resolve(beeBufs.get(r));
      if (!beeLoading.has(r)) {
        const url = `sounds/bee/bee-${String(Math.round(r * 100)).padStart(3, "0")}.mp3`;
        beeLoading.set(r, fetch(url).then((x) => x.arrayBuffer()).then((ab) => new Promise((ok, no) => c.decodeAudioData(ab, ok, no))).then((buf) => {
          // skip the decoder's silent padding, then loop exactly one period of the music
          const d = buf.getChannelData(0); let k = 0; while (k < d.length && Math.abs(d[k]) < 1e-4) k++;
          const start = k / buf.sampleRate, len = BEE_SAMPLES / r / BEE_SR;
          const item = { buf, start, len: Math.min(len, buf.duration - start) };
          beeBufs.set(r, item); return item;
        }).catch(() => null));
      }
      return beeLoading.get(r);
    }
    function nowPhase(c) { return (phase + (c.currentTime - t0) * speed) % 1; }
    function startAt(c, r, item, fine, ph, fade) {
      const src = c.createBufferSource(), g = c.createGain();
      src.buffer = item.buf; src.loop = true; src.loopStart = item.start; src.loopEnd = item.start + item.len;
      src.playbackRate.value = fine;
      src.connect(g); g.connect(beeGain);
      const t = c.currentTime + 0.02;
      g.gain.setValueAtTime(fade ? 0.0001 : 1, t); if (fade) g.gain.linearRampToValueAtTime(1, t + 0.08);
      src.start(t, item.start + ph * item.len);
      if (beeSrc) { const old = beeSrc; old.g.gain.setValueAtTime(1, t); old.g.gain.linearRampToValueAtTime(0.0001, t + 0.08); old.src.stop(t + 0.1); }
      beeSrc = { src, g }; beeR = r;
      phase = ph; t0 = t; speed = fine / item.len; // loops per second
    }
    let applyTimer = 0;
    function apply() {
      const c = Sound.context(); if (!c || !beeGain) return;
      beeGain.gain.setTargetAtTime(vol(), c.currentTime, 0.05);
      if (!playing.running) return;
      const want = rate(), r = nearest(want);
      if (r === beeR && beeSrc) {
        // same stored speed: fine-tune it (tiny change) and keep the phase count right
        phase = nowPhase(c); t0 = c.currentTime; const fine = want / r;
        beeSrc.src.playbackRate.setValueAtTime(fine, c.currentTime); speed = fine / beeBufs.get(r).len;
        return;
      }
      clearTimeout(applyTimer);
      applyTimer = setTimeout(() => loadRate(c, r).then((item) => {
        if (!item || !playing.running || nearest(rate()) !== r) return;
        startAt(c, r, item, rate() / r, beeSrc ? nowPhase(c) : 0, !!beeSrc);
        speed = (rate() / r) / item.len;
      }), 60);
    }
    tempo.addEventListener("input", apply); dist.addEventListener("input", apply);
    const loop = {
      get running() { return playing.running; },
      start() {
        const c = Sound.context(); if (!c) return;
        if (!beeGain) { beeGain = c.createGain(); beeGain.connect(Sound.bus()); }
        playing.running = true; beeR = 0; phase = 0; apply();
        BEE_RATES.forEach((r) => later(() => loadRate(c, r), 400)); // the other speeds, quietly in the background
      },
      stop() {
        playing.running = false; clearTimeout(applyTimer);
        if (beeSrc) { try { beeSrc.src.stop(); } catch (e) {} beeSrc = null; }
        beeR = 0;
      }
    };

    // vector bee on canvas
    const cv = $("#bee", root), cx = cv.getContext("2d");
    let x = 0.2, dir = 1, raf = 0, last = 0;
    // at most 2x sharpness (a 3x phone screen gains nothing visible and draws more than twice the pixels);
    // phones fire "resize" while scrolling (the address bar), so redraw the canvas only when its width changed
    let sizedW = 0;
    function size() { const w = cv.clientWidth; if (w === sizedW) return; sizedW = w; const r = Math.min(2, window.devicePixelRatio || 1); cv.width = Math.round(w * r); cv.height = 200 * r; cx.setTransform(r, 0, 0, r, 0, 0); }
    size(); window.addEventListener("resize", size);
    let onScreen = true;
    if (window.IntersectionObserver) new IntersectionObserver((es) => { onScreen = es[es.length - 1].isIntersecting; }).observe(cv);
    function draw(ts) {
      if (!onScreen) { last = 0; raf = requestAnimationFrame(draw); return; }
      const w = cv.clientWidth, h = 200;
      const dt = last ? Math.min(0.05, (ts - last) / 1000) : 0; last = ts;
      if (loop.running) { x += dir * dt * (Number(tempo.value) / 520); if (x > 0.92) dir = -1; if (x < 0.08) dir = 1; }
      cx.clearRect(0, 0, w, h);
      cx.strokeStyle = "rgba(229,169,60,.28)"; cx.setLineDash([4, 7]); cx.lineWidth = 2; cx.beginPath();
      for (let px = 0; px <= w; px += 8) { const py = h / 2 + Math.sin(px * 0.025) * 34; px ? cx.lineTo(px, py) : cx.moveTo(px, py); }
      cx.stroke(); cx.setLineDash([]);
      const bx = x * w, by = h / 2 + Math.sin(bx * 0.025) * 34;
      const s = 0.55 + (Number(dist.value) / 100) * 0.9;
      const flap = loop.running ? Math.sin(ts / 30) * 0.5 : 0;
      cx.save(); cx.translate(bx, by); cx.scale(dir * s, s);
      cx.fillStyle = "rgba(242,238,230,.28)";
      cx.beginPath(); cx.ellipse(-4, -20 - flap * 6, 12, 18, -0.5 + flap * 0.4, 0, Math.PI * 2); cx.fill();
      cx.beginPath(); cx.ellipse(8, -18 - flap * 6, 10, 15, 0.4 - flap * 0.4, 0, Math.PI * 2); cx.fill();
      cx.fillStyle = "#E5A93C"; cx.beginPath(); cx.ellipse(0, 0, 26, 17, 0, 0, Math.PI * 2); cx.fill();
      cx.fillStyle = "#0A0A0C";
      [-10, 2].forEach((sx) => { cx.fillRect(sx, -16, 6, 32); });
      cx.beginPath(); cx.arc(24, -2, 9, 0, Math.PI * 2); cx.fill();
      cx.beginPath(); cx.moveTo(-26, 0); cx.lineTo(-36, -3); cx.lineTo(-26, 5); cx.fill();
      cx.restore();
      raf = requestAnimationFrame(draw);
    }
    raf = requestAnimationFrame(draw);

    const btn = $("#fly", root);
    btn.addEventListener("click", () => {
      if (loop.running) { loop.stop(); btn.innerHTML = `${ICON.play}<span>שחררו את הדבורה</span>`; }
      else { loop.start(); taskDone("fly"); btn.innerHTML = `${ICON.stop}<span>עצרו את הדבורה</span>`; }
    });
    return () => { cancelAnimationFrame(raf); clearInterval(ramp); loop.stop(); window.removeEventListener("resize", size); };
  };

  /* ---------- 4. Take Five: meter machine + 3+2 dodge ---------- */
  GAMES.takefive = function (root) {
    Sound.preload(["piano", "clar", "vib", "vc-pizz", "vln-pizz", "vc-spic", "perc:count-1", "perc:count-2", "perc:count-3", "perc:count-4", "perc:count-5", "perc:ride", "perc:surdo-soft", "perc:snare-tap", "perc:claves", "perc:shaker", "perc:surdo", "perc:woodblock-lo", "perc:ride-tip", "perc:ride-bell", "perc:finger-cymbal", "perc:snare-soft1", "perc:snare-soft2", "perc:snare-accent"]);
    const KEY = "yom_muzikali_meter_phrases_v3";
    const NAME = { 5: "five", 4: "four", 3: "three" };
    const ACC = { 5: [0, 3], 4: [0, 2], 3: [0] };
    const base = {};
    [5, 4, 3].forEach((m) => {
      base[m] = ((DATA.takeFivePhrases || {})[NAME[m]] || []).map((p) => String(p.words || "").split("|").map((w) => w.trim()));
    });
    let mine = {};
    try { mine = JSON.parse(localStorage.getItem(KEY) || "{}"); } catch (e) {}
    const phrases = (m) => base[m].concat(mine[m] || []);
    const sel = { 5: 0, 4: 0, 3: 0 };
    let meter = 5, mode = "takefive", score = 0;

    root.innerHTML = `
      <section class="panel">
        <h2>משקלים במילים</h2>
        <p class="lead">סופרים עד 5 עם מנגינה אמיתית. קודם סופרים יחד תיבה אחת, ואז המוזיקה נכנסת.</p>
        <div class="step-label"><span class="num">א</span>בחרו מנגינה</div>
        <div class="seg" id="modes" role="group" aria-label="בחירת מנגינה">
          <button class="on" type="button" data-m="takefive" aria-pressed="true"><b>Take Five</b><small>המנגינה המפורסמת</small></button>
          <button type="button" data-m="tension" aria-pressed="false"><b>משימה בלתי אפשרית</b><small>מנגינת מתח</small></button>
        </div>
        <div class="step-label"><span class="num">ב</span>בחרו מהירות</div>
        <label class="slider sub"><span class="top">מהירות <span class="val" id="bpm-val"></span></span>
          <input type="range" id="bpm" min="70" max="200" value="150">
          <span class="ends"><span>איטי</span><span>מהיר</span></span></label>
        <div class="step-label"><span class="num">ג</span>הפעילו וספרו יחד<small>הפעימות המודגשות הן 1 ו-4</small></div>
        <div class="countin" id="countin" aria-live="polite" hidden></div>
        <div class="beats" id="beats" style="margin-bottom:14px"></div>
        <button class="btn big" type="button" id="toggle">${ICON.play}<span>הפעילו</span></button>
        <div class="step-label"><span class="num">ד</span>מחאו כף על הדגשים<span class="badge" style="margin-inline-start:auto">ניקוד: <span id="score">0</span></span></div>
        <button class="btn big tap" type="button" id="tap">מחאו כאן על הדגש</button>
        <div class="step-label quiet">מילים לספירה<small>לבחירה, או לכתוב משלכם</small></div>
        <div class="chips" id="phr" style="margin-bottom:12px"></div>
        <details class="sub"><summary style="cursor:pointer;font-weight:700;min-height:32px">כתיבת משפט משלכם</summary>
          <div class="syl" id="syl" style="margin-top:10px"></div></details>
      </section>
      <section class="panel">
        <h2>נסיעה בקצב 3+2</h2>
        <p class="lead">המכשולים על הכביש מגיעים בדיוק על הפעימות המודגשות, 1 ו-4. החליפו נתיב, קפצו מעל מחסום נמוך או התכופפו מתחת לשער, בדיוק על הפעימה. על כל קפיצה והתכופפות מקבלים מטבע. במחשב: ארבעת החצים. בטלפון ובאייפד: מחליקים את האצבע על המסך ימינה, שמאלה, למעלה או למטה.</p>
        <div class="row" style="justify-content:space-between;margin-bottom:10px">
          <div class="chips" id="lvl"><button class="chip on" type="button" data-d="easy">קל</button><button class="chip" type="button" data-d="med">בינוני</button><button class="chip" type="button" data-d="fast">מהיר</button></div>
          <span class="row"><span class="badge">ניקוד: <span id="d-score">0</span></span><span class="badge">מטבעות: <span id="d-coins">0</span></span><span class="badge">חיים: <span id="d-lives">3</span></span></span>
        </div>
        <canvas class="stage road3d" id="dodge" height="440" aria-label="משחק נסיעה בקצב"></canvas>
        <div class="row stretch" style="margin-top:12px">
          <button class="btn ghost" type="button" id="go-r">ימינה</button>
          <button class="btn" type="button" id="d-start">${ICON.play}<span>התחילו</span></button>
          <button class="btn ghost" type="button" id="go-l">שמאלה</button>
        </div>
        <form class="lb-form sub" id="lb-form" hidden>
          <p class="lb-title">כל הכבוד! הגעתם לשלב <b id="lb-stage"></b>. מלאו את הפרטים כדי להיכנס לטבלה:</p>
          <div class="lb-fields">
            <label>שם<input id="lb-name" type="text" maxlength="20" autocomplete="off" required></label>
            <label>כיתה<input id="lb-class" type="text" maxlength="10" autocomplete="off" placeholder="למשל ה׳2"></label>
            <label>בית ספר<input id="lb-school" type="text" maxlength="30" autocomplete="off"></label>
          </div>
          <div class="row"><button class="btn" type="submit">שמירה בטבלה</button><button class="btn ghost" type="button" id="lb-skip">בלי לשמור</button></div>
        </form>
        <div class="lb">
          <div class="row" style="justify-content:space-between;align-items:center"><h3>טבלת האלופים</h3><small class="muted">נשמרת במכשיר הזה</small></div>
          <ol id="lb-list"></ol>
        </div>
      </section>`;

    const bpm = $("#bpm", root);
    const bpmLabel = () => ($("#bpm-val", root).innerHTML = `<bdi>${bpm.value} BPM</bdi>`);
    bpm.addEventListener("input", bpmLabel); bpmLabel();

    function words() { const p = phrases(meter); return p[sel[meter]] || p[0] || Array.from({ length: meter }, (_, i) => String(i + 1)); }
    // "שו-קו-לד   ו-ניל": syllables joined inside each group of the meter (3 + 2), a gap between the groups
    function chipText(p) {
      const a = ACC[meter]; if (!a || a.length < 2) return p.join(" ");
      const groups = a.map((st, k) => p.slice(st, a[k + 1] == null ? p.length : a[k + 1]).map((w) => w.replace(/-$/, "")).join("-"));
      return groups.join("\u2003\u2003");
    }
    function renderBeats() {
      const w = words();
      $("#beats", root).innerHTML = Array.from({ length: meter }, (_, i) =>
        `${meter === 5 && i === 3 ? '<div class="beat-spacer" aria-hidden="true"></div>' : ""}<div class="beat ${ACC[meter].includes(i) ? "acc" : ""}"><span class="n">${i + 1}</span><span class="w">${esc(w[i] || "")}</span></div>`).join("");
      $("#phr", root).innerHTML = phrases(meter).map((p, i) => `<button class="chip ${i === sel[meter] ? "on" : ""}" type="button" data-i="${i}">${esc(chipText(p))}</button>`).join("");
      $$("#phr .chip", root).forEach((c) => c.addEventListener("click", () => { sel[meter] = Number(c.dataset.i); renderBeats(); }));
      $("#syl", root).innerHTML = Array.from({ length: meter }, (_, i) => `<input type="text" aria-label="פעימה ${i + 1}" placeholder="${i + 1}" value="${esc(w[i] || "")}">`).join("")
        + `<button class="btn ghost" type="button" id="add">הוספה</button>`;
      $("#add", root).addEventListener("click", () => {
        const vals = $$("#syl input", root).map((x, i) => x.value.trim() || String(i + 1));
        mine[meter] = (mine[meter] || []).concat([vals]);
        try { localStorage.setItem(KEY, JSON.stringify(mine)); } catch (e) {}
        sel[meter] = phrases(meter).length - 1; renderBeats(); toast("המשפט נוסף");
      });
      const acc = ACC[meter].map((i) => i + 1);
      $("#tap", root).textContent = acc.length > 1 ? `מחאו כאן על הדגשים (${acc.join(" ו-")})` : `מחאו כאן על הדגש (${acc[0]})`;
    }
    renderBeats();

    $$("#modes [data-m]", root).forEach((c) => c.addEventListener("click", () => {
      mode = c.dataset.m;
      $$("#modes [data-m]", root).forEach((x) => { x.classList.toggle("on", x === c); x.setAttribute("aria-pressed", String(x === c)); });
    }));

    const piano = (notes, t, g, d) => notes.forEach((n) => Sound.note("piano", n, { when: t, gain: g, dur: d, release: 0.25 }));
    const CHORDS = { C: [60, 64, 67], G: [59, 62, 67], Am: [60, 64, 69], F: [60, 65, 69] };
    const BASS = { C: 36, G: 43, Am: 45, F: 41 };
    const beatsLog = [];
    // Take Five, A section (concert Eb minor). Each note: [eighth in bar, midi, length in eighths]
    const TF_PICKUP = [[6, 58, 1], [7, 63, 1], [8, 66, 1], [9, 68, 1]];
    const TF_A = [
      [[0, 69, 1], [1, 70, 1], [2, 69, 1], [3, 68, 1], [4, 66, 2], [6, 58, 2], [8, 61, 2]],
      [[0, 63, 6], [6, 65, 0.5], [6.5, 66, 0.5], [7, 65, 0.5], [7.5, 63, 0.5], [8, 61, 2]],
      [[0, 63, 6], [6, 61, 0.5], [6.5, 63, 0.5], [7, 61, 0.5], [7.5, 58, 0.5], [8, 56, 2]],
      [[0, 58, 6]].concat(TF_PICKUP),
      [[0, 69, 1], [1, 70, 1], [2, 69, 1], [3, 68, 1], [4, 66, 2], [6, 58, 2], [8, 61, 2]],
      [[0, 63, 6], [6, 61, 0.5], [6.5, 63, 0.5], [7, 61, 0.5], [7.5, 58, 0.5], [8, 56, 2]],
      [[0, 58, 6], [6, 65, 0.5], [6.5, 66, 0.5], [7, 65, 0.5], [7.5, 63, 0.5], [8, 61, 2]],
      [[0, 63, 6]].concat(TF_PICKUP)
    ];
    // Lior's score (MuseScore, E minor), bars 13-16, looped: 4 bars of 5/4 = 20 beats.
    // Right hand: [beat from the start of bar 13, note, length in beats, gain]
    const TF_PHRASE = [
      [0, 76, 0.5, 0.7], [0.5, 79, 0.6, 0.9], [1.5, 76, 0.5, 0.7], [2, 72, 0.6, 0.75], [3, 69, 0.5, 0.65], [3.5, 71, 0.5, 0.65], [4, 72, 0.5, 0.65], [4.5, 73, 0.5, 0.65],
      [5, 74, 0.5, 0.7], [5.5, 78, 0.6, 0.9], [6.5, 74, 0.5, 0.7], [7, 71, 0.6, 0.75], [8, 67, 0.5, 0.65], [8.5, 69, 0.5, 0.65], [9, 70, 0.5, 0.65], [9.5, 71, 0.5, 0.65],
      [10, 72, 0.5, 0.7], [10.5, 76, 0.6, 0.9], [11.5, 72, 0.5, 0.7], [12, 69, 0.6, 0.75], [13, 66, 0.5, 0.65], [13.5, 67, 0.5, 0.65], [14, 69, 0.5, 0.65], [14.5, 70, 0.5, 0.65],
      [15, 71, 0.5, 0.65], [15.5, 70, 0.5, 0.65], [16, 71, 0.5, 0.65], [16.5, 72, 0.5, 0.65], [17, 74, 0.9, 0.75], [18, 74, 0.5, 0.65], [18.5, 73, 0.5, 0.65], [19, 74, 0.5, 0.65], [19.5, 75, 0.5, 0.65]
    ];
    // Left hand, per bar: [beat in the bar, notes, length in beats]
    const lh = (root, ch, b3, b4) => [[0, [root], 0.45], [0.5, ch, 0.4], [1.5, [root], 0.45], [2, ch, 0.4], [3, b3, 0.9], [4, b4, 0.45]];
    const TF_LH = [
      lh(48, [55, 64], [54], [57]),
      lh(47, [54, 62], [52], [55]),
      lh(45, [52, 60], [50], [54]),
      lh(43, [50, 59], [50, 54, 59], [55])
    ];
    // Played the way Paul Desmond plays it on the Dave Brubeck Quartet record: measured note by note
    // from Lior's recording (0:37-0:44, 168 BPM). Per score position: [timing vs the beat in beats
    // (+ = late), how long the note really sounds in beats, loudness in dB, scoop up into the note in semitones]
    const TF_PERF = {
      0: [-0.18, 0.68, -6, 0], 0.5: [0.16, 0.62, -4, 0], 1.5: [-0.11, 0.62, -8, 0], 2: [0.06, 0.48, -6.7, 0],
      3: [0.12, 0.45, -7.5, 0], 3.5: [0.07, 0.34, -5.3, 0], 4: [-0.04, 0.59, -6.9, 0], 4.5: [0.08, 0.31, -11, 0.9],
      5: [0.03, 0.68, -7, 0.15], 5.5: [0.2, 0.28, -4, 0], 6.5: [0.04, 0.34, -6.6, 0], 7: [0.04, 0.39, -3.9, 0],
      8: [0, 0.48, -4.2, 0], 8.5: [0.06, 0.48, -6.6, 0], 9: [0.06, 0.45, -1.1, 0], 9.5: [0.01, 0.48, -1, 0],
      10: [0.01, 0.59, -4.6, 0], 10.5: [0.18, 0.45, 0, 0], 11.5: [-0.2, 0.59, -5.9, 0], 12: [-0.03, 0.98, -7, 0],
      13: [-0.02, 0.39, -1.7, 0], 13.5: [0.08, 0.3, -9, 0], 14: [-0.01, 0.59, -5.2, 0.2], 14.5: [0.05, 0.45, -1.9, 0],
      15: [0, 0.62, -1.1, 0.2], 15.5: [0.11, 0.45, -6.2, 0], 16: [-0.05, 0.69, -2.7, 0.2], 16.5: [0.01, 0.45, -3.5, 0],
      17: [0.01, 0.67, -4.4, 0], 18: [-0.15, 0.7, -4, 0], 18.5: [0.08, 0.4, -6, 0], 19: [0.05, 0.45, -3.5, 0], 19.5: [0.08, 0.45, -2.5, 0]
    };
    const rnd = (a) => (Math.random() * 2 - 1) * a;
    const sw = (pos) => { const f = pos % 1; return pos - f + (f === 0.5 ? 0.58 : f); }; // the left hand's light swing
    function phraseBeat(cb, t, bd) {
      TF_PHRASE.forEach(([pos, n]) => {
        const [dev, len, db] = TF_PERF[pos];
        const at = pos + dev;
        if (Math.max(0, Math.floor(at)) !== cb) return; // the beat that schedules it
        // a tiny difference every time round the loop, like a live player
        const on = t + (at - cb + rnd(0.02)) * bd;
        // vibraphone: short notes are damped with the pedal off, longer ones are let ring a little
        const ring = len >= 0.6;
        Sound.note("vib", n, { when: on, gain: 0.85 * Math.pow(10, (db * 0.6 + rnd(0.8)) / 20), dur: Math.max(0.08, len * bd + (ring ? 0.15 : 0)), release: ring ? 0.35 : 0.07 });
      });
      const bar = Math.floor(cb / 5), beat = cb % 5;
      TF_LH[bar].forEach(([pos, notes, len]) => {
        if (pos < beat || pos >= beat + 1) return;
        notes.forEach((n) => Sound.note("piano", n, { when: t + (sw(pos) - beat) * bd + rnd(0.006), gain: (notes.length > 1 ? 0.28 : 0.48) * (1 + rnd(0.1)), dur: len * bd, release: 0.08 }));
      });
    }
    const swing = (pos) => { const f = pos % 1, w = pos - f; return w + (f === 0.5 ? 2 / 3 : f === 0.25 ? 1 / 3 : f === 0.75 ? 5 / 6 : f); };
    function melodyBeat(notes, beat, t, bd) {
      notes.forEach(([e, n, len]) => {
        const pos = e / 2;
        if (pos < beat || pos >= beat + 1) return;
        const on = t + (swing(pos) - beat) * bd;
        const dur = Math.max(0.12, (swing(pos + len / 2) - swing(pos)) * bd * 0.92);
        Sound.note("clar", n, { when: on, gain: len >= 2 ? 0.8 : 0.7, dur, release: 0.12 });
      });
    }
    // Mission Impossible, bars 1-14. Per bar: [beat in the bar, note, length in beats]
    const MI_LH = (a, b) => [[0, 55, 1.35], [1.5, 55, 1.4], [3, a, 0.75], [4, b, 0.75]];
    const MI_A = MI_LH(58, 60), MI_B = MI_LH(53, 54);
    const miHead = (n) => [[0, 82, 0.45], [0.5, 79, 0.45], [1, n, 3.85]];
    const miTail = (n) => [[0, 70, 0.45], [0.5, 67, 0.45], [1, n, 3.85]];
    const MI_RH = [[], [], [], [],
      miHead(74), miHead(73), miHead(72), [[0, 70, 0.35], [0.5, 72, 0.35]],
      [[0, 79, 1.35], [1.5, 79, 1.4], [3, 82, 0.75], [4, 84, 0.75]], [[0, 79, 1.35], [1.5, 79, 1.4], [3, 77, 0.75], [4, 78, 0.75]],
      miTail(78), miTail(77), miTail(76), [[0, 75, 0.35], [0.5, 74, 0.35]]];
    function miBeat(cb, t, bd) {
      const bar = Math.floor(cb / 5), beat = cb % 5;
      const play = (notes, hand) => notes.forEach(([pos, n, len]) => {
        if (pos < beat || pos >= beat + 1) return;
        const when = t + (pos - beat) * bd;
        if (hand === "lh") { Sound.note("piano", n, { when, gain: pos === 0 ? 0.55 : 0.45, dur: len * bd, release: 0.07 }); return; }
        // right hand on vibraphone, with the feel of the film recording Lior sent: dead straight on the grid,
        // the two pickup eighths lighter and joined into the long note, the long note struck harder and left
        // ringing under the pedal for its full length with a slow motor pulse, the short notes damped at once.
        if (len >= 3) Sound.note("vib", n, { when, gain: 0.9, dur: len * bd, release: 0.5, trem: { rate: 4.5, depth: 0.3 } });
        else if (len >= 0.7) Sound.note("vib", n, { when, gain: pos === 0 ? 0.8 : 0.72, dur: len * bd, release: 0.12 });
        else if (MI_RH[bar].length > 2) Sound.note("vib", n, { when, gain: 0.62, dur: 0.5 * bd + 0.15, release: 0.2 }); // pickup: rings into the long note
        else Sound.note("vib", n, { when, gain: 0.75, dur: len * bd, release: 0.05 }); // the two short closing notes
      });
      play(bar % 2 ? MI_B : MI_A, "lh");
      play(MI_RH[bar], "rh");
    }
    const countBox = $("#countin", root);
    const loop = makeLoop((j, t) => {
      const bd = 60 / Number(bpm.value);
      // count-in bar: 1, 2, 3... in the chosen meter
      if (j < meter) {
        const n = j + 1;
        Sound.perc("count-" + n, { when: t, gain: 1 });
        Sound.perc("claves", { when: t, gain: ACC[meter].includes(j) ? 0.75 : 0.32 }); // accents on 1 and 4, like the music
        atTime(t, () => $$("#beats .beat", root).forEach((b, k) => b.classList.toggle("now", k === j)));
        atTime(t, () => { countBox.hidden = false; countBox.textContent = n; countBox.classList.remove("pop"); void countBox.offsetWidth; countBox.classList.add("pop"); });
        if (j === meter - 1) atTime(t + bd * 0.9, () => { countBox.hidden = true; });
        return bd;
      }
      const i = j - meter;
      const beat = i % meter, bar = Math.floor(i / meter);
      const acc = ACC[meter].includes(beat);
      beatsLog.push({ t, acc }); if (beatsLog.length > 12) beatsLog.shift();
      atTime(t, () => $$("#beats .beat", root).forEach((b, k) => b.classList.toggle("now", k === beat)));
      if (mode === "takefive" && meter === 5) {
        // the left hand of the score plays the 3+2 vamp
        Sound.perc("ride", { when: t, gain: acc ? 0.26 : 0.18 });
        if (beat === 1 || beat === 3) Sound.perc("ride", { when: t + bd * 2 / 3, gain: 0.13 });
        if (acc) Sound.perc("surdo-soft", { when: t, gain: 0.45 });
        phraseBeat((bar % 4) * 5 + beat, t, bd);
      } else if (mode === "tension" && meter === 5) {
        // Mission Impossible in 5/4 (Lior's score, piano arr. Derek Feng), bars 1-14 in a loop, both hands as written
        miBeat((bar % 14) * 5 + beat, t, bd);
        // drums: the ride keeps a crisp pulse on every beat (the shaker swells in late and made the melody sound early),
        // with a "spang-a-lang" off-beat on the tip, a bell every 4 bars, soft snare ghost notes,
        // a snare accent now and then, and a small snare fill in the silent last bar that leads back to the top
        const mb = bar % 14, off = t + bd / 2;
        Sound.perc("ride", { when: t, gain: acc ? 0.26 : 0.18 });
        // the ride's extra off-beat notes change a little in every bar (beats that get an "and" after them)
        const RIDE_OFF = [[1, 4], [1, 3, 4], [0, 1, 4], [1, 2, 4], [2, 4], [1, 4], [0, 2, 3], [1, 3], [1, 4], [0, 1, 2, 4], [3, 4], [1, 2], [0, 3, 4], [1]];
        if (RIDE_OFF[mb].includes(beat)) Sound.perc("ride-tip", { when: off, gain: 0.1 + (mb % 3) * 0.02 });
        if ((beat === 0 && mb % 4 === 0) || (beat === 3 && mb % 4 === 2)) Sound.perc("ride-bell", { when: t, gain: 0.2 });
        if (acc) Sound.perc("surdo-soft", { when: t, gain: 0.4 });
        if (mb === 13) {
          if (beat >= 3) { Sound.perc(beat === 3 ? "snare-soft1" : "snare-soft2", { when: t, gain: beat === 3 ? 0.16 : 0.24 }); Sound.perc("snare-soft2", { when: off, gain: beat === 3 ? 0.2 : 0.3 }); }
        } else {
          if (beat === 2) Sound.perc(mb % 2 ? "snare-soft1" : "snare-soft2", { when: off, gain: 0.09 }); // ghost note
          if (mb % 4 === 3 && (beat === 3 || beat === 4)) Sound.perc("snare-accent", { when: beat === 3 ? t : off, gain: 0.3 });
          if (mb % 4 === 1 && beat === 1) Sound.perc("snare-accent", { when: off, gain: 0.22 });
        }
      } else if (mode === "tension") {
        const line = meter === 5 ? [55, 55, 58, 60, 55] : meter === 4 ? [55, 58, 60, 58] : [55, 58, 60];
        Sound.note("vln-pizz", line[beat], { when: t, gain: acc ? 0.75 : 0.45 });
        if (acc) Sound.note("vc-spic", 43, { when: t, gain: 0.7 });
        Sound.perc("shaker", { when: t, gain: 0.2, dur: bd * 0.3 });
      } else if (meter === 3) {
        const ch = bar % 2 ? "G" : "C";
        if (beat === 0) Sound.note("piano", BASS[ch], { when: t, gain: 0.55, dur: bd * 0.9 });
        else piano(CHORDS[ch], t, 0.3, bd * 0.6);
        if (beat === 0) Sound.perc("surdo-soft", { when: t, gain: 0.45 });
      } else {
        const prog = ["C", "G", "Am", "F"];
        const ch = prog[bar % 4];
        if (beat % 2 === 0) { piano(CHORDS[ch], t, beat === 0 ? 0.42 : 0.3, bd * 1.6); Sound.perc("surdo-soft", { when: t, gain: 0.6 }); }
        if (beat === 0) Sound.note("piano", BASS[ch], { when: t, gain: 0.5, dur: bd * 3.5, release: 0.3 });
        if (beat % 2 === 1 || meter === 5 && beat === 4) Sound.perc("snare-tap", { when: t, gain: 0.55 });
        Sound.perc("shaker", { when: t + bd / 2, gain: 0.18, dur: bd * 0.3 });
      }
      return 60 / Number(bpm.value);
    });
    const tg = $("#toggle", root);
    tg.addEventListener("click", () => {
      if (loop.running) { loop.stop(); countBox.hidden = true; $$("#beats .beat", root).forEach((b) => b.classList.remove("now")); tg.innerHTML = `${ICON.play}<span>הפעילו</span>`; }
      else { if (dloop.running) $("#d-start", root).click(); loop.start(); tg.innerHTML = `${ICON.stop}<span>עצרו</span>`; }
    });
    $("#tap", root).addEventListener("pointerdown", (e) => {
      Sound.perc("claves", { gain: 0.8 });
      if (!loop.running) return;
      const t = Sound.heard(e); // the moment of the touch, against what was heard at that moment
      let best = null;
      beatsLog.forEach((b) => { if (!best || Math.abs(b.t - t) < Math.abs(best.t - t)) best = b; });
      if (best && best.acc && Math.abs(best.t - t) < 0.17) { score += 10; $("#score", root).textContent = score; taskDone("tap"); }
    });

    /* --- road game: the Take Five melody plays, the car drives up the road,
       rows of obstacles reach the car exactly on beats 1 and 4, change lane on the beat to pass them --- */
    const cv = $("#dodge", root), cx = cv.getContext("2d");
    const H = 440, CARY = H - 62, HY = Math.round(H * 0.33), AHEAD = 4, LANES = 3; // rows appear 4 beats before they arrive
    const DIFF = { easy: { bpm: 150, block: 1 }, med: { bpm: 165, block: 2 }, fast: { bpm: 180, block: 2 } };
    let diff = "easy", running = false, rows = [], lives = 3, dscore = 0, dbeat = -1, raf = 0, over = false;
    let lane = 1, laneFrom = 1, laneT = -9, freeLast = 1, msg = "", msgT = -9, hurtT = -9, bdNow = 0.5;
    const laneLog = []; // [time, lane] of every lane change
    // stages: every 10 seconds a new stage, 5 BPM faster; every 4 stages a new scenery
    let stage = 1, shownStage = 1, bpmNow = 150, tStart = 0, stageT = -9;
    // jump over low barriers, duck under gates; each one gives a coin
    let jumpT = -9, duckT = -9, coins = 0, rowCount = 0, coinT = -9;
    // a jump or a duck lasts about two beats and holds in the air (or low) most of that time, so it is easy to clear an obstacle
    const actLen = () => Math.max(0.75, bdNow * 2);
    const actEnv = (a) => a < 0 || a >= 1 ? 0 : a < 0.18 ? Math.sin((Math.PI / 2) * a / 0.18) : a > 0.82 ? Math.sin((Math.PI / 2) * (1 - a) / 0.18) : 1;
    // drawing quality adapts to the device: at most 2x sharpness; if the game still runs slowly (an older phone),
    // it lowers the sharpness and then turns off the soft glows, so the road keeps moving smoothly with the music
    let scale = Math.min(2, window.devicePixelRatio || 1), sizedW = 0, lite = false;
    function size(force) { const w = cv.clientWidth; if (!force && w === sizedW) return; sizedW = w; cv.width = Math.round(w * scale); cv.height = Math.round(H * scale); cx.setTransform(scale, 0, 0, scale, 0, 0); }
    size(); window.addEventListener("resize", size);
    try {
      const sb = Object.getOwnPropertyDescriptor(CanvasRenderingContext2D.prototype, "shadowBlur");
      Object.defineProperty(cx, "shadowBlur", { get() { return sb.get.call(cx); }, set(v) { sb.set.call(cx, lite ? 0 : v); } });
    } catch (e) {}
    let perfN = 0, perfSum = 0, perfLast = 0;
    function watchSpeed() {
      const p = performance.now(), d = perfLast ? p - perfLast : 0; perfLast = p;
      if (!running || !d || d > 250) { perfN = perfSum = 0; return; }
      perfN++; perfSum += d;
      if (perfN < 45) return;
      const avg = perfSum / perfN; perfN = perfSum = 0;
      if (avg < 24) return;
      if (scale > 1) { scale = Math.max(1, scale - 0.5); size(true); } else lite = true;
    }
    $$("#lvl .chip", root).forEach((c) => c.addEventListener("click", () => { diff = c.dataset.d; $$("#lvl .chip", root).forEach((x) => x.classList.toggle("on", x === c)); }));
    // the time the player hears now (the speaker plays a little after the audio clock)
    const heard = (ev) => Sound.heard(ev);
    const laneAt = (t) => { let l = 1; laneLog.forEach(([tt, ll]) => { if (tt <= t) l = ll; }); return l; };

    const dloop = makeLoop((i, t) => {
      if (t >= 0 && i === 0) { stage = 1; bpmNow = DIFF[diff].bpm; tStart = t; }
      else if (t >= 0 && i % 5 === 0 && t - tStart >= stage * 10) {
        // a new stage starts on the first beat of a bar
        stage++; bpmNow += 5; const st = stage;
        atTime(t, () => { shownStage = st; stageT = heard(); });
      }
      const bd = 60 / bpmNow; bdNow = bd;
      const beat = i % 5, bar = Math.floor(i / 5), acc = beat === 0 || beat === 3;
      if (t < 0) return bd;
      rows.forEach((r) => { if (r.k === i) r.tb = t; }); // the exact time, now that this beat is scheduled
      if (bar === 0) {
        // one count-in bar, then the music comes in
        Sound.perc("count-" + (beat + 1), { when: t, gain: 1 });
        Sound.perc("claves", { when: t, gain: acc ? 0.75 : 0.32 });
      } else {
        Sound.perc("ride", { when: t, gain: acc ? 0.26 : 0.18 });
        if (beat === 1 || beat === 3) Sound.perc("ride", { when: t + bd * 2 / 3, gain: 0.13 });
        if (acc) Sound.perc("surdo-soft", { when: t, gain: 0.45 });
        phraseBeat(((bar - 1) % 4) * 5 + beat, t, bd);
      }
      atTime(t, () => { dbeat = beat; });
      // build the row that will reach the car AHEAD beats from now, so it can be seen coming
      const k = i + AHEAD, kb = k % 5;
      if (running && k >= 10 && (kb === 0 || kb === 3)) {
        // the open lane always moves, so the player has to change lane on every 1 and 4
        rowCount++;
        if (rowCount > 3 && Math.random() < 0.3) {
          // the coin sits in one lane: jump (or duck) in that lane to get it
          const coin = rand(3);
          rows.push({ k, tb: t + AHEAD * bd, type: Math.random() < 0.5 ? "jump" : "duck", lanes: [], coin, done: false, ok: false });
          freeLast = coin;
          return bd;
        }
        const others = [0, 1, 2].filter((l) => l !== freeLast);
        const free = others[rand(others.length)];
        const blocked = DIFF[diff].block === 1 ? [freeLast] : [0, 1, 2].filter((l) => l !== free);
        rows.push({ k, tb: t + AHEAD * bd, type: "lane", lanes: blocked.map((l) => ({ l, kind: rand(3) })), done: false, ok: false });
        freeLast = free;
      }
      return bd;
    });
    function steer(d, ev) {
      if (!running) return;
      const nl = Math.max(0, Math.min(LANES - 1, lane + d)); if (nl === lane) return;
      const n = heard(ev); laneFrom = lane; lane = nl; laneT = n; laneLog.push([n, nl]); if (laneLog.length > 40) laneLog.shift();
    }
    // ---- the look: a night road in perspective, lit in gold, with a camera that follows the car ----
    const stars = Array.from({ length: 70 }, () => ({ x: Math.random(), y: Math.random(), r: Math.random() * 1.2 + 0.2, tw: Math.random() * 6 }));
    const city = []; for (let x = -0.1; x < 1.1;) { const bw = 0.025 + Math.random() * 0.05; city.push({ x, w: bw, h: 0.25 + Math.random() * 0.75, lit: Array.from({ length: 10 }, () => Math.random() < 0.3) }); x += bw + 0.004; }
    const THEMES = [
      { name: "העיר בלילה", sky: ["#07070b", "#16110a", "#3a2a10"], glow: "229,169,60", ground: ["#0c0b0d", "#050506"], road: ["#141318", "#201e25"], edge: "229,169,60", lamp: "255,220,150", land: "city", stars: 1 },
      { name: "מדבר בשקיעה", sky: ["#1a0b10", "#6e2a12", "#e27a2c"], glow: "255,150,60", ground: ["#3a1d0c", "#140904"], road: ["#1e1612", "#2b211b"], edge: "255,179,71", lamp: "255,200,130", land: "dunes", stars: 0.3, fx: "dust" },
      { name: "יער מושלג", sky: ["#04080f", "#0e2030", "#3c6a80"], glow: "170,215,255", ground: ["#33414c", "#cbd8e1"], road: ["#15191f", "#232932"], edge: "200,232,255", lamp: "210,235,255", land: "pines", stars: 1, fx: "snow" },
      { name: "עיר הניאון", sky: ["#050308", "#1c0610", "#4d0c1d"], glow: "224,38,58", ground: ["#09060a", "#030203"], road: ["#0f0b11", "#19121b"], edge: "255,59,92", lamp: "255,90,120", land: "towers", stars: 0.5, fx: "grid" }
    ];
    const pines = Array.from({ length: 46 }, (_, q) => ({ x: q / 45 + (Math.random() - 0.5) * 0.02, h: 0.35 + Math.random() * 0.6 }));
    const dunes = Array.from({ length: 3 }, (_, q) => ({ a: 0.08 + q * 0.05, f: 2 + q * 1.3, ph: Math.random() * 6 }));
    const cacti = Array.from({ length: 6 }, () => ({ x: Math.random(), h: 0.25 + Math.random() * 0.3 }));
    const towers = []; for (let x = -0.05; x < 1.05;) { const bw = 0.03 + Math.random() * 0.04; towers.push({ x, w: bw, h: 0.45 + Math.random() * 0.55, c: Math.random() < 0.5 ? "255,59,92" : "243,201,119" }); x += bw + 0.02 + Math.random() * 0.03; }
    const flakes = Array.from({ length: 90 }, () => ({ x: Math.random(), y: Math.random(), r: 0.6 + Math.random() * 1.8, v: 0.15 + Math.random() * 0.3 }));
    function landscape(T, w, cam, n) {
      const sh = cam * 0.15;
      if (T.land === "city") {
        city.forEach((c) => {
          const bx = c.x * w + sh, bw = c.w * w, bh = c.h * HY * 0.42;
          cx.fillStyle = "#0b0a0e"; cx.fillRect(bx, HY - bh, bw, bh);
          cx.fillStyle = "rgba(243,201,119,.55)";
          c.lit.forEach((on, q) => { if (on) cx.fillRect(bx + 2 + (q % 2) * (bw / 2 - 1), HY - bh + 4 + Math.floor(q / 2) * 7, Math.max(1.5, bw / 2 - 4), 2.5); });
        });
      } else if (T.land === "dunes") {
        const sg = cx.createRadialGradient(w * 0.5 + sh * 0.5, HY - 6, 0, w * 0.5 + sh * 0.5, HY - 6, HY * 0.45);
        sg.addColorStop(0, "rgba(255,226,150,1)"); sg.addColorStop(0.35, "rgba(255,170,70,.9)"); sg.addColorStop(1, "rgba(255,120,40,0)");
        cx.fillStyle = sg; cx.beginPath(); cx.arc(w * 0.5 + sh * 0.5, HY - 6, HY * 0.45, 0, Math.PI * 2); cx.fill();
        dunes.forEach((d, q) => {
          cx.fillStyle = ["#5a2a12", "#3e1c0c", "#26110a"][q]; cx.beginPath(); cx.moveTo(0, HY + 1);
          for (let x = 0; x <= w; x += 8) cx.lineTo(x, HY - (d.a * HY) * (0.6 + 0.4 * Math.sin((x / w) * d.f * Math.PI + d.ph + sh * 0.01 * (q + 1))) * (1 - q * 0.25));
          cx.lineTo(w, HY + 1); cx.closePath(); cx.fill();
        });
        cx.fillStyle = "#1a0b06";
        cacti.forEach((c) => { const x = c.x * w + sh * 1.5, h = c.h * HY * 0.35; cx.fillRect(x - 2, HY - h, 4, h); cx.fillRect(x - 8, HY - h * 0.7, 6, 3); cx.fillRect(x - 8, HY - h * 0.95, 3, h * 0.28); cx.fillRect(x + 2, HY - h * 0.55, 6, 3); cx.fillRect(x + 5, HY - h * 0.8, 3, h * 0.28); });
      } else if (T.land === "pines") {
        cx.fillStyle = "#1c2d3c"; cx.beginPath(); cx.moveTo(0, HY);
        [[0, 0.3], [0.18, 0.62], [0.33, 0.38], [0.52, 0.75], [0.7, 0.42], [0.86, 0.6], [1, 0.35]].forEach(([x, h]) => cx.lineTo(x * w + sh * 0.6, HY - h * HY * 0.6));
        cx.lineTo(w, HY); cx.closePath(); cx.fill();
        cx.fillStyle = "rgba(230,242,250,.85)";
        [[0.18, 0.62], [0.52, 0.75], [0.86, 0.6]].forEach(([x, h]) => { const px = x * w + sh * 0.6, py = HY - h * HY * 0.6; cx.beginPath(); cx.moveTo(px, py); cx.lineTo(px + 14, py + 12); cx.lineTo(px - 14, py + 12); cx.closePath(); cx.fill(); });
        pines.forEach((t) => { const x = t.x * w + sh, h = t.h * HY * 0.3; cx.fillStyle = "#07120f"; cx.beginPath(); cx.moveTo(x, HY - h); cx.lineTo(x + h * 0.28, HY); cx.lineTo(x - h * 0.28, HY); cx.closePath(); cx.fill();
          cx.fillStyle = "rgba(235,245,252,.7)"; cx.beginPath(); cx.moveTo(x, HY - h); cx.lineTo(x + h * 0.09, HY - h * 0.7); cx.lineTo(x - h * 0.09, HY - h * 0.7); cx.closePath(); cx.fill(); });
      } else {
        towers.forEach((tw) => {
          const bx = tw.x * w + sh, bw = tw.w * w, bh = tw.h * HY * 0.7;
          cx.fillStyle = "#070509"; cx.fillRect(bx, HY - bh, bw, bh);
          cx.shadowColor = `rgb(${tw.c})`; cx.shadowBlur = 10; cx.strokeStyle = `rgba(${tw.c},.85)`; cx.lineWidth = 1.4;
          cx.strokeRect(bx + 0.5, HY - bh + 0.5, bw - 1, bh); cx.beginPath(); cx.moveTo(bx + bw / 2, HY - bh); cx.lineTo(bx + bw / 2, HY - bh - 10); cx.stroke();
          cx.shadowBlur = 0;
          cx.fillStyle = `rgba(${tw.c},${0.5 + 0.5 * Math.sin(n * 3 + tw.x * 20)})`; cx.fillRect(bx + 3, HY - bh + 6, bw - 6, 2);
        });
      }
    }
    let parts = [], streaks = [], shake = 0, lastAcc = -9, pop = 0, prevN = 0, tilt = 0, prevCarOff = 0;
    function burst(x, y, color, nP, sp) { for (let k = 0; k < nP; k++) { const a = Math.random() * Math.PI * 2, v = sp * (0.4 + Math.random()); parts.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v - sp * 0.5, life: 1, color }); } }
    // the start screen: on a computer the four arrow keys, on a touch screen a finger that slides in four directions
    const touchScreen = window.matchMedia && matchMedia("(pointer: coarse)").matches;
    function arrow(x, y, ang, size, color) {
      cx.save(); cx.translate(x, y); cx.rotate(ang); cx.fillStyle = color; cx.beginPath();
      cx.moveTo(0, -size * 0.5); cx.lineTo(size * 0.4, -size * 0.04); cx.lineTo(size * 0.15, -size * 0.04); cx.lineTo(size * 0.15, size * 0.46); cx.lineTo(-size * 0.15, size * 0.46); cx.lineTo(-size * 0.15, -size * 0.04); cx.lineTo(-size * 0.4, -size * 0.04); cx.closePath(); cx.fill(); cx.restore();
    }
    const DIRS = [["up", 0, 0, -1], ["right", Math.PI / 2, 1, 0], ["down", Math.PI, 0, 1], ["left", -Math.PI / 2, -1, 0]];
    // the swipe hand is drawn once onto its own small canvas, so it can fade out in one piece
    let handImg = null;
    function handSprite() {
      if (handImg) return handImg;
      const S = 3, oc = document.createElement("canvas"); oc.width = 100 * S; oc.height = 160 * S;
      const hx = oc.getContext("2d"); hx.scale(S, S); hx.translate(32, 18);
      // the hand: index finger up, the other fingers curled into the palm, thumb tucked at the side
      const rr = (x, y, ww, hh, r) => { hx.moveTo(x + r, y); hx.arcTo(x + ww, y, x + ww, y + hh, r); hx.arcTo(x + ww, y + hh, x, y + hh, r); hx.arcTo(x, y + hh, x, y, r); hx.arcTo(x, y, x + ww, y, r); hx.closePath(); };
      const hand = () => {
        hx.beginPath();
        rr(-10, -4, 20, 66, 10);          // index finger
        rr(7, 40, 18, 30, 9);             // middle, curled
        rr(22, 44, 17, 28, 8.5);          // ring, curled
        rr(36, 50, 15, 24, 7.5);          // little finger, curled
        rr(-11, 56, 62, 52, 18);          // palm
        rr(-1, 96, 46, 26, 6);            // wrist
        hx.ellipse(-12, 74, 9, 21, -0.45, 0, Math.PI * 2); // thumb
      };
      hx.shadowColor = "rgba(0,0,0,.55)"; hx.shadowBlur = 14 * S; hx.shadowOffsetY = 4 * S;
      hand(); hx.strokeStyle = "#E5A93C"; hx.lineWidth = 5; hx.lineJoin = "round"; hx.stroke();
      hx.shadowBlur = 0; hx.shadowOffsetY = 0;
      const g = hx.createLinearGradient(0, -4, 0, 122); g.addColorStop(0, "#fff6df"); g.addColorStop(1, "#f0d7a6");
      hand(); hx.fillStyle = g; hx.fill();
      // creases between the curled fingers and the nail on the index finger
      hx.strokeStyle = "rgba(160,110,40,.55)"; hx.lineWidth = 1.6;
      hx.beginPath(); hx.moveTo(23.5, 50); hx.lineTo(23.5, 66); hx.moveTo(37.5, 56); hx.lineTo(37.5, 68); hx.moveTo(9, 60); hx.lineTo(9, 70); hx.stroke();
      hx.fillStyle = "rgba(229,169,60,.28)"; hx.beginPath(); rr(-5.5, 0, 11, 14, 5.5); hx.fill();
      handImg = oc; return oc;
    }
    function controlsHelp(w) {
      cx.fillStyle = "rgba(8,8,10,.8)"; cx.fillRect(0, 0, w, H);
      cx.textAlign = "center"; cx.fillStyle = "#f3c977"; cx.font = "900 26px Heebo, sans-serif";
      cx.fillText(touchScreen ? "החליקו עם האצבע" : "השתמשו בחצים", w / 2, 70);
      const t = performance.now() / 1000, active = Math.floor(t / 0.9) % 4, ph = (t % 0.9) / 0.9;
      if (!touchScreen) {
        const k = Math.min(64, w / 7), gap = 10, cxm = w / 2, top = H / 2 - k - gap / 2 + 10;
        const key = (x, y, d) => {
          const on = DIRS[active][0] === d[0];
          cx.fillStyle = on ? "rgba(229,169,60,.35)" : "rgba(229,169,60,.12)"; cx.strokeStyle = "#E5A93C"; cx.lineWidth = 2;
          cx.beginPath(); if (cx.roundRect) cx.roundRect(x - k / 2, y, k, k, 12); else cx.rect(x - k / 2, y, k, k); cx.fill(); cx.stroke();
          arrow(x, y + k / 2, d[1], k * 0.55, "#fff1c9");
        };
        key(cxm, top, DIRS[0]);
        key(cxm - k - gap, top + k + gap, DIRS[3]); key(cxm, top + k + gap, DIRS[2]); key(cxm + k + gap, top + k + gap, DIRS[1]);
      } else {
        // four semi-transparent tracks from the middle, and a hand whose index finger slides along each of them in turn
        const c0 = w / 2, c1 = H / 2 + 22, R = 84;
        const e = R * (1 - Math.pow(1 - Math.min(1, ph * 1.5), 3)), fade = ph > 0.82 ? (1 - ph) / 0.18 : 1;
        cx.lineCap = "round";
        DIRS.forEach((d, q) => {
          cx.strokeStyle = q === active ? "rgba(229,169,60,.22)" : "rgba(229,169,60,.1)"; cx.lineWidth = 30;
          cx.beginPath(); cx.moveTo(c0, c1); cx.lineTo(c0 + d[2] * R, c1 + d[3] * R); cx.stroke();
          arrow(c0 + d[2] * (R + 34), c1 + d[3] * (R + 34), d[1], 34, q === active ? "#f3c977" : "rgba(229,169,60,.35)");
        });
        const fx = c0 + DIRS[active][2] * e, fy = c1 + DIRS[active][3] * e;
        // the part of the track the finger has already passed lights up
        cx.strokeStyle = `rgba(243,201,119,${0.45 * fade})`; cx.lineWidth = 14;
        cx.beginPath(); cx.moveTo(c0, c1); cx.lineTo(fx, fy); cx.stroke(); cx.lineCap = "butt";
        cx.save(); cx.globalAlpha = fade; cx.translate(fx, fy);
        // touch ripple under the fingertip
        const rip = (t * 1.6) % 1;
        cx.strokeStyle = `rgba(243,201,119,${0.7 * (1 - rip)})`; cx.lineWidth = 2; cx.beginPath(); cx.arc(0, 0, 10 + rip * 20, 0, Math.PI * 2); cx.stroke();
        cx.drawImage(handSprite(), -32 * 0.86, -18 * 0.86, 100 * 0.86, 160 * 0.86);
        cx.restore();
      }
    }
    // the road is drawn only while it is on the screen: scrolled away (to the clapping game above), it costs nothing
    let onScreen = true;
    if (window.IntersectionObserver) new IntersectionObserver((es) => { onScreen = es[es.length - 1].isIntersecting; }).observe(cv);
    function draw() {
      if (!onScreen && !running) { raf = requestAnimationFrame(draw); return; }
      const w = cv.clientWidth, n = heard(), bd = bdNow;
      const dt = Math.max(0, Math.min(0.05, n - prevN)) || 0.016; prevN = n; watchSpeed();
      const span = AHEAD * bd, P = (tb) => (tb - n) / span;
      // the car slides to its lane, the camera follows it part of the way
      const k = running ? Math.min(1, (n - laneT) / 0.12) : 1, ease = 1 - Math.pow(1 - k, 3);
      const carOff = (1 - laneFrom) + ((1 - lane) - (1 - laneFrom)) * ease; // +1 = right lane
      tilt += (((carOff - prevCarOff) / Math.max(dt, 0.001)) * 0.012 - tilt) * 0.25; prevCarOff = carOff;
      const RW = Math.min(w * 0.44, 210), LW = (RW * 2) / 3, VX = w / 2;
      const cam = -carOff * LW * 0.38;
      const sc = (p) => Math.exp(-1.9 * p);
      const X = (p, off) => VX + (cam + off * LW) * sc(p);
      const Y = (p) => HY + (CARY - HY) * sc(p);
      if (running) {
        rows.forEach((r) => {
          if (r.done || n < r.tb + 0.16) return;
          r.done = true;
          if (r.type !== "lane") {
            const d = (r.type === "jump" ? jumpT : duckT) - r.tb;
            if (d >= -actLen() * 0.85 && d <= 0.15 && laneAt(r.tb - 0.1) !== r.coin) {
              // cleared it in another lane: no penalty, but no coin
              r.ok = true; msg = "עברתם, בלי מטבע"; msgT = n; pop = 1;
            } else if (d >= -actLen() * 0.85 && d <= 0.15) {
              r.ok = true; r.got = true; const onBeat = Math.abs(d) < 0.12;
              coins++; coinT = n; $("#d-coins", root).textContent = coins;
              dscore += onBeat ? 2 : 1; $("#d-score", root).textContent = dscore;
              msg = onBeat ? "בדיוק על הפעימה! +מטבע" : "+מטבע"; msgT = n; pop = 1;
              Sound.perc("finger-cymbal", { gain: 0.35 });
              burst(X(0, carOff), CARY - 60, "#ffd76a", 22, 240);
            } else {
              lives--; hurtT = n; $("#d-lives", root).textContent = lives; msg = "אאוץ'"; msgT = n; pop = 1;
              shake = 14; burst(X(0, carOff), CARY - 20, "#E0263A", 26, 260);
              Sound.perc("woodblock-lo", { gain: 0.9 });
              if (lives <= 0) endGame();
            }
            return;
          }
          const at = laneAt(r.tb - 0.1), dj = jumpT - r.tb;
          // a jump also clears an obstacle in the car's lane
          const jumped = dj >= -actLen() * 0.85 && dj <= 0.15;
          if (jumped && r.lanes.some((o) => o.l === at)) {
            r.ok = true; dscore += 1; $("#d-score", root).textContent = dscore;
            msg = "קפצתם מעל!"; msgT = n; pop = 1;
            burst(X(0, carOff), CARY - 60, "#E5A93C", 12, 160);
          } else if (r.lanes.some((o) => o.l === at)) {
            lives--; hurtT = n; $("#d-lives", root).textContent = lives; msg = "אאוץ'"; msgT = n; pop = 1;
            shake = 14; burst(X(0, carOff), CARY - 20, "#E0263A", 26, 260);
            Sound.perc("woodblock-lo", { gain: 0.9 });
            if (lives <= 0) endGame();
          } else {
            r.ok = true;
            const onBeat = laneLog.some(([tt]) => tt > r.tb - 0.1 && tt < r.tb + 0.16);
            dscore += onBeat ? 2 : 1; $("#d-score", root).textContent = dscore;
            msg = onBeat ? "בדיוק על הפעימה!" : "עברתם!"; msgT = n; pop = 1;
            r.lanes.forEach((o) => burst(X(0, 1 - o.l), CARY - 14, onBeat ? "#f3c977" : "#E5A93C", onBeat ? 18 : 8, onBeat ? 220 : 140));
          }
        });
        rows = rows.filter((r) => P(r.tb) > -0.6);
      }
      if (running && dloop.grid) { const { t0, beat0 } = dloop.grid; for (let j = 0; j > -3; j--) { const b5 = (((beat0 + j) % 5) + 5) % 5; const tb = t0 + j * bd; if ((b5 === 0 || b5 === 3) && tb <= n) { lastAcc = Math.max(lastAcc, tb); break; } } }
      const pulse = running ? Math.exp(-(n - lastAcc) * 5) : 0;
      shake *= Math.pow(0.02, dt);
      cx.save();
      cx.clearRect(0, 0, w, H);
      if (shake > 0.3) cx.translate((Math.random() - 0.5) * shake, (Math.random() - 0.5) * shake);
      // the scenery changes every 4 stages
      const T = THEMES[Math.floor((shownStage - 1) / 4) % THEMES.length];
      let g = cx.createLinearGradient(0, 0, 0, HY + 4);
      g.addColorStop(0, T.sky[0]); g.addColorStop(0.7, T.sky[1]); g.addColorStop(1, T.sky[2]);
      cx.fillStyle = g; cx.fillRect(0, 0, w, HY + 2);
      stars.forEach((st) => { cx.globalAlpha = T.stars * (0.35 + 0.35 * Math.sin(n * 2 + st.tw)); cx.fillStyle = "#F2EEE6"; cx.fillRect(st.x * w, st.y * HY * 0.8, st.r, st.r); });
      cx.globalAlpha = 1;
      g = cx.createRadialGradient(VX + cam * 0.05, HY, 0, VX, HY, w * 0.6);
      g.addColorStop(0, `rgba(${T.glow},${0.3 + pulse * 0.25})`); g.addColorStop(1, `rgba(${T.glow},0)`);
      cx.fillStyle = g; cx.fillRect(0, 0, w, HY + 40);
      landscape(T, w, cam, n);
      // ground
      g = cx.createLinearGradient(0, HY, 0, H); g.addColorStop(0, T.ground[0]); g.addColorStop(1, T.ground[1]);
      cx.fillStyle = g; cx.fillRect(0, HY, w, H - HY);
      if (T.fx === "grid") {
        cx.strokeStyle = "rgba(255,59,92,.25)"; cx.lineWidth = 1;
        for (let q = -8; q <= 8; q++) { cx.beginPath(); cx.moveTo(VX + cam * 0.05, HY); cx.lineTo(VX + q * w * 0.25 + cam, H); cx.stroke(); }
        for (let q = 0; q < 10; q++) { const pp = ((q * 0.25 - (n / bd) * 0.25) % 2.5 + 2.5) % 2.5 - 0.3; const yy = HY + (CARY - HY) * Math.exp(-1.9 * pp); if (yy < H) { cx.beginPath(); cx.moveTo(0, yy); cx.lineTo(w, yy); cx.stroke(); } }
      }
      // the road surface
      const pFar = 2.2, pNear = -0.6;
      cx.beginPath(); cx.moveTo(X(pFar, -1.5), Y(pFar)); cx.lineTo(X(pFar, 1.5), Y(pFar)); cx.lineTo(X(pNear, 1.5), Y(pNear)); cx.lineTo(X(pNear, -1.5), Y(pNear)); cx.closePath();
      g = cx.createLinearGradient(0, HY, 0, H); g.addColorStop(0, T.road[0]); g.addColorStop(1, T.road[1]);
      cx.fillStyle = g; cx.fill();
      // the car's headlights light the road ahead
      cx.globalCompositeOperation = "lighter";
      g = cx.createLinearGradient(0, CARY, 0, Y(1.1));
      g.addColorStop(0, "rgba(243,201,119,.16)"); g.addColorStop(1, "rgba(243,201,119,0)");
      cx.fillStyle = g; cx.beginPath();
      cx.moveTo(X(0, carOff - 0.35), CARY - 10); cx.lineTo(X(1.1, carOff - 0.9), Y(1.1)); cx.lineTo(X(1.1, carOff + 0.9), Y(1.1)); cx.lineTo(X(0, carOff + 0.35), CARY - 10); cx.fill();
      cx.globalCompositeOperation = "source-over";
      // a quad on the road between two depths
      const quad = (p1, p2, o1, o2) => { cx.beginPath(); cx.moveTo(X(p1, o1), Y(p1)); cx.lineTo(X(p1, o2), Y(p1)); cx.lineTo(X(p2, o2), Y(p2)); cx.lineTo(X(p2, o1), Y(p2)); cx.closePath(); cx.fill(); };
      // glowing gold road edges, brighter on beats 1 and 4
      cx.shadowColor = `rgb(${T.edge})`; cx.shadowBlur = 10 + pulse * 18;
      cx.fillStyle = `rgba(${T.edge},${0.75 + pulse * 0.25})`;
      quad(pNear, pFar, -1.53, -1.47); quad(pNear, pFar, 1.47, 1.53);
      cx.shadowBlur = 0;
      if (dloop.grid && (running || over)) {
        const { t0, beat0 } = dloop.grid;
        // lane dashes rush toward the camera, two on every beat
        cx.fillStyle = "rgba(242,238,230,.5)";
        for (let j = -4; j <= AHEAD * 2 + 6; j++) {
          const pd = P(t0 + (j * bd) / 2); if (pd > pFar || pd < pNear) continue;
          const pe = pd + 0.06;
          quad(pd, pe, -0.52, -0.48); quad(pd, pe, 0.48, 0.52);
        }
        // a line across the road on every beat, glowing gold on 1 and 4, with the count beside it
        for (let j = -3; j <= AHEAD + 3; j++) {
          const tb = t0 + j * bd, pb = P(tb); if (pb > pFar || pb < pNear) continue;
          const b5 = (((beat0 + j) % 5) + 5) % 5, strong = b5 === 0 || b5 === 3;
          if (strong) { cx.shadowColor = "#E5A93C"; cx.shadowBlur = 12; cx.fillStyle = "rgba(229,169,60,.7)"; quad(pb - 0.012, pb + 0.012, -1.47, 1.47); cx.shadowBlur = 0; }
          else { cx.fillStyle = "rgba(255,255,255,.08)"; quad(pb - 0.005, pb + 0.005, -1.47, 1.47); }
          const fs = Math.max(8, 26 * sc(pb));
          cx.font = `${strong ? 800 : 500} ${fs}px Heebo, sans-serif`; cx.textAlign = "center";
          cx.fillStyle = strong ? "#f3c977" : "rgba(242,238,230,.45)";
          cx.fillText(String(b5 + 1), X(pb, 1.85), Y(pb) + fs * 0.35);
          // street lamps on both sides, one on every beat
          [-2.25, 2.25].forEach((side) => {
            const lx = X(pb, side), ly = Y(pb), ss = sc(pb), ph = 120 * ss;
            cx.strokeStyle = "rgba(90,86,80,.9)"; cx.lineWidth = Math.max(1, 3 * ss);
            cx.beginPath(); cx.moveTo(lx, ly); cx.lineTo(lx, ly - ph); cx.lineTo(lx - Math.sign(side) * 18 * ss, ly - ph); cx.stroke();
            cx.globalCompositeOperation = "lighter";
            const gg = cx.createRadialGradient(lx - Math.sign(side) * 18 * ss, ly - ph, 0, lx - Math.sign(side) * 18 * ss, ly - ph, 26 * ss + 2);
            gg.addColorStop(0, `rgba(${T.lamp},${strong ? 0.95 : 0.6})`); gg.addColorStop(1, `rgba(${T.lamp},0)`);
            cx.fillStyle = gg; cx.beginPath(); cx.arc(lx - Math.sign(side) * 18 * ss, ly - ph, 26 * ss + 2, 0, Math.PI * 2); cx.fill();
            cx.globalCompositeOperation = "source-over";
          });
        }
      }
      // speed lines from the horizon
      if (running) {
        while (streaks.length < 34) streaks.push({ a: (Math.random() < 0.5 ? -1 : 1) * (0.15 + Math.random() * 1.2), r: 20 + Math.random() * 80, v: 1.4 + Math.random() });
        cx.globalCompositeOperation = "lighter";
        streaks.forEach((st) => {
          st.r *= Math.pow(st.v * (1.6 + 1.6 * 150 / (60 / bd)), dt * 1.2);
          const ox = VX + cam * 0.2, oy = HY;
          const x1 = ox + Math.sin(st.a) * st.r, y1 = oy + Math.cos(st.a) * st.r * 0.55, x2 = ox + Math.sin(st.a) * st.r * 1.18, y2 = oy + Math.cos(st.a) * st.r * 1.18 * 0.55;
          cx.strokeStyle = `rgba(243,201,119,${Math.min(0.35, st.r / 900)})`; cx.lineWidth = 1 + st.r / 300;
          cx.beginPath(); cx.moveTo(x1, y1); cx.lineTo(x2, y2); cx.stroke();
          if (st.r > w) st.r = 20 + Math.random() * 40;
        });
        cx.globalCompositeOperation = "source-over";
      }
      // obstacles, far ones first: a traffic cone, a striped barrier, a neon block
      const items = [];
      rows.forEach((r) => { if (r.type !== "lane") items.push({ r, o: null, p: P(r.tb) }); else r.lanes.forEach((o) => items.push({ r, o, p: P(r.tb) })); });
      items.sort((a2, b2) => b2.p - a2.p).forEach(({ r, o, p }) => {
        if (p > pFar || p < -0.25) return;
        if (!o) {
          // a low barrier to jump over, or a high gate to duck under, across the whole road, with a coin
          const y0 = Y(p), ss = sc(p), xl = X(p, -1.5), xr = X(p, 1.5);
          cx.globalAlpha = r.ok ? Math.max(0, 0.5 + p * 2) : Math.min(1, (pFar - p) * 1.5);
          const coinY = r.type === "jump" ? y0 - 120 * ss : y0 - 26 * ss;
          if (r.type === "jump") {
            const bh = 22 * ss, by = y0 - bh;
            cx.save(); cx.beginPath(); cx.rect(xl, by, xr - xl, bh); cx.clip();
            cx.fillStyle = "#15130f"; cx.fillRect(xl, by, xr - xl, bh);
            cx.fillStyle = "#E5A93C";
            for (let q = 0; q < 40; q++) { const sx = xl + q * bh * 1.4; cx.beginPath(); cx.moveTo(sx, by + bh); cx.lineTo(sx + bh * 0.6, by + bh); cx.lineTo(sx + bh * 1.3, by); cx.lineTo(sx + bh * 0.7, by); cx.fill(); }
            cx.restore();
            cx.shadowColor = "#ffb347"; cx.shadowBlur = 14; cx.fillStyle = "#ffd27a"; cx.fillRect(xl, by - 2 * ss, xr - xl, 2.5 * ss + 0.5); cx.shadowBlur = 0;
          } else {
            const gh = 150 * ss, beam = 16 * ss, top = y0 - gh;
            cx.fillStyle = "#2a2622"; cx.fillRect(xl - 6 * ss, top, 7 * ss, gh); cx.fillRect(xr - 1 * ss, top, 7 * ss, gh);
            const bY = y0 - 62 * ss;
            cx.shadowColor = "#E0263A"; cx.shadowBlur = 18;
            const bgr = cx.createLinearGradient(0, bY - beam, 0, bY); bgr.addColorStop(0, "#ff6b7a"); bgr.addColorStop(1, "#9c0f1e");
            cx.fillStyle = bgr; cx.fillRect(xl - 6 * ss, bY - beam, xr - xl + 12 * ss, beam);
            cx.shadowBlur = 0;
            cx.fillStyle = "rgba(255,240,240,.8)"; cx.fillRect(xl, bY - beam + 2 * ss, xr - xl, 1.5 * ss + 0.3);
          }
          if (!r.got) {
            // the coin spins, in its own lane
            const cr = 14 * ss + 2, sq = Math.abs(Math.cos(n * 5));
            cx.shadowColor = "#ffd76a"; cx.shadowBlur = 16;
            const cgd = cx.createLinearGradient(0, coinY - cr, 0, coinY + cr); cgd.addColorStop(0, "#fff3b0"); cgd.addColorStop(0.5, "#f0b94a"); cgd.addColorStop(1, "#9a6510");
            cx.fillStyle = cgd; cx.beginPath(); cx.ellipse(X(p, 1 - r.coin), coinY, cr * (0.25 + 0.75 * sq), cr, 0, 0, Math.PI * 2); cx.fill();
            cx.shadowBlur = 0;
          }
          cx.globalAlpha = 1;
          return;
        }
        const ox = X(p, 1 - o.l), oy = Y(p), u = LW * 0.36 * sc(p);
        cx.globalAlpha = r.ok ? Math.max(0, 0.5 + p * 2) : Math.min(1, (pFar - p) * 1.5);
        cx.fillStyle = "rgba(0,0,0,.45)"; cx.beginPath(); cx.ellipse(ox, oy, u * 1.1, u * 0.25, 0, 0, Math.PI * 2); cx.fill();
        if (o.kind === 0) {
          const cg = cx.createLinearGradient(ox - u, 0, ox + u, 0); cg.addColorStop(0, "#8a2410"); cg.addColorStop(0.45, "#ff7a2a"); cg.addColorStop(1, "#a8320f");
          cx.fillStyle = cg; cx.beginPath(); cx.moveTo(ox - u * 0.12, oy - u * 1.9); cx.lineTo(ox + u * 0.12, oy - u * 1.9); cx.lineTo(ox + u * 0.7, oy - u * 0.15); cx.lineTo(ox - u * 0.7, oy - u * 0.15); cx.closePath(); cx.fill();
          cx.fillStyle = "rgba(255,255,255,.9)";
          cx.beginPath(); cx.moveTo(ox - u * 0.33, oy - u * 1.05); cx.lineTo(ox + u * 0.33, oy - u * 1.05); cx.lineTo(ox + u * 0.45, oy - u * 0.75); cx.lineTo(ox - u * 0.45, oy - u * 0.75); cx.fill();
          cx.fillStyle = "#2a1408"; cx.fillRect(ox - u * 0.85, oy - u * 0.18, u * 1.7, u * 0.18);
        } else if (o.kind === 1) {
          const bw = u * 1.7, bh = u * 0.7, by = oy - u * 1.15;
          cx.fillStyle = "#3a3630"; cx.fillRect(ox - bw * 0.42, by + bh, u * 0.12, u * 0.45); cx.fillRect(ox + bw * 0.34, by + bh, u * 0.12, u * 0.45);
          cx.save(); cx.beginPath(); cx.rect(ox - bw / 2, by, bw, bh); cx.clip();
          cx.fillStyle = "#15130f"; cx.fillRect(ox - bw / 2, by, bw, bh);
          cx.fillStyle = "#E5A93C";
          for (let q = -6; q < 8; q++) { cx.beginPath(); const sx = ox - bw / 2 + q * bh * 0.9; cx.moveTo(sx, by + bh); cx.lineTo(sx + bh * 0.45, by + bh); cx.lineTo(sx + bh * 0.45 + bh, by); cx.lineTo(sx + bh, by); cx.fill(); }
          cx.restore();
        } else {
          const sz = u * 1.2, bx = ox - sz / 2, by = oy - sz * 1.15, d = sz * 0.28;
          cx.shadowColor = "#E0263A"; cx.shadowBlur = 14;
          cx.fillStyle = "rgba(224,38,58,.22)"; cx.fillRect(bx, by, sz, sz);
          cx.strokeStyle = "#ff4d5e"; cx.lineWidth = Math.max(1, 2.2 * sc(p));
          cx.strokeRect(bx, by, sz, sz);
          cx.beginPath(); cx.moveTo(bx, by); cx.lineTo(bx + d, by - d); cx.lineTo(bx + sz + d, by - d); cx.lineTo(bx + sz, by); cx.moveTo(bx + sz + d, by - d); cx.lineTo(bx + sz + d, by + sz - d); cx.lineTo(bx + sz, by + sz); cx.stroke();
          cx.shadowBlur = 0;
        }
        cx.globalAlpha = 1;
      });
      // the car: a sports car seen from behind, glossy paint, LED light bar, wide tyres and twin exhausts.
      // it leans into each lane change and bounces lightly on 1 and 4
      {
        const aj = n - jumpT, ad = n - duckT, AL = actLen();
        const lift = running ? actEnv(aj / AL) * 95 : 0;
        const squash = running ? 1 - 0.45 * actEnv(ad / AL) : 1;
        const ccx = X(0, carOff), cw = Math.min(LW * 0.78, 118), ch = cw * 0.56, bounce = pulse * 3, cy = CARY - bounce - lift;
        const hurt = n - hurtT < 0.35;
        const P1 = hurt ? ["#ffb0b0", "#ff3b4b", "#a3121f", "#3d0509"] : ["#fff1c9", "#f0b94a", "#b07418", "#3b2405"];
        // light of the tail lamps on the road
        cx.globalCompositeOperation = "lighter";
        let lg = cx.createRadialGradient(ccx, cy + 6, 0, ccx, cy + 6, cw * 0.9);
        lg.addColorStop(0, "rgba(255,40,60,.32)"); lg.addColorStop(1, "rgba(255,40,60,0)");
        cx.fillStyle = lg; cx.beginPath(); cx.ellipse(ccx, cy + 10, cw * 0.95, ch * 0.45, 0, 0, Math.PI * 2); cx.fill();
        cx.globalCompositeOperation = "source-over";
        if (lift > 0) { cx.fillStyle = `rgba(0,0,0,${0.5 - lift / 300})`; cx.beginPath(); cx.ellipse(ccx, CARY + 2, cw * (0.6 - lift / 500), ch * 0.16, 0, 0, Math.PI * 2); cx.fill(); }
        cx.save(); cx.translate(ccx, cy); cx.scale(1 + (1 - squash) * 0.25, squash); cx.rotate(Math.max(-0.1, Math.min(0.1, -tilt)) - (lift > 0 ? 0.05 * Math.sin(Math.PI * aj / AL) : 0));
        // contact shadow
        let sg = cx.createRadialGradient(0, 2, 0, 0, 2, cw * 0.62);
        sg.addColorStop(0, "rgba(0,0,0,.8)"); sg.addColorStop(1, "rgba(0,0,0,0)");
        cx.fillStyle = sg; cx.beginPath(); cx.ellipse(0, 2, cw * 0.66, ch * 0.2, 0, 0, Math.PI * 2); cx.fill();
        // wide tyres with a tread
        [-1, 1].forEach((sd) => {
          const tx = sd * cw * 0.39, tw = cw * 0.2, th = ch * 0.42;
          const tg = cx.createLinearGradient(tx - tw / 2, 0, tx + tw / 2, 0);
          tg.addColorStop(0, "#050506"); tg.addColorStop(0.5, "#24242a"); tg.addColorStop(1, "#050506");
          cx.fillStyle = tg; cx.beginPath(); if (cx.roundRect) cx.roundRect(tx - tw / 2, -th + 2, tw, th, 4); else cx.rect(tx - tw / 2, -th + 2, tw, th); cx.fill();
          cx.strokeStyle = "rgba(255,255,255,.07)"; cx.lineWidth = 1;
          for (let q = 1; q < 5; q++) { const yy = -th + 2 + (th * q) / 5 + ((n * 40) % (th / 5)); cx.beginPath(); cx.moveTo(tx - tw / 2 + 2, yy); cx.lineTo(tx + tw / 2 - 2, yy); cx.stroke(); }
        });
        // lower body and diffuser
        cx.fillStyle = "#0d0d10"; cx.beginPath();
        cx.moveTo(-cw * 0.44, -ch * 0.06); cx.lineTo(cw * 0.44, -ch * 0.06); cx.lineTo(cw * 0.4, -ch * 0.3); cx.lineTo(-cw * 0.4, -ch * 0.3); cx.closePath(); cx.fill();
        cx.strokeStyle = "#2b2b31"; cx.lineWidth = 1.5;
        for (let q = -2; q <= 2; q++) { cx.beginPath(); cx.moveTo(q * cw * 0.07, -ch * 0.07); cx.lineTo(q * cw * 0.065, -ch * 0.24); cx.stroke(); }
        // twin exhausts with a glow
        [-1, 1].forEach((sd) => {
          const ex = sd * cw * 0.27, ey = -ch * 0.15;
          cx.fillStyle = "#6b6b72"; cx.beginPath(); cx.ellipse(ex, ey, cw * 0.045, ch * 0.055, 0, 0, Math.PI * 2); cx.fill();
          cx.fillStyle = "#0a0a0b"; cx.beginPath(); cx.ellipse(ex, ey, cw * 0.03, ch * 0.037, 0, 0, Math.PI * 2); cx.fill();
          cx.globalCompositeOperation = "lighter";
          const xg = cx.createRadialGradient(ex, ey, 0, ex, ey, cw * 0.09); xg.addColorStop(0, `rgba(255,140,60,${0.35 + pulse * 0.4})`); xg.addColorStop(1, "rgba(255,90,40,0)");
          cx.fillStyle = xg; cx.beginPath(); cx.arc(ex, ey, cw * 0.09, 0, Math.PI * 2); cx.fill();
          cx.globalCompositeOperation = "source-over";
        });
        // main body: wide rear haunches, glossy paint
        let bg = cx.createLinearGradient(0, -ch * 1.05, 0, -ch * 0.25);
        bg.addColorStop(0, P1[0]); bg.addColorStop(0.35, P1[1]); bg.addColorStop(0.75, P1[2]); bg.addColorStop(1, P1[3]);
        cx.fillStyle = bg; cx.beginPath();
        cx.moveTo(-cw * 0.5, -ch * 0.3);
        cx.bezierCurveTo(-cw * 0.53, -ch * 0.55, -cw * 0.52, -ch * 0.72, -cw * 0.44, -ch * 0.8);
        cx.bezierCurveTo(-cw * 0.36, -ch * 0.86, -cw * 0.3, -ch * 0.84, -cw * 0.25, -ch * 0.86);
        cx.lineTo(cw * 0.25, -ch * 0.86);
        cx.bezierCurveTo(cw * 0.3, -ch * 0.84, cw * 0.36, -ch * 0.86, cw * 0.44, -ch * 0.8);
        cx.bezierCurveTo(cw * 0.52, -ch * 0.72, cw * 0.53, -ch * 0.55, cw * 0.5, -ch * 0.3);
        cx.closePath(); cx.fill();
        // side shading so the body looks round
        const sh = cx.createLinearGradient(-cw * 0.5, 0, cw * 0.5, 0);
        sh.addColorStop(0, "rgba(0,0,0,.45)"); sh.addColorStop(0.18, "rgba(0,0,0,0)"); sh.addColorStop(0.82, "rgba(0,0,0,0)"); sh.addColorStop(1, "rgba(0,0,0,.45)");
        cx.fillStyle = sh; cx.fill();
        // cabin with a sloping roof
        let cg2 = cx.createLinearGradient(0, -ch * 1.42, 0, -ch * 0.86);
        cg2.addColorStop(0, P1[1]); cg2.addColorStop(1, P1[2]);
        cx.fillStyle = cg2; cx.beginPath();
        cx.moveTo(-cw * 0.3, -ch * 0.86); cx.bezierCurveTo(-cw * 0.28, -ch * 1.12, -cw * 0.24, -ch * 1.36, -cw * 0.16, -ch * 1.4);
        cx.lineTo(cw * 0.16, -ch * 1.4); cx.bezierCurveTo(cw * 0.24, -ch * 1.36, cw * 0.28, -ch * 1.12, cw * 0.3, -ch * 0.86); cx.closePath(); cx.fill();
        // rear window with the city reflected in it
        const wg = cx.createLinearGradient(-cw * 0.24, -ch * 1.32, cw * 0.24, -ch * 0.92);
        wg.addColorStop(0, "#101118"); wg.addColorStop(0.42, "#2c3142"); wg.addColorStop(0.47, "#6a6f86"); wg.addColorStop(0.52, "#1a1c26"); wg.addColorStop(1, "#08090d");
        cx.fillStyle = wg; cx.beginPath();
        cx.moveTo(-cw * 0.25, -ch * 0.92); cx.bezierCurveTo(-cw * 0.23, -ch * 1.1, -cw * 0.2, -ch * 1.28, -cw * 0.13, -ch * 1.32);
        cx.lineTo(cw * 0.13, -ch * 1.32); cx.bezierCurveTo(cw * 0.2, -ch * 1.28, cw * 0.23, -ch * 1.1, cw * 0.25, -ch * 0.92); cx.closePath(); cx.fill();
        // side mirrors
        [-1, 1].forEach((sd) => { cx.fillStyle = P1[2]; cx.beginPath(); cx.ellipse(sd * cw * 0.36, -ch * 1.0, cw * 0.06, ch * 0.05, sd * 0.3, 0, Math.PI * 2); cx.fill(); });
        // ducktail spoiler
        cx.fillStyle = "#121214"; cx.beginPath();
        cx.moveTo(-cw * 0.42, -ch * 0.82); cx.lineTo(cw * 0.42, -ch * 0.82); cx.lineTo(cw * 0.46, -ch * 0.9); cx.lineTo(-cw * 0.46, -ch * 0.9); cx.closePath(); cx.fill();
        // full-width LED light bar with glowing tail lamps
        cx.shadowColor = "#ff2a3a"; cx.shadowBlur = 18 + pulse * 10;
        cx.fillStyle = "#ff3347"; cx.fillRect(-cw * 0.44, -ch * 0.66, cw * 0.88, ch * 0.035);
        cx.fillStyle = "#ff4a5c";
        cx.beginPath(); cx.moveTo(-cw * 0.47, -ch * 0.62); cx.lineTo(-cw * 0.27, -ch * 0.62); cx.lineTo(-cw * 0.3, -ch * 0.72); cx.lineTo(-cw * 0.46, -ch * 0.72); cx.closePath(); cx.fill();
        cx.beginPath(); cx.moveTo(cw * 0.47, -ch * 0.62); cx.lineTo(cw * 0.27, -ch * 0.62); cx.lineTo(cw * 0.3, -ch * 0.72); cx.lineTo(cw * 0.46, -ch * 0.72); cx.closePath(); cx.fill();
        cx.shadowBlur = 0;
        cx.fillStyle = "rgba(255,230,230,.85)"; cx.fillRect(-cw * 0.44, -ch * 0.655, cw * 0.88, ch * 0.012);
        // number plate
        cx.fillStyle = "#f2eee6"; cx.beginPath(); if (cx.roundRect) cx.roundRect(-cw * 0.13, -ch * 0.47, cw * 0.26, ch * 0.13, 2); else cx.rect(-cw * 0.13, -ch * 0.47, cw * 0.26, ch * 0.13); cx.fill();
        cx.fillStyle = "#1a1206"; cx.font = `800 ${Math.max(7, ch * 0.1)}px Heebo, sans-serif`; cx.textAlign = "center";
        cx.fillText("3+2", 0, -ch * 0.37);
        // a bright highlight line along the shoulders
        const hl = cx.createLinearGradient(-cw * 0.45, 0, cw * 0.45, 0);
        hl.addColorStop(0, "rgba(255,255,255,0)"); hl.addColorStop(0.3, "rgba(255,255,255,.75)"); hl.addColorStop(0.6, "rgba(255,255,255,.25)"); hl.addColorStop(1, "rgba(255,255,255,0)");
        cx.strokeStyle = hl; cx.lineWidth = 1.6; cx.beginPath(); cx.moveTo(-cw * 0.44, -ch * 0.79); cx.bezierCurveTo(-cw * 0.2, -ch * 0.85, cw * 0.2, -ch * 0.85, cw * 0.44, -ch * 0.79); cx.stroke();
        cx.restore();
      }
      // sparks
      cx.globalCompositeOperation = "lighter";
      parts = parts.filter((q) => (q.life -= dt * 1.6) > 0);
      parts.forEach((q) => { q.x += q.vx * dt; q.y += q.vy * dt; q.vy += 520 * dt; cx.globalAlpha = q.life; cx.fillStyle = q.color; cx.fillRect(q.x - 1.5, q.y - 1.5, 3, 3); });
      cx.globalAlpha = 1; cx.globalCompositeOperation = "source-over";
      // a red flash when the car is hit
      if (n - hurtT < 0.4) { cx.fillStyle = `rgba(224,38,58,${0.35 * (1 - (n - hurtT) / 0.4)})`; cx.fillRect(0, 0, w, H); }
      cx.restore();
      // snow or desert dust in front of everything
      if (T.fx === "snow" || T.fx === "dust") {
        cx.fillStyle = T.fx === "snow" ? "rgba(240,248,255,.85)" : "rgba(255,200,140,.35)";
        flakes.forEach((f) => {
          if (T.fx === "snow") { f.y += f.v * dt * 0.9; f.x += Math.sin(n + f.r * 3) * 0.0006; } else { f.x -= f.v * dt * 1.6; f.y += Math.sin(n * 2 + f.r) * 0.0005; }
          if (f.y > 1) f.y -= 1; if (f.x < 0) f.x += 1; if (f.x > 1) f.x -= 1;
          cx.beginPath(); cx.arc(f.x * w, f.y * H, f.r, 0, Math.PI * 2); cx.fill();
        });
      }
      // stage and tempo, top right
      if (running || over) {
        cx.textAlign = "right"; cx.fillStyle = "#f3c977"; cx.font = "800 16px Heebo, sans-serif";
        cx.fillText(`שלב ${shownStage}`, w - 12, 24);
        cx.fillStyle = "rgba(242,238,230,.7)"; cx.font = "500 12px Heebo, sans-serif";
        cx.fillText(`${DIFF[diff].bpm + (shownStage - 1) * 5} BPM`, w - 12, 41);
        const cp = 1 + Math.max(0, 0.6 - (n - coinT) * 2);
        cx.save(); cx.translate(w - 20, 62); cx.scale(cp, cp);
        cx.shadowColor = "#ffd76a"; cx.shadowBlur = 10; cx.fillStyle = "#f0b94a"; cx.beginPath(); cx.arc(0, 0, 8, 0, Math.PI * 2); cx.fill(); cx.shadowBlur = 0;
        cx.restore();
        cx.fillStyle = "#fff1c9"; cx.font = "800 15px Heebo, sans-serif"; cx.fillText(String(coins), w - 34, 67);
      }
      // a banner when a new stage starts, and a flash when the scenery changes
      const sinceStage = n - stageT;
      if (running && sinceStage >= 0 && sinceStage < 1.8) {
        const newLand = (shownStage - 1) % 4 === 0;
        if (newLand && sinceStage < 0.5) { cx.fillStyle = `rgba(255,246,226,${0.55 * (1 - sinceStage / 0.5)})`; cx.fillRect(0, 0, w, H); }
        const inA = Math.min(1, sinceStage / 0.25), outA = Math.min(1, (1.8 - sinceStage) / 0.4), al = Math.min(inA, outA);
        cx.save(); cx.globalAlpha = al; cx.textAlign = "center";
        cx.fillStyle = "rgba(10,10,12,.55)"; cx.fillRect(0, H * 0.4 - 40, w, newLand ? 92 : 70);
        cx.shadowColor = "#E5A93C"; cx.shadowBlur = 20; cx.fillStyle = "#fff6e2";
        cx.font = `900 ${30 + (1 - inA) * 14}px Heebo, sans-serif`; cx.fillText(`שלב ${shownStage}`, w / 2, H * 0.4);
        cx.shadowBlur = 0; cx.fillStyle = "#f3c977"; cx.font = "700 15px Heebo, sans-serif";
        cx.fillText(`מהירות ${DIFF[diff].bpm + (shownStage - 1) * 5}`, w / 2, H * 0.4 + 22);
        if (newLand) { cx.fillStyle = "#F2EEE6"; cx.font = "700 17px Heebo, sans-serif"; cx.fillText(T.name, w / 2, H * 0.4 + 44); }
        cx.restore();
      }
      // beat strip: 3+2, first beat on the right
      for (let i = 0; i < 5; i++) {
        const bx = w / 2 + 60 - i * 30 - (i >= 3 ? 12 : 0);
        cx.beginPath(); cx.arc(bx, 18, dbeat === i && running ? 9 : 6, 0, Math.PI * 2);
        cx.fillStyle = dbeat === i && running ? "#E5A93C" : (i === 0 || i === 3) ? "rgba(229,169,60,.45)" : "rgba(255,255,255,.18)"; cx.fill();
      }
      if (running && n - msgT < 0.8) {
        pop *= Math.pow(0.001, dt);
        const sz = 22 * (1 + pop * 0.5);
        cx.save(); cx.globalAlpha = Math.min(1, (0.8 - (n - msgT)) * 3);
        cx.shadowColor = msg === "אאוץ'" ? "#E0263A" : "#E5A93C"; cx.shadowBlur = 18;
        cx.fillStyle = "#fff6e2"; cx.font = `900 ${sz}px Heebo, sans-serif`; cx.textAlign = "center";
        cx.fillText(msg, w / 2, 62); cx.restore();
      }
      if (!running && over) {
        cx.fillStyle = "rgba(10,10,12,.55)"; cx.fillRect(0, H / 2 - 44, w, 60);
        cx.fillStyle = "#F2EEE6"; cx.font = "800 21px Heebo, sans-serif"; cx.textAlign = "center";
        cx.fillText(`המשחק נגמר. ניקוד: ${dscore}`, w / 2, H / 2 - 6);
      } else if (!running) controlsHelp(w);
      raf = requestAnimationFrame(draw);
    }
    raf = requestAnimationFrame(draw);
    const dbtn = $("#d-start", root);
    // leaderboard: kept on this device (localStorage), ranked by the stage reached, then by score
    const LB_KEY = "yom_muzikali_road_lb_v1";
    const lbLoad = () => { try { return JSON.parse(localStorage.getItem(LB_KEY) || "[]"); } catch (e) { return []; } };
    const LVL = { easy: "קל", med: "בינוני", fast: "מהיר" };
    let lastSaved = -1;
    function lbDraw() {
      const list = lbLoad();
      $("#lb-list", root).innerHTML = list.length
        ? list.map((r, q) => `<li class="${q === lastSaved ? "me" : ""}"><span class="lb-rank">${q + 1}</span><span class="lb-name">${esc(r.name)}${r.cls ? `<small>, כיתה ${esc(r.cls)}</small>` : ""}${r.school ? `<small>, ${esc(r.school)}</small>` : ""}</span><span class="lb-stage">שלב ${r.stage}</span><span class="lb-meta">${r.score} נק', ${r.coins} מטבעות, ${esc(LVL[r.lvl] || "")}</span></li>`).join("")
        : `<li class="empty">עוד אין שיאים. שחקו וכתבו את השם שלכם בסוף.</li>`;
    }
    lbDraw();
    let result = null;
    $("#lb-form", root).addEventListener("submit", (e) => {
      e.preventDefault();
      const name = $("#lb-name", root).value.trim().slice(0, 20); if (!name || !result) return;
      const cls = $("#lb-class", root).value.trim().slice(0, 10), school = $("#lb-school", root).value.trim().slice(0, 30);
      try { localStorage.setItem(LB_KEY + "_school", school); } catch (err) {}
      const list = lbLoad(); const entry = Object.assign({ name, cls, school, at: Date.now() }, result);
      list.push(entry);
      list.sort((a2, b2) => b2.stage - a2.stage || b2.score - a2.score || a2.at - b2.at);
      const keep = list.slice(0, 10); lastSaved = keep.indexOf(entry);
      try { localStorage.setItem(LB_KEY, JSON.stringify(keep)); } catch (err) {}
      result = null; $("#lb-form", root).hidden = true; lbDraw();
    });
    $("#lb-skip", root).addEventListener("click", () => { result = null; $("#lb-form", root).hidden = true; });
    function endGame() {
      running = false; cv.style.touchAction = ""; over = true; dloop.stop(); taskDone("drive"); dbtn.innerHTML = `${ICON.play}<span>שוב</span>`;
      result = { stage: shownStage, score: dscore, coins, lvl: diff };
      $("#lb-stage", root).textContent = shownStage; $("#lb-form", root).hidden = false;
      $("#lb-name", root).value = ""; $("#lb-class", root).value = "";
      try { $("#lb-school", root).value = localStorage.getItem(LB_KEY + "_school") || ""; } catch (err) {} // the school stays filled in for the next child
      $("#lb-name", root).focus({ preventScroll: true });
    }
    dbtn.addEventListener("click", () => {
      if (running) { running = false; cv.style.touchAction = ""; dloop.stop(); rows = []; dbtn.innerHTML = `${ICON.play}<span>התחילו</span>`; return; }
      if (loop.running) tg.click(); // only one music at a time
      $("#lb-form", root).hidden = true; result = null; lastSaved = -1; lbDraw();
      rows = []; lives = 3; dscore = 0; over = false; dbeat = -1; stage = shownStage = 1; stageT = -9; bpmNow = DIFF[diff].bpm; jumpT = duckT = -9; coins = 0; rowCount = 0; $("#d-coins", root).textContent = 0; lane = 1; laneFrom = 1; laneT = -9; freeLast = 1; laneLog.length = 0;
      $("#d-lives", root).textContent = lives; $("#d-score", root).textContent = 0;
      running = true; cv.style.touchAction = "none"; dloop.start(); dbtn.innerHTML = `${ICON.stop}<span>עצרו</span>`;
    });
    // lane 0 is on the right: "right" moves toward lane 0
    $("#go-r", root).addEventListener("pointerdown", (e) => { e.preventDefault(); steer(-1, e); });
    $("#go-l", root).addEventListener("pointerdown", (e) => { e.preventDefault(); steer(1, e); });
    function jump(ev) { if (!running) return; const n = heard(ev); if (n - jumpT < actLen() * 0.5) return; jumpT = n; duckT = -9; }
    function duck(ev) { if (!running) return; const n = heard(ev); if (n - duckT < actLen() * 0.5) return; duckT = n; jumpT = -9; }
    // a finger swipe on the screen: right, left, up (jump), down (duck). The move counts as soon as the finger has gone far enough.
    // The finger can stay on the screen: after each move the count starts again from where the finger is now
    let swp = null;
    cv.addEventListener("pointerdown", (e) => { e.preventDefault(); cv.setPointerCapture(e.pointerId); swp = { x: e.clientX, y: e.clientY, used: false, ts0: e.timeStamp }; });
    cv.addEventListener("pointermove", (ev) => {
      if (!swp) return;
      // phones bundle the finger's samples into one event per frame: look at each sample, so the move counts at
      // the moment the finger really got far enough, not a frame (or a busy moment) later
      const list = ev.getCoalescedEvents ? ev.getCoalescedEvents() : [];
      const lim = swp.used ? 75 : 24;
      const e = list.find((q) => Math.max(Math.abs(q.clientX - swp.x), Math.abs(q.clientY - swp.y)) >= lim) || ev;
      const dx = e.clientX - swp.x, dy = e.clientY - swp.y;
      // the first move needs a short slide; each further move without lifting needs a long slide and a short pause, so the car changes one lane at a time
      if (Math.max(Math.abs(dx), Math.abs(dy)) < (swp.used ? 75 : 24)) return;
      if (swp.used && performance.now() - swp.t < 220) return;
      // a quick flick right after touching down counts from the touch itself (that is when the child meant the beat)
      const at = !swp.used && e.timeStamp - swp.ts0 < 200 ? { timeStamp: swp.ts0 } : e;
      swp.used = true; swp.x = e.clientX; swp.y = e.clientY; swp.t = performance.now();
      if (Math.abs(dy) > Math.abs(dx)) { if (dy < 0) jump(at); else duck(at); } else steer(dx > 0 ? -1 : 1, at);
    });
    cv.addEventListener("pointerup", (e) => {
      // a short tap without a swipe: change lane toward the side that was tapped
      if (swp && !swp.used) { const r = cv.getBoundingClientRect(); steer(e.clientX - r.left > r.width / 2 ? -1 : 1, e); }
      swp = null;
    });
    cv.addEventListener("pointercancel", () => { swp = null; });
    const kd = (e) => {
      if (!running || e.repeat || e.target.tagName === "INPUT") return;
      if (e.key === "ArrowRight") { e.preventDefault(); steer(-1, e); }
      if (e.key === "ArrowLeft") { e.preventDefault(); steer(1, e); }
      if (e.key === "ArrowUp") { e.preventDefault(); jump(e); }
      if (e.key === "ArrowDown") { e.preventDefault(); duck(e); }
    };
    const ku = () => {};
    window.addEventListener("keydown", kd); window.addEventListener("keyup", ku);

    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("resize", size); window.removeEventListener("keydown", kd); window.removeEventListener("keyup", ku);
    };
  };

  /* ---------- 5. Pentatonic xylophone ---------- */
  GAMES.pentatonic = function (root) {
    Sound.preload(["vib", "marimba", "perc:gong", "perc:conga-open", "perc:conga-mute", "perc:conga-mute2", "perc:quinto-slap", "perc:tumba-open", "perc:finger-cymbal", "perc:cymbal-choke", "perc:woodblock-hi", "perc:woodblock-lo", "perc:claves", "perc:tumba", "perc:conga", "perc:shaker"]);
    const NOTES = [{ n: "דו", m: 72 }, { n: "רה", m: 74 }, { n: "מי", m: 76 }, { n: "סול", m: 79 }, { n: "לה", m: 81 }];
    root.innerHTML = `
      <section class="panel">
        <h2>נגנו חופשי</h2>
        <p class="lead">לחצו על הקלידים של המטלופון: הנמוך משמאל, הגבוה מימין. יש רק חמישה צלילים, ולכן אי אפשר לטעות. כל צירוף נשמע טוב.</p>
        <div class="xylo" id="xylo">
          ${NOTES.map((x, i) => `<button type="button" data-i="${i}" style="aspect-ratio:10 / ${34 - i * 2.7}">${x.n}<small>צליל ${i + 1}</small></button>`).join("")}
        </div>
        <div class="step-label quiet">רוצים ליווי?<small>בחרו סגנון ולחצו "הפעילו ליווי"</small></div>
        <div class="chips" id="cul" style="margin-bottom:12px"><button class="chip on" type="button" data-c="china">סין</button><button class="chip" type="button" data-c="congo">קונגו</button><button class="chip" type="button" data-c="guatemala">גוואטמלה</button></div>
        <button class="btn big" type="button" id="beat">${ICON.play}<span>הפעילו ליווי</span></button>
      </section>
      <div class="grid2">
        <section class="panel">
          <h2>שאלה ותשובה</h2>
          <p class="lead">לחצו "השמיעו שאלה" והקשיבו לשלושה צלילים. אחר כך נגנו אותם בחזרה על המטלופון, באותו סדר.</p>
          <div class="row" style="justify-content:space-between;margin-bottom:12px"><button class="btn" type="button" id="echo">השמיעו שאלה</button><span class="badge">ניקוד: <span id="e-score">0</span></span></div>
          <p class="status" id="e-msg">לחצו על "השמיעו שאלה".</p>
        </section>
        <section class="panel">
          <h2>המציאו סיומת אחרת</h2>
          <p class="lead">לחצו "התחילו". בתיבה הראשונה שומעים פתיחה. בתיבה השקטה שאחריה ("תורכם") נגנו על המטלופון סיומת משלכם. בכל פעם נסו סיומת חדשה.</p>
          <div class="beats bars2" id="e-beats" style="margin-bottom:12px">${[1, 2, 3, 4, 1, 2, 3, 4].map((n, k) => `<div class="beat ${k < 4 ? "acc" : ""}"><span class="n">${n}</span><span class="w">${k === 0 ? "פתיחה" : k === 4 ? "תורכם" : ""}</span></div>`).join("")}</div>
          <div class="row" style="margin-bottom:12px"><button class="btn" type="button" id="end">${ICON.play}<span>התחילו</span></button><button class="btn ghost" type="button" id="new">פתיחה אחרת</button></div>
          <p class="status" id="n-msg">סיומות מקוריות: 0</p>
          <div class="chips" id="hist" style="margin-top:10px"></div>
        </section>
      </div>`;
    const bars = $$("#xylo button", root);
    function flash(i, t) { atTime(t, () => { bars[i].classList.add("hit"); later(() => bars[i].classList.remove("hit"), 140); }); }
    function sound(i, t) { Sound.note("vib", NOTES[i].m, { when: t, gain: 0.85, dur: 0.75, release: 0.6 }); flash(i, t); } // rings, then fades softly so notes do not blur
    function sequence(seq, onDone) {
      const t0 = Sound.now() + 0.08;
      seq.forEach((n, k) => sound(n, t0 + k * 0.42));
      if (onDone) atTime(t0 + seq.length * 0.42, onDone);
    }

    let freeN = 0, echo = [], user = [], eScore = 0, opening = [], mine = [], used = new Set(), count = 0, inTurn = false;
    const eMsg = $("#e-msg", root), nMsg = $("#n-msg", root);
    bars.forEach((b) => b.addEventListener("pointerdown", () => {
      const i = Number(b.dataset.i);
      // a tap: sound now and the bar goes down under the finger at once (not when the speaker plays it)
      Sound.note("vib", NOTES[i].m, { gain: 0.85, dur: 0.75, release: 0.6 });
      b.classList.add("hit"); later(() => b.classList.remove("hit"), 140);
      if (!inTurn && !echo.length && ++freeN >= 5) taskDone("free");
      if (inTurn) { mine.push(i); nMsg.className = "status"; nMsg.textContent = mine.map((x) => NOTES[x].n).join(" - "); return; }
      if (echo.length) {
        user.push(i);
        const k = user.length - 1;
        if (user[k] !== echo[k]) { eMsg.className = "status bad"; eMsg.textContent = "כמעט. נסו שוב מההתחלה, או השמיעו שאלה חדשה."; user = []; }
        else if (user.length === echo.length) { taskDone("echo"); eScore++; $("#e-score", root).textContent = eScore; eMsg.className = "status good"; eMsg.textContent = "מדויק! נקודה אחת."; echo = []; user = []; }
      }
    }));
    $("#echo", root).addEventListener("click", () => {
      stopEnding();
      echo = [rand(5), rand(5), rand(5)]; user = [];
      eMsg.className = "status"; eMsg.textContent = "הקשיבו...";
      sequence(echo, () => (eMsg.textContent = "תורכם: נגנו את 3 הצלילים."));
    });

    // invent an ending: a fixed bar, then a silent bar for the students, over a calm metronome
    const OPEN = [[0, 1, 2, 3], [0, 2, 3, 4], [4, 3, 2, 1], [2, 3, 4, 3], [0, 0, 2, 3], [3, 4, 3, 2]];
    let openIdx = rand(OPEN.length);
    const ENDBPM = 76;
    const eBeats = $$("#e-beats .beat", root);
    function judge() {
      inTurn = false;
      if (!mine.length) { nMsg.className = "status"; nMsg.textContent = "התיבה השקטה עברה בלי צלילים. בפעם הבאה נגנו בה סיומת."; return; }
      const key = mine.join("-"), names = mine.map((x) => NOTES[x].n).join(" - ");
      mine = [];
      if (used.has(key)) { nMsg.className = "status bad"; nMsg.textContent = `את "${names}" כבר המצאתם. נסו סיומת אחרת.`; return; }
      used.add(key); count++; taskDone("ending");
      nMsg.className = "status good"; nMsg.textContent = `סיומת חדשה: ${names}. סיומות מקוריות: ${count}`;
      const chip = document.createElement("span"); chip.className = "chip"; chip.style.display = "inline-flex"; chip.style.alignItems = "center"; chip.textContent = names;
      $("#hist", root).appendChild(chip);
    }
    const eLoop = makeLoop((i, t) => {
      const bd = 60 / ENDBPM, s8 = i % 8;
      Sound.perc(s8 % 4 === 0 ? "woodblock-hi" : "claves", { when: t, gain: s8 % 4 === 0 ? 0.4 : 0.22 });
      if (s8 < 4) sound(OPEN[openIdx][s8], t);
      atTime(t, () => {
        eBeats.forEach((b, k) => b.classList.toggle("now", k === s8));
        if (s8 === 0 && i > 0) judge();
        if (s8 === 0) { nMsg.className = "status"; nMsg.textContent = count ? `הקשיבו לפתיחה... סיומות מקוריות: ${count}` : "הקשיבו לפתיחה..."; }
        if (s8 === 4) { inTurn = true; mine = []; nMsg.className = "status"; nMsg.textContent = "תורכם: נגנו סיומת!"; }
      });
      return bd;
    });
    const endBtn = $("#end", root);
    function stopEnding() {
      if (!eLoop.running) return;
      eLoop.stop(); inTurn = false; mine = [];
      eBeats.forEach((b) => b.classList.remove("now"));
      endBtn.innerHTML = `${ICON.play}<span>התחילו</span>`;
    }
    endBtn.addEventListener("click", () => {
      if (eLoop.running) { stopEnding(); return; }
      echo = []; if (loop.running) bb.click();
      eLoop.start(); endBtn.innerHTML = `${ICON.stop}<span>עצירה</span>`;
    });
    $("#new", root).addEventListener("click", () => {
      openIdx = (openIdx + 1 + rand(OPEN.length - 1)) % OPEN.length;
      used = new Set(); count = 0; $("#hist", root).innerHTML = "";
      if (!eLoop.running) endBtn.click();
    });

    let culture = "china";
    $$("#cul .chip", root).forEach((c) => c.addEventListener("click", () => { culture = c.dataset.c; $$("#cul .chip", root).forEach((x) => x.classList.toggle("on", x === c)); }));
    const loop = makeLoop((i, t) => {
      const s = i % 8;
      if (culture === "china") {
        // a Chinese gong-and-drum (luogu) feel: temple blocks keep a steady pulse, a small finger cymbal
        // rings on the off-beats, a choked cymbal answers every second bar, and a soft gong opens every 4 bars
        const c = i % 32;
        if (s === 0 || s === 4) Sound.perc("woodblock-hi", { when: t, gain: s === 0 ? 0.55 : 0.4 });
        if (s === 2 || s === 6) Sound.perc("woodblock-lo", { when: t, gain: 0.42 });
        if (s === 7) Sound.perc("woodblock-hi", { when: t, gain: 0.25 });
        if (s === 2 || s === 6) Sound.perc("finger-cymbal", { when: t, gain: 0.22 });
        if (c % 16 === 12) Sound.perc("cymbal-choke", { when: t, gain: 0.32 });
        if (c === 0) Sound.perc("gong", { when: t, gain: 0.55 });
      } else if (culture === "congo") {
        if (s === 0 || s === 3 || s === 6) Sound.perc("tumba", { when: t, gain: 0.8 });
        if (s === 2 || s === 5) Sound.perc("conga", { when: t, gain: 0.55 });
        Sound.perc("shaker", { when: t, gain: s % 2 ? 0.28 : 0.16, dur: 0.12 });
      } else {
        if (s === 0) Sound.note("marimba", 48, { when: t, gain: 0.75 });
        if (s === 4) Sound.note("marimba", 55, { when: t, gain: 0.65 });
        if (s === 3 || s === 7) Sound.note("marimba", 67, { when: t, gain: 0.35 });
        // a real conga set (quinto, conga, tumba) playing a tumbao: soft muted strokes, a slap on 2, two open tones on 4
        const TUMBAO = [["conga-mute", 0.32], ["conga-mute2", 0.22], ["quinto-slap", 0.5], ["conga-mute2", 0.22], ["conga-mute", 0.3], ["conga-mute2", 0.22], ["conga-open", 0.55], ["tumba-open", 0.6]];
        Sound.perc(TUMBAO[s][0], { when: t, gain: TUMBAO[s][1] });
      }
      return 0.22;
    });
    const bb = $("#beat", root);
    bb.addEventListener("click", () => {
      if (loop.running) { loop.stop(); bb.innerHTML = `${ICON.play}<span>הפעילו ליווי</span>`; }
      else { stopEnding(); loop.start(); bb.innerHTML = `${ICON.stop}<span>עצרו את הליווי</span>`; }
    });
  };

  /* ---------------- bingo ---------------- */
  const LINES = [[0, 1, 2], [3, 4, 5], [6, 7, 8], [0, 3, 6], [1, 4, 7], [2, 5, 8], [0, 4, 8], [2, 4, 6]];
  /* ---------------- bingo questions the teacher changed on this device ---------------- */
  // Any teacher can remove, change or add questions from the teacher bingo page. The changes are kept in this
  // browser only (localStorage), so they never touch the site itself; the student bingo on the same device uses them.
  const QKEY = "bingo_quiz_v1";
  function quizLocal() { try { return JSON.parse(localStorage.getItem(QKEY) || "null"); } catch (e) { return null; } }
  function quizList() {
    const loc = quizLocal(), base = DATA.quiz || [];
    if (!loc) return base;
    const out = base.filter((q) => !(loc.hidden || []).includes(q.id)).map((q) => {
      const e = (loc.edits || {})[q.id];
      return e ? Object.assign({}, q, e, e.answer !== q.answer ? { info: "" } : {}) : q;
    });
    return out.concat((loc.added || []).filter((q) => q.question && q.answer));
  }
  function quizEditor(app, onSaved) {
    const box = $("#q-edit", app); if (!box) return;
    const base = DATA.quiz || [];
    let loc = quizLocal() || { hidden: [], edits: {}, added: [] };
    const msg = () => $("#qe-msg", box);
    function rows() {
      const list = base.map((q) => { const e = (loc.edits || {})[q.id] || {}; return { id: q.id, question: e.question != null ? e.question : q.question, answer: e.answer != null ? e.answer : q.answer, off: (loc.hidden || []).includes(q.id), mine: false }; })
        .concat((loc.added || []).map((q) => Object.assign({ off: false, mine: true }, q)));
      $("#qe-list", box).innerHTML = list.map((q, i) => `<li class="qe-row${q.off ? " off" : ""}" data-id="${esc(q.id)}" data-mine="${q.mine ? 1 : ""}">
          <span class="qe-n">${i + 1}</span>
          <label class="qe-q"><span class="sr-only">שאלה</span><textarea rows="2" ${q.off ? "disabled" : ""}>${esc(q.question)}</textarea></label>
          <label class="qe-a"><span>תשובה</span><input type="text" maxlength="24" value="${esc(q.answer)}" ${q.off ? "disabled" : ""}></label>
          <button class="btn ghost qe-x" type="button">${q.mine ? "מחיקה" : q.off ? "החזרה" : "הסרה"}</button>
        </li>`).join("");
      $$(".qe-x", box).forEach((b) => b.addEventListener("click", () => {
        collect();
        const li = b.closest(".qe-row"), id = li.dataset.id;
        if (li.dataset.mine) loc.added = loc.added.filter((q) => q.id !== id);
        else loc.hidden = loc.hidden.includes(id) ? loc.hidden.filter((x) => x !== id) : loc.hidden.concat(id);
        rows();
      }));
    }
    // read what is typed in the boxes back into loc
    function collect() {
      const edits = {}, added = [];
      $$(".qe-row", box).forEach((li) => {
        const question = $("textarea", li).value.trim(), answer = $("input", li).value.trim(), id = li.dataset.id;
        if (li.dataset.mine) { added.push({ id, question, answer }); return; }
        const q = base.find((x) => x.id === id);
        if (q && (question !== q.question || answer !== q.answer)) edits[id] = { question: question || q.question, answer: answer || q.answer };
      });
      loc.edits = edits; loc.added = added;
    }
    rows();
    $("#qe-add", box).addEventListener("click", () => {
      collect();
      loc.added.push({ id: "t" + Date.now(), question: "", answer: "" });
      rows();
      const last = $$(".qe-row textarea", box).pop(); if (last) last.focus();
    });
    $("#qe-save", box).addEventListener("click", () => {
      collect();
      const probe = JSON.stringify(loc), prev = localStorage.getItem(QKEY);
      try { localStorage.setItem(QKEY, probe); } catch (e) {}
      const n = new Set(quizList().map((q) => q.answer)).size;
      if (n < 9) {
        if (prev == null) localStorage.removeItem(QKEY); else localStorage.setItem(QKEY, prev);
        msg().className = "status bad"; msg().textContent = `ללוח צריך לפחות 9 תשובות שונות. כרגע יש ${n}. הוסיפו שאלות או החזירו שאלות שהסרתם.`;
        return;
      }
      msg().className = "status good"; msg().textContent = `נשמר. בבינגו יש עכשיו ${quizList().length} שאלות.`;
      onSaved();
    });
    $("#qe-reset", box).addEventListener("click", () => {
      try { localStorage.removeItem(QKEY); } catch (e) {}
      loc = { hidden: [], edits: {}, added: [] }; rows();
      msg().className = "status good"; msg().textContent = "חזרנו לשאלות המקוריות של האתר.";
      onSaved();
    });
  }

  function renderBingo(app, teacher) {
    Sound.preload(["xylo", "perc:woodblock-hi", "perc:timpani", "perc:cymbal"]);
    const s = DATA.site;
    let quiz = quizList();
    let board = [], marked = new Set(), lineWon = false, fullWon = false;
    let called = [], current = null, showAns = false;
    function newBoard() {
      const answers = Array.from(new Set(quiz.map((q) => q.answer)));
      board = shuffle(answers).slice(0, 9); marked = new Set(); lineWon = false; fullWon = false;
    }
    newBoard();

    app.innerHTML = `${topbar(teacher)}
      <main class="wrap bingo-page" data-unit="bingo">
        <header class="unit-head"><h1>${esc(s.bingoLabel)}</h1><p class="who">${esc(teacher ? "מגרילים שאלה, מקריאים, והתלמידים מסמנים את התשובה בלוח." : s.bingoStudentText)}</p></header>
        <div class="bingo-layout">
          <section class="panel" id="caller"></section>
          <section class="panel board-panel">
            <div class="bingo" id="board" aria-label="לוח התשובות"></div>
            <div class="row board-foot"><p class="status" id="b-msg"></p><button class="btn ghost" type="button" id="new-board">לוח חדש</button></div>
          </section>
        </div>
        ${teacher ? `<details class="panel q-edit" id="q-edit">
          <summary class="btn ghost">הסרה, החלפה והוספה של שאלות</summary>
          <p class="lead">אפשר להסיר שאלה, לשנות את הנוסח או את התשובה, ולהוסיף שאלות משלכם. השינויים נשמרים במכשיר הזה בלבד, ולא משנים את האתר אצל אחרים. בבינגו של התלמידים במכשיר הזה יופיעו השאלות החדשות.</p>
          <ol class="qe-list" id="qe-list"></ol>
          <div class="row"><button class="btn ghost" type="button" id="qe-add">הוספת שאלה</button><button class="btn" type="button" id="qe-save">שמירת השאלות</button><button class="btn ghost" type="button" id="qe-reset">חזרה לשאלות המקוריות</button></div>
          <p class="status" id="qe-msg" role="status"></p>
          ${isAdmin() ? `<p style="margin:12px 0 0"><a class="btn ghost" href="admin/" target="_blank" rel="noopener">שינוי קבוע באתר לכולם (פאנל הניהול)</a></p>` : ""}
        </details>` : ""}
        <p class="row">${teacher ? "" : `<a class="btn ghost" href="#/t/bingo">פאנל מורה - לשנות ולהחליף שאלות</a>`}
          ${teacher ? `<a class="btn ghost" href="${esc(s.printFile)}" target="_blank" rel="noopener">${esc(s.printLabel)}</a>` : ""}</p>
        <footer class="foot"><span class="credit">${mixed(s.credit)}</span><span class="foot-links"><a href="#/access">${esc(DATA.site.a11yLink || "הצהרת נגישות")}</a></span></footer>
      </main>`;
    bindLogout(app);

    function lineCells() { const out = new Set(); LINES.forEach((l) => { if (l.every((i) => marked.has(i))) l.forEach((i) => out.add(i)); }); return out; }
    // a square is right only if its answer belongs to a question that was already asked
    const askedAnswers = () => new Set(quiz.filter((q) => called.includes(q.id)).map((q) => q.answer));
    const infoFor = (ans) => { const q = quiz.find((x) => x.answer === ans && x.info) || quiz.find((x) => x.answer === ans); return q || null; };
    let note = "";
    function drawBoard() {
      const lc = lineCells();
      $("#board", app).innerHTML = board.map((a, i) => {
        const q = marked.has(i) ? infoFor(a) : null;
        return `<button type="button" data-i="${i}" class="${marked.has(i) ? "on" : ""} ${lc.has(i) ? "line" : ""}" aria-pressed="${marked.has(i)}">${bidi(a)}${q && q.info ? `<span class="fold" data-fold="${i}"><span class="fold-txt">קראו עוד</span><span class="fold-tri" aria-hidden="true"></span></span>` : ""}</button>`;
      }).join("");
      const m = $("#b-msg", app);
      if (note) { m.className = "status bad"; m.textContent = note; }
      else if (fullWon) { m.className = "status good"; m.textContent = "בינגו מלא! סימנתם את כל 9 המשבצות."; }
      else if (lineWon) { m.className = "status good"; m.textContent = "בינגו! השלמתם שורה. ממשיכים ללוח מלא."; }
      else { m.className = "status"; m.textContent = `סימנתם ${marked.size} מתוך 9`; }
      $$("#board button", app).forEach((b) => b.addEventListener("click", (e) => {
        const i = Number(b.dataset.i);
        if (e.target.closest(".fold")) { showInfo(i, b); return; }
        note = "";
        if (marked.has(i)) marked.delete(i);
        else if (!askedAnswers().has(board[i])) {
          // wrong: the square flashes red and stays unmarked
          Sound.perc("woodblock-lo", { gain: 0.6 });
          note = "זו לא התשובה. נסו משבצת אחרת.";
          drawBoard();
          const nb = $(`#board button[data-i="${i}"]`, app);
          nb.classList.add("wrong"); later(() => nb.classList.remove("wrong"), 700);
          later(() => { if (note) { note = ""; drawBoard(); } }, 2200);
          return;
        }
        else { marked.add(i); Sound.perc("woodblock-hi", { gain: 0.5 }); }
        if (!fullWon && marked.size === 9) { fullWon = lineWon = true; celebrate(true); }
        else if (!lineWon && lineCells().size) { lineWon = true; celebrate(false); }
        drawBoard();
      }));
    }
    // confetti: a small burst from the board for a line, a big shower over the whole screen for a full board
    function celebrate(full) {
      const t = Sound.now() + 0.02;
      if (full) {
        [72, 76, 79, 84].forEach((n, i) => Sound.note("xylo", n, { when: t + i * 0.09, gain: 0.6 }));
        Sound.perc("timpani", { when: t, gain: 0.7 }); Sound.perc("cymbal", { when: t + 0.36, gain: 0.45 });
      } else [72, 79].forEach((n, i) => Sound.note("xylo", n, { when: t + i * 0.1, gain: 0.55 }));
      if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
      const cv = document.createElement("canvas"); cv.className = "confetti"; document.body.appendChild(cv);
      const dpr = Math.min(2, window.devicePixelRatio || 1), W = innerWidth, Hh = innerHeight;
      cv.width = W * dpr; cv.height = Hh * dpr; const c = cv.getContext("2d"); c.scale(dpr, dpr);
      const COLORS = ["#E5A93C", "#f3c977", "#fff1c9", "#F2EEE6", "#8fd6f5", "#e0263a", "#7bd389"];
      const br = $("#board", app).getBoundingClientRect(), ps = [];
      const add = (x, y, vx, vy, sz) => ps.push({ x, y, vx, vy, sz, rot: Math.random() * 6, vr: (Math.random() - 0.5) * 12, col: COLORS[rand(COLORS.length)], round: Math.random() < 0.3, sway: Math.random() * 6 });
      if (full) {
        for (let k = 0; k < 220; k++) add(Math.random() * W, -20 - Math.random() * Hh * 0.6, (Math.random() - 0.5) * 60, 80 + Math.random() * 140, 7 + Math.random() * 6);
        for (const side of [0, 1]) for (let k = 0; k < 70; k++) { const a = (side ? -1 : 1) * (0.35 + Math.random() * 0.55); add(side ? W : 0, Hh * 0.85, Math.sin(a) * (500 + Math.random() * 450), -Math.cos(a) * (600 + Math.random() * 500), 7 + Math.random() * 5); }
      } else {
        const x0 = br.left + br.width / 2, y0 = br.top + br.height / 2;
        for (let k = 0; k < 70; k++) { const a = Math.random() * Math.PI * 2, v = 180 + Math.random() * 320; add(x0, y0, Math.cos(a) * v, Math.sin(a) * v - 220, 5 + Math.random() * 4); }
      }
      const life = full ? 5.5 : 2.4; let t0 = performance.now(), prev = t0;
      (function step(now) {
        const dt = Math.min(0.04, (now - prev) / 1000), el = (now - t0) / 1000; prev = now;
        c.clearRect(0, 0, W, Hh);
        const fade = Math.min(1, (life - el) / 0.8);
        ps.forEach((p) => {
          p.vy += 520 * dt; p.vx *= 1 - 1.6 * dt; p.vy = Math.min(p.vy, 170 + p.sz * 6);
          p.x += (p.vx + Math.sin(el * 3 + p.sway) * 30) * dt; p.y += p.vy * dt; p.rot += p.vr * dt;
          c.save(); c.globalAlpha = Math.max(0, fade); c.translate(p.x, p.y); c.rotate(p.rot); c.fillStyle = p.col;
          if (p.round) { c.beginPath(); c.arc(0, 0, p.sz * 0.4, 0, Math.PI * 2); c.fill(); }
          else c.fillRect(-p.sz / 2, -p.sz * 0.3 * Math.abs(Math.cos(p.rot * 1.7)) - 1, p.sz, p.sz * 0.6 * Math.abs(Math.cos(p.rot * 1.7)) + 2);
          c.restore();
        });
        if (el < life && cv.isConnected) requestAnimationFrame(step); else cv.remove();
      })(t0);
    }
    // the square turns over like a page and opens big over the board, with more to read
    function showInfo(i, cell) {
      const q = infoFor(board[i]); if (!q) return;
      const wrapEl = $(".board-panel", app);
      const old = $(".card-back", wrapEl); if (old) old.remove();
      const back = document.createElement("div");
      back.className = "card-back";
      const r = cell.getBoundingClientRect(), w = wrapEl.getBoundingClientRect();
      back.style.transformOrigin = `${r.left + r.width / 2 - w.left}px ${r.top + r.height / 2 - w.top}px`;
      back.innerHTML = `<div class="card-inner" role="dialog" aria-label="${esc(q.answer)}">
          <p class="card-q">${esc(q.question)}</p>
          <h3>${bidi(q.answer)}</h3>
          <p class="card-info">${esc(q.info || "")}</p>
          <button class="btn ghost" type="button">חזרה ללוח</button></div>`;
      wrapEl.appendChild(back);
      const close = () => { back.classList.add("out"); later(() => back.remove(), 320); };
      $("button", back).addEventListener("click", close);
      back.addEventListener("click", (e) => { if (e.target === back) close(); });
      $("button", back).focus({ preventScroll: true });
    }
    function drawCaller() {
      const box = $("#caller", app); if (!box) return;
      const left = quiz.filter((q) => !called.includes(q.id));
      box.innerHTML = `
        <div class="row" style="justify-content:space-between;margin-bottom:10px"><h2>${teacher ? "שאלות להקראה" : "השאלות"}</h2><span class="badge">הוקראו ${called.length} / ${quiz.length}</span></div>
        <div class="sub" style="margin-bottom:12px;min-height:96px">
          ${current ? `<p class="question" style="margin:0 0 10px">${esc(current.question)}</p>${showAns ? `<p style="margin:0 0 10px"><span class="badge">${bidi(current.answer)}</span></p>` : ""}`
          : `<p style="margin:0 0 10px;color:var(--muted)">לחצו על "התחילו" כדי לקבל את השאלה הראשונה.</p>`}
          <div class="row"><button class="btn" type="button" id="next" ${left.length ? "" : "disabled"}>${!left.length ? "כל השאלות הוקראו" : called.length ? "שאלה הבאה" : "התחילו"}</button></div>
        </div>
        <div class="row stretch"><button class="btn ghost" type="button" id="reveal" ${current ? "" : "disabled"}>${showAns ? "הסתרת התשובה" : "הצגת התשובה"}</button><button class="btn ghost" type="button" id="reset">איפוס</button></div>`;
      $("#next", box).addEventListener("click", () => { if (!left.length) return; current = left[rand(left.length)]; called.push(current.id); showAns = false; drawCaller(); });
      $("#reset", box).addEventListener("click", () => { called = []; current = null; showAns = false; newBoard(); drawCaller(); drawBoard(); });
      const r = $("#reveal", box); if (r) r.addEventListener("click", () => { showAns = !showAns; drawCaller(); });
    }
    $("#new-board", app).addEventListener("click", () => { newBoard(); drawBoard(); });
    drawCaller(); drawBoard();
    if (teacher) quizEditor(app, () => { quiz = quizList(); called = []; current = null; showAns = false; newBoard(); drawCaller(); drawBoard(); });
  }

  /* ---------------- start ---------------- */
  window.addEventListener("hashchange", route);
  loadData().then(route).catch(() => {
    $("#app").innerHTML = '<p class="loading">לא הצלחנו לטעון את התוכן. בדקו את החיבור לאינטרנט ורעננו את הדף.</p>';
  });
})();
