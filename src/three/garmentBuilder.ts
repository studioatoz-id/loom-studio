import * as THREE from 'three';
import {
  GARMENT_METRICS,
  UV_RECTS,
  neckDropFraction,
  torsoHalfWidthAt,
} from '../data/uvSpecs';
import { CANVAS_SIZE } from '../types/studio';
import type { CollarStyle, GarmentType, MannequinMode } from '../types/studio';
import {
  ARM_REST_DROOP_RAD,
  LONG_ARM_REST_DROOP_RAD,
  buildFullKitExtras,
  buildMannequinMesh,
  createMannequinSkeleton,
  skinGarmentGeometry,
} from './mannequinRig';
import type { MannequinBones } from './mannequinRig';
import { loadMintMannequinAsset, buildMintSkinnedMannequin } from './mintMannequin';
import { NeDOClothController } from './nedoCloth';
import type { MannequinModel } from '../types/studio';

/** Convert canonical 2048px UV coords (top-left origin) to Three.js UV (bottom-left origin). */
function toUV(px: number, py: number): [number, number] {
  return [px / CANVAS_SIZE, 1 - py / CANVAS_SIZE];
}

/** Smooth organic cloth ripple displacement (subtle enough to preserve crisp artwork). */
function clothRipple(sn: number, t: number, isFront: boolean): number {
  const phase = isFront ? 0.0 : 1.7;
  const hemWeight = Math.pow(1 - t, 1.8) * Math.sin(t * Math.PI * 0.85 + 0.18);
  const hemWave = Math.sin(sn * Math.PI * 3.1 + phase) * 0.0052 * hemWeight;
  const hemWave2 = Math.cos(sn * Math.PI * 5.2 - phase * 0.6) * 0.0022 * hemWeight;

  const armDistL = Math.hypot(sn + 0.9, (t - 0.6) * 1.4);
  const armDistR = Math.hypot(sn - 0.9, (t - 0.6) * 1.4);
  const armFold =
    (Math.exp(-armDistL * armDistL * 6) + Math.exp(-armDistR * armDistR * 6)) *
    Math.sin(t * 14 - Math.abs(sn) * 6 + phase) *
    0.0032;

  const waistFold = Math.exp(-Math.pow((t - 0.36) * 4.5, 2)) * Math.cos(sn * 2.5 + 0.4) * 0.002;
  return hemWave + hemWave2 + armFold + waistFold;
}

/** Evaluates a 3D point on the Front (+1) or Back (-1) torso panel (in local torso space y ∈ [-H/2..+H/2]). */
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

  // Rounded organic shoulder drop so upper shoulders slope softly instead of boxy corners
  const yHem = -metrics.torsoHeight * 0.5 - metrics.hemCurve * (1 - sn * sn);
  const neckHalf = metrics.neckHalfFraction * (metrics.halfWidthShoulder / maxW);
  const shoulderSlope =
    Math.abs(sn) > neckHalf
      ? Math.pow((Math.abs(sn) - neckHalf) / Math.max(0.01, 1 - neckHalf), 1.35) * metrics.shoulderDrop
      : 0;
  // Soft trapezius drop at very outer shoulder tip so sleeve cap joins seamlessly!
  const outerBevel = Math.pow(Math.max(0, Math.abs(sn) - 0.72) / 0.28, 2.0) * 0.022;
  const neckDrop = neckDropFraction(sn, isFront, collar, neckHalf) * metrics.torsoHeight;
  const yTop = metrics.torsoHeight * 0.5 - shoulderSlope - outerBevel - neckDrop;
  const y = yHem + (yTop - yHem) * t;

  // Organic rounded superellipse ribcage cross-section
  const sideRounded = Math.pow(Math.max(0, 1 - Math.pow(Math.abs(sn), 2.25)), 0.52);

  let depthBase: number;
  if (isFront) {
    const chestPeak = Math.exp(-Math.pow((t - 0.66) * 2.0, 2));
    depthBase =
      metrics.frontDepthHem * (1 - t) +
      metrics.frontDepthChest * t * (0.76 + 0.34 * chestPeak);
    depthBase *= 1 - 0.42 * Math.pow(Math.max(0, (t - 0.76) / 0.24), 1.45);
  } else {
    const backPeak = Math.exp(-Math.pow((t - 0.72) * 2.0, 2));
    const lumbar = Math.exp(-Math.pow((t - 0.32) * 3.0, 2)) * 0.012;
    depthBase =
      metrics.backDepthHem * (1 - t) +
      metrics.backDepthChest * t * (0.78 + 0.28 * backPeak) -
      lumbar;
    depthBase *= 1 - 0.4 * Math.pow(Math.max(0, (t - 0.78) / 0.22), 1.45);
  }

  // Generous mannequin torso & shorts clearance so chalk-white pelvis/shorts NEVER poke through!
  const clearance = 1.26 - t * 0.16; // 1.26 at hem, 1.10 at shoulders
  const postureZ = Math.sin(t * Math.PI) * 0.008 - Math.pow(t, 2) * 0.01;
  const ripple = clothRipple(sn, t, isFront) * (0.35 + 0.65 * sideRounded);
  const z = (isFront ? 1 : -1) * (depthBase * clearance * sideRounded + ripple) + postureZ;
  return new THREE.Vector3(x, y, z);
}

