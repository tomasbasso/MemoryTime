/* Juego de palabras para estimular la denominación (anomia).
   Principios (según la evidencia consultada):
   - Aprendizaje sin error + jerarquía de pistas creciente:
     significado → primera letra y largo → primera sílaba → palabra completa para copiar.
   - Sin cronómetro visible: el tiempo se mide en silencio y solo se usa para felicitar.
   - Un intento fallido nunca muestra "error": pasa a la siguiente pista.
   - Pocas palabras por ronda (8), con repaso de las que costaron.
*/
(function () {
  "use strict";

  const STORE_KEY = "juegoPalabras.v1";
  const ROUND_SIZE = 8;
  const MAX_REVIEW = 3;
  const MAX_HINT = 4;

  // ---------------- Utilidades de texto ----------------
  function norm(s) {
    return (s || "")
      .toLowerCase()
      .normalize("NFD").replace(/[̀-ͯ]/g, "")
      .replace(/[^a-z]/g, "");
  }
  function stem(s) {
    if (s.length > 4 && s.endsWith("es")) return s.slice(0, -2);
    if (s.length > 3 && s.endsWith("s")) return s.slice(0, -1);
    return s;
  }
  function lev(a, b) {
    const m = a.length, n = b.length;
    if (Math.abs(m - n) > 2) return 99;
    let prev = Array.from({ length: n + 1 }, (_, j) => j);
    for (let i = 1; i <= m; i++) {
      const cur = [i];
      for (let j = 1; j <= n; j++) {
        cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      }
      prev = cur;
    }
    return prev[n];
  }
  const answersOf = (item) => [item.w, ...(item.alt || [])].map(norm);
  const ALL_ANSWERS = WORDS.map((it) => ({ w: it.w, list: answersOf(it) }));

  // Devuelve "exact", "typo" o null
  function check(input, item) {
    const t = norm(input);
    if (!t) return null;
    const mine = answersOf(item);
    for (const c of mine) {
      if (t === c || stem(t) === stem(c)) return "exact";
    }
    // Tolerancia a un error de tipeo, solo en palabras largas y si no se parece a otra palabra del juego
    for (const c of mine) {
      if (c.length >= 5 && lev(t, c) <= 1) {
        const clash = ALL_ANSWERS.some((o) => o.w !== item.w && o.list.some((x) => lev(t, x) <= 1));
        if (!clash) return "typo";
      }
    }
    return null;
  }

  // Primera sílaba aproximada en español (para la pista 3)
  function firstSyllable(word) {
    const w = word.toLowerCase();
    const V = "aeiouáéíóúü";
    const isV = (c) => V.includes(c);
    let i = 0;
    while (i < w.length && !isV(w[i])) i++;           // ataque
    while (i < w.length && isV(w[i])) i++;            // núcleo (incluye diptongos)
    const a = w[i], b = w[i + 1];
    if (a && !isV(a) && b && !isV(b)) {
      const pair = a + b;
      const keepTogether = ["ll", "rr", "ch"].includes(pair) || ("bcdfgkpt".includes(a) && "lr".includes(b));
      if (!keepTogether) i++;                          // coda
    } else if (a && !isV(a) && !b) {
      i++;                                             // última consonante
    }
    if (i < 2) i = Math.min(2, w.length);
    return word.slice(0, i);
  }

  // ---------------- Estado guardado: varios jugadores por celular ----------------
  // db = { hogar: código secreto del celular, current: id del jugador actual, players: { id: jugador } }
  // store = el jugador que está jugando ahora (sus palabras, rondas, nivel y copia en la nube)
  const DB_KEY = "juegoPalabras.v2";
  let db = null;
  let store = null;
  function newPlayer(name) {
    return { id: uuid(), name, sound: true, level: 1, words: {}, sessions: [], cloud: null };
  }
  function loadDb() {
    try {
      const d = JSON.parse(localStorage.getItem(DB_KEY));
      if (d && d.players && d.hogar) return d;
    } catch (e) { /* datos corruptos: empezar de nuevo */ }
    const d = { v: 2, hogar: uuid(), current: null, players: {} };
    // Migración desde la primera versión (un solo jugador sin nombre obligatorio)
    try {
      const old = JSON.parse(localStorage.getItem(STORE_KEY));
      if (old && old.words) {
        const pl = Object.assign(newPlayer(old.name || "Jugador"), old, { cloud: null });
        if (!pl.name) pl.name = "Jugador";
        d.players[pl.id] = pl;
        d.current = pl.id;
      }
    } catch (e) { /* nada para migrar */ }
    return d;
  }
  const save = () => localStorage.setItem(DB_KEY, JSON.stringify(db));
  // Orden fijo (por orden de creación) para que cada uno encuentre su botón siempre en el mismo lugar
  const playersList = () => Object.values(db.players);
  const lastPlayed = (pl) => (pl.sessions.length ? pl.sessions[pl.sessions.length - 1].t : 0);
  const nameTaken = (name, exceptId) => Object.values(db.players).some((pl) => pl.id !== exceptId && norm(pl.name) === norm(name));
  const wstat = (w) => (store.words[w] = store.words[w] || { box: 0, seen: 0, last: 0, bestMs: 0 });

  // ---------------- Elegir palabras de la ronda ----------------
  function shuffle(a) {
    for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
    return a;
  }
  function pickRound(mode) {
    // En "Ver y escribir" solo entran las palabras con foto o dibujo; en Adivinanzas, todas
    const pool = WORDS.filter((it) => it.n <= store.level && (mode !== "ver" || it.img || it.e));
    const st = (it) => store.words[it.w];
    // 1) Repaso: palabras ya vistas que costaron (caja baja), las más antiguas primero
    const review = pool.filter((it) => st(it) && st(it).seen > 0 && st(it).box < 2)
      .sort((a, b) => st(a).box - st(b).box || st(a).last - st(b).last)
      .slice(0, MAX_REVIEW);
    // 2) Nuevas: primero las del nivel más bajo
    const fresh = shuffle(pool.filter((it) => !st(it) || st(it).seen === 0)).sort((a, b) => a.n - b.n);
    const chosen = [...review];
    for (const it of fresh) { if (chosen.length >= ROUND_SIZE) break; chosen.push(it); }
    // 3) Si faltan, las que hace más tiempo que no aparecen
    if (chosen.length < ROUND_SIZE) {
      const rest = pool.filter((it) => !chosen.includes(it)).sort((a, b) => (st(a) ? st(a).last : 0) - (st(b) ? st(b).last : 0));
      for (const it of rest) { if (chosen.length >= ROUND_SIZE) break; chosen.push(it); }
    }
    return shuffle(chosen);
  }

  // ---------------- Pantallas ----------------
  const $ = (id) => document.getElementById(id);
  function show(id) {
    document.querySelectorAll(".screen").forEach((s) => s.classList.remove("active"));
    $(id).classList.add("active");
    window.scrollTo(0, 0);
  }

  function todayKey(d = new Date()) {
    return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
  }
  function renderHome() {
    $("greeting").textContent = "¡Hola, " + store.name + "!";
    $("btn-switch").textContent = "👤 No soy " + store.name + " · cambiar de jugador";
    const today = store.sessions.filter((s) => s.day === todayKey());
    const n = today.reduce((a, s) => a + s.items.length, 0);
    $("today-note").textContent = n ? "Hoy ya practicaste " + n + " palabras. ¡Bien!" : "";
  }

  // ---------------- Fotos ----------------
  // Si una foto no carga (sin señal, archivo faltante) se usa el emoji; si tampoco hay emoji, la descripción.
  const badImg = new Set();
  const hasPhoto = (it) => !!(it && it.img && !badImg.has(it.img));
  const preloaded = new Set();
  function preload(it) {
    if (!it || !it.img || preloaded.has(it.img)) return;
    preloaded.add(it.img);
    const im = new Image();
    im.onerror = () => badImg.add(it.img);
    im.src = it.img;
  }
  // Pone en `el` la foto del ítem (o el emoji). `onFail` se llama si la foto no carga.
  function setPicture(el, it, onFail) {
    el.innerHTML = "";
    el.classList.remove("has-photo");
    if (!it) return;
    if (hasPhoto(it)) {
      const im = document.createElement("img");
      im.alt = "";            // sin texto alternativo: si falla, no debe mostrar la respuesta
      im.decoding = "async";
      im.draggable = false;
      im.onerror = () => { badImg.add(it.img); setPicture(el, it, onFail); if (onFail) onFail(); };
      im.src = it.img;
      el.appendChild(im);
      el.classList.add("has-photo");
    } else if (it.e) {
      el.textContent = it.e;
    }
  }
  const tag = (it) => (it.e ? it.e + " " : "") + it.w;

  // ---------------- Ronda ----------------
  let round = null;   // { mode, items, idx, results }
  let cur = null;     // { item, hint, typed, start, wrong }
  let hintTimer = null;

  function startRound(mode) {
    round = { mode, items: pickRound(mode), idx: 0, results: [] };
    preload(round.items[0]);
    show("screen-game");
    startItem();
  }

  function startItem() {
    const item = round.items[round.idx];
    cur = { item, hint: 0, typed: "", start: Date.now(), wrong: 0, lastKey: Date.now() };
    preload(item);                       // en Adivinanzas aparece con la primera pista
    preload(round.items[round.idx + 1]); // la del próximo ítem
    renderItem();
    $("message").textContent = round.idx === 0
      ? "Si no estás seguro, tocá «Pedir pista»."
      : "";
    scheduleOffer();
  }

  // Si pasa un buen rato sin escribir, se ofrece ayuda (sin obligar, sin cronómetro visible)
  function scheduleOffer() {
    clearTimeout(hintTimer);
    hintTimer = setTimeout(() => {
      if (!cur || cur.hint >= MAX_HINT) return;
      if (Date.now() - cur.lastKey < 8000) { scheduleOffer(); return; }
      $("message").textContent = "¿Querés una ayudita? Tocá «Pedir pista».";
      $("btn-hint").classList.add("pulse");
    }, 25000);
  }

  function renderDots() {
    const box = $("dots");
    box.innerHTML = "";
    round.items.forEach((_, i) => {
      const d = document.createElement("span");
      d.className = "dot" + (i < round.idx ? " done" : i === round.idx ? " now" : "");
      box.appendChild(d);
    });
  }

  function renderItem() {
    const { item, hint } = cur;
    const isVer = round.mode === "ver";
    renderDots();
    // Lo que se ve de entrada: foto (ver) o descripción (adivinanza)
    const pic = $("picture");
    const showPic = isVer || hint >= 1;
    if (!showPic) setPicture(pic, null);
    else if (pic.dataset.w !== item.w || pic.dataset.bad !== String(!hasPhoto(item))) {
      setPicture(pic, item, () => { if (cur && cur.item === item) renderItem(); });
    }
    pic.dataset.w = showPic ? item.w : "";
    pic.dataset.bad = String(!hasPhoto(item));
    // Si en "Ver" no hay nada que mirar (la foto no cargó y no hay emoji), se muestra la descripción
    const nothingToSee = !hasPhoto(item) && !item.e;
    $("desc").textContent = !isVer || hint >= 1 || nothingToSee ? item.d : "";
    // La categoría también es una pista de significado
    $("cat").textContent = hint >= 1 ? "Es " + item.c + "." : "";

    const hints = $("hints");
    hints.innerHTML = "";
    const word = item.w.toUpperCase();
    const add = (html) => { const c = document.createElement("div"); c.className = "hint-card"; c.innerHTML = html; hints.appendChild(c); };
    // Muestra las primeras `shown` letras y rayitas para el resto (los espacios quedan como espacios)
    const slots = (shown) => {
      let i = 0;
      const groups = word.split(" ").map((wd) => {
        const html = wd.split("").map((ch) => { const out = i < shown ? ch : "_"; i++; return out; }).join(" ");
        i++; // el espacio entre palabras
        return '<span class="sw">' + html + "</span>";
      });
      return '<span class="' + (nLetters > 9 ? "long" : "") + '">' + groups.join("") + "</span>";
    };
    const nLetters = word.replace(/ /g, "").length;
    const nWords = word.split(" ").length;
    if (hint === 2) {
      add('<div>Empieza con <b>' + word[0] + '</b> y tiene ' + nLetters + ' letras' +
        (nWords > 1 ? ' (son ' + nWords + ' palabras)' : '') + '</div><div class="slots">' + slots(1) + "</div>");
    }
    if (hint === 3) {
      add('<div>Empieza así:</div><div class="slots">' + slots(firstSyllable(item.w).length) + "</div>");
    }
    if (hint >= 4) {
      add('<div>Es esta palabra. Copiala:</div><div class="copy">' + word + "</div>");
    }
    $("btn-hint").disabled = hint >= MAX_HINT;
    renderTyped();
    // Si en una pantalla muy baja no entra todo, que quede a la vista donde se escribe
    const main = document.querySelector(".game-main");
    if (main.scrollHeight > main.clientHeight) $("btn-ok").scrollIntoView({ block: "nearest" });
  }

  function renderTyped() {
    const a = $("answer");
    a.innerHTML = cur.typed
      ? escapeHtml(cur.typed.toUpperCase()) + '<span class="caret"></span>'
      : '<span class="placeholder">Escribí acá…</span>';
  }
  function escapeHtml(s) { return s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c])); }

  function giveHint(auto) {
    if (cur.hint >= MAX_HINT) return;
    cur.hint++;
    cur.typed = "";
    $("btn-hint").classList.remove("pulse");
    renderItem();
    const msgs = {
      1: round.mode === "ver" ? "Acá tenés una pista sobre qué es."
        : hasPhoto(cur.item) ? "Mirá la foto." : cur.item.e ? "Mirá el dibujo." : "Acá tenés otra pista.",
      2: "Te muestro la primera letra.",
      3: "Te muestro cómo empieza.",
      4: "Copiá la palabra, así la vas fijando.",
    };
    $("message").textContent = (auto ? "Casi… te doy una ayuda. " : "") + msgs[cur.hint];
    scheduleOffer();
  }

  function submit() {
    if (!cur) return;
    if (!cur.typed.trim()) { $("message").textContent = "Escribí la palabra con las letras de abajo."; return; }
    const res = check(cur.typed, cur.item);
    if (res) { success(res); return; }
    cur.wrong++;
    if (cur.hint < MAX_HINT) {
      giveHint(true);
    } else {
      cur.typed = "";
      renderTyped();
      $("message").textContent = "Fijate bien las letras y probá de nuevo. ¡Vos podés!";
    }
  }

  function success(kind) {
    clearTimeout(hintTimer);
    const ms = Date.now() - cur.start;
    const s = wstat(cur.item.w);
    const faster = s.bestMs > 0 && ms < s.bestMs && cur.hint === 0;
    // Sistema de cajas: sin pistas sube; con muchas pistas vuelve a repasarse pronto
    if (cur.hint === 0) s.box = Math.min(4, s.box + 1);
    else if (cur.hint >= 2) s.box = 0;
    s.seen++; s.last = Date.now();
    if (cur.hint === 0 && (!s.bestMs || ms < s.bestMs)) s.bestMs = ms;
    save();

    const stars = cur.hint === 0 ? 3 : cur.hint <= 2 ? 2 : 1;
    round.results.push({ w: cur.item.w, hints: cur.hint, ms, wrong: cur.wrong, stars });

    setPicture($("right-pic"), cur.item);
    $("right-word").textContent = cur.item.w.toUpperCase();
    $("right-stars").textContent = "★".repeat(stars) + "☆".repeat(3 - stars);
    const praise = cur.hint === 0
      ? ["¡Excelente!", "¡Muy bien!", "¡Perfecto!", "¡Bárbaro!"][Math.floor(Math.random() * 4)]
      : cur.hint < MAX_HINT ? "¡Muy bien, la sacaste!" : "¡Bien! Ya la vas a ir recordando.";
    let msg = praise;
    if (kind === "typo") msg += " Se escribe " + cur.item.w.toUpperCase() + ".";
    if (faster) msg += " ¡Y más rápido que la vez pasada!";
    $("right-msg").textContent = msg;
    show("screen-right");
    if (store.sound) chime();
    cur = null;
  }

  function next() {
    round.idx++;
    if (round.idx >= round.items.length) { endRound(); return; }
    show("screen-game");
    startItem();
  }

  function endRound() {
    const r = round.results;
    const solo = r.filter((x) => x.hints === 0).length;
    const fewHints = r.filter((x) => x.hints <= 1).length;
    const prevLevel = store.level;
    // Dificultad adaptativa
    if (fewHints / r.length >= 0.8 && store.level < 3) store.level++;
    else if (fewHints / r.length <= 0.3 && store.level > 1) store.level--;
    store.sessions.push({
      day: todayKey(), t: Date.now(), mode: round.mode, level: prevLevel,
      items: r.map((x) => ({ w: x.w, h: x.hints, ms: x.ms })),
    });
    if (store.sessions.length > 300) store.sessions = store.sessions.slice(-300);
    save();
    pushCloud();

    const totalStars = r.reduce((a, x) => a + x.stars, 0);
    $("end-title").textContent = store.name ? "¡Muy bien, " + store.name + "!" : "¡Muy bien!";
    $("end-stars").textContent = "★ " + totalStars + " estrellas";
    let txt = "Escribiste " + r.length + " palabras";
    txt += solo ? ", " + solo + " sin ninguna ayuda." : ".";
    if (store.level > prevLevel) txt += " La próxima ronda va a tener palabras un poco más difíciles.";
    const roundsToday = store.sessions.filter((s) => s.day === todayKey()).length;
    if (roundsToday >= 4) txt += " Por hoy ya trabajaste muchísimo: está bien descansar.";
    $("end-text").textContent = txt;
    const box = $("end-words");
    box.innerHTML = "";
    r.forEach((x) => {
      const it = WORDS.find((w) => w.w === x.w);
      const el = document.createElement("span");
      el.className = "end-word" + (x.hints === 0 ? " solo" : "");
      el.textContent = tag(it);
      box.appendChild(el);
    });
    show("screen-end");
  }

  // Sonido suave y grave (se oye mejor con pérdida en agudos). Siempre acompañado de señal visual.
  let actx = null;
  function chime() {
    try {
      actx = actx || new (window.AudioContext || window.webkitAudioContext)();
      [392, 523].forEach((f, i) => {
        const o = actx.createOscillator(), g = actx.createGain();
        o.type = "sine"; o.frequency.value = f;
        const t0 = actx.currentTime + i * 0.18;
        g.gain.setValueAtTime(0.0001, t0);
        g.gain.exponentialRampToValueAtTime(0.35, t0 + 0.03);
        g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.5);
        o.connect(g).connect(actx.destination);
        o.start(t0); o.stop(t0 + 0.55);
      });
    } catch (e) { /* sin audio */ }
  }

  // ---------------- Teclado ----------------
  const ROWS = [
    ["Q", "W", "E", "R", "T", "Y", "U", "I", "O", "P"],
    ["A", "S", "D", "F", "G", "H", "J", "K", "L", "Ñ"],
    ["Z", "X", "C", "V", "B", "N", "M", "ESPACIO", "⌫"],
  ];
  function buildKeyboard() {
    const kb = $("keyboard");
    ROWS.forEach((row) => {
      const r = document.createElement("div");
      r.className = "kb-row";
      row.forEach((k) => {
        const b = document.createElement("button");
        b.type = "button";
        b.className = "key" + (k === "⌫" ? " wide" : k === "ESPACIO" ? " wide space" : k === "LISTO" ? " enter" : "");
        b.textContent = k === "⌫" ? "⌫ Borrar" : k === "ESPACIO" ? "espacio" : k === "LISTO" ? "✔ Listo" : k;
        b.dataset.k = k;
        b.addEventListener("pointerdown", (e) => { e.preventDefault(); press(k); flash(b); });
        r.appendChild(b);
      });
      kb.appendChild(r);
    });
  }
  function flash(b) { b.classList.add("pressed"); setTimeout(() => b.classList.remove("pressed"), 140); }
  function press(k) {
    if (!cur) return;
    cur.lastKey = Date.now();
    if (k === "⌫") cur.typed = cur.typed.slice(0, -1);
    else if (k === "ESPACIO") { if (cur.typed && !cur.typed.endsWith(" ")) cur.typed += " "; }
    else if (k === "LISTO") { submit(); return; }
    else if (cur.typed.length < 24) cur.typed += k.toLowerCase();
    if ($("message").textContent.startsWith("Escribí la palabra")) $("message").textContent = "";
    renderTyped();
  }
  // Teclado físico (computadora)
  document.addEventListener("keydown", (e) => {
    if (!$("screen-game").classList.contains("active")) {
      if (e.target && e.target.tagName === "INPUT") return;
      if (e.key === "Enter" && $("screen-right").classList.contains("active")) { e.preventDefault(); next(); }
      return;
    }
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === "Enter") { e.preventDefault(); press("LISTO"); }
    else if (e.key === "Backspace") { e.preventDefault(); press("⌫"); }
    else if (e.key === " ") { e.preventDefault(); press("ESPACIO"); }
    else if (/^[a-zA-ZñÑáéíóúÁÉÍÓÚüÜ]$/.test(e.key)) { press(e.key.toUpperCase()); }
  });

  // ---------------- Avances y ajustes ----------------
  function renderProgress(data = store, readOnly = false) {
    const S = data.sessions || [];
    const items = S.flatMap((s) => s.items);
    const solo = items.filter((i) => i.h === 0).length;
    const avgHint = items.length ? (items.reduce((a, i) => a + i.h, 0) / items.length).toFixed(1) : "–";
    const days = new Set(S.map((s) => s.day)).size;
    $("summary").innerHTML = [
      [days, "días jugados"],
      [items.length, "palabras escritas"],
      [items.length ? Math.round((100 * solo) / items.length) + "%" : "–", "sin ninguna pista"],
      [avgHint, "pistas promedio por palabra (0 a 4)"],
      [data.level || 1, "nivel actual"],
    ].map(([b, s]) => '<div class="stat"><b>' + b + "</b><span>" + s + "</span></div>").join("");

    const rows = S.slice(-15).reverse().map((s) => {
      const n = s.items.length;
      const so = s.items.filter((i) => i.h === 0).length;
      const ah = (s.items.reduce((a, i) => a + i.h, 0) / n).toFixed(1);
      const solos = s.items.filter((i) => i.h === 0);
      const t = solos.length ? Math.round(solos.reduce((a, i) => a + i.ms, 0) / solos.length / 1000) + " s" : "–";
      const d = new Date(s.t);
      return "<tr><td>" + d.toLocaleDateString("es-AR") + " " + d.toLocaleTimeString("es-AR", { hour: "2-digit", minute: "2-digit" }) +
        "</td><td>" + (s.mode === "ver" ? "Ver y escribir" : "Adivinanzas") + "</td><td>" + n + "</td><td>" + so +
        "</td><td>" + ah + "</td><td>" + t + "</td></tr>";
    }).join("");
    $("sessions").innerHTML = S.length
      ? "<tr><th>Fecha</th><th>Juego</th><th>Palabras</th><th>Sin pista</th><th>Pistas prom.</th><th>Tiempo prom. (sin pista)</th></tr>" + rows
      : "<tr><td>Todavía no hay rondas jugadas.</td></tr>";

    const W = data.words || {};
    const toReview = WORDS.filter((it) => W[it.w] && W[it.w].seen > 0 && W[it.w].box === 0);
    $("review-words").textContent = toReview.length ? toReview.map(tag).join("   ") : "Ninguna por ahora.";

    if (readOnly) return;
    $("set-name").value = store.name;
    $("set-level").value = String(store.level);
    $("set-sound").checked = !!store.sound;
    renderCloud();
  }

  // ---------------- Copia en la nube (Supabase) ----------------
  // La clave publicable es pública a propósito: la tabla solo se alcanza con funciones
  // que piden un código secreto (uno del jugador para guardar, otro de solo lectura para la familia).
  const NUBE = {
    url: "https://hwnaacedkhlbdlkpjjvd.supabase.co",
    key: "sb_publishable_-GW9kweyWnNspV8e9T8GXg_r39EzYAW",
  };
  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  function uuid() {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    const b = crypto.getRandomValues(new Uint8Array(16));
    b[6] = (b[6] & 15) | 64; b[8] = (b[8] & 63) | 128;
    const h = [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
    return h.slice(0, 8) + "-" + h.slice(8, 12) + "-" + h.slice(12, 16) + "-" + h.slice(16, 20) + "-" + h.slice(20);
  }
  function rpc(fn, body) {
    return fetch(NUBE.url + "/rest/v1/rpc/" + fn, {
      method: "POST",
      headers: { apikey: NUBE.key, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }).then(async (r) => {
      if (!r.ok) { const e = new Error("HTTP " + r.status); e.body = await r.text().catch(() => ""); throw e; }
      return r.json();
    });
  }
  function ensureCloud(pl) {
    if (!pl.cloud || !UUID_RE.test(pl.cloud.code || "")) pl.cloud = { code: uuid(), family: "", last: "", pending: true };
  }
  const payload = (pl) => ({ name: pl.name, sound: pl.sound, level: pl.level, words: pl.words, sessions: pl.sessions });
  const pushing = new Set();
  async function pushCloud(pl = store) {
    if (!pl) return;
    ensureCloud(pl);
    pl.cloud.pending = true; save();
    if (pushing.has(pl.id)) return;
    pushing.add(pl.id);
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const r = await rpc("juego_guardar", { p_codigo: pl.cloud.code, p_datos: payload(pl), p_hogar: db.hogar });
        pl.cloud.family = r.codigo_familia;
        pl.cloud.last = r.actualizado;
        pl.cloud.pending = false;
        save();
        break;
      } catch (e) {
        // Si el código ya pertenece a otro celular, se genera uno nuevo y se reintenta una vez
        if (attempt === 0 && e.body && e.body.includes("otro celular")) { pl.cloud = { code: uuid(), family: "", last: "", pending: true }; save(); continue; }
        break; // sin internet: queda pendiente y se reintenta al abrir el juego
      }
    }
    pushing.delete(pl.id);
    if (pl === store) renderCloud();
  }
  const pushAll = () => Object.values(db.players).forEach((pl) => { if (!pl.cloud || pl.cloud.pending || !pl.cloud.family) pushCloud(pl); });
  const familyLink = () => store.cloud && store.cloud.family
    ? location.origin + location.pathname + "?familia=" + store.cloud.family : "";
  function renderCloud() {
    if (!$("cloud-status") || !store.cloud) return;
    const c = store.cloud;
    $("cloud-status").textContent = c.pending || !c.last
      ? "⏳ Todavía no se subió. Se guarda solo cuando haya internet."
      : "✔ Copia guardada el " + new Date(c.last).toLocaleString("es-AR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) + ".";
    $("family-link").textContent = familyLink() || "El link aparece después de la primera copia.";
    $("btn-share").disabled = !familyLink();
    $("device-code").textContent = db.hogar;
  }

  // Vista de la familia: ?familia=CÓDIGO muestra los avances en modo solo lectura
  const familyParam = new URLSearchParams(location.search).get("familia");
  async function startFamilyView(code) {
    document.body.classList.add("family-view");
    show("screen-progress");
    $("progress-title").textContent = "Cargando avances…";
    try {
      const r = await rpc("juego_leer_familia", { p_codigo_familia: code });
      if (!r) { $("progress-title").textContent = "No encontré avances con este link."; return; }
      const d = r.datos || {};
      $("progress-title").textContent = d.name ? "Avances de " + d.name : "Avances";
      $("family-updated").textContent = "Última actualización: " + new Date(r.actualizado).toLocaleString("es-AR");
      renderProgress(d, true);
    } catch (e) {
      $("progress-title").textContent = "No se pudo cargar. Revisá la conexión y recargá la página.";
    }
  }

  // ---------------- Eventos ----------------
  document.querySelectorAll("[data-mode]").forEach((b) => b.addEventListener("click", () => startRound(b.dataset.mode)));
  $("btn-hint").addEventListener("click", () => giveHint(false));
  $("btn-ok").addEventListener("click", submit);
  $("btn-next").addEventListener("click", next);
  $("btn-again").addEventListener("click", () => startRound(round ? round.mode : "ver"));
  $("btn-home").addEventListener("click", () => { renderHome(); show("screen-home"); });
  $("btn-exit").addEventListener("click", () => { clearTimeout(hintTimer); cur = null; renderHome(); show("screen-home"); });
  $("btn-progress").addEventListener("click", () => { renderProgress(); show("screen-progress"); });
  $("btn-back").addEventListener("click", () => { renderHome(); show("screen-home"); });
  $("btn-save").addEventListener("click", () => {
    const newName = $("set-name").value.trim();
    if (!newName) { alert("Escribí un nombre."); return; }
    if (nameTaken(newName, store.id)) { alert("Ya hay otro jugador con ese nombre en este celular."); return; }
    store.name = newName;
    store.level = Number($("set-level").value) || 1;
    store.sound = $("set-sound").checked;
    save();
    pushCloud();
    $("btn-save").textContent = "✔ Guardado";
    setTimeout(() => ($("btn-save").textContent = "Guardar ajustes"), 1500);
  });
  $("btn-reset").addEventListener("click", () => {
    if (confirm("¿Seguro que querés borrar todos los avances? No se puede deshacer.")) {
      Object.assign(store, { words: {}, sessions: [], level: 1 });
      save(); pushCloud(); renderProgress();
    }
  });

  $("btn-share").addEventListener("click", async () => {
    const link = familyLink();
    if (!link) return;
    const text = "Avances" + (store.name ? " de " + store.name : "") + " en el juego de palabras: " + link;
    if (navigator.share) {
      try { await navigator.share({ title: "Avances", text }); return; } catch (e) { /* cancelado */ }
    }
    window.open("https://wa.me/?text=" + encodeURIComponent(text), "_blank");
  });
  // Pasar a otro celular: con el código del celular anterior vuelven todos sus jugadores
  $("btn-restore").addEventListener("click", async () => {
    const code = $("restore-code").value.trim().toLowerCase();
    const msg = $("restore-msg");
    if (!UUID_RE.test(code)) { msg.textContent = "Ese código no tiene el formato correcto."; return; }
    msg.textContent = "Buscando…";
    try {
      const rows = await rpc("juego_leer_hogar", { p_hogar: code });
      if (!rows || !rows.length) { msg.textContent = "No encontré jugadores con ese código."; return; }
      const names = rows.map((r) => (r.datos && r.datos.name) || "Jugador").join(", ");
      if (!confirm("Encontré: " + names + ". Se van a reemplazar los jugadores de este celular. ¿Seguir?")) { msg.textContent = ""; return; }
      db = { v: 2, hogar: code, current: null, players: {} };
      rows.forEach((r) => {
        const pl = Object.assign(newPlayer("Jugador"), r.datos || {},
          { cloud: { code: r.codigo, family: r.codigo_familia, last: r.actualizado, pending: false } });
        db.players[pl.id] = pl;
      });
      store = null;
      save();
      msg.textContent = "✔ Listo, recuperé " + rows.length + (rows.length === 1 ? " jugador." : " jugadores.");
      showWho();
    } catch (e) { msg.textContent = "No se pudo conectar. Probá de nuevo con internet."; }
  });

  // ---------------- ¿Quién juega? ----------------
  function selectPlayer(id) {
    db.current = id;
    store = db.players[id];
    save();
    renderHome();
    show("screen-home");
  }
  function showWho() {
    const list = $("who-list");
    list.innerHTML = "";
    const pls = playersList();
    pls.forEach((pl) => {
      const b = document.createElement("button");
      b.className = "big-btn primary";
      const lp = lastPlayed(pl);
      const days = lp ? Math.floor((Date.now() - lp) / 86400000) : -1;
      const when = days < 0 ? "Todavía no jugó" : days === 0 ? "Jugó hoy" : days === 1 ? "Jugó ayer" : "Jugó hace " + days + " días";
      b.innerHTML = '<span class="ico">👤</span><span><b></b><small></small></span>';
      b.querySelector("b").textContent = pl.name;
      b.querySelector("small").textContent = when;
      b.addEventListener("click", () => selectPlayer(pl.id));
      list.appendChild(b);
    });
    $("who-title").textContent = pls.length ? "¿Quién juega?" : "¡Bienvenido!";
    $("new-player").hidden = pls.length > 0;
    $("btn-new-player").hidden = pls.length === 0;
    $("new-name").value = "";
    $("new-msg").textContent = "";
    $("restore-box").hidden = pls.length > 0;
    show("screen-who");
  }
  $("btn-switch").addEventListener("click", showWho);
  $("btn-new-player").addEventListener("click", () => {
    $("new-player").hidden = false;
    $("btn-new-player").hidden = true;
    $("new-name").focus();
  });
  function createPlayer() {
    const name = $("new-name").value.trim().replace(/\s+/g, " ");
    if (!norm(name)) { $("new-msg").textContent = "Escribí tu nombre para empezar."; return; }
    if (nameTaken(name)) { $("new-msg").textContent = "Ya hay un jugador con ese nombre: tocá su botón de arriba."; return; }
    const pl = newPlayer(name.charAt(0).toUpperCase() + name.slice(1));
    db.players[pl.id] = pl;
    selectPlayer(pl.id);
    pushCloud(pl);
  }
  $("btn-create").addEventListener("click", createPlayer);
  $("new-name").addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); createPlayer(); } });

  // Exponer funciones para pruebas
  window.__juego = { norm, stem, check, firstSyllable, lev };

  buildKeyboard();
  if (familyParam && UUID_RE.test(familyParam)) {
    startFamilyView(familyParam);
  } else {
    db = loadDb();
    save();
    if (db.current && db.players[db.current]) selectPlayer(db.current);
    else showWho();
    pushAll();
  }
})();
