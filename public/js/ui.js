// UI chrome: toolbar, style panel, menus, people, share, zoom, status.
import { S, bus, FONTS, isShape, isLine } from './store.js';
import { $, $$, toast, fmtCode, store, USER_COLORS, httpUrl, roomLink, remote } from './util.js';
import { hydrateIcons, ico } from './icons.js';
import { requestRender } from './render.js';
import { setTool } from './tools.js';
import { zoomCenter, fitContent, resetZoom } from './view.js';
import { undo, redo, canUndo, canRedo, patchObjs, deleteObjs, duplicate, arrange, clearBoard, run, push, opPatch } from './actions.js';
import { openLib, closeLib, isOpen as libOpen, currentTab } from './library.js';
import { exportPNG, exportJSON, importJSON } from './exporter.js';
import { sendMe, disconnect } from './net.js';

const mobile = () => window.matchMedia('(max-width: 720px), (pointer: coarse) and (max-width: 900px)').matches;

const COLORS = ['#1e1e1e', '#868e96', '#e03131', '#d6336c', '#9c36b5', '#6741d9', '#3b5bdb', '#1c7ed6', '#0c8599', '#099268', '#2f9e44', '#66a80f', '#f08c00', '#e8590c', '#7f5539', '#ffffff'];
const FILLS = ['', '#ffc9c9', '#fcc2d7', '#eebefa', '#d0bfff', '#bac8ff', '#a5d8ff', '#99e9f2', '#96f2d7', '#b2f2bb', '#d8f5a2', '#ffec99', '#ffd8a8', '#e9ecef'];
const SHAPES = [['rect', 'Rectangle'], ['ellipse', 'Ellipse'], ['tri', 'Triangle'], ['diamond', 'Diamond'], ['star', 'Star'], ['hex', 'Hexagon'], ['line', 'Line'], ['arrow', 'Arrow']];
const SHAPE_IDS = SHAPES.map((s) => s[0]);

const TOOLBAR = [
  ['select', 'select', 'Select  (V)', 'V'], ['hand', 'hand', 'Pan  (H / Space)', 'H'], 'sep',
  ['pen', 'pen', 'Pen  (P)', 'P'], ['marker', 'marker', 'Highlighter  (B)', 'B'], ['eraser', 'eraser', 'Eraser  (E)', 'E'], 'sep',
  ['shapes', 'shapes', 'Shapes  (R)', 'R'], ['text', 'text', 'Text  (T)', 'T'], ['note', 'note', 'Sticky note  (N)', 'N'], 'sep',
  ['icons', 'smile', 'Icons & emoji  (I)', 'I'], ['photos', 'image', 'Photos & images  (G)', 'G'], ['laser', 'laser', 'Laser pointer  (K)', 'K'], 'sep',
  ['style', null, 'Colors & style', ''],
];

let styleOpen = null, liveBefore = null;

export function initUI() {
  buildToolbar();
  buildStylePanel();
  buildMenus();
  buildPeople();
  buildShare();
  hydrateIcons();

  bus.on('tool', syncToolbar);
  bus.on('selection', () => { refreshStyle(); });
  bus.on('lib', syncToolbar);
  bus.on('lib-tab', syncToolbar);
  bus.on('history', () => { $('#btnUndo').disabled = !canUndo(); $('#btnRedo').disabled = !canRedo(); });
  bus.on('view', () => { $('#zVal').textContent = Math.round(S.view.z * 100) + '%'; });
  bus.on('users', renderUsers);
  bus.on('conn', (s) => { $('#connDot').dataset.state = s; $('#connDot').title = { online: 'Connected', connecting: 'Connecting…', offline: 'Offline — reconnecting' }[s]; });
  bus.on('canvas-down', () => { closePopovers(); });
  bus.on('error', (m) => toast(m, true));
  bus.emit('history');
  syncToolbar();
  refreshStyle();
}

