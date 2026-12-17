// CAD-MARK V drawing format (reverse-engineered; .d and .mk5 share it). Port of windows/src/Mk5.cpp:
//   "Data base for Mk.5" (older: "Data base for NEXT"), then groups [00][flag][bbox 4 doubles][records...],
//   terminated by 0xFF and the writer's name (Pcad/Dcad/Plot).
//   Record: [type][attr][type][style][6 bridge bytes][data]. Style bits 2-4 = color, bits 5-7 = dash.
//   Bridge bytes (line/circle/arc/ellipse; decoding from seizo-app lib/parseMk5.ts): count*4, mask u16
//   (bit k = k-th bridge cut), end length u16 in 0.1mm (top bit = evenly spaced), width in 0.1mm.

export type Pt = { x: number; y: number };
export type Stroke = { pts: Pt[]; style: number };
export type Label = { x: number; y: number; height: number; angle: number; width: number; text: string; style: number };
export type Scene = { lines: Stroke[]; labels: Label[]; partial: boolean; hasBridges: boolean };

const DATA_SIZE: Record<number, number> = {
  3: 52, // group instance: int32 group index + affine matrix (6 doubles)
  4: 32, // line: x1 y1 x2 y2
  5: 24, // circle: cx cy r
  6: 41, // arc: cx cy r start end (rad) + direction byte (1 = CCW)
  7: 40, // ellipse: cx cy rx ry rotation
  8: 57, // corner fillet: near-center hint x y, radius, 4 unused doubles, direction byte (arc is re-derived from its neighbours)
  9: 75, // text: x y flags(u16) height(f32) angle(f32) Shift_JIS[49]
  10: 26, // arrow head: x y style(u16) size(f32) angle(f32)
  11: 8, // unknown, ignored
};

type Bridge = { count: number; mask: number; endLen: number; width: number; centered: boolean };
type Rec = { type: number; style: number; off: number; bridge?: Bridge };
// x' = a x + b y + c, y' = d x + e y + f
type Mat = { a: number; b: number; c: number; d: number; e: number; f: number };

const IDENTITY: Mat = { a: 1, b: 0, c: 0, d: 0, e: 1, f: 0 };
const sjis = new TextDecoder('shift_jis');

const apply = (m: Mat, x: number, y: number): Pt => ({ x: m.a * x + m.b * y + m.c, y: m.d * x + m.e * y + m.f });

const then = (m: Mat, o: Mat): Mat => ({
  a: o.a * m.a + o.b * m.d, b: o.a * m.b + o.b * m.e, c: o.a * m.c + o.b * m.f + o.c,
  d: o.d * m.a + o.e * m.d, e: o.d * m.b + o.e * m.e, f: o.d * m.c + o.e * m.f + o.f,
});

// Width in half-width cells, matching CAD-MARK's monospaced layout.
const cells = (s: string) => [...s].reduce((n, c) => {
  const u = c.codePointAt(0)!;
  return n + (u < 0x80 || (u >= 0xff61 && u <= 0xff9f) ? 1 : 2);
}, 0);

function decodeBridge(b: Uint8Array, o: number): Bridge | undefined {
  if (!b[o + 4]) return undefined;
  const raw = b[o + 7] | (b[o + 8] << 8);
  return {
    count: b[o + 4] / 4, mask: b[o + 5] | (b[o + 6] << 8),
    endLen: (raw & 0x7fff) / 10, width: b[o + 9] / 10, centered: (raw & 0x8000) !== 0,
  };
}

