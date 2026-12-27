import * as THREE from 'three';
import type { MannequinBones } from './mannequinRig';
import { MOTION_PRESETS, applyProceduralPose } from './motionLibrary';
import type { PoseEvalModifiers, PoseId } from './motionLibrary';
import type { DirectedMotionPlan, DirectedStage } from './motionDirector';

interface BonePoseSnapshot {
  hipsPos: THREE.Vector3;
  quats: THREE.Quaternion[];
}

export interface MotionProgress {
  current: number;
  duration: number;
  normalized: number;
  activeStageLabel: string | null;
}

const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);
const smooth01 = (t: number): number => {
  const u = clamp(t, 0, 1);
  return u * u * (3 - 2 * u);
};

function makeSnapshot(count: number): BonePoseSnapshot {
  return {
    hipsPos: new THREE.Vector3(0, 0.94, 0),
    quats: Array.from({ length: count }, () => new THREE.Quaternion()),
  };
}

function copySnapshot(dst: BonePoseSnapshot, src: BonePoseSnapshot): void {
  dst.hipsPos.copy(src.hipsPos);
  const n = Math.min(dst.quats.length, src.quats.length);
  for (let i = 0; i < n; i++) dst.quats[i].copy(src.quats[i]);
}

function captureFromBones(dst: BonePoseSnapshot, bones: MannequinBones): void {
  dst.hipsPos.copy(bones.hips.position);
  for (let i = 0; i < bones.all.length; i++) dst.quats[i].copy(bones.all[i].quaternion);
}

function writeToBones(src: BonePoseSnapshot, bones: MannequinBones): void {
  bones.hips.position.copy(src.hipsPos);
  for (let i = 0; i < bones.all.length; i++) bones.all[i].quaternion.copy(src.quats[i]);
}

/**
 * Motion Lab style pose cross-fader + Conceptual-Smooth-Rigging joint constraint post-process.
 * Zero per-frame heap allocations during steady playback.
 */
export class MotionBlender {
  private fromSnap: BonePoseSnapshot | null = null;
  private toSnap: BonePoseSnapshot | null = null;
  private currSnap: BonePoseSnapshot | null = null;
  private boneCount = 0;

  private activePose: PoseId | 'directed' = 'a-pose';
  private activeStageIndex = -1;
  private directedPlan: DirectedMotionPlan | null = null;

  private blendElapsed = 0.35;
  private blendDuration = 0.35;
  private phaseTime = 0;
  private progress: MotionProgress = { current: 0, duration: 1, normalized: 0, activeStageLabel: null };

  // Scratch math objects (zero GC)
  private tmpQ = new THREE.Quaternion();
  private tmpTwist = new THREE.Quaternion();
  private tmpAxis = new THREE.Vector3();
  private tmpEul = new THREE.Euler();
  private tmpEulSh = new THREE.Euler();

  private ensureCapacity(count: number): void {
    if (this.boneCount === count && this.currSnap && this.fromSnap && this.toSnap) return;
    this.boneCount = count;
    this.fromSnap = makeSnapshot(count);
    this.toSnap = makeSnapshot(count);
    this.currSnap = makeSnapshot(count);
  }

  getPhaseTime(): number {
    return this.phaseTime;
  }

  getProgress(): MotionProgress {
    return this.progress;
  }

  getDirectedPlan(): DirectedMotionPlan | null {
    return this.directedPlan;
  }

  setDirectedPlan(plan: DirectedMotionPlan | null): void {
    this.directedPlan = plan;
    this.activeStageIndex = -1;
    if (plan) {
      this.phaseTime = 0;
      if (this.currSnap && this.fromSnap) {
        copySnapshot(this.fromSnap, this.currSnap);
        this.blendElapsed = 0;
      }
      this.activePose = 'directed';
    }
  }

  setTargetPose(pose: PoseId | 'directed', instant = false): void {
    if (pose === this.activePose && !instant) return;
    this.activePose = pose;
    if (instant) {
      this.blendElapsed = this.blendDuration;
      this.phaseTime = 0;
    } else if (this.currSnap && this.fromSnap) {
      copySnapshot(this.fromSnap, this.currSnap);
      this.blendElapsed = 0;
    }
  }

