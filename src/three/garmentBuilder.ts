import * as THREE from 'three';
import {
  GARMENT_METRICS,
  UV_RECTS,
  neckDropFraction,
  torsoHalfWidthAt,
} from '../data/uvSpecs';
import { CANVAS_SIZE } from '../types/studio';
import type { CollarStyle, GarmentType, MannequinMode, MannequinModel } from '../types/studio';
import {
  ARM_REST_DROOP_RAD,
  GARMENT_CENTER_Y,
  LONG_ARM_REST_DROOP_RAD,
  buildFullKitExtras,
  buildMannequinMesh,
  createMannequinSkeleton,
} from './mannequinRig';
import type { MannequinBones } from './mannequinRig';
import { loadMintMannequinAsset, buildMintSkinnedMannequin } from './mintMannequin';
import { NeDOClothController } from './nedoCloth';
import { paintUnifiedGarmentWeights } from './skinWeights';

/** Shared watertight 2-manifold garment topology constants (~1.6-2.0cm isotropic triangles). */
const TORSO_SEG_U = 32; // must be even so centerline & snapped neck columns match exactly
const TORSO_SEG_V = 36;
const ARMPIT_IV = 26; // tArmpit = 26/36 = 0.722 -> world y ≈ 1.27m athletic armhole base
const N_ARM = TORSO_SEG_V - ARMPIT_IV; // 10 segments up front & down back of armhole
const SHOULDER_ROWS = 7; // 6 quad strips from front top edge -> shoulder ridge -> back top edge
const SLEEVE_SEG_AROUND = N_ARM + (SHOULDER_ROWS - 1) + N_ARM; // 26 exact 1:1 welded perimeter vertices!
const SHOULDER_DOME_HEIGHT = 0.005;

/** Convert canonical 2048px UV coords (top-left origin) to Three.js UV (bottom-left origin). */
function toUV(px: number, py: number): [number, number] {
  return [px / CANVAS_SIZE, 1 - py / CANVAS_SIZE];
}

/**
 * Snaps neckHalf to an exact column index of the torso U grid so front, back,
 * and shoulder seams weld 1:1 with 0.000mm gap and ZERO non-manifold T-junctions!
 */
function snappedNeckInfo(metrics: (typeof GARMENT_METRICS)['soccer-jersey']): {
  neckCols: number; // columns from center to neck edge (in half-grid units)
  neckHalf: number;
  shoulderSegs: number;
} {
  const halfU = TORSO_SEG_U / 2; // 16
  const maxW = Math.max(metrics.halfWidthHem, metrics.halfWidthChest, metrics.halfWidthShoulder);
  const rawHalf = metrics.neckHalfFraction * (metrics.halfWidthShoulder / maxW);
  const neckCols = Math.max(4, Math.min(halfU - 4, Math.round(rawHalf * halfU)));
  return {
    neckCols,
    neckHalf: neckCols / halfU,
    shoulderSegs: halfU - neckCols,
  };
}

/**
 * Smooth organic cloth ripple strictly multiplied by (1 - sn²) * sin(t·π) so boundary
 * seams (|sn| = 1 sides, t = 1 shoulder, t = 0 hem) stay 0.000mm watertight for welding!
 */
function clothRipple(sn: number, t: number, isFront: boolean): number {
  const phase = isFront ? 0.0 : 1.7;
  const seamFade = Math.max(0, 1 - sn * sn) * Math.sin(t * Math.PI);
  const hemWeight = Math.pow(1 - t, 1.5) * seamFade;
  const wave1 = Math.sin(sn * Math.PI * 3.0 + phase) * 0.0032 * hemWeight;
  const wave2 = Math.cos(sn * Math.PI * 5.0 - phase * 0.6) * 0.0012 * hemWeight;
  const waistFold = Math.exp(-Math.pow((t - 0.36) * 4.5, 2)) * Math.cos(sn * 2.5 + 0.4) * 0.0012 * seamFade;
  return wave1 + wave2 + waistFold;
}

/** Anatomical human spine S-curve Z offset matching measured Mint.gg centerline across t ∈ [0..1]. */
function spineCenterZ(t: number): number {
  const lumbar = Math.exp(-Math.pow((t - 0.36) * 3.0, 2)) * 0.022;
  const upperBack = -Math.pow(Math.max(0, (t - 0.50) / 0.50), 1.35) * 0.036;
  return lumbar + upperBack;
}

/**
 * Evaluates a 3D point on the Front (+1) or Back (-1) torso panel (local torso space y ∈ [-H/2..+H/2]).
 * Above tArmpit, smoothly opens a real anatomical teardrop armhole along |sn| = 1 so sleeves
 * weld directly onto an open perimeter with ZERO closed torso wall slicing through the shoulder!
 */
