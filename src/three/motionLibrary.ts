import * as THREE from 'three';
import type { MannequinBones } from './mannequinRig';

export type PoseId =
  | 'hero'
  | 'run'
  | 'sprint'
  | 'walk'
  | 'kick'
  | 'victory'
  | 'idle'
  | 'a-pose';

export interface MotionPreset {
  id: PoseId;
  label: string;
  loop: boolean;
  defaultPlaying: boolean;
}

export const MOTION_PRESETS: MotionPreset[] = [
  { id: 'a-pose', label: 'No Animation (Static)', loop: false, defaultPlaying: false },
  { id: 'hero', label: 'Hero Pose', loop: true, defaultPlaying: false },
  { id: 'walk', label: 'Runway Walk', loop: true, defaultPlaying: true },
  { id: 'run', label: 'Running', loop: true, defaultPlaying: true },
  { id: 'sprint', label: 'Sprint', loop: true, defaultPlaying: true },
  { id: 'kick', label: 'Soccer Kick', loop: true, defaultPlaying: true },
  { id: 'victory', label: 'Victory', loop: true, defaultPlaying: false },
  { id: 'idle', label: 'Idle Breath', loop: true, defaultPlaying: true },
];

type EulerMap = Partial<Record<keyof Omit<MannequinBones, 'all' | 'byName'>, [number, number, number]>>;

function setRot(bones: MannequinBones, map: EulerMap, hipsOffsetY = 0, hipsOffsetZ = 0) {
  for (const b of bones.all) {
    b.rotation.set(0, 0, 0);
  }
  bones.hips.position.set(0, 0.94 + hipsOffsetY, hipsOffsetZ);

  (Object.keys(map) as Array<keyof EulerMap>).forEach((k) => {
    const val = map[k];
    const bone = bones[k];
    if (val && bone) {
      bone.rotation.set(val[0], val[1], val[2]);
    }
  });
}

/**
 * Evaluates natural human biomechanical motion at phase time t (seconds).
 * Sign conventions:
 *  - Legs hanging -Y: rotX < 0 swings thigh FORWARD (+Z), rotX > 0 extends BACK (-Z).
 *  - Knees (shin -Y): rotX > 0 bends shin BACKWARD (anatomical knee flexion).
 *  - Spine: rotX > 0 leans torso FORWARD (+Z).
 *  - Arms dropped along sides via leftArm.rz < 0 / rightArm.rz > 0:
 *    - rotX < 0 swings arm FORWARD (+Z) in the sagittal plane (contralateral to legs!).
 *    - foreArm.rx < 0 flexes elbow forward/up naturally!
 */
