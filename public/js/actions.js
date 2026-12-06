// Local edits: apply + broadcast + undo/redo history.
import { S, bus, pub, nextZ, prevZ, sorted, dirtyOrder } from './store.js';
import { sendOps, applyOp } from './net.js';
import { requestRender } from './render.js';
import { uid } from './util.js';

const undoStack = [], redoStack = [];
const LIMIT = 300;

export const opSet = (o) => ({ k: 'set', o: pub(o) });
export const opDel = (ids) => ({ k: 'del', ids: [...ids] });
export const opPatch = (id, p) => ({ k: 'p', id, p });

/** apply ops locally and send them */
export function run(ops) {
  for (const op of ops) applyOp(op);
  sendOps(ops);
  afterChange();
}

function afterChange() {
  for (const id of [...S.sel]) if (!S.objs.has(id)) S.sel.delete(id);
  bus.emit('selection');
  bus.emit('history');
  requestRender();
}

/** apply `redo` now and remember how to undo it */
export function commit(redo, undo) {
  run(redo);
  push(redo, undo);
}

/** remember an edit that was already applied live (e.g. a finished drag) */
export function push(redo, undo) {
  undoStack.push({ redo, undo });
  if (undoStack.length > LIMIT) undoStack.shift();
  redoStack.length = 0;
  bus.emit('history');
}

export function undo() {
  const e = undoStack.pop();
  if (!e) return;
  run(e.undo);
  redoStack.push(e);
  bus.emit('history');
}
export function redo() {
  const e = redoStack.pop();
  if (!e) return;
  run(e.redo);
  undoStack.push(e);
  bus.emit('history');
}
export const canUndo = () => undoStack.length > 0;
export const canRedo = () => redoStack.length > 0;
export function resetHistory() { undoStack.length = 0; redoStack.length = 0; bus.emit('history'); }

/* ───────── higher-level actions ───────── */
export function addObj(o, { select = true } = {}) {
  if (o.z == null) o.z = nextZ();
  commit([opSet(o)], [opDel([o.id])]);
  if (select) { S.sel = new Set([o.id]); bus.emit('selection'); }
  return o;
}

export function deleteObjs(ids) {
  const objs = ids.map((i) => S.objs.get(i)).filter(Boolean);
  if (!objs.length) return;
  commit([opDel(objs.map((o) => o.id))], objs.map(opSet));
}

/** patch many objects at once (single undo step). patches: [[id, {k:v}], …] */
export function patchObjs(patches) {
  const redo = [], undo = [];
  for (const [id, p] of patches) {
    const o = S.objs.get(id);
    if (!o) continue;
    const before = {};
    let changed = false;
    for (const k in p) { before[k] = o[k]; if (o[k] !== p[k]) changed = true; }
    if (!changed) continue;
    redo.push(opPatch(id, p));
    undo.push(opPatch(id, before));
  }
  if (redo.length) commit(redo, undo);
}

export function duplicate(ids, offset = 24) {
  const src = ids.map((i) => S.objs.get(i)).filter(Boolean).sort((a, b) => (a.z || 0) - (b.z || 0));
  if (!src.length) return [];
  const copies = src.map((o) => {
    const c = pub(o);
    c.id = uid(); c.z = nextZ(); c.x += offset; c.y += offset;
    return c;
  });
  commit(copies.map((c) => ({ k: 'set', o: c })), [opDel(copies.map((c) => c.id))]);
  S.sel = new Set(copies.map((c) => c.id));
  bus.emit('selection');
  return copies;
}

export function arrange(ids, where) {
  const src = ids.map((i) => S.objs.get(i)).filter(Boolean).sort((a, b) => (a.z || 0) - (b.z || 0));
  if (!src.length) return;
  const patches = src.map((o) => [o.id, { z: where === 'front' ? nextZ() : 0 }]);
  if (where === 'back') {
    const base = prevZ() - src.length;
    S.zmin = base;
    src.forEach((o, i) => { patches[i][1].z = base + i; });
  }
  patchObjs(patches);
  dirtyOrder();
}

export function clearBoard() {
  const all = sorted().slice();
  if (!all.length) return;
  commit([{ k: 'clr' }], all.map(opSet));
}

export function insertMany(objs) {
  if (!objs.length) return;
  commit(objs.map(opSet), [opDel(objs.map((o) => o.id))]);
  S.sel = new Set(objs.map((o) => o.id));
  bus.emit('selection');
}
