import { CANVAS_SIZE } from '../types/studio';
import type { BottomGarmentType, GarmentUVSpec, PanelId, UVPanelPolygon } from '../types/studio';

export interface BottomGarmentMetrics {
  label: string;
  desc: string;
  yWaist: number;
  yCrotch: number;
  yHem: number;
  waistEase: number;
  pelvisEase: number;
  thighEase: number;
  kneeEase: number;
  calfEase: number;
  hemMinR: number;
  hemCuffHeight: number;
  backRiseLift: number;
  hasFly: boolean;
  hasRibCuffs: boolean;
  hasCargoPockets: boolean;
  pleats: number;
}

export const BOTTOM_METRICS: Record<Exclude<BottomGarmentType, 'none'>, BottomGarmentMetrics> = {
  'athletic-shorts': {
    label: 'Athletic Shorts',
    desc: 'Relaxed above-knee cut',
    yWaist: 0.96,
    yCrotch: 0.745,
    yHem: 0.56,
    waistEase: 0.004,
    pelvisEase: 0.008,
    thighEase: 0.022,
    kneeEase: 0.028,
    calfEase: 0.028,
    hemMinR: 0.095,
    hemCuffHeight: 0.014,
    backRiseLift: 0.008,
    hasFly: false,
    hasRibCuffs: false,
    hasCargoPockets: false,
    pleats: 0,
  },
  'straight-pants': {
    label: 'Straight Pants',
    desc: 'Classic straight-leg chino',
    yWaist: 0.98,
    yCrotch: 0.745,
    yHem: 0.12,
    waistEase: 0.004,
    pelvisEase: 0.008,
    thighEase: 0.018,
    kneeEase: 0.025,
    calfEase: 0.032,
    hemMinR: 0.078,
    hemCuffHeight: 0.016,
    backRiseLift: 0.012,
    hasFly: true,
    hasRibCuffs: false,
    hasCargoPockets: false,
    pleats: 0,
  },
  'slim-jeans': {
    label: 'Slim Jeans',
    desc: 'Tapered fitted denim',
    yWaist: 0.97,
    yCrotch: 0.752,
    yHem: 0.13,
    waistEase: 0.004,
    pelvisEase: 0.006,
    thighEase: 0.012,
    kneeEase: 0.015,
    calfEase: 0.017,
    hemMinR: 0.058,
    hemCuffHeight: 0.014,
    backRiseLift: 0.012,
    hasFly: true,
    hasRibCuffs: false,
    hasCargoPockets: false,
    pleats: 0,
  },
  joggers: {
    label: 'Track Joggers',
    desc: 'Relaxed fit + ribbed cuffs',
    yWaist: 0.97,
    yCrotch: 0.735,
    yHem: 0.135,
    waistEase: 0.004,
    pelvisEase: 0.009,
    thighEase: 0.024,
    kneeEase: 0.026,
    calfEase: 0.024,
    hemMinR: 0.050,
    hemCuffHeight: 0.044,
    backRiseLift: 0.010,
    hasFly: false,
    hasRibCuffs: true,
    hasCargoPockets: false,
    pleats: 0,
  },
  'cargo-pants': {
    label: 'Cargo Pants',
    desc: 'Utility cut + side pockets',
    yWaist: 0.98,
    yCrotch: 0.735,
    yHem: 0.12,
    waistEase: 0.004,
    pelvisEase: 0.009,
    thighEase: 0.026,
    kneeEase: 0.032,
    calfEase: 0.036,
    hemMinR: 0.086,
    hemCuffHeight: 0.018,
    backRiseLift: 0.012,
    hasFly: true,
    hasRibCuffs: false,
    hasCargoPockets: true,
    pleats: 0,
  },
  'wide-trousers': {
    label: 'Wide Trousers',
    desc: 'Pleated wide flowing leg',
    yWaist: 0.99,
    yCrotch: 0.730,
    yHem: 0.115,
    waistEase: 0.004,
    pelvisEase: 0.010,
    thighEase: 0.034,
    kneeEase: 0.050,
    calfEase: 0.066,
    hemMinR: 0.112,
    hemCuffHeight: 0.018,
    backRiseLift: 0.014,
    hasFly: true,
    hasRibCuffs: false,
    hasCargoPockets: false,
    pleats: 4,
  },
};

