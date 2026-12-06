// Export the board as PNG / JSON, and import a JSON board file.
import { S, sorted, unionBox, pub, nextZ, viewCenter } from './store.js';
import { drawObj } from './render.js';
import { insertMany } from './actions.js';
import { download, toast, uid } from './util.js';

export async function exportPNG() {
  const objs = sorted();
  if (!objs.length) return toast('The board is empty — draw something first');
  const u = unionBox(objs), pad = 48;
  const W = u.w + pad * 2, H = u.h + pad * 2;
  const scale = Math.min(2, 4096 / Math.max(W, H));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(W * scale)); c.height = Math.max(1, Math.round(H * scale));
  const ctx = c.getContext('2d');
  ctx.fillStyle = S.dark ? '#17171f' : '#ffffff';
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.scale(scale, scale);
  ctx.translate(pad - u.x, pad - u.y);
  S.exporting = true;
  try { for (const o of objs) drawObj(ctx, o, scale / S.size.dpr); } finally { S.exporting = false; }
  const blob = await new Promise((res) => c.toBlob(res, 'image/png'));
  if (!blob) return toast('Export failed', true);
  download(blob, `drawsss-${S.room}.png`);
  toast('Saved as PNG');
}

export function exportJSON() {
  const data = { app: 'drawsss', v: 1, room: S.room, saved: new Date().toISOString(), objs: sorted().map(pub) };
  download(new Blob([JSON.stringify(data)], { type: 'application/json' }), `drawsss-${S.room}.json`);
  toast('Board file saved');
}

export async function importJSON(file) {
  try {
    const data = JSON.parse(await file.text());
    if (!data || !Array.isArray(data.objs)) throw new Error('format');
    const list = data.objs.filter((o) => o && typeof o === 'object' && o.t).sort((a, b) => (a.z || 0) - (b.z || 0)).slice(0, 5000);
    if (!list.length) return toast('That file has no drawings in it', true);
    const u = unionBox(list.map((o) => ({ ...o })));
    const c = viewCenter();
    const dx = u ? c.x - (u.x + u.w / 2) : 0, dy = u ? c.y - (u.y + u.h / 2) : 0;
    const fresh = list.map((o) => ({ ...o, id: uid(), x: (o.x || 0) + dx, y: (o.y || 0) + dy, z: nextZ() }));
    insertMany(fresh);
    toast(`Added ${fresh.length} items`);
  } catch {
    toast('That doesn’t look like a Drawsss board file', true);
  }
}
