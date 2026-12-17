import type { Scene, Stroke, Label } from './mk5.ts';

type Style = { pen: number; layer: number };
type WriteEntity =
    | ({ type: "line"; x1: number; y1: number; x2: number; y2: number } & Style)
    | ({ type: "arc"; cx: number; cy: number; r: number; startDeg: number; endDeg: number } & Style)
    | ({ type: "text"; text: string; x: number; y: number; height: number } & Style);
type WriteText = Extract<WriteEntity, { type: "text" }>;

const OPERAND_LEN: Record<number, number> = {
    0x00: 0, 0xd9: 2, 0xe7: 1, 0xe8: 1, 0xe9: 1, 0xea: 1, 0xeb: 2, 0xec: 2, 0xee: 4, 0xef: 4, 0xf3: 8, 0xf4: 8, 0xf6: 12, 0xf9: 16,
};
const DIM_DATA_LEN = 57;
const NL = "{nl}";
const LINE_SPACING = 1.5;
const WITNESS_OVERSHOOT = 0.25;
const ARROW_ALONG = 1.1;
const ARROW_LATERAL = 0.24;

export function looksLikeArd(bytes: Uint8Array): boolean {
    return String.fromCharCode(...bytes.subarray(0, 9)) === "I-code MS";
}

function formatDimValue(v: number, decimals: number): string {
    return v.toFixed(Math.min(decimals, 6)).replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "");
}