export const BOTTOM_UV_RECTS = {
  leftFrontLeg: { x: 72, y: 96, w: 444, h: 1260 },
  rightFrontLeg: { x: 544, y: 96, w: 444, h: 1260 },
  leftBackLeg: { x: 1060, y: 96, w: 444, h: 1260 },
  rightBackLeg: { x: 1532, y: 96, w: 444, h: 1260 },
  waistband: { x: 72, y: 1480, w: 1220, h: 184 },
  legCuffs: { x: 1344, y: 1480, w: 632, h: 184 },
};

function buildStripOutline(rect: { x: number; y: number; w: number; h: number }): Array<{ x: number; y: number }> {
  return [
    { x: rect.x, y: rect.y },
    { x: rect.x + rect.w, y: rect.y },
    { x: rect.x + rect.w, y: rect.y + rect.h },
    { x: rect.x, y: rect.y + rect.h },
  ];
}

/** Authentic tailored trouser pattern island with J-hook crotch fork & thigh-to-hem taper. */
function buildLegPanelOutline(
  rect: { x: number; y: number; w: number; h: number },
  m: BottomGarmentMetrics,
  inseamOnLeft: boolean,
  isBack: boolean
): Array<{ x: number; y: number }> {
  const crotchFrac = (m.yWaist - m.yCrotch) / Math.max(0.1, m.yWaist - m.yHem);
  const hemFrac = Math.max(0.42, Math.min(0.96, m.hemMinR / Math.max(0.08, 0.088 + m.thighEase)));
  const joggerPinch = m.hasRibCuffs ? 0.56 : hemFrac;
  const cx = rect.x + rect.w * 0.5;
  const halfW = rect.w * 0.46;
  const yTop = rect.y;
  const yCrotch = rect.y + rect.h * crotchFrac;
  const backExtra = isBack ? rect.w * 0.035 : 0;
  const backRisePx = isBack ? rect.h * 0.025 : 0;
  const hookDepth = isBack ? rect.w * 0.08 : rect.w * 0.05;

  const sideX = (isInseam: boolean, yNorm: number): number => {
    // yNorm: 0 = waist, crotchFrac = crotch fork, 1 = hem
    const sgn = isInseam ? (inseamOnLeft ? -1 : 1) : inseamOnLeft ? 1 : -1;
    if (yNorm < crotchFrac) {
      const k = yNorm / Math.max(0.01, crotchFrac);
      const waistW = halfW * 0.72;
      const hipW = halfW * 0.86 + (isInseam ? hookDepth * k * k : backExtra * 0.5);
      return cx + sgn * (waistW + (hipW - waistW) * Math.sin(k * Math.PI * 0.5));
    }
    const legK = (yNorm - crotchFrac) / Math.max(0.01, 1 - crotchFrac);
    const startW = halfW * (isInseam ? 0.94 : 0.88) + (isInseam ? hookDepth * 0.65 * (1 - legK) : backExtra * 0.35 * (1 - legK));
    const endW = halfW * (m.hasRibCuffs ? joggerPinch * 0.92 : Math.min(0.98, hemFrac * 0.95));
    const curve = Math.pow(legK, 0.86);
    return cx + sgn * (startW + (endW - startW) * curve);
  };

  const pts: Array<{ x: number; y: number }> = [];
  // Waist edge (left -> right)
  const inseamStartX = sideX(true, 0);
  const outseamStartX = sideX(false, 0);
  if (inseamOnLeft) {
    pts.push({ x: inseamStartX, y: yTop - backRisePx * 0.5 });
    pts.push({ x: outseamStartX, y: yTop + backRisePx * 0.2 });
  } else {
    pts.push({ x: outseamStartX, y: yTop + backRisePx * 0.2 });
    pts.push({ x: inseamStartX, y: yTop - backRisePx * 0.5 });
  }

  // Right border down to hem
  const steps = 16;
  for (let i = 1; i <= steps; i++) {
    const yn = i / steps;
    pts.push({ x: sideX(!inseamOnLeft, yn), y: rect.y + yn * rect.h });
  }

  // Left border back up to waist
  for (let i = steps; i >= 1; i--) {
    const yn = i / steps;
    const isIn = inseamOnLeft;
    const yPx = rect.y + yn * rect.h;
    if (isIn && Math.abs(yPx - yCrotch) < 28) {
      pts.push({ x: sideX(true, yn), y: yPx });
    } else {
      pts.push({ x: sideX(isIn, yn), y: yPx });
    }
  }
  return pts;
}

