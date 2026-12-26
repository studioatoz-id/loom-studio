import { CANVAS_SIZE } from '../types/studio';
import type { CollarStyle, GarmentType, GarmentUVSpec, PanelId, UVPanelPolygon } from '../types/studio';

/**
 * Shared geometric proportions so the 3D garment mesh and 2D UV pattern overlay
 * remain perfectly synchronized (zero stretching, seam-accurate guides).
 */
export interface GarmentMetrics {
  halfWidthHem: number;
  halfWidthWaist: number;
  halfWidthChest: number;
  halfWidthShoulder: number;
  torsoHeight: number;
  frontDepthChest: number;
  frontDepthHem: number;
  backDepthChest: number;
  backDepthHem: number;
  neckHalfFraction: number; // fraction of shoulder width [0..1]
  shoulderDrop: number; // vertical drop from neck side to shoulder tip
  hemCurve: number; // curved athletic tail drop at center
  sleeveLength: number; // 0 for tank top
  sleeveAngleDeg: number; // droop from horizontal
  sleeveRadiusTopY: number;
  sleeveRadiusTopZ: number;
  sleeveRadiusEnd: number;
  collarThickness: number;
  hasSleeves: boolean;
  isLongSleeve: boolean;
}

export const GARMENT_METRICS: Record<GarmentType, GarmentMetrics> = {
  'soccer-jersey': {
    halfWidthHem: 0.208,
    halfWidthWaist: 0.192,
    halfWidthChest: 0.226,
    halfWidthShoulder: 0.226,
    torsoHeight: 0.70,
    frontDepthChest: 0.146,
    frontDepthHem: 0.124,
    backDepthChest: 0.156,
    backDepthHem: 0.130,
    neckHalfFraction: 0.38,
    shoulderDrop: 0.036,
    hemCurve: 0.016,
    sleeveLength: 0.235,
    sleeveAngleDeg: 54,
    sleeveRadiusTopY: 0.106,
    sleeveRadiusTopZ: 0.094,
    sleeveRadiusEnd: 0.074,
    collarThickness: 0.012,
    hasSleeves: true,
    isLongSleeve: false,
  },
  'crew-tshirt': {
    halfWidthHem: 0.228,
    halfWidthWaist: 0.220,
    halfWidthChest: 0.238,
    halfWidthShoulder: 0.234,
    torsoHeight: 0.71,
    frontDepthChest: 0.150,
    frontDepthHem: 0.130,
    backDepthChest: 0.160,
    backDepthHem: 0.134,
    neckHalfFraction: 0.36,
    shoulderDrop: 0.034,
    hemCurve: 0.004,
    sleeveLength: 0.255,
    sleeveAngleDeg: 54,
    sleeveRadiusTopY: 0.110,
    sleeveRadiusTopZ: 0.098,
    sleeveRadiusEnd: 0.082,
    collarThickness: 0.015,
    hasSleeves: true,
    isLongSleeve: false,
  },
  'long-sleeve': {
    halfWidthHem: 0.212,
    halfWidthWaist: 0.196,
    halfWidthChest: 0.230,
    halfWidthShoulder: 0.228,
    torsoHeight: 0.70,
    frontDepthChest: 0.148,
    frontDepthHem: 0.126,
    backDepthChest: 0.158,
    backDepthHem: 0.132,
    neckHalfFraction: 0.38,
    shoulderDrop: 0.036,
    hemCurve: 0.014,
    sleeveLength: 0.54,
    sleeveAngleDeg: 66,
    sleeveRadiusTopY: 0.106,
    sleeveRadiusTopZ: 0.094,
    sleeveRadiusEnd: 0.052,
    collarThickness: 0.013,
    hasSleeves: true,
    isLongSleeve: true,
  },
  'tank-top': {
    halfWidthHem: 0.210,
    halfWidthWaist: 0.196,
    halfWidthChest: 0.226,
    halfWidthShoulder: 0.186,
    torsoHeight: 0.71,
    frontDepthChest: 0.144,
    frontDepthHem: 0.124,
    backDepthChest: 0.154,
    backDepthHem: 0.130,
    neckHalfFraction: 0.54,
    shoulderDrop: 0.016,
    hemCurve: 0.008,
    sleeveLength: 0,
    sleeveAngleDeg: 0,
    sleeveRadiusTopY: 0.115,
    sleeveRadiusTopZ: 0.080,
    sleeveRadiusEnd: 0,
    collarThickness: 0.011,
    hasSleeves: false,
    isLongSleeve: false,
  },
};

