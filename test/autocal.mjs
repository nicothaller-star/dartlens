// Test der automatischen Board-Erkennung mit künstlichen Bildern
import { makeCamera, project, render } from './synth.js';
import { autoCalibrate } from '../js/autocal.js';
import { apply, invert } from '../js/homography.js';
const W = +(process.env.W || 960), H = +(process.env.H || 720);
const cases = [
  { pos: [-260, -330, 360] }, { pos: [260, -330, 360] }, { pos: [-420, -60, 260] }, { pos: [60, -420, 260] },
  { pos: [-330, -330, 150] }, { pos: [0, -150, 600] }, { pos: [-260, -330, 360], roll: 0.25 }, { pos: [300, -200, 250], roll: -0.3 },
];
for (const c of cases) {
  const cam = makeCamera({ pos: c.pos, w: W, h: H, roll: c.roll || 0 });
  const rgba = render(cam, [], { ss: 1, noise: 4 });
  const t0 = Date.now();
  const r = autoCalibrate({ data: rgba, w: W, h: H });
  const ms = Date.now() - t0;
  if (!r.H) { console.log(c.pos, 'FEHLER', r.why); continue; }
  // Fehler in mm: Bildpunkt des echten Punkts mit geschätzter Abbildung zurückrechnen
  const Hi = invert(r.H);
  let max = 0, sum = 0, n = 0;
  for (let rr = 10; rr <= 170; rr += 20) for (let a = 0; a < 360; a += 15) {
    const x = rr * Math.sin(a * Math.PI / 180), y = rr * Math.cos(a * Math.PI / 180);
    const p = project(cam, [x, y, 0]); const b = apply(Hi, p.x, p.y);
    const e = Math.hypot(b.x - x, b.y - y); max = Math.max(max, e); sum += e; n++;
  }
  console.log(JSON.stringify(c), `ok=${r.ok} Punkte ${r.used}/${r.total} Kantenfehler ${r.err?.toFixed(2)}px | Abweichung Scheibe: Ø ${(sum / n).toFixed(2)} mm, max ${max.toFixed(2)} mm | ${ms} ms`);
}