function parseArd(bytes: Uint8Array): { entities: WriteEntity[]; warnings: string[] } {
    if (!looksLikeArd(bytes)) throw new Error("not an I-code ARD file");
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
    const warnings: string[] = [];

    let p = 0x26;
    const dictLen = new Map<number, number>();
    while (p < bytes.length && bytes[p] !== 0x00) {
        dictLen.set(bytes[p], bytes[p + 1]);
        p += 2;
        while (p < bytes.length && bytes[p] !== 0x00) p++;
        p++;
    }
    p++;
    while (p < bytes.length && bytes[p] !== 0x00) p++;
    p += 1 + 4;

    let lastId = -1;
    while (p + 10 <= bytes.length) {
        const id = dv.getUint16(p, false);
        const start = dv.getUint32(p + 2, false);
        if (id <= lastId || id > 0xff || start > bytes.length + 0x4000) break;
        lastId = id;
        p += 10;
    }

    const entities: WriteEntity[] = [];
    const oddTypes = new Map<number, number>();
    let cls = 0;
    let seenDims = false;
    let lineType = 1;
    let pen = 2;
    let size = 12.7;
    let cur: { x: number; y: number } | null = null;
    const hidden = () => seenDims && cls === 0x63;
    const linePen = () =>
        lineType === 2 ? 6 :
        lineType === 4 ? 5 :
        lineType === 8 ? 0 :
        lineType === 14 || lineType === 20 ? 7 : pen;
    const knownType = (t: number) => t === 1 || t === 2 || t === 4 || t === 8 || t === 14 || t === 20;

    const pushText = (x: number, y: number, sjis: Uint8Array, style: Pick<WriteText, "pen" | "layer">) => {
        const lines = new TextDecoder("shift-jis", { fatal: false }).decode(sjis).split(NL);
        const height = size * (lines.length > 1 ? 0.908 : 1.3);
        for (let li = 0; li < lines.length; li++) {
            if (lines[li].trim() === "") continue;
            entities.push({
                type: "text", text: lines[li],
                x: x + 0.5 * size,
                y: y + 0.45 * size + (lines.length - 1 - li) * LINE_SPACING * size,
                height, ...style,
            });
        }
    };

    const dims: { v: number[]; decimals: number; flag: number; size: number }[] = [];
    const queueDim = (base: number) => {
        const f = (k: number) => dv.getFloat32(base + k * 4 + (k >= 2 ? 1 : 0), false);
        dims.push({
            v: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map(f),
            decimals: bytes[base + 54],
            flag: bytes[base + 8],
            size,
        });
    };

    const anchorKey = (x: number, y: number) => `${x.toFixed(1)},${y.toFixed(1)}`;
    const renderDims = () => {
        const negCount = new Map<string, number>();
        for (const d of dims) {
            if (d.flag === 2) continue;
            if (d.v[10] < 0) negCount.set(anchorKey(d.v[2], d.v[3]), (negCount.get(anchorKey(d.v[2], d.v[3])) ?? 0) + 1);
            if (d.v[11] < 0) negCount.set(anchorKey(d.v[4], d.v[5]), (negCount.get(anchorKey(d.v[4], d.v[5])) ?? 0) + 1);
        }
        const diamondsDone = new Set<string>();
        const dim = { pen: 7, layer: 2 } as const;
        for (const d of dims) {
            const { decimals, flag, size } = d;
            const [tcx, tcy, ax, ay, bx, by, m1x, m1y, m2x, m2y, gapA, gapB, value] = d.v;
            const dLen = Math.hypot(bx - ax, by - ay);
            if (!(dLen > 1e-6)) continue;
            const along = ARROW_ALONG * size, lateral = ARROW_LATERAL * size;
            const arrow = (x: number, y: number, dx: number, dy: number) => {
                for (const s of [1, -1]) {
                    entities.push({ type: "line", x1: x, y1: y, x2: x + dx * along + s * -dy * lateral, y2: y + dy * along + s * dx * lateral, ...dim });
                }
            };
            const pushLabel = (label: string) => entities.push({
                type: "text", text: label,
                x: tcx - label.length * 0.35 * size,
                y: tcy - 0.4 * size,
                height: size * 1.3, ...dim,
            });
            if (flag === 2) {
                entities.push({ type: "line", x1: ax, y1: ay, x2: bx, y2: ay, ...dim });
                entities.push({ type: "line", x1: bx, y1: ay, x2: bx, y2: by, ...dim });
                const eLen = Math.hypot(0, by - ay) || 1;
                arrow(bx, by, 0, -(by - ay) / eLen);
                pushLabel("R" + formatDimValue(value, decimals));
                continue;
            }
            const dirX = (bx - ax) / dLen, dirY = (by - ay) / dLen;
            const witness = (mx: number, my: number, ex: number, ey: number) => {
                const wLen = Math.hypot(ex - mx, ey - my);
                if (!(wLen > 1e-6) || wLen < size * 0.5 + 0.01) return;
                const k = (wLen + WITNESS_OVERSHOOT * size) / wLen;
                entities.push({ type: "line", x1: mx, y1: my, x2: mx + (ex - mx) * k, y2: my + (ey - my) * k, ...dim });
            };
            witness(m1x, m1y, ax, ay);
            witness(m2x, m2y, bx, by);
            const diamond = (x: number, y: number) => {
                if (diamondsDone.has(anchorKey(x, y))) return;
                diamondsDone.add(anchorKey(x, y));
                const h = lateral / Math.SQRT2;
                const pts = [[x - h, y], [x, y - h], [x + h, y], [x, y + h]];
                for (let i = 0; i < 4; i++) {
                    entities.push({ type: "line", x1: pts[i][0], y1: pts[i][1], x2: pts[(i + 1) % 4][0], y2: pts[(i + 1) % 4][1], ...dim });
                }
            };
            const sharedA = gapA < 0 && (negCount.get(anchorKey(ax, ay)) ?? 0) >= 2;
            const sharedB = gapB < 0 && (negCount.get(anchorKey(bx, by)) ?? 0) >= 2;
            if (sharedA) diamond(ax, ay);
            else {
                entities.push({ type: "line", x1: ax, y1: ay, x2: ax + dirX * gapA, y2: ay + dirY * gapA, ...dim });
                arrow(ax, ay, (gapA < 0 ? -1 : 1) * dirX, (gapA < 0 ? -1 : 1) * dirY);
            }
            if (sharedB) diamond(bx, by);
            else {
                entities.push({ type: "line", x1: bx, y1: by, x2: bx - dirX * gapB, y2: by - dirY * gapB, ...dim });
                arrow(bx, by, (gapB < 0 ? 1 : -1) * dirX, (gapB < 0 ? 1 : -1) * dirY);
            }
            pushLabel(formatDimValue(value, decimals));
        }
    };

    const emitLeader = (x1: number, y1: number, x2: number, y2: number) => {
        const len = Math.hypot(x2 - x1, y2 - y1);
        if (!(len > 1e-6)) return;
        const dx = (x1 - x2) / len, dy = (y1 - y2) / len;
        const dim = { pen: 7, layer: 2 } as const;
        const along = ARROW_ALONG * size, lateral = ARROW_LATERAL * size;
        entities.push({ type: "line", x1, y1, x2, y2, ...dim });
        const legs = [1, -1].map((s) => [x2 + dx * along + s * -dy * lateral, y2 + dy * along + s * dx * lateral]);
        for (const [lx, ly] of legs) entities.push({ type: "line", x1: x2, y1: y2, x2: lx, y2: ly, ...dim });
        entities.push({ type: "line", x1: legs[0][0], y1: legs[0][1], x2: legs[1][0], y2: legs[1][1], ...dim });
    };

    try {
    while (p < bytes.length) {
        const op = bytes[p];

        if (op === 0xe5) {
            cls = bytes[p + 1];
            if (cls === 3) seenDims = true;
            p += 2;
            continue;
        }

        if (op === 0xed) { size = dv.getFloat32(p + 1, false); p += 5; continue; }

        if (op === 0xfe || op === 0xe0) {
            const len = bytes[p + 1];
            if (len < 12) { warnings.push(`ARD text len ${len}`); break; }
            const x = dv.getFloat32(p + 2, false), y = dv.getFloat32(p + 6, false);
            let raw = [...bytes.subarray(p + 11, p + len)];
            p += len;
            if (op === 0xe0) {
                for (;;) {
                    let q = p;
                    while (q < bytes.length && bytes[q] === 0x00) q++;
                    if (bytes[q] !== 0xdf || bytes[q + 1] < 2) break;
                    raw = raw.concat([...bytes.subarray(q + 2, q + bytes[q + 1])]);
                    p = q + bytes[q + 1];
                }
            }
            if (!hidden()) pushText(x, y, new Uint8Array(raw), { pen: 7, layer: 0 });
            continue;
        }

        if (op === 0xf0) {
            p += 5;
            inner: for (;;) {
                switch (bytes[p]) {
                    case 0x00: p += 1; break;
                    case 0xe3: p += 2; break;
                    case 0xe1: p += 5; break;
                    case 0xf8:
                        if (cls === 5 && !hidden()) {
                            emitLeader(dv.getFloat32(p + 1, false), dv.getFloat32(p + 5, false), dv.getFloat32(p + 9, false), dv.getFloat32(p + 13, false));
                        }
                        p += 17;
                        break;
                    case 0xff:
                        if (bytes[p + 1] !== 0x39) break inner;
                        if (!hidden()) queueDim(p + 2);
                        p += DIM_DATA_LEN;
                        break;
                    default: break inner;
                }
            }
            continue;
        }

        if (op === 0xf8 && cls === 5) {
            if (!hidden()) emitLeader(dv.getFloat32(p + 1, false), dv.getFloat32(p + 5, false), dv.getFloat32(p + 9, false), dv.getFloat32(p + 13, false));
            p += 17;
            continue;
        }

        if (op === 0xff && bytes[p + 1] === 0x39) {
            if (!hidden()) queueDim(p + 2);
            p += DIM_DATA_LEN;
            continue;
        }

        const len = OPERAND_LEN[op];
        if (len === undefined) {
            const rec = dictLen.get(op);
            if (rec !== undefined && rec >= 1) { p += rec; continue; }
            if (op !== 0x01 && !seenDims) warnings.push(`ARD op 0x${op.toString(16)}`);
            break;
        }
        if (op === 0xf6 && !cur) {
            warnings.push(`ARD arc 0xf6 with no current point at 0x${p.toString(16)}`);
        }
        else if (op === 0xf6 && cur) {
            const cx = dv.getFloat32(p + 1, false), cy = dv.getFloat32(p + 5, false);
            const sweep = dv.getFloat32(p + 9, false);
            const r = Math.hypot(cur.x - cx, cur.y - cy);
            const a0 = Math.atan2(cur.y - cy, cur.x - cx);
            const a1 = a0 + sweep;
            if (!hidden() && r > 1e-6 && Math.abs(sweep) > 1e-6) {
                const deg = 180 / Math.PI;
                entities.push(sweep > 0
                    ? { type: "arc", cx, cy, r, startDeg: a0 * deg, endDeg: a1 * deg, pen: linePen(), layer: 0 }
                    : { type: "arc", cx, cy, r, startDeg: a1 * deg, endDeg: a0 * deg, pen: linePen(), layer: 0 });
                if (!knownType(lineType)) oddTypes.set(lineType, (oddTypes.get(lineType) ?? 0) + 1);
            }
            cur = { x: cx + r * Math.cos(a1), y: cy + r * Math.sin(a1) };
        }
        else if (op === 0xe8) lineType = bytes[p + 1];
        else if (op === 0xe9) pen = bytes[p + 1];
        else if (op === 0xf3) cur = { x: dv.getFloat32(p + 1, false), y: dv.getFloat32(p + 5, false) };
        else if (op === 0xf4) {
            const x = dv.getFloat32(p + 1, false), y = dv.getFloat32(p + 5, false);
            if (!hidden() && cur && Math.hypot(x - cur.x, y - cur.y) > 1e-6) {
                entities.push({ type: "line", x1: cur.x, y1: cur.y, x2: x, y2: y, pen: linePen(), layer: 0 });
                if (!knownType(lineType)) oddTypes.set(lineType, (oddTypes.get(lineType) ?? 0) + 1);
            }
            cur = { x, y };
        }
        p += 1 + len;
    }
    } catch (err) {
        warnings.push(`ARD truncated at 0x${p.toString(16)} (${err instanceof Error ? err.message : String(err)})`);
    }

    renderDims();
    for (const [type, count] of oddTypes) warnings.push(`ARD line type ${type} ×${count}`);
    if (entities.length === 0) throw new Error("no geometry found in ARD stream");
    return { entities, warnings };
}

