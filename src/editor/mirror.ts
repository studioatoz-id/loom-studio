import { findPanelAt } from '../data/uvSpecs';
import { CANVAS_SIZE, RASTER_BUFFER_SIZE, createId } from '../types/studio';
import type {
  GarmentUVSpec,
  Layer,
  MirrorMode,
  PanelId,
  PathLayer,
  UVPanelPolygon,
} from '../types/studio';
import { getPathBounds, transformNodes } from './bezier';
import type { RasterBufferStore } from './brush';

export const PAIRED_PANELS: Partial<Record<PanelId, PanelId>> = {
  leftSleeve: 'rightSleeve',
  rightSleeve: 'leftSleeve',
  leftFrontLeg: 'rightFrontLeg',
  rightFrontLeg: 'leftFrontLeg',
  leftBackLeg: 'rightBackLeg',
  rightBackLeg: 'leftBackLeg',
};

export const MIRROR_MODE_OPTIONS: ReadonlyArray<{ value: MirrorMode; label: string }> = [
  { value: 'off', label: 'Off' },
  { value: 'panel-x', label: 'Panel X' },
  { value: 'paired', label: 'Paired L↔R' },
  { value: 'panel-y', label: 'Panel Y' },
  { value: 'panel-xy', label: 'Quad XY' },
  { value: 'canvas-x', label: 'Canvas X' },
];

export interface MirrorTransform {
  sx: number;
  sy: number;
  tx: number;
  ty: number;
  axisX?: number;
  axisY?: number;
  clipRect?: { x: number; y: number; w: number; h: number };
}

export interface MirrorGuideLine {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  label: string;
  isPrimary: boolean;
}

/** Finds containing UV panel, falling back to nearest panel center for seam-overlapping art. */
export function findNearestPanel(
  uvSpec: GarmentUVSpec,
  x: number,
  y: number
): UVPanelPolygon | null {
  const hitId = findPanelAt(uvSpec, x, y);
  if (hitId) {
    const p = uvSpec.panels[hitId];
    if (p) return p;
  }
  let best: UVPanelPolygon | null = null;
  let bestDist = Infinity;
  for (const id of uvSpec.panelOrder) {
    const p = uvSpec.panels[id];
    if (!p || p.outline.length === 0) continue;
    const d = Math.hypot(x - p.centerX, y - p.centerY);
    if (d < bestDist) {
      bestDist = d;
      best = p;
    }
  }
  return best;
}

/**
 * Resolves 2D affine reflection transform(s) mapping `(x, y) -> (tx + sx * x, ty + sy * y)`.
 * For `'paired'`, reflects left/right sleeves or left/right legs cleanly (outseam <-> outseam).
 */
