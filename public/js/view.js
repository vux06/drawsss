// Camera: pan / zoom / animated fit.
import { S, bus, unionBox, viewCenter } from './store.js';
import { requestRender } from './render.js';
import { clamp } from './util.js';

export const MIN_Z = 0.04, MAX_Z = 20;
let anim = 0;

export function setView(x, y, z = S.view.z) {
  S.view = { x, y, z: clamp(z, MIN_Z, MAX_Z) };
  bus.emit('view');
  requestRender();
}

export function zoomAt(sx, sy, f) {
  const v = S.view, z = clamp(v.z * f, MIN_Z, MAX_Z);
  const wx = (sx - v.x) / v.z, wy = (sy - v.y) / v.z;
  setView(sx - wx * z, sy - wy * z, z);
}

export function zoomCenter(f) { zoomAt(S.size.w / 2, S.size.h / 2, f); }

export function animateTo(x, y, z, ms = 280) {
  cancelAnimationFrame(anim);
  const a = { ...S.view }, t0 = performance.now();
  S.anim = true;
  const step = (t) => {
    const k = clamp((t - t0) / ms, 0, 1), e = 1 - Math.pow(1 - k, 3);
    // interpolate zoom in log space so it feels even
    const zz = Math.exp(Math.log(a.z) + (Math.log(z) - Math.log(a.z)) * e);
    setView(a.x + (x - a.x) * e, a.y + (y - a.y) * e, zz);
    if (k < 1) anim = requestAnimationFrame(step); else { S.anim = false; requestRender(); }
  };
  anim = requestAnimationFrame(step);
}

export function fitContent(list) {
  const objs = list || [...S.objs.values()];
  const u = unionBox(objs);
  const { w, h } = S.size;
  if (!u) { animateTo(w / 2, h / 2, 1); return; }
  const padX = w < 720 ? 24 : 110, padTop = 80, padBot = w < 720 ? 90 : 50;
  const z = clamp(Math.min((w - padX * 2) / Math.max(u.w, 1), (h - padTop - padBot) / Math.max(u.h, 1)), MIN_Z, 1.6);
  animateTo(w / 2 - (u.x + u.w / 2) * z, padTop + (h - padTop - padBot) / 2 - (u.y + u.h / 2) * z, z);
}

export function resetZoom() {
  const c = viewCenter();
  animateTo(S.size.w / 2 - c.x, S.size.h / 2 - c.y, 1);
}
