import * as THREE from 'three';
import { GARMENT_METRICS } from '../data/uvSpecs';
import type { ClothSimSettings, CollarStyle, GarmentType } from '../types/studio';
import type { MannequinBones } from './mannequinRig';
import {
  buildBoneFittedColliders,
  buildMannequinBodyField,
  closestPointOnTri,
  closestTriSegment,
  conformGarmentToBodyField,
  countNonManifoldEdges,
  measureClothBodyMetrics,
  updateBoneFittedCapsules,
} from './bodyField';
import type { BoneFittedCapsule, ClothBodyMetrics, ClosestTriSegmentResult } from './bodyField';
import type { NeDOWebGPUBackend } from './nedoWebGpuBridge';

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
      reason: 'WebGPU unavailable — running XPBD-NeDO CPU (analytic triangle-capsule surface contact)',
    };
  }
  try {
    const adapter = await gpu.requestAdapter();
    if (!adapter) {
      return {
        available: false,
        reason: 'No WebGPU adapter — running XPBD-NeDO CPU (analytic triangle-capsule surface contact)',
      };
    }
    const mod = await import('nedo-web-sim');
    const caps = await mod.probeCapabilities();
    if (caps && 'webgpu' in caps && caps.webgpu) {
      return { available: true, reason: 'NeDO WebGPU Active (nedo-web-sim 0.7.0, DAT + analytic surface)' };
    }
    return {
      available: false,
      reason: 'WebGPU unavailable — running XPBD-NeDO CPU (analytic triangle-capsule surface contact)',
    };
  } catch {
    return {
      available: false,
      reason: 'WebGPU unavailable — running XPBD-NeDO CPU (analytic triangle-capsule surface contact)',
    };
  }
}

interface PanelTwin {
  name: string;
  skinnedMesh: THREE.SkinnedMesh;
  simMesh: THREE.Mesh;
  simGeo: THREE.BufferGeometry;
  renderToSim: Int32Array;
}

interface SlaveRingTwin {
  name: string;
  skinnedMesh: THREE.SkinnedMesh;
  simMesh: THREE.Mesh;
  simGeo: THREE.BufferGeometry;
  parentSimIdx: Int32Array;
  restOffset: Float32Array;
  localOffset: Float32Array;
  parentBoneIdx: Int32Array;
}

interface SurfaceSlaveTwin {
  name: string;
  skinnedMesh: THREE.SkinnedMesh;
  simMesh: THREE.Mesh;
  simGeo: THREE.BufferGeometry;
  triA: Int32Array;
  triB: Int32Array;
  triC: Int32Array;
  baryU: Float32Array;
  baryV: Float32Array;
  baryW: Float32Array;
  normalHeight: Float32Array;
}

const PRIMARY_SIM_PANELS = new Set(['front', 'back', 'shoulders', 'leftSleeve', 'rightSleeve']);
const SLAVE_RING_PANELS = new Set(['hem', 'leftCuff', 'rightCuff']);
const SURFACE_SLAVE_PANELS = new Set(['placket']);
const FABRIC_THICK = 0.0075; // 7.5mm athletic clearance preventing shoulder/bicep/leg clipping

const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);
const smoothstep = (e0: number, e1: number, x: number): number => {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
};

export type ActiveClothBackend = 'nedo-webgpu' | 'xpbd-cpu';

export interface ClothDiagnostics extends ClothBodyMetrics {
  backend: ActiveClothBackend;
  simVertices: number;
  simTriangles: number;
  colliderCount: number;
}

/**
 * Watertight 2-Manifold Cloth Engine featuring:
 * - True 1:1 welded torso + shoulders + armhole + sleeves topology
 * - Real `nedo-web-sim` WebGPU neural solver when a WebGPU adapter exists
 * - Analytic triangle-vs-capsule (`closestTriSegment`) XPBD-NeDO CPU fallback
 * - `bodyField` tailored shrink-wrap + zero-intersection spawn guard
 * - Seam-locked live collar twin, barycentric surface-locked zipper/placket slave & hem/cuff rings
 */
export class NeDOClothController {
  private root: THREE.Group;
  private bones: MannequinBones;
  private garment: GarmentType;
  private collar: CollarStyle;
  private minSimY = 0.82;
  private panelTwins: PanelTwin[] = [];
  private slaveTwins: SlaveRingTwin[] = [];
  private surfaceSlaves: SurfaceSlaveTwin[] = [];
  private collarMesh: THREE.SkinnedMesh | null = null;
  private collarSimMesh: THREE.Mesh | null = null;
  private collarSimGeo: THREE.BufferGeometry | null = null;
  private collarBasePos: Float32Array | null = null;
  private collarRingAnchor: Int32Array | null = null;
  private collarRingBoneIdx: Int32Array | null = null;
  private collarLocalOffset: Float32Array | null = null;
  private collarStride = 15;
  private collarRingCount = 0;
  private collarIsOpen = false;
  private activeMannequinMesh: THREE.SkinnedMesh | null = null;

  private simCount = 0;
  private rawBasePos!: Float32Array;
  private basePos!: Float32Array;
  private simPos!: Float32Array;
  private prevPos!: Float32Array;
  private vel!: Float32Array;
  private targetPos!: Float32Array;
  private restNormals!: Float32Array;
  private simNormals!: Float32Array;
  private simPartFlags!: Uint8Array;
  private invMass!: Float32Array;
  private tetherW!: Float32Array;
  private maxDev!: Float32Array;
  private adjLists: number[][] = [];

  private lraAnchor!: Int32Array;
  private lraMaxDist!: Float32Array;

  private simSkinIdx!: Uint16Array;
  private simSkinW!: Float32Array;
  private simTris!: Uint32Array;
  private nonManifoldCount = 0;

  private edgeA!: Int32Array;
  private edgeB!: Int32Array;
  private edgeRest!: Float32Array;
  private edgeLambda!: Float32Array;

  private bendA!: Int32Array;
  private bendB!: Int32Array;
  private bendRest!: Float32Array;
  private bendLambda!: Float32Array;

  private triPushX!: Float32Array;
  private triPushY!: Float32Array;
  private triPushZ!: Float32Array;
  private triPushW!: Float32Array;

  private dxHist: [Float32Array, Float32Array, Float32Array] = [
    new Float32Array(0),
    new Float32Array(0),
    new Float32Array(0),
  ];
  private stepStartPos!: Float32Array;

  private prevBoneMats: THREE.Matrix4[] = [];
  private currBoneMats: THREE.Matrix4[] = [];
  private interpBoneMats: THREE.Matrix4[] = [];

  private pinnedIndices = new Uint32Array(0);
  private pinTargetsBuf = new Float32Array(0);
  private springIndices = new Uint32Array(0);
  private springStiffness = new Float32Array(0);
  private springTargetsBuf = new Float32Array(0);

  private capsules: BoneFittedCapsule[] = [];
  private webgpuBackend: NeDOWebGPUBackend | null = null;
  private webgpuInitPromise: Promise<boolean> | null = null;
  private activeBackend: ActiveClothBackend = 'xpbd-cpu';
  private active = false;
  private initialized = false;
  private disposed = false;
  private time = 0;

  private tmpV = new THREE.Vector3();
  private tmpV2 = new THREE.Vector3();
  private tmpInvRoot = new THREE.Matrix4();
  private triSegOut: ClosestTriSegmentResult = {
    distSq: 0, u: 0, v: 0, w: 0, tSeg: 0, dx: 0, dy: 0, dz: 0, pierced: false,
  };

  constructor(
    root: THREE.Group,
    paintableMeshes: THREE.SkinnedMesh[],
    bones: MannequinBones,
    garment: GarmentType = 'soccer-jersey',
    collar: CollarStyle = 'v-neck'
  ) {
    this.root = root;
    this.bones = bones;
    this.garment = garment;
    this.collar = collar;
    this.prevBoneMats = bones.all.map(() => new THREE.Matrix4());
    this.currBoneMats = bones.all.map(() => new THREE.Matrix4());
    this.interpBoneMats = bones.all.map(() => new THREE.Matrix4());

    this.buildUnifiedTopology(paintableMeshes);
    this.capsules = buildBoneFittedColliders(null, bones, true);
    this.snapshotBoneMatrices(true);
  }

  get simVertexCount(): number {
    return this.simCount;
  }

  get colliderCount(): number {
    return this.capsules.length;
  }

  getActiveBackend(): ActiveClothBackend {
    return this.webgpuBackend && !this.webgpuBackend.failed ? this.activeBackend : 'xpbd-cpu';
  }

  getNonManifoldEdgeCount(): number {
    return this.nonManifoldCount;
  }

