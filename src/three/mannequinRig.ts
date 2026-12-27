import * as THREE from 'three';
import { GARMENT_METRICS } from '../data/uvSpecs';
import type { BodyType, CollarStyle, GarmentType } from '../types/studio';

export interface BodyRigSpec {
  label: string;
  clavX: number;
  shoulderX: number;
  shoulderY: number;
  hipX: number;
  upperArmLen: number;
  foreArmLen: number;
}

export const BODY_RIG_SPECS: Record<BodyType, BodyRigSpec> = {
  neutral: { label: 'Neutral', clavX: 0.055, shoulderX: 0.182, shoulderY: 1.410, hipX: 0.095, upperArmLen: 0.270, foreArmLen: 0.250 },
  male: { label: 'Male', clavX: 0.058, shoulderX: 0.186, shoulderY: 1.416, hipX: 0.094, upperArmLen: 0.274, foreArmLen: 0.254 },
  female: { label: 'Female', clavX: 0.048, shoulderX: 0.158, shoulderY: 1.384, hipX: 0.096, upperArmLen: 0.252, foreArmLen: 0.232 },
};

/**
 * Mixamo-compatible humanoid bone hierarchy ("mixamorig*" naming) so BOTH
 * built-in mocap motions AND user-imported Mixamo / MotionBricks FBX/GLB
 * animation clips bind and play directly on the mannequin and apparel!
 */
export interface MannequinBones {
  hips: THREE.Bone;
  spine: THREE.Bone;
  spine1: THREE.Bone;
  spine2: THREE.Bone;
  neck: THREE.Bone;
  head: THREE.Bone;
  leftShoulder: THREE.Bone;
  leftArm: THREE.Bone;
  leftForeArm: THREE.Bone;
  leftHand: THREE.Bone;
  rightShoulder: THREE.Bone;
  rightArm: THREE.Bone;
  rightForeArm: THREE.Bone;
  rightHand: THREE.Bone;
  leftUpLeg: THREE.Bone;
  leftLeg: THREE.Bone;
  leftFoot: THREE.Bone;
  rightUpLeg: THREE.Bone;
  rightLeg: THREE.Bone;
  rightFoot: THREE.Bone;
  all: THREE.Bone[];
  byName: Record<string, THREE.Bone>;
}

export const GARMENT_TOP_Y = 1.500; // world height of shoulder seam / neckline apex
export const GARMENT_CENTER_Y = 1.160; // world height center of torso jersey (hem ~0.820, shoulder ~1.500)

export function garmentYShift(torsoHeight: number): number {
  return GARMENT_TOP_Y - torsoHeight * 0.5;
}

/** Limb arm rest droop in radians from horizontal matching short-sleeve/athletic rest pose. */
export const ARM_REST_DROOP_RAD = (54 * Math.PI) / 180;
export const LONG_ARM_REST_DROOP_RAD = (66 * Math.PI) / 180;

