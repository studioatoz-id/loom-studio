import * as THREE from 'three';
import type { MannequinBones } from './mannequinRig';

export interface SkeletonOverlay {
  group: THREE.Group;
  update: () => void;
  dispose: () => void;
}

const GLSL_DQS_HELPERS = /* glsl */ `
#ifdef USE_SKINNING
uniform float uSmoothDQS;

vec4 loomMat3ToQuat(mat3 m) {
  // Normalize columns to guard against slight scale drift before extracting unit quaternion
  vec3 c0 = normalize(m[0]);
  vec3 c1 = normalize(m[1]);
  vec3 c2 = normalize(m[2]);
  float m00 = c0.x, m10 = c0.y, m20 = c0.z;
  float m01 = c1.x, m11 = c1.y, m21 = c1.z;
  float m02 = c2.x, m12 = c2.y, m22 = c2.z;
  float trace = m00 + m11 + m22;
  vec4 q;
  if (trace > 0.0) {
    float s = sqrt(trace + 1.0) * 2.0;
    q = vec4((m21 - m12) / s, (m02 - m20) / s, (m10 - m01) / s, 0.25 * s);
  } else if (m00 > m11 && m00 > m22) {
    float s = sqrt(max(1e-8, 1.0 + m00 - m11 - m22)) * 2.0;
    q = vec4(0.25 * s, (m01 + m10) / s, (m02 + m20) / s, (m21 - m12) / s);
  } else if (m11 > m22) {
    float s = sqrt(max(1e-8, 1.0 + m11 - m00 - m22)) * 2.0;
    q = vec4((m01 + m10) / s, 0.25 * s, (m12 + m21) / s, (m02 - m20) / s);
  } else {
    float s = sqrt(max(1e-8, 1.0 + m22 - m00 - m11)) * 2.0;
    q = vec4((m02 + m20) / s, (m12 + m21) / s, 0.25 * s, (m10 - m01) / s);
  }
  return normalize(q);
}

void loomMat4ToDualQuat(mat4 m, out vec4 qr, out vec4 qd) {
  qr = loomMat3ToQuat(mat3(m));
  vec3 t = m[3].xyz;
  qd = 0.5 * vec4(
     t.x * qr.w + t.y * qr.z - t.z * qr.y,
    -t.x * qr.z + t.y * qr.w + t.z * qr.x,
     t.x * qr.y - t.y * qr.x + t.z * qr.w,
    -t.x * qr.x - t.y * qr.y - t.z * qr.z
  );
}

void loomBlendDualQuats(
  mat4 b0, mat4 b1, mat4 b2, mat4 b3,
  vec4 w,
  out vec4 qrOut,
  out vec4 qdOut
) {
  vec4 r0, d0, r1, d1, r2, d2, r3, d3;
  loomMat4ToDualQuat(b0, r0, d0);
  loomMat4ToDualQuat(b1, r1, d1);
  loomMat4ToDualQuat(b2, r2, d2);
  loomMat4ToDualQuat(b3, r3, d3);

  // Antipodal sign alignment to prevent candy-wrapper collapse across joint blends
  if (dot(r0, r1) < 0.0) { r1 = -r1; d1 = -d1; }
  if (dot(r0, r2) < 0.0) { r2 = -r2; d2 = -d2; }
  if (dot(r0, r3) < 0.0) { r3 = -r3; d3 = -d3; }

  vec4 qr = r0 * w.x + r1 * w.y + r2 * w.z + r3 * w.w;
  vec4 qd = d0 * w.x + d1 * w.y + d2 * w.z + d3 * w.w;
  float len = max(1e-6, length(qr));
  qrOut = qr / len;
  qdOut = qd / len;
}

vec3 loomDqsTransformPos(vec4 qr, vec4 qd, vec3 v) {
  vec3 rotated = v + 2.0 * cross(qr.xyz, cross(qr.xyz, v) + qr.w * v);
  vec3 trans = 2.0 * (qr.w * qd.xyz - qd.w * qr.xyz + cross(qr.xyz, qd.xyz));
  return rotated + trans;
}

vec3 loomDqsTransformNormal(vec4 qr, vec3 n) {
  return n + 2.0 * cross(qr.xyz, cross(qr.xyz, n) + qr.w * n);
}
#endif
`;