/* ───────── toolbar ───────── */
function buildToolbar() {
  const bar = $('#toolbar');
  bar.innerHTML = '';
  for (const t of TOOLBAR) {
    if (t === 'sep') { bar.insertAdjacentHTML('beforeend', '<span class="sep"></span>'); continue; }
    const [id, icon, title, key] = t;
    const b = document.createElement('button');
    b.className = 'icon-btn' + (id === 'shapes' ? ' has-sub' : '');
    b.dataset.tool = id; b.title = title; b.setAttribute('aria-label', title.replace(/\s+\(.*\)/, ''));
    b.innerHTML = id === 'style' ? '<span id="colorDot"></span>' : `<span data-ico="${icon}"></span>${key ? `<span class="sc">${key}</span>` : ''}`;
    b.onclick = () => onToolClick(id, b);
    bar.append(b);
  }
  const sp = $('#shapesPop');
  sp.innerHTML = SHAPES.map(([id, name]) => `<button class="icon-btn" data-shape="${id}" title="${name}" aria-label="${name}">${ico(id)}</button>`).join('');
  sp.onclick = (e) => {
    const b = e.target.closest('[data-shape]');
    if (!b) return;
    lastShape = b.dataset.shape;
    sp.hidden = true;
    setTool(lastShape);
  };
}
let lastShape = 'rect';

function onToolClick(id, btn) {
  closePopovers($('#shapesPop'));
  if (id === 'shapes') {
    const sp = $('#shapesPop');
    if (SHAPE_IDS.includes(S.tool)) sp.hidden = !sp.hidden;
    else { setTool(lastShape); sp.hidden = false; }
    if (!sp.hidden && !mobile()) {
      const r = btn.getBoundingClientRect();
      sp.style.left = r.right + 10 + 'px';
      sp.style.top = Math.max(70, Math.min(r.top - 4, window.innerHeight - 160)) + 'px';
    }
    return;
  }
  if (id === 'icons' || id === 'photos') {
    const grp = id === 'icons' ? ['icons', 'emoji'] : ['photos', 'commons', 'upload'];
    if (libOpen() && grp.includes(currentTab())) closeLib();
    else openLib(grp.includes(currentTab()) ? currentTab() : grp[0]);
    return;
  }
  if (id === 'style') { styleOpen = !(styleOpen ?? !mobile()) ; refreshStyle(true); return; }
  if (mobile() && libOpen()) closeLib();
  setTool(id);
}

function syncToolbar() {
  const t = S.tool, lib = libOpen(), tab = currentTab();
  for (const b of $$('#toolbar [data-tool]')) {
    const id = b.dataset.tool;
    let on = id === t;
    if (id === 'shapes') on = SHAPE_IDS.includes(t);
    if (id === 'icons') on = lib && (tab === 'icons' || tab === 'emoji');
    if (id === 'photos') on = lib && ['photos', 'commons', 'upload'].includes(tab);
    if (id === 'style') on = false;
    b.classList.toggle('on', on);
  }
  const sb = $('#toolbar [data-tool="shapes"] [data-ico]');
  if (SHAPE_IDS.includes(t)) lastShape = t;
  if (sb) { sb.dataset.ico = lastShape; sb.innerHTML = ico(lastShape); }
  if (!SHAPE_IDS.includes(t)) $('#shapesPop').hidden = true;
  $('#colorDot').style.background = S.style.c;
  refreshStyle();
}

