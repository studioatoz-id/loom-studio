/**
 * Biomechanical gait engine ported from `na-bey/gait-motion` (MIT License)
 * — PCHIP cyclic curves, 2-link sagittal knee IK, double-support floor transfer,
 * staggered upper/lower Walk <-> Jog cadence transitions, and forward lean sharing.
 * Scaled accurately to LoomStudio's 1.78m Mixamo mannequin skeleton.
 */

export type GaitMode = 'walk' | 'run' | 'sprint' | 'walk-to-jog';

export interface GaitModifiers {
  amplitudeScale?: number;
  leanOffset?: number;
}

export interface GaitMetrics {
  cycles: number;
  upperRun: number;
  lowerRun: number;
  leftKneeDeg: number;
  rightKneeDeg: number;
  leftFootGapCm: number;
  rightFootGapCm: number;
  hipsY: number;
}

export interface GaitPoseResult {
  hipsPos: [number, number, number]; // [x, y, z] in meters
  hips: [number, number, number];
  spine: [number, number, number];
  spine1: [number, number, number];
  spine2: [number, number, number];
  neck: [number, number, number];
  head: [number, number, number];
  leftShoulder: [number, number, number];
  leftArm: [number, number, number];
  leftForeArm: [number, number, number];
  leftHand: [number, number, number];
  rightShoulder: [number, number, number];
  rightArm: [number, number, number];
  rightForeArm: [number, number, number];
  rightHand: [number, number, number];
  leftUpLeg: [number, number, number];
  leftLeg: [number, number, number];
  leftFoot: [number, number, number];
  rightUpLeg: [number, number, number];
  rightLeg: [number, number, number];
  rightFoot: [number, number, number];
  metrics: GaitMetrics;
}

const DEG = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;
const TAU = Math.PI * 2;

export const GAIT_FPS = 30;
export const GAIT_WALK_FRAMES = 32;
export const GAIT_RUN_FRAMES = 20;
export const GAIT_MIX_FRAMES = 396;
export const GAIT_WALK_DURATION = GAIT_WALK_FRAMES / GAIT_FPS;
export const GAIT_RUN_DURATION = GAIT_RUN_FRAMES / GAIT_FPS;
export const GAIT_MIX_DURATION = GAIT_MIX_FRAMES / GAIT_FPS;
export const GAIT_SPRINT_DURATION = 0.52;

// LoomStudio MannequinBones leg dimensions (meters)
const HIP_JOINT_DY = -0.04; // hip socket sits at y = 0.90m when hips is at 0.94m
const HIP_JOINT_DX = 0.095;
const UPPER_LEN = 0.42;
const LOWER_LEN = 0.41;
const ANKLE_H = 0.07;
const HEEL_Z = -0.055;
const BALL_Z = 0.135;
const TOE_LEN = 0.075;
const HEIGHT_SCALE = 0.90 / 85.0; // maps gait-motion cm (~85cm hip height) to 0.90m

// [phase, thighFlexDeg, kneeFlexDeg, rearfootPitchDeg] (positive foot pitch = toes down)
// Verbatim from na-bey/gait-motion generate.py (MIT)
const WALK_TABLE: ReadonlyArray<readonly [number, number, number, number]> = [
  [0, 22, 5, -17],
  [0.10, 21, 16, 0],
  [0.18, 13, 14, 0],
  [0.33, -5, 5, 0],
  [0.47, -14, 9, 7],
  [0.50, -14, 14, 12],
  [0.59375, -2, 44, 54],
  [0.69, 13, 62, 49],
  [0.78, 24, 55, 24],
  [0.88, 25, 19, -10],
  [0.96, 23, 5, -19],
  [1, 22, 5, -17],
];

const RUN_TABLE: ReadonlyArray<readonly [number, number, number, number]> = [
  [0, 24, 19, -6],
  [0.08, 22, 37, 0],
  [0.15, 19, 44, 2],
  [0.24, 6, 37, 14],
  [0.35, -11, 26, 49],
  [0.43, -9, 52, 70],
  [0.5, 0, 76, 85],
  [0.65, 27, 98, 76],
  [0.75, 40, 75, 32],
  [0.86, 34, 29, -5],
  [0.94, 26, 17, -10],
  [1, 24, 19, -6],
];