export function parseArdScene(bytes: Uint8Array): Scene | null {
    if (!looksLikeArd(bytes)) return null;
    let res: { entities: WriteEntity[]; warnings: string[] };
    try { res = parseArd(bytes); } catch { return null; }
    const lines: Stroke[] = [];
    const labels: Label[] = [];
    for (const e of res.entities) {
        const style = (e.pen & 7) << 2;
        if (e.type === "line") lines.push({ pts: [{ x: e.x1, y: e.y1 }, { x: e.x2, y: e.y2 }], style });
        else if (e.type === "arc") {
            let a1 = (e.endDeg * Math.PI) / 180;
            const a0 = (e.startDeg * Math.PI) / 180;
            while (a1 < a0) a1 += 2 * Math.PI;
            const n = Math.max(4, Math.ceil(((a1 - a0) / (2 * Math.PI)) * 72));
            const pts = Array.from({ length: n + 1 }, (_, i) => {
                const a = a0 + ((a1 - a0) * i) / n;
                return { x: e.cx + e.r * Math.cos(a), y: e.cy + e.r * Math.sin(a) };
            });
            lines.push({ pts, style });
        } else labels.push({ x: e.x, y: e.y, height: e.height, angle: 0, width: e.text.length * e.height * 0.6, text: e.text, style });
    }
    return { lines, labels, partial: res.warnings.length > 0, hasBridges: false };
}
