import { CANVAS_SIZE, RASTER_BUFFER_SIZE } from '../types/studio';
import type { BrushSettings, GarmentUVSpec, MirrorMode } from '../types/studio';
import { mirrorPoints } from './mirror';

/**
 * Manages offscreen raster canvases for Paint Layers and non-destructive Layer Masks.
 * Kept outside React state for fast 60fps brush strokes and minimal re-renders.
 */
export class RasterBufferStore {
  private buffers = new Map<string, HTMLCanvasElement>();

  private createCanvas(fillColor?: string): HTMLCanvasElement {
    const c = document.createElement('canvas');
    c.width = RASTER_BUFFER_SIZE;
    c.height = RASTER_BUFFER_SIZE;
    if (fillColor) {
      const ctx = c.getContext('2d')!;
      ctx.fillStyle = fillColor;
      ctx.fillRect(0, 0, c.width, c.height);
    }
    return c;
  }

  getOrCreate(key: string, fillColor?: string): HTMLCanvasElement {
    let c = this.buffers.get(key);
    if (!c) {
      c = this.createCanvas(fillColor);
      this.buffers.set(key, c);
    }
    return c;
  }

  get(key: string): HTMLCanvasElement | undefined {
    return this.buffers.get(key);
  }

  has(key: string): boolean {
    return this.buffers.has(key);
  }

  cloneBuffer(sourceKey: string, newKey: string): HTMLCanvasElement {
    const src = this.getOrCreate(sourceKey);
    const dst = this.createCanvas();
    dst.getContext('2d')!.drawImage(src, 0, 0);
    this.buffers.set(newKey, dst);
    return dst;
  }

  snapshotBuffer(key: string): HTMLCanvasElement | null {
    const src = this.buffers.get(key);
    if (!src) return null;
    const copy = this.createCanvas();
    copy.getContext('2d')!.drawImage(src, 0, 0);
    return copy;
  }

  restoreBuffer(key: string, snapshot: HTMLCanvasElement): void {
    const dst = this.getOrCreate(key);
    const ctx = dst.getContext('2d')!;
    ctx.clearRect(0, 0, dst.width, dst.height);
    ctx.drawImage(snapshot, 0, 0);
  }

  clear(key: string, fillColor?: string): void {
    const c = this.getOrCreate(key);
    const ctx = c.getContext('2d')!;
    ctx.clearRect(0, 0, c.width, c.height);
    if (fillColor) {
      ctx.fillStyle = fillColor;
      ctx.fillRect(0, 0, c.width, c.height);
    }
  }

  serialize(keys: string[]): Record<string, string> {
    const out: Record<string, string> = {};
    for (const k of keys) {
      const c = this.buffers.get(k);
      if (c) out[k] = c.toDataURL('image/png');
    }
    return out;
  }

  async loadFromDataUrls(data: Record<string, string>): Promise<void> {
    await Promise.all(
      Object.entries(data).map(
        ([k, url]) =>
          new Promise<void>((resolve) => {
            const img = new Image();
            img.onload = () => {
              const c = this.getOrCreate(k);
              const ctx = c.getContext('2d')!;
              ctx.clearRect(0, 0, c.width, c.height);
              ctx.drawImage(img, 0, 0, c.width, c.height);
              resolve();
            };
            img.onerror = () => resolve();
            img.src = url;
          })
      )
    );
  }
}

export interface StrokeDabParams {
  x0: number; // canonical [0..2048]
  y0: number;
  x1: number;
  y1: number;
  brush: BrushSettings;
  isEraser: boolean;
  isMaskTarget: boolean;
  uvSpec: GarmentUVSpec;
  mirrorMode?: MirrorMode;
}

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  const full = clean.length === 3 ? clean.split('').map((ch) => ch + ch).join('') : clean.padEnd(6, '0');
  const num = parseInt(full, 16);
  return [(num >> 16) & 255, (num >> 8) & 255, num & 255];
}

