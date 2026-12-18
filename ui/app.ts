import { loadScene } from './mk5.ts';
import { Viewer } from './render.ts';
import { parseArdScene } from './ard.ts';
import { parseDxf } from './dxf.ts';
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
const ICON_OPEN = '<svg viewBox="0 0 24 24"><path d="m6 14 1.5-2.9A2 2 0 0 1 9.2 10H20a2 2 0 0 1 1.9 2.6l-1.6 5A2 2 0 0 1 18.4 19H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.7.9l.8 1.2a2 2 0 0 0 1.6.9H18a2 2 0 0 1 2 2v2"/></svg>';

let ready = false;
let folders: Folder[] = [];
let selFolder = -1;
let seq = 0;
let savedRoots: Root[] = [];
let files: FileItem[] = [];
let selFile = '';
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

function renderFolders() {
  const ul = $('folders');
  ul.textContent = '';
  folders.forEach((f, i) => {
    const li = document.createElement('li');
    li.innerHTML = `<div class="row"><div class="label"><span class="tag c${f.c}"></span><div class="nm"></div></div>
      <button class="ic" title="${t('openFolder')}">${ICON_OPEN}</button></div>`;
    (li.querySelector('.tag') as HTMLElement).textContent = f.tag;
    (li.querySelector('.nm') as HTMLElement).textContent = f.name;
    li.addEventListener('click', () => { selectFolder(i); $('folders').focus(); });
    li.addEventListener('dblclick', () => $('mq').focus());
    li.querySelector('button')!.addEventListener('click', (e) => { e.stopPropagation(); send({ cmd: f.file ? 'reveal' : 'open', path: f.path }); });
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
  if (changed) {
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
  openState.clear();
  renderFiles();
  clearPreview();
  setFilehead(() => t('fileHint'));
  renderMt();
}

function searchFiles(q: string, browse = false) {
  const f = folders[selFolder];
  if (!f) return;
  if (f.file) return showSingle(f);
  seq++;
  files = [];
  selFile = '';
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
  openState.clear();
  files = [{ p: f.path, r: f.name, s: f.file![0], m: f.file![1] }];
  treeDir = f.path;
  browsing = false;
  renderFiles();
  setFilehead(() => t('filesCount', { n: 1 }));
  pick(files[0]);
}

function moveFile(d: number) {
  const k = ordered.findIndex((f) => f.p === selFile);
  const n = Math.min(ordered.length - 1, Math.max(0, k + d));
  if (ordered[n] && ordered[n].p !== selFile) pick(ordered[n]);
}

function pick(f: FileItem) {
  const prev = rowEls.get(selFile);
  const next = rowEls.get(f.p);
  selFile = f.p;
  if (next) {
    prev?.classList.remove('sel');
    next.classList.add('sel');
    next.scrollIntoView({ block: 'nearest' });
  } else renderFiles();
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

function wireRow(li: HTMLElement, path: string, isDir: boolean) {
  li.draggable = true;
  li.addEventListener('dragstart', (e) => { e.preventDefault(); send({ cmd: 'drag', path }); });
  li.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    const items: [string, () => void][] = isDir
      ? [[t('openFolder'), () => send({ cmd: 'open', path })]]
      : [[t('open'), () => send({ cmd: 'openfile', path })], [t('ctxReveal'), () => send({ cmd: 'reveal', path })]];
    items.push([t('ctxCopy'), () => send({ cmd: 'clip', path })]);
    items.push([t('ctxCopyPath'), () => send({ cmd: 'cliptext', text: path })]);
    showCtx(e.clientX, e.clientY, items);
  });
}

function buildRows(): Row[] {
  const root: Node = { dirs: new Map(), files: [], n: 0 };
  for (const f of files) {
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
    for (const f of node.files.sort((x, y) => base(x.r).localeCompare(base(y.r)))) rows.push({ dir: false, f, depth });
  };
  walk(root, '', 0);
  return rows;
}

const rowEls = new Map<string, HTMLElement>();

function renderFiles() {
  const tree = viewMode === 'tree';
  let rows: Row[];
  if (tree) rows = buildRows();
  else {
    files.sort((a, b) => a.r.localeCompare(b.r));
    rows = files.map((f) => ({ dir: false, f, depth: 0 }));
  }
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
      li.className = 'd';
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
      (li.children[0] as HTMLElement).textContent = tree ? base(f.r) : f.r;
      (li.children[1] as HTMLElement).textContent = `${fmtSize(f.s)}  ${fmtDate(f.m)}`;
      li.addEventListener('click', () => { pick(f); $('files').focus(); });
      li.addEventListener('dblclick', () => send({ cmd: 'openfile', path: f.p }));
      wireRow(li, f.p, false);
      rowEls.set(f.p, li);
    }
    ul.append(li);
    if (!r.dir && r.f.p === selFile) li.scrollIntoView({ block: 'nearest' });
  }
}

