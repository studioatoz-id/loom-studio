import * as THREE from 'three';
import type { MannequinBones } from './mannequinRig';
import {
  GAIT_MIX_DURATION,
  evaluateGaitPose,
} from './gaitMotion';
import {
  evaluateMocapPose,
  evaluateMocapWalkToJog,
  isMocapLoaded,
} from './mocapLibrary';

export type PoseId =
  | 'a-pose'
  | 'hero'
  | 'idle'
  | 'walk'
  | 'walk-to-jog'
  | 'run'
  | 'sprint'
  | 'catwalk'
  | 'jump-land'
  | 'kick'
  | 'roundhouse'
  | 'hero-guard'
  | 'dance'
  | 'victory';

export type MotionSourceTag = 'mocap' | 'gait-motion' | 'motion-lab' | 'smooth-rig' | 'studio';

export interface MotionPreset {
  id: PoseId;
  label: string;
  loop: boolean;
  defaultPlaying: boolean;
  duration: number;
  source: MotionSourceTag;
}

export interface PoseEvalModifiers {
  amplitudeScale?: number;
  leanOffset?: number;
  turnOffset?: number;
}

export const MOTION_PRESETS: MotionPreset[] = [
  { id: 'a-pose', label: 'No Animation (Static)', loop: false, defaultPlaying: false, duration: 1.0, source: 'studio' },
  { id: 'walk', label: 'Natural Walk', loop: true, defaultPlaying: true, duration: 0.97, source: 'mocap' },
  { id: 'walk-to-jog', label: 'Walk ↔ Jog', loop: true, defaultPlaying: true, duration: GAIT_MIX_DURATION, source: 'mocap' },
  { id: 'run', label: 'Natural Jog', loop: true, defaultPlaying: true, duration: 0.80, source: 'mocap' },
  { id: 'sprint', label: 'Athletic Run', loop: true, defaultPlaying: true, duration: 0.61, source: 'mocap' },
  { id: 'catwalk', label: 'Runway Catwalk', loop: true, defaultPlaying: true, duration: 4.8, source: 'mocap' },
  { id: 'jump-land', label: 'Jump & Land', loop: true, defaultPlaying: true, duration: 2.33, source: 'mocap' },
  { id: 'dance', label: 'Groove Dance', loop: true, defaultPlaying: true, duration: 1.0, source: 'mocap' },
  { id: 'kick', label: 'Soccer Kick', loop: true, defaultPlaying: true, duration: 1.96, source: 'motion-lab' },
  { id: 'roundhouse', label: 'Roundhouse Kick', loop: true, defaultPlaying: true, duration: 2.4, source: 'motion-lab' },
  { id: 'hero-guard', label: 'Fighter Guard', loop: true, defaultPlaying: true, duration: 1.67, source: 'mocap' },
  { id: 'hero', label: 'Hero Stance', loop: true, defaultPlaying: true, duration: 2.5, source: 'mocap' },
  { id: 'victory', label: 'Victory / Cheer', loop: true, defaultPlaying: true, duration: 2.5, source: 'mocap' },
  { id: 'idle', label: 'Idle Breath', loop: true, defaultPlaying: true, duration: 2.5, source: 'mocap' },
];

type EulerMap = Partial<Record<keyof Omit<MannequinBones, 'all' | 'byName'>, [number, number, number]>>;

const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);
const smooth01 = (t: number): number => {
  const u = clamp(t, 0, 1);
  return u * u * (3 - 2 * u);
};
const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;

function setRot(
  bones: MannequinBones,
  map: EulerMap,
  hipsOffsetY = 0,
  hipsOffsetZ = 0,
  hipsOffsetX = 0,
  turnOffset = 0
) {
  for (const b of bones.all) {
    b.rotation.set(0, 0, 0);
  }
  bones.hips.position.set(hipsOffsetX, 0.94 + hipsOffsetY, hipsOffsetZ);

  (Object.keys(map) as Array<keyof EulerMap>).forEach((k) => {
    const val = map[k];
    const bone = bones[k];
    if (val && bone) {
      bone.rotation.set(val[0], val[1], val[2]);
    }
  });
  if (Math.abs(turnOffset) > 1e-5) {
    bones.hips.rotation.y += turnOffset;
  }
}

/** Reads bind-pose arm droop from horizontal directly from bone offsets so both short & long sleeves hang cleanly. */
function getBindArmDroopRad(bones: MannequinBones): number {
  const dx = Math.abs(bones.leftForeArm.position.x);
  const dy = -bones.leftForeArm.position.y;
  if (dx < 1e-4 && dy < 1e-4) return (54 * Math.PI) / 180;
  return Math.atan2(dy, dx);
}

/**
 * Evaluates natural human motion at phase time `t` (seconds).
 * Prefers real optical/authored Mixamo + CC0 Quaternius UAL mocap clips retargeted via
 * exact world-space delta quaternions (`mocapLibrary.ts`), falling back cleanly to
 * `gait-motion` IK / procedural poses before async JSON fetch completes.
 */
