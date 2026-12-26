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

/** Convert canonical 2048px UV coords (top-left origin) to Three.js UV (bottom-left origin). */
function toUV(px: number, py: number): [number, number] {
  return [px / CANVAS_SIZE, 1 - py / CANVAS_SIZE];
}

/**
 * Smooth organic cloth ripple strictly multiplied by (1 - sn²) * sin(t·π) so boundary
 * seams (|sn| = 1 sides, t = 1 shoulder, t = 0 hem) stay 0.000mm watertight for welding!
 */
function clothRipple(sn: number, t: number, isFront: boolean): number {
  const phase = isFront ? 0.0 : 1.7;
  const seamFade = Math.max(0, 1 - sn * sn) * Math.sin(t * Math.PI);
  const hemWeight = Math.pow(1 - t, 1.5) * seamFade;
  const wave1 = Math.sin(sn * Math.PI * 3.0 + phase) * 0.0042 * hemWeight;
  const wave2 = Math.cos(sn * Math.PI * 5.0 - phase * 0.6) * 0.0016 * hemWeight;
  const waistFold = Math.exp(-Math.pow((t - 0.36) * 4.5, 2)) * Math.cos(sn * 2.5 + 0.4) * 0.0016 * seamFade;
  return wave1 + wave2 + waistFold;
}

/** Anatomical human spine S-curve Z offset matching measured Mint.gg centerline across t ∈ [0..1]. */
function spineCenterZ(t: number): number {
  const lumbar = Math.exp(-Math.pow((t - 0.36) * 3.0, 2)) * 0.026;
  const upperBack = -Math.pow(Math.max(0, (t - 0.50) / 0.50), 1.35) * 0.036;
  return lumbar + upperBack;
}

/** Evaluates a 3D point on the Front (+1) or Back (-1) torso panel (local torso space y ∈ [-H/2..+H/2]). */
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
  const neckHalf = metrics.neckHalfFraction * (metrics.halfWidthShoulder / maxW);
  const shoulderSlope =
    Math.abs(sn) > neckHalf
      ? Math.pow((Math.abs(sn) - neckHalf) / Math.max(0.01, 1 - neckHalf), 1.32) * metrics.shoulderDrop
      : 0;
  const outerBevel = Math.pow(Math.max(0, Math.abs(sn) - 0.74) / 0.26, 2.0) * 0.010;
  const neckDrop = neckDropFraction(sn, isFront, collar, neckHalf) * metrics.torsoHeight;
  const yTop = metrics.torsoHeight * 0.5 - shoulderSlope - outerBevel - neckDrop;
  const y = yHem + (yTop - yHem) * t;

  // Rounded superellipse cross-section closing smoothly to z = spineCenterZ(t) at |sn| = 1
  const sideRounded = Math.pow(Math.max(0, 1 - Math.pow(Math.abs(sn), 2.3)), 0.52);

  let depthBase: number;
  if (isFront) {
    const chestPeak = Math.exp(-Math.pow((t - 0.68) * 2.1, 2));
    depthBase =
      metrics.frontDepthHem * (1 - t) +
      metrics.frontDepthChest * t * (0.78 + 0.30 * chestPeak);
    depthBase *= 1 - 0.20 * Math.pow(Math.max(0, (t - 0.78) / 0.22), 1.45);
  } else {
    const backPeak = Math.exp(-Math.pow((t - 0.72) * 2.1, 2));
    const lumbarScoop = Math.exp(-Math.pow((t - 0.34) * 3.0, 2)) * 0.010;
    depthBase =
      metrics.backDepthHem * (1 - t) +
      metrics.backDepthChest * t * (0.80 + 0.28 * backPeak) -
      lumbarScoop;
    depthBase *= 1 - 0.12 * Math.pow(Math.max(0, (t - 0.80) / 0.20), 1.45);
  }

  // Tailored athletic ease (1.07 at hem -> 1.05 at shoulders) hugging the natural human body!
  const clearance = 1.07 - t * 0.02;
  const centerZ = spineCenterZ(t);
  const ripple = clothRipple(sn, t, isFront) * (0.35 + 0.65 * sideRounded);
  const z = (isFront ? 1 : -1) * (depthBase * clearance * sideRounded + ripple) + centerZ;
  return new THREE.Vector3(x, y, z);
}

