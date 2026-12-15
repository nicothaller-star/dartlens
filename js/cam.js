// Handy als Kamera: verbinden, Scheibe automatisch einmessen, Darts erkennen und ans iPad senden.
import { joinRoom } from './net.js';
import { Detector } from './detector.js';
import { fromPoints, apply, invert, mul } from './homography.js';
import { autoCalibrate, refine } from './autocal.js';
import { CALIB, R } from './board.js';

const $ = (s) => document.querySelector(s);
const STORE = 'dartlens-cam-v2';

export function startCam(root, code) {
  root.innerHTML = `
  <section class="cam">
    <div class="camhead"><strong>Kamera</strong> <span id="cst">Verbinde mit Raum ${code} …</span></div>
    <div class="stage"><canvas id="view"></canvas><canvas id="loupe" hidden></canvas></div>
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

  const view = $('#view'), vctx = view.getContext('2d');
  const loupe = $('#loupe'), lctx = loupe.getContext('2d');
  const video = document.createElement('video');
  video.playsInline = true; video.muted = true; video.setAttribute('playsinline', '');
  const proc = document.createElement('canvas'), pctx = proc.getContext('2d', { willReadFrequently: true });
  const full = document.createElement('canvas'), fctx = full.getContext('2d', { willReadFrequently: true });
  let mode = 'auto'; // auto | manual | run
  let Hfull = null; // Scheibe (mm) -> Videobild (px)
  let calInfo = null; // letzte automatische Messung (Punkte, Anzahl)
  let pts = []; // nur für "von Hand": normierte Punkte
  let det = null, last = null, fps = 0, frames = 0, autoTimer = null, trackTimer = null;
  const sens = $('#sens');
  try { const s = JSON.parse(localStorage.getItem(STORE)); if (s?.sens) sens.value = s.sens; } catch { /* leer */ }

  const status = (t) => { $('#cst').textContent = t; };
  const net = joinRoom(code, {
    onOpen: () => { status(`Verbunden mit Raum ${code}`); net.send({ type: 'hello' }); },
    onMsg: (m) => {
      if (m.type === 'reset' && det) det.reset();
      if (m.type === 'sens' && det) { det.setSensitivity(m.value); sens.value = m.value; }
    },
    onClose: () => status('Verbindung weg, verbinde neu …'),
    onError: (e) => status(e.type === 'peer-unavailable' ? `Raum ${code} nicht gefunden, versuche weiter …` : 'Verbindungsproblem, versuche weiter …'),
  });

  navigator.mediaDevices
    .getUserMedia({ video: { facingMode: 'environment', width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false })
    .then((stream) => { video.srcObject = stream; return video.play(); })
    .then(() => {
      const vw = video.videoWidth, vh = video.videoHeight;
      full.width = vw; full.height = vh;
      const long = 640; // mehr Bildpunkte pro Pfeil
      proc.width = vw >= vh ? long : Math.round((long * vw) / vh);
      proc.height = vw >= vh ? Math.round((long * vh) / vw) : long;
      resize();
      setMode('auto');
      requestAnimationFrame(draw);
      setInterval(tick, 50);
      setInterval(() => { net.send({ type: 'status', mode, change: det?.lastChange ?? 0, state: det?.state, fps, points: calInfo?.used || 0 }); fps = frames; frames = 0; }, 1000);
      try { navigator.wakeLock?.request('screen'); } catch { /* egal */ }
    })
    .catch((e) => status('Kamera nicht verfügbar: ' + e.message));

  function resize() {
    const box = view.parentElement.getBoundingClientRect();
    const ar = video.videoWidth / video.videoHeight || 16 / 9;
    const w = Math.min(box.width, window.innerHeight * 0.62 * ar);
    view.width = Math.round(w * devicePixelRatio);
    view.height = Math.round((w / ar) * devicePixelRatio);
    view.style.width = w + 'px';
    view.style.height = w / ar + 'px';
  }
  window.addEventListener('resize', resize);

  function grabFull() {
    fctx.drawImage(video, 0, 0, full.width, full.height);
    return { data: fctx.getImageData(0, 0, full.width, full.height).data, w: full.width, h: full.height };
  }

  // Homographie vom Videobild auf die Verarbeitungsgröße umrechnen
  function procHi2b() {
    const S = [proc.width / full.width, 0, 0, 0, proc.height / full.height, 0, 0, 0, 1];
    return invert(mul(S, Hfull));
  }

  function setMode(m) {
    mode = m;
    clearTimeout(autoTimer);
    clearInterval(trackTimer);
    $('#autobtns').hidden = m !== 'auto';
    $('#calbtns').hidden = m !== 'manual';
    $('#runbtns').hidden = m !== 'run';
    $('#maskview').hidden = m !== 'run';
    if (m === 'auto') { Hfull = null; calInfo = null; tryAuto(); }
    if (m === 'manual') { pts = []; Hfull = null; updateHint(); }
    if (m === 'run') {
      det = new Detector({ w: proc.width, h: proc.height, Hi2b: procHi2b(), sensitivity: +sens.value });
      $('#hint').textContent = calInfo
        ? `Scheibe an ${calInfo.used} Punkten eingemessen. Wirf einfach, neue Darts werden erkannt.`
        : 'Läuft. Wirf einfach, neue Darts werden erkannt.';
      trackTimer = setInterval(track, 12000);
    }
  }

  // Automatisch einmessen, bis es klappt
  function tryAuto() {
    if (mode !== 'auto') return;
    let r;
    try { r = autoCalibrate(grabFull()); } catch (e) { r = { ok: false, why: e.message }; }
    if (r.ok) {
      Hfull = r.H;
      calInfo = { used: r.used, total: r.total, points: r.points, err: r.err, t: Date.now() };
      $('#hint').textContent = `Scheibe erkannt: ${r.used} Messpunkte, Abweichung ${r.err.toFixed(1)} Pixel. Startet gleich …`;
      autoTimer = setTimeout(() => mode === 'auto' && setMode('run'), 1800);
      return;
    }
    calInfo = r.points ? { used: r.used, points: r.points, t: Date.now() } : null;
    Hfull = r.H || null;
    $('#hint').innerHTML = `Suche die Scheibe … <span class="mute">(${r.why || 'noch nicht sicher'})</span><br>Tipp: Die ganze Scheibe muss im Bild sein. Das Handy nicht zu flach neben die Scheibe stellen, eher schräg von vorne.`;
    autoTimer = setTimeout(tryAuto, 1500);
  }

  // Laufend nachführen: falls das Handy leicht verrutscht ist, neu einpassen
  function track() {
    if (mode !== 'run' || !det || det.state !== 'idle') return;
    let r;
    try { r = refine(grabFull(), Hfull, [4, 2.5, 1.6]); } catch { return; }
    if (!r || r.used < r.total * 0.5 || r.err > 1.3) return;
    // wie weit hat sich die Abbildung bewegt?
    let shift = 0;
    for (const [x, y] of [[0, 0], [170, 0], [-170, 0], [0, 170], [0, -170]]) {
      const a = apply(Hfull, x, y), b = apply(r.H, x, y); shift = Math.max(shift, Math.hypot(a.x - b.x, a.y - b.y));
    }
    Hfull = r.H;
    calInfo = { used: r.used, total: r.total, points: r.points, err: r.err, t: Date.now() };
    if (shift > 1.5) { det = new Detector({ w: proc.width, h: proc.height, Hi2b: procHi2b(), sensitivity: +sens.value }); status('Handy hat sich bewegt, neu eingemessen'); }
    else det.setH(procHi2b());
  }

  function updateHint() {
    if (mode !== 'manual') return;
    $('#cdone').disabled = pts.length < 4;
    $('#hint').innerHTML = pts.length < 4
      ? `Tippe auf den <b>äußeren Rand des Doppelrings</b> genau in der Mitte vom Feld <b>${CALIB[pts.length].label}</b> (${pts.length + 1} von 4).`
      : 'Prüfe, ob die Linien auf den Drähten liegen. Punkte kannst du verschieben.';
  }

  // Zeichnen: Video + Board-Modell + Messpunkte
  function draw() {
    const W = view.width, H = view.height, k = W / full.width, dpr = devicePixelRatio;
    vctx.drawImage(video, 0, 0, W, H);
    let Hd = null;
    if (Hfull) Hd = mul([k, 0, 0, 0, k, 0, 0, 0, 1], Hfull);
    else if (mode === 'manual' && pts.length === 4) Hd = fromPoints(CALIB, pts.map((p) => ({ x: p.x * W, y: p.y * H })));
    if (Hd) {
      vctx.strokeStyle = mode === 'run' ? 'rgba(255,212,0,.45)' : 'rgba(255,212,0,.9)';
      vctx.lineWidth = dpr;
      for (const r of [R.bullOut, R.tripleIn, R.tripleOut, R.doubleIn, R.doubleOut]) {
        vctx.beginPath();
        for (let a = 0; a <= 72; a++) { const q = apply(Hd, r * Math.sin((a / 72) * 6.2832), r * Math.cos((a / 72) * 6.2832)); a ? vctx.lineTo(q.x, q.y) : vctx.moveTo(q.x, q.y); }
        vctx.stroke();
      }
      for (let i = 0; i < 20; i++) {
        const a = ((i * 18 - 9) * Math.PI) / 180;
        const p1 = apply(Hd, R.bullOut * Math.sin(a), R.bullOut * Math.cos(a)), p2 = apply(Hd, R.doubleOut * Math.sin(a), R.doubleOut * Math.cos(a));
        vctx.beginPath(); vctx.moveTo(p1.x, p1.y); vctx.lineTo(p2.x, p2.y); vctx.stroke();
      }
      const t = apply(Hd, 0, 192);
      vctx.fillStyle = '#ffd400'; vctx.font = `bold ${14 * dpr}px sans-serif`; vctx.textAlign = 'center';
      vctx.fillText('20', t.x, t.y);
    }
    // Messpunkte kurz anzeigen
    if (calInfo?.points && Date.now() - calInfo.t < (mode === 'run' ? 2500 : 60000)) {
      vctx.fillStyle = mode === 'auto' && !Hfull ? '#ff6b5e' : '#3dff8a';
      for (const p of calInfo.points) vctx.fillRect(p.x * k - dpr, p.y * k - dpr, 2 * dpr, 2 * dpr);
    }
    if (mode === 'manual') {
      vctx.strokeStyle = '#ffd400'; vctx.fillStyle = '#ffd400'; vctx.lineWidth = 2 * dpr;
      pts.forEach((p, i) => {
        vctx.beginPath(); vctx.arc(p.x * W, p.y * H, 7 * dpr, 0, 7); vctx.stroke();
        vctx.font = `${14 * dpr}px sans-serif`; vctx.fillText(CALIB[i].label, p.x * W + 12 * dpr, p.y * H - 10 * dpr);
      });
    }
    if (mode === 'run' && last && Date.now() - last.t < 4000) {
      const s = W / proc.width;
      vctx.strokeStyle = '#00e5ff'; vctx.lineWidth = 3 * dpr;
      vctx.beginPath(); vctx.moveTo(last.tipImg.x * s, last.tipImg.y * s); vctx.lineTo(last.endImg.x * s, last.endImg.y * s); vctx.stroke();
      vctx.fillStyle = '#00e5ff'; vctx.beginPath(); vctx.arc(last.tipImg.x * s, last.tipImg.y * s, 6 * dpr, 0, 7); vctx.fill();
    }
    requestAnimationFrame(draw);
  }

  // Erkennung
  function tick() {
    if (mode !== 'run' || !det || video.readyState < 2) return;
    pctx.drawImage(video, 0, 0, proc.width, proc.height);
    const img = pctx.getImageData(0, 0, proc.width, proc.height);
    frames++;
    const ev = det.feed(img.data);
    if (ev && ev.type === 'dart') {
      last = { ...ev, t: Date.now() };
      net.send({ type: 'dart', tip: ev.tip, dir: ev.dir, len: ev.len, area: ev.area, q: ev.q, seq: ev.seq });
      showMask();
    } else if (ev && ev.type === 'takeout') {
      net.send({ type: 'takeout' });
    }
  }

  function showMask() {
    const m = det.lastMask; if (!m) return;
    const c = $('#maskview'); c.width = proc.width; c.height = proc.height;
    const ctx = c.getContext('2d'); const im = ctx.createImageData(proc.width, proc.height);
    for (let i = 0; i < m.length; i++) { const v = m[i] ? 255 : det.roi[i] ? 30 : 0; im.data[i * 4] = v; im.data[i * 4 + 1] = v; im.data[i * 4 + 2] = v; im.data[i * 4 + 3] = 255; }
    ctx.putImageData(im, 0, 0);
  }

  // Von Hand: Antippen und Verschieben der 4 Punkte (Notlösung)
  let drag = -1, lastP = null;
  const rel = (e) => { const r = view.getBoundingClientRect(); return { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height, r }; };
  view.addEventListener('pointerdown', (e) => {
    if (mode !== 'manual') return;
    const p = rel(e);
    let best = -1, bd = 36;
    pts.forEach((q, i) => { const d = Math.hypot((q.x - p.x) * p.r.width, (q.y - p.y) * p.r.height); if (d < bd) { bd = d; best = i; } });
    if (best < 0 && pts.length < 4) { pts.push({ x: p.x, y: p.y }); best = pts.length - 1; updateHint(); }
    if (best >= 0) { drag = best; lastP = p; view.setPointerCapture(e.pointerId); showLoupe(); }
  });
  view.addEventListener('pointermove', (e) => {
    if (drag < 0) return;
    const p = rel(e);
    pts[drag].x += (p.x - lastP.x) * 0.35;
    pts[drag].y += (p.y - lastP.y) * 0.35;
    lastP = p;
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
    const src = (S / 4) * (video.videoWidth / view.clientWidth);
    lctx.imageSmoothingEnabled = false;
    lctx.drawImage(video, q.x * video.videoWidth - src / 2, q.y * video.videoHeight - src / 2, src, src, 0, 0, loupe.width, loupe.height);
    lctx.strokeStyle = '#ffd400'; lctx.lineWidth = 2;
    const c = loupe.width / 2;
    lctx.beginPath(); lctx.moveTo(c - 14, c); lctx.lineTo(c + 14, c); lctx.moveTo(c, c - 14); lctx.lineTo(c, c + 14); lctx.stroke();
  }

  $('#manual').onclick = () => setMode('manual');
  $('#cauto').onclick = () => setMode('auto');
  $('#cundo').onclick = () => { pts.pop(); updateHint(); };
  $('#cdone').onclick = () => {
    // 4 Punkte als Start, dann automatisch an allen Kanten nachschärfen
    const H4 = fromPoints(CALIB, pts.map((p) => ({ x: p.x * full.width, y: p.y * full.height })));
    let r = null;
    try { r = refine(grabFull(), H4, [8, 5, 3, 2, 1.6]); } catch { /* egal */ }
    Hfull = r && r.used > r.total * 0.4 ? r.H : H4;
    calInfo = r ? { used: r.used, total: r.total, points: r.points, err: r.err, t: Date.now() } : null;
    setMode('run');
  };
  $('#recal').onclick = () => { det = null; setMode('auto'); };
  $('#rref').onclick = () => det && det.reset();
  sens.oninput = () => { if (det) det.setSensitivity(+sens.value); localStorage.setItem(STORE, JSON.stringify({ sens: +sens.value })); };
}