export function applyProceduralPose(
  bones: MannequinBones,
  pose: PoseId,
  t: number,
  mods?: PoseEvalModifiers
): void {
  const sin = Math.sin;
  const cos = Math.cos;
  const amp = mods?.amplitudeScale ?? 1.0;
  const leanOff = mods?.leanOffset ?? 0;
  const turnOff = mods?.turnOffset ?? 0;

  if (pose === 'a-pose') {
    setRot(bones, {}, 0, 0, 0, turnOff);
    return;
  }

  // Real Mixamo & CC0 Quaternius UAL optical/authored mocap path
  if (isMocapLoaded()) {
    const mcOpts = { amplitudeScale: amp, leanOffset: leanOff, turnOffsetY: turnOff, minArmClearanceX: 0.32 };
    if (pose === 'idle') {
      evaluateMocapPose('idle', t, bones, { ...mcOpts, minArmClearanceX: 0.36 });
      return;
    }
    if (pose === 'walk') {
      evaluateMocapPose('walk', t, bones, { ...mcOpts, minArmClearanceX: 0.32 });
      return;
    }
    if (pose === 'walk-to-jog') {
      evaluateMocapWalkToJog(t, bones, { ...mcOpts, minArmClearanceX: 0.32 });
      return;
    }
    if (pose === 'run') {
      evaluateMocapPose('run', t * 0.88, bones, {
        ...mcOpts,
        amplitudeScale: amp * 0.88,
        minArmClearanceX: 0.32,
      });
      return;
    }
    if (pose === 'sprint') {
      evaluateMocapPose('run', t * 1.15, bones, {
        ...mcOpts,
        amplitudeScale: amp * 1.05,
        leanOffset: leanOff + 0.04,
        minArmClearanceX: 0.32,
      });
      return;
    }
    if (pose === 'catwalk') {
      const dur = 4.8;
      const p = (((t % dur) + dur) % dur) / dur;
      let turnYaw = 0;
      if (p >= 0.68 && p < 0.96) {
        turnYaw = smooth01((p - 0.68) / 0.28) * Math.PI * 2;
      }
      evaluateMocapPose('walk', t * 0.88, bones, {
        ...mcOpts,
        turnOffsetY: turnOff + turnYaw,
        minArmClearanceX: 0.32,
      });
      return;
    }
    if (pose === 'jump-land') {
      evaluateMocapPose('jump_land', t, bones, {
        ...mcOpts,
        amplitudeScale: amp * 0.80,
        grounding: 'clamp',
        minArmClearanceX: 0.32,
      });
      return;
    }
    if (pose === 'hero') {
      evaluateMocapPose('idle', t, bones, {
        ...mcOpts,
        turnOffsetY: turnOff - 0.16,
        minArmClearanceX: 0.36,
      });
      return;
    }
    if (pose === 'hero-guard') {
      evaluateMocapPose('guard', t, bones, { ...mcOpts, minArmClearanceX: 0.22 });
      return;
    }
    if (pose === 'dance') {
      evaluateMocapPose('dance', t, bones, { ...mcOpts, minArmClearanceX: 0.32 });
      return;
    }
    if (pose === 'victory') {
      evaluateMocapPose('victory', t, bones, { ...mcOpts, minArmClearanceX: 0.32 });
      return;
    }
  }

  // Fallback for `dance` before async mocap bank finishes loading
  if (pose === 'dance') {
    const b = sin(t * 6.0);
    setRot(
      bones,
      {
        hips: [0.02, b * 0.14 * amp, b * 0.06 * amp],
        spine: [0.02, -b * 0.08 * amp, -b * 0.04 * amp],
        spine2: [0.03, -b * 0.10 * amp, -b * 0.03 * amp],
        leftArm: [-0.25 + b * 0.22, -0.1, -0.35],
        leftForeArm: [-0.85, -0.15, 0.1],
        rightArm: [-0.25 - b * 0.22, 0.1, 0.35],
        rightForeArm: [-0.85, 0.15, -0.1],
        leftUpLeg: [-0.12, 0, 0.05],
        leftLeg: [0.22 + b * 0.06, 0, 0],
        rightUpLeg: [-0.12, 0, -0.05],
        rightLeg: [0.22 - b * 0.06, 0, 0],
      },
      Math.abs(b) * -0.025,
      0,
      b * 0.02,
      turnOff
    );
    return;
  }

  // Procedural gait-motion fallback (walk, walk-to-jog transition, run, sprint)
  if (pose === 'walk' || pose === 'walk-to-jog' || pose === 'run' || pose === 'sprint') {
    const droop = getBindArmDroopRad(bones);
    const g = evaluateGaitPose(t, pose, droop, {
      amplitudeScale: amp,
      leanOffset: leanOff,
    });
    setRot(
      bones,
      {
        hips: g.hips,
        spine: g.spine,
        spine1: g.spine1,
        spine2: g.spine2,
        neck: g.neck,
        head: g.head,
        leftShoulder: g.leftShoulder,
        leftArm: g.leftArm,
        leftForeArm: g.leftForeArm,
        leftHand: g.leftHand,
        rightShoulder: g.rightShoulder,
        rightArm: g.rightArm,
        rightForeArm: g.rightForeArm,
        rightHand: g.rightHand,
        leftUpLeg: g.leftUpLeg,
        leftLeg: g.leftLeg,
        leftFoot: g.leftFoot,
        rightUpLeg: g.rightUpLeg,
        rightLeg: g.rightLeg,
        rightFoot: g.rightFoot,
      },
      g.hipsPos[1] - 0.94,
      g.hipsPos[2],
      g.hipsPos[0],
      turnOff
    );
    return;
  }

  if (pose === 'idle') {
    const b = sin(t * 2.1);
    const sway = sin(t * 1.05) * amp;
    setRot(
      bones,
      {
        hips: [0.015 + leanOff * 0.4, sway * 0.03, sway * 0.015],
        spine: [0.015 + b * 0.012 + leanOff * 0.3, -sway * 0.015, -sway * 0.015],
        spine2: [0.015 + b * 0.02 + leanOff * 0.3, 0, 0],
        neck: [-0.015 - b * 0.012 - leanOff * 0.4, sway * 0.02, 0],
        leftArm: [0.04 + b * 0.015, -0.05, -0.44 - b * 0.015],
        leftForeArm: [-0.18, -0.06, 0.05],
        rightArm: [0.04 + b * 0.015, 0.05, 0.44 + b * 0.015],
        rightForeArm: [-0.18, 0.06, -0.05],
        leftUpLeg: [-0.03, -0.03, 0.02],
        leftLeg: [0.04, 0, 0],
        rightUpLeg: [0.03, 0.03, -0.02],
        rightLeg: [0.04, 0, 0],
      },
      b * 0.004,
      0,
      0,
      turnOff
    );
    return;
  }

  if (pose === 'hero') {
    const b = sin(t * 1.6);
    setRot(
      bones,
      {
        hips: [0.02 + leanOff * 0.4, -0.18 * amp, 0.03 * amp],
        spine: [0.02 + leanOff * 0.3, 0.08 * amp, -0.02],
        spine1: [0.02, 0.07 * amp, -0.02],
        spine2: [0.02 + b * 0.015 + leanOff * 0.3, 0.06 * amp, -0.015],
        neck: [-0.02 - leanOff * 0.4, -0.06, 0.015],
        head: [0.01, -0.1, 0],
        leftArm: [0.08, -0.08, -0.42],
        leftForeArm: [-0.42, -0.12, 0.08],
        rightArm: [-0.12, 0.08, 0.42],
        rightForeArm: [-0.36, 0.12, -0.08],
        leftUpLeg: [-0.16 * amp, -0.1, 0.07],
        leftLeg: [0.2 * amp, 0, 0],
        leftFoot: [-0.04, 0, 0],
        rightUpLeg: [0.12 * amp, 0.14, -0.06],
        rightLeg: [0.1, 0, 0],
        rightFoot: [-0.14, 0, 0],
      },
      -0.012 + b * 0.004,
      0,
      0,
      turnOff
    );
    return;
  }

  if (pose === 'victory') {
    const b = sin(t * 2.0);
    setRot(
      bones,
      {
        hips: [-0.02 + leanOff * 0.4, -0.1, 0],
        spine: [-0.04, 0.05, 0],
        spine2: [-0.08 + b * 0.02, 0.05, 0],
        head: [-0.18, -0.04, 0],
        leftShoulder: [0, 0, 0.18],
        leftArm: [-0.25, -0.25, 1.38 + b * 0.04],
        leftForeArm: [-0.32, -0.15, 0.35],
        rightShoulder: [0, 0, -0.18],
        rightArm: [-0.25, 0.25, -1.38 - b * 0.04],
        rightForeArm: [-0.32, 0.15, -0.35],
        leftUpLeg: [-0.16 * amp, -0.14, 0.12],
        leftLeg: [0.2, 0, 0],
        rightUpLeg: [0.14 * amp, 0.14, -0.12],
        rightLeg: [0.18, 0, 0],
      },
      -0.01,
      0,
      0,
      turnOff
    );
    return;
  }

  // Motion-Lab style Runway Catwalk: crossed-line strut, hip counter-sway, pose hold & smooth 360° pivot turn
  if (pose === 'catwalk') {
    const dur = 4.8;
    const p = (((t % dur) + dur) % dur) / dur;
    const droop = getBindArmDroopRad(bones);
    const armDrop = clamp(1.36 - droop, 0.08, 0.50);

    // 0..0.55 confident walk, 0.55..0.72 pose hold, 0.72..1.0 smooth pivot turn
    let turnYaw = 0;
    let walkBlend = 1.0;
    let poseHold = 0;
    if (p >= 0.52 && p < 0.72) {
      walkBlend = 1 - smooth01((p - 0.52) / 0.08);
      poseHold = smooth01((p - 0.55) / 0.07) * (1 - smooth01((p - 0.68) / 0.04));
    } else if (p >= 0.72) {
      walkBlend = 0.28 * (1 - smooth01((p - 0.88) / 0.12));
      turnYaw = smooth01((p - 0.72) / 0.24) * Math.PI * 2;
    }

    const w = t * 4.5;
    const s = sin(w) * walkBlend;
    const legAmp = 0.36 * amp;
    const hipSway = (sin(w) * 0.085 * walkBlend + poseHold * 0.075) * amp;
    const hipX = (sin(w + 0.25) * 0.022 * walkBlend + poseHold * 0.020) * amp;
    const leftKnee = 0.06 + Math.pow(Math.max(0, sin(w + 1.9)), 1.4) * 0.54 * walkBlend + poseHold * 0.08;
    const rightKnee = 0.06 + Math.pow(Math.max(0, sin(w + Math.PI + 1.9)), 1.4) * 0.54 * walkBlend;
    const bounce = (-cos(2 * w) * 0.011 - 0.008) * walkBlend;

    setRot(
      bones,
      {
        hips: [0.01 + leanOff * 0.3, s * 0.14 - poseHold * 0.22, -hipSway],
        spine: [0.01, -s * 0.08 + poseHold * 0.10, hipSway * 0.55],
        spine1: [-0.01, -s * 0.07 + poseHold * 0.08, hipSway * 0.35],
        spine2: [-0.02 + leanOff * 0.25, -s * 0.09 + poseHold * 0.08, hipSway * 0.20],
        neck: [-0.01, s * 0.08 - poseHold * 0.10, -hipSway * 0.25],
        head: [-0.02, s * 0.04 - poseHold * 0.12, 0],
        leftShoulder: [0, -s * 0.04, 0.02],
        leftArm: [s * 0.20 + poseHold * 0.10, -0.05, -armDrop - poseHold * 0.08],
        leftForeArm: [-0.18 - poseHold * 0.34, -0.08, 0.06],
        rightShoulder: [0, s * 0.04, -0.02],
        rightArm: [-s * 0.20 - poseHold * 0.06, 0.05, armDrop + poseHold * 0.06],
        rightForeArm: [-0.18 - poseHold * 0.22, 0.08, -0.06],
        // Slightly adducted crossed-line catwalk stride
        leftUpLeg: [-s * legAmp - poseHold * 0.10, -0.04, -0.03 * walkBlend + 0.02 * poseHold],
        leftLeg: [leftKnee, 0, 0],
        leftFoot: [cos(w) * 0.14 * walkBlend - Math.max(0, s) * 0.09, 0, 0],
        rightUpLeg: [s * legAmp + poseHold * 0.08, 0.04, 0.03 * walkBlend - 0.02 * poseHold],
        rightLeg: [rightKnee, 0, 0],
        rightFoot: [-cos(w) * 0.14 * walkBlend - Math.max(0, -s) * 0.09, 0, 0],
      },
      bounce,
      0,
      hipX,
      turnYaw + turnOff
    );
    return;
  }

  // Conceptual-Smooth-Rigging inspired Jump & Cushioned Landing (shared yield across ankle/knee/hip/spine)
  if (pose === 'jump-land') {
    const dur = 2.2;
    const p = (((t % dur) + dur) % dur) / dur;
    const droop = getBindArmDroopRad(bones);
    const armDrop = clamp(1.30 - droop, 0.06, 0.48);

    // Phases: 0..0.24 crouch -> 0.24..0.38 launch -> 0.38..0.64 air tuck -> 0.64..0.82 cushion yield -> 0.82..1 recover
    let hipsY = 0;
    let torsoPitch = 0;
    let thighRx = 0;
    let kneeRx = 0.06;
    let footRx = 0;
    let armRx = 0.08;
    let armSpread = armDrop;
    let elbowRx = -0.25;

    if (p < 0.24) {
      const k = smooth01(p / 0.22);
      hipsY = -0.20 * k * amp;
      torsoPitch = 0.30 * k * amp;
      thighRx = -0.62 * k * amp;
      kneeRx = 0.06 + 0.96 * k * amp;
      footRx = -0.34 * k * amp;
      armRx = 0.56 * k * amp;
      elbowRx = -0.45 - 0.25 * k;
    } else if (p < 0.38) {
      const k = smooth01((p - 0.24) / 0.14);
      hipsY = lerp(-0.20 * amp, 0.16 * amp, k);
      torsoPitch = lerp(0.30 * amp, -0.06, k);
      thighRx = lerp(-0.62 * amp, 0.08, k);
      kneeRx = lerp(0.06 + 0.96 * amp, 0.10, k);
      footRx = lerp(-0.34 * amp, 0.38, k);
      armRx = lerp(0.56 * amp, -1.65, k);
      armSpread = lerp(armDrop, armDrop * 0.45, k);
      elbowRx = lerp(-0.70, -0.28, k);
    } else if (p < 0.64) {
      const airU = (p - 0.38) / 0.26;
      const arc = Math.sin(airU * Math.PI);
      hipsY = 0.16 * amp + arc * 0.24 * amp;
      torsoPitch = -0.04 + arc * 0.18;
      thighRx = -0.58 * arc * amp;
      kneeRx = 0.12 + 0.98 * arc * amp;
      footRx = 0.32 * (1 - airU * 0.5);
      armRx = -1.62 + airU * 0.95;
      armSpread = armDrop * 0.42 + arc * 0.14;
      elbowRx = -0.48 - arc * 0.24;
    } else if (p < 0.82) {
      // Cushioned landing: deceleration shared proportionally among ankle, knee, hip, and spine
      const k = smooth01((p - 0.64) / 0.12);
      const settle = smooth01((p - 0.76) / 0.06);
      const yieldAmt = (1 - settle * 0.30) * k * amp;
      hipsY = lerp(0.10 * amp, -0.21 * yieldAmt, k);
      torsoPitch = 0.28 * yieldAmt;
      thighRx = -0.60 * yieldAmt;
      kneeRx = 0.08 + 0.98 * yieldAmt;
      footRx = -0.36 * yieldAmt;
      armRx = lerp(-0.65, -0.38, k);
      armSpread = armDrop + 0.16 * yieldAmt;
      elbowRx = -0.65;
    } else {
      const k = smooth01((p - 0.82) / 0.18);
      hipsY = lerp(-0.15 * amp, 0, k);
      torsoPitch = lerp(0.20 * amp, 0, k);
      thighRx = lerp(-0.42 * amp, -0.03, k);
      kneeRx = lerp(0.75 * amp, 0.06, k);
      footRx = lerp(-0.25 * amp, 0, k);
      armRx = lerp(-0.38, 0.06, k);
      armSpread = lerp(armDrop + 0.12, armDrop, k);
      elbowRx = lerp(-0.65, -0.22, k);
    }

    setRot(
      bones,
      {
        hips: [torsoPitch * 0.35 + leanOff * 0.4, 0, 0],
        spine: [torsoPitch * 0.30 + leanOff * 0.3, 0, 0],
        spine1: [torsoPitch * 0.22, 0, 0],
        spine2: [torsoPitch * 0.22 + leanOff * 0.3, 0, 0],
        neck: [-torsoPitch * 0.45 - leanOff * 0.3, 0, 0],
        head: [-torsoPitch * 0.22, 0, 0],
        leftShoulder: [0, 0, Math.max(0, -armRx) * 0.09],
        leftArm: [armRx, -0.08, -armSpread],
        leftForeArm: [elbowRx, -0.08, 0.06],
        rightShoulder: [0, 0, -Math.max(0, -armRx) * 0.09],
        rightArm: [armRx, 0.08, armSpread],
        rightForeArm: [elbowRx, 0.08, -0.06],
        leftUpLeg: [thighRx, -0.04, 0.04],
        leftLeg: [kneeRx, 0, 0],
        leftFoot: [footRx, 0, 0],
        rightUpLeg: [thighRx, 0.04, -0.04],
        rightLeg: [kneeRx, 0, 0],
        rightFoot: [footRx, 0, 0],
      },
      hipsY,
      0,
      0,
      turnOff
    );
    return;
  }

  // Upgraded Soccer Kick with planted support-leg yield, pelvis/rib counter-coil & arm whip
  if (pose === 'kick') {
    const dur = 1.96;
    const p = (((t % dur) + dur) % dur) / dur;
    // Asymmetric timing: deliberate wind-up (0..0.46), fast strike (0.46..0.66), controlled follow-through (0.66..1)
    let phase = 0;
    if (p < 0.46) phase = smooth01(p / 0.46) * 0.06;
    else if (p < 0.66) phase = lerp(0.06, 1.0, smooth01((p - 0.46) / 0.20));
    else phase = lerp(1.0, 0.04, smooth01((p - 0.66) / 0.34));
    const swing = (phase * 2 - 1) * amp;
    const supportYield = 0.14 + (1 - Math.abs(swing)) * 0.12;

    setRot(
      bones,
      {
        hips: [0.05 - swing * 0.07 + leanOff * 0.4, -swing * 0.34, swing * 0.07],
        spine: [0.06 + leanOff * 0.3, swing * 0.18, -swing * 0.05],
        spine1: [0.04, swing * 0.16, -swing * 0.04],
        spine2: [0.05 + leanOff * 0.3, swing * 0.22, -swing * 0.05],
        neck: [-0.06, -swing * 0.16, 0],
        head: [-0.02, -swing * 0.10, 0],
        leftShoulder: [0, -swing * 0.05, 0.04],
        leftArm: [swing * 0.62 - 0.10, -0.06, -0.44 - Math.max(0, -swing) * 0.22],
        leftForeArm: [-0.46 - Math.max(0, -swing) * 0.26, -0.08, 0.06],
        rightShoulder: [0, swing * 0.05, -0.04],
        rightArm: [-swing * 0.50 + 0.06, 0.06, 0.46 + Math.max(0, swing) * 0.22],
        rightForeArm: [-0.40 - Math.max(0, swing) * 0.22, 0.08, -0.06],
        leftUpLeg: [-0.16 - supportYield * 0.25, -0.06, 0.08],
        leftLeg: [0.16 + supportYield, 0, 0],
        leftFoot: [-0.08, 0, 0],
        rightUpLeg: [0.64 * amp - phase * 1.66 * amp, -0.08, -0.10],
        rightLeg: [Math.max(0.06, (1 - phase) * 1.24), 0, 0],
        rightFoot: [0.20, 0, 0],
      },
      -0.028 - supportYield * 0.04 + Math.abs(swing) * 0.012,
      0,
      -0.012,
      turnOff
    );
    return;
  }

  // Motion-Lab Martial Roundhouse Kick: guard -> pivot/chamber -> high snap extension -> recovery
  if (pose === 'roundhouse') {
    const dur = 2.4;
    const p = (((t % dur) + dur) % dur) / dur;
    let chamber = 0;
    let extend = 0;
    if (p < 0.22) {
      chamber = 0;
    } else if (p < 0.42) {
      chamber = smooth01((p - 0.22) / 0.20);
    } else if (p < 0.58) {
      chamber = 1;
      extend = smooth01((p - 0.42) / 0.14);
    } else if (p < 0.72) {
      chamber = 1;
      extend = 1 - smooth01((p - 0.58) / 0.14);
    } else {
      chamber = 1 - smooth01((p - 0.72) / 0.26);
    }

    const rollTilt = chamber * 0.42 * amp;
    const hipTurn = -0.35 - chamber * 0.72 * amp;
    const kickLegUp = -(0.08 + chamber * 1.18 * amp);
    const kickKnee = 0.24 + chamber * (1 - extend) * 1.32 + extend * 0.08;
    const breath = sin(t * 3.0) * 0.012;

    setRot(
      bones,
      {
        hips: [-chamber * 0.10 + leanOff * 0.3, hipTurn, -rollTilt],
        spine: [0.06, -hipTurn * 0.28, rollTilt * 0.45],
        spine1: [0.04, -hipTurn * 0.26, rollTilt * 0.30],
        spine2: [0.06 + breath, -hipTurn * 0.32, rollTilt * 0.20],
        neck: [-0.04, -hipTurn * 0.20, -rollTilt * 0.25],
        head: [-0.02, -hipTurn * 0.14, -rollTilt * 0.20],
        leftShoulder: [0, 0.05, 0.06],
        leftArm: [-0.52 - chamber * 0.14, -0.22, -0.44 - chamber * 0.16],
        leftForeArm: [-1.38 + chamber * 0.18, -0.25, 0.18],
        rightShoulder: [0, -0.05, -0.06],
        rightArm: [-0.46 + chamber * 0.35, 0.18, 0.44 + chamber * 0.18],
        rightForeArm: [-1.42 + chamber * 0.38, 0.24, -0.18],
        leftUpLeg: [-0.14, -0.14 - chamber * 0.22, 0.06 + rollTilt * 0.55],
        leftLeg: [0.22 - extend * 0.08, 0, 0],
        leftFoot: [-0.06, 0, 0],
        rightUpLeg: [kickLegUp, -0.10 - chamber * 0.14, -0.08 - chamber * 0.62 * amp],
        rightLeg: [kickKnee, 0, 0],
        rightFoot: [0.16 + extend * 0.26, 0, 0],
      },
      -0.036 + breath * 0.2 + chamber * 0.025,
      0,
      -chamber * 0.035,
      turnOff
    );
    return;
  }

  // Motion-Lab Fighter Guard: coiled combat stance with breathing weight shift & shoulder lead
  if (pose === 'hero-guard') {
    const sway = sin(t * 2.4) * amp;
    const bounce = Math.abs(sin(t * 2.4)) * -0.012;
    setRot(
      bones,
      {
        hips: [0.06 + leanOff * 0.4, -0.34 + sway * 0.08, sway * 0.025],
        spine: [0.07 + leanOff * 0.3, 0.12 - sway * 0.04, -sway * 0.015],
        spine1: [0.05, 0.10, 0],
        spine2: [0.08 + leanOff * 0.3, 0.14 - sway * 0.04, 0],
        neck: [-0.10, 0.08, 0],
        head: [-0.08, 0.12, 0],
        leftShoulder: [0, 0.08, 0.07],
        leftArm: [-0.62 + sway * 0.05, -0.24, -0.44],
        leftForeArm: [-1.42 + sway * 0.08, -0.28, 0.22],
        rightShoulder: [0, -0.06, -0.06],
        rightArm: [-0.52 - sway * 0.05, 0.22, 0.42],
        rightForeArm: [-1.52 - sway * 0.08, 0.28, -0.22],
        leftUpLeg: [-0.34 * amp, -0.10, 0.10],
        leftLeg: [0.46 * amp, 0, 0],
        leftFoot: [-0.12, 0, 0],
        rightUpLeg: [0.22 * amp, 0.16, -0.12],
        rightLeg: [0.28 * amp, 0, 0],
        rightFoot: [-0.16, 0, 0],
      },
      -0.062 + bounce,
      0,
      sway * 0.018,
      turnOff
    );
  }
}

