// Pointer input → tools. Handles mouse, touch (pinch/pan), pen (pressure, eraser end), wheel.
import {
  S, bus, box, topHit, toWorld, aabb, intersects, nextZ, pub, sorted, hitTest,
} from './store.js';
import { canvas, requestRender, handlesFor } from './render.js';
import { setView, zoomAt } from './view.js';
import { addObj, push, deleteObjs, opPatch } from './actions.js';
import { sendOps, sendLive, sendCursor, sendCursorOff } from './net.js';
import { ptsBounds } from './stroke.js';
import { uid, r2, clamp, throttle } from './util.js';

const pointers = new Map();
let gesture = null, action = null, spaceDown = false, suppress = new Set();
let lastTap = { t: 0, x: 0, y: 0, id: null };

export const setSpace = (v) => { spaceDown = v; updateCursor(); };
const pos = (e) => { const r = canvas.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };

export function setTool(t, opts = {}) {
  if (S.editing) bus.emit('commit-edit');
  S.tool = t;
  if (!['select'].includes(t) && S.sel.size) { S.sel = new Set(); bus.emit('selection'); }
  if (opts.lock !== undefined) S.lock = opts.lock;
  S.marquee = null;
  updateCursor();
  bus.emit('tool', t);
  requestRender();
}

export function updateCursor() {
  const t = S.tool;
  canvas.style.cursor = spaceDown || t === 'hand' ? 'grab'
    : t === 'select' ? 'default'
    : t === 'eraser' ? 'none'
    : t === 'text' || t === 'note' ? 'text' : 'crosshair';
}

/* ───────── cursor broadcast ───────── */
const bcast = throttle((w, laser) => sendCursor(w.x, w.y, laser), 42);

/* ───────── debounced patch sync while dragging ───────── */
const syncQ = new Map();
let syncT = 0;
function sync(o, keys) {
  let s = syncQ.get(o.id);
  if (!s) syncQ.set(o.id, (s = new Set()));
  keys.forEach((k) => s.add(k));
  if (!syncT) syncT = setTimeout(flushSync, 45);
}
function flushSync() {
  syncT = 0;
  const ops = [];
  for (const [id, keys] of syncQ) {
    const o = S.objs.get(id);
    if (!o) continue;
    const p = {};
    for (const k of keys) if (o[k] !== undefined) p[k] = o[k];
    ops.push(opPatch(id, p));
  }
  syncQ.clear();
  sendOps(ops);
}

/* ───────── pointer plumbing ───────── */
function onDown(e) {
  if (e.pointerType === 'mouse' && e.button > 2) return;
  S.lastPointerType = e.pointerType;
  if (S.editing) bus.emit('commit-edit');
  canvas.focus({ preventScroll: true });
  try { canvas.setPointerCapture(e.pointerId); } catch { /* ignore */ }
  const p = pos(e);
  pointers.set(e.pointerId, { x: p.x, y: p.y, type: e.pointerType });
  if (e.pointerType === 'pen') S.penSeen = true;
  bus.emit('canvas-down');

  if (pointers.size >= 2) { cancelAction(); startPinch(); return; }
  if (e.pointerType === 'mouse' && e.button === 2) return;

  const palmPan = e.pointerType === 'touch' && S.penSeen && S.penOnly;
  if (S.tool === 'hand' || e.button === 1 || spaceDown || palmPan) {
    gesture = { type: 'pan', sx: p.x, sy: p.y, vx: S.view.x, vy: S.view.y };
    canvas.style.cursor = 'grabbing';
    e.preventDefault();
    return;
  }
  let tool = S.tool;
  if (e.pointerType === 'pen' && (e.buttons & 32)) tool = 'eraser';
  action = makeAction(tool, e);
  action.down(e, p, toWorld(p.x, p.y));
  e.preventDefault();
}

