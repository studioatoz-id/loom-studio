import * as THREE from 'three';
import type { MannequinBones } from './mannequinRig';
import { gaitTiming } from './gaitMotion';

export type MocapBoneKey = keyof Omit<MannequinBones, 'all' | 'byName'>;

export interface MocapClipData {
  fps: number;
  duration: number;
  loop: boolean;
  frameCount: number;
  hipsPos: number[]; // flat [x, y, z, ...]
  bones: Record<MocapBoneKey, number[]>; // flat [qx, qy, qz, qw, ...]
}

export interface MocapBank {
  version: number;
  fps: number;
  bones: MocapBoneKey[];
  sources: string[];
  clips: Record<string, MocapClipData>;
}

export type GroundingMode = 'strict' | 'clamp' | 'none';

export interface MocapEvalOptions {
  amplitudeScale?: number;
  leanOffset?: number;
  turnOffsetY?: number;
  minArmClearanceX?: number;
  grounding?: GroundingMode;
}

const MOCAP_URL = './models/human-mocap.json';

// Strictly parent -> child topological order matching human-mocap.json
const BONE_ORDER: ReadonlyArray<MocapBoneKey> = [
  'hips',
  'spine',
  'spine1',
  'spine2',
  'neck',
  'head',
  'leftShoulder',
  'leftArm',
  'leftForeArm',
  'leftHand',
  'rightShoulder',
  'rightArm',
  'rightForeArm',
  'rightHand',
  'leftUpLeg',
  'leftLeg',
  'leftFoot',
  'rightUpLeg',
  'rightLeg',
  'rightFoot',
];

const PARENT_MAP: Record<MocapBoneKey, MocapBoneKey | null> = {
  hips: null,
  spine: 'hips',
  spine1: 'spine',
  spine2: 'spine1',
  neck: 'spine2',
  head: 'neck',
  leftShoulder: 'spine2',
  leftArm: 'leftShoulder',
  leftForeArm: 'leftArm',
  leftHand: 'leftForeArm',
  rightShoulder: 'spine2',
  rightArm: 'rightShoulder',
  rightForeArm: 'rightArm',
  rightHand: 'rightForeArm',
  leftUpLeg: 'hips',
  leftLeg: 'leftUpLeg',
  leftFoot: 'leftLeg',
  rightUpLeg: 'hips',
  rightLeg: 'rightUpLeg',
  rightFoot: 'rightLeg',
};

const LOWER_BODY_KEYS = new Set<MocapBoneKey>([
  'hips',
  'leftUpLeg',
  'leftLeg',
  'leftFoot',
  'rightUpLeg',
  'rightLeg',
  'rightFoot',
]);

let cachedBank: MocapBank | null = null;
let loadPromise: Promise<MocapBank> | null = null;

export function registerMocapBank(bank: MocapBank): void {
  cachedBank = bank;
  loadPromise = Promise.resolve(bank);
}

export function isMocapLoaded(): boolean {
  return cachedBank !== null;
}

export function getMocapClip(id: string): MocapClipData | null {
  return cachedBank?.clips[id] ?? null;
}

export function loadMocapLibrary(): Promise<MocapBank> {
  if (cachedBank) return Promise.resolve(cachedBank);
  if (loadPromise) return loadPromise;

  loadPromise = fetch(MOCAP_URL)
    .then((res) => {
      if (!res.ok) throw new Error(`HTTP ${res.status} loading ${MOCAP_URL}`);
      return res.json() as Promise<MocapBank>;
    })
    .then((bank) => {
      if (!bank?.clips?.walk) throw new Error('Invalid human-mocap.json payload');
      cachedBank = bank;
      return bank;
    })
    .catch((err) => {
      loadPromise = null;
      console.warn('Mocap library failed to load; using procedural fallback.', err);
      throw err;
    });

  return loadPromise;
}

const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);

// Zero-GC scratch buffers shared across evaluations
const _dw: Record<MocapBoneKey, THREE.Quaternion> = Object.fromEntries(
  BONE_ORDER.map((k) => [k, new THREE.Quaternion()])
) as Record<MocapBoneKey, THREE.Quaternion>;

