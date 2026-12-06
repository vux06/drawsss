// Icon / emoji / photo library — all free providers, no keys, no sign-in:
//   • Iconify (api.iconify.design)      — 200k+ open-source SVG icons + emoji sets
//   • Openverse (api.openverse.org)     — openly-licensed photos
//   • Wikimedia Commons                 — photos, drawings and diagrams
import { S, bus, nextZ, viewCenter } from './store.js';
import { $, $$, toast, uid, httpUrl } from './util.js';
import { ICONIFY, preload } from './images.js';
import { addObj } from './actions.js';
import { setTool } from './tools.js';

const panel = $('#lib'), grid = $('#libGrid'), msg = $('#libMsg'), chips = $('#libChips'), form = $('#libSearch'), qIn = $('#libQ');
const uploadBox = $('#libUpload'), credit = $('#libCredit');

const MONO = 'mdi,lucide,tabler,ph,solar,fluent,carbon,bi,ri,heroicons,iconoir,mingcute,material-symbols,uil,ion,bx';
const ICON_SETS = [
  { id: 'all', label: 'All', prefixes: MONO, palette: false },
  { id: 'mdi', label: 'Material', prefixes: 'mdi,material-symbols', palette: false },
  { id: 'lucide', label: 'Lucide', prefixes: 'lucide', palette: false },
  { id: 'tabler', label: 'Tabler', prefixes: 'tabler', palette: false },
  { id: 'ph', label: 'Phosphor', prefixes: 'ph', palette: false },
  { id: 'color', label: 'Colorful', prefixes: 'flat-color-icons,logos,skill-icons,fluent-color,streamline-flex-color,twemoji', palette: true },
];
const EMOJI_TOPICS = ['face', 'heart', 'hand', 'animal', 'cat', 'dog', 'food', 'fruit', 'flower', 'party', 'sport', 'weather', 'travel', 'flag', 'symbol'];
const PHOTO_CHIPS = ['nature', 'animals', 'city', 'food', 'space', 'ocean', 'abstract', 'texture', 'people', 'architecture'];
const COMMONS_CHIPS = ['diagram', 'map', 'flag', 'logo', 'painting', 'animal', 'plant', 'flowchart', 'clipart', 'icon'];

const DEFAULT_Q = { icons: 'star', emoji: 'face', photos: 'nature', commons: 'diagram' };
const state = { tab: 'icons', q: '', chip: { icons: 'all', emoji: 'noto' }, items: [], next: 0, loading: false, done: false, token: 0 };

export function isOpen() { return !panel.hidden; }
export function openLib(tab = state.tab) {
  panel.hidden = false;
  bus.emit('lib', true);
  setTab(tab);
}
export function closeLib() { panel.hidden = true; bus.emit('lib', false); }
export const currentTab = () => state.tab;

export function initLibrary() {
  $('#libClose').onclick = closeLib;
  $('#libTabs').onclick = (e) => { const b = e.target.closest('button'); if (b) setTab(b.dataset.tab); };
  form.onsubmit = (e) => { e.preventDefault(); state.q = qIn.value.trim(); reset(); qIn.blur(); };
  chips.onclick = (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (state.tab === 'icons') state.chip.icons = b.dataset.v;
    else { state.q = b.dataset.v; qIn.value = b.dataset.v; state.chip[state.tab] = b.dataset.v; }
    renderChips(); reset();
  };
  grid.addEventListener('scroll', () => {
    if (grid.scrollTop + grid.clientHeight > grid.scrollHeight - 240) more();
  }, { passive: true });
  grid.onclick = (e) => {
    const b = e.target.closest('button[data-i]');
    if (b) pick(state.items[+b.dataset.i]);
  };
  grid.onmouseover = grid.onfocusin = (e) => {
    const b = e.target.closest('button[data-i]');
    const it = b && state.items[+b.dataset.i];
    credit.textContent = it ? (it.credit || it.id || '') : '';
  };
  $('#btnPick').onclick = () => $('#filePick').click();
  $('#urlForm').onsubmit = async (e) => {
    e.preventDefault();
    const url = $('#urlIn').value.trim();
    if (!/^https:\/\/\S+$/i.test(url)) return toast('Please paste a full https:// image link', true);
    $('#urlIn').value = '';
    await addPhoto({ src: url, credit: '' });
  };
}