// Gap centers along a path of length len. Evenly spaced bridges split an open path into count+1
// parts; on a closed loop (circle/ellipse) they sit at (k+0.5)*pitch. Anchored ones sit endLen
// in from each end with the rest interpolated between.
function bridgeCenters(br: Bridge, len: number, closed: boolean): number[] {
  const n = Math.max(1, Math.round(br.count));
  const at = (f: (k: number) => number) => Array.from({ length: n }, (_, k) => f(k));
  if (closed && br.centered) return at((k) => ((k + 0.5) * len) / n);
  if (br.centered || br.endLen + br.width >= len) return at((k) => ((k + 1) * len) / (n + 1));
  const lo = br.endLen + br.width / 2, hi = len - lo;
  return n === 1 ? [lo] : at((k) => lo + ((hi - lo) * k) / (n - 1));
}

// The [start, end] arc-length spans left drawn once the bridge gaps are cut out.
function keepSpans(br: Bridge | undefined, len: number, closed: boolean): [number, number][] {
  if (!br || len <= 0) return [[0, len]];
  const gaps = bridgeCenters(br, len, closed)
    .filter((_, k) => (br.mask >> k) & 1)
    .map((c) => [Math.max(0, c - br.width / 2), Math.min(len, c + br.width / 2)])
    .sort((p, q) => p[0] - q[0]);
  const spans: [number, number][] = [];
  let cur = 0;
  for (const [s, e] of gaps) {
    if (s > cur) spans.push([cur, s]);
    cur = Math.max(cur, e);
  }
  if (cur < len) spans.push([cur, len]);
  return spans;
}

// Parametric angle at arc length s along an ellipse, from a cumulative length table.
function ellipseAngleAt(rx: number, ry: number, steps = 720) {
  const dt = (2 * Math.PI) / steps, lens = [0];
  const speed = (t: number) => Math.hypot(rx * Math.sin(t), ry * Math.cos(t));
  for (let i = 1; i <= steps; i++) lens.push(lens[i - 1] + ((speed((i - 1) * dt) + speed(i * dt)) / 2) * dt);
  const at = (s: number) => {
    let lo = 0, hi = steps;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (lens[mid] <= s) lo = mid; else hi = mid;
    }
    const span = lens[hi] - lens[lo];
    return (lo + (span > 0 ? (s - lens[lo]) / span : 0)) * dt;
  };
  return { total: lens[steps], at };
}

export function isMk5(buf: ArrayBuffer): boolean {
  const b = new Uint8Array(buf);
  return b.length > 0x16 && String.fromCharCode(...b.subarray(0, 14)) === 'Data base for ';
}