const _worldOut: Record<MocapBoneKey, THREE.Quaternion> = Object.fromEntries(
  BONE_ORDER.map((k) => [k, new THREE.Quaternion()])
) as Record<MocapBoneKey, THREE.Quaternion>;

const _qA = new THREE.Quaternion();
const _qB = new THREE.Quaternion();
const _qBindInv = new THREE.Quaternion();
const _qParentInv = new THREE.Quaternion();
const _qLean = new THREE.Quaternion();
const _qTurn = new THREE.Quaternion();
const _qAbd = new THREE.Quaternion();
const _qIdent = new THREE.Quaternion();
const _axisX = new THREE.Vector3(1, 0, 0);
const _axisY = new THREE.Vector3(0, 1, 0);
const _axisZ = new THREE.Vector3(0, 0, 1);
const _hipsVec = new THREE.Vector3();
const _armDir = new THREE.Vector3();
const _footL = new THREE.Vector3();
const _footR = new THREE.Vector3();

function getBindArmDroopRad(bones: MannequinBones): number {
  const dx = Math.abs(bones.leftForeArm.position.x);
  const dy = -bones.leftForeArm.position.y;
  if (dx < 1e-4 && dy < 1e-4) return (54 * Math.PI) / 180;
  return Math.atan2(dy, dx);
}

function sampleClipQuat(clip: MocapClipData, key: MocapBoneKey, frameF: number, out: THREE.Quaternion): void {
  const arr = clip.bones[key];
  const n = clip.frameCount;
  if (!arr || n <= 0) {
    out.identity();
    return;
  }
  if (n === 1) {
    out.set(arr[0], arr[1], arr[2], arr[3]).normalize();
    return;
  }
  const f = clip.loop ? ((frameF % n) + n) % n : clamp(frameF, 0, n - 1);
  const i0 = Math.floor(f);
  const i1 = clip.loop ? (i0 + 1) % n : Math.min(n - 1, i0 + 1);
  const u = f - i0;

  const o0 = i0 * 4;
  const o1 = i1 * 4;
  _qA.set(arr[o0], arr[o0 + 1], arr[o0 + 2], arr[o0 + 3]);
  _qB.set(arr[o1], arr[o1 + 1], arr[o1 + 2], arr[o1 + 3]);
  if (_qA.dot(_qB) < 0) _qB.set(-_qB.x, -_qB.y, -_qB.z, -_qB.w);
  out.copy(_qA).slerp(_qB, u).normalize();
}

function sampleClipHips(clip: MocapClipData, frameF: number, out: THREE.Vector3): void {
  const arr = clip.hipsPos;
  const n = clip.frameCount;
  if (!arr || n <= 0) {
    out.set(0, 0, 0);
    return;
  }
  if (n === 1) {
    out.set(arr[0], arr[1], arr[2]);
    return;
  }
  const f = clip.loop ? ((frameF % n) + n) % n : clamp(frameF, 0, n - 1);
  const i0 = Math.floor(f);
  const i1 = clip.loop ? (i0 + 1) % n : Math.min(n - 1, i0 + 1);
  const u = f - i0;
  const o0 = i0 * 3;
  const o1 = i1 * 3;
  out.set(
    arr[o0] + (arr[o1] - arr[o0]) * u,
    arr[o0 + 1] + (arr[o1 + 1] - arr[o0 + 1]) * u,
    arr[o0 + 2] + (arr[o1 + 2] - arr[o0 + 2]) * u
  );
}

/**
 * Applies canonical world-space delta quaternions `_dw` onto LoomStudio's A-pose
 * Mixamo-compatible skeleton with garment-safe arm clearance and soft floor grounding.
 */
