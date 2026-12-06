'use strict';
/**
 * Drawsss server — anonymous multi-user drawing rooms.
 *  - static files (public/)
 *  - WebSocket sync at /ws   (rooms are created on first join, no accounts)
 *  - POST /api/upload        (image uploads, content-sniffed, content-addressed)
 *  - GET  /api/info          (LAN addresses so phones can join from QR)
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const os = require('os');
const { WebSocketServer } = require('ws');

const PORT = +process.env.PORT || 3000;
const HOST = process.env.HOST || '0.0.0.0';
const DATA = process.env.DATA_DIR || path.join(__dirname, 'data');
const ROOM_DIR = path.join(DATA, 'rooms');
const UP_DIR = path.join(DATA, 'uploads');
const PUBLIC = path.join(__dirname, 'public');
const MAX_OBJECTS = 30000;
const MAX_CLIENTS = 60;
const MAX_UPLOAD = 8 * 1024 * 1024;
const ROOM_TTL_MS = 30 * 24 * 3600 * 1000;
const ROOM_RE = /^[A-Z0-9]{4,12}$/;

fs.mkdirSync(ROOM_DIR, { recursive: true });
fs.mkdirSync(UP_DIR, { recursive: true });

/* ------------------------------------------------------------------ */
/* Validation: never trust a client. Whitelist every field.            */
/* ------------------------------------------------------------------ */
const TYPES = new Set(['pen', 'rect', 'ellipse', 'tri', 'diamond', 'star', 'hex', 'line', 'arrow', 'text', 'icon', 'img']);
const num = (v) => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) < 1e7;
const str = (max, re) => (v) => typeof v === 'string' && v.length <= max && (!re || re.test(v));
const COLOR = /^(#[0-9a-fA-F]{3,8}|)$/;
const FIELDS = {
  x: num, y: num, w: num, h: num, r: num, z: num, s: num, o: num, d: num, rc: num,
  ow: num, oh: num, fs: num,
  hl: (v) => v === 0 || v === 1 || typeof v === 'boolean',
  c: str(16, COLOR), f: str(16, COLOR), bg: str(16, COLOR),
  pts: (v) => Array.isArray(v) && v.length <= 80000 && v.every(num),
  tx: str(10000),
  ff: str(16, /^[a-z]+$/),
  ta: str(8, /^[a-z]+$/),
  ic: str(100, /^[a-z0-9][a-z0-9-]*:[a-z0-9][a-z0-9-]*$/i),
  src: str(700, /^(https:\/\/[^\s"'<>]+|\/u\/[a-f0-9]{24}\.(png|jpg|webp|gif))$/),
  cr: str(240),
};
function cleanFields(o, out) {
  for (const k in FIELDS) if (o[k] !== undefined && FIELDS[k](o[k])) out[k] = o[k];
  return out;
}
function cleanObj(o) {
  if (!o || typeof o !== 'object') return null;
  if (!str(40, /^[\w-]+$/)(o.id) || !TYPES.has(o.t)) return null;
  return cleanFields(o, { id: o.id, t: o.t });
}
const cleanPatch = (p) => (p && typeof p === 'object' ? cleanFields(p, {}) : null);
const cleanName = (s) => String(s || 'Guest').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 24) || 'Guest';
const cleanCol = (s) => (/^#[0-9a-fA-F]{6}$/.test(s) ? s : '#6741d9');

/* ------------------------------------------------------------------ */
/* Rooms                                                               */
/* ------------------------------------------------------------------ */
const rooms = new Map();

function roomFile(code) { return path.join(ROOM_DIR, code + '.json'); }

function getRoom(code) {
  let r = rooms.get(code);
  if (r) return r;
  r = { code, objs: new Map(), clients: new Set(), dirty: false, timer: null, touched: Date.now() };
  try {
    const raw = JSON.parse(fs.readFileSync(roomFile(code), 'utf8'));
    for (const o of raw.objs || []) { const c = cleanObj(o); if (c) r.objs.set(c.id, c); }
  } catch { /* new room */ }
  rooms.set(code, r);
  return r;
}

function saveRoom(r) {
  r.timer = null;
  if (!r.dirty) return;
  r.dirty = false;
  const file = roomFile(r.code);
  if (!r.objs.size) { fs.rm(file, { force: true }, () => {}); return; }
  const tmp = file + '.tmp';
  fs.writeFile(tmp, JSON.stringify({ code: r.code, saved: Date.now(), objs: [...r.objs.values()] }), (err) => {
    if (!err) fs.rename(tmp, file, () => {});
  });
}
function markDirty(r) {
  r.dirty = true;
  r.touched = Date.now();
  if (!r.timer) r.timer = setTimeout(() => saveRoom(r), 1500);
}

function applyOps(r, ops) {
  const good = [];
  for (const op of ops) {
    if (!op || typeof op !== 'object') continue;
    if (op.k === 'set') {
      const o = cleanObj(op.o);
      if (!o) continue;
      if (!r.objs.has(o.id) && r.objs.size >= MAX_OBJECTS) continue;
      r.objs.set(o.id, o);
      good.push({ k: 'set', o });
    } else if (op.k === 'p') {
      const cur = typeof op.id === 'string' && r.objs.get(op.id);
      const p = cleanPatch(op.p);
      if (!cur || !p) continue;
      Object.assign(cur, p);
      good.push({ k: 'p', id: op.id, p });
    } else if (op.k === 'del') {
      if (!Array.isArray(op.ids)) continue;
      const ids = op.ids.filter((i) => typeof i === 'string' && r.objs.delete(i));
      if (ids.length) good.push({ k: 'del', ids });
    } else if (op.k === 'clr') {
      r.objs.clear();
      good.push({ k: 'clr' });
    }
  }
  return good;
}

function send(ws, msg) { if (ws.readyState === 1) ws.send(typeof msg === 'string' ? msg : JSON.stringify(msg)); }
function bcast(r, msg, except) {
  const s = JSON.stringify(msg);
  for (const c of r.clients) if (c !== except) send(c, s);
}
function userList(r) { return [...r.clients].map((c) => ({ id: c.cid, name: c.uname, col: c.ucol })); }

/* ------------------------------------------------------------------ */
/* HTTP                                                                */
/* ------------------------------------------------------------------ */
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json',
};
const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src https://fonts.gstatic.com",
  "img-src 'self' data: blob: https:",
  "connect-src 'self' ws: wss: https://api.iconify.design https://api.openverse.org https://commons.wikimedia.org",
  "object-src 'none'", "base-uri 'self'", "frame-ancestors 'self'",
].join('; ');

function lanUrls() {
  const out = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const i of list || []) if (i.family === 'IPv4' && !i.internal) out.push(`http://${i.address}:${PORT}`);
  }
  return out;
}

