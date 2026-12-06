// Boot: landing → room → wire everything together.
import { S, bus, FONTS, pub, nextZ, viewCenter, toWorld, box } from './store.js';
import { $, remote, uid, randomName, randomColor, newRoomCode, normCode, fmtCode, store, toast } from './util.js';
import { hydrateIcons } from './icons.js';
import { resize, requestRender } from './render.js';
import { setView, fitContent, zoomCenter, resetZoom } from './view.js';
import { connect } from './net.js';
import { initTools, setTool, setSpace } from './tools.js';
import { initEditor } from './editor.js';
import { initLibrary, openLib, closeLib, uploadImageFile, addPhoto, isOpen as libOpen } from './library.js';
import { initUI, setDark, setBg, openShare, closePopovers, renderUsers, showHint } from './ui.js';
import { undo, redo, deleteObjs, duplicate, arrange, patchObjs, insertMany, resetHistory } from './actions.js';

hydrateIcons();

/* ───────── identity & prefs ───────── */
S.me.name = store.get('name', '') || randomName();
S.me.col = store.get('col', '') || randomColor();
S.me.id = sessionStorage.getItem('drawsss.cid') || uid();
sessionStorage.setItem('drawsss.cid', S.me.id);
S.dark = store.get('dark', window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
S.bgPat = store.get('bg', 'dots');
S.penOnly = store.get('penonly', false);
store.set('name', S.me.name); store.set('col', S.me.col);
document.documentElement.dataset.theme = S.dark ? 'dark' : '';

/* ───────── landing ───────── */
const landing = $('#landing'), app = $('#app');

function extractCode(s) {
  s = String(s || '').trim();
  const m = s.match(/\/r\/([A-Za-z0-9-]+)/);
  return normCode(m ? m[1] : s);
}

function setupLanding() {
  landing.hidden = false; app.hidden = true;
  document.title = 'Drawsss — draw together, no sign-up';
  const name = $('#nameInput');
  name.value = S.me.name;
  $('#meDot').style.background = S.me.col;
  const saveName = () => { S.me.name = name.value.trim().slice(0, 24) || S.me.name; store.set('name', S.me.name); };
  name.onchange = saveName;
  $('#btnDice').onclick = () => { S.me.name = randomName(); S.me.col = randomColor(); name.value = S.me.name; $('#meDot').style.background = S.me.col; store.set('name', S.me.name); store.set('col', S.me.col); };
  $('#btnCreate').onclick = () => { saveName(); enterRoom(newRoomCode(), true); };
  $('#joinForm').onsubmit = (e) => {
    e.preventDefault(); saveName();
    const code = extractCode($('#joinCode').value);
    if (code.length < 4) { toast('Enter the room code your friend shared', true); $('#joinCode').focus(); return; }
    enterRoom(code, false);
  };
  $('#joinCode').oninput = (e) => {
    const c = extractCode(e.target.value).slice(0, 12);
    e.target.value = c.length === 6 ? fmtCode(c) : c;
  };
  const rec = store.get('recent', []);
  $('#recent').hidden = !rec.length;
  $('#recentList').innerHTML = rec.map((r) => `<button data-code="${r.code}">${fmtCode(r.code)}</button>`).join('');
  $('#recentList').onclick = (e) => { const b = e.target.closest('[data-code]'); if (b) { saveName(); enterRoom(b.dataset.code, false); } };
}

/* ───────── room ───────── */
let booted = false;
function enterRoom(code, created) {
  S.room = code;
  history.replaceState(null, '', remote ? `${location.pathname}?room=${code}` : '/r/' + code);
  document.title = `Drawsss · ${fmtCode(code)}`;
  const rec = store.get('recent', []).filter((r) => r.code !== code);
  rec.unshift({ code, t: Date.now() });
  store.set('recent', rec.slice(0, 6));

  landing.hidden = true; app.hidden = false;
  $('#roomCode').textContent = fmtCode(code);
  resize();
  if (!booted) { booted = true; boot(); }
  setView(S.size.w / 2, S.size.h / 2, 1);
  resetHistory();
  connect();
  setDark(S.dark); setBg(S.bgPat);
  renderUsers();
  if (created) setTimeout(openShare, 350);
  else showHint('Draw with mouse, finger or stylus · scroll or pinch to zoom', 3500);
}

let fitted = false;
function boot() {
  initTools(); initEditor(); initLibrary(); initUI();
  setTool('pen');
  window.addEventListener('resize', resize);
  window.addEventListener('orientationchange', () => setTimeout(resize, 200));
  if (window.visualViewport) window.visualViewport.addEventListener('resize', resize);
  bus.on('init', () => {
    if (!fitted) { fitted = true; if (S.objs.size) fitContent(); }
  });
  bus.on('moving', () => {});
  initKeyboard();
  initClipboard();
  initDrop();
  // webfonts: re-measure text once they arrive
  const loads = Object.values(FONTS).map((f) => document.fonts.load(`${f.w} 24px ${f.css.split(',')[0]}`).catch(() => {}));
  Promise.all(loads).then(() => { S.fontVer++; requestRender(); });
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => { S.fontVer++; requestRender(); });
}

