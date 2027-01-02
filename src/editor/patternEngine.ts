import { GARMENT_METRICS } from '../data/uvSpecs';
import { BOTTOM_METRICS } from '../data/bottomSpecs';
import { SEAM_PAIR_PALETTE } from '../types/pattern';
import type {
  PatternDart,
  PatternEdge,
  PatternInternalLine,
  PatternNotch,
  PatternPiece,
  SeamLink,
  SewingPatternDoc,
  Vec2Mm,
  LiveDrapeFabricId,
} from '../types/pattern';
import type { BodyType, BottomGarmentType, CollarStyle, GarmentType } from '../types/studio';

let _patUid = 1;
export const patId = (prefix = 'pat') => `${prefix}_${Date.now().toString(36)}_${(_patUid++).toString(36)}`;

/** Evaluates quadratic Bezier point at t in [0..1]. */
export function evalQuad(a: Vec2Mm, ctrl: Vec2Mm | undefined, b: Vec2Mm, t: number): Vec2Mm {
  if (!ctrl) {
    return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
  }
  const mt = 1 - t;
  return {
    x: mt * mt * a.x + 2 * mt * t * ctrl.x + t * t * b.x,
    y: mt * mt * a.y + 2 * mt * t * ctrl.y + t * t * b.y,
  };
}

/** Evaluates tangent vector of straight or quadratic Bezier edge at t. */
export function evalQuadTangent(a: Vec2Mm, ctrl: Vec2Mm | undefined, b: Vec2Mm, t: number): Vec2Mm {
  if (!ctrl) return { x: b.x - a.x, y: b.y - a.y };
  const mt = 1 - t;
  return {
    x: 2 * mt * (ctrl.x - a.x) + 2 * t * (b.x - ctrl.x),
    y: 2 * mt * (ctrl.y - a.y) + 2 * t * (b.y - ctrl.y),
  };
}

/** Computes exact arc length (mm) for a pattern edge via 16-segment sampling. */
export function computeEdgeLengthMm(edge: PatternEdge): number {
  if (!edge.ctrl) {
    return Math.hypot(edge.end.x - edge.start.x, edge.end.y - edge.start.y);
  }
  let len = 0;
  let prev = edge.start;
  const steps = 16;
  for (let i = 1; i <= steps; i++) {
    const p = evalQuad(edge.start, edge.ctrl, edge.end, i / steps);
    len += Math.hypot(p.x - prev.x, p.y - prev.y);
    prev = p;
  }
  return len;
}

/** Computes bounding box of a piece in local mm coordinates. */
export function getPieceLocalBounds(piece: PatternPiece): {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  width: number;
  height: number;
} {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const e of piece.edges) {
    for (let i = 0; i <= 8; i++) {
      const p = evalQuad(e.start, e.ctrl, e.end, i / 8);
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
    }
  }
  if (!Number.isFinite(minX)) {
    return { minX: 0, minY: 0, maxX: 100, maxY: 100, width: 100, height: 100 };
  }
  return {
    minX,
    minY,
    maxX,
    maxY,
    width: maxX - minX,
    height: maxY - minY,
  };
}

/** Re-indexes edge numbers (1..N) cleanly. */
function reindexEdges(edges: PatternEdge[]): PatternEdge[] {
  return edges.map((e, i) => ({ ...e, index: i + 1 }));
}

function makeEdge(
  id: string,
  index: number,
  label: string,
  start: Vec2Mm,
  end: Vec2Mm,
  ctrl?: Vec2Mm,
  seamAllowanceMm = 10
): PatternEdge {
  return { id, index, label, start, end, ctrl, seamAllowanceMm };
}

