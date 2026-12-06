// Canvas renderer: board, objects, selection UI, remote cursors, laser trails.
import {
  S, bus, sorted, box, aabb, intersects, ink, layout, fontCss, penPath, cachedShape, isLine, isShape,
  corners, unionBox, toScreen, viewRect, strokePad,
} from './store.js';
import { getImage, iconUrl } from './images.js';

export const canvas = document.getElementById('board');
const ctx = canvas.getContext('2d', { alpha: false });
const TAU = Math.PI * 2;
let queued = false;
export const accent = () => (S.dark ? '#8b8bff' : '#5b5bd6');

export function requestRender() {
  if (queued) return;
  queued = true;
  requestAnimationFrame(frame);
}

export function resize() {
  const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
  const w = window.innerWidth, h = window.innerHeight;
  S.size = { w, h, dpr };
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  requestRender();
}

/* ───────── single object ───────── */
export function drawObj(c, o, z = S.view.z) {
  c.save();
  c.globalAlpha = (o.o ?? 1) * (S.eraseSet.has(o.id) ? 0.2 : 1);
  switch (o.t) {
    case 'pen': drawPen(c, o); break;
    case 'line': case 'arrow': drawLine(c, o); break;
    case 'text': drawText(c, o, z); break;
    case 'icon': case 'img': drawPicture(c, o); break;
    default: drawShape(c, o);
  }
  c.restore();
}

function enter(c, o) {
  const b = box(o);
  c.translate(b.x + b.w / 2, b.y + b.h / 2);
  if (b.r) c.rotate(b.r);
  return b;
}

function drawPen(c, o) {
  const b = enter(c, o);
  c.translate(-b.w / 2, -b.h / 2);
  c.scale(b.w / (o.ow || b.w || 1), b.h / (o.oh || b.h || 1));
  const path = penPath(o);
  if (o.hl) {
    c.globalAlpha *= 0.42;
    c.globalCompositeOperation = S.dark ? 'screen' : 'multiply';
    c.strokeStyle = ink(o.c); c.lineWidth = o.s * 3.2; c.lineCap = 'round'; c.lineJoin = 'round';
    c.stroke(path);
  } else {
    c.fillStyle = ink(o.c);
    c.fill(path);
  }
}

function dash(c, o) {
  const s = o.s || 2;
  if (o.d === 1) c.setLineDash([s * 3, s * 2.2]);
  else if (o.d === 2) c.setLineDash([0.01, s * 2.4]);
  else c.setLineDash([]);
}

function drawShape(c, o) {
  enter(c, o);
  const path = cachedShape(o);
  if (o.f) { c.fillStyle = ink(o.f); c.fill(path); }
  c.strokeStyle = ink(o.c); c.lineWidth = o.s || 2; c.lineJoin = 'round'; c.lineCap = 'round';
  dash(c, o);
  c.stroke(path);
}

function drawLine(c, o) {
  c.strokeStyle = ink(o.c); c.lineWidth = o.s || 2; c.lineJoin = 'round'; c.lineCap = 'round';
  const x2 = o.x + o.w, y2 = o.y + o.h;
  dash(c, o);
  c.beginPath(); c.moveTo(o.x, o.y); c.lineTo(x2, y2); c.stroke();
  if (o.t === 'arrow' && (o.w || o.h)) {
    c.setLineDash([]);
    const a = Math.atan2(o.h, o.w), len = Math.max(14, (o.s || 2) * 4.2), sp = 0.5;
    c.beginPath();
    c.moveTo(x2 - len * Math.cos(a - sp), y2 - len * Math.sin(a - sp));
    c.lineTo(x2, y2);
    c.lineTo(x2 - len * Math.cos(a + sp), y2 - len * Math.sin(a + sp));
    c.stroke();
  }
}