// Returns null when the data is not a CAD-MARK drawing.
// showBridges = false draws bridged entities as uncut.
export function loadScene(buf: ArrayBuffer, showBridges = true): Scene | null {
  if (!isMk5(buf)) return null;
  const b = new Uint8Array(buf);
  const v = new DataView(buf);
  const scene: Scene = { lines: [], labels: [], partial: false, hasBridges: false };
  const groups: Rec[][] = [];
  let o = 0x15;
  while (o < b.length && b[o] !== 0xff) {
    const t = b[o];
    if (t === 0) {
      groups.push([]);
      o += 34;
      continue;
    }
    const size = DATA_SIZE[t];
    if (!groups.length || size === undefined || o + 10 + size > b.length) {
      scene.partial = true;
      break;
    }
    const bridge = t >= 4 && t <= 7 ? decodeBridge(b, o) : undefined;
    if (bridge) scene.hasBridges = true;
    groups[groups.length - 1].push({ type: t, style: b[o + 3], off: o + 10, bridge: showBridges ? bridge : undefined });
    o += 10 + size;
  }

  const dbl = (off: number) => v.getFloat64(off, true);
  const flt = (off: number) => v.getFloat32(off, true);
  const D = (r: Rec, i: number) => dbl(r.off + 8 * i);
  const stroke = (r: Rec): Stroke => {
    const s = { pts: [] as Pt[], style: r.style };
    scene.lines.push(s);
    return s;
  };

  const ellipse = (s: Stroke, m: Mat, cx: number, cy: number, rx: number, ry: number, rot: number, a0: number, sweep: number) => {
    const n = Math.max(8, Math.trunc((Math.abs(sweep) / (2 * Math.PI)) * 96));
    const cr = Math.cos(rot), sr = Math.sin(rot);
    for (let i = 0; i <= n; i++) {
      const a = a0 + (sweep * i) / n, ex = rx * Math.cos(a), ey = ry * Math.sin(a);
      s.pts.push(apply(m, cx + ex * cr - ey * sr, cy + ex * sr + ey * cr));
    }
  };

  const addLabel = (r: Rec, m: Mat) => {
    const start = r.off + 26;
    let len = 0;
    while (len < 49 && b[start + len]) len++;
    if (!len) return;
    const flags = v.getUint16(r.off + 16, true);
    let text: string;
    switch (r.style & 3) {
      case 2: {
        // Template field "label :=key(n)": only the label is printed; bare "key(n)" prints nothing.
        const raw = sjis.decode(b.subarray(start, start + len));
        const cut = raw.indexOf(':=');
        if (cut <= 0) return;
        text = raw.slice(0, cut).replace(/[ 　]+$/, '');
        break;
      }
      case 1: {
        // Filled-in value: the first (flags & 0x7F) bytes repeat the label, so they print as blanks.
        const skip = Math.min(flags & 0x7f, len);
        text = ' '.repeat(skip) + sjis.decode(b.subarray(start + skip, start + len));
        break;
      }
      default:
        text = sjis.decode(b.subarray(start, start + len));
    }
    if (!/[^ 　]/.test(text)) return;
    const ang = flt(r.off + 22);
    const p = apply(m, D(r, 0), D(r, 1));
    const q = apply(m, D(r, 0) + Math.cos(ang), D(r, 1) + Math.sin(ang));
    const height = flt(r.off + 18) * Math.sqrt(Math.abs(m.a * m.e - m.b * m.d));
    scene.labels.push({
      x: p.x, y: p.y, height, text, style: r.style,
      angle: Math.atan2(q.y - p.y, q.x - p.x),
      width: (cells(text) * height) / 2,
    });
  };

  const addArrow = (r: Rec, m: Mat) => {
    const SCALE = 0.6, SPREAD = 0.26;
    const x = D(r, 0), y = D(r, 1), len = flt(r.off + 18) * SCALE, ang = flt(r.off + 22);
    // The angle is the direction the tip points, so the barbs trail behind it. Barbs are always solid.
    const s = stroke(r);
    s.style &= 0x1f;
    s.pts.push(apply(m, x - len * Math.cos(ang + SPREAD), y - len * Math.sin(ang + SPREAD)));
    s.pts.push(apply(m, x, y));
    s.pts.push(apply(m, x - len * Math.cos(ang - SPREAD), y - len * Math.sin(ang - SPREAD)));
  };

  const emit = (gi: number, m: Mat, depth: number) => {
    const recs = groups[gi];
    for (let ri = 0; ri < recs.length; ri++) {
      const r = recs[ri];
      switch (r.type) {
        case 3: {
          const idx = v.getInt32(r.off, true);
          if (depth > 8 || idx < 0 || idx >= groups.length || idx === gi) break;
          const inner: Mat = {
            a: dbl(r.off + 4), b: dbl(r.off + 12), c: dbl(r.off + 20),
            d: dbl(r.off + 28), e: dbl(r.off + 36), f: dbl(r.off + 44),
          };
          emit(idx, then(inner, m), depth + 1);
          break;
        }
        case 4: {
          const x1 = D(r, 0), y1 = D(r, 1), dx = D(r, 2) - x1, dy = D(r, 3) - y1, len = Math.hypot(dx, dy);
          for (const [s, e] of keepSpans(r.bridge, len, false)) {
            const k0 = len ? s / len : 0, k1 = len ? e / len : 1;
            stroke(r).pts.push(apply(m, x1 + dx * k0, y1 + dy * k0), apply(m, x1 + dx * k1, y1 + dy * k1));
          }
          break;
        }
        case 5: {
          const rad = D(r, 2);
          for (const [s, e] of keepSpans(r.bridge, 2 * Math.PI * rad, true)) {
            ellipse(stroke(r), m, D(r, 0), D(r, 1), rad, rad, 0, s / rad, (e - s) / rad);
          }
          break;
        }
        case 6: {
          const a0 = D(r, 3), rad = D(r, 2);
          let sweep = D(r, 4) - a0;
          if (!Number.isFinite(sweep)) break;
          if (b[r.off + 40]) while (sweep <= 0) sweep += 2 * Math.PI;
          else while (sweep >= 0) sweep -= 2 * Math.PI;
          const sign = Math.sign(sweep);
          for (const [s, e] of keepSpans(r.bridge, rad * Math.abs(sweep), false)) {
            ellipse(stroke(r), m, D(r, 0), D(r, 1), rad, rad, 0, a0 + (sign * s) / rad, (sign * (e - s)) / rad);
          }
          break;
        }
        case 7: {
          if (!r.bridge) {
            ellipse(stroke(r), m, D(r, 0), D(r, 1), D(r, 2), D(r, 3), D(r, 4), 0, 2 * Math.PI);
            break;
          }
          const arc = ellipseAngleAt(D(r, 2), D(r, 3));
          for (const [s, e] of keepSpans(r.bridge, arc.total, true)) {
            const t0 = arc.at(s);
            ellipse(stroke(r), m, D(r, 0), D(r, 1), D(r, 2), D(r, 3), D(r, 4), t0, arc.at(e) - t0);
          }
          break;
        }
        case 8: {
          const hx = D(r, 0), hy = D(r, 1), rad = D(r, 2);
          const ends = (q?: Rec): Pt[] | null => {
            if (!q) return null;
            if (q.type === 4) return [{ x: D(q, 0), y: D(q, 1) }, { x: D(q, 2), y: D(q, 3) }];
            if (q.type === 6) {
              const qr = D(q, 2);
              return [3, 4].map((i) => ({ x: D(q, 0) + qr * Math.cos(D(q, i)), y: D(q, 1) + qr * Math.sin(D(q, i)) }));
            }
            return null;
          };
          const pe = ends(recs[ri - 1]), ne = ends(recs[ri + 1]);
          if (!pe || !ne || !(rad > 0)) break;
          const near = (e: Pt[]) => (Math.hypot(e[0].x - hx, e[0].y - hy) <= Math.hypot(e[1].x - hx, e[1].y - hy) ? e[0] : e[1]);
          const p1 = near(pe), p2 = near(ne);
          const dx = p2.x - p1.x, dy = p2.y - p1.y, dd = Math.hypot(dx, dy), h2 = rad * rad - (dd / 2) ** 2;
          if (dd < 1e-9 || h2 < 0) break;
          const h = Math.sqrt(h2), mx = (p1.x + p2.x) / 2, my = (p1.y + p2.y) / 2, ux = -dy / dd, uy = dx / dd;
          const ca = { x: mx + ux * h, y: my + uy * h }, cb = { x: mx - ux * h, y: my - uy * h };
          const c = Math.hypot(ca.x - hx, ca.y - hy) <= Math.hypot(cb.x - hx, cb.y - hy) ? ca : cb;
          const sa = Math.atan2(p1.y - c.y, p1.x - c.x);
          let span = Math.atan2(p2.y - c.y, p2.x - c.x) - sa;
          while (span <= 0) span += 2 * Math.PI;
          ellipse(stroke(r), m, c.x, c.y, rad, rad, 0, sa, span <= Math.PI ? span : span - 2 * Math.PI);
          break;
        }
        case 9:
          addLabel(r, m);
          break;
        case 10:
          addArrow(r, m);
          break;
      }
    }
  };

  groups.forEach((_, i) => emit(i, IDENTITY, 0));
  return scene;
}
