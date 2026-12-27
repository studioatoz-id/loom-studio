import * as THREE from 'three';
import { BOTTOM_METRICS } from '../data/bottomSpecs';
import type { BottomGarmentType, ClothSimSettings } from '../types/studio';
import type { MannequinBones } from './mannequinRig';
import {
  buildBoneFittedColliders,
  buildMannequinBodyField,
  closestPointOnTri,
  closestTriSegment,
  countNonManifoldEdges,
  measureClothBodyMetrics,
  updateBoneFittedCapsules,
} from './bodyField';
import type { BoneFittedCapsule, ClothBodyMetrics, ClosestTriSegmentResult } from './bodyField';
import { probeNeDOWebGPU } from './nedoCloth';
import type { ActiveClothBackend } from './nedoCloth';
import type { NeDOWebGPUBackend } from './nedoWebGpuBridge';

interface PantsPanelTwin {
  name: string;
  skinnedMesh: THREE.SkinnedMesh;
  simMesh: THREE.Mesh;
  simGeo: THREE.BufferGeometry;
  renderToSim: Int32Array;
}

interface PantsSlaveRing {
  name: string;
  skinnedMesh: THREE.SkinnedMesh;
  simMesh: THREE.Mesh;
  simGeo: THREE.BufferGeometry;
  parentSimIdx: Int32Array;
  restOffset: Float32Array;
  localOffset: Float32Array;
  parentBoneIdx: Int32Array;
}

interface PantsSurfaceSlave {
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

const PRIMARY_PANELS = new Set(['leftFrontLeg', 'rightFrontLeg', 'leftBackLeg', 'rightBackLeg']);
const SLAVE_RINGS = new Set(['leftLegCuff', 'rightLegCuff']);
const SURFACE_SLAVES = new Set(['fly', 'leftPocket', 'rightPocket']);
const PELVIS_MARGIN = 0.0035;
const LEG_MARGIN = 0.010;

const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);
const smoothstep = (e0: number, e1: number, x: number): number => {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
};

export interface PantsDiagnostics extends ClothBodyMetrics {
  backend: ActiveClothBackend;
  simVertices: number;
  simTriangles: number;
  colliderCount: number;
  bottomType: Exclude<BottomGarmentType, 'none'>;
}

/**
 * Watertight 2-manifold lower-body XPBD-NeDO cloth engine for pants, shorts, jeans,
 * joggers, cargo pants & wide trousers with analytic leg-capsule triangle contact.
 */
export class PantsClothController {
  private root: THREE.Group;
  private bones: MannequinBones;
  private bottomType: Exclude<BottomGarmentType, 'none'>;
  private panelTwins: PantsPanelTwin[] = [];
  private slaveTwins: PantsSlaveRing[] = [];
  private surfaceSlaves: PantsSurfaceSlave[] = [];

  private waistMesh: THREE.SkinnedMesh | null = null;
  private waistSimMesh: THREE.Mesh | null = null;
  private waistSimGeo: THREE.BufferGeometry | null = null;
  private waistBasePos: Float32Array | null = null;
  private waistRingAnchor: Int32Array | null = null;
  private waistRingBoneIdx: Int32Array | null = null;
  private waistLocalOffset: Float32Array | null = null;
  private waistStride = 15;
  private waistRingCount = 0;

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
  private invMass!: Float32Array;
  private tetherW!: Float32Array;
  private maxDev!: Float32Array;
  private lraAnchor!: Int32Array;
  private lraMaxDist!: Float32Array;
  private simSkinIdx!: Uint16Array;
  private simSkinW!: Float32Array;
  private simTris!: Uint32Array;
  private simPartFlags!: Uint8Array;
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

  private prevBoneMats: THREE.Matrix4[] = [];
  private currBoneMats: THREE.Matrix4[] = [];
  private interpBoneMats: THREE.Matrix4[] = [];

  private capsules: BoneFittedCapsule[] = [];
  private lowerCapsules: BoneFittedCapsule[] = [];
  private active = false;
  private initialized = false;
  private disposed = false;
  private time = 0;

  private webgpuBackend: NeDOWebGPUBackend | null = null;
  private webgpuInitPromise: Promise<boolean> | null = null;
  private activeBackend: ActiveClothBackend = 'xpbd-cpu';
  private pinnedIndices: Uint32Array = new Uint32Array(0);
  private springIndices: Uint32Array = new Uint32Array(0);
  private springStiffness: Float32Array = new Float32Array(0);
  private pinTargetsBuf: Float32Array = new Float32Array(0);
  private springTargetsBuf: Float32Array = new Float32Array(0);

  private tmpV = new THREE.Vector3();
  private tmpInvRoot = new THREE.Matrix4();
  private triSegOut: ClosestTriSegmentResult = {
    distSq: 0, u: 0, v: 0, w: 0, tSeg: 0, dx: 0, dy: 0, dz: 0, pierced: false,
  };

  constructor(
    root: THREE.Group,
    paintableMeshes: THREE.SkinnedMesh[],
    bones: MannequinBones,
    bottomType: Exclude<BottomGarmentType, 'none'>
  ) {
    this.root = root;
    this.bones = bones;
    this.bottomType = bottomType;
    this.prevBoneMats = bones.all.map(() => new THREE.Matrix4());
    this.currBoneMats = bones.all.map(() => new THREE.Matrix4());
    this.interpBoneMats = bones.all.map(() => new THREE.Matrix4());

    this.buildUnifiedTopology(paintableMeshes);
    this.updateCapsulesFrom(null);
    this.snapshotBoneMatrices(true);
  }

  private panelKey(mesh: THREE.SkinnedMesh): string {
    return String(mesh.userData.panel || mesh.name.replace(/^bottom_/, ''));
  }

  private updateCapsulesFrom(mannequinMesh: THREE.SkinnedMesh | null): void {
    this.capsules = buildBoneFittedColliders(mannequinMesh, this.bones, false);
    this.lowerCapsules = this.capsules.filter(
      (c) =>
        c.isLeg ||
        c.label.startsWith('pelvis') ||
        c.label === 'glute_core' ||
        c.label === 'waist_low' ||
        c.label === 'belly_front'
    );
  }