function drawText(c, o, z) {
  if (S.editing && S.editing.id === o.id) return;
  const L = layout(o);
  c.translate(o.x + L.w / 2, o.y + L.h / 2);
  if (o.r) c.rotate(o.r);
  c.translate(-L.w / 2, -L.h / 2);
  if (o.bg) {
    c.save();
    c.shadowColor = 'rgba(20,20,50,.22)';
    c.shadowBlur = 14 * z * S.size.dpr; c.shadowOffsetY = 5 * z * S.size.dpr;
    c.fillStyle = o.bg;
    c.beginPath(); c.roundRect(0, 0, L.w, L.h, Math.min(8, L.fs * 0.3)); c.fill();
    c.restore();
  }
  c.fillStyle = o.bg ? (o.c || '#1e1e1e') : ink(o.c);
  c.font = fontCss(o);
  c.textBaseline = 'middle';
  c.textAlign = 'left';
  for (let i = 0; i < L.lines.length; i++) c.fillText(L.lines[i], L.pad, L.pad + i * L.lh + L.lh / 2);
}

function drawPicture(c, o) {
  const b = enter(c, o);
  const url = o.t === 'icon' ? iconUrl(o.ic, ink(o.c)) : o.src;
  const e = getImage(url);
  if (S.exporting && e.tainted) return; // cross-origin without CORS would block PNG export
  if (e.ok) {
    c.drawImage(e.img, -b.w / 2, -b.h / 2, b.w, b.h);
  } else {
    c.fillStyle = S.dark ? 'rgba(255,255,255,.07)' : 'rgba(30,30,70,.06)';
    c.beginPath(); c.roundRect(-b.w / 2, -b.h / 2, b.w, b.h, 10); c.fill();
    if (e.err) {
      c.strokeStyle = S.dark ? '#888' : '#aaa'; c.lineWidth = 3; c.lineCap = 'round';
      const k = Math.min(b.w, b.h) * 0.18;
      c.beginPath(); c.moveTo(-k, -k); c.lineTo(k, k); c.moveTo(k, -k); c.lineTo(-k, k); c.stroke();
    }
  }
}

/* ───────── handles (shared with tools.js for hit-testing) ───────── */
export const sideHandlesFor = (o) => o.t === 'pen' || isShape(o);

export function handlesFor(o) {
  const z = S.view.z;
  if (isLine(o)) {
    const a = toScreen(o.x, o.y), b = toScreen(o.x + o.w, o.y + o.h);
    return [{ k: 'p1', x: a.x, y: a.y }, { k: 'p2', x: b.x, y: b.y }];
  }
  const b = box(o);
  const c = toScreen(b.x + b.w / 2, b.y + b.h / 2);
  const hw = (b.w * z) / 2, hh = (b.h * z) / 2, cs = Math.cos(b.r), sn = Math.sin(b.r);
  const P = (lx, ly) => ({ x: c.x + lx * cs - ly * sn, y: c.y + lx * sn + ly * cs });
  const hs = [
    { k: 'nw', ...P(-hw, -hh) }, { k: 'ne', ...P(hw, -hh) }, { k: 'se', ...P(hw, hh) }, { k: 'sw', ...P(-hw, hh) },
  ];
  if (sideHandlesFor(o) && hw > 14 && hh > 14) hs.push({ k: 'n', ...P(0, -hh) }, { k: 'e', ...P(hw, 0) }, { k: 's', ...P(0, hh) }, { k: 'w', ...P(-hw, 0) });
  hs.push({ k: 'rot', ...P(0, -hh - 30) });
  return hs;
}

/* ───────── frame ───────── */
function drawBackground(c) {
  const { w, h } = S.size, v = S.view;
  c.fillStyle = S.dark ? '#17171f' : '#fcfcfe';
  c.fillRect(0, 0, w, h);
  if (S.bgPat === 'plain') return;
  let sp = 24 * v.z;
  while (sp < 16) sp *= 2;
  while (sp >= 32) sp /= 2;
  const x0 = ((v.x % sp) + sp) % sp, y0 = ((v.y % sp) + sp) % sp;
  if (S.bgPat === 'grid') {
    c.strokeStyle = S.dark ? 'rgba(255,255,255,.07)' : 'rgba(30,30,80,.08)';
    c.lineWidth = 1; c.beginPath();
    for (let x = x0; x < w; x += sp) { c.moveTo(Math.round(x) + 0.5, 0); c.lineTo(Math.round(x) + 0.5, h); }
    for (let y = y0; y < h; y += sp) { c.moveTo(0, Math.round(y) + 0.5); c.lineTo(w, Math.round(y) + 0.5); }
    c.stroke();
  } else {
    c.fillStyle = S.dark ? 'rgba(255,255,255,.2)' : 'rgba(30,30,80,.26)';
    const r = Math.max(0.9, Math.min(1.6, sp / 22));
    for (let x = x0; x < w; x += sp) for (let y = y0; y < h; y += sp) c.fillRect(x - r, y - r, r * 2, r * 2);
  }
}

