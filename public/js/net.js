// WebSocket sync: join a room, send/receive ops, presence, live strokes. Auto-reconnects.
import { S, bus, dirtyOrder, trackZ } from './store.js';
import { requestRender } from './render.js';
import { wsUrl } from './util.js';

let ws = null, retryTimer = 0, backoff = 400, pingTimer = 0, pongTimer = 0, closedByUs = false, outbox = [], flushTimer = 0;
const offlineOps = [];

function setConn(s) { S.conn = s; bus.emit('conn', s); }

export function connect() {
  clearTimeout(retryTimer);
  closedByUs = false;
  setConn('connecting');
  ws = new WebSocket(wsUrl());
  ws.onopen = () => {
    backoff = 400;
    raw({ t: 'hello', room: S.room, cid: S.me.id, name: S.me.name, col: S.me.col });
    clearInterval(pingTimer);
    pingTimer = setInterval(() => {
      raw({ t: 'ping' });
      clearTimeout(pongTimer);
      pongTimer = setTimeout(() => ws && ws.close(), 9000);
    }, 15000);
  };
  ws.onmessage = (ev) => {
    let m; try { m = JSON.parse(ev.data); } catch { return; }
    handle(m);
  };
  ws.onclose = () => {
    clearInterval(pingTimer); clearTimeout(pongTimer);
    ws = null;
    if (closedByUs) return;
    setConn('offline');
    retryTimer = setTimeout(() => !closedByUs && connect(), backoff);
    backoff = Math.min(backoff * 1.7, 5000);
  };
  ws.onerror = () => {};
}

export function disconnect() {
  closedByUs = true;
  clearInterval(pingTimer);
  if (ws) ws.close();
  ws = null;
}

const open = () => ws && ws.readyState === 1;
function raw(msg) { if (open()) ws.send(JSON.stringify(msg)); }

/** queue ops for the room (batched ~25ms) */
export function sendOps(ops) {
  if (!ops.length) return;
  if (!open() || S.conn !== 'online') { offlineOps.push(...ops); return; }
  outbox.push(...ops);
  if (!flushTimer) flushTimer = setTimeout(flush, 25);
}
function flush() {
  flushTimer = 0;
  if (!outbox.length) return;
  for (let i = 0; i < outbox.length; i += 400) raw({ t: 'ops', ops: outbox.slice(i, i + 400) });
  outbox = [];
}
export const sendLive = (msg) => raw({ t: 'live', ...msg });
export const sendCursor = (x, y, laser) => raw({ t: 'cur', x: Math.round(x * 10) / 10, y: Math.round(y * 10) / 10, l: laser ? 1 : 0 });
export const sendCursorOff = () => raw({ t: 'cur', off: 1 });
export const sendMe = () => raw({ t: 'me', name: S.me.name, col: S.me.col });

/* ───────── incoming ───────── */
export function applyOp(op) {
  switch (op.k) {
    case 'set': {
      S.objs.set(op.o.id, { ...op.o });
      trackZ(op.o); dirtyOrder();
      break;
    }
    case 'p': {
      const o = S.objs.get(op.id);
      if (!o) break;
      Object.assign(o, op.p);
      if ('z' in op.p) { trackZ(o); dirtyOrder(); }
      break;
    }
    case 'del':
      for (const id of op.ids) { S.objs.delete(id); S.sel.delete(id); }
      dirtyOrder();
      break;
    case 'clr':
      S.objs.clear(); S.sel.clear(); dirtyOrder();
      break;
  }
}

function userFor(id) {
  let u = S.users.get(id);
  if (!u) { u = { id, name: 'Guest', col: '#868e96', x: null, y: null, tx: 0, ty: 0, seen: 0, off: true, trail: [] }; S.users.set(id, u); }
  return u;
}

function handle(m) {
  switch (m.t) {
    case 'init': {
      S.me.id = m.cid;
      S.objs.clear(); S.live.clear(); dirtyOrder();
      for (const o of m.objs) { S.objs.set(o.id, o); trackZ(o); }
      dirtyOrder();
      for (const id of [...S.sel]) if (!S.objs.has(id)) S.sel.delete(id);
      setUsers(m.users);
      setConn('online');
      if (offlineOps.length) { // replay edits made while offline
        const ops = offlineOps.splice(0);
        for (const op of ops) applyOp(op);
        sendOps(ops);
      }
      bus.emit('init');
      bus.emit('selection');
      requestRender();
      break;
    }
    case 'ops':
      for (const op of m.ops) {
        applyOp(op);
        if (op.k === 'set') { for (const k of [...S.live.keys()]) if (k === m.from + ':' + op.o.id) S.live.delete(k); }
      }
      bus.emit('remote-ops', m.ops);
      requestRender();
      break;
    case 'live': {
      const key = m.from + ':' + m.id;
      if (m.end) { S.live.delete(key); requestRender(); break; }
      if (m.o) { S.live.set(key, { ...m.o, _t: performance.now() }); }
      else if (m.a) {
        let o = S.live.get(key);
        if (!o) {
          const st = m.st || {};
          o = { id: m.id, t: 'pen', x: 0, y: 0, w: 1, h: 1, ow: 1, oh: 1, pts: [], c: st.c || '#1e1e1e', s: st.s || 4, o: st.o ?? 1, hl: !!st.hl, live: true };
          S.live.set(key, o);
        }
        o.pts.push(...m.a);
        o._t = performance.now();
      }
      requestRender();
      break;
    }
    case 'cur': {
      const u = userFor(m.from);
      if (m.off) { u.off = true; break; }
      u.tx = m.x; u.ty = m.y; u.seen = performance.now();
      if (u.x == null || u.off) { u.x = m.x; u.y = m.y; }
      u.off = false;
      if (m.l) { u.trail.push({ x: m.x, y: m.y, t: performance.now() }); }
      requestRender();
      break;
    }
    case 'users': setUsers(m.list); break;
    case 'pong': clearTimeout(pongTimer); break;
    case 'err': bus.emit('error', m.msg); if (m.msg === 'Room is full' || m.msg === 'Invalid room code') disconnect(); break;
  }
}

function setUsers(list) {
  const ids = new Set();
  for (const u of list) {
    if (u.id === S.me.id) continue;
    ids.add(u.id);
    const e = userFor(u.id);
    e.name = u.name; e.col = u.col;
  }
  for (const id of [...S.users.keys()]) if (!ids.has(id)) S.users.delete(id);
  bus.emit('users');
  requestRender();
}

// drop abandoned live strokes (someone's connection died mid-stroke)
setInterval(() => {
  const now = performance.now();
  let dirty = false;
  for (const [k, o] of S.live) if (now - (o._t || 0) > 8000) { S.live.delete(k); dirty = true; }
  if (dirty) requestRender();
}, 3000);

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && !closedByUs && !open() && S.room) { backoff = 200; if (!ws) connect(); }
});
window.addEventListener('online', () => { if (!closedByUs && !open() && !ws) connect(); });
