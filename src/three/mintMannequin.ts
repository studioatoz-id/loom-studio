import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { GARMENT_METRICS } from '../data/uvSpecs';
import type { GarmentType } from '../types/studio';
import { ARM_REST_DROOP_RAD, LONG_ARM_REST_DROOP_RAD } from './mannequinRig';
import type { MannequinBones } from './mannequinRig';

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

/**
 * Converts the normalized T-Pose Mint.gg mannequin geometry into a SkinnedMesh bound to
 * our Mixamo-compatible skeleton. Arms are smoothly pre-folded from T-Pose into the exact
 * A-Pose droop angle matching our jersey sleeves so rest-pose alignment and motion stay tight!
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
  const idx = (b: THREE.Bone) => bones.all.indexOf(b);

  if (normalMap) {
    material.normalMap = normalMap;
    material.normalScale.set(0.45, 0.45);
  } else {
    material.normalMap = null;
  }

  // Exact Mint.gg landmark coordinates (verified from GLB binary slices at 1.78m height)
  const shoulderX = 0.188;
  const shoulderY = 1.402;
  const shoulderZ = -0.022;

  const pos = geo.attributes.position as THREE.BufferAttribute;
  const count = pos.count;
  const skinIndices = new Uint16Array(count * 4);
  const skinWeights = new Float32Array(count * 4);

  const smoothstep = (e0: number, e1: number, x: number) => {
    const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
    return t * t * (3 - 2 * t);
  };

  // Pre-compute target bone positions for exact shoulder-pivot alignment
  bones.hips.updateMatrixWorld(true);
  const pLArmTarget = bones.leftArm.getWorldPosition(new THREE.Vector3());
  const pRArmTarget = bones.rightArm.getWorldPosition(new THREE.Vector3());

  const setW = (i: number, list: Array<[number, number]>) => {
    const sum = list.reduce((a, [, w]) => a + w, 0);
    if (sum < 0.0001) {
      skinIndices[i * 4] = idx(bones.hips);
      skinWeights[i * 4] = 1;
      return;
    }
    list.slice(0, 4).forEach(([bIdx, w], slot) => {
      skinIndices[i * 4 + slot] = bIdx;
      skinWeights[i * 4 + slot] = w / sum;
    });
  };

  for (let i = 0; i < count; i++) {
    let x = pos.getX(i);
    let y = pos.getY(i);
    let z = pos.getZ(i);

    const ax = Math.abs(x);
    const side = x >= 0 ? 1 : -1;

    // 1. Center & slim Mint's torso/glutes/upper-back inside garment so zero poke-through
    //    (Verified against soccer-jersey front/back panel cross-sections from y=0.78..1.52!)
    const neckGuard = y > 1.45 ? smoothstep(0.062, 0.115, ax) : 1.0;
    const armMaskY = smoothstep(1.26, 1.32, y) * (1 - smoothstep(1.48, 1.54, y));
    const armMaskX = smoothstep(0.165, 0.255, ax);
    const armWeight = armMaskY * armMaskX;

    if (y > 0.72 && y < 1.53 && ax < 0.26) {
      const torsoMask = smoothstep(0.72, 0.80, y) * (1 - smoothstep(1.48, 1.53, y)) * (1 - smoothstep(0.19, 0.26, ax)) * neckGuard;
      // Align Mint's spine centerline (back curve at y=1.32..1.48 is at z=-0.151!) toward z=0
      const upperBackShift = smoothstep(1.18, 1.46, y) * 0.038;
      const gluteShift = smoothstep(0.78, 0.90, y) * (1 - smoothstep(0.98, 1.08, y)) * 0.014;
      const waistShift = -smoothstep(0.98, 1.12, y) * (1 - smoothstep(1.16, 1.26, y)) * 0.016;
      z += (upperBackShift + gluteShift + waistShift) * torsoMask;

      // Slim Z-depth smoothly inside torso/glutes/shoulder-blades
      const gluteSlim = smoothstep(0.78, 0.88, y) * (1 - smoothstep(0.98, 1.06, y)) * 0.14;
      const upperSlim = smoothstep(1.20, 1.45, y) * 0.22;
      const zScale = Math.max(0.50, 0.72 - gluteSlim - upperSlim);
      z *= 1 - (1 - zScale) * torsoMask;

      // Lower & narrow upper shoulder/traps region so shoulders tuck cleanly under sleeve seams
      if (y > 1.26) {
        const shEnv = smoothstep(1.26, 1.38, y) * (1 - smoothstep(1.49, 1.53, y)) * (1 - armWeight * 0.7) * neckGuard;
        y -= shEnv * 0.062 * smoothstep(0.065, 0.165, ax);
        x *= 1 - 0.18 * shEnv;
      } else if (y < 1.02) {
        x *= 1 - 0.12 * torsoMask;
      } else {
        x *= 1 - 0.07 * torsoMask;
      }
    }

    // 1b. Gently tuck the back nape of the neck (y=1.36..1.50) forward so it clears the back collar rim
    if (y > 1.36 && y < 1.51 && ax < 0.095 && z < 0) {
      const napeMask = smoothstep(1.36, 1.42, y) * (1 - smoothstep(1.47, 1.51, y)) * (1 - smoothstep(0.055, 0.095, ax));
      z = z * (1 - 0.30 * napeMask) + 0.018 * napeMask;
    }

    // 2. Smoothly fold horizontal T-Pose arms down into exact A-Pose sleeve angle
    if (armWeight > 0.001) {
      const pivotX = side * shoulderX;
      const dx = x - pivotX;
      const dy = y - shoulderY;
      const dz = z - shoulderZ;
      const angle = side > 0 ? -droop : droop;
      const c = Math.cos(angle);
      const s = Math.sin(angle);
      const rx = dx * c - dy * s;
      const ry = dx * s + dy * c;

      // Taper radial slimming: tight deltoid/bicep (0.62) inside sleeve -> natural wrist/hand (0.86)
      const reach = Math.hypot(dx, dy);
      const radialScale = 0.62 + 0.24 * smoothstep(0.18, 0.42, reach);
      const pTarget = side > 0 ? pLArmTarget : pRArmTarget;
      // Slight downward shoulder tuck (-0.030m near deltoid fading to 0 toward forearm) so cap stays concealed
      const shoulderTuck = -0.030 * (1 - smoothstep(0.02, 0.24, reach));
      const fx = pTarget.x + rx * 0.86;
      const fy = pTarget.y + ry * radialScale + shoulderTuck;
      const fz = pTarget.z + dz * radialScale;

      x = x * (1 - armWeight) + fx * armWeight;
      y = y * (1 - armWeight) + fy * armWeight;
      z = z * (1 - armWeight) + fz * armWeight;

      pos.setXYZ(i, x, y, z);

      // Distance along folded arm from shoulder bone to assign arm/forearm/hand skin weights
      const distArm = Math.hypot(x - pTarget.x, y - pTarget.y);
      const armBone = side > 0 ? bones.leftArm : bones.rightArm;
      const foreBone = side > 0 ? bones.leftForeArm : bones.rightForeArm;
      const handBone = side > 0 ? bones.leftHand : bones.rightHand;
      const shBone = side > 0 ? bones.leftShoulder : bones.rightShoulder;

      if (distArm < 0.05) {
        const k = distArm / 0.05;
        setW(i, [
          [idx(bones.spine2), (1 - armWeight) * 0.7],
          [idx(shBone), (1 - k) * 0.35],
          [idx(armBone), Math.max(0.25, k * 0.85)],
        ]);
      } else if (distArm < 0.24) {
        setW(i, [[idx(armBone), 1]]);
      } else if (distArm < 0.30) {
        const k = (distArm - 0.24) / 0.06;
        setW(i, [[idx(armBone), 1 - k], [idx(foreBone), k]]);
      } else if (distArm < 0.49) {
        setW(i, [[idx(foreBone), 1]]);
      } else {
        const k = Math.min(1, (distArm - 0.49) / 0.05);
        setW(i, [[idx(foreBone), 1 - k], [idx(handBone), k]]);
      }
      continue;
    }

    // 3. Keep legs slightly narrower in stance at ankle/foot so shorts & socks align cleanly
    if (y < 0.86) {
      const legT = 1 - smoothstep(0.0, 0.84, y);
      x *= 1 - 0.32 * legT; // bring Mint's wide 0.23m stance smoothly in toward ~0.10–0.13m
    }
    pos.setXYZ(i, x, y, z);

    // 4. Head, Neck, Torso & Legs skinning
    if (y >= 1.56) {
      setW(i, [[idx(bones.head), 1]]);
    } else if (y >= 1.47) {
      const k = smoothstep(1.47, 1.56, y);
      setW(i, [[idx(bones.neck), 1 - k], [idx(bones.head), k]]);
    } else if (y >= 1.40) {
      const k = smoothstep(1.40, 1.47, y);
      setW(i, [[idx(bones.spine2), 1 - k], [idx(bones.neck), k]]);
    } else if (y >= 1.24) {
      const k = smoothstep(1.24, 1.40, y);
      setW(i, [[idx(bones.spine1), 1 - k], [idx(bones.spine2), k]]);
    } else if (y >= 1.08) {
      const k = smoothstep(1.08, 1.24, y);
      setW(i, [[idx(bones.spine), 1 - k], [idx(bones.spine1), k]]);
    } else if (y >= 0.90) {
      const k = smoothstep(0.90, 1.08, y);
      setW(i, [[idx(bones.hips), 1 - k], [idx(bones.spine), k]]);
    } else {
      const upLeg = side > 0 ? bones.leftUpLeg : bones.rightUpLeg;
      const shin = side > 0 ? bones.leftLeg : bones.rightLeg;
      const foot = side > 0 ? bones.leftFoot : bones.rightFoot;
      if (y >= 0.80) {
        const k = smoothstep(0.80, 0.90, y);
        setW(i, [[idx(upLeg), 1 - k], [idx(bones.hips), k]]);
      } else if (y >= 0.52) {
        setW(i, [[idx(upLeg), 1]]);
      } else if (y >= 0.43) {
        const k = smoothstep(0.43, 0.52, y);
        setW(i, [[idx(shin), 1 - k], [idx(upLeg), k]]);
      } else if (y >= 0.11) {
        setW(i, [[idx(shin), 1]]);
      } else {
        const k = smoothstep(0.05, 0.11, y);
        setW(i, [[idx(foot), 1 - k], [idx(shin), k]]);
      }
    }
  }

  geo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(skinIndices, 4));
  geo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(skinWeights, 4));
  geo.computeVertexNormals();

  const mesh = new THREE.SkinnedMesh(geo, material);
  mesh.name = 'mannequin_mint_cc0';
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  mesh.frustumCulled = false;
  return mesh;
}
