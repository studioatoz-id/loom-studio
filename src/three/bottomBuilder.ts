import * as THREE from 'three';
import { BOTTOM_METRICS, BOTTOM_UV_RECTS } from '../data/bottomSpecs';
import type { BottomGarmentMetrics } from '../data/bottomSpecs';
import { CANVAS_SIZE } from '../types/studio';
import type { BottomGarmentType } from '../types/studio';
import type { MannequinBones } from './mannequinRig';
import { smoothSkinWeightsTopological } from './skinWeights';
import { PantsClothController } from './pantsCloth';

const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);
const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
const smoothstep = (e0: number, e1: number, x: number): number => {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
};

function toUV(px: number, py: number): [number, number] {
  return [px / CANVAS_SIZE, 1 - py / CANVAS_SIZE];
}

// Piecewise smooth interpolation helpers grounded to Mint.gg lower-body scan at 1.78m height
function sampleCurve(y: number, pts: ReadonlyArray<readonly number[]>, col: number): number {
  if (y >= pts[0][0]) return pts[0][col];
  for (let i = 0; i < pts.length - 1; i++) {
    const hi = pts[i];
    const lo = pts[i + 1];
    if (y >= lo[0]) {
      const k = clamp((y - lo[0]) / Math.max(1e-5, hi[0] - lo[0]), 0, 1);
      const s = k * k * (3 - 2 * k);
      return lo[col] + (hi[col] - lo[col]) * s;
    }
  }
  return pts[pts.length - 1][col];
}

// [y, halfW, frontZ, backZ, centerZ]
const PELVIS_CURVE: ReadonlyArray<readonly [number, number, number, number, number]> = [
  [1.02, 0.156, 0.112, 0.104, 0.018],
  [1.00, 0.158, 0.121, 0.121, 0.014],
  [0.92, 0.169, 0.125, 0.124, 0.000],
  [0.84, 0.183, 0.116, 0.115, -0.001],
  [0.78, 0.188, 0.094, 0.093, 0.001],
  [0.73, 0.186, 0.090, 0.092, -0.001],
];

// [y, cx, cz, rx, rz]
const LEG_CURVE: ReadonlyArray<readonly [number, number, number, number, number]> = [
  [0.76, 0.088, -0.001, 0.090, 0.092],
  [0.62, 0.095, -0.004, 0.070, 0.083],
  [0.48, 0.102, -0.043, 0.052, 0.069],
  [0.36, 0.112, -0.072, 0.051, 0.064],
  [0.24, 0.109, -0.071, 0.038, 0.051],
  [0.12, 0.107, -0.064, 0.028, 0.046],
];

function legEaseAt(m: BottomGarmentMetrics, y: number): number {
  if (y >= m.yCrotch) return m.thighEase;
  if (y >= 0.48) {
    const k = clamp((m.yCrotch - y) / Math.max(0.05, m.yCrotch - 0.48), 0, 1);
    return lerp(m.thighEase, m.kneeEase, k);
  }
  const k = clamp((0.48 - y) / Math.max(0.05, 0.48 - 0.14), 0, 1);
  return lerp(m.kneeEase, m.calfEase, k);
}