export function resolveMirrorTransforms(
  uvSpec: GarmentUVSpec,
  refX: number,
  refY: number,
  mode: MirrorMode
): MirrorTransform[] {
  if (mode === 'off') return [];

  if (mode === 'canvas-x') {
    const cx = CANVAS_SIZE * 0.5;
    return [{ sx: -1, sy: 1, tx: cx * 2, ty: 0, axisX: cx }];
  }

  const panel = findNearestPanel(uvSpec, refX, refY);
  if (!panel) {
    const cx = CANVAS_SIZE * 0.5;
    return [{ sx: -1, sy: 1, tx: cx * 2, ty: 0, axisX: cx }];
  }

  const cx = panel.centerX;
  const cy = panel.centerY;

  if (mode === 'panel-x') {
    return [{ sx: -1, sy: 1, tx: cx * 2, ty: 0, axisX: cx, clipRect: { ...panel.bounds } }];
  }

  if (mode === 'panel-y') {
    return [{ sx: 1, sy: -1, tx: 0, ty: cy * 2, axisY: cy, clipRect: { ...panel.bounds } }];
  }

  if (mode === 'panel-xy') {
    return [
      { sx: -1, sy: 1, tx: cx * 2, ty: 0, axisX: cx, clipRect: { ...panel.bounds } },
      { sx: 1, sy: -1, tx: 0, ty: cy * 2, axisY: cy, clipRect: { ...panel.bounds } },
      { sx: -1, sy: -1, tx: cx * 2, ty: cy * 2, axisX: cx, axisY: cy, clipRect: { ...panel.bounds } },
    ];
  }

  // 'paired': reflect across paired partner panel (leftSleeve <-> rightSleeve, leftFrontLeg <-> rightFrontLeg, etc.)
  const partnerId = PAIRED_PANELS[panel.id];
  const dst = partnerId ? uvSpec.panels[partnerId] : undefined;
  if (dst && dst.outline.length > 0 && panel.bounds.w > 0) {
    const ratio = dst.bounds.w / panel.bounds.w;
    const sx = -ratio;
    const tx = dst.bounds.x + dst.bounds.w + ratio * panel.bounds.x;
    return [
      {
        sx,
        sy: 1,
        tx,
        ty: 0,
        axisX: (panel.centerX + dst.centerX) * 0.5,
        clipRect: { ...dst.bounds },
      },
    ];
  }

  // Fallback for unpaired panels (front, back, collar, waistband): mirror across panel X centerline
  return [{ sx: -1, sy: 1, tx: cx * 2, ty: 0, axisX: cx, clipRect: { ...panel.bounds } }];
}

/** Returns all reflected canonical UV points for brush strokes and cursor ghost previews. */
export function mirrorPoints(
  uvSpec: GarmentUVSpec,
  x: number,
  y: number,
  mode: MirrorMode
): Array<{ x: number; y: number }> {
  if (mode === 'off') return [];
  const xforms = resolveMirrorTransforms(uvSpec, x, y, mode);
  return xforms.map((t) => ({
    x: t.tx + t.sx * x,
    y: t.ty + t.sy * y,
  }));
}

/** Returns a representative canonical reference point for a layer's mirror resolution. */
export function getLayerReferencePoint(
  layer: Layer,
  uvSpec: GarmentUVSpec
): { x: number; y: number } | null {
  if (layer.type === 'shape' || layer.type === 'text' || layer.type === 'svg' || layer.type === 'image') {
    return { x: layer.transform.x, y: layer.transform.y };
  }
  if (layer.type === 'path' && layer.nodes.length > 0) {
    const b = getPathBounds(layer.nodes, layer.closed);
    return { x: b.cx, y: b.cy };
  }
  if (layer.type === 'fill' && layer.targetPanel !== 'all') {
    const p = uvSpec.panels[layer.targetPanel];
    if (p) return { x: p.centerX, y: p.centerY };
  }
  return null;
}

