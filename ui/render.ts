import type { Scene } from './mk5.ts';

// Color index = style bits 2-4 (from 線種一覧表.mk5).
const COLORS = ['#c8c8c8', '#466eff', '#ff3c3c', '#ff82dc', '#3cdc3c', '#00e6ff', '#fff000', '#ffffff'];

// Dash index = style bits 5-7: 実線, 破線, 長破線 x2, 一点鎖線, 二点鎖線, 一点鎖線 x2.
const CHAIN = [12, 3, 2, 3];
const DASHES = [[], [2, 2], [12, 4], [12, 4], CHAIN, [12, 3, 2, 3, 2, 3], CHAIN, CHAIN];

const FONT = '"MS Gothic", "Osaka-Mono", "Noto Sans Mono CJK JP", monospace';

type Bounds = { minX: number; minY: number; maxX: number; maxY: number };

function bounds(s: Scene): Bounds | null {
  const b = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  const grow = (x: number, y: number) => {
    b.minX = Math.min(b.minX, x); b.maxX = Math.max(b.maxX, x);
    b.minY = Math.min(b.minY, y); b.maxY = Math.max(b.maxY, y);
  };
  for (const l of s.lines) for (const p of l.pts) grow(p.x, p.y);
  for (const t of s.labels) {
    const c = Math.cos(t.angle), n = Math.sin(t.angle);
    grow(t.x, t.y);
    grow(t.x + t.width * c - t.height * n, t.y + t.width * n + t.height * c);
  }
  return b.minX <= b.maxX ? b : null;
}

// Canvas viewer: fits the drawing, wheel zooms around the cursor, drag pans, double-click refits.
export class Viewer {
  private scene: Scene | null = null;
  private scale = 1;
  private ox = 0;
  private oy = 0;
  private ctx: CanvasRenderingContext2D;

  constructor(private canvas: HTMLCanvasElement) {
    this.ctx = canvas.getContext('2d')!;
    new ResizeObserver(() => this.resize()).observe(canvas);
    canvas.addEventListener('wheel', (e) => {
      e.preventDefault();
      this.zoomAt(e.offsetX, e.offsetY, Math.exp(-e.deltaY * 0.0015));
    }, { passive: false });
    canvas.addEventListener('pointerdown', (e) => {
      canvas.setPointerCapture(e.pointerId);
      let lx = e.clientX, ly = e.clientY;
      const move = (m: PointerEvent) => {
        this.ox += m.clientX - lx;
        this.oy += m.clientY - ly;
        lx = m.clientX;
        ly = m.clientY;
        this.draw();
      };
      const up = () => {
        canvas.removeEventListener('pointermove', move);
        canvas.removeEventListener('pointerup', up);
      };
      canvas.addEventListener('pointermove', move);
      canvas.addEventListener('pointerup', up);
    });
    canvas.addEventListener('dblclick', () => this.fit());
  }

  show(scene: Scene, refit = true) {
    this.scene = scene;
    if (refit) this.fit();
    else this.draw();
  }

  fit() {
    const b = this.scene && bounds(this.scene);
    if (!b) return this.draw();
    const margin = 16, w = Math.max(b.maxX - b.minX, 1e-6), h = Math.max(b.maxY - b.minY, 1e-6);
    const cw = this.canvas.clientWidth, ch = this.canvas.clientHeight;
    this.scale = Math.min((cw - 2 * margin) / w, (ch - 2 * margin) / h);
    this.ox = (cw - w * this.scale) / 2 - b.minX * this.scale;
    this.oy = (ch + h * this.scale) / 2 + b.minY * this.scale;
    this.draw();
  }

  private zoomAt(sx: number, sy: number, k: number) {
    this.ox = sx - (sx - this.ox) * k;
    this.oy = sy - (sy - this.oy) * k;
    this.scale *= k;
    this.draw();
  }

  private resize() {
    const dpr = window.devicePixelRatio || 1;
    this.canvas.width = Math.round(this.canvas.clientWidth * dpr);
    this.canvas.height = Math.round(this.canvas.clientHeight * dpr);
    this.fit();
  }

  private draw() {
    const { ctx, canvas, scale, ox, oy } = this;
    const dpr = canvas.width / Math.max(canvas.clientWidth, 1);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, canvas.clientWidth, canvas.clientHeight);
    if (!this.scene) return;

    ctx.lineWidth = 1;
    for (const l of this.scene.lines) {
      if (l.pts.length < 2) continue;
      ctx.strokeStyle = COLORS[(l.style >> 2) & 7];
      ctx.setLineDash(DASHES[l.style >> 5]);
      ctx.beginPath();
      l.pts.forEach((p, i) => (i ? ctx.lineTo : ctx.moveTo).call(ctx, ox + p.x * scale, oy - p.y * scale));
      ctx.stroke();
    }

    ctx.textBaseline = 'alphabetic';
    for (const t of this.scene.labels) {
      const px = t.height * scale;
      if (px < 3) continue;
      ctx.save();
      ctx.translate(ox + t.x * scale, oy - t.y * scale);
      ctx.rotate(-t.angle);
      ctx.font = `${px}px ${FONT}`;
      ctx.fillStyle = COLORS[(t.style >> 2) & 7];
      ctx.fillText(t.text, 0, 0);
      ctx.restore();
    }
  }
}
