import {
  BLEND_MODE_TO_COMPOSITE,
  CANVAS_SIZE,
} from '../types/studio';
import type {
  ChannelView,
  FillStyle,
  GarmentUVSpec,
  Layer,
  PathLayer,
  ShapeLayer,
  StrokeStyle,
  SvgLayer,
  TextLayer,
  ImageLayer,
} from '../types/studio';
import { bezierNodesToSvgD, getPathBounds, shapeToBezierNodes, traceBezierPath } from './bezier';
import type { RasterBufferStore } from './brush';
import {
  PAIRED_PANELS,
  drawMirroredPaintBuffer,
  getLayerReferencePoint,
  resolveMirrorTransforms,
} from './mirror';

/** Asset image cache for SVG markup and uploaded PNG/JPG images so compositing is instant. */
const svgImageCache = new Map<string, { img: HTMLImageElement; ready: boolean }>();
const bitmapImageCache = new Map<string, { img: HTMLImageElement; ready: boolean }>();
let onAssetLoadedCallback: (() => void) | null = null;

export function setOnAssetLoaded(cb: (() => void) | null): void {
  onAssetLoadedCallback = cb;
}

function getSvgCacheKey(layer: SvgLayer): string {
  return `${layer.tintEnabled ? layer.tintColor : 'orig'}::${layer.markup}`;
}

function recolorSvgMarkup(markup: string, tintColor: string): string {
  return markup
    .replace(/fill="(?!none|url\()[^"]*"/gi, `fill="${tintColor}"`)
    .replace(/stroke="(?!none|url\()[^"]*"/gi, `stroke="${tintColor}"`);
}

function getOrLoadSvgImage(layer: SvgLayer): HTMLImageElement | null {
  const key = getSvgCacheKey(layer);
  const existing = svgImageCache.get(key);
  if (existing) return existing.ready ? existing.img : null;

  const finalMarkup = layer.tintEnabled ? recolorSvgMarkup(layer.markup, layer.tintColor) : layer.markup;
  const img = new Image();
  const entry = { img, ready: false };
  svgImageCache.set(key, entry);

  img.onload = () => {
    entry.ready = true;
    onAssetLoadedCallback?.();
  };
  img.onerror = () => {
    entry.ready = false;
  };
  const encoded = encodeURIComponent(finalMarkup);
  img.src = `data:image/svg+xml;charset=utf-8,${encoded}`;
  return null;
}

function getOrLoadBitmapImage(src: string): HTMLImageElement | null {
  const existing = bitmapImageCache.get(src);
  if (existing) return existing.ready ? existing.img : null;

  const img = new Image();
  const entry = { img, ready: false };
  bitmapImageCache.set(src, entry);
  img.onload = () => {
    entry.ready = true;
    onAssetLoadedCallback?.();
  };
  img.src = src;
  return null;
}

function makeCanvasFill(
  ctx: CanvasRenderingContext2D,
  fill: FillStyle,
  bx: number,
  by: number,
  bw: number,
  bh: number
): string | CanvasGradient | null {
  if (fill.type === 'none') return null;
  if (fill.type === 'solid') return fill.color;

  const stops = [...fill.stops].sort((a, b) => a.offset - b.offset);
  if (fill.type === 'radial') {
    const cx = bx + bw / 2;
    const cy = by + bh / 2;
    const r = Math.max(1, Math.max(bw, bh) * 0.55);
    const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
    for (const s of stops) g.addColorStop(Math.max(0, Math.min(1, s.offset)), s.color);
    return g;
  }

  const rad = (fill.angle * Math.PI) / 180;
  const cx = bx + bw / 2;
  const cy = by + bh / 2;
  const halfLen = (Math.abs(bw * Math.cos(rad)) + Math.abs(bh * Math.sin(rad))) * 0.5;
  const x0 = cx - Math.cos(rad) * halfLen;
  const y0 = cy - Math.sin(rad) * halfLen;
  const x1 = cx + Math.cos(rad) * halfLen;
  const y1 = cy + Math.sin(rad) * halfLen;
  const g = ctx.createLinearGradient(x0, y0, x1, y1);
  for (const s of stops) g.addColorStop(Math.max(0, Math.min(1, s.offset)), s.color);
  return g;
}

