// Handy als Kamera: verbinden, Scheibe markieren, Darts erkennen und ans iPad senden.
import { joinRoom } from './net.js';
import { Detector } from './detector.js';
import { fromPoints, apply, invert } from './homography.js';
import { CALIB, R } from './board.js';

const $ = (s) => document.querySelector(s);
const STORE = 'dartlens-calib-v1';

export function startCam(root, code) {
  root.innerHTML = `
  <section class="cam">
    <div class="camhead"><strong>Kamera</strong> <span id="cst">Verbinde mit Raum ${code} …</span></div>
    <div class="stage"><canvas id="view"></canvas><canvas id="loupe" hidden></canvas></div>
    <p id="hint" class="hint"></p>
    <div class="row" id="calbtns">
      <button id="cundo" class="ghost">Punkt zurück</button>
      <button id="cdone" class="primary" disabled>Fertig markiert</button>
    </div>
    <div class="row" id="runbtns" hidden>
      <button id="recal" class="ghost">Neu markieren</button>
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
  let pts = []; // Kalibrierpunkte, normiert 0..1
  let mode = 'calib';
  let det = null, last = null, fps = 0, frames = 0;
  let net = null, connected = false;
  const sens = $('#sens');
  try { const s = JSON.parse(localStorage.getItem(STORE)); if (s && s.pts?.length === 4) { pts = s.pts; sens.value = s.sens || 7; } } catch { /* leer */ }

  const status = (t) => { $('#cst').textContent = t; };
  net = joinRoom(code, {
    onOpen: () => { connected = true; status(`Verbunden mit Raum ${code}`); net.send({ type: 'hello', name: navigator.userAgent.includes('iPhone') ? 'iPhone' : 'Handy' }); },
    onMsg: (m) => {
      if (m.type === 'reset' && det) det.reset();
      if (m.type === 'sens' && det) { det.setSensitivity(m.value); sens.value = m.value; }
    },
    onClose: () => { connected = false; status('Verbindung getrennt. Seite neu laden.'); },
    onError: (e) => status('Fehler: ' + (e.type || e.message || e)),
  });

  navigator.mediaDevices
    .getUserMedia({ video: { facingMode: 'environment', width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false })
    .then((stream) => { video.srcObject = stream; return video.play(); })
    .then(() => {
      const vw = video.videoWidth, vh = video.videoHeight;
      const long = 480;
      proc.width = vw >= vh ? long : Math.round((long * vw) / vh);
      proc.height = vw >= vh ? Math.round((long * vh) / vw) : long;
      resize();
      if (pts.length === 4) { setMode('calib'); updateHint(); } else setMode('calib');
      requestAnimationFrame(draw);
      setInterval(tick, 70);
      setInterval(() => { net.send({ type: 'status', mode, change: det?.lastChange ?? 0, state: det?.state, fps }); fps = frames; frames = 0; }, 1000);
      try { navigator.wakeLock?.request('screen'); } catch { /* egal */ }
    })
    .catch((e) => status('Kamera nicht verfügbar: ' + e.message));

  function resize() {
    const box = view.parentElement.getBoundingClientRect();
    const ar = video.videoWidth / video.videoHeight || 16 / 9;
    const w = Math.min(box.width, (window.innerHeight * 0.62) * ar);
    view.width = Math.round(w * devicePixelRatio);
    view.height = Math.round((w / ar) * devicePixelRatio);
    view.style.width = w + 'px';
    view.style.height = w / ar + 'px';
  }
  window.addEventListener('resize', resize);

  function setMode(m) {
    mode = m;
    $('#calbtns').hidden = m !== 'calib';
    $('#runbtns').hidden = m !== 'run';
    $('#maskview').hidden = m !== 'run';
    if (m === 'run') {
      const P = pts.map((p) => ({ x: p.x * proc.width, y: p.y * proc.height }));
      det = new Detector({ w: proc.width, h: proc.height, Hi2b: fromPoints(P, CALIB), sensitivity: +sens.value });
      localStorage.setItem(STORE, JSON.stringify({ pts, sens: +sens.value }));
      $('#hint').textContent = 'Läuft. Wirf einfach. Neue Darts werden markiert und ans iPad geschickt.';
    }
    updateHint();
  }

  function updateHint() {
    if (mode !== 'calib') return;
    $('#cdone').disabled = pts.length < 4;
    $('#hint').innerHTML = pts.length < 4
      ? `Tippe auf den <b>äußeren Rand des Doppelrings</b> genau in der Mitte vom Feld <b>${CALIB[pts.length].label}</b> (${pts.length + 1} von 4).`
      : 'Prüfe, ob die gelben Linien auf den Drähten liegen. Punkte kannst du verschieben (Finger auf den Punkt, dann ziehen).';
  }

  // Zeichnen: Video + Markierungen
  function draw() {
    const W = view.width, H = view.height;
    vctx.drawImage(video, 0, 0, W, H);
    const s = W / proc.width;
    if (pts.length) {
      vctx.fillStyle = '#ffd400';
      vctx.strokeStyle = '#ffd400';
      vctx.lineWidth = 2 * devicePixelRatio;
      pts.forEach((p, i) => {
        vctx.beginPath(); vctx.arc(p.x * W, p.y * H, 7 * devicePixelRatio, 0, 7); vctx.stroke();
        vctx.font = `${14 * devicePixelRatio}px sans-serif`;
        vctx.fillText(CALIB[i].label, p.x * W + 10 * devicePixelRatio, p.y * H - 10 * devicePixelRatio);
      });
    }
    if (pts.length === 4) {
      const Hb2i = invert(fromPoints(pts.map((p) => ({ x: p.x * W, y: p.y * H })), CALIB));
      vctx.strokeStyle = 'rgba(255,212,0,.85)';
      vctx.lineWidth = 1 * devicePixelRatio;
      for (const r of [R.bullOut, R.tripleIn, R.tripleOut, R.doubleIn, R.doubleOut]) {
        vctx.beginPath();
        for (let a = 0; a <= 64; a++) { const q = apply(Hb2i, r * Math.sin((a / 64) * 6.2832), r * Math.cos((a / 64) * 6.2832)); a ? vctx.lineTo(q.x, q.y) : vctx.moveTo(q.x, q.y); }
        vctx.stroke();
      }
      for (let i = 0; i < 20; i++) {
        const a = ((i * 18 - 9) * Math.PI) / 180;
        const p1 = apply(Hb2i, R.bullOut * Math.sin(a), R.bullOut * Math.cos(a)), p2 = apply(Hb2i, R.doubleOut * Math.sin(a), R.doubleOut * Math.cos(a));
        vctx.beginPath(); vctx.moveTo(p1.x, p1.y); vctx.lineTo(p2.x, p2.y); vctx.stroke();
      }
    }
    if (mode === 'run' && last && Date.now() - last.t < 4000) {
      vctx.strokeStyle = '#00e5ff'; vctx.lineWidth = 3 * devicePixelRatio;
      vctx.beginPath(); vctx.moveTo(last.tipImg.x * s, last.tipImg.y * s); vctx.lineTo(last.endImg.x * s, last.endImg.y * s); vctx.stroke();
      vctx.fillStyle = '#00e5ff'; vctx.beginPath(); vctx.arc(last.tipImg.x * s, last.tipImg.y * s, 6 * devicePixelRatio, 0, 7); vctx.fill();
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
      net.send({ type: 'dart', tip: ev.tip, dir: ev.dir, len: ev.len, area: ev.area, seq: ev.seq });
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

  // Antippen und Verschieben der Kalibrierpunkte
  let drag = -1, lastP = null;
  const rel = (e) => { const r = view.getBoundingClientRect(); return { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height, px: e.clientX - r.left, py: e.clientY - r.top, r }; };
  view.addEventListener('pointerdown', (e) => {
    if (mode !== 'calib') return;
    const p = rel(e);
    let best = -1, bd = 36;
    pts.forEach((q, i) => { const d = Math.hypot((q.x - p.x) * p.r.width, (q.y - p.y) * p.r.height); if (d < bd) { bd = d; best = i; } });
    if (best >= 0) { drag = best; lastP = p; view.setPointerCapture(e.pointerId); showLoupe(); return; }
    if (pts.length < 4) { pts.push({ x: p.x, y: p.y }); drag = pts.length - 1; lastP = p; view.setPointerCapture(e.pointerId); showLoupe(); updateHint(); }
  });
  view.addEventListener('pointermove', (e) => {
    if (drag < 0) return;
    const p = rel(e);
    // Langsamer als der Finger, damit man genau zielen kann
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
    const zoom = 4, src = (S / zoom) * (video.videoWidth / view.clientWidth);
    lctx.imageSmoothingEnabled = false;
    lctx.drawImage(video, q.x * video.videoWidth - src / 2, q.y * video.videoHeight - src / 2, src, src, 0, 0, loupe.width, loupe.height);
    lctx.strokeStyle = '#ffd400'; lctx.lineWidth = 2;
    const c = loupe.width / 2;
    lctx.beginPath(); lctx.moveTo(c - 14, c); lctx.lineTo(c + 14, c); lctx.moveTo(c, c - 14); lctx.lineTo(c, c + 14); lctx.stroke();
  }

  $('#cundo').onclick = () => { pts.pop(); updateHint(); };
  $('#cdone').onclick = () => setMode('run');
  $('#recal').onclick = () => { det = null; setMode('calib'); };
  $('#rref').onclick = () => det && det.reset();
  sens.oninput = () => { if (det) det.setSensitivity(+sens.value); localStorage.setItem(STORE, JSON.stringify({ pts, sens: +sens.value })); };
}
