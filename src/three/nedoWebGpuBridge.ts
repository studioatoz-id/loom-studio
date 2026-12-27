import type { ClothSimSettings } from '../types/studio';
import type { BoneFittedCapsule } from './bodyField';

interface BridgeOptions {
  basePos: Float32Array;
  simTris: Uint32Array;
  pinnedIndices: Uint32Array;
  springIndices: Uint32Array;
  springStiffness: Float32Array;
  capsules: BoneFittedCapsule[];
  initialPinTargets: Float32Array;
  initialSpringTargets: Float32Array;
  label?: string;
  bodyContactRadius?: number;
  clothContactRadius?: number;
}

/**
 * Real WebGPU `nedo-web-sim` backend (loaded lazily ONLY when `navigator.gpu.requestAdapter()` succeeds).
 * Uses `GUIDE.md` §1 animated-character recipe:
 * - `fixedDt = 1/180`, `solverIterations = 5`, `kinematicInterpolation = true`
 * - `refreshMode = 'dat-exact'`, `analyticSurfaceContact = true`
 * - `createWebGLReadbackBridge` triple-buffered non-blocking async staging ring for Three.js WebGLRenderer
 */
export class NeDOWebGPUBackend {
  private world!: import('nedo-web-sim').World;
  private clothBody!: import('nedo-web-sim').ClothBody;
  private readback!: import('nedo-web-sim/webgl').AsyncReadbackBridge;
  private colliderHandles: import('nedo-web-sim').Collider[] = [];
  private springHandles: import('nedo-web-sim').SpringHandle[] = [];
  private pinnedIndices: Uint32Array;
  private springIndices: Uint32Array;
  private hasFailed = false;
  private disposed = false;

  readonly springCount: number;

  private constructor(opts: BridgeOptions) {
    this.pinnedIndices = opts.pinnedIndices;
    this.springIndices = opts.springIndices;
    this.springCount = opts.springIndices.length;
  }

  static async create(opts: BridgeOptions): Promise<NeDOWebGPUBackend> {
    const [{ createWorld, validateClothMesh }, { createWebGLReadbackBridge }] = await Promise.all([
      import('nedo-web-sim'),
      import('nedo-web-sim/webgl'),
    ]);

    const report = validateClothMesh(opts.basePos, opts.simTris);
    if (!report.valid) {
      const msg = report.issues
        .slice(0, 4)
        .map((i) => `${i.kind}:${i.elementIndex}`)
        .join(', ');
      throw new Error(`Cloth mesh failed nedo-web-sim validation (${msg})`);
    }

    const instance = new NeDOWebGPUBackend(opts);
    const world = await createWorld({
      gravity: [0, -9.81, 0],
      fixedDt: 1 / 180,
      maxSubsteps: 4,
      solverIterations: 5,
      precision: 'auto',
      kinematicInterpolation: true,
      contact: {
        dat: true,
        datGamma: 0.85,
        selfContact: true,
        refreshMode: 'dat-exact',
        analyticSurfaceContact: true,
        queryRadius: Math.max(0.014, (opts.bodyContactRadius ?? 0.006) * 2.1),
        clothContactRadius: opts.clothContactRadius ?? 0.0025,
        clothContactStiffness: 400,
        bodyContactRadius: opts.bodyContactRadius ?? 0.006,
        bodyContactStiffness: 1600,
        frictionEps: 0.015,
        filterRings: 1,
        restExclusionRadius: 0.016,
      },
      preloadPipelines: ['cloth', 'selfContact', 'analyticSurface'],
    });
    instance.world = world;

    world.on('nanDetected', () => {
      instance.hasFailed = true;
    });
    world.on('deviceLost', () => {
      instance.hasFailed = true;
    });

    for (const c of opts.capsules) {
      const handle = world.addCollider({
        type: 'capsule',
        a: c.bindA,
        b: c.bindB,
        radius: c.radius,
        friction: c.friction,
        label: c.label,
      });
      instance.colliderHandles.push(handle);
    }

    const clothBody = world.addCloth({
      positions: opts.basePos,
      triangles: opts.simTris,
      pinnedVertices: opts.pinnedIndices,
      solverGroup: 0,
      label: opts.label ?? 'loom_jersey',
      material: {
        density: 0.16,
        triKe: 24,
        triKa: 48,
        edgeKe: 0.00035,
        friction: 0.28,
        clothFriction: 0.22,
        dampingRate: 0.35,
        strainDamping: 0.0022,
        contactRadius: opts.bodyContactRadius ?? 0.006,
      },
    });
    instance.clothBody = clothBody;

    for (let s = 0; s < opts.springIndices.length; s++) {
      const vi = opts.springIndices[s];
      instance.springHandles.push(
        world.addSpring({
          body: clothBody,
          vertexIndex: vi,
          target: [
            opts.initialSpringTargets[s * 3],
            opts.initialSpringTargets[s * 3 + 1],
            opts.initialSpringTargets[s * 3 + 2],
          ],
          stiffness: opts.springStiffness[s],
          maxForce: 10.0,
          damping: 0.26,
        })
      );
    }

    instance.readback = createWebGLReadbackBridge({
      world,
      body: clothBody,
      includeNormals: true,
      ringSize: 3,
    });

    // Snap colliders/pins/springs and run a 45-substep preroll to settle cleanly!
    instance.syncTargets(opts.capsules, opts.initialPinTargets, opts.initialSpringTargets, true);
    world.step(45);
    instance.readback.scheduleReadback();

    return instance;
  }

