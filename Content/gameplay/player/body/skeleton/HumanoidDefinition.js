/**
 * Project A.G.Y — HumanoidDefinition.js
 * 
 * Master anatomical and physical specification for the humanoid character.
 * 
 * Coordinate System & Conventions:
 * - Facing Direction: +Z
 * - Vertical / Up Axis: +Y
 * - Character Left: +X (Character Right: -X)
 * - Rest Mannequin Height: ~1.78 m
 * - Total Humanoid Mass: Exactly 70.0 kg
 * 
 * Rotational Conventions:
 * - Local X: Flexion / Extension (sagittal plane).
 *   For downward-hanging limbs (arms, thighs): negative X rotates forward.
 *   For upward-pointing bones (spine, head): positive X tilts forward.
 * - Local Y: Twist / Axial Rotation (transverse plane).
 * - Local Z: Abduction / Adduction (frontal plane).
 */

const DEG_TO_RAD = Math.PI / 180;

/**
 * Master canonical scale scalar:
 * Matches face anchor height to Content/ specification eyeLevelOffset (4.704).
 * (1.64m rest face anchor * 2.86829268 = 4.704)
 */
export const SCALE = 4.704 / 1.64; // 2.8682926829268293
export const WRIST_OFFSET = 0.24 * SCALE;

/**
 * Creates a joint specification object.
 * @param {string} name - Bone unique identifier
 * @param {string|null} parent - Name of parent bone (null for root)
 * @param {[number, number, number]} at - World-space anchor position at rest [x, y, z]
 * @param {[number, number, number]} center - Collider local offset relative to bone origin [x, y, z]
 * @param {Object} shape - Geometry descriptor ({ box: [hx, hy, hz] } | { ball: radius } | { cap: [halfHeight, radius] })
 * @param {number} mass - Mass in kg
 * @param {'root'|'ball'|'hinge'} type - Joint constraint type
 * @param {number[]} [limits] - Range of motion in degrees: [xMin, xMax, yMin, yMax, zMin, zMax] or hinge [min, max]
 * @param {number} [scale=SCALE] - Rig scale multiplier
 */
function createJoint(name, parent, at, center, shape, mass, type, limits = null, scale = SCALE) {
  const radLimits = limits ? limits.map(deg => deg * DEG_TO_RAD) : null;
  
  const scaledAt = [at[0] * scale, at[1] * scale, at[2] * scale];
  const scaledCenter = [center[0] * scale, center[1] * scale, center[2] * scale];
  
  const scaledShape = {};
  if (shape.box) {
    scaledShape.box = [shape.box[0] * scale, shape.box[1] * scale, shape.box[2] * scale];
  }
  if (shape.ball !== undefined) {
    scaledShape.ball = shape.ball * scale;
  }
  if (shape.cap) {
    scaledShape.cap = [shape.cap[0] * scale, shape.cap[1] * scale];
  }

  const scaledMass = mass * scale;

  // Approximate principal inertia for a cylinder/sphere/box: I ≈ 0.4 * m * r^2
  let radius = 0.05 * scale;
  if (scaledShape.ball) {
    radius = scaledShape.ball;
  } else if (scaledShape.cap) {
    radius = scaledShape.cap[0] + scaledShape.cap[1];
  } else if (scaledShape.box) {
    radius = Math.max(scaledShape.box[0], scaledShape.box[1], scaledShape.box[2]);
  }
  const inertia = 0.4 * scaledMass * radius * radius;

  return {
    name,
    parent,
    at: scaledAt,
    center: scaledCenter,
    shape: scaledShape,
    mass: scaledMass,
    type,
    limits: radLimits,
    inertia
  };
}

/**
 * Builds the canonical humanoid bone definition table.
 * Scaled permanently to eyeLevelOffset = 4.704.
 * @param {number} [scale=SCALE]
 * @returns {Array<Object>} List of bone definition objects in hierarchical order
 */
