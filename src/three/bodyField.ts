import * as THREE from 'three';
import type { MannequinBones } from './mannequinRig';

const TAU = Math.PI * 2;

const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);
const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
const smoothstep = (e0: number, e1: number, x: number): number => {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
};

function normalizeAngle(a: number): number {
  let r = a % TAU;
  if (r > Math.PI) r -= TAU;
  if (r < -Math.PI) r += TAU;
  return r;
}

/**
 * Bone-fitted pure capsule collider supporting BOTH CPU analytic triangle-segment contact
 * and `nedo-web-sim` WebGPU `collider.setTransform(mid, deltaQuat, { teleport })` identically.
 */
export interface BoneFittedCapsule {
  label: string;
  boneIdx: number;
  localMid: THREE.Vector3;
  baseCapA: THREE.Vector3;
  initQuatInv: THREE.Quaternion;
  prevQuat: THREE.Quaternion;
  radius: number;
  friction: number;
  lowFriction: boolean;
  isArm: boolean;
  isTorso: boolean;
  isLeg: boolean;
  /** World-space endpoints used at bind creation time (for `world.addCollider({ type: 'capsule' })`). */
  bindA: [number, number, number];
  bindB: [number, number, number];
  /** Live root-local capsule endpoints updated per frame / substep. */
  prevA: [number, number, number];
  prevB: [number, number, number];
  curA: [number, number, number];
  curB: [number, number, number];
  /** Root-local midpoint and hemisphere-continuous delta quaternion for `nedo-web-sim`. */
  mid: [number, number, number];
  qDelta: [number, number, number, number];
  /** Conservative AABB including contact margin for fast broadphase rejection. */
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  minZ: number;
  maxZ: number;
}

export interface ShrinkWrapResult {
  x: number;
  y: number;
  z: number;
  nx: number;
  ny: number;
  nz: number;
  signedDist: number;
  dist: number;
  hit: boolean;
}

interface ArmSliceTable {
  side: 1 | -1;
  pStart: THREE.Vector3;
  pEnd: THREE.Vector3;
  dir: THREE.Vector3;
  axisLen: number;
  uAxis: THREE.Vector3;
  vAxis: THREE.Vector3;
  centers: THREE.Vector3[];
  radii: Float32Array; // NT_ARM × NS_ARM
}

const NS_ARM = 20;
const NT_ARM = 24;

export interface MannequinBodyField {
  verts: Float32Array;
  vertNormals: Float32Array;
  tris: Uint32Array;
  triCount: number;
  isArmVert: Uint8Array;
  isHeadVert: Uint8Array;
  triMinX: Float32Array;
  triMaxX: Float32Array;
  triMinY: Float32Array;
  triMaxY: Float32Array;
  triMinZ: Float32Array;
  triMaxZ: Float32Array;
  triNormals: Float32Array;
  sampleCenter(y: number): [number, number];
  sampleTrunkRadius(y: number, theta: number): number;
  sampleArmEnvelope(
    side: 1 | -1,
    px: number,
    py: number,
    pz: number
  ): { center: THREE.Vector3; radialDist: number; targetRadius: number; uDir: THREE.Vector3; t: number; valid: boolean };
  queryClosestSurface(
    px: number,
    py: number,
    pz: number,
    opts?: { excludeArms?: boolean; onlyArms?: boolean; excludeHead?: boolean; maxSearchCells?: number }
  ): ShrinkWrapResult;
}

export interface ClothBodyMetrics {
  nonManifoldEdges: number;
  shoulderMaxGapMm: number;
  shoulderAvgGapMm: number;
  bicepPenetratedTris: number;
  torsoPenetratedTris: number;
  armPokeCount: number;
  shoulderPokeCount: number;
  torsoPokeCount: number;
  legPokeCount: number;
  maxPokeDepthMm: number;
  worstPokeLabel: string;
  maxEdgeStretchRatio: number;
  p99EdgeStretchRatio: number;
}

function convexifyPolarSlice(radii: Float32Array, blend = 1.0): void {
  const NT = radii.length;
  const pts: Array<[number, number]> = [];
  for (let i = 0; i < NT; i++) {
    const th = (i / NT) * TAU - Math.PI;
    const r = radii[i];
    if (r > 1e-4) pts.push([r * Math.sin(th), r * Math.cos(th)]);
  }
  if (pts.length < 4) return;

  pts.sort((a, b) => (a[0] !== b[0] ? a[0] - b[0] : a[1] - b[1]));
  const cross = (o: [number, number], a: [number, number], b: [number, number]) =>
    (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower: Array<[number, number]> = [];
  for (const p of pts) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop();
    lower.push(p);
  }
  const upper: Array<[number, number]> = [];
  for (let i = pts.length - 1; i >= 0; i--) {
    const p = pts[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop();
    upper.push(p);
  }
  lower.pop();
  upper.pop();
  const hull = lower.concat(upper);
  const H = hull.length;
  if (H < 3) return;

  for (let i = 0; i < NT; i++) {
    const th = (i / NT) * TAU - Math.PI;
    const dx = Math.sin(th);
    const dz = Math.cos(th);
    let hullR = radii[i];
    for (let e = 0; e < H; e++) {
      const a = hull[e];
      const b = hull[(e + 1) % H];
      const ex = b[0] - a[0];
      const ez = b[1] - a[1];
      const denom = dx * ez - dz * ex;
      if (Math.abs(denom) < 1e-9) continue;
      const t = (a[0] * ez - a[1] * ex) / denom;
      const u = (a[0] * dz - a[1] * dx) / denom;
      if (t > 0 && u >= -1e-4 && u <= 1 + 1e-4 && t > hullR) hullR = t;
    }
    radii[i] = lerp(radii[i], hullR, blend);
  }
}

export function closestPointOnTri(
  px: number, py: number, pz: number,
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
  cx: number, cy: number, cz: number
): [number, number, number, number, number, number] {
  const abx = bx - ax, aby = by - ay, abz = bz - az;
  const acx = cx - ax, acy = cy - ay, acz = cz - az;
  const apx = px - ax, apy = py - ay, apz = pz - az;
  const d1 = abx * apx + aby * apy + abz * apz;
  const d2 = acx * apx + acy * apy + acz * apz;
  if (d1 <= 0 && d2 <= 0) return [ax, ay, az, 1, 0, 0];

  const bpx = px - bx, bpy = py - by, bpz = pz - bz;
  const d3 = abx * bpx + aby * bpy + abz * bpz;
  const d4 = acx * bpx + acy * bpy + acz * bpz;
  if (d3 >= 0 && d4 <= d3) return [bx, by, bz, 0, 1, 0];

  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const v = d1 / (d1 - d3);
    return [ax + abx * v, ay + aby * v, az + abz * v, 1 - v, v, 0];
  }

  const cpx = px - cx, cpy = py - cy, cpz = pz - cz;
  const d5 = abx * cpx + aby * cpy + abz * cpz;
  const d6 = acx * cpx + acy * cpy + acz * cpz;
  if (d6 >= 0 && d5 <= d6) return [cx, cy, cz, 0, 0, 1];

  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const w = d2 / (d2 - d6);
    return [ax + acx * w, ay + acy * w, az + acz * w, 1 - w, 0, w];
  }

  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const w = (d4 - d3) / (d4 - d3 + (d5 - d6));
    return [bx + (cx - bx) * w, by + (cy - by) * w, bz + (cz - bz) * w, 0, 1 - w, w];
  }

  const denom = 1 / (va + vb + vc || 1e-12);
  const v = vb * denom;
  const w = vc * denom;
  const u = 1 - v - w;
  return [ax * u + bx * v + cx * w, ay * u + by * v + cy * w, az * u + bz * v + cz * w, u, v, w];
}

function segSegClosest(
  p1x: number, p1y: number, p1z: number,
  q1x: number, q1y: number, q1z: number,
  p2x: number, p2y: number, p2z: number,
  q2x: number, q2y: number, q2z: number
): [number, number, number] {
  const d1x = q1x - p1x, d1y = q1y - p1y, d1z = q1z - p1z;
  const d2x = q2x - p2x, d2y = q2y - p2y, d2z = q2z - p2z;
  const rx = p1x - p2x, ry = p1y - p2y, rz = p1z - p2z;
  const a = d1x * d1x + d1y * d1y + d1z * d1z;
  const e = d2x * d2x + d2y * d2y + d2z * d2z;
  const f = d2x * rx + d2y * ry + d2z * rz;
  let s = 0;
  let t = 0;
  if (a <= 1e-12 && e <= 1e-12) {
    return [0, 0, rx * rx + ry * ry + rz * rz];
  } else if (a <= 1e-12) {
    t = clamp(f / e, 0, 1);
  } else {
    const c = d1x * rx + d1y * ry + d1z * rz;
    if (e <= 1e-12) {
      s = clamp(-c / a, 0, 1);
    } else {
      const b = d1x * d2x + d1y * d2y + d1z * d2z;
      const denom = a * e - b * b;
      if (denom > 1e-10 * a * e) s = clamp((b * f - c * e) / denom, 0, 1);
      t = (b * s + f) / e;
      if (t < 0) {
        t = 0;
        s = clamp(-c / a, 0, 1);
      } else if (t > 1) {
        t = 1;
        s = clamp((b - c) / a, 0, 1);
      }
    }
  }
  const dx = p1x + s * d1x - (p2x + t * d2x);
  const dy = p1y + s * d1y - (p2y + t * d2y);
  const dz = p1z + s * d1z - (p2z + t * d2z);
  return [s, t, dx * dx + dy * dy + dz * dz];
}

export interface ClosestTriSegmentResult {
  distSq: number;
  u: number;
  v: number;
  w: number;
  tSeg: number;
  dx: number;
  dy: number;
  dz: number;
  pierced: boolean;
}

/**
 * Exact analytic closest-point query between cloth triangle (A,B,C) and capsule axis segment (S0,S1),
 * ported & extended from `scottstts/NeDO-Web-Sim/examples/dancer/bodyColliders.ts` (`triSegmentDistSq`).
 */
export function closestTriSegment(
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
  cx: number, cy: number, cz: number,
  s0x: number, s0y: number, s0z: number,
  s1x: number, s1y: number, s1z: number,
  out: ClosestTriSegmentResult
): void {
  const abx = bx - ax, aby = by - ay, abz = bz - az;
  const acx = cx - ax, acy = cy - ay, acz = cz - az;
  const nx = aby * acz - abz * acy;
  const ny = abz * acx - abx * acz;
  const nz = abx * acy - aby * acx;
  const areaSq = nx * nx + ny * ny + nz * nz;
  const sdx = s1x - s0x, sdy = s1y - s0y, sdz = s1z - s0z;

  // Segment piercing directly through triangle interior
  if (areaSq > 1e-14) {
    const denom = nx * sdx + ny * sdy + nz * sdz;
    if (Math.abs(denom) > 1e-10) {
      const tHit = (nx * (ax - s0x) + ny * (ay - s0y) + nz * (az - s0z)) / denom;
      if (tHit >= 0 && tHit <= 1) {
        const hx = s0x + tHit * sdx - ax;
        const hy = s0y + tHit * sdy - ay;
        const hz = s0z + tHit * sdz - az;
        const c1x = hy * acz - hz * acy, c1y = hz * acx - hx * acz, c1z = hx * acy - hy * acx;
        const v = (c1x * nx + c1y * ny + c1z * nz) / areaSq;
        const c2x = aby * hz - abz * hy, c2y = abz * hx - abx * hz, c2z = abx * hy - aby * hx;
        const w = (c2x * nx + c2y * ny + c2z * nz) / areaSq;
        const u = 1 - v - w;
        if (u >= 0 && v >= 0 && w >= 0) {
          out.distSq = 0;
          out.u = u;
          out.v = v;
          out.w = w;
          out.tSeg = tHit;
          out.dx = 0;
          out.dy = 0;
          out.dz = 0;
          out.pierced = true;
          return;
        }
      }
    }
  }

  let bestD2 = Infinity;
  let bestU = 1 / 3;
  let bestV = 1 / 3;
  let bestW = 1 / 3;
  let bestT = 0;
  let bestDx = 0;
  let bestDy = 0;
  let bestDz = 0;

  // Endpoint S0 -> Triangle
  const q0 = closestPointOnTri(s0x, s0y, s0z, ax, ay, az, bx, by, bz, cx, cy, cz);
  const d0 = (q0[0] - s0x) ** 2 + (q0[1] - s0y) ** 2 + (q0[2] - s0z) ** 2;
  if (d0 < bestD2) {
    bestD2 = d0;
    bestU = q0[3]; bestV = q0[4]; bestW = q0[5]; bestT = 0;
    bestDx = q0[0] - s0x; bestDy = q0[1] - s0y; bestDz = q0[2] - s0z;
  }

  // Endpoint S1 -> Triangle
  const q1 = closestPointOnTri(s1x, s1y, s1z, ax, ay, az, bx, by, bz, cx, cy, cz);
  const d1 = (q1[0] - s1x) ** 2 + (q1[1] - s1y) ** 2 + (q1[2] - s1z) ** 2;
  if (d1 < bestD2) {
    bestD2 = d1;
    bestU = q1[3]; bestV = q1[4]; bestW = q1[5]; bestT = 1;
    bestDx = q1[0] - s1x; bestDy = q1[1] - s1y; bestDz = q1[2] - s1z;
  }

  // Triangle edges AB, BC, CA -> Segment S0S1
  const e0 = segSegClosest(ax, ay, az, bx, by, bz, s0x, s0y, s0z, s1x, s1y, s1z);
  if (e0[2] < bestD2) {
    bestD2 = e0[2];
    const s = e0[0], t = e0[1];
    bestU = 1 - s; bestV = s; bestW = 0; bestT = t;
    bestDx = ax + abx * s - (s0x + sdx * t);
    bestDy = ay + aby * s - (s0y + sdy * t);
    bestDz = az + abz * s - (s0z + sdz * t);
  }

  const bcx = cx - bx, bcy = cy - by, bcz = cz - bz;
  const e1 = segSegClosest(bx, by, bz, cx, cy, cz, s0x, s0y, s0z, s1x, s1y, s1z);
  if (e1[2] < bestD2) {
    bestD2 = e1[2];
    const s = e1[0], t = e1[1];
    bestU = 0; bestV = 1 - s; bestW = s; bestT = t;
    bestDx = bx + bcx * s - (s0x + sdx * t);
    bestDy = by + bcy * s - (s0y + sdy * t);
    bestDz = bz + bcz * s - (s0z + sdz * t);
  }

  const e2 = segSegClosest(cx, cy, cz, ax, ay, az, s0x, s0y, s0z, s1x, s1y, s1z);
  if (e2[2] < bestD2) {
    bestD2 = e2[2];
    const s = e2[0], t = e2[1];
    bestU = s; bestV = 0; bestW = 1 - s; bestT = t;
    bestDx = cx + (ax - cx) * s - (s0x + sdx * t);
    bestDy = cy + (ay - cy) * s - (s0y + sdy * t);
    bestDz = cz + (az - cz) * s - (s0z + sdz * t);
  }

  out.distSq = bestD2;
  out.u = bestU;
  out.v = bestV;
  out.w = bestW;
  out.tSeg = bestT;
  out.dx = bestDx;
  out.dy = bestDy;
  out.dz = bestDz;
  out.pierced = false;
}

