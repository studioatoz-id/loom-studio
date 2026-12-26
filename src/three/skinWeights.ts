import * as THREE from 'three';
import { GARMENT_METRICS } from '../data/uvSpecs';
import type { GarmentType } from '../types/studio';
import { garmentYShift } from './mannequinRig';
import type { MannequinBones } from './mannequinRig';

/**
 * Distinct, color-coded RGB palette for the 20 Mixamo bones so users can inspect
 * vertex-group weight painting directly in the 3D viewport ("Weights" channel).
 */
export const BONE_WEIGHT_COLORS: ReadonlyArray<[number, number, number]> = [
  [0.95, 0.28, 0.28], // 0  hips
  [0.98, 0.56, 0.20], // 1  spine
  [0.96, 0.86, 0.24], // 2  spine1
  [0.36, 0.88, 0.42], // 3  spine2
  [0.18, 0.86, 0.82], // 4  neck
  [0.45, 0.72, 1.00], // 5  head
  [0.92, 0.34, 0.78], // 6  leftShoulder
  [0.24, 0.54, 1.00], // 7  leftArm
  [0.58, 0.38, 1.00], // 8  leftForeArm
  [0.80, 0.62, 1.00], // 9  leftHand
  [1.00, 0.44, 0.58], // 10 rightShoulder
  [1.00, 0.20, 0.52], // 11 rightArm
  [0.88, 0.26, 0.88], // 12 rightForeArm
  [1.00, 0.70, 0.84], // 13 rightHand
  [0.22, 0.82, 0.62], // 14 leftUpLeg
  [0.18, 0.64, 0.54], // 15 leftLeg
  [0.52, 0.94, 0.78], // 16 leftFoot
  [0.96, 0.68, 0.32], // 17 rightUpLeg
  [0.78, 0.48, 0.18], // 18 rightLeg
  [1.00, 0.84, 0.56], // 19 rightFoot
];

const smoothstep = (e0: number, e1: number, x: number): number => {
  const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
};

/** Blends per-bone RGB colors using each vertex's normalized top-4 skin weights. */
export function computeVertexWeightColors(
  skinIndices: Uint16Array,
  skinWeights: Float32Array,
  count: number
): Float32Array {
  const colors = new Float32Array(count * 3);
  const palLen = BONE_WEIGHT_COLORS.length;
  for (let i = 0; i < count; i++) {
    let r = 0;
    let g = 0;
    let b = 0;
    for (let slot = 0; slot < 4; slot++) {
      const w = skinWeights[i * 4 + slot];
      if (w <= 0) continue;
      const bi = skinIndices[i * 4 + slot] % palLen;
      const c = BONE_WEIGHT_COLORS[bi];
      r += c[0] * w;
      g += c[1] * w;
      b += c[2] * w;
    }
    colors[i * 3] = r;
    colors[i * 3 + 1] = g;
    colors[i * 3 + 2] = b;
  }
  return colors;
}

/** Projects point p onto segment a->b returning unclamped parameter t and distance². */
function projectPointOnSegment(
  px: number,
  py: number,
  pz: number,
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number
): { t: number; distSq: number } {
  const abx = bx - ax;
  const aby = by - ay;
  const abz = bz - az;
  const lenSq = abx * abx + aby * aby + abz * abz || 1e-8;
  const rawT = ((px - ax) * abx + (py - ay) * aby + (pz - az) * abz) / lenSq;
  const tc = Math.max(0, Math.min(1, rawT));
  const cx = ax + abx * tc;
  const cy = ay + aby * tc;
  const cz = az + abz * tc;
  const dx = px - cx;
  const dy = py - cy;
  const dz = pz - cz;
  return { t: rawT, distSq: dx * dx + dy * dy + dz * dz };
}

/**
 * Topologically smooths a full (count × boneCount) skin weight matrix using a
 * seam-welded spatial adjacency graph, then packs the top 4 normalized influences
 * per vertex plus blended RGB weight-paint visualization colors.
 */
