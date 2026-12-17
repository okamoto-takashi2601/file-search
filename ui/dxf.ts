import type { Scene, Stroke, Label, Pt } from './mk5.ts';

type Ent = { type: string; g: [number, string][] };
type Mat = { a: number; b: number; c: number; d: number; e: number; f: number };
type Block = { base: Pt; ents: Ent[] };

const ID: Mat = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
const ACI = [0, 2, 6, 4, 5, 1, 3, 7];
const rad = (d: number) => (d * Math.PI) / 180;
const mul = (m: Mat, n: Mat): Mat => ({
  a: m.a * n.a + m.c * n.b, b: m.b * n.a + m.d * n.b,
  c: m.a * n.c + m.c * n.d, d: m.b * n.c + m.d * n.d,
  e: m.a * n.e + m.c * n.f + m.e, f: m.b * n.e + m.d * n.f + m.f,
});
const apply = (m: Mat, p: Pt): Pt => ({ x: m.a * p.x + m.c * p.y + m.e, y: m.b * p.x + m.d * p.y + m.f });
const num = (g: Ent['g'], code: number, d = 0) => {
  const v = g.find((p) => p[0] === code);
  return v ? parseFloat(v[1]) || d : d;
};
const str = (g: Ent['g'], code: number) => g.find((p) => p[0] === code)?.[1] ?? '';

function arcPts(c: Pt, r: number, a0: number, a1: number): Pt[] {
  const n = Math.max(4, Math.ceil((Math.abs(a1 - a0) / (2 * Math.PI)) * 72));
  return Array.from({ length: n + 1 }, (_, i) => {
    const a = a0 + ((a1 - a0) * i) / n;
    return { x: c.x + r * Math.cos(a), y: c.y + r * Math.sin(a) };
  });
}

function bulgePts(p: Pt, q: Pt, bulge: number): Pt[] {
  if (!bulge) return [q];
  const dx = q.x - p.x, dy = q.y - p.y, d = Math.hypot(dx, dy);
  if (d === 0) return [q];
  const th = 4 * Math.atan(bulge);
  const r = d / (2 * Math.sin(th / 2));
  const mx = (p.x + q.x) / 2, my = (p.y + q.y) / 2;
  const h = r * Math.cos(th / 2);
  const c = { x: mx - (dy / d) * h, y: my + (dx / d) * h };
  const a0 = Math.atan2(p.y - c.y, p.x - c.x);
  return arcPts(c, Math.abs(r), a0, a0 + th).slice(1);
}

function mtext(s: string): string[] {
  return s
    .replace(/\\P/g, '\n')
    .replace(/\\[ACFHQTWfhqtwal][^;]*;/g, '')
    .replace(/\\[LlOoKk]/g, '')
    .replace(/\\\\/g, '\\')
    .replace(/[{}]/g, '')
    .split('\n');
}

const plain = (s: string) => s.replace(/%%[dD]/g, '°').replace(/%%[pP]/g, '±').replace(/%%[cC]/g, 'Ø').replace(/%%[uUoO]/g, '');

