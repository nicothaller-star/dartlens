// Dart-Erkennung für ein Kamerabild (Graustufen, feste Größe).
// Vergleicht jedes Bild mit einem Referenzbild der Scheibe. Wenn sich etwas ändert und dann
// wieder ruhig ist, wird der neue Fleck untersucht: kleiner länglicher Fleck = Dart,
// große Änderung (Hand) = Darts werden gezogen.
import { apply, invert, cameraPosition } from './homography.js';

export class Detector {
  // Hi2b: Homographie Bildpixel (Verarbeitungsgröße) -> Scheibe in mm
  constructor({ w, h, Hi2b, sensitivity = 5 }) {
    this.w = w;
    this.h = h;
    this.setSensitivity(sensitivity);
    this.setH(Hi2b);
    this.ref = null;
    this.prev = null;
    this.state = 'idle';
    this.still = 0;
    this.maxChange = 0;
    this.seq = 0;
    this.frames = 0;
    this.lastMask = null;
  }

  // Abbildung Bild -> Scheibe setzen (auch später beim Nachführen, ohne das Referenzbild zu verlieren)
  setH(Hi2b) {
    const { w, h } = this;
    this.Hi2b = Hi2b;
    this.Hb2i = invert(Hi2b);
    const f = 0.78 * Math.max(w, h);
    this.cam = cameraPosition(this.Hb2i, f, w / 2, h / 2);
    // Bereich der Scheibe im Bild (etwas größer als der Doppelring)
    this.roi = new Uint8Array(w * h);
    let n = 0;
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const p = apply(Hi2b, x, y);
        if (Math.hypot(p.x, p.y) < 185) {
          this.roi[y * w + x] = 1;
          n++;
        }
      }
    this.roiCount = n;
    this.minArea = Math.max(12, n * 0.0003);
    this.maxArea = n * 0.07;
    this.handArea = n * 0.1;
  }

  setSensitivity(s) {
    this.sensitivity = s;
    this.T = Math.round(44 - s * 3.2); // 1 -> 41, 5 -> 28, 10 -> 12
  }

  reset() {
    this.ref = null;
    this.state = 'idle';
    this.seq = 0;
  }

  // Box-Weichzeichner 3x3 pro Farbkanal (Eingang RGBA, Ausgang RGB), entfernt Rauschen
  blur(src) {
    const { w, h } = this;
    const out = new Uint8Array(w * h * 3);
    const W4 = w * 4;
    for (let y = 1; y < h - 1; y++)
      for (let x = 1; x < w - 1; x++) {
        const i = (y * w + x) * 4, o = (y * w + x) * 3;
        for (let c = 0; c < 3; c++) {
          const j = i + c;
          out[o + c] = (src[j - W4 - 4] + src[j - W4] + src[j - W4 + 4] + src[j - 4] + src[j] + src[j + 4] + src[j + W4 - 4] + src[j + W4] + src[j + W4 + 4]) / 9;
        }
      }
    return out;
  }

  meanRoi(img) {
    const m = [0, 0, 0];
    for (let i = 0, o = 0; i < this.roi.length; i++, o += 3) if (this.roi[i]) { m[0] += img[o]; m[1] += img[o + 1]; m[2] += img[o + 2]; }
    return m.map((v) => v / this.roiCount);
  }

  // Farbabstand zwischen zwei Bildern an Pixel i (größter Kanal-Unterschied)
  diffAt(a, b, i, off) {
    const o = i * 3;
    const d0 = Math.abs(a[o] - b[o] - off[0]), d1 = Math.abs(a[o + 1] - b[o + 1] - off[1]), d2 = Math.abs(a[o + 2] - b[o + 2] - off[2]);
    return d0 > d1 ? (d0 > d2 ? d0 : d2) : d1 > d2 ? d1 : d2;
  }

  countDiff(a, b, T, off = [0, 0, 0]) {
    let c = 0;
    for (let i = 0; i < this.roi.length; i++) if (this.roi[i] && this.diffAt(a, b, i, off) > T) c++;
    return c;
  }

  // Ein neues Bild (RGBA, wie aus canvas getImageData) verarbeiten. Gibt ein Ereignis zurück oder null.
  feed(grayRaw) {
    const cur = this.blur(grayRaw);
    this.frames++;
    if (!this.ref) {
      this.ref = cur;
      this.prev = cur;
      this.state = 'idle';
      return { type: 'ready' };
    }
    const mc = this.meanRoi(cur), mr = this.meanRoi(this.ref);
    const off = [mc[0] - mr[0], mc[1] - mr[1], mc[2] - mr[2]];
    const motion = this.countDiff(cur, this.prev, this.T);
    const change = this.countDiff(cur, this.ref, this.T, off);
    this.prev = cur;
    this.lastChange = change;
    this.lastMotion = motion;
    let ev = null;

    if (this.state === 'idle') {
      if (change > this.minArea) {
        this.state = 'moving';
        this.still = 0;
        this.maxChange = change;
      } else {
        // Langsame Lichtänderungen ins Referenzbild übernehmen
        if (this.frames % 10 === 0) for (let i = 0; i < cur.length; i++) this.ref[i] = (this.ref[i] * 3 + cur[i]) >> 2;
      }
    } else if (this.state === 'moving') {
      this.maxChange = Math.max(this.maxChange, change);
      if (motion <= this.minArea * 0.5) this.still++;
      else this.still = 0;
      const need = this.maxChange > this.handArea ? 8 : 3;
      if (this.still >= need) {
        if (this.maxChange > this.handArea) {
          ev = { type: 'takeout' };
          this.ref = cur;
          this.seq = 0;
        } else {
          ev = this.analyze(cur, off);
          if (ev) {
            ev.seq = ++this.seq;
            this.ref = cur;
          } else if (change <= this.minArea) {
            // nur kurz etwas bewegt (z.B. Bounce-Out oder Rauschen)
          } else {
            this.ref = cur;
          }
        }
        this.state = 'idle';
      }
    }
    return ev;
  }

  analyze(cur, off) {
    const { w, h, T } = this;
    const n = w * h;
    let mask = new Uint8Array(n);
    for (let i = 0; i < n; i++) if (this.roi[i] && this.diffAt(cur, this.ref, i, off) > T) mask[i] = 1;
    mask = close(mask, w, h);
    this.lastMask = mask;
    const comps = components(mask, w, h, 4);
    if (!comps.length) return null;
    comps.sort((a, b) => b.length - a.length);
    const main = comps[0];
    if (main.length < this.minArea || main.length > this.maxArea) return null;
    // Abgetrennte Teile desselben Darts (z.B. Barrel und Flight getrennt) dazunehmen.
    // Es ist nur ein neuer Dart im Bild, also gehört alles in der Nähe dazu.
    let pts = main;
    const L0 = fitLine(main, w);
    const reach = Math.max(40, L0.len * 2.5);
    for (const c of comps.slice(1)) {
      if (c.length < 4) continue;
      const cl = fitLine(c, w);
      if (Math.hypot(cl.cx - L0.cx, cl.cy - L0.cy) < reach) pts = pts.concat(c);
    }
    const L = fitLine(pts, w);
    if (L.len < 6) return null;
    // Welches Ende ist die Spitze? Das Ende, das (auf die Scheibe projiziert) näher am Kamera-Fußpunkt liegt.
    const e0 = { x: L.cx + L.min * L.dx, y: L.cy + L.min * L.dy };
    const e1 = { x: L.cx + L.max * L.dx, y: L.cy + L.max * L.dy };
    const b0 = apply(this.Hi2b, e0.x, e0.y), b1 = apply(this.Hi2b, e1.x, e1.y);
    const F = this.cam;
    const tipAtMin = Math.hypot(b0.x - F.x, b0.y - F.y) < Math.hypot(b1.x - F.x, b1.y - F.y);
    // Achse genauer: Linie durch den Schwerpunkt des vorderen Teils (Spitze/Barrel)
    // und den Schwerpunkt des hinteren Teils (Flight). Beide liegen auf der Dart-Achse.
    const span = L.max - L.min;
    let fx = 0, fy = 0, fn = 0, bx = 0, by = 0, bn = 0;
    for (const i of pts) {
      const x = i % w, y = (i / w) | 0;
      const s = (x - L.cx) * L.dx + (y - L.cy) * L.dy;
      const fromTip = tipAtMin ? s - L.min : L.max - s;
      if (fromTip < span * 0.4) { fx += x; fy += y; fn++; }
      else if (fromTip > span * 0.6) { bx += x; by += y; bn++; }
    }
    let L2 = L;
    let dx, dy;
    if (fn >= 3 && bn >= 3 && span > 12) {
      fx /= fn; fy /= fn; bx /= bn; by /= bn;
      const dl = Math.hypot(bx - fx, by - fy);
      dx = (bx - fx) / dl; dy = (by - fy) / dl;
      L2 = { cx: fx, cy: fy };
    } else {
      dx = tipAtMin ? L.dx : -L.dx; dy = tipAtMin ? L.dy : -L.dy;
    }
    // Feiner: den Pfeil in schmale Scheiben quer zur Achse schneiden und die Mitte jeder Scheibe nehmen.
    // Breite Scheiben (Flight) werden weggelassen. Durch die Mitten eine Linie legen, Ausreißer entfernen.
    if (span > 16) {
      const ox = L2.cx, oy = L2.cy;
      const step = 1.5, nS = Math.ceil((span + 20) / step);
      const sum = new Float64Array(nS), cnt = new Uint32Array(nS), mn = new Float64Array(nS).fill(1e9), mx = new Float64Array(nS).fill(-1e9);
      // Startpunkt der Scheiben: Ende auf der Spitzenseite
      let s0 = Infinity;
      for (const i of pts) { const t = ((i % w) - ox) * dx + (((i / w) | 0) - oy) * dy; if (t < s0) s0 = t; }
      for (const i of pts) {
        const x = i % w, y = (i / w) | 0;
        const t = (x - ox) * dx + (y - oy) * dy - s0, q = -(x - ox) * dy + (y - oy) * dx;
        const k = Math.floor(t / step);
        if (k < 0 || k >= nS) continue;
        sum[k] += q; cnt[k]++; if (q < mn[k]) mn[k] = q; if (q > mx[k]) mx[k] = q;
      }
      const widths = [];
      for (let k = 0; k < nS; k++) if (cnt[k]) widths.push(mx[k] - mn[k]);
      widths.sort((a, b) => a - b);
      const wMed = widths[widths.length >> 2] || 1; // eher schmal: Barrel/Schaft
      let S = [];
      for (let k = 0; k < nS; k++) {
        if (!cnt[k]) continue;
        if (mx[k] - mn[k] > Math.max(3, wMed * 2.5)) continue; // Flight oder Überlappung
        S.push({ t: (k + 0.5) * step, q: sum[k] / cnt[k], wt: Math.min(cnt[k], 6) });
      }
      for (let it = 0; it < 3 && S.length >= 6; it++) {
        let sw = 0, st = 0, sq = 0, stt = 0, stq = 0;
        for (const p of S) { sw += p.wt; st += p.wt * p.t; sq += p.wt * p.q; stt += p.wt * p.t * p.t; stq += p.wt * p.t * p.q; }
        const den = sw * stt - st * st;
        if (Math.abs(den) < 1e-9) break;
        const m = (sw * stq - st * sq) / den, c = (sq - m * st) / sw;
        if (it < 2) { S = S.filter((p) => Math.abs(p.q - (m * p.t + c)) < 1.2); continue; }
        // Neue Achse: Punkt bei t=0 und Richtung (1, m) im Scheiben-Koordinatensystem
        const n = Math.hypot(1, m);
        const ndx = (dx - m * dy) / n, ndy = (dy + m * dx) / n;
        L2 = { cx: ox + s0 * dx - c * dy, cy: oy + s0 * dy + c * dx };
        dx = ndx; dy = ndy;
      }
    }
    // Spitze = äußerster Punkt nahe der Linie in Richtung Spitze
    let best = Infinity;
    const proj = [];
    for (const i of pts) {
      const x = i % w, y = (i / w) | 0;
      const rx = x - L2.cx, ry = y - L2.cy;
      if (Math.abs(-rx * dy + ry * dx) > 2.5) continue;
      proj.push(rx * dx + ry * dy);
    }
    proj.sort((a, b) => a - b);
    best = proj.length > 4 ? proj[1] : proj[0] ?? 0;
    const tipImg = { x: L2.cx + best * dx, y: L2.cy + best * dy };
    const farImg = { x: tipImg.x + 25 * dx, y: tipImg.y + 25 * dy };
    const tip = apply(this.Hi2b, tipImg.x, tipImg.y);
    const far = apply(this.Hi2b, farImg.x, farImg.y);
    const dl = Math.hypot(far.x - tip.x, far.y - tip.y) || 1;
    return {
      type: 'dart',
      tip,
      dir: { x: (far.x - tip.x) / dl, y: (far.y - tip.y) / dl },
      area: pts.length,
      len: L.max - L.min,
      tipImg,
      endImg: tipAtMin ? e1 : e0,
    };
  }
}

