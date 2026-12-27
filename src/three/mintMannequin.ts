import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { GARMENT_METRICS } from '../data/uvSpecs';
import type { BodyType, GarmentType } from '../types/studio';
import { ARM_REST_DROOP_RAD, LONG_ARM_REST_DROOP_RAD } from './mannequinRig';
import type { MannequinBones } from './mannequinRig';
import { smoothMannequinSkinWeights } from './skinWeights';

export interface MintBodyConfig {
  label: string;
  url: string;
  shoulderX: number;
  shoulderY: number;
  armMaskY: [number, number, number, number];
  armMaskX: [number, number];
  armZPivot: number;
  legNarrow: number;
  useNormalMap: boolean;
}

export const MINT_BODY_CONFIGS: Record<BodyType, MintBodyConfig> = {
  neutral: {
    label: 'Neutral',
    url: './models/mint-human-figure-t-pose.glb',
    shoulderX: 0.182,
    shoulderY: 1.412,
    armMaskY: [1.27, 1.33, 1.48, 1.54],
    armMaskX: [0.165, 0.245],
    armZPivot: -0.052,
    legNarrow: 0.28,
    useNormalMap: true,
  },
  male: {
    label: 'Male',
    url: './models/mint-male-t-pose.glb',
    shoulderX: 0.185,
    shoulderY: 1.416,
    armMaskY: [1.27, 1.33, 1.49, 1.55],
    armMaskX: [0.168, 0.245],
    armZPivot: -0.048,
    legNarrow: 0.20,
    useNormalMap: false,
  },
  female: {
    label: 'Female',
    url: './models/mint-female-t-pose.glb',
    shoulderX: 0.156,
    shoulderY: 1.380,
    armMaskY: [1.24, 1.30, 1.44, 1.50],
    armMaskX: [0.145, 0.215],
    armZPivot: -0.046,
    legNarrow: 0.04,
    useNormalMap: false,
  },
};

type CachedMintAsset = { geo: THREE.BufferGeometry; normalMap: THREE.Texture | null };

const cachedTemplates = new Map<BodyType, CachedMintAsset>();
const loadPromises = new Map<BodyType, Promise<CachedMintAsset>>();

/**
 * Loads a CC0 1.0 Mint.gg T-Pose GLB (Neutral, Male, or Female), normalizes it to
 * 1.78m height grounded at y=0 facing +Z, and caches its geometry per body type.
 */
export function loadMintMannequinAsset(bodyType: BodyType = 'neutral'): Promise<CachedMintAsset> {
  const existing = cachedTemplates.get(bodyType);
  if (existing) return Promise.resolve(existing);
  const inflight = loadPromises.get(bodyType);
  if (inflight) return inflight;

  const cfg = MINT_BODY_CONFIGS[bodyType];
  const loader = new GLTFLoader();
  const promise = loader
    .loadAsync(cfg.url)
    .then((gltf) => {
      let foundMesh: THREE.Mesh | null = null;
      gltf.scene.traverse((obj) => {
        if (!foundMesh && obj instanceof THREE.Mesh && obj.geometry) foundMesh = obj;
      });
      if (!foundMesh) throw new Error(`No mesh found inside Mint.gg ${bodyType} GLB`);
      const mesh = foundMesh as THREE.Mesh;
      const geo = mesh.geometry.clone();
      geo.computeBoundingBox();
      const box = geo.boundingBox!;
      const rawH = Math.max(0.01, box.max.y - box.min.y);
      const scale = 1.78 / rawH;
      const cx = (box.min.x + box.max.x) * 0.5;
      const cz = (box.min.z + box.max.z) * 0.5;

      // Normalize: feet planted cleanly at y=0, centered in X/Z, height = 1.78m
      geo.translate(-cx, -box.min.y, -cz);
      geo.scale(scale, scale, scale);
      geo.computeVertexNormals();

      let normalMap: THREE.Texture | null = null;
      const mat = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
      if (cfg.useNormalMap && mat && mat instanceof THREE.MeshStandardMaterial && mat.normalMap) {
        normalMap = mat.normalMap;
      }

      const asset: CachedMintAsset = { geo, normalMap };
      cachedTemplates.set(bodyType, asset);
      return asset;
    })
    .catch((err) => {
      loadPromises.delete(bodyType);
      throw err;
    });

  loadPromises.set(bodyType, promise);
  return promise;
}

