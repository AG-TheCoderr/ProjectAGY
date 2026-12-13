import * as THREE from 'three';

/**
 * Project A.G.Y — JointLimits.js
 * 
 * Quaternion-based Swing-Twist decomposition and joint angle clamping.
 * Eliminates Euler gimbal lock and captures anatomical human range of motion.
 * 
 * Designed for zero heap allocations during 120 Hz execution loops by using
 * internal reusable scratch vectors, quaternions, and euler objects.
 */

// Module-level pre-allocated scratch objects
const _twist = new THREE.Quaternion();
const _swing = new THREE.Quaternion();
const _invTwist = new THREE.Quaternion();
const _tempQuat = new THREE.Quaternion();
const _tempVec = new THREE.Vector3();
const _tempEuler = new THREE.Euler();
const _axisX = new THREE.Vector3(1, 0, 0);
const _axisY = new THREE.Vector3(0, 1, 0);
const _axisZ = new THREE.Vector3(0, 0, 1);

const clamp = THREE.MathUtils.clamp;

/**
 * Decomposes quaternion Q into Swing and Twist components around a given reference axis:
 * Q = Swing * Twist
 * 
 * @param {THREE.Quaternion} q - Input rotation quaternion
 * @param {THREE.Vector3} twistAxis - Normalized axis for the twist component (e.g. (0,1,0))
 * @param {THREE.Quaternion} outSwing - Target quaternion for swing result
 * @param {THREE.Quaternion} outTwist - Target quaternion for twist result
 */
export function decomposeSwingTwist(q, twistAxis, outSwing, outTwist) {
  // Projection of quaternion vector part onto the twist axis
  const dot = q.x * twistAxis.x + q.y * twistAxis.y + q.z * twistAxis.z;
  
  outTwist.set(
    twistAxis.x * dot,
    twistAxis.y * dot,
    twistAxis.z * dot,
    q.w
  );

  const lenSq = outTwist.lengthSq();
  if (lenSq > 1e-12) {
    outTwist.normalize();
  } else {
    outTwist.identity();
  }

  // swing = q * twist^-1
  _invTwist.copy(outTwist).invert();
  outSwing.multiplyQuaternions(q, _invTwist);
}

/**
 * Clamps a hinge rotation quaternion to a single degree of freedom around local X axis.
 * @param {THREE.Quaternion} inQuat - Input relative quaternion
 * @param {number} minRad - Minimum angle in radians
 * @param {number} maxRad - Maximum angle in radians
 * @param {THREE.Quaternion} outQuat - Result quaternion
 * @returns {THREE.Quaternion} outQuat
 */
export function clampHingeRotation(inQuat, minRad, maxRad, outQuat) {
  // Extract signed rotation angle about local X axis, wrapped strictly to [-PI, PI]
  const rawAngle = 2 * Math.atan2(inQuat.x, inQuat.w);
  const angle = Math.atan2(Math.sin(rawAngle), Math.cos(rawAngle));
  const clamped = clamp(angle, minRad, maxRad);
  return outQuat.setFromAxisAngle(_axisX, clamped);
}

/**
 * Clamps a ball joint rotation using swing-twist decomposition and directional limits.
 * Limits array format: [xMin, xMax, yMin, yMax, zMin, zMax] in radians.
 * Local axes mapping:
 * - X: Flexion / Extension (Sagittal swing)
 * - Y: Axial Twist (Transverse twist)
 * - Z: Abduction / Adduction (Frontal swing)
 * 
 * @param {THREE.Quaternion} inQuat - Input relative quaternion
 * @param {number[]} limits - [xMin, xMax, yMin, yMax, zMin, zMax]
 * @param {THREE.Quaternion} outQuat - Result quaternion
 * @returns {THREE.Quaternion} outQuat
 */
export function clampBallJointRotation(inQuat, limits, outQuat) {
  if (!limits || limits.length < 6) {
    return outQuat.copy(inQuat);
  }

  const [xMin, xMax, yMin, yMax, zMin, zMax] = limits;

  // 1. Decompose into Twist around local Y axis and Swing in XZ plane
  decomposeSwingTwist(inQuat, _axisY, _swing, _twist);

  // 2. Extract and clamp twist angle
  // Twist angle = 2 * atan2(qy, qw)
  let twistAngle = 2 * Math.atan2(_twist.y, _twist.w);
  // Normalize twist angle to [-PI, PI]
  twistAngle = Math.atan2(Math.sin(twistAngle), Math.cos(twistAngle));
  const clampedTwistAngle = clamp(twistAngle, yMin, yMax);
  _twist.setFromAxisAngle(_axisY, clampedTwistAngle);

  // 3. Extract swing angles
  _tempEuler.setFromQuaternion(_swing, 'XYZ');
  const clampedX = clamp(_tempEuler.x, xMin, xMax);
  const clampedZ = clamp(_tempEuler.z, zMin, zMax);
  _swing.setFromEuler(_tempEuler.set(clampedX, 0, clampedZ, 'XYZ'));

  // 4. Recompose: Clamped = Swing * Twist
  return outQuat.multiplyQuaternions(_swing, _twist);
}

/**
 * Clamps any bone rotation according to its joint definition.
 * @param {THREE.Quaternion} inQuat - Input relative rotation
 * @param {Object} jointDef - Joint definition object from HumanoidDefinition
 * @param {THREE.Quaternion} outQuat - Output destination
 * @returns {THREE.Quaternion} outQuat
 */
export function clampJointRotation(inQuat, jointDef, outQuat) {
  if (!jointDef.limits || jointDef.type === 'root') {
    return outQuat.copy(inQuat);
  }

  if (jointDef.type === 'hinge') {
    return clampHingeRotation(inQuat, jointDef.limits[0], jointDef.limits[1], outQuat);
  }

  if (jointDef.type === 'ball') {
    return clampBallJointRotation(inQuat, jointDef.limits, outQuat);
  }

  return outQuat.copy(inQuat);
}

/**
 * Clamps an Euler rotation vector [x, y, z] to joint limits.
 * Useful for procedural pose blending.
 * @param {number[]} angles - [x, y, z] in radians
 * @param {Object} jointDef - Joint definition
 * @param {number[]} [outAngles] - Destination array (or mutates in place if omitted)
 * @returns {number[]} Clamped [x, y, z]
 */
export function clampEulerAngles(angles, jointDef, outAngles = angles) {
  const lim = jointDef.limits;
  if (!lim) {
    outAngles[0] = angles[0];
    outAngles[1] = angles[1];
    outAngles[2] = angles[2];
    return outAngles;
  }

  if (jointDef.type === 'hinge') {
    outAngles[0] = clamp(angles[0], lim[0], lim[1]);
    outAngles[1] = 0;
    outAngles[2] = 0;
    return outAngles;
  }

  outAngles[0] = clamp(angles[0], lim[0], lim[1]);
  outAngles[1] = clamp(angles[1], lim[2], lim[3]);
  outAngles[2] = clamp(angles[2], lim[4], lim[5]);
  return outAngles;
}
