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
  skirtStartY?: number; // world Y below which skirt/robe flares freely without shrink-wrapping inward
  skirtFlareWidth?: number; // extra half-width flare at hem
  skirtFlareDepth?: number; // extra front/back Z depth flare at hem
  skirtPleats?: number; // number of soft circumferential skirt pleats
  sleeveFlare?: number; // extra cuff flare for wide bell/kimono sleeves
  sleevePuff?: number; // puffed shoulder cap for princess dress
  collarHeightScale?: number; // tall collars (e.g. akatsuki-robe, shino-jacket)
  collarFlareOut?: number; // outward flare at top rim of tall collars / folded polo collar
  hasPlacket?: boolean;
  hasHood?: boolean;
  hasCape?: boolean;
}

export const GARMENT_METRICS: Record<GarmentType, GarmentMetrics> = {
  'soccer-jersey': {
    halfWidthHem: 0.196,
    halfWidthWaist: 0.180,
    halfWidthChest: 0.208,
    halfWidthShoulder: 0.202,
    torsoHeight: 0.68,
    frontDepthChest: 0.126,
    frontDepthHem: 0.118,
    backDepthChest: 0.132,
    backDepthHem: 0.122,
    neckHalfFraction: 0.37,
    shoulderDrop: 0.046,
    hemCurve: 0.014,
    sleeveLength: 0.235,
    sleeveAngleDeg: 54,
    sleeveRadiusTopY: 0.088,
    sleeveRadiusTopZ: 0.082,
    sleeveRadiusEnd: 0.068,
    collarThickness: 0.011,
    hasSleeves: true,
    isLongSleeve: false,
  },
  'crew-tshirt': {
    halfWidthHem: 0.214,
    halfWidthWaist: 0.206,
    halfWidthChest: 0.220,
    halfWidthShoulder: 0.212,
    torsoHeight: 0.69,
    frontDepthChest: 0.132,
    frontDepthHem: 0.124,
    backDepthChest: 0.138,
    backDepthHem: 0.126,
    neckHalfFraction: 0.36,
    shoulderDrop: 0.044,
    hemCurve: 0.004,
    sleeveLength: 0.250,
    sleeveAngleDeg: 54,
    sleeveRadiusTopY: 0.092,
    sleeveRadiusTopZ: 0.086,
    sleeveRadiusEnd: 0.074,
    collarThickness: 0.013,
    hasSleeves: true,
    isLongSleeve: false,
  },
  'polo-shirt': {
    halfWidthHem: 0.200,
    halfWidthWaist: 0.186,
    halfWidthChest: 0.210,
    halfWidthShoulder: 0.204,
    torsoHeight: 0.69,
    frontDepthChest: 0.128,
    frontDepthHem: 0.120,
    backDepthChest: 0.134,
    backDepthHem: 0.124,
    neckHalfFraction: 0.37,
    shoulderDrop: 0.044,
    hemCurve: 0.008,
    sleeveLength: 0.240,
    sleeveAngleDeg: 54,
    sleeveRadiusTopY: 0.088,
    sleeveRadiusTopZ: 0.082,
    sleeveRadiusEnd: 0.068,
    collarThickness: 0.012,
    hasSleeves: true,
    isLongSleeve: false,
    collarHeightScale: 1.5,
    collarFlareOut: 0.018,
    hasPlacket: true,
  },
  'long-sleeve': {
    halfWidthHem: 0.200,
    halfWidthWaist: 0.184,
    halfWidthChest: 0.212,
    halfWidthShoulder: 0.206,
    torsoHeight: 0.68,
    frontDepthChest: 0.128,
    frontDepthHem: 0.120,
    backDepthChest: 0.134,
    backDepthHem: 0.124,
    neckHalfFraction: 0.37,
    shoulderDrop: 0.046,
    hemCurve: 0.014,
    sleeveLength: 0.54,
    sleeveAngleDeg: 66,
    sleeveRadiusTopY: 0.088,
    sleeveRadiusTopZ: 0.082,
    sleeveRadiusEnd: 0.056,
    collarThickness: 0.012,
    hasSleeves: true,
    isLongSleeve: true,
  },
  'tank-top': {
    halfWidthHem: 0.198,
    halfWidthWaist: 0.184,
    halfWidthChest: 0.208,
    halfWidthShoulder: 0.172,
    torsoHeight: 0.69,
    frontDepthChest: 0.126,
    frontDepthHem: 0.118,
    backDepthChest: 0.132,
    backDepthHem: 0.122,
    neckHalfFraction: 0.52,
    shoulderDrop: 0.022,
    hemCurve: 0.008,
    sleeveLength: 0,
    sleeveAngleDeg: 0,
    sleeveRadiusTopY: 0.096,
    sleeveRadiusTopZ: 0.072,
    sleeveRadiusEnd: 0,
    collarThickness: 0.010,
    hasSleeves: false,
    isLongSleeve: false,
  },
  'gamis': {
    halfWidthHem: 0.38,
    halfWidthWaist: 0.205,
    halfWidthChest: 0.218,
    halfWidthShoulder: 0.206,
    torsoHeight: 1.34,
    frontDepthChest: 0.132,
    frontDepthHem: 0.26,
    backDepthChest: 0.136,
    backDepthHem: 0.27,
    neckHalfFraction: 0.37,
    shoulderDrop: 0.044,
    hemCurve: 0.012,
    sleeveLength: 0.54,
    sleeveAngleDeg: 66,
    sleeveRadiusTopY: 0.090,
    sleeveRadiusTopZ: 0.086,
    sleeveRadiusEnd: 0.072,
    collarThickness: 0.012,
    hasSleeves: true,
    isLongSleeve: true,
    skirtStartY: 1.08,
    skirtFlareWidth: 0.18,
    skirtFlareDepth: 0.13,
    skirtPleats: 8,
    sleeveFlare: 0.022,
  },
  'dress': {
    halfWidthHem: 0.33,
    halfWidthWaist: 0.174,
    halfWidthChest: 0.204,
    halfWidthShoulder: 0.196,
    torsoHeight: 0.94,
    frontDepthChest: 0.128,
    frontDepthHem: 0.22,
    backDepthChest: 0.132,
    backDepthHem: 0.23,
    neckHalfFraction: 0.38,
    shoulderDrop: 0.040,
    hemCurve: 0.010,
    sleeveLength: 0.16,
    sleeveAngleDeg: 54,
    sleeveRadiusTopY: 0.084,
    sleeveRadiusTopZ: 0.080,
    sleeveRadiusEnd: 0.064,
    collarThickness: 0.010,
    hasSleeves: true,
    isLongSleeve: false,
    skirtStartY: 1.08,
    skirtFlareWidth: 0.14,
    skirtFlareDepth: 0.10,
    skirtPleats: 8,
  },
  'princess-dress': {
    halfWidthHem: 0.54,
    halfWidthWaist: 0.168,
    halfWidthChest: 0.202,
    halfWidthShoulder: 0.196,
    torsoHeight: 1.36,
    frontDepthChest: 0.128,
    frontDepthHem: 0.44,
    backDepthChest: 0.132,
    backDepthHem: 0.48,
    neckHalfFraction: 0.40,
    shoulderDrop: 0.038,
    hemCurve: 0.016,
    sleeveLength: 0.20,
    sleeveAngleDeg: 54,
    sleeveRadiusTopY: 0.098,
    sleeveRadiusTopZ: 0.094,
    sleeveRadiusEnd: 0.066,
    collarThickness: 0.011,
    hasSleeves: true,
    isLongSleeve: false,
    skirtStartY: 1.08,
    skirtFlareWidth: 0.36,
    skirtFlareDepth: 0.34,
    skirtPleats: 12,
    sleevePuff: 0.032,
  },
  'doom-robe': {
    halfWidthHem: 0.34,
    halfWidthWaist: 0.202,
    halfWidthChest: 0.218,
    halfWidthShoulder: 0.210,
    torsoHeight: 1.08,
    frontDepthChest: 0.134,
    frontDepthHem: 0.23,
    backDepthChest: 0.140,
    backDepthHem: 0.24,
    neckHalfFraction: 0.37,
    shoulderDrop: 0.044,
    hemCurve: 0.010,
    sleeveLength: 0.54,
    sleeveAngleDeg: 66,
    sleeveRadiusTopY: 0.092,
    sleeveRadiusTopZ: 0.088,
    sleeveRadiusEnd: 0.064,
    collarThickness: 0.013,
    hasSleeves: true,
    isLongSleeve: true,
    skirtStartY: 1.02,
    skirtFlareWidth: 0.13,
    skirtFlareDepth: 0.10,
    skirtPleats: 6,
    hasHood: true,
    hasCape: true,
  },
  'f4-jacket': {
    halfWidthHem: 0.200,
    halfWidthWaist: 0.186,
    halfWidthChest: 0.214,
    halfWidthShoulder: 0.208,
    torsoHeight: 0.67,
    frontDepthChest: 0.132,
    frontDepthHem: 0.122,
    backDepthChest: 0.136,
    backDepthHem: 0.126,
    neckHalfFraction: 0.36,
    shoulderDrop: 0.042,
    hemCurve: 0.004,
    sleeveLength: 0.54,
    sleeveAngleDeg: 66,
    sleeveRadiusTopY: 0.090,
    sleeveRadiusTopZ: 0.085,
    sleeveRadiusEnd: 0.056,
    collarThickness: 0.013,
    hasSleeves: true,
    isLongSleeve: true,
    collarHeightScale: 1.9,
    hasPlacket: true,
  },
  'mha-jacket': {
    halfWidthHem: 0.206,
    halfWidthWaist: 0.194,
    halfWidthChest: 0.218,
    halfWidthShoulder: 0.210,
    torsoHeight: 0.68,
    frontDepthChest: 0.134,
    frontDepthHem: 0.126,
    backDepthChest: 0.138,
    backDepthHem: 0.128,
    neckHalfFraction: 0.36,
    shoulderDrop: 0.042,
    hemCurve: 0.004,
    sleeveLength: 0.54,
    sleeveAngleDeg: 66,
    sleeveRadiusTopY: 0.092,
    sleeveRadiusTopZ: 0.086,
    sleeveRadiusEnd: 0.058,
    collarThickness: 0.013,
    hasSleeves: true,
    isLongSleeve: true,
    collarHeightScale: 2.0,
    hasPlacket: true,
  },
  'akatsuki-robe': {
    halfWidthHem: 0.36,
    halfWidthWaist: 0.214,
    halfWidthChest: 0.222,
    halfWidthShoulder: 0.212,
    torsoHeight: 1.24,
    frontDepthChest: 0.136,
    frontDepthHem: 0.25,
    backDepthChest: 0.142,
    backDepthHem: 0.26,
    neckHalfFraction: 0.37,
    shoulderDrop: 0.044,
    hemCurve: 0.006,
    sleeveLength: 0.52,
    sleeveAngleDeg: 66,
    sleeveRadiusTopY: 0.098,
    sleeveRadiusTopZ: 0.094,
    sleeveRadiusEnd: 0.105,
    collarThickness: 0.014,
    hasSleeves: true,
    isLongSleeve: true,
    skirtStartY: 1.04,
    skirtFlareWidth: 0.15,
    skirtFlareDepth: 0.12,
    skirtPleats: 6,
    sleeveFlare: 0.048,
    collarHeightScale: 3.6,
    collarFlareOut: 0.028,
    hasPlacket: true,
  },
  'shino-jacket': {
    halfWidthHem: 0.228,
    halfWidthWaist: 0.212,
    halfWidthChest: 0.224,
    halfWidthShoulder: 0.214,
    torsoHeight: 0.78,
    frontDepthChest: 0.138,
    frontDepthHem: 0.148,
    backDepthChest: 0.144,
    backDepthHem: 0.154,
    neckHalfFraction: 0.37,
    shoulderDrop: 0.042,
    hemCurve: 0.006,
    sleeveLength: 0.53,
    sleeveAngleDeg: 66,
    sleeveRadiusTopY: 0.094,
    sleeveRadiusTopZ: 0.090,
    sleeveRadiusEnd: 0.068,
    collarThickness: 0.015,
    hasSleeves: true,
    isLongSleeve: true,
    skirtStartY: 0.96,
    skirtFlareWidth: 0.03,
    skirtFlareDepth: 0.02,
    sleeveFlare: 0.012,
    collarHeightScale: 4.2,
    collarFlareOut: 0.018,
    hasPlacket: true,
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
  if (metrics.torsoHeight > 0.85) {
    // Long dresses, gamis, and robes cinch at physical waist height (y ≈ 1.08m) and flare smoothly down to hem
    const tWaist = Math.max(0.28, Math.min(0.76, 1 - (1.50 - 1.08) / metrics.torsoHeight));
    const tChest = Math.min(0.92, tWaist + (1 - tWaist) * 0.56);
    if (t < tWaist) {
      const k = 1 - t / Math.max(0.01, tWaist);
      const flare = Math.pow(k, metrics.skirtPleats && metrics.skirtPleats >= 10 ? 1.08 : 1.18);
      w = metrics.halfWidthWaist + (metrics.halfWidthHem - metrics.halfWidthWaist) * flare;
    } else if (t < tChest) {
      const k = (t - tWaist) / Math.max(0.01, tChest - tWaist);
      const smooth = k * k * (3 - 2 * k);
      w = metrics.halfWidthWaist + (metrics.halfWidthChest - metrics.halfWidthWaist) * smooth;
    } else {
      const k = (t - tChest) / Math.max(0.01, 1 - tChest);
      const smooth = Math.pow(k, 1.25);
      w = metrics.halfWidthChest + (metrics.halfWidthShoulder - metrics.halfWidthChest) * smooth;
    }
    return w / maxW;
  }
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
  if (collar === 'high-collar') {
    return 0.045 * Math.pow(Math.max(0, 1 - r * r), 0.60);
  }
  if (collar === 'mandarin') {
    return 0.088 * Math.pow(Math.max(0, 1 - r * r), 0.65);
  }
  if (collar === 'polo') {
    return 0.062 * Math.pow(Math.max(0, 1 - r * r), 0.72);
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
    const refTorsoH = Math.min(metrics.torsoHeight, 0.70);
    const neckD = neckDropFraction(sn, isFront, collar, neckHalf) * (refTorsoH / metrics.torsoHeight);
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
    slot: 'top',
    size: CANVAS_SIZE,
    panelOrder: ['front', 'back', 'leftSleeve', 'rightSleeve', 'collar', 'cuffs'],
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
  for (const id of spec.panelOrder) {
    const p = spec.panels[id];
    if (!p || p.outline.length === 0) continue;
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
  if (!panel) return null;
  return panel.centerX * 2 - x;
}
