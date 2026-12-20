// Automatische Board-Erkennung: findet die Scheibe im Kamerabild und misst sie an
// hunderten Punkten (Ringkanten und Drähte) ein. Ergebnis: Homographie Scheibe (mm) -> Bild (px).
import { R } from './board.js';
import { apply, fitHomography, invert, mul } from './homography.js?v=4';

// --- Bildzugriff -----------------------------------------------------------
function sampler(img) {
  const { data, w, h } = img;
  return (x, y, out) => {
    if (x < 0 || y < 0 || x > w - 2 || y > h - 2) { out[0] = out[1] = out[2] = -1; return false; }
    const x0 = x | 0, y0 = y | 0, fx = x - x0, fy = y - y0;
    const i = (y0 * w + x0) * 4;
    for (let c = 0; c < 3; c++) {
      const a = data[i + c] + (data[i + 4 + c] - data[i + c]) * fx;
      const b = data[i + w * 4 + c] + (data[i + w * 4 + 4 + c] - data[i + w * 4 + c]) * fx;
      out[c] = a + (b - a) * fy;
    }
    return true;
  };
}

// Licht ausgleichen: Farbstich entfernen (Grauwelt) und Helligkeit auf den vollen Bereich strecken.
// Damit klappt das Einmessen auch bei warmem Lampenlicht, kaltem LED-Licht oder in dunklen Räumen.
export function normalizeLight(img) {
  const { data, w, h } = img;
  const n = w * h, step = Math.max(1, Math.floor(n / 60000));
  const sum = [0, 0, 0]; let cnt = 0;
  for (let i = 0; i < n; i += step) { const o = i * 4; sum[0] += data[o]; sum[1] += data[o + 1]; sum[2] += data[o + 2]; cnt++; }
  const mean = sum.map((v) => v / cnt + 1), lum = (mean[0] + mean[1] + mean[2]) / 3;
  const gain = mean.map((m) => Math.min(2.5, Math.max(0.5, lum / m)));
  const hist = new Uint32Array(256);
  for (let i = 0; i < n; i += step) { const o = i * 4; hist[Math.min(255, ((data[o] * gain[0] + data[o + 1] * gain[1] + data[o + 2] * gain[2]) / 3) | 0)]++; }
  let lo = 0, hi = 255, acc = 0;
  for (let v = 0; v < 256; v++) { acc += hist[v]; if (acc > cnt * 0.01) { lo = v; break; } }
  acc = 0;
  for (let v = 255; v >= 0; v--) { acc += hist[v]; if (acc > cnt * 0.01) { hi = v; break; } }
  if (hi - lo < 20) hi = lo + 20;
  const k = Math.min(4, 235 / (hi - lo));
  // Nichts zu tun? Dann das Bild unverändert lassen
  if (Math.abs(k - 1) < 0.08 && gain.every((g) => Math.abs(g - 1) < 0.06) && lo < 25) return img;
  const lut = gain.map((g) => { const t = new Uint8ClampedArray(256); for (let v = 0; v < 256; v++) t[v] = (v * g - lo) * k + 10; return t; });
  const out = new Uint8ClampedArray(data.length);
  for (let o = 0; o < data.length; o += 4) { out[o] = lut[0][data[o]]; out[o + 1] = lut[1][data[o + 1]]; out[o + 2] = lut[2][data[o + 2]]; out[o + 3] = 255; }
  return { data: out, w, h };
}

const isRed = (r, g, b) => r > 70 && r > g * 1.7 && r > b * 1.5 && r - (g > b ? g : b) > 35;
const isGreen = (r, g, b) => g > 45 && g > r * 1.35 && g > b * 1.05 && g - (r > b ? r : b) > 18;

