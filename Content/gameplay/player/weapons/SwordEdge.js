// Shared glTF calibration for collision, network samples and GPU trails.
export const SWORD_EDGE = Object.freeze({
    numNodes: 12, startY: -0.85, endY: 1.7, curveX: -0.24, curveZ: 0.03,
    offsetX: 0, offsetZ: 0, radius: 0.05, rotX: 0, rotY: 0, rotZ: 80, particleSize: 0.09
});

export function orientEdge(rotation, params) {
    const radians = Math.PI / 180;
    rotation.set((params.rotX || 0) * radians, (params.rotY || 0) * radians, (params.rotZ || 0) * radians);
}
