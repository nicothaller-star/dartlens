// Homographie (3x3, zeilenweise als Array mit 9 Werten)

function solve(A, b) {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    [M[c], M[p]] = [M[p], M[c]];
    const d = M[c][c];
    if (Math.abs(d) < 1e-12) throw new Error('Punkte liegen ungünstig');
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = M[r][c] / d;
      for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
    }
  }
  return M.map((row, i) => row[n] / row[i]);
}

// Homographie, die src[i] auf dst[i] abbildet (genau 4 Punkte, oder mehr per kleinste Quadrate)
export function fromPoints(src, dst) {
  const A = [];
  const b = [];
  for (let i = 0; i < src.length; i++) {
    const { x, y } = src[i];
    const { x: u, y: v } = dst[i];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]);
    b.push(u);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]);
    b.push(v);
  }
  let h;
  if (A.length === 8) h = solve(A, b);
  else {
    const AtA = Array.from({ length: 8 }, (_, i) => Array.from({ length: 8 }, (_, j) => A.reduce((s, r) => s + r[i] * r[j], 0)));
    const Atb = Array.from({ length: 8 }, (_, i) => A.reduce((s, r, k) => s + r[i] * b[k], 0));
    h = solve(AtA, Atb);
  }
  return [...h, 1];
}

export function apply(H, x, y) {
  const w = H[6] * x + H[7] * y + H[8];
  return { x: (H[0] * x + H[1] * y + H[2]) / w, y: (H[3] * x + H[4] * y + H[5]) / w };
}

export function invert(H) {
  const [a, b, c, d, e, f, g, h, i] = H;
  const A = e * i - f * h, B = -(d * i - f * g), C = d * h - e * g;
  const det = a * A + b * B + c * C;
  const inv = [A, -(b * i - c * h), b * f - c * e, B, a * i - c * g, -(a * f - c * d), C, -(a * h - b * g), a * e - b * d];
  return inv.map((v) => v / det);
}

// Schätzt die Kameraposition (in mm, Scheibe = Ebene z=0) aus der Homographie Scheibe->Bild.
// f = Brennweite in Pixeln (geschätzt), cx/cy = Bildmitte.
export function cameraPosition(Hb2i, f, cx, cy) {
  const H = Hb2i;
  // B = K^-1 H
  const col = (j) => [(H[j] - cx * H[6 + j]) / f, (H[3 + j] - cy * H[6 + j]) / f, H[6 + j]];
  const b1 = col(0), b2 = col(1), b3 = col(2);
  const n1 = Math.hypot(...b1), n2 = Math.hypot(...b2);
  let lam = 2 / (n1 + n2);
  if (b3[2] * lam < 0) lam = -lam; // Scheibe muss vor der Kamera liegen
  const r1 = b1.map((v) => v * lam), r2 = b2.map((v) => v * lam), t = b3.map((v) => v * lam);
  const r3 = [r1[1] * r2[2] - r1[2] * r2[1], r1[2] * r2[0] - r1[0] * r2[2], r1[0] * r2[1] - r1[1] * r2[0]];
  // C = -R^T t, R = [r1 r2 r3] als Spalten
  const C = [
    -(r1[0] * t[0] + r1[1] * t[1] + r1[2] * t[2]),
    -(r2[0] * t[0] + r2[1] * t[1] + r2[2] * t[2]),
    -(r3[0] * t[0] + r3[1] * t[1] + r3[2] * t[2]),
  ];
  return { x: C[0], y: C[1], z: C[2] };
}

// Homographie aus vielen Punktpaaren (normalisiert, kleinste Quadrate). Robuster als fromPoints bei vielen Punkten.
export function fitHomography(src, dst) {
  const norm = (pts) => {
    let mx = 0, my = 0;
    for (const p of pts) { mx += p.x; my += p.y; }
    mx /= pts.length; my /= pts.length;
    let d = 0;
    for (const p of pts) d += Math.hypot(p.x - mx, p.y - my);
    const s = Math.SQRT2 / (d / pts.length || 1);
    return { T: [s, 0, -s * mx, 0, s, -s * my, 0, 0, 1], P: pts.map((p) => ({ x: (p.x - mx) * s, y: (p.y - my) * s })) };
  };
  const a = norm(src), b = norm(dst);
  const Hn = fromPoints(a.P, b.P);
  // H = Tb^-1 * Hn * Ta
  return mul(mul(invert(b.T), Hn), a.T).map((v, i, arr) => v / arr[8]);
}

export function mul(A, B) {
  const C = new Array(9).fill(0);
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) for (let k = 0; k < 3; k++) C[r * 3 + c] += A[r * 3 + k] * B[k * 3 + c];
  return C;
}

// Brennweite (Pixel) aus der Abbildung Scheibe -> Bild schätzen (Bildmitte cx/cy bekannt).
// Nutzt, dass die Scheiben-Achsen im Raum senkrecht und gleich lang sind. Wichtig bei Zoom,
// weil sich die Brennweite dann ändert. Gibt null zurück, wenn es nicht lösbar ist.
export function estimateFocal(Hb2i, cx, cy) {
  const H = Hb2i;
  const a1 = H[0] - cx * H[6], b1 = H[3] - cy * H[6], c1 = H[6];
  const a2 = H[1] - cx * H[7], b2 = H[4] - cy * H[7], c2 = H[7];
  const A1 = a1 * a2 + b1 * b2, C1 = c1 * c2;
  const A2 = a1 * a1 + b1 * b1 - a2 * a2 - b2 * b2, C2 = c1 * c1 - c2 * c2;
  const den = A1 * A1 + A2 * A2;
  if (!(den > 0)) return null;
  const w = -(A1 * C1 + A2 * C2) / den;
  if (!(w > 0)) return null;
  return 1 / Math.sqrt(w);
}
