// Künstliche Kamerabilder einer Dartscheibe mit Darts, für Tests ohne echtes Board.
import { R, SEGMENTS } from '../js/board.js';

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a) => { const l = Math.hypot(...a); return a.map((v) => v / l); };
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

export function makeCamera({ pos, w = 480, h = 360, fovLong = 65, look = [0, 0, 0], roll = 0 }) {
  const f = (Math.max(w, h) / 2) / Math.tan((fovLong / 2) * Math.PI / 180);
  const z = norm(sub(look, pos));
  let x = norm(cross(z, [0, 1, 0]));
  let y = cross(z, x);
  if (roll) {
    const c = Math.cos(roll), s = Math.sin(roll);
    const nx = x.map((v, i) => c * v + s * y[i]);
    const ny = y.map((v, i) => -s * x[i] + c * v);
    x = nx; y = ny;
  }
  return { pos, w, h, f, x, y, z, cx: w / 2, cy: h / 2 };
}

export function project(cam, P) {
  const d = sub(P, cam.pos);
  const zc = dot(d, cam.z);
  return { x: cam.cx + (cam.f * dot(d, cam.x)) / zc, y: cam.cy + (cam.f * dot(d, cam.y)) / zc, z: zc };
}

const RED = [190, 35, 35], GREEN = [25, 130, 60];
let LOOK = { wire: 0.6, double: 1 }; // Drahtbreite (mm), Farbstärke des Doppelrings (1 = normal)
function boardGray(px, py) {
  const r = Math.hypot(px, py);
  if (r > 225) return [190, 185, 175]; // Wand
  if (r > R.doubleOut) return [25, 25, 25];
  let deg = (Math.atan2(px, py) * 180) / Math.PI;
  if (deg < 0) deg += 360;
  const seg = Math.floor(((deg + 9) % 360) / 18);
  const local = ((deg + 9) % 18);
  // Drähte
  const wire = [R.bullIn, R.bullOut, R.tripleIn, R.tripleOut, R.doubleIn, R.doubleOut].some((rr) => Math.abs(r - rr) < LOOK.wire) ||
    (r > R.bullOut && Math.min(local, 18 - local) * (Math.PI / 180) * r < LOOK.wire);
  if (wire) return [185, 185, 185];
  if (r <= R.bullIn) return RED;
  if (r <= R.bullOut) return GREEN;
  const dark = seg % 2 === 0;
  if (r >= R.tripleIn && r <= R.tripleOut) return dark ? RED : GREEN;
  if (r >= R.doubleIn) { const c = dark ? RED : GREEN, k = LOOK.double; return c.map((v) => v * k + 120 * (1 - k)); }
  return dark ? [30, 30, 30] : [225, 215, 185];
}

// Rendert Bild (Graustufen, w*h). darts: [{tip:[x,y], dir:[dx,dy,dz]}]
export function render(cam, darts = [], { noise = 3, ss = 2, light = 0, seed = 1, gray = false, wire = 0.6, double = 1 } = {}) {
  LOOK = { wire, double };
  const W = cam.w * ss, H = cam.h * ss;
  const big = new Array(W * H);
  const camR = [cam.x, cam.y, cam.z];
  for (let v = 0; v < H; v++)
    for (let u = 0; u < W; u++) {
      const dc = [(u / ss - cam.cx) / cam.f, (v / ss - cam.cy) / cam.f, 1];
      const dw = [0, 1, 2].map((k) => camR[0][k] * dc[0] + camR[1][k] * dc[1] + camR[2][k] * dc[2]);
      const t = -cam.pos[2] / dw[2];
      big[v * W + u] = t > 0 ? boardGray(cam.pos[0] + t * dw[0], cam.pos[1] + t * dw[1]) : [190, 185, 175];
    }
  // Darts: Punkte im Raum, nach Kamera-Abstand sortiert (weit weg zuerst)
  for (const d of darts) {
    const dir = norm(d.dir);
    const side = norm(cross(dir, [0, 0, 1]).map((v, i) => v + (i === 0 ? 1e-6 : 0)));
    const side2 = cross(dir, side);
    const parts = [
      { a: 0, b: 28, r: 0.9, g: [160, 160, 165] },
      { a: 28, b: 75, r: 3.4, g: [125, 125, 130] },
      { a: 75, b: 110, r: 2.2, g: [35, 35, 40] },
    ];
    const P = (s, o1, o2) => [d.tip[0] + dir[0] * s + side[0] * o1 + side2[0] * o2, d.tip[1] + dir[1] * s + side[1] * o1 + side2[1] * o2, dir[2] * s + side[2] * o1 + side2[2] * o2];
    const splats = [];
    for (const p of parts)
      for (let s = p.a; s <= p.b; s += 0.4)
        for (let a = 0; a < 6.28; a += 0.5) splats.push([P(s, p.r * Math.cos(a), p.r * Math.sin(a)), p.g]);
    // Flights (Kreuz)
    for (let s = 105; s <= 150; s += 0.6) {
      const wdt = s < 115 ? (s - 105) * 1.6 : 16;
      for (let o = -wdt; o <= wdt; o += 0.6) {
        splats.push([P(s, o, 0), d.flight || [40, 70, 200]]);
        splats.push([P(s, 0, o), (d.flight || [40, 70, 200]).map((v) => v * 0.85)]);
      }
    }
    const proj = splats.map(([X, g]) => ({ p: project(cam, X), g })).sort((a, b) => b.p.z - a.p.z);
    for (const { p, g } of proj) {
      const u = Math.round(p.x * ss), v = Math.round(p.y * ss);
      if (u >= 0 && v >= 0 && u < W && v < H) big[v * W + u] = g;
    }
  }
  // Verkleinern + Rauschen, Ausgabe RGBA
  let s = seed;
  const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  const out = new Uint8ClampedArray(cam.w * cam.h * 4);
  for (let y = 0; y < cam.h; y++)
    for (let x = 0; x < cam.w; x++) {
      const acc = [0, 0, 0];
      for (let j = 0; j < ss; j++) for (let i = 0; i < ss; i++) { const c = big[(y * ss + j) * W + x * ss + i]; acc[0] += c[0]; acc[1] += c[1]; acc[2] += c[2]; }
      const o = (y * cam.w + x) * 4;
      for (let c = 0; c < 3; c++) out[o + c] = Math.round(acc[c] / (ss * ss) + light + (rnd() - 0.5) * 2 * noise);
      if (gray) { const g = (out[o] + out[o + 1] + out[o + 2]) / 3; out[o] = out[o + 1] = out[o + 2] = g; }
      out[o + 3] = 255;
    }
  return out;
}