/** Generates a LiveDrape-authentic sewing pattern synced to LoomStudio's 3D metrics & body type. */
export function buildGarmentPattern(
  garment: GarmentType,
  collar: CollarStyle,
  bodyType: BodyType,
  bottomGarment: BottomGarmentType,
  fabricPreset: LiveDrapeFabricId
): SewingPatternDoc {
  const m = GARMENT_METRICS[garment];
  const bodyScaleX = bodyType === 'male' ? 1.04 : bodyType === 'female' ? 0.94 : 1.0;
  const bodyScaleY = bodyType === 'male' ? 1.02 : bodyType === 'female' ? 0.96 : 1.0;

  // Convert meters to realistic sewing pattern flat half-panel widths in mm
  const halfChestMm = Math.round(m.halfWidthChest * Math.PI * 0.52 * 1000 * bodyScaleX * 0.92);
  const halfHemMm = Math.round(m.halfWidthHem * Math.PI * 0.52 * 1000 * bodyScaleX * 0.92);
  const halfShoulderMm = Math.round(m.halfWidthShoulder * 1000 * bodyScaleX * 1.12);
  const torsoHMm = Math.round(Math.min(m.torsoHeight, 1.38) * 1000 * bodyScaleY);
  const neckHalfMm = Math.round(halfShoulderMm * m.neckHalfFraction);
  const shDropMm = Math.round(m.shoulderDrop * 1000 * 1.18);
  const armholeDropMm = Math.round(
    Math.max(175, Math.min(245, m.sleeveRadiusTopY * 2.15 * 1000 * bodyScaleY))
  );
  const frontNeckDepthMm =
    collar === 'v-neck' ? 148 : collar === 'mandarin' || collar === 'high-collar' ? 68 : collar === 'polo' ? 105 : 88;
  const backNeckDepthMm = collar === 'v-neck' ? 32 : 28;
  const sa = 10;

  const buildTorsoPiece = (side: 'front' | 'back'): PatternPiece => {
    const isFront = side === 'front';
    const wTop = Math.max(halfChestMm, halfShoulderMm * 1.08);
    const wHem = Math.max(halfHemMm, wTop * 0.9);
    const cx = Math.max(wTop, wHem);
    const nDepth = isFront ? frontNeckDepthMm : backNeckDepthMm;
    const hemFlare = Math.max(0, wHem - wTop);

    const pNeckL = { x: cx - neckHalfMm, y: 0 };
    const pNeckR = { x: cx + neckHalfMm, y: 0 };
    const pShR = { x: cx + halfShoulderMm, y: shDropMm };
    const pArmR = { x: cx + wTop, y: armholeDropMm };
    const pHemR = { x: cx + wHem, y: torsoHMm };
    const pHemL = { x: cx - wHem, y: torsoHMm };
    const pArmL = { x: cx - wTop, y: armholeDropMm };
    const pShL = { x: cx - halfShoulderMm, y: shDropMm };

    const armInset = isFront ? 36 : 24;
    const neckCtrl = { x: cx, y: nDepth * (collar === 'v-neck' && isFront ? 1.55 : 1.35) };
    const waistCurveX = m.skirtStartY ? hemFlare * 0.35 : -12;

    const edges: PatternEdge[] = [
      makeEdge(
        `${side}_neck`,
        1,
        isFront ? 'Front neckline' : 'Back neckline',
        pNeckL,
        pNeckR,
        neckCtrl,
        8
      ),
      makeEdge(`${side}_sh_r`, 2, 'Right shoulder', pNeckR, pShR, undefined, sa),
      makeEdge(
        `${side}_arm_r`,
        3,
        'Right armhole',
        pShR,
        pArmR,
        { x: cx + halfShoulderMm - armInset, y: (shDropMm + armholeDropMm) * 0.56 },
        sa
      ),
      makeEdge(
        `${side}_side_r`,
        4,
        'Right side seam',
        pArmR,
        pHemR,
        { x: cx + (wTop + wHem) * 0.5 + waistCurveX, y: (armholeDropMm + torsoHMm) * 0.5 },
        sa
      ),
      makeEdge(
        `${side}_hem`,
        5,
        'Bottom hem',
        pHemR,
        pHemL,
        { x: cx, y: torsoHMm + Math.round(m.hemCurve * 1000 * 0.9) },
        20
      ),
      makeEdge(
        `${side}_side_l`,
        6,
        'Left side seam',
        pHemL,
        pArmL,
        { x: cx - (wTop + wHem) * 0.5 - waistCurveX, y: (armholeDropMm + torsoHMm) * 0.5 },
        sa
      ),
      makeEdge(
        `${side}_arm_l`,
        7,
        'Left armhole',
        pArmL,
        pShL,
        { x: cx - halfShoulderMm + armInset, y: (shDropMm + armholeDropMm) * 0.56 },
        sa
      ),
      makeEdge(`${side}_sh_l`, 8, 'Left shoulder', pShL, pNeckL, undefined, sa),
    ];

    const internalLines: PatternInternalLine[] = [];
    if (m.hasPlacket && isFront) {
      internalLines.push({
        id: `${side}_placket`,
        kind: 'rect',
        label: 'Placket',
        points: [
          { x: cx - 18, y: nDepth * 0.72 },
          { x: cx + 18, y: nDepth * 0.72 },
          { x: cx + 18, y: nDepth * 0.72 + 145 },
          { x: cx - 18, y: nDepth * 0.72 + 145 },
        ],
      });
    }
    if (m.skirtStartY) {
      const waistY = Math.round(torsoHMm * 0.42);
      internalLines.push({
        id: `${side}_waist_fold`,
        kind: 'line',
        label: 'Waist line',
        points: [
          { x: cx - wTop * 0.95, y: waistY },
          { x: cx + wTop * 0.95, y: waistY },
        ],
      });
    }

    const notches: PatternNotch[] = [
      { id: `${side}_n_neck`, edgeId: `${side}_neck`, t: 0.5, kind: 'single' },
      { id: `${side}_n_arm_r`, edgeId: `${side}_arm_r`, t: 0.5, kind: isFront ? 'single' : 'double' },
      { id: `${side}_n_arm_l`, edgeId: `${side}_arm_l`, t: 0.5, kind: isFront ? 'single' : 'double' },
    ];

    return {
      id: side,
      name: isFront ? 'Front' : 'Back',
      panelId: side,
      x: isFront ? 120 : 120 + cx * 2 + 150,
      y: 110,
      rotationDeg: 0,
      grainAngleDeg: 0,
      seamAllowanceMm: sa,
      fusing: 'none',
      fabricPreset,
      colorOverride: null,
      flipped: false,
      edges,
      notches,
      darts: [],
      internalLines,
    };
  };

  const frontPiece = buildTorsoPiece('front');
  const backPiece = buildTorsoPiece('back');
  const pieces: PatternPiece[] = [frontPiece, backPiece];
  const seams: SeamLink[] = [
    {
      id: 'seam_sh_r',
      pieceAId: 'front',
      edgeAId: 'front_sh_r',
      pieceBId: 'back',
      edgeBId: 'back_sh_r',
      label: 'Right shoulder',
      color: SEAM_PAIR_PALETTE[0],
      easeRatio: 1,
      flipped: false,
      kind: 'edge',
    },
    {
      id: 'seam_sh_l',
      pieceAId: 'front',
      edgeAId: 'front_sh_l',
      pieceBId: 'back',
      edgeBId: 'back_sh_l',
      label: 'Left shoulder',
      color: SEAM_PAIR_PALETTE[0],
      easeRatio: 1,
      flipped: false,
      kind: 'edge',
    },
    {
      id: 'seam_side_r',
      pieceAId: 'front',
      edgeAId: 'front_side_r',
      pieceBId: 'back',
      edgeBId: 'back_side_r',
      label: 'Right side seam',
      color: SEAM_PAIR_PALETTE[3],
      easeRatio: 1,
      flipped: false,
      kind: 'edge',
    },
    {
      id: 'seam_side_l',
      pieceAId: 'front',
      edgeAId: 'front_side_l',
      pieceBId: 'back',
      edgeBId: 'back_side_l',
      label: 'Left side seam',
      color: SEAM_PAIR_PALETTE[3],
      easeRatio: 1,
      flipped: false,
      kind: 'edge',
    },
  ];

  // Add sleeves if garment has sleeves
  const frontB = getPieceLocalBounds(frontPiece);
  const backB = getPieceLocalBounds(backPiece);
  const sleeveColX = backPiece.x + backB.width + 150;

  if (m.hasSleeves) {
    const slTopW = Math.round(m.sleeveRadiusTopY * Math.PI * 1.48 * 1000 * bodyScaleX);
    const slEndW = Math.round(m.sleeveRadiusEnd * Math.PI * 1.38 * 1000 * bodyScaleX);
    const slLen = Math.round(m.sleeveLength * 1000 * bodyScaleY);
    const capH = Math.round(Math.min(138, Math.max(82, slTopW * 0.28)));
    const totalH = capH + slLen * 0.85;

    const buildSleeve = (side: 'leftSleeve' | 'rightSleeve', yOff: number): PatternPiece => {
      const isL = side === 'leftSleeve';
      const cx = Math.max(slTopW, slEndW) * 0.5;
      const pLTop = { x: cx - slTopW * 0.5, y: capH };
      const pPeak = { x: cx, y: 0 };
      const pRTop = { x: cx + slTopW * 0.5, y: capH };
      const pRCuff = { x: cx + slEndW * 0.5, y: totalH };
      const pLCuff = { x: cx - slEndW * 0.5, y: totalH };

      return {
        id: side,
        name: isL ? 'Left sleeve' : 'Right sleeve',
        panelId: side,
        x: sleeveColX,
        y: yOff,
        rotationDeg: 0,
        grainAngleDeg: 0,
        seamAllowanceMm: sa,
        fusing: 'none',
        fabricPreset,
        colorOverride: null,
        flipped: false,
        edges: [
          makeEdge(
            `${side}_cap_f`,
            1,
            'Sleeve cap (front)',
            pLTop,
            pPeak,
            { x: cx - slTopW * 0.22, y: capH * 0.08 },
            sa
          ),
          makeEdge(
            `${side}_cap_b`,
            2,
            'Sleeve cap (back)',
            pPeak,
            pRTop,
            { x: cx + slTopW * 0.22, y: capH * 0.08 },
            sa
          ),
          makeEdge(`${side}_in_r`, 3, 'Underarm seam', pRTop, pRCuff, undefined, sa),
          makeEdge(`${side}_cuff`, 4, 'Sleeve hem / cuff', pRCuff, pLCuff, undefined, 20),
          makeEdge(`${side}_in_l`, 5, 'Underarm seam', pLCuff, pLTop, undefined, sa),
        ],
        notches: [
          { id: `${side}_n_peak`, edgeId: `${side}_cap_f`, t: 0.98, kind: 'single' },
          { id: `${side}_n_f`, edgeId: `${side}_cap_f`, t: 0.45, kind: 'single' },
          { id: `${side}_n_b`, edgeId: `${side}_cap_b`, t: 0.55, kind: 'double' },
        ],
        darts: [],
        internalLines: [],
      };
    };

    const lSl = buildSleeve('leftSleeve', 110);
    const lSlB = getPieceLocalBounds(lSl);
    const rSl = buildSleeve('rightSleeve', 110 + lSlB.height + 110);
    const rSlB = getPieceLocalBounds(rSl);
    pieces.push(lSl, rSl);
    var collarY = rSl.y + rSlB.height + 120;

    seams.push(
      {
        id: 'seam_arm_l_f',
        pieceAId: 'front',
        edgeAId: 'front_arm_l',
        pieceBId: 'leftSleeve',
        edgeBId: 'leftSleeve_cap_f',
        label: 'Left armhole (front)',
        color: SEAM_PAIR_PALETTE[1],
        easeRatio: 1.03,
        flipped: false,
        kind: 'edge',
      },
      {
        id: 'seam_arm_l_b',
        pieceAId: 'back',
        edgeAId: 'back_arm_l',
        pieceBId: 'leftSleeve',
        edgeBId: 'leftSleeve_cap_b',
        label: 'Left armhole (back)',
        color: SEAM_PAIR_PALETTE[2],
        easeRatio: 1.03,
        flipped: false,
        kind: 'edge',
      },
      {
        id: 'seam_arm_r_f',
        pieceAId: 'front',
        edgeAId: 'front_arm_r',
        pieceBId: 'rightSleeve',
        edgeBId: 'rightSleeve_cap_f',
        label: 'Right armhole (front)',
        color: SEAM_PAIR_PALETTE[1],
        easeRatio: 1.03,
        flipped: false,
        kind: 'edge',
      },
      {
        id: 'seam_arm_r_b',
        pieceAId: 'back',
        edgeAId: 'back_arm_r',
        pieceBId: 'rightSleeve',
        edgeBId: 'rightSleeve_cap_b',
        label: 'Right armhole (back)',
        color: SEAM_PAIR_PALETTE[2],
        easeRatio: 1.03,
        flipped: false,
        kind: 'edge',
      },
      {
        id: 'seam_sl_l_under',
        pieceAId: 'leftSleeve',
        edgeAId: 'leftSleeve_in_l',
        pieceBId: 'leftSleeve',
        edgeBId: 'leftSleeve_in_r',
        label: 'Left underarm',
        color: SEAM_PAIR_PALETTE[4],
        easeRatio: 1,
        flipped: false,
        kind: 'edge',
      },
      {
        id: 'seam_sl_r_under',
        pieceAId: 'rightSleeve',
        edgeAId: 'rightSleeve_in_l',
        pieceBId: 'rightSleeve',
        edgeBId: 'rightSleeve_in_r',
        label: 'Right underarm',
        color: SEAM_PAIR_PALETTE[4],
        easeRatio: 1,
        flipped: false,
        kind: 'edge',
      }
    );
  } else {
    var collarY = 110;
  }

  // Add collar rib / band piece cleanly below sleeves
  const collarW = Math.round(neckHalfMm * 2.15 * 2 * 0.92);
  const collarH = Math.round((collar === 'high-collar' || collar === 'mandarin' ? 68 : collar === 'polo' ? 84 : 44));
  const collarPiece: PatternPiece = {
    id: 'collar',
    name: collar === 'polo' ? 'Polo collar' : collar === 'v-neck' ? 'V-neck rib' : 'Neckband',
    panelId: 'collar',
    x: sleeveColX,
    y: collarY,
    rotationDeg: 0,
    grainAngleDeg: 90,
    seamAllowanceMm: 8,
    fusing: collar === 'polo' || collar === 'mandarin' ? 'medium' : 'none',
    fabricPreset,
    colorOverride: null,
    flipped: false,
    edges: [
      makeEdge('col_top', 1, 'Collar top edge', { x: 0, y: 0 }, { x: collarW, y: 0 }, undefined, 6),
      makeEdge('col_r', 2, 'Collar end', { x: collarW, y: 0 }, { x: collarW, y: collarH }, undefined, 8),
      makeEdge('col_bot', 3, 'Neckline join', { x: collarW, y: collarH }, { x: 0, y: collarH }, undefined, 8),
      makeEdge('col_l', 4, 'Collar end', { x: 0, y: collarH }, { x: 0, y: 0 }, undefined, 8),
    ],
    notches: [{ id: 'col_n_mid', edgeId: 'col_bot', t: 0.5, kind: 'single' }],
    darts: [],
    internalLines: [],
  };
  pieces.push(collarPiece);
  seams.push({
    id: 'seam_collar',
    pieceAId: 'collar',
    edgeAId: 'col_bot',
    pieceBId: 'front',
    edgeBId: 'front_neck',
    label: 'Collar to neckline',
    color: SEAM_PAIR_PALETTE[5],
    easeRatio: 0.94,
    flipped: false,
    kind: 'edge',
  });

  // Optionally add lower-body pant/short pattern row underneath
  if (bottomGarment !== 'none') {
    const bm = BOTTOM_METRICS[bottomGarment];
    const rowY = 110 + Math.max(frontB.height, backB.height) + 140;
    const legH = Math.round((bm.yWaist - bm.yHem) * 1000 * bodyScaleY);
    const legW = Math.round((0.165 + bm.pelvisEase) * 1.48 * 1000 * bodyScaleX);
    const hemW = Math.round(bm.hemMinR * Math.PI * 1000 * bodyScaleX * 0.65);

    const buildLeg = (id: 'leftFrontLeg' | 'leftBackLeg', label: string, xOff: number): PatternPiece => ({
      id,
      name: label,
      panelId: id,
      x: xOff,
      y: rowY,
      rotationDeg: 0,
      grainAngleDeg: 0,
      seamAllowanceMm: 12,
      fusing: 'none',
      fabricPreset: bottomGarment === 'slim-jeans' ? 'denim' : fabricPreset,
      colorOverride: null,
      flipped: false,
      edges: [
        makeEdge(`${id}_waist`, 1, 'Waist', { x: 0, y: 0 }, { x: legW, y: 0 }, undefined, 12),
        makeEdge(`${id}_out`, 2, 'Outseam', { x: legW, y: 0 }, { x: legW * 0.5 + hemW * 0.5, y: legH }, undefined, 12),
        makeEdge(`${id}_hem`, 3, 'Hem', { x: legW * 0.5 + hemW * 0.5, y: legH }, { x: legW * 0.5 - hemW * 0.5, y: legH }, undefined, 25),
        makeEdge(`${id}_in`, 4, 'Inseam', { x: legW * 0.5 - hemW * 0.5, y: legH }, { x: 0, y: 0 }, { x: -24, y: legH * 0.25 }, 12),
      ],
      notches: [{ id: `${id}_n_knee`, edgeId: `${id}_out`, t: 0.52, kind: 'single' }],
      darts: [],
      internalLines: [],
    });

    const shortLabel = bm.label.replace('Athletic ', '').replace('Straight ', '');
    const fLeg = buildLeg('leftFrontLeg', `${shortLabel} F`, 120);
    const bLeg = buildLeg('leftBackLeg', `${shortLabel} B`, 120 + legW + 220);
    pieces.push(fLeg, bLeg);
    seams.push(
      {
        id: 'seam_leg_out',
        pieceAId: 'leftFrontLeg',
        edgeAId: 'leftFrontLeg_out',
        pieceBId: 'leftBackLeg',
        edgeBId: 'leftBackLeg_out',
        label: 'Leg outseam',
        color: SEAM_PAIR_PALETTE[6],
        easeRatio: 1,
        flipped: false,
        kind: 'edge',
      },
      {
        id: 'seam_leg_in',
        pieceAId: 'leftFrontLeg',
        edgeAId: 'leftFrontLeg_in',
        pieceBId: 'leftBackLeg',
        edgeBId: 'leftBackLeg_in',
        label: 'Leg inseam',
        color: SEAM_PAIR_PALETTE[7],
        easeRatio: 1,
        flipped: false,
        kind: 'edge',
      }
    );
  }

  return { pieces, seams };
}