export function smoothSkinWeightsTopological(
  positions: Float32Array,
  indices: ArrayLike<number> | null,
  boneCount: number,
  fullWeights: Float32Array,
  passes: number,
  weldTolerance = 0.005
): { skinIndices: Uint16Array; skinWeights: Float32Array; colors: Float32Array } {
  const count = Math.floor(positions.length / 3);
  const invCell = 1 / Math.max(1e-4, weldTolerance);

  // Spatial weld vertices sharing seam coordinates so Front/Back/Shoulder/Sleeve weights blend smoothly
  const cellMap = new Map<string, number[]>();
  const vertToGroup = new Int32Array(count);
  const groupMembers: number[][] = [];

  for (let i = 0; i < count; i++) {
    const x = positions[i * 3];
    const y = positions[i * 3 + 1];
    const z = positions[i * 3 + 2];
    const gx = Math.floor(x * invCell);
    const gy = Math.floor(y * invCell);
    const gz = Math.floor(z * invCell);

    let matched = -1;
    const tolSq = weldTolerance * weldTolerance;
    for (let dx = -1; dx <= 1 && matched < 0; dx++) {
      for (let dy = -1; dy <= 1 && matched < 0; dy++) {
        for (let dz = -1; dz <= 1 && matched < 0; dz++) {
          const bucket = cellMap.get(`${gx + dx}_${gy + dy}_${gz + dz}`);
          if (!bucket) continue;
          for (let k = 0; k < bucket.length; k++) {
            const gId = bucket[k];
            const rep = groupMembers[gId][0];
            const ex = x - positions[rep * 3];
            const ey = y - positions[rep * 3 + 1];
            const ez = z - positions[rep * 3 + 2];
            if (ex * ex + ey * ey + ez * ez <= tolSq) {
              matched = gId;
              break;
            }
          }
        }
      }
    }

    if (matched < 0) {
      matched = groupMembers.length;
      groupMembers.push([i]);
      const key = `${gx}_${gy}_${gz}`;
      const bucket = cellMap.get(key);
      if (bucket) bucket.push(matched);
      else cellMap.set(key, [matched]);
    } else {
      groupMembers[matched].push(i);
    }
    vertToGroup[i] = matched;
  }

  const gCount = groupMembers.length;
  const gAdj: Set<number>[] = Array.from({ length: gCount }, () => new Set<number>());

  if (indices) {
    for (let i = 0; i < indices.length; i += 3) {
      const ga = vertToGroup[indices[i]];
      const gb = vertToGroup[indices[i + 1]];
      const gc = vertToGroup[indices[i + 2]];
      if (ga !== gb) { gAdj[ga].add(gb); gAdj[gb].add(ga); }
      if (gb !== gc) { gAdj[gb].add(gc); gAdj[gc].add(gb); }
      if (gc !== ga) { gAdj[gc].add(ga); gAdj[ga].add(gc); }
    }
  } else {
    for (let i = 0; i < count; i += 3) {
      const ga = vertToGroup[i];
      const gb = vertToGroup[i + 1];
      const gc = vertToGroup[i + 2];
      if (ga !== gb) { gAdj[ga].add(gb); gAdj[gb].add(ga); }
      if (gb !== gc) { gAdj[gb].add(gc); gAdj[gc].add(gb); }
      if (gc !== ga) { gAdj[gc].add(ga); gAdj[ga].add(gc); }
    }
  }

  // Average initial weights per welded group so seam coincidents start identical
  let curr = new Float32Array(gCount * boneCount);
  let next = new Float32Array(gCount * boneCount);
  for (let g = 0; g < gCount; g++) {
    const members = groupMembers[g];
    const invM = 1 / members.length;
    const base = g * boneCount;
    for (let k = 0; k < members.length; k++) {
      const vBase = members[k] * boneCount;
      for (let b = 0; b < boneCount; b++) curr[base + b] += fullWeights[vBase + b] * invM;
    }
  }

  const adjLists = gAdj.map((s) => Array.from(s));
  for (let pass = 0; pass < passes; pass++) {
    for (let g = 0; g < gCount; g++) {
      const nb = adjLists[g];
      const base = g * boneCount;
      if (nb.length === 0) {
        for (let b = 0; b < boneCount; b++) next[base + b] = curr[base + b];
        continue;
      }
      const invN = 1 / nb.length;
      for (let b = 0; b < boneCount; b++) {
        let sum = 0;
        for (let k = 0; k < nb.length; k++) sum += curr[nb[k] * boneCount + b];
        next[base + b] = curr[base + b] * 0.55 + sum * invN * 0.45;
      }
    }
    const tmp = curr;
    curr = next;
    next = tmp;
  }

  // Pack top-4 normalized bone weights per original vertex
  const skinIndices = new Uint16Array(count * 4);
  const skinWeights = new Float32Array(count * 4);
  const topIdx = new Int32Array(4);
  const topVal = new Float32Array(4);

  for (let i = 0; i < count; i++) {
    const base = vertToGroup[i] * boneCount;
    topIdx.fill(0);
    topVal.fill(0);

    for (let b = 0; b < boneCount; b++) {
      const w = curr[base + b];
      if (w <= topVal[3]) continue;
      let pos = 3;
      while (pos > 0 && w > topVal[pos - 1]) pos--;
      for (let s = 3; s > pos; s--) {
        topIdx[s] = topIdx[s - 1];
        topVal[s] = topVal[s - 1];
      }
      topIdx[pos] = b;
      topVal[pos] = w;
    }

    const sum = topVal[0] + topVal[1] + topVal[2] + topVal[3];
    if (sum < 1e-6) {
      skinIndices[i * 4] = 3; // spine2 fallback
      skinWeights[i * 4] = 1;
    } else {
      const invS = 1 / sum;
      for (let s = 0; s < 4; s++) {
        skinIndices[i * 4 + s] = topIdx[s];
        skinWeights[i * 4 + s] = topVal[s] * invS;
      }
    }
  }

  const colors = computeVertexWeightColors(skinIndices, skinWeights, count);
  return { skinIndices, skinWeights, colors };
}