function evalTorsoPoint(
  metrics: (typeof GARMENT_METRICS)['soccer-jersey'],
  collar: CollarStyle,
  sn: number,
  t: number,
  isFront: boolean
): THREE.Vector3 {
  const maxW = Math.max(metrics.halfWidthHem, metrics.halfWidthChest, metrics.halfWidthShoulder);
  const hw = torsoHalfWidthAt(metrics, t) * maxW;
  const x = sn * hw;

  const yHem = -metrics.torsoHeight * 0.5 - metrics.hemCurve * (1 - sn * sn);
  const { neckHalf } = snappedNeckInfo(metrics);
  const shoulderSlope =
    Math.abs(sn) > neckHalf
      ? Math.pow((Math.abs(sn) - neckHalf) / Math.max(0.01, 1 - neckHalf), 1.25) * metrics.shoulderDrop
      : 0;
  const outerBevel = Math.pow(Math.max(0, Math.abs(sn) - 0.78) / 0.22, 2.0) * 0.008;
  const neckDrop = neckDropFraction(sn, isFront, collar, neckHalf) * metrics.torsoHeight;
  const yTop = metrics.torsoHeight * 0.5 - shoulderSlope - outerBevel - neckDrop;
  const y = yHem + (yTop - yHem) * t;

  // Rounded superellipse cross-section closing to z = spineCenterZ(t) at |sn| = 1 below armpit
  const sideRounded = Math.pow(Math.max(0, 1 - Math.pow(Math.abs(sn), 2.3)), 0.52);

  let depthBase: number;
  if (isFront) {
    const chestPeak = Math.exp(-Math.pow((t - 0.68) * 2.1, 2));
    depthBase =
      metrics.frontDepthHem * (1 - t) +
      metrics.frontDepthChest * t * (0.80 + 0.26 * chestPeak);
    depthBase *= 1 - 0.18 * Math.pow(Math.max(0, (t - 0.78) / 0.22), 1.45);
  } else {
    const backPeak = Math.exp(-Math.pow((t - 0.72) * 2.1, 2));
    const lumbarScoop = Math.exp(-Math.pow((t - 0.34) * 3.0, 2)) * 0.008;
    depthBase =
      metrics.backDepthHem * (1 - t) +
      metrics.backDepthChest * t * (0.82 + 0.24 * backPeak) -
      lumbarScoop;
    depthBase *= 1 - 0.10 * Math.pow(Math.max(0, (t - 0.80) / 0.20), 1.45);
  }

  // Real armhole opening above tArmpit: strictly 0 below armpit for watertight side seams,
  // opening cleanly to front=+armOpen / back=-armOpen at |sn|=1 above armpit!
  const tArmpit = ARMPIT_IV / TORSO_SEG_V;
  let armOpen = 0;
  if (t > tArmpit) {
    const uArm = (t - tArmpit) / Math.max(1e-4, 1 - tArmpit);
    const halfOpen = metrics.hasSleeves ? metrics.sleeveRadiusTopZ * 0.88 : 0.064;
    armOpen = halfOpen * Math.sin(uArm * Math.PI * 0.78);
  }

  // Tight tailored athletic ease (1.03 at hem -> 1.01 at shoulders) before exact bodyField shrink-wrap!
  const clearance = 1.03 - t * 0.02;
  const centerZ = spineCenterZ(t);
  const ripple = clothRipple(sn, t, isFront) * (0.35 + 0.65 * sideRounded);
  const depthZ = depthBase * clearance * sideRounded + armOpen * Math.pow(Math.abs(sn), 2.4) + ripple;
  const z = (isFront ? 1 : -1) * depthZ + centerZ;
  return new THREE.Vector3(x, y, z);
}

/** Evaluates a point on the shoulder seam cap matching Front (f=0) and Back (f=1) identically. */
function evalShoulderPoint(
  metrics: (typeof GARMENT_METRICS)['soccer-jersey'],
  collar: CollarStyle,
  sn: number,
  kNorm: number, // 0 at neck rim -> 1 at outer shoulder/armhole edge
  f: number // 0 at front top edge -> 1 at back top edge
): THREE.Vector3 {
  const pf = evalTorsoPoint(metrics, collar, sn, 1, true);
  const pb = evalTorsoPoint(metrics, collar, sn, 1, false);
  const pt = pf.clone().lerp(pb, f);
  // Subtle fitted dome hugging Mint.gg trapezius (strictly 0 at f=0 and f=1 for watertight weld!)
  pt.y += Math.sin(f * Math.PI) * SHOULDER_DOME_HEIGHT * (0.35 + 0.65 * Math.sin(kNorm * Math.PI * 0.85));
  return pt;
}

/**
 * Returns the exact 26-vertex cyclic armhole perimeter loop (in local torso space)
 * matching Front outer edge (iv=ARMPIT_IV..TORSO_SEG_V), Shoulder outer edge (r=1..SHOULDER_ROWS-2),
 * and Back outer edge (iv=TORSO_SEG_V..ARMPIT_IV+1) to 0.0000mm for 1:1 2-manifold welding!
 */