// Linie durch Pixel (Hauptachse)
function fitLine(idx, w) {
  let sx = 0, sy = 0;
  for (const i of idx) { sx += i % w; sy += (i / w) | 0; }
  const n = idx.length, cx = sx / n, cy = sy / n;
  let xx = 0, xy = 0, yy = 0;
  for (const i of idx) {
    const x = (i % w) - cx, y = ((i / w) | 0) - cy;
    xx += x * x; xy += x * y; yy += y * y;
  }
  const a = 0.5 * Math.atan2(2 * xy, xx - yy);
  const dx = Math.cos(a), dy = Math.sin(a);
  let min = Infinity, max = -Infinity;
  for (const i of idx) {
    const s = ((i % w) - cx) * dx + (((i / w) | 0) - cy) * dy;
    if (s < min) min = s;
    if (s > max) max = s;
  }
  return { cx, cy, dx, dy, min, max, len: max - min };
}

function dilate(m, w, h) {
  const o = new Uint8Array(m.length);
  for (let y = 1; y < h - 1; y++)
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      o[i] = m[i] | m[i - 1] | m[i + 1] | m[i - w] | m[i + w];
    }
  return o;
}
function erode(m, w, h) {
  const o = new Uint8Array(m.length);
  for (let y = 1; y < h - 1; y++)
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      o[i] = m[i] & m[i - 1] & m[i + 1] & m[i - w] & m[i + w];
    }
  return o;
}
// Schließen: kleine Lücken füllen; danach Einzelpixel entfernen
function close(m, w, h) {
  const c = erode(dilate(m, w, h), w, h);
  for (let y = 1; y < h - 1; y++)
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      if (c[i] && !(c[i - 1] | c[i + 1] | c[i - w] | c[i + w])) c[i] = 0;
    }
  return c;
}