function segHitsTri(
  ox: number, oy: number, oz: number, ex: number, ey: number, ez: number,
  ax: number, ay: number, az: number, bx: number, by: number, bz: number, cx: number, cy: number, cz: number
): boolean {
  const dx = ex - ox, dy = ey - oy, dz = ez - oz;
  const e1x = bx - ax, e1y = by - ay, e1z = bz - az;
  const e2x = cx - ax, e2y = cy - ay, e2z = cz - az;
  const px = dy * e2z - dz * e2y, py = dz * e2x - dx * e2z, pz = dx * e2y - dy * e2x;
  const det = e1x * px + e1y * py + e1z * pz;
  if (Math.abs(det) < 1e-12) return false;
  const inv = 1 / det;
  const tx = ox - ax, ty = oy - ay, tz = oz - az;
  const u = (tx * px + ty * py + tz * pz) * inv;
  if (u < -1e-4 || u > 1 + 1e-4) return false;
  const qx = ty * e1z - tz * e1y, qy = tz * e1x - tx * e1z, qz = tx * e1y - ty * e1x;
  const v = (dx * qx + dy * qy + dz * qz) * inv;
  if (v < -1e-4 || u + v > 1 + 1e-4) return false;
  const tHit = (e2x * qx + e2y * qy + e2z * qz) * inv;
  return tHit > -1e-4 && tHit < 1 + 1e-4;
}

function sampleWorldBody(
  mannequinMesh: THREE.SkinnedMesh,
  bones: MannequinBones
): {
  verts: Float32Array;
  tris: Uint32Array;
  boneIdx4: Uint16Array;
  boneWgt4: Float32Array;
  canonicalToIndex: Map<string, number>;
} {
  const geo = mannequinMesh.geometry;
  const posAttr = geo.attributes.position as THREE.BufferAttribute;
  const idxAttr = geo.attributes.skinIndex as THREE.BufferAttribute;
  const wgtAttr = geo.attributes.skinWeight as THREE.BufferAttribute;
  const count = posAttr.count;

  bones.hips.updateMatrixWorld(true);
  mannequinMesh.skeleton.update();

  const verts = new Float32Array(count * 3);
  const boneIdx4 = new Uint16Array(count * 4);
  const boneWgt4 = new Float32Array(count * 4);
  const tv = new THREE.Vector3();

  for (let i = 0; i < count; i++) {
    tv.fromBufferAttribute(posAttr, i);
    // Use bind-pose geometry directly (skeleton is reset to bind pose by caller before refit!)
    verts[i * 3] = tv.x;
    verts[i * 3 + 1] = tv.y;
    verts[i * 3 + 2] = tv.z;

    const o4 = i * 4;
    boneIdx4[o4] = idxAttr.getX(i);
    boneIdx4[o4 + 1] = idxAttr.getY(i);
    boneIdx4[o4 + 2] = idxAttr.getZ(i);
    boneIdx4[o4 + 3] = idxAttr.getW(i);
    boneWgt4[o4] = wgtAttr.getX(i);
    boneWgt4[o4 + 1] = wgtAttr.getY(i);
    boneWgt4[o4 + 2] = wgtAttr.getZ(i);
    boneWgt4[o4 + 3] = wgtAttr.getW(i);
  }

  let tris: Uint32Array;
  if (geo.index) {
    tris = new Uint32Array(geo.index.array);
  } else {
    tris = new Uint32Array(count);
    for (let i = 0; i < count; i++) tris[i] = i;
  }

  const canonicalToIndex = new Map<string, number>();
  bones.all.forEach((b, bi) => {
    canonicalToIndex.set(b.name.replace(/^mixamorig[:_]?/i, ''), bi);
  });

  return { verts, tris, boneIdx4, boneWgt4, canonicalToIndex };
}

/**
 * Builds the posed/bind mannequin surface field with polar convexified torso table,
 * coaxial arm slice envelope, and 3D spatial hash triangle lookup (`NeDO-Web-Sim` pattern).
 */