export function createMannequinSkeleton(garment: GarmentType, bodyType: BodyType = 'neutral'): MannequinBones {
  const isLong = GARMENT_METRICS[garment].isLongSleeve;
  const droop = isLong ? LONG_ARM_REST_DROOP_RAD : ARM_REST_DROOP_RAD;
  const spec = BODY_RIG_SPECS[bodyType];
  const upperLen = spec.upperArmLen;
  const foreLen = spec.foreArmLen;

  const mk = (name: string, x: number, y: number, z: number, parent?: THREE.Bone) => {
    const b = new THREE.Bone();
    b.name = name;
    b.position.set(x, y, z);
    if (parent) parent.add(b);
    return b;
  };

  // World-space Y reference: floor = 0, hips = 0.94, chest/spine2 = 1.33
  const hips = mk('mixamorigHips', 0, 0.94, 0);
  const spine = mk('mixamorigSpine', 0, 0.11, 0, hips); // 1.05
  const spine1 = mk('mixamorigSpine1', 0, 0.14, 0, spine); // 1.19
  const spine2 = mk('mixamorigSpine2', 0, 0.14, 0, spine1); // 1.33
  const neck = mk('mixamorigNeck', 0, 0.15, -0.005, spine2); // 1.48
  const head = mk('mixamorigHead', 0, 0.085, 0.008, neck); // 1.565

  // Arm vectors angled downward along the garment sleeve direction in bind pose!
  const upperDx = Math.cos(droop) * upperLen;
  const upperDy = -Math.sin(droop) * upperLen;
  const foreDx = Math.cos(droop + 0.08) * foreLen;
  const foreDy = -Math.sin(droop + 0.08) * foreLen;

  const shLocalY = spec.shoulderY - 1.332;
  const armDx = spec.shoulderX - spec.clavX;

  const leftShoulder = mk('mixamorigLeftShoulder', spec.clavX, shLocalY, -0.020, spine2);
  const leftArm = mk('mixamorigLeftArm', armDx, 0.002, -0.026, leftShoulder);
  const leftForeArm = mk('mixamorigLeftForeArm', upperDx, upperDy, 0.006, leftArm);
  const leftHand = mk('mixamorigLeftHand', foreDx, foreDy, 0.018, leftForeArm);

  const rightShoulder = mk('mixamorigRightShoulder', -spec.clavX, shLocalY, -0.020, spine2);
  const rightArm = mk('mixamorigRightArm', -armDx, 0.002, -0.026, rightShoulder);
  const rightForeArm = mk('mixamorigRightForeArm', -upperDx, upperDy, 0.006, rightArm);
  const rightHand = mk('mixamorigRightHand', -foreDx, foreDy, 0.018, rightForeArm);

  const leftUpLeg = mk('mixamorigLeftUpLeg', spec.hipX, -0.04, 0, hips); // 0.90
  const leftLeg = mk('mixamorigLeftLeg', 0, -0.42, 0, leftUpLeg); // 0.48
  const leftFoot = mk('mixamorigLeftFoot', 0, -0.41, 0, leftLeg); // 0.07

  const rightUpLeg = mk('mixamorigRightUpLeg', -spec.hipX, -0.04, 0, hips); // 0.90
  const rightLeg = mk('mixamorigRightLeg', 0, -0.42, 0, rightUpLeg); // 0.48
  const rightFoot = mk('mixamorigRightFoot', 0, -0.41, 0, rightLeg); // 0.07

  const all = [
    hips, spine, spine1, spine2, neck, head,
    leftShoulder, leftArm, leftForeArm, leftHand,
    rightShoulder, rightArm, rightForeArm, rightHand,
    leftUpLeg, leftLeg, leftFoot,
    rightUpLeg, rightLeg, rightFoot,
  ];
  const byName: Record<string, THREE.Bone> = {};
  for (const b of all) byName[b.name] = b;

  return {
    hips, spine, spine1, spine2, neck, head,
    leftShoulder, leftArm, leftForeArm, leftHand,
    rightShoulder, rightArm, rightForeArm, rightHand,
    leftUpLeg, leftLeg, leftFoot,
    rightUpLeg, rightLeg, rightFoot,
    all,
    byName,
  };
}

/** Utility: merge BufferGeometries into one geometry with single-bone or dual-bone weights. */
function makeWeightedPart(
  geo: THREE.BufferGeometry,
  bones: MannequinBones,
  weightFn: (x: number, y: number, z: number) => Array<[number, number]>
): THREE.BufferGeometry {
  const g = geo.index ? geo.toNonIndexed() : geo.clone();
  const pos = g.attributes.position as THREE.BufferAttribute;
  const count = pos.count;
  const skinIndices = new Uint16Array(count * 4);
  const skinWeights = new Float32Array(count * 4);

  for (let i = 0; i < count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const list = weightFn(x, y, z).slice(0, 4);
    let sum = list.reduce((a, [, w]) => a + w, 0);
    if (sum < 0.0001) {
      skinIndices[i * 4] = 0;
      skinWeights[i * 4] = 1;
      continue;
    }
    list.forEach(([idx, w], slot) => {
      skinIndices[i * 4 + slot] = idx;
      skinWeights[i * 4 + slot] = w / sum;
    });
  }

  g.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(skinIndices, 4));
  g.setAttribute('skinWeight', new THREE.Float32BufferAttribute(skinWeights, 4));
  void bones;
  return g;
}

/** Merges an array of non-indexed BufferGeometries sharing position, normal, skinIndex, skinWeight. */
function mergeSkinnedGeos(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  let totalVerts = 0;
  for (const p of parts) totalVerts += p.attributes.position.count;

  const positions = new Float32Array(totalVerts * 3);
  const normals = new Float32Array(totalVerts * 3);
  const skinIndices = new Uint16Array(totalVerts * 4);
  const skinWeights = new Float32Array(totalVerts * 4);

  let offset = 0;
  for (const p of parts) {
    if (!p.attributes.normal) p.computeVertexNormals();
    const n = p.attributes.position.count;
    positions.set(p.attributes.position.array as Float32Array, offset * 3);
    normals.set(p.attributes.normal.array as Float32Array, offset * 3);
    skinIndices.set(p.attributes.skinIndex.array as Uint16Array, offset * 4);
    skinWeights.set(p.attributes.skinWeight.array as Float32Array, offset * 4);
    offset += n;
    p.dispose();
  }

  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  merged.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  merged.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(skinIndices, 4));
  merged.setAttribute('skinWeight', new THREE.Float32BufferAttribute(skinWeights, 4));
  return merged;
}