// --- 1. Ringe finden und Ellipse anpassen -------------------------------------
function findRings(img, maxCands = 3) {
  const { data, w, h } = img;
  const step = Math.max(1, Math.round(Math.max(w, h) / 480));
  const gw = Math.floor(w / step), gh = Math.floor(h / step);
  let m = new Uint8Array(gw * gh);
  let count = 0;
  for (let y = 0; y < gh; y++)
    for (let x = 0; x < gw; x++) {
      const i = (y * step * w + x * step) * 4;
      if (isRed(data[i], data[i + 1], data[i + 2]) || isGreen(data[i], data[i + 1], data[i + 2])) { m[y * gw + x] = 1; count++; }
    }
  if (count < 50) return null;
  // etwas verbreitern, damit der Doppelring ein zusammenhängendes Stück ist
  for (let k = 0; k < 2; k++) {
    const o = new Uint8Array(m.length);
    for (let y = 1; y < gh - 1; y++) for (let x = 1; x < gw - 1; x++) { const i = y * gw + x; o[i] = m[i] | m[i - 1] | m[i + 1] | m[i - gw] | m[i + gw]; }
    m = o;
  }
  // zusammenhängende Stücke, die größten sind Kandidaten (rote/grüne Gegenstände im Raum stören sonst)
  const seen = new Int32Array(m.length).fill(-1);
  const comps = [];
  for (let s = 0; s < m.length; s++) {
    if (!m[s] || seen[s] >= 0) continue;
    const comp = [s]; seen[s] = s;
    for (let k = 0; k < comp.length; k++) {
      const j = comp[k], x = j % gw;
      for (const n of [j - 1, j + 1, j - gw, j + gw]) {
        if (n < 0 || n >= m.length || (n === j - 1 && x === 0) || (n === j + 1 && x === gw - 1)) continue;
        if (m[n] && seen[n] < 0) { seen[n] = s; comp.push(n); }
      }
    }
    if (comp.length >= 50) comps.push(comp);
  }
  comps.sort((a, b) => b.length - a.length);
  return comps.slice(0, maxCands).map((c) => ringPoints(c, gw, step, w, h)).filter(Boolean);
}

function ringPoints(best, gw, step, w, h) {
  let cx = 0, cy = 0;
  for (const j of best) { cx += j % gw; cy += (j / gw) | 0; }
  cx /= best.length; cy /= best.length;
  // je Winkel den äußersten Punkt = äußerer Rand des Doppelrings
  const bins = new Array(180).fill(null);
  for (const j of best) {
    const x = j % gw, y = (j / gw) | 0;
    const a = Math.atan2(y - cy, x - cx);
    const b = Math.floor(((a + Math.PI) / (2 * Math.PI)) * 180) % 180;
    const d = Math.hypot(x - cx, y - cy);
    if (!bins[b] || d > bins[b].d) bins[b] = { x: (x - 1.5) * step, y: (y - 1.5) * step, d, ox: x, oy: y };
  }
  // die 2 Pixel Verbreiterung wieder abziehen (Richtung Mitte)
  const pts = bins.filter(Boolean).map((p) => {
    const dx = p.ox - cx, dy = p.oy - cy, l = Math.hypot(dx, dy) || 1;
    return { x: (p.ox - (2 * dx) / l) * step, y: (p.oy - (2 * dy) / l) * step };
  });
  const keep = pts.filter((p) => p.x > 4 && p.y > 4 && p.x < w - 5 && p.y < h - 5);
  return keep.length > 30 ? keep : null;
}