function applyStrokeStyle(ctx: CanvasRenderingContext2D, stroke: StrokeStyle): void {
  ctx.strokeStyle = stroke.color;
  ctx.lineWidth = stroke.width;
  ctx.lineCap = stroke.lineCap;
  ctx.lineJoin = stroke.lineJoin;
  ctx.setLineDash(stroke.dash);
}

/** Draws a single layer pass in canonical [0..2048] coordinate space onto ctx. */
function drawLayerSingle(
  ctx: CanvasRenderingContext2D,
  layer: Layer,
  store: RasterBufferStore,
  uvSpec: GarmentUVSpec
): void {
  if (layer.type === 'fill') {
    if (layer.targetPanel === 'all') {
      const fs = makeCanvasFill(ctx, layer.fill, 0, 0, CANVAS_SIZE, CANVAS_SIZE);
      if (fs) {
        ctx.fillStyle = fs;
        ctx.fillRect(0, 0, CANVAS_SIZE, CANVAS_SIZE);
      }
    } else {
      const p = uvSpec.panels[layer.targetPanel];
      if (!p) return;
      const fs = makeCanvasFill(ctx, layer.fill, p.bounds.x, p.bounds.y, p.bounds.w, p.bounds.h);
      if (fs) {
        ctx.fillStyle = fs;
        // Fill full panel rect (+ slight bleed so seams never show thin gaps)
        const bleed = 22;
        ctx.fillRect(p.bounds.x - bleed, p.bounds.y - bleed, p.bounds.w + bleed * 2, p.bounds.h + bleed * 2);
      }
    }
    return;
  }

  if (layer.type === 'paint') {
    const buf = store.get(layer.bufferKey);
    if (buf) ctx.drawImage(buf, 0, 0, CANVAS_SIZE, CANVAS_SIZE);
    return;
  }

  if (layer.type === 'path') {
    drawPathLayer(ctx, layer);
    return;
  }

  if (layer.type === 'shape') {
    drawShapeLayer(ctx, layer);
    return;
  }

  if (layer.type === 'text') {
    drawTextLayer(ctx, layer);
    return;
  }

  if (layer.type === 'svg') {
    const img = getOrLoadSvgImage(layer);
    if (!img) return;
    const { x, y, width, height, rotation, flipX, flipY } = layer.transform;
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(rotation);
    ctx.scale(flipX ? -1 : 1, flipY ? -1 : 1);
    ctx.drawImage(img, -width / 2, -height / 2, width, height);
    ctx.restore();
    return;
  }

  if (layer.type === 'image') {
    const img = getOrLoadBitmapImage(layer.src);
    if (!img) return;
    const { x, y, width, height, rotation, flipX, flipY } = layer.transform;
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(rotation);
    ctx.scale(flipX ? -1 : 1, flipY ? -1 : 1);
    ctx.drawImage(img, -width / 2, -height / 2, width, height);
    ctx.restore();
  }
}

/** Draws a layer's content (plus live mirror reflections when `layer.mirror` is active) in canonical [0..2048] space. */
export function drawLayerContent(
  ctx: CanvasRenderingContext2D,
  layer: Layer,
  store: RasterBufferStore,
  uvSpec: GarmentUVSpec
): void {
  drawLayerSingle(ctx, layer, store, uvSpec);

  const mirror = layer.mirror;
  if (!mirror || mirror === 'off') return;

  if (layer.type === 'paint') {
    const buf = store.get(layer.bufferKey);
    if (buf) drawMirroredPaintBuffer(ctx, buf, uvSpec, mirror, CANVAS_SIZE);
    return;
  }

  if (layer.type === 'fill') {
    if (mirror === 'paired' && layer.targetPanel !== 'all') {
      const partner = PAIRED_PANELS[layer.targetPanel];
      if (partner && uvSpec.panels[partner]) {
        drawLayerSingle(ctx, { ...layer, targetPanel: partner }, store, uvSpec);
      }
    }
    return;
  }

  const ref = getLayerReferencePoint(layer, uvSpec);
  if (!ref) return;
  const xforms = resolveMirrorTransforms(uvSpec, ref.x, ref.y, mirror);

  if (layer.type === 'text') {
    // Mirror position & rotation while keeping text legible upright
    for (const t of xforms) {
      const tr = layer.transform;
      const nx = t.tx + t.sx * tr.x;
      const ny = t.ty + t.sy * tr.y;
      const rot = (t.sx < 0) !== (t.sy < 0) ? -tr.rotation : tr.rotation;
      drawTextLayer(ctx, {
        ...layer,
        transform: {
          ...tr,
          x: nx,
          y: ny,
          width: tr.width * Math.abs(t.sx),
          height: tr.height * Math.abs(t.sy),
          rotation: rot,
        },
      });
    }
    return;
  }

  for (const t of xforms) {
    ctx.save();
    ctx.translate(t.tx, t.ty);
    ctx.scale(t.sx, t.sy);
    drawLayerSingle(ctx, layer, store, uvSpec);
    ctx.restore();
  }
}