  private buildUnifiedTopology(paintableMeshes: THREE.SkinnedMesh[]): void {
    const m = BOTTOM_METRICS[this.bottomType];
    const weldTol = 0.0005;
    const invCell = 1 / weldTol;
    const tolSq = weldTol * weldTol;

    const simPositionsList: number[] = [];
    const simSkinIdxList: number[] = [];
    const simSkinWList: number[] = [];
    const simPartFlagsList: number[] = [];
    const cellMap = new Map<string, number[]>();

    const primaryMeshes = paintableMeshes.filter((mesh) => PRIMARY_PANELS.has(this.panelKey(mesh)));
    const slaveMeshes = paintableMeshes.filter((mesh) => SLAVE_RINGS.has(this.panelKey(mesh)));
    const surfaceMeshes = paintableMeshes.filter((mesh) => SURFACE_SLAVES.has(this.panelKey(mesh)));
    const waistMesh = paintableMeshes.find((mesh) => this.panelKey(mesh) === 'waistband') ?? null;
    this.waistMesh = waistMesh;
    const waistPos = waistMesh?.geometry.attributes.position as THREE.BufferAttribute | undefined;
    if (waistPos) this.waistBasePos = new Float32Array(waistPos.array);

    const addOrWeld = (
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
              if (
                y < m.yCrotch - 0.002 &&
                (((flag & 4) !== 0 && (simPartFlagsList[id] & 8) !== 0) ||
                  ((flag & 8) !== 0 && (simPartFlagsList[id] & 4) !== 0))
              ) {
                continue;
              }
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
      const id = simPositionsList.length / 3;
      simPositionsList.push(x, y, z);
      simPartFlagsList.push(flag);
      for (let s = 0; s < 4; s++) {
        simSkinIdxList.push(siArr[srcVert * 4 + s]);
        simSkinWList.push(swArr[srcVert * 4 + s]);
      }
      const key = `${gx}_${gy}_${gz}`;
      const bucket = cellMap.get(key);
      if (bucket) bucket.push(id);
      else cellMap.set(key, [id]);
      return id;
    };

    const simTriList: number[] = [];
    for (const skMesh of primaryMeshes) {
      const pName = this.panelKey(skMesh);
      const srcGeo = skMesh.geometry;
      const posAttr = srcGeo.attributes.position as THREE.BufferAttribute;
      const siAttr = srcGeo.attributes.skinIndex as THREE.BufferAttribute;
      const swAttr = srcGeo.attributes.skinWeight as THREE.BufferAttribute;
      const flag = pName.startsWith('left') ? 4 : 8;

      const renderToSim = new Int32Array(posAttr.count);
      for (let i = 0; i < posAttr.count; i++) {
        renderToSim[i] = addOrWeld(
          posAttr.getX(i),
          posAttr.getY(i),
          posAttr.getZ(i),
          siAttr.array,
          swAttr.array,
          i,
          flag | 1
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
      simMesh.name = `bottom_${pName}_cloth`;
      simMesh.userData.panel = pName;
      simMesh.userData.slot = 'bottom';
      simMesh.castShadow = true;
      simMesh.receiveShadow = true;
      simMesh.frustumCulled = false;
      simMesh.visible = false;
      this.root.add(simMesh);

      this.panelTwins.push({ name: pName, skinnedMesh: skMesh, simMesh, simGeo, renderToSim });
    }

    this.simCount = simPositionsList.length / 3;
    this.rawBasePos = new Float32Array(simPositionsList);
    this.basePos = new Float32Array(simPositionsList);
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
    this.triPushX = new Float32Array(this.simCount);
    this.triPushY = new Float32Array(this.simCount);
    this.triPushZ = new Float32Array(this.simCount);
    this.triPushW = new Float32Array(this.simCount);

    // Style-graded tether & maxDev envelopes
    const legTether =
      this.bottomType === 'slim-jeans'
        ? 0.18
        : this.bottomType === 'joggers'
        ? 0.16
        : this.bottomType === 'wide-trousers' || this.bottomType === 'athletic-shorts'
        ? 0.10
        : 0.14;
    const legMaxDev =
      this.bottomType === 'slim-jeans'
        ? 0.036
        : this.bottomType === 'joggers'
        ? 0.042
        : this.bottomType === 'wide-trousers' || this.bottomType === 'athletic-shorts'
        ? 0.072
        : 0.046;

    const anchors: number[] = [];
    for (let i = 0; i < this.simCount; i++) {
      const y = this.basePos[i * 3 + 1];
      if (y >= m.yWaist - 0.018) {
        this.invMass[i] = 0.0;
        this.tetherW[i] = 1.0;
        this.maxDev[i] = 0.0;
        anchors.push(i);
      } else {
        this.invMass[i] = 1.0;
        if (y >= m.yCrotch - 0.02) {
          this.tetherW[i] = 0.22;
          this.maxDev[i] = 0.032;
        } else if (m.hasRibCuffs && y < m.yHem + 0.12) {
          this.tetherW[i] = 0.28;
          this.maxDev[i] = 0.022;
        } else {
          const hemFrac = smoothstep(m.yCrotch, m.yHem, y);
          this.tetherW[i] = legTether * (1 - hemFrac * 0.45);
          this.maxDev[i] = legMaxDev * (0.85 + hemFrac * 0.55);
        }
      }
    }
    if (anchors.length === 0) anchors.push(0);

    for (let i = 0; i < this.simCount; i++) {
      let best = anchors[0];
      let bestD2 = Infinity;
      const ix = this.basePos[i * 3], iy = this.basePos[i * 3 + 1], iz = this.basePos[i * 3 + 2];
      for (let k = 0; k < anchors.length; k++) {
        const a = anchors[k];
        const dx = ix - this.basePos[a * 3], dy = iy - this.basePos[a * 3 + 1], dz = iz - this.basePos[a * 3 + 2];
        const d2 = dx * dx + dy * dy + dz * dz;
        if (d2 < bestD2) { bestD2 = d2; best = a; }
      }
      this.lraAnchor[i] = best;
      this.lraMaxDist[i] = Math.sqrt(bestD2) * 1.045;
    }

    // Build structural edges + opposite-triangle bending hinges
    const edgeMap = new Map<string, number[]>();
    const edgesA: number[] = [];
    const edgesB: number[] = [];
    const registerEdge = (u: number, v: number, opp: number) => {
      const lo = u < v ? u : v;
      const hi = u < v ? v : u;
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
      const a = this.simTris[t], b = this.simTris[t + 1], c = this.simTris[t + 2];
      registerEdge(a, b, c);
      registerEdge(b, c, a);
      registerEdge(c, a, b);
    }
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

    this.bones.hips.updateMatrixWorld(true);
    const invBoneBind = this.bones.all.map((b) => new THREE.Matrix4().copy(b.matrixWorld).invert());

    // Bind leg cuff rings
    for (const skMesh of slaveMeshes) {
      const pName = this.panelKey(skMesh);
      const srcGeo = skMesh.geometry;
      const posAttr = srcGeo.attributes.position as THREE.BufferAttribute;
      const count = posAttr.count;
      const parentSimIdx = new Int32Array(count);
      const restOffset = new Float32Array(count * 3);
      const localOffset = new Float32Array(count * 3);
      const parentBoneIdx = new Int32Array(count);
      const flagWant = pName === 'leftLegCuff' ? 4 : 8;

      const candidates: number[] = [];
      for (let s = 0; s < this.simCount; s++) {
        if ((this.simPartFlags[s] & flagWant) !== 0 && this.basePos[s * 3 + 1] < m.yHem + 0.08) {
          candidates.push(s);
        }
      }
      if (candidates.length === 0) candidates.push(0);

      for (let i = 0; i < count; i++) {
        const px = posAttr.getX(i), py = posAttr.getY(i), pz = posAttr.getZ(i);
        let best = candidates[0];
        let bestD2 = Infinity;
        for (let k = 0; k < candidates.length; k++) {
          const s = candidates[k];
          const d2 = (px - this.basePos[s * 3]) ** 2 + (py - this.basePos[s * 3 + 1]) ** 2 + (pz - this.basePos[s * 3 + 2]) ** 2;
          if (d2 < bestD2) { bestD2 = d2; best = s; }
        }
        parentSimIdx[i] = best;
        const bIdx = this.simSkinIdx[best * 4];
        parentBoneIdx[i] = bIdx;
        const ox = px - this.basePos[best * 3];
        const oy = py - this.basePos[best * 3 + 1];
        const oz = pz - this.basePos[best * 3 + 2];
        restOffset[i * 3] = ox; restOffset[i * 3 + 1] = oy; restOffset[i * 3 + 2] = oz;
        const mag = Math.hypot(ox, oy, oz);
        const off = new THREE.Vector3(ox, oy, oz).transformDirection(invBoneBind[bIdx]).multiplyScalar(mag);
        localOffset[i * 3] = off.x; localOffset[i * 3 + 1] = off.y; localOffset[i * 3 + 2] = off.z;
      }

      const simGeo = new THREE.BufferGeometry();
      simGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(posAttr.array), 3));
      simGeo.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(srcGeo.attributes.normal.array), 3));
      simGeo.setAttribute('uv', srcGeo.attributes.uv.clone());
      if (srcGeo.attributes.color) simGeo.setAttribute('color', srcGeo.attributes.color.clone());
      if (srcGeo.index) simGeo.setIndex(srcGeo.index.clone());

