// Dartscheibe als SVG. Koordinaten in mm, Mitte 0/0, y nach oben (SVG: y gespiegelt).
import { R, SEGMENTS } from './board.js';

const C = { black: '#1b1b1b', cream: '#efe3c4', red: '#d23a2f', green: '#1f8a4c', wire: '#c9c9c9' };

function wedge(r1, r2, a1, a2) {
  const p = (r, a) => `${(r * Math.sin(a)).toFixed(2)} ${(-r * Math.cos(a)).toFixed(2)}`;
  return `M${p(r1, a1)} L${p(r2, a1)} A${r2} ${r2} 0 0 1 ${p(r2, a2)} L${p(r1, a2)} A${r1} ${r1} 0 0 0 ${p(r1, a1)}Z`;
}

export function boardSVG() {
  let s = `<svg class="board" viewBox="-228 -228 456 456" xmlns="http://www.w3.org/2000/svg">`;
  s += `<circle r="226" fill="#111"/>`;
  for (let i = 0; i < 20; i++) {
    const a1 = ((i * 18 - 9) * Math.PI) / 180, a2 = ((i * 18 + 9) * Math.PI) / 180;
    const dark = i % 2 === 0;
    s += `<path d="${wedge(R.bullOut, R.tripleIn, a1, a2)}" fill="${dark ? C.black : C.cream}"/>`;
    s += `<path d="${wedge(R.tripleIn, R.tripleOut, a1, a2)}" fill="${dark ? C.red : C.green}"/>`;
    s += `<path d="${wedge(R.tripleOut, R.doubleIn, a1, a2)}" fill="${dark ? C.black : C.cream}"/>`;
    s += `<path d="${wedge(R.doubleIn, R.doubleOut, a1, a2)}" fill="${dark ? C.red : C.green}"/>`;
    const a = (i * 18 * Math.PI) / 180;
    s += `<text x="${(196 * Math.sin(a)).toFixed(1)}" y="${(-196 * Math.cos(a) + 7).toFixed(1)}" class="num">${SEGMENTS[i]}</text>`;
  }
  s += `<circle r="${R.bullOut}" fill="${C.green}"/><circle r="${R.bullIn}" fill="${C.red}"/>`;
  for (const r of [R.bullIn, R.bullOut, R.tripleIn, R.tripleOut, R.doubleIn, R.doubleOut])
    s += `<circle r="${r}" fill="none" stroke="${C.wire}" stroke-width="0.7"/>`;
  for (let i = 0; i < 20; i++) {
    const a = ((i * 18 - 9) * Math.PI) / 180;
    s += `<line x1="${(R.bullOut * Math.sin(a)).toFixed(2)}" y1="${(-R.bullOut * Math.cos(a)).toFixed(2)}" x2="${(R.doubleOut * Math.sin(a)).toFixed(2)}" y2="${(-R.doubleOut * Math.cos(a)).toFixed(2)}" stroke="${C.wire}" stroke-width="0.7"/>`;
  }
  s += `<g class="lines"></g><g class="marks"></g></svg>`;
  return s;
}

// Klick auf das SVG in Scheiben-mm umrechnen
export function svgPoint(svg, ev) {
  const pt = svg.createSVGPoint();
  pt.x = ev.clientX;
  pt.y = ev.clientY;
  const p = pt.matrixTransform(svg.getScreenCTM().inverse());
  return { x: p.x, y: -p.y };
}

export function drawMarks(svg, darts, selected = -1) {
  const g = svg.querySelector('.marks');
  g.innerHTML = darts
    .map((d, i) => (d && d.x != null
      ? `<g transform="translate(${d.x.toFixed(1)} ${(-d.y).toFixed(1)})" class="mark${i === selected ? ' sel' : ''}"><circle r="7"/><text y="3.5">${i + 1}</text></g>`
      : ''))
    .join('');
}

// Die Linien der Kameras für den letzten Dart zeigen (jede Kamera sieht den Pfeil als Linie durch die Spitze)
const LC = ['#00e5ff', '#ff4fd8', '#9dff4f'];
export function drawLines(svg, lines, hit) {
  const g = svg.querySelector('.lines');
  if (!lines || !hit) { g.innerHTML = ''; return; }
  g.innerHTML = lines.map((l, i) => {
    const a = { x: hit.x - l.dir.x * 25, y: hit.y - l.dir.y * 25 }, b = { x: hit.x + l.dir.x * 140, y: hit.y + l.dir.y * 140 };
    return `<line x1="${a.x.toFixed(1)}" y1="${(-a.y).toFixed(1)}" x2="${b.x.toFixed(1)}" y2="${(-b.y).toFixed(1)}" stroke="${LC[i % 3]}" stroke-width="1.6" stroke-linecap="round" opacity=".9"/>`;
  }).join('');
}
