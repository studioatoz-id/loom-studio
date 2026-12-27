import * as THREE from 'three';
import {
  GARMENT_METRICS,
  UV_RECTS,
  neckDropFraction,
  torsoHalfWidthAt,
} from '../data/uvSpecs';
import { CANVAS_SIZE } from '../types/studio';
import type { BodyType, BottomGarmentType, CollarStyle, GarmentType, MannequinMode, MannequinModel } from '../types/studio';
import {
  ARM_REST_DROOP_RAD,
  LONG_ARM_REST_DROOP_RAD,
  buildMannequinMesh,
  createMannequinSkeleton,
  garmentYShift,
} from './mannequinRig';
import type { MannequinBones } from './mannequinRig';
import { loadMintMannequinAsset, buildMintSkinnedMannequin } from './mintMannequin';
import { NeDOClothController } from './nedoCloth';
import { buildBottomGarment } from './bottomBuilder';
import type { BuiltBottomGarment } from './bottomBuilder';
import { paintUnifiedGarmentWeights } from './skinWeights';
import { attachSmoothDQSSkinning, createSkeletonOverlay } from './smoothRigging';

/** Shared watertight 2-manifold garment topology constants (~1.6-2.0cm isotropic triangles). */
const TORSO_SEG_U = 32; // must be even so centerline & snapped neck columns match exactly
const N_ARM = 10; // segments up front & down back of armhole
const SHOULDER_ROWS = 7; // 6 quad strips from front top edge -> shoulder ridge -> back top edge
const SLEEVE_SEG_AROUND = N_ARM + (SHOULDER_ROWS - 1) + N_ARM; // 26 exact 1:1 welded perimeter vertices!
const SHOULDER_DOME_HEIGHT = 0.005;

function verticalGridMetrics(metrics: (typeof GARMENT_METRICS)['soccer-jersey']): {
  segV: number;
  armpitIv: number;
  tArmpit: number;
} {
  const segV = metrics.torsoHeight > 0.88 ? 52 : 36;
  const armpitIv = segV - N_ARM;
  const tArmpit = Math.max(0.62, 1 - 0.19 / metrics.torsoHeight);
  return { segV, armpitIv, tArmpit };
}

function rowT(iv: number, segV: number, armpitIv: number, tArmpit: number): number {
  if (iv <= armpitIv) return (iv / Math.max(1, armpitIv)) * tArmpit;
  return tArmpit + ((iv - armpitIv) / Math.max(1, segV - armpitIv)) * (1 - tArmpit);
}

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