function fitEllipse(pts) {
  let mx = 0, my = 0;
  for (const p of pts) { mx += p.x; my += p.y; }
  mx /= pts.length; my /= pts.length;
  const s = 1 / 100;
  const rows = pts.map((p) => { const x = (p.x - mx) * s, y = (p.y - my) * s; return [x * x, x * y, y * y, x, y]; });
  const M = Array.from({ length: 5 }, () => new Array(6).fill(0));
  for (const r of rows) for (let i = 0; i < 5; i++) { for (let j = 0; j < 5; j++) M[i][j] += r[i] * r[j]; M[i][5] += r[i]; }
  // Gauss
  for (let c = 0; c < 5; c++) {
    let p = c; for (let r = c + 1; r < 5; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    [M[c], M[p]] = [M[p], M[c]];
    for (let r = 0; r < 5; r++) { if (r === c) continue; const f = M[r][c] / M[c][c]; for (let k = c; k < 6; k++) M[r][k] -= f * M[c][k]; }
  }
  const [A, B, C, D, E] = M.map((r, i) => r[5] / r[i]);
  const det = 4 * A * C - B * B;
  if (det <= 0) return null;
  const x0 = (B * E - 2 * C * D) / det, y0 = (B * D - 2 * A * E) / det;
  const F = A * x0 * x0 + B * x0 * y0 + C * y0 * y0 + D * x0 + E * y0 - 1;
  const th = 0.5 * Math.atan2(B, A - C);
  const l1 = A * Math.cos(th) ** 2 + B * Math.cos(th) * Math.sin(th) + C * Math.sin(th) ** 2;
  const l2 = A * Math.sin(th) ** 2 - B * Math.cos(th) * Math.sin(th) + C * Math.cos(th) ** 2;
  if (-F / l1 <= 0 || -F / l2 <= 0) return null;
  const res = (p) => { const x = (p.x - mx) * s, y = (p.y - my) * s; return Math.abs(A * x * x + B * x * y + C * y * y + D * x + E * y - 1); };
  return { cx: x0 / s + mx, cy: y0 / s + my, a: Math.sqrt(-F / l1) / s, b: Math.sqrt(-F / l2) / s, th, res };
}

function robustEllipse(pts) {
  let e = fitEllipse(pts);
  for (let k = 0; k < 3 && e; k++) {
    const r = pts.map((p) => e.res(p)).sort((a, b) => a - b);
    const lim = r[Math.floor(r.length * 0.8)] * 1.5 + 1e-9;
    const keep = pts.filter((p) => e.res(p) <= lim);
    if (keep.length < 20) break;
    e = fitEllipse(keep);
  }
  return e;
}

// Affine Start-Abbildung aus der Ellipse und einem Drehwinkel phi
function affineH(e, phi) {
  const c = Math.cos(e.th), s = Math.sin(e.th), cp = Math.cos(phi), sp = Math.sin(phi);
  // Rot(th) * diag(a,b) * Rot(phi) * diag(1,-1) / 170
  const a = e.a / R.doubleOut, b = e.b / R.doubleOut;
  const m00 = c * a * cp - s * b * sp, m01 = -(c * a * -sp - s * b * cp);
  const m10 = s * a * cp + c * b * sp, m11 = -(s * a * -sp + c * b * cp);
  return [m00, m01, e.cx, m10, m11, e.cy, 0, 0, 1];
}

// --- 2. Drehung finden ---------------------------------------------------------
function findRotation(img, mkH) {
  const get = sampler(img), c = [0, 0, 0];
  let best = -Infinity, bestPhi = 0;
  for (let k = 0; k < 720; k++) {
    const phi = (k / 720) * 2 * Math.PI;
    const H = mkH(phi);
    let sc = 0;
    for (let i = 0; i < 20; i++) {
      const sign = i % 2 === 0 ? 1 : -1; // gerade = dunkel/rot
      const a = (i * 18 * Math.PI) / 180;
      for (const r of [60, 135]) { const p = apply(H, r * Math.sin(a), r * Math.cos(a)); if (get(p.x, p.y, c)) sc -= sign * (c[0] + c[1] + c[2]) / 3; }
      for (const r of [103, 166]) { const p = apply(H, r * Math.sin(a), r * Math.cos(a)); if (get(p.x, p.y, c)) sc += sign * (c[0] - c[1]); }
    }
    if (sc > best) { best = sc; bestPhi = phi; }
  }
  // Feinsuche: Drähte zwischen den Feldern müssen genau auf Helligkeitssprüngen liegen
  const edgeScore = (phi) => {
    const H = mkH(phi);
    let sc = 0;
    const c0 = [0, 0, 0], c1 = [0, 0, 0];
    for (let k = 0; k < 20; k++) {
      const a = ((k * 18 - 9) * Math.PI) / 180, da = (1.2 * Math.PI) / 180;
      const sign = k % 2 === 0 ? -1 : 1;
      for (let r = 30; r < 96; r += 6) {
        const p0 = apply(H, r * Math.sin(a - da), r * Math.cos(a - da)), p1 = apply(H, r * Math.sin(a + da), r * Math.cos(a + da));
        if (get(p0.x, p0.y, c0) && get(p1.x, p1.y, c1)) sc += sign * (LUM(c1) - LUM(c0));
      }
      for (let r = 112; r < 160; r += 6) {
        const p0 = apply(H, r * Math.sin(a - da), r * Math.cos(a - da)), p1 = apply(H, r * Math.sin(a + da), r * Math.cos(a + da));
        if (get(p0.x, p0.y, c0) && get(p1.x, p1.y, c1)) sc += sign * (LUM(c1) - LUM(c0));
      }
    }
    return sc;
  };
  let fineBest = -Infinity, finePhi = bestPhi;
  for (let d = -10; d <= 10; d += 0.25) {
    const phi = bestPhi + (d * Math.PI) / 180;
    const sc = edgeScore(phi);
    if (sc > fineBest) { fineBest = sc; finePhi = phi; }
  }
  bestPhi = finePhi;
  // 10 gleichwertige Lagen (alle 36°). Die 20 soll im Bild oben sein.
  let pick = bestPhi, up = -Infinity;
  for (let k = 0; k < 10; k++) {
    const phi = bestPhi + (k * 36 * Math.PI) / 180;
    const H = mkH(phi);
    const p0 = apply(H, 0, 0), p1 = apply(H, 0, 140);
    const dir = (p0.y - p1.y) / Math.hypot(p1.x - p0.x, p1.y - p0.y);
    if (dir > up) { up = dir; pick = phi; }
  }
  return pick;
}

// --- 3. Feinabstimmung an vielen Kantenpunkten --------------------------------
// Homographie so anpassen, dass jeder Modellpunkt auf seiner gefundenen Kante liegt
// (Abstand nur entlang der Kantennormalen, Gauss-Newton). So kann die Abbildung entlang der Kanten frei gleiten.
function solveN(A, b) {
  const n = b.length, M = A.map((r, i) => [...r, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c; for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    [M[c], M[p]] = [M[p], M[c]];
    if (Math.abs(M[c][c]) < 1e-15) return null;
    for (let r = 0; r < n; r++) { if (r === c) continue; const f = M[r][c] / M[c][c]; for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k]; }
  }
  return M.map((r, i) => r[n] / r[i]);
}
function fitToEdges(src, dst, H0) {
  // Normierung: Scheibe in Einheiten von 170 mm, Bild um Mittelpunkt mit Skala
  let mx = 0, my = 0; for (const d of dst) { mx += d.x; my += d.y; } mx /= dst.length; my /= dst.length;
  let sd = 0; for (const d of dst) sd += Math.hypot(d.x - mx, d.y - my); sd = sd / dst.length || 1;
  const Ti = [1 / sd, 0, -mx / sd, 0, 1 / sd, -my / sd, 0, 0, 1], Tb = [170, 0, 0, 0, 170, 0, 0, 0, 1];
  let h = mul(mul(Ti, H0), Tb); h = h.map((v) => v / h[8]);
  const S = src.map((p) => ({ x: p.x / 170, y: p.y / 170 }));
  const D = dst.map((d) => ({ x: (d.x - mx) / sd, y: (d.y - my) / sd, nx: d.nx, ny: d.ny }));
  for (let it = 0; it < 6; it++) {
    const A = Array.from({ length: 8 }, () => new Array(8).fill(0)), b = new Array(8).fill(0);
    for (let i = 0; i < S.length; i++) {
      const { x, y } = S[i], d = D[i];
      const w = h[6] * x + h[7] * y + 1;
      const u = (h[0] * x + h[1] * y + h[2]) / w, v = (h[3] * x + h[4] * y + h[5]) / w;
      const r = d.nx * (u - d.x) + d.ny * (v - d.y);
      const J = [d.nx * x / w, d.nx * y / w, d.nx / w, d.ny * x / w, d.ny * y / w, d.ny / w, -(d.nx * u + d.ny * v) * x / w, -(d.nx * u + d.ny * v) * y / w];
      for (let a = 0; a < 8; a++) { b[a] -= J[a] * r; for (let c = 0; c < 8; c++) A[a][c] += J[a] * J[c]; }
    }
    for (let a = 0; a < 8; a++) A[a][a] += 1e-9;
    const dh = solveN(A, b);
    if (!dh) break;
    for (let a = 0; a < 8; a++) h[a] += dh[a];
    if (Math.hypot(...dh) < 1e-9) break;
  }
  const H = mul(mul(invert(Ti), h), invert(Tb));
  return H.map((v) => v / H[8]);
}

// Jede Modellkante kennt ihre Farbrichtung: f = Merkmal, sign = erwartete Änderung in Normalenrichtung
const RING = (c) => Math.max(c[0] - Math.max(c[1], c[2]), (c[1] - Math.max(c[0], c[2])) * 1.8, 0);
const LUM = (c) => (c[0] + c[1] + c[2]) / 3;
const RG = (c) => c[0] - c[1];
// w = halbe Drahtbreite in mm. Die Farbkante liegt nicht in der Drahtmitte, sondern am Rand des Drahts:
// bei Ringen auf der farbigen Seite, bei den Feld-Drähten auf der dunklen/roten Seite (der helle Draht
// hebt sich dort am stärksten ab). Echte Boards haben 1-3 mm breite Drähte, mit Zoom sind das viele Pixel.
function modelEdges(w = 0) {
  const out = [];
  const bnd = (deg) => { const d = (((deg + 9) % 18) + 18) % 18; return Math.min(d, 18 - d); };
  // Ringkanten: Normalen zeigen nach außen. +1 = außen mehr rot/grün als innen
  const rings = [[R.bullOut, -1], [R.tripleIn, 1], [R.tripleOut, -1], [R.doubleIn, 1], [R.doubleOut, -1]];
  for (const [r, sign] of rings) {
    const step = r < 20 ? 10 : 1.5;
    for (let deg = 0; deg < 360; deg += step) {
      if (r > 20 && bnd(deg) < 1.6) continue;
      const a = (deg * Math.PI) / 180;
      const rr = r + sign * w;
      out.push({ x: rr * Math.sin(a), y: rr * Math.cos(a), nx: Math.sin(a), ny: Math.cos(a), f: RING, sign });
    }
  }
  // Drähte zwischen den Feldern: Normale zeigt im Uhrzeigersinn ins Feld k
  for (let k = 0; k < 20; k++) {
    const a = ((k * 18 - 9) * Math.PI) / 180;
    const darkK = k % 2 === 0;
    for (let r = 22; r <= 166; r += 4) {
      if ([R.tripleIn, R.tripleOut, R.doubleIn].some((q) => Math.abs(r - q) < 2.5 + w)) continue;
      const inRing = (r > R.tripleIn && r < R.tripleOut) || r > R.doubleIn;
      const nx = Math.cos(a), ny = -Math.sin(a), o = darkK ? w : -w;
      out.push({ x: r * Math.sin(a) + o * nx, y: r * Math.cos(a) + o * ny, nx, ny, f: inRing ? RG : LUM, sign: inRing ? (darkK ? 1 : -1) : (darkK ? -1 : 1) });
    }
  }
  return out;
}
const EDGES = modelEdges();
const RING_EDGES = EDGES.filter((m) => m.f === RING);
// Halbe Drahtbreiten, die beim Einmessen ausprobiert werden (mm)
const WIRES = [0, 0.5, 1, 1.5, 2.2];
const edgeCache = new Map();
function edgesFor(w, ringOnly = false) {
  const key = w + (ringOnly ? 'r' : '');
  if (!edgeCache.has(key)) { const e = modelEdges(w); edgeCache.set(key, ringOnly ? e.filter((m) => m.f === RING) : e); }
  return edgeCache.get(key);
}
const rotH = (H, d) => mul(H, [Math.cos(d), -Math.sin(d), 0, Math.sin(d), Math.cos(d), 0, 0, 0, 1]);

function searchEdges(img, H, range, edges = EDGES) {
  const get = sampler(img), c0 = [0, 0, 0], c1 = [0, 0, 0];
  const src = [], dst = [];
  for (const m of edges) {
    const p = apply(H, m.x, m.y), q = apply(H, m.x + m.nx, m.y + m.ny);
    let nx = q.x - p.x, ny = q.y - p.y;
    const l = Math.hypot(nx, ny);
    if (!(l > 0.05)) continue;
    nx /= l; ny /= l;
    let bestG = 0, bestT = 0;
    const g = [];
    for (let t = -range; t <= range; t += 0.5) {
      if (!get(p.x + (t - 0.5) * nx, p.y + (t - 0.5) * ny, c0) || !get(p.x + (t + 0.5) * nx, p.y + (t + 0.5) * ny, c1)) { g.push(0); continue; }
      const v = Math.max(0, (m.f(c1) - m.f(c0)) * m.sign);
      g.push(v);
      if (v > bestG) { bestG = v; bestT = t; }
    }
    if (bestG < 20) continue;
    const k = Math.round((bestT + range) / 0.5);
    if (k <= 0 || k >= g.length - 1) continue; // Rand des Suchbereichs: unsicher
    const den = g[k - 1] - 2 * g[k] + g[k + 1];
    const t = bestT + (den < 0 ? (0.5 * 0.5 * (g[k - 1] - g[k + 1])) / den : 0);
    src.push({ x: m.x, y: m.y, nx: m.nx, ny: m.ny });
    dst.push({ x: p.x + t * nx, y: p.y + t * ny, nx, ny });
  }
  return { src, dst };
}

// edges: Liste von Modellkanten oder eine Zahl = halbe Drahtbreite (mm) aus dem Einmessen
export function refine(img, H, ranges = [14, 8, 4, 2.5, 2], edges = EDGES) {
  if (typeof edges === 'number') edges = edgesFor(edges);
  img = normalizeLight(img);
  let found = { src: [], dst: [] };
  for (const range of ranges) {
    found = searchEdges(img, H, range, edges);
    if (found.src.length < 40) return null;
    let { src, dst } = found;
    let Hn = fitToEdges(src, dst, H);
    // Ausreißer entfernen (Abstand entlang der Kantennormalen)
    for (let k = 0; k < 2; k++) {
      const res = src.map((s, i) => { const p = apply(Hn, s.x, s.y); return Math.abs((p.x - dst[i].x) * dst[i].nx + (p.y - dst[i].y) * dst[i].ny); });
      const sorted = [...res].sort((a, b) => a - b);
      const lim = Math.max(0.8, sorted[Math.floor(sorted.length * 0.75)] * 2);
      const keep = res.map((r) => r <= lim);
      src = src.filter((_, i) => keep[i]); dst = dst.filter((_, i) => keep[i]);
      if (src.length < 30) return null;
      Hn = fitToEdges(src, dst, Hn);
    }
    H = Hn;
    found = { src, dst };
  }
  const res = found.src.map((s, i) => { const p = apply(H, s.x, s.y), d = found.dst[i]; return Math.abs((p.x - d.x) * d.nx + (p.y - d.y) * d.ny); });
  const err = res.reduce((a, b) => a + b, 0) / res.length;
  return { H, points: found.dst, used: found.src.length, total: EDGES.length, err };
}

// Bull-Mitte suchen: roter Punkt, der von einem grünen Ring umgeben ist, nahe der Ellipsenmitte
function findBull(img, e) {
  const { data, w, h } = img;
  const rad = Math.min(e.a, e.b) * 0.45;
  const x0 = Math.max(0, (e.cx - rad) | 0), x1 = Math.min(w - 1, (e.cx + rad) | 0);
  const y0 = Math.max(0, (e.cy - rad) | 0), y1 = Math.min(h - 1, (e.cy + rad) | 0);
  const bw = x1 - x0 + 1, bh = y1 - y0 + 1;
  const red = new Uint8Array(bw * bh), grn = new Uint8Array(bw * bh);
  for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) {
    const i = ((y + y0) * w + x + x0) * 4;
    if (isRed(data[i], data[i + 1], data[i + 2])) red[y * bw + x] = 1;
    else if (isGreen(data[i], data[i + 1], data[i + 2])) grn[y * bw + x] = 1;
  }
  const seen = new Uint8Array(bw * bh);
  let best = null;
  for (let s0 = 0; s0 < red.length; s0++) {
    if (!red[s0] || seen[s0]) continue;
    const comp = [s0]; seen[s0] = 1;
    for (let k = 0; k < comp.length; k++) {
      const j = comp[k], x = j % bw;
      for (const n of [j - 1, j + 1, j - bw, j + bw]) {
        if (n < 0 || n >= red.length || (n === j - 1 && x === 0) || (n === j + 1 && x === bw - 1)) continue;
        if (red[n] && !seen[n]) { seen[n] = 1; comp.push(n); }
      }
    }
    if (comp.length < 4) continue;
    let cx = 0, cy = 0; for (const j of comp) { cx += j % bw; cy += (j / bw) | 0; } cx /= comp.length; cy /= comp.length;
    const r = Math.sqrt(comp.length / Math.PI);
    // grüner Ring rundherum?
    let g = 0, n = 0;
    for (let a = 0; a < 6.28; a += 0.2) {
      const x = Math.round(cx + Math.cos(a) * r * 1.9), y = Math.round(cy + Math.sin(a) * r * 1.9);
      if (x < 0 || y < 0 || x >= bw || y >= bh) continue;
      n++; if (grn[y * bw + x]) g++;
    }
    const score = n ? g / n : 0;
    const dist = Math.hypot(cx + x0 - e.cx, cy + y0 - e.cy) / rad;
    const val = score - dist * 0.3;
    if (score > 0.5 && (!best || val > best.val)) best = { x: cx + x0, y: cy + y0, val };
  }
  return best || { x: e.cx, y: e.cy };
}