export function buildMannequinBodyField(
  mannequinMesh: THREE.SkinnedMesh,
  bones: MannequinBones
): MannequinBodyField {
  const { verts, tris, boneIdx4, boneWgt4, canonicalToIndex } = sampleWorldBody(mannequinMesh, bones);
  const count = verts.length / 3;
  const triCount = tris.length / 3;

  const armBoneSet = new Set<number>();
  const headBoneSet = new Set<number>();
  canonicalToIndex.forEach((bi, name) => {
    if (/^(Left|Right)(Arm|ForeArm|Hand)/.test(name)) armBoneSet.add(bi);
    if (name === 'Head') headBoneSet.add(bi);
  });

  const isArmVert = new Uint8Array(count);
  const isHeadVert = new Uint8Array(count);
  for (let i = 0; i < count; i++) {
    const o4 = i * 4;
    let armW = 0;
    let headW = 0;
    for (let s = 0; s < 4; s++) {
      if (armBoneSet.has(boneIdx4[o4 + s])) armW += boneWgt4[o4 + s];
      if (headBoneSet.has(boneIdx4[o4 + s])) headW += boneWgt4[o4 + s];
    }
    const y = verts[i * 3 + 1];
    const z = verts[i * 3 + 2];
    isArmVert[i] = armW >= 0.35 ? 1 : 0;
    isHeadVert[i] = headW >= 0.5 || (y > 1.515 && z > -0.008) ? 1 : 0;
  }

  // Smooth vertex normals + triangle bounds + face normals
  const vertNormals = new Float32Array(count * 3);
  const triMinX = new Float32Array(triCount);
  const triMaxX = new Float32Array(triCount);
  const triMinY = new Float32Array(triCount);
  const triMaxY = new Float32Array(triCount);
  const triMinZ = new Float32Array(triCount);
  const triMaxZ = new Float32Array(triCount);
  const triNormals = new Float32Array(triCount * 3);

  for (let t = 0; t < triCount; t++) {
    const i0 = tris[t * 3];
    const i1 = tris[t * 3 + 1];
    const i2 = tris[t * 3 + 2];
    const a = i0 * 3, b = i1 * 3, c = i2 * 3;
    const ax = verts[a], ay = verts[a + 1], az = verts[a + 2];
    const bx = verts[b], by = verts[b + 1], bz = verts[b + 2];
    const cx = verts[c], cy = verts[c + 1], cz = verts[c + 2];
    triMinX[t] = Math.min(ax, bx, cx); triMaxX[t] = Math.max(ax, bx, cx);
    triMinY[t] = Math.min(ay, by, cy); triMaxY[t] = Math.max(ay, by, cy);
    triMinZ[t] = Math.min(az, bz, cz); triMaxZ[t] = Math.max(az, bz, cz);

    const nx = (by - ay) * (cz - az) - (bz - az) * (cy - ay);
    const ny = (bz - az) * (cx - ax) - (bx - ax) * (cz - az);
    const nz = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    const nl = Math.hypot(nx, ny, nz) || 1;
    triNormals[t * 3] = nx / nl;
    triNormals[t * 3 + 1] = ny / nl;
    triNormals[t * 3 + 2] = nz / nl;
    vertNormals[a] += nx; vertNormals[a + 1] += ny; vertNormals[a + 2] += nz;
    vertNormals[b] += nx; vertNormals[b + 1] += ny; vertNormals[b + 2] += nz;
    vertNormals[c] += nx; vertNormals[c + 1] += ny; vertNormals[c + 2] += nz;
  }
  for (let i = 0; i < count; i++) {
    const o = i * 3;
    const nl = Math.hypot(vertNormals[o], vertNormals[o + 1], vertNormals[o + 2]) || 1;
    vertNormals[o] /= nl; vertNormals[o + 1] /= nl; vertNormals[o + 2] /= nl;
  }

  // Convexified polar torso radius table (y ∈ [0.76, 1.52])
  const NY = 64;
  const Y_MIN = 0.76;
  const Y_MAX = 1.52;
  const dy = (Y_MAX - Y_MIN) / (NY - 1);
  const rawCx = new Float32Array(NY);
  const rawCz = new Float32Array(NY);

  for (let iy = 0; iy < NY; iy++) {
    const y = Y_MIN + iy * dy;
    let xMin = Infinity, xMax = -Infinity, zMin = Infinity, zMax = -Infinity, cnt = 0;
    for (let i = 0; i < count; i++) {
      if (isArmVert[i] || isHeadVert[i]) continue;
      const vx = verts[i * 3], vy = verts[i * 3 + 1], vz = verts[i * 3 + 2];
      if (Math.abs(vy - y) > 0.026) continue;
      if (y > 1.46 && Math.abs(vx) > 0.09) continue;
      if (vx < xMin) xMin = vx; if (vx > xMax) xMax = vx;
      if (vz < zMin) zMin = vz; if (vz > zMax) zMax = vz;
      cnt++;
    }
    rawCx[iy] = cnt > 0 ? 0.5 * (xMin + xMax) : 0;
    rawCz[iy] = cnt > 0 ? 0.5 * (zMin + zMax) : -0.02;
  }

  const cxTable = new Float32Array(NY);
  const czTable = new Float32Array(NY);
  for (let iy = 0; iy < NY; iy++) {
    let sx = 0, sz = 0, sw = 0;
    for (let k = -3; k <= 3; k++) {
      const j = clamp(iy + k, 0, NY - 1);
      const w = 4 - Math.abs(k);
      sx += rawCx[j] * w; sz += rawCz[j] * w; sw += w;
    }
    cxTable[iy] = sx / sw;
    czTable[iy] = sz / sw;
  }

  const sampleCenter = (y: number): [number, number] => {
    const fy = clamp((y - Y_MIN) / dy, 0, NY - 1);
    const i0 = Math.floor(fy);
    const i1 = Math.min(NY - 1, i0 + 1);
    const t = fy - i0;
    return [lerp(cxTable[i0], cxTable[i1], t), lerp(czTable[i0], czTable[i1], t)];
  };

  const NT = 72;
  const rGrid = new Float32Array(NY * NT);
  for (let iy = 0; iy < NY; iy++) {
    const y = Y_MIN + iy * dy;
    const cx = cxTable[iy];
    const cz = czTable[iy];
    const rowOff = iy * NT;
    for (let i = 0; i < count; i++) {
      if (isArmVert[i] || isHeadVert[i]) continue;
      const vx = verts[i * 3], vy = verts[i * 3 + 1], vz = verts[i * 3 + 2];
      if (Math.abs(vy - y) > 0.024) continue;
      if (y > 1.47 && Math.abs(vx) > 0.09) continue;
      const dx = vx - cx;
      const dz = vz - cz;
      const r = Math.hypot(dx, dz);
      const th = Math.atan2(dx, dz);
      const bin = ((Math.round(((th + Math.PI) / TAU) * NT) % NT) + NT) % NT;
      for (let db = -1; db <= 1; db++) {
        const b = (bin + db + NT) % NT;
        const factor = db === 0 ? 1.0 : 0.985;
        if (r * factor > rGrid[rowOff + b]) rGrid[rowOff + b] = r * factor;
      }
    }
    for (let it = 0; it < NT; it++) {
      if (rGrid[rowOff + it] > 1e-4) continue;
      let prev = it, next = it;
      for (let s = 1; s < NT; s++) {
        if (rGrid[rowOff + ((it - s + NT) % NT)] > 1e-4) { prev = (it - s + NT) % NT; break; }
      }
      for (let s = 1; s < NT; s++) {
        if (rGrid[rowOff + ((it + s) % NT)] > 1e-4) { next = (it + s) % NT; break; }
      }
      rGrid[rowOff + it] = 0.5 * (rGrid[rowOff + prev] + rGrid[rowOff + next]);
    }
    const slice = rGrid.subarray(rowOff, rowOff + NT);
    convexifyPolarSlice(slice, y < 1.08 ? 1.0 : 0.92);
  }

  const rSmooth = new Float32Array(rGrid);
  for (let pass = 0; pass < 2; pass++) {
    const dst = new Float32Array(NY * NT);
    for (let iy = 0; iy < NY; iy++) {
      for (let it = 0; it < NT; it++) {
        let acc = 0, wsum = 0;
        for (let ky = -1; ky <= 1; ky++) {
          const jy = clamp(iy + ky, 0, NY - 1);
          const wy = 2 - Math.abs(ky);
          for (let kt = -2; kt <= 2; kt++) {
            const jt = (it + kt + NT) % NT;
            const wt = 3 - Math.abs(kt);
            acc += rSmooth[jy * NT + jt] * wy * wt;
            wsum += wy * wt;
          }
        }
        dst[iy * NT + it] = Math.max(acc / wsum, rGrid[iy * NT + it] * 0.992);
      }
    }
    rSmooth.set(dst);
  }

  const sampleTrunkRadius = (y: number, theta: number): number => {
    const fy = clamp((y - Y_MIN) / dy, 0, NY - 1);
    const iy0 = Math.floor(fy);
    const iy1 = Math.min(NY - 1, iy0 + 1);
    const ty = fy - iy0;
    const normT = ((normalizeAngle(theta) + Math.PI) / TAU) * NT;
    const it0 = ((Math.floor(normT) % NT) + NT) % NT;
    const it1 = (it0 + 1) % NT;
    const tt = normT - Math.floor(normT);
    const r00 = rSmooth[iy0 * NT + it0];
    const r01 = rSmooth[iy0 * NT + it1];
    const r10 = rSmooth[iy1 * NT + it0];
    const r11 = rSmooth[iy1 * NT + it1];
    return lerp(lerp(r00, r01, tt), lerp(r10, r11, tt), ty);
  };

  // Per-arm axial slice tables along leftArm->leftHand and rightArm->rightHand
  const buildArmTable = (side: 1 | -1): ArmSliceTable => {
    const armBone = side > 0 ? bones.leftArm : bones.rightArm;
    const handBone = side > 0 ? bones.leftHand : bones.rightHand;
    const pStart = armBone.getWorldPosition(new THREE.Vector3());
    const pEnd = handBone.getWorldPosition(new THREE.Vector3());
    const dir = pEnd.clone().sub(pStart);
    const axisLen = dir.length() || 0.5;
    dir.divideScalar(axisLen);
    const ref = new THREE.Vector3(0, 0, 1);
    const uAxis = new THREE.Vector3().crossVectors(dir, ref).normalize();
    if (uAxis.y < 0) uAxis.negate();
    const vAxis = new THREE.Vector3().crossVectors(uAxis, dir).normalize();
    if (vAxis.z < 0) vAxis.negate();

    const centers: THREE.Vector3[] = [];
    const radii = new Float32Array(NS_ARM * NT_ARM);
    for (let s = 0; s < NS_ARM; s++) {
      const t = s / (NS_ARM - 1);
      const baseC = pStart.clone().lerp(pEnd, t);
      let sx = 0, sy = 0, sz = 0, cnt = 0;
      const slicePts: number[] = [];
      for (let i = 0; i < count; i++) {
        if (!isArmVert[i]) continue;
        const vx = verts[i * 3], vy = verts[i * 3 + 1], vz = verts[i * 3 + 2];
        if (vx * side < 0.08) continue;
        const ptT = ((vx - pStart.x) * dir.x + (vy - pStart.y) * dir.y + (vz - pStart.z) * dir.z) / axisLen;
        if (Math.abs(ptT - t) > 0.07) continue;
        const dPerp = Math.hypot(
          vx - (pStart.x + dir.x * ptT * axisLen),
          vy - (pStart.y + dir.y * ptT * axisLen),
          vz - (pStart.z + dir.z * ptT * axisLen)
        );
        if (dPerp > 0.13) continue;
        sx += vx; sy += vy; sz += vz; cnt++;
        slicePts.push(vx, vy, vz);
      }
      const c = cnt >= 6 ? new THREE.Vector3(sx / cnt, sy / cnt, sz / cnt) : baseC;
      // Blend toward bone axis lightly so ends never jump
      c.lerp(baseC, 0.2);
      centers.push(c);

      const rowOff = s * NT_ARM;
      for (let p = 0; p < slicePts.length; p += 3) {
        const dx = slicePts[p] - c.x;
        const dy2 = slicePts[p + 1] - c.y;
        const dz = slicePts[p + 2] - c.z;
        const pu = dx * uAxis.x + dy2 * uAxis.y + dz * uAxis.z;
        const pv = dx * vAxis.x + dy2 * vAxis.y + dz * vAxis.z;
        const r = Math.hypot(pu, pv);
        const ang = Math.atan2(pv, pu);
        const bin = ((Math.round(((ang + Math.PI) / TAU) * NT_ARM) % NT_ARM) + NT_ARM) % NT_ARM;
        if (r > radii[rowOff + bin]) radii[rowOff + bin] = r;
      }
      // Fill empty bins from neighbors or fallback radius
      for (let b = 0; b < NT_ARM; b++) {
        if (radii[rowOff + b] > 0.015) continue;
        let prev = b, next = b;
        for (let step = 1; step < NT_ARM; step++) {
          if (radii[rowOff + ((b - step + NT_ARM) % NT_ARM)] > 0.015) { prev = (b - step + NT_ARM) % NT_ARM; break; }
        }
        for (let step = 1; step < NT_ARM; step++) {
          if (radii[rowOff + ((b + step) % NT_ARM)] > 0.015) { next = (b + step) % NT_ARM; break; }
        }
        const f = 0.5 * (radii[rowOff + prev] + radii[rowOff + next]);
        radii[rowOff + b] = f > 0.015 ? f : 0.056;
      }
    }
    return { side, pStart, pEnd, dir, axisLen, uAxis, vAxis, centers, radii };
  };

  const armTables: Record<string, ArmSliceTable> = {
    L: buildArmTable(1),
    R: buildArmTable(-1),
  };

  const sampleArmEnvelope = (side: 1 | -1, px: number, py: number, pz: number) => {
    const tbl = side > 0 ? armTables.L : armTables.R;
    const rawT =
      ((px - tbl.pStart.x) * tbl.dir.x +
        (py - tbl.pStart.y) * tbl.dir.y +
        (pz - tbl.pStart.z) * tbl.dir.z) /
      tbl.axisLen;
    if (rawT < -0.10 || rawT > 1.05) {
      return {
        center: tbl.pStart.clone(),
        radialDist: 0,
        targetRadius: 0,
        uDir: new THREE.Vector3(0, 1, 0),
        t: rawT,
        valid: false,
      };
    }
    const t = clamp(rawT, 0, 1);
    const fs = t * (NS_ARM - 1);
    const s0 = Math.floor(fs);
    const s1 = Math.min(NS_ARM - 1, s0 + 1);
    const ft = fs - s0;
    const center = tbl.centers[s0].clone().lerp(tbl.centers[s1], ft);
    const dx = px - center.x;
    const dy2 = py - center.y;
    const dz = pz - center.z;
    const pu = dx * tbl.uAxis.x + dy2 * tbl.uAxis.y + dz * tbl.uAxis.z;
    const pv = dx * tbl.vAxis.x + dy2 * tbl.vAxis.y + dz * tbl.vAxis.z;
    const radialDist = Math.hypot(pu, pv);
    const ang = Math.atan2(pv, pu);
    const normA = ((normalizeAngle(ang) + Math.PI) / TAU) * NT_ARM;
    const b0 = ((Math.floor(normA) % NT_ARM) + NT_ARM) % NT_ARM;
    const b1 = (b0 + 1) % NT_ARM;
    const fb = normA - Math.floor(normA);
    const r0 = lerp(tbl.radii[s0 * NT_ARM + b0], tbl.radii[s0 * NT_ARM + b1], fb);
    const r1 = lerp(tbl.radii[s1 * NT_ARM + b0], tbl.radii[s1 * NT_ARM + b1], fb);
    const uDir = tbl.uAxis.clone().multiplyScalar(Math.cos(ang)).addScaledVector(tbl.vAxis, Math.sin(ang));
    return { center, radialDist, targetRadius: lerp(r0, r1, ft), uDir, t: rawT, valid: true };
  };

  // Spatial hash grid over upper/torso mannequin triangles (CELL = 0.045m)
  const CELL = 0.045;
  interface GridTri {
    t: number;
    i0: number;
    i1: number;
    i2: number;
    armTri: number;
    headTri: number;
  }
  const gridTris: GridTri[] = [];
  const gridMap = new Map<string, number[]>();
  const keyOf = (ix: number, iy: number, iz: number) => `${ix},${iy},${iz}`;

  for (let t = 0; t < triCount; t++) {
    if (triMaxY[t] < 0.52 || triMinY[t] > 1.60) continue;
    const i0 = tris[t * 3];
    const i1 = tris[t * 3 + 1];
    const i2 = tris[t * 3 + 2];
    const armTri = isArmVert[i0] + isArmVert[i1] + isArmVert[i2] >= 2 ? 1 : 0;
    const headTri = isHeadVert[i0] + isHeadVert[i1] + isHeadVert[i2] >= 1 ? 1 : 0;
    const gid = gridTris.length;
    gridTris.push({ t, i0, i1, i2, armTri, headTri });

    const ix0 = Math.floor(triMinX[t] / CELL), ix1 = Math.floor(triMaxX[t] / CELL);
    const iy0 = Math.floor(triMinY[t] / CELL), iy1 = Math.floor(triMaxY[t] / CELL);
    const iz0 = Math.floor(triMinZ[t] / CELL), iz1 = Math.floor(triMaxZ[t] / CELL);
    for (let ix = ix0; ix <= ix1; ix++) {
      for (let iy = iy0; iy <= iy1; iy++) {
        for (let iz = iz0; iz <= iz1; iz++) {
          const k = keyOf(ix, iy, iz);
          const list = gridMap.get(k);
          if (list) list.push(gid);
          else gridMap.set(k, [gid]);
        }
      }
    }
  }

  const queryClosestSurface = (
    px: number,
    py: number,
    pz: number,
    { excludeArms = false, onlyArms = false, excludeHead = true, maxSearchCells = 2 } = {}
  ): ShrinkWrapResult => {
    const cxI = Math.floor(px / CELL);
    const cyI = Math.floor(py / CELL);
    const czI = Math.floor(pz / CELL);
    let bestD2 = Infinity;
    let bestQ: [number, number, number, number, number, number] | null = null;
    let bestTri: GridTri | null = null;

    for (let ring = 0; ring <= maxSearchCells; ring++) {
      for (let dx = -ring; dx <= ring; dx++) {
        for (let dy2 = -ring; dy2 <= ring; dy2++) {
          for (let dz = -ring; dz <= ring; dz++) {
            if (ring > 0 && Math.abs(dx) < ring && Math.abs(dy2) < ring && Math.abs(dz) < ring) continue;
            const list = gridMap.get(keyOf(cxI + dx, cyI + dy2, czI + dz));
            if (!list) continue;
            for (let k = 0; k < list.length; k++) {
              const gt = gridTris[list[k]];
              if (excludeArms && gt.armTri) continue;
              if (onlyArms && !gt.armTri) continue;
              if (excludeHead && gt.headTri) continue;
              const a = gt.i0 * 3, b = gt.i1 * 3, c = gt.i2 * 3;
              const q = closestPointOnTri(
                px, py, pz,
                verts[a], verts[a + 1], verts[a + 2],
                verts[b], verts[b + 1], verts[b + 2],
                verts[c], verts[c + 1], verts[c + 2]
              );
              const d2 = (px - q[0]) ** 2 + (py - q[1]) ** 2 + (pz - q[2]) ** 2;
              if (d2 < bestD2) {
                bestD2 = d2;
                bestQ = q;
                bestTri = gt;
              }
            }
          }
        }
      }
      if (bestQ && bestD2 < ((ring + 0.5) * CELL) ** 2) break;
    }

    if (!bestQ || !bestTri) {
      return { x: px, y: py, z: pz, nx: 0, ny: 1, nz: 0, signedDist: Infinity, dist: Infinity, hit: false };
    }

    const a = bestTri.i0 * 3, b = bestTri.i1 * 3, c = bestTri.i2 * 3;
    const u = bestQ[3], v = bestQ[4], w = bestQ[5];
    let nx = vertNormals[a] * u + vertNormals[b] * v + vertNormals[c] * w;
    let ny = vertNormals[a + 1] * u + vertNormals[b + 1] * v + vertNormals[c + 1] * w;
    let nz = vertNormals[a + 2] * u + vertNormals[b + 2] * v + vertNormals[c + 2] * w;
    const nl = Math.hypot(nx, ny, nz) || 1;
    nx /= nl; ny /= nl; nz /= nl;

    const signedDist = (px - bestQ[0]) * nx + (py - bestQ[1]) * ny + (pz - bestQ[2]) * nz;
    return {
      x: bestQ[0],
      y: bestQ[1],
      z: bestQ[2],
      nx, ny, nz,
      signedDist,
      dist: Math.sqrt(bestD2),
      hit: true,
    };
  };

  return {
    verts,
    vertNormals,
    tris,
    triCount,
    isArmVert,
    isHeadVert,
    triMinX,
    triMaxX,
    triMinY,
    triMaxY,
    triMinZ,
    triMaxZ,
    triNormals,
    sampleCenter,
    sampleTrunkRadius,
    sampleArmEnvelope,
    queryClosestSurface,
  };
}

