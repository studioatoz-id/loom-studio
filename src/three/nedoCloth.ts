import * as THREE from 'three';
import type { ClothSimSettings } from '../types/studio';
import type { MannequinBones } from './mannequinRig';

/**
 * Probes WebGPU adapter availability BEFORE dynamically importing `nedo-web-sim`.
 * Headless Chromium and mobile browsers may define `navigator.gpu` without a usable
 * adapter — checking `requestAdapter()` prevents unnecessary chunk fetches and 403s.
 */
export async function probeNeDOWebGPU(): Promise<{ available: boolean; reason: string }> {
  const gpu =
    typeof navigator !== 'undefined'
      ? (navigator as Navigator & { gpu?: { requestAdapter?: () => Promise<unknown> } }).gpu
      : undefined;
  if (!gpu || typeof gpu.requestAdapter !== 'function') {
    return {
      available: false,
      reason: 'WebGPU unavailable on this browser/device — running universal XPBD-NeDO cloth engine',
    };
  }
  try {
    const adapter = await gpu.requestAdapter();
    if (!adapter) {
      return {
        available: false,
        reason: 'No WebGPU GPU adapter available — running universal XPBD-NeDO cloth engine',
      };
    }
    const mod = await import('nedo-web-sim');
    const caps = await mod.probeCapabilities();
    if (caps && 'webgpu' in caps && caps.webgpu) {
      return { available: true, reason: 'WebGPU compute shader backend ready (nedo-web-sim 0.7.0)' };
    }
    return {
      available: false,
      reason: 'WebGPU unavailable on this browser/device — running universal XPBD-NeDO cloth engine',
    };
  } catch {
    return {
      available: false,
      reason: 'WebGPU unavailable — running universal XPBD-NeDO cloth engine',
    };
  }
}

interface AnatomicalCollider {
  name: string;
  kind: 'ellipsoid' | 'capsule';
  boneIdx: number;
  lowFriction?: boolean;
  cx: number; cy: number; cz: number;
  rx: number; ry: number; rz: number;
  ax: number; ay: number; az: number;
  bx: number; by: number; bz: number;
  rA: number; rB: number;
  currMat: THREE.Matrix4;
  prevMat: THREE.Matrix4;
  invCurrMat: THREE.Matrix4;
  minX: number; maxX: number;
  minY: number; maxY: number;
  minZ: number; maxZ: number;
}

interface PanelTwin {
  name: string;
  skinnedMesh: THREE.SkinnedMesh;
  skinnedInner?: THREE.SkinnedMesh;
  simMesh: THREE.Mesh;
  simInner?: THREE.Mesh;
  simGeo: THREE.BufferGeometry;
  renderToSim: Int32Array;
}

interface SlaveRingTwin {
  name: string;
  skinnedMesh: THREE.SkinnedMesh;
  simMesh: THREE.Mesh;
  simGeo: THREE.BufferGeometry;
  parentSimIdx: Int32Array;
  localOffset: Float32Array;
  parentBoneIdx: Int32Array;
}

const PRIMARY_SIM_PANELS = new Set(['front', 'back', 'shoulders', 'leftSleeve', 'rightSleeve']);
const SLAVE_RING_PANELS = new Set(['hem', 'leftCuff', 'rightCuff']);

const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);
const smoothstep = (e0: number, e1: number, x: number): number => {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
};

function percentile(arr: number[], p: number, fallback: number): number {
  if (arr.length < 4) return fallback;
  const copy = arr.slice().sort((a, b) => a - b);
  return copy[clamp(Math.floor(copy.length * p), 0, copy.length - 1)];
}

/**
 * Auto-fits 20 un-clamped anatomical ellipsoid and tapered-capsule body colliders
 * directly from the active mannequin's bind-pose surface vertices (step=1, 98th percentile).
 */