function drawPathLayer(ctx: CanvasRenderingContext2D, layer: PathLayer): void {
  if (layer.nodes.length === 0) return;
  const b = getPathBounds(layer.nodes, layer.closed);
  ctx.save();
  traceBezierPath(ctx, layer.nodes, layer.closed);
  if (layer.closed && layer.fill.type !== 'none') {
    const fs = makeCanvasFill(ctx, layer.fill, b.x, b.y, b.w, b.h);
    if (fs) {
      ctx.fillStyle = fs;
      ctx.fill();
    }
  }
  if (layer.stroke.enabled && layer.stroke.width > 0) {
    applyStrokeStyle(ctx, layer.stroke);
    ctx.stroke();
  }
  ctx.restore();
}

function drawShapeLayer(ctx: CanvasRenderingContext2D, layer: ShapeLayer): void {
  const converted = shapeToBezierNodes(layer);
  const { x, y, width, height } = layer.transform;
  ctx.save();
  traceBezierPath(ctx, converted.nodes, converted.closed);
  if (converted.closed && layer.fill.type !== 'none') {
    const fs = makeCanvasFill(ctx, layer.fill, x - width / 2, y - height / 2, width, height);
    if (fs) {
      ctx.fillStyle = fs;
      ctx.fill();
    }
  }
  if (layer.stroke.enabled && layer.stroke.width > 0) {
    applyStrokeStyle(ctx, layer.stroke);
    ctx.stroke();
  }
  ctx.restore();
}

function drawTextLayer(ctx: CanvasRenderingContext2D, layer: TextLayer): void {
  const { x, y, width, height, rotation, flipX, flipY } = layer.transform;
  const content = layer.uppercase ? layer.text.toUpperCase() : layer.text;
  const lines = content.split('\n');

  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(rotation);
  ctx.scale(flipX ? -1 : 1, flipY ? -1 : 1);
  ctx.font = `${layer.fontWeight} ${layer.fontSize}px "${layer.fontFamily}", Impact, "Arial Narrow", sans-serif`;
  ctx.textBaseline = 'middle';

  const fs = makeCanvasFill(ctx, layer.fill, -width / 2, -height / 2, width, height);
  const hasFill = fs !== null;
  const hasStroke = layer.stroke.enabled && layer.stroke.width > 0;
  if (hasStroke) applyStrokeStyle(ctx, layer.stroke);
  if (hasFill) ctx.fillStyle = fs;

  const lineStep = layer.fontSize * layer.lineHeight;
  const startY = -((lines.length - 1) * lineStep) / 2;

  if (Math.abs(layer.arcCurve) > 1 && lines.length === 1) {
    // Arched player name rendering along circular curve!
    const text = lines[0];
    const chars = Array.from(text);
    const widths = chars.map((ch) => ctx.measureText(ch).width + layer.letterSpacing);
    const totalW = Math.max(1, widths.reduce((a, b) => a + b, 0) - layer.letterSpacing);
    const curvature = layer.arcCurve / 100; // -1..+1
    const radius = Math.max(totalW * 0.48, totalW / (Math.abs(curvature) * Math.PI * 0.92 + 0.001));
    const sign = curvature > 0 ? 1 : -1;
    let accum = -totalW / 2;

    ctx.textAlign = 'center';
    for (let i = 0; i < chars.length; i++) {
      const cw = widths[i] - layer.letterSpacing;
      const cx = accum + cw / 2;
      const angle = (cx / radius) * sign;
      const px = Math.sin(angle) * radius * sign;
      const py = (radius - Math.cos(angle) * radius) * sign;

      ctx.save();
      ctx.translate(px, py);
      ctx.rotate(angle);
      if (hasStroke) ctx.strokeText(chars[i], 0, 0);
      if (hasFill) ctx.fillText(chars[i], 0, 0);
      ctx.restore();
      accum += widths[i];
    }
  } else {
    ctx.textAlign = layer.textAlign;
    const tx = layer.textAlign === 'left' ? -width / 2 : layer.textAlign === 'right' ? width / 2 : 0;
    for (let li = 0; li < lines.length; li++) {
      const ly = startY + li * lineStep;
      const line = lines[li];
      if (Math.abs(layer.letterSpacing) > 0.2) {
        const chars = Array.from(line);
        const widths = chars.map((ch) => ctx.measureText(ch).width + layer.letterSpacing);
        const totalW = widths.reduce((a, b) => a + b, 0) - layer.letterSpacing;
        let cur =
          layer.textAlign === 'left'
            ? tx
            : layer.textAlign === 'right'
            ? tx - totalW
            : -totalW / 2;
        ctx.textAlign = 'left';
        for (let ci = 0; ci < chars.length; ci++) {
          if (hasStroke) ctx.strokeText(chars[ci], cur, ly);
          if (hasFill) ctx.fillText(chars[ci], cur, ly);
          cur += widths[ci];
        }
        ctx.textAlign = layer.textAlign;
      } else {
        if (hasStroke) ctx.strokeText(line, tx, ly);
        if (hasFill) ctx.fillText(line, tx, ly);
      }
    }
  }

  ctx.restore();
}