/** Splits an edge into two edges at parameter t (default 0.5). */
export function splitPieceEdge(piece: PatternPiece, edgeId: string, t = 0.5): PatternPiece {
  const idx = piece.edges.findIndex((e) => e.id === edgeId);
  if (idx < 0) return piece;
  const e = piece.edges[idx];
  const mid = evalQuad(e.start, e.ctrl, e.end, t);
  const e1 = makeEdge(patId('edge'), idx + 1, `${e.label} A`, e.start, mid, undefined, e.seamAllowanceMm);
  const e2 = makeEdge(patId('edge'), idx + 2, `${e.label} B`, mid, e.end, undefined, e.seamAllowanceMm);
  const edges = [...piece.edges];
  edges.splice(idx, 1, e1, e2);
  return { ...piece, edges: reindexEdges(edges) };
}

/** Offsets a piece outward (+mm) or inward (-mm) for grading/resizing. */
export function gradePiece(piece: PatternPiece, deltaMm: number): PatternPiece {
  const b = getPieceLocalBounds(piece);
  const cx = (b.minX + b.maxX) * 0.5;
  const cy = (b.minY + b.maxY) * 0.5;
  const sx = Math.max(0.2, (b.width + deltaMm * 2) / Math.max(1, b.width));
  const sy = Math.max(0.2, (b.height + deltaMm * 2) / Math.max(1, b.height));
  const scalePt = (p: Vec2Mm): Vec2Mm => ({
    x: cx + (p.x - cx) * sx,
    y: cy + (p.y - cy) * sy,
  });
  return {
    ...piece,
    edges: piece.edges.map((e) => ({
      ...e,
      start: scalePt(e.start),
      end: scalePt(e.end),
      ctrl: e.ctrl ? scalePt(e.ctrl) : undefined,
    })),
    internalLines: piece.internalLines.map((l) => ({
      ...l,
      points: l.points.map(scalePt),
    })),
  };
}