function onMove(e) {
  const p = pos(e);
  if (e.pointerType !== 'touch') { S.hover = p; if (S.tool === 'eraser') requestRender(); }
  const pt = pointers.get(e.pointerId);
  if (pt) { pt.x = p.x; pt.y = p.y; }
  if (suppress.has(e.pointerId)) return;
  if (gesture && gesture.type === 'pinch' && pointers.size >= 2) { updatePinch(); return; }
  if (gesture && gesture.type === 'pan') {
    setView(gesture.vx + p.x - gesture.sx, gesture.vy + p.y - gesture.sy);
    return;
  }
  if (action && pt) {
    const evs = e.getCoalescedEvents ? e.getCoalescedEvents() : [];
    for (const ev of evs.length ? evs : [e]) {
      const q = pos(ev);
      action.move(ev, q, toWorld(q.x, q.y));
    }
  } else if (!pt && e.pointerType === 'mouse') {
    hover(e, p);
  }
  if (e.pointerType !== 'touch' || action) bcast(toWorld(p.x, p.y), S.tool === 'laser' && !!action);
}

function onUp(e) {
  const had = pointers.delete(e.pointerId);
  if (suppress.delete(e.pointerId)) return;
  if (!had) return;
  if (gesture && gesture.type === 'pinch') {
    if (pointers.size < 2) {
      gesture = null;
      for (const id of pointers.keys()) suppress.add(id); // lifting one finger must not start a stroke
    }
    return;
  }
  if (gesture && gesture.type === 'pan') { gesture = null; updateCursor(); return; }
  if (action) {
    const a = action; action = null;
    if (e.type === 'pointercancel') a.cancel(); else a.up(e);
  }
  if (e.pointerType === 'touch') sendCursorOff();
}

function cancelAction() {
  if (action) { action.cancel(); action = null; }
}

function startPinch() {
  gesture = null;
  const [a, b] = [...pointers.values()];
  gesture = { type: 'pinch', cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2, d: Math.hypot(a.x - b.x, a.y - b.y) || 1, v: { ...S.view } };
}
function updatePinch() {
  const [a, b] = [...pointers.values()];
  const cx = (a.x + b.x) / 2, cy = (a.y + b.y) / 2, d = Math.hypot(a.x - b.x, a.y - b.y) || 1;
  const g = gesture, z = clamp(g.v.z * (d / g.d), 0.04, 20);
  const wx = (g.cx - g.v.x) / g.v.z, wy = (g.cy - g.v.y) / g.v.z;
  setView(cx - wx * z, cy - wy * z, z);
}

function onWheel(e) {
  e.preventDefault();
  if (S.editing) bus.emit('commit-edit');
  const p = pos(e);
  const mouseWheel = e.deltaMode === 1 || (Math.abs(e.deltaY) >= 50 && e.deltaX === 0 && Number.isInteger(e.deltaY));
  if (e.ctrlKey || e.metaKey) {
    if (mouseWheel) zoomAt(p.x, p.y, e.deltaY < 0 ? 1.12 : 1 / 1.12);
    else zoomAt(p.x, p.y, Math.exp(-e.deltaY * 0.012));
  } else if (mouseWheel) {
    const n = clamp(Math.abs(e.deltaMode === 1 ? e.deltaY * 33 : e.deltaY) / 100, 0.3, 3);
    zoomAt(p.x, p.y, e.deltaY < 0 ? Math.pow(1.12, n) : Math.pow(1 / 1.12, n));
  } else {
    setView(S.view.x - e.deltaX, S.view.y - e.deltaY);
  }
}

export function initTools() {
  canvas.addEventListener('pointerdown', onDown, { passive: false });
  canvas.addEventListener('pointermove', onMove);
  canvas.addEventListener('pointerup', onUp);
  canvas.addEventListener('pointercancel', onUp);
  canvas.addEventListener('pointerleave', (e) => { if (e.pointerType === 'mouse') { S.hover = null; sendCursorOff(); requestRender(); } });
  canvas.addEventListener('wheel', onWheel, { passive: false });
  canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  for (const n of ['gesturestart', 'gesturechange', 'gestureend']) document.addEventListener(n, (e) => e.preventDefault());
  updateCursor();
}