/* ───────── style panel ───────── */
function buildStylePanel() {
  const sw = (list, cls = '') => list.map((c) => `<button data-c="${c}" class="${c ? '' : 'none'}" style="${c ? 'background:' + c : ''}" aria-label="${c || 'No fill'}"></button>`).join('');
  $('#swColor').innerHTML = sw(COLORS) + '<label class="custom" title="Custom color"><input type="color" id="colorCustom" value="#1e1e1e"></label>';
  $('#swFill').innerHTML = sw(FILLS) + '<label class="custom" title="Custom fill"><input type="color" id="fillCustom" value="#ffec99"></label>';
  $('#fontBtns').innerHTML = Object.entries(FONTS).map(([id, f]) => `<button data-ff="${id}" title="${f.name}" style="font-family:${f.css};font-weight:${f.w}">${f.name}</button>`).join('');

  $('#swColor').onclick = (e) => { const b = e.target.closest('button[data-c]'); if (b) applyStyle('c', b.dataset.c); };
  $('#colorCustom').oninput = (e) => applyStyle('c', e.target.value, true);
  $('#colorCustom').onchange = endLive;
  $('#swFill').onclick = (e) => { const b = e.target.closest('button[data-c]'); if (b) applyStyle('f', b.dataset.c); };
  $('#fillCustom').oninput = (e) => applyStyle('f', e.target.value, true);
  $('#fillCustom').onchange = endLive;
  $('#fontBtns').onclick = (e) => { const b = e.target.closest('button[data-ff]'); if (b) applyStyle('ff', b.dataset.ff); };
  $('#dashSeg').onclick = (e) => { const b = e.target.closest('button[data-d]'); if (b) applyStyle('d', +b.dataset.d); };
  $('#rcSeg').onclick = (e) => { const b = e.target.closest('button[data-rc]'); if (b) applyStyle('rc', +b.dataset.rc); };
  for (const [id, key, conv] of [['rgSize', 's', (v) => +v], ['rgFs', 'fs', (v) => +v], ['rgOp', 'o', (v) => v / 100]]) {
    const el = $('#' + id);
    el.oninput = () => applyStyle(key, conv(el.value), true);
    el.onchange = endLive;
  }
  $('#style .arrange').onclick = (e) => {
    const b = e.target.closest('[data-arr]');
    if (!b) return;
    const ids = [...S.sel];
    if (b.dataset.arr === 'del') deleteObjs(ids);
    else if (b.dataset.arr === 'dup') duplicate(ids);
    else arrange(ids, b.dataset.arr);
  };
}

const selObjs = () => [...S.sel].map((id) => S.objs.get(id)).filter(Boolean);
const isNote = (o) => o.t === 'text' && !!o.bg;

function caps() {
  const sel = selObjs();
  const c = { color: 0, fill: 0, size: 0, fs: 0, ff: 0, dash: 0, rc: 0, opacity: 1, arrange: sel.length > 0 };
  if (sel.length) {
    for (const o of sel) {
      if (o.t !== 'img') c.color = 1;
      if (isShape(o) || isNote(o)) c.fill = 1;
      if (o.t === 'pen' || isShape(o) || isLine(o)) c.size = 1;
      if (o.t === 'text') { c.fs = 1; c.ff = 1; }
      if (isShape(o) || isLine(o)) c.dash = 1;
      if (o.t === 'rect') c.rc = 1;
    }
  } else {
    const t = S.tool;
    if (t === 'pen' || t === 'marker') Object.assign(c, { color: 1, size: 1 });
    else if (isShape({ t })) Object.assign(c, { color: 1, fill: 1, size: 1, dash: 1, rc: t === 'rect' ? 1 : 0 });
    else if (t === 'line' || t === 'arrow') Object.assign(c, { color: 1, size: 1, dash: 1 });
    else if (t === 'text') Object.assign(c, { color: 1, fs: 1, ff: 1 });
    else if (t === 'note') Object.assign(c, { color: 1, fill: 1, fs: 0, ff: 1 });
    else c.opacity = 0;
  }
  c.any = c.color || c.fill || c.size || c.fs || c.ff || c.dash || c.opacity || c.arrange;
  return c;
}