/** Transforms a piece by mirroring horizontally, vertically, or rotating 90 deg. */
export function transformPiece(
  piece: PatternPiece,
  op: 'mirror-x' | 'mirror-y' | 'rot-l' | 'rot-r' | 'flip'
): PatternPiece {
  if (op === 'flip') return { ...piece, flipped: !piece.flipped };
  const b = getPieceLocalBounds(piece);
  const cx = (b.minX + b.maxX) * 0.5;
  const cy = (b.minY + b.maxY) * 0.5;
  const mapPt = (p: Vec2Mm): Vec2Mm => {
    const dx = p.x - cx;
    const dy = p.y - cy;
    if (op === 'mirror-x') return { x: cx - dx, y: cy + dy };
    if (op === 'mirror-y') return { x: cx + dx, y: cy - dy };
    if (op === 'rot-r') return { x: cx - dy, y: cy + dx };
    return { x: cx + dy, y: cy - dx };
  };
  return {
    ...piece,
    edges: piece.edges.map((e) => ({
      ...e,
      start: mapPt(e.start),
      end: mapPt(e.end),
      ctrl: e.ctrl ? mapPt(e.ctrl) : undefined,
    })),
    internalLines: piece.internalLines.map((l) => ({
      ...l,
      points: l.points.map(mapPt),
    })),
  };
}

