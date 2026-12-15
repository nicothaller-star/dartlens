// X01-Spiel (501/301), bis 4 Spieler, Double-Out wählbar
export class X01 {
  constructor({ players, start = 501, doubleOut = true }) {
    this.start = start;
    this.doubleOut = doubleOut;
    this.players = players.map((name) => ({ name, score: start, darts: 0, points: 0, legs: 0 }));
    this.cur = 0;
    this.turn = []; // Würfe dieses Zugs: {value, mult, base, label, x, y}
    this.history = []; // abgeschlossene Züge
    this.state = 'throw'; // throw | pull (Darts ziehen) | won
    this.bust = false;
    this.winner = null;
  }

  get player() { return this.players[this.cur]; }

  turnSum(t = this.turn) { return t.reduce((s, d) => s + d.value, 0); }

  remaining() { return this.state === 'won' ? 0 : this.player.score - this.turnSum(); }

  // Wurf hinzufügen
  add(hit) {
    if (this.state !== 'throw') return false;
    this.turn.push(hit);
    this.evaluate();
    if (this.state === 'won') this.book();
    return true;
  }

  // Einen Wurf im laufenden Zug korrigieren. Die Würfe danach werden neu bewertet.
  replace(i, hit) {
    if (i < 0 || i >= this.turn.length) return;
    if (this.state === 'won') this.unbook(this.history.pop());
    const t = this.turn.slice();
    t[i] = hit;
    this.turn = [];
    this.state = 'throw';
    this.bust = false;
    this.winner = null;
    for (const h of t) { if (this.state !== 'throw') break; this.turn.push(h); this.evaluate(); }
    if (this.state === 'won') this.book();
  }

  evaluate() {
    const rest = this.remaining();
    const last = this.turn[this.turn.length - 1];
    if (rest < 0 || (this.doubleOut && rest === 1)) { this.bust = true; this.state = 'pull'; return; }
    if (rest === 0) {
      if (this.doubleOut && last.mult !== 2) { this.bust = true; this.state = 'pull'; return; }
      this.state = 'won';
      this.winner = this.cur;
      return;
    }
    if (this.turn.length >= 3) this.state = 'pull';
  }

  // Zug in die Statistik übernehmen
  book() {
    const p = this.player;
    const before = p.score;
    p.darts += this.turn.length;
    if (!this.bust) { p.points += this.turnSum(); p.score -= this.turnSum(); }
    if (this.state === 'won') p.legs++;
    this.history.push({ player: this.cur, turn: this.turn.slice(), before, bust: this.bust, won: this.state === 'won' });
  }

  unbook(h) {
    if (!h) return;
    const p = this.players[h.player];
    p.score = h.before;
    p.darts -= h.turn.length;
    if (!h.bust) p.points -= this.turnSum(h.turn);
    if (h.won) p.legs--;
  }

  // Letzten Wurf zurücknehmen, auch über Zuggrenzen und nach dem Sieg
  undo() {
    if (this.state === 'won') {
      this.unbook(this.history.pop());
      this.turn.pop();
      this.state = 'throw';
      this.winner = null;
      return;
    }
    if (this.turn.length) {
      this.turn.pop();
      this.state = 'throw';
      this.bust = false;
      return;
    }
    const h = this.history.pop();
    if (!h) return;
    this.unbook(h);
    this.cur = h.player;
    this.turn = h.turn.filter((d) => !d.auto);
    this.turn.pop();
    this.state = 'throw';
    this.bust = false;
  }

  // Zug abschließen (nach dem Ziehen der Darts). Nicht geworfene Darts zählen als Miss.
  next() {
    if (this.state === 'won') return;
    while (this.turn.length < 3 && !this.bust) this.turn.push({ value: 0, mult: 0, base: 0, label: 'Miss', auto: true });
    this.book();
    this.turn = [];
    this.bust = false;
    this.state = 'throw';
    this.cur = (this.cur + 1) % this.players.length;
  }

  average(p) { return p.darts ? ((p.points / p.darts) * 3).toFixed(1) : '0.0'; }
}

// Checkout-Vorschlag: sucht den Weg mit den wenigsten Darts und den beliebtesten Zielen
// (Treble 20/19/18 zum Stellen, am Ende D16, D20, D8 bevorzugt, Bull nur wenn nötig).
const SETUP = [];
for (let b = 20; b >= 1; b--) SETUP.push({ v: b * 3, l: 'T' + b, c: (20 - b) * 1 });
for (let b = 20; b >= 1; b--) SETUP.push({ v: b, l: String(b), c: 3 + (20 - b) * 0.5 });
SETUP.push({ v: 25, l: '25', c: 9 }, { v: 50, l: 'Bull', c: 12 });
for (let b = 20; b >= 1; b--) SETUP.push({ v: b * 2, l: 'D' + b, c: 8 + (20 - b) * 0.5 });
const DRANK = { 16: 0, 20: 0, 8: 1, 18: 2, 12: 2, 10: 2, 4: 3, 2: 3, 6: 3, 14: 3, 32: 6 };
const FINISH = Array.from({ length: 20 }, (_, i) => ({ v: (i + 1) * 2, l: 'D' + (i + 1), c: (DRANK[i + 1] ?? 4) * 5 })).concat([{ v: 50, l: 'Bull', c: 20 }]);

export function checkout(rest, darts = 3, doubleOut = true) {
  const fin = doubleOut ? FINISH : SETUP.map((s) => ({ ...s, c: s.c * 0.5 }));
  if (rest < (doubleOut ? 2 : 1) || rest > (doubleOut ? 170 : 180)) return null;
  for (let n = 1; n <= darts; n++) {
    let best = null;
    const tryRoute = (route, cost) => { if (!best || cost < best.cost) best = { route, cost }; };
    for (const f of fin) {
      if (n === 1) { if (f.v === rest) tryRoute([f.l], f.c); continue; }
      const need = rest - f.v;
      if (need <= 0) continue;
      if (n === 2) { for (const a of SETUP) if (a.v === need) tryRoute([a.l, f.l], a.c + f.c); continue; }
      for (const a of SETUP) for (const b of SETUP) if (a.v + b.v === need && a.v >= b.v) tryRoute([a.l, b.l, f.l], a.c + b.c + f.c);
    }
    if (best) return best.route;
  }
  return null;
}
