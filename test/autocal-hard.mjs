// Schwere Fälle fürs automatische Einmessen: Licht, Farbstich, weit weg, rote/grüne Gegenstände
import { makeCamera, project, render } from './synth.js';
import { autoCalibrate } from '../js/autocal.js';
import { apply, invert } from '../js/homography.js';
const W = +(process.env.W || 960), H = +(process.env.H || 720);
const fx = {
  normal: (d) => d,
  warm: (d) => tint(d, [1.08, 0.88, 0.55]),
  kalt: (d) => tint(d, [0.78, 0.95, 1.2]),
  dunkel: (d) => noisy(tint(d, [0.27, 0.27, 0.27]), 6),
  'dunkel+warm': (d) => noisy(tint(d, [0.4, 0.3, 0.17]), 6),
  unscharf: (d) => blur(blur(d)),
  blass: (d) => { for (let i = 0; i < d.length; i += 4) { const g = (d[i] + d[i + 1] + d[i + 2]) / 3; for (let c = 0; c < 3; c++) d[i + c] = d[i + c] * 0.45 + g * 0.55 + 15; } return d; },
  hell: (d) => tint(d, [1.35, 1.35, 1.35]),
  'dicke Drähte': (d) => d,
  'blasser Doppel': (d) => d,
  'rotes Ding': (d) => box(box(d, 0.03, 0.05, 0.2, 0.5, [200, 30, 30]), 0.8, 0.6, 0.97, 0.95, [30, 140, 60]),
};
const look = { 'dicke Drähte': { wire: 1.6 }, 'blasser Doppel': { double: 0.45, wire: 1.2 } };
function noisy(d, n) { let s = 7; for (let i = 0; i < d.length; i++) if (i % 4 < 3) { s = (s * 16807) % 2147483647; d[i] += (s / 2147483647 - 0.5) * 2 * n; } return d; }
function blur(d) { const o = new Uint8ClampedArray(d); for (let y = 2; y < H - 2; y++) for (let x = 2; x < W - 2; x++) for (let c = 0; c < 3; c++) { let a = 0; for (let j = -2; j <= 2; j++) for (let i = -2; i <= 2; i++) a += d[((y + j) * W + x + i) * 4 + c]; o[(y * W + x) * 4 + c] = a / 25; } return o; }
function tint(d, k) { for (let i = 0; i < d.length; i += 4) for (let c = 0; c < 3; c++) d[i + c] = d[i + c] * k[c]; return d; }
function box(d, x0, y0, x1, y1, col) { for (let y = (y0 * H) | 0; y < y1 * H; y++) for (let x = (x0 * W) | 0; x < x1 * W; x++) { const i = (y * W + x) * 4; d[i] = col[0]; d[i + 1] = col[1]; d[i + 2] = col[2]; } return d; }
const poses = [{ pos: [-260, -330, 360] }, { pos: [300, -200, 250], roll: -0.3 }, { pos: [-1000, -1200, 1300], name: 'weit weg' }, { pos: [-1000, -1200, 1300], fov: 34, name: 'weit weg+Zoom 2x' }, { pos: [0, -150, 600] }];
let ok = 0, n = 0, tms = 0;
for (const [name, f] of Object.entries(fx)) for (const c of poses) {
  const cam = makeCamera({ pos: c.pos, w: W, h: H, roll: c.roll || 0, fovLong: c.fov || 65 });
  const rgba = f(render(cam, [], { ss: 1, noise: 4, ...(look[name] || {}) }));
  const t0 = Date.now();
  const r = autoCalibrate({ data: rgba, w: W, h: H });
  const ms = Date.now() - t0; tms += ms; n++;
  let max = 999;
  if (r.H) {
    const Hi = invert(r.H); max = 0;
    for (let rr = 10; rr <= 170; rr += 20) for (let a = 0; a < 360; a += 15) {
      const x = rr * Math.sin(a * Math.PI / 180), y = rr * Math.cos(a * Math.PI / 180);
      const p = project(cam, [x, y, 0]); const b = apply(Hi, p.x, p.y);
      max = Math.max(max, Math.hypot(b.x - x, b.y - y));
    }
  }
  const good = r.ok && max < 2;
  if (good) ok++;
  console.log(`${good ? 'OK  ' : 'FAIL'} ${name.padEnd(12)} ${(c.name || JSON.stringify(c.pos)).padEnd(18)} ok=${r.ok} used=${r.used} err=${r.err?.toFixed(2)} max ${max.toFixed(2)} mm ${r.why || ''} ${ms} ms`);
}
console.log(`\n${ok}/${n} richtig eingemessen, Ø ${(tms / n).toFixed(0)} ms`);