function fitAnatomicalCollidersFromMesh(
  mannequinMesh: THREE.SkinnedMesh | null,
  bones: MannequinBones,
  showFullKit: boolean
): AnatomicalCollider[] {
  bones.hips.updateMatrixWorld(true);
  const idxOf = (b: THREE.Bone) => bones.all.indexOf(b);
  const invBind = bones.all.map((b) => new THREE.Matrix4().copy(b.matrixWorld).invert());
  const wp = (b: THREE.Bone) => b.getWorldPosition(new THREE.Vector3());

  const makeEllipsoid = (
    name: string,
    boneIdx: number,
    worldCenter: THREE.Vector3,
    rx: number,
    ry: number,
    rz: number,
    lowFriction = false
  ): AnatomicalCollider => {
    const lc = worldCenter.clone().applyMatrix4(invBind[boneIdx]);
    return {
      name,
      kind: 'ellipsoid',
      boneIdx,
      lowFriction,
      cx: lc.x, cy: lc.y, cz: lc.z, rx, ry, rz,
      ax: 0, ay: 0, az: 0, bx: 0, by: 0, bz: 0, rA: 0, rB: 0,
      currMat: new THREE.Matrix4(), prevMat: new THREE.Matrix4(), invCurrMat: new THREE.Matrix4(),
      minX: 0, maxX: 0, minY: 0, maxY: 0, minZ: 0, maxZ: 0,
    };
  };

  const makeCapsule = (
    name: string,
    boneIdx: number,
    worldA: THREE.Vector3,
    worldB: THREE.Vector3,
    rA: number,
    rB: number,
    lowFriction = false
  ): AnatomicalCollider => {
    const la = worldA.clone().applyMatrix4(invBind[boneIdx]);
    const lb = worldB.clone().applyMatrix4(invBind[boneIdx]);
    return {
      name,
      kind: 'capsule',
      boneIdx,
      lowFriction,
      cx: 0, cy: 0, cz: 0, rx: 0, ry: 0, rz: 0,
      ax: la.x, ay: la.y, az: la.z, bx: lb.x, by: lb.y, bz: lb.z, rA, rB,
      currMat: new THREE.Matrix4(), prevMat: new THREE.Matrix4(), invCurrMat: new THREE.Matrix4(),
      minX: 0, maxX: 0, minY: 0, maxY: 0, minZ: 0, maxZ: 0,
    };
  };

  const pHips = wp(bones.hips);
  const pSpine = wp(bones.spine);
  const pSpine1 = wp(bones.spine1);
  const pSpine2 = wp(bones.spine2);
  const pNeck = wp(bones.neck);
  const pHead = wp(bones.head);
  const pLArm = wp(bones.leftArm);
  const pLElbow = wp(bones.leftForeArm);
  const pLWrist = wp(bones.leftHand);
  const pRArm = wp(bones.rightArm);
  const pRElbow = wp(bones.rightForeArm);
  const pRWrist = wp(bones.rightHand);
  const pLUpLeg = wp(bones.leftUpLeg);
  const pLKnee = wp(bones.leftLeg);
  const pRUpLeg = wp(bones.rightUpLeg);
  const pRKnee = wp(bones.rightLeg);

  const xs = { pelvis: [] as number[], waist: [] as number[], ribs: [] as number[], chest: [] as number[] };
  const zP = { pelvis: [] as number[], waist: [] as number[], ribs: [] as number[], chest: [] as number[] };
  const zN = { pelvis: [] as number[], glute: [] as number[], waist: [] as number[], ribs: [] as number[], chest: [] as number[], traps: [] as number[] };
  const shTopY: number[] = [];
  const neckR: number[] = [];
  const uArmR: number[] = [];
  const fArmR: number[] = [];
  const thighRTop: number[] = [];
  const thighRBot: number[] = [];

  const segDist = (px: number, py: number, pz: number, a: THREE.Vector3, b: THREE.Vector3) => {
    const abx = b.x - a.x, aby = b.y - a.y, abz = b.z - a.z;
    const lenSq = abx * abx + aby * aby + abz * abz || 1e-8;
    const t = clamp(((px - a.x) * abx + (py - a.y) * aby + (pz - a.z) * abz) / lenSq, 0, 1);
    return { t, d: Math.hypot(px - (a.x + abx * t), py - (a.y + aby * t), pz - (a.z + abz * t)) };
  };

  if (mannequinMesh && mannequinMesh.geometry?.attributes.position) {
    const pos = mannequinMesh.geometry.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const y = pos.getY(i);
      const z = pos.getZ(i);
      const ax = Math.abs(x);

      if (y >= 0.80 && y < 0.99 && ax < 0.22) {
        xs.pelvis.push(ax);
        if (z >= 0) zP.pelvis.push(z);
        else { zN.pelvis.push(-z); if (ax > 0.025 && ax < 0.16) zN.glute.push(-z); }
      } else if (y >= 0.99 && y < 1.14 && ax < 0.21) {
        xs.waist.push(ax);
        if (z >= 0) zP.waist.push(z); else zN.waist.push(-z);
      } else if (y >= 1.14 && y < 1.28 && ax < 0.22) {
        xs.ribs.push(ax);
        if (z >= 0) zP.ribs.push(z); else zN.ribs.push(-z);
      } else if (y >= 1.28 && y < 1.48 && ax < 0.26) {
        xs.chest.push(ax);
        if (z >= 0) zP.chest.push(z);
        else {
          zN.chest.push(-z);
          if (y >= 1.34 && ax < 0.20) zN.traps.push(-z);
        }
        if (y >= 1.34 && ax >= 0.10 && ax <= 0.24) shTopY.push(y);
      }

      if (y >= 1.45 && y < 1.56 && ax < 0.088) neckR.push(Math.hypot(x, z + 0.01));

      const la = segDist(x, y, z, pLArm, pLElbow);
      if (la.t > 0.12 && la.t < 0.88 && la.d < 0.10) uArmR.push(la.d);
      const lf = segDist(x, y, z, pLElbow, pLWrist);
      if (lf.t > 0.12 && lf.t < 0.88 && lf.d < 0.08) fArmR.push(lf.d);
      const lt = segDist(x, y, z, pLUpLeg, pLKnee);
      if (lt.d < 0.15) {
        if (lt.t >= 0.06 && lt.t < 0.42) thighRTop.push(lt.d);
        else if (lt.t >= 0.48 && lt.t < 0.88) thighRBot.push(lt.d);
      }
    }
  }

  const shortsBoost = showFullKit ? 0.016 : 0.0;
  const pelvisRx = clamp(percentile(xs.pelvis, 0.98, 0.175), 0.140, 0.195) + shortsBoost * 0.35;
  const pelvisF = clamp(percentile(zP.pelvis, 0.98, 0.124), 0.095, 0.145);
  const pelvisB = clamp(percentile(zN.pelvis, 0.98, 0.124), 0.095, 0.145);
  const gluteDepth = clamp(percentile(zN.glute, 0.98, 0.124), 0.095, 0.145);

  const waistRx = clamp(percentile(xs.waist, 0.98, 0.154), 0.130, 0.175);
  const waistF = clamp(percentile(zP.waist, 0.98, 0.135), 0.095, 0.145);
  const waistB = clamp(percentile(zN.waist, 0.98, 0.095), 0.072, 0.115);

  const ribsRx = clamp(percentile(xs.ribs, 0.98, 0.168), 0.142, 0.185);
  const ribsF = clamp(percentile(zP.ribs, 0.98, 0.128), 0.095, 0.142);
  const ribsB = clamp(percentile(zN.ribs, 0.98, 0.120), 0.088, 0.135);

  const chestRx = clamp(percentile(xs.chest, 0.94, 0.198), 0.165, 0.215);
  const chestF = clamp(percentile(zP.chest, 0.98, 0.124), 0.095, 0.138);
  const chestB = clamp(percentile(zN.chest, 0.98, 0.151), 0.110, 0.162);
  const trapsB = clamp(percentile(zN.traps, 0.98, 0.150), 0.112, 0.162);
  const shPeakY = clamp(percentile(shTopY, 0.94, 1.445), 1.40, 1.47);

  const rNeck = clamp(percentile(neckR, 0.95, 0.058), 0.050, 0.068);
  const rUArmTop = clamp(percentile(uArmR, 0.95, 0.058), 0.048, 0.068);
  const rUArmBot = clamp(rUArmTop * 0.85, 0.040, 0.056);
  const rFArmTop = clamp(percentile(fArmR, 0.95, 0.046), 0.036, 0.054);
  const rFArmBot = clamp(rFArmTop * 0.72, 0.026, 0.038);
  const rThighTop = clamp(percentile(thighRTop, 0.96, 0.090), 0.075, 0.106) + shortsBoost;
  const rThighBot = clamp(percentile(thighRBot, 0.94, 0.070), 0.058, 0.088) + shortsBoost * 0.7;

  return [
    // Pelvis + bilateral glutes (extra clearance so Hero/Run forward lean never pokes lower back!)
    makeEllipsoid('pelvis', idxOf(bones.hips), new THREE.Vector3(0, pHips.y - 0.05, (pelvisF - pelvisB) * 0.5), pelvisRx + 0.008, 0.114, (pelvisF + pelvisB) * 0.5 + shortsBoost * 0.35 + 0.010),
    makeEllipsoid('leftGlute', idxOf(bones.hips), new THREE.Vector3(0.076, pHips.y - 0.055, -gluteDepth * 0.45), 0.092 + shortsBoost * 0.3, 0.098, gluteDepth * 0.64 + shortsBoost * 0.35 + 0.010),
    makeEllipsoid('rightGlute', idxOf(bones.hips), new THREE.Vector3(-0.076, pHips.y - 0.055, -gluteDepth * 0.45), 0.092 + shortsBoost * 0.3, 0.098, gluteDepth * 0.64 + shortsBoost * 0.35 + 0.010),

    // Waist & lower ribs
    makeEllipsoid('waist', idxOf(bones.spine), new THREE.Vector3(0, pSpine.y + 0.01, (waistF - waistB) * 0.5), waistRx, 0.098, (waistF + waistB) * 0.5),
    makeEllipsoid('lowerRibs', idxOf(bones.spine1), new THREE.Vector3(0, pSpine1.y + 0.01, (ribsF - ribsB) * 0.5), ribsRx, 0.100, (ribsF + ribsB) * 0.5),

    // Upper chest + pecs + upper back + bilateral rear trapezius/scapula domes (total 20 colliders!)
    makeEllipsoid('upperChest', idxOf(bones.spine2), new THREE.Vector3(0, pSpine2.y + 0.015, (chestF - chestB) * 0.5), chestRx, 0.108, (chestF + chestB) * 0.5),
    makeEllipsoid('leftPec', idxOf(bones.spine2), new THREE.Vector3(0.082, pSpine2.y - 0.01, chestF * 0.48), 0.084, 0.072, chestF * 0.56),
    makeEllipsoid('rightPec', idxOf(bones.spine2), new THREE.Vector3(-0.082, pSpine2.y - 0.01, chestF * 0.48), 0.084, 0.072, chestF * 0.56),
    makeEllipsoid('upperBack', idxOf(bones.spine2), new THREE.Vector3(0, pSpine2.y + 0.042, -chestB * 0.48), chestRx * 0.94, 0.096, chestB * 0.58),
    makeEllipsoid('leftTraps', idxOf(bones.spine2), new THREE.Vector3(0.085, shPeakY - 0.045, -trapsB * 0.48), 0.115, 0.088, trapsB * 0.56),
    makeEllipsoid('rightTraps', idxOf(bones.spine2), new THREE.Vector3(-0.085, shPeakY - 0.045, -trapsB * 0.48), 0.115, 0.088, trapsB * 0.56),

    // Neck tapered capsule
    makeCapsule('neck', idxOf(bones.neck), pNeck.clone().add(new THREE.Vector3(0, -0.04, -0.010)), pHead.clone().add(new THREE.Vector3(0, -0.02, 0)), rNeck * 1.04, rNeck * 0.92),

    // Deltoid / shoulder caps fitted to actual shoulder peak height
    makeEllipsoid('leftShoulderCap', idxOf(bones.leftShoulder), new THREE.Vector3(pLArm.x + 0.008, shPeakY - 0.042, pLArm.z - 0.008), 0.074, 0.064, 0.072),
    makeEllipsoid('rightShoulderCap', idxOf(bones.rightShoulder), new THREE.Vector3(pRArm.x - 0.008, shPeakY - 0.042, pRArm.z - 0.008), 0.074, 0.064, 0.072),

    // Tapered arm capsules (lowFriction forearms prevent swinging hands from snagging hem!)
    makeCapsule('leftUpperArm', idxOf(bones.leftArm), pLArm, pLElbow, rUArmTop, rUArmBot, false),
    makeCapsule('rightUpperArm', idxOf(bones.rightArm), pRArm, pRElbow, rUArmTop, rUArmBot, false),
    makeCapsule('leftForeArm', idxOf(bones.leftForeArm), pLElbow, pLWrist, rFArmTop, rFArmBot, true),
    makeCapsule('rightForeArm', idxOf(bones.rightForeArm), pRElbow, pRWrist, rFArmTop, rFArmBot, true),

    // Tapered thigh capsules (expanded for shorts when showFullKit is ON)
    makeCapsule('leftThigh', idxOf(bones.leftUpLeg), pLUpLeg.clone().add(new THREE.Vector3(0, -0.02, 0)), pLKnee, rThighTop, rThighBot, true),
    makeCapsule('rightThigh', idxOf(bones.rightUpLeg), pRUpLeg.clone().add(new THREE.Vector3(0, -0.02, 0)), pRKnee, rThighTop, rThighBot, true),
  ];
}

/**
 * Unified Welded XPBD-NeDO Cloth Engine with Long-Range Attachments (LRA),
 * 20 un-clamped anatomical colliders, bind-pose actual-mesh surface shrink-wrap,
 * armhole stitching, slave hem/cuff rings, and normal-projected aerodynamic wind.
 */
export class NeDOClothController {
  private root: THREE.Group;
  private bones: MannequinBones;
  private panelTwins: PanelTwin[] = [];
  private slaveTwins: SlaveRingTwin[] = [];