const GLSL_DQS_NORMAL = /* glsl */ `
#ifdef USE_SKINNING
	mat4 skinMatrix = mat4( 0.0 );
	skinMatrix += skinWeight.x * boneMatX;
	skinMatrix += skinWeight.y * boneMatY;
	skinMatrix += skinWeight.z * boneMatZ;
	skinMatrix += skinWeight.w * boneMatW;
	skinMatrix = bindMatrixInverse * skinMatrix * bindMatrix;
	vec3 lbsNormal = vec4( skinMatrix * vec4( objectNormal, 0.0 ) ).xyz;
	#ifdef USE_TANGENT
		vec3 lbsTangent = vec4( skinMatrix * vec4( objectTangent, 0.0 ) ).xyz;
	#endif
	if ( uSmoothDQS > 0.001 ) {
		vec4 loomQrN, loomQdN;
		loomBlendDualQuats(
			boneMatX * bindMatrix,
			boneMatY * bindMatrix,
			boneMatZ * bindMatrix,
			boneMatW * bindMatrix,
			skinWeight,
			loomQrN,
			loomQdN
		);
		vec3 dqsN = loomDqsTransformNormal( loomQrN, objectNormal );
		dqsN = ( bindMatrixInverse * vec4( dqsN, 0.0 ) ).xyz;
		float nLen = length( dqsN );
		if ( nLen > 1e-6 ) dqsN /= nLen;
		objectNormal = normalize( mix( lbsNormal, dqsN, uSmoothDQS ) );
		#ifdef USE_TANGENT
			vec3 dqsT = loomDqsTransformNormal( loomQrN, objectTangent );
			dqsT = ( bindMatrixInverse * vec4( dqsT, 0.0 ) ).xyz;
			objectTangent = normalize( mix( lbsTangent, dqsT, uSmoothDQS ) );
		#endif
	} else {
		objectNormal = lbsNormal;
		#ifdef USE_TANGENT
			objectTangent = lbsTangent;
		#endif
	}
#endif
`;

const GLSL_DQS_VERTEX = /* glsl */ `
#ifdef USE_SKINNING
	vec4 skinVertex = bindMatrix * vec4( transformed, 1.0 );
	vec4 skinned = vec4( 0.0 );
	skinned += boneMatX * skinVertex * skinWeight.x;
	skinned += boneMatY * skinVertex * skinWeight.y;
	skinned += boneMatZ * skinVertex * skinWeight.z;
	skinned += boneMatW * skinVertex * skinWeight.w;
	vec3 lbsPos = ( bindMatrixInverse * skinned ).xyz;
	if ( uSmoothDQS > 0.001 ) {
		vec4 loomQrV, loomQdV;
		loomBlendDualQuats(
			boneMatX * bindMatrix,
			boneMatY * bindMatrix,
			boneMatZ * bindMatrix,
			boneMatW * bindMatrix,
			skinWeight,
			loomQrV,
			loomQdV
		);
		vec3 dqsWorld = loomDqsTransformPos( loomQrV, loomQdV, transformed );
		vec3 dqsPos = ( bindMatrixInverse * vec4( dqsWorld, 1.0 ) ).xyz;
		transformed = mix( lbsPos, dqsPos, uSmoothDQS );
	} else {
		transformed = lbsPos;
	}
#endif
`;

/**
 * Patches a Three.js `MeshStandardMaterial` / `MeshPhysicalMaterial` with GPU-accelerated
 * Dual-Quaternion Smooth Skinning (DQS) inspired by `conceptual-smooth-rigging` volume preservation.
 * Falls back cleanly to standard LBS when `uSmoothDQS.value === 0`.
 */
export function attachSmoothDQSSkinning(
  material: THREE.Material,
  uSmoothDQS: { value: number }
): void {
  material.customProgramCacheKey = () => 'loom-dqs-v1';
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uSmoothDQS = uSmoothDQS;
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <skinning_pars_vertex>',
        `#include <skinning_pars_vertex>\n${GLSL_DQS_HELPERS}`
      )
      .replace('#include <skinnormal_vertex>', GLSL_DQS_NORMAL)
      .replace('#include <skinning_vertex>', GLSL_DQS_VERTEX);
  };
  material.needsUpdate = true;
}