function setTab(tab) {
  state.tab = tab;
  $$('#libTabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === tab));
  const isUpload = tab === 'upload';
  form.hidden = isUpload; chips.hidden = isUpload; grid.hidden = isUpload; uploadBox.hidden = !isUpload;
  state.q = '';
  qIn.value = '';
  qIn.placeholder = { icons: 'Search 200,000+ icons…', emoji: 'Search emoji & stickers…', photos: 'Search free photos (Openverse)…', commons: 'Search Wikimedia Commons…' }[tab] || '';
  grid.className = 'grid' + (tab === 'photos' || tab === 'commons' ? ' photos' : '');
  credit.textContent = {
    icons: 'Icons by Iconify & open-source icon sets.', emoji: 'Emoji by Noto, Fluent, Twemoji, OpenMoji (via Iconify).',
    photos: 'Photos via Openverse — check each license.', commons: 'Images via Wikimedia Commons — check each license.', upload: '',
  }[tab];
  renderChips();
  if (!isUpload) reset();
  bus.emit('lib-tab', tab);
}

function renderChips() {
  const t = state.tab;
  let list = [];
  if (t === 'icons') list = ICON_SETS.map((s) => [s.id, s.label]);
  else if (t === 'emoji') list = EMOJI_TOPICS.map((s) => [s, s]);
  else if (t === 'photos') list = PHOTO_CHIPS.map((s) => [s, s]);
  else if (t === 'commons') list = COMMONS_CHIPS.map((s) => [s, s]);
  const active = t === 'icons' ? state.chip.icons : state.q || '';
  chips.innerHTML = list.map(([v, l]) => `<button type="button" data-v="${v}" class="${active === v ? 'on' : ''}">${l}</button>`).join('');
}

function reset() {
  state.items = []; state.next = 0; state.done = false; state.token++;
  grid.innerHTML = ''; msg.textContent = '';
  grid.scrollTop = 0;
  more();
}

async function more() {
  if (state.loading || state.done || state.tab === 'upload') return;
  state.loading = true;
  const tok = state.token, tab = state.tab;
  if (!state.items.length) grid.innerHTML = Array.from({ length: 12 }, () => '<div class="skel"></div>').join('');
  try {
    const q = state.q || DEFAULT_Q[tab];
    const res = tab === 'icons' || tab === 'emoji' ? await searchIconify(q, tab) : tab === 'photos' ? await searchOpenverse(q) : await searchCommons(q);
    if (tok !== state.token) return;
    if (!state.items.length) grid.innerHTML = '';
    if (res.items.length) {
      const start = state.items.length;
      state.items.push(...res.items);
      grid.insertAdjacentHTML('beforeend', res.items.map((it, i) => cell(it, start + i)).join(''));
    }
    state.next = res.next;
    state.done = res.done || !res.items.length;
    msg.textContent = !state.items.length ? `No results for “${state.q || q}”. Try another word.` : '';
    // keep filling if the grid is shorter than the panel
    if (!state.done && grid.scrollHeight <= grid.clientHeight + 100) { state.loading = false; return more(); }
  } catch (err) {
    if (tok !== state.token) return;
    grid.innerHTML = '';
    msg.textContent = /429/.test(String(err.message)) ? 'This free service is rate-limiting you for a moment — try again in a minute.' : 'Couldn’t reach the image service. Check your connection and try again.';
  } finally {
    state.loading = false;
  }
}

function cell(it, i) {
  const alt = (it.title || it.id || '').replace(/"/g, '&quot;');
  return `<button type="button" data-i="${i}" title="${alt}" aria-label="${alt}"><img loading="lazy" decoding="async" alt="" src="${it.thumb}"></button>`;
}

/* ───────── providers ───────── */
const bodyCache = new Map(); // "prefix:name" -> {body, w, h}

/** One request per icon set instead of one per icon: Iconify's JSON API returns many icons at once. */
async function loadBodies(ids) {
  const byPrefix = new Map();
  for (const id of ids) {
    if (bodyCache.has(id)) continue;
    const i = id.indexOf(':');
    const pre = id.slice(0, i);
    if (!byPrefix.has(pre)) byPrefix.set(pre, []);
    byPrefix.get(pre).push(id.slice(i + 1));
  }
  await Promise.all([...byPrefix].map(async ([pre, names]) => {
    try {
      const r = await fetch(`${ICONIFY}/${pre}.json?icons=${names.join(',')}`);
      if (!r.ok) return;
      const d = await r.json();
      for (const n of names) {
        let ic = d.icons && d.icons[n];
        if (!ic && d.aliases && d.aliases[n]) ic = d.icons && d.icons[d.aliases[n].parent];
        if (ic) bodyCache.set(pre + ':' + n, { body: ic.body, w: ic.width || d.width || 24, h: ic.height || d.height || 24 });
      }
    } catch { /* thumbnails fall back to single-icon URLs */ }
  }));
}

function thumbFor(id, color) {
  const b = bodyCache.get(id);
  if (!b) {
    const i = id.indexOf(':');
    return `${ICONIFY}/${id.slice(0, i)}/${id.slice(i + 1)}.svg?height=56&color=${encodeURIComponent(color)}`;
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${b.w} ${b.h}" color="${color}">${b.body}</svg>`;
  return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
}

async function searchIconify(q, tab) {
  const set = tab === 'icons' ? ICON_SETS.find((s) => s.id === state.chip.icons) || ICON_SETS[0] : { prefixes: 'noto', palette: true };
  const limit = 64;
  const url = `${ICONIFY}/search?query=${encodeURIComponent(q)}&limit=${limit}&start=${state.next}&prefixes=${set.prefixes}&palette=${set.palette}`;
  const r = await fetch(url);
  if (!r.ok) throw new Error('HTTP ' + r.status);
  const d = await r.json();
  const names = d.icons || [];
  await loadBodies(names);
  const thumbColor = S.dark ? '#e9ecef' : '#343a40';
  const items = names.map((id) => {
    const prefix = id.slice(0, id.indexOf(':'));
    const col = d.collections && d.collections[prefix];
    return {
      kind: 'icon', id, title: id.replace(':', ' · '), thumb: thumbFor(id, thumbColor),
      credit: `${id} — ${col ? col.name + (col.license ? ' (' + col.license.title + ')' : '') : ''}`,
    };
  });
  const next = state.next + names.length;
  return { items, next, done: next >= (d.total || 0) || names.length === 0 };
}

async function searchOpenverse(q) {
  const page = state.next + 1;
  const r = await fetch(`https://api.openverse.org/v1/images/?q=${encodeURIComponent(q)}&page_size=20&page=${page}&mature=false`);
  if (!r.ok) throw new Error('HTTP ' + r.status);
  const d = await r.json();
  const items = (d.results || []).map((x) => ({
    kind: 'photo', id: x.id, title: x.title, thumb: x.thumbnail, src: x.thumbnail,
    credit: `“${x.title || 'Untitled'}” by ${x.creator || 'unknown'} — ${(x.license || '').toUpperCase()} ${x.license_version || ''} (${x.source || x.provider || ''})`,
    w: x.width, h: x.height,
  }));
  return { items, next: page, done: page >= (d.page_count || 1) };
}

const stripTags = (s) => String(s || '').replace(/<[^>]*>/g, '').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
async function searchCommons(q) {
  const off = state.next;
  const u = 'https://commons.wikimedia.org/w/api.php?action=query&format=json&origin=*&generator=search&gsrnamespace=6&gsrlimit=24'
    + `&gsroffset=${off}&gsrsearch=${encodeURIComponent(q + ' filetype:bitmap|drawing')}`
    + '&prop=imageinfo&iiprop=url|size|mime|extmetadata&iiextmetadatafilter=Artist|LicenseShortName&iiurlwidth=900';
  const r = await fetch(u);
  if (!r.ok) throw new Error('HTTP ' + r.status);
  const d = await r.json();
  const pages = Object.values((d.query && d.query.pages) || {}).sort((a, b) => a.index - b.index);
  const items = pages.map((p) => {
    const ii = p.imageinfo && p.imageinfo[0];
    if (!ii || !ii.thumburl) return null;
    const md = ii.extmetadata || {};
    const title = p.title.replace(/^File:/, '').replace(/\.[a-z]+$/i, '').replace(/_/g, ' ');
    return {
      kind: 'photo', id: p.title, title, thumb: ii.thumburl, src: ii.thumburl, w: ii.thumbwidth, h: ii.thumbheight,
      credit: `${title} — ${stripTags(md.Artist && md.Artist.value) || 'Wikimedia Commons'} (${stripTags(md.LicenseShortName && md.LicenseShortName.value) || 'see Commons'})`,
    };
  }).filter(Boolean);
  const cont = d.continue && d.continue.gsroffset;
  return { items, next: cont || off, done: !cont };
}

/* ───────── placing things on the board ───────── */
let stagger = 0, staggerT = 0;
function spot(w, h) {
  const c = viewCenter();
  const n = performance.now() - staggerT < 4000 ? ++stagger : (stagger = 0);
  staggerT = performance.now();
  const off = (n % 6) * 22 / S.view.z;
  return { x: c.x - w / 2 + off, y: c.y - h / 2 + off };
}
const screenSize = () => Math.min(260, Math.min(S.size.w, S.size.h) * 0.42);

function pick(it) {
  if (!it) return;
  if (it.kind === 'icon') addIcon(it.id);
  else addPhoto(it);
  if (S.size.w < 720) closeLib();
}

export function addIcon(id) {
  const side = (screenSize() * 0.55) / S.view.z;
  const { x, y } = spot(side, side);
  addObj({ id: uid(), t: 'icon', ic: id, x, y, w: side, h: side, c: S.style.c, o: S.style.o < 1 ? S.style.o : undefined, z: nextZ() });
  setTool('select');
  toast('Icon added — drag to move, corners to resize');
}

export async function addPhoto(it) {
  try {
    const img = await preload(it.src);
    const nw = img.naturalWidth || it.w || 400, nh = img.naturalHeight || it.h || 300;
    const k = screenSize() / S.view.z / Math.max(nw, nh) * 1.4;
    const w = nw * k, h = nh * k;
    const { x, y } = spot(w, h);
    const o = { id: uid(), t: 'img', src: it.src, x, y, w, h, z: nextZ() };
    if (it.credit) o.cr = it.credit.slice(0, 230);
    addObj(o);
    setTool('select');
    toast(it.credit ? 'Added · ' + it.credit.slice(0, 90) : 'Image added');
  } catch {
    toast('That image couldn’t be loaded', true);
  }
}

/* ───────── uploads (files, paste, drag & drop) ───────── */
function loadImg(file) {
  return new Promise((res, rej) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); res(img); };
    img.onerror = () => { URL.revokeObjectURL(url); rej(new Error('bad image')); };
    img.src = url;
  });
}
const toBlob = (c, type, q) => new Promise((res) => c.toBlob(res, type, q));