export const UV_RECTS = {
  front: { x: 96, y: 96, w: 896, h: 1088 },
  back: { x: 1056, y: 96, w: 896, h: 1088 },
  leftSleeveShort: { x: 96, y: 1320, w: 688, h: 448 },
  rightSleeveShort: { x: 840, y: 1320, w: 688, h: 448 },
  leftSleeveLong: { x: 140, y: 1272, w: 580, h: 684 },
  rightSleeveLong: { x: 890, y: 1272, w: 580, h: 684 },
  collar: { x: 1584, y: 1320, w: 384, h: 148 },
  cuffs: { x: 1584, y: 1540, w: 384, h: 168 },
};

/** Evaluates torso half-width fraction relative to max chest width at height t in [0..1] (0=hem, 1=shoulder). */
export function torsoHalfWidthAt(metrics: GarmentMetrics, t: number): number {
  const maxW = Math.max(metrics.halfWidthHem, metrics.halfWidthChest, metrics.halfWidthShoulder);
  let w: number;
  if (t < 0.34) {
    const k = t / 0.34;
    const smooth = k * k * (3 - 2 * k);
    w = metrics.halfWidthHem + (metrics.halfWidthWaist - metrics.halfWidthHem) * smooth;
  } else if (t < 0.62) {
    const k = (t - 0.34) / 0.28;
    const smooth = k * k * (3 - 2 * k);
    w = metrics.halfWidthWaist + (metrics.halfWidthChest - metrics.halfWidthWaist) * smooth;
  } else {
    const k = (t - 0.62) / 0.38;
    if (!metrics.hasSleeves) {
      // Deep athletic armhole scoop for tank top
      const scoop = Math.sin(Math.min(1, k * 1.15) * Math.PI * 0.5);
      w = metrics.halfWidthChest - (metrics.halfWidthChest - metrics.halfWidthShoulder) * Math.pow(scoop, 0.72);
    } else {
      const smooth = Math.pow(k, 1.35);
      w = metrics.halfWidthChest + (metrics.halfWidthShoulder - metrics.halfWidthChest) * smooth;
    }
  }
  return w / maxW;
}

/** Evaluates neckline vertical drop in normalized [0..1] height units for normalized x sn in [-1..1]. */
export function neckDropFraction(
  sn: number,
  isFront: boolean,
  collar: CollarStyle,
  neckHalf: number
): number {
  const a = Math.abs(sn);
  if (a >= neckHalf) return 0;
  const r = a / neckHalf;
  if (!isFront) {
    return 0.036 * Math.pow(Math.max(0, 1 - r * r), 0.72);
  }
  if (collar === 'v-neck') {
    return 0.215 * (1 - r);
  }
  if (collar === 'mandarin') {
    return 0.088 * Math.pow(Math.max(0, 1 - r * r), 0.65);
  }
  return 0.128 * Math.pow(Math.max(0, 1 - r * r), 0.76);
}