/** Measures approximate bounding box of a TextLayer (for crisp selection handles). */
export function measureTextLayerBounds(layer: TextLayer): { width: number; height: number } {
  const c = document.createElement('canvas');
  const ctx = c.getContext('2d')!;
  const content = layer.uppercase ? layer.text.toUpperCase() : layer.text;
  const lines = content.split('\n');
  ctx.font = `${layer.fontWeight} ${layer.fontSize}px "${layer.fontFamily}", Impact, "Arial Narrow", sans-serif`;
  let maxW = 60;
  for (const line of lines) {
    const w = ctx.measureText(line).width + Math.max(0, line.length - 1) * layer.letterSpacing;
    if (w > maxW) maxW = w;
  }
  const h = Math.max(layer.fontSize, lines.length * layer.fontSize * layer.lineHeight);
  return { width: maxW + 24, height: h + 20 };
}

/** Scratch canvases reused during layer compositing (zero per-frame GC allocation). */
class ScratchPool {
  layerCanvas = document.createElement('canvas');
  maskCanvas = document.createElement('canvas');
  clipBaseCanvas = document.createElement('canvas');
  pbrTintCanvas = document.createElement('canvas');

  ensure(size: number): void {
    for (const c of [this.layerCanvas, this.maskCanvas, this.clipBaseCanvas, this.pbrTintCanvas]) {
      if (c.width !== size || c.height !== size) {
        c.width = size;
        c.height = size;
      }
    }
  }
}

const pool = new ScratchPool();

/** Helper: renders a single layer (with its active mask applied) into pool.layerCanvas at target size. */
function renderMaskedLayer(
  layer: Layer,
  store: RasterBufferStore,
  uvSpec: GarmentUVSpec,
  size: number
): HTMLCanvasElement {
  pool.ensure(size);
  const scale = size / CANVAS_SIZE;
  const ctx = pool.layerCanvas.getContext('2d')!;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, size, size);
  ctx.save();
  ctx.scale(scale, scale);
  drawLayerContent(ctx, layer, store, uvSpec);
  ctx.restore();

  if (layer.mask && layer.mask.enabled) {
    const maskBuf = store.get(layer.mask.bufferKey);
    if (maskBuf) {
      const mctx = pool.maskCanvas.getContext('2d')!;
      mctx.clearRect(0, 0, size, size);
      if (layer.mask.inverted) {
        mctx.fillStyle = '#ffffff';
        mctx.fillRect(0, 0, size, size);
        mctx.globalCompositeOperation = 'destination-out';
        mctx.drawImage(maskBuf, 0, 0, size, size);
        mctx.globalCompositeOperation = 'source-over';
      } else {
        mctx.drawImage(maskBuf, 0, 0, size, size);
      }
      ctx.globalCompositeOperation = 'destination-in';
      ctx.drawImage(pool.maskCanvas, 0, 0);
      ctx.globalCompositeOperation = 'source-over';
    }
  }

  return pool.layerCanvas;
}

