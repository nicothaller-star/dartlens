// Rechnet im Hintergrund: Einmessen, Nachführen und Dart-Erkennung.
// So bleibt das Kamerabild auf dem Handy flüssig, auch wenn gerade viel gerechnet wird.
import { Detector } from './detector.js?v=4';
import { autoCalibrate, refine } from './autocal.js?v=4';

let det = null;

export function handle(m) {
  switch (m.type) {
    case 'auto': {
      let r;
      try { r = autoCalibrate(m.img); } catch (e) { r = { ok: false, why: e.message }; }
      return { type: 'auto', id: m.id, r: strip(r) };
    }
    case 'refine': {
      let r = null;
      try { r = refine(m.img, m.H, m.ranges, m.wire ?? 0); } catch { /* egal */ }
      return { type: 'refine', id: m.id, r: r && strip(r) };
    }
    case 'det': det = new Detector(m.opt); return null;
    case 'setH': det?.setH(m.Hi2b, m.optik); return null;
    case 'sens': det?.setSensitivity(m.value); return null;
    case 'reset': det?.reset(); return null;
    case 'frame': {
      if (!det || det.w !== m.w || det.h !== m.h) return { type: 'frame', ev: null };
      const ev = det.feed(m.data);
      const out = { type: 'frame', ev, state: det.state, change: det.lastChange ?? 0 };
      if (ev?.type === 'dart' && det.lastMask) out.mask = { m: det.lastMask, roi: det.roi, w: det.w, h: det.h };
      return out;
    }
  }
  return null;
}

// Nur das Nötige zurückschicken (Funktionen lassen sich nicht übertragen)
function strip(r) {
  return { ok: r.ok, why: r.why, H: r.H, w: r.w, used: r.used, total: r.total, err: r.err, points: r.points?.map((p) => ({ x: p.x, y: p.y })) };
}

if (typeof self !== 'undefined' && typeof window === 'undefined') {
  self.onmessage = (e) => {
    const out = handle(e.data);
    if (out) self.postMessage(out);
  };
}