/** Builds a clean torso silhouette polygon matching exact 3D UV projection. */
function buildTorsoOutline(
  rect: { x: number; y: number; w: number; h: number },
  metrics: GarmentMetrics,
  collar: CollarStyle,
  isFront: boolean
): Array<{ x: number; y: number }> {
  const pts: Array<{ x: number; y: number }> = [];
  const neckHalf = metrics.neckHalfFraction * (metrics.halfWidthShoulder / Math.max(metrics.halfWidthHem, metrics.halfWidthChest));
  const cx = rect.x + rect.w * 0.5;
  const halfRectW = rect.w * 0.49;

  // Top shoulder + neckline left-to-right
  const topSteps = 36;
  for (let i = 0; i <= topSteps; i++) {
    const sn = -1 + (2 * i) / topSteps;
    const hwTop = torsoHalfWidthAt(metrics, 1);
    const xNorm = sn * hwTop;
    const shoulderSlopeFrac =
      Math.abs(sn) > neckHalf
        ? ((Math.abs(sn) - neckHalf) / (1 - neckHalf)) * (metrics.shoulderDrop / metrics.torsoHeight)
        : 0;
    const neckD = neckDropFraction(sn, isFront, collar, neckHalf);
    const yTop = rect.y + (shoulderSlopeFrac + neckD) * rect.h;
    pts.push({ x: cx + xNorm * halfRectW, y: yTop });
  }

  // Right edge top-to-bottom
  const sideSteps = 20;
  for (let i = 1; i <= sideSteps; i++) {
    const t = 1 - i / sideSteps;
    const hw = torsoHalfWidthAt(metrics, t);
    const hemExtra = i === sideSteps ? 0 : 0;
    pts.push({ x: cx + hw * halfRectW, y: rect.y + (1 - t) * rect.h + hemExtra });
  }

  // Bottom hem right-to-left (subtle athletic curved tail)
  const hemSteps = 18;
  const hemHW = torsoHalfWidthAt(metrics, 0);
  for (let i = 1; i < hemSteps; i++) {
    const sn = 1 - (2 * i) / hemSteps;
    const curveFrac = (metrics.hemCurve / metrics.torsoHeight) * (1 - sn * sn);
    pts.push({
      x: cx + sn * hemHW * halfRectW,
      y: rect.y + rect.h * (0.985 + curveFrac * 0.5),
    });
  }

  // Left edge bottom-to-top
  for (let i = 0; i < sideSteps; i++) {
    const t = i / sideSteps;
    const hw = torsoHalfWidthAt(metrics, t);
    pts.push({ x: cx - hw * halfRectW, y: rect.y + (1 - t) * rect.h });
  }

  return pts;
}

function buildSleeveOutline(
  rect: { x: number; y: number; w: number; h: number },
  taper: number
): Array<{ x: number; y: number }> {
  const pts: Array<{ x: number; y: number }> = [];
  const topSteps = 24;
  // Bell-curve sleeve cap matching cylindrical attachment to armhole
  for (let i = 0; i <= topSteps; i++) {
    const s = i / topSteps;
    const cap = 0.22 * (1 - Math.cos(s * Math.PI * 2)) * 0.5;
    pts.push({ x: rect.x + s * rect.w, y: rect.y + (0.22 - cap) * rect.h });
  }
  const inset = rect.w * (1 - taper) * 0.5;
  pts.push({ x: rect.x + rect.w - inset, y: rect.y + rect.h });
  pts.push({ x: rect.x + inset, y: rect.y + rect.h });
  return pts;
}

function buildStripOutline(rect: { x: number; y: number; w: number; h: number }): Array<{ x: number; y: number }> {
  return [
    { x: rect.x, y: rect.y },
    { x: rect.x + rect.w, y: rect.y },
    { x: rect.x + rect.w, y: rect.y + rect.h },
    { x: rect.x, y: rect.y + rect.h },
  ];
}