export function createRectPiece(x: number, y: number, w = 140, h = 160, fabricPreset: LiveDrapeFabricId = 'jersey'): PatternPiece {
  const id = patId('piece');
  return {
    id,
    name: 'Pocket / Patch',
    x,
    y,
    rotationDeg: 0,
    grainAngleDeg: 0,
    seamAllowanceMm: 10,
    fusing: 'none',
    fabricPreset,
    colorOverride: null,
    flipped: false,
    edges: [
      makeEdge(`${id}_e1`, 1, 'Top edge', { x: 0, y: 0 }, { x: w, y: 0 }, undefined, 10),
      makeEdge(`${id}_e2`, 2, 'Right edge', { x: w, y: 0 }, { x: w, y: h }, undefined, 10),
      makeEdge(`${id}_e3`, 3, 'Bottom edge', { x: w, y: h }, { x: 0, y: h }, undefined, 10),
      makeEdge(`${id}_e4`, 4, 'Left edge', { x: 0, y: h }, { x: 0, y: 0 }, undefined, 10),
    ],
    notches: [],
    darts: [],
    internalLines: [],
  };
}

export function addNotchToEdge(piece: PatternPiece, edgeId: string, t: number): PatternPiece {
  const notch: PatternNotch = {
    id: patId('notch'),
    edgeId,
    t: Math.max(0.05, Math.min(0.95, t)),
    kind: 'single',
  };
  return { ...piece, notches: [...piece.notches, notch] };
}