function applyWorldDeltasToRig(
  bones: MannequinBones,
  hipsDelta: THREE.Vector3,
  opts?: MocapEvalOptions
): void {
  const amp = opts?.amplitudeScale ?? 1.0;
  const leanOff = opts?.leanOffset ?? 0;
  const turnOff = opts?.turnOffsetY ?? 0;
  const minClearX = opts?.minArmClearanceX ?? 0.34;
  const grounding: GroundingMode = opts?.grounding ?? 'strict';
  const droop = getBindArmDroopRad(bones);

  // Subtle motion amplitude scaling relative to neutral identity pose
  if (Math.abs(amp - 1.0) > 0.01) {
    const aClamped = clamp(amp, 0.35, 1.35);
    for (const key of BONE_ORDER) {
      if (aClamped < 1.0) {
        _dw[key].slerp(_qIdent, 1 - aClamped).normalize();
      } else {
        _qA.copy(_qIdent).slerp(_dw[key], aClamped).normalize();
        _dw[key].copy(_qA);
      }
    }
    hipsDelta.multiplyScalar(aClamped);
  }

  // Optional subtle forward torso lean distributed cleanly along spine chain
  if (Math.abs(leanOff) > 1e-4) {
    const spineKeys: MocapBoneKey[] = ['spine', 'spine1', 'spine2'];
    const share = leanOff / spineKeys.length;
    _qLean.setFromAxisAngle(_axisX, share);
    for (const k of spineKeys) _dw[k].premultiply(_qLean).normalize();
    _qLean.setFromAxisAngle(_axisX, -leanOff * 0.65);
    _dw.neck.premultiply(_qLean).normalize();
    _qLean.setFromAxisAngle(_axisX, -leanOff * 0.35);
    _dw.head.premultiply(_qLean).normalize();
  }

  // Garment-safe clavicle lift + outward arm clearance cushion (prevents inner biceps clipping ribcage)
  const armSides: Array<{ side: 1 | -1; shKey: MocapBoneKey; keys: [MocapBoneKey, MocapBoneKey, MocapBoneKey] }> = [
    { side: 1, shKey: 'leftShoulder', keys: ['leftArm', 'leftForeArm', 'leftHand'] },
    { side: -1, shKey: 'rightShoulder', keys: ['rightArm', 'rightForeArm', 'rightHand'] },
  ];
  for (const { side, shKey, keys } of armSides) {
    _armDir.set(side, 0, 0).applyQuaternion(_dw[shKey]);
    if (_armDir.y < -0.06) {
      const shLift = Math.asin(-0.06) - Math.asin(clamp(_armDir.y, -0.95, 0.95));
      _qAbd.setFromAxisAngle(_axisZ, side * shLift);
      _dw[shKey].premultiply(_qAbd).normalize();
      for (const k of keys) _dw[k].premultiply(_qAbd).normalize();
    }
    _armDir.set(side, 0, 0).applyQuaternion(_dw[keys[0]]);
    if (_armDir.y < -0.15) {
      const horiz = clamp(side * _armDir.x, -0.95, 0.95);
      const latFade = clamp(1 - Math.abs(_armDir.z) / 0.55, 0.35, 1.0);
      const effClear = minClearX * latFade;
      if (horiz < effClear) {
        const deltaOut = Math.asin(clamp(effClear, 0, 0.85)) - Math.asin(horiz);
        // Smooth blend fades in near the ribcage so natural swing arcs remain fluid
        const fade = clamp((effClear - horiz) / 0.25, 0, 1);
        const abd = deltaOut * (0.65 + 0.35 * fade);
        _qAbd.setFromAxisAngle(_axisZ, side * abd);
        for (const k of keys) _dw[k].premultiply(_qAbd).normalize();
      }
    }
  }

  // Pre-multiply global runway/spin yaw around +Y when turning
  let hx = hipsDelta.x;
  const hy = hipsDelta.y;
  let hz = hipsDelta.z;
  if (Math.abs(turnOff) > 1e-4) {
    _qTurn.setFromAxisAngle(_axisY, turnOff);
    for (const k of BONE_ORDER) _dw[k].premultiply(_qTurn).normalize();
    const ct = Math.cos(turnOff);
    const st = Math.sin(turnOff);
    const rx = hx * ct + hz * st;
    const rz = -hx * st + hz * ct;
    hx = rx;
    hz = rz;
  }

  // Exact A-pose bind-offset inverse: W_target = deltaW * R_bind^-1, localQ = W_parent^-1 * W_target
  for (const k of BONE_ORDER) {
    if (k === 'leftArm') _qBindInv.setFromAxisAngle(_axisZ, droop);
    else if (k === 'leftForeArm' || k === 'leftHand') _qBindInv.setFromAxisAngle(_axisZ, droop + 0.08);
    else if (k === 'rightArm') _qBindInv.setFromAxisAngle(_axisZ, -droop);
    else if (k === 'rightForeArm' || k === 'rightHand') _qBindInv.setFromAxisAngle(_axisZ, -(droop + 0.08));
    else _qBindInv.identity();

    _worldOut[k].copy(_dw[k]).multiply(_qBindInv).normalize();
    const pKey = PARENT_MAP[k];
    const bone = bones[k];
    if (!pKey) {
      bone.quaternion.copy(_worldOut[k]);
    } else {
      _qParentInv.copy(_worldOut[pKey]).invert();
      bone.quaternion.copy(_qParentInv).multiply(_worldOut[k]).normalize();
    }
  }

  bones.hips.position.set(hx, 0.94 + hy, hz);

  // Soft floor grounding keeps feet planted solidly with zero floor sinking or floating
  if (grounding !== 'none') {
    bones.hips.updateMatrixWorld(true);
    bones.leftFoot.getWorldPosition(_footL);
    bones.rightFoot.getWorldPosition(_footR);
    const minFootY = Math.min(_footL.y, _footR.y);
    const soleRef = 0.070;
    if (minFootY < soleRef) {
      bones.hips.position.y += soleRef - minFootY;
    } else if (grounding === 'strict' && minFootY > soleRef + 0.022) {
      bones.hips.position.y -= (minFootY - (soleRef + 0.022)) * 0.75;
    }
    bones.hips.updateMatrixWorld(true);
  }
}