const upHits = new Map(); // ip -> [timestamps]
function uploadAllowed(ip) {
  const now = Date.now();
  const a = (upHits.get(ip) || []).filter((t) => now - t < 3600e3);
  if (a.length >= 120) { upHits.set(ip, a); return false; }
  a.push(now); upHits.set(ip, a); return true;
}

function sniff(b) {
  if (b.length < 12) return null;
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'png';
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpg';
  if (b.toString('ascii', 0, 4) === 'GIF8') return 'gif';
  if (b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP') return 'webp';
  return null;
}

function serveFile(res, file, extra = {}) {
  fs.readFile(file, (err, buf) => {
    if (err) { res.writeHead(404, { 'content-type': 'text/plain' }); return res.end('Not found'); }
    res.writeHead(200, {
      'content-type': MIME[path.extname(file)] || 'application/octet-stream',
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
      'content-security-policy': CSP,
      ...extra,
    });
    res.end(buf);
  });
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  const p = decodeURIComponent(url.pathname);

  // The static client may be hosted elsewhere (e.g. GitHub Pages): allow it to call the API / load uploads.
  if (p.startsWith('/api/') || p.startsWith('/u/')) {
    res.setHeader('access-control-allow-origin', '*');
    res.setHeader('access-control-allow-headers', 'content-type');
    res.setHeader('cross-origin-resource-policy', 'cross-origin');
    if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
  }

  if (req.method === 'GET' && p === '/')  { /* fallthrough below */ }
  if (req.method === 'GET' && p === '/api/info') {
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    return res.end(JSON.stringify({ lan: lanUrls(), rooms: rooms.size }));
  }

  if (req.method === 'POST' && p === '/api/upload') {
    const ip = req.socket.remoteAddress || '?';
    if (!uploadAllowed(ip)) { res.writeHead(429); return res.end('Too many uploads'); }
    const chunks = []; let size = 0; let dead = false;
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_UPLOAD) { dead = true; res.writeHead(413); res.end('Too large'); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      if (dead) return;
      const buf = Buffer.concat(chunks);
      const ext = sniff(buf);
      if (!ext) { res.writeHead(415); return res.end('Unsupported image'); }
      const name = crypto.createHash('sha256').update(buf).digest('hex').slice(0, 24) + '.' + ext;
      const file = path.join(UP_DIR, name);
      const done = () => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ url: '/u/' + name })); };
      fs.access(file, (e) => (e ? fs.writeFile(file, buf, (we) => (we ? (res.writeHead(500), res.end('Error')) : done())) : done()));
    });
    return;
  }

  if (req.method === 'GET' && p.startsWith('/u/')) {
    const name = p.slice(3);
    if (!/^[a-f0-9]{24}\.(png|jpg|webp|gif)$/.test(name)) { res.writeHead(404); return res.end(); }
    return serveFile(res, path.join(UP_DIR, name), { 'cache-control': 'public, max-age=31536000, immutable' });
  }

  if (req.method === 'GET' && p === '/vendor/qrcode.js') {
    return serveFile(res, path.join(__dirname, 'node_modules/qrcode-generator/dist/qrcode.js'), { 'cache-control': 'public, max-age=86400' });
  }

  if (req.method === 'GET' || req.method === 'HEAD') {
    if (p === '/' || p.startsWith('/r/')) { // <base href="/"> so relative asset paths work under /r/CODE too
      return fs.readFile(path.join(PUBLIC, 'index.html'), 'utf8', (err, html) => {
        if (err) { res.writeHead(500); return res.end(); }
        res.writeHead(200, { 'content-type': MIME['.html'], 'cache-control': 'no-cache', 'x-content-type-options': 'nosniff', 'content-security-policy': CSP });
        res.end(html.replace('<base href="./">', '<base href="/">'));
      });
    }
    const file = path.normalize(path.join(PUBLIC, p));
    if (!file.startsWith(PUBLIC + path.sep)) { res.writeHead(403); return res.end(); }
    return serveFile(res, file, { 'cache-control': 'no-cache' });
  }
  res.writeHead(405); res.end();
});

