import { createId } from '../types/studio';
import type { BezierNode, ShapeLayer } from '../types/studio';

export interface Bounds {
  x: number;
  y: number;
  w: number;
  h: number;
  cx: number;
  cy: number;
}

/** Evaluates a point along a cubic Bézier curve at parameter t in [0..1]. */
export function evalCubic(
  p0x: number, p0y: number,
  c1x: number, c1y: number,
  c2x: number, c2y: number,
  p1x: number, p1y: number,
  t: number
): { x: number; y: number } {
  const mt = 1 - t;
  const mt2 = mt * mt;
  const t2 = t * t;
  return {
    x: mt2 * mt * p0x + 3 * mt2 * t * c1x + 3 * mt * t2 * c2x + t2 * t * p1x,
    y: mt2 * mt * p0y + 3 * mt2 * t * c1y + 3 * mt * t2 * c2y + t2 * t * p1y,
  };
}

/** Computes a tight axis-aligned bounding box around a Bézier path layer. */
export function getPathBounds(nodes: BezierNode[], closed: boolean): Bounds {
  if (nodes.length === 0) {
    return { x: 0, y: 0, w: 0, h: 0, cx: 0, cy: 0 };
  }
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  const include = (x: number, y: number) => {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  };

  for (const n of nodes) include(n.x, n.y);
  const segCount = closed ? nodes.length : Math.max(0, nodes.length - 1);
  for (let i = 0; i < segCount; i++) {
    const a = nodes[i];
    const b = nodes[(i + 1) % nodes.length];
    for (let s = 1; s < 16; s++) {
      const p = evalCubic(a.x, a.y, a.outX, a.outY, b.inX, b.inY, b.x, b.y, s / 16);
      include(p.x, p.y);
    }
  }

  const w = Math.max(1, maxX - minX);
  const h = Math.max(1, maxY - minY);
  return { x: minX, y: minY, w, h, cx: minX + w / 2, cy: minY + h / 2 };
}

/** Draws a BezierNode[] path onto a Canvas2D context. */
export function traceBezierPath(
  ctx: CanvasRenderingContext2D,
  nodes: BezierNode[],
  closed: boolean
): void {
  if (nodes.length === 0) return;
  ctx.beginPath();
  ctx.moveTo(nodes[0].x, nodes[0].y);
  const segCount = closed ? nodes.length : nodes.length - 1;
  for (let i = 0; i < segCount; i++) {
    const a = nodes[i];
    const b = nodes[(i + 1) % nodes.length];
    ctx.bezierCurveTo(a.outX, a.outY, b.inX, b.inY, b.x, b.y);
  }
  if (closed && nodes.length > 1) ctx.closePath();
}

/** Finds closest point along a Bézier path segment (for inserting anchor points). */
export function findClosestSegmentPoint(
  nodes: BezierNode[],
  closed: boolean,
  px: number,
  py: number,
  maxDist: number
): { segIndex: number; t: number; dist: number; x: number; y: number } | null {
  const segCount = closed ? nodes.length : Math.max(0, nodes.length - 1);
  let best: { segIndex: number; t: number; dist: number; x: number; y: number } | null = null;
  for (let i = 0; i < segCount; i++) {
    const a = nodes[i];
    const b = nodes[(i + 1) % nodes.length];
    for (let s = 1; s < 32; s++) {
      const t = s / 32;
      const p = evalCubic(a.x, a.y, a.outX, a.outY, b.inX, b.inY, b.x, b.y, t);
      const d = Math.hypot(p.x - px, p.y - py);
      if (d <= maxDist && (!best || d < best.dist)) {
        best = { segIndex: i, t, dist: d, x: p.x, y: p.y };
      }
    }
  }
  return best;
}

