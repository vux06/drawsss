const SERVER = ((window.DRAWSSS && window.DRAWSSS.server) || '').replace(/\/+$/, '');
export const remote = !!SERVER;
export const httpUrl = (p) => SERVER + p;
export const wsUrl = () => (SERVER ? SERVER.replace(/^http/, 'ws') : (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host) + '/ws';
export const assetUrl = (u) => (u.startsWith('/u/') ? SERVER + u : u);
/** link others can open to join; uses ?room= when the page is a static host (GitHub Pages) */
export const roomLink = (base, code) => (SERVER ? `${base}${location.pathname.replace(/[^/]*$/, '')}?room=${code}` : `${base}/r/${code}`);

export const $ = (s, r = document) => r.querySelector(s);
export const $$ = (s, r = document) => [...r.querySelectorAll(s)];
export const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
export const lerp = (a, b, t) => a + (b - a) * t;
export const hypot = Math.hypot;
export const r2 = (v) => Math.round(v * 100) / 100;

export function uid() {
  const a = new Uint8Array(8);
  crypto.getRandomValues(a);
  return [...a].map((b) => (b % 36).toString(36)).join('');
}

export function throttle(fn, ms) {
  let t = 0, timer = 0, lastArgs;
  return (...args) => {
    lastArgs = args;
    const now = performance.now();
    if (now - t >= ms) { t = now; fn(...args); }
    else if (!timer) timer = setTimeout(() => { timer = 0; t = performance.now(); fn(...lastArgs); }, ms - (now - t));
  };
}

export function toast(msg, err = false, ms = 3100) {
  const el = document.createElement('div');
  el.className = 'toast' + (err ? ' err' : '');
  el.textContent = msg;
  $('#toasts').append(el);
  setTimeout(() => el.remove(), ms);
}

const ADJ = ['Brave', 'Calm', 'Clever', 'Cosmic', 'Cozy', 'Daring', 'Eager', 'Fuzzy', 'Gentle', 'Happy', 'Jolly', 'Lucky', 'Merry', 'Nimble', 'Plucky', 'Quick', 'Sunny', 'Swift', 'Witty', 'Zesty'];
const ANI = ['Otter', 'Panda', 'Fox', 'Koala', 'Falcon', 'Gecko', 'Heron', 'Ibex', 'Lynx', 'Manta', 'Newt', 'Owl', 'Puffin', 'Quokka', 'Raven', 'Seal', 'Tiger', 'Wombat', 'Yak', 'Zebra'];
export const randomName = () => `${ADJ[Math.floor(Math.random() * ADJ.length)]} ${ANI[Math.floor(Math.random() * ANI.length)]}`;

export const USER_COLORS = ['#e03131', '#d6336c', '#9c36b5', '#6741d9', '#3b5bdb', '#1c7ed6', '#0c8599', '#099268', '#2f9e44', '#e8590c', '#c92a2a', '#5f3dc4'];
export const randomColor = () => USER_COLORS[Math.floor(Math.random() * USER_COLORS.length)];

const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export function newRoomCode() {
  const a = new Uint8Array(6);
  crypto.getRandomValues(a);
  return [...a].map((b) => CODE_CHARS[b % CODE_CHARS.length]).join('');
}
export const normCode = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
export const fmtCode = (c) => (c.length === 6 ? c.slice(0, 3) + '-' + c.slice(3) : c);

export function download(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}

export const store = {
  get(k, d) { try { const v = localStorage.getItem('drawsss.' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('drawsss.' + k, JSON.stringify(v)); } catch { /* private mode */ } },
};