  reset(pose: PoseId | 'directed', bones: MannequinBones): void {
    this.ensureCapacity(bones.all.length);
    this.activePose = pose;
    this.activeStageIndex = -1;
    this.phaseTime = 0;
    this.blendElapsed = this.blendDuration;
    this.step(bones, 0, pose, false, 1.0, false, 0);
  }

  /**
   * Conceptual-Smooth-Rigging inspired joint roll/hyperextension cleanup (`ankle.py` + `axis_motion.py`):
   *  - Soft-clamps excess ankle axial twist beyond 18° via `excess - 7*tanh(excess/7)`
   *  - Reserves >= 0.02 rad natural bend at knees and elbows to avoid snap locking
   *  - Transfers 18% of large upper-arm elevation/forward swing onto clavicles for clean shoulder seams
   */
  private applySmoothRigConstraints(snap: BonePoseSnapshot, bones: MannequinBones): void {
    const idxOf = (b: THREE.Bone) => bones.all.indexOf(b);

    // 1. Soft-clamp ankle axial twist along Y axis beyond 18°
    const maxAnkleRad = (18 * Math.PI) / 180;
    const tanhScale = (7 * Math.PI) / 180;
    for (const fBone of [bones.leftFoot, bones.rightFoot]) {
      const i = idxOf(fBone);
      if (i < 0) continue;
      const q = snap.quats[i];
      const angle = 2 * Math.atan2(q.y, Math.abs(q.w) < 1e-6 ? 1e-6 : q.w);
      const absA = Math.abs(angle);
      if (absA > maxAnkleRad) {
        const excess = absA - maxAnkleRad;
        const damp = -Math.sign(angle) * (excess - tanhScale * Math.tanh(excess / tanhScale));
        this.tmpAxis.set(0, 1, 0);
        this.tmpTwist.setFromAxisAngle(this.tmpAxis, damp);
        q.multiply(this.tmpTwist).normalize();
      }
    }

    // 2. Reserve slight bend at knees (rx >= 0.02) and elbows (rx <= -0.02)
    for (const kBone of [bones.leftLeg, bones.rightLeg]) {
      const i = idxOf(kBone);
      if (i < 0) continue;
      this.tmpEul.setFromQuaternion(snap.quats[i], 'XYZ');
      if (this.tmpEul.x < 0.02) {
        this.tmpEul.x = 0.02;
        snap.quats[i].setFromEuler(this.tmpEul);
      }
    }
    for (const eBone of [bones.leftForeArm, bones.rightForeArm]) {
      const i = idxOf(eBone);
      if (i < 0) continue;
      this.tmpEul.setFromQuaternion(snap.quats[i], 'XYZ');
      if (this.tmpEul.x > -0.02) {
        this.tmpEul.x = -0.02;
        snap.quats[i].setFromEuler(this.tmpEul);
      }
    }

    // 3. Transfer 18% of large upper-arm elevation/protraction onto clavicle
    const pairs: Array<[THREE.Bone, THREE.Bone, number]> = [
      [bones.leftShoulder, bones.leftArm, 1],
      [bones.rightShoulder, bones.rightArm, -1],
    ];
    for (const [shBone, armBone, side] of pairs) {
      const iSh = idxOf(shBone);
      const iArm = idxOf(armBone);
      if (iSh < 0 || iArm < 0) continue;
      this.tmpEul.setFromQuaternion(snap.quats[iArm], 'XYZ');
      const elev = Math.max(0, side > 0 ? this.tmpEul.z + 0.1 : -this.tmpEul.z + 0.1);
      const fwdSwing = Math.abs(this.tmpEul.x) > 0.25 ? this.tmpEul.x * 0.18 : 0;
      if (elev > 0.02 || Math.abs(fwdSwing) > 0.02) {
        this.tmpEulSh.setFromQuaternion(snap.quats[iSh], 'XYZ');
        const lift = Math.min(0.22, elev * 0.18);
        this.tmpEulSh.z += side * lift;
        this.tmpEulSh.y = clamp(this.tmpEulSh.y + -side * fwdSwing * 0.5, -0.26, 0.26);
        snap.quats[iSh].setFromEuler(this.tmpEulSh);
        this.tmpEul.z -= side * lift * 0.55;
        snap.quats[iArm].setFromEuler(this.tmpEul);
      }
    }
  }