export async function uploadImageFile(file, at) {
  if (!file || !/^image\//.test(file.type)) return toast('That file isn’t an image', true);
  const t = toast.bind(null);
  try {
    const img = await loadImg(file);
    let nw = img.naturalWidth || 800, nh = img.naturalHeight || 600;
    const photo = file.type === 'image/jpeg';
    let max = 2000, blob;
    for (let tries = 0; tries < 3; tries++) {
      const k = Math.min(1, max / Math.max(nw, nh));
      const c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(nw * k)); c.height = Math.max(1, Math.round(nh * k));
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      blob = await toBlob(c, photo ? 'image/jpeg' : 'image/png', 0.9);
      if (blob && blob.size < 6.5 * 1024 * 1024) { nw = c.width; nh = c.height; break; }
      max = Math.round(max * 0.65);
    }
    if (!blob) throw new Error('encode');
    toast('Uploading…', false, 1500);
    const r = await fetch(httpUrl('/api/upload'), { method: 'POST', body: blob, headers: { 'content-type': blob.type } });
    if (!r.ok) throw new Error('upload ' + r.status);
    const { url } = await r.json();
    const k = (screenSize() * 1.4) / S.view.z / Math.max(nw, nh);
    const w = nw * k, h = nh * k;
    const p = at ? { x: at.x - w / 2, y: at.y - h / 2 } : spot(w, h);
    addObj({ id: uid(), t: 'img', src: url, x: p.x, y: p.y, w, h, z: nextZ() });
    setTool('select');
    if (S.size.w < 720) closeLib();
  } catch (e) {
    t('Couldn’t add that image' + (e.message && /upload 4/.test(e.message) ? ' (unsupported or too large)' : ''), true);
  }
}