function components(m, w, h) {
  const seen = new Uint8Array(m.length);
  const out = [];
  const stack = [];
  for (let i = 0; i < m.length; i++) {
    if (!m[i] || seen[i]) continue;
    const comp = [];
    stack.push(i);
    seen[i] = 1;
    while (stack.length) {
      const j = stack.pop();
      comp.push(j);
      const x = j % w;
      for (const k of [j - 1, j + 1, j - w, j + w]) {
        if (k < 0 || k >= m.length) continue;
        if ((k === j - 1 && x === 0) || (k === j + 1 && x === w - 1)) continue;
        if (m[k] && !seen[k]) { seen[k] = 1; stack.push(k); }
      }
    }
    out.push(comp);
  }
  return out;
}

// Mehrere Kamera-Ergebnisse zu einem Treffer zusammenführen.
// Jede Kamera liefert eine Linie auf der Scheibe, die durch die Spitze geht. Der Schnittpunkt ist der Treffer.
export function fuse(evs) {
  if (!evs.length) return null;
  if (evs.length === 1) return { ...evs[0].tip, method: 'eine Kamera' };
  const pts = [];
  for (let i = 0; i < evs.length; i++)
    for (let j = i + 1; j < evs.length; j++) {
      const a = evs[i], b = evs[j];
      const cr = a.dir.x * b.dir.y - a.dir.y * b.dir.x;
      if (Math.abs(cr) < 0.26) continue; // Linien fast parallel, Schnitt unsicher
      const t = ((b.tip.x - a.tip.x) * b.dir.y - (b.tip.y - a.tip.y) * b.dir.x) / cr;
      const p = { x: a.tip.x + t * a.dir.x, y: a.tip.y + t * a.dir.y };
      const u = (p.x - b.tip.x) * b.dir.x + (p.y - b.tip.y) * b.dir.y;
      // Die echte Spitze liegt auf jeder Linie vor dem sichtbaren Ende (oder knapp dahinter),
      // auch wenn die Spitze selbst im Bild nicht zu sehen war.
      if (t > -160 && t < 20 && u > -160 && u < 20 && Math.hypot(p.x, p.y) < 230) pts.push(p);
    }
  if (pts.length) {
    const x = pts.reduce((s, p) => s + p.x, 0) / pts.length;
    const y = pts.reduce((s, p) => s + p.y, 0) / pts.length;
    return { x, y, method: 'Schnittpunkt' };
  }
  // sonst Mittelwert der Spitzen, gewichtet nach Länge
  let sw = 0, x = 0, y = 0;
  for (const e of evs) { sw += e.len; x += e.tip.x * e.len; y += e.tip.y * e.len; }
  return { x: x / sw, y: y / sw, method: 'Mittelwert' };
}
