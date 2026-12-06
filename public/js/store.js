// Shared state + object model (geometry, text layout, hit-testing).
import { clamp } from './util.js';
import { buildStroke, buildMarker } from './stroke.js';

export const bus = {
  h: {},
  on(n, f) { (this.h[n] ||= []).push(f); },
  emit(n, ...a) { for (const f of this.h[n] || []) f(...a); },
};

export const S = {
  room: '',
  objs: new Map(),
  sel: new Set(),
  view: { x: 0, y: 0, z: 1 },
  size: { w: 800, h: 600, dpr: 1 },
  tool: 'pen',
  lock: false,
  style: { c: '#1e1e1e', f: '', s: 4, o: 1, d: 0, rc: 0, fs: 32, ff: 'hand', nb: '#ffec99' },
  me: { id: '', name: '', col: '#5b5bd6' },
  users: new Map(),     // other people: id -> {id,name,col,x,y,tx,ty,seen,trail:[]}
  conn: 'connecting',
  dark: false,
  bgPat: 'dots',
  penOnly: false,
  penSeen: false,
  fontVer: 0,
  zmax: 0, zmin: 0,
  live: new Map(),      // remote in-progress strokes / drafts: key -> obj
  draft: null,          // my in-progress object (stroke or shape)
  eraseSet: new Set(),
  hover: null,          // {x,y} screen px of last pointer (for eraser ring)
  marquee: null,        // {x1,y1,x2,y2} world
  myTrail: [],          // laser trail
  editing: null,        // text edit session
};

/* ───────── ordering ───────── */
let _sorted = null;
export const dirtyOrder = () => { _sorted = null; };
export function sorted() {
  if (!_sorted) _sorted = [...S.objs.values()].sort((a, b) => (a.z || 0) - (b.z || 0) || (a.id < b.id ? -1 : 1));
  return _sorted;
}
export const nextZ = () => ++S.zmax;
export const prevZ = () => --S.zmin;
export function trackZ(o) { if (o.z > S.zmax) S.zmax = o.z; if (o.z < S.zmin) S.zmin = o.z; }

/** strip private render caches (_*) before sending / storing */
export function pub(o) {
  const out = {};
  for (const k in o) if (k[0] !== '_') out[k] = o[k];
  return out;
}

/* ───────── colors ───────── */
export function ink(c) {
  if (!S.dark) return c;
  const l = (c || '').toLowerCase();
  if (l === '#1e1e1e') return '#f1f3f5';
  if (l === '#ffffff' || l === '#fff') return '#1e1e1e';
  return c;
}

/* ───────── fonts / text layout ───────── */
export const FONTS = {
  hand: { label: 'Aa', name: 'Handwritten', css: '"Caveat","Segoe Print","Bradley Hand","Comic Sans MS",cursive', w: 700 },
  sans: { label: 'Aa', name: 'Clean', css: 'Inter,system-ui,-apple-system,"Segoe UI",sans-serif', w: 500 },
  marker: { label: 'Aa', name: 'Marker', css: '"Permanent Marker","Marker Felt",cursive', w: 400 },
  mono: { label: 'Aa', name: 'Code', css: '"JetBrains Mono",ui-monospace,Menlo,Consolas,monospace', w: 500 },
};
export const fontCss = (o, fs = o.fs) => `${(FONTS[o.ff] || FONTS.sans).w} ${fs}px ${(FONTS[o.ff] || FONTS.sans).css}`;

const mctx = document.createElement('canvas').getContext('2d');

export function layout(o) {
  const key = `${o.tx}|${o.fs}|${o.ff}|${o.w || 0}|${o.bg ? 1 : 0}|${S.fontVer}`;
  if (o._lk === key) return o._lay;
  const fs = o.fs || 28, pad = o.bg ? Math.round(fs * 0.55) : 0, lh = fs * 1.25;
  mctx.font = fontCss(o, fs);
  const maxW = o.w ? Math.max(20, o.w - pad * 2) : Infinity;
  const lines = [];
  for (const para of String(o.tx || '').split('\n')) {
    if (maxW === Infinity) { lines.push(para); continue; }
    let line = '';
    for (const word of para.split(' ')) {
      const test = line ? line + ' ' + word : word;
      if (mctx.measureText(test).width <= maxW) { line = test; continue; }
      if (line) lines.push(line);
      line = word;
      while (mctx.measureText(line).width > maxW && line.length > 1) { // break very long words
        let i = line.length - 1;
        while (i > 1 && mctx.measureText(line.slice(0, i)).width > maxW) i--;
        lines.push(line.slice(0, i));
        line = line.slice(i);
      }
    }
    lines.push(line);
  }
  let tw = 0;
  for (const l of lines) tw = Math.max(tw, mctx.measureText(l).width);
  const w = o.w ? o.w : Math.max(tw + pad * 2, fs * 0.5);
  let h = lines.length * lh + pad * 2;
  if (o.bg && o.w) h = Math.max(h, o.w * 0.72);
  o._lay = { lines, w, h, pad, lh, fs };
  o._lk = key;
  return o._lay;
}