const setView = (v: 'list' | 'tree') => {
  viewMode = v;
  localStorage.setItem('fsView', v);
  renderFiles();
};
$('vlist').addEventListener('click', () => { setView('list'); $('files').focus(); });
$('vtree').addEventListener('click', () => { setView('tree'); $('files').focus(); });

function clearPreview() {
  pvToken++;
  for (const id of ['cv', 'frame', 'img', 'txt', 'msg']) $(id).classList.add('hide');
  $<HTMLIFrameElement>('frame').src = 'about:blank';
  $('pvname').textContent = t('preview');
  $<HTMLButtonElement>('openfile').hidden = true;
}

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

async function preview(f: FileItem) {
  const token = ++pvToken;
  const ext = (f.p.split('.').pop() || '').toLowerCase();
  const name = f.p.split('\\').pop()!;
  $('pvname').textContent = name;
  const btn = $<HTMLButtonElement>('openfile');
  btn.hidden = false;
  btn.onclick = () => send({ cmd: 'openfile', path: f.p });
  const msg = (t: string) => { $('msg').textContent = t; showOnly('msg'); };
  $<HTMLIFrameElement>('frame').src = 'about:blank';
  try {
    if (ext === 'pdf') {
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
      const img = $<HTMLImageElement>('img');
      img.onerror = () => { if (token === pvToken) msg(t('noPreview', { ext })); };
      img.src = '/tiff?p=' + encodeURIComponent(f.p);
      showOnly('img');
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
  q.select();
  if (!ready) { setStatus(() => t('loading')); return; }
  if (!total) { showNoRoot(); return; }
  send({ cmd: 'search', q: q.value });
});
$('warnbtn').addEventListener('click', () => send({ cmd: 'openDlg', kind: 'settings' }));
q.addEventListener('click', () => q.select());
q.addEventListener('keydown', (e) => { if (e.key === 'ArrowDown' && folders.length) { e.preventDefault(); $('folders').focus(); } });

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
    setStatus(() => t('loaded', { n }));
  } else if (m.t === 'folders') {
    folders = m.items;
    selFolder = -1;
    renderFolders();
    const n = folders.length;
    setStatus(() => t('count', { n }));
    if (folders.length && document.body.classList.contains('compact')) {
      document.body.classList.remove('compact');
      fitWindow();
    }
    if (folders.length) { selectFolder(0); $('folders').focus(); } else { resetFiles(); q.focus(); q.select(); }
  } else if (m.t === 'files' && m.seq === seq) {
    files.push(...m.items);
    renderFiles();
    if (!selFile && ordered.length && !browsing) pick(ordered[0]);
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
  } else if (e.key === 'ArrowDown' && ordered.length) {
    e.preventDefault();
    if (!selFile) pick(ordered[0]);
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
  else if (e.key === 'ArrowUp') { e.preventDefault(); if (!selFile || (ordered[0] && ordered[0].p === selFile)) $('mq').focus(); else moveFile(-1); }
  else if (e.key === 'Enter' && selFile) { e.preventDefault(); send({ cmd: 'openfile', path: selFile }); }
  else if (e.key === 'ArrowLeft' || e.key === 'Escape') { e.preventDefault(); $('folders').focus(); }
});

setLang(detectLang());
applyLang();
send({ cmd: 'hello' });
send({ cmd: 'getSettings' });
