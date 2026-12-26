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
  { id: 'hero', label: 'Hero Pose', loop: true, defaultPlaying: false },
  { id: 'run', label: 'Running', loop: true, defaultPlaying: true },
  { id: 'sprint', label: 'Sprint', loop: true, defaultPlaying: true },
  { id: 'walk', label: 'Runway Walk', loop: true, defaultPlaying: true },
  { id: 'kick', label: 'Soccer Kick', loop: true, defaultPlaying: true },
  { id: 'victory', label: 'Victory', loop: true, defaultPlaying: false },
  { id: 'idle', label: 'Idle Breath', loop: true, defaultPlaying: true },
  { id: 'a-pose', label: 'A-Pose Fit', loop: true, defaultPlaying: false },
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
 * Evaluates crisp, dynamic athletic mannequin motion at normalized phase time t (seconds).
 * Sign conventions:
 *  - +X rotation tilts limb BACK/DOWN or bends knee BACK depending on bone:
 *    - Legs hanging -Y: rotX < 0 lifts leg FORWARD (+Z), rotX > 0 kicks leg BACK (-Z).
 *    - Knees (shin -Y): rotX > 0 bends shin BACKWARD (anatomical knee bend!).
 *    - Spine leaning forward: rotX > 0 leans torso FORWARD (+Z).
 *    - Arms hanging outward-down (+X,-Y for Left; -X,-Y for Right):
 *      - LeftArm rotZ < 0 drops arm down to side; rotY < 0 swings arm FORWARD (+Z)!
 *      - RightArm rotZ > 0 drops arm down to side; rotY > 0 swings arm FORWARD (+Z)!
 *      - LeftForeArm rotY < 0 / rotZ > 0 bends elbow forward!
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
        hips: [0.02, sway * 0.04, sway * 0.02],
        spine: [0.02 + b * 0.015, -sway * 0.02, -sway * 0.02],
        spine2: [0.02 + b * 0.025, 0, 0],
        neck: [-0.02 - b * 0.015, sway * 0.03, 0],
        leftArm: [0.04, -0.08 + b * 0.02, -0.44 - b * 0.02],
        leftForeArm: [-0.14, -0.18, 0.12],
        rightArm: [0.04, 0.08 - b * 0.02, 0.44 + b * 0.02],
        rightForeArm: [-0.14, 0.18, -0.12],
        leftUpLeg: [-0.04, -0.04, 0.02],
        leftLeg: [0.05, 0, 0],
        rightUpLeg: [0.04, 0.04, -0.02],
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
        hips: [0.02, -0.18, 0.04],
        spine: [0.03, 0.09, -0.03],
        spine1: [0.02, 0.08, -0.02],
        spine2: [0.02 + b * 0.02, 0.06, -0.02],
        neck: [-0.02, -0.06, 0.02],
        head: [0.02, -0.1, 0],
        leftArm: [0.12, -0.32, -0.32],
        leftForeArm: [-0.36, -0.58, 0.35],
        rightArm: [-0.08, 0.25, 0.36],
        rightForeArm: [-0.28, 0.42, -0.2],
        leftUpLeg: [-0.18, -0.12, 0.08],
        leftLeg: [0.22, 0, 0],
        leftFoot: [-0.05, 0, 0],
        rightUpLeg: [0.14, 0.16, -0.07],
        rightLeg: [0.12, 0, 0],
        rightFoot: [-0.18, 0, 0],
      },
      -0.015 + b * 0.004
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
        leftArm: [-0.25, -0.3, 1.38 + b * 0.04],
        leftForeArm: [-0.32, -0.15, 0.45],
        rightShoulder: [0, 0, -0.18],
        rightArm: [-0.25, 0.3, -1.38 - b * 0.04],
        rightForeArm: [-0.32, 0.15, -0.45],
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
    const w = t * 4.4;
    const s = sin(w);
    const bounce = Math.abs(cos(w)) * 0.028 - 0.016;
    setRot(
      bones,
      {
        hips: [0.03, s * 0.12, -s * 0.045],
        spine: [0.03, -s * 0.07, s * 0.02],
        spine2: [0.02, -s * 0.09, s * 0.02],
        neck: [-0.02, s * 0.04, 0],
        leftArm: [0.06, -s * 0.32, -0.42],
        leftForeArm: [-0.24, -0.22 - Math.max(0, s) * 0.15, 0.12],
        rightArm: [0.06, -s * 0.32, 0.42],
        rightForeArm: [-0.24, 0.22 + Math.max(0, -s) * 0.15, -0.12],
        leftUpLeg: [-s * 0.42, -0.02, 0.02],
        leftLeg: [Math.max(0.05, sin(w - 0.9) * 0.55 + 0.25), 0, 0],
        leftFoot: [s * 0.18, 0, 0],
        rightUpLeg: [s * 0.42, 0.02, -0.02],
        rightLeg: [Math.max(0.05, sin(w + Math.PI - 0.9) * 0.55 + 0.25), 0, 0],
        rightFoot: [-s * 0.18, 0, 0],
      },
      bounce
    );
    return;
  }

  if (pose === 'run' || pose === 'sprint') {
    const isSprint = pose === 'sprint';
    const w = t * (isSprint ? 9.6 : 7.4);
    const s = sin(w);
    const legAmp = isSprint ? 0.98 : 0.72;
    const armAmp = isSprint ? 0.95 : 0.72;
    const lean = isSprint ? 0.28 : 0.16;
    const bounce = Math.abs(cos(w)) * (isSprint ? 0.068 : 0.05) - 0.032;

    setRot(
      bones,
      {
        hips: [lean * 0.6, s * (isSprint ? 0.22 : 0.16), -s * 0.04],
        spine: [lean * 0.45, -s * 0.16, s * 0.03],
        spine1: [lean * 0.3, -s * 0.12, 0],
        spine2: [lean * 0.22, -s * 0.18, 0],
        neck: [-lean * 0.55, s * 0.08, 0],
        head: [-lean * 0.28, s * 0.05, 0],
        // Opposite arm drive
        leftArm: [0.18, -s * armAmp, -0.44],
        leftForeArm: [-0.42, -0.95 - s * 0.18, 0.34],
        rightArm: [0.18, -s * armAmp, 0.44],
        rightForeArm: [-0.42, 0.95 - s * 0.18, -0.34],
        // Dynamic mid-stride knee tuck
        leftUpLeg: [-s * legAmp - 0.12, 0, 0.02],
        leftLeg: [Math.max(0.14, (cos(w + 0.5) * 0.5 + 0.5) * (isSprint ? 1.48 : 1.15)), 0, 0],
        leftFoot: [s * 0.28, 0, 0],
        rightUpLeg: [s * legAmp - 0.12, 0, -0.02],
        rightLeg: [Math.max(0.14, (-cos(w + 0.5) * 0.5 + 0.5) * (isSprint ? 1.48 : 1.15)), 0, 0],
        rightFoot: [-s * 0.28, 0, 0],
      },
      bounce
    );
    return;
  }

  if (pose === 'kick') {
    const phase = (sin(t * 3.4) + 1) * 0.5; // 0 wind-up -> 1 strike follow-through
    const swing = phase * 2 - 1; // -1..+1
    setRot(
      bones,
      {
        hips: [0.06 - swing * 0.06, -swing * 0.36, swing * 0.08],
        spine: [0.08, swing * 0.2, -swing * 0.06],
        spine2: [0.06, swing * 0.28, -swing * 0.08],
        neck: [-0.08, -swing * 0.18, 0],
        leftArm: [-0.15, -0.35 + swing * 0.3, -0.18 + phase * 0.32],
        leftForeArm: [-0.35, -0.45, 0.2],
        rightArm: [0.1, 0.35 + swing * 0.3, 0.2 + (1 - phase) * 0.25],
        rightForeArm: [-0.32, 0.45, -0.2],
        leftUpLeg: [-0.16, -0.08, 0.1],
        leftLeg: [0.22, 0, 0],
        // Right leg swings back then snaps forward!
        rightUpLeg: [0.65 - phase * 1.68, -0.12, -0.14],
        rightLeg: [Math.max(0.06, (1 - phase) * 1.18), 0, 0],
        rightFoot: [0.22, 0, 0],
      },
      -0.025 + Math.abs(swing) * 0.015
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