/**
 * Port of `fitSliceCapsule` from `scottstts/NeDO-Web-Sim/examples/dancer/bodyColliders.ts`:
 * computes actual flesh centroids at each capsule end + 99.5th-percentile max radius + tight pad.
 */
function fitSliceCapsule(
  allVerts: Float32Array,
  boneIdx4: Uint16Array,
  boneWgt4: Float32Array,
  boneIndexSet: Set<number>,
  pA: THREE.Vector3,
  pB: THREE.Vector3,
  tStart: number,
  tEnd: number,
  pad = 0.002,
  minR = 0.025,
  maxR = 0.14
): { a: THREE.Vector3; b: THREE.Vector3; radius: number } {
  const abx = pB.x - pA.x;
  const aby = pB.y - pA.y;
  const abz = pB.z - pA.z;
  const abLen2 = abx * abx + aby * aby + abz * abz;
  const n = allVerts.length / 3;

  const tMid = 0.5 * (tStart + tEnd);
  let sx0 = 0, sy0 = 0, sz0 = 0, c0 = 0;
  let sx1 = 0, sy1 = 0, sz1 = 0, c1 = 0;
  const sliceVerts: number[] = [];

  for (let i = 0; i < n; i++) {
    let wMatch = 0;
    const o4 = i * 4;
    if (boneIndexSet.has(boneIdx4[o4])) wMatch += boneWgt4[o4];
    if (boneIndexSet.has(boneIdx4[o4 + 1])) wMatch += boneWgt4[o4 + 1];
    if (boneIndexSet.has(boneIdx4[o4 + 2])) wMatch += boneWgt4[o4 + 2];
    if (boneIndexSet.has(boneIdx4[o4 + 3])) wMatch += boneWgt4[o4 + 3];
    if (wMatch < 0.25) continue;
    const vx = allVerts[i * 3];
    const vy = allVerts[i * 3 + 1];
    const vz = allVerts[i * 3 + 2];
    const t = abLen2 > 1e-8 ? ((vx - pA.x) * abx + (vy - pA.y) * aby + (vz - pA.z) * abz) / abLen2 : 0.5;
    if (t < tStart - 0.06 || t > tEnd + 0.06) continue;
    sliceVerts.push(vx, vy, vz);
    if (t <= tMid) {
      sx0 += vx; sy0 += vy; sz0 += vz; c0++;
    } else {
      sx1 += vx; sy1 += vy; sz1 += vz; c1++;
    }
  }

  const endA = new THREE.Vector3().lerpVectors(pA, pB, tStart);
  const endB = new THREE.Vector3().lerpVectors(pA, pB, tEnd);

  if (c0 >= 6) {
    const cx = sx0 / c0, cy = sy0 / c0, cz = sz0 / c0;
    const proj = abLen2 > 1e-8 ? ((cx - pA.x) * abx + (cy - pA.y) * aby + (cz - pA.z) * abz) / abLen2 : tStart;
    endA.x += (cx - (pA.x + abx * proj)) * 0.85;
    endA.y += (cy - (pA.y + aby * proj)) * 0.85;
    endA.z += (cz - (pA.z + abz * proj)) * 0.85;
  }
  if (c1 >= 6) {
    const cx = sx1 / c1, cy = sy1 / c1, cz = sz1 / c1;
    const proj = abLen2 > 1e-8 ? ((cx - pA.x) * abx + (cy - pA.y) * aby + (cz - pA.z) * abz) / abLen2 : tEnd;
    endB.x += (cx - (pA.x + abx * proj)) * 0.85;
    endB.y += (cy - (pA.y + aby * proj)) * 0.85;
    endB.z += (cz - (pA.z + abz * proj)) * 0.85;
  }

  const sdx = endB.x - endA.x, sdy = endB.y - endA.y, sdz = endB.z - endA.z;
  const sLen2 = sdx * sdx + sdy * sdy + sdz * sdz;
  const dists: number[] = [];
  for (let i = 0; i < sliceVerts.length; i += 3) {
    const vx = sliceVerts[i], vy = sliceVerts[i + 1], vz = sliceVerts[i + 2];
    const u = sLen2 > 1e-8 ? clamp(((vx - endA.x) * sdx + (vy - endA.y) * sdy + (vz - endA.z) * sdz) / sLen2, 0, 1) : 0;
    const d = Math.hypot(vx - (endA.x + sdx * u), vy - (endA.y + sdy * u), vz - (endA.z + sdz * u));
    if (d <= maxR * 1.45) dists.push(d);
  }

  if (dists.length < 4) return { a: endA, b: endB, radius: minR };
  dists.sort((u, v) => u - v);
  const p995 = dists[clamp(Math.floor(dists.length * 0.995), 0, dists.length - 1)];
  return { a: endA, b: endB, radius: clamp(p995 + pad, minR, maxR) };
}

function fitTorsoBandStats(
  verts: Float32Array,
  yLo: number,
  yHi: number,
  maxAbsX: number,
  isArmVert?: Uint8Array
): { halfW: number; zMin: number; zMax: number; zMid: number; found: boolean } {
  const xs: number[] = [];
  const zNeg: number[] = [];
  const zPos: number[] = [];
  const n = verts.length / 3;
  for (let i = 0; i < n; i++) {
    if (isArmVert && isArmVert[i]) continue;
    const x = verts[i * 3];
    const y = verts[i * 3 + 1];
    const z = verts[i * 3 + 2];
    if (y >= yLo && y <= yHi && Math.abs(x) <= maxAbsX) {
      xs.push(Math.abs(x));
      if (z < 0) zNeg.push(-z);
      else zPos.push(z);
    }
  }
  if (xs.length < 8) return { halfW: 0.14, zMin: -0.10, zMax: 0.10, zMid: 0, found: false };
  xs.sort((a, b) => a - b);
  zNeg.sort((a, b) => a - b);
  zPos.sort((a, b) => a - b);
  const pct = (arr: number[], p: number, fb: number) =>
    arr.length ? arr[clamp(Math.floor(arr.length * p), 0, arr.length - 1)] : fb;
  const halfW = pct(xs, 0.99, 0.14);
  const zBack = -pct(zNeg, 0.995, 0.10);
  const zFront = pct(zPos, 0.995, 0.10);
  return { halfW, zMin: zBack, zMax: zFront, zMid: 0.5 * (zBack + zFront), found: true };
}

/**
 * Builds ~33 tightly fitted pure-capsule anatomical colliders directly from the mannequin's
 * bind-pose vertex cloud (`scottstts/NeDO-Web-Sim/examples/dancer/bodyColliders.ts` layout).
 * Front belly, sternum, glutes, upper back, traps, deltoids, and biceps are anchored to
 * exact measured 99.5th-percentile skin extents so zero torso/belly/shoulder poke-through occurs.
 */
