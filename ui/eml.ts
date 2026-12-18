type Part = { h: Map<string, string>; body: string };
export type Eml = { subject: string; from: string; to: string; cc: string; date: string; html: string; text: string; atts: { name: string; size: number }[] };

const toBytes = (s: string) => {
  const b = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i) & 255;
  return b;
};

const latin1 = (b: Uint8Array) => {
  let s = '';
  for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode(...b.subarray(i, i + 8192));
  return s;
};

function decodeBytes(b: Uint8Array, charset: string) {
  const cs = (charset || '').trim().replace(/^"|"$/g, '').toLowerCase();
  if (cs) {
    try { return new TextDecoder(cs).decode(b); } catch { /* fall through */ }
  }
  try { return new TextDecoder('utf-8', { fatal: true }).decode(b); } catch { return new TextDecoder('shift_jis').decode(b); }
}

function qpBytes(s: string, header: boolean) {
  const out: number[] = [];
  const src = header ? s.replace(/_/g, ' ') : s.replace(/=\r?\n/g, '');
  for (let i = 0; i < src.length; i++) {
    const c = src.charCodeAt(i);
    if (c === 61 && /^[0-9a-fA-F]{2}$/.test(src.substr(i + 1, 2))) {
      out.push(parseInt(src.substr(i + 1, 2), 16));
      i += 2;
    } else out.push(c & 255);
  }
  return new Uint8Array(out);
}

function b64Bytes(s: string) {
  try { return toBytes(atob(s.replace(/[^A-Za-z0-9+/]/g, ''))); } catch { return new Uint8Array(0); }
}

function decodeWords(s: string) {
  return s
    .replace(/(\?=)\s+(=\?)/g, '$1$2')
    .replace(/=\?([^?]+)\?([bBqQ])\?([^?]*)\?=/g, (_, cs: string, enc: string, tx: string) =>
      decodeBytes(enc.toLowerCase() === 'b' ? b64Bytes(tx) : qpBytes(tx, true), cs.replace(/\*.*$/, '')));
}

function splitPart(s: string): Part {
  let i = 0;
  let hEnd = -1;
  let bStart = s.length;
  for (; i < s.length; i++) {
    if (s.charCodeAt(i) !== 10) continue;
    if (s.charCodeAt(i + 1) === 10) { hEnd = i; bStart = i + 2; break; }
    if (s.charCodeAt(i + 1) === 13 && s.charCodeAt(i + 2) === 10) { hEnd = i; bStart = i + 3; break; }
  }
  const head = hEnd < 0 ? s : s.slice(0, hEnd);
  const h = new Map<string, string>();
  for (const line of head.replace(/\r?\n[ \t]+/g, ' ').split(/\r?\n/)) {
    const k = line.indexOf(':');
    if (k > 0) {
      const name = line.slice(0, k).trim().toLowerCase();
      if (!h.has(name)) h.set(name, line.slice(k + 1).trim());
    }
  }
  return { h, body: s.slice(bStart) };
}

function params(v: string) {
  const main = v.split(';')[0].trim().toLowerCase();
  const p = new Map<string, string>();
  const re = /;\s*([\w*-]+)\s*=\s*(?:"([^"]*)"|([^;]*))/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(v))) p.set(m[1].toLowerCase(), (m[2] ?? m[3] ?? '').trim());
  return { main, p };
}

function paramValue(p: Map<string, string>, key: string) {
  const star = p.get(key + '*');
  if (star) {
    const m = /^([^']*)'[^']*'(.*)$/.exec(star);
    try {
      if (m) return decodeBytes(qpBytes(m[2].replace(/%/g, '='), false), m[1]);
    } catch { /* ignore */ }
  }
  const v = p.get(key);
  return v ? decodeWords(v) : '';
}

function bodyBytes(part: Part) {
  const te = (part.h.get('content-transfer-encoding') || '').toLowerCase();
  if (te === 'base64') return b64Bytes(part.body);
  if (te === 'quoted-printable') return qpBytes(part.body, false);
  return toBytes(part.body);
}

export function parseEml(buf: ArrayBuffer): Eml {
  const root = splitPart(latin1(new Uint8Array(buf)));
  const hv = (k: string) => decodeWords(root.h.get(k) || '');
  const out: Eml = { subject: hv('subject'), from: hv('from'), to: hv('to'), cc: hv('cc'), date: hv('date'), html: '', text: '', atts: [] };
  const cids = new Map<string, string>();

  const walk = (part: Part, depth: number) => {
    const ct = params(part.h.get('content-type') || 'text/plain');
    if (ct.main.startsWith('multipart/') && depth < 8) {
      const bd = ct.p.get('boundary');
      if (!bd) return;
      const chunks = part.body.split('--' + bd);
      for (let i = 1; i < chunks.length; i++) {
        if (chunks[i].startsWith('--')) break;
        walk(splitPart(chunks[i].replace(/^\r?\n/, '')), depth + 1);
      }
      return;
    }
    const cd = params(part.h.get('content-disposition') || '');
    const name = paramValue(cd.p, 'filename') || paramValue(ct.p, 'name');
    const isText = ct.main === 'text/plain' || ct.main === 'text/html';
    if (isText && cd.main !== 'attachment' && !name) {
      const txt = decodeBytes(bodyBytes(part), ct.p.get('charset') || '');
      if (ct.main === 'text/html') { if (!out.html) out.html = txt; } else if (!out.text) out.text = txt;
      return;
    }
    const bytes = bodyBytes(part);
    const cid = (part.h.get('content-id') || '').replace(/^<|>$/g, '');
    if (cid && ct.main.startsWith('image/') && cd.main !== 'attachment' && bytes.length < 3_000_000) {
      cids.set(cid, `data:${ct.main};base64,${btoa(latin1(bytes))}`);
      return;
    }
    out.atts.push({ name: name || (ct.main === 'message/rfc822' ? 'message.eml' : ct.main), size: bytes.length });
  };
  walk(root, 0);
  if (out.html && cids.size) out.html = out.html.replace(/cid:([^"'\s)>]+)/gi, (m, id: string) => cids.get(id) ?? m);
  return out;
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const fmtSize = (n: number) => (n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB');

export function emlDoc(e: Eml, attLabel: string) {
  const row = (k: string, v: string) => (v ? `<tr><th>${k}</th><td>${esc(v)}</td></tr>` : '');
  const atts = e.atts.length
    ? `<tr><th>${esc(attLabel)}</th><td>${e.atts.map((a) => `${esc(a.name)} (${fmtSize(a.size)})`).join('<br>')}</td></tr>`
    : '';
  const body = e.html || `<pre style="white-space:pre-wrap;font:14px 'MS Gothic',monospace;margin:0">${esc(e.text)}</pre>`;
  return `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'">
<style>body{margin:0;font:14px "Segoe UI","Meiryo UI",sans-serif;color:#222}.hd{padding:12px 16px;background:#f3f5f9;border-bottom:1px solid #d8d8d8}
.hd h1{font-size:17px;margin:0 0 8px}.hd table{border-collapse:collapse;font-size:13px}.hd th{text-align:left;color:#667;padding:1px 12px 1px 0;vertical-align:top;white-space:nowrap}
.hd td{padding:1px 0;word-break:break-all}.bd{padding:14px 16px}</style>
<div class="hd"><h1>${esc(e.subject)}</h1><table>${row('From', e.from)}${row('To', e.to)}${row('Cc', e.cc)}${row('Date', e.date)}${atts}</table></div><div class="bd">${body}</div>`;
}