/* ───────── boxes ───────── */
export const isLine = (o) => o.t === 'line' || o.t === 'arrow';
export const isShape = (o) => ['rect', 'ellipse', 'tri', 'diamond', 'star', 'hex'].includes(o.t);

/** drawn box: x,y = top-left (unrotated), w,h, r = rotation about centre */
export function box(o) {
  if (o.t === 'text') { const L = layout(o); return { x: o.x, y: o.y, w: L.w, h: L.h, r: o.r || 0 }; }
  if (isLine(o)) return { x: Math.min(o.x, o.x + o.w), y: Math.min(o.y, o.y + o.h), w: Math.abs(o.w), h: Math.abs(o.h), r: 0 };
  return { x: o.x, y: o.y, w: o.w, h: o.h, r: o.r || 0 };
}

export function strokePad(o) {
  if (o.t === 'pen') return o.hl ? o.s * 1.6 : o.s * 0.65;
  if (isShape(o) || isLine(o)) return (o.s || 2) / 2 + (o.t === 'arrow' ? Math.max(8, o.s * 2) : 0);
  return 0;
}

export function corners(b) {
  const cx = b.x + b.w / 2, cy = b.y + b.h / 2, c = Math.cos(b.r), s = Math.sin(b.r);
  return [[-b.w / 2, -b.h / 2], [b.w / 2, -b.h / 2], [b.w / 2, b.h / 2], [-b.w / 2, b.h / 2]]
    .map(([x, y]) => [cx + x * c - y * s, cy + x * s + y * c]);
}

export function aabb(o) {
  const b = box(o), p = strokePad(o);
  if (!b.r) return { x: b.x - p, y: b.y - p, w: b.w + 2 * p, h: b.h + 2 * p };
  const cs = corners(b), xs = cs.map((c) => c[0]), ys = cs.map((c) => c[1]);
  const x = Math.min(...xs) - p, y = Math.min(...ys) - p;
  return { x, y, w: Math.max(...xs) + p - x, h: Math.max(...ys) + p - y };
}

export function unionBox(list) {
  let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
  for (const o of list) {
    const a = aabb(o);
    x1 = Math.min(x1, a.x); y1 = Math.min(y1, a.y); x2 = Math.max(x2, a.x + a.w); y2 = Math.max(y2, a.y + a.h);
  }
  return isFinite(x1) ? { x: x1, y: y1, w: x2 - x1, h: y2 - y1 } : null;
}

export const intersects = (a, b) => a.x <= b.x + b.w && a.x + a.w >= b.x && a.y <= b.y + b.h && a.y + a.h >= b.y;

/* ───────── shape paths (centred at 0,0) ───────── */
export function shapePath(t, w, h, rc) {
  const p = new Path2D(), x = -w / 2, y = -h / 2;
  const poly = (pts) => { pts.forEach(([a, b], i) => (i ? p.lineTo(a, b) : p.moveTo(a, b))); p.closePath(); };
  switch (t) {
    case 'rect':
      if (rc) p.roundRect(x, y, w, h, Math.min(w, h) * 0.22); else p.rect(x, y, w, h);
      break;
    case 'ellipse': p.ellipse(0, 0, Math.max(w / 2, 0.01), Math.max(h / 2, 0.01), 0, 0, Math.PI * 2); break;
    case 'tri': poly([[0, y], [w / 2, h / 2], [-w / 2, h / 2]]); break;
    case 'diamond': poly([[0, y], [w / 2, 0], [0, h / 2], [-w / 2, 0]]); break;
    case 'hex': poly([[-w / 4, y], [w / 4, y], [w / 2, 0], [w / 4, h / 2], [-w / 4, h / 2], [-w / 2, 0]]); break;
    case 'star': {
      const pts = [];
      for (let i = 0; i < 10; i++) {
        const a = -Math.PI / 2 + (i * Math.PI) / 5, r = i % 2 ? 0.42 : 1;
        pts.push([Math.cos(a) * r * (w / 2), Math.sin(a) * r * (h / 2)]);
      }
      poly(pts);
      break;
    }
  }
  return p;
}
export function shapeKey(o) { return `${o.t}|${o.w}|${o.h}|${o.rc || 0}`; }
export function cachedShape(o) {
  const k = shapeKey(o);
  if (o._sk !== k) { o._sp = shapePath(o.t, o.w, o.h, o.rc); o._sk = k; }
  return o._sp;
}