function conicMatrix(e) {
  const c = Math.cos(e.th), s = Math.sin(e.th);
  const T = [c, s, -(c * e.cx + s * e.cy), -s, c, s * e.cx - c * e.cy, 0, 0, 1];
  const D = [1 / (e.a * e.a), 0, 0, 0, 1 / (e.b * e.b), 0, 0, 0, -1];
  const Tt = [T[0], T[3], T[6], T[1], T[4], T[7], T[2], T[5], T[8]];
  return mul(mul(Tt, D), T);
}

// Start-Homographie mit Perspektive: Die Polare der Bull-Mitte bezüglich des äußeren Rings
// ist die Fluchtlinie der Scheibenebene. Damit wird die Perspektive herausgerechnet.
function perspectiveStart(img, ring, e) {
  const bull = findBull(img, e);
  const C = conicMatrix(e);
  let l = [C[0] * bull.x + C[1] * bull.y + C[2], C[3] * bull.x + C[4] * bull.y + C[5], C[6] * bull.x + C[7] * bull.y + C[8]];
  // so skalieren, dass die Bull-Mitte den Wert 1 bekommt
  const v = l[0] * bull.x + l[1] * bull.y + l[2];
  if (!(Math.abs(v) > 1e-12)) return null;
  l = l.map((q) => q / v);
  const P = [1, 0, 0, 0, 1, 0, l[0], l[1], l[2]];
  const ring2 = ring.map((p) => apply(P, p.x, p.y)).filter((p) => Number.isFinite(p.x));
  const e2 = robustEllipse(ring2);
  if (!e2) return null;
  const Pi = invert(P);
  return (phi) => mul(Pi, affineH(e2, phi));
}