/* ------------------------------------------------------------------ */
/* WebSocket                                                           */
/* ------------------------------------------------------------------ */
const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 4 * 1024 * 1024 });

wss.on('connection', (ws) => {
  ws.isAlive = true;
  ws.tokens = 600;
  ws.room = null;
  ws.on('pong', () => { ws.isAlive = true; });

  ws.on('message', (data, isBinary) => {
    if (isBinary) return;
    // token bucket: refill ~400/s, burst 600
    const now = Date.now();
    ws.tokens = Math.min(600, ws.tokens + ((now - (ws.last || now)) / 1000) * 400);
    ws.last = now;
    if (--ws.tokens < 0) return;

    let m;
    try { m = JSON.parse(data.toString()); } catch { return; }
    if (!m || typeof m !== 'object') return;

    if (m.t === 'hello') {
      if (ws.room) return;
      const code = String(m.room || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
      if (!ROOM_RE.test(code)) return send(ws, { t: 'err', msg: 'Invalid room code' });
      const r = getRoom(code);
      if (r.clients.size >= MAX_CLIENTS) return send(ws, { t: 'err', msg: 'Room is full' });
      ws.cid = /^[\w-]{4,24}$/.test(m.cid) ? m.cid : crypto.randomBytes(6).toString('hex');
      for (const c of r.clients) if (c.cid === ws.cid) ws.cid += 'x'; // same id in two tabs
      ws.uname = cleanName(m.name);
      ws.ucol = cleanCol(m.col);
      ws.room = r;
      r.clients.add(ws);
      r.touched = Date.now();
      send(ws, { t: 'init', cid: ws.cid, objs: [...r.objs.values()], users: userList(r) });
      bcast(r, { t: 'users', list: userList(r) }, ws);
      return;
    }

    const r = ws.room;
    if (!r) return;

    switch (m.t) {
      case 'ops': {
        if (!Array.isArray(m.ops) || m.ops.length > 2000) return;
        const good = applyOps(r, m.ops);
        if (good.length) { markDirty(r); bcast(r, { t: 'ops', from: ws.cid, ops: good }, ws); }
        break;
      }
      case 'live': { // ephemeral in-progress stroke chunk / draft shape — relayed, never stored
        const out = { t: 'live', from: ws.cid, id: typeof m.id === 'string' ? m.id.slice(0, 40) : '' };
        if (Array.isArray(m.a) && m.a.length <= 600 && m.a.every(num)) out.a = m.a;
        if (m.st && typeof m.st === 'object') out.st = cleanFields(m.st, {});
        if (m.o) { const o = cleanObj(m.o); if (o) out.o = o; }
        if (m.end) out.end = 1;
        bcast(r, out, ws);
        break;
      }
      case 'cur': {
        if (m.off) return bcast(r, { t: 'cur', from: ws.cid, off: 1 }, ws);
        if (num(m.x) && num(m.y)) bcast(r, { t: 'cur', from: ws.cid, x: m.x, y: m.y, l: m.l ? 1 : 0 }, ws);
        break;
      }
      case 'me': {
        ws.uname = cleanName(m.name);
        ws.ucol = cleanCol(m.col);
        bcast(r, { t: 'users', list: userList(r) });
        break;
      }
      case 'ping': send(ws, { t: 'pong' }); break;
    }
  });

  ws.on('close', () => {
    const r = ws.room;
    if (!r) return;
    r.clients.delete(ws);
    r.touched = Date.now();
    bcast(r, { t: 'users', list: userList(r) });
    bcast(r, { t: 'cur', from: ws.cid, off: 1 });
    if (!r.clients.size) { saveRoom(r); setTimeout(() => { if (!r.clients.size && rooms.get(r.code) === r) rooms.delete(r.code); }, 60e3); }
  });
  ws.on('error', () => {});
});

// heartbeat: drop dead sockets (phones that went to sleep, etc.)
setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.isAlive) { ws.terminate(); continue; }
    ws.isAlive = false;
    try { ws.ping(); } catch { /* ignore */ }
  }
}, 25000).unref();

// housekeeping: expire old rooms + uploads
function sweep() {
  const cutoff = Date.now() - ROOM_TTL_MS;
  for (const dir of [ROOM_DIR, UP_DIR]) {
    fs.readdir(dir, (e, files) => {
      if (e) return;
      for (const f of files) {
        const fp = path.join(dir, f);
        fs.stat(fp, (se, st) => {
          if (se || st.mtimeMs > cutoff) return;
          const code = f.replace(/\.json$/, '');
          if (dir === ROOM_DIR && rooms.has(code)) return;
          fs.rm(fp, { force: true }, () => {});
        });
      }
    });
  }
}
sweep();
setInterval(sweep, 6 * 3600e3).unref();

function shutdown() {
  for (const r of rooms.values()) { r.dirty = true; saveRoom(r); }
  setTimeout(() => process.exit(0), 300);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

server.listen(PORT, HOST, () => {
  console.log(`\n  Drawsss is running`);
  console.log(`  Local:   http://localhost:${PORT}`);
  for (const u of lanUrls()) console.log(`  Network: ${u}   <- open this on your phone (same Wi-Fi)`);
  console.log('');
});