/* ───────── tool factory ───────── */
function makeAction(tool, e) {
  switch (tool) {
    case 'pen': return drawTool(false);
    case 'marker': return drawTool(true);
    case 'eraser': return eraserTool();
    case 'laser': return laserTool();
    case 'text': case 'note': return textTool(tool);
    case 'select': return selectTool();
    default: return shapeTool(tool);
  }
}

/* ───────── freehand ───────── */
function drawTool(hl) {
  let st = null, sendT = 0;
  const flush = (final) => {
    if (!st) return;
    const n = st.pts.length;
    if (n > st.sent) {
      const msg = { id: st.id, a: st.pts.slice(st.sent) };
      if (!st.sentFirst) { msg.st = { c: st.c, s: st.s, o: st.o, hl: hl ? 1 : 0 }; st.sentFirst = true; }
      sendLive(msg);
      st.sent = n;
    }
    sendT = 0;
  };
  const addPt = (e, w, force) => {
    const z = S.view.z, pts = st.pts;
    if (!pts.length) {
      st.sx = st.lx = w.x; st.sy = st.ly = w.y; st.lt = e.timeStamp;
      pts.push(r2(w.x), r2(w.y), r2(st.k));
      return;
    }
    const a = st.pen ? 0.8 : 0.6; // stabiliser: how much of the new position is trusted
    const nx = st.sx + (w.x - st.sx) * a, ny = st.sy + (w.y - st.sy) * a;
    st.sx = nx; st.sy = ny;
    const d = Math.hypot(nx - st.lx, ny - st.ly);
    if (d * z < 1.3 && !force) return;
    const dt = Math.max(1, e.timeStamp - st.lt);
    const speed = (d * z) / dt;
    const target = st.pen ? 0.35 + 0.95 * clamp(e.pressure || 0.5, 0, 1) : 1.1 - Math.min(speed / 3.2, 1) * 0.55;
    st.k += (target - st.k) * 0.28;
    pts.push(r2(nx), r2(ny), r2(st.k));
    st.lx = nx; st.ly = ny; st.lt = e.timeStamp;
  };
  return {
    down(e, p, w) {
      const s = S.style;
      st = { id: uid(), pts: [], c: s.c, s: s.s, o: s.o, k: e.pointerType === 'pen' ? 0.8 : 1, pen: e.pointerType === 'pen', sent: 0, last: w };
      S.draft = { id: st.id, t: 'pen', x: 0, y: 0, w: 1, h: 1, ow: 1, oh: 1, pts: st.pts, c: st.c, s: st.s, o: st.o, hl: hl ? 1 : 0, live: true };
      addPt(e, w, true);
      requestRender();
    },
    move(e, p, w) {
      if (!st) return;
      st.last = w;
      addPt(e, w, false);
      if (!sendT) sendT = setTimeout(flush, 55);
      requestRender();
    },
    up(e) {
      if (!st) return;
      clearTimeout(sendT);
      const pts = st.pts;
      const lastX = pts[pts.length - 3], lastY = pts[pts.length - 2];
      // land exactly where the pointer finished (the stabiliser lags slightly)
      if (Math.hypot(st.last.x - lastX, st.last.y - lastY) > 0.2) pts.push(r2(st.last.x), r2(st.last.y), r2(st.k));
      const b = ptsBounds(pts);
      const w = r2(Math.max(b.x2 - b.x1, 1)), h = r2(Math.max(b.y2 - b.y1, 1));
      const local = new Array(pts.length);
      for (let i = 0; i < pts.length; i += 3) { local[i] = r2(pts[i] - b.x1); local[i + 1] = r2(pts[i + 1] - b.y1); local[i + 2] = pts[i + 2]; }
      const o = { id: st.id, t: 'pen', x: r2(b.x1), y: r2(b.y1), w, h, ow: w, oh: h, pts: local, c: st.c, s: st.s, o: st.o, z: nextZ() };
      if (hl) o.hl = 1;
      S.draft = null; st = null;
      addObj(o, { select: false });
    },
    cancel() {
      clearTimeout(sendT);
      if (st) sendLive({ id: st.id, end: 1 });
      S.draft = null; st = null; requestRender();
    },
  };
}