/* ───────── keyboard ───────── */
const KEYS = { v: 'select', h: 'hand', p: 'pen', b: 'marker', e: 'eraser', t: 'text', n: 'note', k: 'laser', r: 'rect', o: 'ellipse', l: 'line', a: 'arrow', d: 'diamond' };

function initKeyboard() {
  document.addEventListener('keydown', (e) => {
    const t = e.target;
    const typing = t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable);
    if (typing) { if (e.key === 'Escape' && t.tagName !== 'TEXTAREA') t.blur(); return; }
    if (app.hidden || !$('#confirmModal').hidden || !$('#shareModal').hidden) { if (e.key === 'Escape') document.querySelectorAll('.modal').forEach((m) => (m.hidden = true)); return; }
    const mod = e.ctrlKey || e.metaKey, k = e.key.toLowerCase();

    if (mod) {
      if (k === 'z') { e.preventDefault(); e.shiftKey ? redo() : undo(); }
      else if (k === 'y') { e.preventDefault(); redo(); }
      else if (k === 'd') { e.preventDefault(); duplicate([...S.sel]); }
      else if (k === 'a') { e.preventDefault(); setTool('select'); S.sel = new Set(S.objs.keys()); bus.emit('selection'); requestRender(); }
      else if (e.key === ']') { e.preventDefault(); arrange([...S.sel], 'front'); }
      else if (e.key === '[') { e.preventDefault(); arrange([...S.sel], 'back'); }
      else if (e.key === '=' || e.key === '+') { e.preventDefault(); zoomCenter(1.25); }
      else if (e.key === '-') { e.preventDefault(); zoomCenter(0.8); }
      else if (e.key === '0') { e.preventDefault(); resetZoom(); }
      return;
    }
    if (e.key === ' ') { e.preventDefault(); if (!e.repeat) setSpace(true); return; }
    if (e.key === 'Delete' || e.key === 'Backspace') { if (S.sel.size) { e.preventDefault(); deleteObjs([...S.sel]); } return; }
    if (e.key === 'Escape') {
      if (S.sel.size) { S.sel = new Set(); bus.emit('selection'); requestRender(); }
      else if (libOpen()) closeLib();
      else if (S.tool !== 'select') setTool('select');
      closePopovers();
      return;
    }
    if (e.key === 'Enter' && S.sel.size === 1) {
      const o = S.objs.get([...S.sel][0]);
      if (o && o.t === 'text') { e.preventDefault(); bus.emit('edit-text', { id: o.id }); }
      return;
    }
    if (e.key.startsWith('Arrow') && S.sel.size) {
      e.preventDefault();
      const d = e.shiftKey ? 10 : 1, dx = e.key === 'ArrowLeft' ? -d : e.key === 'ArrowRight' ? d : 0, dy = e.key === 'ArrowUp' ? -d : e.key === 'ArrowDown' ? d : 0;
      patchObjs([...S.sel].map((id) => { const o = S.objs.get(id); return [id, { x: o.x + dx, y: o.y + dy }]; }));
      return;
    }
    if (e.key === '+' || e.key === '=') { zoomCenter(1.25); return; }
    if (e.key === '-') { zoomCenter(0.8); return; }
    if (e.key === '0') { resetZoom(); return; }
    if (e.key === '1' && e.shiftKey || e.key === '!') { fitContent(); return; }
    if (k === 'i') { openLib('icons'); setTimeout(() => $('#libQ').focus(), 50); e.preventDefault(); return; }
    if (k === 'g') { openLib('photos'); setTimeout(() => $('#libQ').focus(), 50); e.preventDefault(); return; }
    if (KEYS[k] && !e.altKey) { setTool(KEYS[k]); }
  });
  document.addEventListener('keyup', (e) => { if (e.key === ' ') setSpace(false); });
  window.addEventListener('blur', () => setSpace(false));
}

