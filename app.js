/* =====================================================================
   יום מוזיקלי - אפליקציה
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
  const bidi = (t) => /[\u0590-\u05FF]/.test(String(t)) ? esc(t) : `<span dir="ltr">${esc(t)}</span>`;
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
    return { context, now, perc, note, playUrl, preload, stopAll, setOverrides, bus, url: percUrl, settled };
  })();

  /* step scheduler (Web Audio clock, so rhythms stay tight on phones too) */
  const loops = new Set();
  function makeLoop(onStep) {
    let timer = null, next = 0, i = 0;
    function tick() {
      const c = Sound.context();
      // if the browser paused the timer (busy tablet, screen lock), skip the missed steps instead of
      // firing them all at once, which garbles the rhythm
      while (next < c.currentTime - 0.03) { next += onStep(i, -1); i++; }
      while (next < c.currentTime + 0.15) { next += onStep(i, next); i++; }
    }
    let wanted = false, gen = 0;
    const loop = {
      // the first press waits until every sound is decoded and the engine runs, so the first bar is in time
      start() {
        const c = Sound.context(); if (!c) return;
        wanted = true; const my = ++gen; clearInterval(timer); timer = null;
        Sound.settled().then(() => {
          if (!wanted || my !== gen) return;
          next = Sound.context().currentTime + 0.1; i = 0; timer = setInterval(tick, 25); tick();
        });
      },
      stop() { wanted = false; gen++; clearInterval(timer); timer = null; },
      get running() { return wanted; }
    };
    loops.add(loop);
    return loop;
  }
  function atTime(t, fn) { later(fn, Math.max(0, (t - Sound.now()) * 1000)); }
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
    return renderHome(app);
  }

  // Top bar on every page: the site name, and a row of links to every page.
  function topbar(teacher) {
    const here = location.hash || "#/";
    const items = teacher
      ? [["#/t", "פאנל המורה"]].concat(DATA.units.map((u) => ["#/t/u/" + u.id, u.shortName || u.studentTitle || u.title]), [["#/t/bingo", DATA.site.bingoLabel], ["#/", "דף התלמידים"]])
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

  function renderHome(app) {
    const s = DATA.site;
    const words = String(s.title).split(" - ");
    app.innerHTML = `${topbar(false)}
      <main class="wrap">
        <section class="hero">
          ${words[1] ? `<div class="hero-kicker"><span class="rec-dot"></span><span>${esc(words.slice(1).join(" - "))}</span></div>` : ""}
          <h1><span class="gold">${esc(words[0])}</span></h1>
          <div class="hero-line" aria-hidden="true"></div>
          <p>${esc(s.tagline)}</p>
          <div class="strip" role="group" aria-label="השמעת צליל מכל תחנה">
            ${DATA.units.map((u, i) => `<button type="button" data-unit="${esc(u.gameType)}" data-g="${esc(u.gameType)}" aria-label="${esc(u.studentTitle || u.title)}: השמעת צליל">${i + 1}</button>`).join("")}
          </div>
          <p class="strip-hint">${esc(s.stripHint)}</p>
        </section>
        <h2 class="section-title">${esc(s.studentsHeading)}</h2>
        ${stationList(false)}
        <footer class="foot"><span>${esc(s.credit)}</span><a href="#/t">${esc(s.teacherLink)}</a></footer>
      </main>`;
    bindLogout(app);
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

  /* ---------------- teacher gate + home ---------------- */
  function renderGate(app) {
    const s = DATA.site;
    app.innerHTML = `${topbar(false)}
      <main class="wrap"><form class="gate" id="gate">
        <h1 class="section-title">${esc(s.teacherGateTitle)}</h1>
        <p>${esc(s.teacherGateText)}</p>
        <label class="sr-only" for="code">קוד מורה</label>
        <input id="code" type="password" inputmode="numeric" autocomplete="off" required>
        <button class="btn big" type="submit">כניסה</button>
        <p class="status" id="gate-msg" hidden></p>
      </form></main>`;
    bindLogout(app);
    $("#code").focus();
    $("#gate").addEventListener("submit", (e) => {
      e.preventDefault();
      if ($("#code").value.trim() === String(s.teacherCode).trim()) {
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
        <footer class="foot"><span>${esc(s.credit)}</span></footer>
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
      rv.play().catch(() => {});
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
          <h1>${esc(teacher ? u.title : u.studentTitle || u.title)}</h1>
          <p class="who">${teacher ? "" : esc(u.title) + " - "}<bdi>${esc(u.composer)}</bdi>${/\d/.test(u.years || "") ? ` (<bdi>${esc(u.years)}</bdi>)` : ""}</p>
        </header>
        ${u.liveAudio ? `<section class="panel audio-row"><h2>${esc(DATA.site.listenTitle || "האזנה ליצירה")}</h2><audio controls preload="none" src="${esc(u.liveAudio)}" style="width:100%"></audio></section>` : ""}
        ${info}
        <div id="game"></div>
        ${videoSection(u)}
        <footer class="foot"><span>${esc(DATA.site.credit)}</span>${teacher ? "" : `<a href="#/">כל התחנות</a>`}</footer>
      </main>`;
    bindLogout(app);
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
        <p class="lead">המוטיב חוזר שוב ושוב, מהר יותר וחזק יותר, עד שכל התזמורת מתפרצת בפורטה.</p>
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
      MOODS[b.dataset.mood](Sound.now() + 0.05);
    }));

    // the same button plays and stops "the run"
    const runBtn = $("#run", root);
    let runTimer = 0;
    function runIdle() { clearTimeout(runTimer); runBtn.innerHTML = `${ICON.play}<span>השמיעו את הריצה</span>`; runBtn.dataset.on = ""; }
    runBtn.addEventListener("click", () => {
      $$("#moods .choice", root).forEach((x) => x.classList.remove("on"));
      Sound.stopAll();
      if (runBtn.dataset.on) { runIdle(); return; }
      clip("b5-run", Sound.now() + 0.05, { gain: 1 });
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
      if (n === target) { msg.className = "status good"; msg.textContent = `נכון! המוטיב הופיע ${target} פעמים.`; }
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
    const api = "https://api.github.com/repos/eldadlior-debug/Yom-Hakasha/contents/content/data.json";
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
          ${teacher ? `<div class="row" style="margin-top:12px"><button class="btn ghost" type="button" id="mx-save">שמירת המיקס כברירת מחדל באתר</button>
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
        <button class="btn big" type="button" id="toggle">${ICON.play}<span>הפעילו את הבטריה</span></button>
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
      $("#mx-save", root).addEventListener("click", async () => {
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
    function labels() {
      const v = Number(sw.value);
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
      if (loop.running) { loop.stop(); beats.forEach((b) => b.classList.remove("now")); btn.innerHTML = `${ICON.play}<span>הפעילו את הבטריה</span>`; }
      else { loop.start(); btn.innerHTML = `${ICON.stop}<span>עצרו את הבטריה</span>`; }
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
    $("#accel", root).addEventListener("click", () => rampTo(50));
    $("#rit", root).addEventListener("click", () => rampTo(-50));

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
    function size() { const r = window.devicePixelRatio || 1; cv.width = cv.clientWidth * r; cv.height = 200 * r; cx.setTransform(r, 0, 0, r, 0, 0); }
    size(); window.addEventListener("resize", size);
    function draw(ts) {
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
      else { loop.start(); btn.innerHTML = `${ICON.stop}<span>עצרו את הדבורה</span>`; }
    });
    return () => { cancelAnimationFrame(raf); clearInterval(ramp); loop.stop(); window.removeEventListener("resize", size); };
  };

  /* ---------- 4. Take Five: meter machine + 3+2 dodge ---------- */
  GAMES.takefive = function (root) {
    Sound.preload(["piano", "clar", "vib", "vc-pizz", "vln-pizz", "vc-spic", "perc:count-1", "perc:count-2", "perc:count-3", "perc:count-4", "perc:count-5", "perc:ride", "perc:surdo-soft", "perc:snare-tap", "perc:claves", "perc:shaker", "perc:surdo", "perc:woodblock-lo", "perc:ride-tip", "perc:ride-bell", "perc:snare-soft1", "perc:snare-soft2", "perc:snare-accent"]);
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
        <h2>התחמקות בקצב 3+2</h2>
        <p class="lead">הצורות נופלות על הפעימות המודגשות (1 ו-4). זוזו ימינה ושמאלה כדי להתחמק: גררו באצבע, השתמשו בחיצים או בכפתורים.</p>
        <div class="row" style="justify-content:space-between;margin-bottom:10px">
          <div class="chips" id="lvl"><button class="chip on" type="button" data-d="easy">קל</button><button class="chip" type="button" data-d="med">בינוני</button><button class="chip" type="button" data-d="fast">מהיר</button></div>
          <span class="row"><span class="badge">ניקוד: <span id="d-score">0</span></span><span class="badge">חיים: <span id="d-lives">3</span></span></span>
        </div>
        <canvas class="stage" id="dodge" height="300" aria-label="משחק התחמקות"></canvas>
        <div class="row stretch" style="margin-top:12px">
          <button class="btn ghost" type="button" id="go-r">ימינה</button>
          <button class="btn" type="button" id="d-start">${ICON.play}<span>התחילו</span></button>
          <button class="btn ghost" type="button" id="go-l">שמאלה</button>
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
      else { loop.start(); tg.innerHTML = `${ICON.stop}<span>עצרו</span>`; }
    });
    $("#tap", root).addEventListener("pointerdown", () => {
      Sound.perc("claves", { gain: 0.8 });
      if (!loop.running) return;
      const t = Sound.now();
      let best = null;
      beatsLog.forEach((b) => { if (!best || Math.abs(b.t - t) < Math.abs(best.t - t)) best = b; });
      if (best && best.acc && Math.abs(best.t - t) < 0.17) { score += 10; $("#score", root).textContent = score; }
    });

    /* --- dodge --- */
    const cv = $("#dodge", root), cx = cv.getContext("2d");
    const H = 300, LANES = 5;
    const DIFF = { easy: { bpm: 95, fall: 95 }, med: { bpm: 120, fall: 130 }, fast: { bpm: 150, fall: 170 } };
    let diff = "easy", running = false, shapes = [], px = 0.5, move = 0, lives = 3, dscore = 0, dbeat = -1, raf = 0, last = 0, over = false;
    function size() { const r = window.devicePixelRatio || 1; cv.width = cv.clientWidth * r; cv.height = H * r; cx.setTransform(r, 0, 0, r, 0, 0); }
    size(); window.addEventListener("resize", size);
    $$("#lvl .chip", root).forEach((c) => c.addEventListener("click", () => { diff = c.dataset.d; $$("#lvl .chip", root).forEach((x) => x.classList.toggle("on", x === c)); }));

    const dloop = makeLoop((i, t) => {
      const bd = 60 / DIFF[diff].bpm;
      const beat = i % 5, acc = beat === 0 || beat === 3;
      Sound.perc(acc ? "surdo" : "shaker", { when: t, gain: acc ? 0.75 : 0.22, dur: acc ? undefined : 0.12 });
      atTime(t, () => {
        dbeat = beat;
        if (!acc || !running) return;
        const n = dscore < 10 ? 1 + rand(2) : dscore < 25 ? 2 + rand(2) : 3 + rand(2);
        const lanePlayer = Math.min(LANES - 1, Math.floor(px * LANES));
        const pool = shuffle([...Array(LANES).keys()].filter((l) => l !== lanePlayer));
        const lanes = [lanePlayer].concat(pool).slice(0, Math.min(n, LANES - 1));
        lanes.forEach((l) => shapes.push({ lane: l, y: -20, kind: rand(3), hit: false }));
      });
      return bd;
    });
    function draw(ts) {
      const w = cv.clientWidth;
      const dt = last ? Math.min(0.05, (ts - last) / 1000) : 0; last = ts;
      if (running) {
        px = Math.max(0.05, Math.min(0.95, px + move * dt * 0.9));
        const laneW = w / LANES, ppx = px * w, py = H - 28;
        shapes.forEach((s) => {
          s.y += DIFF[diff].fall * dt;
          const sx = s.lane * laneW + laneW / 2;
          if (!s.hit && Math.abs(s.y - py) < 26 && Math.abs(sx - ppx) < laneW * 0.42) {
            s.hit = true; lives--; $("#d-lives", root).textContent = lives;
            Sound.perc("woodblock-lo", { gain: 0.9 });
            if (lives <= 0) endGame();
          }
        });
        const before = shapes.length;
        shapes = shapes.filter((s) => s.y < H + 30);
        const passed = before - shapes.length;
        if (passed) { dscore += passed; $("#d-score", root).textContent = dscore; }
      }
      cx.clearRect(0, 0, w, H);
      // beat strip: 3+2, first beat on the right
      for (let i = 0; i < 5; i++) {
        const bx = w / 2 + 60 - i * 30 - (i >= 3 ? 12 : 0);
        cx.beginPath(); cx.arc(bx, 18, dbeat === i && running ? 9 : 6, 0, Math.PI * 2);
        cx.fillStyle = dbeat === i && running ? "#E5A93C" : (i === 0 || i === 3) ? "rgba(229,169,60,.45)" : "rgba(255,255,255,.18)"; cx.fill();
      }
      const laneW = w / LANES;
      shapes.forEach((s) => {
        const sx = s.lane * laneW + laneW / 2, r = Math.min(20, laneW * 0.3);
        cx.fillStyle = ["#E0263A", "#F2EEE6", "#9a968e"][s.kind];
        cx.beginPath();
        if (s.kind === 0) cx.arc(sx, s.y, r, 0, Math.PI * 2);
        else if (s.kind === 1) cx.rect(sx - r, s.y - r, r * 2, r * 2);
        else { cx.moveTo(sx, s.y - r); cx.lineTo(sx + r, s.y + r); cx.lineTo(sx - r, s.y + r); cx.closePath(); }
        cx.fill();
      });
      cx.fillStyle = "#E5A93C";
      const pxx = px * w; cx.beginPath();
      if (cx.roundRect) cx.roundRect(pxx - 20, H - 44, 40, 32, 8); else cx.rect(pxx - 20, H - 44, 40, 32);
      cx.fill();
      if (!running) {
        cx.fillStyle = "#F2EEE6"; cx.font = "700 20px Heebo, sans-serif"; cx.textAlign = "center";
        cx.fillText(over ? `המשחק נגמר. ניקוד: ${dscore}` : "לחצו על התחילו", w / 2, H / 2);
      }
      raf = requestAnimationFrame(draw);
    }
    raf = requestAnimationFrame(draw);
    const dbtn = $("#d-start", root);
    function endGame() { running = false; over = true; dloop.stop(); dbtn.innerHTML = `${ICON.play}<span>שוב</span>`; }
    dbtn.addEventListener("click", () => {
      if (running) { running = false; dloop.stop(); dbtn.innerHTML = `${ICON.play}<span>התחילו</span>`; return; }
      shapes = []; lives = 3; dscore = 0; over = false; px = 0.5;
      $("#d-lives", root).textContent = lives; $("#d-score", root).textContent = 0;
      running = true; dloop.start(); dbtn.innerHTML = `${ICON.stop}<span>עצרו</span>`;
    });
    const hold = (el, dirv) => {
      el.addEventListener("pointerdown", (e) => { e.preventDefault(); move = dirv; });
      ["pointerup", "pointerleave", "pointercancel"].forEach((ev) => el.addEventListener(ev, () => { if (move === dirv) move = 0; }));
    };
    hold($("#go-r", root), 1); hold($("#go-l", root), -1);
    const toX = (e) => { const r = cv.getBoundingClientRect(); px = Math.max(0.05, Math.min(0.95, (e.clientX - r.left) / r.width)); };
    cv.addEventListener("pointerdown", (e) => { cv.setPointerCapture(e.pointerId); toX(e); });
    cv.addEventListener("pointermove", (e) => { if (e.buttons || e.pointerType === "touch") toX(e); });
    const kd = (e) => { if (!running) return; if (e.key === "ArrowRight") { move = 1; e.preventDefault(); } if (e.key === "ArrowLeft") { move = -1; e.preventDefault(); } };
    const ku = (e) => { if (e.key === "ArrowRight" || e.key === "ArrowLeft") move = 0; };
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

    let echo = [], user = [], eScore = 0, opening = [], mine = [], used = new Set(), count = 0, inTurn = false;
    const eMsg = $("#e-msg", root), nMsg = $("#n-msg", root);
    bars.forEach((b) => b.addEventListener("pointerdown", () => {
      const i = Number(b.dataset.i);
      sound(i, Sound.now());
      if (inTurn) { mine.push(i); nMsg.className = "status"; nMsg.textContent = mine.map((x) => NOTES[x].n).join(" - "); return; }
      if (echo.length) {
        user.push(i);
        const k = user.length - 1;
        if (user[k] !== echo[k]) { eMsg.className = "status bad"; eMsg.textContent = "כמעט. נסו שוב מההתחלה, או השמיעו שאלה חדשה."; user = []; }
        else if (user.length === echo.length) { eScore++; $("#e-score", root).textContent = eScore; eMsg.className = "status good"; eMsg.textContent = "מדויק! נקודה אחת."; echo = []; user = []; }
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
      used.add(key); count++;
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
  function renderBingo(app, teacher) {
    Sound.preload(["xylo", "perc:woodblock-hi", "perc:timpani", "perc:cymbal"]);
    const s = DATA.site;
    const quiz = DATA.quiz || [];
    let board = [], marked = new Set(), lineWon = false, fullWon = false;
    let called = [], current = null, showAns = false;
    function newBoard() {
      const answers = Array.from(new Set(quiz.map((q) => q.answer)));
      board = shuffle(answers).slice(0, 9); marked = new Set(); lineWon = false; fullWon = false;
    }
    newBoard();

    app.innerHTML = `${topbar(teacher)}
      <main class="wrap" data-unit="bingo">
        <header class="unit-head"><h1>${esc(s.bingoLabel)}</h1><p class="who">${esc(teacher ? "מגרילים שאלה, מקריאים, והתלמידים מסמנים את התשובה בלוח." : s.bingoStudentText)}</p></header>
        <section class="panel" id="caller"></section>
        <p>${teacher ? `<a class="btn ghost" href="admin/" target="_blank" rel="noopener">עריכת השאלות (פאנל הניהול)</a>` : `<a class="btn ghost" href="#/t/bingo">פאנל מורה- לשנות ולהחליף שאלות</a>`}</p>
        <section class="panel">
          <div class="row" style="justify-content:space-between;margin-bottom:12px"><h2>לוח התשובות</h2><button class="btn ghost" type="button" id="new-board">לוח חדש</button></div>
          <p class="status" id="b-msg" style="margin-bottom:12px"></p>
          <div class="bingo" id="board"></div>
        </section>
        ${teacher ? `<p><a class="btn ghost" href="${esc(s.printFile)}" target="_blank" rel="noopener">${esc(s.printLabel)}</a></p>` : ""}
        <footer class="foot"><span>${esc(s.credit)}</span></footer>
      </main>`;
    bindLogout(app);

    function lineCells() { const out = new Set(); LINES.forEach((l) => { if (l.every((i) => marked.has(i))) l.forEach((i) => out.add(i)); }); return out; }
    function drawBoard() {
      const lc = lineCells();
      $("#board", app).innerHTML = board.map((a, i) => `<button type="button" data-i="${i}" class="${marked.has(i) ? "on" : ""} ${lc.has(i) ? "line" : ""}" aria-pressed="${marked.has(i)}">${bidi(a)}</button>`).join("");
      const m = $("#b-msg", app);
      if (fullWon) { m.className = "status good"; m.textContent = "בינגו מלא! סימנתם את כל 9 המשבצות."; }
      else if (lineWon) { m.className = "status good"; m.textContent = "בינגו! השלמתם שורה. ממשיכים ללוח מלא."; }
      else { m.className = "status"; m.textContent = `סימנתם ${marked.size} מתוך 9`; }
      $$("#board button", app).forEach((b) => b.addEventListener("click", () => {
        const i = Number(b.dataset.i);
        if (marked.has(i)) marked.delete(i);
        else { marked.add(i); Sound.perc("woodblock-hi", { gain: 0.5 }); }
        if (!fullWon && marked.size === 9) { fullWon = lineWon = true; celebrate(true); }
        else if (!lineWon && lineCells().size) { lineWon = true; celebrate(false); }
        drawBoard();
      }));
    }
    function celebrate(full) {
      const t = Sound.now() + 0.05;
      [84, 88, 91, 96].forEach((n, k) => Sound.note("xylo", n, { when: t + k * 0.12, gain: 0.7 }));
      if (full) { Sound.perc("timpani", { when: t + 0.5, gain: 0.9 }); Sound.perc("cymbal", { when: t + 0.5, gain: 0.6 }); }
      if (typeof window.confetti === "function") {
        const colors = ["#E5A93C", "#f3c977", "#E0263A", "#F2EEE6"];
        if (full) { [0, 350, 700].forEach((d) => later(() => window.confetti({ particleCount: 140, spread: 100, origin: { y: 0.6 }, colors }), d)); }
        else window.confetti({ particleCount: 90, spread: 75, origin: { y: 0.65 }, colors });
      }
    }
    function drawCaller() {
      const box = $("#caller", app); if (!box) return;
      const left = quiz.filter((q) => !called.includes(q.id));
      box.innerHTML = `
        <div class="row" style="justify-content:space-between;margin-bottom:10px"><h2>${teacher ? "שאלות להקראה" : "השאלות"}</h2><span class="badge">הוקראו ${called.length} / ${quiz.length}</span></div>
        <div class="sub" style="margin-bottom:12px;min-height:96px">
          ${current ? `<p class="question" style="margin:0 0 10px">${esc(current.question)}</p>
            <div class="row"><button class="btn ghost" type="button" id="reveal">${showAns ? "הסתרת התשובה" : "הצגת התשובה"}</button>${showAns ? `<span class="badge">${bidi(current.answer)}</span>` : ""}</div>`
          : `<p style="margin:0;color:var(--muted)">לחצו על "התחל" כדי לקבל את השאלה הראשונה.</p>`}
        </div>
        <div class="row stretch"><button class="btn" type="button" id="next" ${left.length ? "" : "disabled"}>${!left.length ? "כל השאלות הוקראו" : called.length ? "שאלה הבאה" : "התחל"}</button><button class="btn ghost" type="button" id="reset">איפוס</button></div>`;
      $("#next", box).addEventListener("click", () => { if (!left.length) return; current = left[rand(left.length)]; called.push(current.id); showAns = false; drawCaller(); });
      $("#reset", box).addEventListener("click", () => { called = []; current = null; showAns = false; newBoard(); drawCaller(); drawBoard(); });
      const r = $("#reveal", box); if (r) r.addEventListener("click", () => { showAns = !showAns; drawCaller(); });
    }
    $("#new-board", app).addEventListener("click", () => { newBoard(); drawBoard(); });
    drawCaller(); drawBoard();
  }

  /* ---------------- start ---------------- */
  window.addEventListener("hashchange", route);
  loadData().then(route).catch(() => {
    $("#app").innerHTML = '<p class="loading">לא הצלחנו לטעון את התוכן. בדקו את החיבור לאינטרנט ורעננו את הדף.</p>';
  });
})();