function frame(now) {
  queued = false;
  const { w, h, dpr } = S.size, v = S.view;
  let animate = false;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  drawBackground(ctx);

  // world
  ctx.save();
  ctx.setTransform(dpr * v.z, 0, 0, dpr * v.z, dpr * v.x, dpr * v.y);
  const vr = viewRect(), m = 40 / v.z;
  const vis = { x: vr.x - m, y: vr.y - m, w: vr.w + m * 2, h: vr.h + m * 2 };
  for (const o of sorted()) if (intersects(aabb(o), vis)) drawObj(ctx, o);
  for (const o of S.live.values()) drawObj(ctx, o);
  if (S.draft) drawObj(ctx, S.draft);
  ctx.restore();

  // screen-space overlays
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  drawSelection(ctx);
  if (S.marquee) {
    const a = toScreen(S.marquee.x1, S.marquee.y1), b = toScreen(S.marquee.x2, S.marquee.y2);
    ctx.fillStyle = accent() + '1f'; ctx.strokeStyle = accent(); ctx.lineWidth = 1;
    ctx.fillRect(a.x, a.y, b.x - a.x, b.y - a.y);
    ctx.strokeRect(a.x + 0.5, a.y + 0.5, b.x - a.x, b.y - a.y);
  }
  animate = drawTrails(ctx, now) || animate;
  animate = drawCursors(ctx) || animate;
  if (S.tool === 'eraser' && S.hover) {
    ctx.strokeStyle = S.dark ? '#ddd' : '#333'; ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.arc(S.hover.x, S.hover.y, 12, 0, TAU); ctx.stroke();
  }
  if (S.anim) animate = true;
  if (animate) requestRender();
}

function drawSelection(c) {
  const list = [...S.sel].map((id) => S.objs.get(id)).filter(Boolean);
  if (!list.length || S.editing) return;
  const col = accent();
  c.save();
  c.strokeStyle = col; c.lineWidth = 1.5;
  const outline = (o) => {
    const b = box(o), pad = isLine(o) ? 0 : 3 / S.view.z;
    const bb = { ...b, x: b.x - pad, y: b.y - pad, w: b.w + pad * 2, h: b.h + pad * 2 };
    const pts = corners(bb).map(([x, y]) => toScreen(x, y));
    c.beginPath();
    pts.forEach((p, i) => (i ? c.lineTo(p.x, p.y) : c.moveTo(p.x, p.y)));
    c.closePath(); c.stroke();
  };
  if (list.length === 1) {
    const o = list[0];
    if (!isLine(o)) outline(o);
    const touch = S.lastPointerType === 'touch';
    const r = touch ? 8.5 : 6.5;
    const hs = handlesFor(o);
    const rot = hs.find((h) => h.k === 'rot');
    if (rot) {
      const top = hs.find((h) => h.k === 'n') || { x: (hs[0].x + hs[1].x) / 2, y: (hs[0].y + hs[1].y) / 2 };
      c.beginPath(); c.moveTo(top.x, top.y); c.lineTo(rot.x, rot.y); c.stroke();
    }
    for (const hnd of hs) {
      c.beginPath();
      if (hnd.k === 'rot' || hnd.k === 'p1' || hnd.k === 'p2') c.arc(hnd.x, hnd.y, r, 0, TAU);
      else if (hnd.k.length === 2) c.roundRect(hnd.x - r + 1, hnd.y - r + 1, (r - 1) * 2, (r - 1) * 2, 3);
      else c.roundRect(hnd.x - r * 0.62, hnd.y - r * 0.62, r * 1.24, r * 1.24, 3);
      c.fillStyle = S.dark ? '#252533' : '#fff';
      c.fill(); c.stroke();
    }
  } else {
    c.globalAlpha = 0.55;
    for (const o of list) outline(o);
    c.globalAlpha = 1;
    const u = unionBox(list);
    const a = toScreen(u.x, u.y), b = toScreen(u.x + u.w, u.y + u.h);
    c.setLineDash([6, 4]);
    c.strokeRect(a.x - 4, a.y - 4, b.x - a.x + 8, b.y - a.y + 8);
  }
  c.restore();
}