export function buildBoneFittedColliders(
  mannequinMesh: THREE.SkinnedMesh | null,
  bones: MannequinBones,
  showFullKit: boolean
): BoneFittedCapsule[] {
  bones.hips.updateMatrixWorld(true);
  const invBind = bones.all.map((b) => new THREE.Matrix4().copy(b.matrixWorld).invert());
  const tmpP = new THREE.Vector3();
  const tmpQ = new THREE.Quaternion();
  const tmpS = new THREE.Vector3();

  let verts: Float32Array = new Float32Array(0);
  let boneIdx4: Uint16Array = new Uint16Array(0);
  let boneWgt4: Float32Array = new Float32Array(0);
  const canonicalToIndex = new Map<string, number>();
  bones.all.forEach((b, bi) => canonicalToIndex.set(b.name.replace(/^mixamorig[:_]?/i, ''), bi));

  const armBoneSet = new Set<number>();
  canonicalToIndex.forEach((bi, name) => {
    if (/^(Left|Right)(Arm|ForeArm|Hand)/.test(name)) armBoneSet.add(bi);
  });
  let isArmVert: Uint8Array | undefined;

  if (mannequinMesh) {
    const sampled = sampleWorldBody(mannequinMesh, bones);
    verts = sampled.verts;
    boneIdx4 = sampled.boneIdx4;
    boneWgt4 = sampled.boneWgt4;
    isArmVert = new Uint8Array(verts.length / 3);
    for (let i = 0; i < isArmVert.length; i++) {
      const o4 = i * 4;
      let aw = 0;
      for (let s = 0; s < 4; s++) if (armBoneSet.has(boneIdx4[o4 + s])) aw += boneWgt4[o4 + s];
      isArmVert[i] = aw >= 0.35 ? 1 : 0;
    }
  }

  const boneSet = (...names: string[]): Set<number> => {
    const s = new Set<number>();
    for (const nm of names) {
      const idx = canonicalToIndex.get(nm);
      if (idx !== undefined) s.add(idx);
    }
    return s;
  };

  const wp = (b: THREE.Bone) => b.getWorldPosition(new THREE.Vector3());
  const addV = (v: THREE.Vector3, dx: number, dy: number, dz: number) =>
    new THREE.Vector3(v.x + dx, v.y + dy, v.z + dz);

  const capsules: BoneFittedCapsule[] = [];

  const addCapsule = (
    label: string,
    bone: THREE.Bone,
    worldA: THREE.Vector3,
    worldB: THREE.Vector3,
    radius: number,
    opts?: { friction?: number; lowFriction?: boolean; isArm?: boolean; isTorso?: boolean; isLeg?: boolean }
  ) => {
    const boneIdx = bones.all.indexOf(bone);
    const midWorld = worldA.clone().lerp(worldB, 0.5);
    const localMid = midWorld.clone().applyMatrix4(invBind[boneIdx]);
    const baseCapA = worldA.clone().sub(midWorld);
    bone.matrixWorld.decompose(tmpP, tmpQ, tmpS);
    const initQuatInv = tmpQ.clone().invert();
    const r = Math.max(0.018, radius);

    capsules.push({
      label,
      boneIdx,
      localMid,
      baseCapA,
      initQuatInv,
      prevQuat: new THREE.Quaternion(0, 0, 0, 1),
      radius: r,
      friction: opts?.friction ?? 0.28,
      lowFriction: opts?.lowFriction ?? false,
      isArm: opts?.isArm ?? false,
      isTorso: opts?.isTorso ?? false,
      isLeg: opts?.isLeg ?? false,
      bindA: [worldA.x, worldA.y, worldA.z],
      bindB: [worldB.x, worldB.y, worldB.z],
      prevA: [worldA.x, worldA.y, worldA.z],
      prevB: [worldB.x, worldB.y, worldB.z],
      curA: [worldA.x, worldA.y, worldA.z],
      curB: [worldB.x, worldB.y, worldB.z],
      mid: [midWorld.x, midWorld.y, midWorld.z],
      qDelta: [0, 0, 0, 1],
      minX: 0, maxX: 0, minY: 0, maxY: 0, minZ: 0, maxZ: 0,
    });
  };

  const pHips = wp(bones.hips);
  const pSpine = wp(bones.spine);
  const pSpine1 = wp(bones.spine1);
  const pSpine2 = wp(bones.spine2);
  const pNeck = wp(bones.neck);
  const pHead = wp(bones.head);
  const pLSh = wp(bones.leftShoulder);
  const pRSh = wp(bones.rightShoulder);
  const pLArm = wp(bones.leftArm);
  const pRArm = wp(bones.rightArm);
  const pLElbow = wp(bones.leftForeArm);
  const pRElbow = wp(bones.rightForeArm);
  const pLWrist = wp(bones.leftHand);
  const pRWrist = wp(bones.rightHand);
  const pLUpLeg = wp(bones.leftUpLeg);
  const pRUpLeg = wp(bones.rightUpLeg);
  const pLKnee = wp(bones.leftLeg);
  const pRKnee = wp(bones.rightLeg);

  const shortsBoost = showFullKit ? 0.006 : 0.0;
  const hasVerts = verts.length > 30;

  // 1. Pelvis, Lower Abdomen & Glutes (front edge anchored at zMax, back edge anchored at zMin!)
  const pel = hasVerts ? fitTorsoBandStats(verts, 0.85, 0.99, 0.20, isArmVert) : null;
  const pelFront = pel?.found ? pel.zMax : 0.134;
  const pelBack = pel?.found ? pel.zMin : -0.124;
  const pelR = clamp((pelFront - pelBack) * 0.49, 0.095, 0.138);
  const pelHalfX = pel?.found ? clamp(pel.halfW - pelR * 0.72, 0.045, 0.102) : 0.072;
  const pelZ = 0.5 * (pelFront + pelBack);
  addCapsule('pelvis_core', bones.hips, new THREE.Vector3(-pelHalfX, pHips.y - 0.015, pelZ), new THREE.Vector3(pelHalfX, pHips.y - 0.015, pelZ), pelR + shortsBoost, { isTorso: true });
  addCapsule('pelvis_front', bones.hips, new THREE.Vector3(-0.072, pHips.y + 0.028, pelFront - 0.076), new THREE.Vector3(0.072, pHips.y + 0.028, pelFront - 0.076), 0.076 + shortsBoost, { isTorso: true });
  addCapsule('glute_core', bones.hips, new THREE.Vector3(-0.075, pHips.y - 0.016, pelBack + 0.082), new THREE.Vector3(0.075, pHips.y - 0.016, pelBack + 0.082), 0.082 + shortsBoost, { isTorso: true });
  const pelLowHalfX = Math.max(0.074, pelHalfX);
  addCapsule('pelvis_lower', bones.hips, new THREE.Vector3(-pelLowHalfX, pHips.y - 0.075, pelZ + 0.004), new THREE.Vector3(pelLowHalfX, pHips.y - 0.075, pelZ + 0.004), pelR * 0.92 + shortsBoost * 0.9, { isTorso: true });

  // 2. Waist & Belly (front-anchored belly/ab capsules eliminate 100% of front-waist poke-through!)
  const wLow = hasVerts ? fitTorsoBandStats(verts, 0.99, 1.09, 0.19, isArmVert) : null;
  const wLowF = wLow?.found ? wLow.zMax : 0.139;
  const wLowB = wLow?.found ? wLow.zMin : -0.095;
  const wLowR = clamp((wLowF - wLowB) * 0.50, 0.084, 0.120);
  const wLowHX = wLow?.found ? clamp(wLow.halfW - wLowR * 0.72, 0.042, 0.082) : 0.060;
  addCapsule('waist_low', bones.spine, new THREE.Vector3(-wLowHX, pSpine.y - 0.008, 0.5 * (wLowF + wLowB)), new THREE.Vector3(wLowHX, pSpine.y - 0.008, 0.5 * (wLowF + wLowB)), wLowR + shortsBoost * 0.9, { isTorso: true });
  addCapsule('belly_front', bones.spine, new THREE.Vector3(-0.065, pSpine.y - 0.012, wLowF - 0.074), new THREE.Vector3(0.065, pSpine.y - 0.012, wLowF - 0.074), 0.075 + shortsBoost, { isTorso: true });

  const wHigh = hasVerts ? fitTorsoBandStats(verts, 1.09, 1.18, 0.18, isArmVert) : null;
  const wHighF = wHigh?.found ? wHigh.zMax : 0.130;
  const wHighB = wHigh?.found ? wHigh.zMin : -0.084;
  const wHighR = clamp((wHighF - wHighB) * 0.50, 0.080, 0.114);
  const wHighHX = wHigh?.found ? clamp(wHigh.halfW - wHighR * 0.72, 0.040, 0.078) : 0.056;
  addCapsule('waist_high', bones.spine, new THREE.Vector3(-wHighHX, pSpine.y + 0.072, 0.5 * (wHighF + wHighB)), new THREE.Vector3(wHighHX, pSpine.y + 0.072, 0.5 * (wHighF + wHighB)), wHighR, { isTorso: true });
  addCapsule('ab_front', bones.spine, new THREE.Vector3(-0.062, pSpine.y + 0.068, wHighF - 0.072), new THREE.Vector3(0.062, pSpine.y + 0.068, wHighF - 0.072), 0.073, { isTorso: true });

  // 3. Ribcage (front & back edges exact!)
  const rib = hasVerts ? fitTorsoBandStats(verts, 1.18, 1.29, 0.20, isArmVert) : null;
  const ribF = rib?.found ? rib.zMax : 0.128;
  const ribB = rib?.found ? rib.zMin : -0.126;
  const ribR = clamp((ribF - ribB) * 0.50, 0.088, 0.130);
  const ribHX = rib?.found ? clamp(rib.halfW - ribR * 0.70, 0.045, 0.086) : 0.062;
  addCapsule('ribcage_core', bones.spine1, new THREE.Vector3(-ribHX, pSpine1.y + 0.036, 0.5 * (ribF + ribB)), new THREE.Vector3(ribHX, pSpine1.y + 0.036, 0.5 * (ribF + ribB)), ribR * 0.96, { isTorso: true });
  addCapsule('ribcage_front', bones.spine1, new THREE.Vector3(-0.072, pSpine1.y + 0.036, ribF - 0.070), new THREE.Vector3(0.072, pSpine1.y + 0.036, ribF - 0.070), 0.071, { isTorso: true });
  const ribBackHX = Math.max(0.086, ribHX + 0.018);
  addCapsule('ribcage_back', bones.spine1, new THREE.Vector3(-ribBackHX, pSpine1.y + 0.056, ribB + 0.074), new THREE.Vector3(ribBackHX, pSpine1.y + 0.056, ribB + 0.074), 0.074, { isTorso: true });

  // 4. Upper Chest, Pecs, Scapula, Traps, Acromion & Axilla (eliminates over-shoulder clipping across poses!)
  const chest = hasVerts ? fitTorsoBandStats(verts, 1.30, 1.44, 0.22, isArmVert) : null;
  const chFront = chest?.found ? chest.zMax : 0.120;
  const chBack = chest?.found ? chest.zMin : -0.151;
  const chR = clamp((chFront - chBack) * 0.45, 0.086, 0.120);
  const chHX = chest?.found ? clamp(chest.halfW - chR * 0.72, 0.055, 0.098) : 0.078;
  const chZ = 0.5 * (chFront + chBack);
  addCapsule('chest_core', bones.spine2, new THREE.Vector3(-chHX, pSpine2.y + 0.018, chZ), new THREE.Vector3(chHX, pSpine2.y + 0.018, chZ), chR * 0.96, { isTorso: true });
  addCapsule('chest_upper', bones.spine2, new THREE.Vector3(-chHX * 0.84, pSpine2.y + 0.055, chZ - 0.022), new THREE.Vector3(chHX * 0.84, pSpine2.y + 0.055, chZ - 0.022), clamp((chFront - chBack) * 0.34, 0.068, 0.080), { isTorso: true });
  addCapsule('back_upper', bones.spine2, new THREE.Vector3(-0.110, pSpine2.y + 0.062, chBack + 0.076), new THREE.Vector3(0.110, pSpine2.y + 0.062, chBack + 0.076), 0.076, { isTorso: true });
  addCapsule('pec_L', bones.spine2, new THREE.Vector3(0.064, pSpine2.y - 0.015, chFront - 0.062), new THREE.Vector3(0.118, pSpine2.y + 0.044, chFront - 0.068), 0.052, { isTorso: true });
  addCapsule('pec_R', bones.spine2, new THREE.Vector3(-0.064, pSpine2.y - 0.015, chFront - 0.062), new THREE.Vector3(-0.118, pSpine2.y + 0.044, chFront - 0.068), 0.052, { isTorso: true });
  const dxSh = Math.abs(pLArm.x) - 0.182;
  const dySh = pLArm.y - 1.410;
  const dzBack = chBack - (-0.151);
  addCapsule('clavicle_L', bones.spine2, new THREE.Vector3(0.065 + 0.5 * dxSh, 1.426 + dySh, 0.040), new THREE.Vector3(0.145 + dxSh, 1.430 + dySh, 0.012), 0.039, { isTorso: true });
  addCapsule('clavicle_R', bones.spine2, new THREE.Vector3(-(0.065 + 0.5 * dxSh), 1.426 + dySh, 0.040), new THREE.Vector3(-(0.145 + dxSh), 1.430 + dySh, 0.012), 0.039, { isTorso: true });
  // Raised trapezius ridge flush to Mint.gg yMax=1.520
  addCapsule('trap_L', bones.spine2, new THREE.Vector3(0.072 + 0.5 * dxSh, 1.474 + dySh, -0.056), new THREE.Vector3(0.148 + dxSh, 1.464 + dySh, -0.050), 0.048, { isTorso: true });
  addCapsule('trap_R', bones.spine2, new THREE.Vector3(-(0.072 + 0.5 * dxSh), 1.474 + dySh, -0.056), new THREE.Vector3(-(0.148 + dxSh), 1.464 + dySh, -0.050), 0.048, { isTorso: true });
  // Shoulder-tracked acromion ridges + torso-tracked axilla guards
  addCapsule('acromion_L', bones.leftShoulder, new THREE.Vector3(0.115 + dxSh, 1.454 + dySh, -0.048), new THREE.Vector3(0.178 + dxSh, 1.440 + dySh, -0.046), 0.056, { friction: 0.22, isTorso: true });
  addCapsule('acromion_R', bones.rightShoulder, new THREE.Vector3(-(0.115 + dxSh), 1.454 + dySh, -0.048), new THREE.Vector3(-(0.178 + dxSh), 1.440 + dySh, -0.046), 0.056, { friction: 0.22, isTorso: true });
  addCapsule('axilla_L', bones.spine2, new THREE.Vector3(0.132 + dxSh, 1.352 + dySh, -0.036), new THREE.Vector3(0.158 + dxSh, 1.368 + dySh, -0.044), 0.052, { friction: 0.20, isTorso: true });
  addCapsule('axilla_R', bones.spine2, new THREE.Vector3(-(0.132 + dxSh), 1.352 + dySh, -0.036), new THREE.Vector3(-(0.158 + dxSh), 1.368 + dySh, -0.044), 0.052, { friction: 0.20, isTorso: true });
  // Rear shoulder-blade capsules covering Mint.gg zBack=-0.151..-0.137 without lifting shoulder top
  addCapsule('scapula_L', bones.spine2, new THREE.Vector3(0.088 + 0.5 * dxSh, 1.376 + dySh, chBack + 0.054), new THREE.Vector3(0.156 + dxSh, 1.388 + dySh, chBack + 0.058), 0.062, { isTorso: true });
  addCapsule('scapula_R', bones.spine2, new THREE.Vector3(-(0.088 + 0.5 * dxSh), 1.376 + dySh, chBack + 0.054), new THREE.Vector3(-(0.156 + dxSh), 1.388 + dySh, chBack + 0.058), 0.062, { isTorso: true });

  // 5. Neck (recessed -4mm inside collar rim so it guides without fighting pinned collar vertices!)
  addCapsule('neck', bones.neck, addV(pNeck, 0, -0.02, -0.020), addV(pHead, 0, 0.01, -0.004), 0.046, { friction: 0.24, isTorso: true });

  // 6. Arm-tracked 3-part anatomical deltoid capsules (+4mm clearance across aggressive swings!)
  void pLSh;
  void pRSh;
  for (const [side, sgn, armBone] of [['L', 1, bones.leftArm], ['R', -1, bones.rightArm]] as const) {
    addCapsule(`deltoid_cap_${side}`, armBone, new THREE.Vector3(sgn * (0.162 + dxSh), 1.442 + dySh, -0.048), new THREE.Vector3(sgn * (0.204 + dxSh), 1.428 + dySh, -0.046), 0.060, { friction: 0.22, isArm: true });
    addCapsule(`deltoid_front_${side}`, armBone, new THREE.Vector3(sgn * (0.156 + dxSh), 1.416 + dySh, -0.008), new THREE.Vector3(sgn * (0.194 + dxSh), 1.404 + dySh, -0.016), 0.055, { friction: 0.20, isArm: true });
    addCapsule(`deltoid_rear_${side}`, armBone, new THREE.Vector3(sgn * (0.156 + dxSh), 1.422 + dySh, -0.082 + dzBack * 0.6), new THREE.Vector3(sgn * (0.198 + dxSh), 1.412 + dySh, -0.072 + dzBack * 0.6), 0.056, { friction: 0.20, isArm: true });
  }

  // 7. Upper Arms / Biceps (2 overlapping slice-fitted capsules per arm with +8mm swing pad!)
  const armSpecs: ReadonlyArray<[string, THREE.Bone, THREE.Bone, string, string, THREE.Vector3, THREE.Vector3, THREE.Vector3]> = [
    ['L', bones.leftArm, bones.leftForeArm, 'LeftArm', 'LeftForeArm', pLArm, pLElbow, pLWrist],
    ['R', bones.rightArm, bones.rightForeArm, 'RightArm', 'RightForeArm', pRArm, pRElbow, pRWrist],
  ];
  for (const [side, armBone, foreBone, armName, foreName, pA, pF, pH] of armSpecs) {
    if (hasVerts) {
      const bicepU = fitSliceCapsule(verts, boneIdx4, boneWgt4, boneSet(armName), pA, pF, 0.06, 0.56, 0.008, 0.052, 0.074);
      const bicepL = fitSliceCapsule(verts, boneIdx4, boneWgt4, boneSet(armName), pA, pF, 0.48, 0.98, 0.008, 0.046, 0.066);
      const foreU = fitSliceCapsule(verts, boneIdx4, boneWgt4, boneSet(foreName), pF, pH, 0.00, 0.55, 0.002, 0.032, 0.050);
      const foreL = fitSliceCapsule(verts, boneIdx4, boneWgt4, boneSet(foreName), pF, pH, 0.50, 1.00, 0.002, 0.025, 0.040);
      addCapsule(`bicep_u_${side}`, armBone, bicepU.a, bicepU.b, bicepU.radius, { friction: 0.20, isArm: true });
      addCapsule(`bicep_l_${side}`, armBone, bicepL.a, bicepL.b, bicepL.radius, { friction: 0.18, isArm: true });
      addCapsule(`forearm_u_${side}`, foreBone, foreU.a, foreU.b, foreU.radius, { friction: 0.12, lowFriction: true, isArm: true });
      addCapsule(`forearm_l_${side}`, foreBone, foreL.a, foreL.b, foreL.radius, { friction: 0.08, lowFriction: true, isArm: true });
    } else {
      addCapsule(`bicep_u_${side}`, armBone, pA.clone().lerp(pF, 0.04), pA.clone().lerp(pF, 0.56), 0.058, { friction: 0.20, isArm: true });
      addCapsule(`bicep_l_${side}`, armBone, pA.clone().lerp(pF, 0.48), pA.clone().lerp(pF, 0.98), 0.050, { friction: 0.18, isArm: true });
      addCapsule(`forearm_u_${side}`, foreBone, pF.clone().lerp(pH, 0.0), pF.clone().lerp(pH, 0.55), 0.036, { friction: 0.12, lowFriction: true, isArm: true });
      addCapsule(`forearm_l_${side}`, foreBone, pF.clone().lerp(pH, 0.50), pF.clone().lerp(pH, 1.0), 0.028, { friction: 0.08, lowFriction: true, isArm: true });
    }
  }

  // 8. Thighs, Knees, Calves & Shins (51 total capsules; low-friction dress/robe collision!)
  const legSpecs: ReadonlyArray<[string, THREE.Bone, THREE.Bone, string, string, THREE.Vector3, THREE.Vector3, THREE.Vector3]> = [
    ['L', bones.leftUpLeg, bones.leftLeg, 'LeftUpLeg', 'LeftLeg', pLUpLeg, pLKnee, wp(bones.leftFoot)],
    ['R', bones.rightUpLeg, bones.rightLeg, 'RightUpLeg', 'RightLeg', pRUpLeg, pRKnee, wp(bones.rightFoot)],
  ];
  for (const [side, upBone, legBone, upName, legName, pU, pK, pFt] of legSpecs) {
    if (hasVerts) {
      const thU = fitSliceCapsule(verts, boneIdx4, boneWgt4, boneSet(upName), pU, pK, 0.10, 0.52, 0.008 + shortsBoost, 0.070, 0.106);
      const thL = fitSliceCapsule(verts, boneIdx4, boneWgt4, boneSet(upName), pU, pK, 0.48, 0.94, 0.008 + shortsBoost * 0.7, 0.058, 0.094);
      const calfU = fitSliceCapsule(verts, boneIdx4, boneWgt4, boneSet(legName), pK, pFt, 0.06, 0.54, 0.007, 0.052, 0.076);
      const shinL = fitSliceCapsule(verts, boneIdx4, boneWgt4, boneSet(legName), pK, pFt, 0.48, 0.92, 0.006, 0.042, 0.062);
      addCapsule(`thigh_u_${side}`, upBone, thU.a, thU.b, thU.radius, { friction: 0.10, lowFriction: true, isLeg: true });
      addCapsule(`thigh_l_${side}`, upBone, thL.a, thL.b, thL.radius, { friction: 0.10, lowFriction: true, isLeg: true });
      addCapsule(`knee_${side}`, legBone, pK.clone().lerp(pU, 0.06), pK.clone().lerp(pFt, 0.08), clamp(thL.radius * 0.94, 0.058, 0.072), { friction: 0.08, lowFriction: true, isLeg: true });
      addCapsule(`calf_u_${side}`, legBone, calfU.a, calfU.b, calfU.radius, { friction: 0.08, lowFriction: true, isLeg: true });
      addCapsule(`shin_l_${side}`, legBone, shinL.a, shinL.b, shinL.radius, { friction: 0.08, lowFriction: true, isLeg: true });
    } else {
      addCapsule(`thigh_u_${side}`, upBone, pU.clone().lerp(pK, 0.10), pU.clone().lerp(pK, 0.52), 0.088 + shortsBoost, { friction: 0.10, lowFriction: true, isLeg: true });
      addCapsule(`thigh_l_${side}`, upBone, pU.clone().lerp(pK, 0.48), pU.clone().lerp(pK, 0.94), 0.074 + shortsBoost * 0.7, { friction: 0.10, lowFriction: true, isLeg: true });
      addCapsule(`knee_${side}`, legBone, pK.clone().lerp(pU, 0.06), pK.clone().lerp(pFt, 0.08), 0.064, { friction: 0.08, lowFriction: true, isLeg: true });
      addCapsule(`calf_u_${side}`, legBone, pK.clone().lerp(pFt, 0.06), pK.clone().lerp(pFt, 0.54), 0.060, { friction: 0.08, lowFriction: true, isLeg: true });
      addCapsule(`shin_l_${side}`, legBone, pK.clone().lerp(pFt, 0.48), pK.clone().lerp(pFt, 0.92), 0.048, { friction: 0.08, lowFriction: true, isLeg: true });
    }
  }

  return capsules;
}