function evalLegPoint(
  m: BottomGarmentMetrics,
  side: 1 | -1,
  isFront: boolean,
  u: number, // 0 = inner seam, 1 = outer seam
  sLeg: number // 0 = hem, 1 = crotch
): THREE.Vector3 {
  const y = lerp(m.yHem, m.yCrotch, sLeg);
  const cx = sampleCurve(y, LEG_CURVE, 1);
  const cz = sampleCurve(y, LEG_CURVE, 2);
  const skinRx = sampleCurve(y, LEG_CURVE, 3);
  const skinRz = sampleCurve(y, LEG_CURVE, 4);
  const ease = legEaseAt(m, y);

  let rX = Math.max(skinRx + ease, m.hemMinR * (1 - sLeg * 0.25));
  let rZ = Math.max(skinRz + ease, m.hemMinR * (1 - sLeg * 0.20));

  // Taper joggers cleanly into fitted ribbed ankle cuff over the bottom 14%
  if (m.hasRibCuffs && sLeg < 0.16) {
    const pinch = smoothstep(0.16, 0.0, sLeg);
    rX = lerp(rX, Math.max(skinRx + 0.011, m.hemMinR), pinch);
    rZ = lerp(rZ, Math.max(skinRz + 0.011, m.hemMinR * 1.04), pinch);
  }

  // Soft tailored pleats for wide trousers (strictly 0 at u=0 & u=1 seams!)
  let pleat = 0;
  if (m.pleats > 0) {
    pleat = Math.sin(u * Math.PI * m.pleats) * 0.009 * (1 - u) * u * 4 * (1 - sLeg * 0.55);
  }

  // Keep inner leg radius from crossing x=0 below the crotch (prevents non-manifold/pinched edges)
  const maxInR = Math.max(0.035, cx - 0.007);
  const rXIn = Math.min(rX, maxInR);
  const rXEff = lerp(rXIn, rX, smoothstep(0.0, 1.0, u));

  // Angle runs from inner seam (u=0 -> π) to outer seam (u=1 -> 0)
  const angle = Math.PI * (1 - u);
  const localX = cx + Math.cos(angle) * (rXEff + pleat);
  const localZ = cz + (isFront ? 1 : -1) * Math.sin(angle) * (rZ + pleat);

  // Pull inner seam (u -> 0) smoothly to midline x=0 as sLeg -> 1 for watertight 4-way crotch fork
  const forkBlend = Math.pow(1 - u, 2.2) * smoothstep(0.74, 1.0, sLeg);
  const blendedX = lerp(localX, 0, forkBlend);
  const x = side * (sLeg >= 0.999 ? blendedX : Math.max(0.005, blendedX));
  const crotchZ = sampleCurve(m.yCrotch, LEG_CURVE, 2);
  const z = lerp(localZ, crotchZ, forkBlend * 0.92);
  return new THREE.Vector3(x, y, z);
}

function evalPelvisCrossSection(
  m: BottomGarmentMetrics,
  side: 1 | -1,
  isFront: boolean,
  u: number, // 0 = center front/back midline, 1 = outer side seam
  sRise: number // 0 = crotch, 1 = waist
): THREE.Vector3 {
  const yBase = lerp(m.yCrotch, m.yWaist, sRise);
  const yLift = !isFront ? (1 - u) * m.backRiseLift * sRise : 0;
  const y = yBase + yLift;
  const hw = sampleCurve(yBase, PELVIS_CURVE, 1);
  const fZ = sampleCurve(yBase, PELVIS_CURVE, 2);
  const bZ = sampleCurve(yBase, PELVIS_CURVE, 3);
  const cZ = sampleCurve(yBase, PELVIS_CURVE, 4);
  const ease = lerp(m.pelvisEase, m.waistEase, smoothstep(0.25, 1.0, sRise));

  const rx = hw + ease;
  const rz = (isFront ? fZ : bZ) + ease;
  // Slightly full rounded superellipse cross section matching Mint.gg hips/pelvis
  const theta = u * Math.PI * 0.5;
  const sinT = Math.sin(theta);
  const cosT = Math.cos(theta);
  const xMag = rx * Math.pow(Math.max(0, sinT), 0.92);
  const zMag = rz * Math.pow(Math.max(0, cosT), 0.92);
  const x = side * (u <= 1e-6 ? 0 : xMag);
  const z = cZ + (isFront ? 1 : -1) * (u >= 1 - 1e-6 ? 0 : zMag);
  return new THREE.Vector3(x, y, z);
}

