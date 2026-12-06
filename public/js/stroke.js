// Freehand stroke geometry.
// pts is a flat array [x, y, k, x, y, k, …] where k is a width factor (pressure / speed).
//
// The pen is rendered as ONE filled Path2D made of quads + round joints that all share the
// same winding direction, so the non-zero fill rule produces a clean union: smooth edges,
// variable width, and a single uniform opacity (no darker overlaps for translucent pens).

const TAU = Math.PI * 2;

function quad(p, ax, ay, bx, by, cx, cy, dx, dy) {
  const area = ax * by - bx * ay + (bx * cy - cx * by) + (cx * dy - dx * cy) + (dx * ay - ax * dy);
  p.moveTo(ax, ay);
  if (area >= 0) { p.lineTo(bx, by); p.lineTo(cx, cy); p.lineTo(dx, dy); }
  else { p.lineTo(dx, dy); p.lineTo(cx, cy); p.lineTo(bx, by); }
  p.closePath();
}
function disc(p, x, y, r) { p.moveTo(x + r, y); p.arc(x, y, r, 0, TAU); p.closePath(); }

export function buildStroke(pts, size) {
  const n = (pts.length / 3) | 0;
  const path = new Path2D();
  const R = size / 2;
  if (n < 1) return path;
  if (n === 1) { disc(path, pts[0], pts[1], Math.max(R * pts[2], 0.4)); return path; }

  // 1) smooth the polyline with quadratic curves through segment midpoints
  const X = [pts[0]], Y = [pts[1]], K = [pts[2]];
  if (n === 2) { X.push(pts[3]); Y.push(pts[4]); K.push(pts[5]); }
  else {
    let ax = pts[0], ay = pts[1], ak = pts[2];
    for (let i = 1; i < n - 1; i++) {
      const cx = pts[i * 3], cy = pts[i * 3 + 1];
      let bx, by, bk;
      if (i === n - 2) { bx = pts[(n - 1) * 3]; by = pts[(n - 1) * 3 + 1]; bk = pts[(n - 1) * 3 + 2]; }
      else { bx = (cx + pts[(i + 1) * 3]) / 2; by = (cy + pts[(i + 1) * 3 + 1]) / 2; bk = (pts[i * 3 + 2] + pts[(i + 1) * 3 + 2]) / 2; }
      const len = Math.hypot(bx - ax, by - ay);
      const steps = Math.max(1, Math.min(6, Math.ceil(len / 1.6)));
      for (let s = 1; s <= steps; s++) {
        const t = s / steps, u = 1 - t;
        X.push(u * u * ax + 2 * u * t * cx + t * t * bx);
        Y.push(u * u * ay + 2 * u * t * cy + t * t * by);
        K.push(ak + (bk - ak) * t);
      }
      ax = bx; ay = by; ak = bk;
    }
  }
  const m = X.length;

  // 2) radius per sample, with a gentle taper at both ends
  const D = new Float32Array(m);
  for (let i = 1; i < m; i++) D[i] = D[i - 1] + Math.hypot(X[i] - X[i - 1], Y[i] - Y[i - 1]);
  const total = D[m - 1], tl = Math.max(size * 1.6, 1);
  const Rr = new Float32Array(m);
  for (let i = 0; i < m; i++) {
    const a = Math.min(D[i] / tl, 1), b = Math.min((total - D[i]) / tl, 1);
    Rr[i] = Math.max(R * K[i] * (0.55 + 0.45 * Math.min(a, b)), 0.3);
  }

  // 3) offset outline
  const LX = new Float32Array(m), LY = new Float32Array(m), RX = new Float32Array(m), RY = new Float32Array(m);
  let nx = 0, ny = 1, pa = 0;
  for (let i = 0; i < m; i++) {
    const i0 = i === 0 ? 0 : i - 1, i1 = i === m - 1 ? m - 1 : i + 1;
    let tx = X[i1] - X[i0], ty = Y[i1] - Y[i0];
    const tlen = Math.hypot(tx, ty);
    if (tlen > 1e-6) { tx /= tlen; ty /= tlen; nx = -ty; ny = tx; }
    LX[i] = X[i] + nx * Rr[i]; LY[i] = Y[i] + ny * Rr[i];
    RX[i] = X[i] - nx * Rr[i]; RY[i] = Y[i] - ny * Rr[i];
    const ang = Math.atan2(ty, tx);
    if (i && tlen > 1e-6) {
      let da = Math.abs(ang - pa);
      if (da > Math.PI) da = TAU - da;
      if (da > 0.45) disc(path, X[i], Y[i], Rr[i]); // round the sharp corners
    }
    if (tlen > 1e-6) pa = ang;
  }
  for (let i = 0; i < m - 1; i++) quad(path, LX[i], LY[i], LX[i + 1], LY[i + 1], RX[i + 1], RY[i + 1], RX[i], RY[i]);
  disc(path, X[0], Y[0], Rr[0]);
  disc(path, X[m - 1], Y[m - 1], Rr[m - 1]);
  return path;
}

/** Highlighter: a smooth centre-line, stroked with a wide round pen at draw time. */
export function buildMarker(pts) {
  const n = (pts.length / 3) | 0;
  const p = new Path2D();
  if (n < 1) return p;
  p.moveTo(pts[0], pts[1]);
  if (n === 1) { p.lineTo(pts[0] + 0.01, pts[1]); return p; }
  if (n === 2) { p.lineTo(pts[3], pts[4]); return p; }
  for (let i = 1; i < n - 1; i++) {
    const cx = pts[i * 3], cy = pts[i * 3 + 1];
    const ex = (cx + pts[(i + 1) * 3]) / 2, ey = (cy + pts[(i + 1) * 3 + 1]) / 2;
    p.quadraticCurveTo(cx, cy, i === n - 2 ? pts[(n - 1) * 3] : ex, i === n - 2 ? pts[(n - 1) * 3 + 1] : ey);
  }
  return p;
}

/** bounding box of flat pts */
export function ptsBounds(pts) {
  let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
  for (let i = 0; i < pts.length; i += 3) {
    if (pts[i] < x1) x1 = pts[i]; if (pts[i] > x2) x2 = pts[i];
    if (pts[i + 1] < y1) y1 = pts[i + 1]; if (pts[i + 1] > y2) y2 = pts[i + 1];
  }
  return { x1, y1, x2, y2 };
}