/** Splits a cubic Bézier segment at parameter t using de Casteljau's algorithm, returning updated nodes. */
export function insertNodeOnSegment(
  nodes: BezierNode[],
  closed: boolean,
  segIndex: number,
  t: number
): { nodes: BezierNode[]; newNodeId: string } {
  const nextIdx = (segIndex + 1) % nodes.length;
  const a = nodes[segIndex];
  const b = nodes[nextIdx];
  const lerp = (u: number, v: number) => u + (v - u) * t;

  const p01x = lerp(a.x, a.outX), p01y = lerp(a.y, a.outY);
  const p12x = lerp(a.outX, b.inX), p12y = lerp(a.outY, b.inY);
  const p23x = lerp(b.inX, b.x), p23y = lerp(b.inY, b.y);
  const p012x = lerp(p01x, p12x), p012y = lerp(p01y, p12y);
  const p123x = lerp(p12x, p23x), p123y = lerp(p12y, p23y);
  const mx = lerp(p012x, p123x), my = lerp(p012y, p123y);

  const newId = createId('node');
  const inserted: BezierNode = {
    id: newId,
    x: mx,
    y: my,
    inX: p012x,
    inY: p012y,
    outX: p123x,
    outY: p123y,
    type: 'smooth',
  };

  const out = nodes.map((n) => ({ ...n }));
  out[segIndex].outX = p01x;
  out[segIndex].outY = p01y;
  out[nextIdx].inX = p23x;
  out[nextIdx].inY = p23y;
  if (closed && nextIdx === 0) {
    out.push(inserted);
  } else {
    out.splice(segIndex + 1, 0, inserted);
  }
  return { nodes: out, newNodeId: newId };
}

/** Transforms a list of Bézier nodes in-place (returns cloned array). */
export function transformNodes(
  nodes: BezierNode[],
  fn: (x: number, y: number) => { x: number; y: number }
): BezierNode[] {
  return nodes.map((n) => {
    const p = fn(n.x, n.y);
    const i = fn(n.inX, n.inY);
    const o = fn(n.outX, n.outY);
    return { ...n, x: p.x, y: p.y, inX: i.x, inY: i.y, outX: o.x, outY: o.y };
  });
}

/** Converts a ShapeLayer into an exact editable BezierNode[] path in canonical UV coordinates. */
export function shapeToBezierNodes(layer: ShapeLayer): { nodes: BezierNode[]; closed: boolean } {
  const { x, y, width, height, rotation, flipX, flipY } = layer.transform;
  const hw = width / 2;
  const hh = height / 2;
  const cos = Math.cos(rotation);
  const sin = Math.sin(rotation);
  const sx = flipX ? -1 : 1;
  const sy = flipY ? -1 : 1;

  const toWorld = (lx: number, ly: number) => {
    const px = lx * sx;
    const py = ly * sy;
    return { x: x + px * cos - py * sin, y: y + px * sin + py * cos };
  };

  const makeCorner = (lx: number, ly: number): BezierNode => {
    const p = toWorld(lx, ly);
    return { id: createId('n'), x: p.x, y: p.y, inX: p.x, inY: p.y, outX: p.x, outY: p.y, type: 'corner' };
  };

  if (layer.shape === 'rect') {
    const r = Math.max(0, Math.min(layer.cornerRadius, hw, hh));
    if (r < 1) {
      return {
        closed: true,
        nodes: [makeCorner(-hw, -hh), makeCorner(hw, -hh), makeCorner(hw, hh), makeCorner(-hw, hh)],
      };
    }
    const k = 0.5522847498 * r;
    const raw: Array<[number, number, number, number, number, number]> = [
      [-hw + r, -hh, -hw + r - k, -hh, -hw + r, -hh],
      [hw - r, -hh, hw - r, -hh, hw - r + k, -hh],
      [hw, -hh + r, hw, -hh + r - k, hw, -hh + r],
      [hw, hh - r, hw, hh - r, hw, hh - r + k],
      [hw - r, hh, hw - r + k, hh, hw - r, hh],
      [-hw + r, hh, -hw + r, hh, -hw + r - k, hh],
      [-hw, hh - r, -hw, hh - r + k, -hw, hh - r],
      [-hw, -hh + r, -hw, -hh + r, -hw, -hh + r - k],
    ];
    return {
      closed: true,
      nodes: raw.map(([px, py, ix, iy, ox, oy]) => {
        const p = toWorld(px, py);
        const ip = toWorld(ix, iy);
        const op = toWorld(ox, oy);
        return { id: createId('n'), x: p.x, y: p.y, inX: ip.x, inY: ip.y, outX: op.x, outY: op.y, type: 'broken' };
      }),
    };
  }

  if (layer.shape === 'ellipse') {
    const kx = 0.5522847498 * hw;
    const ky = 0.5522847498 * hh;
    const pts = [
      [0, -hh, -kx, -hh, kx, -hh],
      [hw, 0, hw, -ky, hw, ky],
      [0, hh, kx, hh, -kx, hh],
      [-hw, 0, -hw, ky, -hw, -ky],
    ];
    return {
      closed: true,
      nodes: pts.map(([px, py, ix, iy, ox, oy]) => {
        const p = toWorld(px, py);
        const ip = toWorld(ix, iy);
        const op = toWorld(ox, oy);
        return { id: createId('n'), x: p.x, y: p.y, inX: ip.x, inY: ip.y, outX: op.x, outY: op.y, type: 'smooth' };
      }),
    };
  }

  if (layer.shape === 'polygon') {
    const sides = Math.max(3, Math.round(layer.sides));
    const nodes: BezierNode[] = [];
    for (let i = 0; i < sides; i++) {
      const a = -Math.PI / 2 + (i / sides) * Math.PI * 2;
      nodes.push(makeCorner(Math.cos(a) * hw, Math.sin(a) * hh));
    }
    return { closed: true, nodes };
  }

  if (layer.shape === 'star') {
    const points = Math.max(3, Math.round(layer.sides));
    const nodes: BezierNode[] = [];
    for (let i = 0; i < points * 2; i++) {
      const r = i % 2 === 0 ? 1 : layer.innerRadiusRatio;
      const a = -Math.PI / 2 + (i / (points * 2)) * Math.PI * 2;
      nodes.push(makeCorner(Math.cos(a) * hw * r, Math.sin(a) * hh * r));
    }
    return { closed: true, nodes };
  }

  if (layer.shape === 'chevron') {
    const notch = hh * layer.chevronDepth;
    return {
      closed: true,
      nodes: [
        makeCorner(-hw, -hh),
        makeCorner(0, -hh + notch),
        makeCorner(hw, -hh),
        makeCorner(hw, hh - notch),
        makeCorner(0, hh),
        makeCorner(-hw, hh - notch),
      ],
    };
  }

  // line
  return {
    closed: false,
    nodes: [makeCorner(-hw, 0), makeCorner(hw, 0)],
  };
}