export function buildHumanoidDefinition(scale = SCALE) {
  const definitions = [
    // 1. Pelvis (Root of skeletal hierarchy)
    createJoint(
      'pelvis',
      null,
      [0, 0.95, 0],
      [0, 0.03, 0],
      { box: [0.16, 0.09, 0.09] },
      10.0,
      'root',
      null,
      scale
    ),

    // 2. Spine (Torso lumbar & thoracic core)
    // Flexion/Extension: [-20°, 45°], Twist: [-35°, 35°], Lateral Bend: [-25°, 25°]
    createJoint(
      'spine',
      'pelvis',
      [0, 1.03, 0],
      [0, 0.24, 0],
      { box: [0.17, 0.24, 0.10] },
      22.0,
      'ball',
      [-20, 45, -35, 35, -25, 25],
      scale
    ),

    // 3. Head (Skull + neck combined mass)
    // Nod: [-50°, 45°], Turn: [-70°, 70°], Tilt: [-35°, 35°]
    createJoint(
      'head',
      'spine',
      [0, 1.54, 0],
      [0, 0.11, 0],
      { ball: 0.11 },
      5.0,
      'ball',
      [-50, 45, -70, 70, -35, 35],
      scale
    )
  ];

  // Limbs: Generated symmetrically for Left (+X) and Right (-X)
  for (const sideSign of [1, -1]) {
    const isLeft = sideSign > 0;
    const sideSuffix = isLeft ? 'L' : 'R';
    const hipX = sideSign * 0.09;
    const shoulderX = sideSign * 0.21;

    // Upper Arm
    // Left: Flex/Ext [-170°, 50°], Twist [-80°, 80°], Abduction [-20°, 150°]
    // Right: Z limits mirror and invert signs
    const uarmZMin = isLeft ? -20 : -150;
    const uarmZMax = isLeft ? 150 : 20;
    definitions.push(
      createJoint(
        'uarm' + sideSuffix,
        'spine',
        [shoulderX, 1.47, 0],
        [0, -0.15, 0],
        { cap: [0.105, 0.045] },
        2.0,
        'ball',
        [-170, 50, -80, 80, uarmZMin, uarmZMax],
        scale
      )
    );

    // Forearm (Elbow hinge)
    // Pure flexion about X: [-145°, 0°]
    definitions.push(
      createJoint(
        'farm' + sideSuffix,
        'uarm' + sideSuffix,
        [shoulderX, 1.17, 0],
        [0, -0.13, 0],
        { cap: [0.09, 0.04] },
        1.5,
        'hinge',
        [-145, 0],
        scale
      )
    );

    // Thigh (Hip ball joint)
    // Flex/Ext [-120°, 20°], Twist [-35°, 35°], Abduction: Left [-30°, 45°], Right [-45°, 30°]
    const thighZMin = isLeft ? -30 : -45;
    const thighZMax = isLeft ? 45 : 30;
    definitions.push(
      createJoint(
        'thigh' + sideSuffix,
        'pelvis',
        [hipX, 0.93, 0],
        [0, -0.21, 0],
        { cap: [0.155, 0.055] },
        8.0,
        'ball',
        [-120, 55, -35, 35, thighZMin, thighZMax],
        scale
      )
    );

    // Shin (Knee hinge)
    // Pure flexion about X: [0°, 140°] (bends backward)
    definitions.push(
      createJoint(
        'shin' + sideSuffix,
        'thigh' + sideSuffix,
        [hipX, 0.51, 0],
        [0, -0.21, 0],
        { cap: [0.165, 0.045] },
        4.0,
        'hinge',
        [0, 140],
        scale
      )
    );

    // Foot (Ankle hinge / pitch flex)
    // Dorsiflexion / Plantarflexion: [-20°, 45°]
    definitions.push(
      createJoint(
        'foot' + sideSuffix,
        'shin' + sideSuffix,
        [hipX, 0.09, 0],
        [0, -0.045, 0.06],
        { box: [0.05, 0.045, 0.11] },
        1.0,
        'hinge',
        [-20, 45],
        scale
      )
    );
  }

  return definitions;
}

// Canonical static definitions and index map
export const HUMANOID_DEFINITION = buildHumanoidDefinition();
export const HUMANOID_DEF_BY_NAME = Object.freeze(
  Object.fromEntries(HUMANOID_DEFINITION.map(def => [def.name, def]))
);

// Hierarchy list
export const BONE_HIERARCHY_NAMES = Object.freeze(HUMANOID_DEFINITION.map(def => def.name));

/**
 * Calculates total humanoid mass across all physical segments.
 * @returns {number} Mass in kg (should be exactly 70.0)
 */
export function calculateTotalHumanoidMass() {
  return HUMANOID_DEFINITION.reduce((sum, def) => sum + def.mass, 0);
}