function jacDet(H) {
  const p = apply(H, 0, 0), px = apply(H, 1, 0), py = apply(H, 0, 1);
  return (px.x - p.x) * (py.y - p.y) - (px.y - p.y) * (py.x - p.x);
}

// Komplett: Board finden, Drehung bestimmen, fein einmessen
export function autoCalibrate(img) {
  img = normalizeLight(img);
  const rings = findRings(img);
  if (!rings || !rings.length) return { ok: false, why: 'Keine rot-grünen Ringe gefunden' };
  let best = null;
  for (const ring of rings) {
    const r = calibrateRing(img, ring);
    if (r.ok && r.used > EDGES.length * 0.8) return r;
    if (!best || (r.used || 0) > (best.used || 0) || (r.ok && !best.ok)) best = r;
  }
  return best;
}

function calibrateRing(img, ring) {
  const e = robustEllipse(ring);
  if (!e || e.a < 30 || e.b < 30) return { ok: false, why: 'Scheibe nicht als Kreis erkannt' };
  const r0 = Math.max(6, Math.min(e.a, e.b) * 0.03);
  // Mehrere Startwerte probieren, den mit den meisten passenden Kanten nehmen
  const starts = [perspectiveStart(img, ring, e), (phi) => affineH(e, phi)].filter(Boolean);
  let r = null, Hr = null, mkH = null, phi0 = 0;
  for (const mk of starts) {
    // a) grobe Drehung, b) nur Ringe einpassen (macht die Perspektive genau),
    // c) Drehung an den Drähten fein bestimmen, d) alles zusammen an allen Kanten einpassen
    const p0 = findRotation(img, mk);
    let rr = null;
    for (const scale of [1, 2]) {
      for (const w of WIRES) {
        const t = refine(img, mk(p0), [r0 * 1.6 * scale, r0 * scale, r0 * 0.6, 3, 2], edgesFor(w, true));
        if (t && (!rr || t.used > rr.used * 1.03 || (t.used >= rr.used * 0.97 && t.err < rr.err))) rr = t;
      }
      if (rr && rr.used > RING_EDGES.length * 0.6) break;
    }
    let H1 = rr ? rr.H : mk(p0);
    // Die Kamera sieht die Vorderseite: die Abbildung darf nicht gespiegelt sein.
    // (Das Farbmuster ist an der Achse 20-3 symmetrisch, deshalb extra prüfen.)
    if (jacDet(H1) > 0) H1 = mul(H1, [-1, 0, 0, 0, 1, 0, 0, 0, 1]);
    const d = findRotation(img, (x) => rotH(H1, x));
    let res = null;
    for (const w of WIRES) {
      const t = refine(img, rotH(H1, d), [5, 3, 2, 1.6], edgesFor(w));
      if (t && (!res || t.used > res.used * 1.03 || (t.used >= res.used * 0.97 && t.err < res.err))) { res = t; res.w = w; }
    }
    if (res && (!r || res.used > r.used)) { r = res; Hr = H1; mkH = mk; phi0 = p0; }
    if (r && r.used > EDGES.length * 0.6) break;
  }
  if (!r) return { ok: false, why: 'Zu wenige Kanten gefunden' };
  const ok = r.used > EDGES.length * 0.65 && r.err < 1.2;
  return { ok, Hr, H0: mkH(phi0), H: r.H, w: r.w, points: r.points, used: r.used, total: r.total, err: r.err, why: ok ? '' : 'Erkennung unsicher' };
}