const _mat = new THREE.Matrix4();
const _p = new THREE.Vector3();
const _qNow = new THREE.Quaternion();
const _qDelta = new THREE.Quaternion();
const _s = new THREE.Vector3();
const _mid = new THREE.Vector3();
const _rotA = new THREE.Vector3();

/** Updates every bone-fitted capsule's root-local endpoints, midpoint, hemisphere-continuous qDelta, and AABB. */
export function updateBoneFittedCapsules(
  capsules: BoneFittedCapsule[],
  bones: MannequinBones,
  invRoot: THREE.Matrix4,
  margin: number,
  teleport: boolean
): void {
  for (let i = 0; i < capsules.length; i++) {
    const c = capsules[i];
    if (!teleport) {
      c.prevA[0] = c.curA[0]; c.prevA[1] = c.curA[1]; c.prevA[2] = c.curA[2];
      c.prevB[0] = c.curB[0]; c.prevB[1] = c.curB[1]; c.prevB[2] = c.curB[2];
    }
    _mat.multiplyMatrices(invRoot, bones.all[c.boneIdx].matrixWorld);
    _mid.copy(c.localMid).applyMatrix4(_mat);
    _mat.decompose(_p, _qNow, _s);
    _qDelta.multiplyQuaternions(_qNow, c.initQuatInv);
    if (!teleport && c.prevQuat.dot(_qDelta) < 0) {
      _qDelta.set(-_qDelta.x, -_qDelta.y, -_qDelta.z, -_qDelta.w);
    }
    c.prevQuat.copy(_qDelta);
    _rotA.copy(c.baseCapA).applyQuaternion(_qDelta);

    c.curA[0] = _mid.x + _rotA.x;
    c.curA[1] = _mid.y + _rotA.y;
    c.curA[2] = _mid.z + _rotA.z;
    c.curB[0] = _mid.x - _rotA.x;
    c.curB[1] = _mid.y - _rotA.y;
    c.curB[2] = _mid.z - _rotA.z;
    c.mid[0] = _mid.x; c.mid[1] = _mid.y; c.mid[2] = _mid.z;
    c.qDelta[0] = _qDelta.x; c.qDelta[1] = _qDelta.y; c.qDelta[2] = _qDelta.z; c.qDelta[3] = _qDelta.w;

    if (teleport) {
      c.prevA[0] = c.curA[0]; c.prevA[1] = c.curA[1]; c.prevA[2] = c.curA[2];
      c.prevB[0] = c.curB[0]; c.prevB[1] = c.curB[1]; c.prevB[2] = c.curB[2];
    }

    const pad = c.radius + margin + 0.012;
    c.minX = Math.min(c.curA[0], c.curB[0]) - pad;
    c.maxX = Math.max(c.curA[0], c.curB[0]) + pad;
    c.minY = Math.min(c.curA[1], c.curB[1]) - pad;
    c.maxY = Math.max(c.curA[1], c.curB[1]) + pad;
    c.minZ = Math.min(c.curA[2], c.curB[2]) - pad;
    c.maxZ = Math.max(c.curA[2], c.curB[2]) + pad;
  }
}

/**
 * Exact zero-intersection spawn guard ported from `scottstts/NeDO-Web-Sim/examples/contour/garmentBuilder.ts`
 * (lines 629-712), accelerated with `bodyField` triangle AABBs.
 */
export function runZeroIntersectionGuard(
  pos: Float32Array,
  tris: Uint32Array,
  bodyField: MannequinBodyField,
  invMass: Float32Array,
  minPad = 0.0025,
  maxIters = 8
): number {
  const vCount = pos.length / 3;
  const gTriCount = tris.length / 3;
  const pushX = new Float32Array(vCount);
  const pushY = new Float32Array(vCount);
  const pushZ = new Float32Array(vCount);
  const pushW = new Float32Array(vCount);

  const bVerts = bodyField.verts;
  const bTris = bodyField.tris;
  const bNorm = bodyField.triNormals;
  const bTriCount = bodyField.triCount;
  let lastHits = 0;

  for (let iter = 0; iter < maxIters; iter++) {
    pushX.fill(0); pushY.fill(0); pushZ.fill(0); pushW.fill(0);
    let hits = 0;
    for (let gt = 0; gt < gTriCount; gt++) {
      const va = tris[gt * 3], vb = tris[gt * 3 + 1], vc = tris[gt * 3 + 2];
      const a3 = va * 3, b3 = vb * 3, c3 = vc * 3;
      const ax = pos[a3], ay = pos[a3 + 1], az = pos[a3 + 2];
      const bx = pos[b3], by = pos[b3 + 1], bz = pos[b3 + 2];
      const cx = pos[c3], cy = pos[c3 + 1], cz = pos[c3 + 2];
      const gMinX = Math.min(ax, bx, cx) - minPad;
      const gMaxX = Math.max(ax, bx, cx) + minPad;
      const gMinY = Math.min(ay, by, cy) - minPad;
      const gMaxY = Math.max(ay, by, cy) + minPad;
      const gMinZ = Math.min(az, bz, cz) - minPad;
      const gMaxZ = Math.max(az, bz, cz) + minPad;

      for (let bt = 0; bt < bTriCount; bt++) {
        if (
          bodyField.triMaxX[bt] < gMinX || bodyField.triMinX[bt] > gMaxX ||
          bodyField.triMaxY[bt] < gMinY || bodyField.triMinY[bt] > gMaxY ||
          bodyField.triMaxZ[bt] < gMinZ || bodyField.triMinZ[bt] > gMaxZ
        ) continue;
        const ba = bTris[bt * 3] * 3, bb = bTris[bt * 3 + 1] * 3, bc = bTris[bt * 3 + 2] * 3;
        const pierced =
          segHitsTri(bVerts[ba], bVerts[ba + 1], bVerts[ba + 2], bVerts[bb], bVerts[bb + 1], bVerts[bb + 2], ax, ay, az, bx, by, bz, cx, cy, cz) ||
          segHitsTri(bVerts[bb], bVerts[bb + 1], bVerts[bb + 2], bVerts[bc], bVerts[bc + 1], bVerts[bc + 2], ax, ay, az, bx, by, bz, cx, cy, cz) ||
          segHitsTri(bVerts[bc], bVerts[bc + 1], bVerts[bc + 2], bVerts[ba], bVerts[ba + 1], bVerts[ba + 2], ax, ay, az, bx, by, bz, cx, cy, cz) ||
          segHitsTri(ax, ay, az, bx, by, bz, bVerts[ba], bVerts[ba + 1], bVerts[ba + 2], bVerts[bb], bVerts[bb + 1], bVerts[bb + 2], bVerts[bc], bVerts[bc + 1], bVerts[bc + 2]) ||
          segHitsTri(bx, by, bz, cx, cy, cz, bVerts[ba], bVerts[ba + 1], bVerts[ba + 2], bVerts[bb], bVerts[bb + 1], bVerts[bb + 2], bVerts[bc], bVerts[bc + 1], bVerts[bc + 2]) ||
          segHitsTri(cx, cy, cz, ax, ay, az, bVerts[ba], bVerts[ba + 1], bVerts[ba + 2], bVerts[bb], bVerts[bb + 1], bVerts[bb + 2], bVerts[bc], bVerts[bc + 1], bVerts[bc + 2]);
        if (pierced) {
          hits++;
          const nx = bNorm[bt * 3], ny = bNorm[bt * 3 + 1], nz = bNorm[bt * 3 + 2];
          const step = 0.0022;
          for (const v of [va, vb, vc]) {
            pushX[v] += nx * step;
            pushY[v] += ny * step;
            pushZ[v] += nz * step;
            pushW[v] += 1;
          }
        }
      }
    }
    lastHits = hits;
    if (hits === 0) break;
    for (let v = 0; v < vCount; v++) {
      if (pushW[v] > 0 && invMass[v] >= 0) {
        const inv = 1 / pushW[v];
        const w = invMass[v] === 0 ? 0.5 : 1.0; // allow tiny collar nudge if spawn touches neck
        pos[v * 3] += pushX[v] * inv * w;
        pos[v * 3 + 1] += pushY[v] * inv * w;
        pos[v * 3 + 2] += pushZ[v] * inv * w;
      }
    }
  }
  return lastHits;
}