/** Anatomical human spine S-curve Z offset matching measured Mint.gg centerline across world Y. */
function spineCenterZ(t: number, torsoHeight: number): number {
  if (torsoHeight > 0.85) {
    // Keep spine curve anchored to physical torso heights (hip ~0.94, upper back ~1.40) and neutral below hips
    const worldY = 1.50 - torsoHeight * (1 - t);
    const ty = Math.max(0, Math.min(1, (worldY - 0.82) / 0.68));
    const lumbar = Math.exp(-Math.pow((ty - 0.36) * 3.0, 2)) * 0.022;
    const upperBack = -Math.pow(Math.max(0, (ty - 0.50) / 0.50), 1.35) * 0.036;
    const belowHipFade = worldY < 0.88 ? Math.max(0, (worldY - 0.45) / 0.43) : 1;
    return (lumbar + upperBack) * belowHipFade;
  }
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
  const { tArmpit } = verticalGridMetrics(metrics);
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
  const refTorsoH = Math.min(metrics.torsoHeight, 0.70);
  const neckDrop = neckDropFraction(sn, isFront, collar, neckHalf) * refTorsoH;
  const yTopNoNeck = metrics.torsoHeight * 0.5 - shoulderSlope - outerBevel;
  const y = yHem + (yTopNoNeck - yHem) * t - neckDrop * Math.pow(t, 2.5);

  // Rounded superellipse cross-section closing to z = spineCenterZ(t) at |sn| = 1 below armpit
  const sideRounded = Math.pow(Math.max(0, 1 - Math.pow(Math.abs(sn), 2.3)), 0.52);

  let depthBase: number;
  const worldY = 1.50 - metrics.torsoHeight * (1 - t);
  const isLong = metrics.torsoHeight > 0.85;
  const ty = isLong ? Math.max(0, Math.min(1, (worldY - 0.82) / 0.68)) : t;
  const tWaist = isLong ? Math.max(0.28, Math.min(0.76, 1 - (1.50 - 1.08) / metrics.torsoHeight)) : 0.34;

  if (isFront) {
    const chestPeak = Math.exp(-Math.pow((ty - 0.68) * 2.1, 2));
    if (isLong && t < tWaist) {
      const flareK = Math.pow(1 - t / Math.max(0.01, tWaist), 1.25);
      const waistD = metrics.frontDepthChest * 0.88;
      depthBase = waistD + (metrics.frontDepthHem - waistD) * flareK;
    } else {
      depthBase =
        metrics.frontDepthHem * (1 - ty) +
        metrics.frontDepthChest * ty * (0.80 + 0.26 * chestPeak);
      if (isLong) depthBase = metrics.frontDepthChest * (0.86 + 0.16 * chestPeak);
      depthBase *= 1 - 0.18 * Math.pow(Math.max(0, (ty - 0.78) / 0.22), 1.45);
    }
  } else {
    const backPeak = Math.exp(-Math.pow((ty - 0.72) * 2.1, 2));
    const lumbarScoop = Math.exp(-Math.pow((ty - 0.34) * 3.0, 2)) * 0.008;
    if (isLong && t < tWaist) {
      const flareK = Math.pow(1 - t / Math.max(0.01, tWaist), 1.25);
      const waistD = metrics.backDepthChest * 0.90;
      depthBase = waistD + (metrics.backDepthHem - waistD) * flareK;
    } else {
      depthBase =
        metrics.backDepthHem * (1 - ty) +
        metrics.backDepthChest * ty * (0.82 + 0.24 * backPeak) -
        lumbarScoop;
      if (isLong) depthBase = metrics.backDepthChest * (0.88 + 0.14 * backPeak) - lumbarScoop * 0.5;
      depthBase *= 1 - 0.10 * Math.pow(Math.max(0, (ty - 0.80) / 0.20), 1.45);
    }
  }

  // Soft circumferential pleats for dresses, gamis, ballgowns & robes (strictly 0 at |sn|=1!)
  let pleatOffset = 0;
  if (metrics.skirtPleats && t < tWaist) {
    const flareT = Math.pow(1 - t / Math.max(0.01, tWaist), 1.15);
    const amp = metrics.skirtPleats >= 10 ? 0.022 : 0.012;
    pleatOffset = Math.sin(sn * Math.PI * (metrics.skirtPleats * 0.5) + (isFront ? 0 : 0.6)) * amp * flareT * (1 - sn * sn);
  }

  // Real armhole opening above tArmpit: strictly 0 below armpit for watertight side seams,
  // opening cleanly to front=+armOpen / back=-armOpen at |sn|=1 above armpit!
  let armOpen = 0;
  if (t > tArmpit) {
    const uArm = (t - tArmpit) / Math.max(1e-4, 1 - tArmpit);
    const halfOpen = metrics.hasSleeves ? metrics.sleeveRadiusTopZ * 0.88 : 0.064;
    armOpen = halfOpen * Math.sin(uArm * Math.PI * 0.78);
  }

  // Tight tailored athletic ease (1.03 at hem -> 1.01 at shoulders) before exact bodyField shrink-wrap!
  const clearance = isLong && t < tWaist ? 1.0 : 1.03 - ty * 0.02;
  const centerZ = spineCenterZ(t, metrics.torsoHeight);
  const ripple = clothRipple(sn, t, isFront) * (0.35 + 0.65 * sideRounded);
  const depthZ = depthBase * clearance * sideRounded + armOpen * Math.pow(Math.abs(sn), 2.4) + ripple + pleatOffset;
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
 * matching Front outer edge (iv=armpitIv..segV), Shoulder outer edge (r=1..SHOULDER_ROWS-2),
 * and Back outer edge (iv=segV..armpitIv+1) to 0.0000mm for 1:1 2-manifold welding!
 */
function evalArmholeLoop(
  metrics: (typeof GARMENT_METRICS)['soccer-jersey'],
  collar: CollarStyle,
  side: -1 | 1
): THREE.Vector3[] {
  const { segV, armpitIv, tArmpit } = verticalGridMetrics(metrics);
  const loop: THREE.Vector3[] = [];
  // 1. Front armhole edge going UP from underarm pit (iv=armpitIv) to front shoulder corner (iv=segV)
  for (let iv = armpitIv; iv <= segV; iv++) {
    loop.push(evalTorsoPoint(metrics, collar, side, rowT(iv, segV, armpitIv, tArmpit), true));
  }
  // 2. Shoulder cap outer edge going front -> ridge -> back (excluding endpoints already in Front/Back)
  for (let r = 1; r < SHOULDER_ROWS - 1; r++) {
    const f = r / (SHOULDER_ROWS - 1);
    loop.push(evalShoulderPoint(metrics, collar, side, 1.0, f));
  }
  // 3. Back armhole edge going DOWN from back shoulder corner (iv=segV) to just above underarm pit
  for (let iv = segV; iv >= armpitIv + 1; iv--) {
    loop.push(evalTorsoPoint(metrics, collar, side, rowT(iv, segV, armpitIv, tArmpit), false));
  }
  return loop;
}

/** Builds Front or Back torso panel (32×segV grid) with isotropic alternating diagonals! */
function buildTorsoPanel(
  garment: GarmentType,
  collar: CollarStyle,
  isFront: boolean
): THREE.BufferGeometry {
  const metrics = GARMENT_METRICS[garment];
  const { segV, armpitIv, tArmpit } = verticalGridMetrics(metrics);
  const rect = isFront ? UV_RECTS.front : UV_RECTS.back;
  const segU = TORSO_SEG_U;

  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  const maxW = Math.max(metrics.halfWidthHem, metrics.halfWidthChest, metrics.halfWidthShoulder);

  for (let iv = 0; iv <= segV; iv++) {
    const t = rowT(iv, segV, armpitIv, tArmpit);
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

/**
 * High-resolution 360° seamless collar band built across ALL 4 neckline edges
 * (front + left shoulder bridge + back + right shoulder bridge) for zero side gaps!
 * Supports crew, v-neck, mandarin, open-front folded polo point-collar, and tall high-collar.
 */
function buildCollarBand(garment: GarmentType, collar: CollarStyle): THREE.BufferGeometry {
  const metrics = GARMENT_METRICS[garment];
  const { neckHalf } = snappedNeckInfo(metrics);
  const segProfile = 14; // stride 15 per ring (preserved across all collar styles)
  const rect = UV_RECTS.collar;

  // Build 96-point closed loop starting at center-front (sn = 0, front)
  const loopPts: THREE.Vector3[] = [];
  const pushEdge = (steps: number, fn: (k: number) => THREE.Vector3) => {
    for (let i = 0; i < steps; i++) loopPts.push(fn(i / steps));
  };
  pushEdge(18, (k) => evalTorsoPoint(metrics, collar, neckHalf * k, 1, true));
  pushEdge(12, (k) => evalShoulderPoint(metrics, collar, neckHalf, 0, k));
  pushEdge(36, (k) => evalTorsoPoint(metrics, collar, neckHalf - 2 * neckHalf * k, 1, false));
  pushEdge(12, (k) => evalShoulderPoint(metrics, collar, -neckHalf, 0, 1 - k));
  pushEdge(18, (k) => evalTorsoPoint(metrics, collar, -neckHalf + neckHalf * k, 1, true));
  const segLoop = loopPts.length; // 96

  // 2 light Laplacian passes (keep sharp V-neck front apex at i = 0)
  for (let pass = 0; pass < 2; pass++) {
    const copy = loopPts.map((p) => p.clone());
    for (let i = 0; i < segLoop; i++) {
      if (collar === 'v-neck' && i === 0) continue;
      const prev = copy[(i - 1 + segLoop) % segLoop];
      const next = copy[(i + 1) % segLoop];
      loopPts[i].lerp(prev.clone().add(next).multiplyScalar(0.5), 0.30);
    }
  }

  const neckCenter = new THREE.Vector3(0, 0, 0);
  for (const p of loopPts) neckCenter.add(p);
  neckCenter.divideScalar(segLoop);

  const radials: THREE.Vector3[] = [];
  for (let i = 0; i < segLoop; i++) {
    const curr = loopPts[i];
    radials.push(new THREE.Vector3(curr.x - neckCenter.x, 0.04, curr.z - neckCenter.z).normalize());
  }

  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  const heightScale = metrics.collarHeightScale ?? 1.0;
  const flareOut = metrics.collarFlareOut ?? 0;
  const isTurnDownPolo = collar === 'polo';
  const isTallCollar = collar === 'high-collar' || heightScale >= 2.2;
  const isMandarin = collar === 'mandarin' && !isTallCollar;
  const isStanding = isTallCollar || isMandarin;
  const collarH = isTallCollar
    ? Math.max(0.046, 0.020 * heightScale)
    : isMandarin
    ? 0.032 * Math.min(1.35, heightScale)
    : metrics.collarThickness * 1.85;
  const collarThick = metrics.collarThickness * 0.65;
  const up = new THREE.Vector3(0, 1, 0);

  if (isTurnDownPolo) {
    // Open-front folded polo point-collar spanning loopIdx 2..94 (93 rings, open gap over center placket)
    const ringCount = 93;
    const poloProfile: ReadonlyArray<[number, number]> = [
      [-0.002, -0.008], // 0 tucked inner base
      [0.001, 0.004],   // 1 rising stand
      [0.003, 0.015],   // 2 mid stand
      [0.004, 0.025],   // 3 upper stand
      [0.009, 0.028],   // 4 fold top inner
      [0.016, 0.024],   // 5 fold crease outer
      [0.022, 0.017],   // 6 lapel upper
      [0.031, 0.004],   // 7 lapel mid-upper
      [0.041, -0.010],  // 8 lapel mid-lower
      [0.050, -0.023],  // 9 lapel outer tip
      [0.050, -0.026],  // 10 crisp hem turn-under
      [0.036, -0.022],  // 11 underside
      [0.024, -0.017],  // 12 underside
      [0.014, -0.012],  // 13 underside
      [0.004, -0.008],  // 14 tucked outer base
    ];
    for (let r = 0; r < ringCount; r++) {
      const idx = 2 + r;
      const curr = loopPts[idx];
      const rPrev = radials[(idx - 1 + segLoop) % segLoop];
      const rNext = radials[(idx + 1) % segLoop];
      const radial = radials[idx].clone().add(rPrev).add(rNext).normalize();
      const endProx = Math.max(0, 1 - Math.min(r, ringCount - 1 - r) / 14);
      const leafScale = 1 + endProx * 0.45;
      const uPx = rect.x + (r / (ringCount - 1)) * rect.w;

      for (let j = 0; j <= segProfile; j++) {
        let [rRad, rUp] = poloProfile[j];
        if (j >= 6 && j <= 10) {
          const s = (j - 6) / 4;
          if (j === 10) {
            rRad = 0.050 * leafScale;
            rUp = 0.017 - 0.043 * leafScale;
          } else {
            rRad = (0.022 + s * 0.028) * leafScale;
            rUp = 0.017 - s * 0.040 * leafScale;
          }
          // Gentle clamp so long front points drape above chest/clavicle surface
          rUp = Math.max(rUp, -0.042);
        } else if (j >= 11 && j <= 13) {
          rRad *= 1 + (leafScale - 1) * ((14 - j) / 4);
          rUp = Math.max(rUp - (leafScale - 1) * 0.010, -0.040);
        }
        const pt = curr.clone().addScaledVector(radial, rRad).addScaledVector(up, rUp);
        positions.push(pt.x, pt.y, pt.z);
        const vNorm = j >= 4 && j <= 10
          ? 0.08 + ((j - 4) / 6) * 0.84
          : j < 4
          ? 0.08
          : 0.92;
        const [u, v] = toUV(uPx, rect.y + vNorm * rect.h);
        uvs.push(u, v);
      }
    }
    for (let r = 0; r < ringCount - 1; r++) {
      for (let j = 0; j < segProfile; j++) {
        const a = r * (segProfile + 1) + j;
        const b = a + 1;
        const c = a + (segProfile + 1);
        const d = c + 1;
        indices.push(a, c, d, a, d, b);
      }
    }
    // Flat end-cap triangle fans on ring 0 and ring 92 using existing 15 vertices (keeps stride=15!)
    const stride = segProfile + 1;
    for (let j = 1; j < segProfile - 1; j++) {
      indices.push(0, j + 1, j);
      const lastBase = (ringCount - 1) * stride;
      indices.push(lastBase, lastBase + j, lastBase + j + 1);
    }
  } else {
    for (let i = 0; i <= segLoop; i++) {
      const idx = i % segLoop;
      const curr = loopPts[idx];
      const rPrev = radials[(idx - 1 + segLoop) % segLoop];
      const rNext = radials[(idx + 1) % segLoop];
      const radial = radials[idx].clone().add(rPrev).add(rNext).normalize();
      // Subtle top dip only at center-front zip notch for hero jackets
      const frontZipDip =
        isStanding && (garment === 'mha-jacket' || garment === 'f4-jacket') && idx === 0
          ? 0.06
          : isStanding && (garment === 'mha-jacket' || garment === 'f4-jacket') && (idx === 1 || idx === segLoop - 1)
          ? 0.03
          : 0;
      const effH = collarH * (1 - frontZipDip);

      for (let j = 0; j <= segProfile; j++) {
        const jt = j / segProfile;
        let rRad = 0;
        let rUp = 0;
        let vNorm = 0.5;

        if (isStanding) {
          if (j <= 6) {
            // Inner wall (base at -0.006 -> never peeks below outer wall at -0.010!)
            const s = j / 6;
            rUp = -0.006 + s * (effH + 0.006);
            rRad = -0.001 + s * s * flareOut;
            vNorm = 0.56 + (1 - s) * 0.38;
          } else if (j === 7) {
            // Rounded top lip
            rUp = effH + 0.0025;
            rRad = flareOut + 0.003;
            vNorm = 0.06;
          } else {
            // Outer wall seated down to -0.014 with subtle base overlap flange over shoulder-neck seam
            const s = (14 - j) / 6;
            rUp = -0.014 + s * (effH + 0.014);
            rRad = 0.0085 + (1 - Math.min(1, s * 3)) * 0.003 + s * s * flareOut;
            vNorm = 0.06 + ((j - 7) / 7) * 0.38;
          }
        } else {
          const ang = jt * Math.PI * 2;
          const rib = Math.sin((i / segLoop) * Math.PI * 2 * 56) * 0.0003;
          rRad = Math.cos(ang) * collarThick + rib;
          rUp = Math.sin(ang) * effH * 0.5 + effH * 0.10 - 0.003;
          vNorm = 0.5 - Math.sin(jt * Math.PI * 2) * 0.44;
        }

        const pt = curr.clone().addScaledVector(radial, rRad).addScaledVector(up, rUp);
        positions.push(pt.x, pt.y, pt.z);
        const uPx = rect.x + (i / segLoop) * rect.w;
        const vPx = rect.y + Math.max(0.04, Math.min(0.96, vNorm)) * rect.h;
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
  const yShift = garmentYShift(metrics.torsoHeight);
  const droop = metrics.isLongSleeve ? LONG_ARM_REST_DROOP_RAD : ARM_REST_DROOP_RAD;
  const armDirX = side * Math.cos(droop);
  const armDirY = -Math.sin(droop);
  const boneX = side * 0.182;
  const boneY = 1.410 - yShift;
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
  const cuffFlare = metrics.sleeveFlare ?? 0;
  const endRy = metrics.sleeveRadiusEnd + cuffFlare * 0.45;
  const endRz = metrics.sleeveRadiusEnd * 0.96 + cuffFlare * 0.45;
  const cuffPts: THREE.Vector3[] = [];
  for (let ia = 0; ia < segAround; ia++) {
    const th = cuffAngles[ia];
    cuffPts.push(
      endFrame.center
        .clone()
        .addScaledVector(endFrame.topDir, Math.cos(th) * endRy)
        .addScaledVector(endFrame.frontDir, Math.sin(th) * endRz)
    );
  }

  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  const ringCenters: THREE.Vector3[] = [];
  const sleevePuff = metrics.sleevePuff ?? 0;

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
        // Gentle convex bow over the outer deltoid cap + optional royal sleeve puff for princess dress
        const puffBump = sleevePuff > 0 ? Math.sin(Math.pow(t, 0.72) * Math.PI) * sleevePuff * (0.55 + 0.45 * Math.max(0, Math.cos(th))) : 0;
        const flareDrape = cuffFlare > 0 ? Math.pow(t, 1.4) * cuffFlare * 0.35 * Math.max(0, -Math.cos(th)) : 0;
        const deltoidBow = Math.sin(t * Math.PI) * (0.004 + 0.014 * Math.max(0, Math.cos(th))) + puffBump + flareDrape;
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

  // Cuff trim band mapped to UV_RECTS.cuffs (exact sleeve-cone evaluation -> zero jagged Z-fighting!)
  const cuffRect = UV_RECTS.cuffs;
  const cuffBandLen = metrics.isLongSleeve ? 0.036 : Math.min(0.020, metrics.sleeveLength * 0.14);
  const cuffPos: number[] = [];
  const cuffUV: number[] = [];
  const cuffIdx: number[] = [];
  const bandSegs = 4;

  for (let il = 0; il <= bandSegs; il++) {
    const bt = il / bandSegs;
    const t = Math.max(0.05, 1 - (cuffBandLen / Math.max(0.08, metrics.sleeveLength)) * (1 - bt));
    const { topDir, frontDir } = frameAt(t);
    const bulge = Math.sin(bt * Math.PI) * 0.0024 + 0.0038;

    for (let ia = 0; ia <= segAround; ia++) {
      const idxLoop = ia % segAround;
      const th = cuffAngles[idxLoop];
      const outDir = topDir
        .clone()
        .multiplyScalar(Math.cos(th))
        .addScaledVector(frontDir, Math.sin(th))
        .normalize();
      const puffBump = sleevePuff > 0 ? Math.sin(Math.pow(t, 0.72) * Math.PI) * sleevePuff * (0.55 + 0.45 * Math.max(0, Math.cos(th))) : 0;
      const flareDrape = cuffFlare > 0 ? Math.pow(t, 1.4) * cuffFlare * 0.35 * Math.max(0, -Math.cos(th)) : 0;
      const deltoidBow = Math.sin(t * Math.PI) * (0.004 + 0.014 * Math.max(0, Math.cos(th))) + puffBump + flareDrape;
      const pt = armLoop[idxLoop]
        .clone()
        .lerp(cuffPts[idxLoop], t)
        .addScaledVector(outDir, deltoidBow + bulge);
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

/** Center-front placket or zippered storm flap (surface-locked to live front cloth in NeDOClothController). */
function buildFrontPlacket(garment: GarmentType, collar: CollarStyle): THREE.BufferGeometry {
  const metrics = GARMENT_METRICS[garment];
  const isPolo = collar === 'polo' || garment === 'polo-shirt';
  const tStart = isPolo ? 0.68 : 0.015;
  const tEnd = 1.0;
  const segV = isPolo ? 12 : 34;
  const halfW = isPolo ? 0.018 : 0.011;
  const proud = isPolo ? 0.0048 : 0.0042;
  const maxW = Math.max(metrics.halfWidthHem, metrics.halfWidthChest, metrics.halfWidthShoulder);
  const rect = UV_RECTS.front;

  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  // 4-point cross-section (left base -> left top -> right top -> right base) for crisp beveled strip
  for (let iv = 0; iv <= segV; iv++) {
    const t = tStart + (iv / segV) * (tEnd - tStart);
    const hw = Math.max(0.05, torsoHalfWidthAt(metrics, t) * maxW);
    const snEdge = Math.min(0.18, halfW / hw);
    const pL = evalTorsoPoint(metrics, collar, -snEdge, t, true);
    const pC = evalTorsoPoint(metrics, collar, 0, t, true);
    const pR = evalTorsoPoint(metrics, collar, snEdge, t, true);
    const pts: Array<[number, number, number]> = [
      [pL.x, pL.y, pL.z + 0.0008],
      [pL.x * 0.88, pL.y, pC.z + proud],
      [pR.x * 0.88, pR.y, pC.z + proud],
      [pR.x, pR.y, pR.z + 0.0008],
    ];
    const yFracFromTop = (metrics.torsoHeight * 0.5 - pC.y) / metrics.torsoHeight;
    const vPx = rect.y + Math.max(0, Math.min(1, yFracFromTop)) * rect.h;
    for (let k = 0; k < 4; k++) {
      positions.push(pts[k][0], pts[k][1], pts[k][2]);
      const uPx = rect.x + rect.w * (0.5 + (pts[k][0] / maxW) * 0.49);
      const [u, v] = toUV(uPx, vPx);
      uvs.push(u, v);
    }
  }
  for (let iv = 0; iv < segV; iv++) {
    const r0 = iv * 4;
    const r1 = (iv + 1) * 4;
    for (let k = 0; k < 3; k++) {
      indices.push(r0 + k, r0 + k + 1, r1 + k + 1, r0 + k, r1 + k + 1, r1 + k);
    }
  }

  // Subtle decorative polo buttons / jacket pull tab matched 1:1 to torso UVs
  const buttonTs = isPolo ? [0.80, 0.89] : [0.95];
  const buttonRad = isPolo ? 0.0055 : 0.0045;
  const buttonSeg = 8;
  for (const bt of buttonTs) {
    const bp = evalTorsoPoint(metrics, collar, 0, bt, true);
    const cz = bp.z + proud + 0.0022;
    const baseIdx = positions.length / 3;
    const yFracFromTop = (metrics.torsoHeight * 0.5 - bp.y) / metrics.torsoHeight;
    const [bu, bv] = toUV(
      rect.x + rect.w * 0.5,
      rect.y + Math.max(0, Math.min(1, yFracFromTop)) * rect.h
    );
    positions.push(bp.x, bp.y, cz + 0.0008);
    uvs.push(bu, bv);
    for (let s = 0; s <= buttonSeg; s++) {
      const a = (s / buttonSeg) * Math.PI * 2;
      positions.push(bp.x + Math.cos(a) * buttonRad, bp.y + Math.sin(a) * buttonRad, cz - 0.0006);
      uvs.push(bu, bv);
    }
    for (let s = 0; s < buttonSeg; s++) {
      indices.push(baseIdx, baseIdx + 1 + s, baseIdx + 2 + s);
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
 * Thickened volumetric cowl hood draping over head & shoulders (local torso space).
 * Styled for Doctor Doom robe; sits outside PRIMARY_SIM_PANELS so cloth stays 2-manifold.
 */
function buildCowlHood(garment: GarmentType): THREE.BufferGeometry {
  const metrics = GARMENT_METRICS[garment];
  const yShift = garmentYShift(metrics.torsoHeight);
  const segU = 28; // front-left rim -> back crown -> front-right rim
  const segV = 18; // base neck/shoulder drape -> crown arch -> brow overhang
  const thick = 0.0065;
  const rect = UV_RECTS.back;

  const evalHood = (u: number, v: number): THREE.Vector3 => {
    // u in [-1..1]: 0 at rear spine, ±1 at front face rim
    const ang = u * Math.PI * 0.64; // sweeps ~230° around head leaving clear face window
    // v in [0..1]: 0 at draped shoulder cowl base (y≈1.45), 1 at upper brow overhang (y≈1.79)
    const worldY =
      1.455 +
      Math.pow(v, 0.85) * 0.345 +
      Math.sin(Math.PI * (1 - Math.abs(u))) * v * 0.025;
    const crownTaper = Math.cos(Math.max(0, (v - 0.25) / 0.75) * Math.PI * 0.44);
    const cowlFlare = Math.pow(1 - v, 1.8) * 0.068;
    const rx = 0.132 * (0.48 + 0.56 * Math.max(0.28, crownTaper)) + cowlFlare;
    const rz = 0.140 * (0.56 + 0.48 * Math.max(0.32, crownTaper)) + cowlFlare * 0.75;
    const centerZ = -0.022 + Math.pow(v, 1.6) * 0.026; // leans slightly forward at brow
    const x = Math.sin(ang) * rx;
    // ang=0 -> -Z (back of head), |ang|>PI/2 -> +Z (sides & front face rim)
    const zBase = -Math.cos(ang) * rz;
    const browPush = v > 0.62 ? Math.pow((v - 0.62) / 0.38, 1.4) * (0.048 + 0.014 * Math.cos(ang)) : 0;
    const faceDrape = Math.abs(u) > 0.82 ? Math.sin(v * Math.PI) * 0.010 : 0;
    const z = centerZ + zBase + browPush + faceDrape;
    return new THREE.Vector3(x, worldY - yShift, z);
  };

  // Build thickened outer + inner surface in one BufferGeometry
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  const rowStride = segU + 1;
  const layerVerts = (segV + 1) * rowStride;

  for (let layer = 0; layer < 2; layer++) {
    const sign = layer === 0 ? 1 : -1;
    for (let iv = 0; iv <= segV; iv++) {
      const v = iv / segV;
      for (let iu = 0; iu <= segU; iu++) {
        const s = iu / segU;
        const u = -1 + 2 * s;
        const p = evalHood(u, v);
        // Outward normal approximation from head center
        const cx = 0;
        const cy = 1.62 - yShift;
        const cz = -0.015;
        const n = new THREE.Vector3(p.x - cx, (p.y - cy) * 0.65, p.z - cz).normalize();
        const off = sign > 0 ? thick * 0.5 : -thick * 0.5;
        positions.push(p.x + n.x * off, p.y + n.y * off, p.z + n.z * off);
        const [uvU, uvV] = toUV(rect.x + 120 + s * (rect.w - 240), rect.y + 80 + (1 - v) * 260);
        uvs.push(uvU, uvV);
      }
    }
    for (let iv = 0; iv < segV; iv++) {
      for (let iu = 0; iu < segU; iu++) {
        const a = layer * layerVerts + iv * rowStride + iu;
        const b = a + 1;
        const c = a + rowStride;
        const d = c + 1;
        if (layer === 0) indices.push(a, c, d, a, d, b);
        else indices.push(a, d, c, a, b, d);
      }
    }
  }

  // Stitch front rim (iu=0 and iu=segU) and brow edge (iv=segV) so hood reads solid & volumetric
  for (let iv = 0; iv < segV; iv++) {
    for (const iu of [0, segU]) {
      const o0 = iv * rowStride + iu;
      const o1 = (iv + 1) * rowStride + iu;
      const i0 = layerVerts + o0;
      const i1 = layerVerts + o1;
      if (iu === 0) indices.push(o0, i0, i1, o0, i1, o1);
      else indices.push(o0, i1, i0, o0, o1, i1);
    }
  }
  for (let iu = 0; iu < segU; iu++) {
    const o0 = segV * rowStride + iu;
    const o1 = o0 + 1;
    const i0 = layerVerts + o0;
    const i1 = layerVerts + o1;
    indices.push(o0, o1, i1, o0, i1, i0);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Sweeping thickened shoulder mantle / cape from clavicles (y≈1.495) down to mid-calf (y≈0.34).
 * Stays outside PRIMARY_SIM_PANELS so the main tunic remains strictly 2-manifold.
 */
function buildShoulderCape(garment: GarmentType): THREE.BufferGeometry {
  const metrics = GARMENT_METRICS[garment];
  const yShift = garmentYShift(metrics.torsoHeight);
  const segU = 28;
  const segV = 26;
  const thick = 0.007;
  const rect = UV_RECTS.back;

  const evalCape = (u: number, v: number): THREE.Vector3 => {
    // u in [-1..1], v in [0..1] (0 = hem y=0.34, 1 = shoulder drape y=1.495)
    const drop = 1 - v;
    const worldY = 1.495 - drop * 1.155;
    const halfW = 0.215 + Math.pow(drop, 0.78) * 0.225;
    const x = u * halfW;
    // Wrap gently around upper shoulders toward front clavicles only near v=1
    const wrapFront = Math.pow(Math.max(0, (v - 0.80) / 0.20), 1.5) * Math.pow(Math.abs(u), 1.6) * 0.145;
    const backClear = -0.155 - Math.pow(drop, 0.90) * 0.195;
    const archCurve = Math.cos(u * Math.PI * 0.45) * (-0.022 - drop * 0.045);
    const pleats = Math.sin(u * Math.PI * 5.0) * 0.018 * Math.pow(drop, 1.15) * (1 - 0.25 * u * u);
    const shoulderLift = Math.pow(Math.max(0, (v - 0.86) / 0.14), 1.4) * Math.sin(Math.abs(u) * Math.PI * 0.6) * 0.018;
    const z = backClear + archCurve + wrapFront + pleats;
    return new THREE.Vector3(x, worldY + shoulderLift - yShift, z);
  };

  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  const rowStride = segU + 1;
  const layerVerts = (segV + 1) * rowStride;

  for (let layer = 0; layer < 2; layer++) {
    const sign = layer === 0 ? -1 : 1; // layer 0 outer back (-Z), layer 1 inner front (+Z)
    for (let iv = 0; iv <= segV; iv++) {
      const v = iv / segV;
      for (let iu = 0; iu <= segU; iu++) {
        const s = iu / segU;
        const u = -1 + 2 * s;
        const p = evalCape(u, v);
        positions.push(p.x, p.y, p.z + sign * thick * 0.5);
        const [uvU, uvV] = toUV(rect.x + 80 + s * (rect.w - 160), rect.y + 80 + (1 - v) * (rect.h - 160));
        uvs.push(uvU, uvV);
      }
    }
    for (let iv = 0; iv < segV; iv++) {
      for (let iu = 0; iu < segU; iu++) {
        const a = layer * layerVerts + iv * rowStride + iu;
        const b = a + 1;
        const c = a + rowStride;
        const d = c + 1;
        if (layer === 0) indices.push(a, c, d, a, d, b);
        else indices.push(a, d, c, a, b, d);
      }
    }
  }

  // Stitch side & bottom hem edges so cape reads as heavy tailored wool
  for (let iv = 0; iv < segV; iv++) {
    for (const iu of [0, segU]) {
      const o0 = iv * rowStride + iu;
      const o1 = (iv + 1) * rowStride + iu;
      const i0 = layerVerts + o0;
      const i1 = layerVerts + o1;
      if (iu === 0) indices.push(o0, i0, i1, o0, i1, o1);
      else indices.push(o0, i1, i0, o0, o1, i1);
    }
  }
  for (let iu = 0; iu < segU; iu++) {
    const o0 = iu;
    const o1 = iu + 1;
    const i0 = layerVerts + o0;
    const i1 = layerVerts + o1;
    indices.push(o0, o1, i1, o0, i1, i0);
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
  bottomPart: BuiltBottomGarment | null;
  garmentVertexCount: number;
  colliderCount: number;
  mannequinMesh: THREE.SkinnedMesh;
  mintMannequinMesh: THREE.SkinnedMesh | null;
  mannequinMaterial: THREE.MeshStandardMaterial;
  setMannequinMode: (mode: MannequinMode) => void;
  setMannequinModel: (model: MannequinModel) => void;
  setSmoothRigging: (enabled: boolean) => void;
  setShowSkeleton: (show: boolean) => void;
  updateSkeletonOverlay: () => void;
  setBottomGarment: (bottom: BottomGarmentType, bottomMaterial: THREE.Material) => void;
  dispose: () => void;
}

/** Tailors generated top garment geometry to Neutral, Male, or Female Mint.gg body landmarks while preserving UVs and 0.000mm watertight armhole seams. */
function applyBodyTailorToParts(
  parts: Array<{ name: string; geo: THREE.BufferGeometry }>,
  bodyType: BodyType
): void {
  if (bodyType === 'neutral') return;
  const smooth01 = (e0: number, e1: number, x: number) => {
    const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
    return t * t * (3 - 2 * t);
  };
  const gauss = (v: number, c: number, s: number) => {
    const d = (v - c) / s;
    return Math.exp(-d * d);
  };

  for (const part of parts) {
    const pos = part.geo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < pos.count; i++) {
      let x = pos.getX(i);
      let y = pos.getY(i);
      let z = pos.getZ(i);
      if (bodyType === 'female') {
        const ax = Math.abs(x);
        const sgn = x >= 0 ? 1 : -1;
        const shT = smooth01(1.20, 1.44, y);
        const torsoXMask = 1 - smooth01(0.18, 0.25, ax);
        const waistG = gauss(y, 1.12, 0.10) * torsoXMask;
        const hipG = gauss(y, 0.90, 0.12) * torsoXMask;
        const xCap = Math.min(ax, 0.195);
        const dxSh = -0.123 * xCap * shT; // -0.024m at |x|>=0.195 (rigidly translates sleeves inward)
        x = sgn * (ax + dxSh) * (1 - 0.06 * waistG + 0.06 * hipG);
        y -= 0.024 * smooth01(1.22, 1.44, y);
        if (z > 0.02) z += 0.018 * gauss(y, 1.27, 0.085) * (1 - smooth01(0.15, 0.22, ax));
        if (z < -0.02) z -= 0.014 * hipG;
      } else if (bodyType === 'male') {
        const ax = Math.abs(x);
        const sgn = x >= 0 ? 1 : -1;
        const shT = smooth01(1.16, 1.44, y);
        const torsoXMask = 1 - smooth01(0.16, 0.22, ax);
        const xCap = Math.min(ax, 0.195);
        const dxSh = 0.022 * xCap * shT; // +0.0043m at |x|>=0.195
        x = sgn * (ax + dxSh);
        y += 0.004 * smooth01(1.22, 1.44, y);
        if (z > 0.02) z += 0.007 * gauss(y, 1.29, 0.10) * torsoXMask;
        if (z < -0.02) z -= 0.010 * smooth01(0.84, 1.44, y) * torsoXMask;
      }
      pos.setXYZ(i, x, y, z);
    }
    pos.needsUpdate = true;
    part.geo.computeVertexNormals();
  }
}

/**
 * Builds the complete articulated Mixamo-rigged mannequin (supports natural Mint.gg CC0
 * Neutral/Male/Female GLBs and procedural fallback) + watertight 2-manifold tailored garment
 * with real armhole openings + unified multi-bone weight painting + NeDO/XPBD cloth engine!
 * Footwear (socks/shoes/boots) is intentionally hidden until footwear assets are built.
 */
export function buildRiggedGarment(
  garment: GarmentType,
  collar: CollarStyle,
  outerMaterial: THREE.MeshPhysicalMaterial,
  baseColor: string,
  bodyType: BodyType = 'neutral'
): BuiltRiggedGarment {
  void baseColor;
  const root = new THREE.Group();
  root.name = `rigged_${garment}_${bodyType}`;

  const bones = createMannequinSkeleton(garment, bodyType);
  root.add(bones.hips);
  const skeleton = new THREE.Skeleton(bones.all);

  const geometries: THREE.BufferGeometry[] = [];
  const paintableMeshes: THREE.SkinnedMesh[] = [];

  const smoothDqsUniform = { value: 1.0 };
  const mannequinMaterial = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#dfe2e7'),
    roughness: 0.62,
    metalness: 0.04,
  });
  attachSmoothDQSSkinning(mannequinMaterial, smoothDqsUniform);
  const skeletonOverlay = createSkeletonOverlay(root, bones);
  const mannequinMesh = buildMannequinMesh(bones, garment, mannequinMaterial, bodyType);
  mannequinMesh.bind(skeleton);
  root.add(mannequinMesh);
  geometries.push(mannequinMesh.geometry);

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
  if (metrics.hasPlacket) {
    rawParts.push({ name: 'placket', geo: buildFrontPlacket(garment, collar) });
  }
  if (metrics.hasHood) {
    rawParts.push({ name: 'hood', geo: buildCowlHood(garment) });
  }
  if (metrics.hasCape) {
    rawParts.push({ name: 'cape', geo: buildShoulderCape(garment) });
  }

  applyBodyTailorToParts(rawParts, bodyType);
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
    mesh.userData.slot = 'top';
    root.add(mesh);
    paintableMeshes.push(mesh);
  }

  bones.hips.updateMatrixWorld(true);
  skeleton.calculateInverses();

  const clothController = new NeDOClothController(root, paintableMeshes, bones, garment, collar);

  let currentMode: MannequinMode = 'matte-white';
  let currentModel: MannequinModel = 'mint';
  let hasBottom = false;
  let disposed = false;

  const getActiveMannequin = () =>
    currentModel === 'mint' && built.mintMannequinMesh ? built.mintMannequinMesh : mannequinMesh;

  // Initial collider fit to fallback procedural mannequin while Mint.gg loads
  clothController.refitBodyColliders(mannequinMesh, hasBottom, true);

  const built: BuiltRiggedGarment = {
    root,
    bones,
    skeleton,
    paintableMeshes,
    clothController,
    bottomPart: null,
    garmentVertexCount,
    get colliderCount() {
      return clothController.colliderCount;
    },
    mannequinMesh,
    mintMannequinMesh: null,
    mannequinMaterial,
    setMannequinMode: (mode: MannequinMode) => {
      currentMode = mode;
      const showBody = mode !== 'ghost';
      const useMint = currentModel === 'mint' && built.mintMannequinMesh !== null;
      mannequinMesh.visible = showBody && !useMint;
      if (built.mintMannequinMesh) built.mintMannequinMesh.visible = showBody && useMint;
      if (showBody) {
        mannequinMaterial.color.set(mode === 'graphite' ? '#2c303a' : '#e4e6eb');
        mannequinMaterial.roughness = mode === 'graphite' ? 0.5 : 0.62;
      }
    },
    setMannequinModel: (model: MannequinModel) => {
      currentModel = model;
      built.setMannequinMode(currentMode);
      const activeMan = getActiveMannequin();
      clothController.refitBodyColliders(activeMan, hasBottom, false);
      built.bottomPart?.clothController.refitBodyColliders(activeMan, false);
    },
    setSmoothRigging: (enabled: boolean) => {
      smoothDqsUniform.value = enabled ? 1.0 : 0.0;
    },
    setShowSkeleton: (show: boolean) => {
      skeletonOverlay.group.visible = show;
      if (show) skeletonOverlay.update();
    },
    updateSkeletonOverlay: () => {
      skeletonOverlay.update();
    },
    setBottomGarment: (bottom: BottomGarmentType, bottomMaterial: THREE.Material) => {
      if (disposed) return;
      if (built.bottomPart) {
        built.bottomPart.dispose();
        built.bottomPart = null;
      }
      const nextHasBottom = bottom !== 'none';
      const changedHas = hasBottom !== nextHasBottom;
      hasBottom = nextHasBottom;

      const savedPos = bones.hips.position.clone();
      const savedQuats = bones.all.map((b) => b.quaternion.clone());

      if (bottom !== 'none') {
        for (const b of bones.all) b.quaternion.identity();
        bones.hips.position.set(0, 0.94, 0);
        bones.hips.updateMatrixWorld(true);

        const activeMan = getActiveMannequin();
        const bp = buildBottomGarment(bottom, bones, skeleton, bottomMaterial, root);
        bp.clothController.refitBodyColliders(activeMan, true);
        if (changedHas) {
          clothController.refitBodyColliders(activeMan, true, true);
        }

        bones.hips.position.copy(savedPos);
        bones.all.forEach((b, i) => b.quaternion.copy(savedQuats[i]));
        bones.hips.updateMatrixWorld(true);

        if (changedHas) {
          clothController.reset();
        }
        bp.clothController.reset();
        built.bottomPart = bp;
      } else if (changedHas) {
        clothController.refitBodyColliders(getActiveMannequin(), false, true);
        clothController.reset();
      }
    },
    dispose: () => {
      disposed = true;
      skeletonOverlay.dispose();
      built.bottomPart?.dispose();
      built.bottomPart = null;
      clothController.dispose();
      geometries.forEach((g) => g.dispose());
      if (built.mintMannequinMesh) built.mintMannequinMesh.geometry.dispose();
      mannequinMaterial.dispose();
      skeleton.dispose();
    },
  };

  // Async-load natural CC0 1.0 Mint.gg mannequin (Neutral, Male, or Female), rig, fit capsules, and shrink-wrap cloth!
  loadMintMannequinAsset(bodyType)
    .then(({ geo, normalMap }) => {
      if (disposed) return;
      const savedPos = bones.hips.position.clone();
      const savedQuats = bones.all.map((b) => b.quaternion.clone());

      for (const b of bones.all) b.quaternion.identity();
      bones.hips.position.set(0, 0.94, 0);
      bones.hips.updateMatrixWorld(true);

      const mintMesh = buildMintSkinnedMannequin(geo, normalMap, bones, garment, mannequinMaterial, bodyType);
      mintMesh.bind(skeleton);
      root.add(mintMesh);
      built.mintMannequinMesh = mintMesh;

      if (currentModel === 'mint') {
        clothController.refitBodyColliders(mintMesh, hasBottom, true);
        built.bottomPart?.clothController.refitBodyColliders(mintMesh, true);
      }

      bones.hips.position.copy(savedPos);
      bones.all.forEach((b, i) => b.quaternion.copy(savedQuats[i]));
      bones.hips.updateMatrixWorld(true);

      if (currentModel === 'mint') {
        clothController.reset();
        built.bottomPart?.clothController.reset();
      }
      built.setMannequinMode(currentMode);
    })
    .catch((err) => {
      console.warn('Mint.gg mannequin GLB failed to load; keeping procedural mannequin.', err);
    });

  return built;
}