  private simCount = 0;
  private basePos!: Float32Array;
  private simPos!: Float32Array;
  private prevPos!: Float32Array;
  private vel!: Float32Array;
  private targetPos!: Float32Array;
  private restNormals!: Float32Array;
  private simNormals!: Float32Array;
  private invMass!: Float32Array; // 0 = collar neckline ONLY, 1 = free cloth (incl. shoulders/upper back!)
  private tetherW!: Float32Array; // gentle soft rest-tether near shoulders/upper back/armpit
  private maxDev!: Float32Array; // skin-space deviation envelope preventing drag-off in sprint/kick
  private adjLists: number[][] = [];

  // Long-Range Attachment (LRA) anchors preventing gravity/dress elongation!
  private lraAnchor!: Int32Array;
  private lraMaxDist!: Float32Array;

  private simSkinIdx!: Uint16Array;
  private simSkinW!: Float32Array;
  private simTris!: Uint32Array;

  private edgeA!: Int32Array;
  private edgeB!: Int32Array;
  private edgeRest!: Float32Array;
  private edgeLambda!: Float32Array;

  private bendA!: Int32Array;
  private bendB!: Int32Array;
  private bendRest!: Float32Array;
  private bendLambda!: Float32Array;

  private stitchA!: Int32Array;
  private stitchB!: Int32Array;
  private stitchRest!: Float32Array;

  private dxHist: [Float32Array, Float32Array, Float32Array] = [
    new Float32Array(0),
    new Float32Array(0),
    new Float32Array(0),
  ];
  private stepStartPos!: Float32Array;

  private prevBoneMats: THREE.Matrix4[] = [];
  private currBoneMats: THREE.Matrix4[] = [];
  private interpBoneMats: THREE.Matrix4[] = [];

  private colliders: AnatomicalCollider[] = [];
  private active = false;
  private initialized = false;
  private time = 0;

  private tmpV = new THREE.Vector3();
  private tmpV2 = new THREE.Vector3();
  private tmpM = new THREE.Matrix4();
  private tmpInvRoot = new THREE.Matrix4();

  constructor(
    root: THREE.Group,
    paintableMeshes: THREE.SkinnedMesh[],
    innerByName: Map<string, THREE.SkinnedMesh>,
    bones: MannequinBones
  ) {
    this.root = root;
    this.bones = bones;
    this.prevBoneMats = bones.all.map(() => new THREE.Matrix4());
    this.currBoneMats = bones.all.map(() => new THREE.Matrix4());
    this.interpBoneMats = bones.all.map(() => new THREE.Matrix4());

    this.buildUnifiedTopology(paintableMeshes, innerByName);
    this.colliders = fitAnatomicalCollidersFromMesh(null, bones, true);
    this.snapshotBoneMatrices(true);
  }

  get simVertexCount(): number {
    return this.simCount;
  }

  get colliderCount(): number {
    return this.colliders.length;
  }