function evalArmholeLoop(
  metrics: (typeof GARMENT_METRICS)['soccer-jersey'],
  collar: CollarStyle,
  side: -1 | 1
): THREE.Vector3[] {
  const loop: THREE.Vector3[] = [];
  // 1. Front armhole edge going UP from underarm pit (iv=ARMPIT_IV) to front shoulder corner (iv=TORSO_SEG_V)
  for (let iv = ARMPIT_IV; iv <= TORSO_SEG_V; iv++) {
    loop.push(evalTorsoPoint(metrics, collar, side, iv / TORSO_SEG_V, true));
  }
  // 2. Shoulder cap outer edge going front -> ridge -> back (excluding endpoints already in Front/Back)
  for (let r = 1; r < SHOULDER_ROWS - 1; r++) {
    const f = r / (SHOULDER_ROWS - 1);
    loop.push(evalShoulderPoint(metrics, collar, side, 1.0, f));
  }
  // 3. Back armhole edge going DOWN from back shoulder corner (iv=TORSO_SEG_V) to just above underarm pit
  for (let iv = TORSO_SEG_V; iv >= ARMPIT_IV + 1; iv--) {
    loop.push(evalTorsoPoint(metrics, collar, side, iv / TORSO_SEG_V, false));
  }
  return loop;
}