function evalPantsPoint(
  m: BottomGarmentMetrics,
  side: 1 | -1,
  isFront: boolean,
  u: number,
  iv: number,
  segV: number,
  crotchIv: number
): THREE.Vector3 {
  if (iv <= crotchIv) {
    return evalLegPoint(m, side, isFront, u, iv / crotchIv);
  }
  const sRise = (iv - crotchIv) / (segV - crotchIv);
  const pCrotch = evalLegPoint(m, side, isFront, u, 1.0);
  const pPelvis = evalPelvisCrossSection(m, side, isFront, u, sRise);
  const b = smoothstep(0.0, 0.36, sRise);
  const pt = pCrotch.clone().lerp(pPelvis, b);
  // Enforce exact shared seam identities at u=0 (center front/back) and u=1 (outseam)
  if (u <= 1e-6) {
    pt.x = 0;
  } else if (u >= 1 - 1e-6) {
    const hw = sampleCurve(lerp(m.yCrotch, m.yWaist, sRise), PELVIS_CURVE, 1);
    const cZ = sampleCurve(lerp(m.yCrotch, m.yWaist, sRise), PELVIS_CURVE, 4);
    const ease = lerp(m.pelvisEase, m.waistEase, smoothstep(0.25, 1.0, sRise));
    pt.x = side * lerp(pCrotch.x * side, hw + ease, b);
    pt.z = lerp(pCrotch.z, cZ, b);
    pt.y = lerp(m.yCrotch, m.yWaist, sRise);
  }
  return pt;
}