/** Evaluates a single baked real mocap clip onto `bones`. Returns false if mocap bank not loaded yet. */
export function evaluateMocapPose(
  clipId: string,
  tSeconds: number,
  bones: MannequinBones,
  opts?: MocapEvalOptions
): boolean {
  const clip = cachedBank?.clips[clipId];
  if (!clip) return false;
  const safeT = Number.isFinite(tSeconds) ? tSeconds : 0;
  const frameF = safeT * clip.fps;
  for (const k of BONE_ORDER) {
    sampleClipQuat(clip, k, frameF, _dw[k]);
  }
  sampleClipHips(clip, frameF, _hipsVec);
  applyWorldDeltasToRig(bones, _hipsVec, opts);
  return true;
}

const _hWalk = new THREE.Vector3();
const _hJog = new THREE.Vector3();
const _qWalk = new THREE.Quaternion();
const _qJog = new THREE.Quaternion();

/**
 * Phase-locked real mocap Walk <-> Jog transition combining `gait-motion` staggered
 * upper/lower timing with Mixamo `walk` and Mixamo `run` optical mocap clips.
 */
export function evaluateMocapWalkToJog(
  tSeconds: number,
  bones: MannequinBones,
  opts?: MocapEvalOptions
): boolean {
  const walkClip = cachedBank?.clips.walk;
  const jogClip = cachedBank?.clips.run;
  if (!walkClip || !jogClip) return false;

  const safeT = Number.isFinite(tSeconds) ? tSeconds : 0;
  const { cycles, upper, lower } = gaitTiming(safeT * 30);
  const phase = ((cycles % 1) + 1) % 1;
  const wf = phase * walkClip.frameCount;
  const jf = phase * jogClip.frameCount;

  for (const k of BONE_ORDER) {
    const w = LOWER_BODY_KEYS.has(k) ? lower : upper;
    sampleClipQuat(walkClip, k, wf, _qWalk);
    sampleClipQuat(jogClip, k, jf, _qJog);
    if (_qWalk.dot(_qJog) < 0) _qJog.set(-_qJog.x, -_qJog.y, -_qJog.z, -_qJog.w);
    _dw[k].copy(_qWalk).slerp(_qJog, w).normalize();
  }

  sampleClipHips(walkClip, wf, _hWalk);
  sampleClipHips(jogClip, jf, _hJog);
  _hipsVec.copy(_hWalk).lerp(_hJog, lower);

  applyWorldDeltasToRig(bones, _hipsVec, opts);
  return true;
}
