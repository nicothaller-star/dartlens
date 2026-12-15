// Ganze Spiele 1 gegen 1 mit künstlichen Kamerabildern: Erkennung -> Zusammenführen -> Spielregeln.
// Aufruf: node test/match.mjs [szenario]
import { makeCamera, render } from './synth.js';
import { Detector } from '../js/detector.js';
import { autoCalibrate } from '../js/autocal.js';
import { invert } from '../js/homography.js';
import { Collector } from '../js/collector.js';
import { X01 } from '../js/game.js';
import { scoreAt, fieldCenter } from '../js/board.js';

const W = 640, H = 480, FPS = 20;
const POS = [[-260, -330, 360], [260, -330, 360]];
const cache = new Map();
function frame(ci, st, variant) {
  const key = JSON.stringify([ci, st.darts, st.hand ? Math.floor(variant / 2) % 4 : 0, st.light || 0, st.shift || 0, st.look || 0, variant % 2]);
  if (cache.has(key)) return cache.get(key);
  const pos = POS[ci].map((v, i) => v + ((st.shift && st.shift[ci]) ? st.shift[ci][i] : 0));
  const look = st.look && st.look[ci] ? st.look[ci] : [0, 0, 0];
  const cam = makeCamera({ pos, w: W, h: H, look });
  const img = render(cam, st.darts, { ss: 1, seed: 7 + variant % 2 + ci * 13, light: st.light || 0 });
  if (st.hand) { // Hand/Arm: großer hautfarbener Fleck, bewegt sich
    const ph = Math.floor(variant / 2) % 4;
    const cx = 260 + ph * 30, cy = 200 + (ph % 2) * 25;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (((x - cx) / 120) ** 2 + ((y - cy) / 90) ** 2 < 1) { const o = (y * W + x) * 4; img[o] = 215; img[o + 1] = 165; img[o + 2] = 135; }
  }
  if (cache.size > 400) cache.clear();
  cache.set(key, img);
  return img;
}

// Dart auf ein Feld (mit kleiner Streuung um die Feldmitte)
let seed = 11; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
function dartAt(label, jitter = 2, tang = 0) {
  let x, y;
  if (label === 'Miss') { const a = rnd() * 6.28; x = 192 * Math.sin(a); y = 192 * Math.cos(a); }
  else {
    const m = label === 'Bull' ? 2 : label === '25' ? 1 : label[0] === 'T' ? 3 : label[0] === 'D' ? 2 : 1;
    const b = label === 'Bull' || label === '25' ? 25 : +(m > 1 && label[0] !== '2' ? label.slice(1) : label);
    ({ x, y } = fieldCenter(b, m));
    x += (rnd() - 0.5) * jitter; y += (rnd() - 0.5) * jitter;
    if (tang) { const r = Math.hypot(x, y), a = Math.atan2(y, x) + (rnd() - 0.5) * tang / Math.max(r, 20); x = r * Math.cos(a); y = r * Math.sin(a); }
  }
  if (process.env.DBG) console.log('  wahr', label, x.toFixed(1), y.toFixed(1));
  return { tip: [x, y], dir: [(rnd() - 0.5) * 0.5, (rnd() - 0.5) * 0.5 - 0.1, 1], flight: [[40, 70, 200], [200, 40, 40], [40, 180, 60]][Math.floor(rnd() * 3)] };
}

