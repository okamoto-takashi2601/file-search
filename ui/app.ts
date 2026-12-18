import { loadScene } from './mk5.ts';
import { Viewer } from './render.ts';
import { parseArdScene } from './ard.ts';
import { parseDxf } from './dxf.ts';
import { emlDoc, parseEml } from './eml.ts';
import { parseSmo } from './smo.ts';
import { NAMES, detectLang, getLang, isLang, setLang, t } from './i18n.ts';

type Folder = { tag: string; name: string; path: string; c: number; file: [number, number] | null };
type Root = { name: string; path: string; kind: string; enabled: boolean; exists: boolean };
type FileItem = { p: string; r: string; s: number; m: number };

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const send = (o: unknown) => (window as any).ipc.postMessage(JSON.stringify(o));
const enc = (p: string) => '/file?p=' + encodeURIComponent(p);
const viewer = new Viewer($<HTMLCanvasElement>('cv'));
let statusFn: () => string = () => t('loading');
let fileheadFn: () => string = () => t('fileHint');
const setStatus = (fn: () => string) => { statusFn = fn; $('status').textContent = fn(); };
const setFilehead = (fn: () => string) => { fileheadFn = fn; $('filehead').textContent = fn(); };
const renderMt = () => { $('mt').textContent = folders[selFolder] ? niceLabel(folders[selFolder]) : t('noFolder'); };

let ready = false;
let folders: Folder[] = [];
let selFolder = -1;
let seq = 0;
let savedRoots: Root[] = [];
let files: FileItem[] = [];
let selFile = '';
let selDir = '';
let rowsView: Row[] = [];
let browsing = false;
let treeDir = '';
let browseTimer = 0;
let ordered: FileItem[] = [];
let viewMode: 'list' | 'tree' = localStorage.getItem('fsView') === 'list' ? 'list' : 'tree';
const openState = new Map<string, boolean>();
type Node = { dirs: Map<string, Node>; files: FileItem[]; n: number };
type Row = { dir: true; path: string; name: string; depth: number; count: number; open: boolean } | { dir: false; f: FileItem; depth: number };
const base = (r: string) => r.split(/[\\/]/).pop() ?? r;

