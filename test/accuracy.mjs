globalThis.ALONG_MIN = process.env.AM ? +process.env.AM : undefined;
globalThis.FUSE_ALONG = process.env.FA ? +process.env.FA : undefined;
// Genauigkeitstest der Erkennung mit künstlichen Bildern.
// Aufruf: node test/accuracy.mjs [anzahl] [aufbau]
import { makeCamera, project, render } from './synth.js';
import { Detector, fuse } from '../js/detector.js';
import { fromPoints } from '../js/homography.js';
import { CALIB, scoreAt } from '../js/board.js';

const N = +(process.argv[2] || 60);
const setup = process.argv[3] || 'unten';
const SETUPS = {
  unten: [[-260, -330, 360], [260, -330, 360]],
  seite: [[-420, -60, 260], [60, -420, 260]],
  flach: [[-330, -330, 150], [330, -330, 150]],
};
let seed = 7;
const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);

const cams = SETUPS[setup].map((pos) => makeCamera({ pos, w: +(process.env.W || 480), h: +(process.env.H || 360) }));
function calibrate(cam, tapNoise = 1) {
  const img = CALIB.map((c) => { const p = project(cam, [c.x, c.y, 0]); return { x: p.x + (rnd() - 0.5) * 2 * tapNoise, y: p.y + (rnd() - 0.5) * 2 * tapNoise }; });
  return fromPoints(img, CALIB);
}

function runSequence(darts) {
  const dets = cams.map((cam) => new Detector({ w: cam.w, h: cam.h, Hi2b: calibrate(cam), sensitivity: +(process.env.SENS||5) }));
  const results = [];
  for (let k = 0; k <= darts.length; k++) {
    const shown = darts.slice(0, k);
    const evs = [];
    cams.forEach((cam, ci) => {
      const frame = render(cam, shown, { seed: 11 + k * 7 + ci });
      const frame2 = render(cam, shown, { seed: 99 + k * 13 + ci });
      for (let r = 0; r < 6; r++) {
        const ev = dets[ci].feed(r % 2 ? frame2 : frame);
        if (ev && ev.type === 'dart') evs.push(ev);
      }
    });
    if (k > 0) results.push({ dart: darts[k - 1], evs, hit: fuse(evs) });
  }
  return results;
}

let ok = 0, n = 0, errs = [], single = [[], []], fails = [];
for (let s = 0; s < N; s++) {
  const darts = [];
  for (let j = 0; j < 3; j++) {
    const r = 170 * Math.sqrt(rnd()) * 1.0, a = rnd() * Math.PI * 2;
    darts.push({ tip: [r * Math.sin(a), r * Math.cos(a)], dir: [(rnd() - 0.5) * 0.6, (rnd() - 0.5) * 0.6 - 0.1, 1] });
  }
  for (const res of runSequence(darts)) {
    n++;
    const truth = scoreAt(res.dart.tip[0], res.dart.tip[1]);
    if (!res.hit) { fails.push({ truth: truth.label, why: 'nicht erkannt', cams: res.evs.length }); continue; }
    const e = Math.hypot(res.hit.x - res.dart.tip[0], res.hit.y - res.dart.tip[1]);
    errs.push(e);
    for (const ev of res.evs) {
      const ci = res.evs.length === 2 ? res.evs.indexOf(ev) : -1;
      if (ci >= 0) single[ci].push(Math.hypot(ev.tip.x - res.dart.tip[0], ev.tip.y - res.dart.tip[1]));
    }
    const got = scoreAt(res.hit.x, res.hit.y);
    if (got.label === truth.label) ok++;
    else fails.push({ truth: truth.label, got: got.label, err: e.toFixed(1), method: res.hit.method, single: res.evs.map(ev => Math.hypot(ev.tip.x - res.dart.tip[0], ev.tip.y - res.dart.tip[1]).toFixed(1) + '/' + ev.area + '/' + ev.len.toFixed(0)).join(' ') });
  }
}
const med = (a) => { const b = [...a].sort((x, y) => x - y); return b.length ? b[b.length >> 1].toFixed(1) : '-'; };
const p90 = (a) => { const b = [...a].sort((x, y) => x - y); return b.length ? b[Math.floor(b.length * 0.9)].toFixed(1) : '-'; };
console.log(`Aufbau ${setup}: ${ok}/${n} richtig (${((ok / n) * 100).toFixed(1)} %)`);
console.log(`Fehler mm: Median ${med(errs)}, 90% ${p90(errs)} | Kamera A allein Median ${med(single[0])}, B allein ${med(single[1])}`);
console.log('Falsch:', fails.slice(0, 12));