/** Computes crisp symmetry axis lines rendered inside the 2D UV canvas. */
export function getMirrorGuideLines(
  uvSpec: GarmentUVSpec,
  mode: MirrorMode,
  activePt?: { x: number; y: number } | null
): MirrorGuideLine[] {
  if (mode === 'off') return [];
  const lines: MirrorGuideLine[] = [];

  if (mode === 'canvas-x') {
    const cx = CANVAS_SIZE * 0.5;
    lines.push({ x1: cx, y1: 0, x2: cx, y2: CANVAS_SIZE, label: 'CANVAS X', isPrimary: true });
    return lines;
  }

  const activePanelId = activePt ? findPanelAt(uvSpec, activePt.x, activePt.y) : null;

  if (mode === 'paired') {
    const seenPairs = new Set<string>();
    for (const id of uvSpec.panelOrder) {
      const p = uvSpec.panels[id];
      if (!p || p.outline.length === 0) continue;
      const partnerId = PAIRED_PANELS[id];
      const dst = partnerId ? uvSpec.panels[partnerId] : undefined;
      if (dst && dst.outline.length > 0) {
        const key = [id, partnerId].sort().join(':');
        if (seenPairs.has(key)) continue;
        seenPairs.add(key);
        const mx = (p.centerX + dst.centerX) * 0.5;
        const y0 = Math.min(p.bounds.y, dst.bounds.y);
        const y1 = Math.max(p.bounds.y + p.bounds.h, dst.bounds.y + dst.bounds.h);
        lines.push({
          x1: mx,
          y1,
          x2: mx,
          y2: y0,
          label: 'L↔R',
          isPrimary: activePanelId === id || activePanelId === partnerId,
        });
      } else {
        lines.push({
          x1: p.centerX,
          y1: p.bounds.y,
          x2: p.centerX,
          y2: p.bounds.y + p.bounds.h,
          label: 'SYM X',
          isPrimary: activePanelId === id,
        });
      }
    }
    return lines;
  }

  for (const id of uvSpec.panelOrder) {
    const p = uvSpec.panels[id];
    if (!p || p.outline.length === 0) continue;
    const isPrimary = activePanelId === id;
    if (mode === 'panel-x' || mode === 'panel-xy') {
      lines.push({
        x1: p.centerX,
        y1: p.bounds.y,
        x2: p.centerX,
        y2: p.bounds.y + p.bounds.h,
        label: isPrimary ? 'SYM X' : '',
        isPrimary,
      });
    }
    if (mode === 'panel-y' || mode === 'panel-xy') {
      lines.push({
        x1: p.bounds.x,
        y1: p.centerY,
        x2: p.bounds.x + p.bounds.w,
        y2: p.centerY,
        label: isPrimary ? 'SYM Y' : '',
        isPrimary,
      });
    }
  }
  return lines;
}

/** Draws a reflected copy of a raster paint buffer per panel or across paired panels with strict panel clipping. */
export function drawMirroredPaintBuffer(
  ctx: CanvasRenderingContext2D,
  buf: HTMLCanvasElement,
  uvSpec: GarmentUVSpec,
  mode: MirrorMode,
  canvasSize = CANVAS_SIZE
): void {
  if (mode === 'off') return;

  if (mode === 'canvas-x') {
    ctx.save();
    ctx.translate(canvasSize, 0);
    ctx.scale(-1, 1);
    ctx.drawImage(buf, 0, 0, canvasSize, canvasSize);
    ctx.restore();
    return;
  }

  const ratioToCanvas = canvasSize / CANVAS_SIZE;
  const bufScale = buf.width / CANVAS_SIZE;

  for (const id of uvSpec.panelOrder) {
    const src = uvSpec.panels[id];
    if (!src || src.outline.length === 0) continue;
    const refX = src.centerX;
    const refY = src.centerY;
    const xforms = resolveMirrorTransforms(uvSpec, refX, refY, mode);

    const sx = src.bounds.x * bufScale;
    const sy = src.bounds.y * bufScale;
    const sw = src.bounds.w * bufScale;
    const sh = src.bounds.h * bufScale;
    const dx = src.bounds.x * ratioToCanvas;
    const dy = src.bounds.y * ratioToCanvas;
    const dw = src.bounds.w * ratioToCanvas;
    const dh = src.bounds.h * ratioToCanvas;

    for (const t of xforms) {
      ctx.save();
      if (t.clipRect) {
        ctx.beginPath();
        ctx.rect(
          t.clipRect.x * ratioToCanvas,
          t.clipRect.y * ratioToCanvas,
          t.clipRect.w * ratioToCanvas,
          t.clipRect.h * ratioToCanvas
        );
        ctx.clip();
      }
      ctx.translate(t.tx * ratioToCanvas, t.ty * ratioToCanvas);
      ctx.scale(t.sx, t.sy);
      ctx.drawImage(buf, sx, sy, sw, sh, dx, dy, dw, dh);
      ctx.restore();
    }
  }
}