  get failed(): boolean {
    return this.hasFailed || this.disposed;
  }

  getSpringIndices(): Uint32Array {
    return this.springIndices;
  }

  getPinnedIndices(): Uint32Array {
    return this.pinnedIndices;
  }

  private syncTargets(
    capsules: BoneFittedCapsule[],
    pinTargets: Float32Array,
    springTargets: Float32Array,
    teleport: boolean
  ): void {
    const opts = { teleport };
    const n = Math.min(this.colliderHandles.length, capsules.length);
    for (let i = 0; i < n; i++) {
      const c = capsules[i];
      this.colliderHandles[i].setTransform(c.mid, c.qDelta, opts);
    }
    this.clothBody.setPinTargets(this.pinnedIndices, pinTargets, opts);
    if (this.springHandles.length > 0) {
      this.world.setSpringTargets(this.springHandles, springTargets, opts);
    }
  }

  reset(
    basePos: Float32Array,
    capsules: BoneFittedCapsule[],
    pinTargets: Float32Array,
    springTargets: Float32Array
  ): void {
    if (this.failed) return;
    try {
      this.clothBody.reset(basePos);
      this.syncTargets(capsules, pinTargets, springTargets, true);
      this.world.step(18);
      this.readback.scheduleReadback();
    } catch {
      this.hasFailed = true;
    }
  }

  step(
    dt: number,
    settings: ClothSimSettings,
    capsules: BoneFittedCapsule[],
    pinTargets: Float32Array,
    springTargets: Float32Array,
    outPos: Float32Array,
    outNormals: Float32Array
  ): boolean {
    if (this.failed) return false;
    try {
      this.world.setSolverIterations(Math.max(2, Math.min(12, Math.round(settings.iterations * 0.75))));
      this.world.setGravity([0, -settings.gravity, -settings.wind * 0.14]);
      this.syncTargets(capsules, pinTargets, springTargets, false);
      this.world.advance(Math.min(0.05, dt));
      this.readback.scheduleReadback();
      return this.readback.consumeLatest(outPos, outNormals);
    } catch {
      this.hasFailed = true;
      return false;
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    try {
      for (const s of this.springHandles) s.dispose();
      this.readback?.dispose();
      this.world?.dispose();
    } catch {
      // ignore teardown errors
    }
  }
}