export function getBottomUVSpec(bottom: BottomGarmentType): GarmentUVSpec {
  const effective: Exclude<BottomGarmentType, 'none'> = bottom === 'none' ? 'straight-pants' : bottom;
  const m = BOTTOM_METRICS[effective];

  const mkLeg = (id: PanelId, label: string, shortLabel: string, rect: { x: number; y: number; w: number; h: number }, inseamOnLeft: boolean, isBack: boolean): UVPanelPolygon => ({
    id,
    label,
    shortLabel,
    bounds: { ...rect },
    outline: buildLegPanelOutline(rect, m, inseamOnLeft, isBack),
    centerX: rect.x + rect.w * 0.5,
    centerY: rect.y + rect.h * 0.54,
  });

  const leftFrontLeg = mkLeg('leftFrontLeg', 'L FRONT LEG', 'L Front', BOTTOM_UV_RECTS.leftFrontLeg, false, false);
  const rightFrontLeg = mkLeg('rightFrontLeg', 'R FRONT LEG', 'R Front', BOTTOM_UV_RECTS.rightFrontLeg, true, false);
  const leftBackLeg = mkLeg('leftBackLeg', 'L BACK LEG', 'L Back', BOTTOM_UV_RECTS.leftBackLeg, false, true);
  const rightBackLeg = mkLeg('rightBackLeg', 'R BACK LEG', 'R Back', BOTTOM_UV_RECTS.rightBackLeg, true, true);

  const waistband: UVPanelPolygon = {
    id: 'waistband',
    label: 'WAISTBAND',
    shortLabel: 'Waist',
    bounds: { ...BOTTOM_UV_RECTS.waistband },
    outline: buildStripOutline(BOTTOM_UV_RECTS.waistband),
    centerX: BOTTOM_UV_RECTS.waistband.x + BOTTOM_UV_RECTS.waistband.w * 0.5,
    centerY: BOTTOM_UV_RECTS.waistband.y + BOTTOM_UV_RECTS.waistband.h * 0.5,
  };

  const legCuffs: UVPanelPolygon = {
    id: 'legCuffs',
    label: m.hasRibCuffs ? 'ANKLE CUFFS' : 'LEG HEM TRIM',
    shortLabel: 'Leg Cuffs',
    bounds: { ...BOTTOM_UV_RECTS.legCuffs },
    outline: buildStripOutline(BOTTOM_UV_RECTS.legCuffs),
    centerX: BOTTOM_UV_RECTS.legCuffs.x + BOTTOM_UV_RECTS.legCuffs.w * 0.5,
    centerY: BOTTOM_UV_RECTS.legCuffs.y + BOTTOM_UV_RECTS.legCuffs.h * 0.5,
  };

  return {
    garment: effective,
    slot: 'bottom',
    size: CANVAS_SIZE,
    panelOrder: ['leftFrontLeg', 'rightFrontLeg', 'leftBackLeg', 'rightBackLeg', 'waistband', 'legCuffs'],
    panels: {
      leftFrontLeg,
      rightFrontLeg,
      leftBackLeg,
      rightBackLeg,
      waistband,
      legCuffs,
    },
  };
}
