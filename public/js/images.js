// Image cache for icons (Iconify) and photos. Tries CORS-clean first so export works,
// falls back to a plain load so the picture still shows if a host sends no CORS headers.
import { bus } from './store.js';
import { assetUrl } from './util.js';

const cache = new Map();

export const ICONIFY = 'https://api.iconify.design';

export function iconUrl(ic, color, h = 256) {
  const i = ic.indexOf(':');
  const prefix = ic.slice(0, i), name = ic.slice(i + 1);
  return `${ICONIFY}/${prefix}/${name}.svg?color=${encodeURIComponent(color || '#1e1e1e')}&height=${h}`;
}

function load(e, url, cors) {
  const img = new Image();
  if (cors) img.crossOrigin = 'anonymous';
  img.decoding = 'async';
  img.onload = () => { e.img = img; e.ok = true; e.tainted = !cors; bus.emit('imgload'); };
  img.onerror = () => {
    if (cors) load(e, url, false);
    else { e.err = true; bus.emit('imgload'); }
  };
  img.src = url;
}

export function getImage(url) {
  url = assetUrl(url);
  let e = cache.get(url);
  if (!e) {
    e = { img: null, ok: false, err: false, tainted: false };
    cache.set(url, e);
    load(e, url, true);
  }
  return e;
}

export function preload(url) {
  return new Promise((res, rej) => {
    const e = getImage(url), t0 = performance.now();
    const t = setInterval(() => {
      if (e.ok) { clearInterval(t); res(e.img); }
      else if (e.err || performance.now() - t0 > 20000) { clearInterval(t); rej(new Error('load failed')); }
    }, 40);
  });
}
