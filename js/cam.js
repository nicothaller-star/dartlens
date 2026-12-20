// Handy als Kamera: verbinden, Scheibe automatisch einmessen, Darts erkennen und ans iPad senden.
// Das Video wird direkt vom Browser angezeigt (flüssig), gerechnet wird in einem Hintergrund-Thread.
import { joinRoom } from './net.js';
import { fromPoints, apply, invert, mul, estimateFocal } from './homography.js?v=4';
import { CALIB, R } from './board.js';

const $ = (s) => document.querySelector(s);
const STORE = 'dartlens-cam-v2';
const PROC_LONG = 640; // längste Seite des verarbeiteten Ausschnitts (Pixel)
const DIGI_MAX = 4; // Digital-Zoom, wenn die Kamera keinen eigenen Zoom kann

export function startCam(root, code) {
  root.innerHTML = `
  <section class="cam">
    <div class="camhead"><strong>Kamera</strong> <span class="mute" style="font-size:12px">v4</span> <span id="cst">Verbinde mit Raum ${code} …</span></div>
    <div class="stage" id="stage">
      <video id="vid" playsinline muted autoplay></video>
      <canvas id="view"></canvas>
      <canvas id="loupe" hidden></canvas>
      <div class="zoombar" id="zoombar">
        <button id="zout" class="zbtn" aria-label="Rauszoomen">−</button>
        <input id="zoom" type="range" min="1" max="4" step="0.1" value="1" aria-label="Zoom">
        <button id="zin" class="zbtn" aria-label="Reinzoomen">+</button>
        <span id="zval" class="zval">1.0×</span>
      </div>
    </div>
    <p id="hint" class="hint"></p>
    <div class="row" id="autobtns">
      <button id="manual" class="ghost small">Von Hand markieren</button>
    </div>
    <div class="row" id="calbtns" hidden>
      <button id="cundo" class="ghost">Punkt zurück</button>
      <button id="cauto" class="ghost">Wieder automatisch</button>
      <button id="cdone" class="primary" disabled>Fertig markiert</button>
    </div>
    <div class="row" id="runbtns" hidden>
      <button id="recal" class="ghost">Neu einmessen</button>
      <button id="rref" class="ghost">Scheibe neu aufnehmen</button>
      <label class="sens">Empfindlichkeit <input id="sens" type="range" min="1" max="10" value="7"></label>
    </div>
    <canvas id="maskview" class="maskview" hidden></canvas>
  </section>`;

  const stage = $('#stage'), video = $('#vid');
  const view = $('#view'), vctx = view.getContext('2d');
  const loupe = $('#loupe'), lctx = loupe.getContext('2d');
  const proc = document.createElement('canvas'), pctx = proc.getContext('2d', { willReadFrequently: true });
  const full = document.createElement('canvas'), fctx = full.getContext('2d', { willReadFrequently: true });
  let track = null; // Video-Spur (für echten Kamera-Zoom)
  let mode = 'auto'; // auto | manual | run
  let Hfull = null; // Scheibe (mm) -> Videobild (px)
  let calInfo = null; // letzte Messung (Punkte, Anzahl)
  let pts = []; // nur für "von Hand": Punkte im Videobild (px)
  let crop = null; // verarbeiteter Ausschnitt { x, y, w, h, s } (Video-px, Skala)
  let detOn = false, detState = 'idle', detChange = 0;
  let last = null, fps = 0, frames = 0, autoTimer = null, trackTimer = null, zoomTimer = null;
  let dirty = true;
  const busy = { frame: 0, auto: 0, refine: 0 };
  // Zoom: hw = echter Kamera-Zoom, sonst digital (nur Anzeige; erkannt wird ohnehin nur der Scheiben-Ausschnitt)
  const zoom = { hw: null, value: 1, digital: 1 };
  const sens = $('#sens');
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(STORE)) || {}; } catch { /* leer */ }
  if (saved.sens) sens.value = saved.sens;
  const save = () => { try { localStorage.setItem(STORE, JSON.stringify({ sens: +sens.value, zoom: zoom.value })); } catch { /* leer */ } };

  const status = (t) => { $('#cst').textContent = t; };
  const net = joinRoom(code, {
    onOpen: () => { status(`Verbunden mit Raum ${code}`); net.send({ type: 'hello' }); },
    onMsg: (m) => {
      if (m.type === 'reset' && detOn) engine.post({ type: 'reset' });
      if (m.type === 'sens') { sens.value = m.value; engine.post({ type: 'sens', value: m.value }); }
    },
    onClose: () => status('Verbindung weg, verbinde neu …'),
    onError: (e) => status(e.type === 'peer-unavailable' ? `Raum ${code} nicht gefunden, versuche weiter …` : 'Verbindungsproblem, versuche weiter …'),
  });

  // --- Hintergrund-Rechner ---------------------------------------------------
  const engine = makeEngine(onEngine, () => {
    busy.frame = busy.auto = busy.refine = 0;
    if (mode === 'auto') tryAuto();
    if (mode === 'run' && Hfull) startDetector();
  });

  function onEngine(m) {
    if (m.type === 'frame') {
      busy.frame = 0;
      if (m.state) { detState = m.state; detChange = m.change; }
      const ev = m.ev;
      if (ev && ev.type === 'dart' && crop) {
        const c = crop;
        const toVid = (p) => ({ x: p.x / c.s + c.x, y: p.y / c.s + c.y });
        last = { tip: toVid(ev.tipImg), end: toVid(ev.endImg), t: Date.now() };
        dirty = true;
        net.send({ type: 'dart', tip: ev.tip, dir: ev.dir, len: ev.len, area: ev.area, q: ev.q, seq: ev.seq });
        if (m.mask) showMask(m.mask);
      } else if (ev && ev.type === 'takeout') {
        net.send({ type: 'takeout' });
      }
    } else if (m.type === 'auto') {
      busy.auto = 0;
      autoDone(m.r);
    } else if (m.type === 'refine') {
      busy.refine = 0;
      if (m.id === 'manual') manualDone(m.r);
      else trackDone(m.r);
    }
  }

  // --- Kamera starten ----------------------------------------------------------
  navigator.mediaDevices
    .getUserMedia({ video: { facingMode: 'environment', width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 30 } }, audio: false })
    .then((stream) => { video.srcObject = stream; track = stream.getVideoTracks()[0]; return video.play(); })
    .then(async () => {
      await waitSize();
      full.width = video.videoWidth; full.height = video.videoHeight;
      try { setupZoom(); } catch (e) { console.warn('Zoom-Setup', e); }
      resize();
      if (saved.zoom > 1) await setZoom(saved.zoom, false);
      setMode('auto');
      requestAnimationFrame(draw);
      setInterval(tick, 50);
      setInterval(() => { net.send({ type: 'status', mode, change: detChange, state: detState, fps, points: calInfo?.used || 0 }); fps = frames; frames = 0; }, 1000);
      try { navigator.wakeLock?.request('screen'); } catch { /* egal */ }
    })
    .catch((e) => status('Kamera nicht verfügbar: ' + e.message));

  function waitSize() {
    return new Promise((ok) => { const t = () => (video.videoWidth ? ok() : setTimeout(t, 50)); t(); });
  }

  // --- Anzeige: Video skalieren, Zoom, Overlay ----------------------------------
  let disp = { base: 1, ox: 0, oy: 0, k: 1 }; // Video-px -> Bildschirm-px: (u - ox) * k
  function resize() {
    const vw = video.videoWidth || 16, vh = video.videoHeight || 9;
    const box = stage.parentElement.getBoundingClientRect();
    const ar = vw / vh;
    const w = Math.min(box.width - 24, window.innerHeight * 0.62 * ar);
    const h = w / ar;
    stage.style.height = h + 'px';
    stage.style.width = w + 'px';
    view.width = Math.round(w * devicePixelRatio);
    view.height = Math.round(h * devicePixelRatio);
    view.style.width = w + 'px';
    view.style.height = h + 'px';
    video.style.width = w + 'px';
    video.style.height = h + 'px';
    disp.base = w / vw;
    layoutVideo();
  }
  window.addEventListener('resize', resize);

  // Digital-Zoom: Ausschnitt um die Scheibe (oder die Bildmitte) vergrößern
  function layoutVideo() {
    const vw = video.videoWidth || 1, vh = video.videoHeight || 1, z = zoom.digital;
    let cx = vw / 2, cy = vh / 2;
    if (Hfull && z > 1) { const c = apply(Hfull, 0, 0); cx = c.x; cy = c.y; }
    const hw = vw / z / 2, hh = vh / z / 2;
    cx = Math.min(vw - hw, Math.max(hw, cx)); cy = Math.min(vh - hh, Math.max(hh, cy));
    disp.ox = cx - hw; disp.oy = cy - hh; disp.k = disp.base * z;
    video.style.transformOrigin = '0 0';
    video.style.transform = z > 1 ? `translate(${-disp.ox * disp.k}px, ${-disp.oy * disp.k}px) scale(${z})` : '';
    dirty = true;
  }

  // Zoom-Leiste: echter Kamera-Zoom, wenn das Handy ihn anbietet, sonst digital
  function setupZoom() {
    let cap = null;
    try { cap = track?.getCapabilities?.().zoom; } catch { /* nicht unterstützt */ }
    const z = $('#zoom');
    if (cap && cap.max > cap.min) {
      zoom.hw = { min: cap.min, max: Math.min(cap.max, 10), step: cap.step || 0.1 };
      z.min = zoom.hw.min; z.max = zoom.hw.max; z.step = zoom.hw.step;
      try { zoom.value = track.getSettings().zoom || zoom.hw.min; } catch { zoom.value = zoom.hw.min; }
    } else {
      z.min = 1; z.max = DIGI_MAX; z.step = 0.1; zoom.value = 1;
    }
    z.value = zoom.value;
    $('#zoombar').hidden = false;
    showZoom();
    z.oninput = () => setZoom(+z.value);
    $('#zin').onclick = () => setZoom(zoom.value * 1.25);
    $('#zout').onclick = () => setZoom(zoom.value / 1.25);
  }
  const showZoom = () => { $('#zval').textContent = zoom.value.toFixed(1) + '×'; };

  async function setZoom(v, user = true) {
    const z = $('#zoom');
    v = Math.min(+z.max, Math.max(+z.min, v));
    if (Math.abs(v - zoom.value) < 1e-3 && user) return;
    zoom.value = v; z.value = v; showZoom();
    if (zoom.hw && !(await hwZoom(v))) {
      // Kamera nimmt den Zoom nicht an (manche iPhones/Browser): auf Digital-Zoom umschalten
      zoom.hw = null;
      z.min = 1; z.max = DIGI_MAX; z.step = 0.1;
      v = Math.min(DIGI_MAX, Math.max(1, v)); zoom.value = v; z.value = v; showZoom();
      console.warn('Kamera-Zoom geht nicht, nutze Digital-Zoom');
    }
    if (zoom.hw) {
      // Das Bild ist jetzt ein anderes: nach kurzer Ruhe neu einmessen
      if (user) {
        clearTimeout(zoomTimer);
        Hfull = null; calInfo = null; last = null; detOn = false; dirty = true;
        $('#hint').textContent = 'Zoom geändert, messe gleich neu ein …';
        zoomTimer = setTimeout(() => { if (mode !== 'manual') setMode('auto'); }, 900);
      }
    } else {
      zoom.digital = v;
      layoutVideo();
    }
    if (user) save();
  }

  // Echten Kamera-Zoom setzen und prüfen, ob die Kamera ihn wirklich übernommen hat
  async function hwZoom(v) {
    const took = () => { try { const z = track.getSettings().zoom; return typeof z === 'number' && Math.abs(z - v) <= Math.max(0.15, v * 0.05); } catch { return false; } };
    for (const c of [{ zoom: v }, { advanced: [{ zoom: v }] }]) {
      try { await track.applyConstraints(c); } catch { continue; }
      if (took()) return true;
      await new Promise((ok) => setTimeout(ok, 150));
      if (took()) return true;
    }
    return false;
  }

  // iPhone: eigenes Seiten-Zoomen mit zwei Fingern auf dem Kamerabild abschalten
  for (const ev of ['gesturestart', 'gesturechange']) stage.addEventListener(ev, (e) => e.preventDefault());

  // Zwei Finger auf dem Bild: zoomen
  const touches = new Map();
  let pinch = null;
  stage.addEventListener('pointerdown', (e) => { touches.set(e.pointerId, e); if (touches.size === 2) { const [a, b] = [...touches.values()]; pinch = { d: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY), z: zoom.value }; drag = -1; loupe.hidden = true; } });
  stage.addEventListener('pointermove', (e) => {
    if (!touches.has(e.pointerId)) return;
    touches.set(e.pointerId, e);
    if (pinch && touches.size === 2) { const [a, b] = [...touches.values()]; const d = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY); setZoom(pinch.z * (d / pinch.d)); }
  });
  const lift = (e) => { touches.delete(e.pointerId); if (touches.size < 2) pinch = null; };
  stage.addEventListener('pointerup', lift);
  stage.addEventListener('pointercancel', lift);

  // --- Bilder holen --------------------------------------------------------------
  function grabFull() {
    fctx.drawImage(video, 0, 0, full.width, full.height);
    const d = fctx.getImageData(0, 0, full.width, full.height);
    return { data: d.data, w: full.width, h: full.height };
  }

  // Nur den Bereich um die Scheibe verarbeiten: mehr Bildpunkte pro Dart, weniger Rechenarbeit
  function makeCrop() {
    const vw = full.width, vh = full.height;
    let x0 = vw, y0 = vh, x1 = 0, y1 = 0;
    for (let a = 0; a < 64; a++) {
      const t = (a / 64) * 2 * Math.PI;
      const p = apply(Hfull, 240 * Math.sin(t), 240 * Math.cos(t));
      if (!Number.isFinite(p.x)) continue;
      x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y); x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y);
    }
    const m = 0.05 * Math.max(x1 - x0, y1 - y0);
    x0 = Math.max(0, Math.floor(x0 - m)); y0 = Math.max(0, Math.floor(y0 - m));
    x1 = Math.min(vw, Math.ceil(x1 + m)); y1 = Math.min(vh, Math.ceil(y1 + m));
    if (x1 - x0 < 64 || y1 - y0 < 64) { x0 = 0; y0 = 0; x1 = vw; y1 = vh; }
    const w = x1 - x0, h = y1 - y0;
    const s = Math.min(1, PROC_LONG / Math.max(w, h));
    return { x: x0, y: y0, w, h, s, pw: Math.max(32, Math.round(w * s)), ph: Math.max(32, Math.round(h * s)) };
  }

  // Abbildung Verarbeitungsbild -> Scheibe, dazu die Optik (Brennweite, Bildmitte) im Ausschnitt
  function procSetup(c) {
    const S = [c.s, 0, -c.x * c.s, 0, c.s, -c.y * c.s, 0, 0, 1];
    const vw = full.width, vh = full.height, L = Math.max(vw, vh);
    let f = estimateFocal(Hfull, vw / 2, vh / 2);
    if (!(f > 0.4 * L && f < 6 * L)) f = 0.78 * L * (zoom.hw ? zoom.value / (zoom.hw.min || 1) : 1);
    return { Hi2b: invert(mul(S, Hfull)), optik: { f: f * c.s, cx: (vw / 2 - c.x) * c.s, cy: (vh / 2 - c.y) * c.s } };
  }

  function startDetector() {
    crop = makeCrop();
    proc.width = crop.pw; proc.height = crop.ph;
    const { Hi2b, optik } = procSetup(crop);
    engine.post({ type: 'det', opt: { w: crop.pw, h: crop.ph, Hi2b, optik, sensitivity: +sens.value } });
    detOn = true; detState = 'idle';
  }

  function setMode(m) {
    mode = m;
    clearTimeout(autoTimer);
    clearInterval(trackTimer);
    detOn = false;
    dirty = true;
    $('#autobtns').hidden = m !== 'auto';
    $('#calbtns').hidden = m !== 'manual';
    $('#runbtns').hidden = m !== 'run';
    $('#maskview').hidden = m !== 'run';
    if (m === 'auto') { Hfull = null; calInfo = null; tryAuto(); }
    if (m === 'manual') { pts = []; Hfull = null; updateHint(); }
    if (m === 'run') {
      startDetector();
      layoutVideo();
      const small = boardSmall();
      $('#hint').textContent = (calInfo
        ? `Scheibe an ${calInfo.used} Punkten eingemessen. Wirf einfach, neue Darts werden erkannt.`
        : 'Läuft. Wirf einfach, neue Darts werden erkannt.') + (small ? ' Tipp: Die Scheibe ist klein im Bild, zoom etwas rein (+ oder zwei Finger).' : '');
      trackTimer = setInterval(trackBoard, 12000);
    }
  }

  // Scheibe nimmt weniger als ein Viertel der Bildhöhe ein?
  function boardSmall() {
    if (!Hfull || zoom.digital > 1) return false;
    const a = apply(Hfull, 0, 170), b = apply(Hfull, 0, -170), c = apply(Hfull, 170, 0), d = apply(Hfull, -170, 0);
    const size = Math.max(Math.hypot(a.x - b.x, a.y - b.y), Math.hypot(c.x - d.x, c.y - d.y));
    return size < 0.3 * Math.min(full.width, full.height) && (!zoom.hw || zoom.value < +$('#zoom').max);
  }

  // Automatisch einmessen, bis es klappt (rechnet im Hintergrund)
  function tryAuto() {
    if (mode !== 'auto') return;
    if (busy.auto && Date.now() - busy.auto < 8000) { autoTimer = setTimeout(tryAuto, 300); return; }
    const img = grabFull();
    busy.auto = Date.now();
    engine.post({ type: 'auto', img }, [img.data.buffer]);
  }

  function autoDone(r) {
    if (mode !== 'auto') return;
    dirty = true;
    if (r.ok) {
      Hfull = r.H;
      wire = r.w ?? 0;
      calInfo = { used: r.used, total: r.total, points: r.points, err: r.err, t: Date.now() };
      $('#hint').textContent = `Scheibe erkannt: ${r.used} Messpunkte, Abweichung ${r.err.toFixed(1)} Pixel. Startet gleich …`;
      autoTimer = setTimeout(() => mode === 'auto' && setMode('run'), 1800);
      return;
    }
    calInfo = r.points ? { used: r.used, points: r.points, t: Date.now() } : null;
    Hfull = r.H || null;
    $('#hint').innerHTML = `Suche die Scheibe … <span class="mute">(${r.why || 'noch nicht sicher'})</span><br>Tipp: Die ganze Scheibe muss im Bild sein. Ist sie klein, zoom rein (+ oder zwei Finger). Das Handy nicht zu flach neben die Scheibe stellen, eher schräg von vorne.`;
    autoTimer = setTimeout(tryAuto, 1200);
  }

  // Laufend nachführen: falls das Handy leicht verrutscht ist, neu einpassen
  function trackBoard() {
    if (mode !== 'run' || !detOn || detState !== 'idle' || busy.refine) return;
    const img = grabFull();
    busy.refine = Date.now();
    engine.post({ type: 'refine', id: 'track', img, H: Hfull, ranges: [4, 2.5, 1.6], wire }, [img.data.buffer]);
  }

  function trackDone(r) {
    if (mode !== 'run' || !r || r.used < r.total * 0.5 || r.err > 1.3) return;
    let shift = 0;
    for (const [x, y] of [[0, 0], [170, 0], [-170, 0], [0, 170], [0, -170]]) {
      const a = apply(Hfull, x, y), b = apply(r.H, x, y); shift = Math.max(shift, Math.hypot(a.x - b.x, a.y - b.y));
    }
    Hfull = r.H;
    calInfo = { used: r.used, total: r.total, points: r.points, err: r.err, t: Date.now() };
    dirty = true;
    if (shift > 1.5) { startDetector(); layoutVideo(); status('Handy hat sich bewegt, neu eingemessen'); }
    else { const { Hi2b, optik } = procSetup(crop); engine.post({ type: 'setH', Hi2b, optik }); }
  }

  function updateHint() {
    if (mode !== 'manual') return;
    $('#cdone').disabled = pts.length < 4;
    $('#hint').innerHTML = pts.length < 4
      ? `Tippe auf den <b>äußeren Rand des Doppelrings</b> genau in der Mitte vom Feld <b>${CALIB[pts.length].label}</b> (${pts.length + 1} von 4).`
      : 'Prüfe, ob die Linien auf den Drähten liegen. Punkte kannst du verschieben.';
    dirty = true;
  }

  // --- Overlay zeichnen (nur wenn sich etwas geändert hat) ------------------------
  let lastDraw = 0;
  function draw(now) {
    requestAnimationFrame(draw);
    // Messpunkte und letzter Dart verschwinden nach einer Weile: dann einmal neu zeichnen
    if (!dirty && now - lastDraw < 500) return;
    dirty = false; lastDraw = now;
    const W = view.width, Hh = view.height, dpr = devicePixelRatio;
    const kk = disp.k * dpr;
    const M = [kk, 0, -disp.ox * kk, 0, kk, -disp.oy * kk, 0, 0, 1]; // Video-px -> Canvas-px
    const sc = (p) => ({ x: (p.x - disp.ox) * kk, y: (p.y - disp.oy) * kk });
    vctx.clearRect(0, 0, W, Hh);
    let Hd = null;
    if (Hfull) Hd = mul(M, Hfull);
    else if (mode === 'manual' && pts.length === 4) Hd = mul(M, fromPoints(CALIB, pts));
    if (Hd) {
      vctx.strokeStyle = mode === 'run' ? 'rgba(255,212,0,.45)' : 'rgba(255,212,0,.9)';
      vctx.lineWidth = dpr;
      vctx.beginPath();
      for (const r of [R.bullOut, R.tripleIn, R.tripleOut, R.doubleIn, R.doubleOut]) {
        for (let a = 0; a <= 72; a++) { const q = apply(Hd, r * Math.sin((a / 72) * 6.2832), r * Math.cos((a / 72) * 6.2832)); a ? vctx.lineTo(q.x, q.y) : vctx.moveTo(q.x, q.y); }
      }
      for (let i = 0; i < 20; i++) {
        const a = ((i * 18 - 9) * Math.PI) / 180;
        const p1 = apply(Hd, R.bullOut * Math.sin(a), R.bullOut * Math.cos(a)), p2 = apply(Hd, R.doubleOut * Math.sin(a), R.doubleOut * Math.cos(a));
        vctx.moveTo(p1.x, p1.y); vctx.lineTo(p2.x, p2.y);
      }
      vctx.stroke();
      const t = apply(Hd, 0, 192);
      vctx.fillStyle = '#ffd400'; vctx.font = `bold ${14 * dpr}px sans-serif`; vctx.textAlign = 'center';
      vctx.fillText('20', t.x, t.y);
    }
    if (calInfo?.points && Date.now() - calInfo.t < (mode === 'run' ? 2500 : 60000)) {
      vctx.fillStyle = mode === 'auto' && !Hfull ? '#ff6b5e' : '#3dff8a';
      for (const p of calInfo.points) { const q = sc(p); vctx.fillRect(q.x - dpr, q.y - dpr, 2 * dpr, 2 * dpr); }
    }
    if (mode === 'manual') {
      vctx.strokeStyle = '#ffd400'; vctx.fillStyle = '#ffd400'; vctx.lineWidth = 2 * dpr; vctx.textAlign = 'left';
      pts.forEach((p, i) => {
        const q = sc(p);
        vctx.beginPath(); vctx.arc(q.x, q.y, 7 * dpr, 0, 7); vctx.stroke();
        vctx.font = `${14 * dpr}px sans-serif`; vctx.fillText(CALIB[i].label, q.x + 12 * dpr, q.y - 10 * dpr);
      });
    }
    if (mode === 'run' && last && Date.now() - last.t < 4000) {
      const a = sc(last.tip), b = sc(last.end);
      vctx.strokeStyle = '#00e5ff'; vctx.lineWidth = 3 * dpr;
      vctx.beginPath(); vctx.moveTo(a.x, a.y); vctx.lineTo(b.x, b.y); vctx.stroke();
      vctx.fillStyle = '#00e5ff'; vctx.beginPath(); vctx.arc(a.x, a.y, 6 * dpr, 0, 7); vctx.fill();
    }
  }

  // --- Erkennung: Ausschnitt an den Hintergrund-Rechner schicken -----------------
  function tick() {
    if (mode !== 'run' || !detOn || video.readyState < 2 || !crop) return;
    if (busy.frame && Date.now() - busy.frame < 2000) return; // altes Bild noch in Arbeit: auslassen statt stauen
    pctx.drawImage(video, crop.x, crop.y, crop.w, crop.h, 0, 0, crop.pw, crop.ph);
    const img = pctx.getImageData(0, 0, crop.pw, crop.ph);
    frames++;
    busy.frame = Date.now();
    engine.post({ type: 'frame', data: img.data, w: crop.pw, h: crop.ph }, [img.data.buffer]);
  }

  function showMask({ m, roi, w, h }) {
    const c = $('#maskview'); c.width = w; c.height = h;
    const ctx = c.getContext('2d'); const im = ctx.createImageData(w, h);
    for (let i = 0; i < m.length; i++) { const v = m[i] ? 255 : roi[i] ? 30 : 0; im.data[i * 4] = v; im.data[i * 4 + 1] = v; im.data[i * 4 + 2] = v; im.data[i * 4 + 3] = 255; }
    ctx.putImageData(im, 0, 0);
  }

  // --- Von Hand: Antippen und Verschieben der 4 Punkte (Notlösung) ------------------
  let drag = -1, lastP = null;
  const toVideo = (e) => { const r = view.getBoundingClientRect(); return { x: (e.clientX - r.left) / disp.k + disp.ox, y: (e.clientY - r.top) / disp.k + disp.oy }; };
  view.addEventListener('pointerdown', (e) => {
    if (mode !== 'manual' || pinch || touches.size > 1) return;
    const p = toVideo(e);
    let best = -1, bd = 36 / disp.k;
    pts.forEach((q, i) => { const d = Math.hypot(q.x - p.x, q.y - p.y); if (d < bd) { bd = d; best = i; } });
    if (best < 0 && pts.length < 4) { pts.push({ x: p.x, y: p.y }); best = pts.length - 1; updateHint(); }
    if (best >= 0) { drag = best; lastP = p; view.setPointerCapture(e.pointerId); showLoupe(); }
  });
  view.addEventListener('pointermove', (e) => {
    if (drag < 0 || pinch) return;
    const p = toVideo(e);
    pts[drag].x += (p.x - lastP.x) * 0.35;
    pts[drag].y += (p.y - lastP.y) * 0.35;
    lastP = p;
    dirty = true;
    showLoupe();
  });
  const end = () => { drag = -1; loupe.hidden = true; };
  view.addEventListener('pointerup', end);
  view.addEventListener('pointercancel', end);

  function showLoupe() {
    if (drag < 0) return;
    loupe.hidden = false;
    const S = 150; loupe.width = S * devicePixelRatio; loupe.height = S * devicePixelRatio;
    loupe.style.width = loupe.style.height = S + 'px';
    const q = pts[drag];
    const src = S / 4 / disp.k;
    lctx.imageSmoothingEnabled = false;
    lctx.drawImage(video, q.x - src / 2, q.y - src / 2, src, src, 0, 0, loupe.width, loupe.height);
    lctx.strokeStyle = '#ffd400'; lctx.lineWidth = 2;
    const c = loupe.width / 2;
    lctx.beginPath(); lctx.moveTo(c - 14, c); lctx.lineTo(c + 14, c); lctx.moveTo(c, c - 14); lctx.lineTo(c, c + 14); lctx.stroke();
  }

  let H4 = null;
  let wire = 0; // halbe Drahtbreite (mm) aus dem Einmessen, fürs Nachführen
  function manualDone(r) {
    Hfull = r && r.used > r.total * 0.4 ? r.H : H4;
    calInfo = r ? { used: r.used, total: r.total, points: r.points, err: r.err, t: Date.now() } : null;
    setMode('run');
  }

  $('#manual').onclick = () => setMode('manual');
  $('#cauto').onclick = () => setMode('auto');
  $('#cundo').onclick = () => { pts.pop(); updateHint(); };
  $('#cdone').onclick = () => {
    // 4 Punkte als Start, dann automatisch an allen Kanten nachschärfen
    H4 = fromPoints(CALIB, pts);
    const img = grabFull();
    busy.refine = Date.now();
    wire = 1;
    engine.post({ type: 'refine', id: 'manual', img, H: H4, ranges: [8, 5, 3, 2, 1.6], wire }, [img.data.buffer]);
  };
  $('#recal').onclick = () => setMode('auto');
  $('#rref').onclick = () => engine.post({ type: 'reset' });
  sens.oninput = () => { engine.post({ type: 'sens', value: +sens.value }); save(); };
}

// Hintergrund-Thread starten. Falls der Browser das nicht kann, wird auf dem Hauptthread gerechnet.
function makeEngine(onMsg, onRestart) {
  let worker = null, local = null;
  const queue = [];
  const goLocal = () => {
    worker = null;
    import('./camworker.js?v=4').then((mod) => {
      local = mod.handle;
      onRestart();
      for (const m of queue.splice(0)) post(m);
    });
  };
  try {
    worker = new Worker(new URL('./camworker.js?v=4', import.meta.url), { type: 'module' });
    worker.onmessage = (e) => onMsg(e.data);
    worker.onerror = (e) => { e.preventDefault?.(); console.warn('Hintergrund-Rechner geht nicht, rechne direkt', e.message); goLocal(); };
  } catch { goLocal(); }
  function post(m, transfer) {
    if (worker) { worker.postMessage(m, transfer || []); return; }
    if (!local) { if (m.type !== 'frame') queue.push(m); return; }
    setTimeout(() => { const out = local(m); if (out) onMsg(out); }, 0);
  }
  return { post };
}