      const simMesh = new THREE.Mesh(simGeo, skMesh.material);
      simMesh.name = `bottom_${pName}_cloth`;
      simMesh.userData.panel = pName;
      simMesh.userData.slot = 'bottom';
      simMesh.castShadow = true;
      simMesh.receiveShadow = true;
      simMesh.frustumCulled = false;
      simMesh.visible = false;
      this.root.add(simMesh);

      this.slaveTwins.push({ name: pName, skinnedMesh: skMesh, simMesh, simGeo, parentSimIdx, restOffset, localOffset, parentBoneIdx });
    }

    // Bind barycentric surface slaves (fly, leftPocket, rightPocket)
    for (const skMesh of surfaceMeshes) {
      const pName = this.panelKey(skMesh);
      const candTris: number[] = [];
      for (let t = 0; t < this.simTris.length; t += 3) {
        const a = this.simTris[t], b = this.simTris[t + 1], c = this.simTris[t + 2];
        const avgX = (this.basePos[a * 3] + this.basePos[b * 3] + this.basePos[c * 3]) / 3;
        const avgY = (this.basePos[a * 3 + 1] + this.basePos[b * 3 + 1] + this.basePos[c * 3 + 1]) / 3;
        const avgZ = (this.basePos[a * 3 + 2] + this.basePos[b * 3 + 2] + this.basePos[c * 3 + 2]) / 3;
        if (pName === 'fly') {
          if (avgZ > 0.04 && Math.abs(avgX) < 0.08 && avgY > m.yCrotch) candTris.push(t);
        } else if (pName === 'leftPocket') {
          if (avgX > 0.06 && avgY > 0.46 && avgY < 0.74) candTris.push(t);
        } else {
          if (avgX < -0.06 && avgY > 0.46 && avgY < 0.74) candTris.push(t);
        }
      }
      if (candTris.length === 0) continue;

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
        const px = posAttr.getX(i), py = posAttr.getY(i), pz = posAttr.getZ(i);
        let bestT = candTris[0];
        let bestD2 = Infinity;
        let bU = 1, bV = 0, bW = 0, bCx = 0, bCy = 0, bCz = 0;
        for (let k = 0; k < candTris.length; k++) {
          const t = candTris[k];
          const ia = this.simTris[t] * 3, ib = this.simTris[t + 1] * 3, ic = this.simTris[t + 2] * 3;
          const [cx, cy, cz, u, v, w] = closestPointOnTri(
            px, py, pz,
            this.basePos[ia], this.basePos[ia + 1], this.basePos[ia + 2],
            this.basePos[ib], this.basePos[ib + 1], this.basePos[ib + 2],
            this.basePos[ic], this.basePos[ic + 1], this.basePos[ic + 2]
          );
          const d2 = (px - cx) ** 2 + (py - cy) ** 2 + (pz - cz) ** 2;
          if (d2 < bestD2) { bestD2 = d2; bestT = t; bU = u; bV = v; bW = w; bCx = cx; bCy = cy; bCz = cz; }
        }
        const a = this.simTris[bestT], b = this.simTris[bestT + 1], c = this.simTris[bestT + 2];
        triA[i] = a; triB[i] = b; triC[i] = c;
        baryU[i] = bU; baryV[i] = bV; baryW[i] = bW;
        const a3 = a * 3, b3 = b * 3, c3 = c * 3;
        let nx = this.restNormals[a3] * bU + this.restNormals[b3] * bV + this.restNormals[c3] * bW;
        let ny = this.restNormals[a3 + 1] * bU + this.restNormals[b3 + 1] * bV + this.restNormals[c3 + 1] * bW;
        let nz = this.restNormals[a3 + 2] * bU + this.restNormals[b3 + 2] * bV + this.restNormals[c3 + 2] * bW;
        const nl = Math.hypot(nx, ny, nz) || 1;
        nx /= nl; ny /= nl; nz /= nl;
        const proj = (px - bCx) * nx + (py - bCy) * ny + (pz - bCz) * nz;
        normalHeight[i] = clamp(proj, 0.001, pName === 'fly' ? 0.008 : 0.015);
      }

      const simGeo = new THREE.BufferGeometry();
      simGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(posAttr.array), 3));
      simGeo.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(srcGeo.attributes.normal.array), 3));
      simGeo.setAttribute('uv', srcGeo.attributes.uv.clone());
      if (srcGeo.attributes.color) simGeo.setAttribute('color', srcGeo.attributes.color.clone());
      if (srcGeo.index) simGeo.setIndex(srcGeo.index.clone());

      const simMesh = new THREE.Mesh(simGeo, skMesh.material);
      simMesh.name = `bottom_${pName}_cloth`;
      simMesh.userData.panel = pName;
      simMesh.userData.slot = 'bottom';
      simMesh.castShadow = true;
      simMesh.receiveShadow = true;
      simMesh.frustumCulled = false;
      simMesh.visible = false;
      this.root.add(simMesh);

      this.surfaceSlaves.push({ name: pName, skinnedMesh: skMesh, simMesh, simGeo, triA, triB, triC, baryU, baryV, baryW, normalHeight });
    }

    // Bind seam-locked waistband rings
    if (waistMesh && waistPos) {
      const stride = this.waistStride;
      const ringCount = Math.floor(waistPos.count / stride);
      this.waistRingCount = ringCount;
      if (ringCount >= 4) {
        const ringAnchor = new Int32Array(ringCount);
        const ringBoneIdx = new Int32Array(ringCount);
        const localOffset = new Float32Array(ringCount * stride * 3);
        for (let r = 0; r < ringCount; r++) {
          const baseV = r * stride;
          const bx = waistPos.getX(baseV), by = waistPos.getY(baseV), bz = waistPos.getZ(baseV);
          let bestA = anchors[0];
          let bestD2 = Infinity;
          for (let k = 0; k < anchors.length; k++) {
            const s = anchors[k];
            const d2 = (bx - this.basePos[s * 3]) ** 2 + (by - this.basePos[s * 3 + 1]) ** 2 + (bz - this.basePos[s * 3 + 2]) ** 2;
            if (d2 < bestD2) { bestD2 = d2; bestA = s; }
          }
          ringAnchor[r] = bestA;
          const bIdx = this.simSkinIdx[bestA * 4];
          ringBoneIdx[r] = bIdx;
          const ax = this.basePos[bestA * 3], ay = this.basePos[bestA * 3 + 1], az = this.basePos[bestA * 3 + 2];
          for (let j = 0; j < stride; j++) {
            const vi = baseV + j;
            const ox = waistPos.getX(vi) - ax;
            const oy = waistPos.getY(vi) - ay;
            const oz = waistPos.getZ(vi) - az;
            const mag = Math.hypot(ox, oy, oz);
            if (mag > 1e-6) {
              const off = new THREE.Vector3(ox, oy, oz).transformDirection(invBoneBind[bIdx]).multiplyScalar(mag);
              localOffset[vi * 3] = off.x; localOffset[vi * 3 + 1] = off.y; localOffset[vi * 3 + 2] = off.z;
            }
          }
        }

        const wSrc = waistMesh.geometry;
        const wSimGeo = new THREE.BufferGeometry();
        wSimGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(waistPos.array), 3));
        wSimGeo.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(wSrc.attributes.normal.array), 3));
        wSimGeo.setAttribute('uv', wSrc.attributes.uv.clone());
        if (wSrc.attributes.color) wSimGeo.setAttribute('color', wSrc.attributes.color.clone());
        if (wSrc.index) wSimGeo.setIndex(wSrc.index.clone());

        const wSimMesh = new THREE.Mesh(wSimGeo, waistMesh.material);
        wSimMesh.name = 'bottom_waistband_cloth';
        wSimMesh.userData.panel = 'waistband';
        wSimMesh.userData.slot = 'bottom';
        wSimMesh.castShadow = true;
        wSimMesh.receiveShadow = true;
        wSimMesh.frustumCulled = false;
        wSimMesh.visible = false;
        this.root.add(wSimMesh);

        this.waistRingAnchor = ringAnchor;
        this.waistRingBoneIdx = ringBoneIdx;
        this.waistLocalOffset = localOffset;
        this.waistSimGeo = wSimGeo;
        this.waistSimMesh = wSimMesh;
      }
    }
  }

  private recomputeRestLengths(): void {
    for (let e = 0; e < this.edgeA.length; e++) {
      const ia = this.edgeA[e] * 3, ib = this.edgeB[e] * 3;
      this.edgeRest[e] = Math.max(
        Math.hypot(this.basePos[ib] - this.basePos[ia], this.basePos[ib + 1] - this.basePos[ia + 1], this.basePos[ib + 2] - this.basePos[ia + 2]),
        0.004
      );
    }
    for (let e = 0; e < this.bendA.length; e++) {
      const ia = this.bendA[e] * 3, ib = this.bendB[e] * 3;
      this.bendRest[e] = Math.max(
        Math.hypot(this.basePos[ib] - this.basePos[ia], this.basePos[ib + 1] - this.basePos[ia + 1], this.basePos[ib + 2] - this.basePos[ia + 2]),
        0.004
      );
    }
    for (let i = 0; i < this.simCount; i++) {
      const a = this.lraAnchor[i];
      const d = Math.hypot(
        this.basePos[i * 3] - this.basePos[a * 3],
        this.basePos[i * 3 + 1] - this.basePos[a * 3 + 1],
        this.basePos[i * 3 + 2] - this.basePos[a * 3 + 2]
      );
      this.lraMaxDist[i] = d * 1.045;
    }
  }

  setMaterial(mat: THREE.Material): void {
    for (const tw of this.panelTwins) tw.simMesh.material = mat;
    for (const sl of this.slaveTwins) sl.simMesh.material = mat;
    for (const sf of this.surfaceSlaves) sf.simMesh.material = mat;
    if (this.waistSimMesh) this.waistSimMesh.material = mat;
  }

  getClothRaycastOverrides(): THREE.Mesh[] {
    if (!this.active) return [];
    const out: THREE.Mesh[] = [];
    for (const tw of this.panelTwins) out.push(tw.simMesh);
    for (const sl of this.slaveTwins) out.push(sl.simMesh);
    for (const sf of this.surfaceSlaves) out.push(sf.simMesh);
    if (this.waistSimMesh) out.push(this.waistSimMesh);
    return out;
  }

  refitBodyColliders(mannequinMesh: THREE.SkinnedMesh | null, conformRest = false): void {
    this.activeMannequinMesh = mannequinMesh;

    const savedRootRot = this.root.rotation.clone();
    const savedPos = this.bones.hips.position.clone();
    const savedQuats = this.bones.all.map((b) => b.quaternion.clone());

    this.root.rotation.set(0, 0, 0);
    for (const b of this.bones.all) b.quaternion.identity();
    this.bones.hips.position.set(0, 0.94, 0);
    this.root.updateMatrixWorld(true);

    this.updateCapsulesFrom(mannequinMesh);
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

  private conformRestToBody(mannequinMesh: THREE.SkinnedMesh): void {
    const m = BOTTOM_METRICS[this.bottomType];
    const bodyField = buildMannequinBodyField(mannequinMesh, this.bones);
    this.simPos.set(this.rawBasePos);

    for (let i = 0; i < this.simCount; i++) {
      const i3 = i * 3;
      let x = this.simPos[i3];
      let y = this.simPos[i3 + 1];
      let z = this.simPos[i3 + 2];
      const hit = bodyField.queryClosestSurface(x, y, z, { excludeArms: true, excludeHead: true, maxSearchCells: 3 });
      if (hit.hit && hit.dist < 0.14) {
        if (y >= m.yCrotch + 0.03) {
          // Snap outward when inside or too close; otherwise gently snug waistband/pelvis
          const tgt = y >= m.yWaist - 0.06 ? 0.005 : 0.0075;
          if (hit.signedDist < tgt) {
            x = hit.x + hit.nx * tgt;
            z = hit.z + hit.nz * tgt;
          } else {
            x += (hit.x + hit.nx * tgt - x) * 0.65;
            z += (hit.z + hit.nz * tgt - z) * 0.65;
          }
        } else if (hit.signedDist < 0.010) {
          // Outward-only push on legs preserves wide/straight/jogger silhouettes!
          x = hit.x + hit.nx * 0.010;
          z = hit.z + hit.nz * 0.010;
        }
      }
      this.simPos[i3] = x;
      this.simPos[i3 + 1] = y;
      this.simPos[i3 + 2] = z;
    }

    this.tmpInvRoot.copy(this.root.matrixWorld).invert();
    updateBoneFittedCapsules(this.capsules, this.bones, this.tmpInvRoot, LEG_MARGIN, true);
    for (let i = 0; i < this.simCount; i++) {
      this.projectVertexAgainstCapsules(this.simPos, i, this.invMass[i] === 0 ? PELVIS_MARGIN * 0.65 : LEG_MARGIN);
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

    // Update surface slaves (fly, cargo pockets)
    for (const sf of this.surfaceSlaves) {
      const skAttr = sf.skinnedMesh.geometry.attributes.position as THREE.BufferAttribute;
      const arr = skAttr.array as Float32Array;
      for (let i = 0; i < sf.triA.length; i++) {
        const a3 = sf.triA[i] * 3, b3 = sf.triB[i] * 3, c3 = sf.triC[i] * 3;
        const u = sf.baryU[i], v = sf.baryV[i], w = sf.baryW[i];
        const bx = this.basePos[a3] * u + this.basePos[b3] * v + this.basePos[c3] * w;
        const by = this.basePos[a3 + 1] * u + this.basePos[b3 + 1] * v + this.basePos[c3 + 1] * w;
        const bz = this.basePos[a3 + 2] * u + this.basePos[b3 + 2] * v + this.basePos[c3 + 2] * w;
        let nx = this.restNormals[a3] * u + this.restNormals[b3] * v + this.restNormals[c3] * w;
        let ny = this.restNormals[a3 + 1] * u + this.restNormals[b3 + 1] * v + this.restNormals[c3 + 1] * w;
        let nz = this.restNormals[a3 + 2] * u + this.restNormals[b3 + 2] * v + this.restNormals[c3 + 2] * w;
        const nl = Math.hypot(nx, ny, nz) || 1;
        const nh = sf.normalHeight[i];
        arr[i * 3] = bx + (nx / nl) * nh;
        arr[i * 3 + 1] = by + (ny / nl) * nh;
        arr[i * 3 + 2] = bz + (nz / nl) * nh;
      }
      skAttr.needsUpdate = true;
      sf.skinnedMesh.geometry.computeVertexNormals();
      const sPos = sf.simGeo.attributes.position as THREE.BufferAttribute;
      (sPos.array as Float32Array).set(arr);
      sPos.needsUpdate = true;
      sf.simGeo.computeVertexNormals();
    }

    // Idempotent seam-locked waistband conform from rawBasePos
    if (
      this.waistMesh &&
      this.waistBasePos &&
      this.waistRingAnchor &&
      this.waistRingBoneIdx &&
      this.waistLocalOffset &&
      this.waistRingCount >= 4
    ) {
      const posAttr = this.waistMesh.geometry.attributes.position as THREE.BufferAttribute;
      const arr = posAttr.array as Float32Array;
      const base = this.waistBasePos;
      const stride = this.waistStride;
      const nRings = this.waistRingCount;
      const anchors = this.waistRingAnchor;
      const dX = new Float32Array(nRings);
      const dY = new Float32Array(nRings);
      const dZ = new Float32Array(nRings);
      for (let r = 0; r < nRings; r++) {
        const a3 = anchors[r] * 3;
        dX[r] = this.basePos[a3] - this.rawBasePos[a3];
        dY[r] = this.basePos[a3 + 1] - this.rawBasePos[a3 + 1];
        dZ[r] = this.basePos[a3 + 2] - this.rawBasePos[a3 + 2];
      }
      const loopN = nRings - 1;
      const tX = new Float32Array(nRings);
      const tY = new Float32Array(nRings);
      const tZ = new Float32Array(nRings);
      for (let pass = 0; pass < 3; pass++) {
        tX.set(dX); tY.set(dY); tZ.set(dZ);
        for (let r = 0; r < loopN; r++) {
          const pr = (r - 1 + loopN) % loopN;
          const nx = (r + 1) % loopN;
          dX[r] = tX[r] * 0.64 + 0.18 * (tX[pr] + tX[nx]);
          dY[r] = tY[r] * 0.64 + 0.18 * (tY[pr] + tY[nx]);
          dZ[r] = tZ[r] * 0.64 + 0.18 * (tZ[pr] + tZ[nx]);
        }
        dX[loopN] = dX[0]; dY[loopN] = dY[0]; dZ[loopN] = dZ[0];
      }
      for (let r = 0; r < nRings; r++) {
        for (let j = 0; j < stride; j++) {
          const v3 = (r * stride + j) * 3;
          arr[v3] = base[v3] + dX[r];
          arr[v3 + 1] = base[v3 + 1] + dY[r];
          arr[v3 + 2] = base[v3 + 2] + dZ[r];
        }
      }
      posAttr.needsUpdate = true;
      this.waistMesh.geometry.computeVertexNormals();

      this.bones.hips.updateMatrixWorld(true);
      const invBoneBind = this.bones.all.map((b) => new THREE.Matrix4().copy(b.matrixWorld).invert());
      const lOff = this.waistLocalOffset;
      for (let r = 0; r < nRings; r++) {
        const a3 = anchors[r] * 3;
        const ax = this.basePos[a3], ay = this.basePos[a3 + 1], az = this.basePos[a3 + 2];
        const invMat = invBoneBind[this.waistRingBoneIdx[r]];
        for (let j = 0; j < stride; j++) {
          const v3 = (r * stride + j) * 3;
          const ox = arr[v3] - ax, oy = arr[v3 + 1] - ay, oz = arr[v3 + 2] - az;
          const mag = Math.hypot(ox, oy, oz);
          if (mag > 1e-6) {
            this.tmpV.set(ox, oy, oz).transformDirection(invMat).multiplyScalar(mag);
            lOff[v3] = this.tmpV.x; lOff[v3 + 1] = this.tmpV.y; lOff[v3 + 2] = this.tmpV.z;
          } else {
            lOff[v3] = 0; lOff[v3 + 1] = 0; lOff[v3 + 2] = 0;
          }
        }
      }
      if (this.waistSimGeo) {
        const wPos = this.waistSimGeo.attributes.position as THREE.BufferAttribute;
        (wPos.array as Float32Array).set(arr);
        wPos.needsUpdate = true;
        this.waistSimGeo.computeVertexNormals();
      }
    }

    // Update leg cuffs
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
    updateBoneFittedCapsules(this.capsules, this.bones, this.tmpInvRoot, LEG_MARGIN, resetPrev);
  }

  private sampleSkinnedTargets(alpha: number, writeSimDirectly = false): void {
    for (let j = 0; j < this.currBoneMats.length; j++) {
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
      const bx = this.basePos[i3], by = this.basePos[i3 + 1], bz = this.basePos[i3 + 2];
      let tx = 0, ty = 0, tz = 0;
      for (let s = 0; s < 4; s++) {
        const w = this.simSkinW[i * 4 + s];
        if (w <= 0) continue;
        v.set(bx, by, bz).applyMatrix4(this.interpBoneMats[this.simSkinIdx[i * 4 + s]]);
        tx += v.x * w; ty += v.y * w; tz += v.z * w;
      }
      this.targetPos[i3] = tx; this.targetPos[i3 + 1] = ty; this.targetPos[i3 + 2] = tz;
      if (writeSimDirectly) {
        this.simPos[i3] = tx; this.simPos[i3 + 1] = ty; this.simPos[i3 + 2] = tz;
        this.prevPos[i3] = tx; this.prevPos[i3 + 1] = ty; this.prevPos[i3 + 2] = tz;
        this.vel[i3] = 0; this.vel[i3 + 1] = 0; this.vel[i3 + 2] = 0;
      }
    }
  }

  private projectVertexAgainstCapsules(X: Float32Array, i: number, legMargin: number): void {
    const i3 = i * 3;
    let wx = X[i3], wy = X[i3 + 1], wz = X[i3 + 2];
    for (let cIdx = 0; cIdx < this.lowerCapsules.length; cIdx++) {
      const c = this.lowerCapsules[cIdx];
      if (wx < c.minX || wx > c.maxX || wy < c.minY || wy > c.maxY || wz < c.minZ || wz > c.maxZ) continue;
      const margin = c.isLeg ? legMargin : PELVIS_MARGIN;
      const ax = c.curA[0], ay = c.curA[1], az = c.curA[2];
      const abx = c.curB[0] - ax, aby = c.curB[1] - ay, abz = c.curB[2] - az;
      const lenSq = abx * abx + aby * aby + abz * abz || 1e-10;
      const t = clamp(((wx - ax) * abx + (wy - ay) * aby + (wz - az) * abz) / lenSq, 0, 1);
      const cx = ax + abx * t, cy = ay + aby * t, cz = az + abz * t;
      const dx = wx - cx, dy = wy - cy, dz = wz - cz;
      const dSq = dx * dx + dy * dy + dz * dz;
      const rad = c.radius + margin;
      if (dSq >= rad * rad) continue;
      const invD = 1 / Math.sqrt(Math.max(1e-10, dSq));
      wx = cx + dx * invD * rad;
      wy = cy + dy * invD * rad;
      wz = cz + dz * invD * rad;
    }
    X[i3] = wx; X[i3 + 1] = wy; X[i3 + 2] = wz;
  }

  private projectTrianglesAgainstCapsules(X: Float32Array, legMargin: number): void {
    const tris = this.simTris;
    const invM = this.invMass;
    const res = this.triSegOut;
    const pxArr = this.triPushX, pyArr = this.triPushY, pzArr = this.triPushZ, pwArr = this.triPushW;
    pxArr.fill(0); pyArr.fill(0); pzArr.fill(0); pwArr.fill(0);

    for (let t = 0; t < tris.length; t += 3) {
      const va = tris[t], vb = tris[t + 1], vc = tris[t + 2];
      const wA = invM[va], wB = invM[vb], wC = invM[vc];
      if (wA === 0 || wB === 0 || wC === 0) continue;

      const a3 = va * 3, b3 = vb * 3, c3 = vc * 3;
      const ax = X[a3], ay = X[a3 + 1], az = X[a3 + 2];
      const bx = X[b3], by = X[b3 + 1], bz = X[b3 + 2];
      const cx = X[c3], cy = X[c3 + 1], cz = X[c3 + 2];
      const tLoX = Math.min(ax, bx, cx), tHiX = Math.max(ax, bx, cx);
      const tLoY = Math.min(ay, by, cy), tHiY = Math.max(ay, by, cy);
      const tLoZ = Math.min(az, bz, cz), tHiZ = Math.max(az, bz, cz);

      for (let cIdx = 0; cIdx < this.lowerCapsules.length; cIdx++) {
        const cap = this.lowerCapsules[cIdx];
        if (tHiX < cap.minX || tLoX > cap.maxX || tHiY < cap.minY || tLoY > cap.maxY || tHiZ < cap.minZ || tLoZ > cap.maxZ) continue;
        closestTriSegment(ax, ay, az, bx, by, bz, cx, cy, cz, cap.curA[0], cap.curA[1], cap.curA[2], cap.curB[0], cap.curB[1], cap.curB[2], res);
        const margin = cap.isLeg ? legMargin : PELVIS_MARGIN;
        const rad = cap.radius + margin;
        if (res.distSq >= rad * rad) continue;

        let nx: number, ny: number, nz: number, push: number;
        if (res.pierced || res.distSq < 1e-10) {
          const qx = cap.curA[0] + (cap.curB[0] - cap.curA[0]) * res.tSeg;
          const qy = cap.curA[1] + (cap.curB[1] - cap.curA[1]) * res.tSeg;
          const qz = cap.curA[2] + (cap.curB[2] - cap.curA[2]) * res.tSeg;
          nx = (ax + bx + cx) / 3 - qx; ny = (ay + by + cy) / 3 - qy; nz = (az + bz + cz) / 3 - qz;
          const nl = Math.hypot(nx, ny, nz) || 1;
          nx /= nl; ny /= nl; nz /= nl;
          push = Math.min(rad * 0.45, 0.036);
        } else {
          const dist = Math.sqrt(res.distSq);
          nx = res.dx / dist; ny = res.dy / dist; nz = res.dz / dist;
          push = Math.min(rad - dist, 0.036);
        }
        const denom = Math.max(wA * res.u * res.u + wB * res.v * res.v + wC * res.w * res.w, 0.33);
        const scale = push / denom;
        pxArr[va] += nx * scale * wA * res.u; pyArr[va] += ny * scale * wA * res.u; pzArr[va] += nz * scale * wA * res.u; pwArr[va] += wA * res.u;
        pxArr[vb] += nx * scale * wB * res.v; pyArr[vb] += ny * scale * wB * res.v; pzArr[vb] += nz * scale * wB * res.v; pwArr[vb] += wB * res.v;
        pxArr[vc] += nx * scale * wC * res.w; pyArr[vc] += ny * scale * wC * res.w; pzArr[vc] += nz * scale * wC * res.w; pwArr[vc] += wC * res.w;
      }
    }

    for (let i = 0; i < this.simCount; i++) {
      const w = pwArr[i];
      if (w <= 1e-6 || invM[i] === 0) continue;
      const invW = 1 / Math.max(1, w);
      let px = pxArr[i] * invW, py = pyArr[i] * invW, pz = pzArr[i] * invW;
      const mag = Math.hypot(px, py, pz);
      if (mag > 0.040) { const sc = 0.040 / mag; px *= sc; py *= sc; pz *= sc; }
      const i3 = i * 3;
      X[i3] += px; X[i3 + 1] += py; X[i3 + 2] += pz;
    }
  }

  private recomputeSmoothSimNormals(pos: Float32Array, out: Float32Array): void {
    out.fill(0);
    const tris = this.simTris;
    for (let t = 0; t < tris.length; t += 3) {
      const a = tris[t] * 3, b = tris[t + 1] * 3, c = tris[t + 2] * 3;
      const abx = pos[b] - pos[a], aby = pos[b + 1] - pos[a + 1], abz = pos[b + 2] - pos[a + 2];
      const acx = pos[c] - pos[a], acy = pos[c + 1] - pos[a + 1], acz = pos[c + 2] - pos[a + 2];
      const nx = aby * acz - abz * acy, ny = abz * acx - abx * acz, nz = abx * acy - aby * acx;
      out[a] += nx; out[a + 1] += ny; out[a + 2] += nz;
      out[b] += nx; out[b + 1] += ny; out[b + 2] += nz;
      out[c] += nx; out[c + 1] += ny; out[c + 2] += nz;
    }
    for (let i = 0; i < this.simCount; i++) {
      const i3 = i * 3;
      const l = Math.hypot(out[i3], out[i3 + 1], out[i3 + 2]) || 1;
      out[i3] /= l; out[i3 + 1] /= l; out[i3 + 2] /= l;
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
        const s3 = r2s[i] * 3, i3 = i * 3;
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
        const ox = sl.localOffset[i * 3], oy = sl.localOffset[i * 3 + 1], oz = sl.localOffset[i * 3 + 2];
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

    for (const sf of this.surfaceSlaves) {
      const posAttr = sf.simGeo.attributes.position as THREE.BufferAttribute;
      const pArr = posAttr.array as Float32Array;
      for (let i = 0; i < sf.triA.length; i++) {
        const a3 = sf.triA[i] * 3, b3 = sf.triB[i] * 3, c3 = sf.triC[i] * 3;
        const u = sf.baryU[i], bv = sf.baryV[i], w = sf.baryW[i];
        const bx = this.simPos[a3] * u + this.simPos[b3] * bv + this.simPos[c3] * w;
        const by = this.simPos[a3 + 1] * u + this.simPos[b3 + 1] * bv + this.simPos[c3 + 1] * w;
        const bz = this.simPos[a3 + 2] * u + this.simPos[b3 + 2] * bv + this.simPos[c3 + 2] * w;
        let nx = this.simNormals[a3] * u + this.simNormals[b3] * bv + this.simNormals[c3] * w;
        let ny = this.simNormals[a3 + 1] * u + this.simNormals[b3 + 1] * bv + this.simNormals[c3 + 1] * w;
        let nz = this.simNormals[a3 + 2] * u + this.simNormals[b3 + 2] * bv + this.simNormals[c3 + 2] * w;
        const nl = Math.hypot(nx, ny, nz) || 1;
        const nh = sf.normalHeight[i];
        pArr[i * 3] = bx + (nx / nl) * nh;
        pArr[i * 3 + 1] = by + (ny / nl) * nh;
        pArr[i * 3 + 2] = bz + (nz / nl) * nh;
      }
      posAttr.needsUpdate = true;
      sf.simGeo.computeVertexNormals();
    }

    if (
      this.waistSimGeo &&
      this.waistRingAnchor &&
      this.waistRingBoneIdx &&
      this.waistLocalOffset &&
      this.waistRingCount >= 4
    ) {
      const posAttr = this.waistSimGeo.attributes.position as THREE.BufferAttribute;
      const pArr = posAttr.array as Float32Array;
      const lOff = this.waistLocalOffset;
      for (let r = 0; r < this.waistRingCount; r++) {
        const a3 = this.waistRingAnchor[r] * 3;
        const ax = this.simPos[a3], ay = this.simPos[a3 + 1], az = this.simPos[a3 + 2];
        const bMat = this.currBoneMats[this.waistRingBoneIdx[r]];
        for (let j = 0; j < this.waistStride; j++) {
          const v3 = (r * this.waistStride + j) * 3;
          const ox = lOff[v3], oy = lOff[v3 + 1], oz = lOff[v3 + 2];
          const mag = Math.hypot(ox, oy, oz);
          if (mag > 1e-6) {
            v.set(ox, oy, oz).transformDirection(bMat).multiplyScalar(mag);
            pArr[v3] = ax + v.x; pArr[v3 + 1] = ay + v.y; pArr[v3 + 2] = az + v.z;
          } else {
            pArr[v3] = ax; pArr[v3 + 1] = ay; pArr[v3 + 2] = az;
          }
        }
      }
      posAttr.needsUpdate = true;
      this.waistSimGeo.computeVertexNormals();
    }
  }

  private stepInternal(dt: number, settings: ClothSimSettings, substeps: number, itersPerSub: number): void {
    const m = BOTTOM_METRICS[this.bottomType];
    const totalDt = clamp(dt, 1 / 240, 1 / 30);
    const h = totalDt / substeps;
    const h2 = h * h;
    const alphaStretch = 0.00002 / (Math.max(5, settings.stretchStiffness) * h2);
    const alphaBend = 0.005 / (Math.max(0.05, settings.bendStiffness) * h2);
    const velDamp = Math.exp(-1.5 * h);
    const gravityY = -settings.gravity * 0.25;
    const windZ = (-0.22 - 0.16 * Math.cos(this.time * 2.1)) * settings.wind;
    const X = this.simPos, P = this.prevPos, V = this.vel, T = this.targetPos, N = this.simNormals, invM = this.invMass;
    const leftLegs = this.lowerCapsules.filter((c) => c.isLeg && c.label.endsWith('_L'));
    const rightLegs = this.lowerCapsules.filter((c) => c.isLeg && c.label.endsWith('_R'));

    for (let sub = 0; sub < substeps; sub++) {
      this.sampleSkinnedTargets((sub + 1) / substeps, false);
      updateBoneFittedCapsules(this.capsules, this.bones, this.tmpInvRoot, LEG_MARGIN, false);

      for (let i = 0; i < this.simCount; i++) {
        const i3 = i * 3;
        if (invM[i] === 0) {
          P[i3] = T[i3]; P[i3 + 1] = T[i3 + 1]; P[i3 + 2] = T[i3 + 2];
          X[i3] = T[i3]; X[i3 + 1] = T[i3 + 1]; X[i3 + 2] = T[i3 + 2];
          V[i3] = 0; V[i3 + 1] = 0; V[i3 + 2] = 0;
          continue;
        }
        P[i3] = X[i3]; P[i3 + 1] = X[i3 + 1]; P[i3 + 2] = X[i3 + 2];
        const vn = (windZ - V[i3 + 2]) * N[i3 + 2];
        V[i3] *= velDamp;
        V[i3 + 1] = (V[i3 + 1] + gravityY * h) * velDamp;
        V[i3 + 2] = (V[i3 + 2] + N[i3 + 2] * vn * 0.06 * h) * velDamp;
        X[i3] += V[i3] * h; X[i3 + 1] += V[i3 + 1] * h; X[i3 + 2] += V[i3 + 2] * h;
      }

      this.edgeLambda.fill(0);
      this.bendLambda.fill(0);
      for (let it = 0; it < itersPerSub; it++) {
        for (let e = 0; e < this.edgeA.length; e++) {
          const a = this.edgeA[e], b = this.edgeB[e];
          const wA = invM[a], wB = invM[b], wSum = wA + wB;
          if (wSum === 0) continue;
          const ia = a * 3, ib = b * 3;
          const dx = X[ib] - X[ia], dy = X[ib + 1] - X[ia + 1], dz = X[ib + 2] - X[ia + 2];
          const len = Math.sqrt(dx * dx + dy * dy + dz * dz) + 1e-7;
          const rest = this.edgeRest[e];
          const dl = -(len - rest + alphaStretch * this.edgeLambda[e]) / (wSum + alphaStretch);
          this.edgeLambda[e] += dl;
          let s = dl / len;
          if (len > rest * 1.05) {
            const limitS = -((len - rest * 1.05) * 0.9) / (len * wSum);
            if (Math.abs(limitS) > Math.abs(s)) s = limitS;
          }
          X[ia] -= dx * s * wA; X[ia + 1] -= dy * s * wA; X[ia + 2] -= dz * s * wA;
          X[ib] += dx * s * wB; X[ib + 1] += dy * s * wB; X[ib + 2] += dz * s * wB;
        }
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
        for (let i = 0; i < this.simCount; i++) {
          if (invM[i] === 0) continue;
          const i3 = i * 3;
          const k = this.tetherW[i] * 0.28;
          X[i3] += (T[i3] - X[i3]) * k;
          X[i3 + 1] += (T[i3 + 1] - X[i3 + 1]) * k;
          X[i3 + 2] += (T[i3 + 2] - X[i3 + 2]) * k;

          const a3 = this.lraAnchor[i] * 3;
          const ax = X[i3] - X[a3], ay = X[i3 + 1] - X[a3 + 1], az = X[i3 + 2] - X[a3 + 2];
          const ad = Math.sqrt(ax * ax + ay * ay + az * az);
          if (ad > this.lraMaxDist[i] && ad > 1e-6) {
            const sc = this.lraMaxDist[i] / ad;
            X[i3] = X[a3] + ax * sc; X[i3 + 1] = X[a3 + 1] + ay * sc; X[i3 + 2] = X[a3 + 2] + az * sc;
          }

          const md = this.maxDev[i];
          if (md > 0) {
            const tx = X[i3] - T[i3], ty = X[i3 + 1] - T[i3 + 1], tz = X[i3 + 2] - T[i3 + 2];
            const td = Math.sqrt(tx * tx + ty * ty + tz * tz);
            if (td > md && td > 1e-6) {
              const sc = md / td;
              X[i3] = X[i3] * 0.28 + (T[i3] + tx * sc) * 0.72;
              X[i3 + 1] = X[i3 + 1] * 0.28 + (T[i3 + 1] + ty * sc) * 0.72;
              X[i3 + 2] = X[i3 + 2] * 0.28 + (T[i3 + 2] + tz * sc) * 0.72;
            }
          }

          // Anti-tunneling guard against matching-side leg bone axes below crotch
          const flags = this.simPartFlags[i];
          if (this.basePos[i3 + 1] < m.yCrotch && (flags & 12) !== 0) {
            const sideCaps = (flags & 4) !== 0 ? leftLegs : rightLegs;
            const txw = T[i3], tyw = T[i3 + 1], tzw = T[i3 + 2];
            for (let cIdx = 0; cIdx < sideCaps.length; cIdx++) {
              const cap = sideCaps[cIdx];
              const axc = cap.curA[0], ayc = cap.curA[1], azc = cap.curA[2];
              const abx = cap.curB[0] - axc, aby = cap.curB[1] - ayc, abz = cap.curB[2] - azc;
              const lenSq = abx * abx + aby * aby + abz * abz || 1e-10;
              const tSeg = clamp(((txw - axc) * abx + (tyw - ayc) * aby + (tzw - azc) * abz) / lenSq, 0, 1);
              const cx = axc + abx * tSeg, cy = ayc + aby * tSeg, cz = azc + abz * tSeg;
              const tdx = txw - cx, tdy = tyw - cy, tdz = tzw - cz;
              const tdSq = tdx * tdx + tdy * tdy + tdz * tdz;
              if (tdSq < 0.22 * 0.22) {
                const xdx = X[i3] - cx, xdy = X[i3 + 1] - cy, xdz = X[i3 + 2] - cz;
                if (xdx * tdx + xdy * tdy + xdz * tdz < 0) {
                  X[i3] = X[i3] * 0.15 + txw * 0.85;
                  X[i3 + 1] = X[i3 + 1] * 0.15 + tyw * 0.85;
                  X[i3 + 2] = X[i3 + 2] * 0.15 + tzw * 0.85;
                  V[i3] *= 0.2; V[i3 + 1] *= 0.2; V[i3 + 2] *= 0.2;
                  break;
                }
              }
            }
          }

          this.projectVertexAgainstCapsules(X, i, LEG_MARGIN);
        }
        if (it === Math.floor(itersPerSub / 2)) {
          this.projectTrianglesAgainstCapsules(X, LEG_MARGIN);
        }
      }

      // Post-collision edge strain limit + final vertex & analytic triangle-capsule projection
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
      const safety = LEG_MARGIN;
      for (let pass = 0; pass < 2; pass++) {
        for (let i = 0; i < this.simCount; i++) {
          if (invM[i] > 0) this.projectVertexAgainstCapsules(X, i, safety);
        }
        this.projectTrianglesAgainstCapsules(X, safety);
      }
      for (let i = 0; i < this.simCount; i++) {
        if (invM[i] > 0) this.projectVertexAgainstCapsules(X, i, safety);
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
        V[i3] = clamp((X[i3] - P[i3]) * invH, -3, 3);
        V[i3 + 1] = clamp((X[i3 + 1] - P[i3 + 1]) * invH, -3, 3);
        V[i3 + 2] = clamp((X[i3 + 2] - P[i3 + 2]) * invH, -3, 3);
      }
    }
  }

  getActiveBackend(): ActiveClothBackend {
    return this.webgpuBackend && !this.webgpuBackend.failed ? this.activeBackend : 'xpbd-cpu';
  }

  private packPinAndSpringTargets(): void {
    const T = this.targetPos;
    if (this.pinnedIndices.length === 0) {
      const pins: number[] = [];
      const springs: number[] = [];
      const stiff: number[] = [];
      for (let i = 0; i < this.simCount; i++) {
        if (this.invMass[i] === 0) {
          pins.push(i);
        } else if (this.tetherW[i] > 0.04) {
          springs.push(i);
          stiff.push(Math.max(4.0, Math.min(28.0, this.tetherW[i] * 55.0)));
        }
      }
      this.pinnedIndices = Uint32Array.from(pins);
      this.springIndices = Uint32Array.from(springs);
      this.springStiffness = Float32Array.from(stiff);
      this.pinTargetsBuf = new Float32Array(pins.length * 3);
      this.springTargetsBuf = new Float32Array(springs.length * 3);
    }
    for (let p = 0; p < this.pinnedIndices.length; p++) {
      const vi = this.pinnedIndices[p] * 3;
      this.pinTargetsBuf[p * 3] = T[vi];
      this.pinTargetsBuf[p * 3 + 1] = T[vi + 1];
      this.pinTargetsBuf[p * 3 + 2] = T[vi + 2];
    }
    for (let s = 0; s < this.springIndices.length; s++) {
      const vi = this.springIndices[s] * 3;
      this.springTargetsBuf[s * 3] = T[vi];
      this.springTargetsBuf[s * 3 + 1] = T[vi + 1];
      this.springTargetsBuf[s * 3 + 2] = T[vi + 2];
    }
  }

  async tryActivateWebGPU(): Promise<{ available: boolean; reason: string }> {
    if (this.webgpuBackend && !this.webgpuBackend.failed) {
      return { available: true, reason: 'NeDO WebGPU Active (pants)' };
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
            capsules: this.lowerCapsules.length > 0 ? this.lowerCapsules : this.capsules,
            initialPinTargets: this.pinTargetsBuf,
            initialSpringTargets: this.springTargetsBuf,
            label: 'loom_pants',
            bodyContactRadius: 0.008,
          });
          if (this.disposed) {
            backend.dispose();
            return false;
          }
          this.webgpuBackend = backend;
          this.activeBackend = 'nedo-webgpu';
          return true;
        } catch (err) {
          console.warn('Pants WebGPU backend unavailable; falling back to XPBD-NeDO CPU.', err);
          this.activeBackend = 'xpbd-cpu';
          return false;
        } finally {
          this.webgpuInitPromise = null;
        }
      })();
    }

    const ok = await this.webgpuInitPromise;
    return ok
      ? { available: true, reason: 'NeDO WebGPU Active (pants)' }
      : { available: false, reason: 'XPBD-NeDO CPU Active (pants)' };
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

  reset(): void {
    this.snapshotBoneMatrices(true);
    this.sampleSkinnedTargets(1.0, true);
    this.initialized = true;
    if (this.webgpuBackend && !this.webgpuBackend.failed) {
      this.packPinAndSpringTargets();
      this.webgpuBackend.reset(
        this.basePos,
        this.lowerCapsules.length > 0 ? this.lowerCapsules : this.capsules,
        this.pinTargetsBuf,
        this.springTargetsBuf
      );
      this.flushToRenderMeshes();
      return;
    }
    const cfg: ClothSimSettings = {
      enabled: true, solver: 'nedo-iter', iterations: 4,
      stretchStiffness: 26, bendStiffness: 0.45, friction: 0.5, wind: 0.15, gravity: 9.81,
    };
    for (let s = 0; s < 6; s++) this.stepInternal(1 / 60, cfg, 2, 2);
    this.recomputeSmoothSimNormals(this.simPos, this.simNormals);
    this.flushToRenderMeshes();
  }

  restoreRestGeometry(): void {
    if (!this.active) return;
    for (const tw of this.panelTwins) { tw.skinnedMesh.visible = true; tw.simMesh.visible = false; }
    for (const sl of this.slaveTwins) { sl.skinnedMesh.visible = true; sl.simMesh.visible = false; }
    for (const sf of this.surfaceSlaves) { sf.skinnedMesh.visible = true; sf.simMesh.visible = false; }
    if (this.waistMesh && this.waistSimMesh) { this.waistMesh.visible = true; this.waistSimMesh.visible = false; }
    this.active = false;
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
        this.lowerCapsules.length > 0 ? this.lowerCapsules : this.capsules,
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
      const itersPerSub = clamp(Math.round(settings.iterations / 2), 2, 3);
      this.stepInternal(dt, settings, 2, itersPerSub);
      this.recomputeSmoothSimNormals(this.simPos, this.simNormals);
      this.flushToRenderMeshes();
    }

    if (!this.active) {
      for (const tw of this.panelTwins) { tw.skinnedMesh.visible = false; tw.simMesh.visible = true; }
      for (const sl of this.slaveTwins) { sl.skinnedMesh.visible = false; sl.simMesh.visible = true; }
      for (const sf of this.surfaceSlaves) { sf.skinnedMesh.visible = false; sf.simMesh.visible = true; }
      if (this.waistMesh && this.waistSimMesh) { this.waistMesh.visible = false; this.waistSimMesh.visible = true; }
      this.active = true;
    }
  }

  measureDiagnostics(): PantsDiagnostics {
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
      nonManifoldEdges: this.nonManifoldCount,
      simVertices: this.simCount,
      simTriangles: this.simTris.length / 3,
      colliderCount: this.capsules.length,
      bottomType: this.bottomType,
    };
  }

  dispose(): void {
    this.disposed = true;
    if (this.webgpuBackend) {
      this.webgpuBackend.dispose();
      this.webgpuBackend = null;
    }
    this.activeBackend = 'xpbd-cpu';
    for (const tw of this.panelTwins) { tw.simGeo.dispose(); tw.simMesh.parent?.remove(tw.simMesh); }
    for (const sl of this.slaveTwins) { sl.simGeo.dispose(); sl.simMesh.parent?.remove(sl.simMesh); }
    for (const sf of this.surfaceSlaves) { sf.simGeo.dispose(); sf.simMesh.parent?.remove(sf.simMesh); }
    if (this.waistSimGeo) { this.waistSimGeo.dispose(); this.waistSimGeo = null; }
    if (this.waistSimMesh) { this.waistSimMesh.parent?.remove(this.waistSimMesh); this.waistSimMesh = null; }
    this.panelTwins = [];
    this.slaveTwins = [];
    this.surfaceSlaves = [];
  }
}
