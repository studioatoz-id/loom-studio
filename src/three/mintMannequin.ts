import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { GARMENT_METRICS } from '../data/uvSpecs';
import type { GarmentType } from '../types/studio';
import { ARM_REST_DROOP_RAD, LONG_ARM_REST_DROOP_RAD } from './mannequinRig';
import type { MannequinBones } from './mannequinRig';
import { smoothMannequinSkinWeights } from './skinWeights';

const MINT_MODEL_URL = './models/mint-human-figure-t-pose.glb';

let cachedTemplate: THREE.BufferGeometry | null = null;
let cachedNormalMap: THREE.Texture | null = null;
let loadPromise: Promise<{ geo: THREE.BufferGeometry; normalMap: THREE.Texture | null }> | null = null;

/**
 * Loads the CC0 1.0 Mint.gg "Human Figure T-Pose" GLB (19,194 tris, smooth featureless mannequin)
 * once, normalizes it to 1.78m height grounded at y=0 facing +Z, and caches its geometry.
 */
export function loadMintMannequinAsset(): Promise<{ geo: THREE.BufferGeometry; normalMap: THREE.Texture | null }> {
  if (cachedTemplate) return Promise.resolve({ geo: cachedTemplate, normalMap: cachedNormalMap });
  if (loadPromise) return loadPromise;

  const loader = new GLTFLoader();
  loadPromise = loader
    .loadAsync(MINT_MODEL_URL)
    .then((gltf) => {
      let foundMesh: THREE.Mesh | null = null;
      gltf.scene.traverse((obj) => {
        if (!foundMesh && obj instanceof THREE.Mesh && obj.geometry) foundMesh = obj;
      });
      if (!foundMesh) throw new Error('No mesh found inside Mint.gg GLB');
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
      if (mat && mat instanceof THREE.MeshStandardMaterial && mat.normalMap) {
        normalMap = mat.normalMap;
      }

      cachedTemplate = geo;
      cachedNormalMap = normalMap;
      return { geo, normalMap };
    })
    .catch((err) => {
      loadPromise = null;
      throw err;
    });

  return loadPromise;
}

const smoothstep = (e0: number, e1: number, x: number): number => {
  const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
};

/**
 * Converts the normalized T-Pose Mint.gg mannequin geometry into a naturally proportioned
 * SkinnedMesh bound to our 20-bone Mixamo-compatible skeleton.
 * Preserves Mint.gg's sculpted torso, shoulders, and deltoids — only applies gentle stance
 * alignment and smooth volume-preserving T-pose -> A-pose arm folding, followed by 3 passes
 * of topological Laplacian skin-weight smoothing!
 */
export function buildMintSkinnedMannequin(
  templateGeo: THREE.BufferGeometry,
  normalMap: THREE.Texture | null,
  bones: MannequinBones,
  garment: GarmentType,
  material: THREE.MeshStandardMaterial
): THREE.SkinnedMesh {
  const geo = templateGeo.clone();
  const isLong = GARMENT_METRICS[garment].isLongSleeve;
  const droop = isLong ? LONG_ARM_REST_DROOP_RAD : ARM_REST_DROOP_RAD;
  const boneCount = bones.all.length;
  const idx = (b: THREE.Bone) => bones.all.indexOf(b);

  if (normalMap) {
    material.normalMap = normalMap;
    material.normalScale.set(0.42, 0.42);
  } else {
    material.normalMap = null;
  }

  // Measured Mint.gg glenohumeral shoulder joint landmarks at 1.78m height
  const shoulderX = 0.182;
  const shoulderY = 1.412;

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
    const armMaskY = smoothstep(1.27, 1.33, y) * (1 - smoothstep(1.48, 1.54, y));
    const armMaskX = smoothstep(0.165, 0.245, ax);
    const armWeight = armMaskY * armMaskX;

    let armReach = 0;
    if (armWeight > 0.001) {
      const pivotX = side * shoulderX;
      const armZPivot = -0.052 - 0.016 * smoothstep(0.18, 0.30, ax);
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

    // 2. Gentle stance alignment below hips so legs align naturally with rig bones & socks
    if (y < 0.86) {
      const legT = 1 - smoothstep(0.0, 0.84, y);
      x *= 1 - 0.28 * legT;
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
