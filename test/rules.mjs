// Regel-Tests für 1 gegen 1 (und mehr). Aufruf: node test/rules.mjs
import { X01, checkout } from '../js/game.js';
let pass = 0, fail = 0;
const ok = (cond, name, extra = '') => { if (cond) pass++; else { fail++; console.log('FEHLER:', name, extra); } };
const H = (label) => {
  if (label === 'Miss') return { value: 0, mult: 0, base: 0, label };
  if (label === 'Bull') return { value: 50, mult: 2, base: 25, label };
  if (label === '25') return { value: 25, mult: 1, base: 25, label };
  const m = label[0] === 'T' ? 3 : label[0] === 'D' ? 2 : 1, b = +(m > 1 ? label.slice(1) : label);
  return { value: b * m, mult: m, base: b, label };
};
const throwT = (g, ...ls) => { for (const l of ls) g.add(H(l)); };
const game = (o = {}) => new X01({ players: ['Nico', 'Gegner'], ...o });

// 1. Normale Züge und Wechsel
{ const g = game(); throwT(g, 'T20', 'T20', 'T20'); ok(g.state === 'pull' && g.turnSum() === 180, '180 erkannt'); g.next();
  ok(g.players[0].score === 321 && g.cur === 1, '180 gebucht, Gegner dran'); ok(g.average(g.players[0]) === '180.0', 'Average 180');
  throwT(g, '20', '1', '5'); g.next(); ok(g.players[1].score === 475 && g.cur === 0, 'Gegner 26'); }
// 2. Nur 2 Darts, dann gezogen -> Miss
{ const g = game(); throwT(g, '20', '20'); ok(g.state === 'throw', 'nach 2 Darts noch werfen'); g.next();
  ok(g.players[0].darts === 3 && g.players[0].score === 461, '2 Darts + Miss = 3 Darts, 40 Punkte'); }
// 3. Gar nicht geworfen und gezogen (0 Darts) -> 3 Miss
{ const g = game(); g.next(); ok(g.players[0].darts === 3 && g.players[0].score === 501, '3x Miss'); }
// 4. Bust: überworfen
{ const g = game({ start: 101 }); throwT(g, 'T20', 'T20'); ok(g.bust && g.state === 'pull', 'überworfen = Bust'); ok(g.turn.length === 2, 'Zug endet sofort');
  throwT(g, 'T20'); ok(g.turn.length === 2, 'nach Bust keine Würfe mehr'); g.next(); ok(g.players[0].score === 101 && g.players[0].darts === 2, 'Bust: Punkte bleiben, 2 Darts gezählt'); }