export function getGarmentUVSpec(garment: GarmentType, collar: CollarStyle): GarmentUVSpec {
  const metrics = GARMENT_METRICS[garment];
  const sleeveLRect = metrics.isLongSleeve ? UV_RECTS.leftSleeveLong : UV_RECTS.leftSleeveShort;
  const sleeveRRect = metrics.isLongSleeve ? UV_RECTS.rightSleeveLong : UV_RECTS.rightSleeveShort;
  const sleeveTaper = metrics.isLongSleeve ? 0.62 : 0.84;

  const frontPanel: UVPanelPolygon = {
    id: 'front',
    label: 'FRONT PANEL',
    shortLabel: 'Front',
    bounds: { ...UV_RECTS.front },
    outline: buildTorsoOutline(UV_RECTS.front, metrics, collar, true),
    centerX: UV_RECTS.front.x + UV_RECTS.front.w / 2,
    centerY: UV_RECTS.front.y + UV_RECTS.front.h / 2,
  };

  const backPanel: UVPanelPolygon = {
    id: 'back',
    label: 'BACK PANEL',
    shortLabel: 'Back',
    bounds: { ...UV_RECTS.back },
    outline: buildTorsoOutline(UV_RECTS.back, metrics, collar, false),
    centerX: UV_RECTS.back.x + UV_RECTS.back.w / 2,
    centerY: UV_RECTS.back.y + UV_RECTS.back.h / 2,
  };

  const leftSleevePanel: UVPanelPolygon = {
    id: 'leftSleeve',
    label: metrics.hasSleeves ? 'LEFT SLEEVE' : 'NO SLEEVE (L)',
    shortLabel: 'L Sleeve',
    bounds: { ...sleeveLRect },
    outline: metrics.hasSleeves ? buildSleeveOutline(sleeveLRect, sleeveTaper) : [],
    centerX: sleeveLRect.x + sleeveLRect.w / 2,
    centerY: sleeveLRect.y + sleeveLRect.h * 0.56,
  };

  const rightSleevePanel: UVPanelPolygon = {
    id: 'rightSleeve',
    label: metrics.hasSleeves ? 'RIGHT SLEEVE' : 'NO SLEEVE (R)',
    shortLabel: 'R Sleeve',
    bounds: { ...sleeveRRect },
    outline: metrics.hasSleeves ? buildSleeveOutline(sleeveRRect, sleeveTaper) : [],
    centerX: sleeveRRect.x + sleeveRRect.w / 2,
    centerY: sleeveRRect.y + sleeveRRect.h * 0.56,
  };

  const collarPanel: UVPanelPolygon = {
    id: 'collar',
    label: 'COLLAR RIB',
    shortLabel: 'Collar',
    bounds: { ...UV_RECTS.collar },
    outline: buildStripOutline(UV_RECTS.collar),
    centerX: UV_RECTS.collar.x + UV_RECTS.collar.w / 2,
    centerY: UV_RECTS.collar.y + UV_RECTS.collar.h / 2,
  };

  const cuffsPanel: UVPanelPolygon = {
    id: 'cuffs',
    label: metrics.hasSleeves ? 'CUFFS TRIM' : 'ARM TRIM',
    shortLabel: 'Cuffs',
    bounds: { ...UV_RECTS.cuffs },
    outline: buildStripOutline(UV_RECTS.cuffs),
    centerX: UV_RECTS.cuffs.x + UV_RECTS.cuffs.w / 2,
    centerY: UV_RECTS.cuffs.y + UV_RECTS.cuffs.h / 2,
  };

  return {
    garment,
    size: CANVAS_SIZE,
    panels: {
      front: frontPanel,
      back: backPanel,
      leftSleeve: leftSleevePanel,
      rightSleeve: rightSleevePanel,
      collar: collarPanel,
      cuffs: cuffsPanel,
    },
  };
}

/** Finds which UV panel contains a canonical coordinate (x, y) for symmetry or smart hints. */
export function findPanelAt(spec: GarmentUVSpec, x: number, y: number): PanelId | null {
  const order: PanelId[] = ['front', 'back', 'leftSleeve', 'rightSleeve', 'collar', 'cuffs'];
  for (const id of order) {
    const p = spec.panels[id];
    if (p.outline.length === 0) continue;
    if (x >= p.bounds.x && x <= p.bounds.x + p.bounds.w && y >= p.bounds.y && y <= p.bounds.y + p.bounds.h) {
      return id;
    }
  }
  return null;
}

/** Returns canonical X coordinate mirrored across the panel centerline containing (x, y). */
export function mirrorXInPanel(spec: GarmentUVSpec, x: number, y: number): number | null {
  const panelId = findPanelAt(spec, x, y);
  if (!panelId) return null;
  const panel = spec.panels[panelId];
  return panel.centerX * 2 - x;
}