/* ───────── clipboard ───────── */
let clip = [], pasteN = 0;
const MARK = 'drawsss-clipboard';

function copySel(cut) {
  const list = [...S.sel].map((id) => S.objs.get(id)).filter(Boolean);
  if (!list.length) return false;
  clip = list.sort((a, b) => (a.z || 0) - (b.z || 0)).map(pub);
  pasteN = 0;
  if (cut) deleteObjs(list.map((o) => o.id));
  return true;
}
function pasteClip() {
  if (!clip.length) return;
  pasteN++;
  const off = 24 * pasteN;
  const objs = clip.map((o) => ({ ...o, id: uid(), x: o.x + off, y: o.y + off, z: nextZ() }));
  setTool('select');
  insertMany(objs);
}

function initClipboard() {
  const ignore = (e) => { const t = e.target; return t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable); };
  document.addEventListener('copy', (e) => { if (ignore(e) || app.hidden) return; if (copySel(false)) { e.clipboardData.setData('text/plain', MARK); e.preventDefault(); } });
  document.addEventListener('cut', (e) => { if (ignore(e) || app.hidden) return; if (copySel(true)) { e.clipboardData.setData('text/plain', MARK); e.preventDefault(); } });
  document.addEventListener('paste', (e) => {
    if (ignore(e) || app.hidden) return;
    const cd = e.clipboardData;
    if (!cd) return;
    const img = [...cd.files].find((f) => f.type.startsWith('image/')) || [...cd.items].map((i) => (i.kind === 'file' && i.type.startsWith('image/') ? i.getAsFile() : null)).find(Boolean);
    if (img) { e.preventDefault(); uploadImageFile(img); return; }
    const text = (cd.getData('text/plain') || '').trim();
    if (text === MARK || (!text && clip.length)) { e.preventDefault(); pasteClip(); return; }
    if (/^https:\/\/\S+\.(png|jpe?g|gif|webp|avif|svg)(\?\S*)?$/i.test(text)) { e.preventDefault(); addPhoto({ src: text, credit: '' }); return; }
    if (text) {
      e.preventDefault();
      const c = viewCenter();
      const o = { id: uid(), t: 'text', x: c.x - 100 / S.view.z, y: c.y - 20 / S.view.z, tx: text.slice(0, 2000), fs: S.style.fs / Math.max(S.view.z, 0.5), ff: S.style.ff, c: S.style.c, z: nextZ() };
      setTool('select');
      insertMany([o]);
    }
  });
}

/* ───────── drag & drop images ───────── */
function initDrop() {
  const veil = $('#dropVeil');
  const hasFile = (e) => e.dataTransfer && [...e.dataTransfer.types].includes('Files');
  let n = 0;
  window.addEventListener('dragenter', (e) => { if (hasFile(e)) { n++; veil.hidden = false; } });
  window.addEventListener('dragleave', (e) => { if (hasFile(e) && --n <= 0) { n = 0; veil.hidden = true; } });
  window.addEventListener('dragover', (e) => { if (hasFile(e)) e.preventDefault(); });
  window.addEventListener('drop', (e) => {
    n = 0; veil.hidden = true;
    if (!hasFile(e)) return;
    e.preventDefault();
    const files = [...e.dataTransfer.files].filter((f) => f.type.startsWith('image/')).slice(0, 6);
    const at = toWorld(e.clientX, e.clientY);
    files.forEach((f, i) => uploadImageFile(f, { x: at.x + i * 30 / S.view.z, y: at.y + i * 30 / S.view.z }));
    if (!files.length) toast('Drop an image file (PNG, JPG, GIF, WebP, SVG)', true);
  });
}

/* ───────── go ───────── */
const fromUrl = (() => {
  const m = location.pathname.match(/^\/r\/([A-Za-z0-9-]+)/);
  return m ? normCode(m[1]) : normCode(new URLSearchParams(location.search).get('room') || '');
})();
if (fromUrl.length >= 4) enterRoom(fromUrl, false);
else setupLanding();

window.__drawsss = { S, bus }; // handy for debugging in the console