/* ───────── pen paths ───────── */
export function penPath(o) {
  const k = o.s + ':' + (o.hl ? 1 : 0);
  if (!o.live && o._pk === o.pts && o._ps === k) return o._path;
  const path = o.hl ? buildMarker(o.pts) : buildStroke(o.pts, o.s);
  if (!o.live) { o._path = path; o._pk = o.pts; o._ps = k; }
  return path;
}

/* ───────── hit testing ───────── */
const hctx = document.createElement('canvas').getContext('2d');

export function toLocal(o, wx, wy) {
  const b = box(o), cx = b.x + b.w / 2, cy = b.y + b.h / 2;
  const dx = wx - cx, dy = wy - cy, c = Math.cos(-b.r), s = Math.sin(-b.r);
  return { x: dx * c - dy * s, y: dx * s + dy * c, b };
}

function segDist(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1, dy = y2 - y1, l = dx * dx + dy * dy;
  let t = l ? ((px - x1) * dx + (py - y1) * dy) / l : 0;
  t = clamp(t, 0, 1);
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

export function hitTest(o, wx, wy, tol) {
  if (isLine(o)) return segDist(wx, wy, o.x, o.y, o.x + o.w, o.y + o.h) <= (o.s || 2) / 2 + tol + 3;
  const { x, y, b } = toLocal(o, wx, wy);
  const hw = b.w / 2, hh = b.h / 2;
  switch (o.t) {
    case 'pen': {
      if (Math.abs(x) > hw + tol + o.s || Math.abs(y) > hh + tol + o.s) return false;
      const sx = b.w / (o.ow || b.w || 1), sy = b.h / (o.oh || b.h || 1);
      const px = (x + hw) / (sx || 1), py = (y + hh) / (sy || 1);
      const path = penPath(o), tl = tol / Math.max(Math.min(sx, sy), 0.01);
      if (o.hl) { hctx.lineWidth = o.s * 3.2 + tl * 2; return hctx.isPointInStroke(path, px, py); }
      hctx.lineWidth = tl * 2 + 1;
      return hctx.isPointInPath(path, px, py) || hctx.isPointInStroke(path, px, py);
    }
    case 'rect': case 'ellipse': case 'tri': case 'diamond': case 'star': case 'hex': {
      if (Math.abs(x) > hw + tol + o.s || Math.abs(y) > hh + tol + o.s) return false;
      const path = cachedShape(o);
      if (o.f && hctx.isPointInPath(path, x, y)) return true;
      hctx.lineWidth = (o.s || 2) + tol * 2;
      return hctx.isPointInStroke(path, x, y);
    }
    default: // text, icon, img
      return Math.abs(x) <= hw + tol && Math.abs(y) <= hh + tol;
  }
}

export function topHit(wx, wy, tol, skip) {
  const list = sorted();
  for (let i = list.length - 1; i >= 0; i--) {
    const o = list[i];
    if (skip && skip(o)) continue;
    if (hitTest(o, wx, wy, tol)) return o;
  }
  return null;
}

/* ───────── view helpers ───────── */
export const toWorld = (sx, sy) => ({ x: (sx - S.view.x) / S.view.z, y: (sy - S.view.y) / S.view.z });
export const toScreen = (wx, wy) => ({ x: wx * S.view.z + S.view.x, y: wy * S.view.z + S.view.y });
export function viewCenter() { return toWorld(S.size.w / 2, S.size.h / 2); }
export function viewRect() {
  const a = toWorld(0, 0), b = toWorld(S.size.w, S.size.h);
  return { x: a.x, y: a.y, w: b.x - a.x, h: b.y - a.y };
}