const BONE_PAIRS: ReadonlyArray<readonly [keyof Omit<MannequinBones, 'all' | 'byName'>, keyof Omit<MannequinBones, 'all' | 'byName'>]> = [
  ['hips', 'spine'],
  ['spine', 'spine1'],
  ['spine1', 'spine2'],
  ['spine2', 'neck'],
  ['neck', 'head'],
  ['spine2', 'leftShoulder'],
  ['leftShoulder', 'leftArm'],
  ['leftArm', 'leftForeArm'],
  ['leftForeArm', 'leftHand'],
  ['spine2', 'rightShoulder'],
  ['rightShoulder', 'rightArm'],
  ['rightArm', 'rightForeArm'],
  ['rightForeArm', 'rightHand'],
  ['hips', 'leftUpLeg'],
  ['leftUpLeg', 'leftLeg'],
  ['leftLeg', 'leftFoot'],
  ['hips', 'rightUpLeg'],
  ['rightUpLeg', 'rightLeg'],
  ['rightLeg', 'rightFoot'],
];

/**
 * Creates a Motion-Lab style translucent joint/bone overlay rendered on top of the character
 * so users can inspect joint alignment, twist, and IK bends directly through clothing.
 */
export function createSkeletonOverlay(root: THREE.Object3D, bones: MannequinBones): SkeletonOverlay {
  const group = new THREE.Group();
  group.name = 'motion_skeleton_overlay';
  group.visible = false;
  group.renderOrder = 999;

  const linePositions = new Float32Array(BONE_PAIRS.length * 2 * 3);
  const lineGeo = new THREE.BufferGeometry();
  lineGeo.setAttribute('position', new THREE.BufferAttribute(linePositions, 3));
  const lineMat = new THREE.LineBasicMaterial({
    color: 0x38bdf8,
    depthTest: false,
    depthWrite: false,
    transparent: true,
    opacity: 0.92,
  });
  const lines = new THREE.LineSegments(lineGeo, lineMat);
  lines.renderOrder = 999;
  lines.frustumCulled = false;
  group.add(lines);

  const jointGeo = new THREE.SphereGeometry(0.014, 10, 8);
  const jointMat = new THREE.MeshBasicMaterial({
    color: 0xf59e0b,
    depthTest: false,
    depthWrite: false,
    transparent: true,
    opacity: 0.95,
  });
  const jointCount = bones.all.length;
  const joints = new THREE.InstancedMesh(jointGeo, jointMat, jointCount);
  joints.renderOrder = 1000;
  joints.frustumCulled = false;
  group.add(joints);

  root.add(group);

  const invRoot = new THREE.Matrix4();
  const tmpA = new THREE.Vector3();
  const tmpB = new THREE.Vector3();
  const tmpMat = new THREE.Matrix4();

  const update = () => {
    if (!group.visible) return;
    root.updateMatrixWorld(true);
    invRoot.copy(root.matrixWorld).invert();

    const posArr = lineGeo.attributes.position.array as Float32Array;
    for (let i = 0; i < BONE_PAIRS.length; i++) {
      const [kA, kB] = BONE_PAIRS[i];
      bones[kA].getWorldPosition(tmpA).applyMatrix4(invRoot);
      bones[kB].getWorldPosition(tmpB).applyMatrix4(invRoot);
      const off = i * 6;
      posArr[off] = tmpA.x;
      posArr[off + 1] = tmpA.y;
      posArr[off + 2] = tmpA.z;
      posArr[off + 3] = tmpB.x;
      posArr[off + 4] = tmpB.y;
      posArr[off + 5] = tmpB.z;
    }
    lineGeo.attributes.position.needsUpdate = true;

    for (let i = 0; i < jointCount; i++) {
      bones.all[i].getWorldPosition(tmpA).applyMatrix4(invRoot);
      tmpMat.makeTranslation(tmpA.x, tmpA.y, tmpA.z);
      joints.setMatrixAt(i, tmpMat);
    }
    joints.instanceMatrix.needsUpdate = true;
  };

  const dispose = () => {
    group.parent?.remove(group);
    lineGeo.dispose();
    lineMat.dispose();
    jointGeo.dispose();
    jointMat.dispose();
  };

  return { group, update, dispose };
}
