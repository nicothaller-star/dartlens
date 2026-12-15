// Dartscheiben-Geometrie in Millimetern. Koordinaten: x nach rechts, y nach oben, Mitte = Bull.
export const R = {
  bullIn: 6.35,
  bullOut: 15.9,
  tripleIn: 99,
  tripleOut: 107,
  doubleIn: 162,
  doubleOut: 170,
};

// Felder im Uhrzeigersinn, oben beginnend
export const SEGMENTS = [20, 1, 18, 4, 13, 6, 10, 15, 2, 17, 3, 19, 7, 16, 8, 11, 14, 9, 12, 5];

// Kalibrierpunkte: äußerer Rand des Doppelrings in der Mitte von 20, 6, 3, 11
export const CALIB = [
  { label: '20', x: 0, y: R.doubleOut },
  { label: '6', x: R.doubleOut, y: 0 },
  { label: '3', x: 0, y: -R.doubleOut },
  { label: '11', x: -R.doubleOut, y: 0 },
];

// Punktzahl für einen Treffer an (x, y) in mm
export function scoreAt(x, y) {
  const r = Math.hypot(x, y);
  if (r <= R.bullIn) return { value: 50, mult: 2, base: 25, label: 'Bull' };
  if (r <= R.bullOut) return { value: 25, mult: 1, base: 25, label: '25' };
  if (r > R.doubleOut) return { value: 0, mult: 0, base: 0, label: 'Miss' };
  let deg = (Math.atan2(x, y) * 180) / Math.PI; // 0 = oben, im Uhrzeigersinn
  if (deg < 0) deg += 360;
  const base = SEGMENTS[Math.floor(((deg + 9) % 360) / 18)];
  if (r >= R.tripleIn && r <= R.tripleOut) return { value: base * 3, mult: 3, base, label: 'T' + base };
  if (r >= R.doubleIn) return { value: base * 2, mult: 2, base, label: 'D' + base };
  return { value: base, mult: 1, base, label: String(base) };
}

// Mittelpunkt eines Feldes (für Bots und Tests)
export function fieldCenter(base, mult) {
  if (base === 25) return { x: 0, y: mult === 2 ? 0 : (R.bullIn + R.bullOut) / 2 };
  const i = SEGMENTS.indexOf(base);
  const a = (i * 18 * Math.PI) / 180;
  const r = mult === 3 ? (R.tripleIn + R.tripleOut) / 2 : mult === 2 ? (R.doubleIn + R.doubleOut) / 2 : 135;
  return { x: r * Math.sin(a), y: r * Math.cos(a) };
}
