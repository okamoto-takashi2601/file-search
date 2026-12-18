import type { Pt, Scene, Stroke } from './mk5.ts';

const STYLE = 7 << 2;

function arc(c: Pt, r: number, a0: number, a1: number): Pt[] {
  while (a1 <= a0) a1 += 2 * Math.PI;
  const n = Math.max(6, Math.ceil(((a1 - a0) / (2 * Math.PI)) * 96));
  return Array.from({ length: n + 1 }, (_, i) => {
    const a = a0 + ((a1 - a0) * i) / n;
    return { x: c.x + r * Math.cos(a), y: c.y + r * Math.sin(a) };
  });
}

export function parseSmo(text: string): Scene | null {
  const rows = text.split(/\r?\n/).map((l) => l.trim().split(/\s+/).map(Number));
  const n = rows[0]?.[0];
  if (!Number.isInteger(n) || n <= 0) return null;
  const lines: Stroke[] = [];
  for (const v of rows.slice(1, n + 1)) {
    if (v.length < 5 || v.some((x) => Number.isNaN(x))) continue;
    const type = Math.abs(v[0]);
    const p: Pt = { x: v[1], y: v[2] };
    const q: Pt = { x: v[3], y: v[4] };
    if (type === 1) lines.push({ pts: [p, q], style: STYLE });
    else if ((type === 2 || type === 3) && v.length >= 8 && v[7] > 0) {
      const c: Pt = { x: v[5], y: v[6] };
      const a0 = Math.atan2(p.y - c.y, p.x - c.x);
      const same = Math.hypot(p.x - q.x, p.y - q.y) < 1e-6;
      lines.push({ pts: arc(c, v[7], a0, same ? a0 + 2 * Math.PI : Math.atan2(q.y - c.y, q.x - c.x)), style: STYLE });
    }
  }
  return lines.length ? { lines, labels: [], partial: false, hasBridges: false } : null;
}