  private buildUnifiedTopology(paintableMeshes: THREE.SkinnedMesh[]): void {
    const weldTol = 0.0005;
    const invCell = 1 / weldTol;
    const tolSq = weldTol * weldTol;

    const simPositionsList: number[] = [];
    const simSkinIdxList: number[] = [];
    const simSkinWList: number[] = [];
    const simPartFlagsList: number[] = [];
    const cellMap = new Map<string, number[]>();

    const primaryMeshes = paintableMeshes.filter((m) => PRIMARY_SIM_PANELS.has(m.name));
    const slaveMeshes = paintableMeshes.filter((m) => SLAVE_RING_PANELS.has(m.name));
    const collarMesh = paintableMeshes.find((m) => m.name === 'collar') ?? null;
    this.collarMesh = collarMesh;
    const collarPos = collarMesh?.geometry.attributes.position as THREE.BufferAttribute | undefined;
    if (collarPos) this.collarBasePos = new Float32Array(collarPos.array);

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
                simPartFlagsList[id] |= flag;
                return id;
              }
            }
          }
        }
      }
      const newId = simPositionsList.length / 3;
      simPositionsList.push(x, y, z);
      simPartFlagsList.push(flag);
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

      this.panelTwins.push({
        name: skMesh.name,
        skinnedMesh: skMesh,
        simMesh,
        simGeo,
        renderToSim,
      });
    }

    this.simCount = simPositionsList.length / 3;
    this.basePos = new Float32Array(simPositionsList);
    this.rawBasePos = new Float32Array(simPositionsList);
    this.simPos = new Float32Array(simPositionsList);
    this.prevPos = new Float32Array(simPositionsList);
    this.vel = new Float32Array(this.simCount * 3);
    this.targetPos = new Float32Array(simPositionsList);
    this.restNormals = new Float32Array(this.simCount * 3);
    this.simNormals = new Float32Array(this.simCount * 3);
    this.simPartFlags = new Uint8Array(simPartFlagsList);
    this.invMass = new Float32Array(this.simCount);
    this.tetherW = new Float32Array(this.simCount);
    this.maxDev = new Float32Array(this.simCount);
    this.lraAnchor = new Int32Array(this.simCount);
    this.lraMaxDist = new Float32Array(this.simCount);
    this.simSkinIdx = new Uint16Array(simSkinIdxList);
    this.simSkinW = new Float32Array(simSkinWList);
    this.simTris = new Uint32Array(simTriList);
    this.nonManifoldCount = countNonManifoldEdges(this.simTris);
    this.dxHist = [
      new Float32Array(this.simCount * 3),
      new Float32Array(this.simCount * 3),
      new Float32Array(this.simCount * 3),
    ];
    this.stepStartPos = new Float32Array(this.simCount * 3);
    this.triPushX = new Float32Array(this.simCount);
    this.triPushY = new Float32Array(this.simCount);
    this.triPushZ = new Float32Array(this.simCount);
    this.triPushW = new Float32Array(this.simCount);

    // Compute vertical garment span dynamically (supports tees, midis, gamis, robes & ballgowns!)
    const metrics = GARMENT_METRICS[this.garment];
    let minSimY = Infinity;
    let maxSimY = -Infinity;
    for (let i = 0; i < this.simCount; i++) {
      const y = this.basePos[i * 3 + 1];
      if (y < minSimY) minSimY = y;
      if (y > maxSimY) maxSimY = y;
    }
    if (!Number.isFinite(minSimY)) { minSimY = 0.82; maxSimY = 1.50; }
    this.minSimY = minSimY;
    const spanY = Math.max(0.25, maxSimY - minSimY);

    // Pin ONLY the inner neckline rim (`nearCollar`); graded AnimDrive springs keep shoulders seated
    const anchors: number[] = [];
    const springIdxList: number[] = [];
    const springKList: number[] = [];

    for (let i = 0; i < this.simCount; i++) {
      const x = this.basePos[i * 3];
      const y = this.basePos[i * 3 + 1];
      const z = this.basePos[i * 3 + 2];
      const flags = this.simPartFlags[i];

      let nearCollar = false;
      if (collarPos && y > 1.24) {
        const stride = this.collarStride;
        const rings = Math.floor(collarPos.count / stride);
        for (let r = 0; r < rings; r++) {
          for (const jOff of [0, stride - 1]) {
            const k = r * stride + jOff;
            const dx = x - collarPos.getX(k);
            const dy = y - collarPos.getY(k);
            const dz = z - collarPos.getZ(k);
            if (dx * dx + dy * dy + dz * dz < 0.022 * 0.022) {
              nearCollar = true;
              break;
            }
          }
          if (nearCollar) break;
        }
      }

      const yNorm = clamp((y - minSimY) / spanY, 0, 1);
      if (nearCollar) {
        this.invMass[i] = 0.0;
        this.tetherW[i] = 1.0;
        this.maxDev[i] = 0.0;
        anchors.push(i);
      } else {
        this.invMass[i] = 1.0;
        const isSleeve = (flags & 12) !== 0;
        const isShoulder = (flags & 2) !== 0;
        if (isSleeve && (flags & 3) === 0) {
          const armFade = smoothstep(0.27, 0.175, Math.abs(x));
          this.tetherW[i] = armFade * 0.10;
          this.maxDev[i] = 0.065;
          if (armFade > 0.08) {
            springIdxList.push(i);
            springKList.push(110 * armFade);
          }
        } else if (isShoulder || y > 1.38) {
          this.tetherW[i] = 0.09;
          this.maxDev[i] = 0.048;
          springIdxList.push(i);
          springKList.push(isShoulder ? 155 : 130);
        } else if (metrics.skirtStartY !== undefined && y < metrics.skirtStartY) {
          // Generous loose drape for skirts, gamis, ballgowns & robes so legs swing freely
          const skirtFrac = smoothstep(metrics.skirtStartY, minSimY, y);
          this.tetherW[i] = 0.025 * (1 - skirtFrac);
          this.maxDev[i] = 0.10 + skirtFrac * 0.42;
        } else {
          const torsoFade = smoothstep(0.45, 0.88, yNorm);
          this.tetherW[i] = torsoFade * 0.14;
          this.maxDev[i] = 0.056 - 0.022 * smoothstep(0.18, 0.72, yNorm);
          if (torsoFade > 0.08) {
            springIdxList.push(i);
            springKList.push(135 * torsoFade);
          }
        }
      }
    }

    if (anchors.length === 0) anchors.push(0);
    this.pinnedIndices = new Uint32Array(anchors);
    this.pinTargetsBuf = new Float32Array(anchors.length * 3);
    this.springIndices = new Uint32Array(springIdxList);
    this.springStiffness = new Float32Array(springKList);
    this.springTargetsBuf = new Float32Array(springIdxList.length * 3);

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
      const lraSlack = metrics.skirtStartY !== undefined && iy < metrics.skirtStartY ? 1.12 : 1.018;
      this.lraMaxDist[i] = Math.sqrt(bestDSq) * lraSlack;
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

    this.recomputeRestLengths();
    this.recomputeSmoothSimNormals(this.basePos, this.restNormals);
    this.simNormals.set(this.restNormals);

    // Bind slave border rings (hem, leftCuff, rightCuff)
    this.bones.hips.updateMatrixWorld(true);
    const invBoneBind = this.bones.all.map((b) => new THREE.Matrix4().copy(b.matrixWorld).invert());

    for (const skMesh of slaveMeshes) {
      const srcGeo = skMesh.geometry;
      const posAttr = srcGeo.attributes.position as THREE.BufferAttribute;
      const count = posAttr.count;
      const parentSimIdx = new Int32Array(count);
      const restOffset = new Float32Array(count * 3);
      const localOffset = new Float32Array(count * 3);
      const parentBoneIdx = new Int32Array(count);

      const candidates: number[] = [];
      for (let s = 0; s < this.simCount; s++) {
        const f = this.simPartFlags[s];
        const y = this.basePos[s * 3 + 1];
        if (skMesh.name === 'collar') {
          if (this.invMass[s] === 0) candidates.push(s);
        } else if (skMesh.name === 'hem') {
          if ((f & 1) !== 0 && y < this.minSimY + 0.06) candidates.push(s);
        } else if (skMesh.name === 'leftCuff') {
          if ((f & 4) !== 0) candidates.push(s);
        } else {
          if ((f & 8) !== 0) candidates.push(s);
        }
      }
      if (candidates.length === 0) candidates.push(0);

      for (let i = 0; i < count; i++) {
        const px = posAttr.getX(i);
        const py = posAttr.getY(i);
        const pz = posAttr.getZ(i);
        let best = candidates[0];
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
        restOffset[i * 3] = ox;
        restOffset[i * 3 + 1] = oy;
        restOffset[i * 3 + 2] = oz;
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
        restOffset,
        localOffset,
        parentBoneIdx,
      });
    }

    // Bind barycentric surface-locked slaves (zipper / placket) to live front-center cloth triangles
    const surfaceMeshes = paintableMeshes.filter((m) => SURFACE_SLAVE_PANELS.has(m.name));
    if (surfaceMeshes.length > 0) {
      const frontTris: number[] = [];
      for (let t = 0; t < this.simTris.length; t += 3) {
        const ta = this.simTris[t];
        const tb = this.simTris[t + 1];
        const tc = this.simTris[t + 2];
        const f = this.simPartFlags[ta] | this.simPartFlags[tb] | this.simPartFlags[tc];
        if ((f & 1) === 0) continue;
        const avgX = (this.basePos[ta * 3] + this.basePos[tb * 3] + this.basePos[tc * 3]) / 3;
        const avgZ = (this.basePos[ta * 3 + 2] + this.basePos[tb * 3 + 2] + this.basePos[tc * 3 + 2]) / 3;
        if (avgZ > -0.02 && Math.abs(avgX) < 0.09) frontTris.push(t);
      }

      for (const skMesh of surfaceMeshes) {
        const srcGeo = skMesh.geometry;
        const posAttr = srcGeo.attributes.position as THREE.BufferAttribute;
        const count = posAttr.count;
        const triA = new Int32Array(count);
        const triB = new Int32Array(count);
        const triC = new Int32Array(count);
        const baryU = new Float32Array(count);
        const baryV = new Float32Array(count);
        const baryW = new Float32Array(count);
        const normalHeight = new Float32Array(count);

        for (let i = 0; i < count; i++) {
          const px = posAttr.getX(i);
          const py = posAttr.getY(i);
          const pz = posAttr.getZ(i);
          let bestT = frontTris[0] ?? 0;
          let bestDSq = Infinity;
          let bestU = 1, bestV = 0, bestW = 0;
          let bestCx = 0, bestCy = 0, bestCz = 0;

          for (let k = 0; k < frontTris.length; k++) {
            const t = frontTris[k];
            const ia = this.simTris[t] * 3;
            const ib = this.simTris[t + 1] * 3;
            const ic = this.simTris[t + 2] * 3;
            const [cx, cy, cz, u, v, w] = closestPointOnTri(
              px, py, pz,
              this.basePos[ia], this.basePos[ia + 1], this.basePos[ia + 2],
              this.basePos[ib], this.basePos[ib + 1], this.basePos[ib + 2],
              this.basePos[ic], this.basePos[ic + 1], this.basePos[ic + 2]
            );
            const dSq = (px - cx) ** 2 + (py - cy) ** 2 + (pz - cz) ** 2;
            if (dSq < bestDSq) {
              bestDSq = dSq;
              bestT = t;
              bestU = u; bestV = v; bestW = w;
              bestCx = cx; bestCy = cy; bestCz = cz;
            }
          }

          const a = this.simTris[bestT];
          const b = this.simTris[bestT + 1];
          const c = this.simTris[bestT + 2];
          triA[i] = a; triB[i] = b; triC[i] = c;
          baryU[i] = bestU; baryV[i] = bestV; baryW[i] = bestW;

          const a3 = a * 3, b3 = b * 3, c3 = c * 3;
          let nx = this.restNormals[a3] * bestU + this.restNormals[b3] * bestV + this.restNormals[c3] * bestW;
          let ny = this.restNormals[a3 + 1] * bestU + this.restNormals[b3 + 1] * bestV + this.restNormals[c3 + 1] * bestW;
          let nz = this.restNormals[a3 + 2] * bestU + this.restNormals[b3 + 2] * bestV + this.restNormals[c3 + 2] * bestW;
          const nl = Math.hypot(nx, ny, nz) || 1;
          nx /= nl; ny /= nl; nz /= nl;
          const proj = (px - bestCx) * nx + (py - bestCy) * ny + (pz - bestCz) * nz;
          normalHeight[i] = clamp(proj, 0.0012, 0.010);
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

        this.surfaceSlaves.push({
          name: skMesh.name,
          skinnedMesh: skMesh,
          simMesh,
          simGeo,
          triA,
          triB,
          triC,
          baryU,
          baryV,
          baryW,
          normalHeight,
        });
      }
    }

    // Bind seam-locked live collar twin so collar tracks conformed/posed pinned neckline anchors 1:1
    if (collarMesh && collarPos) {
      const stride = this.collarStride;
      const ringCount = Math.floor(collarPos.count / stride);
      this.collarRingCount = ringCount;
      if (ringCount >= 4) {
        const lastStart = (ringCount - 1) * stride;
        const dOpen = Math.hypot(
          collarPos.getX(0) - collarPos.getX(lastStart),
          collarPos.getY(0) - collarPos.getY(lastStart),
          collarPos.getZ(0) - collarPos.getZ(lastStart)
        );
        this.collarIsOpen = dOpen > 0.01;

        const ringAnchor = new Int32Array(ringCount);
        const ringBoneIdx = new Int32Array(ringCount);
        const localOffset = new Float32Array(ringCount * stride * 3);
        const anchorCandidates = this.pinnedIndices;

        for (let r = 0; r < ringCount; r++) {
          const baseV = r * stride;
          const bx = collarPos.getX(baseV);
          const by = collarPos.getY(baseV);
          const bz = collarPos.getZ(baseV);
          let bestA = anchorCandidates[0] ?? 0;
          let bestDSq = Infinity;
          for (let k = 0; k < anchorCandidates.length; k++) {
            const s = anchorCandidates[k];
            const dx = bx - this.basePos[s * 3];
            const dy = by - this.basePos[s * 3 + 1];
            const dz = bz - this.basePos[s * 3 + 2];
            const dSq = dx * dx + dy * dy + dz * dz;
            if (dSq < bestDSq) { bestDSq = dSq; bestA = s; }
          }
          ringAnchor[r] = bestA;
          const bIdx = this.simSkinIdx[bestA * 4];
          ringBoneIdx[r] = bIdx;
          const ax = this.basePos[bestA * 3];
          const ay = this.basePos[bestA * 3 + 1];
          const az = this.basePos[bestA * 3 + 2];
          for (let j = 0; j < stride; j++) {
            const vi = baseV + j;
            const ox = collarPos.getX(vi) - ax;
            const oy = collarPos.getY(vi) - ay;
            const oz = collarPos.getZ(vi) - az;
            const mag = Math.hypot(ox, oy, oz);
            if (mag > 1e-6) {
              const off = new THREE.Vector3(ox, oy, oz).transformDirection(invBoneBind[bIdx]).multiplyScalar(mag);
              localOffset[vi * 3] = off.x;
              localOffset[vi * 3 + 1] = off.y;
              localOffset[vi * 3 + 2] = off.z;
            }
          }
        }

        const cSrc = collarMesh.geometry;
        const cSimGeo = new THREE.BufferGeometry();
        cSimGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(collarPos.array), 3));
        cSimGeo.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(cSrc.attributes.normal.array), 3));
        cSimGeo.setAttribute('uv', cSrc.attributes.uv.clone());
        if (cSrc.attributes.color) cSimGeo.setAttribute('color', cSrc.attributes.color.clone());
        if (cSrc.index) cSimGeo.setIndex(cSrc.index.clone());

        const cSimMesh = new THREE.Mesh(cSimGeo, collarMesh.material);
        cSimMesh.name = 'collar_cloth';
        cSimMesh.userData.panel = 'collar';
        cSimMesh.castShadow = true;
        cSimMesh.receiveShadow = true;
        cSimMesh.frustumCulled = false;
        cSimMesh.visible = false;
        this.root.add(cSimMesh);

        this.collarRingAnchor = ringAnchor;
        this.collarRingBoneIdx = ringBoneIdx;
        this.collarLocalOffset = localOffset;
        this.collarSimGeo = cSimGeo;
        this.collarSimMesh = cSimMesh;
      }
    }
  }

  private recomputeRestLengths(): void {
    const metrics = GARMENT_METRICS[this.garment];
    for (let e = 0; e < this.edgeA.length; e++) {
      const ia = this.edgeA[e] * 3;
      const ib = this.edgeB[e] * 3;
      const d = Math.hypot(
        this.basePos[ib] - this.basePos[ia],
        this.basePos[ib + 1] - this.basePos[ia + 1],
        this.basePos[ib + 2] - this.basePos[ia + 2]
      );
      this.edgeRest[e] = Math.max(d, 0.004);
    }
    for (let e = 0; e < this.bendA.length; e++) {
      const ia = this.bendA[e] * 3;
      const ib = this.bendB[e] * 3;
      const d = Math.hypot(
        this.basePos[ib] - this.basePos[ia],
        this.basePos[ib + 1] - this.basePos[ia + 1],
        this.basePos[ib + 2] - this.basePos[ia + 2]
      );
      this.bendRest[e] = Math.max(d, 0.004);
    }
    for (let i = 0; i < this.simCount; i++) {
      const a = this.lraAnchor[i];
      const d = Math.hypot(
        this.basePos[i * 3] - this.basePos[a * 3],
        this.basePos[i * 3 + 1] - this.basePos[a * 3 + 1],
        this.basePos[i * 3 + 2] - this.basePos[a * 3 + 2]
      );
      const lraSlack = metrics.skirtStartY !== undefined && this.basePos[i * 3 + 1] < metrics.skirtStartY ? 1.12 : 1.018;
      this.lraMaxDist[i] = d * lraSlack;
    }
  }

  setMaterial(mat: THREE.Material): void {
    for (const tw of this.panelTwins) tw.simMesh.material = mat;
    for (const sl of this.slaveTwins) sl.simMesh.material = mat;
    for (const sf of this.surfaceSlaves) sf.simMesh.material = mat;
    if (this.collarSimMesh) this.collarSimMesh.material = mat;
  }

  getClothRaycastOverrides(): THREE.Mesh[] {
    if (!this.active) return [];
    const out: THREE.Mesh[] = [];
    for (const tw of this.panelTwins) out.push(tw.simMesh);
    for (const sl of this.slaveTwins) out.push(sl.simMesh);
    for (const sf of this.surfaceSlaves) out.push(sf.simMesh);
    if (this.collarSimMesh) out.push(this.collarSimMesh);
    return out;
  }

  async tryActivateWebGPU(): Promise<{ available: boolean; reason: string }> {
    if (this.webgpuBackend && !this.webgpuBackend.failed) {
      return { available: true, reason: 'NeDO WebGPU Active (nedo-web-sim 0.7.0, DAT + analytic surface)' };
    }
    const probe = await probeNeDOWebGPU();
    if (!probe.available || this.disposed) return probe;

    if (!this.webgpuInitPromise) {
      this.webgpuInitPromise = (async () => {
        try {
          const { NeDOWebGPUBackend: BackendClass } = await import('./nedoWebGpuBridge');
          this.sampleSkinnedTargets(1.0, false);
          this.packPinAndSpringTargets();
          const backend = await BackendClass.create({
            basePos: this.basePos,
            simTris: this.simTris,
            pinnedIndices: this.pinnedIndices,
            springIndices: this.springIndices,
            springStiffness: this.springStiffness,
            capsules: this.capsules,
            initialPinTargets: this.pinTargetsBuf,
            initialSpringTargets: this.springTargetsBuf,
          });
          if (this.disposed) {
            backend.dispose();
            return false;
          }
          this.webgpuBackend = backend;
          this.activeBackend = 'nedo-webgpu';
          return true;
        } catch (err) {
          console.warn('NeDO WebGPU backend unavailable; falling back to XPBD-NeDO CPU.', err);
          this.activeBackend = 'xpbd-cpu';
          return false;
        } finally {
          this.webgpuInitPromise = null;
        }
      })();
    }

    const ok = await this.webgpuInitPromise;
    return ok
      ? { available: true, reason: 'NeDO WebGPU Active (nedo-web-sim 0.7.0, DAT + analytic surface)' }
      : { available: false, reason: 'XPBD-NeDO CPU Active (analytic triangle-capsule surface contact)' };
  }

  deactivateWebGPU(): void {
    if (this.webgpuBackend) {
      this.webgpuBackend.dispose();
      this.webgpuBackend = null;
    }
    this.activeBackend = 'xpbd-cpu';
    this.webgpuInitPromise = null;
    this.recomputeSmoothSimNormals(this.simPos, this.simNormals);
    this.flushToRenderMeshes();
  }

  refitBodyColliders(
    mannequinMesh: THREE.SkinnedMesh | null,
    showFullKit: boolean,
    conformRest = false
  ): void {
    this.activeMannequinMesh = mannequinMesh;

    const savedRootRot = this.root.rotation.clone();
    const savedPos = this.bones.hips.position.clone();
    const savedQuats = this.bones.all.map((b) => b.quaternion.clone());

    this.root.rotation.set(0, 0, 0);
    for (const b of this.bones.all) b.quaternion.identity();
    this.bones.hips.position.set(0, 0.94, 0);
    this.root.updateMatrixWorld(true);

    this.capsules = buildBoneFittedColliders(mannequinMesh, this.bones, showFullKit);
    this.snapshotBoneMatrices(true);

    if (conformRest && mannequinMesh) {
      this.conformRestToBody(mannequinMesh);
    }

    this.root.rotation.copy(savedRootRot);
    this.bones.hips.position.copy(savedPos);
    this.bones.all.forEach((b, i) => b.quaternion.copy(savedQuats[i]));
    this.root.updateMatrixWorld(true);

    this.snapshotBoneMatrices(true);
    if (conformRest) {
      if (this.webgpuBackend) {
        this.webgpuBackend.dispose();
        this.webgpuBackend = null;
        this.activeBackend = 'xpbd-cpu';
      }
      this.reset();
    }
  }

  /**
   * Conforms rest garment directly onto the mannequin's real surface via `bodyField`,
   * syncs SkinnedMesh panels AND slave rings (`collar`, `hem`, `leftCuff`, `rightCuff`),
   * and recomputes rest edge lengths + LRA anchor distances!
   */
  private conformRestToBody(mannequinMesh: THREE.SkinnedMesh): void {
    const metrics = GARMENT_METRICS[this.garment];
    const bodyField = buildMannequinBodyField(mannequinMesh, this.bones);
    this.simPos.set(this.rawBasePos);
    conformGarmentToBodyField(
      this.simPos,
      this.simTris,
      this.simPartFlags,
      this.invMass,
      this.adjLists,
      bodyField,
      {
        skirtStartY: metrics.skirtStartY,
        preserveWideSleeves: Boolean((metrics.sleeveFlare ?? 0) > 0.01 || (metrics.sleevePuff ?? 0) > 0.01),
      }
    );

    // Light final capsule clearance pass matching FABRIC_THICK
    this.tmpInvRoot.copy(this.root.matrixWorld).invert();
    updateBoneFittedCapsules(this.capsules, this.bones, this.tmpInvRoot, FABRIC_THICK, true);
    for (let i = 0; i < this.simCount; i++) {
      if (this.invMass[i] > 0) this.projectVertexAgainstCapsules(this.simPos, i, FABRIC_THICK, 0.0, false);
    }

    this.basePos.set(this.simPos);
    this.recomputeSmoothSimNormals(this.basePos, this.restNormals);
    this.simNormals.set(this.restNormals);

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

    // Update barycentric surface-locked slaves (zipper / placket) on conformed torso surface
    for (const sf of this.surfaceSlaves) {
      const skAttr = sf.skinnedMesh.geometry.attributes.position as THREE.BufferAttribute;
      const arr = skAttr.array as Float32Array;
      const count = sf.triA.length;
      for (let i = 0; i < count; i++) {
        const a3 = sf.triA[i] * 3;
        const b3 = sf.triB[i] * 3;
        const c3 = sf.triC[i] * 3;
        const u = sf.baryU[i], v = sf.baryV[i], w = sf.baryW[i];
        const bx = this.basePos[a3] * u + this.basePos[b3] * v + this.basePos[c3] * w;
        const by = this.basePos[a3 + 1] * u + this.basePos[b3 + 1] * v + this.basePos[c3 + 1] * w;
        const bz = this.basePos[a3 + 2] * u + this.basePos[b3 + 2] * v + this.basePos[c3 + 2] * w;
        let nx = this.restNormals[a3] * u + this.restNormals[b3] * v + this.restNormals[c3] * w;
        let ny = this.restNormals[a3 + 1] * u + this.restNormals[b3 + 1] * v + this.restNormals[c3 + 1] * w;
        let nz = this.restNormals[a3 + 2] * u + this.restNormals[b3 + 2] * v + this.restNormals[c3 + 2] * w;
        const nl = Math.hypot(nx, ny, nz) || 1;
        nx /= nl; ny /= nl; nz /= nl;
        const nh = sf.normalHeight[i];
        arr[i * 3] = bx + nx * nh;
        arr[i * 3 + 1] = by + ny * nh;
        arr[i * 3 + 2] = bz + nz * nh;
      }
      skAttr.needsUpdate = true;
      sf.skinnedMesh.geometry.computeVertexNormals();
      if (sf.simGeo) {
        const sPos = sf.simGeo.attributes.position as THREE.BufferAttribute;
        (sPos.array as Float32Array).set(arr);
        sPos.needsUpdate = true;
        sf.simGeo.computeVertexNormals();
      }
    }

    // Seam-locked collar conform: follow anchored pinned neckline deltas with 3 Laplacian passes & neck guard
    if (
      this.collarMesh &&
      this.collarBasePos &&
      this.collarRingAnchor &&
      this.collarRingBoneIdx &&
      this.collarLocalOffset &&
      this.collarRingCount >= 4
    ) {
      const posAttr = this.collarMesh.geometry.attributes.position as THREE.BufferAttribute;
      const arr = posAttr.array as Float32Array;
      const base = this.collarBasePos;
      const stride = this.collarStride;
      const nRings = this.collarRingCount;
      const anchors = this.collarRingAnchor;

      const dX = new Float32Array(nRings);
      const dY = new Float32Array(nRings);
      const dZ = new Float32Array(nRings);
      for (let r = 0; r < nRings; r++) {
        const a3 = anchors[r] * 3;
        dX[r] = this.basePos[a3] - this.rawBasePos[a3];
        dY[r] = this.basePos[a3 + 1] - this.rawBasePos[a3 + 1];
        dZ[r] = this.basePos[a3 + 2] - this.rawBasePos[a3 + 2];
      }

      const tmpX = new Float32Array(nRings);
      const tmpY = new Float32Array(nRings);
      const tmpZ = new Float32Array(nRings);
      for (let pass = 0; pass < 3; pass++) {
        tmpX.set(dX); tmpY.set(dY); tmpZ.set(dZ);
        for (let r = 0; r < nRings; r++) {
          if (this.collarIsOpen) {
            if (r === 0 || r === nRings - 1) continue;
            const prev = r - 1;
            const next = r + 1;
            dX[r] = tmpX[r] * 0.60 + 0.20 * (tmpX[prev] + tmpX[next]);
            dY[r] = tmpY[r] * 0.60 + 0.20 * (tmpY[prev] + tmpY[next]);
            dZ[r] = tmpZ[r] * 0.60 + 0.20 * (tmpZ[prev] + tmpZ[next]);
          } else {
            const loopN = nRings - 1;
            if (r === loopN) continue;
            const prev = (r - 1 + loopN) % loopN;
            const next = (r + 1) % loopN;
            const w = r === 0 && this.collar === 'v-neck' ? 0.12 : 0.36;
            dX[r] = tmpX[r] * (1 - w) + 0.5 * (tmpX[prev] + tmpX[next]) * w;
            dY[r] = tmpY[r] * (1 - w) + 0.5 * (tmpY[prev] + tmpY[next]) * w;
            dZ[r] = tmpZ[r] * (1 - w) + 0.5 * (tmpZ[prev] + tmpZ[next]) * w;
          }
        }
        if (!this.collarIsOpen) {
          dX[nRings - 1] = dX[0];
          dY[nRings - 1] = dY[0];
          dZ[nRings - 1] = dZ[0];
        }
      }

      const neckCap = this.capsules.find((c) => c.label === 'neck') ?? null;
      const neckRad = neckCap ? neckCap.radius + 0.004 : 0;
      for (let r = 0; r < nRings; r++) {
        const dx = dX[r], dy = dY[r], dz = dZ[r];
        for (let j = 0; j < stride; j++) {
          const v3 = (r * stride + j) * 3;
          let wx = base[v3] + dx;
          let wy = base[v3 + 1] + dy;
          let wz = base[v3 + 2] + dz;
          if (neckCap) {
            const ax = neckCap.curA[0], ay = neckCap.curA[1], az = neckCap.curA[2];
            const abx = neckCap.curB[0] - ax, aby = neckCap.curB[1] - ay, abz = neckCap.curB[2] - az;
            const lenSq = abx * abx + aby * aby + abz * abz || 1e-10;
            const t = clamp(((wx - ax) * abx + (wy - ay) * aby + (wz - az) * abz) / lenSq, 0, 1);
            const cx = ax + abx * t, cy = ay + aby * t, cz = az + abz * t;
            const nx = wx - cx, ny = wy - cy, nz = wz - cz;
            const dSq = nx * nx + ny * ny + nz * nz;
            if (dSq < neckRad * neckRad) {
              const dist = Math.sqrt(Math.max(1e-10, dSq));
              const sc = neckRad / dist;
              wx = cx + nx * sc;
              wy = cy + ny * sc;
              wz = cz + nz * sc;
            }
          }
          arr[v3] = wx;
          arr[v3 + 1] = wy;
          arr[v3 + 2] = wz;
        }
      }

      posAttr.needsUpdate = true;
      this.collarMesh.geometry.computeVertexNormals();

      // Refresh local bone-space offsets from conformed anchor positions
      this.bones.hips.updateMatrixWorld(true);
      const invBoneBind = this.bones.all.map((b) => new THREE.Matrix4().copy(b.matrixWorld).invert());
      const lOff = this.collarLocalOffset;
      for (let r = 0; r < nRings; r++) {
        const a3 = anchors[r] * 3;
        const ax = this.basePos[a3], ay = this.basePos[a3 + 1], az = this.basePos[a3 + 2];
        const bIdx = this.collarRingBoneIdx[r];
        const invMat = invBoneBind[bIdx];
        for (let j = 0; j < stride; j++) {
          const vi = r * stride + j;
          const v3 = vi * 3;
          const ox = arr[v3] - ax;
          const oy = arr[v3 + 1] - ay;
          const oz = arr[v3 + 2] - az;
          const mag = Math.hypot(ox, oy, oz);
          if (mag > 1e-6) {
            this.tmpV.set(ox, oy, oz).transformDirection(invMat).multiplyScalar(mag);
            lOff[v3] = this.tmpV.x;
            lOff[v3 + 1] = this.tmpV.y;
            lOff[v3 + 2] = this.tmpV.z;
          } else {
            lOff[v3] = 0; lOff[v3 + 1] = 0; lOff[v3 + 2] = 0;
          }
        }
      }

      if (this.collarSimGeo) {
        const cPos = this.collarSimGeo.attributes.position as THREE.BufferAttribute;
        (cPos.array as Float32Array).set(arr);
        cPos.needsUpdate = true;
        this.collarSimGeo.computeVertexNormals();
      }
    }

    // Conform hem and cuff slave rings onto their conformed parent vertices!
    for (const sl of this.slaveTwins) {
      const skAttr = sl.skinnedMesh.geometry.attributes.position as THREE.BufferAttribute;
      const arr = skAttr.array as Float32Array;
      for (let i = 0; i < sl.parentSimIdx.length; i++) {
        const s3 = sl.parentSimIdx[i] * 3;
        arr[i * 3] = this.basePos[s3] + sl.restOffset[i * 3];
        arr[i * 3 + 1] = this.basePos[s3 + 1] + sl.restOffset[i * 3 + 1];
        arr[i * 3 + 2] = this.basePos[s3 + 2] + sl.restOffset[i * 3 + 2];
      }
      skAttr.needsUpdate = true;
      sl.skinnedMesh.geometry.computeVertexNormals();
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
    updateBoneFittedCapsules(this.capsules, this.bones, this.tmpInvRoot, FABRIC_THICK, resetPrev);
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

  private packPinAndSpringTargets(): void {
    for (let p = 0; p < this.pinnedIndices.length; p++) {
      const s3 = this.pinnedIndices[p] * 3;
      this.pinTargetsBuf[p * 3] = this.targetPos[s3];
      this.pinTargetsBuf[p * 3 + 1] = this.targetPos[s3 + 1];
      this.pinTargetsBuf[p * 3 + 2] = this.targetPos[s3 + 2];
    }
    for (let s = 0; s < this.springIndices.length; s++) {
      const s3 = this.springIndices[s] * 3;
      this.springTargetsBuf[s * 3] = this.targetPos[s3];
      this.springTargetsBuf[s * 3 + 1] = this.targetPos[s3 + 1];
      this.springTargetsBuf[s * 3 + 2] = this.targetPos[s3 + 2];
    }
  }

  private projectVertexAgainstCapsules(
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

    for (let cIdx = 0; cIdx < this.capsules.length; cIdx++) {
      const c = this.capsules[cIdx];
      if (wx < c.minX || wx > c.maxX || wy < c.minY || wy > c.maxY || wz < c.minZ || wz > c.maxZ) continue;

      const ax = c.curA[0], ay = c.curA[1], az = c.curA[2];
      const abx = c.curB[0] - ax, aby = c.curB[1] - ay, abz = c.curB[2] - az;
      const lenSq = abx * abx + aby * aby + abz * abz || 1e-10;
      const t = clamp(((wx - ax) * abx + (wy - ay) * aby + (wz - az) * abz) / lenSq, 0, 1);
      const cx = ax + abx * t, cy = ay + aby * t, cz = az + abz * t;
      const dx = wx - cx, dy = wy - cy, dz = wz - cz;
      const dSq = dx * dx + dy * dy + dz * dz;
      const rad = c.radius + margin + (c.isLeg && this.minSimY < 0.78 ? 0.004 : 0);
      if (dSq >= rad * rad) continue;

      const dist = Math.sqrt(Math.max(1e-10, dSq));
      const invD = 1 / dist;
      const nx = dx * invD, ny = dy * invD, nz = dz * invD;
      wx = cx + nx * rad;
      wy = cy + ny * rad;
      wz = cz + nz * rad;

      const fScale = c.lowFriction ? 0.15 : 1.0;
      if (applyFriction && friction * fScale > 0.005) {
        const px = c.prevA[0] + (c.prevB[0] - c.prevA[0]) * t;
        const py = c.prevA[1] + (c.prevB[1] - c.prevA[1]) * t;
        const pz = c.prevA[2] + (c.prevB[2] - c.prevA[2]) * t;
        const relDx = wx - this.prevPos[i3] - (cx - px) * 0.5;
        const relDy = wy - this.prevPos[i3 + 1] - (cy - py) * 0.5;
        const relDz = wz - this.prevPos[i3 + 2] - (cz - pz) * 0.5;
        const vn = relDx * nx + relDy * ny + relDz * nz;
        const damp = clamp(friction * fScale * 0.32, 0, 0.28);
        wx -= (relDx - vn * nx) * damp;
        wy -= (relDy - vn * ny) * damp;
        wz -= (relDz - vn * nz) * damp;
      }
    }

    X[i3] = wx; X[i3 + 1] = wy; X[i3 + 2] = wz;
  }

  /**
   * Analytic triangle-vs-capsule contact pass (`NeDO-Web-Sim` `analyticSurfaceContact` CPU port):
   * pushes triangle vertices `(a,b,c)` outward whenever an edge or interior grazes/pierces an arm,
   * bicep, shoulder, torso, or leg capsule (for dresses/gamis/robes) so limbs never poke between vertices!
   */
  private projectTrianglesAgainstCapsules(X: Float32Array, margin: number): void {
    const tris = this.simTris;
    const invM = this.invMass;
    const res = this.triSegOut;
    const pxArr = this.triPushX;
    const pyArr = this.triPushY;
    const pzArr = this.triPushZ;
    const pwArr = this.triPushW;
    const checkLegs = this.minSimY < 0.78;
    const maxAccumMag = checkLegs ? 0.026 : 0.020;
    const activeCaps: BoneFittedCapsule[] = [];
    for (let cIdx = 0; cIdx < this.capsules.length; cIdx++) {
      const cap = this.capsules[cIdx];
      if ((cap.isArm || cap.isTorso || (cap.isLeg && checkLegs)) && cap.maxY >= this.minSimY - 0.08) {
        activeCaps.push(cap);
      }
    }
    pxArr.fill(0);
    pyArr.fill(0);
    pzArr.fill(0);
    pwArr.fill(0);

    for (let t = 0; t < tris.length; t += 3) {
      const va = tris[t], vb = tris[t + 1], vc = tris[t + 2];
      const wA = invM[va], wB = invM[vb], wC = invM[vc];
      // Exempt triangles touching pinned collar vertices so they never fight colliders or blow up denom!
      if (wA === 0 || wB === 0 || wC === 0) continue;

      const a3 = va * 3, b3 = vb * 3, c3 = vc * 3;
      const ax = X[a3], ay = X[a3 + 1], az = X[a3 + 2];
      const bx = X[b3], by = X[b3 + 1], bz = X[b3 + 2];
      const cx = X[c3], cy = X[c3 + 1], cz = X[c3 + 2];

      const tLoX = Math.min(ax, bx, cx), tHiX = Math.max(ax, bx, cx);
      const tLoY = Math.min(ay, by, cy), tHiY = Math.max(ay, by, cy);
      const tLoZ = Math.min(az, bz, cz), tHiZ = Math.max(az, bz, cz);

      for (let cIdx = 0; cIdx < activeCaps.length; cIdx++) {
        const cap = activeCaps[cIdx];
        if (
          tHiX < cap.minX || tLoX > cap.maxX ||
          tHiY < cap.minY || tLoY > cap.maxY ||
          tHiZ < cap.minZ || tLoZ > cap.maxZ
        ) continue;

        closestTriSegment(
          ax, ay, az,
          bx, by, bz,
          cx, cy, cz,
          cap.curA[0], cap.curA[1], cap.curA[2],
          cap.curB[0], cap.curB[1], cap.curB[2],
          res
        );

        const rad = cap.radius + margin + (cap.isLeg ? 0.004 : 0);
        if (res.distSq >= rad * rad) continue;

        const maxPush = cap.isLeg ? 0.024 : 0.016;
        let nx: number, ny: number, nz: number, push: number;
        if (res.pierced || res.distSq < 1e-10) {
          // Push outward from capsule axis point toward triangle centroid (never arbitrary inward face normal!)
          const tcx = (ax + bx + cx) / 3;
          const tcy = (ay + by + cy) / 3;
          const tcz = (az + bz + cz) / 3;
          const qx = cap.curA[0] + (cap.curB[0] - cap.curA[0]) * res.tSeg;
          const qy = cap.curA[1] + (cap.curB[1] - cap.curA[1]) * res.tSeg;
          const qz = cap.curA[2] + (cap.curB[2] - cap.curA[2]) * res.tSeg;
          nx = tcx - qx; ny = tcy - qy; nz = tcz - qz;
          const nl = Math.hypot(nx, ny, nz);
          if (nl < 1e-6) {
            const abx = bx - ax, aby = by - ay, abz = bz - az;
            const acx = cx - ax, acy = cy - ay, acz = cz - az;
            nx = aby * acz - abz * acy;
            ny = abz * acx - abx * acz;
            nz = abx * acy - aby * acx;
            const fnl = Math.hypot(nx, ny, nz) || 1;
            nx /= fnl; ny /= fnl; nz /= fnl;
          } else {
            nx /= nl; ny /= nl; nz /= nl;
          }
          push = Math.min(rad * 0.35, maxPush);
        } else {
          const dist = Math.sqrt(res.distSq);
          const invD = 1 / dist;
          nx = res.dx * invD; ny = res.dy * invD; nz = res.dz * invD;
          push = Math.min(rad - dist, maxPush);
        }

        const denom = Math.max(wA * res.u * res.u + wB * res.v * res.v + wC * res.w * res.w, 0.33);
        const scale = push / denom;
        const sA = scale * wA * res.u;
        const sB = scale * wB * res.v;
        const sC = scale * wC * res.w;

        pxArr[va] += nx * sA; pyArr[va] += ny * sA; pzArr[va] += nz * sA; pwArr[va] += wA * res.u;
        pxArr[vb] += nx * sB; pyArr[vb] += ny * sB; pzArr[vb] += nz * sB; pwArr[vb] += wB * res.v;
        pxArr[vc] += nx * sC; pyArr[vc] += ny * sC; pzArr[vc] += nz * sC; pwArr[vc] += wC * res.w;
      }
    }

    for (let i = 0; i < this.simCount; i++) {
      const w = pwArr[i];
      if (w <= 1e-6 || invM[i] === 0) continue;
      const invW = 1 / Math.max(1, w);
      let px = pxArr[i] * invW;
      let py = pyArr[i] * invW;
      let pz = pzArr[i] * invW;
      const mag = Math.hypot(px, py, pz);
      if (mag > maxAccumMag) {
        const sc = maxAccumMag / mag;
        px *= sc; py *= sc; pz *= sc;
      }
      const i3 = i * 3;
      X[i3] += px; X[i3 + 1] += py; X[i3 + 2] += pz;
    }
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

    // Update barycentric surface-locked slaves (zipper / placket) to hug live deformed cloth
    for (const sf of this.surfaceSlaves) {
      const posAttr = sf.simGeo.attributes.position as THREE.BufferAttribute;
      const pArr = posAttr.array as Float32Array;
      const count = sf.triA.length;
      for (let i = 0; i < count; i++) {
        const a3 = sf.triA[i] * 3;
        const b3 = sf.triB[i] * 3;
        const c3 = sf.triC[i] * 3;
        const u = sf.baryU[i], bV = sf.baryV[i], w = sf.baryW[i];
        const bx = this.simPos[a3] * u + this.simPos[b3] * bV + this.simPos[c3] * w;
        const by = this.simPos[a3 + 1] * u + this.simPos[b3 + 1] * bV + this.simPos[c3 + 1] * w;
        const bz = this.simPos[a3 + 2] * u + this.simPos[b3 + 2] * bV + this.simPos[c3 + 2] * w;
        let nx = this.simNormals[a3] * u + this.simNormals[b3] * bV + this.simNormals[c3] * w;
        let ny = this.simNormals[a3 + 1] * u + this.simNormals[b3 + 1] * bV + this.simNormals[c3 + 1] * w;
        let nz = this.simNormals[a3 + 2] * u + this.simNormals[b3 + 2] * bV + this.simNormals[c3 + 2] * w;
        const nl = Math.hypot(nx, ny, nz) || 1;
        nx /= nl; ny /= nl; nz /= nl;
        const nh = sf.normalHeight[i];
        pArr[i * 3] = bx + nx * nh;
        pArr[i * 3 + 1] = by + ny * nh;
        pArr[i * 3 + 2] = bz + nz * nh;
      }
      posAttr.needsUpdate = true;
      sf.simGeo.computeVertexNormals();
    }

    // Update seam-locked live collar twin from anchored pinned neckline positions + bone-rotated local offsets
    if (
      this.collarSimGeo &&
      this.collarRingAnchor &&
      this.collarRingBoneIdx &&
      this.collarLocalOffset &&
      this.collarRingCount >= 4
    ) {
      const posAttr = this.collarSimGeo.attributes.position as THREE.BufferAttribute;
      const pArr = posAttr.array as Float32Array;
      const stride = this.collarStride;
      const nRings = this.collarRingCount;
      const lOff = this.collarLocalOffset;
      for (let r = 0; r < nRings; r++) {
        const a3 = this.collarRingAnchor[r] * 3;
        const ax = this.simPos[a3], ay = this.simPos[a3 + 1], az = this.simPos[a3 + 2];
        const bMat = this.currBoneMats[this.collarRingBoneIdx[r]];
        for (let j = 0; j < stride; j++) {
          const v3 = (r * stride + j) * 3;
          const ox = lOff[v3], oy = lOff[v3 + 1], oz = lOff[v3 + 2];
          const mag = Math.hypot(ox, oy, oz);
          if (mag > 1e-6) {
            v.set(ox, oy, oz).transformDirection(bMat).multiplyScalar(mag);
            pArr[v3] = ax + v.x;
            pArr[v3 + 1] = ay + v.y;
            pArr[v3 + 2] = az + v.z;
          } else {
            pArr[v3] = ax; pArr[v3 + 1] = ay; pArr[v3 + 2] = az;
          }
        }
      }
      posAttr.needsUpdate = true;
      this.collarSimGeo.computeVertexNormals();
    }
  }

  private preroll(steps: number): void {
    const cfg: ClothSimSettings = {
      enabled: true, solver: 'nedo-iter', iterations: 6,
      stretchStiffness: 28, bendStiffness: 0.45, friction: 0.55, wind: 0.3, gravity: 9.81,
    };
    this.snapshotBoneMatrices(true);
    for (let s = 0; s < steps; s++) this.stepInternal(1 / 60, cfg, 3, 3);
    this.recomputeSmoothSimNormals(this.simPos, this.simNormals);
    this.flushToRenderMeshes();
  }

  reset(): void {
    this.snapshotBoneMatrices(true);
    this.sampleSkinnedTargets(1.0, true);
    this.packPinAndSpringTargets();
    this.dxHist[0].fill(0); this.dxHist[1].fill(0); this.dxHist[2].fill(0);
    this.initialized = true;
    if (this.webgpuBackend && !this.webgpuBackend.failed) {
      this.webgpuBackend.reset(this.basePos, this.capsules, this.pinTargetsBuf, this.springTargetsBuf);
    }
    this.preroll(10);
  }

  restoreRestGeometry(): void {
    if (!this.active) return;
    for (const tw of this.panelTwins) {
      tw.skinnedMesh.visible = true;
      tw.simMesh.visible = false;
    }
    for (const sl of this.slaveTwins) {
      sl.skinnedMesh.visible = true;
      sl.simMesh.visible = false;
    }
    for (const sf of this.surfaceSlaves) {
      sf.skinnedMesh.visible = true;
      sf.simMesh.visible = false;
    }
    if (this.collarMesh && this.collarSimMesh) {
      this.collarMesh.visible = true;
      this.collarSimMesh.visible = false;
    }
    this.active = false;
  }

  private stepInternal(dt: number, settings: ClothSimSettings, substeps: number, itersPerSub: number): void {
    const totalDt = clamp(dt, 1 / 240, 1 / 30);
    const h = totalDt / substeps;
    const h2 = h * h;

    const alphaStretch = 0.000018 / (Math.max(5, settings.stretchStiffness) * h2);
    const alphaBend = 0.0045 / (Math.max(0.05, settings.bendStiffness) * h2);
    const fabricThick = FABRIC_THICK; // 6.0mm tight athletic fabric clearance
    const rayleighDamp = 0.06;
    const velDamp = Math.exp(-1.25 * h);
    const gravityY = -settings.gravity * 0.28;
    const windSpeed = settings.wind;
    const windX = Math.sin(this.time * 1.9) * 0.28 * windSpeed;
    const windZ = (-0.38 - 0.28 * Math.cos(this.time * 2.5 + 0.7)) * windSpeed;
    const aeroCoeff = 0.10;

    const X = this.simPos, P = this.prevPos, V = this.vel, T = this.targetPos, N = this.simNormals;
    const invM = this.invMass, dH0 = this.dxHist[0], dH1 = this.dxHist[1], dH2 = this.dxHist[2], startP = this.stepStartPos;

    for (let sub = 0; sub < substeps; sub++) {
      const alpha = (sub + 1) / substeps;
      this.sampleSkinnedTargets(alpha, false);
      updateBoneFittedCapsules(this.capsules, this.bones, this.tmpInvRoot, fabricThick, false);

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

        // Stretch + Shear XPBD + Rayleigh damping + 1.04x strain limit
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

        // Graded AnimDrive rest-tether + NeDO k_his=3 + LRA + skin-space maxDev envelope
        for (let i = 0; i < this.simCount; i++) {
          if (invM[i] === 0) continue;
          const i3 = i * 3;

          const tw = this.tetherW[i];
          if (tw > 0.001) {
            const k = tw * 0.24;
            X[i3] += (T[i3] - X[i3]) * k;
            X[i3 + 1] += (T[i3 + 1] - X[i3 + 1]) * k;
            X[i3 + 2] += (T[i3 + 2] - X[i3 + 2]) * k;
          }

          const dx = X[i3] - startP[i3];
          const dy = X[i3 + 1] - startP[i3 + 1];
          const dz = X[i3 + 2] - startP[i3 + 2];
          X[i3] += clamp(0.10 * dH0[i3] - 0.025 * dH1[i3] + 0.008 * dH2[i3], -0.003, 0.003);
          X[i3 + 1] += clamp(0.10 * dH0[i3 + 1] - 0.025 * dH1[i3 + 1] + 0.008 * dH2[i3 + 1], -0.003, 0.003);
          X[i3 + 2] += clamp(0.10 * dH0[i3 + 2] - 0.025 * dH1[i3 + 2] + 0.008 * dH2[i3 + 2], -0.003, 0.003);
          dH2[i3] = dH1[i3]; dH2[i3 + 1] = dH1[i3 + 1]; dH2[i3 + 2] = dH1[i3 + 2];
          dH1[i3] = dH0[i3]; dH1[i3 + 1] = dH0[i3 + 1]; dH1[i3 + 2] = dH0[i3 + 2];
          dH0[i3] = dx; dH0[i3 + 1] = dy; dH0[i3 + 2] = dz;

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

          const md = this.maxDev[i];
          if (md > 0) {
            const tx = X[i3] - T[i3], ty = X[i3 + 1] - T[i3 + 1], tz = X[i3 + 2] - T[i3 + 2];
            const td = Math.sqrt(tx * tx + ty * ty + tz * tz);
            if (td > md && td > 1e-6) {
              const targetSc = md / td;
              const pull = 0.72;
              X[i3] = X[i3] * (1 - pull) + (T[i3] + tx * targetSc) * pull;
              X[i3 + 1] = X[i3 + 1] * (1 - pull) + (T[i3 + 1] + ty * targetSc) * pull;
              X[i3 + 2] = X[i3 + 2] * (1 - pull) + (T[i3 + 2] + tz * targetSc) * pull;
            }
          }
        }

        // Vertex contact EVERY iteration + Jacobi triangle-vs-capsule contact on mid/end iterations
        const doMid = it === Math.floor(itersPerSub / 2);
        const doEnd = it === itersPerSub - 1;
        for (let i = 0; i < this.simCount; i++) {
          if (invM[i] === 0) continue;
          this.projectVertexAgainstCapsules(X, i, fabricThick, settings.friction, doEnd);
        }
        if (doMid) {
          this.projectTrianglesAgainstCapsules(X, fabricThick);
        }
      }

      // Post-collision edge strain-limit pass (clamps >1.12x stretch back toward 1.08x with weight 0.75)
      for (let e = 0; e < this.edgeA.length; e++) {
        const a = this.edgeA[e], b = this.edgeB[e];
        const wA = invM[a], wB = invM[b], wSum = wA + wB;
        if (wSum === 0) continue;
        const ia = a * 3, ib = b * 3;
        const dx = X[ib] - X[ia], dy = X[ib + 1] - X[ia + 1], dz = X[ib + 2] - X[ia + 2];
        const len = Math.sqrt(dx * dx + dy * dy + dz * dz) + 1e-7;
        const rest = this.edgeRest[e];
        if (len > rest * 1.12) {
          const corr = ((len - rest * 1.08) * 0.75) / (len * wSum);
          X[ia] += dx * corr * wA; X[ia + 1] += dy * corr * wA; X[ia + 2] += dz * corr * wA;
          X[ib] -= dx * corr * wB; X[ib + 1] -= dy * corr * wB; X[ib + 2] -= dz * corr * wB;
        }
      }

      // Final full-thickness vertex + triangle-capsule safety projection after strain limiting
      const safetyMargin = FABRIC_THICK;
      for (let i = 0; i < this.simCount; i++) {
        if (invM[i] > 0) this.projectVertexAgainstCapsules(X, i, safetyMargin, 0, false);
      }
      this.projectTrianglesAgainstCapsules(X, safetyMargin);
      for (let i = 0; i < this.simCount; i++) {
        if (invM[i] > 0) this.projectVertexAgainstCapsules(X, i, safetyMargin, 0, false);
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

    if (this.webgpuBackend && !this.webgpuBackend.failed) {
      this.sampleSkinnedTargets(1.0, false);
      this.packPinAndSpringTargets();
      this.webgpuBackend.step(
        dt,
        settings,
        this.capsules,
        this.pinTargetsBuf,
        this.springTargetsBuf,
        this.simPos,
        this.simNormals
      );
      this.activeBackend = 'nedo-webgpu';
      this.flushToRenderMeshes();
    } else {
      if (this.webgpuBackend?.failed) {
        this.webgpuBackend.dispose();
        this.webgpuBackend = null;
      }
      this.activeBackend = 'xpbd-cpu';
      const substeps = 3;
      const itersPerSub = clamp(Math.round(settings.iterations / 2), 2, 4);
      this.stepInternal(dt, settings, substeps, itersPerSub);
      this.recomputeSmoothSimNormals(this.simPos, this.simNormals);
      this.flushToRenderMeshes();
    }

    if (!this.active) {
      for (const tw of this.panelTwins) {
        tw.skinnedMesh.visible = false;
        tw.simMesh.visible = true;
      }
      for (const sl of this.slaveTwins) {
        sl.skinnedMesh.visible = false;
        sl.simMesh.visible = true;
      }
      for (const sf of this.surfaceSlaves) {
        sf.skinnedMesh.visible = false;
        sf.simMesh.visible = true;
      }
      if (this.collarMesh && this.collarSimMesh) {
        this.collarMesh.visible = false;
        this.collarSimMesh.visible = true;
      }
      this.active = true;
    }
  }

  measureDiagnostics(): ClothDiagnostics {
    this.tmpInvRoot.copy(this.root.matrixWorld).invert();
    const metrics = measureClothBodyMetrics(
      this.simPos,
      this.simTris,
      this.activeMannequinMesh,
      this.tmpInvRoot,
      this.capsules,
      this.simPartFlags,
      this.edgeA,
      this.edgeB,
      this.edgeRest
    );
    return {
      ...metrics,
      backend: this.getActiveBackend(),
      simVertices: this.simCount,
      simTriangles: this.simTris.length / 3,
      colliderCount: this.capsules.length,
    };
  }

  isActive(): boolean {
    return this.active;
  }

  /**
   * Gently expands free garment vertices outward along their rest normals so users
   * can watch the sewing springs pull the panels tightly onto the body during draping.
   */
  triggerUnsewnDrape(spreadMeters = 0.042): void {
    if (!this.initialized) this.reset();
    for (let i = 0; i < this.simCount; i++) {
      if (this.invMass[i] === 0) continue;
      const i3 = i * 3;
      const nx = this.simNormals[i3];
      const ny = this.simNormals[i3 + 1];
      const nz = this.simNormals[i3 + 2];
      const nLen = Math.hypot(nx, ny, nz) || 1;
      const scale = spreadMeters * (0.4 + 0.6 * (1 - clamp(this.tetherW[i], 0, 1)));
      this.simPos[i3] += (nx / nLen) * scale;
      this.simPos[i3 + 1] += (ny / nLen) * scale * 0.25 + 0.012;
      this.simPos[i3 + 2] += (nz / nLen) * scale;
      this.prevPos[i3] = this.simPos[i3];
      this.prevPos[i3 + 1] = this.simPos[i3 + 1];
      this.prevPos[i3 + 2] = this.simPos[i3 + 2];
      this.vel[i3] = 0;
      this.vel[i3 + 1] = 0;
      this.vel[i3 + 2] = 0;
    }
    this.flushToRenderMeshes();
  }

  /** Pulls cloth vertices near a world-space grab point toward a target world position. */
  pullAtWorldPoint(grabLocal: THREE.Vector3, targetLocal: THREE.Vector3, radius = 0.14): boolean {
    if (!this.initialized || this.simCount === 0) return false;
    const dx = targetLocal.x - grabLocal.x;
    const dy = targetLocal.y - grabLocal.y;
    const dz = targetLocal.z - grabLocal.z;
    const r2 = radius * radius;
    let moved = false;
    for (let i = 0; i < this.simCount; i++) {
      if (this.invMass[i] === 0) continue;
      const i3 = i * 3;
      const qx = this.simPos[i3] - grabLocal.x;
      const qy = this.simPos[i3 + 1] - grabLocal.y;
      const qz = this.simPos[i3 + 2] - grabLocal.z;
      const d2 = qx * qx + qy * qy + qz * qz;
      if (d2 >= r2) continue;
      const w = 1 - Math.sqrt(d2) / radius;
      const falloff = w * w * 0.52;
      this.simPos[i3] += dx * falloff;
      this.simPos[i3 + 1] += dy * falloff;
      this.simPos[i3 + 2] += dz * falloff;
      this.vel[i3] *= 0.4;
      this.vel[i3 + 1] *= 0.4;
      this.vel[i3 + 2] *= 0.4;
      moved = true;
    }
    if (moved) {
      this.recomputeSmoothSimNormals(this.simPos, this.simNormals);
      this.flushToRenderMeshes();
    }
    return moved;
  }

  dispose(): void {
    this.disposed = true;
    if (this.webgpuBackend) {
      this.webgpuBackend.dispose();
      this.webgpuBackend = null;
    }
    for (const tw of this.panelTwins) {
      tw.simGeo.dispose();
      tw.simMesh.parent?.remove(tw.simMesh);
    }
    for (const sl of this.slaveTwins) {
      sl.simGeo.dispose();
      sl.simMesh.parent?.remove(sl.simMesh);
    }
    for (const sf of this.surfaceSlaves) {
      sf.simGeo.dispose();
      sf.simMesh.parent?.remove(sf.simMesh);
    }
    if (this.collarSimGeo) {
      this.collarSimGeo.dispose();
      this.collarSimGeo = null;
    }
    if (this.collarSimMesh) {
      this.collarSimMesh.parent?.remove(this.collarSimMesh);
      this.collarSimMesh = null;
    }
    this.panelTwins = [];
    this.slaveTwins = [];
    this.surfaceSlaves = [];
    void this.tmpV2;
  }
}