export function refreshStyle(force) {
  const panel = $('#style');
  const c = caps();
  const want = styleOpen ?? !mobile();
  const show = c.any && want && !S.editing;
  panel.hidden = !show;
  $('#colorDot').style.background = S.style.c;
  if (!show) return;
  const sel = selObjs(), first = sel[0];
  const val = (k, d) => (first && first[k] !== undefined ? first[k] : d);
  const set = (id, on) => { $('[data-sec="' + id + '"]').hidden = !on; };
  set('color', c.color); set('fill', c.fill); set('size', c.size); set('fs', c.fs); set('ff', c.ff); set('dash', c.dash); set('opacity', c.opacity); set('arrange', c.arrange);
  $('#rcSeg').style.display = c.rc ? '' : 'none';
  const color = first ? (first.t === 'text' ? first.c : val('c', S.style.c)) : S.style.c;
  const noteSel = first ? isNote(first) : S.tool === 'note';
  const fill = first ? (isNote(first) ? first.bg : val('f', '')) : (S.tool === 'note' ? S.style.nb : S.style.f);
  const mark = (root, v) => $$('button[data-c]', root).forEach((b) => b.classList.toggle('on', (b.dataset.c || '').toLowerCase() === (v || '').toLowerCase()));
  mark($('#swColor'), color); mark($('#swFill'), fill);
  // hide the "no fill" swatch for notes (they always have a color)
  const none = $('#swFill .none'); if (none) none.style.display = noteSel ? 'none' : '';
  const sz = first ? val('s', S.style.s) : S.style.s;
  $('#rgSize').value = sz; $('#outSize').textContent = sz;
  $('#sizeLbl').textContent = S.tool === 'marker' && !first ? 'Highlighter width' : 'Thickness';
  const fs = first && first.t === 'text' ? first.fs : S.style.fs;
  $('#rgFs').value = fs; $('#outFs').textContent = Math.round(fs);
  const op = Math.round((first ? val('o', S.style.o) : S.style.o) * 100);
  $('#rgOp').value = op; $('#outOp').textContent = op + '%';
  const ff = first && first.t === 'text' ? first.ff : S.style.ff;
  $$('#fontBtns button').forEach((b) => b.classList.toggle('on', b.dataset.ff === ff));
  const d = first ? val('d', 0) : S.style.d;
  $$('#dashSeg button').forEach((b) => b.classList.toggle('on', +b.dataset.d === d));
  const rc = first ? val('rc', 0) : S.style.rc;
  $$('#rcSeg button').forEach((b) => b.classList.toggle('on', +b.dataset.rc === rc));
}

/** set a style value: becomes the default for new objects AND patches the selection */
function applyStyle(key, val, live = false) {
  const sel = selObjs();
  if (key === 'f' && (S.tool === 'note' || (sel.length && sel.every(isNote)))) S.style.nb = val || S.style.nb;
  else S.style[key] = val;
  if (key === 'c') $('#colorDot').style.background = val;
  if (sel.length) {
    const patches = [];
    for (const o of sel) {
      const p = {};
      switch (key) {
        case 'c': if (o.t !== 'img') p.c = val; break;
        case 'f': if (isNote(o)) p.bg = val || o.bg; else if (isShape(o)) p.f = val; break;
        case 's': if (o.t === 'pen' || isShape(o) || isLine(o)) p.s = val; break;
        case 'o': p.o = val; break;
        case 'd': if (isShape(o) || isLine(o)) p.d = val; break;
        case 'rc': if (o.t === 'rect') p.rc = val; break;
        case 'fs': if (o.t === 'text') p.fs = val; break;
        case 'ff': if (o.t === 'text') p.ff = val; break;
      }
      if (Object.keys(p).length) patches.push([o.id, p]);
    }
    if (live) liveApply(patches); else patchObjs(patches);
  }
  refreshStyle();
  requestRender();
}

function liveApply(patches) {
  if (!liveBefore) liveBefore = new Map();
  const ops = [];
  for (const [id, p] of patches) {
    const o = S.objs.get(id);
    if (!o) continue;
    if (!liveBefore.has(id)) { const b = {}; for (const k in p) b[k] = o[k]; liveBefore.set(id, b); }
    ops.push(opPatch(id, p));
  }
  run(ops);
}
function endLive() {
  if (!liveBefore) return;
  const redo = [], undo = [];
  for (const [id, before] of liveBefore) {
    const o = S.objs.get(id);
    if (!o) continue;
    const after = {};
    for (const k in before) after[k] = o[k];
    redo.push(opPatch(id, after)); undo.push(opPatch(id, before));
  }
  liveBefore = null;
  if (redo.length) push(redo, undo);
}