// Scaled from na-bey/gait-motion running hip height trajectory (cm -> m)
const RUNNING_HIP_HEIGHT: ReadonlyArray<readonly [number, number]> = [
  [0, 81.8 * HEIGHT_SCALE],
  [0.1, 81.5 * HEIGHT_SCALE],
  [0.2, 80.3 * HEIGHT_SCALE],
  [0.3, 79.8 * HEIGHT_SCALE],
  [0.4, 81.6 * HEIGHT_SCALE],
  [0.5, 83.5 * HEIGHT_SCALE],
  [0.6, 85.1 * HEIGHT_SCALE],
  [0.7, 85.8 * HEIGHT_SCALE],
  [0.8, 86.35 * HEIGHT_SCALE],
  [0.9, 84.45 * HEIGHT_SCALE],
  [1, 81.8 * HEIGHT_SCALE],
];

const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);
const mix = (a: number, b: number, w: number): number => a + (b - a) * w;
const smooth01 = (t: number): number => {
  const u = clamp(t, 0, 1);
  return u * u * (3 - 2 * u);
};
const ramp = (value: number, begin: number, end: number): number => smooth01((value - begin) / (end - begin));

/** Cyclic piecewise cubic Hermite (PCHIP) interpolation matching na-bey/gait-motion generate.py. */
function sampleGaitRow(
  rows: ReadonlyArray<readonly number[]>,
  tRaw: number
): number[] {
  const t = ((tRaw % 1) + 1) % 1;
  const n = rows.length - 1;
  let i = 0;
  for (let j = 0; j < n; j++) {
    if (rows[j + 1][0] >= t) {
      i = j;
      break;
    }
  }
  const a = rows[i];
  const b = rows[i + 1];
  const h = Math.max(1e-6, b[0] - a[0]);
  const s = (t - a[0]) / h;
  const hHerm = s * s * (3 - 2 * s);

  const tangent = (jRaw: number, k: number): number => {
    const j = ((jRaw % n) + n) % n;
    const p = j === 0 ? rows[n - 1] : rows[j - 1];
    const q = rows[j];
    const r = rows[j + 1];
    const dp = j === 0 ? 1 - p[0] : q[0] - p[0];
    const dr = r[0] - q[0];
    const u = (q[k] - p[k]) / Math.max(1e-6, dp);
    const v = (r[k] - q[k]) / Math.max(1e-6, dr);
    return u * v > 0 ? (2 * u * v) / (u + v) : 0;
  };

  const out: number[] = [];
  for (let k = 1; k < a.length; k++) {
    const t0 = tangent(i, k);
    const t1 = tangent(i + 1, k);
    out.push(
      mix(a[k], b[k], hHerm) +
        h * s * (1 - s) * ((1 - s) * t0 - s * t1)
    );
  }
  return out;
}

/** Smoothly inverts integrated cadence duration curve (bisection matching gait.py `_progress`). */
function progress(elapsed: number, start: number, end: number): number {
  let left = 0;
  let right = 1;
  for (let i = 0; i < 45; i++) {
    const u = (left + right) * 0.5;
    const time = start * u + (end - start) * (u * u * u - 0.5 * u * u * u * u);
    if (time < elapsed) left = u;
    else right = u;
  }
  return (left + right) * 0.5;
}

/** Exact 396-frame 30fps Walk -> Jog -> Walk timing loop from na-bey/gait-motion `gait.py`. */
export function gaitTiming(frame: number): { cycles: number; upper: number; lower: number } {
  const safeFrame = Number.isFinite(frame) ? frame : 0;
  const t = ((safeFrame % GAIT_MIX_FRAMES) + GAIT_MIX_FRAMES) % GAIT_MIX_FRAMES;
  let p: number;
  if (t < 136) {
    p = t / 32;
  } else if (t < 162) {
    p = 4.25 + progress(t - 136, 32, 20);
  } else if (t < 282) {
    p = 5.25 + (t - 162) / 20;
  } else if (t < 308) {
    p = 11.25 + progress(t - 282, 20, 32);
  } else {
    p = 12.25 + (t - 308) / 32;
  }
  const upper = ramp(p, 4.29, 4.98) * (1 - ramp(p, 11.28, 11.992));
  const lower = ramp(p, 4.59, 4.848) * (1 - ramp(p, 11.59, 11.848));
  return { cycles: p, upper, lower };
}

/**
 * 2-circle sagittal IK selecting the forward-knee solution (hipZ/hipY, ankleZ/ankleY).
 * Clamps reach distance safely so NaN/throws can never occur.
 */