/** Creates an independent mirrored clone layer across the active mirror axis/mode. */
function cloneWithTransform(
  layer: Layer,
  uvSpec: GarmentUVSpec,
  store: RasterBufferStore,
  t: MirrorTransform,
  suffix: string
): Layer {
  const copy = structuredClone(layer);
  copy.id = createId(layer.type);
  copy.name = `${layer.name} (${suffix})`;
  copy.mirror = 'off';

  if (copy.mask) {
    const newMaskKey = createId('mask');
    const srcMask = store.get(copy.mask.bufferKey);
    if (srcMask) {
      const dstMask = store.getOrCreate(newMaskKey);
      const mctx = dstMask.getContext('2d')!;
      mctx.clearRect(0, 0, RASTER_BUFFER_SIZE, RASTER_BUFFER_SIZE);
      const s = RASTER_BUFFER_SIZE / CANVAS_SIZE;
      mctx.save();
      if (t.clipRect) {
        mctx.beginPath();
        mctx.rect(t.clipRect.x * s, t.clipRect.y * s, t.clipRect.w * s, t.clipRect.h * s);
        mctx.clip();
      }
      mctx.translate(t.tx * s, t.ty * s);
      mctx.scale(t.sx, t.sy);
      mctx.drawImage(srcMask, 0, 0, RASTER_BUFFER_SIZE, RASTER_BUFFER_SIZE);
      mctx.restore();
    }
    copy.mask.bufferKey = newMaskKey;
  }

  if (copy.type === 'path') {
    copy.nodes = transformNodes(copy.nodes, (x, y) => ({
      x: t.tx + t.sx * x,
      y: t.ty + t.sy * y,
    }));
    return copy as PathLayer;
  }

  if (copy.type === 'paint') {
    const newBufKey = createId('buf');
    const srcBuf = store.get(copy.bufferKey);
    const dstBuf = store.getOrCreate(newBufKey);
    const pctx = dstBuf.getContext('2d')!;
    pctx.clearRect(0, 0, RASTER_BUFFER_SIZE, RASTER_BUFFER_SIZE);
    if (srcBuf) {
      const s = RASTER_BUFFER_SIZE / CANVAS_SIZE;
      pctx.save();
      if (t.clipRect) {
        pctx.beginPath();
        pctx.rect(t.clipRect.x * s, t.clipRect.y * s, t.clipRect.w * s, t.clipRect.h * s);
        pctx.clip();
      }
      pctx.translate(t.tx * s, t.ty * s);
      pctx.scale(t.sx, t.sy);
      pctx.drawImage(srcBuf, 0, 0, RASTER_BUFFER_SIZE, RASTER_BUFFER_SIZE);
      pctx.restore();
    }
    copy.bufferKey = newBufKey;
    return copy;
  }

  if (copy.type === 'fill') {
    if (copy.targetPanel !== 'all') {
      const partner = PAIRED_PANELS[copy.targetPanel];
      if (partner && uvSpec.panels[partner]) copy.targetPanel = partner;
    }
    return copy;
  }

  if ('transform' in copy) {
    const tr = copy.transform;
    const nx = t.tx + t.sx * tr.x;
    const ny = t.ty + t.sy * tr.y;
    const flipXSign = t.sx < 0;
    const flipYSign = t.sy < 0;
    const rot = flipXSign !== flipYSign ? -tr.rotation : tr.rotation;
    // Preserve readable text glyphs when mirror-cloning a TextLayer!
    copy.transform = {
      ...tr,
      x: nx,
      y: ny,
      width: tr.width * Math.abs(t.sx),
      height: tr.height * Math.abs(t.sy),
      rotation: rot,
      flipX: copy.type === 'text' ? tr.flipX : flipXSign ? !tr.flipX : tr.flipX,
      flipY: copy.type === 'text' ? tr.flipY : flipYSign ? !tr.flipY : tr.flipY,
    };
  }
  return copy;
}