const smoothstep = (e0: number, e1: number, x: number): number => {
  const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
};

/**
 * Converts a normalized T-Pose Mint.gg mannequin geometry (Neutral, Male, or Female)
 * into a naturally proportioned SkinnedMesh bound to our 20-bone Mixamo-compatible skeleton.
 * Preserves sculpted torso, chest/bust, waist, and deltoids — applies smooth volume-preserving
 * T-pose -> A-pose arm folding and 3 passes of topological Laplacian skin-weight smoothing!
 */
export function buildMintSkinnedMannequin(
  templateGeo: THREE.BufferGeometry,
  normalMap: THREE.Texture | null,
  bones: MannequinBones,
  garment: GarmentType,
  material: THREE.MeshStandardMaterial,
  bodyType: BodyType = 'neutral'
): THREE.SkinnedMesh {
  const geo = templateGeo.clone();
  const cfg = MINT_BODY_CONFIGS[bodyType];
  const isLong = GARMENT_METRICS[garment].isLongSleeve;
  const droop = isLong ? LONG_ARM_REST_DROOP_RAD : ARM_REST_DROOP_RAD;
  const boneCount = bones.all.length;
  const idx = (b: THREE.Bone) => bones.all.indexOf(b);

  if (cfg.useNormalMap && normalMap) {
    material.normalMap = normalMap;
    material.normalScale.set(0.42, 0.42);
  } else {
    material.normalMap = null;
  }
  material.needsUpdate = true;

  const shoulderX = cfg.shoulderX;
  const shoulderY = cfg.shoulderY;

  const pos = geo.attributes.position as THREE.BufferAttribute;
  const count = pos.count;
  const fullWeights = new Float32Array(count * boneCount);

  bones.hips.updateMatrixWorld(true);
  const pLArmTarget = bones.leftArm.getWorldPosition(new THREE.Vector3());
  const pRArmTarget = bones.rightArm.getWorldPosition(new THREE.Vector3());
  const pLElbowTarget = bones.leftForeArm.getWorldPosition(new THREE.Vector3());
  const pRElbowTarget = bones.rightForeArm.getWorldPosition(new THREE.Vector3());
  const pLHandTarget = bones.leftHand.getWorldPosition(new THREE.Vector3());
  const pRHandTarget = bones.rightHand.getWorldPosition(new THREE.Vector3());

  const segT = (px: number, py: number, pz: number, a: THREE.Vector3, b: THREE.Vector3): number => {
    const abx = b.x - a.x;
    const aby = b.y - a.y;
    const abz = b.z - a.z;
    const lenSq = abx * abx + aby * aby + abz * abz || 1e-8;
    return ((px - a.x) * abx + (py - a.y) * aby + (pz - a.z) * abz) / lenSq;
  };

  const iHips = idx(bones.hips);
  const iSpine = idx(bones.spine);
  const iSpine1 = idx(bones.spine1);
  const iSpine2 = idx(bones.spine2);
  const iNeck = idx(bones.neck);
  const iHead = idx(bones.head);
  const iLSh = idx(bones.leftShoulder);
  const iLArm = idx(bones.leftArm);
  const iLFore = idx(bones.leftForeArm);
  const iLHand = idx(bones.leftHand);
  const iRSh = idx(bones.rightShoulder);
  const iRArm = idx(bones.rightArm);
  const iRFore = idx(bones.rightForeArm);
  const iRHand = idx(bones.rightHand);
  const iLUpLeg = idx(bones.leftUpLeg);
  const iLShin = idx(bones.leftLeg);
  const iLFoot = idx(bones.leftFoot);
  const iRUpLeg = idx(bones.rightUpLeg);
  const iRShin = idx(bones.rightLeg);
  const iRFoot = idx(bones.rightFoot);

  const gauss = (v: number, c: number, s: number) => {
    const d = (v - c) / s;
    return Math.exp(-d * d);
  };

  for (let i = 0; i < count; i++) {
    let x = pos.getX(i);
    let y = pos.getY(i);
    let z = pos.getZ(i);
    const ax = Math.abs(x);
    const side = x >= 0 ? 1 : -1;
    const base = i * boneCount;

    // 1. Preserve Mint.gg's natural torso/shoulders/deltoids — ONLY apply smooth volume-preserving arm fold
    // Lower the bottom Y cutoff past the torso so drooping T-pose hands (Female y=1.280) fold 100% cleanly!
    const outT = smoothstep(0.22, 0.32, ax);
    const yLo0 = cfg.armMaskY[0] + (1.05 - cfg.armMaskY[0]) * outT;
    const yLo1 = cfg.armMaskY[1] + (1.15 - cfg.armMaskY[1]) * outT;
    const armMaskY =
      smoothstep(yLo0, yLo1, y) *
      (1 - smoothstep(cfg.armMaskY[2], cfg.armMaskY[3], y));
    const armMaskX = smoothstep(cfg.armMaskX[0], cfg.armMaskX[1], ax);
    const armWeight = armMaskY * armMaskX;

    let armReach = 0;
    if (armWeight > 0.001) {
      const pivotX = side * shoulderX;
      const armZPivot = cfg.armZPivot - 0.016 * smoothstep(0.18, 0.30, ax);
      const dx = x - pivotX;
      const dy = y - shoulderY;
      const dz = z - armZPivot;
      armReach = Math.hypot(dx, dy);

      const angle = side > 0 ? -droop : droop;
      const c = Math.cos(angle);
      const s = Math.sin(angle);
      const rx = dx * c - dy * s;
      const ry = dx * s + dy * c;

      // Volume-preserving subtle radial easing (0.88 at deltoid -> 0.94 toward forearm/hand)
      const radialScale = 0.88 + 0.06 * smoothstep(0.14, 0.42, armReach);
      const pTarget = side > 0 ? pLArmTarget : pRArmTarget;
      const fx = pTarget.x + rx * 0.90;
      const fy = pTarget.y + ry * radialScale;
      const fz = pTarget.z + dz * radialScale;

      x = x * (1 - armWeight) + fx * armWeight;
      y = y * (1 - armWeight) + fy * armWeight;
      z = z * (1 - armWeight) + fz * armWeight;
    }

    // 2. Gentle stance alignment below hips so legs align naturally with rig bones
    if (y < 0.86) {
      const legT = 1 - smoothstep(0.0, 0.84, y);
      x *= 1 - cfg.legNarrow * legT;
    }
    pos.setXYZ(i, x, y, z);

    // 3. Full 20-bone smooth overlapping weight painting using axial projection along arm bones
    if (armWeight > 0.05) {
      const pTarget = side > 0 ? pLArmTarget : pRArmTarget;
      const pElbow = side > 0 ? pLElbowTarget : pRElbowTarget;
      const pHand = side > 0 ? pLHandTarget : pRHandTarget;
      const shIdx = side > 0 ? iLSh : iRSh;
      const armIdx = side > 0 ? iLArm : iRArm;
      const foreIdx = side > 0 ? iLFore : iRFore;
      const handIdx = side > 0 ? iLHand : iRHand;

      const tUpper = segT(x, y, z, pTarget, pElbow);
      const tFore = segT(x, y, z, pElbow, pHand);

      // Blend smoothly across spine2 -> clavicle/shoulder -> upperArm -> foreArm -> hand
      const torsoShare = Math.max(0, 1 - armWeight) * 0.8;
      const wFore = smoothstep(0.80, 1.08, tUpper) * (1 - smoothstep(0.82, 1.06, tFore));
      const wHand = smoothstep(0.82, 1.06, tFore);
      const wSh = (1 - smoothstep(0.04, 0.30, tUpper)) * 0.45;
      const wArm = Math.max(0, 1 - wFore - wHand - wSh * 0.65);

      const rem = 1 - torsoShare;
      const armSum = wSh + wArm + wFore + wHand || 1;
      fullWeights[base + iSpine2] += torsoShare;
      fullWeights[base + shIdx] += (wSh / armSum) * rem;
      fullWeights[base + armIdx] += (wArm / armSum) * rem;
      fullWeights[base + foreIdx] += (wFore / armSum) * rem;
      fullWeights[base + handIdx] += (wHand / armSum) * rem;
    } else if (y >= 1.54) {
      const k = smoothstep(1.54, 1.60, y);
      fullWeights[base + iNeck] = 1 - k;
      fullWeights[base + iHead] = k;
    } else if (y >= 0.88) {
      // Smooth overlapping Gaussian spine chain + clavicle shoulder blend near upper chest corners
      let wHips = gauss(y, 0.94, 0.11);
      let wSpine = gauss(y, 1.05, 0.11);
      let wSpine1 = gauss(y, 1.19, 0.11);
      let wSpine2 = gauss(y, 1.35, 0.13);
      let wNeck = smoothstep(1.42, 1.52, y) * 0.9;
      const sum = wHips + wSpine + wSpine1 + wSpine2 + wNeck || 1;
      wHips /= sum;
      wSpine /= sum;
      wSpine1 /= sum;
      wSpine2 /= sum;
      wNeck /= sum;

      // Blend leftShoulder/rightShoulder smoothly across the clavicle/deltoid bridge
      const shAmt = smoothstep(0.085, 0.185, ax) * smoothstep(1.26, 1.40, y) * (1 - smoothstep(1.48, 1.53, y)) * 0.55;
      const shIdx = side > 0 ? iLSh : iRSh;
      const keep = 1 - shAmt;
      fullWeights[base + iHips] = wHips * keep;
      fullWeights[base + iSpine] = wSpine * keep;
      fullWeights[base + iSpine1] = wSpine1 * keep;
      fullWeights[base + iSpine2] = wSpine2 * keep;
      fullWeights[base + iNeck] = wNeck * keep;
      fullWeights[base + shIdx] = shAmt;
    } else {
      const upLegIdx = side > 0 ? iLUpLeg : iRUpLeg;
      const shinIdx = side > 0 ? iLShin : iRShin;
      const footIdx = side > 0 ? iLFoot : iRFoot;
      if (y >= 0.78) {
        const k = smoothstep(0.78, 0.90, y);
        const legMask = smoothstep(0.005, 0.032, ax);
        const wLeg = (1 - k) * legMask;
        fullWeights[base + upLegIdx] = wLeg;
        fullWeights[base + iHips] = 1 - wLeg;
      } else if (y >= 0.54) {
        const groinFade = y > 0.70 ? smoothstep(0.003, 0.022, ax) : 1;
        fullWeights[base + upLegIdx] = groinFade;
        fullWeights[base + iHips] = 1 - groinFade;
      } else if (y >= 0.42) {
        const k = smoothstep(0.42, 0.54, y);
        fullWeights[base + shinIdx] = 1 - k;
        fullWeights[base + upLegIdx] = k;
      } else if (y >= 0.12) {
        fullWeights[base + shinIdx] = 1;
      } else {
        const k = smoothstep(0.05, 0.12, y);
        fullWeights[base + footIdx] = 1 - k;
        fullWeights[base + shinIdx] = k;
      }
    }
  }

  // Smooth all weights topologically across Mint.gg's 19,194-tri surface
  smoothMannequinSkinWeights(geo, fullWeights, boneCount, 3);

  const mesh = new THREE.SkinnedMesh(geo, material);
  mesh.name = 'mannequin_mint_cc0';
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  mesh.frustumCulled = false;
  return mesh;
}