export function applyProceduralPose(bones: MannequinBones, pose: PoseId, t: number): void {
  const sin = Math.sin;
  const cos = Math.cos;

  if (pose === 'a-pose') {
    setRot(bones, {});
    return;
  }

  if (pose === 'idle') {
    const b = sin(t * 2.1);
    const sway = sin(t * 1.05);
    setRot(
      bones,
      {
        hips: [0.015, sway * 0.03, sway * 0.015],
        spine: [0.015 + b * 0.012, -sway * 0.015, -sway * 0.015],
        spine2: [0.015 + b * 0.02, 0, 0],
        neck: [-0.015 - b * 0.012, sway * 0.02, 0],
        leftArm: [0.04 + b * 0.015, -0.05, -0.48 - b * 0.015],
        leftForeArm: [-0.18, -0.06, 0.05],
        rightArm: [0.04 + b * 0.015, 0.05, 0.48 + b * 0.015],
        rightForeArm: [-0.18, 0.06, -0.05],
        leftUpLeg: [-0.03, -0.03, 0.02],
        leftLeg: [0.04, 0, 0],
        rightUpLeg: [0.03, 0.03, -0.02],
        rightLeg: [0.04, 0, 0],
      },
      b * 0.004
    );
    return;
  }

  if (pose === 'hero') {
    const b = sin(t * 1.6);
    setRot(
      bones,
      {
        hips: [0.02, -0.18, 0.03],
        spine: [0.02, 0.08, -0.02],
        spine1: [0.02, 0.07, -0.02],
        spine2: [0.02 + b * 0.015, 0.06, -0.015],
        neck: [-0.02, -0.06, 0.015],
        head: [0.01, -0.1, 0],
        leftArm: [0.08, -0.08, -0.42],
        leftForeArm: [-0.42, -0.12, 0.08],
        rightArm: [-0.12, 0.08, 0.42],
        rightForeArm: [-0.36, 0.12, -0.08],
        leftUpLeg: [-0.16, -0.1, 0.07],
        leftLeg: [0.2, 0, 0],
        leftFoot: [-0.04, 0, 0],
        rightUpLeg: [0.12, 0.14, -0.06],
        rightLeg: [0.1, 0, 0],
        rightFoot: [-0.14, 0, 0],
      },
      -0.012 + b * 0.004
    );
    return;
  }

  if (pose === 'victory') {
    const b = sin(t * 2.0);
    setRot(
      bones,
      {
        hips: [-0.02, -0.1, 0],
        spine: [-0.04, 0.05, 0],
        spine2: [-0.08 + b * 0.02, 0.05, 0],
        head: [-0.18, -0.04, 0],
        leftShoulder: [0, 0, 0.18],
        leftArm: [-0.25, -0.25, 1.38 + b * 0.04],
        leftForeArm: [-0.32, -0.15, 0.35],
        rightShoulder: [0, 0, -0.18],
        rightArm: [-0.25, 0.25, -1.38 - b * 0.04],
        rightForeArm: [-0.32, 0.15, -0.35],
        leftUpLeg: [-0.16, -0.14, 0.12],
        leftLeg: [0.2, 0, 0],
        rightUpLeg: [0.14, 0.14, -0.12],
        rightLeg: [0.18, 0, 0],
      },
      -0.01
    );
    return;
  }

  if (pose === 'walk') {
    const w = t * 4.2;
    const s = sin(w);
    const legAmp = 0.42;
    const armAmp = 0.34;
    const kneeAmp = 0.62;
    const bounce = -cos(2 * w) * 0.016 - 0.012;
    const leftKnee = 0.08 + Math.pow(Math.max(0, sin(w + 1.95)), 1.35) * kneeAmp + Math.max(0, sin(w - 0.5)) * 0.14;
    const rightKnee = 0.08 + Math.pow(Math.max(0, sin(w + Math.PI + 1.95)), 1.35) * kneeAmp + Math.max(0, sin(w + Math.PI - 0.5)) * 0.14;

    setRot(
      bones,
      {
        hips: [0.02, s * 0.10, -s * 0.03],
        spine: [0.02, -s * 0.06, s * 0.015],
        spine2: [0.02, -s * 0.12, s * 0.015],
        neck: [-0.02, s * 0.06, 0],
        // Contralateral sagittal arm swing (left leg forward s>0 -> right arm forward rx<0!)
        leftArm: [s * armAmp + 0.04, -0.05, -0.52],
        leftForeArm: [-0.22 - Math.max(0, -s) * 0.24, -0.06, 0.04],
        rightArm: [-s * armAmp + 0.04, 0.05, 0.52],
        rightForeArm: [-0.22 - Math.max(0, s) * 0.24, 0.06, -0.04],
        // Human heel-strike / swing knee flexion
        leftUpLeg: [-s * legAmp, 0, 0.02],
        leftLeg: [leftKnee, 0, 0],
        leftFoot: [cos(w) * 0.18 - Math.max(0, s) * 0.14, 0, 0],
        rightUpLeg: [s * legAmp, 0, -0.02],
        rightLeg: [rightKnee, 0, 0],
        rightFoot: [-cos(w) * 0.18 - Math.max(0, -s) * 0.14, 0, 0],
      },
      bounce
    );
    return;
  }

  if (pose === 'run' || pose === 'sprint') {
    const isSprint = pose === 'sprint';
    const w = t * (isSprint ? 9.2 : 7.0);
    const s = sin(w);
    const legAmp = isSprint ? 0.92 : 0.68;
    const armAmp = isSprint ? 0.86 : 0.64;
    const kneeAmp = isSprint ? 1.42 : 1.08;
    const lean = isSprint ? 0.24 : 0.14;
    const bounce = -cos(2 * w) * (isSprint ? 0.036 : 0.026) - 0.024;
    const leftKnee = 0.08 + Math.pow(Math.max(0, sin(w + 1.95)), 1.35) * kneeAmp + Math.max(0, sin(w - 0.5)) * 0.14;
    const rightKnee = 0.08 + Math.pow(Math.max(0, sin(w + Math.PI + 1.95)), 1.35) * kneeAmp + Math.max(0, sin(w + Math.PI - 0.5)) * 0.14;

    setRot(
      bones,
      {
        hips: [lean * 0.55, s * (isSprint ? 0.12 : 0.10), -s * 0.03],
        spine: [lean * 0.42, -s * 0.08, s * 0.02],
        spine1: [lean * 0.28, -s * 0.08, 0],
        spine2: [lean * 0.20, -s * (isSprint ? 0.16 : 0.14), 0],
        neck: [-lean * 0.50, s * 0.08, 0],
        head: [-lean * 0.24, s * 0.05, 0],
        // Athletic contralateral arm pump in sagittal plane (bent ~75-90° elbows, zero chest clipping!)
        leftArm: [s * armAmp + 0.05, -0.05, -0.52],
        leftForeArm: [-0.95 - Math.max(0, -s) * 0.35, -0.10, 0.06],
        rightArm: [-s * armAmp + 0.05, 0.05, 0.52],
        rightForeArm: [-0.95 - Math.max(0, s) * 0.35, 0.10, -0.06],
        // Dynamic human stride & swing-phase knee recovery
        leftUpLeg: [-s * legAmp - 0.08, 0, 0.02],
        leftLeg: [leftKnee, 0, 0],
        leftFoot: [cos(w) * 0.22 - Math.max(0, s) * 0.12, 0, 0],
        rightUpLeg: [s * legAmp - 0.08, 0, -0.02],
        rightLeg: [rightKnee, 0, 0],
        rightFoot: [-cos(w) * 0.22 - Math.max(0, -s) * 0.12, 0, 0],
      },
      bounce
    );
    return;
  }

  if (pose === 'kick') {
    const phase = (sin(t * 3.2) + 1) * 0.5; // 0 wind-up -> 1 strike follow-through
    const swing = phase * 2 - 1; // -1..+1
    setRot(
      bones,
      {
        hips: [0.04 - swing * 0.05, -swing * 0.30, swing * 0.06],
        spine: [0.06, swing * 0.16, -swing * 0.04],
        spine2: [0.05, swing * 0.22, -swing * 0.05],
        neck: [-0.06, -swing * 0.14, 0],
        // Contralateral sagittal arm balance (left arm swings forward as right leg winds back, vice versa)
        leftArm: [swing * 0.55 - 0.08, -0.06, -0.44 - Math.max(0, -swing) * 0.18],
        leftForeArm: [-0.42 - Math.max(0, -swing) * 0.24, -0.08, 0.06],
        rightArm: [-swing * 0.45 + 0.06, 0.06, 0.46 + Math.max(0, swing) * 0.18],
        rightForeArm: [-0.36 - Math.max(0, swing) * 0.22, 0.08, -0.06],
        leftUpLeg: [-0.14, -0.06, 0.08],
        leftLeg: [0.20, 0, 0],
        rightUpLeg: [0.62 - phase * 1.62, -0.08, -0.10],
        rightLeg: [Math.max(0.06, (1 - phase) * 1.16), 0, 0],
        rightFoot: [0.18, 0, 0],
      },
      -0.02 + Math.abs(swing) * 0.012
    );
  }
}