/** Creates one independent mirrored clone layer across the requested mode. */
export function createMirroredCloneLayer(
  layer: Layer,
  uvSpec: GarmentUVSpec,
  store: RasterBufferStore,
  mode: MirrorMode
): Layer | null {
  const effectiveMode: MirrorMode = mode !== 'off' ? mode : 'panel-x';

  if (layer.type === 'fill') {
    if (layer.targetPanel === 'all') return null;
    const partner = PAIRED_PANELS[layer.targetPanel];
    if (!partner || !uvSpec.panels[partner]) return null;
    const copy = structuredClone(layer);
    copy.id = createId('fill');
    copy.name = `${layer.name} (Mirror)`;
    copy.targetPanel = partner;
    copy.mirror = 'off';
    return copy;
  }

  if (layer.type === 'paint') {
    const srcBuf = store.get(layer.bufferKey);
    if (!srcBuf) return null;
    const newBufKey = createId('buf');
    const dstBuf = store.getOrCreate(newBufKey);
    const pctx = dstBuf.getContext('2d')!;
    pctx.clearRect(0, 0, RASTER_BUFFER_SIZE, RASTER_BUFFER_SIZE);
    drawMirroredPaintBuffer(pctx, srcBuf, uvSpec, effectiveMode, RASTER_BUFFER_SIZE);
    const copy = structuredClone(layer);
    copy.id = createId('paint');
    copy.name = `${layer.name} (Mirror)`;
    copy.bufferKey = newBufKey;
    copy.mirror = 'off';
    return copy;
  }

  const ref = getLayerReferencePoint(layer, uvSpec);
  if (!ref) return null;
  const xforms = resolveMirrorTransforms(uvSpec, ref.x, ref.y, effectiveMode);
  if (xforms.length === 0) return null;
  return cloneWithTransform(layer, uvSpec, store, xforms[0], 'Mirror');
}

/**
 * Bakes live mirror reflections into permanent editable layer(s) and clears `mirror: 'off'`.
 *  - For `PaintLayer`, composites reflected pixels directly into its own buffer.
 *  - For vector/transform layers, returns `[originalUnmirrored, ...mirroredClones]`.
 */
export function bakeMirroredLayer(
  layer: Layer,
  uvSpec: GarmentUVSpec,
  store: RasterBufferStore
): Layer[] {
  const mode = layer.mirror ?? 'off';
  if (mode === 'off') return [{ ...layer, mirror: 'off' }];

  if (layer.type === 'paint') {
    const buf = store.get(layer.bufferKey);
    if (buf) {
      const snap = store.snapshotBuffer(layer.bufferKey);
      if (snap) {
        const ctx = buf.getContext('2d')!;
        drawMirroredPaintBuffer(ctx, snap, uvSpec, mode, RASTER_BUFFER_SIZE);
      }
    }
    return [{ ...layer, mirror: 'off' }];
  }

  if (layer.type === 'fill') {
    const base: Layer = { ...layer, mirror: 'off' };
    if (mode === 'paired' && layer.targetPanel !== 'all') {
      const partner = PAIRED_PANELS[layer.targetPanel];
      if (partner && uvSpec.panels[partner]) {
        const clone = structuredClone(layer);
        clone.id = createId('fill');
        clone.name = `${layer.name} (Mirror)`;
        clone.targetPanel = partner;
        clone.mirror = 'off';
        return [base, clone];
      }
    }
    return [base];
  }

  const ref = getLayerReferencePoint(layer, uvSpec);
  if (!ref) return [{ ...layer, mirror: 'off' }];
  const xforms = resolveMirrorTransforms(uvSpec, ref.x, ref.y, mode);
  const base: Layer = { ...layer, mirror: 'off' };
  const clones = xforms.map((t, idx) =>
    cloneWithTransform(base, uvSpec, store, t, xforms.length > 1 ? `Mirror ${idx + 1}` : 'Mirror')
  );
  return [base, ...clones];
}