const GAIT_AND_BVH_ALIAS_MAP: Record<string, string> = {
  hips: 'hips',
  root: 'hips',
  pelvis: 'hips',
  l5: 'spine',
  l4: 'spine',
  l3: 'spine',
  lowerback: 'spine',
  l2: 'spine1',
  l1: 'spine1',
  lowerchest: 'spine1',
  abdomen: 'spine1',
  midchest: 'spine2',
  chest: 'spine2',
  upperchest: 'spine2',
  thorax: 'spine2',
  claviclel: 'leftshoulder',
  clavicler: 'rightshoulder',
  upperarml: 'leftarm',
  upperarmr: 'rightarm',
  forearml: 'leftforearm',
  forearmr: 'rightforearm',
  handl: 'lefthand',
  handr: 'righthand',
  thighl: 'leftupleg',
  thighr: 'rightupleg',
  shinl: 'leftleg',
  shinr: 'rightleg',
  calfl: 'leftleg',
  calfr: 'rightleg',
  footl: 'leftfoot',
  footr: 'rightfoot',
};

/**
 * Normalizes Mixamo, Blender, MotionBricks, AND `na-bey/gait-motion` BVH bone track names
 * to match our `mixamorig*` bones. Handles `.L`/`.R` suffixes before stripping punctuation.
 * When `sourceRoot` is provided (FBX/GLB imports), retargets via world-space delta quaternions
 * into our A-pose skeleton so arms and shoulders align naturally without T-pose offset drift.
 */