/* ───────── eraser ───────── */
function eraserTool() {
  let last = null;
  const hitAt = (w) => {
    const r = 12 / S.view.z;
    for (const o of sorted()) if (!S.eraseSet.has(o.id) && eraseHit(o, w, r)) S.eraseSet.add(o.id);
  };
  const eraseHit = (o, w, r) => {
    const a = aabb(o);
    if (w.x < a.x - r || w.y < a.y - r || w.x > a.x + a.w + r || w.y > a.y + a.h + r) return false;
    return topHitOne(o, w, r);
  };
  return {
    down(e, p, w) { S.eraseSet = new Set(); last = w; hitAt(w); requestRender(); },
    move(e, p, w) {
      const d = Math.hypot(w.x - last.x, w.y - last.y), steps = Math.max(1, Math.ceil((d * S.view.z) / 6));
      for (let i = 1; i <= steps; i++) hitAt({ x: last.x + ((w.x - last.x) * i) / steps, y: last.y + ((w.y - last.y) * i) / steps });
      last = w; requestRender();
    },
    up() { finish(); },
    cancel() { S.eraseSet = new Set(); requestRender(); },
  };
  function finish() {
    const ids = [...S.eraseSet];
    S.eraseSet = new Set();
    if (ids.length) deleteObjs(ids);
    requestRender();
  }
}
const topHitOne = (o, w, r) => hitTest(o, w.x, w.y, r);

/* ───────── laser pointer ───────── */
function laserTool() {
  const add = (w) => { S.myTrail.push({ x: w.x, y: w.y, t: performance.now() }); sendCursor(w.x, w.y, true); requestRender(); };
  return { down(e, p, w) { add(w); }, move(e, p, w) { add(w); }, up() { sendCursorOff(); }, cancel() {} };
}

/* ───────── shapes / lines ───────── */
function shapeTool(type) {
  let st = null;
  const line = type === 'line' || type === 'arrow';
  const sendDraft = throttle(() => st && S.draft && sendLive({ id: st.id, o: pub(S.draft) }), 60);
  const build = (w, shift, alt) => {
    const s = S.style;
    let dx = w.x - st.x0, dy = w.y - st.y0;
    const o = { id: st.id, t: type, c: s.c, s: s.s, o: s.o, d: s.d, z: 0 };
    if (line) {
      if (shift) { const a = Math.round(Math.atan2(dy, dx) / (Math.PI / 12)) * (Math.PI / 12), l = Math.hypot(dx, dy); dx = Math.cos(a) * l; dy = Math.sin(a) * l; }
      Object.assign(o, { x: st.x0, y: st.y0, w: r2(dx), h: r2(dy) });
    } else {
      if (shift) { const m = Math.max(Math.abs(dx), Math.abs(dy)); dx = Math.sign(dx || 1) * m; dy = Math.sign(dy || 1) * m; }
      let x = st.x0, y = st.y0;
      if (alt) { x -= dx; y -= dy; dx *= 2; dy *= 2; }
      Object.assign(o, { x: r2(Math.min(x, x + dx)), y: r2(Math.min(y, y + dy)), w: r2(Math.abs(dx)), h: r2(Math.abs(dy)), f: s.f, rc: type === 'rect' ? s.rc : 0 });
      if (!o.f) delete o.f;
    }
    return o;
  };
  const finish = (o) => {
    addObj(o, { select: true });
    if (!S.lock) setTool('select');
  };
  return {
    down(e, p, w) { st = { id: uid(), x0: w.x, y0: w.y, moved: false, sx: p.x, sy: p.y }; },
    move(e, p, w) {
      if (!st) return;
      if (!st.moved && Math.hypot(p.x - st.sx, p.y - st.sy) < 5) return;
      st.moved = true;
      S.draft = build(w, e.shiftKey, e.altKey);
      sendDraft(); requestRender();
    },
    up(e) {
      if (!st) return;
      let o = S.draft;
      if (!st.moved || !o || (!line && (o.w < 3 || o.h < 3)) || (line && Math.hypot(o.w, o.h) < 3)) {
        // simple tap: drop a default-size shape
        const k = 1 / S.view.z, s = S.style;
        o = { id: st.id, t: type, c: s.c, s: s.s, o: s.o, d: s.d };
        if (line) Object.assign(o, { x: st.x0 - 80 * k, y: st.y0, w: 160 * k, h: 0 });
        else { Object.assign(o, { x: st.x0 - 70 * k, y: st.y0 - 50 * k, w: 140 * k, h: 100 * k, f: s.f, rc: type === 'rect' ? s.rc : 0 }); if (!o.f) delete o.f; }
      }
      o.z = nextZ();
      S.draft = null; st = null;
      finish(o);
    },
    cancel() { if (st) sendLive({ id: st.id, end: 1 }); S.draft = null; st = null; requestRender(); },
  };
}

