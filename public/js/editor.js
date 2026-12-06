// In-place text / sticky-note editing: a textarea laid over the canvas that matches the object.
import { S, bus, ink, layout, fontCss, toScreen, nextZ } from './store.js';
import { requestRender } from './render.js';
import { addObj, deleteObjs, patchObjs } from './actions.js';
import { setTool } from './tools.js';
import { uid } from './util.js';

const ta = document.getElementById('texted');
let cur = null; // {o, isNew, orig}

export function initEditor() {
  bus.on('edit-text', open);
  bus.on('commit-edit', commit);
  bus.on('view', () => { if (cur) commit(); });
  ta.addEventListener('input', fit);
  ta.addEventListener('blur', () => setTimeout(commit, 0));
  ta.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Escape') { e.preventDefault(); cancel(); }
    else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); commit(); }
  });
}

function open({ id, x, y, note }) {
  if (cur) commit();
  let o, isNew = false;
  if (id) {
    const src = S.objs.get(id);
    if (!src || src.t !== 'text') return;
    o = { ...src };
  } else {
    isNew = true;
    const s = S.style;
    o = { id: uid(), t: 'text', x, y, tx: '', fs: note ? 26 : s.fs, ff: s.ff, c: note ? '#1e1e1e' : s.c, o: s.o };
    if (note) { o.bg = s.nb; o.w = 230; o.x = x - 115; o.y = y - 90; }
    else o.y = y - o.fs * 0.62;
  }
  cur = { o, isNew, orig: o.tx };
  S.editing = { id: o.id };
  S.sel = new Set();
  bus.emit('selection');
  ta.hidden = false;
  ta.value = o.tx;
  ta.wrap = o.w ? 'soft' : 'off';
  fit();
  requestRender();
  ta.focus({ preventScroll: true });
  ta.setSelectionRange(ta.value.length, ta.value.length);
}

function fit() {
  if (!cur) return;
  const o = cur.o, z = S.view.z;
  const probe = { ...o, tx: ta.value || ' ', _lk: null };
  const L = layout(probe);
  const p = toScreen(o.x, o.y);
  const pad = L.pad * z;
  const fsPx = Math.max(16, o.fs * z); // iOS zooms the page for inputs under 16px
  const ratio = fsPx / (o.fs * z);
  ta.style.left = p.x + 'px';
  ta.style.top = p.y + 'px';
  ta.style.font = fontCss(o, fsPx);
  ta.style.lineHeight = '1.25';
  ta.style.padding = pad + 'px';
  ta.style.color = o.bg ? o.c : ink(o.c);
  ta.style.background = o.bg || 'transparent';
  ta.style.borderRadius = o.bg ? Math.min(8, o.fs * 0.3) * z + 'px' : '4px';
  ta.style.whiteSpace = o.w ? 'pre-wrap' : 'pre';
  ta.style.width = Math.max(L.w * z * ratio + (o.w ? 0 : 8 + fsPx * 0.3), 24) + 'px';
  ta.style.height = Math.max(L.h * z * ratio, fsPx * 1.25 + pad * 2) + 'px';
  ta.style.transformOrigin = 'center';
  ta.style.transform = o.r ? `rotate(${o.r}rad)` : '';
  ta.style.opacity = o.o ?? 1;
}

function commit() {
  if (!cur) return;
  const { o, isNew } = cur;
  const val = ta.value.replace(/\s+$/g, '');
  cur = null; S.editing = null;
  ta.hidden = true; ta.value = '';
  if (isNew) {
    if (val.trim()) {
      o.tx = val; o.z = nextZ();
      addObj(o, { select: true });
      if (!S.lock) setTool('select');
    }
  } else {
    const src = S.objs.get(o.id);
    if (src) {
      if (!val.trim()) deleteObjs([o.id]);
      else if (val !== src.tx) patchObjs([[o.id, { tx: val }]]);
      S.sel = new Set([o.id]); bus.emit('selection');
    }
  }
  requestRender();
}

function cancel() {
  if (!cur) return;
  const id = cur.o.id, wasNew = cur.isNew;
  cur = null; S.editing = null;
  ta.hidden = true; ta.value = '';
  if (!wasNew && S.objs.has(id)) { S.sel = new Set([id]); bus.emit('selection'); }
  requestRender();
}