export interface CompositeTargets {
  color: HTMLCanvasElement;
  roughness: HTMLCanvasElement;
  metallic: HTMLCanvasElement;
  bump: HTMLCanvasElement;
}

/**
 * Composites the full Substance-style layer stack into Color, Roughness, Metallic, and Bump canvases.
 * Supports non-destructive masks, clipping masks, blend modes, and per-layer surface finishes.
 */
export function compositeLayerStack(
  layers: Layer[],
  store: RasterBufferStore,
  uvSpec: GarmentUVSpec,
  baseColor: string,
  baseRoughness: number,
  targets: CompositeTargets,
  size: number,
  includePbr = true
): void {
  for (const c of [targets.color, targets.roughness, targets.metallic, targets.bump]) {
    if (c.width !== size || c.height !== size) {
      c.width = size;
      c.height = size;
    }
  }

  const colorCtx = targets.color.getContext('2d')!;
  colorCtx.globalCompositeOperation = 'source-over';
  colorCtx.globalAlpha = 1;
  colorCtx.fillStyle = baseColor;
  colorCtx.fillRect(0, 0, size, size);

  const roughCtx = targets.roughness.getContext('2d')!;
  const metalCtx = targets.metallic.getContext('2d')!;
  const bumpCtx = targets.bump.getContext('2d')!;

  if (includePbr) {
    const rByte = Math.round(Math.max(0, Math.min(1, baseRoughness)) * 255);
    roughCtx.fillStyle = `rgb(${rByte},${rByte},${rByte})`;
    roughCtx.fillRect(0, 0, size, size);

    metalCtx.fillStyle = 'rgb(0,0,0)';
    metalCtx.fillRect(0, 0, size, size);

    bumpCtx.fillStyle = 'rgb(0,0,0)';
    bumpCtx.fillRect(0, 0, size, size);
  }

  // Track last non-clipped layer silhouette for clipping masks
  let hasClipBase = false;

  const paintPbrChannel = (
    dstCtx: CanvasRenderingContext2D,
    srcCanvas: HTMLCanvasElement,
    val01: number,
    alpha: number
  ) => {
    const tctx = pool.pbrTintCanvas.getContext('2d')!;
    const byte = Math.round(Math.max(0, Math.min(1, val01)) * 255);
    tctx.globalCompositeOperation = 'source-over';
    tctx.clearRect(0, 0, size, size);
    tctx.drawImage(srcCanvas, 0, 0);
    tctx.globalCompositeOperation = 'source-in';
    tctx.fillStyle = `rgb(${byte},${byte},${byte})`;
    tctx.fillRect(0, 0, size, size);
    tctx.globalCompositeOperation = 'source-over';

    dstCtx.save();
    dstCtx.globalAlpha = alpha;
    dstCtx.drawImage(pool.pbrTintCanvas, 0, 0);
    dstCtx.restore();
  };

  for (let i = 0; i < layers.length; i++) {
    const layer = layers[i];
    if (!layer.visible || layer.opacity <= 0) continue;

    const rendered = renderMaskedLayer(layer, store, uvSpec, size);

    // If clipped to the layer directly below, mask against pool.clipBaseCanvas
    if (layer.clipToBelow && hasClipBase) {
      const rctx = rendered.getContext('2d')!;
      rctx.globalCompositeOperation = 'destination-in';
      rctx.drawImage(pool.clipBaseCanvas, 0, 0);
      rctx.globalCompositeOperation = 'source-over';
    } else if (!layer.clipToBelow) {
      const bctx = pool.clipBaseCanvas.getContext('2d')!;
      bctx.clearRect(0, 0, size, size);
      bctx.drawImage(rendered, 0, 0);
      hasClipBase = true;
    }

    // Color composite
    colorCtx.save();
    colorCtx.globalAlpha = layer.opacity;
    colorCtx.globalCompositeOperation = BLEND_MODE_TO_COMPOSITE[layer.blendMode] || 'source-over';
    colorCtx.drawImage(rendered, 0, 0);
    colorCtx.restore();

    // PBR material channels composite
    if (includePbr) {
      paintPbrChannel(roughCtx, rendered, layer.finish.roughness, layer.opacity);
      paintPbrChannel(metalCtx, rendered, layer.finish.metallic, layer.opacity);
      paintPbrChannel(bumpCtx, rendered, layer.finish.bump, layer.opacity);
    }
  }
}