/** Builds Front or Back torso panel (54x58 grid = 3,245 verts each) with isotropic alternating diagonals! */
function buildTorsoPanel(
  garment: GarmentType,
  collar: CollarStyle,
  isFront: boolean
): THREE.BufferGeometry {
  const metrics = GARMENT_METRICS[garment];
  const rect = isFront ? UV_RECTS.front : UV_RECTS.back;
  const segU = 54;
  const segV = 58;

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
      // Alternating diagonal triangulation prevents directional fold bias!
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

/** High-density rounded shoulder seam bridge matching Front/Back top edges identically for seam welding. */
function buildShoulderCapAndSeams(garment: GarmentType, collar: CollarStyle): THREE.BufferGeometry {
  const metrics = GARMENT_METRICS[garment];
  const maxW = Math.max(metrics.halfWidthHem, metrics.halfWidthChest, metrics.halfWidthShoulder);
  const neckHalf = metrics.neckHalfFraction * (metrics.halfWidthShoulder / maxW);
  const rect = UV_RECTS.front;
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  const sides = [-1, 1];
  const seg = 26;
  const rows = 9; // 8 quad strips across front->ridge->back
  let vertOffset = 0;

  for (const side of sides) {
    for (let i = 0; i <= seg; i++) {
      const k = i / seg;
      const sn = side * (neckHalf + (1 - neckHalf) * k);
      const pf = evalTorsoPoint(metrics, collar, sn, 1, true);
      const pb = evalTorsoPoint(metrics, collar, sn, 1, false);
      const uPx = rect.x + rect.w * (0.5 + ((sn * metrics.halfWidthShoulder) / maxW) * 0.49);
      const [u, v] = toUV(uPx, rect.y + 8);

      for (let r = 0; r < rows; r++) {
        const f = r / (rows - 1); // 0 = exact pf, 1 = exact pb
        const pt = pf.clone().lerp(pb, f);
        // Smooth parabolic dome over shoulder seam (strictly 0 at f=0 & f=1 for watertight weld!)
        pt.y += Math.sin(f * Math.PI) * 0.018 * (0.4 + 0.6 * Math.sin(k * Math.PI * 0.85));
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

/** High-resolution seamless ribbed collar band hugging the exact neckline curve. */
function buildCollarBand(garment: GarmentType, collar: CollarStyle): THREE.BufferGeometry {
  const metrics = GARMENT_METRICS[garment];
  const maxW = Math.max(metrics.halfWidthHem, metrics.halfWidthChest, metrics.halfWidthShoulder);
  const neckHalf = metrics.neckHalfFraction * (metrics.halfWidthShoulder / maxW);
  const segLoop = 112;
  const segProfile = 16;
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
  const collarH = collar === 'mandarin' ? 0.036 : metrics.collarThickness * 1.95;
  const collarThick = metrics.collarThickness * 0.80;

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
      const rUp = Math.sin(ang) * collarH * 0.5 + collarH * 0.14 - 0.004;
      const rib = Math.sin((i / segLoop) * Math.PI * 2 * 64) * 0.00035;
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
 * Coaxial high-density lofted sleeve (40 × 24 short / 40 × 38 long) aligned to
 * the updated shoulder joint (±0.180, 1.390, -0.022) with alternating-diagonal triangulation!
 */
function buildSleeve(
  garment: GarmentType,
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

  const segAround = 40;
  const segLen = metrics.isLongSleeve ? 38 : 24;

  // Coaxial with updated Mixamo arm joint world pivot (±0.180, 1.390, -0.022)
  const droop = metrics.isLongSleeve ? LONG_ARM_REST_DROOP_RAD : ARM_REST_DROOP_RAD;
  const armDirX = side * Math.cos(droop);
  const armDirY = -Math.sin(droop);
  const boneX = side * 0.180;
  const boneY = 1.390 - GARMENT_CENTER_Y;
  const boneZ = -0.028;

  const p0 = new THREE.Vector3(boneX - armDirX * 0.022, boneY - armDirY * 0.022, boneZ);
  const p1 = new THREE.Vector3(
    boneX + armDirX * metrics.sleeveLength * 0.46,
    boneY + armDirY * metrics.sleeveLength * 0.46,
    boneZ + 0.008
  );
  const p2 = new THREE.Vector3(
    boneX + side * Math.cos(droop + 0.08) * metrics.sleeveLength,
    boneY - Math.sin(droop + 0.08) * metrics.sleeveLength,
    boneZ + (metrics.isLongSleeve ? 0.036 : 0.016)
  );
  const curve = new THREE.QuadraticBezierCurve3(p0, p1, p2);

  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  for (let il = 0; il <= segLen; il++) {
    const t = il / segLen;
    const center = curve.getPoint(t);
    const tangent = curve.getTangent(t).normalize();

    const forward = new THREE.Vector3(0, 0, 1);
    const topDir = new THREE.Vector3().crossVectors(tangent, forward).normalize();
    if (topDir.y < 0) topDir.negate();
    const frontDir = new THREE.Vector3().crossVectors(topDir, tangent).normalize();
    if (frontDir.z < 0) frontDir.negate();

    const easeT = Math.pow(t, 0.9);
    const capTaper = 1 - 0.18 * Math.pow(Math.max(0, 1 - t / 0.24), 2.0);
    const ry = (metrics.sleeveRadiusTopY * 0.96 + (metrics.sleeveRadiusEnd - metrics.sleeveRadiusTopY * 0.96) * easeT) * capTaper;
    const rz = (metrics.sleeveRadiusTopZ * 1.08 + (metrics.sleeveRadiusEnd * 0.94 - metrics.sleeveRadiusTopZ * 1.08) * easeT) * (0.90 + 0.10 * capTaper);

    for (let ia = 0; ia <= segAround; ia++) {
      const s = ia / segAround;
      const theta = (s - 0.5) * Math.PI * 2;
      const topArch = Math.max(0, Math.cos(theta)) * 0.016 * (1 - Math.min(1, t / 0.45));
      const localTop = Math.cos(theta) * ry + topArch;
      const localFront = Math.sin(theta) * rz * side;
      const crease =
        Math.sin(t * Math.PI * (metrics.isLongSleeve ? 5 : 2.2) + theta * 2) *
        0.0016 *
        Math.sin(t * Math.PI);

      const pt = center
        .clone()
        .addScaledVector(topDir, localTop + crease * Math.cos(theta))
        .addScaledVector(frontDir, localFront + crease * Math.sin(theta));
      positions.push(pt.x, pt.y, pt.z);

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

  const sleeveGeo = new THREE.BufferGeometry();
  sleeveGeo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  sleeveGeo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  sleeveGeo.setIndex(indices);
  sleeveGeo.computeVertexNormals();

  // Cuff trim band mapped to UV_RECTS.cuffs (driven as live slave ring in NeDOClothController!)
  const cuffRect = UV_RECTS.cuffs;
  const cuffBandLen = metrics.isLongSleeve ? 0.044 : 0.022;
  const cuffPos: number[] = [];
  const cuffUV: number[] = [];
  const cuffIdx: number[] = [];
  const endCenter = curve.getPoint(1);
  const endTan = curve.getTangent(1).normalize();
  const topDir = new THREE.Vector3().crossVectors(endTan, new THREE.Vector3(0, 0, 1)).normalize();
  if (topDir.y < 0) topDir.negate();
  const frontDir = new THREE.Vector3().crossVectors(topDir, endTan).normalize();
  if (frontDir.z < 0) frontDir.negate();

  const bandSegs = 6;
  for (let il = 0; il <= bandSegs; il++) {
    const bt = il / bandSegs;
    const bulge = Math.sin(bt * Math.PI) * 0.0024 + 0.0016;
    const offset = -cuffBandLen * (1 - bt);
    const ry = metrics.sleeveRadiusEnd * 0.96 + bulge;
    const rz = metrics.sleeveRadiusEnd * 0.94 + bulge;

    for (let ia = 0; ia <= segAround; ia++) {
      const s = ia / segAround;
      const theta = (s - 0.5) * Math.PI * 2;
      const pt = endCenter
        .clone()
        .addScaledVector(endTan, offset)
        .addScaledVector(topDir, Math.cos(theta) * ry)
        .addScaledVector(frontDir, Math.sin(theta) * rz * side);
      cuffPos.push(pt.x, pt.y, pt.z);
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

  const cuffGeo = new THREE.BufferGeometry();
  cuffGeo.setAttribute('position', new THREE.Float32BufferAttribute(cuffPos, 3));
  cuffGeo.setAttribute('uv', new THREE.Float32BufferAttribute(cuffUV, 2));
  cuffGeo.setIndex(cuffIdx);
  cuffGeo.computeVertexNormals();

  return { sleeveGeo, cuffGeo };
}

/** High-resolution bottom stitched hem lip (108 segs matching Front/Back resolution, slave-bound to cloth!). */
function buildBottomHem(garment: GarmentType, collar: CollarStyle): THREE.BufferGeometry {
  const metrics = GARMENT_METRICS[garment];
  const seg = 108;
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  const hemH = 0.014;
  const rect = UV_RECTS.front;

  const loop: THREE.Vector3[] = [];
  for (let i = 0; i < seg / 2; i++) {
    const sn = -1 + (2 * i) / (seg / 2);
    loop.push(evalTorsoPoint(metrics, collar, sn, 0, true));
  }
  for (let i = 0; i < seg / 2; i++) {
    const sn = 1 - (2 * i) / (seg / 2);
    loop.push(evalTorsoPoint(metrics, collar, sn, 0, false));
  }

  for (let i = 0; i <= seg; i++) {
    const p = loop[i % seg];
    const radial = new THREE.Vector3(p.x, 0, p.z).normalize();
    const outTop = p.clone().add(new THREE.Vector3(0, hemH, 0)).addScaledVector(radial, 0.002);
    const outBot = p.clone().addScaledVector(radial, 0.0012);
    const inBot = p.clone().addScaledVector(radial, -0.003);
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
  interiorMaterial: THREE.MeshStandardMaterial;
  setMannequinMode: (mode: MannequinMode) => void;
  setMannequinModel: (model: MannequinModel) => void;
  setFullKit: (enabled: boolean, shortsColor: string, socksColor: string) => void;
  dispose: () => void;
}

/**
 * Builds the complete articulated Mixamo-rigged mannequin (supports natural Mint.gg CC0
 * GLB and procedural fallback) + high-density tailored garment with unified multi-bone
 * weight painting + unified welded XPBD-NeDO cloth engine + full soccer shorts & socks!
 */
export function buildRiggedGarment(
  garment: GarmentType,
  collar: CollarStyle,
  outerMaterial: THREE.MeshPhysicalMaterial,
  baseColor: string
): BuiltRiggedGarment {
  const root = new THREE.Group();
  root.name = `rigged_${garment}`;

  const bones = createMannequinSkeleton(garment);
  root.add(bones.hips);
  const skeleton = new THREE.Skeleton(bones.all);

  const geometries: THREE.BufferGeometry[] = [];
  const paintableMeshes: THREE.SkinnedMesh[] = [];
  const innerByName = new Map<string, THREE.SkinnedMesh>();

  const interiorMaterial = new THREE.MeshStandardMaterial({
    color: new THREE.Color(baseColor).multiplyScalar(0.32),
    roughness: 0.96,
    metalness: 0.0,
    side: THREE.BackSide,
  });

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
  const rawParts: Array<{ name: string; geo: THREE.BufferGeometry; withInterior: boolean }> = [
    { name: 'front', geo: buildTorsoPanel(garment, collar, true), withInterior: true },
    { name: 'back', geo: buildTorsoPanel(garment, collar, false), withInterior: true },
    { name: 'shoulders', geo: buildShoulderCapAndSeams(garment, collar), withInterior: false },
    { name: 'collar', geo: buildCollarBand(garment, collar), withInterior: false },
    { name: 'hem', geo: buildBottomHem(garment, collar), withInterior: false },
  ];

  const metrics = GARMENT_METRICS[garment];
  if (metrics.hasSleeves) {
    const left = buildSleeve(garment, 1);
    const right = buildSleeve(garment, -1);
    rawParts.push(
      { name: 'leftSleeve', geo: left.sleeveGeo, withInterior: true },
      { name: 'leftCuff', geo: left.cuffGeo, withInterior: false },
      { name: 'rightSleeve', geo: right.sleeveGeo, withInterior: true },
      { name: 'rightCuff', geo: right.cuffGeo, withInterior: false }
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

    if (part.withInterior) {
      const inner = new THREE.SkinnedMesh(part.geo, interiorMaterial);
      inner.bind(skeleton);
      inner.frustumCulled = false;
      inner.name = `${part.name}_inner`;
      root.add(inner);
      innerByName.set(part.name, inner);
    }
  }

  bones.hips.updateMatrixWorld(true);
  skeleton.calculateInverses();

  const clothController = new NeDOClothController(root, paintableMeshes, innerByName, bones);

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
    colliderCount: clothController.colliderCount,
    mannequinMesh,
    mintMannequinMesh: null,
    mannequinMaterial,
    shortsMesh,
    socksMesh,
    shortsMaterial,
    socksMaterial,
    interiorMaterial,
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
      interiorMaterial.dispose();
      skeleton.dispose();
    },
  };

  // Async-load natural CC0 1.0 Mint.gg mannequin, rig, refit anatomical colliders, and conform cloth!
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

      // Auto-fit 18 anatomical colliders directly to the real Mint.gg mesh & conform cloth rest pose!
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
