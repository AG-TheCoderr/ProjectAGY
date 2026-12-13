import * as THREE from 'three';

/**
 * Project A.G.Y — TwoBoneIK.js
 * 
 * Analytical Two-Bone Inverse Kinematics solver using the Law of Cosines.
 * Computes exact joint angles and orientations for a two-segment limb chain
 * (e.g. Hip -> Knee -> Ankle) with a pole vector controlling the bend plane.
 * 
 * Zero heap allocations per frame by reusing module-level scratch instances.
 */

// Scratch vectors & quaternions for zero-allocation solving
const _rootToTarget = new THREE.Vector3();
const _dir = new THREE.Vector3();
const _bendNormal = new THREE.Vector3();
const _bendPerp = new THREE.Vector3();
const _hingeAxis = new THREE.Vector3();
const _kneePos = new THREE.Vector3();
const _upperDir = new THREE.Vector3();
const _lowerDir = new THREE.Vector3();
const _matrix = new THREE.Matrix4();
const _xAxis = new THREE.Vector3();
const _yAxis = new THREE.Vector3();
const _zAxis = new THREE.Vector3();
const _restDown = new THREE.Vector3(0, -1, 0);
const _UP = new THREE.Vector3(0, 1, 0);
const _RIGHT = new THREE.Vector3(1, 0, 0);
const _FORWARD = new THREE.Vector3(0, 0, 1);

const clamp = THREE.MathUtils.clamp;

export class TwoBoneIKSolver {
  /**
   * @param {number} upperLength - Length of upper limb (e.g. thigh: ~0.42m)
   * @param {number} lowerLength - Length of lower limb (e.g. shin: ~0.42m)
   * @param {Object} [options]
   * @param {boolean} [options.bendBackward=false] - True for limbs bending backward (arms/elbows)
   */
  constructor(upperLength = 0.42, lowerLength = 0.42, options = {}) {
    this.upperLength = upperLength;
    this.lowerLength = lowerLength;
    this.totalLength = upperLength + lowerLength;
    this.bendBackward = Boolean(options.bendBackward);
  }

  /**
   * Solves two-bone analytical IK for a limb.
   * 
   * Limb Rest Convention:
   * - Bone axis points down (-Y)
   * - Hinge bending axis is along +X (knee bends forward/backward)
   * - Facing is +Z
   * 
   * @param {THREE.Vector3} rootPos - World position of upper joint (Hip)
   * @param {THREE.Vector3} targetPos - Desired world position of lower joint (Ankle)
   * @param {THREE.Vector3} poleVector - Direction for the bend plane (knee forward)
   * @param {Object} result - Output destination
   * @param {THREE.Vector3} result.kneePosition - Solved world position of knee
   * @param {THREE.Quaternion} result.upperWorldQuaternion - Solved world rotation for thigh
   * @param {THREE.Quaternion} result.lowerWorldQuaternion - Solved world rotation for shin
   * @param {number} [result.kneeAngle] - Signed bend angle in radians
   * @returns {boolean} True if target was within reach, false if clamped to max reach
   */
  solve(rootPos, targetPos, poleVector, result) {
    const l1 = this.upperLength;
    const l2 = this.lowerLength;

    // Vector from root (hip) to target (ankle)
    _rootToTarget.subVectors(targetPos, rootPos);
    let dist = _rootToTarget.length();

    // Prevent divide-by-zero or collapsed targets
    const minDist = Math.abs(l1 - l2) + 0.001;
    const maxDist = (l1 + l2) - 0.001;
    const isReachable = dist >= minDist && dist <= maxDist;
    dist = clamp(dist, minDist, maxDist);

    // Direction unit vector from hip to ankle (fallback downward if target coincides with root)
    if (dist > 1e-6 && _rootToTarget.lengthSq() > 1e-12) {
      _dir.copy(_rootToTarget).normalize();
    } else {
      _dir.set(0, -1, 0);
    }

    // 1. Law of Cosines to find interior angle at root (alpha) and knee (beta)
    // cos(alpha) = (l1^2 + dist^2 - l2^2) / (2 * l1 * dist)
    const cosAlpha = clamp((l1 * l1 + dist * dist - l2 * l2) / (2 * l1 * dist), -1.0, 1.0);
    const alpha = Math.acos(cosAlpha);

    // cos(beta) = (l1^2 + l2^2 - dist^2) / (2 * l1 * l2)
    const cosBeta = clamp((l1 * l1 + l2 * l2 - dist * dist) / (2 * l1 * l2), -1.0, 1.0);
    const beta = Math.acos(cosBeta);
    const kneeBendAngle = Math.PI - beta; // Exterior bend angle from straight

    // 2. Compute bend plane normal: Normal = normalize(Pole x Dir)
    _bendNormal.crossVectors(poleVector, _dir);
    if (_bendNormal.lengthSq() < 1e-6) {
      // Degenerate collinear case: cross with an axis perpendicular to _dir to prevent (0,0,0) normalization NaN
      const fallbackAxis = Math.abs(_dir.y) < 0.9 ? _UP : _RIGHT;
      _bendNormal.crossVectors(_dir, fallbackAxis);
      if (_bendNormal.lengthSq() < 1e-6) {
        _bendNormal.crossVectors(_dir, _FORWARD);
      }
      _bendNormal.normalize();
    } else {
      _bendNormal.normalize();
    }

    // Direction perpendicular to Dir in the bend plane (pointing toward knee)
    _bendPerp.crossVectors(_dir, _bendNormal).normalize();

    // 3. Compute Knee World Position
    // Knee = Root + l1 * (cos(alpha) * Dir + sin(alpha) * Perp)
    _kneePos.copy(rootPos)
      .addScaledVector(_dir, l1 * Math.cos(alpha))
      .addScaledVector(_bendPerp, l1 * Math.sin(alpha));

    if (result.kneePosition) {
      result.kneePosition.copy(_kneePos);
    }

    // 4. Construct Upper Bone Orientation (Thigh or Upper Arm)
    _hingeAxis.copy(_bendNormal);
    if (this.bendBackward) _hingeAxis.negate();

    // Vector from root to knee/elbow
    _upperDir.subVectors(_kneePos, rootPos).normalize();
    this._buildBoneOrientation(_upperDir, _hingeAxis, result.upperWorldQuaternion);

    // 5. Construct Lower Bone Orientation (Shin or Forearm)
    // Vector from knee/elbow to target
    _lowerDir.subVectors(targetPos, _kneePos).normalize();
    this._buildBoneOrientation(_lowerDir, _hingeAxis, result.lowerWorldQuaternion);

    if (result.kneeAngle !== undefined) {
      result.kneeAngle = kneeBendAngle;
    }

    return isReachable;
  }

  /**
   * Constructs a world quaternion for a bone pointing along `boneDir` (from rest -Y),
   * with its hinge rotation axis (+X) aligned with the bend normal.
   * @private
   */
  _buildBoneOrientation(boneDir, bendNormal, outQuat) {
    // Rest convention:
    // Bone down-axis is -Y, so +Y is opposite boneDir
    _yAxis.copy(boneDir).negate();

    // Hinge axis (+X) is bend normal
    _xAxis.copy(bendNormal);

    // Forward axis (+Z) = X x Y
    _zAxis.crossVectors(_xAxis, _yAxis).normalize();
    // Re-orthogonalize X = Y x Z
    _xAxis.crossVectors(_yAxis, _zAxis).normalize();

    // Assemble rotation matrix
    _matrix.makeBasis(_xAxis, _yAxis, _zAxis);
    outQuat.setFromRotationMatrix(_matrix);
  }
}