/** Builds Front or Back torso BufferGeometry with exact planar UV projection into UV_RECTS. */
function buildTorsoPanel(
  garment: GarmentType,
  collar: CollarStyle,
  isFront: boolean
): THREE.BufferGeometry {
  const metrics = GARMENT_METRICS[garment];
  const rect = isFront ? UV_RECTS.front : UV_RECTS.back;
  const segU = 56;
  const segV = 56;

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
      indices.push(a, b, d, a, d, c);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/** Smoothly welds shoulder top seams and upper side seams between Front & Back with rounded curvature. */
function buildShoulderCapAndSeams(garment: GarmentType, collar: CollarStyle): THREE.BufferGeometry {
  const metrics = GARMENT_METRICS[garment];
  const maxW = Math.max(metrics.halfWidthHem, metrics.halfWidthChest, metrics.halfWidthShoulder);
  const neckHalf = metrics.neckHalfFraction * (metrics.halfWidthShoulder / maxW);
  const rect = UV_RECTS.front;
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  const sides = [-1, 1];
  let vertOffset = 0;
  for (const side of sides) {
    const seg = 20;
    for (let i = 0; i <= seg; i++) {
      const k = i / seg;
      const sn = side * (neckHalf + (1 - neckHalf) * k);
      const pf = evalTorsoPoint(metrics, collar, sn, 1, true);
      const pb = evalTorsoPoint(metrics, collar, sn, 1, false);
      const mid = new THREE.Vector3().addVectors(pf, pb).multiplyScalar(0.5);
      // Rounded arch along shoulder seam
      mid.y += 0.008 * Math.sin(k * Math.PI * 0.85);
      const pf2 = pf.clone().lerp(mid, 0.35);
      pf2.y += 0.004;
      const pb2 = pb.clone().lerp(mid, 0.35);
      pb2.y += 0.004;

      const uPx = rect.x + rect.w * (0.5 + ((sn * metrics.halfWidthShoulder) / maxW) * 0.49);
      const [u, v] = toUV(uPx, rect.y + 8);
      positions.push(
        pf.x, pf.y, pf.z,
        pf2.x, pf2.y, pf2.z,
        mid.x, mid.y, mid.z,
        pb2.x, pb2.y, pb2.z,
        pb.x, pb.y, pb.z
      );
      uvs.push(u, v, u, v, u, v, u, v, u, v);
    }
    for (let i = 0; i < seg; i++) {
      const a = vertOffset + i * 5;
      for (let j = 0; j < 4; j++) {
        const p0 = a + j;
        const p1 = p0 + 1;
        const p2 = p0 + 5;
        const p3 = p2 + 1;
        if (side > 0) indices.push(p0, p2, p3, p0, p3, p1);
        else indices.push(p0, p3, p2, p0, p1, p3);
      }
    }
    vertOffset += (seg + 1) * 5;
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Seamless ribbed Collar band hugging the exact neckline curve with smoothed continuous normals
 * (no back-neck discontinuity, smooth pinstripe UVs, and recessed inner lap covering the seam!).
 */
function buildCollarBand(garment: GarmentType, collar: CollarStyle): THREE.BufferGeometry {
  const metrics = GARMENT_METRICS[garment];
  const maxW = Math.max(metrics.halfWidthHem, metrics.halfWidthChest, metrics.halfWidthShoulder);
  const neckHalf = metrics.neckHalfFraction * (metrics.halfWidthShoulder / maxW);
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

  // Smooth the seam corners lightly (2 passes Laplacian) so normals & pinstripe never pinch!
  for (let pass = 0; pass < 3; pass++) {
    const copy = loopPts.map((p) => p.clone());
    for (let i = 0; i < segLoop; i++) {
      // Keep sharp front V-tip on v-neck while smoothing shoulder transitions
      if (collar === 'v-neck' && i === Math.round(halfSteps * 0.5)) continue;
      const prev = copy[(i - 1 + segLoop) % segLoop];
      const next = copy[(i + 1) % segLoop];
      loopPts[i].lerp(prev.clone().add(next).multiplyScalar(0.5), 0.35);
    }
  }

  const neckCenter = new THREE.Vector3(0, 0, 0);
  for (const p of loopPts) neckCenter.add(p);
  neckCenter.divideScalar(loopPts.length);

  // Precompute smoothed radial outward vectors
  const radials: THREE.Vector3[] = [];
  for (let i = 0; i < segLoop; i++) {
    const curr = loopPts[i];
    const r = new THREE.Vector3(curr.x - neckCenter.x, 0.08, curr.z - neckCenter.z).normalize();
    radials.push(r);
  }

  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  const collarH = collar === 'mandarin' ? 0.036 : metrics.collarThickness * 1.95;
  const collarThick = metrics.collarThickness * 0.78;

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
      // Drop lower lip -0.011 m below neckline seam to completely overlap torso fabric edge!
      const rUp = Math.sin(ang) * collarH * 0.5 + collarH * 0.14 - 0.004;
      const rib = Math.sin((i / segLoop) * Math.PI * 2 * 56) * 0.00035;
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
 * Seamless lofted sleeve rooted cleanly INSIDE the torso shoulder & chest contour
 * aligned with the mannequin arm bone direction (zero floating gaps!).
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

  const segAround = 44;
  const segLen = metrics.isLongSleeve ? 36 : 22;

  // Match exact mannequin arm joint world axis (x = ±0.19, y = 1.373 -> local y = +0.218)!
  const droop = metrics.isLongSleeve ? LONG_ARM_REST_DROOP_RAD : ARM_REST_DROOP_RAD;
  const armDirX = side * Math.cos(droop);
  const armDirY = -Math.sin(droop);
  const boneX = side * 0.19;
  const boneY = 1.373 - 1.155; // +0.218 local torso offset

  // Extend -0.065m straight back inside shoulder so sleeve cap envelopes deltoid & welds into chest!
  const p0 = new THREE.Vector3(boneX - armDirX * 0.065, boneY - armDirY * 0.065, -0.004);
  const p1 = new THREE.Vector3(
    boneX + armDirX * metrics.sleeveLength * 0.45,
    boneY + armDirY * metrics.sleeveLength * 0.45,
    0.004
  );
  const p2 = new THREE.Vector3(
    boneX + side * Math.cos(droop + 0.08) * metrics.sleeveLength,
    boneY - Math.sin(droop + 0.08) * metrics.sleeveLength,
    metrics.isLongSleeve ? 0.032 : 0.01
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

    // Smoothly taper inner root cap so sleeve nests flush beneath the shoulder slope (no sharp shoulder ridge!)
    const easeT = Math.pow(t, 0.9);
    const capTaper = 1 - 0.34 * Math.pow(Math.max(0, 1 - t / 0.28), 2.0);
    const ry = (metrics.sleeveRadiusTopY * 0.84 + (metrics.sleeveRadiusEnd - metrics.sleeveRadiusTopY * 0.84) * easeT) * capTaper;
    const rz = (Math.max(0.084, metrics.sleeveRadiusTopZ * 1.05) + (metrics.sleeveRadiusEnd * 0.92 - Math.max(0.084, metrics.sleeveRadiusTopZ * 1.05)) * easeT) * (0.85 + 0.15 * capTaper);

    for (let ia = 0; ia <= segAround; ia++) {
      const s = ia / segAround;
      const theta = (s - 0.5) * Math.PI * 2;
      const localTop = Math.cos(theta) * ry;
      const localFront = Math.sin(theta) * rz * side;
      const crease =
        Math.sin(t * Math.PI * (metrics.isLongSleeve ? 5 : 2.2) + theta * 2) *
        0.0022 *
        (0.25 + 0.75 * t);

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
      indices.push(a, b, d, a, d, c);
    }
  }

  const sleeveGeo = new THREE.BufferGeometry();
  sleeveGeo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  sleeveGeo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  sleeveGeo.setIndex(indices);
  sleeveGeo.computeVertexNormals();

  // Cuff trim band mapped to UV_RECTS.cuffs
  const cuffRect = UV_RECTS.cuffs;
  const cuffBandLen = metrics.isLongSleeve ? 0.046 : 0.022;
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
    const bulge = Math.sin(bt * Math.PI) * 0.0026 + 0.0018;
    const offset = -cuffBandLen * (1 - bt);
    const ry = metrics.sleeveRadiusEnd * 0.96 + bulge;
    const rz = metrics.sleeveRadiusEnd * 0.92 + bulge;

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

/** Bottom stitched hem lip ring for crisp thickness. */
function buildBottomHem(garment: GarmentType, collar: CollarStyle): THREE.BufferGeometry {
  const metrics = GARMENT_METRICS[garment];
  const seg = 64;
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
 * Builds the complete articulated Mixamo-rigged mannequin (supports Mint.gg CC0 GLB
 * AND procedural fallback!) + seamless garment + NeDO cloth sim + optional soccer shorts & socks!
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

  // Sculpted smooth matte chalk-white mannequin material (used for both Mint.gg CC0 & Procedural!)
  const mannequinMaterial = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#dfe2e7'),
    roughness: 0.62,
    metalness: 0.04,
  });
  const mannequinMesh = buildMannequinMesh(bones, garment, mannequinMaterial);
  mannequinMesh.bind(skeleton);
  root.add(mannequinMesh);
  geometries.push(mannequinMesh.geometry);

  // Full kit matching shorts + knee-high socks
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

  // Bind every garment panel as a SkinnedMesh on the exact same skeleton
  const addSkinnedPart = (localGeo: THREE.BufferGeometry, name: string, withInterior = true) => {
    const skinnedGeo = skinGarmentGeometry(localGeo, bones, name, garment, collar);
    localGeo.dispose();
    geometries.push(skinnedGeo);

    const mesh = new THREE.SkinnedMesh(skinnedGeo, outerMaterial);
    mesh.bind(skeleton);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.frustumCulled = false;
    mesh.name = name;
    mesh.userData.panel = name;
    root.add(mesh);
    paintableMeshes.push(mesh);

    if (withInterior) {
      const inner = new THREE.SkinnedMesh(skinnedGeo, interiorMaterial);
      inner.bind(skeleton);
      inner.frustumCulled = false;
      inner.name = `${name}_inner`;
      root.add(inner);
      innerByName.set(name, inner);
    }
  };

  addSkinnedPart(buildTorsoPanel(garment, collar, true), 'front');
  addSkinnedPart(buildTorsoPanel(garment, collar, false), 'back');
  addSkinnedPart(buildShoulderCapAndSeams(garment, collar), 'shoulders', false);
  addSkinnedPart(buildCollarBand(garment, collar), 'collar', false);
  addSkinnedPart(buildBottomHem(garment, collar), 'hem', false);

  const metrics = GARMENT_METRICS[garment];
  if (metrics.hasSleeves) {
    const left = buildSleeve(garment, 1);
    const right = buildSleeve(garment, -1);
    addSkinnedPart(left.sleeveGeo, 'leftSleeve', true);
    addSkinnedPart(left.cuffGeo, 'leftCuff', false);
    addSkinnedPart(right.sleeveGeo, 'rightSleeve', true);
    addSkinnedPart(right.cuffGeo, 'rightCuff', false);
  }

  bones.hips.updateMatrixWorld(true);
  skeleton.calculateInverses();

  const clothController = new NeDOClothController(root, paintableMeshes, innerByName, bones);

  let currentMode: MannequinMode = 'matte-white';
  let currentModel: MannequinModel = 'mint';
  let disposed = false;

  const built: BuiltRiggedGarment = {
    root,
    bones,
    skeleton,
    paintableMeshes,
    clothController,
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
    },
    setFullKit: (enabled: boolean, shortsColor: string, socksColor: string) => {
      shortsMesh.visible = enabled;
      socksMesh.visible = enabled;
      shortsMaterial.color.set(shortsColor);
      socksMaterial.color.set(socksColor);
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

  // Async-load CC0 1.0 Mint.gg "Human Figure T-Pose" mannequin GLB and swap seamlessly once ready!
  loadMintMannequinAsset()
    .then(({ geo, normalMap }) => {
      if (disposed) return;
      const savedRot = bones.hips.rotation.clone();
      const savedPos = bones.hips.position.clone();
      const savedBoneRots = bones.all.map((b) => b.rotation.clone());

      // Temporarily return skeleton to rest pose for exact Mint.gg T-Pose→A-Pose bind!
      for (const b of bones.all) b.rotation.set(0, 0, 0);
      bones.hips.position.set(0, 0.94, 0);
      bones.hips.updateMatrixWorld(true);

      const mintMesh = buildMintSkinnedMannequin(geo, normalMap, bones, garment, mannequinMaterial);
      mintMesh.bind(skeleton);
      root.add(mintMesh);
      built.mintMannequinMesh = mintMesh;

      // Restore live animation pose immediately!
      bones.hips.position.copy(savedPos);
      bones.hips.rotation.copy(savedRot);
      bones.all.forEach((b, i) => b.rotation.copy(savedBoneRots[i]));
      bones.hips.updateMatrixWorld(true);

      built.setMannequinMode(currentMode);
    })
    .catch((err) => {
      console.warn('Mint.gg mannequin GLB failed to load; keeping procedural mannequin.', err);
    });

  return built;
}