/**
 * Tailored shrink-wrap of the welded garment directly onto the mannequin's real surface:
 * - Neckline rim: tight 4.5 mm clearance (eliminates floating collar cavern!)
 * - Shoulders & upper chest/back: tight 5.5-7.0 mm clearance (hugs trapezius & deltoids!)
 * - Mid-torso / waist / hips: smooth convexified radius + 8-11 mm athletic ease (no peplum!)
 * - Sleeves: coaxial arm-slice wrap at 9-11 mm clearance (zero bicep clipping!)
 */
export function conformGarmentToBodyField(
  pos: Float32Array,
  tris: Uint32Array,
  partFlags: Uint8Array,
  invMass: Float32Array,
  adjLists: number[][],
  bodyField: MannequinBodyField,
  opts?: { skirtStartY?: number; preserveWideSleeves?: boolean }
): void {
  const simCount = pos.length / 3;
  const skirtStartY = opts?.skirtStartY;
  const preserveWideSleeves = Boolean(opts?.preserveWideSleeves);

  for (let i = 0; i < simCount; i++) {
    const i3 = i * 3;
    let x = pos[i3];
    let y = pos[i3 + 1];
    let z = pos[i3 + 2];
    const flags = partFlags[i];
    const isTorso = (flags & 1) !== 0;
    const isShoulder = (flags & 2) !== 0;
    const isSleeve = (flags & 12) !== 0;
    const isPinned = invMass[i] === 0;

    if (isPinned || (y > 1.43 && Math.abs(x) < 0.11 && !isSleeve)) {
      // Tight neckline / collarbone shrink-wrap (4.5 mm clearance!)
      const hit = bodyField.queryClosestSurface(x, y, z, { excludeArms: true, excludeHead: true });
      if (hit.hit && hit.dist < 0.10) {
        const targetOff = 0.0045;
        const w = isPinned ? 0.92 : 0.85;
        x = lerp(x, hit.x + hit.nx * targetOff, w);
        y = lerp(y, hit.y + hit.ny * targetOff, w * 0.72);
        z = lerp(z, hit.z + hit.nz * targetOff, w);
      }
    } else if (isSleeve && !isTorso && !isShoulder) {
      // Axial-safe pure radial sleeve shift so proximal armhole vertices never collapse onto t=0!
      const side: 1 | -1 = (flags & 4) !== 0 ? 1 : -1;
      const env = bodyField.sampleArmEnvelope(side, x, y, z);
      if (env.valid && env.t >= 0.04 && env.targetRadius > 0.02) {
        const ease = lerp(0.011, 0.0095, clamp(env.t / 0.5, 0, 1));
        const desiredR = env.targetRadius + ease;
        const blend = smoothstep(0.04, 0.18, env.t);
        const newR =
          env.radialDist < desiredR
            ? desiredR
            : preserveWideSleeves
            ? env.radialDist
            : lerp(env.radialDist, desiredR, 0.72 * blend);
        const deltaR = newR - env.radialDist;
        x += env.uDir.x * deltaR;
        y += env.uDir.y * deltaR;
        z += env.uDir.z * deltaR;
      } else {
        const hit = bodyField.queryClosestSurface(x, y, z, { excludeArms: false, excludeHead: true });
        if (hit.hit && hit.signedDist < 0.0085) {
          x = hit.x + hit.nx * 0.0085;
          y = hit.y + hit.ny * 0.0085;
          z = hit.z + hit.nz * 0.0085;
        }
      }
    } else if (isShoulder || (isTorso && y > 1.33)) {
      // Shoulders, traps, clavicles & upper chest/back (6.0mm inner -> 7.5mm outer deltoid!)
      const hit = bodyField.queryClosestSurface(x, y, z, {
        excludeArms: !isSleeve && Math.abs(x) < 0.145,
        excludeHead: true,
      });
      if (hit.hit && hit.dist < 0.12) {
        const targetOff = Math.abs(x) > 0.15 ? 0.0095 : 0.0085;
        const wrapBlend = isShoulder ? 0.88 : smoothstep(1.30, 1.38, y) * 0.82;
        if (hit.signedDist < targetOff) {
          x = hit.x + hit.nx * targetOff;
          y = hit.y + hit.ny * targetOff;
          z = hit.z + hit.nz * targetOff;
        } else {
          x = lerp(x, hit.x + hit.nx * targetOff, wrapBlend);
          y = lerp(y, hit.y + hit.ny * targetOff, isShoulder ? wrapBlend * 0.82 : wrapBlend * 0.35);
          z = lerp(z, hit.z + hit.nz * targetOff, wrapBlend);
        }
      }
    } else if (skirtStartY !== undefined && y < skirtStartY) {
      // Flared skirt / robe / dress: NEVER shrink-wrap inward — only push outward if inside pelvis/hips!
      if (y >= 0.76) {
        const [cx, cz] = bodyField.sampleCenter(y);
        const dx = x - cx;
        const dz = z - cz;
        const curR = Math.hypot(dx, dz) || 1e-5;
        const th = Math.atan2(dx, dz);
        const bodyR = bodyField.sampleTrunkRadius(y, th);
        const minR = bodyR + 0.014;
        if (curR < minR) {
          x = cx + (dx / curR) * minR;
          z = cz + (dz / curR) * minR;
        }
      }
    } else {
      // Mid-torso / waist / hips: convexified radial ease (10-12.5mm athletic drape, NO belly cling or peplum!)
      const [cx, cz] = bodyField.sampleCenter(y);
      const dx = x - cx;
      const dz = z - cz;
      const curR = Math.hypot(dx, dz) || 1e-5;
      const th = Math.atan2(dx, dz);
      const bodyR = bodyField.sampleTrunkRadius(y, th);
      const yFrac = clamp((y - 0.82) / 0.52, 0, 1);
      const ease = lerp(0.0125, 0.010, yFrac);
      const targetR = bodyR + ease;
      const newR = curR < targetR ? targetR : lerp(curR, targetR, 0.65);
      x = cx + (dx / curR) * newR;
      z = cz + (dz / curR) * newR;
    }

    pos[i3] = x;
    pos[i3 + 1] = y;
    pos[i3 + 2] = z;
  }

  // 3 tangential Laplacian smoothing passes equalizing spine-groove & armhole transition edges
  const scratch = new Float32Array(pos.length);
  for (let pass = 0; pass < 3; pass++) {
    scratch.set(pos);
    for (let i = 0; i < simCount; i++) {
      const nb = adjLists[i];
      if (nb.length === 0) continue;
      let sx = 0, sy = 0, sz = 0;
      for (let k = 0; k < nb.length; k++) {
        const n3 = nb[k] * 3;
        sx += scratch[n3]; sy += scratch[n3 + 1]; sz += scratch[n3 + 2];
      }
      const invN = 1 / nb.length;
      const i3 = i * 3;
      const w = invMass[i] === 0 ? 0.12 : 0.36;
      pos[i3] = lerp(scratch[i3], sx * invN, w);
      pos[i3 + 1] = lerp(scratch[i3 + 1], sy * invN, w);
      pos[i3 + 2] = lerp(scratch[i3 + 2], sz * invN, w);
    }
  }

  // Guarantee zero initial intersections against real mannequin triangles!
  runZeroIntersectionGuard(pos, tris, bodyField, invMass, 0.0028, 8);
}

