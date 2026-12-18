import { LANGS, NAMES, detectLang, getLang, isLang, setLang, t } from './i18n.ts';

type Root = { name: string; path: string; kind: string; enabled: boolean; exists: boolean };

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const send = (o: unknown) => (window as any).ipc.postMessage(JSON.stringify(o));
const page = document.body.dataset.page;
let setRoots: Root[] = [];
let versionStr = '';

function renderRoots() {
  const box = $('roots');
  box.textContent = '';
  setRoots.forEach((r, i) => {
    const row = document.createElement('div');
    row.className = 'rt' + (r.exists ? '' : ' miss');
    const en = document.createElement('input');
    en.type = 'checkbox';
    en.checked = r.enabled;
    en.title = t('enabledTip');
    const wn = document.createElement('div');
    wn.className = 'wn';
    wn.textContent = t('pathWarn');
    const sync = () => {
      const bad = !r.exists && r.enabled;
      row.classList.toggle('miss', !r.exists);
      wn.classList.toggle('hide', !bad);
    };
    en.onchange = () => { r.enabled = en.checked; sync(); };
    const nm = document.createElement('input');
    nm.type = 'text';
    nm.value = r.name;
    nm.placeholder = t('namePh');
    nm.oninput = () => (r.name = nm.value);
    const pt = document.createElement('input');
    pt.type = 'text';
    pt.className = 'pth';
    pt.value = r.path;
    pt.placeholder = t('pathPh');
    pt.title = r.exists ? '' : t('missing');
    pt.oninput = () => { r.path = pt.value; r.exists = true; sync(); };
    const pc = document.createElement('div');
    pc.className = 'pc';
    pc.append(pt, wn);
    const br = document.createElement('button');
    br.className = 'btn';
    br.textContent = t('browse');
    br.onclick = () => send({ cmd: 'browse', idx: i });
    const kind = document.createElement('select');
    kind.innerHTML = `<option value="group">${t('kindGroup')}</option><option value="direct">${t('kindDirect')}</option>`;
    kind.value = r.kind;
    kind.onchange = () => (r.kind = kind.value);
    const del = document.createElement('button');
    del.className = 'btn';
    del.textContent = '✕';
    del.title = t('remove');
    del.onclick = () => { setRoots.splice(i, 1); renderRoots(); };
    row.append(en, nm, pc, br, kind, del);
    box.append(row);
    sync();
  });
}

function apply() {
  document.documentElement.lang = getLang();
  const title = t(page === 'manual' ? 'mTitle' : 'sTitle');
  document.title = title;
  send({ cmd: 'title', title });
  document.querySelectorAll<HTMLElement>('[data-i18n]').forEach((el) => (el.textContent = t(el.dataset.i18n!)));
  document.querySelectorAll<HTMLElement>('[data-i18n-html]').forEach((el) => (el.innerHTML = t(el.dataset.i18nHtml!)));
  if (page !== 'settings') return;
  $('about').innerHTML = t('about', { v: versionStr });
  const sel = $<HTMLSelectElement>('langsel');
  sel.innerHTML = LANGS.map((l) => `<option value="${l}">${NAMES[l]}</option>`).join('');
  sel.value = getLang();
  const zs = $<HTMLSelectElement>('zoomsel');
  const cur = Math.round((Number(localStorage.getItem('fsZoom')) || 1) * 10);
  zs.innerHTML = '';
  for (let p = 8; p <= 16; p++) zs.append(new Option(p * 10 + '%' + (p === 10 ? ' ' + t('zoomStd') : ''), String(p)));
  zs.value = String(Math.min(16, Math.max(8, cur)));
  renderRoots();
}

const close = () => send({ cmd: 'closeDlg' });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); });

(window as any).recv = (m: any) => {
  if (m.t === 'init') {
    if (isLang(m.lang)) setLang(m.lang);
    apply();
  } else if (m.t === 'nolog') {
    alert(t('noLog'));
  } else if (m.t === 'settings') {
    setRoots = m.roots;
    versionStr = m.version;
    apply();
  } else if (m.t === 'picked') {
    const r = setRoots[m.idx];
    if (r) {
      r.path = m.path;
      r.exists = true;
      if (!r.name.trim()) r.name = m.name;
      renderRoots();
    }
  } else if (m.t === 'shortcut') {
    $('scmsg').textContent = t(m.ok ? 'shortcutOk' : 'shortcutFail');
  }
};

if (page === 'manual') {
  $('mclose').addEventListener('click', close);
} else {
  $('langsel').addEventListener('change', () => {
    const v = $<HTMLSelectElement>('langsel').value;
    if (isLang(v)) { setLang(v); apply(); }
  });
  $('addroot').addEventListener('click', () => {
    setRoots.push({ name: '', path: '', kind: 'direct', enabled: true, exists: true });
    renderRoots();
  });
  $('openlog').addEventListener('click', (e) => { e.preventDefault(); send({ cmd: 'openlog' }); });
  $('shortcut').addEventListener('click', () => { $('scmsg').textContent = ''; send({ cmd: 'shortcut' }); });
  $('defaults').addEventListener('click', () => send({ cmd: 'defaults' }));
  $('cancel').addEventListener('click', close);
  $('save').addEventListener('click', () => {
    localStorage.setItem('fsZoom', String(Number($<HTMLSelectElement>('zoomsel').value) / 10));
    send({ cmd: 'saveSettings', roots: setRoots, lang: getLang() });
  });
}

setLang(detectLang());
apply();
send({ cmd: 'hello' });
if (page === 'settings') send({ cmd: 'getSettings' });