/** Serializes BezierNode[] to an SVG path `d` attribute string. */
export function bezierNodesToSvgD(nodes: BezierNode[], closed: boolean): string {
  if (nodes.length === 0) return '';
  const fmt = (n: number) => Number(n.toFixed(2));
  const parts: string[] = [`M ${fmt(nodes[0].x)} ${fmt(nodes[0].y)}`];
  const segCount = closed ? nodes.length : nodes.length - 1;
  for (let i = 0; i < segCount; i++) {
    const a = nodes[i];
    const b = nodes[(i + 1) % nodes.length];
    const isStraight =
      Math.hypot(a.outX - a.x, a.outY - a.y) < 0.05 &&
      Math.hypot(b.inX - b.x, b.inY - b.y) < 0.05;
    if (isStraight) {
      parts.push(`L ${fmt(b.x)} ${fmt(b.y)}`);
    } else {
      parts.push(
        `C ${fmt(a.outX)} ${fmt(a.outY)}, ${fmt(b.inX)} ${fmt(b.inY)}, ${fmt(b.x)} ${fmt(b.y)}`
      );
    }
  }
  if (closed) parts.push('Z');
  return parts.join(' ');
}

/** Lightweight SVG path `d` parser converting M/L/H/V/C/S/Q/Z commands into BezierNode[]. */
export function parseSvgPathD(
  d: string,
  scaleX = 1,
  scaleY = 1,
  offsetX = 0,
  offsetY = 0
): { nodes: BezierNode[]; closed: boolean } {
  const tokens = d.match(/[a-zA-Z]|[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/g) || [];
  const nodes: BezierNode[] = [];
  let closed = false;
  let i = 0;
  let cmd = '';
  let cx = 0;
  let cy = 0;
  let sx = 0;
  let sy = 0;
  let lastC2x = 0;
  let lastC2y = 0;
  let lastCmd = '';

  const num = () => parseFloat(tokens[i++] || '0');
  const tx = (x: number) => offsetX + x * scaleX;
  const ty = (y: number) => offsetY + y * scaleY;

  while (i < tokens.length) {
    if (/^[a-zA-Z]$/.test(tokens[i])) {
      cmd = tokens[i++];
    }
    if (!cmd) break;

    if (cmd === 'M' || cmd === 'm') {
      const x = (cmd === 'm' ? cx : 0) + num();
      const y = (cmd === 'm' ? cy : 0) + num();
      cx = x; cy = y; sx = x; sy = y;
      nodes.push({ id: createId('n'), x: tx(x), y: ty(y), inX: tx(x), inY: ty(y), outX: tx(x), outY: ty(y), type: 'corner' });
      lastCmd = cmd;
      cmd = cmd === 'm' ? 'l' : 'L';
    } else if (cmd === 'L' || cmd === 'l') {
      const x = (cmd === 'l' ? cx : 0) + num();
      const y = (cmd === 'l' ? cy : 0) + num();
      cx = x; cy = y;
      nodes.push({ id: createId('n'), x: tx(x), y: ty(y), inX: tx(x), inY: ty(y), outX: tx(x), outY: ty(y), type: 'corner' });
      lastCmd = cmd;
    } else if (cmd === 'H' || cmd === 'h') {
      cx = (cmd === 'h' ? cx : 0) + num();
      nodes.push({ id: createId('n'), x: tx(cx), y: ty(cy), inX: tx(cx), inY: ty(cy), outX: tx(cx), outY: ty(cy), type: 'corner' });
      lastCmd = cmd;
    } else if (cmd === 'V' || cmd === 'v') {
      cy = (cmd === 'v' ? cy : 0) + num();
      nodes.push({ id: createId('n'), x: tx(cx), y: ty(cy), inX: tx(cx), inY: ty(cy), outX: tx(cx), outY: ty(cy), type: 'corner' });
      lastCmd = cmd;
    } else if (cmd === 'C' || cmd === 'c') {
      const rel = cmd === 'c';
      const c1x = (rel ? cx : 0) + num();
      const c1y = (rel ? cy : 0) + num();
      const c2x = (rel ? cx : 0) + num();
      const c2y = (rel ? cy : 0) + num();
      const x = (rel ? cx : 0) + num();
      const y = (rel ? cy : 0) + num();
      if (nodes.length > 0) {
        nodes[nodes.length - 1].outX = tx(c1x);
        nodes[nodes.length - 1].outY = ty(c1y);
      }
      nodes.push({ id: createId('n'), x: tx(x), y: ty(y), inX: tx(c2x), inY: ty(c2y), outX: tx(x), outY: ty(y), type: 'broken' });
      cx = x; cy = y; lastC2x = c2x; lastC2y = c2y; lastCmd = cmd;
    } else if (cmd === 'S' || cmd === 's') {
      const rel = cmd === 's';
      const reflect = /[CcSs]/.test(lastCmd);
      const c1x = reflect ? 2 * cx - lastC2x : cx;
      const c1y = reflect ? 2 * cy - lastC2y : cy;
      const c2x = (rel ? cx : 0) + num();
      const c2y = (rel ? cy : 0) + num();
      const x = (rel ? cx : 0) + num();
      const y = (rel ? cy : 0) + num();
      if (nodes.length > 0) {
        nodes[nodes.length - 1].outX = tx(c1x);
        nodes[nodes.length - 1].outY = ty(c1y);
      }
      nodes.push({ id: createId('n'), x: tx(x), y: ty(y), inX: tx(c2x), inY: ty(c2y), outX: tx(x), outY: ty(y), type: 'smooth' });
      cx = x; cy = y; lastC2x = c2x; lastC2y = c2y; lastCmd = cmd;
    } else if (cmd === 'Q' || cmd === 'q') {
      const rel = cmd === 'q';
      const qx = (rel ? cx : 0) + num();
      const qy = (rel ? cy : 0) + num();
      const x = (rel ? cx : 0) + num();
      const y = (rel ? cy : 0) + num();
      const c1x = cx + (2 / 3) * (qx - cx);
      const c1y = cy + (2 / 3) * (qy - cy);
      const c2x = x + (2 / 3) * (qx - x);
      const c2y = y + (2 / 3) * (qy - y);
      if (nodes.length > 0) {
        nodes[nodes.length - 1].outX = tx(c1x);
        nodes[nodes.length - 1].outY = ty(c1y);
      }
      nodes.push({ id: createId('n'), x: tx(x), y: ty(y), inX: tx(c2x), inY: ty(c2y), outX: tx(x), outY: ty(y), type: 'smooth' });
      cx = x; cy = y; lastC2x = qx; lastC2y = qy; lastCmd = cmd;
    } else if (cmd === 'Z' || cmd === 'z') {
      closed = true;
      cx = sx; cy = sy; lastCmd = cmd;
      break;
    } else {
      // Skip unsupported arc/etc params safely
      i++;
    }
  }

  return { nodes, closed };
}