/* ───────── popovers & menu ───────── */
export function closePopovers(except) {
  for (const p of [$('#menu'), $('#usersPop'), $('#shapesPop')]) if (p !== except) p.hidden = true;
}

function buildMenus() {
  const toggle = (pop, btn) => { const was = pop.hidden; closePopovers(); pop.hidden = !was; };
  $('#btnMenu').onclick = (e) => { e.stopPropagation(); toggle($('#menu')); };
  $('#btnUsers').onclick = (e) => { e.stopPropagation(); toggle($('#usersPop')); renderUsers(); };
  document.addEventListener('pointerdown', (e) => {
    if (!e.target.closest('.popover, #btnMenu, #btnUsers, [data-tool="shapes"]')) closePopovers();
  }, true);

  $('#btnUndo').onclick = undo;
  $('#btnRedo').onclick = redo;
  $('#zIn').onclick = () => zoomCenter(1.25);
  $('#zOut').onclick = () => zoomCenter(1 / 1.25);
  $('#zVal').onclick = resetZoom;
  $('#zFit').onclick = () => fitContent();
  $('#roomPill').onclick = async () => { await copyText(S.room); toast('Room code copied: ' + fmtCode(S.room)); };

  $('#menu').onclick = (e) => {
    const bgb = e.target.closest('[data-bg]');
    if (bgb) { setBg(bgb.dataset.bg); return; }
    const b = e.target.closest('[data-act]');
    if (!b) return;
    const act = b.dataset.act;
    if (act !== 'theme' && act !== 'penonly') closePopovers();
    if (act === 'fit') fitContent();
    else if (act === 'png') exportPNG();
    else if (act === 'json') exportJSON();
    else if (act === 'import') $('#jsonPick').click();
    else if (act === 'theme') setDark(!S.dark);
    else if (act === 'penonly') { S.penOnly = !S.penOnly; store.set('penonly', S.penOnly); syncMenu(); toast(S.penOnly ? 'Palm rejection on — once a stylus is used, fingers only pan & zoom' : 'Palm rejection off'); }
    else if (act === 'clear') confirmBox('Clear the whole board?', 'This removes every drawing for everyone in the room. You can undo it right after.', 'Clear board', () => clearBoard());
    else if (act === 'leave') { disconnect(); location.href = remote ? location.pathname : '/'; }
  };
  $('#jsonPick').onchange = (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) importJSON(f); };
  $('#filePick').onchange = async (e) => {
    const f = e.target.files[0]; e.target.value = '';
    if (f) { const { uploadImageFile } = await import('./library.js'); uploadImageFile(f); }
  };
  syncMenu();
}

export function setBg(b) { S.bgPat = b; store.set('bg', b); syncMenu(); requestRender(); }
export function setDark(d) {
  S.dark = d; store.set('dark', d);
  document.documentElement.dataset.theme = d ? 'dark' : '';
  document.querySelector('meta[name="theme-color"]').content = d ? '#15151d' : '#f6f5fb';
  syncMenu(); requestRender();
}
function syncMenu() {
  $$('#bgSeg button').forEach((b) => b.classList.toggle('on', b.dataset.bg === S.bgPat));
  $('#themeLbl').textContent = S.dark ? 'Light board' : 'Dark board';
  $('#menu [data-act="theme"] [data-ico]').innerHTML = ico(S.dark ? 'sun' : 'moon');
  $('#penonlyLbl').textContent = 'Palm rejection: ' + (S.penOnly ? 'on' : 'off');
}

/* ───────── people ───────── */
function buildPeople() {
  const nm = $('#nameInput2');
  nm.onchange = () => { S.me.name = nm.value.trim().slice(0, 24) || S.me.name; store.set('name', S.me.name); sendMe(); renderUsers(); };
  nm.onkeydown = (e) => { e.stopPropagation(); if (e.key === 'Enter') nm.blur(); };
  $('#meColors').innerHTML = USER_COLORS.map((c) => `<button data-col="${c}" style="background:${c}" aria-label="Color ${c}"></button>`).join('');
  $('#meColors').onclick = (e) => {
    const b = e.target.closest('[data-col]');
    if (!b) return;
    S.me.col = b.dataset.col; store.set('col', S.me.col); sendMe(); renderUsers(); requestRender();
  };
}