const fmtSize = (n: number) => (n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB');
const fmtDate = (t: number) => (t ? new Date(t * 1000).toISOString().slice(0, 10) : '');
const niceLabel = (f: Folder) => `${f.tag} ${f.name}`;

const loadList = (k: string): string[] => { try { return JSON.parse(localStorage.getItem(k) || '[]'); } catch { return []; } };
let pins = loadList('fsPins');
let recents = loadList('fsRecent');
const topList = () => [...pins, ...recents.filter((p) => !pins.includes(p))];
const doSearch = () => send({ cmd: 'search', q: q.value, top: topList() });
function togglePin(path: string) {
  pins = pins.includes(path) ? pins.filter((p) => p !== path) : [...pins, path];
  localStorage.setItem('fsPins', JSON.stringify(pins));
  doSearch();
}

const fold = (c: string) => c.normalize('NFKC').toLowerCase();

function highlight(el: HTMLElement, name: string, query: string) {
  const toks = query.replace(/㈱/g, '').split(/\s+/).filter(Boolean).map(fold);
  if (!toks.length) { el.textContent = name; return; }
  let flat = '';
  const owner: number[] = [];
  [...name].forEach((c, i) => { for (const ch of fold(c)) { flat += ch; owner.push(i); } });
  const hit = new Set<number>();
  for (const tk of toks) {
    for (let at = flat.indexOf(tk); at >= 0; at = flat.indexOf(tk, at + 1)) for (let k = 0; k < tk.length; k++) hit.add(owner[at + k]);
  }
  el.textContent = '';
  let run = '';
  let on = false;
  const flush = () => {
    if (!run) return;
    if (on) { const m = document.createElement('mark'); m.textContent = run; el.append(m); } else el.append(run);
    run = '';
  };
  [...name].forEach((c, i) => {
    const h = hit.has(i);
    if (h !== on) { flush(); on = h; }
    run += c;
  });
  flush();
}

function renderFolders() {
  const ul = $('folders');
  ul.textContent = '';
  const qv = q.value;
  folders.forEach((f, i) => {
    const li = document.createElement('li');
    li.innerHTML = `<div class="row"><div class="label"><span class="tag c${f.c}"></span><div class="nm"></div></div></div>`;
    (li.querySelector('.tag') as HTMLElement).textContent = f.tag;
    highlight(li.querySelector('.nm') as HTMLElement, f.name, qv);
    const pinned = pins.includes(f.path);
    if (pinned) {
      const st = document.createElement('span');
      st.className = 'pin';
      st.textContent = '★';
      li.querySelector('.label')!.prepend(st);
    }
    wireRow(li, f.path, !f.file, [[pinned ? t('unpin') : t('pin'), () => togglePin(f.path)]]);
    li.addEventListener('click', () => { selectFolder(i); $('folders').focus(); });
    li.addEventListener('dblclick', () => send({ cmd: f.file ? 'openfile' : 'open', path: f.path }));
    if (i === selFolder) li.classList.add('sel');
    ul.append(li);
  });
}

function selectFolder(i: number) {
  const changed = i !== selFolder;
  selFolder = i;
  document.querySelectorAll('#folders li').forEach((li, k) => {
    li.classList.toggle('sel', k === i);
    if (k === i) li.scrollIntoView({ block: 'nearest' });
  });
  if (document.body.classList.contains('compact')) {
    document.body.classList.remove('compact');
    fitWindow();
  }
  if (changed) {
    const p = folders[i]?.path;
    if (p) {
      recents = [p, ...recents.filter((r) => r !== p)].slice(0, 5);
      localStorage.setItem('fsRecent', JSON.stringify(recents));
    }
    resetFiles();
    $<HTMLInputElement>('mq').value = '';
    browseTimer = window.setTimeout(() => searchFiles('', true), 120);
  }
}

function resetFiles() {
  clearTimeout(browseTimer);
  browsing = false;
  seq++;
  send({ cmd: 'cancel' });
  files = [];
  selFile = '';
  selDir = '';
  openState.clear();
  renderFiles();
  clearPreview();
  setFilehead(() => t('fileHint'));
  renderMt();
}

let fileQ = '';
function searchFiles(q: string, browse = false) {
  const f = folders[selFolder];
  if (!f) return;
  if (f.file) return showSingle(f);
  fileQ = q;
  seq++;
  files = [];
  selFile = '';
  selDir = '';
  openState.clear();
  renderFiles();
  clearPreview();
  treeDir = f.path;
  browsing = browse || !q;
  setFilehead(() => (q ? t('searching', { q }) : t('loading')));
  send({ cmd: 'find', seq, dir: f.path, q });
  if (!browsing) $('files').focus();
}

function showSingle(f: Folder) {
  seq++;
  send({ cmd: 'cancel' });
  selFile = '';
  selDir = '';
  openState.clear();
  files = [{ p: f.path, r: f.name, s: f.file![0], m: f.file![1] }];
  treeDir = f.path;
  browsing = false;
  renderFiles();
  setFilehead(() => t('filesCount', { n: 1 }));
  pick(files[0]);
}

const DK = '\u0001';
const curKey = () => selFile || (selDir ? DK + selDir : '');
const curIndex = () => rowsView.findIndex((r) => (r.dir ? r.path === selDir : r.f.p === selFile));

function mark(prev: string, next: string) {
  rowEls.get(prev)?.classList.remove('sel');
  const el = rowEls.get(next);
  el?.classList.add('sel');
  el?.scrollIntoView({ block: 'nearest' });
  return !!el;
}

function selectRow(r: Row) {
  if (!r.dir) return pick(r.f);
  const prev = curKey();
  selFile = '';
  selDir = r.path;
  if (!mark(prev, DK + r.path)) renderFiles();
  clearPreview();
}

function moveFile(d: number) {
  const k = curIndex();
  const n = Math.min(rowsView.length - 1, Math.max(0, k + d));
  if (rowsView[n] && n !== k) selectRow(rowsView[n]);
}

function toggleDir(open?: boolean) {
  const r = rowsView[curIndex()];
  if (!r || !r.dir || (open !== undefined && open === r.open)) return false;
  openState.set(r.path, !r.open);
  renderFiles();
  return true;
}

let multi = new Set<string>();
const paintMulti = () => rowEls.forEach((el, k) => el.classList.toggle('multi', multi.size > 1 && multi.has(k)));
function clearMulti() { if (multi.size) { multi = new Set(); paintMulti(); } }
function multiClick(f: FileItem, e: MouseEvent) {
  const files = rowsView.filter((r): r is Extract<Row, { dir: false }> => !r.dir);
  if (e.shiftKey && selFile) {
    const a = files.findIndex((r) => r.f.p === selFile);
    const b = files.findIndex((r) => r.f.p === f.p);
    if (a >= 0 && b >= 0) multi = new Set(files.slice(Math.min(a, b), Math.max(a, b) + 1).map((r) => r.f.p));
  } else {
    if (!multi.size && selFile) multi.add(selFile);
    if (multi.has(f.p)) multi.delete(f.p); else multi.add(f.p);
  }
  paintMulti();
  if (!e.shiftKey && multi.has(f.p)) pick(f, true);
}

function pick(f: FileItem, keepMulti = false) {
  if (!keepMulti) clearMulti();
  const prev = curKey();
  selFile = f.p;
  selDir = '';
  if (!mark(prev, f.p)) renderFiles();
  preview(f);
}

function hideCtx() { $('ctx').classList.add('hide'); }

function showCtx(x: number, y: number, items: [string, () => void][]) {
  const m = $('ctx');
  m.textContent = '';
  for (const [label, fn] of items) {
    const d = document.createElement('div');
    d.textContent = label;
    d.addEventListener('click', () => { hideCtx(); fn(); });
    m.append(d);
  }
  m.classList.remove('hide');
  m.style.left = Math.max(0, Math.min(x, innerWidth - m.offsetWidth - 4)) + 'px';
  m.style.top = Math.max(0, Math.min(y, innerHeight - m.offsetHeight - 4)) + 'px';
}

document.addEventListener('mousedown', (e) => { if (!$('ctx').contains(e.target as Node)) hideCtx(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') hideCtx(); });
window.addEventListener('blur', hideCtx);
$('files').addEventListener('scroll', hideCtx);

function wireRow(li: HTMLElement, path: string, isDir: boolean, extra: [string, () => void][] = []) {
  li.draggable = true;
  const group = () => (!isDir && multi.size > 1 && multi.has(path) ? [...multi] : null);
  li.addEventListener('dragstart', (e) => { e.preventDefault(); const g = group(); send(g ? { cmd: 'drag', paths: g } : { cmd: 'drag', path }); });
  li.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    const g = group();
    if (g) {
      showCtx(e.clientX, e.clientY, [
        [t('ctxCopyN', { n: g.length }), () => send({ cmd: 'clip', paths: g })],
        [t('ctxCopyPathN', { n: g.length }), () => send({ cmd: 'cliptext', text: g.join('\r\n') })],
      ]);
      return;
    }
    const items: [string, () => void][] = isDir
      ? [[t('openFolder'), () => send({ cmd: 'open', path })]]
      : [[t('open'), () => send({ cmd: 'openfile', path })], [t('ctxReveal'), () => send({ cmd: 'reveal', path })]];
    items.push([t('ctxCopy'), () => send({ cmd: 'clip', path })]);
    items.push([t('ctxCopyPath'), () => send({ cmd: 'cliptext', text: path })]);
    items.push(...extra);
    showCtx(e.clientX, e.clientY, items);
  });
}

function buildRows(): Row[] {
  const root: Node = { dirs: new Map(), files: [], n: 0 };
  for (const f of shown()) {
    let node = root;
    for (const d of f.r.split(/[\\/]/).slice(0, -1)) {
      let c = node.dirs.get(d);
      if (!c) { c = { dirs: new Map(), files: [], n: 0 }; node.dirs.set(d, c); }
      c.n++;
      node = c;
    }
    node.files.push(f);
  }
  const rows: Row[] = [];
  const walk = (node: Node, prefix: string, depth: number) => {
    for (const [name, c] of [...node.dirs].sort((x, y) => x[0].localeCompare(y[0]))) {
      const path = prefix + name + '\\';
      const open = openState.get(path) ?? (browsing ? depth < 1 : true);
      rows.push({ dir: true, path, name, depth, count: c.n, open });
      if (open) walk(c, path, depth + 1);
    }
    for (const f of node.files.sort((x, y) => fileCmp(x, y, true))) rows.push({ dir: false, f, depth });
  };
  walk(root, '', 0);
  return rows;
}

const rowEls = new Map<string, HTMLElement>();

let sortMode = localStorage.getItem('fsSort') || 'name';
function fileCmp(a: FileItem, b: FileItem, byBase: boolean) {
  const byName = byBase ? base(a.r).localeCompare(base(b.r)) : a.r.localeCompare(b.r);
  if (sortMode === 'new') return b.m - a.m || byName;
  if (sortMode === 'old') return a.m - b.m || byName;
  if (sortMode === 'big') return b.s - a.s || byName;
  return byName;
}

function fillSort() {
  const sel = $<HTMLSelectElement>('sortsel');
  sel.innerHTML = '';
  for (const k of ['name', 'new', 'old', 'big']) {
    const o = document.createElement('option');
    o.value = k;
    o.textContent = t('sort_' + k);
    sel.append(o);
  }
  sel.value = sortMode;
}
$('sortsel').addEventListener('change', () => {
  sortMode = $<HTMLSelectElement>('sortsel').value;
  localStorage.setItem('fsSort', sortMode);
  renderFiles();
  $('files').focus();
});

const extOf = (r: string) => {
  const b = base(r);
  const i = b.lastIndexOf('.');
  return i > 0 ? b.slice(i + 1).toLowerCase() : '';
};
const hiddenExt = new Set<string>(JSON.parse(localStorage.getItem('fsHide') || '[]'));
const shown = () => (hiddenExt.size ? files.filter((f) => !hiddenExt.has(extOf(f.r))) : files);

function updateFtype() {
  const b = $('ftype');
  b.textContent = t('fType');
  b.classList.toggle('on', files.some((f) => hiddenExt.has(extOf(f.r))));
}

function renderTypes() {
  const counts = new Map<string, number>();
  for (const f of files) counts.set(extOf(f.r), (counts.get(extOf(f.r)) ?? 0) + 1);
  const box = $('tlist');
  box.textContent = '';
  [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).forEach(([ext, n]) => {
    const lb = document.createElement('label');
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = !hiddenExt.has(ext);
    cb.dataset.ext = ext;
    cb.onchange = () => { cb.checked ? hiddenExt.delete(ext) : hiddenExt.add(ext); applyTypes(); };
    const nm = document.createElement('span');
    nm.textContent = ext ? '.' + ext : t('noExt');
    const c = document.createElement('span');
    c.className = 'c';
    c.textContent = String(n);
    lb.append(cb, nm, c);
    box.append(lb);
  });
}

function applyTypes() {
  localStorage.setItem('fsHide', JSON.stringify([...hiddenExt]));
  renderFiles();
  if (selFile && !ordered.some((f) => f.p === selFile)) { selFile = ''; clearPreview(); }
}

function closeTypes() {
  $('tm').classList.add('hide');
  $('files').focus();
}

$('ftype').addEventListener('click', () => {
  $('tmtitle').textContent = t('fTypeTitle');
  $('tall').textContent = t('fAll');
  $('tnone').textContent = t('fNone');
  $('tclose').textContent = t('close');
  renderTypes();
  $('tm').classList.remove('hide');
  ($('tlist').querySelector('input') as HTMLElement | null)?.focus();
});
const setAll = (on: boolean) => {
  $('tlist').querySelectorAll<HTMLInputElement>('input').forEach((cb) => {
    cb.checked = on;
    on ? hiddenExt.delete(cb.dataset.ext!) : hiddenExt.add(cb.dataset.ext!);
  });
  applyTypes();
};
$('tall').addEventListener('click', () => setAll(true));
$('tnone').addEventListener('click', () => setAll(false));
$('tclose').addEventListener('click', closeTypes);
$('tm').addEventListener('mousedown', (e) => { if (e.target === $('tm')) closeTypes(); });
document.addEventListener('keydown', (e) => {
  if (!$('tm').classList.contains('hide') && (e.key === 'Escape' || (e.key === 'Enter' && !(e.target instanceof HTMLButtonElement)))) { e.preventDefault(); e.stopPropagation(); closeTypes(); }
}, true);

function renderFiles() {
  const tree = viewMode === 'tree';
  let rows: Row[];
  if (tree) rows = buildRows();
  else {
    files.sort((a, b) => fileCmp(a, b, false));
    rows = shown().map((f) => ({ dir: false, f, depth: 0 }));
  }
  updateFtype();
  rowsView = rows;
  ordered = rows.flatMap((r) => (r.dir ? [] : [r.f]));
  $('vlist').classList.toggle('on', !tree);
  $('vtree').classList.toggle('on', tree);
  const ul = $('files');
  ul.classList.toggle('tree', tree);
  ul.textContent = '';
  rowEls.clear();
  for (const r of rows) {
    const li = document.createElement('li');
    li.style.paddingLeft = 10 + r.depth * 16 + 'px';
    if (r.dir) {
      li.className = 'd' + (r.path === selDir ? ' sel' : '');
      rowEls.set(DK + r.path, li);
      li.innerHTML = '<span class="car"></span><span class="n"></span><span class="m"></span>';
      (li.children[0] as HTMLElement).textContent = r.open ? '▾' : '▸';
      (li.children[1] as HTMLElement).textContent = r.name;
      (li.children[2] as HTMLElement).textContent = String(r.count);
      li.addEventListener('click', () => {
        openState.set(r.path, !r.open);
        renderFiles();
        $('files').focus();
      });
      wireRow(li, treeDir.replace(/\\+$/, '') + '\\' + r.path.replace(/\\$/, ''), true);
    } else {
      const f = r.f;
      li.className = 'f' + (f.p === selFile ? ' sel' : '');
      li.innerHTML = '<span class="n"></span><span class="m"></span>';
      highlight(li.children[0] as HTMLElement, tree ? base(f.r) : f.r, fileQ);
      (li.children[1] as HTMLElement).textContent = `${fmtSize(f.s)}  ${fmtDate(f.m)}`;
      li.addEventListener('click', (e) => {
        if (e.ctrlKey || e.shiftKey) multiClick(f, e); else pick(f);
        $('files').focus();
      });
      li.addEventListener('dblclick', () => send({ cmd: 'openfile', path: f.p }));
      wireRow(li, f.p, false);
      rowEls.set(f.p, li);
      if (multi.size > 1 && multi.has(f.p)) li.classList.add('multi');
    }
    ul.append(li);
    if (li.classList.contains('sel')) li.scrollIntoView({ block: 'nearest' });
  }
}

const setView = (v: 'list' | 'tree') => {
  viewMode = v;
  localStorage.setItem('fsView', v);
  renderFiles();
};
$('vlist').addEventListener('click', () => { setView('list'); $('files').focus(); });
$('vtree').addEventListener('click', () => { setView('tree'); $('files').focus(); });

function resetFrame() {
  const fr = $<HTMLIFrameElement>('frame');
  fr.removeAttribute('srcdoc');
  fr.removeAttribute('sandbox');
  fr.src = 'about:blank';
}

function clearPreview() {
  pvToken++;
  for (const id of ['cv', 'frame', 'img', 'txt', 'msg']) $(id).classList.add('hide');
  resetFrame();
  $('pvname').textContent = t('preview');
  $<HTMLButtonElement>('openfile').hidden = true;
}

const openCurrent = () => { if (selFile) send({ cmd: 'openfile', path: selFile }); };
$('pv').addEventListener('dblclick', (e) => { if (e.target !== $('cv')) openCurrent(); });
$('pvname').addEventListener('dblclick', openCurrent);

function showOnly(id: string) {
  for (const k of ['cv', 'frame', 'img', 'txt', 'msg']) $(k).classList.toggle('hide', k !== id);
}

let pvToken = 0;
function epsHelp() {
  const box = document.createElement('div');
  box.style.cssText = 'text-align:center;padding:20px;line-height:2';
  const a = document.createElement('a');
  a.href = '#';
  a.textContent = 'https://ghostscript.com/releases/gsdnld.html';
  a.style.color = '#9cc4ff';
  a.onclick = (e) => { e.preventDefault(); send({ cmd: 'gsurl' }); };
  const br = () => document.createElement('br');
  box.append(t('epsNoGs'), br(), a, br(), t('epsHint'));
  $('msg').textContent = '';
  $('msg').append(box);
  showOnly('msg');
}

let tifPage = 0;
let tifPages = 1;
let tifUrl = '';
async function loadTif(f: FileItem, page: number, token: number, fail: () => void) {
  const res = await fetch('/tiff?p=' + encodeURIComponent(f.p) + '&n=' + page);
  if (token !== pvToken) return;
  if (!res.ok) return fail();
  tifPages = Number(res.headers.get('X-Pages')) || 1;
  tifPage = Math.min(page, tifPages - 1);
  const blob = await res.blob();
  if (token !== pvToken) return;
  if (tifUrl) URL.revokeObjectURL(tifUrl);
  tifUrl = URL.createObjectURL(blob);
  $<HTMLImageElement>('img').src = tifUrl;
  showOnly('img');
  $('pager').hidden = tifPages < 2;
  $('ppos').textContent = `${tifPage + 1} / ${tifPages}`;
  $<HTMLButtonElement>('pprev').disabled = tifPage <= 0;
  $<HTMLButtonElement>('pnext').disabled = tifPage >= tifPages - 1;
  $('pprev').onclick = () => loadTif(f, tifPage - 1, token, fail);
  $('pnext').onclick = () => loadTif(f, tifPage + 1, token, fail);
}

async function preview(f: FileItem) {
  const token = ++pvToken;
  $('pager').hidden = true;
  const ext = (f.p.split('.').pop() || '').toLowerCase();
  const name = f.p.split('\\').pop()!;
  $('pvname').textContent = name;
  const btn = $<HTMLButtonElement>('openfile');
  btn.hidden = false;
  btn.onclick = () => send({ cmd: 'openfile', path: f.p });
  const msg = (t: string) => { $('msg').textContent = t; showOnly('msg'); };
  resetFrame();
  try {
    if (ext === 'eml') {
      const buf = await (await fetch(enc(f.p))).arrayBuffer();
      if (token !== pvToken) return;
      const fr = $<HTMLIFrameElement>('frame');
      fr.setAttribute('sandbox', '');
      fr.srcdoc = emlDoc(parseEml(buf), t('emlAtt'));
      showOnly('frame');
    } else if (ext === 'pdf') {
      $<HTMLIFrameElement>('frame').src = enc(f.p);
      showOnly('frame');
    } else if (['doc', 'docx', 'rtf', 'ppt', 'pptx', 'pps', 'ppsx', 'xls', 'xlsx', 'xlsm'].includes(ext)) {
      msg(t('converting'));
      const res = await fetch(enc(f.p).replace('/file', '/convert'));
      if (token !== pvToken) return;
      if (!res.ok) return msg(t('convertFail'));
      const blob = new Blob([await res.arrayBuffer()], { type: 'application/pdf' });
      if (token !== pvToken) return;
      $<HTMLIFrameElement>('frame').src = URL.createObjectURL(blob);
      showOnly('frame');
    } else if (ext === 'ai') {
      const res = await fetch(enc(f.p));
      if (!res.ok) return msg(t('noPreview', { ext }));
      const blob = new Blob([await res.arrayBuffer()], { type: 'application/pdf' });
      if (token !== pvToken) return;
      $<HTMLIFrameElement>('frame').src = URL.createObjectURL(blob);
      showOnly('frame');
    } else if (ext === 'eps') {
      const img = $<HTMLImageElement>('img');
      img.onerror = () => { if (token === pvToken) epsHelp(); };
      img.src = '/render?p=' + encodeURIComponent(f.p);
      showOnly('img');
    } else if (ext === 'tif' || ext === 'tiff') {
      await loadTif(f, 0, token, () => msg(t('noPreview', { ext })));
    } else if (['png', 'jpg', 'jpeg', 'gif', 'bmp', 'webp', 'svg'].includes(ext)) {
      $<HTMLImageElement>('img').src = enc(f.p);
      showOnly('img');
    } else if (ext === 'd' || ext === 'mk5') {
      showOnly('cv');
      const buf = await (await fetch(enc(f.p))).arrayBuffer();
      if (token !== pvToken) return;
      const scene = loadScene(buf);
      if (!scene) return msg(t('notCad'));
      await new Promise(requestAnimationFrame);
      if (token !== pvToken) return;
      viewer.show(scene);
    } else if (ext === 'ard') {
      showOnly('cv');
      const buf = await (await fetch(enc(f.p))).arrayBuffer();
      if (token !== pvToken) return;
      const scene = parseArdScene(new Uint8Array(buf));
      if (!scene) return msg(t('noPreview', { ext }));
      await new Promise(requestAnimationFrame);
      if (token !== pvToken) return;
      viewer.show(scene);
    } else if (ext === 'smo') {
      showOnly('cv');
      const buf = await (await fetch(enc(f.p))).arrayBuffer();
      if (token !== pvToken) return;
      let text: string;
      try { text = new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch { text = new TextDecoder('shift_jis').decode(buf); }
      const scene = parseSmo(text);
      if (!scene) return msg(t('noPreview', { ext }));
      await new Promise(requestAnimationFrame);
      if (token !== pvToken) return;
      viewer.show(scene);
    } else if (ext === 'dxf') {
      showOnly('cv');
      const buf = await (await fetch(enc(f.p))).arrayBuffer();
      if (token !== pvToken) return;
      let text: string;
      try { text = new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch { text = new TextDecoder('shift_jis').decode(buf); }
      const scene = text.startsWith('AutoCAD Binary DXF') ? null : parseDxf(text);
      if (!scene) return msg(t('noPreview', { ext }));
      await new Promise(requestAnimationFrame);
      if (token !== pvToken) return;
      viewer.show(scene);
    } else if (['txt', 'csv', 'log'].includes(ext)) {
      const buf = await (await fetch(enc(f.p))).arrayBuffer();
      let text: string;
      try { text = new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch { text = new TextDecoder('shift_jis').decode(buf); }
      $('txt').textContent = text;
      showOnly('txt');
    } else {
      msg(t('noPreview', { ext }));
    }
  } catch {
    msg(t('readFail'));
  }
}



let total = 0;
let idxKind = '';
const idxSuffix = () => (idxKind === 'cached' ? ' · ' + t('refreshing') : idxKind === 'stale' ? ' · ' + t('staleNote') : '');
const rescan = () => { ready = false; send({ cmd: 'rescan' }); };
$('refresh').addEventListener('click', rescan);
document.addEventListener('keydown', (e) => { if (e.key === 'F5' || (e.ctrlKey && e.key.toLowerCase() === 'r')) { e.preventDefault(); rescan(); } });
function showNoRoot() {
  $('warnmsg').textContent = t('noRoot');
  $('warnbtn').textContent = t('noRootBtn');
  $('warn').classList.remove('hide');
  setStatus(() => t('noRootStat'));
}

let updVer = '';
function showUpdate(failed: boolean) {
  if (!updVer) return;
  $('upd').classList.remove('hide');
  $('updmsg').textContent = failed ? t('updFail') : t('updAvail', { v: updVer });
  const b = $<HTMLButtonElement>('updbtn');
  b.disabled = false;
  b.textContent = t('updBtn');
}
$('updbtn').addEventListener('click', () => {
  const b = $<HTMLButtonElement>('updbtn');
  b.disabled = true;
  b.textContent = t('updBusy');
  send({ cmd: 'update' });
});

function fitWindow() {
  send({ cmd: 'wide', wide: !document.body.classList.contains('compact') });
}

function renderInfo() {
  const box = $('info');
  box.textContent = '';
  const row = (label: string) => {
    const d = document.createElement('div');
    const b = document.createElement('b');
    b.textContent = label;
    d.append(b);
    box.append(d);
    return d;
  };
  row(t('sLang')).append(NAMES[getLang()]);
  const fr = row(t('sFolders'));
  const on = savedRoots.filter((r) => r.enabled);
  if (!on.length) fr.append('-');
  on.forEach((r, i) => {
    if (i) fr.append(', ');
    const s = document.createElement('span');
    s.textContent = (r.exists ? '〇 ' : '× ') + r.name;
    s.title = r.path;
    if (!r.exists) { s.className = 'miss'; s.title = `${r.path} (${t('missing')})`; }
    fr.append(s);
  });
}

function applyLang() {
  const lang = getLang();
  document.documentElement.lang = lang;
  document.title = t('winTitle');
  send({ cmd: 'title', title: t('winTitle') });
  document.querySelectorAll<HTMLElement>('[data-i18n]').forEach((el) => (el.textContent = t(el.dataset.i18n!)));
  document.querySelectorAll<HTMLElement>('[data-i18n-ph]').forEach((el) => ((el as HTMLInputElement).placeholder = t(el.dataset.i18nPh!)));
  document.querySelectorAll<HTMLElement>('[data-i18n-title]').forEach((el) => (el.title = t(el.dataset.i18nTitle!)));
  document.querySelectorAll<HTMLElement>('[data-i18n-html]').forEach((el) => (el.innerHTML = t(el.dataset.i18nHtml!)));
  $('status').textContent = statusFn();
  $('filehead').textContent = fileheadFn();
  renderMt();
  updateFtype();
  fillSort();
  if (!selFile) $('pvname').textContent = t('preview');
  renderInfo();
  renderFolders();
  if (selFolder >= 0) selectFolder(selFolder);
}

$('help').addEventListener('click', () => send({ cmd: 'openDlg', kind: 'manual' }));
$('gear').addEventListener('click', () => send({ cmd: 'openDlg', kind: 'settings' }));
$('foot').addEventListener('click', () => send({ cmd: 'openDlg', kind: 'settings' }));

const q = $<HTMLInputElement>('q');
q.addEventListener('keydown', (e) => {
  if (e.key !== 'Enter' || e.isComposing) return;
  if (!ready) { setStatus(() => t('loading')); return; }
  if (!total) { showNoRoot(); return; }
  if (!folders.length) { q.select(); return; }
  clearTimeout(filterTimer);
  if (selFolder < 0) selectFolder(0);
  $('folders').focus();
});
let filterTimer = 0;
q.addEventListener('input', () => {
  clearTimeout(filterTimer);
  filterTimer = window.setTimeout(() => ready && doSearch(), 150);
});
let zoomLevel = Number(localStorage.getItem('fsZoom')) || 1;
function setZoom(z: number) {
  zoomLevel = Math.min(1.6, Math.max(0.8, Math.round(z * 10) / 10));
  (document.documentElement.style as CSSStyleDeclaration & { zoom: string }).zoom = String(zoomLevel);
  localStorage.setItem('fsZoom', String(zoomLevel));
}
setZoom(zoomLevel);

document.addEventListener('keydown', (e) => {
  if (!e.ctrlKey || e.altKey || e.metaKey) return;
  const k = e.key.toLowerCase();
  if (k === '=' || k === '+' || k === '-' || k === '0') { e.preventDefault(); setZoom(k === '0' ? 1 : zoomLevel + (k === '-' ? -0.1 : 0.1)); }
  else if (k === 'f') { e.preventDefault(); q.focus(); q.select(); }
  else if (k === 'l') {
    const p = selFile || folders[selFolder]?.path;
    if (p) { e.preventDefault(); send({ cmd: 'cliptext', text: p }); }
  }
});
let lastSec = '';
document.addEventListener('mousedown', (e) => { lastSec = (e.target as HTMLElement).closest('section')?.id ?? ''; }, true);
document.addEventListener('keydown', (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey || !(e.key.length === 1 || e.key === 'Process')) return;
  const a = document.activeElement as HTMLElement | null;
  if (a && (/^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName) || (a.tagName === 'BUTTON' && e.key === ' '))) return;
  if (!$('tm').classList.contains('hide')) return;
  const sec = a?.closest('section')?.id || lastSec;
  if (sec === 's1') q.focus();
  else if (sec === 's2') $('mq').focus();
});
$('warnbtn').addEventListener('click', () => send({ cmd: 'openDlg', kind: 'settings' }));
q.addEventListener('click', () => q.select());
q.addEventListener('keydown', (e) => { if (e.key === 'ArrowDown' && folders.length) { e.preventDefault(); if (selFolder < 0) selectFolder(0); $('folders').focus(); } });

(window as any).recv = (m: any) => {
  if (m.t === 'loading') {
    ready = false;
    setStatus(() => t('loading'));
  } else if (m.t === 'init') {
    if (isLang(m.lang)) setLang(m.lang);
    applyLang();
  } else if (m.t === 'settings') {
    savedRoots = m.roots;
    renderInfo();
  } else if (m.t === 'update') {
    updVer = m.version;
    showUpdate(false);
  } else if (m.t === 'updateFail') {
    showUpdate(true);
  } else if (m.t === 'applied') {
    $('warn').classList.add('hide');
    if (isLang(m.lang)) setLang(m.lang);
    setZoom(Number(localStorage.getItem('fsZoom')) || 1);
    applyLang();
    send({ cmd: 'getSettings' });
    folders = [];
    selFolder = -1;
    renderFolders();
    resetFiles();
    setStatus(() => t('loading'));
  } else if (m.t === 'ready') {
    ready = true;
    const n = m.n;
    total = n;
    if (n) $('warn').classList.add('hide');
    idxKind = m.cached ? 'cached' : m.stale ? 'stale' : '';
    if (!n) showNoRoot();
    else setStatus(() => t('loaded', { n }) + idxSuffix());
    doSearch();
    send({ cmd: 'getSettings' });
  } else if (m.t === 'folders') {
    const keep = folders[selFolder]?.path;
    folders = m.items;
    const at = keep ? folders.findIndex((f) => f.path === keep) : -1;
    selFolder = at;
    renderFolders();
    if (at < 0 && keep) resetFiles();
    if (folders.length === 1 && selFolder !== 0) selectFolder(0);
    const n = m.total as number;
    const capped = n > folders.length;
    if (total) setStatus(() => t('count', { n }) + (capped ? t('capped') : '') + idxSuffix());
  } else if (m.t === 'files' && m.seq === seq) {
    files.push(...m.items);
    renderFiles();
    if (!selFile && !selDir && ordered.length && !browsing) pick(ordered[0]);
  } else if (m.t === 'filesDone' && m.seq === seq) {
    const n = files.length;
    const capped = !!m.capped;
    setFilehead(() => t('filesCount', { n }) + (capped ? t('capped') : ''));
    if (!n && !browsing) { $('mq').focus(); $<HTMLInputElement>('mq').select(); }
  }
};

$('folders').addEventListener('keydown', (e) => {
  if (e.key === 'ArrowDown') { e.preventDefault(); if (selFolder < folders.length - 1) selectFolder(selFolder + 1); }
  else if (e.key === 'ArrowUp') { e.preventDefault(); if (selFolder > 0) selectFolder(selFolder - 1); else q.focus(); }
  else if (e.key === 'Enter' || e.key === 'ArrowRight') { e.preventDefault(); $('mq').focus(); }
});
$('mq').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.isComposing) {
    e.preventDefault();
    searchFiles($<HTMLInputElement>('mq').value.trim());
  } else if (e.key === 'ArrowDown' && rowsView.length) {
    e.preventDefault();
    if (curIndex() < 0) selectRow(rowsView[0]);
    $('files').focus();
  }
  else if (e.key === 'ArrowUp' || e.key === 'Escape') { e.preventDefault(); $('folders').focus(); }
  else if (e.key === 'ArrowLeft') {
    const el = $<HTMLInputElement>('mq');
    if (el.selectionStart === 0 && el.selectionEnd === 0) { e.preventDefault(); $('folders').focus(); }
  }
});
$('files').addEventListener('keydown', (e) => {
  if (e.key === 'ArrowDown') { e.preventDefault(); moveFile(1); }
  else if (e.key === 'ArrowUp') { e.preventDefault(); if (curIndex() <= 0) $('mq').focus(); else moveFile(-1); }
  else if (e.key === 'Enter' && selFile) { e.preventDefault(); send({ cmd: 'openfile', path: selFile }); }
  else if (e.key === 'Enter' && selDir) { e.preventDefault(); toggleDir(); }
  else if (e.key === 'ArrowRight' && selDir) { e.preventDefault(); toggleDir(true); }
  else if (e.key === 'ArrowLeft' && selDir && toggleDir(false)) e.preventDefault();
  else if (e.key === 'Escape' && multi.size) { e.preventDefault(); clearMulti(); }
  else if (e.ctrlKey && e.key.toLowerCase() === 'a') {
    e.preventDefault();
    multi = new Set(rowsView.flatMap((r) => (r.dir ? [] : [r.f.p])));
    paintMulti();
  }
  else if (e.key === 'ArrowLeft' || e.key === 'Escape') { e.preventDefault(); $('folders').focus(); }
});

setLang(detectLang());
applyLang();
send({ cmd: 'hello' });
send({ cmd: 'getSettings' });