function buildPantsPanel(
  m: BottomGarmentMetrics,
  side: 1 | -1,
  isFront: boolean,
  rect: { x: number; y: number; w: number; h: number },
  segU: number,
  segV: number,
  crotchIv: number,
  inseamOnLeft: boolean
): THREE.BufferGeometry {
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  for (let iv = 0; iv <= segV; iv++) {
    const vNorm = iv / segV; // 0 = hem, 1 = waist
    for (let iu = 0; iu <= segU; iu++) {
      const u = iu / segU; // 0 = inseam/center, 1 = outseam
      const pt = evalPantsPoint(m, side, isFront, u, iv, segV, crotchIv);
      positions.push(pt.x, pt.y, pt.z);

      const uFrac = inseamOnLeft ? u : 1 - u;
      const uPx = rect.x + (0.04 + uFrac * 0.92) * rect.w;
      const vPx = rect.y + (1 - vNorm) * rect.h;
      const [uu, vv] = toUV(uPx, vPx);
      uvs.push(uu, vv);
    }
  }

  const row = segU + 1;
  const flip = (side > 0) !== isFront;
  for (let iv = 0; iv < segV; iv++) {
    for (let iu = 0; iu < segU; iu++) {
      const p0 = iv * row + iu;
      const p1 = p0 + 1;
      const p2 = p0 + row;
      const p3 = p2 + 1;
      if (!flip) {
        if ((iu + iv) % 2 === 0) indices.push(p0, p1, p3, p0, p3, p2);
        else indices.push(p0, p1, p2, p1, p3, p2);
      } else {
        if ((iu + iv) % 2 === 0) indices.push(p0, p3, p1, p0, p2, p3);
        else indices.push(p0, p2, p1, p1, p2, p3);
      }
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/** 360° closed thickened waistband loop (64 rings × 15 profile pts, stride = 15). */
function buildWaistband(m: BottomGarmentMetrics, segV: number, crotchIv: number): THREE.BufferGeometry {
  const segPerQuad = 16;
  const loopPts: THREE.Vector3[] = [];
  const pushArc = (side: 1 | -1, isFront: boolean, fromU: number, toU: number) => {
    for (let i = 0; i < segPerQuad; i++) {
      const u = lerp(fromU, toU, i / segPerQuad);
      loopPts.push(evalPantsPoint(m, side, isFront, u, segV, segV, crotchIv));
    }
  };
  // CCW from above: leftFront (0->1) -> leftBack (1->0) -> rightBack (0->1) -> rightFront (1->0)
  pushArc(1, true, 0, 1);
  pushArc(1, false, 1, 0);
  pushArc(-1, false, 0, 1);
  pushArc(-1, true, 1, 0);

  const nRings = loopPts.length; // 64
  const stride = 15;
  const center = new THREE.Vector3();
  for (const p of loopPts) center.add(p);
  center.divideScalar(nRings);

  const radials = loopPts.map((p) => new THREE.Vector3(p.x - center.x, 0, p.z - center.z).normalize());
  const up = new THREE.Vector3(0, 1, 0);
  const rect = BOTTOM_UV_RECTS.waistband;

  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  for (let i = 0; i <= nRings; i++) {
    const idx = i % nRings;
    const base = loopPts[idx];
    const rad = radials[idx];
    const uPx = rect.x + (i / nRings) * rect.w;

    for (let j = 0; j < stride; j++) {
      let rRad = 0;
      let rUp = 0;
      let vNorm = 0.5;
      if (j <= 6) {
        // Inner wall (-0.011 .. +0.014)
        const s = j / 6;
        rUp = -0.011 + s * 0.025;
        rRad = -0.0018;
        vNorm = 0.90 - s * 0.40;
      } else if (j === 7) {
        // Rounded top edge
        rUp = 0.015;
        rRad = 0.0014;
        vNorm = 0.06;
      } else {
        // Outer wall (+0.014 .. -0.012)
        const s = (14 - j) / 6;
        rUp = -0.012 + s * 0.026;
        rRad = 0.0028;
        vNorm = 0.08 + ((j - 7) / 7) * 0.84;
      }
      const pt = base.clone().addScaledVector(rad, rRad).addScaledVector(up, rUp);
      positions.push(pt.x, pt.y, pt.z);
      const [u, v] = toUV(uPx, rect.y + vNorm * rect.h);
      uvs.push(u, v);
    }
  }

  for (let i = 0; i < nRings; i++) {
    for (let j = 0; j < stride - 1; j++) {
      const a = i * stride + j;
      const b = a + 1;
      const c = a + stride;
      const d = c + 1;
      indices.push(a, d, c, a, b, d);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/** Closed cylindrical hem or ribbed ankle cuff ring around iv = 0 of one leg. */
function buildLegCuff(
  m: BottomGarmentMetrics,
  side: 1 | -1,
  segV: number,
  crotchIv: number
): THREE.BufferGeometry {
  const segLoop = 28;
  const loopPts: THREE.Vector3[] = [];
  for (let i = 0; i < segLoop / 2; i++) {
    loopPts.push(evalPantsPoint(m, side, true, i / (segLoop / 2), 0, segV, crotchIv));
  }
  for (let i = 0; i < segLoop / 2; i++) {
    loopPts.push(evalPantsPoint(m, side, false, 1 - i / (segLoop / 2), 0, segV, crotchIv));
  }
  const center = new THREE.Vector3();
  for (const p of loopPts) center.add(p);
  center.divideScalar(segLoop);
  const radials = loopPts.map((p) => new THREE.Vector3(p.x - center.x, 0, p.z - center.z).normalize());
  const up = new THREE.Vector3(0, 1, 0);

  const rect = BOTTOM_UV_RECTS.legCuffs;
  const halfRectH = rect.h * 0.44;
  const yOffRect = side > 0 ? rect.y : rect.y + rect.h * 0.52;
  const h = m.hemCuffHeight;
  const thick = m.hasRibCuffs ? 0.0055 : 0.0034;
  const segProf = 8;

  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  for (let i = 0; i <= segLoop; i++) {
    const idx = i % segLoop;
    const base = loopPts[idx];
    const rad = radials[idx];
    const uPx = rect.x + (i / segLoop) * rect.w;
    for (let j = 0; j <= segProf; j++) {
      const jt = j / segProf;
      const ang = jt * Math.PI * 2;
      const rib = m.hasRibCuffs ? Math.sin((i / segLoop) * Math.PI * 2 * 24) * 0.0005 : 0;
      const rRad = (Math.cos(ang) * 0.5 + 0.5) * thick + rib - 0.0012;
      const rUp = Math.sin(ang) * h * 0.5 + h * 0.28;
      const pt = base.clone().addScaledVector(rad, rRad).addScaledVector(up, rUp);
      positions.push(pt.x, pt.y, pt.z);
      const vNorm = 0.5 - Math.sin(ang) * 0.44;
      const [u, v] = toUV(uPx, yOffRect + vNorm * halfRectH);
      uvs.push(u, v);
    }
  }

  const row = segProf + 1;
  for (let i = 0; i < segLoop; i++) {
    for (let j = 0; j < segProf; j++) {
      const a = i * row + j;
      const b = a + 1;
      const c = a + row;
      const d = c + 1;
      indices.push(a, c, d, a, d, b);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/** Raised center-front J-fly placket mapped 1:1 to inner edge of leftFrontLeg. */
function buildFrontFly(m: BottomGarmentMetrics, segV: number, crotchIv: number): THREE.BufferGeometry {
  const segH = 14;
  const cols = 4;
  const ivStart = crotchIv + 2;
  const ivEnd = segV - 0.4;
  const halfW = 0.012;
  const proud = 0.0020;
  const rect = BOTTOM_UV_RECTS.leftFrontLeg;

  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  for (let r = 0; r <= segH; r++) {
    const f = r / segH;
    const iv = lerp(ivStart, ivEnd, f);
    const ptC = evalPantsPoint(m, 1, true, 0, Math.round(iv), segV, crotchIv);
    // Smooth interpolation between adjacent rows
    const loIv = Math.floor(iv);
    const hiIv = Math.min(segV, loIv + 1);
    const frac = iv - loIv;
    const pLo = evalPantsPoint(m, 1, true, 0, loIv, segV, crotchIv);
    const pHi = evalPantsPoint(m, 1, true, 0, hiIv, segV, crotchIv);
    ptC.copy(pLo).lerp(pHi, frac);
    // Gentle J-curve bottom sweep on viewer's right edge
    const jSweep = f < 0.22 ? Math.pow(1 - f / 0.22, 2) * 0.010 : 0;

    for (let c = 0; c <= cols; c++) {
      const cf = c / cols;
      const x = -halfW + cf * halfW * 2 - jSweep * cf;
      const zOff = c === 0 || c === cols ? 0.0005 : proud;
      positions.push(x, ptC.y, ptC.z + zOff);
      const uFrac = 0.90 + cf * 0.06;
      const vNorm = iv / segV;
      const [u, v] = toUV(rect.x + uFrac * rect.w, rect.y + (1 - vNorm) * rect.h);
      uvs.push(u, v);
    }
  }

  const row = cols + 1;
  for (let r = 0; r < segH; r++) {
    for (let c = 0; c < cols; c++) {
      const a = r * row + c;
      const b = a + 1;
      const d = a + row;
      const e = d + 1;
      indices.push(a, b, e, a, e, d);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/** 3D boxed side cargo pocket with top flap on outer mid-thigh. */
function buildCargoPocket(
  m: BottomGarmentMetrics,
  side: 1 | -1,
  segV: number,
  crotchIv: number
): THREE.BufferGeometry {
  const sLegLo = clamp((0.53 - m.yHem) / Math.max(0.05, m.yCrotch - m.yHem), 0.15, 0.85);
  const sLegHi = clamp((0.68 - m.yHem) / Math.max(0.05, m.yCrotch - m.yHem), 0.25, 0.95);
  const ivLo = Math.round(sLegLo * crotchIv);
  const ivHi = Math.max(ivLo + 3, Math.round(sLegHi * crotchIv));
  const rect = side > 0 ? BOTTOM_UV_RECTS.leftFrontLeg : BOTTOM_UV_RECTS.rightFrontLeg;

  const uSteps = 6;
  const vSteps = 6;
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  for (let r = 0; r <= vSteps; r++) {
    const vf = r / vSteps;
    const iv = lerp(ivLo, ivHi, vf);
    const loIv = Math.floor(iv);
    const hiIv = Math.min(crotchIv, loIv + 1);
    const frac = iv - loIv;
    const isFlap = vf > 0.72;
    const proud = isFlap ? 0.0135 : 0.010;

    for (let c = 0; c <= uSteps; c++) {
      const uf = c / uSteps;
      // Span from outer front (u=0.72) across outer seam (u=1.0) to outer back (u=0.76)
      const onFront = uf <= 0.5;
      const uVal = onFront ? lerp(0.70, 1.0, uf * 2) : lerp(1.0, 0.74, (uf - 0.5) * 2);
      const p0 = evalLegPoint(m, side, onFront, uVal, loIv / crotchIv);
      const p1 = evalLegPoint(m, side, onFront, uVal, hiIv / crotchIv);
      const pt = p0.lerp(p1, frac);

      const cx = sampleCurve(pt.y, LEG_CURVE, 1) * side;
      const cz = sampleCurve(pt.y, LEG_CURVE, 2);
      const outDir = new THREE.Vector3(pt.x - cx, 0, pt.z - cz).normalize();
      const edgeBevel = r === 0 || r === vSteps || c === 0 || c === uSteps ? 0.001 : proud;
      pt.addScaledVector(outDir, edgeBevel);
      positions.push(pt.x, pt.y, pt.z);

      const uPx = rect.x + (side > 0 ? lerp(0.08, 0.36, uf) : lerp(0.64, 0.92, uf)) * rect.w;
      const vNorm = iv / segV;
      const [u, v] = toUV(uPx, rect.y + (1 - vNorm) * rect.h);
      uvs.push(u, v);
    }
  }

  const row = uSteps + 1;
  for (let r = 0; r < vSteps; r++) {
    for (let c = 0; c < uSteps; c++) {
      const a = r * row + c;
      const b = a + 1;
      const d = a + row;
      const e = d + 1;
      if (side > 0) indices.push(a, b, e, a, e, d);
      else indices.push(a, e, b, a, d, e);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/** Unified multi-bone lower-body skin weighting with topological seam smoothing. */
function paintBottomGarmentWeights(
  rawParts: Array<{ name: string; geo: THREE.BufferGeometry }>,
  bones: MannequinBones
): void {
  const boneCount = bones.all.length;
  const iHips = bones.all.indexOf(bones.hips);
  const iSpine = bones.all.indexOf(bones.spine);
  const iLUp = bones.all.indexOf(bones.leftUpLeg);
  const iLLeg = bones.all.indexOf(bones.leftLeg);
  const iRUp = bones.all.indexOf(bones.rightUpLeg);
  const iRLeg = bones.all.indexOf(bones.rightLeg);

  let totalVerts = 0;
  const partOffsets: number[] = [];
  for (const p of rawParts) {
    partOffsets.push(totalVerts);
    totalVerts += p.geo.attributes.position.count;
  }

  const allPos = new Float32Array(totalVerts * 3);
  const fullWeights = new Float32Array(totalVerts * boneCount);
  const allIndices: number[] = [];

  for (let pi = 0; pi < rawParts.length; pi++) {
    const { name, geo } = rawParts[pi];
    const vOff = partOffsets[pi];
    const pos = geo.attributes.position as THREE.BufferAttribute;
    allPos.set(pos.array as Float32Array, vOff * 3);

    const idxAttr = geo.index;
    if (idxAttr) {
      for (let k = 0; k < idxAttr.count; k++) allIndices.push(idxAttr.getX(k) + vOff);
    }

    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const y = pos.getY(i);
      const base = (vOff + i) * boneCount;

      if (name === 'waistband' || y >= 0.88) {
        const spineW = smoothstep(0.92, 1.00, y) * 0.14;
        fullWeights[base + iHips] = 1 - spineW;
        fullWeights[base + iSpine] = spineW;
        continue;
      }

      const sideIsLeft =
        name === 'leftFrontLeg' || name === 'leftBackLeg' || name === 'leftLegCuff' || name === 'leftPocket'
          ? true
          : name === 'rightFrontLeg' || name === 'rightBackLeg' || name === 'rightLegCuff' || name === 'rightPocket'
          ? false
          : x >= 0;
      const upIdx = sideIsLeft ? iLUp : iRUp;
      const legIdx = sideIsLeft ? iLLeg : iRLeg;

      if (y >= 0.74) {
        const hipShare = smoothstep(0.74, 0.88, y);
        const legShare = 1 - hipShare;
        if (Math.abs(x) < 0.03) {
          fullWeights[base + iHips] = Math.max(hipShare, 0.70);
          const rem = 1 - fullWeights[base + iHips];
          fullWeights[base + iLUp] = rem * 0.5;
          fullWeights[base + iRUp] = rem * 0.5;
        } else {
          fullWeights[base + iHips] = hipShare;
          fullWeights[base + upIdx] = legShare;
        }
      } else if (y >= 0.56) {
        fullWeights[base + upIdx] = 1;
      } else if (y >= 0.40) {
        const upW = smoothstep(0.40, 0.56, y);
        fullWeights[base + upIdx] = upW;
        fullWeights[base + legIdx] = 1 - upW;
      } else {
        fullWeights[base + legIdx] = 1;
      }
    }
  }

  const { skinIndices, skinWeights, colors } = smoothSkinWeightsTopological(
    allPos,
    allIndices,
    boneCount,
    fullWeights,
    4,
    0.005
  );

  for (let pi = 0; pi < rawParts.length; pi++) {
    const geo = rawParts[pi].geo;
    const vOff = partOffsets[pi];
    const count = geo.attributes.position.count;
    geo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(skinIndices.slice(vOff * 4, (vOff + count) * 4), 4));
    geo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(skinWeights.slice(vOff * 4, (vOff + count) * 4), 4));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(colors.slice(vOff * 3, (vOff + count) * 3), 3));
  }
}

export interface BuiltBottomGarment {
  bottomType: Exclude<BottomGarmentType, 'none'>;
  paintableMeshes: THREE.SkinnedMesh[];
  clothController: PantsClothController;
  dispose: () => void;
}

export function buildBottomGarment(
  bottomType: Exclude<BottomGarmentType, 'none'>,
  bones: MannequinBones,
  skeleton: THREE.Skeleton,
  material: THREE.Material,
  root: THREE.Group
): BuiltBottomGarment {
  const m = BOTTOM_METRICS[bottomType];
  const segU = 14;
  const segV = bottomType === 'athletic-shorts' ? 18 : 34;
  const crotchIv = bottomType === 'athletic-shorts' ? 10 : 24;

  const rawParts: Array<{ name: string; geo: THREE.BufferGeometry }> = [
    { name: 'leftFrontLeg', geo: buildPantsPanel(m, 1, true, BOTTOM_UV_RECTS.leftFrontLeg, segU, segV, crotchIv, false) },
    { name: 'rightFrontLeg', geo: buildPantsPanel(m, -1, true, BOTTOM_UV_RECTS.rightFrontLeg, segU, segV, crotchIv, true) },
    { name: 'leftBackLeg', geo: buildPantsPanel(m, 1, false, BOTTOM_UV_RECTS.leftBackLeg, segU, segV, crotchIv, false) },
    { name: 'rightBackLeg', geo: buildPantsPanel(m, -1, false, BOTTOM_UV_RECTS.rightBackLeg, segU, segV, crotchIv, true) },
    { name: 'waistband', geo: buildWaistband(m, segV, crotchIv) },
    { name: 'leftLegCuff', geo: buildLegCuff(m, 1, segV, crotchIv) },
    { name: 'rightLegCuff', geo: buildLegCuff(m, -1, segV, crotchIv) },
  ];

  if (m.hasFly) {
    rawParts.push({ name: 'fly', geo: buildFrontFly(m, segV, crotchIv) });
  }
  if (m.hasCargoPockets) {
    rawParts.push({ name: 'leftPocket', geo: buildCargoPocket(m, 1, segV, crotchIv) });
    rawParts.push({ name: 'rightPocket', geo: buildCargoPocket(m, -1, segV, crotchIv) });
  }

  paintBottomGarmentWeights(rawParts, bones);

  const geometries: THREE.BufferGeometry[] = [];
  const paintableMeshes: THREE.SkinnedMesh[] = [];

  for (const part of rawParts) {
    geometries.push(part.geo);
    const mesh = new THREE.SkinnedMesh(part.geo, material);
    mesh.bind(skeleton);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.frustumCulled = false;
    mesh.name = `bottom_${part.name}`;
    mesh.userData.panel = part.name;
    mesh.userData.slot = 'bottom';
    root.add(mesh);
    paintableMeshes.push(mesh);
  }

  const clothController = new PantsClothController(root, paintableMeshes, bones, bottomType);

  return {
    bottomType,
    paintableMeshes,
    clothController,
    dispose: () => {
      clothController.dispose();
      for (const mesh of paintableMeshes) {
        mesh.parent?.remove(mesh);
      }
      for (const g of geometries) g.dispose();
    },
  };
}