async function play(name, steps, { start = 501, scores = null, offline = [] } = {}) {
  // Kalibrieren wie im echten Ablauf: automatisch am leeren Board
  const dets = POS.map((_, ci) => {
    const r = autoCalibrate({ data: frame(ci, { darts: [] }, 0), w: W, h: H });
    if (!r.ok) throw new Error('Kalibrierung fehlgeschlagen');
    return new Detector({ w: W, h: H, Hi2b: invert(r.H), sensitivity: 7 });
  });
  const g = new X01({ players: ['Nico', 'Gegner'], start });
  if (scores) g.players.forEach((p, i) => { p.score = scores[i]; });
  let t = 0; const timers = [];
  const log = [];
  const col = new Collector({
    now: () => t, running: () => 2 - offline.length,
    timers: { set: (fn, ms) => { const o = { at: t + ms, fn }; timers.push(o); return o; }, clear: (o) => { const i = timers.indexOf(o); if (i >= 0) timers.splice(i, 1); } },
    onHit: (h) => { log.push(`${h.label}`); g.add(h); },
    onTakeout: () => {
      dets.forEach((d) => d.reset());
      if (g.turn.length === 0 && g.state === 'throw') { log.push('(gezogen ohne Darts: ignoriert)'); return; }
      log.push('| gezogen'); g.next();
    },
  });
  let variant = 0;
  for (const st of steps) {
    const n = Math.round(st.dur * FPS);
    for (let k = 0; k < n; k++) {
      t += 1000 / FPS; variant++;
      for (let i = timers.length - 1; i >= 0; i--) if (timers[i].at <= t) { const o = timers.splice(i, 1)[0]; o.fn(); }
      dets.forEach((d, ci) => {
        const ev = d.feed(frame(ci, st, variant));
        if (offline.includes(ci) || !ev) return;
        if (ev.type === 'dart') { if (process.env.DBG) console.log('  cam', ci, scoreAt(ev.tip.x, ev.tip.y).label, ev.tip.x.toFixed(1), ev.tip.y.toFixed(1), 'area', ev.area, 'q', ev.q?.toFixed(0)); col.dart(ci, ev); }
        if (ev.type === 'takeout') col.takeout();
      });
    }
  }
  t += 2000; for (const o of timers.splice(0)) o.fn();
  return { g, log };
}

// Hilfen zum Aufbau der Zeitleisten
const S = (darts, dur = 1.6, extra = {}) => ({ darts, dur, ...extra });
function turn(labels, { gap = 1.6, pull = true, base = [] } = {}) {
  const steps = []; const ds = [...base];
  for (const l of labels) {
    // echte Darts können nicht im selben Loch stecken: mindestens 4 mm Abstand zwischen den Spitzen
    let d, tries = 0;
    do { d = dartAt(l, 3, 12); tries++; } while (tries < 50 && ds.some((o) => Math.hypot(o.tip[0] - d.tip[0], o.tip[1] - d.tip[1]) < 4));
    ds.push(d); steps.push(S([...ds], gap));
  }
  if (pull) steps.push(S([...ds], 1.2, { hand: true }), S([], 1.5));
  return steps;
}
const results = [];
function check(name, cond, info) { results.push({ name, ok: !!cond, info }); console.log((cond ? 'OK    ' : 'FEHLER') + ' ' + name + (info ? ' | ' + info : '')); }
const only = process.argv[2];
const run = async (name, fn) => { if (!only || name.includes(only)) await fn(); };