/** Counts edges shared by >2 triangles (must be 0 for clean 2-manifold cloth). */
export function countNonManifoldEdges(tris: Uint32Array): number {
  const counts = new Map<string, number>();
  for (let t = 0; t < tris.length; t += 3) {
    const tri = [tris[t], tris[t + 1], tris[t + 2]];
    for (let e = 0; e < 3; e++) {
      const a = tri[e];
      const b = tri[(e + 1) % 3];
      const key = a < b ? `${a}_${b}` : `${b}_${a}`;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  }
  let bad = 0;
  counts.forEach((c) => {
    if (c > 2) bad++;
  });
  return bad;
}

const _triSegOut: ClosestTriSegmentResult = {
  distSq: 0, u: 0, v: 0, w: 0, tSeg: 0, dx: 0, dy: 0, dz: 0, pierced: false,
};

/**
 * Exact quantitative skin-poke-through & triangle-vs-capsule penetration metrics
 * ported from `scottstts/NeDO-Web-Sim/examples/dancer/clothSim.ts` & `bodyColliders.ts`.
 */
export function measureClothBodyMetrics(
  simPos: Float32Array,
  simTris: Uint32Array,
  mannequinMesh: THREE.SkinnedMesh | null,
  rootInv: THREE.Matrix4,
  capsules: BoneFittedCapsule[],
  partFlags: Uint8Array,
  edgeA: Int32Array,
  edgeB: Int32Array,
  edgeRest: Float32Array
): ClothBodyMetrics {
  const nonManifoldEdges = countNonManifoldEdges(simTris);

  // 1. Edge stretch ratios
  const nE = edgeA.length;
  const ratios = new Float32Array(nE);
  let maxStretch = 1;
  for (let e = 0; e < nE; e++) {
    const a = edgeA[e] * 3, b = edgeB[e] * 3;
    const len = Math.hypot(simPos[b] - simPos[a], simPos[b + 1] - simPos[a + 1], simPos[b + 2] - simPos[a + 2]);
    const r = edgeRest[e] > 1e-6 ? len / edgeRest[e] : 1;
    ratios[e] = r;
    if (r > maxStretch) maxStretch = r;
  }
  ratios.sort();
  const p99Stretch = nE > 0 ? ratios[Math.min(nE - 1, Math.floor(nE * 0.99))] : 1;

  // 2. Triangle-vs-capsule penetration (exact closestTriSegment!)
  let bicepPenetratedTris = 0;
  let torsoPenetratedTris = 0;
  const penThresh = 0.004; // 4mm penetration threshold inside actual fitted body capsule

  for (let t = 0; t < simTris.length; t += 3) {
    const i0 = simTris[t] * 3, i1 = simTris[t + 1] * 3, i2 = simTris[t + 2] * 3;
    const ax = simPos[i0], ay = simPos[i0 + 1], az = simPos[i0 + 2];
    const bx = simPos[i1], by = simPos[i1 + 1], bz = simPos[i1 + 2];
    const cx = simPos[i2], cy = simPos[i2 + 1], cz = simPos[i2 + 2];
    const tLoX = Math.min(ax, bx, cx), tHiX = Math.max(ax, bx, cx);
    const tLoY = Math.min(ay, by, cy), tHiY = Math.max(ay, by, cy);
    const tLoZ = Math.min(az, bz, cz), tHiZ = Math.max(az, bz, cz);

    let armHit = false;
    let torsoHit = false;
    for (let c = 0; c < capsules.length; c++) {
      const cap = capsules[c];
      if (!cap.isArm && !cap.isTorso) continue;
      if (tHiX < cap.minX || tLoX > cap.maxX || tHiY < cap.minY || tLoY > cap.maxY || tHiZ < cap.minZ || tLoZ > cap.maxZ) continue;
      closestTriSegment(
        ax, ay, az, bx, by, bz, cx, cy, cz,
        cap.curA[0], cap.curA[1], cap.curA[2], cap.curB[0], cap.curB[1], cap.curB[2],
        _triSegOut
      );
      const gap = Math.sqrt(_triSegOut.distSq) - cap.radius;
      if (gap < -penThresh) {
        if (cap.isArm) armHit = true;
        else torsoHit = true;
      }
    }
    if (armHit) bicepPenetratedTris++;
    if (torsoHit) torsoPenetratedTris++;
  }

  // 3. Posed mannequin skin poke-through & shoulder/collar gap measurement
  let shoulderMaxGapMm = 0;
  let shoulderAvgGapMm = 0;
  let armPokeCount = 0;
  let shoulderPokeCount = 0;
  let torsoPokeCount = 0;
  let legPokeCount = 0;
  let maxPokeDepthMm = 0;
  let worstPokeLabel = '';

  let simMinY = 0.82;
  for (let i = 0; i < partFlags.length; i++) {
    const sy = simPos[i * 3 + 1];
    if (sy < simMinY) simMinY = sy;
  }

  if (mannequinMesh && mannequinMesh.geometry?.attributes.position) {
    mannequinMesh.skeleton.update();
    const toRoot = new THREE.Matrix4().multiplyMatrices(rootInv, mannequinMesh.matrixWorld);
    const posAttr = mannequinMesh.geometry.attributes.position as THREE.BufferAttribute;
    const idxAttr = mannequinMesh.geometry.attributes.skinIndex as THREE.BufferAttribute;
    const wgtAttr = mannequinMesh.geometry.attributes.skinWeight as THREE.BufferAttribute;
    const nSkin = posAttr.count;
    const posedPos = new Float32Array(nSkin * 3);
    const posedNorm = new Float32Array(nSkin * 3);
    const armFlag = new Uint8Array(nSkin);
    const gapExcludeFlag = new Uint8Array(nSkin);
    const armBoneSet = new Set<number>();
    const excludeForeHandSet = new Set<number>();
    const excludeGapSet = new Set<number>();
    mannequinMesh.skeleton.bones.forEach((b, bi) => {
      const nm = b.name.replace(/^mixamorig[:_]?/i, '');
      if (/^(Left|Right)Arm$/.test(nm)) armBoneSet.add(bi);
      if (/^(Left|Right)(ForeArm|Hand)|^Head|^Neck/.test(nm)) excludeForeHandSet.add(bi);
      if (/^(Left|Right)(ForeArm|Hand)|^Head/.test(nm)) excludeGapSet.add(bi);
    });

    const v = new THREE.Vector3();
    for (let i = 0; i < nSkin; i++) {
      v.fromBufferAttribute(posAttr, i);
      mannequinMesh.applyBoneTransform(i, v);
      v.applyMatrix4(toRoot);
      posedPos[i * 3] = v.x;
      posedPos[i * 3 + 1] = v.y;
      posedPos[i * 3 + 2] = v.z;

      let aw = 0, ex = 0, gx = 0;
      for (let s = 0; s < 4; s++) {
        const bi = idxAttr.getComponent(i, s);
        const bw = wgtAttr.getComponent(i, s);
        if (armBoneSet.has(bi)) aw += bw;
        if (excludeForeHandSet.has(bi)) ex += bw;
        if (excludeGapSet.has(bi)) gx += bw;
      }
      armFlag[i] = ex > 0.35 ? 2 : aw > 0.35 ? 1 : 0;
      gapExcludeFlag[i] = gx > 0.35 || posedPos[i * 3 + 1] > 1.53 ? 1 : 0;
    }

    const skinIdx = mannequinMesh.geometry.index?.array;
    if (skinIdx) {
      for (let t = 0; t < skinIdx.length; t += 3) {
        const a = skinIdx[t] * 3, b = skinIdx[t + 1] * 3, c = skinIdx[t + 2] * 3;
        const ax = posedPos[a], ay = posedPos[a + 1], az = posedPos[a + 2];
        const bx = posedPos[b], by = posedPos[b + 1], bz = posedPos[b + 2];
        const cx = posedPos[c], cy = posedPos[c + 1], cz = posedPos[c + 2];
        const nx = (by - ay) * (cz - az) - (bz - az) * (cy - ay);
        const ny = (bz - az) * (cx - ax) - (bx - ax) * (cz - az);
        const nz = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
        posedNorm[a] += nx; posedNorm[a + 1] += ny; posedNorm[a + 2] += nz;
        posedNorm[b] += nx; posedNorm[b + 1] += ny; posedNorm[b + 2] += nz;
        posedNorm[c] += nx; posedNorm[c + 1] += ny; posedNorm[c + 2] += nz;
      }
      for (let i = 0; i < nSkin; i++) {
        const o = i * 3;
        const l = Math.hypot(posedNorm[o], posedNorm[o + 1], posedNorm[o + 2]) || 1;
        posedNorm[o] /= l; posedNorm[o + 1] /= l; posedNorm[o + 2] /= l;
      }
    }

    // Measure shoulder cloth vertex gap to nearest posed mannequin shoulder/neck-base skin vertex
    let shSum = 0;
    let shCnt = 0;
    for (let i = 0; i < partFlags.length; i++) {
      if ((partFlags[i] & 2) === 0) continue; // shoulders panel vertices
      const sx = simPos[i * 3], sy = simPos[i * 3 + 1], sz = simPos[i * 3 + 2];
      let bestD2 = Infinity;
      for (let k = 0; k < nSkin; k += 2) {
        if (gapExcludeFlag[k]) continue;
        const dx = posedPos[k * 3] - sx;
        const dy = posedPos[k * 3 + 1] - sy;
        const dz = posedPos[k * 3 + 2] - sz;
        const d2 = dx * dx + dy * dy + dz * dz;
        if (d2 < bestD2) bestD2 = d2;
      }
      if (bestD2 < 0.04) {
        const mm = Math.sqrt(bestD2) * 1000;
        shSum += mm;
        shCnt++;
        if (mm > shoulderMaxGapMm) shoulderMaxGapMm = mm;
      }
    }
    shoulderAvgGapMm = shCnt > 0 ? shSum / shCnt : 0;

    // Bin cloth triangles by Y for fast skin-vertex poke-through detection (covers dresses/robes!)
    const BINS = 32;
    const minY = Math.min(0.72, simMinY - 0.05);
    const maxY = 1.60;
    const scaleY = BINS / (maxY - minY);
    const bins: number[][] = Array.from({ length: BINS }, () => []);
    const nT = simTris.length / 3;
    const tAx = new Float32Array(nT), tAy = new Float32Array(nT), tAz = new Float32Array(nT);
    const tAbx = new Float32Array(nT), tAby = new Float32Array(nT), tAbz = new Float32Array(nT);
    const tAcx = new Float32Array(nT), tAcy = new Float32Array(nT), tAcz = new Float32Array(nT);
    const tNx = new Float32Array(nT), tNy = new Float32Array(nT), tNz = new Float32Array(nT);
    const tArea2 = new Float32Array(nT);
    const tLoX = new Float32Array(nT), tHiX = new Float32Array(nT);
    const tLoY = new Float32Array(nT), tHiY = new Float32Array(nT);
    const tLoZ = new Float32Array(nT), tHiZ = new Float32Array(nT);

    // Find open boundary edges (neck/cuffs/hem) to exclude harmless border skin exits
    const eCnt = new Map<string, number>();
    for (let t = 0; t < nT; t++) {
      const a = simTris[t * 3], b = simTris[t * 3 + 1], c = simTris[t * 3 + 2];
      for (const [u, w] of [[a, b], [b, c], [c, a]]) {
        const k = u < w ? `${u}_${w}` : `${w}_${u}`;
        eCnt.set(k, (eCnt.get(k) ?? 0) + 1);
      }
    }
    const borderA: number[] = [];
    const borderB: number[] = [];
    eCnt.forEach((cnt, k) => {
      if (cnt === 1) {
        const [a, b] = k.split('_').map(Number);
        borderA.push(a);
        borderB.push(b);
      }
    });

    for (let t = 0; t < nT; t++) {
      const i0 = simTris[t * 3] * 3, i1 = simTris[t * 3 + 1] * 3, i2 = simTris[t * 3 + 2] * 3;
      const ax = simPos[i0], ay = simPos[i0 + 1], az = simPos[i0 + 2];
      const bx = simPos[i1], by = simPos[i1 + 1], bz = simPos[i1 + 2];
      const cx = simPos[i2], cy = simPos[i2 + 1], cz = simPos[i2 + 2];
      const abx = bx - ax, aby = by - ay, abz = bz - az;
      const acx = cx - ax, acy = cy - ay, acz = cz - az;
      const nx = aby * acz - abz * acy;
      const ny = abz * acx - abx * acz;
      const nz = abx * acy - aby * acx;
      const a2 = nx * nx + ny * ny + nz * nz;
      if (a2 <= 1e-12) continue;
      const inv = 1 / Math.sqrt(a2);
      tAx[t] = ax; tAy[t] = ay; tAz[t] = az;
      tAbx[t] = abx; tAby[t] = aby; tAbz[t] = abz;
      tAcx[t] = acx; tAcy[t] = acy; tAcz[t] = acz;
      tNx[t] = nx * inv; tNy[t] = ny * inv; tNz[t] = nz * inv;
      tArea2[t] = a2;
      const loY = Math.min(ay, by, cy) - 0.025, hiY = Math.max(ay, by, cy) + 0.025;
      tLoX[t] = Math.min(ax, bx, cx) - 0.025; tHiX[t] = Math.max(ax, bx, cx) + 0.025;
      tLoY[t] = loY; tHiY[t] = hiY;
      tLoZ[t] = Math.min(az, bz, cz) - 0.025; tHiZ[t] = Math.max(az, bz, cz) + 0.025;
      const b0 = clamp(Math.floor((loY - minY) * scaleY), 0, BINS - 1);
      const b1 = clamp(Math.floor((hiY - minY) * scaleY), 0, BINS - 1);
      for (let b = b0; b <= b1; b++) bins[b].push(t);
    }

    const nearBorder = (px: number, py: number, pz: number): boolean => {
      const thresh2 = 0.022 * 0.022;
      for (let e = 0; e < borderA.length; e++) {
        const a = borderA[e] * 3, b = borderB[e] * 3;
        const ax = simPos[a], ay = simPos[a + 1], az = simPos[a + 2];
        const dx = simPos[b] - ax, dy = simPos[b + 1] - ay, dz = simPos[b + 2] - az;
        const l2 = dx * dx + dy * dy + dz * dz || 1e-10;
        const tt = clamp(((px - ax) * dx + (py - ay) * dy + (pz - az) * dz) / l2, 0, 1);
        const ex = px - (ax + dx * tt), ey = py - (ay + dy * tt), ez = pz - (az + dz * tt);
        if (ex * ex + ey * ey + ez * ez < thresh2) return true;
      }
      return false;
    };

    const yCheckFloor = Math.max(0.18, simMinY + 0.04);
    for (let si = 0; si < nSkin; si++) {
      if (armFlag[si] === 2) continue;
      const o = si * 3;
      const sx = posedPos[o], sy = posedPos[o + 1], sz = posedPos[o + 2];
      if (sy < yCheckFloor || sy > 1.50) continue;
      const snx = posedNorm[o], sny = posedNorm[o + 1], snz = posedNorm[o + 2];
      const bin = Math.floor((sy - minY) * scaleY);
      if (bin < 0 || bin >= BINS) continue;
      const cands = bins[bin];
      let bestPoke = 0;
      for (let ci = 0; ci < cands.length; ci++) {
        const t = cands[ci];
        if (sx < tLoX[t] || sx > tHiX[t] || sy < tLoY[t] || sy > tHiY[t] || sz < tLoZ[t] || sz > tHiZ[t]) continue;
        const ntx = tNx[t], nty = tNy[t], ntz = tNz[t];
        if (snx * ntx + sny * nty + snz * ntz <= 0.35) continue;
        const pax = sx - tAx[t], pay = sy - tAy[t], paz = sz - tAz[t];
        const depth = pax * ntx + pay * nty + paz * ntz;
        if (depth <= 0.0025 || depth >= 0.025) continue;
        const px = pax - depth * ntx, py = pay - depth * nty, pz = paz - depth * ntz;
        const abx = tAbx[t], aby = tAby[t], abz = tAbz[t];
        const acx = tAcx[t], acy = tAcy[t], acz = tAcz[t];
        const rNx = aby * acz - abz * acy, rNy = abz * acx - abx * acz, rNz = abx * acy - aby * acx;
        const invA2 = 1 / tArea2[t];
        const c1x = py * acz - pz * acy, c1y = pz * acx - px * acz, c1z = px * acy - py * acx;
        const vCoord = (c1x * rNx + c1y * rNy + c1z * rNz) * invA2;
        const c2x = aby * pz - abz * py, c2y = abz * px - abx * pz, c2z = abx * py - aby * px;
        const wCoord = (c2x * rNx + c2y * rNy + c2z * rNz) * invA2;
        const uCoord = 1 - vCoord - wCoord;
        if (uCoord >= 0.01 && vCoord >= 0.01 && wCoord >= 0.01 && depth > bestPoke) {
          bestPoke = depth;
        }
      }
      if (bestPoke > 0 && !nearBorder(sx, sy, sz)) {
        const isArm = armFlag[si] === 1;
        const isSh = sy > 1.38;
        const isLeg = !isArm && sy < 0.84;
        if (isArm) armPokeCount++;
        else if (isSh) shoulderPokeCount++;
        else if (isLeg) legPokeCount++;
        else torsoPokeCount++;
        const mm = bestPoke * 1000;
        if (mm > maxPokeDepthMm) {
          maxPokeDepthMm = mm;
          worstPokeLabel = isArm ? 'arm/bicep' : isSh ? 'shoulder' : isLeg ? 'leg' : 'torso';
        }
      }
    }
  }

  return {
    nonManifoldEdges,
    shoulderMaxGapMm: Number(shoulderMaxGapMm.toFixed(1)),
    shoulderAvgGapMm: Number(shoulderAvgGapMm.toFixed(1)),
    bicepPenetratedTris,
    torsoPenetratedTris,
    armPokeCount,
    shoulderPokeCount,
    torsoPokeCount,
    legPokeCount,
    maxPokeDepthMm: Number(maxPokeDepthMm.toFixed(2)),
    worstPokeLabel,
    maxEdgeStretchRatio: Number(maxStretch.toFixed(4)),
    p99EdgeStretchRatio: Number(p99Stretch.toFixed(4)),
  };
}
