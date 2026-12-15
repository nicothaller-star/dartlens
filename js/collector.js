// Sammelt die Meldungen der Kameras zu einem Dart und entscheidet, wann gezogen wurde.
// Ohne Bildschirm-Code, damit es auch im Test läuft.
import { fuse } from './detector.js';
import { scoreAt } from './board.js';

export class Collector {
  constructor({ onHit, onTakeout, running, now = () => Date.now(), wait = 1500, timers = { set: (fn, ms) => setTimeout(fn, ms), clear: (t) => clearTimeout(t) } }) {
    Object.assign(this, { onHit, onTakeout, running, now, wait, timers });
    this.pending = null;
    this.lastTakeout = -1e9;
  }

  dart(camId, ev) {
    if (this.pending && this.pending.evs.has(camId)) this.resolve();
    if (!this.pending) this.pending = { evs: new Map(), timer: this.timers.set(() => this.resolve(), this.wait) };
    this.pending.evs.set(camId, ev);
    if (this.pending.evs.size >= this.running()) this.resolve();
  }

  resolve() {
    const p = this.pending;
    if (!p) return;
    this.timers.clear(p.timer);
    this.pending = null;
    const evs = [...p.evs.values()];
    const hit = fuse(evs);
    if (!hit) return;
    this.onHit({ ...scoreAt(hit.x, hit.y), x: hit.x, y: hit.y, cam: true, method: hit.method }, evs);
  }

  takeout() {
    // Beide Kameras melden das Ziehen: nur einmal zählen
    if (this.now() - this.lastTakeout < 2500) return;
    this.lastTakeout = this.now();
    this.resolve(); // offene Dart-Meldung vorher noch auswerten
    this.onTakeout();
  }
}