/** Creates a smooth outward-facing tapered limb tube lofted between two 3D points. */
function buildLimbTube(
  p0: THREE.Vector3,
  p1: THREE.Vector3,
  rx0: number,
  rz0: number,
  rx1: number,
  rz1: number,
  bulge = 0,
  bulgePos = 0.35,
  capEnds = true,
  segLen = 14,
  segRad = 22
): THREE.BufferGeometry {
  const axis = new THREE.Vector3().subVectors(p1, p0);
  const dir = axis.clone().normalize();
  const ref = Math.abs(dir.z) < 0.9 ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(1, 0, 0);
  const right = new THREE.Vector3().crossVectors(ref, dir).normalize();
  const forward = new THREE.Vector3().crossVectors(dir, right).normalize();

  const positions: number[] = [];
  const indices: number[] = [];

  for (let il = 0; il <= segLen; il++) {
    const t = il / segLen;
    const c = p0.clone().lerp(p1, t);
    const bell = Math.exp(-Math.pow((t - bulgePos) * 3.4, 2)) * bulge;
    const rx = rx0 + (rx1 - rx0) * t + bell;
    const rz = rz0 + (rz1 - rz0) * t + bell * 1.08;

    for (let ia = 0; ia <= segRad; ia++) {
      const a = (ia / segRad) * Math.PI * 2;
      const pt = c
        .clone()
        .addScaledVector(right, Math.cos(a) * rx)
        .addScaledVector(forward, Math.sin(a) * rz);
      positions.push(pt.x, pt.y, pt.z);
    }
  }

  for (let il = 0; il < segLen; il++) {
    for (let ia = 0; ia < segRad; ia++) {
      const a = il * (segRad + 1) + ia;
      const b = a + 1;
      const c = a + (segRad + 1);
      const d = c + 1;
      // Right-hand rule outward winding!
      indices.push(a, b, d, a, d, c);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();

  if (!capEnds) return geo;

  // Flush anatomical joint rounding (sleek, NOT oversized protruding robot balls!)
  const cap0 = new THREE.SphereGeometry(Math.min(rx0, rz0) * 0.88, 16, 12);
  cap0.translate(p0.x, p0.y, p0.z);
  const cap1 = new THREE.SphereGeometry(Math.min(rx1, rz1) * 0.88, 16, 12);
  cap1.translate(p1.x, p1.y, p1.z);

  const all = [geo, cap0, cap1].map((g) => (g.index ? g.toNonIndexed() : g));
  let total = 0;
  for (const g of all) total += g.attributes.position.count;
  const pos = new Float32Array(total * 3);
  const norm = new Float32Array(total * 3);
  let off = 0;
  for (const g of all) {
    if (!g.attributes.normal) g.computeVertexNormals();
    pos.set(g.attributes.position.array as Float32Array, off * 3);
    norm.set(g.attributes.normal.array as Float32Array, off * 3);
    off += g.attributes.position.count;
    g.dispose();
  }
  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  merged.setAttribute('normal', new THREE.BufferAttribute(norm, 3));
  return merged;
}

/** Builds a smooth sculpted matte white mannequin torso matching inside clearance of garment. */
function buildMannequinTorso(bodyType: BodyType = 'neutral'): THREE.BufferGeometry {
  const segH = 30;
  const segA = 32;
  // y from 0.80 (lower pelvis) to 1.47 (neck base)
  const profile: Array<[number, number, number, number]> =
    bodyType === 'female'
      ? [
          [0.78, 0.146, 0.072, 0.080],
          [0.86, 0.162, 0.074, 0.086],
          [0.95, 0.160, 0.072, 0.082],
          [1.04, 0.128, 0.068, 0.070],
          [1.14, 0.126, 0.074, 0.072],
          [1.26, 0.142, 0.114, 0.080],
          [1.36, 0.142, 0.084, 0.076],
          [1.43, 0.124, 0.064, 0.062],
          [1.47, 0.058, 0.048, 0.048],
        ]
      : bodyType === 'male'
      ? [
          [0.78, 0.134, 0.070, 0.070],
          [0.86, 0.146, 0.074, 0.074],
          [0.95, 0.150, 0.078, 0.076],
          [1.04, 0.146, 0.082, 0.078],
          [1.14, 0.156, 0.094, 0.084],
          [1.26, 0.174, 0.102, 0.090],
          [1.36, 0.172, 0.092, 0.084],
          [1.43, 0.142, 0.072, 0.070],
          [1.47, 0.070, 0.055, 0.055],
        ]
      : [
          // [y, halfW, depthFront, depthBack]
          [0.78, 0.132, 0.07, 0.068],
          [0.86, 0.144, 0.074, 0.072],
          [0.95, 0.15, 0.078, 0.076],
          [1.04, 0.148, 0.082, 0.078],
          [1.14, 0.154, 0.092, 0.082],
          [1.26, 0.168, 0.096, 0.088],
          [1.36, 0.164, 0.088, 0.082],
          [1.43, 0.138, 0.07, 0.068],
          [1.47, 0.07, 0.055, 0.055],
        ];

  const sampleProfile = (y: number): [number, number, number] => {
    if (y <= profile[0][0]) return [profile[0][1], profile[0][2], profile[0][3]];
    const last = profile[profile.length - 1];
    if (y >= last[0]) return [last[1], last[2], last[3]];
    for (let i = 0; i < profile.length - 1; i++) {
      const a = profile[i];
      const b = profile[i + 1];
      if (y >= a[0] && y <= b[0]) {
        const k = (y - a[0]) / (b[0] - a[0]);
        const s = k * k * (3 - 2 * k);
        return [
          a[1] + (b[1] - a[1]) * s,
          a[2] + (b[2] - a[2]) * s,
          a[3] + (b[3] - a[3]) * s,
        ];
      }
    }
    return [0.15, 0.09, 0.09];
  };

  const positions: number[] = [];
  const indices: number[] = [];
  for (let iy = 0; iy <= segH; iy++) {
    const t = iy / segH;
    const y = 0.78 + t * (1.47 - 0.78);
    const [hw, df, db] = sampleProfile(y);
    for (let ia = 0; ia <= segA; ia++) {
      const a = (ia / segA) * Math.PI * 2;
      const sx = Math.cos(a);
      const sz = Math.sin(a);
      const x = Math.sign(sx) * Math.pow(Math.abs(sx), 0.86) * hw;
      const z = Math.sign(sz) * Math.pow(Math.abs(sz), 0.88) * (sz >= 0 ? df : db);
      positions.push(x, y, z);
    }
  }
  for (let iy = 0; iy < segH; iy++) {
    for (let ia = 0; ia < segA; ia++) {
      const a = iy * (segA + 1) + ia;
      const b = a + 1;
      const c = a + (segA + 1);
      const d = c + 1;
      indices.push(a, c, d, a, d, b);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/** Smooth featureless sculpted mannequin egg-head with jawline tilt. */
function buildMannequinHead(): THREE.BufferGeometry {
  const geo = new THREE.SphereGeometry(0.104, 28, 22);
  const pos = geo.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    let x = pos.getX(i);
    let y = pos.getY(i);
    let z = pos.getZ(i);
    // Slightly taller oval skull
    y *= 1.24;
    z *= 1.08;
    // Taper gently at jaw/chin (-y, +z)
    if (y < 0) {
      const jawT = Math.min(1, -y / 0.13);
      x *= 1 - jawT * 0.24;
      if (z > 0) z += jawT * 0.016 * (1 - jawT * 0.4);
      else z *= 1 - jawT * 0.22;
    }
    // Slight cranial fullness at back upper head
    if (y > 0.01 && z < 0) {
      z *= 1.08;
    }
    pos.setXYZ(i, x, y + 1.66, z + 0.012);
  }
  geo.computeVertexNormals();
  return geo;
}

/** Builds a smooth matte sculpted foot silhouette planted flat at y = 0. */
function buildMannequinFoot(side: 1 | -1): THREE.BufferGeometry {
  const base = new THREE.SphereGeometry(0.056, 18, 12);
  base.scale(0.86, 0.56, 2.05);
  base.translate(side * 0.098, 0.036, 0.058);
  const pos = base.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    const y = pos.getY(i);
    if (y < 0.012) pos.setY(i, 0.0); // flat sole planted on studio floor!
  }
  base.computeVertexNormals();
  return base;
}

/** Creates a stylized smooth mannequin hand form (palm + gentle fingers taper). */
function buildMannequinHand(wrist: THREE.Vector3, dir: THREE.Vector3, side: 1 | -1): THREE.BufferGeometry {
  const hand = new THREE.SphereGeometry(0.036, 14, 12);
  hand.scale(0.55, 1.55, 0.92);
  const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, -1, 0), dir.clone().normalize());
  hand.applyQuaternion(q);
  const center = wrist.clone().addScaledVector(dir.clone().normalize(), 0.068);
  hand.translate(center.x, center.y, center.z);
  void side;
  return hand;
}

/** Computes smooth spine/torso blend weight for any vertex at world height y. */
function torsoWeight(y: number): Array<[number, number]> {
  // Bone indices: 0=hips, 1=spine, 2=spine1, 3=spine2, 4=neck, 5=head
  if (y < 0.97) return [[0, 1]];
  if (y < 1.12) {
    const k = (y - 0.97) / 0.15;
    return [[0, 1 - k], [1, k]];
  }
  if (y < 1.26) {
    const k = (y - 1.12) / 0.14;
    return [[1, 1 - k], [2, k]];
  }
  if (y < 1.44) {
    const k = (y - 1.26) / 0.18;
    return [[2, 1 - k], [3, k]];
  }
  const k = Math.min(1, (y - 1.44) / 0.07);
  return [[3, 1 - k * 0.7], [4, k * 0.7]];
}

export function buildMannequinMesh(
  bones: MannequinBones,
  garment: GarmentType,
  material: THREE.MeshStandardMaterial,
  bodyType: BodyType = 'neutral'
): THREE.SkinnedMesh {
  const idx = (b: THREE.Bone) => bones.all.indexOf(b);
  const parts: THREE.BufferGeometry[] = [];

  // Torso (weighted across Hips -> Spine -> Spine1 -> Spine2 -> Neck)
  parts.push(makeWeightedPart(buildMannequinTorso(bodyType), bones, (_x, y) => torsoWeight(y)));

  // Neck
  const neckGeo = buildLimbTube(
    new THREE.Vector3(0, 1.44, -0.005),
    new THREE.Vector3(0, 1.56, 0.006),
    0.056, 0.056,
    0.05, 0.052,
    0, 0.5,
    false
  );
  parts.push(
    makeWeightedPart(neckGeo, bones, (_x, y) => {
      const k = Math.max(0, Math.min(1, (y - 1.44) / 0.12));
      return [[idx(bones.spine2), 1 - k], [idx(bones.neck), k]];
    })
  );

  // Head
  parts.push(makeWeightedPart(buildMannequinHead(), bones, () => [[idx(bones.head), 1]]));

  // Arms (matched exactly to bone joint world positions!)
  const getWorld = (b: THREE.Bone) => {
    bones.hips.updateMatrixWorld(true);
    return b.getWorldPosition(new THREE.Vector3());
  };

  for (const side of [1, -1] as const) {
    const shBone = side > 0 ? bones.leftShoulder : bones.rightShoulder;
    const armBone = side > 0 ? bones.leftArm : bones.rightArm;
    const foreBone = side > 0 ? bones.leftForeArm : bones.rightForeArm;
    const handBone = side > 0 ? bones.leftHand : bones.rightHand;

    const pArm = getWorld(armBone);
    const pElbow = getWorld(foreBone);
    const pWrist = getWorld(handBone);
    const armIdx = idx(armBone);
    const foreIdx = idx(foreBone);
    const shIdx = idx(shBone);
    const handIdx = idx(handBone);

    // Slender chalk mannequin upper arm gliding cleanly inside jersey sleeves
    const upperGeo = buildLimbTube(pArm, pElbow, 0.043, 0.043, 0.035, 0.035, 0.004, 0.35);
    parts.push(
      makeWeightedPart(upperGeo, bones, (x, y, z) => {
        const p = new THREE.Vector3(x, y, z);
        const ab = new THREE.Vector3().subVectors(pElbow, pArm);
        const t = Math.max(0, Math.min(1, new THREE.Vector3().subVectors(p, pArm).dot(ab) / ab.lengthSq()));
        if (t < 0.18) {
          const k = t / 0.18;
          return [[shIdx, (1 - k) * 0.45], [armIdx, 0.55 + k * 0.45]];
        }
        if (t > 0.78) {
          const k = (t - 0.78) / 0.22;
          return [[armIdx, 1 - k * 0.5], [foreIdx, k * 0.5]];
        }
        return [[armIdx, 1]];
      })
    );

    const foreGeo = buildLimbTube(pElbow, pWrist, 0.034, 0.033, 0.025, 0.023, 0.004, 0.26);
    parts.push(
      makeWeightedPart(foreGeo, bones, (x, y, z) => {
        const p = new THREE.Vector3(x, y, z);
        const ab = new THREE.Vector3().subVectors(pWrist, pElbow);
        const t = Math.max(0, Math.min(1, new THREE.Vector3().subVectors(p, pElbow).dot(ab) / ab.lengthSq()));
        if (t < 0.16) {
          const k = t / 0.16;
          return [[armIdx, (1 - k) * 0.42], [foreIdx, 0.58 + k * 0.42]];
        }
        return [[foreIdx, 1]];
      })
    );

    const handDir = new THREE.Vector3().subVectors(pWrist, pElbow).normalize();
    parts.push(makeWeightedPart(buildMannequinHand(pWrist, handDir, side), bones, () => [[handIdx, 1]]));

    // Legs (Pelvis socket -> Knee -> Ankle -> Foot)
    const upLegBone = side > 0 ? bones.leftUpLeg : bones.rightUpLeg;
    const legBone = side > 0 ? bones.leftLeg : bones.rightLeg;
    const footBone = side > 0 ? bones.leftFoot : bones.rightFoot;
    const pHip = getWorld(upLegBone);
    const pKnee = getWorld(legBone);
    const pAnkle = getWorld(footBone);
    const upLegIdx = idx(upLegBone);
    const legIdx = idx(legBone);
    const footIdx = idx(footBone);

    const thighGeo = buildLimbTube(pHip, pKnee, 0.082, 0.084, 0.058, 0.059, 0.006, 0.35);
    parts.push(
      makeWeightedPart(thighGeo, bones, (_x, y) => {
        const t = Math.max(0, Math.min(1, (pHip.y - y) / Math.max(0.01, pHip.y - pKnee.y)));
        if (t < 0.14) return [[0, (1 - t / 0.14) * 0.45], [upLegIdx, 0.55 + (t / 0.14) * 0.45]];
        if (t > 0.84) {
          const k = (t - 0.84) / 0.16;
          return [[upLegIdx, 1 - k * 0.45], [legIdx, k * 0.45]];
        }
        return [[upLegIdx, 1]];
      })
    );

    const shinGeo = buildLimbTube(pKnee, pAnkle, 0.056, 0.056, 0.036, 0.038, 0.01, 0.32);
    parts.push(
      makeWeightedPart(shinGeo, bones, (_x, y) => {
        const t = Math.max(0, Math.min(1, (pKnee.y - y) / Math.max(0.01, pKnee.y - pAnkle.y)));
        if (t < 0.14) return [[upLegIdx, (1 - t / 0.14) * 0.45], [legIdx, 0.55 + (t / 0.14) * 0.45]];
        if (t > 0.88) return [[legIdx, 0.6], [footIdx, 0.4]];
        return [[legIdx, 1]];
      })
    );

    parts.push(makeWeightedPart(buildMannequinFoot(side), bones, () => [[footIdx, 1]]));
  }

  // Pelvis smoothing bridge (tucked well inside jersey lower hem!)
  const pelvis = new THREE.SphereGeometry(0.125, 22, 16);
  pelvis.scale(1.02, 0.62, 0.48);
  pelvis.translate(0, 0.81, 0);
  parts.push(makeWeightedPart(pelvis, bones, () => [[0, 1]]));

  void garment;
  const merged = mergeSkinnedGeos(parts);
  const mesh = new THREE.SkinnedMesh(merged, material);
  mesh.name = 'mannequin_body';
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

/** Optional athletic soccer shorts + knee-high socks for full kit mockup preview! */
export function buildFullKitExtras(
  bones: MannequinBones,
  shortsMat: THREE.MeshStandardMaterial,
  socksMat: THREE.MeshStandardMaterial
): THREE.SkinnedMesh[] {
  const idx = (b: THREE.Bone) => bones.all.indexOf(b);
  const getWorld = (b: THREE.Bone) => {
    bones.hips.updateMatrixWorld(true);
    return b.getWorldPosition(new THREE.Vector3());
  };

  // Athletic soccer shorts: higher-res contoured waistband & thigh tubes with C2 smoothstep blending
  const smoothstep = (e0: number, e1: number, x: number) => {
    const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
    return t * t * (3 - 2 * t);
  };
  const shortParts: THREE.BufferGeometry[] = [];
  const band = new THREE.CylinderGeometry(0.145, 0.162, 0.085, 36, 4);
  band.scale(1.0, 1.0, 0.66); // rz ≈ 0.096 top flaring smoothly to 0.107 bottom
  band.translate(0, 0.80, 0.002);
  shortParts.push(
    makeWeightedPart(band, bones, (x, y) => {
      const k = smoothstep(0.82, 0.755, y);
      const legIdx = x >= 0 ? idx(bones.leftUpLeg) : idx(bones.rightUpLeg);
      const sideShare = smoothstep(0.015, 0.075, Math.abs(x)) * 0.35 * k;
      return [[0, 1 - sideShare], [legIdx, sideShare]];
    })
  );

  for (const side of [1, -1] as const) {
    const upBone = side > 0 ? bones.leftUpLeg : bones.rightUpLeg;
    const pHip = getWorld(upBone);
    const pStart = pHip.clone().add(new THREE.Vector3(0, -0.055, 0));
    const pEnd = pHip.clone().add(new THREE.Vector3(0, -0.32, 0));
    const legTube = buildLimbTube(pStart, pEnd, 0.096, 0.098, 0.088, 0.090, 0.006, 0.45, false, 20, 32);
    const upIdx = idx(upBone);
    shortParts.push(
      makeWeightedPart(legTube, bones, (_x, y) => {
        const k = smoothstep(pStart.y, pStart.y - 0.11, y);
        return [[0, (1 - k) * 0.38], [upIdx, 0.62 + k * 0.38]];
      })
    );
  }
  const shortsMesh = new THREE.SkinnedMesh(mergeSkinnedGeos(shortParts), shortsMat);
  shortsMesh.name = 'kit_shorts';
  shortsMesh.castShadow = true;
  shortsMesh.receiveShadow = true;

  // Knee-high soccer socks (smoother cylindrical contour)
  const sockParts: THREE.BufferGeometry[] = [];
  for (const side of [1, -1] as const) {
    const legBone = side > 0 ? bones.leftLeg : bones.rightLeg;
    const footBone = side > 0 ? bones.leftFoot : bones.rightFoot;
    const pKnee = getWorld(legBone);
    const pAnkle = getWorld(footBone);
    const top = pKnee.clone().add(new THREE.Vector3(0, -0.035, 0));
    const tube = buildLimbTube(top, pAnkle, 0.060, 0.061, 0.041, 0.043, 0.011, 0.28, false, 20, 28);
    const legIdx = idx(legBone);
    const footIdx = idx(footBone);
    sockParts.push(
      makeWeightedPart(tube, bones, (_x, y) => {
        const t = Math.max(0, Math.min(1, (top.y - y) / Math.max(0.01, top.y - pAnkle.y)));
        const kFoot = smoothstep(0.82, 0.98, t) * 0.48;
        return [[legIdx, 1 - kFoot], [footIdx, kFoot]];
      })
    );
    sockParts.push(makeWeightedPart(buildMannequinFoot(side).scale(1.03, 1.02, 1.02), bones, () => [[footIdx, 1]]));
  }
  const socksMesh = new THREE.SkinnedMesh(mergeSkinnedGeos(sockParts), socksMat);
  socksMesh.name = 'kit_socks';
  socksMesh.castShadow = true;
  socksMesh.receiveShadow = true;

  return [shortsMesh, socksMesh];
}

/**
 * Converts a garment panel BufferGeometry (built around local y=0) into a world-aligned
 * SkinnedMesh smoothly weighted onto the Mixamo mannequin skeleton!
 */
export function skinGarmentGeometry(
  localGeo: THREE.BufferGeometry,
  bones: MannequinBones,
  partName: string,
  garment: GarmentType,
  collar: CollarStyle
): THREE.BufferGeometry {
  void collar;
  const g = localGeo.clone();
  // Translate garment from local y=0 into mannequin torso world space (y ≈ 1.155)
  g.translate(0, GARMENT_CENTER_Y, 0);
  const pos = g.attributes.position as THREE.BufferAttribute;
  const count = pos.count;
  const skinIndices = new Uint16Array(count * 4);
  const skinWeights = new Float32Array(count * 4);

  const idx = (b: THREE.Bone) => bones.all.indexOf(b);
  const getWorld = (b: THREE.Bone) => {
    bones.hips.updateMatrixWorld(true);
    return b.getWorldPosition(new THREE.Vector3());
  };

  const pLArm = getWorld(bones.leftArm);
  const pLElbow = getWorld(bones.leftForeArm);
  const pLWrist = getWorld(bones.leftHand);
  const pRArm = getWorld(bones.rightArm);
  const pRElbow = getWorld(bones.rightForeArm);
  const pRWrist = getWorld(bones.rightHand);
  const isLong = GARMENT_METRICS[garment].isLongSleeve;

  const setW = (i: number, list: Array<[number, number]>) => {
    let sum = list.reduce((a, [, w]) => a + w, 0);
    if (sum < 0.0001) {
      skinIndices[i * 4] = idx(bones.spine2);
      skinWeights[i * 4] = 1;
      return;
    }
    list.slice(0, 4).forEach(([bIdx, w], slot) => {
      skinIndices[i * 4 + slot] = bIdx;
      skinWeights[i * 4 + slot] = w / sum;
    });
  };

  for (let i = 0; i < count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);

    if (partName === 'collar') {
      setW(i, [[idx(bones.spine2), 0.78], [idx(bones.neck), 0.22]]);
    } else if (partName === 'leftSleeve' || partName === 'leftCuff') {
      const p = new THREE.Vector3(x, y, z);
      const ab = new THREE.Vector3().subVectors(pLElbow, pLArm);
      const tUpper = new THREE.Vector3().subVectors(p, pLArm).dot(ab) / ab.lengthSq();
      if (partName === 'leftCuff') {
        setW(i, isLong ? [[idx(bones.leftForeArm), 1]] : [[idx(bones.leftArm), 1]]);
      } else if (tUpper < -0.04) {
        const k = Math.max(0, (tUpper + 0.24) / 0.2);
        setW(i, [[idx(bones.spine2), (1 - k) * 0.45], [idx(bones.leftArm), 0.55 + k * 0.45]]);
      } else if (tUpper <= 0.86 || !isLong) {
        setW(i, [[idx(bones.leftArm), 1]]);
      } else {
        const bc = new THREE.Vector3().subVectors(pLWrist, pLElbow);
        const tFore = Math.max(0, Math.min(1, new THREE.Vector3().subVectors(p, pLElbow).dot(bc) / bc.lengthSq()));
        if (tFore < 0.2) {
          const k = tFore / 0.2;
          setW(i, [[idx(bones.leftArm), (1 - k) * 0.5], [idx(bones.leftForeArm), 0.5 + k * 0.5]]);
        } else {
          setW(i, [[idx(bones.leftForeArm), 1]]);
        }
      }
    } else if (partName === 'rightSleeve' || partName === 'rightCuff') {
      const p = new THREE.Vector3(x, y, z);
      const ab = new THREE.Vector3().subVectors(pRElbow, pRArm);
      const tUpper = new THREE.Vector3().subVectors(p, pRArm).dot(ab) / ab.lengthSq();
      if (partName === 'rightCuff') {
        setW(i, isLong ? [[idx(bones.rightForeArm), 1]] : [[idx(bones.rightArm), 1]]);
      } else if (tUpper < -0.04) {
        const k = Math.max(0, (tUpper + 0.24) / 0.2);
        setW(i, [[idx(bones.spine2), (1 - k) * 0.45], [idx(bones.rightArm), 0.55 + k * 0.45]]);
      } else if (tUpper <= 0.86 || !isLong) {
        setW(i, [[idx(bones.rightArm), 1]]);
      } else {
        const bc = new THREE.Vector3().subVectors(pRWrist, pRElbow);
        const tFore = Math.max(0, Math.min(1, new THREE.Vector3().subVectors(p, pRElbow).dot(bc) / bc.lengthSq()));
        if (tFore < 0.2) {
          const k = tFore / 0.2;
          setW(i, [[idx(bones.rightArm), (1 - k) * 0.5], [idx(bones.rightForeArm), 0.5 + k * 0.5]]);
        } else {
          setW(i, [[idx(bones.rightForeArm), 1]]);
        }
      }
    } else if (partName === 'hem') {
      setW(i, [[idx(bones.hips), 0.85], [idx(bones.spine), 0.15]]);
    } else {
      // Torso front, back, shoulders: spine blend + gentle shoulder blend near arm corners
      const w = torsoWeight(y);
      if (y > 1.24 && Math.abs(x) > 0.155) {
        const shAmt = Math.min(0.45, ((Math.abs(x) - 0.155) / 0.08) * 0.38);
        const shIdx = x > 0 ? idx(bones.leftShoulder) : idx(bones.rightShoulder);
        setW(i, [...w.map(([bi, bw]): [number, number] => [bi, bw * (1 - shAmt)]), [shIdx, shAmt]]);
      } else {
        setW(i, w);
      }
    }
  }

  g.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(skinIndices, 4));
  g.setAttribute('skinWeight', new THREE.Float32BufferAttribute(skinWeights, 4));
  g.computeVertexNormals();
  return g;
}