export function solveKnee(
  hipZ: number,
  hipY: number,
  ankleZ: number,
  ankleY: number,
  upper = UPPER_LEN,
  lower = LOWER_LEN
): [number, number] {
  let dz = ankleZ - hipZ;
  let dy = ankleY - hipY;
  if (dy >= -1e-4) dy = -1e-4;
  const minD = Math.abs(upper - lower) + 1e-4;
  const maxD = upper + lower - 1e-4;
  let d = Math.hypot(dz, dy);
  if (d < minD || d > maxD) {
    const s = clamp(d, minD, maxD) / Math.max(1e-6, d);
    dz *= s;
    dy *= s;
    d = Math.hypot(dz, dy);
  }
  const along = (upper * upper - lower * lower + d * d) / (2 * d);
  const normal = Math.sqrt(Math.max(0, upper * upper - along * along));
  return [
    hipZ + (along * dz - normal * dy) / d,
    hipY + (along * dy + normal * dz) / d,
  ];
}

/** Vertical Y displacement of a foot local offset rotated around X by angleDeg (+deg = toes down). */
function footLocalY(y: number, z: number, angleDeg: number): number {
  const rad = angleDeg * DEG;
  // Right-hand X rotation in Three.js: +rx rotates +Z downward (-Y) and -Z upward (+Y)
  return y * Math.cos(rad) - z * Math.sin(rad);
}

