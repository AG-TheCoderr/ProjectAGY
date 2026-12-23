import * as THREE from 'three';
import { SCALE } from '../skeleton/HumanoidDefinition.js';

const rotation = new THREE.Euler(0, 0, 0, 'YXZ');
const offset = new THREE.Quaternion();

// All directions are relative to the rig (+Z forward, +X left). The same
// world contact can therefore deflect the two fighters in opposite directions.
export class ClashResponse {
  constructor() {
    this.side = 1;
    this.pitch = 0;
    this.intensity = 1;
  }

  resolve(position, yaw, contact, animator, normal = null) {
    const x = contact && position ? contact.x - position.x : 0;
    const z = contact && position ? contact.z - position.z : 0;
    const c = Math.cos(yaw), s = Math.sin(yaw);
    let lateral = x * c - z * s;
    if (Math.abs(lateral) < 0.05 && normal) lateral = -(normal.x * c - normal.z * s);
    this.side = lateral > 0 ? -1 : 1;
    this.pitch = contact && position && Number.isFinite(contact.y)
      ? THREE.MathUtils.clamp((contact.y - position.y) / SCALE - 1.1, -1, 1) : 0;
    // Use the last animated approach, before CharacterPhysics applies the
    // separation impulse. PostureSystem alone determines actual knockback.
    const d = animator?.dynamics;
    const heavy = animator?.tpAttackActive && animator.tpAttackIsHeavy;
    const momentum = Math.min(1, (d?.speed || 0) / 24);
    this.intensity = 0.92 + 0.24 * momentum + (heavy ? 0.23 : 0.13 * (d?.swing || 0));
  }
}

function pulse(progress, delay) {
  const t = Math.max(0, (progress - delay) / (1 - delay));
  return 6.75 * t * (1 - t) * (1 - t);
}

// Apply after the hand socket/IK pass, which otherwise overwrites wrist pose.
export function applyArmRecoil(arm, elbow, wrist, progress, intensity, side) {
  const hand = pulse(progress, 0) * intensity;
  const fore = pulse(progress, 0.055) * intensity;
  const upper = pulse(progress, 0.13) * intensity;
  rotation.set(-0.34 * upper, -side * 0.21 * upper, 0.20 * upper, 'YXZ');
  arm.quaternion.multiply(offset.setFromEuler(rotation));
  rotation.set(-0.43 * fore, 0, 0, 'YXZ');
  elbow.quaternion.multiply(offset.setFromEuler(rotation));
  rotation.set(0.36 * hand, 0, side * 0.26 * hand, 'YXZ');
  wrist.quaternion.multiply(offset.setFromEuler(rotation));
}