export function addDartToEdge(
  piece: PatternPiece,
  edgeId: string,
  t: number,
  widthMm = 24,
  lengthMm = 90
): PatternPiece {
  const dart: PatternDart = {
    id: patId('dart'),
    edgeId,
    t: Math.max(0.15, Math.min(0.85, t)),
    widthMm,
    lengthMm,
  };
  return { ...piece, darts: [...piece.darts, dart] };
}

export function addInternalOffsetLine(piece: PatternPiece, edgeId: string, offsetMm = 25): PatternPiece {
  const e = piece.edges.find((x) => x.id === edgeId);
  if (!e) return piece;
  const b = getPieceLocalBounds(piece);
  const cx = (b.minX + b.maxX) * 0.5;
  const cy = (b.minY + b.maxY) * 0.5;
  const mx = (e.start.x + e.end.x) * 0.5;
  const my = (e.start.y + e.end.y) * 0.5;
  const dx = e.end.x - e.start.x;
  const dy = e.end.y - e.start.y;
  const len = Math.hypot(dx, dy) || 1;
  let nx = -dy / len;
  let ny = dx / len;
  if (nx * (cx - mx) + ny * (cy - my) < 0) {
    nx = -nx;
    ny = -ny;
  }
  const line: PatternInternalLine = {
    id: patId('int'),
    kind: 'line',
    label: `Offset ${offsetMm}mm`,
    points: [
      { x: e.start.x + nx * offsetMm, y: e.start.y + ny * offsetMm },
      { x: e.end.x + nx * offsetMm, y: e.end.y + ny * offsetMm },
    ],
  };
  return { ...piece, internalLines: [...piece.internalLines, line] };
}

export function totalPiecePathD(piece: PatternPiece): string {
  if (piece.edges.length === 0) return '';
  let d = `M ${piece.edges[0].start.x.toFixed(1)} ${piece.edges[0].start.y.toFixed(1)}`;
  for (const e of piece.edges) {
    if (e.ctrl) {
      d += ` Q ${e.ctrl.x.toFixed(1)} ${e.ctrl.y.toFixed(1)} ${e.end.x.toFixed(1)} ${e.end.y.toFixed(1)}`;
    } else {
      d += ` L ${e.end.x.toFixed(1)} ${e.end.y.toFixed(1)}`;
    }
  }
  return d + ' Z';
}