await run('1 Normales Spiel', async () => {
  const { g, log } = await play('1', [S([], 1.5), ...turn(['T20', 'T20', 'T20']), ...turn(['20', '5', '1'])]);
  check('Normales Spiel: 180 und 26', g.players[0].score === 321 && g.players[1].score === 475 && g.cur === 0, log.join(' '));
});
await run('2 Nur 2 Darts', async () => {
  const { g, log } = await play('2', [S([], 1.5), ...turn(['T19', 'T19'])]);
  check('Nur 2 Darts, gezogen: nächster Spieler', g.players[0].score === 387 && g.players[0].darts === 3 && g.cur === 1, log.join(' '));
});
await run('3 Bounce-Out', async () => {
  const d1 = dartAt('T20'), bo = dartAt('T20'), d3 = dartAt('19');
  const steps = [S([], 1.5), S([d1], 1.6), S([d1, bo], 0.15), S([d1], 1.6), S([d1, d3], 1.6), S([d1, d3], 1.2, { hand: true }), S([], 1.5)];
  const { g, log } = await play('3', steps);
  check('Bounce-Out zählt nicht, Rest als Miss', g.players[0].score === 501 - 79 && g.cur === 1, log.join(' '));
});
await run('4 Daneben', async () => {
  const { g, log } = await play('4', [S([], 1.5), ...turn(['Miss', '20', '20'])]);
  check('Dart neben der Scheibe = Miss', g.players[0].score === 461 && g.cur === 1, log.join(' '));
});
await run('5 Dicht beieinander', async () => {
  const a = { tip: [0, 103], dir: [0.05, -0.1, 1], flight: [40, 70, 200] }, b = { tip: [3, 102], dir: [-0.08, -0.05, 1], flight: [200, 40, 40] }, c = { tip: [-3, 104], dir: [0.1, -0.15, 1], flight: [40, 180, 60] };
  const steps = [S([], 1.5), S([a], 1.6), S([a, b], 1.6), S([a, b, c], 1.6), S([a, b, c], 1.2, { hand: true }), S([], 1.5)];
  const { g, log } = await play('5', steps);
  check('3 Darts dicht in der T20', g.players[0].score === 321, log.join(' '));
});
await run('6 Eine Kamera aus', async () => {
  const { g, log } = await play('6', [S([], 1.5), ...turn(['T20', 'D16', '7'])], { offline: [1] });
  check('Nur eine Kamera: zählt trotzdem', g.players[0].score === 501 - 99, log.join(' '));
});
await run('7 Licht', async () => {
  const d1 = dartAt('T20'), d2 = dartAt('T18');
  const steps = [S([], 1.5), S([d1], 1.6), S([d1], 1.6, { light: 25 }), S([d1, d2], 1.6, { light: 25 }), S([d1, d2], 1.6, { light: -15 })];
  const { g, log } = await play('7', steps);
  check('Lichtänderung erzeugt keinen Dart', g.turn.length === 2 && g.turnSum() === 114, log.join(' '));
});
await run('8 Vorbeilaufen', async () => {
  const d1 = dartAt('T20'), d2 = dartAt('5'), d3 = dartAt('1');
  const steps = [S([], 1.5), S([d1], 1.6), S([d1], 1.0, { hand: true }), S([d1], 1.6), S([d1, d2], 1.6), S([d1, d2, d3], 1.6), S([d1, d2, d3], 1.2, { hand: true }), S([], 1.5)];
  const { g, log } = await play('8', steps);
  check('Jemand läuft vorbei, Dart bleibt stecken: kein Spielerwechsel', g.players[0].score === 435 && g.cur === 1, log.join(' '));
});
await run('9 Wackeln', async () => {
  const d1 = dartAt('T20'), d2 = dartAt('T19'), d3 = dartAt('D20');
  const sh = [[1.2, 0.8, 0], [-1, 1, 0]], lk = [[3, -2, 0], [-2, 3, 0]];
  // erst kleine Verschiebung, dann zusätzlich leichte Drehung (Bild verrutscht um einige Pixel)
  const steps = [S([], 1.5), S([d1], 1.6), S([d1], 1.6, { shift: sh }), S([d1, d2], 1.6, { shift: sh }), S([d1, d2], 1.6, { shift: sh, look: lk }), S([d1, d2, d3], 1.6, { shift: sh, look: lk })];
  const { g, log } = await play('9', steps);
  check('Handy wackelt leicht: kein falscher Dart', g.turn.length === 3 && g.turnSum() === 157, log.join(' '));
});
await run('10 Schnell', async () => {
  const { g, log } = await play('10', [S([], 1.5), ...turn(['T20', 'T20', 'T19'], { gap: 0.8 })]);
  check('Schnelle Würfe (0,8 s Abstand)', g.players[0].score === 501 - 177, log.join(' '));
});
await run('11 Checkout', async () => {
  const d1 = dartAt('D20'), d2 = dartAt('20');
  const { g, log } = await play('11', [S([], 1.5), S([d1], 1.6), S([d1, d2], 1.6)], { scores: [40, 100] });
  check('Checkout D20 gewinnt, Dart danach zählt nicht', g.state === 'won' && g.winner === 0 && g.turn.length === 1, log.join(' '));
});
await run('12 Bust', async () => {
  const { g, log } = await play('12', [S([], 1.5), ...turn(['T20', '20', '20'])], { scores: [50, 100] });
  check('Bust: Rest bleibt, weitere Darts ignoriert, nächster Spieler', g.players[0].score === 50 && g.cur === 1, log.join(' '));
});
await run('13 Ganzes Spiel', async () => {
  // Ein ganzes Leg 1 gegen 1 von 301: Nico 180, Gegner 171, Nico checkt 121 mit T20 T11 D14
  const steps = [S([], 1.5), ...turn(['T20', 'T20', 'T20']), ...turn(['T19', 'T19', 'T19']), ...turn(['T20', 'T11', 'D14'])];
  const { g, log } = await play('13', steps, { start: 301 });
  check('Ganzes Leg 301: Nico checkt 121 mit T20 T11 D14', g.state === 'won' && g.winner === 0 && g.players[1].score === 130, log.join(' '));
});
const bad = results.filter((r) => !r.ok);
console.log(`\n${results.length - bad.length} von ${results.length} Szenarien ok`);