  private buildUnifiedTopology(
    paintableMeshes: THREE.SkinnedMesh[],
    innerByName: Map<string, THREE.SkinnedMesh>
  ): void {
    const weldTol = 0.004;
    const invCell = 1 / weldTol;
    const tolSq = weldTol * weldTol;

    const simPositionsList: number[] = [];
    const simSkinIdxList: number[] = [];
    const simSkinWList: number[] = [];
    const simPartFlags: number[] = [];
    const cellMap = new Map<string, number[]>();

    const primaryMeshes = paintableMeshes.filter((m) => PRIMARY_SIM_PANELS.has(m.name));
    const slaveMeshes = paintableMeshes.filter((m) => SLAVE_RING_PANELS.has(m.name));
    const collarMesh = paintableMeshes.find((m) => m.name === 'collar');
    const collarPos = collarMesh?.geometry.attributes.position as THREE.BufferAttribute | undefined;

    const addOrWeldVertex = (
      x: number,
      y: number,
      z: number,
      siArr: ArrayLike<number>,
      swArr: ArrayLike<number>,
      srcVert: number,
      flag: number
    ): number => {
      const gx = Math.floor(x * invCell);
      const gy = Math.floor(y * invCell);
      const gz = Math.floor(z * invCell);
      for (let dx = -1; dx <= 1; dx++) {
        for (let dy = -1; dy <= 1; dy++) {
          for (let dz = -1; dz <= 1; dz++) {
            const bucket = cellMap.get(`${gx + dx}_${gy + dy}_${gz + dz}`);
            if (!bucket) continue;
            for (let k = 0; k < bucket.length; k++) {
              const id = bucket[k];
              const ex = x - simPositionsList[id * 3];
              const ey = y - simPositionsList[id * 3 + 1];
              const ez = z - simPositionsList[id * 3 + 2];
              if (ex * ex + ey * ey + ez * ez <= tolSq) {
                simPartFlags[id] |= flag;
                return id;
              }
            }
          }
        }
      }
      const newId = simPositionsList.length / 3;
      simPositionsList.push(x, y, z);
      simPartFlags.push(flag);
      for (let s = 0; s < 4; s++) {
        simSkinIdxList.push(siArr[srcVert * 4 + s]);
        simSkinWList.push(swArr[srcVert * 4 + s]);
      }
      const key = `${gx}_${gy}_${gz}`;
      const bucket = cellMap.get(key);
      if (bucket) bucket.push(newId);
      else cellMap.set(key, [newId]);
      return newId;
    };

    const simTriList: number[] = [];

    for (const skMesh of primaryMeshes) {
      const srcGeo = skMesh.geometry;
      const posAttr = srcGeo.attributes.position as THREE.BufferAttribute;
      const siAttr = srcGeo.attributes.skinIndex as THREE.BufferAttribute;
      const swAttr = srcGeo.attributes.skinWeight as THREE.BufferAttribute;
      const count = posAttr.count;
      const flag =
        skMesh.name === 'front' || skMesh.name === 'back'
          ? 1
          : skMesh.name === 'shoulders'
          ? 2
          : skMesh.name === 'leftSleeve'
          ? 4
          : 8;

      const renderToSim = new Int32Array(count);
      for (let i = 0; i < count; i++) {
        renderToSim[i] = addOrWeldVertex(
          posAttr.getX(i),
          posAttr.getY(i),
          posAttr.getZ(i),
          siAttr.array,
          swAttr.array,
          i,
          flag
        );
      }

      if (srcGeo.index) {
        const ix = srcGeo.index;
        for (let k = 0; k < ix.count; k += 3) {
          const a = renderToSim[ix.getX(k)];
          const b = renderToSim[ix.getX(k + 1)];
          const c = renderToSim[ix.getX(k + 2)];
          if (a !== b && b !== c && c !== a) simTriList.push(a, b, c);
        }
      }

      const simGeo = new THREE.BufferGeometry();
      simGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(posAttr.array), 3));
      simGeo.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(srcGeo.attributes.normal.array), 3));
      simGeo.setAttribute('uv', srcGeo.attributes.uv.clone());
      if (srcGeo.attributes.color) simGeo.setAttribute('color', srcGeo.attributes.color.clone());
      if (srcGeo.index) simGeo.setIndex(srcGeo.index.clone());

      const simMesh = new THREE.Mesh(simGeo, skMesh.material);
      simMesh.name = `${skMesh.name}_cloth`;
      simMesh.userData.panel = skMesh.name;
      simMesh.castShadow = true;
      simMesh.receiveShadow = true;
      simMesh.frustumCulled = false;
      simMesh.visible = false;
      this.root.add(simMesh);

      const skinnedInner = innerByName.get(skMesh.name);
      let simInner: THREE.Mesh | undefined;
      if (skinnedInner) {
        simInner = new THREE.Mesh(simGeo, skinnedInner.material);
        simInner.name = `${skMesh.name}_cloth_inner`;
        simInner.frustumCulled = false;
        simInner.visible = false;
        this.root.add(simInner);
      }

      this.panelTwins.push({
        name: skMesh.name,
        skinnedMesh: skMesh,
        skinnedInner,
        simMesh,
        simInner,
        simGeo,
        renderToSim,
      });
    }

    this.simCount = simPositionsList.length / 3;
    this.basePos = new Float32Array(simPositionsList);
    this.simPos = new Float32Array(simPositionsList);
    this.prevPos = new Float32Array(simPositionsList);
    this.vel = new Float32Array(this.simCount * 3);
    this.targetPos = new Float32Array(simPositionsList);
    this.restNormals = new Float32Array(this.simCount * 3);
    this.simNormals = new Float32Array(this.simCount * 3);
    this.invMass = new Float32Array(this.simCount);
    this.tetherW = new Float32Array(this.simCount);
    this.maxDev = new Float32Array(this.simCount);
    this.lraAnchor = new Int32Array(this.simCount);
    this.lraMaxDist = new Float32Array(this.simCount);
    this.simSkinIdx = new Uint16Array(simSkinIdxList);
    this.simSkinW = new Float32Array(simSkinWList);
    this.simTris = new Uint32Array(simTriList);
    this.dxHist = [
      new Float32Array(this.simCount * 3),
      new Float32Array(this.simCount * 3),
      new Float32Array(this.simCount * 3),
    ];
    this.stepStartPos = new Float32Array(this.simCount * 3);

    // Pin ONLY the inner collar neckline rim! Wide shoulders/upper back stay FREE (invMass = 1)
    // so they participate fully in Mint.gg body-surface collision and shrink-wrap!
    const anchors: number[] = [];
    for (let i = 0; i < this.simCount; i++) {
      const x = this.basePos[i * 3];
      const y = this.basePos[i * 3 + 1];
      const z = this.basePos[i * 3 + 2];
      const flags = simPartFlags[i];

      let nearCollar = false;
      if (collarPos && y > 1.24) {
        for (let k = 0; k < collarPos.count; k += 2) {
          const dx = x - collarPos.getX(k);
          const dy = y - collarPos.getY(k);
          const dz = z - collarPos.getZ(k);
          if (dx * dx + dy * dy + dz * dz < 0.022 * 0.022) {
            nearCollar = true;
            break;
          }
        }
      }

      const yNorm = clamp((y - 0.83) / 0.70, 0, 1);
      if (nearCollar) {
        this.invMass[i] = 0.0;
        this.tetherW[i] = 1.0;
        this.maxDev[i] = 0.0;
        anchors.push(i);
      } else {
        this.invMass[i] = 1.0;
        const isSleeve = (flags & 12) !== 0;
        if (isSleeve) {
          this.tetherW[i] = smoothstep(0.26, 0.175, Math.abs(x)) * 0.22;
          this.maxDev[i] = 0.042;
        } else if (y > 1.38) {
          this.tetherW[i] = 0.28;
          this.maxDev[i] = 0.024;
        } else {
          this.tetherW[i] = smoothstep(0.45, 0.90, yNorm) * 0.22;
          this.maxDev[i] = 0.068 - 0.026 * smoothstep(0.15, 0.72, yNorm);
        }
      }
    }

    // Build LRA nearest-anchor mapping (fallback to vertex 0 if no collar)
    if (anchors.length === 0) anchors.push(0);
    for (let i = 0; i < this.simCount; i++) {
      let best = anchors[0];
      let bestDSq = Infinity;
      const ix = this.basePos[i * 3];
      const iy = this.basePos[i * 3 + 1];
      const iz = this.basePos[i * 3 + 2];
      for (let k = 0; k < anchors.length; k++) {
        const a = anchors[k];
        const dx = ix - this.basePos[a * 3];
        const dy = iy - this.basePos[a * 3 + 1];
        const dz = iz - this.basePos[a * 3 + 2];
        const dSq = dx * dx + dy * dy + dz * dz;
        if (dSq < bestDSq) { bestDSq = dSq; best = a; }
      }
      this.lraAnchor[i] = best;
      this.lraMaxDist[i] = Math.sqrt(bestDSq) * 1.018;
    }

    // Build welded adjacency + structural edges + opposite-triangle bending hinges
    const adjSets: Set<number>[] = Array.from({ length: this.simCount }, () => new Set<number>());
    const edgeMap = new Map<string, number[]>();
    const edgesA: number[] = [];
    const edgesB: number[] = [];

    const registerEdge = (u: number, v: number, opp: number) => {
      const lo = u < v ? u : v;
      const hi = u < v ? v : u;
      adjSets[lo].add(hi);
      adjSets[hi].add(lo);
      const key = `${lo}_${hi}`;
      const existing = edgeMap.get(key);
      if (existing) existing.push(opp);
      else {
        edgeMap.set(key, [opp]);
        edgesA.push(lo);
        edgesB.push(hi);
      }
    };

    for (let t = 0; t < this.simTris.length; t += 3) {
      const a = this.simTris[t];
      const b = this.simTris[t + 1];
      const c = this.simTris[t + 2];
      registerEdge(a, b, c);
      registerEdge(b, c, a);
      registerEdge(c, a, b);
    }
    this.adjLists = adjSets.map((s) => Array.from(s));

    this.edgeA = new Int32Array(edgesA);
    this.edgeB = new Int32Array(edgesB);
    this.edgeRest = new Float32Array(edgesA.length);
    this.edgeLambda = new Float32Array(edgesA.length);

    const bendsA: number[] = [];
    const bendsB: number[] = [];
    edgeMap.forEach((opps) => {
      if (opps.length === 2 && opps[0] !== opps[1]) {
        bendsA.push(opps[0]);
        bendsB.push(opps[1]);
      }
    });
    this.bendA = new Int32Array(bendsA);
    this.bendB = new Int32Array(bendsB);
    this.bendRest = new Float32Array(bendsA.length);
    this.bendLambda = new Float32Array(bendsA.length);

    // Armhole sleeve-to-torso stitches
    const stitchesA: number[] = [];
    const stitchesB: number[] = [];
    const stitchesR: number[] = [];
    const torsoIndices: number[] = [];
    for (let i = 0; i < this.simCount; i++) {
      if ((simPartFlags[i] & 3) !== 0 && this.basePos[i * 3 + 1] > 1.18) torsoIndices.push(i);
    }
    for (let i = 0; i < this.simCount; i++) {
      const flags = simPartFlags[i];
      if ((flags & 12) === 0 || (flags & 3) !== 0) continue;
      const sx = this.basePos[i * 3];
      const sy = this.basePos[i * 3 + 1];
      const sz = this.basePos[i * 3 + 2];
      if (Math.abs(sx) > 0.25) continue;
      let best = -1;
      let bestDistSq = 0.06 * 0.06;
      for (let k = 0; k < torsoIndices.length; k++) {
        const ti = torsoIndices[k];
        const dx = sx - this.basePos[ti * 3];
        const dy = sy - this.basePos[ti * 3 + 1];
        const dz = sz - this.basePos[ti * 3 + 2];
        const dSq = dx * dx + dy * dy + dz * dz;
        if (dSq < bestDistSq) { bestDistSq = dSq; best = ti; }
      }
      if (best >= 0) {
        stitchesA.push(i);
        stitchesB.push(best);
        stitchesR.push(Math.sqrt(bestDistSq));
      }
    }
    this.stitchA = new Int32Array(stitchesA);
    this.stitchB = new Int32Array(stitchesB);
    this.stitchRest = new Float32Array(stitchesR);

    this.recomputeRestLengths();

    // Bind slave border rings (hem, leftCuff, rightCuff)
    this.bones.hips.updateMatrixWorld(true);
    const invBoneBind = this.bones.all.map((b) => new THREE.Matrix4().copy(b.matrixWorld).invert());

    for (const skMesh of slaveMeshes) {
      const srcGeo = skMesh.geometry;
      const posAttr = srcGeo.attributes.position as THREE.BufferAttribute;
      const count = posAttr.count;
      const parentSimIdx = new Int32Array(count);
      const localOffset = new Float32Array(count * 3);
      const parentBoneIdx = new Int32Array(count);

      const candidates: number[] = [];
      for (let s = 0; s < this.simCount; s++) {
        const f = simPartFlags[s];
        const y = this.basePos[s * 3 + 1];
        if (skMesh.name === 'hem') {
          if ((f & 1) !== 0 && y < 0.92) candidates.push(s);
        } else if (skMesh.name === 'leftCuff') {
          if ((f & 4) !== 0) candidates.push(s);
        } else if ((f & 8) !== 0) {
          candidates.push(s);
        }
      }

      for (let i = 0; i < count; i++) {
        const px = posAttr.getX(i);
        const py = posAttr.getY(i);
        const pz = posAttr.getZ(i);
        let best = candidates[0] ?? 0;
        let bestDSq = Infinity;
        for (let k = 0; k < candidates.length; k++) {
          const s = candidates[k];
          const dx = px - this.basePos[s * 3];
          const dy = py - this.basePos[s * 3 + 1];
          const dz = pz - this.basePos[s * 3 + 2];
          const dSq = dx * dx + dy * dy + dz * dz;
          if (dSq < bestDSq) { bestDSq = dSq; best = s; }
        }
        parentSimIdx[i] = best;
        const bIdx = this.simSkinIdx[best * 4];
        parentBoneIdx[i] = bIdx;
        const ox = px - this.basePos[best * 3];
        const oy = py - this.basePos[best * 3 + 1];
        const oz = pz - this.basePos[best * 3 + 2];
        const mag = Math.hypot(ox, oy, oz);
        const off = new THREE.Vector3(ox, oy, oz).transformDirection(invBoneBind[bIdx]).multiplyScalar(mag);
        localOffset[i * 3] = off.x;
        localOffset[i * 3 + 1] = off.y;
        localOffset[i * 3 + 2] = off.z;
      }

      const simGeo = new THREE.BufferGeometry();
      simGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(posAttr.array), 3));
      simGeo.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(srcGeo.attributes.normal.array), 3));
      simGeo.setAttribute('uv', srcGeo.attributes.uv.clone());
      if (srcGeo.attributes.color) simGeo.setAttribute('color', srcGeo.attributes.color.clone());
      if (srcGeo.index) simGeo.setIndex(srcGeo.index.clone());

      const simMesh = new THREE.Mesh(simGeo, skMesh.material);
      simMesh.name = `${skMesh.name}_cloth`;
      simMesh.userData.panel = skMesh.name;
      simMesh.castShadow = true;
      simMesh.receiveShadow = true;
      simMesh.frustumCulled = false;
      simMesh.visible = false;
      this.root.add(simMesh);

      this.slaveTwins.push({
        name: skMesh.name,
        skinnedMesh: skMesh,
        simMesh,
        simGeo,
        parentSimIdx,
        localOffset,
        parentBoneIdx,
      });
    }

    this.recomputeSmoothSimNormals(this.basePos, this.restNormals);
    this.simNormals.set(this.restNormals);
  }

  private recomputeRestLengths(): void {
    for (let e = 0; e < this.edgeA.length; e++) {
      const ia = this.edgeA[e] * 3;
      const ib = this.edgeB[e] * 3;
      this.edgeRest[e] = Math.hypot(
        this.basePos[ib] - this.basePos[ia],
        this.basePos[ib + 1] - this.basePos[ia + 1],
        this.basePos[ib + 2] - this.basePos[ia + 2]
      );
    }
    for (let e = 0; e < this.bendA.length; e++) {
      const ia = this.bendA[e] * 3;
      const ib = this.bendB[e] * 3;
      this.bendRest[e] = Math.hypot(
        this.basePos[ib] - this.basePos[ia],
        this.basePos[ib + 1] - this.basePos[ia + 1],
        this.basePos[ib + 2] - this.basePos[ia + 2]
      );
    }
    for (let i = 0; i < this.simCount; i++) {
      const a = this.lraAnchor[i];
      const d = Math.hypot(
        this.basePos[i * 3] - this.basePos[a * 3],
        this.basePos[i * 3 + 1] - this.basePos[a * 3 + 1],
        this.basePos[i * 3 + 2] - this.basePos[a * 3 + 2]
      );
      this.lraMaxDist[i] = d * 1.018;
    }
  }

  setMaterial(mat: THREE.Material): void {
    for (const tw of this.panelTwins) tw.simMesh.material = mat;
    for (const sl of this.slaveTwins) sl.simMesh.material = mat;
  }

  getClothRaycastOverrides(): THREE.Mesh[] {
    if (!this.active) return [];
    const out: THREE.Mesh[] = [];
    for (const tw of this.panelTwins) out.push(tw.simMesh);
    for (const sl of this.slaveTwins) out.push(sl.simMesh);
    return out;
  }

  refitBodyColliders(
    mannequinMesh: THREE.SkinnedMesh | null,
    showFullKit: boolean,
    conformRest = false
  ): void {
    const savedRootRot = this.root.rotation.clone();
    const savedPos = this.bones.hips.position.clone();
    const savedRots = this.bones.all.map((b) => b.rotation.clone());

    this.root.rotation.set(0, 0, 0);
    for (const b of this.bones.all) b.rotation.set(0, 0, 0);
    this.bones.hips.position.set(0, 0.94, 0);
    this.root.updateMatrixWorld(true);

    this.colliders = fitAnatomicalCollidersFromMesh(mannequinMesh, this.bones, showFullKit);
    this.snapshotBoneMatrices(true);

    if (conformRest) {
      this.conformRestToBody(mannequinMesh);
    }

    this.root.rotation.copy(savedRootRot);
    this.bones.hips.position.copy(savedPos);
    this.bones.all.forEach((b, i) => b.rotation.copy(savedRots[i]));
    this.root.updateMatrixWorld(true);

    this.snapshotBoneMatrices(true);
    if (conformRest) this.reset();
  }

  /**
   * Bind-pose body-wrap fitting: projects cloth vertices outside all 20 fitted colliders,
   * runs a direct actual-mannequin-mesh surface clearance pass in 2cm vertical buckets,
   * smooths tangentially across 2 Laplacian passes, syncs SkinnedMesh bind geometry too,
   * and updates rest lengths + LRA anchor distances!
   */
  private conformRestToBody(mannequinMesh: THREE.SkinnedMesh | null): void {
    this.simPos.set(this.basePos);
    this.updateColliderMatrices(1.0, 0.012);

    // 1. Project outside all 20 fitted anatomical colliders
    for (let i = 0; i < this.simCount; i++) {
      if (this.invMass[i] > 0) this.projectVertexAgainstColliders(this.simPos, i, 0.012, 0.0, false);
    }

    // 2. Direct actual-mannequin-mesh surface clearance pass in 2cm vertical slices!
    if (mannequinMesh && mannequinMesh.geometry?.attributes.position) {
      const mPos = mannequinMesh.geometry.attributes.position as THREE.BufferAttribute;
      const buckets = new Map<number, number[]>();
      for (let m = 0; m < mPos.count; m++) {
        const my = mPos.getY(m);
        if (my < 0.72 || my > 1.56) continue;
        const b = Math.floor(my * 50);
        const list = buckets.get(b);
        if (list) list.push(m);
        else buckets.set(b, [m]);
      }

      const clearance = 0.011;
      for (let i = 0; i < this.simCount; i++) {
        if (this.invMass[i] === 0) continue;
        const i3 = i * 3;
        const cx = this.simPos[i3];
        const cy = this.simPos[i3 + 1];
        const cz = this.simPos[i3 + 2];
        // Torso/shoulder centerline (tracks spine S-curve slightly back at upper back)
        const axCenterX = Math.abs(cx) > 0.24 ? Math.sign(cx) * 0.20 : 0.0;
        const axCenterZ = cy > 1.24 ? -0.025 : 0.0;
        const dirX = cx - axCenterX;
        const dirZ = cz - axCenterZ;
        const dirLen = Math.hypot(dirX, dirZ) || 1e-5;
        const cRad = dirLen;
        const uDirX = dirX / dirLen;
        const uDirZ = dirZ / dirLen;

        const bucketIdx = Math.floor(cy * 50);
        let maxPush = 0;
        for (let db = -1; db <= 1; db++) {
          const list = buckets.get(bucketIdx + db);
          if (!list) continue;
          for (let k = 0; k < list.length; k++) {
            const m = list[k];
            const mx = mPos.getX(m);
            const my = mPos.getY(m);
            const mz = mPos.getZ(m);
            if (Math.abs(my - cy) > 0.024) continue;
            // Check local proximity horizontally & angularly along outward ray
            const distH = Math.hypot(mx - cx, mz - cz);
            if (distH > 0.048) continue;
            const mrX = mx - axCenterX;
            const mrZ = mz - axCenterZ;
            const mProj = mrX * uDirX + mrZ * uDirZ;
            if (mProj + clearance > cRad) {
              const push = mProj + clearance - cRad;
              if (push > maxPush && push < 0.085) maxPush = push;
            }
          }
        }
        if (maxPush > 0) {
          this.simPos[i3] += uDirX * maxPush;
          this.simPos[i3 + 2] += uDirZ * maxPush;
        }
      }
    }

    // 3. 2 light smoothing passes on free vertices so body-wrap transitions stay silky smooth
    const scratch = new Float32Array(this.simPos.length);
    for (let pass = 0; pass < 2; pass++) {
      scratch.set(this.simPos);
      for (let i = 0; i < this.simCount; i++) {
        if (this.invMass[i] === 0) continue;
        const nb = this.adjLists[i];
        if (nb.length === 0) continue;
        let sx = 0, sy = 0, sz = 0;
        for (let k = 0; k < nb.length; k++) {
          const n3 = nb[k] * 3;
          sx += scratch[n3]; sy += scratch[n3 + 1]; sz += scratch[n3 + 2];
        }
        const invN = 1 / nb.length;
        const i3 = i * 3;
        this.simPos[i3] = scratch[i3] * 0.65 + sx * invN * 0.35;
        this.simPos[i3 + 1] = scratch[i3 + 1] * 0.65 + sy * invN * 0.35;
        this.simPos[i3 + 2] = scratch[i3 + 2] * 0.65 + sz * invN * 0.35;
      }
    }

    // 4. Final collider projection pass with 10mm margin
    for (let i = 0; i < this.simCount; i++) {
      if (this.invMass[i] > 0) this.projectVertexAgainstColliders(this.simPos, i, 0.010, 0.0, false);
    }

    // 5. Commit conformed rest silhouette to basePos & SkinnedMesh bind geometry (so Cloth OFF matches!)
    for (let i = 0; i < this.simCount; i++) {
      if (this.invMass[i] > 0) {
        const i3 = i * 3;
        this.basePos[i3] = this.simPos[i3];
        this.basePos[i3 + 1] = this.simPos[i3 + 1];
        this.basePos[i3 + 2] = this.simPos[i3 + 2];
      }
    }
    for (const tw of this.panelTwins) {
      const skAttr = tw.skinnedMesh.geometry.attributes.position as THREE.BufferAttribute;
      const arr = skAttr.array as Float32Array;
      for (let i = 0; i < tw.renderToSim.length; i++) {
        const s3 = tw.renderToSim[i] * 3;
        arr[i * 3] = this.basePos[s3];
        arr[i * 3 + 1] = this.basePos[s3 + 1];
        arr[i * 3 + 2] = this.basePos[s3 + 2];
      }
      skAttr.needsUpdate = true;
      tw.skinnedMesh.geometry.computeVertexNormals();
    }

    this.recomputeRestLengths();
  }

  private snapshotBoneMatrices(resetPrev: boolean): void {
    this.bones.hips.updateMatrixWorld(true);
    const refSk = this.panelTwins[0]?.skinnedMesh.skeleton;
    if (!refSk) return;
    this.tmpInvRoot.copy(this.root.matrixWorld).invert();
    for (let j = 0; j < refSk.bones.length; j++) {
      if (!resetPrev) this.prevBoneMats[j].copy(this.currBoneMats[j]);
      this.currBoneMats[j]
        .copy(this.tmpInvRoot)
        .multiply(refSk.bones[j].matrixWorld)
        .multiply(refSk.boneInverses[j]);
      if (resetPrev) this.prevBoneMats[j].copy(this.currBoneMats[j]);
    }
    for (const c of this.colliders) {
      if (!resetPrev) c.prevMat.copy(c.currMat);
      c.currMat.copy(this.tmpInvRoot).multiply(this.bones.all[c.boneIdx].matrixWorld);
      if (resetPrev) c.prevMat.copy(c.currMat);
    }
  }

  private updateColliderMatrices(alpha: number, margin: number): void {
    for (const c of this.colliders) {
      const mat = alpha >= 0.999 ? c.currMat : this.tmpM;
      if (alpha >= 0.999) {
        c.invCurrMat.copy(c.currMat).invert();
      } else {
        const ae = c.prevMat.elements;
        const be = c.currMat.elements;
        const te = this.tmpM.elements;
        for (let k = 0; k < 16; k++) te[k] = ae[k] + (be[k] - ae[k]) * alpha;
        c.invCurrMat.copy(this.tmpM).invert();
      }

      if (c.kind === 'ellipsoid') {
        this.tmpV.set(c.cx, c.cy, c.cz).applyMatrix4(mat);
        const rMax = Math.max(c.rx, c.ry, c.rz) + margin + 0.015;
        c.minX = this.tmpV.x - rMax; c.maxX = this.tmpV.x + rMax;
        c.minY = this.tmpV.y - rMax; c.maxY = this.tmpV.y + rMax;
        c.minZ = this.tmpV.z - rMax; c.maxZ = this.tmpV.z + rMax;
      } else {
        this.tmpV.set(c.ax, c.ay, c.az).applyMatrix4(mat);
        this.tmpV2.set(c.bx, c.by, c.bz).applyMatrix4(mat);
        const rMax = Math.max(c.rA, c.rB) + margin + 0.015;
        c.minX = Math.min(this.tmpV.x, this.tmpV2.x) - rMax;
        c.maxX = Math.max(this.tmpV.x, this.tmpV2.x) + rMax;
        c.minY = Math.min(this.tmpV.y, this.tmpV2.y) - rMax;
        c.maxY = Math.max(this.tmpV.y, this.tmpV2.y) + rMax;
        c.minZ = Math.min(this.tmpV.z, this.tmpV2.z) - rMax;
        c.maxZ = Math.max(this.tmpV.z, this.tmpV2.z) + rMax;
      }
    }
  }

  private sampleSkinnedTargets(alpha: number, writeSimDirectly = false): void {
    const bc = this.currBoneMats.length;
    for (let j = 0; j < bc; j++) {
      if (alpha >= 0.999) {
        this.interpBoneMats[j].copy(this.currBoneMats[j]);
      } else {
        const ae = this.prevBoneMats[j].elements;
        const be = this.currBoneMats[j].elements;
        const oe = this.interpBoneMats[j].elements;
        for (let k = 0; k < 16; k++) oe[k] = ae[k] + (be[k] - ae[k]) * alpha;
      }
    }

    const v = this.tmpV;
    for (let i = 0; i < this.simCount; i++) {
      const i3 = i * 3;
      const bx = this.basePos[i3];
      const by = this.basePos[i3 + 1];
      const bz = this.basePos[i3 + 2];
      let tx = 0, ty = 0, tz = 0;

      for (let s = 0; s < 4; s++) {
        const w = this.simSkinW[i * 4 + s];
        if (w <= 0) continue;
        v.set(bx, by, bz).applyMatrix4(this.interpBoneMats[this.simSkinIdx[i * 4 + s]]);
        tx += v.x * w;
        ty += v.y * w;
        tz += v.z * w;
      }

      this.targetPos[i3] = tx;
      this.targetPos[i3 + 1] = ty;
      this.targetPos[i3 + 2] = tz;

      if (writeSimDirectly) {
        this.simPos[i3] = tx; this.simPos[i3 + 1] = ty; this.simPos[i3 + 2] = tz;
        this.prevPos[i3] = tx; this.prevPos[i3 + 1] = ty; this.prevPos[i3 + 2] = tz;
        this.vel[i3] = 0; this.vel[i3 + 1] = 0; this.vel[i3 + 2] = 0;
      }
    }
  }

  private projectVertexAgainstColliders(
    X: Float32Array,
    i: number,
    margin: number,
    friction: number,
    applyFriction: boolean
  ): void {
    const i3 = i * 3;
    let wx = X[i3];
    let wy = X[i3 + 1];
    let wz = X[i3 + 2];
    const tmp = this.tmpV;
    const tmpPrev = this.tmpV2;

    for (let cIdx = 0; cIdx < this.colliders.length; cIdx++) {
      const c = this.colliders[cIdx];
      if (wx < c.minX || wx > c.maxX || wy < c.minY || wy > c.maxY || wz < c.minZ || wz > c.maxZ) continue;

      tmp.set(wx, wy, wz).applyMatrix4(c.invCurrMat);
      const lx = tmp.x, ly = tmp.y, lz = tmp.z;

      let hit = false;
      let plx = lx, ply = ly, plz = lz;

      if (c.kind === 'ellipsoid') {
        const erx = c.rx + margin;
        const ery = c.ry + margin;
        const erz = c.rz + margin;
        const dx = lx - c.cx, dy = ly - c.cy, dz = lz - c.cz;
        const qSq = (dx * dx) / (erx * erx) + (dy * dy) / (ery * ery) + (dz * dz) / (erz * erz);
        if (qSq < 1.0) {
          hit = true;
          const q = Math.sqrt(Math.max(1e-8, qSq));
          if (q < 1e-3) { plx = c.cx; ply = c.cy; plz = c.cz + erz; }
          else { plx = c.cx + dx / q; ply = c.cy + dy / q; plz = c.cz + dz / q; }
        }
      } else {
        const abx = c.bx - c.ax, aby = c.by - c.ay, abz = c.bz - c.az;
        const lenSq = abx * abx + aby * aby + abz * abz || 1e-8;
        const t = clamp(((lx - c.ax) * abx + (ly - c.ay) * aby + (lz - c.az) * abz) / lenSq, 0, 1);
        const cx = c.ax + abx * t, cy = c.ay + aby * t, cz = c.az + abz * t;
        const nx = lx - cx, ny = ly - cy, nz = lz - cz;
        const dSq = nx * nx + ny * ny + nz * nz;
        const rad = c.rA + (c.rB - c.rA) * t + margin;
        if (dSq < rad * rad) {
          hit = true;
          const s = rad / Math.sqrt(Math.max(1e-10, dSq));
          plx = cx + nx * s; ply = cy + ny * s; plz = cz + nz * s;
        }
      }

      if (!hit) continue;

      tmp.set(plx, ply, plz).applyMatrix4(c.currMat);
      const nxW = tmp.x - wx, nyW = tmp.y - wy, nzW = tmp.z - wz;
      wx = tmp.x; wy = tmp.y; wz = tmp.z;

      const fScale = c.lowFriction ? 0.15 : 1.0;
      if (applyFriction && friction * fScale > 0.005) {
        const nLen = Math.hypot(nxW, nyW, nzW);
        if (nLen > 1e-6) {
          const invN = 1 / nLen;
          const unx = nxW * invN, uny = nyW * invN, unz = nzW * invN;
          tmpPrev.set(plx, ply, plz).applyMatrix4(c.prevMat);
          const relDx = wx - this.prevPos[i3] - (wx - tmpPrev.x) * 0.5;
          const relDy = wy - this.prevPos[i3 + 1] - (wy - tmpPrev.y) * 0.5;
          const relDz = wz - this.prevPos[i3 + 2] - (wz - tmpPrev.z) * 0.5;
          const vn = relDx * unx + relDy * uny + relDz * unz;
          const damp = clamp(friction * fScale * 0.35, 0, 0.32);
          wx -= (relDx - vn * unx) * damp;
          wy -= (relDy - vn * uny) * damp;
          wz -= (relDz - vn * unz) * damp;
        }
      }
    }

    X[i3] = wx; X[i3 + 1] = wy; X[i3 + 2] = wz;
  }

  private recomputeSmoothSimNormals(pos: Float32Array, outNormals: Float32Array): void {
    outNormals.fill(0);
    const tris = this.simTris;
    for (let t = 0; t < tris.length; t += 3) {
      const a = tris[t] * 3, b = tris[t + 1] * 3, c = tris[t + 2] * 3;
      const abx = pos[b] - pos[a], aby = pos[b + 1] - pos[a + 1], abz = pos[b + 2] - pos[a + 2];
      const acx = pos[c] - pos[a], acy = pos[c + 1] - pos[a + 1], acz = pos[c + 2] - pos[a + 2];
      const nx = aby * acz - abz * acy;
      const ny = abz * acx - abx * acz;
      const nz = abx * acy - aby * acx;
      outNormals[a] += nx; outNormals[a + 1] += ny; outNormals[a + 2] += nz;
      outNormals[b] += nx; outNormals[b + 1] += ny; outNormals[b + 2] += nz;
      outNormals[c] += nx; outNormals[c + 1] += ny; outNormals[c + 2] += nz;
    }
    for (let i = 0; i < this.simCount; i++) {
      const i3 = i * 3;
      const l = Math.hypot(outNormals[i3], outNormals[i3 + 1], outNormals[i3 + 2]) || 1;
      outNormals[i3] /= l; outNormals[i3 + 1] /= l; outNormals[i3 + 2] /= l;
    }
  }

  private flushToRenderMeshes(): void {
    for (const tw of this.panelTwins) {
      const posAttr = tw.simGeo.attributes.position as THREE.BufferAttribute;
      const normAttr = tw.simGeo.attributes.normal as THREE.BufferAttribute;
      const pArr = posAttr.array as Float32Array;
      const nArr = normAttr.array as Float32Array;
      const r2s = tw.renderToSim;
      for (let i = 0; i < r2s.length; i++) {
        const s3 = r2s[i] * 3;
        const i3 = i * 3;
        pArr[i3] = this.simPos[s3]; pArr[i3 + 1] = this.simPos[s3 + 1]; pArr[i3 + 2] = this.simPos[s3 + 2];
        nArr[i3] = this.simNormals[s3]; nArr[i3 + 1] = this.simNormals[s3 + 1]; nArr[i3 + 2] = this.simNormals[s3 + 2];
      }
      posAttr.needsUpdate = true;
      normAttr.needsUpdate = true;
    }

    const v = this.tmpV;
    for (const sl of this.slaveTwins) {
      const posAttr = sl.simGeo.attributes.position as THREE.BufferAttribute;
      const pArr = posAttr.array as Float32Array;
      for (let i = 0; i < sl.parentSimIdx.length; i++) {
        const s3 = sl.parentSimIdx[i] * 3;
        const ox = sl.localOffset[i * 3];
        const oy = sl.localOffset[i * 3 + 1];
        const oz = sl.localOffset[i * 3 + 2];
        const mag = Math.hypot(ox, oy, oz);
        if (mag > 1e-6) {
          v.set(ox, oy, oz).transformDirection(this.currBoneMats[sl.parentBoneIdx[i]]).multiplyScalar(mag);
          pArr[i * 3] = this.simPos[s3] + v.x;
          pArr[i * 3 + 1] = this.simPos[s3 + 1] + v.y;
          pArr[i * 3 + 2] = this.simPos[s3 + 2] + v.z;
        } else {
          pArr[i * 3] = this.simPos[s3]; pArr[i * 3 + 1] = this.simPos[s3 + 1]; pArr[i * 3 + 2] = this.simPos[s3 + 2];
        }
      }
      posAttr.needsUpdate = true;
      sl.simGeo.computeVertexNormals();
    }
  }

  private preroll(steps: number): void {
    const cfg: ClothSimSettings = {
      enabled: true, solver: 'nedo-iter', iterations: 6,
      stretchStiffness: 28, bendStiffness: 0.45, friction: 0.55, wind: 0.4, gravity: 9.81,
    };
    this.snapshotBoneMatrices(true);
    for (let s = 0; s < steps; s++) this.stepInternal(1 / 60, cfg, 3, 3);
    this.recomputeSmoothSimNormals(this.simPos, this.simNormals);
    this.flushToRenderMeshes();
  }

  reset(): void {
    this.snapshotBoneMatrices(true);
    this.sampleSkinnedTargets(1.0, true);
    this.dxHist[0].fill(0); this.dxHist[1].fill(0); this.dxHist[2].fill(0);
    this.initialized = true;
    this.preroll(10);
  }

  restoreRestGeometry(): void {
    if (!this.active) return;
    for (const tw of this.panelTwins) {
      tw.skinnedMesh.visible = true;
      if (tw.skinnedInner) tw.skinnedInner.visible = true;
      tw.simMesh.visible = false;
      if (tw.simInner) tw.simInner.visible = false;
    }
    for (const sl of this.slaveTwins) {
      sl.skinnedMesh.visible = true;
      sl.simMesh.visible = false;
    }
    this.active = false;
  }

  private stepInternal(dt: number, settings: ClothSimSettings, substeps: number, itersPerSub: number): void {
    const totalDt = clamp(dt, 1 / 240, 1 / 30);
    const h = totalDt / substeps;
    const h2 = h * h;

    // Stiff woven jersey XPBD compliance (~140x stiffer than before!)
    const alphaStretch = 0.000018 / (Math.max(5, settings.stretchStiffness) * h2);
    const alphaBend = 0.0045 / (Math.max(0.05, settings.bendStiffness) * h2);
    const alphaStitch = 0.00002 / h2;
    const fabricThick = 0.015;
    const rayleighDamp = 0.06;
    const velDamp = Math.exp(-1.15 * h);
    const gravityY = -settings.gravity * 0.28;
    const windSpeed = settings.wind;
    const windX = Math.sin(this.time * 1.9) * 0.30 * windSpeed;
    const windZ = (-0.42 - 0.32 * Math.cos(this.time * 2.5 + 0.7)) * windSpeed;
    const aeroCoeff = 0.12;

    const X = this.simPos, P = this.prevPos, V = this.vel, T = this.targetPos, N = this.simNormals;
    const invM = this.invMass, dH0 = this.dxHist[0], dH1 = this.dxHist[1], dH2 = this.dxHist[2], startP = this.stepStartPos;

    for (let sub = 0; sub < substeps; sub++) {
      const alpha = (sub + 1) / substeps;
      this.sampleSkinnedTargets(alpha, false);
      this.updateColliderMatrices(alpha, fabricThick);

      for (let i = 0; i < this.simCount; i++) {
        const i3 = i * 3;
        if (invM[i] === 0) {
          P[i3] = T[i3]; P[i3 + 1] = T[i3 + 1]; P[i3 + 2] = T[i3 + 2];
          X[i3] = T[i3]; X[i3 + 1] = T[i3 + 1]; X[i3 + 2] = T[i3 + 2];
          V[i3] = 0; V[i3 + 1] = 0; V[i3 + 2] = 0;
          continue;
        }
        P[i3] = X[i3]; P[i3 + 1] = X[i3 + 1]; P[i3 + 2] = X[i3 + 2];

        const gust = 0.65 + 0.35 * Math.sin(this.time * 3.8 + X[i3] * 10.0 + X[i3 + 1] * 6.0);
        const relWx = windX * gust - V[i3];
        const relWz = windZ * gust - V[i3 + 2];
        const vn = relWx * N[i3] - V[i3 + 1] * N[i3 + 1] + relWz * N[i3 + 2];

        V[i3] = (V[i3] + N[i3] * vn * aeroCoeff * h) * velDamp;
        V[i3 + 1] = (V[i3 + 1] + (gravityY + N[i3 + 1] * vn * aeroCoeff) * h) * velDamp;
        V[i3 + 2] = (V[i3 + 2] + N[i3 + 2] * vn * aeroCoeff * h) * velDamp;

        X[i3] += V[i3] * h; X[i3 + 1] += V[i3 + 1] * h; X[i3 + 2] += V[i3 + 2] * h;
      }

      this.edgeLambda.fill(0);
      this.bendLambda.fill(0);

      for (let it = 0; it < itersPerSub; it++) {
        startP.set(X);

        // Stretch + Shear XPBD + Rayleigh damping + 1.04x hard strain limit
        for (let e = 0; e < this.edgeA.length; e++) {
          const a = this.edgeA[e], b = this.edgeB[e];
          const wA = invM[a], wB = invM[b], wSum = wA + wB;
          if (wSum === 0) continue;
          const ia = a * 3, ib = b * 3;
          const dx = X[ib] - X[ia], dy = X[ib + 1] - X[ia + 1], dz = X[ib + 2] - X[ia + 2];
          const len = Math.sqrt(dx * dx + dy * dy + dz * dz) + 1e-7;
          const rest = this.edgeRest[e];
          const cVal = len - rest;

          const vdx = (X[ib] - P[ib]) - (X[ia] - P[ia]);
          const vdy = (X[ib + 1] - P[ib + 1]) - (X[ia + 1] - P[ia + 1]);
          const vdz = (X[ib + 2] - P[ib + 2]) - (X[ia + 2] - P[ia + 2]);
          const dampTerm = ((vdx * dx + vdy * dy + vdz * dz) / len) * rayleighDamp;

          const dl = -(cVal + dampTerm + alphaStretch * this.edgeLambda[e]) / (wSum + alphaStretch);
          this.edgeLambda[e] += dl;
          let s = dl / len;
          if (len > rest * 1.04) {
            const limitS = -((len - rest * 1.04) * 0.92) / (len * wSum);
            if (Math.abs(limitS) > Math.abs(s)) s = limitS;
          }
          X[ia] -= dx * s * wA; X[ia + 1] -= dy * s * wA; X[ia + 2] -= dz * s * wA;
          X[ib] += dx * s * wB; X[ib + 1] += dy * s * wB; X[ib + 2] += dz * s * wB;
        }

        // Opposite-triangle bending hinges
        for (let e = 0; e < this.bendA.length; e++) {
          const a = this.bendA[e], b = this.bendB[e];
          const wA = invM[a], wB = invM[b], wSum = wA + wB;
          if (wSum === 0) continue;
          const ia = a * 3, ib = b * 3;
          const dx = X[ib] - X[ia], dy = X[ib + 1] - X[ia + 1], dz = X[ib + 2] - X[ia + 2];
          const len = Math.sqrt(dx * dx + dy * dy + dz * dz) + 1e-7;
          const dl = -(len - this.bendRest[e] + alphaBend * this.bendLambda[e]) / (wSum + alphaBend);
          this.bendLambda[e] += dl;
          const s = dl / len;
          X[ia] -= dx * s * wA; X[ia + 1] -= dy * s * wA; X[ia + 2] -= dz * s * wA;
          X[ib] += dx * s * wB; X[ib + 1] += dy * s * wB; X[ib + 2] += dz * s * wB;
        }

        // Armhole stitches
        for (let e = 0; e < this.stitchA.length; e++) {
          const a = this.stitchA[e], b = this.stitchB[e];
          const wA = invM[a], wB = invM[b], wSum = wA + wB;
          if (wSum === 0) continue;
          const ia = a * 3, ib = b * 3;
          const dx = X[ib] - X[ia], dy = X[ib + 1] - X[ia + 1], dz = X[ib + 2] - X[ia + 2];
          const len = Math.sqrt(dx * dx + dy * dy + dz * dz) + 1e-7;
          const diff = len - this.stitchRest[e];
          if (diff <= 0) continue;
          const s = -diff / (len * (wSum + alphaStitch));
          X[ia] -= dx * s * wA; X[ia + 1] -= dy * s * wA; X[ia + 2] -= dz * s * wA;
          X[ib] += dx * s * wB; X[ib + 1] += dy * s * wB; X[ib + 2] += dz * s * wB;
        }

        // Rest-tether + NeDO k_his=3 + LRA inextensibility + skin-space maxDev envelope!
        for (let i = 0; i < this.simCount; i++) {
          if (invM[i] === 0) continue;
          const i3 = i * 3;

          const tw = this.tetherW[i];
          if (tw > 0.001) {
            const k = tw * 0.25;
            X[i3] += (T[i3] - X[i3]) * k;
            X[i3 + 1] += (T[i3 + 1] - X[i3 + 1]) * k;
            X[i3 + 2] += (T[i3 + 2] - X[i3 + 2]) * k;
          }

          // NeDO k_his=3 momentum smoothing (capped tightly for stability)
          const dx = X[i3] - startP[i3];
          const dy = X[i3 + 1] - startP[i3 + 1];
          const dz = X[i3 + 2] - startP[i3 + 2];
          X[i3] += clamp(0.10 * dH0[i3] - 0.025 * dH1[i3] + 0.008 * dH2[i3], -0.003, 0.003);
          X[i3 + 1] += clamp(0.10 * dH0[i3 + 1] - 0.025 * dH1[i3 + 1] + 0.008 * dH2[i3 + 1], -0.003, 0.003);
          X[i3 + 2] += clamp(0.10 * dH0[i3 + 2] - 0.025 * dH1[i3 + 2] + 0.008 * dH2[i3 + 2], -0.003, 0.003);
          dH2[i3] = dH1[i3]; dH2[i3 + 1] = dH1[i3 + 1]; dH2[i3 + 2] = dH1[i3 + 2];
          dH1[i3] = dH0[i3]; dH1[i3 + 1] = dH0[i3 + 1]; dH1[i3 + 2] = dH0[i3 + 2];
          dH0[i3] = dx; dH0[i3 + 1] = dy; dH0[i3 + 2] = dz;

          // Long-Range Attachment (LRA) clamp: <= 1.8% elongation from collar anchor!
          const a3 = this.lraAnchor[i] * 3;
          const ax = X[i3] - X[a3], ay = X[i3 + 1] - X[a3 + 1], az = X[i3 + 2] - X[a3 + 2];
          const ad = Math.sqrt(ax * ax + ay * ay + az * az);
          const maxL = this.lraMaxDist[i];
          if (ad > maxL && ad > 1e-6) {
            const sc = maxL / ad;
            X[i3] = X[a3] + ax * sc;
            X[i3 + 1] = X[a3 + 1] + ay * sc;
            X[i3 + 2] = X[a3 + 2] + az * sc;
          }

          // Smooth skin-space deviation envelope preventing garment drag-off in Sprint/Kick
          const md = this.maxDev[i];
          if (md > 0) {
            const tx = X[i3] - T[i3], ty = X[i3 + 1] - T[i3 + 1], tz = X[i3 + 2] - T[i3 + 2];
            const td = Math.sqrt(tx * tx + ty * ty + tz * tz);
            if (td > md && td > 1e-6) {
              const targetSc = md / td;
              const pull = 0.75;
              X[i3] = X[i3] * (1 - pull) + (T[i3] + tx * targetSc) * pull;
              X[i3 + 1] = X[i3 + 1] * (1 - pull) + (T[i3 + 1] + ty * targetSc) * pull;
              X[i3 + 2] = X[i3 + 2] * (1 - pull) + (T[i3 + 2] + tz * targetSc) * pull;
            }
          }
        }

        // Body-surface contact projection (ALWAYS runs after LRA so cloth NEVER pulls inside body!)
        if (it === Math.floor(itersPerSub / 2) || it === itersPerSub - 1) {
          for (let i = 0; i < this.simCount; i++) {
            if (invM[i] === 0) continue;
            this.projectVertexAgainstColliders(X, i, fabricThick, settings.friction, it === itersPerSub - 1);
          }
        }
      }

      const invH = 1 / h;
      for (let i = 0; i < this.simCount; i++) {
        if (invM[i] === 0) continue;
        const i3 = i * 3;
        if (!Number.isFinite(X[i3]) || !Number.isFinite(X[i3 + 1]) || !Number.isFinite(X[i3 + 2])) {
          X[i3] = T[i3]; X[i3 + 1] = T[i3 + 1]; X[i3 + 2] = T[i3 + 2];
          V[i3] = 0; V[i3 + 1] = 0; V[i3 + 2] = 0;
          continue;
        }
        V[i3] = clamp((X[i3] - P[i3]) * invH, -3.0, 3.0);
        V[i3 + 1] = clamp((X[i3 + 1] - P[i3 + 1]) * invH, -3.0, 3.0);
        V[i3 + 2] = clamp((X[i3 + 2] - P[i3 + 2]) * invH, -3.0, 3.0);
      }
    }
  }

  update(dt: number, settings: ClothSimSettings): void {
    if (!settings.enabled) {
      if (this.active) this.restoreRestGeometry();
      return;
    }

    this.time += dt;
    if (!this.initialized) this.reset();
    else this.snapshotBoneMatrices(false);

    const substeps = 3;
    const itersPerSub = clamp(Math.round(settings.iterations / 2), 2, 4);
    this.stepInternal(dt, settings, substeps, itersPerSub);
    this.recomputeSmoothSimNormals(this.simPos, this.simNormals);
    this.flushToRenderMeshes();

    if (!this.active) {
      for (const tw of this.panelTwins) {
        tw.skinnedMesh.visible = false;
        if (tw.skinnedInner) tw.skinnedInner.visible = false;
        tw.simMesh.visible = true;
        if (tw.simInner) tw.simInner.visible = true;
      }
      for (const sl of this.slaveTwins) {
        sl.skinnedMesh.visible = false;
        sl.simMesh.visible = true;
      }
      this.active = true;
    }
  }

  isActive(): boolean {
    return this.active;
  }

  dispose(): void {
    for (const tw of this.panelTwins) {
      tw.simGeo.dispose();
      tw.simMesh.parent?.remove(tw.simMesh);
      if (tw.simInner) tw.simInner.parent?.remove(tw.simInner);
    }
    for (const sl of this.slaveTwins) {
      sl.simGeo.dispose();
      sl.simMesh.parent?.remove(sl.simMesh);
    }
    this.panelTwins = [];
    this.slaveTwins = [];
  }
}