export function retargetAnimationClip(
  clip: THREE.AnimationClip,
  bones: MannequinBones,
  sourceRoot?: THREE.Object3D | null
): THREE.AnimationClip {
  const canonicalMap: Record<string, string> = {};
  for (const name of Object.keys(bones.byName)) {
    const bare = name.replace(/^mixamorig:?/i, '').toLowerCase();
    canonicalMap[bare] = name;
  }

  const mapRawBone = (rawBone: string): string | null => {
    const normalizedLR = rawBone
      .replace(/^mixamorig:?/i, '')
      .replace(/\.([lr])$/i, (_m, s: string) => s.toLowerCase())
      .replace(/_([lr])$/i, (_m, s: string) => s.toLowerCase());
    const stripped = normalizedLR.replace(/[^a-z0-9]/gi, '').toLowerCase();
    const alias = GAIT_AND_BVH_ALIAS_MAP[stripped] ?? stripped;
    return canonicalMap[alias] ?? null;
  };

  // World-space delta retargeting path when source hierarchy is available (Mixamo FBX/GLB)
  if (sourceRoot) {
    sourceRoot.updateMatrixWorld(true);
    const srcNodesByMapped = new Map<string, THREE.Object3D>();
    sourceRoot.traverse((obj) => {
      if (!obj.name) return;
      const mapped = mapRawBone(obj.name);
      if (mapped && !srcNodesByMapped.has(mapped)) srcNodesByMapped.set(mapped, obj);
    });

    const rotTracksByMapped = new Map<string, THREE.KeyframeTrack>();
    let posTrack: THREE.KeyframeTrack | null = null;
    for (const tr of clip.tracks) {
      const dot = tr.name.lastIndexOf('.');
      if (dot < 0) continue;
      const rawBone = tr.name.slice(0, dot).split('|').pop()!.split('/').pop()!;
      const prop = tr.name.slice(dot + 1);
      const mapped = mapRawBone(rawBone);
      if (!mapped) continue;
      if (prop === 'quaternion' && !rotTracksByMapped.has(mapped)) {
        rotTracksByMapped.set(mapped, tr);
      } else if (prop === 'position' && mapped === 'mixamorigHips' && !posTrack) {
        posTrack = tr;
      }
    }

    if (rotTracksByMapped.size >= 6) {
      const droop = getBindArmDroopRad(bones);
      const restLocalQ = new Map<THREE.Object3D, THREE.Quaternion>();
      const restWorldQ = new Map<THREE.Object3D, THREE.Quaternion>();
      const animWorldQ = new Map<THREE.Object3D, THREE.Quaternion>();
      const tmpW = new THREE.Quaternion();
      const tmpP = new THREE.Quaternion();
      const tmpBindInv = new THREE.Quaternion();
      const targetWorldQ = new Map<string, THREE.Quaternion>();
      const zAxis = new THREE.Vector3(0, 0, 1);

      sourceRoot.traverse((obj) => {
        restLocalQ.set(obj, obj.quaternion.clone());
        obj.getWorldQuaternion(tmpW);
        restWorldQ.set(obj, tmpW.clone());
      });

      const fps = 30;
      const sampleCount = Math.max(2, Math.min(360, Math.round(clip.duration * fps) + 1));
      const times = new Float32Array(sampleCount);
      for (let i = 0; i < sampleCount; i++) {
        times[i] = (i / Math.max(1, sampleCount - 1)) * clip.duration;
      }

      const boneNames = bones.all.map((b) => b.name);
      const qValues = new Map<string, Float32Array>();
      for (const bn of boneNames) qValues.set(bn, new Float32Array(sampleCount * 4));

      const sampleQuatAt = (tr: THREE.KeyframeTrack, t: number, out: THREE.Quaternion) => {
        const ts = tr.times;
        const vs = tr.values;
        if (ts.length === 0) { out.identity(); return; }
        if (t <= ts[0]) { out.set(vs[0], vs[1], vs[2], vs[3]).normalize(); return; }
        const last = ts.length - 1;
        if (t >= ts[last]) { out.set(vs[last * 4], vs[last * 4 + 1], vs[last * 4 + 2], vs[last * 4 + 3]).normalize(); return; }
        let lo = 0, hi = last;
        while (hi - lo > 1) {
          const mid = (lo + hi) >> 1;
          if (ts[mid] <= t) lo = mid; else hi = mid;
        }
        const u = (t - ts[lo]) / Math.max(1e-6, ts[hi] - ts[lo]);
        tmpP.set(vs[lo * 4], vs[lo * 4 + 1], vs[lo * 4 + 2], vs[lo * 4 + 3]);
        out.set(vs[hi * 4], vs[hi * 4 + 1], vs[hi * 4 + 2], vs[hi * 4 + 3]);
        if (tmpP.dot(out) < 0) out.set(-out.x, -out.y, -out.z, -out.w);
        out.copy(tmpP).slerp(out, u).normalize();
      };

      const computeAnimWorld = (obj: THREE.Object3D, t: number): THREE.Quaternion => {
        const cached = animWorldQ.get(obj);
        if (cached) return cached;
        const mapped = obj.name ? mapRawBone(obj.name) : null;
        const tr = mapped ? rotTracksByMapped.get(mapped) : undefined;
        const localQ = tmpW.clone();
        if (tr) sampleQuatAt(tr, t, localQ);
        else localQ.copy(restLocalQ.get(obj) ?? localQ.identity());
        const parentW = obj.parent ? computeAnimWorld(obj.parent, t) : null;
        const out = parentW ? parentW.clone().multiply(localQ).normalize() : localQ.clone().normalize();
        animWorldQ.set(obj, out);
        return out;
      };

      for (let f = 0; f < sampleCount; f++) {
        const t = times[f];
        animWorldQ.clear();
        targetWorldQ.clear();

        for (const b of bones.all) {
          const srcObj = srcNodesByMapped.get(b.name);
          const deltaW = new THREE.Quaternion();
          if (srcObj) {
            const wAnim = computeAnimWorld(srcObj, t);
            const wRest = restWorldQ.get(srcObj)!;
            deltaW.copy(wAnim).multiply(tmpP.copy(wRest).invert()).normalize();
          }
          if (b === bones.leftArm) tmpBindInv.setFromAxisAngle(zAxis, droop);
          else if (b === bones.leftForeArm || b === bones.leftHand) tmpBindInv.setFromAxisAngle(zAxis, droop + 0.08);
          else if (b === bones.rightArm) tmpBindInv.setFromAxisAngle(zAxis, -droop);
          else if (b === bones.rightForeArm || b === bones.rightHand) tmpBindInv.setFromAxisAngle(zAxis, -(droop + 0.08));
          else tmpBindInv.identity();

          const wt = deltaW.multiply(tmpBindInv).normalize();
          targetWorldQ.set(b.name, wt);

          const parentBone = b.parent instanceof THREE.Bone ? b.parent : null;
          const localOut = parentBone && targetWorldQ.has(parentBone.name)
            ? tmpP.copy(targetWorldQ.get(parentBone.name)!).invert().multiply(wt).normalize()
            : wt.clone();
          const buf = qValues.get(b.name)!;
          if (f > 0) {
            const prevDot =
              buf[(f - 1) * 4] * localOut.x +
              buf[(f - 1) * 4 + 1] * localOut.y +
              buf[(f - 1) * 4 + 2] * localOut.z +
              buf[(f - 1) * 4 + 3] * localOut.w;
            if (prevDot < 0) localOut.set(-localOut.x, -localOut.y, -localOut.z, -localOut.w);
          }
          buf[f * 4] = localOut.x;
          buf[f * 4 + 1] = localOut.y;
          buf[f * 4 + 2] = localOut.z;
          buf[f * 4 + 3] = localOut.w;
        }
      }

      const retargetedTracks: THREE.KeyframeTrack[] = [];
      for (const bn of boneNames) {
        retargetedTracks.push(new THREE.QuaternionKeyframeTrack(`${bn}.quaternion`, times, qValues.get(bn)!));
      }
      if (posTrack) {
        const clone = posTrack.clone();
        clone.name = 'mixamorigHips.position';
        let maxAbs = 0;
        for (let i = 0; i < clone.values.length; i++) maxAbs = Math.max(maxAbs, Math.abs(clone.values[i]));
        const sc = maxAbs > 10 ? 0.01 : 1.0;
        for (let i = 0; i < clone.values.length; i++) clone.values[i] *= sc;
        retargetedTracks.push(clone);
      }
      return new THREE.AnimationClip(clip.name || 'Imported Motion', clip.duration, retargetedTracks);
    }
  }

  const tracks: THREE.KeyframeTrack[] = [];
  const usedTargetKeys = new Set<string>();

  for (const track of clip.tracks) {
    const dot = track.name.lastIndexOf('.');
    if (dot < 0) continue;
    const rawBone = track.name.slice(0, dot).split('|').pop()!.split('/').pop()!;
    const prop = track.name.slice(dot + 1);
    const mappedBone = mapRawBone(rawBone);
    if (!mappedBone) continue;

    if (prop === 'quaternion') {
      const targetName = `${mappedBone}.quaternion`;
      if (usedTargetKeys.has(targetName)) continue;
      usedTargetKeys.add(targetName);
      const clone = track.clone();
      clone.name = targetName;
      tracks.push(clone);
    } else if (prop === 'position' && mappedBone === 'mixamorigHips') {
      const targetName = `${mappedBone}.position`;
      if (usedTargetKeys.has(targetName)) continue;
      usedTargetKeys.add(targetName);
      const clone = track.clone();
      clone.name = targetName;
      let maxAbs = 0;
      for (let i = 0; i < clone.values.length; i++) {
        maxAbs = Math.max(maxAbs, Math.abs(clone.values[i]));
      }
      const scale = maxAbs > 10 ? 0.01 : 1.0;
      for (let i = 0; i < clone.values.length; i++) {
        clone.values[i] *= scale;
      }
      tracks.push(clone);
    }
  }

  return new THREE.AnimationClip(clip.name || 'Imported Motion', clip.duration, tracks);
}