function drawCursors(c) {
  let animate = false;
  const now = performance.now();
  for (const u of S.users.values()) {
    if (u.off || u.x == null) continue;
    u.x += (u.tx - u.x) * 0.38; u.y += (u.ty - u.y) * 0.38;
    if (Math.abs(u.tx - u.x) > 0.02 || Math.abs(u.ty - u.y) > 0.02) animate = true;
    const p = toScreen(u.x, u.y);
    if (p.x < -40 || p.y < -40 || p.x > S.size.w + 40 || p.y > S.size.h + 40) continue;
    const idle = now - u.seen > 6000;
    c.save();
    c.globalAlpha = idle ? 0.35 : 1;
    c.translate(p.x, p.y);
    c.fillStyle = u.col; c.strokeStyle = '#fff'; c.lineWidth = 1.6; c.lineJoin = 'round';
    c.beginPath();
    c.moveTo(0, 0); c.lineTo(0, 17); c.lineTo(4.6, 13.2); c.lineTo(8, 20.6); c.lineTo(11.2, 19.2); c.lineTo(7.8, 11.9); c.lineTo(13.4, 11.9);
    c.closePath(); c.stroke(); c.fill();
    c.font = '600 12px Inter, system-ui, sans-serif';
    const tw = c.measureText(u.name).width;
    c.fillStyle = u.col;
    c.beginPath(); c.roundRect(12, 18, tw + 14, 21, 10.5); c.fill();
    c.fillStyle = '#fff'; c.textBaseline = 'middle';
    c.fillText(u.name, 19, 28.8);
    c.restore();
  }
  return animate;
}

const TRAIL_MS = 900;
function drawTrail(c, trail, col, now) {
  while (trail.length && now - trail[0].t > TRAIL_MS) trail.shift();
  if (!trail.length) return false;
  c.save();
  c.lineCap = 'round'; c.lineJoin = 'round';
  for (let i = 1; i < trail.length; i++) {
    const a = trail[i - 1], b = trail[i], age = 1 - (now - b.t) / TRAIL_MS;
    const pa = toScreen(a.x, a.y), pb = toScreen(b.x, b.y);
    c.strokeStyle = col; c.globalAlpha = Math.max(0, age) * 0.9;
    c.lineWidth = 3 + 7 * age;
    c.beginPath(); c.moveTo(pa.x, pa.y); c.lineTo(pb.x, pb.y); c.stroke();
  }
  const last = trail[trail.length - 1], p = toScreen(last.x, last.y), age = 1 - (now - last.t) / TRAIL_MS;
  c.globalAlpha = Math.max(0, age);
  const g = c.createRadialGradient(p.x, p.y, 0, p.x, p.y, 16);
  g.addColorStop(0, '#fff'); g.addColorStop(0.35, col); g.addColorStop(1, col + '00');
  c.fillStyle = g; c.beginPath(); c.arc(p.x, p.y, 16, 0, TAU); c.fill();
  c.restore();
  return true;
}
function drawTrails(c, now) {
  const t = performance.now();
  let a = drawTrail(c, S.myTrail, S.me.col, t);
  for (const u of S.users.values()) if (u.trail && u.trail.length) a = drawTrail(c, u.trail, u.col, t) || a;
  return a;
}

bus.on('imgload', requestRender);
