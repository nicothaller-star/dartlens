// X01-Spiel (501/301), bis 4 Spieler, Double-Out wählbar
export class X01 {
  constructor({ players, start = 501, doubleOut = true }) {
    this.start = start;
    this.doubleOut = doubleOut;
    this.players = players.map((name) => ({ name, score: start, darts: 0, points: 0, legs: 0 }));
    this.cur = 0;
    this.turn = []; // Würfe dieses Zugs: {value, mult, base, label, x, y}
    this.history = [];
    this.state = 'throw'; // throw | pull (Darts ziehen) | won
    this.bust = false;
    this.winner = null;
  }

  get player() { return this.players[this.cur]; }

  turnSum() { return this.turn.reduce((s, d) => s + d.value, 0); }

  remaining() { return this.player.score - this.turnSum(); }

  // Wurf hinzufügen. Gibt zurück, ob der Zug vorbei ist.
  add(hit) {
    if (this.state !== 'throw') return;
    this.turn.push(hit);
    this.evaluate();
  }

  // Einen Wurf im laufenden Zug korrigieren
  replace(i, hit) {
    if (i < 0 || i >= this.turn.length) return;
    this.turn[i] = hit;
    this.state = 'throw';
    this.bust = false;
    this.winner = null;
    const t = this.turn;
    this.turn = [];
    for (const h of t) { if (this.state !== 'throw') break; this.turn.push(h); this.evaluate(); }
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

  undo() {
    if (this.turn.length) {
      this.turn.pop();
      this.state = 'throw';
      this.bust = false;
      this.winner = null;
      return;
    }
    const h = this.history.pop();
    if (!h) return;
    const p = this.players[h.player];
    p.score = h.before;
    p.darts -= h.turn.length;
    p.points -= h.bust ? 0 : h.before - (h.before - h.turn.reduce((s, d) => s + d.value, 0));
    this.cur = h.player;
    this.turn = h.turn.slice(0, -1);
    this.state = 'throw';
    this.bust = false;
  }

  // Zug abschließen (nach dem Ziehen der Darts oder bei Sieg)
  next() {
    const p = this.player;
    while (this.turn.length < 3 && this.state !== 'won' && !this.bust) this.turn.push({ value: 0, mult: 0, base: 0, label: 'Miss' });
    const before = p.score;
    p.darts += this.turn.length;
    if (!this.bust) {
      p.points += this.turnSum();
      p.score -= this.turnSum();
    }
    this.history.push({ player: this.cur, turn: this.turn, before, bust: this.bust });
    if (this.state === 'won') return;
    this.turn = [];
    this.bust = false;
    this.state = 'throw';
    this.cur = (this.cur + 1) % this.players.length;
  }

  average(p) { return p.darts ? ((p.points / p.darts) * 3).toFixed(1) : '0.0'; }
}

// Einfacher Checkout-Vorschlag (bis 170)
const DOUBLES = Array.from({ length: 20 }, (_, i) => ({ v: (i + 1) * 2, l: 'D' + (i + 1) })).concat([{ v: 50, l: 'Bull' }]);
const ALL = [];
for (let b = 20; b >= 1; b--) { ALL.push({ v: b * 3, l: 'T' + b }); }
for (let b = 20; b >= 1; b--) { ALL.push({ v: b, l: String(b) }); }
ALL.push({ v: 25, l: '25' }, { v: 50, l: 'Bull' });
for (let b = 20; b >= 1; b--) ALL.push({ v: b * 2, l: 'D' + b });

export function checkout(rest, darts = 3) {
  if (rest > 170 || rest < 2) return null;
  const pref = ['D20', 'D16', 'D8', 'D18', 'D12', 'D10', 'Bull'];
  const sortD = [...DOUBLES].sort((a, b) => (pref.indexOf(b.l) + 1 || 0) - (pref.indexOf(a.l) + 1 || 0));
  const fav = (l) => { const i = pref.indexOf(l); return i < 0 ? 99 : i; };
  sortD.sort((a, b) => fav(a.l) - fav(b.l));
  for (const d of sortD) if (d.v === rest) return [d.l];
  if (darts >= 2) for (const d of sortD) for (const a of ALL) if (a.v + d.v === rest) return [a.l, d.l];
  if (darts >= 3) for (const d of sortD) for (const a of ALL) for (const b of ALL) if (a.v + b.v + d.v === rest && a.v >= b.v) return [a.l, b.l, d.l];
  return null;
}