/** Generates a Clo3D-style fabric stretch/fit strain heatmap canvas mapped to garment UV panels. */
let cachedHeatmapCanvas: HTMLCanvasElement | null = null;
export function getHeatmapCanvas(size = 512): HTMLCanvasElement {
  if (cachedHeatmapCanvas && cachedHeatmapCanvas.width === size) return cachedHeatmapCanvas;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d')!;
  // Cool teal/blue relaxed fabric base
  ctx.fillStyle = '#185b8e';
  ctx.fillRect(0, 0, size, size);

  const paintZone = (nx: number, ny: number, rx: number, ry: number, color: string) => {
    ctx.save();
    ctx.translate(nx * size, ny * size);
    ctx.scale(rx * size, ry * size);
    const g = ctx.createRadialGradient(0, 0, 0.05, 0, 0, 1);
    g.addColorStop(0, color);
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(0, 0, 1, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  };

  // Front & back chest tension (green/yellow), shoulder seams & underarms (amber/red high fit)
  for (const cx of [0.266, 0.734]) {
    paintZone(cx, 0.24, 0.16, 0.13, 'rgba(46, 204, 113, 0.78)'); // upper chest ease
    paintZone(cx, 0.23, 0.09, 0.07, 'rgba(241, 196, 15, 0.75)'); // mid chest tension
    paintZone(cx - 0.15, 0.14, 0.07, 0.08, 'rgba(231, 76, 60, 0.85)'); // shoulder cap left
    paintZone(cx + 0.15, 0.14, 0.07, 0.08, 'rgba(231, 76, 60, 0.85)'); // shoulder cap right
    paintZone(cx - 0.16, 0.29, 0.07, 0.09, 'rgba(243, 156, 18, 0.82)'); // underarm seam
    paintZone(cx + 0.16, 0.29, 0.07, 0.09, 'rgba(243, 156, 18, 0.82)'); // underarm seam
    paintZone(cx, 0.44, 0.13, 0.09, 'rgba(46, 204, 113, 0.55)'); // waist ease
  }
  // Sleeves deltoid stretch
  for (const sx of [0.215, 0.578]) {
    paintZone(sx, 0.72, 0.11, 0.08, 'rgba(241, 196, 15, 0.72)');
    paintZone(sx, 0.68, 0.07, 0.05, 'rgba(231, 76, 60, 0.68)');
  }
  // Collar rib strain band
  paintZone(0.867, 0.68, 0.1, 0.04, 'rgba(231, 76, 60, 0.8)');

  cachedHeatmapCanvas = c;
  return c;
}

/** Draws a single layer preview thumbnail zoomed cleanly to its content bounds (for LayersPanel). */
export function renderLayerThumbnail(
  canvas: HTMLCanvasElement,
  layer: Layer,
  store: RasterBufferStore,
  uvSpec: GarmentUVSpec
): void {
  const s = canvas.width;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.clearRect(0, 0, s, s);
  ctx.save();
  const baseLayer: Layer = layer.mirror ? { ...layer, mirror: 'off' } : layer;

  if (baseLayer.type === 'shape' || baseLayer.type === 'text' || baseLayer.type === 'svg' || baseLayer.type === 'image') {
    const t = baseLayer.transform;
    const span = Math.max(t.width, t.height, 80) * 1.18;
    const scale = s / span;
    ctx.translate(s / 2, s / 2);
    ctx.scale(scale, scale);
    ctx.translate(-t.x, -t.y);
    drawLayerSingle(ctx, baseLayer, store, uvSpec);
  } else if (baseLayer.type === 'path' && baseLayer.nodes.length > 0) {
    const b = getPathBounds(baseLayer.nodes, baseLayer.closed);
    const span = Math.max(b.w, b.h, 80) * 1.24;
    const scale = s / span;
    ctx.translate(s / 2, s / 2);
    ctx.scale(scale, scale);
    ctx.translate(-b.cx, -b.cy);
    drawLayerSingle(ctx, baseLayer, store, uvSpec);
  } else {
    ctx.scale(s / CANVAS_SIZE, s / CANVAS_SIZE);
    drawLayerContent(ctx, layer, store, uvSpec);
  }
  ctx.restore();
}

/** Generates a composite grayscale/color preview canvas for the requested Substance Channel View. */
export function getChannelCanvas(targets: CompositeTargets, view: ChannelView): HTMLCanvasElement {
  if (view === 'roughness') return targets.roughness;
  if (view === 'metallic') return targets.metallic;
  if (view === 'bump') return targets.bump;
  if (view === 'heatmap') return getHeatmapCanvas(512);
  return targets.color;
}

/** Exports the entire visible layer stack (or a single layer) to standalone crisp vector SVG markup. */
export function exportLayersToSvg(
  layers: Layer[],
  store: RasterBufferStore,
  uvSpec: GarmentUVSpec,
  baseColor: string | null
): string {
  const esc = (s: string) =>
    s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

  const defs: string[] = [];
  const body: string[] = [];

  if (baseColor) {
    body.push(`<rect x="0" y="0" width="${CANVAS_SIZE}" height="${CANVAS_SIZE}" fill="${baseColor}"/>`);
  }

  const makeFillAttr = (id: string, fill: FillStyle, bx: number, by: number, bw: number, bh: number): string => {
    if (fill.type === 'none') return 'none';
    if (fill.type === 'solid') return fill.color;
    const gid = `grad_${id}`;
    const stops = [...fill.stops]
      .sort((a, b) => a.offset - b.offset)
      .map((s) => `<stop offset="${(s.offset * 100).toFixed(1)}%" stop-color="${s.color}"/>`)
      .join('');
    if (fill.type === 'radial') {
      defs.push(`<radialGradient id="${gid}" cx="50%" cy="50%" r="55%">${stops}</radialGradient>`);
    } else {
      const rad = (fill.angle * Math.PI) / 180;
      const x1 = 50 - Math.cos(rad) * 50;
      const y1 = 50 - Math.sin(rad) * 50;
      const x2 = 50 + Math.cos(rad) * 50;
      const y2 = 50 + Math.sin(rad) * 50;
      defs.push(
        `<linearGradient id="${gid}" x1="${x1.toFixed(1)}%" y1="${y1.toFixed(1)}%" x2="${x2.toFixed(1)}%" y2="${y2.toFixed(1)}%">${stops}</linearGradient>`
      );
    }
    void bx; void by; void bw; void bh;
    return `url(#${gid})`;
  };

  for (const layer of layers) {
    if (!layer.visible || layer.opacity <= 0) continue;
    const opacityAttr = layer.opacity < 0.999 ? ` opacity="${layer.opacity.toFixed(3)}"` : '';
    const blendAttr = layer.blendMode !== 'normal' ? ` style="mix-blend-mode:${layer.blendMode}"` : '';

    let elem = '';
    if (layer.type === 'fill') {
      const panelBounds =
        layer.targetPanel === 'all'
          ? { x: 0, y: 0, w: CANVAS_SIZE, h: CANVAS_SIZE }
          : uvSpec.panels[layer.targetPanel]?.bounds;
      if (!panelBounds) continue;
      const fill = makeFillAttr(layer.id, layer.fill, panelBounds.x, panelBounds.y, panelBounds.w, panelBounds.h);
      elem = `<rect x="${panelBounds.x}" y="${panelBounds.y}" width="${panelBounds.w}" height="${panelBounds.h}" fill="${fill}"${opacityAttr}${blendAttr}/>`;
    } else if (layer.type === 'path' || layer.type === 'shape') {
      const data = layer.type === 'path'
        ? { nodes: layer.nodes, closed: layer.closed }
        : shapeToBezierNodes(layer);
      const b = getPathBounds(data.nodes, data.closed);
      const d = bezierNodesToSvgD(data.nodes, data.closed);
      const fill = data.closed ? makeFillAttr(layer.id, layer.fill, b.x, b.y, b.w, b.h) : 'none';
      const stroke = layer.stroke.enabled
        ? ` stroke="${layer.stroke.color}" stroke-width="${layer.stroke.width}" stroke-linecap="${layer.stroke.lineCap}" stroke-linejoin="${layer.stroke.lineJoin}"`
        : '';
      const dash = layer.stroke.enabled && layer.stroke.dash.length
        ? ` stroke-dasharray="${layer.stroke.dash.join(' ')}"`
        : '';
      elem = `<path d="${d}" fill="${fill}"${stroke}${dash}${opacityAttr}${blendAttr}/>`;
    } else if (layer.type === 'text') {
      const t = layer.transform;
      const deg = (t.rotation * 180) / Math.PI;
      const fill = makeFillAttr(layer.id, layer.fill, t.x - t.width / 2, t.y - t.height / 2, t.width, t.height);
      const stroke = layer.stroke.enabled
        ? ` stroke="${layer.stroke.color}" stroke-width="${layer.stroke.width}" paint-order="stroke"`
        : '';
      const anchor = layer.textAlign === 'left' ? 'start' : layer.textAlign === 'right' ? 'end' : 'middle';
      const content = esc(layer.uppercase ? layer.text.toUpperCase() : layer.text);
      elem = `<text x="${t.x.toFixed(1)}" y="${t.y.toFixed(1)}" font-family="${esc(layer.fontFamily)}, sans-serif" font-weight="${layer.fontWeight}" font-size="${layer.fontSize}" text-anchor="${anchor}" dominant-baseline="central" fill="${fill}"${stroke} transform="rotate(${deg.toFixed(2)} ${t.x.toFixed(1)} ${t.y.toFixed(1)})"${opacityAttr}${blendAttr}>${content}</text>`;
    } else if (layer.type === 'svg') {
      const t = layer.transform;
      const deg = (t.rotation * 180) / Math.PI;
      const markup = layer.tintEnabled ? recolorSvgMarkup(layer.markup, layer.tintColor) : layer.markup;
      const encoded = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(markup)}`;
      elem = `<image href="${encoded}" x="${(t.x - t.width / 2).toFixed(1)}" y="${(t.y - t.height / 2).toFixed(1)}" width="${t.width.toFixed(1)}" height="${t.height.toFixed(1)}" transform="rotate(${deg.toFixed(2)} ${t.x.toFixed(1)} ${t.y.toFixed(1)})"${opacityAttr}${blendAttr}/>`;
    } else if (layer.type === 'paint') {
      const buf = store.get(layer.bufferKey);
      if (buf) {
        elem = `<image href="${buf.toDataURL('image/png')}" x="0" y="0" width="${CANVAS_SIZE}" height="${CANVAS_SIZE}"${opacityAttr}${blendAttr}/>`;
      }
    } else if (layer.type === 'image') {
      const t = layer.transform;
      const deg = (t.rotation * 180) / Math.PI;
      elem = `<image href="${(layer as ImageLayer).src}" x="${(t.x - t.width / 2).toFixed(1)}" y="${(t.y - t.height / 2).toFixed(1)}" width="${t.width.toFixed(1)}" height="${t.height.toFixed(1)}" transform="rotate(${deg.toFixed(2)} ${t.x.toFixed(1)} ${t.y.toFixed(1)})"${opacityAttr}${blendAttr}/>`;
    }

    if (!elem) continue;
    body.push(elem);

    // Emit mirrored SVG twin(s) when layer.mirror is enabled
    if (layer.mirror && layer.mirror !== 'off') {
      if (layer.type === 'fill' && layer.mirror === 'paired' && layer.targetPanel !== 'all') {
        const partner = PAIRED_PANELS[layer.targetPanel];
        const pb = partner ? uvSpec.panels[partner]?.bounds : undefined;
        if (pb) {
          const fill = makeFillAttr(`${layer.id}_m`, layer.fill, pb.x, pb.y, pb.w, pb.h);
          body.push(`<rect x="${pb.x}" y="${pb.y}" width="${pb.w}" height="${pb.h}" fill="${fill}"${opacityAttr}${blendAttr}/>`);
        }
      } else {
        const ref = getLayerReferencePoint(layer, uvSpec);
        if (ref) {
          const xforms = resolveMirrorTransforms(uvSpec, ref.x, ref.y, layer.mirror);
          for (const xf of xforms) {
            body.push(
              `<g transform="translate(${xf.tx.toFixed(2)} ${xf.ty.toFixed(2)}) scale(${xf.sx.toFixed(4)} ${xf.sy.toFixed(4)})">${elem}</g>`
            );
          }
        }
      }
    }
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${CANVAS_SIZE} ${CANVAS_SIZE}" width="${CANVAS_SIZE}" height="${CANVAS_SIZE}">
  <defs>${defs.join('')}</defs>
  ${body.join('\n  ')}
</svg>`;
}