/** Smooths a Mint.gg / custom mannequin SkinnedMesh's full weight buffer in place. */
export function smoothMannequinSkinWeights(
  geo: THREE.BufferGeometry,
  fullWeights: Float32Array,
  boneCount: number,
  passes = 3
): void {
  const pos = geo.attributes.position as THREE.BufferAttribute;
  const idx = geo.index ? geo.index.array : null;
  const { skinIndices, skinWeights, colors } = smoothSkinWeightsTopological(
    pos.array as Float32Array,
    idx,
    boneCount,
    fullWeights,
    passes,
    0.004
  );
  geo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(skinIndices, 4));
  geo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(skinWeights, 4));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.computeVertexNormals();
}

/**
 * Translates all garment panel geometries into mannequin world space and paints
 * ONE unified C² continuous multi-bone vertex-group weight field across front,
 * back, shoulders, collar, sleeves, cuffs, and hem — followed by 4 passes of
 * seam-welded topological Laplacian smoothing for zero pinching or seam tears.
 */
export function paintUnifiedGarmentWeights(
  parts: Array<{ name: string; geo: THREE.BufferGeometry }>,
  bones: MannequinBones,
  garment: GarmentType
): void {
  bones.hips.updateMatrixWorld(true);
  const boneCount = bones.all.length;
  const idxOf = (b: THREE.Bone) => bones.all.indexOf(b);

  const iHips = idxOf(bones.hips);
  const iSpine = idxOf(bones.spine);
  const iSpine1 = idxOf(bones.spine1);
  const iSpine2 = idxOf(bones.spine2);
  const iNeck = idxOf(bones.neck);
  const iLSh = idxOf(bones.leftShoulder);
  const iLArm = idxOf(bones.leftArm);
  const iLFore = idxOf(bones.leftForeArm);
  const iRSh = idxOf(bones.rightShoulder);
  const iRArm = idxOf(bones.rightArm);
  const iRFore = idxOf(bones.rightForeArm);
  const iLUpLeg = idxOf(bones.leftUpLeg);
  const iRUpLeg = idxOf(bones.rightUpLeg);

  const wp = (b: THREE.Bone) => b.getWorldPosition(new THREE.Vector3());
  const pHips = wp(bones.hips);
  const pSpine = wp(bones.spine);
  const pSpine1 = wp(bones.spine1);
  const pSpine2 = wp(bones.spine2);
  const pNeck = wp(bones.neck);
  const pLSh = wp(bones.leftShoulder);
  const pLArm = wp(bones.leftArm);
  const pLElbow = wp(bones.leftForeArm);
  const pLWrist = wp(bones.leftHand);
  const pRSh = wp(bones.rightShoulder);
  const pRArm = wp(bones.rightArm);
  const pRElbow = wp(bones.rightForeArm);
  const pRWrist = wp(bones.rightHand);
  const iHead = idxOf(bones.head);
  const iLLeg = idxOf(bones.leftLeg);
  const iRLeg = idxOf(bones.rightLeg);
  const metrics = GARMENT_METRICS[garment];
  const isLong = metrics.isLongSleeve;
  const yShift = garmentYShift(metrics.torsoHeight);

  // Compute combined vertex/index buffer offsets
  const offsets: number[] = [];
  let totalVerts = 0;
  let totalIndices = 0;
  for (const part of parts) {
    part.geo.translate(0, yShift, 0);
    offsets.push(totalVerts);
    totalVerts += part.geo.attributes.position.count;
    totalIndices += part.geo.index ? part.geo.index.count : part.geo.attributes.position.count;
  }

  const allPos = new Float32Array(totalVerts * 3);
  const allIdx = new Uint32Array(totalIndices);
  const fullW = new Float32Array(totalVerts * boneCount);

  const gauss = (val: number, center: number, sigma: number) => {
    const d = (val - center) / sigma;
    return Math.exp(-d * d);
  };

  let idxCursor = 0;
  for (let pIdx = 0; pIdx < parts.length; pIdx++) {
    const part = parts[pIdx];
    const vOff = offsets[pIdx];
    const pos = part.geo.attributes.position as THREE.BufferAttribute;
    const count = pos.count;
    const name = part.name;

    allPos.set(pos.array as Float32Array, vOff * 3);
    if (part.geo.index) {
      const ix = part.geo.index.array;
      for (let k = 0; k < ix.length; k++) allIdx[idxCursor++] = ix[k] + vOff;
    } else {
      for (let k = 0; k < count; k++) allIdx[idxCursor++] = k + vOff;
    }

    for (let i = 0; i < count; i++) {
      const x = pos.getX(i);
      const y = pos.getY(i);
      const z = pos.getZ(i);
      const ax = Math.abs(x);
      const base = (vOff + i) * boneCount;

      if (name === 'hood') {
        const wHead = smoothstep(1.48, 1.60, y);
        const wNeck = (1 - wHead) * smoothstep(1.42, 1.50, y);
        const wSpine2 = Math.max(0, 1 - wHead - wNeck);
        fullW[base + iHead] = wHead;
        fullW[base + iNeck] = wNeck;
        fullW[base + iSpine2] = wSpine2;
        continue;
      }

      if (name === 'cape') {
        const wSp2 = smoothstep(1.08, 1.44, y);
        const wSp1 = (1 - wSp2) * smoothstep(0.76, 1.12, y);
        const wHip = Math.max(0, 1 - wSp2 - wSp1);
        fullW[base + iSpine2] = wSp2;
        fullW[base + iSpine1] = wSp1;
        fullW[base + iHips] = wHip;
        continue;
      }

      if (name === 'placket') {
        const wSp2 = smoothstep(1.12, 1.36, y);
        const wSp1 = (1 - wSp2) * smoothstep(0.95, 1.16, y);
        const wSp = Math.max(0, 1 - wSp2 - wSp1);
        fullW[base + iSpine2] = wSp2;
        fullW[base + iSpine1] = wSp1;
        fullW[base + iSpine] = wSp;
        continue;
      }

      // 1. Overlapping Gaussian spine chain field (C² smooth everywhere)
      let wHips = gauss(y, pHips.y - 0.04, 0.13);
      let wSpine = gauss(y, pSpine.y, 0.12);
      let wSpine1 = gauss(y, pSpine1.y, 0.12);
      let wSpine2 = gauss(y, pSpine2.y + 0.03, 0.14);
      let wNeck = smoothstep(pSpine2.y + 0.08, pNeck.y + 0.02, y) * 0.42;

      if (name === 'collar') {
        wHips = 0;
        wSpine = 0;
        wSpine1 = 0;
        wSpine2 = 0.72;
        wNeck = 0.24;
        const clL = smoothstep(0.05, 0.14, x) * 0.08;
        const clR = smoothstep(0.05, 0.14, -x) * 0.08;
        fullW[base + iSpine2] = wSpine2 * (1 - clL - clR);
        fullW[base + iNeck] = wNeck;
        fullW[base + iLSh] = clL;
        fullW[base + iRSh] = clR;
        continue;
      }

      // Normalize torso spine chain base before mixing shoulders/arms/thighs
      const spineSum = wHips + wSpine + wSpine1 + wSpine2 + wNeck || 1;
      wHips /= spineSum;
      wSpine /= spineSum;
      wSpine1 /= spineSum;
      wSpine2 /= spineSum;
      wNeck /= spineSum;

      // 2. Unified Shoulder / Clavicle / Armhole / Sleeve field (shared by torso & sleeves!)
      let wLSh = 0;
      let wLArm = 0;
      let wLFore = 0;
      let wRSh = 0;
      let wRArm = 0;
      let wRFore = 0;

      const isLeftPart = name === 'leftSleeve' || name === 'leftCuff';
      const isRightPart = name === 'rightSleeve' || name === 'rightCuff';

      if (x > 0.06 || isLeftPart) {
        const upProj = projectPointOnSegment(x, y, z, pLArm.x, pLArm.y, pLArm.z, pLElbow.x, pLElbow.y, pLElbow.z);
        const foreProj = projectPointOnSegment(x, y, z, pLElbow.x, pLElbow.y, pLElbow.z, pLWrist.x, pLWrist.y, pLWrist.z);
        const shProj = projectPointOnSegment(x, y, z, pLSh.x, pLSh.y, pLSh.z, pLArm.x, pLArm.y, pLArm.z);

        const armHeightMask = isLeftPart ? 1.0 : smoothstep(1.18, 1.34, y);
        const shMask = isLeftPart
          ? (1 - smoothstep(0.05, 0.25, upProj.t)) * 0.42
          : smoothstep(0.095, 0.175, x) * armHeightMask * 0.48 * Math.exp(-shProj.distSq / (0.14 * 0.14));

        const armMask = isLeftPart
          ? Math.max(0.55, smoothstep(-0.18, 0.12, upProj.t))
          : smoothstep(0.145, 0.23, x) * armHeightMask * 0.65 * Math.exp(-upProj.distSq / (0.11 * 0.11));

        const foreMask = isLong && (isLeftPart || foreProj.t > -0.1)
          ? smoothstep(0.72, 1.08, upProj.t) * smoothstep(-0.22, 0.28, foreProj.t)
          : 0;

        wLSh = shMask * (1 - foreMask);
        wLArm = armMask * (1 - foreMask * 0.92);
        wLFore = isLeftPart && foreMask > 0.01 ? foreMask : 0;
        if (name === 'leftCuff') {
          wLSh = 0;
          wLArm = isLong ? 0.05 : 0.98;
          wLFore = isLong ? 0.95 : 0;
        }
      }

      if (x < -0.06 || isRightPart) {
        const upProj = projectPointOnSegment(x, y, z, pRArm.x, pRArm.y, pRArm.z, pRElbow.x, pRElbow.y, pRElbow.z);
        const foreProj = projectPointOnSegment(x, y, z, pRElbow.x, pRElbow.y, pRElbow.z, pRWrist.x, pRWrist.y, pRWrist.z);
        const shProj = projectPointOnSegment(x, y, z, pRSh.x, pRSh.y, pRSh.z, pRArm.x, pRArm.y, pRArm.z);

        const armHeightMask = isRightPart ? 1.0 : smoothstep(1.18, 1.34, y);
        const shMask = isRightPart
          ? (1 - smoothstep(0.05, 0.25, upProj.t)) * 0.42
          : smoothstep(0.095, 0.175, ax) * armHeightMask * 0.48 * Math.exp(-shProj.distSq / (0.14 * 0.14));

        const armMask = isRightPart
          ? Math.max(0.55, smoothstep(-0.18, 0.12, upProj.t))
          : smoothstep(0.145, 0.23, ax) * armHeightMask * 0.65 * Math.exp(-upProj.distSq / (0.11 * 0.11));

        const foreMask = isLong && (isRightPart || foreProj.t > -0.1)
          ? smoothstep(0.72, 1.08, upProj.t) * smoothstep(-0.22, 0.28, foreProj.t)
          : 0;

        wRSh = shMask * (1 - foreMask);
        wRArm = armMask * (1 - foreMask * 0.92);
        wRFore = isRightPart && foreMask > 0.01 ? foreMask : 0;
        if (name === 'rightCuff') {
          wRSh = 0;
          wRArm = isLong ? 0.05 : 0.98;
          wRFore = isLong ? 0.95 : 0;
        }
      }

      // 3. Lower hem / skirt pelvis-to-thigh-to-shin blend so long dresses & robes walk cleanly without splitting
      let wLUpLeg = 0;
      let wRUpLeg = 0;
      let wLLeg = 0;
      let wRLeg = 0;
      if (y < 0.96 && (name === 'front' || name === 'back' || name === 'hem')) {
        const legFade = smoothstep(0.96, 0.72, y) * 0.34;
        const shinFade = y < 0.52 ? smoothstep(0.52, 0.18, y) * 0.20 : 0;
        const sideL = smoothstep(-0.02, 0.12, x);
        const sideR = smoothstep(-0.02, 0.12, -x);
        wLUpLeg = legFade * sideL;
        wRUpLeg = legFade * sideR;
        wLLeg = shinFade * sideL;
        wRLeg = shinFade * sideR;
      }

      const armTotal = wLSh + wLArm + wLFore + wRSh + wRArm + wRFore;
      const legTotal = wLUpLeg + wRUpLeg + wLLeg + wRLeg;
      const extSum = armTotal + legTotal;
      const spineKeep = isLeftPart || isRightPart
        ? Math.max(0.0, Math.min(0.32, 1 - extSum * 0.92))
        : Math.max(0.12, 1 - Math.min(0.88, extSum));

      fullW[base + iHips] = wHips * spineKeep;
      fullW[base + iSpine] = wSpine * spineKeep;
      fullW[base + iSpine1] = wSpine1 * spineKeep;
      fullW[base + iSpine2] = wSpine2 * spineKeep;
      fullW[base + iNeck] = wNeck * spineKeep;
      fullW[base + iLSh] = wLSh;
      fullW[base + iLArm] = wLArm;
      fullW[base + iLFore] = wLFore;
      fullW[base + iRSh] = wRSh;
      fullW[base + iRArm] = wRArm;
      fullW[base + iRFore] = wRFore;
      fullW[base + iLUpLeg] = wLUpLeg;
      fullW[base + iRUpLeg] = wRUpLeg;
      fullW[base + iLLeg] = wLLeg;
      fullW[base + iRLeg] = wRLeg;
    }
  }

  // Run 4 topological Laplacian smoothing passes across ALL welded garment seams together!
  const { skinIndices, skinWeights, colors } = smoothSkinWeightsTopological(
    allPos,
    allIdx,
    boneCount,
    fullW,
    4,
    0.008
  );

  for (let pIdx = 0; pIdx < parts.length; pIdx++) {
    const part = parts[pIdx];
    const vOff = offsets[pIdx];
    const count = part.geo.attributes.position.count;
    part.geo.setAttribute(
      'skinIndex',
      new THREE.Uint16BufferAttribute(skinIndices.slice(vOff * 4, (vOff + count) * 4), 4)
    );
    part.geo.setAttribute(
      'skinWeight',
      new THREE.Float32BufferAttribute(skinWeights.slice(vOff * 4, (vOff + count) * 4), 4)
    );
    part.geo.setAttribute(
      'color',
      new THREE.Float32BufferAttribute(colors.slice(vOff * 3, (vOff + count) * 3), 3)
    );
    part.geo.computeVertexNormals();
  }
}