/** Builds Front or Back torso panel (32×36 grid) with isotropic alternating diagonals! */
function buildTorsoPanel(
  garment: GarmentType,
  collar: CollarStyle,
  isFront: boolean
): THREE.BufferGeometry {
  const metrics = GARMENT_METRICS[garment];
  const rect = isFront ? UV_RECTS.front : UV_RECTS.back;
  const segU = TORSO_SEG_U;
  const segV = TORSO_SEG_V;

  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  const maxW = Math.max(metrics.halfWidthHem, metrics.halfWidthChest, metrics.halfWidthShoulder);

  for (let iv = 0; iv <= segV; iv++) {
    const t = iv / segV;
    for (let iu = 0; iu <= segU; iu++) {
      const s = iu / segU;
      const sn = isFront ? -1 + 2 * s : 1 - 2 * s;
      const p = evalTorsoPoint(metrics, collar, sn, t, isFront);
      positions.push(p.x, p.y, p.z);

      const xNorm = p.x / maxW;
      const uCanvas = rect.x + rect.w * (0.5 + (isFront ? xNorm : -xNorm) * 0.49);
      const yFracFromTop = (metrics.torsoHeight * 0.5 - p.y) / metrics.torsoHeight;
      const vCanvas = rect.y + Math.max(0, Math.min(1, yFracFromTop)) * rect.h;
      const [u, v] = toUV(uCanvas, vCanvas);
      uvs.push(u, v);
    }
  }

  for (let iv = 0; iv < segV; iv++) {
    for (let iu = 0; iu < segU; iu++) {
      const a = iv * (segU + 1) + iu;
      const b = a + 1;
      const c = a + (segU + 1);
      const d = c + 1;
      if ((iu + iv) % 2 === 0) indices.push(a, b, d, a, d, c);
      else indices.push(a, b, c, b, d, c);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/** High-density shoulder seam bridge whose front/back edges match torso grid vertices 1:1! */
function buildShoulderCapAndSeams(garment: GarmentType, collar: CollarStyle): THREE.BufferGeometry {
  const metrics = GARMENT_METRICS[garment];
  const maxW = Math.max(metrics.halfWidthHem, metrics.halfWidthChest, metrics.halfWidthShoulder);
  const { neckHalf, shoulderSegs } = snappedNeckInfo(metrics);
  const rect = UV_RECTS.front;
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  const sides = [-1, 1] as const;
  const seg = shoulderSegs;
  const rows = SHOULDER_ROWS;
  let vertOffset = 0;

  for (const side of sides) {
    for (let i = 0; i <= seg; i++) {
      const k = i / seg;
      const sn = side * (neckHalf + (1 - neckHalf) * k);
      const uPx = rect.x + rect.w * (0.5 + ((sn * metrics.halfWidthShoulder) / maxW) * 0.49);
      const [u, v] = toUV(uPx, rect.y + 8);

      for (let r = 0; r < rows; r++) {
        const f = r / (rows - 1);
        const pt = evalShoulderPoint(metrics, collar, sn, k, f);
        positions.push(pt.x, pt.y, pt.z);
        uvs.push(u, v);
      }
    }
    for (let i = 0; i < seg; i++) {
      const a = vertOffset + i * rows;
      for (let j = 0; j < rows - 1; j++) {
        const p0 = a + j;
        const p1 = p0 + 1;
        const p2 = p0 + rows;
        const p3 = p2 + 1;
        if (side > 0) {
          if ((i + j) % 2 === 0) indices.push(p0, p2, p3, p0, p3, p1);
          else indices.push(p0, p2, p1, p1, p2, p3);
        } else {
          if ((i + j) % 2 === 0) indices.push(p0, p3, p2, p0, p1, p3);
          else indices.push(p0, p1, p2, p1, p3, p2);
        }
      }
    }
    vertOffset += (seg + 1) * rows;
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/** High-resolution seamless ribbed collar band hugging the exact neckline curve (slave-conformed!). */
function buildCollarBand(garment: GarmentType, collar: CollarStyle): THREE.BufferGeometry {
  const metrics = GARMENT_METRICS[garment];
  const { neckHalf } = snappedNeckInfo(metrics);
  const segLoop = 96;
  const segProfile = 14;
  const rect = UV_RECTS.collar;

  const loopPts: THREE.Vector3[] = [];
  const halfSteps = segLoop / 2;
  for (let i = 0; i < halfSteps; i++) {
    const k = i / halfSteps;
    const sn = -neckHalf + 2 * neckHalf * k;
    loopPts.push(evalTorsoPoint(metrics, collar, sn, 1, true));
  }
  for (let i = 0; i < halfSteps; i++) {
    const k = i / halfSteps;
    const sn = neckHalf - 2 * neckHalf * k;
    loopPts.push(evalTorsoPoint(metrics, collar, sn, 1, false));
  }

  for (let pass = 0; pass < 3; pass++) {
    const copy = loopPts.map((p) => p.clone());
    for (let i = 0; i < segLoop; i++) {
      if (collar === 'v-neck' && i === Math.round(halfSteps * 0.5)) continue;
      const prev = copy[(i - 1 + segLoop) % segLoop];
      const next = copy[(i + 1) % segLoop];
      loopPts[i].lerp(prev.clone().add(next).multiplyScalar(0.5), 0.35);
    }
  }

  const neckCenter = new THREE.Vector3(0, 0, 0);
  for (const p of loopPts) neckCenter.add(p);
  neckCenter.divideScalar(loopPts.length);

  const radials: THREE.Vector3[] = [];
  for (let i = 0; i < segLoop; i++) {
    const curr = loopPts[i];
    radials.push(new THREE.Vector3(curr.x - neckCenter.x, 0.08, curr.z - neckCenter.z).normalize());
  }

  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  const collarH = collar === 'mandarin' ? 0.032 : metrics.collarThickness * 1.85;
  const collarThick = metrics.collarThickness * 0.65;

  for (let i = 0; i <= segLoop; i++) {
    const idx = i % segLoop;
    const curr = loopPts[idx];
    const rPrev = radials[(idx - 1 + segLoop) % segLoop];
    const rNext = radials[(idx + 1) % segLoop];
    const radial = radials[idx].clone().add(rPrev).add(rNext).normalize();
    const up = new THREE.Vector3(0, 1, 0);

    for (let j = 0; j <= segProfile; j++) {
      const ang = (j / segProfile) * Math.PI * 2;
      const rRad = Math.cos(ang) * collarThick;
      const rUp = Math.sin(ang) * collarH * 0.5 + collarH * 0.10 - 0.003;
      const rib = Math.sin((i / segLoop) * Math.PI * 2 * 56) * 0.0003;
      const pt = curr
        .clone()
        .addScaledVector(radial, rRad + rib)
        .addScaledVector(up, rUp);
      positions.push(pt.x, pt.y, pt.z);

      const uPx = rect.x + (i / segLoop) * rect.w;
      const vPx = rect.y + (0.5 - Math.sin(ang) * 0.44) * rect.h;
      const [u, v] = toUV(uPx, vPx);
      uvs.push(u, v);
    }
  }

  for (let i = 0; i < segLoop; i++) {
    for (let j = 0; j < segProfile; j++) {
      const a = i * (segProfile + 1) + j;
      const b = a + 1;
      const c = a + (segProfile + 1);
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

/**
 * Watertight 1:1 armhole-welded sleeve (26 × 14 short / 26 × 24 long) coaxial with
 * the updated Mint.gg arm pivot (±0.182, 1.410, -0.046) -> elbow (z=-0.040).
 * Row il=0 matches `evalArmholeLoop()` to 0.000mm for true 2-manifold seam welding!
 */
function buildSleeve(
  garment: GarmentType,
  collar: CollarStyle,
  side: -1 | 1
): { sleeveGeo: THREE.BufferGeometry; cuffGeo: THREE.BufferGeometry } {
  const metrics = GARMENT_METRICS[garment];
  const rect =
    side > 0
      ? metrics.isLongSleeve
        ? UV_RECTS.leftSleeveLong
        : UV_RECTS.leftSleeveShort
      : metrics.isLongSleeve
      ? UV_RECTS.rightSleeveLong
      : UV_RECTS.rightSleeveShort;

  const armLoop = evalArmholeLoop(metrics, collar, side);
  const segAround = SLEEVE_SEG_AROUND; // 26 === armLoop.length
  const segLen = metrics.isLongSleeve ? 24 : 14;

  // Armhole centroid for exact angular mapping of loop vertices onto cylindrical sleeve cross-sections
  const loopCenter = new THREE.Vector3();
  for (const p of armLoop) loopCenter.add(p);
  loopCenter.divideScalar(armLoop.length);

  // Coaxial with updated skeleton arm joint world pivot (±0.182, 1.410, -0.046) -> elbow z=-0.040
  const droop = metrics.isLongSleeve ? LONG_ARM_REST_DROOP_RAD : ARM_REST_DROOP_RAD;
  const armDirX = side * Math.cos(droop);
  const armDirY = -Math.sin(droop);
  const boneX = side * 0.182;
  const boneY = 1.410 - GARMENT_CENTER_Y;
  const boneZ = -0.046;

  const p0 = loopCenter.clone();
  const p1 = new THREE.Vector3(
    boneX + armDirX * metrics.sleeveLength * 0.45,
    boneY + armDirY * metrics.sleeveLength * 0.45,
    boneZ + 0.002
  );
  const p2 = new THREE.Vector3(
    boneX + side * Math.cos(droop + 0.05) * metrics.sleeveLength,
    boneY - Math.sin(droop + 0.05) * metrics.sleeveLength,
    boneZ + (metrics.isLongSleeve ? 0.024 : 0.006)
  );
  const curve = new THREE.QuadraticBezierCurve3(p0, p1, p2);

  // Compute reference frame along the sleeve axis
  const frameAt = (t: number) => {
    const center = curve.getPoint(t);
    const tangent = curve.getTangent(t).normalize();
    const forward = new THREE.Vector3(0, 0, 1);
    const topDir = new THREE.Vector3().crossVectors(tangent, forward).normalize();
    if (topDir.y < 0) topDir.negate();
    const frontDir = new THREE.Vector3().crossVectors(topDir, tangent).normalize();
    if (frontDir.z < 0) frontDir.negate();
    return { center, tangent, topDir, frontDir };
  };

  // Measure unwrapped armhole angles in (f0.topDir, f0.frontDir) and blend 50% toward uniform
  // spacing with the same winding direction for smooth, twist-free, even cuff quads!
  const f0 = frameAt(0);
  const rawAngles: number[] = armLoop.map((p) => {
    const rel = p.clone().sub(loopCenter);
    const dy = rel.dot(f0.topDir);
    const dz = rel.dot(f0.frontDir);
    return Math.atan2(dz, dy);
  });
  const unwrappedAngles: number[] = [rawAngles[0]];
  for (let i = 1; i < segAround; i++) {
    let delta = rawAngles[i] - rawAngles[i - 1];
    while (delta > Math.PI) delta -= Math.PI * 2;
    while (delta < -Math.PI) delta += Math.PI * 2;
    unwrappedAngles.push(unwrappedAngles[i - 1] + delta);
  }
  let wrapEndDelta = rawAngles[0] - rawAngles[segAround - 1];
  while (wrapEndDelta > Math.PI) wrapEndDelta -= Math.PI * 2;
  while (wrapEndDelta < -Math.PI) wrapEndDelta += Math.PI * 2;
  const totalSweep = unwrappedAngles[segAround - 1] + wrapEndDelta - unwrappedAngles[0];
  const windSign = totalSweep >= 0 ? 1 : -1;
  const cuffAngles: number[] = unwrappedAngles.map((ang, i) => {
    const uniformAng = unwrappedAngles[0] + windSign * (i / segAround) * Math.PI * 2;
    return ang * 0.5 + uniformAng * 0.5;
  });

  const endFrame = frameAt(1);
  const cuffPts: THREE.Vector3[] = [];
  for (let ia = 0; ia < segAround; ia++) {
    const th = cuffAngles[ia];
    cuffPts.push(
      endFrame.center
        .clone()
        .addScaledVector(endFrame.topDir, Math.cos(th) * metrics.sleeveRadiusEnd)
        .addScaledVector(endFrame.frontDir, Math.sin(th) * metrics.sleeveRadiusEnd * 0.96)
    );
  }

  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  const ringCenters: THREE.Vector3[] = [];

  for (let il = 0; il <= segLen; il++) {
    const t = il / segLen;
    const { center, topDir, frontDir } = frameAt(t);
    ringCenters.push(center);

    for (let ia = 0; ia <= segAround; ia++) {
      const idxLoop = ia % segAround;
      let pt: THREE.Vector3;
      if (il === 0) {
        // Exact 0.000mm match to torso + shoulder armhole edge for watertight 2-manifold weld!
        pt = armLoop[idxLoop].clone();
      } else {
        const th = cuffAngles[idxLoop];
        const outDir = topDir
          .clone()
          .multiplyScalar(Math.cos(th))
          .addScaledVector(frontDir, Math.sin(th))
          .normalize();
        // Gentle convex bow over the outer deltoid cap (cos(th) > 0), tiny bow under armpit so meridians stay 100% monotonic!
        const deltoidBow = Math.sin(t * Math.PI) * (0.004 + 0.014 * Math.max(0, Math.cos(th)));
        pt = armLoop[idxLoop].clone().lerp(cuffPts[idxLoop], t).addScaledVector(outDir, deltoidBow);
      }
      positions.push(pt.x, pt.y, pt.z);

      const s = ia / segAround;
      const taperScale = 1 - (1 - (metrics.isLongSleeve ? 0.62 : 0.84)) * t;
      const uPx = rect.x + rect.w * (0.5 + (s - 0.5) * taperScale);
      const vPx = rect.y + (0.04 + t * 0.96) * rect.h;
      const [u, v] = toUV(uPx, vPx);
      uvs.push(u, v);
    }
  }

  for (let il = 0; il < segLen; il++) {
    for (let ia = 0; ia < segAround; ia++) {
      const a = il * (segAround + 1) + ia;
      const b = a + 1;
      const c = a + (segAround + 1);
      const d = c + 1;
      if ((il + ia) % 2 === 0) indices.push(a, b, d, a, d, c);
      else indices.push(a, b, c, b, d, c);
    }
  }

  // Explicitly guarantee outward triangle winding for both left & right sleeves!
  const vA = new THREE.Vector3();
  const vB = new THREE.Vector3();
  const vC = new THREE.Vector3();
  const e1 = new THREE.Vector3();
  const e2 = new THREE.Vector3();
  const fn = new THREE.Vector3();
  const triMid = new THREE.Vector3();
  let outwardDot = 0;
  for (let k = 0; k < indices.length; k += 3) {
    const i0 = indices[k];
    const i1 = indices[k + 1];
    const i2 = indices[k + 2];
    vA.fromArray(positions, i0 * 3);
    vB.fromArray(positions, i1 * 3);
    vC.fromArray(positions, i2 * 3);
    e1.subVectors(vB, vA);
    e2.subVectors(vC, vA);
    fn.crossVectors(e1, e2);
    triMid.copy(vA).add(vB).add(vC).multiplyScalar(1 / 3);
    const il = Math.min(segLen, Math.floor(i0 / (segAround + 1)));
    outwardDot += fn.dot(triMid.sub(ringCenters[il]));
  }
  if (outwardDot < 0) {
    for (let k = 0; k < indices.length; k += 3) {
      const tmp = indices[k + 1];
      indices[k + 1] = indices[k + 2];
      indices[k + 2] = tmp;
    }
  }

  const sleeveGeo = new THREE.BufferGeometry();
  sleeveGeo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  sleeveGeo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  sleeveGeo.setIndex(indices);
  sleeveGeo.computeVertexNormals();

  // Cuff trim band mapped to UV_RECTS.cuffs (driven as live slave ring in NeDOClothController!)
  const cuffRect = UV_RECTS.cuffs;
  const cuffBandLen = metrics.isLongSleeve ? 0.042 : 0.020;
  const cuffPos: number[] = [];
  const cuffUV: number[] = [];
  const cuffIdx: number[] = [];
  const bandSegs = 4;

  for (let il = 0; il <= bandSegs; il++) {
    const bt = il / bandSegs;
    const bulge = Math.sin(bt * Math.PI) * 0.0020 + 0.0014;
    const offset = -cuffBandLen * (1 - bt);
    const ry = metrics.sleeveRadiusEnd + bulge;
    const rz = metrics.sleeveRadiusEnd * 0.96 + bulge;

    for (let ia = 0; ia <= segAround; ia++) {
      const theta = cuffAngles[ia % segAround];
      const pt = endFrame.center
        .clone()
        .addScaledVector(endFrame.tangent, offset)
        .addScaledVector(endFrame.topDir, Math.cos(theta) * ry)
        .addScaledVector(endFrame.frontDir, Math.sin(theta) * rz);
      cuffPos.push(pt.x, pt.y, pt.z);
      const s = ia / segAround;
      const uPx = cuffRect.x + s * cuffRect.w;
      const vPx = cuffRect.y + (side > 0 ? bt * 0.45 : 0.55 + bt * 0.45) * cuffRect.h;
      const [u, v] = toUV(uPx, vPx);
      cuffUV.push(u, v);
    }
  }
  for (let il = 0; il < bandSegs; il++) {
    for (let ia = 0; ia < segAround; ia++) {
      const a = il * (segAround + 1) + ia;
      const b = a + 1;
      const c = a + (segAround + 1);
      const d = c + 1;
      cuffIdx.push(a, b, d, a, d, c);
    }
  }
  // Match outward cuff winding as well
  let cuffDot = 0;
  for (let k = 0; k < cuffIdx.length; k += 3) {
    vA.fromArray(cuffPos, cuffIdx[k] * 3);
    vB.fromArray(cuffPos, cuffIdx[k + 1] * 3);
    vC.fromArray(cuffPos, cuffIdx[k + 2] * 3);
    e1.subVectors(vB, vA);
    e2.subVectors(vC, vA);
    fn.crossVectors(e1, e2);
    triMid.copy(vA).add(vB).add(vC).multiplyScalar(1 / 3);
    cuffDot += fn.dot(triMid.sub(endFrame.center));
  }
  if (cuffDot < 0) {
    for (let k = 0; k < cuffIdx.length; k += 3) {
      const tmp = cuffIdx[k + 1];
      cuffIdx[k + 1] = cuffIdx[k + 2];
      cuffIdx[k + 2] = tmp;
    }
  }

  const cuffGeo = new THREE.BufferGeometry();
  cuffGeo.setAttribute('position', new THREE.Float32BufferAttribute(cuffPos, 3));
  cuffGeo.setAttribute('uv', new THREE.Float32BufferAttribute(cuffUV, 2));
  cuffGeo.setIndex(cuffIdx);
  cuffGeo.computeVertexNormals();

  return { sleeveGeo, cuffGeo };
}

/** High-resolution bottom stitched hem lip (64 segs matching Front/Back hem, slave-bound to cloth!). */
function buildBottomHem(garment: GarmentType, collar: CollarStyle): THREE.BufferGeometry {
  const metrics = GARMENT_METRICS[garment];
  const seg = TORSO_SEG_U * 2; // 64
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  const hemH = 0.013;
  const rect = UV_RECTS.front;

  const loop: THREE.Vector3[] = [];
  for (let i = 0; i < TORSO_SEG_U; i++) {
    const sn = -1 + (2 * i) / TORSO_SEG_U;
    loop.push(evalTorsoPoint(metrics, collar, sn, 0, true));
  }
  for (let i = 0; i < TORSO_SEG_U; i++) {
    const sn = 1 - (2 * i) / TORSO_SEG_U;
    loop.push(evalTorsoPoint(metrics, collar, sn, 0, false));
  }

  for (let i = 0; i <= seg; i++) {
    const p = loop[i % seg];
    const radial = new THREE.Vector3(p.x, 0, p.z).normalize();
    const outTop = p.clone().add(new THREE.Vector3(0, hemH, 0)).addScaledVector(radial, 0.0018);
    const outBot = p.clone().addScaledVector(radial, 0.0010);
    const inBot = p.clone().addScaledVector(radial, -0.0022);
    const [u, v] = toUV(rect.x + (i / seg) * rect.w, rect.y + rect.h - 6);
    positions.push(outTop.x, outTop.y, outTop.z, outBot.x, outBot.y, outBot.z, inBot.x, inBot.y, inBot.z);
    uvs.push(u, v, u, v, u, v);
  }

  for (let i = 0; i < seg; i++) {
    const a = i * 3;
    indices.push(a, a + 1, a + 4, a, a + 4, a + 3);
    indices.push(a + 1, a + 2, a + 5, a + 1, a + 5, a + 4);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

export interface BuiltRiggedGarment {
  root: THREE.Group;
  bones: MannequinBones;
  skeleton: THREE.Skeleton;
  paintableMeshes: THREE.SkinnedMesh[];
  clothController: NeDOClothController;
  garmentVertexCount: number;
  colliderCount: number;
  mannequinMesh: THREE.SkinnedMesh;
  mintMannequinMesh: THREE.SkinnedMesh | null;
  mannequinMaterial: THREE.MeshStandardMaterial;
  shortsMesh: THREE.SkinnedMesh;
  socksMesh: THREE.SkinnedMesh;
  shortsMaterial: THREE.MeshStandardMaterial;
  socksMaterial: THREE.MeshStandardMaterial;
  setMannequinMode: (mode: MannequinMode) => void;
  setMannequinModel: (model: MannequinModel) => void;
  setFullKit: (enabled: boolean, shortsColor: string, socksColor: string) => void;
  dispose: () => void;
}

/**
 * Builds the complete articulated Mixamo-rigged mannequin (supports natural Mint.gg CC0
 * GLB and procedural fallback) + watertight 2-manifold tailored garment with real armhole
 * openings + unified multi-bone weight painting + NeDO-Web-Sim / XPBD-NeDO cloth engine!
 */
export function buildRiggedGarment(
  garment: GarmentType,
  collar: CollarStyle,
  outerMaterial: THREE.MeshPhysicalMaterial,
  baseColor: string
): BuiltRiggedGarment {
  void baseColor;
  const root = new THREE.Group();
  root.name = `rigged_${garment}`;

  const bones = createMannequinSkeleton(garment);
  root.add(bones.hips);
  const skeleton = new THREE.Skeleton(bones.all);

  const geometries: THREE.BufferGeometry[] = [];
  const paintableMeshes: THREE.SkinnedMesh[] = [];

  const mannequinMaterial = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#dfe2e7'),
    roughness: 0.62,
    metalness: 0.04,
  });
  const mannequinMesh = buildMannequinMesh(bones, garment, mannequinMaterial);
  mannequinMesh.bind(skeleton);
  root.add(mannequinMesh);
  geometries.push(mannequinMesh.geometry);

  const shortsMaterial = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#f1f3f6'),
    roughness: 0.85,
    metalness: 0.0,
  });
  const socksMaterial = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#f1f3f6'),
    roughness: 0.88,
    metalness: 0.0,
  });
  const [shortsMesh, socksMesh] = buildFullKitExtras(bones, shortsMaterial, socksMaterial);
  shortsMesh.bind(skeleton);
  socksMesh.bind(skeleton);
  root.add(shortsMesh);
  root.add(socksMesh);
  geometries.push(shortsMesh.geometry, socksMesh.geometry);

  // Build all raw panels first so ONE unified continuous multi-bone weight paint + smoothing pass runs across ALL seams!
  const rawParts: Array<{ name: string; geo: THREE.BufferGeometry }> = [
    { name: 'front', geo: buildTorsoPanel(garment, collar, true) },
    { name: 'back', geo: buildTorsoPanel(garment, collar, false) },
    { name: 'shoulders', geo: buildShoulderCapAndSeams(garment, collar) },
    { name: 'collar', geo: buildCollarBand(garment, collar) },
    { name: 'hem', geo: buildBottomHem(garment, collar) },
  ];

  const metrics = GARMENT_METRICS[garment];
  if (metrics.hasSleeves) {
    const left = buildSleeve(garment, collar, 1);
    const right = buildSleeve(garment, collar, -1);
    rawParts.push(
      { name: 'leftSleeve', geo: left.sleeveGeo },
      { name: 'leftCuff', geo: left.cuffGeo },
      { name: 'rightSleeve', geo: right.sleeveGeo },
      { name: 'rightCuff', geo: right.cuffGeo }
    );
  }

  paintUnifiedGarmentWeights(rawParts, bones, garment);

  let garmentVertexCount = 0;
  for (const part of rawParts) {
    garmentVertexCount += part.geo.attributes.position.count;
    geometries.push(part.geo);

    const mesh = new THREE.SkinnedMesh(part.geo, outerMaterial);
    mesh.bind(skeleton);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.frustumCulled = false;
    mesh.name = part.name;
    mesh.userData.panel = part.name;
    root.add(mesh);
    paintableMeshes.push(mesh);
  }

  bones.hips.updateMatrixWorld(true);
  skeleton.calculateInverses();

  const clothController = new NeDOClothController(root, paintableMeshes, bones);

  let currentMode: MannequinMode = 'matte-white';
  let currentModel: MannequinModel = 'mint';
  let currentShowKit = true;
  let disposed = false;

  const getActiveMannequin = () =>
    currentModel === 'mint' && built.mintMannequinMesh ? built.mintMannequinMesh : mannequinMesh;

  // Initial collider fit to fallback procedural mannequin while Mint.gg loads
  clothController.refitBodyColliders(mannequinMesh, currentShowKit, true);

  const built: BuiltRiggedGarment = {
    root,
    bones,
    skeleton,
    paintableMeshes,
    clothController,
    garmentVertexCount,
    get colliderCount() {
      return clothController.colliderCount;
    },
    mannequinMesh,
    mintMannequinMesh: null,
    mannequinMaterial,
    shortsMesh,
    socksMesh,
    shortsMaterial,
    socksMaterial,
    setMannequinMode: (mode: MannequinMode) => {
      currentMode = mode;
      const showBody = mode !== 'ghost';
      const useMint = currentModel === 'mint' && built.mintMannequinMesh !== null;
      mannequinMesh.visible = showBody && !useMint;
      if (built.mintMannequinMesh) built.mintMannequinMesh.visible = showBody && useMint;
      if (!showBody) {
        shortsMesh.visible = false;
        socksMesh.visible = false;
      } else {
        mannequinMaterial.color.set(mode === 'graphite' ? '#2c303a' : '#e4e6eb');
        mannequinMaterial.roughness = mode === 'graphite' ? 0.5 : 0.62;
      }
    },
    setMannequinModel: (model: MannequinModel) => {
      currentModel = model;
      built.setMannequinMode(currentMode);
      clothController.refitBodyColliders(getActiveMannequin(), currentShowKit, false);
    },
    setFullKit: (enabled: boolean, shortsColor: string, socksColor: string) => {
      const changed = currentShowKit !== enabled;
      currentShowKit = enabled;
      shortsMesh.visible = enabled;
      socksMesh.visible = enabled;
      shortsMaterial.color.set(shortsColor);
      socksMaterial.color.set(socksColor);
      if (changed) {
        clothController.refitBodyColliders(getActiveMannequin(), currentShowKit, false);
      }
    },
    dispose: () => {
      disposed = true;
      clothController.dispose();
      geometries.forEach((g) => g.dispose());
      if (built.mintMannequinMesh) built.mintMannequinMesh.geometry.dispose();
      mannequinMaterial.dispose();
      shortsMaterial.dispose();
      socksMaterial.dispose();
      skeleton.dispose();
    },
  };

  // Async-load natural CC0 1.0 Mint.gg mannequin, rig, fit bone capsules, and shrink-wrap cloth!
  loadMintMannequinAsset()
    .then(({ geo, normalMap }) => {
      if (disposed) return;
      const savedRot = bones.hips.rotation.clone();
      const savedPos = bones.hips.position.clone();
      const savedBoneRots = bones.all.map((b) => b.rotation.clone());

      for (const b of bones.all) b.rotation.set(0, 0, 0);
      bones.hips.position.set(0, 0.94, 0);
      bones.hips.updateMatrixWorld(true);

      const mintMesh = buildMintSkinnedMannequin(geo, normalMap, bones, garment, mannequinMaterial);
      mintMesh.bind(skeleton);
      root.add(mintMesh);
      built.mintMannequinMesh = mintMesh;

      if (currentModel === 'mint') {
        clothController.refitBodyColliders(mintMesh, currentShowKit, true);
      }

      bones.hips.position.copy(savedPos);
      bones.hips.rotation.copy(savedRot);
      bones.all.forEach((b, i) => b.rotation.copy(savedBoneRots[i]));
      bones.hips.updateMatrixWorld(true);

      if (currentModel === 'mint') {
        clothController.reset();
      }
      built.setMannequinMode(currentMode);
    })
    .catch((err) => {
      console.warn('Mint.gg mannequin GLB failed to load; keeping procedural mannequin.', err);
    });

  return built;
}