  private resolveDirectedStage(plan: DirectedMotionPlan, timeInPlan: number): {
    stage: DirectedStage;
    stageIdx: number;
    stageLocalT: number;
  } {
    const dur = Math.max(0.1, plan.totalDuration);
    const wrapped = ((timeInPlan % dur) + dur) % dur;
    let accum = 0;
    for (let i = 0; i < plan.stages.length; i++) {
      const st = plan.stages[i];
      if (wrapped < accum + st.duration || i === plan.stages.length - 1) {
        return { stage: st, stageIdx: i, stageLocalT: wrapped - accum };
      }
      accum += st.duration;
    }
    return { stage: plan.stages[0], stageIdx: 0, stageLocalT: 0 };
  }

  step(
    bones: MannequinBones,
    dt: number,
    pose: PoseId | 'directed',
    playing: boolean,
    speed: number,
    smoothRigging: boolean,
    scrubNormalized?: number | null
  ): { turnRate: number } {
    this.ensureCapacity(bones.all.length);
    const fromSnap = this.fromSnap!;
    const toSnap = this.toSnap!;
    const currSnap = this.currSnap!;

    const isDirected = pose === 'directed' && this.directedPlan !== null;
    if (pose !== this.activePose) {
      copySnapshot(fromSnap, currSnap);
      this.blendElapsed = 0;
      this.activePose = pose;
      this.activeStageIndex = -1;
    }

    const activeDuration = isDirected
      ? Math.max(0.1, this.directedPlan!.totalDuration)
      : MOTION_PRESETS.find((m) => m.id === pose)?.duration ?? 2.0;

    if (typeof scrubNormalized === 'number' && Number.isFinite(scrubNormalized)) {
      this.phaseTime = clamp(scrubNormalized, 0, 1) * activeDuration;
      this.blendElapsed = this.blendDuration;
    } else if (playing) {
      this.phaseTime += dt * speed;
    }

    let evalPose: PoseId = isDirected ? 'walk-to-jog' : (pose === 'directed' ? 'walk-to-jog' : pose);
    let evalTime = this.phaseTime;
    let mods: PoseEvalModifiers | undefined;
    let stageLabel: string | null = null;
    let turnRate = 0;

    if (isDirected && this.directedPlan) {
      const res = this.resolveDirectedStage(this.directedPlan, this.phaseTime);
      if (this.activeStageIndex !== -1 && this.activeStageIndex !== res.stageIdx && scrubNormalized == null) {
        copySnapshot(fromSnap, currSnap);
        this.blendElapsed = 0;
      }
      this.activeStageIndex = res.stageIdx;
      evalPose = res.stage.pose;
      evalTime = res.stageLocalT * res.stage.speedScale;
      stageLabel = res.stage.label;
      turnRate = playing ? res.stage.turnRate * speed : 0;
      mods = {
        amplitudeScale: res.stage.amplitudeScale,
        leanOffset: res.stage.leanOffset,
      };
    }

    // Evaluate target pose into `toSnap`
    applyProceduralPose(bones, evalPose, evalTime, mods);
    captureFromBones(toSnap, bones);

    // Smooth cubic quaternion cross-fade between poses
    if (this.blendElapsed < this.blendDuration) {
      this.blendElapsed = Math.min(this.blendDuration, this.blendElapsed + Math.max(0, dt));
      const alpha = smooth01(this.blendElapsed / this.blendDuration);
      currSnap.hipsPos.copy(fromSnap.hipsPos).lerp(toSnap.hipsPos, alpha);
      for (let i = 0; i < bones.all.length; i++) {
        const qa = fromSnap.quats[i];
        this.tmpQ.copy(toSnap.quats[i]);
        if (qa.dot(this.tmpQ) < 0) {
          this.tmpQ.set(-this.tmpQ.x, -this.tmpQ.y, -this.tmpQ.z, -this.tmpQ.w);
        }
        currSnap.quats[i].copy(qa).slerp(this.tmpQ, alpha);
      }
    } else {
      copySnapshot(currSnap, toSnap);
    }

    if (smoothRigging && evalPose !== 'a-pose') {
      this.applySmoothRigConstraints(currSnap, bones);
    }

    writeToBones(currSnap, bones);

    const wrapped = ((this.phaseTime % activeDuration) + activeDuration) % activeDuration;
    this.progress = {
      current: wrapped,
      duration: activeDuration,
      normalized: activeDuration > 1e-4 ? wrapped / activeDuration : 0,
      activeStageLabel: stageLabel,
    };

    return { turnRate };
  }
}