// 5. Bust: Rest 1 bei Double-Out
{ const g = game({ start: 41 }); throwT(g, 'D20'); ok(g.bust, 'Rest 1 = Bust'); }
// 6. Bust: auf 0 ohne Doppel
{ const g = game({ start: 60 }); throwT(g, 'T20'); ok(g.bust, '0 mit Treble = Bust'); }
{ const g = game({ start: 20 }); throwT(g, '20'); ok(g.bust, '0 mit Single = Bust'); }
// 7. Checkout mit Doppel und Bull, Sieg mit 1., 2., 3. Dart
{ const g = game({ start: 40 }); throwT(g, 'D20'); ok(g.state === 'won' && g.winner === 0, 'Sieg mit 1. Dart'); ok(g.players[0].score === 0 && g.players[0].darts === 1 && g.players[0].legs === 1, 'Sieg gebucht'); }
{ const g = game({ start: 50 }); throwT(g, 'Bull'); ok(g.state === 'won', 'Bull-Finish'); }
{ const g = game({ start: 100 }); throwT(g, 'T20', 'D20'); ok(g.state === 'won' && g.players[0].darts === 2, 'Sieg mit 2. Dart'); }
{ const g = game({ start: 170 }); throwT(g, 'T20', 'T20', 'Bull'); ok(g.state === 'won', '170 Big Fish'); throwT(g, '20'); ok(g.turn.length === 3, 'nach Sieg keine Würfe'); }
{ const g = game({ start: 32 }); g.next(); throwT(g, 'D16'); ok(g.state === 'won' && g.winner === 1, 'Gegner gewinnt'); }
// 8. Rückgängig im Zug
{ const g = game(); throwT(g, 'T20', '5'); g.undo(); ok(g.turn.length === 1 && g.remaining() === 441, 'Undo im Zug'); }
// 9. Rückgängig über Zuggrenze (3 echte Darts)
{ const g = game(); throwT(g, 'T20', 'T20', 'T20'); g.next(); g.undo(); ok(g.cur === 0 && g.players[0].score === 501 && g.turn.length === 2 && g.players[0].darts === 0, 'Undo über Zuggrenze', JSON.stringify(g.players[0])); }
// 10. Rückgängig nach gezogen mit 1 echtem Dart (2 Auto-Miss)
{ const g = game(); throwT(g, '20'); g.next(); g.undo(); ok(g.cur === 0 && g.turn.length === 0 && g.players[0].score === 501, 'Undo entfernt Auto-Miss und echten Dart'); }
// 11. Rückgängig nach Bust
{ const g = game({ start: 101 }); throwT(g, 'T20', 'T20'); g.undo(); ok(!g.bust && g.state === 'throw' && g.remaining() === 41, 'Undo nach Bust'); }
// 12. Rückgängig nach Sieg
{ const g = game({ start: 40 }); throwT(g, 'D20'); g.undo(); ok(g.state === 'throw' && g.players[0].score === 40 && g.players[0].legs === 0 && g.players[0].darts === 0, 'Undo nach Sieg'); }
// 13. Korrektur: falsch erkannt
{ const g = game(); throwT(g, '1', 'T20', 'T20'); g.replace(0, H('T20')); ok(g.turnSum() === 180 && g.state === 'pull', 'Korrektur 1 -> T20'); }
{ const g = game({ start: 101 }); throwT(g, 'T20', 'T20'); g.replace(1, H('20')); ok(!g.bust && g.state === 'throw' && g.remaining() === 21, 'Korrektur hebt Bust auf'); }
{ const g = game({ start: 100 }); throwT(g, 'T20', '20'); g.replace(1, H('D20')); ok(g.state === 'won' && g.players[0].legs === 1, 'Korrektur führt zum Sieg'); }
{ const g = game({ start: 100 }); throwT(g, 'T20', 'D20'); g.replace(1, H('20')); ok(g.state === 'throw' && g.players[0].legs === 0 && g.players[0].score === 100, 'Korrektur nimmt Sieg zurück'); }
{ const g = game({ start: 60 }); throwT(g, '20', '20', '5'); g.replace(0, H('T20')); ok(g.bust && g.turn.length === 1, 'Korrektur macht Bust, spätere Darts fallen weg'); }
// 14. Miss
{ const g = game(); throwT(g, 'Miss', 'Miss', 'Miss'); ok(g.state === 'pull' && g.turnSum() === 0, '3x Miss = No score'); }
// 15. Single-Out
{ const g = game({ start: 301, doubleOut: false }); g.players[0].score = 20; throwT(g, '20'); ok(g.state === 'won', 'Single-Out mit Single'); }
{ const g = game({ start: 301, doubleOut: false }); g.players[0].score = 1; throwT(g, '1'); ok(g.state === 'won', 'Single-Out Rest 1 erlaubt'); }
// 16. Ganze Partie 1 gegen 1 (zufällig) bis zum Sieg, mit Plausibilitätsprüfungen
let seed = 3; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
const ALL = ['Miss', '25', 'Bull', ...Array.from({ length: 20 }, (_, i) => [String(i + 1), 'D' + (i + 1), 'T' + (i + 1)]).flat()];
let games = 0, legs = [0, 0];
for (let n = 0; n < 300; n++) {
  const g = game({ start: rnd() < 0.5 ? 501 : 301, doubleOut: rnd() < 0.85 });
  let guard = 0;
  while (g.state !== 'won' && guard++ < 600) {
    const r = rnd();
    if (r < 0.04 && g.turn.length < 3) g.undo();
    else if (r < 0.07 && g.turn.length) g.replace(Math.floor(rnd() * g.turn.length), H(ALL[Math.floor(rnd() * ALL.length)]));
    else if (g.state === 'pull' || (r < 0.1)) g.next();
    else {
      // Spieler zielt auf Checkout, wenn möglich
      const co = checkout(g.remaining(), 3 - g.turn.length, g.doubleOut);
      const l = co && rnd() < 0.5 ? co[0] : ALL[Math.floor(rnd() * ALL.length)];
      g.add(H(l));
    }
    for (const p of g.players) ok(p.score >= 0 && p.score <= g.start && p.darts >= 0 && p.points === g.start - p.score, 'Spielstand stimmig', JSON.stringify(p));
    ok(g.remaining() >= 0 || g.bust, 'Rest nie negativ ohne Bust');
  }
  if (g.state === 'won') { games++; legs[g.winner]++; ok(g.players[g.winner].score === 0, 'Sieger hat 0'); }
}
console.log(`Zufallsspiele: ${games} von 300 zu Ende gespielt (Siege ${legs.join(':')})`);
// 17. Checkout-Vorschläge 2..170: Summe stimmt, letzter Dart Doppel/Bull, Bogey-Zahlen ohne Weg
const BOGEY = [169, 168, 166, 165, 163, 162, 159];
for (let r = 2; r <= 170; r++) {
  const co = checkout(r, 3);
  if (BOGEY.includes(r)) { ok(co === null, 'Bogey ' + r); continue; }
  ok(co && co.reduce((s, l) => s + H(l).value, 0) === r && H(co[co.length - 1]).mult === 2, 'Checkout ' + r, JSON.stringify(co));
  const c2 = checkout(r, 2), c1 = checkout(r, 1);
  if (c2) ok(c2.length <= 2 && c2.reduce((s, l) => s + H(l).value, 0) === r, 'Checkout 2 Darts ' + r);
  if (c1) ok(c1.length === 1 && H(c1[0]).value === r, 'Checkout 1 Dart ' + r);
}
ok(checkout(1, 3) === null && checkout(171, 3) === null, 'kein Checkout für 1 und 171');
ok(checkout(99, 3).length === 3 && checkout(100, 2).length === 2, '99 braucht 3 Darts, 100 geht mit 2');
console.log(`Regeln: ${pass} Prüfungen ok, ${fail} Fehler`);
