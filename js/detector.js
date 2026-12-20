// Dart-Erkennung für ein Kamerabild (Graustufen, feste Größe).
// Vergleicht jedes Bild mit einem Referenzbild der Scheibe. Wenn sich etwas ändert und dann
// wieder ruhig ist, wird der neue Fleck untersucht: kleiner länglicher Fleck = Dart,
// große Änderung (Hand) = Darts werden gezogen.
import { apply, invert, cameraPosition } from './homography.js?v=4';

export class Detector {
  // Hi2b: Homographie Bildpixel (Verarbeitungsgröße) -> Scheibe in mm
  // optik: { f, cx, cy } der Kamera in Verarbeitungs-Pixeln (wenn nur ein Ausschnitt verarbeitet wird)
  constructor({ w, h, Hi2b, sensitivity = 5, optik = null }) {
    this.w = w;
    this.h = h;
    this.optik = optik;
    this.setSensitivity(sensitivity);
    this.setH(Hi2b);
    this.ref = null;
    this.prev = null;
    this.state = 'idle';
    this.still = 0;
    this.maxChange = 0;
    this.seq = 0;
    this.darts = [];
    this.frames = 0;
    this.lastMask = null;
  }

  // Abbildung Bild -> Scheibe setzen (auch später beim Nachführen, ohne das Referenzbild zu verlieren)
  setH(Hi2b, optik = this.optik) {
    const { w, h } = this;
    this.optik = optik;
    this.Hi2b = Hi2b;
    this.Hb2i = invert(Hi2b);
    const o = optik || { f: 0.78 * Math.max(w, h), cx: w / 2, cy: h / 2 };
    this.cam = cameraPosition(this.Hb2i, o.f, o.cx, o.cy);
    // Bereich der Scheibe im Bild (etwas größer als der Doppelring)
    this.roi = new Uint8Array(w * h);
    let n = 0;
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const p = apply(Hi2b, x, y);
        const r = Math.hypot(p.x, p.y);
        // bis 260 mm: Flights von Darts am Rand ragen von der Seite gesehen über die Scheibe hinaus
        if (r < 185) this.roi[y * w + x] = 1;
        if (r < 185) n++;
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
    this.darts = [];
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
  diffAt(a, b, i, off, j = i) {
    const o = i * 3, q = j * 3;
    const d0 = Math.abs(a[o] - b[q] - off[0]), d1 = Math.abs(a[o + 1] - b[q + 1] - off[1]), d2 = Math.abs(a[o + 2] - b[q + 2] - off[2]);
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
        // Falls das Handy leicht gewackelt hat: Referenzbild passend verschieben
        const refA = this.alignRef(cur, this.ref);
        if (this.maxChange > this.handArea) {
          // Große Änderung (Hand/Person). Hat sich danach etwas an der Scheibe geändert?
          let gone;
          if (this.darts.length) {
            // Wir wissen, wo die Darts im Bild stecken: Sind sie noch da?
            gone = this.darts.some((d) => this.dartGone(cur, d, off));
          } else {
            const am = this.changedMask(cur, refA, off);
            let after = 0;
            for (let i = 0; i < am.length; i++) after += am[i];
            gone = after > this.minArea * 3;
          }
          if (gone) {
            this.darts = [];
            ev = { type: 'takeout' }; // Darts wurden gezogen
            this.seq = 0;
          } // sonst: nur vorbeigelaufen, Darts stecken noch
          this.ref = cur;
        } else {
          ev = this.analyze(cur, off, refA);
          if (ev && this.nearOldDarts(ev.pix) > 0.6 && (this.shiftMag >= 0.5 || this.oldDartsMoved(cur) > 0.3)) {
            // Handy hat gewackelt: ein schon steckender Dart ist im Bild nur verrutscht, kein neuer Dart
            ev = null;
            this.ref = cur;
          } else if (ev) {
            ev.seq = ++this.seq;
            this.darts.push(this.dartSample(cur, ev.pix, off));
            delete ev.pix;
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

  // Verschiebung zwischen zwei Bildern schätzen (Handy wackelt) und Referenz passend verschieben.
  // Erst eine Verschiebung für das ganze Bild, dann fein für 3x3 Bereiche (leichte Drehung/Neigung).
  alignRef(cur, ref) {
    const { w, h } = this;
    const idx = [];
    let x0 = w, x1 = 0, y0 = h, y1 = 0;
    for (let y = 5; y < h - 5; y += 2)
      for (let x = 5; x < w - 5; x += 2) {
        const i = y * w + x;
        if (!this.roi[i]) continue;
        const g = Math.abs(ref[(i + 1) * 3 + 1] - ref[(i - 1) * 3 + 1]) + Math.abs(ref[(i + w) * 3 + 1] - ref[(i - w) * 3 + 1]);
        if (g > 40) { idx.push(i); if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
      }
    this.shiftMag = 0;
    if (idx.length < 80) return ref;
    const sample = (img, x, y, c) => {
      const ix = Math.floor(x), iy = Math.floor(y), fx = x - ix, fy = y - iy;
      if (ix < 0 || iy < 0 || ix >= w - 1 || iy >= h - 1) return img[(Math.min(h - 1, Math.max(0, iy)) * w + Math.min(w - 1, Math.max(0, ix))) * 3 + c];
      const j = (iy * w + ix) * 3 + c, a = img[j], b = img[j + 3], c2 = img[j + w * 3], d = img[j + w * 3 + 3];
      return a + (b - a) * fx + (c2 - a) * fy + (a - b - c2 + d) * fx * fy;
    };
    const cost = (list, sx, sy) => {
      let c = 0;
      for (const i of list) { const e = Math.abs(cur[i * 3 + 1] - sample(ref, (i % w) + sx, ((i / w) | 0) + sy, 1)); c += e < 60 ? e : 60; }
      return c;
    };
    const search = (list, cx, cy, r, st) => {
      let best = cost(list, cx, cy), bx = cx, by = cy;
      for (let sy = -r; sy <= r + 1e-9; sy += st) for (let sx = -r; sx <= r + 1e-9; sx += st) { const c = cost(list, cx + sx, cy + sy); if (c < best) { best = c; bx = cx + sx; by = cy + sy; } }
      return { bx, by, best };
    };
    const base = cost(idx, 0, 0);
    let g = search(idx, 0, 0, 4, 1);
    g = search(idx, g.bx, g.by, 0.75, 0.25);
    this.lastAlign = { bx: g.bx, by: g.by, best: g.best, base };
    this.shiftMag = g.best < base * 0.9 ? Math.hypot(g.bx, g.by) : 0;
    if (Math.hypot(g.bx, g.by) < 0.75 || g.best > base * 0.8) return ref; // keine deutliche Verschiebung
    // fein: 3x3 Bereiche
    const N = 3, gx = new Float64Array(N * N), gy = new Float64Array(N * N);
    const bw = (x1 - x0 + 1) / N, bh = (y1 - y0 + 1) / N;
    for (let by = 0; by < N; by++) for (let bx = 0; bx < N; bx++) {
      const list = idx.filter((i) => { const x = i % w, y = (i / w) | 0; return x >= x0 + bx * bw && x < x0 + (bx + 1) * bw && y >= y0 + by * bh && y < y0 + (by + 1) * bh; });
      let r = { bx: g.bx, by: g.by };
      if (list.length > 30) r = search(list, g.bx, g.by, 1, 0.25);
      gx[by * N + bx] = r.bx; gy[by * N + bx] = r.by;
    }
    this.lastShift = { x: g.bx, y: g.by };
    const out = new Uint8Array(ref.length);
    for (let y = 0; y < h; y++) {
      const fy = Math.min(N - 1, Math.max(0, (y - y0) / bh - 0.5));
      const iy = Math.min(N - 2, Math.floor(fy)), ty = fy - iy;
      for (let x = 0; x < w; x++) {
        const fx = Math.min(N - 1, Math.max(0, (x - x0) / bw - 0.5));
        const ix = Math.min(N - 2, Math.floor(fx)), tx = fx - ix;
        const k = iy * N + ix;
        const sx = (gx[k] * (1 - tx) + gx[k + 1] * tx) * (1 - ty) + (gx[k + N] * (1 - tx) + gx[k + N + 1] * tx) * ty;
        const sy = (gy[k] * (1 - tx) + gy[k + 1] * tx) * (1 - ty) + (gy[k + N] * (1 - tx) + gy[k + N + 1] * tx) * ty;
        const o = (y * w + x) * 3;
        out[o] = sample(ref, x + sx, y + sy, 0); out[o + 1] = sample(ref, x + sx, y + sy, 1); out[o + 2] = sample(ref, x + sx, y + sy, 2);
      }
    }
    return out;
  }

  // Anteil der Pixel, die nahe (6 px) an einem schon steckenden Dart liegen
  nearOldDarts(pts) {
    if (!this.darts.length) return 0;
    const { w, h } = this, R = 6;
    const near = new Uint8Array(w * h);
    for (const d of this.darts)
      for (const i of d.idx) {
        const x = i % w, y = (i / w) | 0;
        for (let yy = Math.max(0, y - R); yy <= Math.min(h - 1, y + R); yy++)
          for (let xx = Math.max(0, x - R); xx <= Math.min(w - 1, x + R); xx++) near[yy * w + xx] = 1;
      }
    let c = 0;
    for (const i of pts) c += near[i];
    return c / pts.length;
  }

  // Anteil der Pixel steckender Darts, die nicht mehr genau an ihrer Stelle sind, aber ein paar Pixel daneben:
  // dann ist der Dart im Bild verrutscht (Handy bewegt), nicht von einem neuen Dart verdeckt.
  oldDartsMoved(cur) {
    const { w, h, T } = this, tol = T * 0.6;
    let tot = 0, moved = 0;
    const match = (j, r, g, b) => Math.max(Math.abs(cur[j] - r), Math.abs(cur[j + 1] - g), Math.abs(cur[j + 2] - b)) <= tol;
    for (const d of this.darts)
      for (let k = 0; k < d.idx.length; k++) {
        const i = d.idx[k], x = i % w, y = (i / w) | 0;
        const r = d.col[k * 3], g = d.col[k * 3 + 1], b = d.col[k * 3 + 2];
        tot++;
        let here = false;
        for (let yy = Math.max(0, y - 1); yy <= Math.min(h - 1, y + 1) && !here; yy++)
          for (let xx = Math.max(0, x - 1); xx <= Math.min(w - 1, x + 1); xx++) if (match((yy * w + xx) * 3, r, g, b)) { here = true; break; }
        if (here) continue;
        let near = false;
        for (let yy = Math.max(0, y - 5); yy <= Math.min(h - 1, y + 5) && !near; yy++)
          for (let xx = Math.max(0, x - 5); xx <= Math.min(w - 1, x + 5); xx++) if (match((yy * w + xx) * 3, r, g, b)) { near = true; break; }
        if (near) moved++;
      }
    return tot ? moved / tot : 0;
  }

  // Stichprobe der Dart-Pixel samt Farbe merken
  dartSample(cur, pts, off) {
    const step = Math.max(1, Math.floor(pts.length / 300));
    const idx = [], col = [];
    for (let k = 0; k < pts.length; k += step) {
      const i = pts[k];
      idx.push(i); col.push(cur[i * 3], cur[i * 3 + 1], cur[i * 3 + 2]);
    }
    return { idx, col };
  }

  // Ist dieser Dart weg? Für jeden gemerkten Dart-Pixel: gibt es in der Nähe (Handy kann leicht verrutscht sein)
  // noch dieselbe Farbe? Fehlt sie bei mehr als der Hälfte, wurde der Dart gezogen.
  dartGone(cur, d, off) {
    const { w, h, T } = this;
    const R = 4, tol = T * 0.6;
    let miss = 0;
    for (let k = 0; k < d.idx.length; k++) {
      const i = d.idx[k], x = i % w, y = (i / w) | 0;
      const r = d.col[k * 3], g = d.col[k * 3 + 1], b = d.col[k * 3 + 2];
      let found = false;
      for (let yy = Math.max(0, y - R); yy <= Math.min(h - 1, y + R) && !found; yy++) {
        for (let xx = Math.max(0, x - R); xx <= Math.min(w - 1, x + R); xx++) {
          const j = (yy * w + xx) * 3;
          if (Math.max(Math.abs(cur[j] - r), Math.abs(cur[j + 1] - g), Math.abs(cur[j + 2] - b)) <= tol) { found = true; break; }
        }
      }
      if (!found) miss++;
    }
    return miss > d.idx.length * 0.5;
  }

  // Pixel, die sich wirklich verändert haben (leicht verrutschte Kanten zählen nicht)
  changedMask(cur, ref, off) {
    const { w, h, T } = this;
    const n = w * h;
    const mask = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      if (!this.roi[i] || this.diffAt(cur, ref, i, off) <= T) continue;
      // Gibt es im Referenzbild direkt daneben denselben Farbton, ist es kein neuer Gegenstand.
      let moved = false;
      for (const j of [i - 1, i + 1, i - w, i + w, i - w - 1, i - w + 1, i + w - 1, i + w + 1]) {
        if (j >= 0 && j < n && this.diffAt(cur, ref, i, off, j) <= T * 0.6) { moved = true; break; }
      }
      if (!moved) mask[i] = 1;
    }
    return mask;
  }

  analyze(cur, off, ref = this.ref) {
    const { w, h, T } = this;
    const n = w * h;
    let mask = this.changedMask(cur, ref, off);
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
    let quality = 0;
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
      quality = 0;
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
        quality = S.length * step; // so viele Pixel gerader, schmaler Schaft sind sichtbar
        if (it < 2) { S = S.filter((p) => Math.abs(p.q - (m * p.t + c)) < 1.2); continue; }
        // Neue Achse: Punkt bei t=0 und Richtung (1, m) im Scheiben-Koordinatensystem
        const n = Math.hypot(1, m);
        const ndx = (dx - m * dy) / n, ndy = (dy + m * dx) / n;
        // Plausibel? Die neue Achse muss am Schwerpunkt des hinteren Teils (Flight) vorbeigehen
        // und darf nicht stark von der groben Achse abweichen. Sonst waren die schmalen Stücke Kanten anderer Teile.
        const nL = { cx: ox + s0 * dx - c * dy, cy: oy + s0 * dy + c * dx };
        const angOk = Math.abs(ndx * dx + ndy * dy) > Math.cos(0.14);
        const perpB = bn >= 3 ? Math.abs(-(bx - nL.cx) * ndy + (by - nL.cy) * ndx) : 0;
        if (angOk && perpB < Math.max(4, span * 0.06)) { L2 = nL; dx = ndx; dy = ndy; }
        else quality = 0;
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
    // Ein Dart steht etwa senkrecht aus der Scheibe: Auf die Scheibe projiziert zeigt er vom Kamera-Fußpunkt weg.
    // Linien quer dazu (z.B. ein Draht, der durch Wackeln flackert) sind kein Dart.
    const vx = tip.x - F.x, vy = tip.y - F.y, vl = Math.hypot(vx, vy) || 1;
    const along = ((far.x - tip.x) * vx + (far.y - tip.y) * vy) / (dl * vl);
    this.lastAlong = along;
    if (along < (globalThis.ALONG_MIN ?? Math.cos(0.45))) return null;
    return {
      type: 'dart',
      tip,
      dir: { x: (far.x - tip.x) / dl, y: (far.y - tip.y) / dl },
      area: pts.length,
      len: L.max - L.min,
      q: quality,
      tipImg,
      endImg: tipAtMin ? e1 : e0,
      pix: pts,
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
export function fuse(evs, opt = {}) {
  if (!evs.length) return null;
  if (evs.length === 1) return { ...evs[0].tip, method: 'eine Kamera' };
  // Ausgleich über alle Kameras: Der Punkt soll nah an jeder Dart-Linie liegen (quer dazu, stark gewichtet)
  // und nah an der gesehenen Spitze (längs, schwächer gewichtet: die Spitze kann verdeckt sein).
  // Kameras, die den Schaft nur schlecht sehen (z.B. verdeckt von anderen Darts), zählen weniger.
  const along = opt.along ?? globalThis.FUSE_ALONG ?? 0.08;
  let A = 0, B = 0, C = 0, D = 0, E = 0;
  for (const e of evs) {
    const q = e.q ?? 20;
    const wp = Math.min(2, Math.max(0.1, q / 20));
    const wa = wp * along;
    const d = e.dir, n = { x: -d.y, y: d.x };
    for (const [v, wgt] of [[n, wp], [d, wa]]) {
      const c = v.x * e.tip.x + v.y * e.tip.y;
      A += wgt * v.x * v.x; B += wgt * v.x * v.y; C += wgt * v.y * v.y;
      D += wgt * v.x * c; E += wgt * v.y * c;
    }
  }
  const det = A * C - B * B;
  if (Math.abs(det) < 1e-9) {
    let sw = 0, x = 0, y = 0;
    for (const e of evs) { sw += e.len; x += e.tip.x * e.len; y += e.tip.y * e.len; }
    return { x: x / sw, y: y / sw, method: 'Mittelwert' };
  }
  return { x: (C * D - B * E) / det, y: (A * E - B * D) / det, method: 'Ausgleich' };
}
