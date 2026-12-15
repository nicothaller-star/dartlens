// Erzeugt Testvideos (y4m) für die Fake-Kamera von Chrome
import { makeCamera, project, render } from './synth.js';
import { CALIB } from '../js/board.js';
import fs from 'fs';
const W = 640, H = 480, FPS = 10;
export const DARTS = [
  { tip: [0, 103], dir: [0.1, -0.15, 1] },        // T20
  { tip: [-60, -20], dir: [-0.1, 0.05, 1], flight: [200, 40, 40] }, // 11 Bereich (einfach)
  { tip: [4, 2], dir: [0.05, -0.1, 1], flight: [40, 180, 60] },     // Bull
];
export const POS = [[-260, -330, 360], [260, -330, 360]];
const timeline = [[0, 0, 6], [1, 0, 4], [2, 0, 4], [3, 0, 4], [3, 1, 1.5], [0, 0, 6], [1, 0, 4], [2, 0, 4], [2, 1, 1.5], [0, 0, 8]]; // [anzahl darts, hand, sekunden]
const cal = {};
POS.forEach((pos, ci) => {
  const cam = makeCamera({ pos, w: W, h: H });
  cal[ci] = CALIB.map((c) => { const p = project(cam, [c.x, c.y, 0]); return { x: p.x / W, y: p.y / H }; });
  const chunks = [Buffer.from(`YUV4MPEG2 W${W} H${H} F${FPS}:1 Ip A1:1 C420jpeg\n`)];
  let k = 0;
  for (const [n, hand, sec] of timeline) {
    const base = render(cam, DARTS.slice(0, n), { seed: 3 + k++ });
    const base2 = render(cam, DARTS.slice(0, n), { seed: 50 + k });
    for (let f = 0; f < sec * FPS; f++) {
      const rgba = (f % 2 ? base2 : base).slice();
      if (hand) { // Hand: großer hautfarbener Fleck, bewegt sich
        const cx = 300 + Math.sin(f) * 60, cy = 200 + Math.cos(f) * 30;
        for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (((x - cx) / 110) ** 2 + ((y - cy) / 80) ** 2 < 1) { const o = (y * W + x) * 4; rgba[o] = 220; rgba[o + 1] = 170; rgba[o + 2] = 140; }
      }
      const Y = Buffer.alloc(W * H), U = Buffer.alloc((W * H) / 4), V = Buffer.alloc((W * H) / 4);
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        const o = (y * W + x) * 4, r = rgba[o], g = rgba[o + 1], b = rgba[o + 2];
        Y[y * W + x] = Math.max(0, Math.min(255, 0.299 * r + 0.587 * g + 0.114 * b));
        if (!(y % 2) && !(x % 2)) {
          const i = (y / 2) * (W / 2) + x / 2;
          U[i] = Math.max(0, Math.min(255, 128 - 0.168736 * r - 0.331264 * g + 0.5 * b));
          V[i] = Math.max(0, Math.min(255, 128 + 0.5 * r - 0.418688 * g - 0.081312 * b));
        }
      }
      chunks.push(Buffer.from('FRAME\n'), Y, U, V);
    }
  }
  fs.writeFileSync(`/tmp/cam${ci}.y4m`, Buffer.concat(chunks));
});
fs.writeFileSync('/tmp/calib.json', JSON.stringify(cal));
console.log('ok');