function stampSingleDab(
  ctx: CanvasRenderingContext2D,
  bx: number, // buffer coords [0..1024]
  by: number,
  radius: number,
  r: number,
  g: number,
  b: number,
  alpha: number,
  hardness: number,
  erase: boolean
): void {
  ctx.save();
  ctx.globalCompositeOperation = erase ? 'destination-out' : 'source-over';
  const inner = Math.max(0, Math.min(0.98, hardness * 0.96)) * radius;
  const grad = ctx.createRadialGradient(bx, by, inner, bx, by, Math.max(0.5, radius));
  if (erase) {
    grad.addColorStop(0, `rgba(0,0,0,${alpha})`);
    grad.addColorStop(1, 'rgba(0,0,0,0)');
  } else {
    grad.addColorStop(0, `rgba(${r},${g},${b},${alpha})`);
    grad.addColorStop(1, `rgba(${r},${g},${b},0)`);
  }
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.arc(bx, by, radius, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

/** Stamps a smooth interpolated stroke segment into a raster buffer (with optional mirror mode / panel symmetry). */
export function stampBrushStroke(canvas: HTMLCanvasElement, params: StrokeDabParams): void {
  const { x0, y0, x1, y1, brush, isEraser, isMaskTarget, uvSpec, mirrorMode } = params;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const scale = canvas.width / CANVAS_SIZE;
  const radius = Math.max(1, (brush.size * scale) / 2);
  const step = Math.max(1, brush.size * scale * Math.max(0.05, brush.spacing));
  const dist = Math.hypot((x1 - x0) * scale, (y1 - y0) * scale);
  const count = Math.max(1, Math.ceil(dist / step));

  let colorHex = brush.color;
  let eraseMode = isEraser;
  if (isMaskTarget) {
    // On a mask buffer: opaque white reveals (source-over), black or eraser hides (destination-out).
    const hide = isEraser || brush.maskPaintValue === 'black';
    colorHex = '#ffffff';
    eraseMode = hide;
  }
  const [r, g, b] = hexToRgb(colorHex);
  const dabAlpha = Math.max(0.02, Math.min(1, brush.opacity * brush.flow));
  const effectiveMode: MirrorMode =
    mirrorMode && mirrorMode !== 'off' ? mirrorMode : brush.symmetryX ? 'panel-x' : 'off';

  for (let i = 0; i <= count; i++) {
    const t = count === 0 ? 1 : i / count;
    let cx = x0 + (x1 - x0) * t;
    let cy = y0 + (y1 - y0) * t;

    if (brush.scatter > 0) {
      const jitter = brush.size * brush.scatter * 0.7;
      cx += (Math.random() - 0.5) * jitter;
      cy += (Math.random() - 0.5) * jitter;
    }

    stampSingleDab(ctx, cx * scale, cy * scale, radius, r, g, b, dabAlpha, brush.hardness, eraseMode);

    if (effectiveMode !== 'off') {
      const pts = mirrorPoints(uvSpec, cx, cy, effectiveMode);
      for (const mp of pts) {
        if (Math.hypot(mp.x - cx, mp.y - cy) > 0.5) {
          stampSingleDab(ctx, mp.x * scale, mp.y * scale, radius, r, g, b, dabAlpha, brush.hardness, eraseMode);
        }
      }
    }
  }
}

/** Flood-fills a paint layer buffer inside the clicked UV panel (or whole canvas). */
export function fillPaintBuffer(
  canvas: HTMLCanvasElement,
  color: string,
  bounds?: { x: number; y: number; w: number; h: number }
): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const scale = canvas.width / CANVAS_SIZE;
  ctx.fillStyle = color;
  if (bounds) {
    ctx.fillRect(bounds.x * scale, bounds.y * scale, bounds.w * scale, bounds.h * scale);
  } else {
    ctx.fillRect(0, 0, canvas.width, canvas.height);
  }
}