/** Computes a biomechanical gait frame at time `tSeconds` in LoomStudio's `MannequinBones` frame. */
export function evaluateGaitPose(
  tSeconds: number,
  mode: GaitMode,
  bindArmDroopRad: number,
  mods?: GaitModifiers
): GaitPoseResult {
  const safeT = Number.isFinite(tSeconds) ? tSeconds : 0;
  const amp = mods?.amplitudeScale ?? 1.0;
  const leanOff = mods?.leanOffset ?? 0;
  const isSprint = mode === 'sprint';
  const frame = safeT * GAIT_FPS;

  let cycles: number;
  let upper: number;
  let lower: number;

  if (mode === 'walk-to-jog') {
    const tm = gaitTiming(frame);
    cycles = tm.cycles;
    upper = tm.upper;
    lower = tm.lower;
  } else if (mode === 'walk') {
    cycles = frame / GAIT_WALK_FRAMES;
    upper = 0;
    lower = 0;
  } else if (mode === 'run') {
    cycles = frame / GAIT_RUN_FRAMES;
    upper = 1;
    lower = 1;
  } else {
    // sprint drives run IK core at ~1.32x cadence
    cycles = safeT / GAIT_SPRINT_DURATION;
    upper = 1;
    lower = 1;
  }

  const p = ((cycles % 1) + 1) % 1;
  const a = p * TAU;

  // Pelvis / torso angles (radians, converted to Three.js bone sign convention)
  // In LoomStudio: rotX > 0 leans torso FORWARD (+Z)
  const sprintLeanExtra = isSprint ? 6.5 : 0;
  const leanDeg = mix(3.0, 7.5, upper) + sprintLeanExtra + leanOff * RAD2DEG;
  const legScale = isSprint ? 1.22 * amp : amp;
  const armScale = isSprint ? 1.26 * amp : amp;

  const hipsYaw = -mix(4.8, 6.3, lower) * Math.cos(a + 0.2) * DEG * amp;
  const hipsRoll = 3.2 * Math.sin(a + 0.45) * DEG * amp;
  const chestYaw = mix(4.3, 7.2, upper) * Math.cos(a - 0.25) * DEG * amp;
  const rootX = mix(0.020, 0.011, lower) * Math.sin(a + 0.35) * amp;

  // Spine share relative to pelvis -> chest difference (matching na-bey/gait-motion SHARE curve)
  const hipsRx = leanDeg * 0.14 * DEG;
  const spineDeltaYaw = chestYaw - hipsYaw;
  const spinePitch = leanDeg * 0.28 * DEG;
  const spine1Pitch = leanDeg * 0.28 * DEG;
  const spine2Pitch = leanDeg * 0.30 * DEG;

  // Sample both legs from WALK/RUN PCHIP tables & solve 2-link sagittal knee IK
  const legData: Array<{
    phase: number;
    base: number;
    y: number;
    z: number;
    kneeDeg: number;
    footDeg: number;
    turnRad: number;
  }> = [];

  for (const side of [1, -1] as const) {
    const phase = ((p + (side < 0 ? 0.5 : 0)) % 1 + 1) % 1;
    const wRow = sampleGaitRow(WALK_TABLE, phase);
    const rRow = sampleGaitRow(RUN_TABLE, phase);

    let thighDeg = mix(wRow[0], rRow[0], lower) * legScale;
    let kneeDeg = mix(wRow[1], rRow[1], lower) * (isSprint ? 1.12 : 1.0);
    const footDeg = mix(wRow[2], rRow[2], lower);

    // Keep knee within clean anatomical bounds [3°..128°]
    kneeDeg = clamp(kneeDeg, 3, isSprint ? 128 : 114);
    thighDeg = clamp(thighDeg, -42, 62);

    const toeDeg = footDeg - 0.85 * Math.max(0, footDeg - 4);
    const heelY = footLocalY(-ANKLE_H, HEEL_Z, footDeg);
    const ballY = footLocalY(-ANKLE_H, BALL_Z, footDeg);
    const tipY = ballY + footLocalY(0, TOE_LEN, toeDeg);
    const depth = -Math.min(heelY, ballY, tipY);

    const hipRollOffsetY = side * HIP_JOINT_DX * Math.sin(hipsRoll);
    const y = UPPER_LEN * Math.cos(thighDeg * DEG) + LOWER_LEN * Math.cos((thighDeg - kneeDeg) * DEG);
    const z = UPPER_LEN * Math.sin(thighDeg * DEG) + LOWER_LEN * Math.sin((thighDeg - kneeDeg) * DEG);

    legData.push({
      phase,
      base: depth - hipRollOffsetY,
      y,
      z,
      kneeDeg,
      footDeg,
      turnRad: 3 * side * DEG,
    });
  }

  // Height transfer from leading support limb to trailing limb during double support
  const half = p % 0.5;
  const lead = legData[p < 0.5 ? 0 : 1];
  const rear = legData[p < 0.5 ? 1 : 0];
  let hipJointHeight = mix(lead.base + lead.y, rear.base + rear.y, smooth01((half - 0.436) / 0.064));

  const runHeightSample = sampleGaitRow(RUNNING_HIP_HEIGHT, 2 * half)[0];
  hipJointHeight = mix(hipJointHeight, runHeightSample - (isSprint ? 0.015 : 0), lower);
  hipJointHeight = clamp(hipJointHeight, 0.72, 0.93);

  const solvedLegs: Array<{
    thighRx: number;
    kneeRx: number;
    footRx: number;
    kneeDeg: number;
    gapCm: number;
    turnRad: number;
  }> = [];

  for (let li = 0; li < 2; li++) {
    const ld = legData[li];
    const stance = mix(0.59375, isSprint ? 0.31 : 0.35, lower);
    let free = smooth01((ld.phase - stance) / 0.06) * smooth01((1 - ld.phase) / 0.055);
    if (lower > 0 && lower < 1 && ld.phase < 0.5) free = 0;

    const minLift = mix(0.0115, isSprint ? 0.030 : 0.022, lower);
    const gap = free * Math.max(minLift, hipJointHeight - ld.base - ld.y);
    const down = Math.max(0.42, hipJointHeight - ld.base - gap);

    const desiredKnee = Math.max(4, ld.kneeDeg - 3);
    let reach2 = UPPER_LEN * UPPER_LEN + LOWER_LEN * LOWER_LEN + 2 * UPPER_LEN * LOWER_LEN * Math.cos(desiredKnee * DEG);
    if (down * down > reach2) {
      reach2 = UPPER_LEN * UPPER_LEN + LOWER_LEN * LOWER_LEN + 2 * UPPER_LEN * LOWER_LEN * Math.cos(4 * DEG);
    }
    const limit = Math.sqrt(Math.max(0.0001, reach2 - down * down));
    let zTarget = ld.z;
    if (ld.phase >= 0.46 && ld.phase <= 0.625 && zTarget < 0) {
      const low2 = UPPER_LEN * UPPER_LEN + LOWER_LEN * LOWER_LEN + 2 * UPPER_LEN * LOWER_LEN * Math.cos(Math.min(118, ld.kneeDeg + 3) * DEG);
      if (low2 > down * down) {
        zTarget = Math.min(zTarget, -Math.sqrt(low2 - down * down));
      }
    }
    zTarget = clamp(zTarget, -limit, limit);

    const [kz, ky] = solveKnee(0, down, zTarget, 0, UPPER_LEN, LOWER_LEN);
    const thighDegSolved = Math.atan2(kz, down - ky) * RAD2DEG;
    const shinDegSolved = Math.atan2(zTarget - kz, ky) * RAD2DEG;
    const kneeDegSolved = clamp(thighDegSolved - shinDegSolved, 2, 128);

    // Three.js leg sign convention: rotX < 0 swings thigh forward (+Z), knee rotX > 0 bends shin back
    const thighRx = -(thighDegSolved * DEG) - hipsRx;
    const kneeRx = kneeDegSolved * DEG;
    const footWorldRx = ld.footDeg * DEG;
    const footRx = clamp(footWorldRx - (-thighDegSolved * DEG + kneeRx) - hipsRx, -0.78, 0.78);

    solvedLegs.push({
      thighRx,
      kneeRx,
      footRx,
      kneeDeg: kneeDegSolved,
      gapCm: gap * 100,
      turnRad: ld.turnRad,
    });
  }

  // Contralateral sagittal arm drive matched to bindArmDroopRad so arms never clip torso!
  const targetHangFromHoriz = 1.32; // ~75.6° below horizontal = natural athletic side clearance
  const armDropDelta = clamp(targetHangFromHoriz - bindArmDroopRad, 0.05, 0.52);

  const armForSide = (side: 1 | -1) => {
    const phase = ((p + (side < 0 ? 0.5 : 0)) % 1 + 1) % 1;
    // Left leg forward (phase=0) -> left arm back (+rx in Three.js), right arm forward (-rx)
    const back = Math.cos(TAU * phase - 0.19);
    const armDeg = mix(5 + 16 * back, 11 + 32 * back, upper) * armScale;
    const elbowDeg = mix(20 - 10 * Math.cos(TAU * phase - 0.52), (isSprint ? 88 : 80) - 14 * Math.cos(TAU * phase - 0.61), upper);
    const clavicleYaw = (2.2 * Math.cos(a - 0.16) * DEG) * side;
    const armRx = clamp(armDeg * DEG - leanDeg * 0.25 * DEG, -1.08, 0.92);
    const elbowRx = -clamp(elbowDeg * DEG, 0.08, 1.85);
    return {
      shoulder: [0, clavicleYaw, side * (0.02 + upper * 0.025)] as [number, number, number],
      arm: [armRx, -side * 0.05, -side * armDropDelta] as [number, number, number],
      foreArm: [elbowRx, -side * 0.07, side * 0.04] as [number, number, number],
      hand: [-0.04, 0, side * 0.04] as [number, number, number],
    };
  };

  const leftArmPose = armForSide(1);
  const rightArmPose = armForSide(-1);
  const hipsWorldY = hipJointHeight - HIP_JOINT_DY;

  return {
    hipsPos: [rootX, hipsWorldY, 0],
    hips: [hipsRx, hipsYaw, hipsRoll],
    spine: [spinePitch, spineDeltaYaw * 0.28, -hipsRoll * 0.35],
    spine1: [spine1Pitch, spineDeltaYaw * 0.32, -hipsRoll * 0.35],
    spine2: [spine2Pitch, spineDeltaYaw * 0.40, -hipsRoll * 0.20],
    neck: [-leanDeg * 0.52 * DEG, -chestYaw * 0.45, -hipsRoll * 0.10],
    head: [-leanDeg * 0.34 * DEG, -chestYaw * 0.22, 0],
    leftShoulder: leftArmPose.shoulder,
    leftArm: leftArmPose.arm,
    leftForeArm: leftArmPose.foreArm,
    leftHand: leftArmPose.hand,
    rightShoulder: rightArmPose.shoulder,
    rightArm: rightArmPose.arm,
    rightForeArm: rightArmPose.foreArm,
    rightHand: rightArmPose.hand,
    leftUpLeg: [solvedLegs[0].thighRx, solvedLegs[0].turnRad, -hipsRoll * 0.25 + 0.02],
    leftLeg: [solvedLegs[0].kneeRx, 0, 0],
    leftFoot: [solvedLegs[0].footRx, 0, 0],
    rightUpLeg: [solvedLegs[1].thighRx, solvedLegs[1].turnRad, -hipsRoll * 0.25 - 0.02],
    rightLeg: [solvedLegs[1].kneeRx, 0, 0],
    rightFoot: [solvedLegs[1].footRx, 0, 0],
    metrics: {
      cycles,
      upperRun: upper,
      lowerRun: lower,
      leftKneeDeg: Number(solvedLegs[0].kneeDeg.toFixed(2)),
      rightKneeDeg: Number(solvedLegs[1].kneeDeg.toFixed(2)),
      leftFootGapCm: Number(solvedLegs[0].gapCm.toFixed(2)),
      rightFootGapCm: Number(solvedLegs[1].gapCm.toFixed(2)),
      hipsY: Number(hipsWorldY.toFixed(4)),
    },
  };
}

/** Evaluates gait telemetry metrics for diagnostics & UI inspection. */
export function evaluateGaitMetrics(tSeconds: number, mode: GaitMode): GaitMetrics {
  return evaluateGaitPose(tSeconds, mode, (54 * Math.PI) / 180).metrics;
}