/* ───────── text / sticky note ───────── */
function textTool(kind) {
  let st = null;
  return {
    down(e, p, w) { st = { p, w, id: e.pointerId }; },
    move() {},
    up(e) {
      if (!st) return;
      const p = pos(e);
      if (Math.hypot(p.x - st.p.x, p.y - st.p.y) < 10) bus.emit('edit-text', { x: st.w.x, y: st.w.y, note: kind === 'note' });
      st = null;
    },
    cancel() { st = null; },
  };
}

/* ───────── select / move / resize / rotate ───────── */
const MIN = 8;

function selectTool() {
  let mode = null, st = null;
  const selected = () => [...S.sel].map((id) => S.objs.get(id)).filter(Boolean);

  const setSel = (ids) => { S.sel = new Set(ids); bus.emit('selection'); requestRender(); };

  return {
    down(e, p, w) {
      const touch = e.pointerType !== 'mouse';
      const tol = (touch ? 12 : 6) / S.view.z;
      const now = performance.now();

      // 1) transform handles of a single selection
      if (S.sel.size === 1 && !e.shiftKey) {
        const o = S.objs.get([...S.sel][0]);
        if (o) {
          const R = touch ? 24 : 13;
          let best = null, bd = R;
          for (const h of handlesFor(o)) { const d = Math.hypot(h.x - p.x, h.y - p.y); if (d <= bd) { best = h; bd = d; } }
          if (best) { beginTransform(o, best.k, w); return; }
        }
      }

      // 2) objects
      const hit = topHit(w.x, w.y, tol);
      const dbl = now - lastTap.t < 380 && Math.hypot(p.x - lastTap.x, p.y - lastTap.y) < 24;
      if (dbl) {
        lastTap.t = 0;
        if (hit && hit.t === 'text') { setSel([hit.id]); bus.emit('edit-text', { id: hit.id }); mode = null; return; }
        if (!hit) { bus.emit('edit-text', { x: w.x, y: w.y, note: false }); mode = null; return; }
      }
      if (hit) {
        if (e.shiftKey) {
          const s = new Set(S.sel);
          if (s.has(hit.id)) s.delete(hit.id); else s.add(hit.id);
          setSel(s); mode = null; return;
        }
        const wasSel = S.sel.has(hit.id);
        if (!wasSel) setSel([hit.id]);
        mode = 'move';
        st = { w0: w, p0: p, moved: false, hit, reselect: wasSel && S.sel.size > 1, before: new Map(), startSel: [...S.sel] };
        for (const o of selected()) st.before.set(o.id, { x: o.x, y: o.y });
        return;
      }

      // 3) empty space → marquee
      if (!e.shiftKey && S.sel.size) setSel([]);
      mode = 'marquee';
      st = { w0: w, p0: p, base: new Set(e.shiftKey ? S.sel : []), moved: false };
    },

    move(e, p, w) {
      if (!mode || !st) return;
      if (mode === 'move') {
        if (!st.moved && Math.hypot(p.x - st.p0.x, p.y - st.p0.y) < 4) return;
        st.moved = true;
        let dx = w.x - st.w0.x, dy = w.y - st.w0.y;
        if (e.shiftKey) { if (Math.abs(dx) > Math.abs(dy)) dy = 0; else dx = 0; }
        for (const [id, b] of st.before) {
          const o = S.objs.get(id);
          if (!o) continue;
          o.x = r2(b.x + dx); o.y = r2(b.y + dy);
          sync(o, ['x', 'y']);
        }
        bus.emit('moving'); requestRender();
      } else if (mode === 'marquee') {
        if (!st.moved && Math.hypot(p.x - st.p0.x, p.y - st.p0.y) < 4) return;
        st.moved = true;
        S.marquee = { x1: st.w0.x, y1: st.w0.y, x2: w.x, y2: w.y };
        const r = { x: Math.min(S.marquee.x1, S.marquee.x2), y: Math.min(S.marquee.y1, S.marquee.y2), w: Math.abs(S.marquee.x2 - S.marquee.x1), h: Math.abs(S.marquee.y2 - S.marquee.y1) };
        const ids = new Set(st.base);
        for (const o of S.objs.values()) if (intersects(aabb(o), r)) ids.add(o.id);
        if (ids.size !== S.sel.size || [...ids].some((i) => !S.sel.has(i))) { S.sel = ids; bus.emit('selection'); }
        requestRender();
      } else if (mode === 'transform') {
        transformMove(e, w);
      }
    },

    up(e) {
      if (mode === 'move' && st) {
        if (st.moved) {
          flushSync();
          const redo = [], undo = [];
          for (const [id, b] of st.before) {
            const o = S.objs.get(id);
            if (!o) continue;
            redo.push(opPatch(id, { x: o.x, y: o.y })); undo.push(opPatch(id, b));
          }
          push(redo, undo);
        } else {
          if (st.reselect) setSel([st.hit.id]);
          lastTap = { t: performance.now(), x: st.p0.x, y: st.p0.y, id: st.hit.id };
        }
      } else if (mode === 'marquee' && st) {
        if (!st.moved) lastTap = { t: performance.now(), x: st.p0.x, y: st.p0.y, id: null };
        S.marquee = null;
        bus.emit('selection');
      } else if (mode === 'transform' && st) {
        flushSync();
        const o = S.objs.get(st.id);
        if (o) {
          const after = {};
          for (const k in st.snap) after[k] = o[k];
          push([opPatch(o.id, after)], [opPatch(o.id, st.snap)]);
        }
        bus.emit('selection');
      }
      mode = null; st = null; requestRender();
    },

    cancel() {
      if (mode === 'move' && st) for (const [id, b] of st.before) { const o = S.objs.get(id); if (o) { o.x = b.x; o.y = b.y; sync(o, ['x', 'y']); } }
      S.marquee = null; mode = null; st = null; requestRender();
    },
  };

  function beginTransform(o, handle, w) {
    mode = 'transform';
    const b = box(o);
    const snap = {};
    for (const k of ['x', 'y', 'w', 'h', 'fs']) if (o[k] !== undefined) snap[k] = o[k];
    if (o.t !== 'line' && o.t !== 'arrow') snap.r = o.r || 0;
    st = { id: o.id, handle, snap, b0: b, w0: w };
    if (o.t === 'text') st.snap = { x: o.x, y: o.y, r: o.r || 0, fs: o.fs, ...(o.w ? { w: o.w } : {}) };
  }

  function transformMove(e, w) {
    const o = S.objs.get(st.id);
    if (!o) return;
    const h = st.handle, b0 = st.b0;
    if (h === 'rot') {
      const cx = b0.x + b0.w / 2, cy = b0.y + b0.h / 2;
      let a = Math.atan2(w.y - cy, w.x - cx) + Math.PI / 2;
      const q = Math.PI / 4, nearest = Math.round(a / q) * q;
      if (e.shiftKey) a = Math.round(a / (Math.PI / 12)) * (Math.PI / 12);
      else if (Math.abs(a - nearest) < 0.06) a = nearest;
      o.r = r2(Math.atan2(Math.sin(a), Math.cos(a)));
      sync(o, ['r']);
    } else if (h === 'p1' || h === 'p2') {
      let px = w.x, py = w.y;
      const fx = h === 'p1' ? st.snap.x + st.snap.w : st.snap.x, fy = h === 'p1' ? st.snap.y + st.snap.h : st.snap.y; // fixed end
      if (e.shiftKey) { const dx = px - fx, dy = py - fy, a = Math.round(Math.atan2(dy, dx) / (Math.PI / 12)) * (Math.PI / 12), l = Math.hypot(dx, dy); px = fx + Math.cos(a) * l; py = fy + Math.sin(a) * l; }
      if (h === 'p1') { o.x = r2(px); o.y = r2(py); o.w = r2(fx - px); o.h = r2(fy - py); }
      else { o.w = r2(px - fx); o.h = r2(py - fy); }
      sync(o, ['x', 'y', 'w', 'h']);
    } else {
      const cs = Math.cos(b0.r), sn = Math.sin(b0.r), cx = b0.x + b0.w / 2, cy = b0.y + b0.h / 2;
      const dx = w.x - cx, dy = w.y - cy, lx = dx * cs + dy * sn, ly = -dx * sn + dy * cs;
      const hx = h.includes('e') ? 1 : h.includes('w') ? -1 : 0, hy = h.includes('s') ? 1 : h.includes('n') ? -1 : 0;
      const ax = -hx * b0.w / 2, ay = -hy * b0.h / 2;
      let nw = b0.w, nh = b0.h;
      if (hx) nw = Math.max(MIN, (lx - ax) * hx);
      if (hy) nh = Math.max(MIN, (ly - ay) * hy);
      const corner = hx && hy;
      const lock = o.t === 'text' || o.t === 'icon' || o.t === 'img' || e.shiftKey;
      if (corner && lock) { const s = Math.max(nw / b0.w, nh / b0.h); nw = b0.w * s; nh = b0.h * s; }
      const ncx = hx ? ax + (hx * nw) / 2 : 0, ncy = hy ? ay + (hy * nh) / 2 : 0;
      const wcx = cx + ncx * cs - ncy * sn, wcy = cy + ncx * sn + ncy * cs;
      if (o.t === 'text') {
        const f = clamp(nw / b0.w, 0.1, 40);
        o.fs = r2(clamp(st.snap.fs * f, 6, 600));
        if (st.snap.w) o.w = r2(st.snap.w * f);
        o.x = r2(wcx - (b0.w * f) / 2); o.y = r2(wcy - (b0.h * f) / 2);
        sync(o, ['x', 'y', 'w', 'fs']);
      } else {
        o.x = r2(wcx - nw / 2); o.y = r2(wcy - nh / 2); o.w = r2(nw); o.h = r2(nh);
        sync(o, ['x', 'y', 'w', 'h']);
      }
    }
    bus.emit('moving');
    requestRender();
  }
}

/* hover feedback for the select tool (mouse only) */
function hover(e, p) {
  if (S.tool !== 'select') return;
  let cur = 'default';
  if (S.sel.size === 1) {
    const o = S.objs.get([...S.sel][0]);
    if (o) {
      const h = handlesFor(o).find((q) => Math.hypot(q.x - p.x, q.y - p.y) <= 13);
      if (h) cur = h.k === 'rot' ? 'grab' : h.k === 'p1' || h.k === 'p2' ? 'crosshair' : ({ n: 'ns', s: 'ns', e: 'ew', w: 'ew', nw: 'nwse', se: 'nwse', ne: 'nesw', sw: 'nesw' }[h.k] + '-resize');
    }
  }
  if (cur === 'default') { const w = toWorld(p.x, p.y); if (topHit(w.x, w.y, 6 / S.view.z)) cur = 'move'; }
  canvas.style.cursor = cur;
}