/** Normalizes Mixamo / Blender / MotionBricks bone track names to match our `mixamorig*` bones. */
export function retargetAnimationClip(
  clip: THREE.AnimationClip,
  bones: MannequinBones
): THREE.AnimationClip {
  const canonicalMap: Record<string, string> = {};
  for (const name of Object.keys(bones.byName)) {
    const bare = name.replace(/^mixamorig:?/i, '').toLowerCase();
    canonicalMap[bare] = name;
  }

  const tracks: THREE.KeyframeTrack[] = [];
  for (const track of clip.tracks) {
    const dot = track.name.lastIndexOf('.');
    if (dot < 0) continue;
    const rawBone = track.name.slice(0, dot).split('|').pop()!.split('/').pop()!;
    const prop = track.name.slice(dot + 1);
    const key = rawBone.replace(/^mixamorig:?/i, '').replace(/[^a-z0-9]/gi, '').toLowerCase();
    const mappedBone = canonicalMap[key];
    if (!mappedBone) continue;

    // Only keep quaternion/rotation tracks (+ gentle hips position scaled!) so bone proportions never stretch!
    if (prop === 'quaternion') {
      const clone = track.clone();
      clone.name = `${mappedBone}.quaternion`;
      tracks.push(clone);
    } else if (prop === 'position' && mappedBone === 'mixamorigHips') {
      const clone = track.clone();
      clone.name = `${mappedBone}.position`;
      // Normalize cm-scale Mixamo exports (hips y ~ 95) down to meter scale (~0.94)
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