export function parseDxf(text: string): Scene | null {
  const lines = text.split('\n');
  const pairs: [number, string][] = [];
  for (let i = 0; i + 1 < lines.length; i += 2) pairs.push([parseInt(lines[i], 10), lines[i + 1].replace(/\r$/, '')]);

  const entities: Ent[] = [];
  const blocks = new Map<string, Block>();
  const layers = new Map<string, number>();
  let section = '';
  let curBlock: { name: string; blk: Block } | null = null;

  let cur: Ent | null = null;
  const flush = () => {
    if (!cur) return;
    if (section === 'ENTITIES') entities.push(cur);
    else if (section === 'BLOCKS' && curBlock) {
      if (cur.type === 'BLOCK') {
        curBlock.name = str(cur.g, 2);
        curBlock.blk.base = { x: num(cur.g, 10), y: num(cur.g, 20) };
      } else curBlock.blk.ents.push(cur);
    } else if (section === 'TABLES' && cur.type === 'LAYER') {
      const flags = num(cur.g, 70);
      const col = num(cur.g, 62, 7);
      layers.set(str(cur.g, 2), flags & 1 || col < 0 ? -1 : col);
    }
    cur = null;
  };

  for (let i = 0; i < pairs.length; i++) {
    const [code, val] = pairs[i];
    if (code === 0) {
      flush();
      if (val === 'SECTION') { section = pairs[i + 1]?.[1] ?? ''; i++; continue; }
      if (val === 'ENDSEC') { section = ''; continue; }
      if (val === 'EOF') break;
      if (val === 'BLOCK') curBlock = { name: '', blk: { base: { x: 0, y: 0 }, ents: [] } };
      if (val === 'ENDBLK') {
        if (curBlock) blocks.set(curBlock.name, curBlock.blk);
        curBlock = null;
        continue;
      }
      cur = { type: val, g: [] };
    } else cur?.g.push([code, val]);
  }
  flush();

  const lines2: Stroke[] = [];
  const labels: Label[] = [];

  const colorOf = (g: Ent['g'], inherited: number): number => {
    const c = g.find((p) => p[0] === 62);
    let aci = c ? parseInt(c[1], 10) : 256;
    if (aci === 256 || Number.isNaN(aci)) {
      const lc = layers.get(str(g, 8));
      aci = lc === undefined ? inherited : lc;
    } else if (aci === 0) aci = inherited;
    return aci;
  };
  const styleOf = (aci: number) => (ACI[Math.abs(aci)] ?? 0) << 2;

  const walk = (ents: Ent[], m: Mat, inh: number, depth: number) => {
    for (let k = 0; k < ents.length; k++) {
      const e = ents[k];
      const g = e.g;
      const lc = layers.get(str(g, 8));
      if (lc === -1) continue;
      const aci = colorOf(g, inh);
      const style = styleOf(aci);
      const push = (pts: Pt[], closed = false) => {
        if (pts.length < 2) return;
        const out = pts.map((p) => apply(m, p));
        if (closed) out.push(out[0]);
        lines2.push({ pts: out, style });
      };
      switch (e.type) {
        case 'LINE':
          push([{ x: num(g, 10), y: num(g, 20) }, { x: num(g, 11), y: num(g, 21) }]);
          break;
        case 'CIRCLE':
          push(arcPts({ x: num(g, 10), y: num(g, 20) }, num(g, 40), 0, 2 * Math.PI));
          break;
        case 'ARC': {
          const a0 = rad(num(g, 50)); let a1 = rad(num(g, 51));
          if (a1 <= a0) a1 += 2 * Math.PI;
          push(arcPts({ x: num(g, 10), y: num(g, 20) }, num(g, 40), a0, a1));
          break;
        }
        case 'ELLIPSE': {
          const c = { x: num(g, 10), y: num(g, 20) };
          const mx = num(g, 11), my = num(g, 21), ratio = num(g, 40, 1);
          const t0 = num(g, 41, 0); let t1 = num(g, 42, 2 * Math.PI);
          if (t1 <= t0) t1 += 2 * Math.PI;
          const n = Math.max(8, Math.ceil(((t1 - t0) / (2 * Math.PI)) * 72));
          push(Array.from({ length: n + 1 }, (_, i) => {
            const t = t0 + ((t1 - t0) * i) / n;
            return { x: c.x + Math.cos(t) * mx - Math.sin(t) * ratio * my, y: c.y + Math.cos(t) * my + Math.sin(t) * ratio * mx };
          }));
          break;
        }
        case 'LWPOLYLINE': {
          const vs: { p: Pt; b: number }[] = [];
          for (const [c, v] of g) {
            if (c === 10) vs.push({ p: { x: parseFloat(v), y: 0 }, b: 0 });
            else if (c === 20 && vs.length) vs[vs.length - 1].p.y = parseFloat(v);
            else if (c === 42 && vs.length) vs[vs.length - 1].b = parseFloat(v);
          }
          const closed = (num(g, 70) & 1) === 1;
          const pts: Pt[] = vs.length ? [vs[0].p] : [];
          for (let i = 0; i < vs.length - (closed ? 0 : 1); i++) pts.push(...bulgePts(vs[i].p, vs[(i + 1) % vs.length].p, vs[i].b));
          push(pts);
          break;
        }
        case 'POLYLINE': {
          const vs: { p: Pt; b: number }[] = [];
          let j = k + 1;
          for (; j < ents.length && ents[j].type !== 'SEQEND'; j++) {
            if (ents[j].type === 'VERTEX') vs.push({ p: { x: num(ents[j].g, 10), y: num(ents[j].g, 20) }, b: num(ents[j].g, 42) });
          }
          k = j;
          const closed = (num(g, 70) & 1) === 1;
          const pts: Pt[] = vs.length ? [vs[0].p] : [];
          for (let i = 0; i < vs.length - (closed ? 0 : 1); i++) pts.push(...bulgePts(vs[i].p, vs[(i + 1) % vs.length].p, vs[i].b));
          push(pts);
          break;
        }
        case 'SPLINE': {
          const fit: Pt[] = [], ctl: Pt[] = [];
          const collect = (cx: number, cy: number, out: Pt[]) => {
            let last: Pt | null = null;
            for (const [c, v] of g) {
              if (c === cx) { last = { x: parseFloat(v), y: 0 }; out.push(last); }
              else if (c === cy && last) last.y = parseFloat(v);
            }
          };
          collect(11, 21, fit);
          collect(10, 20, ctl);
          push(fit.length >= 2 ? fit : ctl, (num(g, 70) & 1) === 1);
          break;
        }
        case 'TEXT':
        case 'MTEXT': {
          const height = num(g, 40, 1);
          const raw = e.type === 'MTEXT' ? g.filter((p) => p[0] === 3).map((p) => p[1]).join('') + str(g, 1) : plain(str(g, 1));
          const ang = rad(num(g, 50)) + Math.atan2(m.b, m.a);
          const p0 = apply(m, { x: num(g, 10), y: num(g, 20) });
          const sc = Math.hypot(m.a, m.b) || 1;
          (e.type === 'MTEXT' ? mtext(raw) : [raw]).forEach((t, i) => {
            if (!t) return;
            const dy = -i * height * 1.4 * sc;
            labels.push({
              x: p0.x - Math.sin(ang) * dy, y: p0.y + Math.cos(ang) * dy,
              height: height * sc, angle: ang, width: t.length * height * sc * 0.6, text: t, style,
            });
          });
          break;
        }
        case 'INSERT':
        case 'DIMENSION': {
          const blk = blocks.get(str(g, 2));
          if (!blk || depth > 8) break;
          let nm = m;
          if (e.type === 'INSERT') {
            const sx = num(g, 41, 1), sy = num(g, 42, 1), r = rad(num(g, 50));
            const ins: Mat = { a: Math.cos(r) * sx, b: Math.sin(r) * sx, c: -Math.sin(r) * sy, d: Math.cos(r) * sy, e: num(g, 10), f: num(g, 20) };
            nm = mul(m, mul(ins, { ...ID, e: -blk.base.x, f: -blk.base.y }));
          }
          walk(blk.ents, nm, aci === 256 ? inh : aci, depth + 1);
          break;
        }
      }
    }
  };
  walk(entities, ID, 7, 0);
  return lines2.length || labels.length ? { lines: lines2, labels, partial: false, hasBridges: false } : null;
}