const initial = (n) => (n.trim()[0] || '?').toUpperCase();
export function renderUsers() {
  const all = [S.me, ...S.users.values()];
  $('#avatars').innerHTML = all.slice(0, 4).map((u) => `<i style="background:${u.col}" title="${esc(u.name)}">${esc(initial(u.name))}</i>`).join('');
  $('#userCount').textContent = all.length;
  const nm = $('#nameInput2');
  if (document.activeElement !== nm) nm.value = S.me.name;
  $('#meDot2').style.background = S.me.col;
  $('#userList').innerHTML = all.map((u, i) => `<div class="u"><span class="avatar" style="background:${u.col}">${esc(initial(u.name))}</span><span>${esc(u.name)}${i === 0 ? ' <small>(you)</small>' : ''}</span></div>`).join('');
  $$('#meColors button').forEach((b) => b.classList.toggle('on', b.dataset.col === S.me.col));
}
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

/* ───────── share ───────── */
let lanBase = null;
function buildShare() {
  fetch(httpUrl('/api/info')).then((r) => r.json()).then((d) => { lanBase = (d.lan && d.lan[0]) || null; }).catch(() => {});
  $('#btnShare').onclick = openShare;
  $('#btnCopyLink').onclick = async () => { await copyText($('#shareLink').value); toast('Link copied'); };
  $('#bigCode').onclick = async () => { await copyText(S.room); toast('Code copied'); };
  $('#btnNativeShare').onclick = () => navigator.share({ title: 'Draw with me', text: `Join my drawing board — code ${fmtCode(S.room)}`, url: $('#shareLink').value }).catch(() => {});
  $('#btnNativeShare').hidden = !navigator.share;
  for (const m of $$('.modal')) {
    m.addEventListener('pointerdown', (e) => { if (e.target === m) m.hidden = true; });
    $$('[data-close]', m).forEach((b) => (b.onclick = () => (m.hidden = true)));
  }
}

function shareBase() {
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
  return !remote && local && lanBase ? lanBase : location.origin;
}

export function openShare() {
  closePopovers();
  const url = roomLink(shareBase(), S.room);
  $('#bigCode').textContent = fmtCode(S.room);
  $('#shareLink').value = url;
  try {
    const qr = qrcode(0, 'M'); qr.addData(url); qr.make();
    $('#qr').innerHTML = qr.createSvgTag({ cellSize: 4, margin: 0, scalable: true });
  } catch { $('#qr').innerHTML = ''; }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
  $('#qrHint').textContent = local && !lanBase ? 'Tip: on localhost only this computer can join. Open the “Network” address shown in the terminal to invite phones.' : local ? 'Scan with a phone on the same Wi-Fi to join' : 'Scan with a phone camera to join';
  $('#shareModal').hidden = false;
}

export function confirmBox(title, text, okLabel, onOk) {
  $('#cfTitle').textContent = title; $('#cfText').textContent = text; $('#cfOk').textContent = okLabel;
  const m = $('#confirmModal');
  m.hidden = false;
  $('#cfOk').onclick = () => { m.hidden = true; onOk(); };
}

export async function copyText(t) {
  try { await navigator.clipboard.writeText(t); }
  catch {
    const ta = document.createElement('textarea');
    ta.value = t; ta.style.cssText = 'position:fixed;opacity:0'; document.body.append(ta); ta.select();
    try { document.execCommand('copy'); } catch { /* ignore */ }
    ta.remove();
  }
}

export function showHint(text, ms = 2200) {
  const h = $('#hint');
  h.textContent = text; h.hidden = false;
  clearTimeout(showHint.t);
  showHint.t = setTimeout(() => { h.hidden = true; }, ms);
}
