// Sword.glb runs from pommel (+X) to point (-X), with the cutting edge on
// -Y. Seat the hilt just inside the fingers. The thumb faces socket +Z.
export const SWORD_GRIP = Object.freeze({
    gripX: 0.018, gripY: -0.115, gripZ: 1.115,
    rotX: 0, rotY: 90, rotZ: 0
});

export function applySwordGrip(sword, grip = SWORD_GRIP) {
    const rad = Math.PI / 180;
    sword.position.set(grip.gripX, grip.gripY, grip.gripZ);
    sword.rotation.set(grip.rotX * rad, grip.rotY * rad, grip.rotZ * rad, 'XYZ');
    sword.scale.setScalar(grip.scale ?? 1);
    sword.updateMatrix();
}

// The handle crosses the palm diagonally from index finger to little finger.
// The socket remains the common attack, guard, and network reference frame.
export const PALM_PITCH = -Math.PI / 6;
