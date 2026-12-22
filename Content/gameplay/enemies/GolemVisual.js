import * as THREE from 'three';
import { attachShadowUniforms } from '../../engine/rendering/ShadowShader.js';

const UP_AXIS = new THREE.Vector3(0, 1, 0);
const _ONE = new THREE.Vector3(1, 1, 1);

// fire a grab callback exactly once (module-level so no closure is allocated per frame)
function fireOnce(cb, flag, fn) {
  if (!cb[flag]) { cb[flag] = true; if (fn) fn(); }
}

export function createGolem() {
  const root = new THREE.Group();      // <- position/rotate THIS for movement
  const lift = new THREE.Group();      // animation-only vertical offset (grab attack)
  const visual = new THREE.Group();    // bob / lean / all meshes
  root.add(lift);
  lift.add(visual);

  const colors = {
    rock: 0x4a4952,
    purple: 0x9b7fe8,
    purpleGlow: 0xd8caff,
  };

  function jitterGeometry(geo, amount) {
    const p = geo.attributes.position;
    const vv = new THREE.Vector3();
    for (let i = 0; i < p.count; i++) {
      vv.fromBufferAttribute(p, i);
      vv.multiplyScalar(1 + (Math.random() - 0.5) * amount);
      p.setXYZ(i, vv.x, vv.y, vv.z);
    }
    geo.computeVertexNormals();
  }

  // ---------- faceted low-poly rock head ----------
  const headGeo = new THREE.IcosahedronGeometry(1, 1);
  jitterGeometry(headGeo, 0.16);
  const headMat = new THREE.MeshStandardMaterial({
    color: colors.rock, roughness: 0.95, metalness: 0.05, flatShading: true,
    transparent: true, opacity: 1,
  });
  const head = new THREE.Mesh(headGeo, headMat);
  // Only solid stone contributes to the sun map. The eight translucent
  // rings, outlines, eyes and motes cost no additional depth draws.
  head.castShadow = head.receiveShadow = true;
  attachShadowUniforms(headMat);
  visual.add(head);

  const headOutline = new THREE.LineSegments(
    new THREE.EdgesGeometry(headGeo),
    new THREE.LineBasicMaterial({ color: 0x0a0a0d, transparent: true, opacity: 0.35 })
  );
  head.add(headOutline);

  // ---------- glowing eye / mouth holes ----------
  function makeSocket(pos, radius, kind) {
    const socket = new THREE.Group();
    const hole = new THREE.Mesh(
      new THREE.SphereGeometry(radius, 16, 16),
      new THREE.MeshStandardMaterial({ color: 0x050409, roughness: 1, transparent: true })
    );
    let glowGeo;
    if (kind === 'ring') {
      glowGeo = new THREE.TorusGeometry(radius * 0.55, radius * 0.16, 8, 20);
    } else if (kind === 'slit') {
      glowGeo = new THREE.CylinderGeometry(radius * 0.18, radius * 0.18, radius * 1.2, 8);
      glowGeo.rotateX(Math.PI / 2);
    } else {
      glowGeo = new THREE.SphereGeometry(radius * 0.65, 12, 12);
    }
    const glow = new THREE.Mesh(
      glowGeo,
      new THREE.MeshStandardMaterial({
        color: colors.purpleGlow, emissive: colors.purple, emissiveIntensity: 2.2, transparent: true,
      })
    );
    glow.position.z = radius * 0.35;
    socket.add(hole, glow);
    socket.position.copy(pos);
    socket.userData.mats = [hole.material, glow.material];
    socket.userData.glow = glow.material;
    return socket;
  }

  const leftEye  = makeSocket(new THREE.Vector3(-0.36, 0.12, 0.85), 0.24, 'block');
  const rightEye = makeSocket(new THREE.Vector3( 0.32, 0.16, 0.86), 0.16, 'slit');
  const mouth    = makeSocket(new THREE.Vector3( 0.0, -0.42, 0.9), 0.15, 'ring');
  leftEye.scale.set(1.3, 1, 0.6);
  head.add(leftEye, rightEye, mouth);
  const sockets = [leftEye, rightEye, mouth];
  const glowMats = sockets.map(s => s.userData.glow);
  const fadeMats = [headMat, ...sockets.flatMap(s => s.userData.mats)];
  glowMats.forEach(m => { if (m) m.userData.originalColor = m.color.getHex(); });
  fadeMats.forEach(m => { if (m) m.userData.originalColor = m.color.getHex(); });

  // ---------- swirling spirit-cloth body: uneven, diffuse, independently tumbling rings ----------
  const bodyGroup = new THREE.Group();
  bodyGroup.position.y = -1.5;
  visual.add(bodyGroup);

  const RING_COUNT = 8;
  const RING_DROP = 2.6;
  const rings = [];
  for (let i = 0; i < RING_COUNT; i++) {
    const t = i / (RING_COUNT - 1);
    const radius = THREE.MathUtils.lerp(1.05, 0.15, t * t);
    const tube = THREE.MathUtils.lerp(0.2, 0.06, t);
    const geo = new THREE.TorusGeometry(radius, tube, 8, 28);
    jitterGeometry(geo, 0.55); // <- lumpy, uneven, "diffuse" cloth instead of a clean torus
    const baseOpacity = 0.28 + Math.random() * 0.35;
    const mat = new THREE.MeshStandardMaterial({
      color: colors.purple, emissive: colors.purple, emissiveIntensity: 0.4 + Math.random() * 0.5,
      transparent: true, opacity: baseOpacity, roughness: 0.6, metalness: 0.05,
      blending: THREE.AdditiveBlending, depthWrite: false,
    });
    const ring = new THREE.Mesh(geo, mat);
    ring.position.set(
      (Math.random() - 0.5) * 0.18 * (1 - t),
      -t * RING_DROP,
      (Math.random() - 0.5) * 0.18 * (1 - t)
    );
    ring.rotation.set(Math.PI / 2, 0, 0);

    // swirl: every ring spins around the SAME vertical axis (like a vortex/whirlpool),
    // just at a slightly different speed per ring so the layers shear past each other.
    ring.userData.swirlSpeed = 0.9 + t * 1.8 + Math.random() * 0.3;
    ring.userData.wavePhase = i * 0.9;
    ring.userData.waveAmt = 0.12 + Math.random() * 0.08;
    ring.userData.baseOpacity = baseOpacity;
    ring.userData.origY = ring.position.y;
    ring.userData.baseScale = 1;
    bodyGroup.add(ring);
    rings.push(ring);
  }
  fadeMats.push(...rings.map(r => r.material));

  // ---------- ambient purple motes (GPU-accelerated vertex shader) ----------
  const MOTE_COUNT = 140;
  const moteGeo = new THREE.BufferGeometry();
  const motePos = new Float32Array(MOTE_COUNT * 3);
  const moteParams = new Float32Array(MOTE_COUNT * 2);
  for (let i = 0; i < MOTE_COUNT; i++) {
    const a = Math.random() * Math.PI * 2;
    const r = 0.6 + Math.random() * 1.6;
    const startY = -RING_DROP - 1 + Math.random() * (RING_DROP + 2.5);
    const speed = 0.15 + Math.random() * 0.35;
    motePos[i * 3]     = Math.cos(a) * r;
    motePos[i * 3 + 1] = startY;
    motePos[i * 3 + 2] = Math.sin(a) * r;
    moteParams[i * 2]     = speed;
    moteParams[i * 2 + 1] = startY;
  }
  moteGeo.setAttribute('position', new THREE.BufferAttribute(motePos, 3));
  moteGeo.setAttribute('aMote', new THREE.BufferAttribute(moteParams, 2));

  const moteUniforms = { uTime: { value: 0 } };
  const moteMat = new THREE.PointsMaterial({
    color: colors.purpleGlow, size: 0.045, transparent: true, opacity: 0.75,
    blending: THREE.AdditiveBlending, depthWrite: false, sizeAttenuation: true,
  });
  moteMat.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = moteUniforms.uTime;
    shader.vertexShader = 'uniform float uTime;\nattribute vec2 aMote;\n' + shader.vertexShader;
    shader.vertexShader = shader.vertexShader.replace(
      '#include <begin_vertex>',
      `#include <begin_vertex>
       float ySpan = 4.8;
       float yMin = -${(RING_DROP + 1.0).toFixed(1)};
       transformed.y = yMin + mod(aMote.y - yMin + uTime * aMote.x, ySpan);
      `
    );
  };
  const motes = new THREE.Points(moteGeo, moteMat);
  visual.add(motes);
  fadeMats.push(moteMat);

  const allMats = [...glowMats, ...fadeMats];
  allMats.forEach(m => {
    if (!m.userData.originalColor) m.userData.originalColor = m.color.getHex();
  });

  // ---------- pivot: shift so the lowest point (tail tip) sits at y=0 ----------
  const box = new THREE.Box3().setFromObject(visual);
  const FEET_Y_OFFSET = -box.min.y;
  const TOTAL_HEIGHT = box.max.y - box.min.y;
  visual.position.y = FEET_Y_OFFSET;

  // ================== ANIMATION / STATE MACHINE ==================
  const state = {
    moving: false,
    action: null,     // 'throw' | 'grab' | null
    actionT: 0,
    dying: false,
    dead: false,
    deathT: 0,
    t: 0,
    listeners: { deathComplete: [] },
  };
  const ease = f => f * f * (3 - 2 * f); // smoothstep

  // -------- idle / move (always running unless dying) --------
  function animateIdleMove(dt) {
    const moveMul = state.moving ? 1 : 0;
    const bobSpeed = 1.2 + moveMul * 1.6;
    const bobAmt = 0.08 + moveMul * 0.05;
    visual.position.y = FEET_Y_OFFSET + Math.sin(state.t * bobSpeed) * bobAmt;
    if (!state.action) {
      visual.rotation.x = THREE.MathUtils.lerp(visual.rotation.x, -moveMul * 0.18 + recoilPitch, dt * 8);
      visual.rotation.z = THREE.MathUtils.lerp(visual.rotation.z, recoilRoll, dt * 8);
    }
    head.rotation.y = Math.sin(state.t * 0.6) * 0.15 * (1 - moveMul * 0.5);
    head.rotation.x = Math.sin(state.t * (0.9 + moveMul)) * 0.05;

    bodyGroup.rotation.y += dt * (0.25 + moveMul * 0.6);
    const swirlStep = dt * (1 + moveMul * 0.8);
    const waveT = state.t * 1.4;
    for (let i = 0; i < rings.length; i++) {
      const r = rings[i];
      // spin around the vertical (world-up) axis so every ring orbits one coherent vortex
      r.rotateOnWorldAxis(UP_AXIS, r.userData.swirlSpeed * swirlStep);
      r.position.y = r.userData.origY + Math.sin(waveT - r.userData.wavePhase) * r.userData.waveAmt;
    }

    const pulse = 1.6 + Math.sin(state.t * 3) * 0.6;
    for (let i = 0; i < glowMats.length; i++) {
      glowMats[i].emissiveIntensity = pulse;
    }

    if (!state.action) {
      bodyGroup.scale.setScalar(THREE.MathUtils.lerp(bodyGroup.scale.x, 1, dt * 4));
    }
  }

  // -------- attack: throw (lunge forward + spit, no arms) --------
  const THROW = { windup: 0.35, release: 0.15, recover: 0.5 };
  const THROW_TOTAL = THROW.windup + THROW.release + THROW.recover;
  function animateThrow(dt, cb) {
    const t = state.actionT;
    if (t < THROW.windup) {
      const f = ease(t / THROW.windup);
      visual.rotation.x = THREE.MathUtils.lerp(0, 0.4, f);
      bodyGroup.scale.setScalar(THREE.MathUtils.lerp(1, 0.8, f));
      head.rotation.x = THREE.MathUtils.lerp(0, -0.35, f);
    } else if (t < THROW.windup + THROW.release) {
      const f = ease((t - THROW.windup) / THROW.release);
      visual.rotation.x = THREE.MathUtils.lerp(0.4, -0.5, f);
      bodyGroup.scale.setScalar(THREE.MathUtils.lerp(0.8, 1.2, f));
      head.rotation.x = THREE.MathUtils.lerp(-0.35, 0.45, f);
      if (!cb.fired) { cb.fired = true; cb.onRelease && cb.onRelease(); }
    } else {
      const f = ease((t - THROW.windup - THROW.release) / THROW.recover);
      visual.rotation.x = THREE.MathUtils.lerp(-0.5, 0, f);
      bodyGroup.scale.setScalar(THREE.MathUtils.lerp(1.2, 1, f));
      head.rotation.x = THREE.MathUtils.lerp(0.45, 0, f);
    }
    if (t >= THROW_TOTAL) endAction();
  }

  // -------- attack: coil, grab, lift into the air, slam down --------
  const GRAB = { reach: 0.3, ascend: 0.6, hold: 0.25, drop: 0.18, recover: 0.45 };
  const GRAB_TOTAL = GRAB.reach + GRAB.ascend + GRAB.hold + GRAB.drop + GRAB.recover;
  const LIFT_HEIGHT = 3.2;
  function animateGrab(dt, cb) {
    const t = state.actionT;
    const H = cb.liftHeight;
    const reachEnd = GRAB.reach;
    const ascendEnd = reachEnd + GRAB.ascend;
    const holdEnd = ascendEnd + GRAB.hold;
    const dropEnd = holdEnd + GRAB.drop;

    // Callbacks fire in order (latch -> lift/peak -> impact) even if a long frame skips a phase.
    if (t < reachEnd) {
      const f = ease(t / GRAB.reach);
      bodyGroup.scale.setScalar(THREE.MathUtils.lerp(1, 0.68, f));
      lift.position.y = 0;
    } else if (t < ascendEnd) {
      fireOnce(cb, 'latchFired', cb.onLatch);            // reach finished: grab connects (or whiffs)
      const f = ease((t - reachEnd) / GRAB.ascend);
      lift.position.y = f * H;
      visual.scale.setScalar(THREE.MathUtils.lerp(1, 1.05, f));
    } else if (t < holdEnd) {
      fireOnce(cb, 'latchFired', cb.onLatch);
      fireOnce(cb, 'liftFired', cb.onLift);              // peak reached: release the player here
      lift.position.y = H;
    } else if (t < dropEnd) {
      fireOnce(cb, 'latchFired', cb.onLatch);
      fireOnce(cb, 'liftFired', cb.onLift);
      const f = ease((t - holdEnd) / GRAB.drop);
      lift.position.y = THREE.MathUtils.lerp(H, 0, f * f);
      bodyGroup.scale.setScalar(THREE.MathUtils.lerp(0.68, 1.3, f));
    } else {
      fireOnce(cb, 'latchFired', cb.onLatch);
      fireOnce(cb, 'liftFired', cb.onLift);
      if (!cb.impactFired) {                             // (old version tested f>=1 inside the drop branch, which can never be true)
        cb.impactFired = true;
        visual.scale.set(1.25, 0.75, 1.25);              // impact squash
        if (cb.onImpact) cb.onImpact();
      }
      const f = ease((t - dropEnd) / GRAB.recover);
      lift.position.y = 0;
      visual.scale.lerp(_ONE, f);
      bodyGroup.scale.setScalar(THREE.MathUtils.lerp(bodyGroup.scale.x, 1, f));
    }
    if (t >= GRAB_TOTAL) endAction();
  }

  let actionCb = null;
  function endAction() {
    state.action = null;
    state.actionT = 0;
    actionCb = null;
    lift.position.y = 0;
    visual.scale.set(1, 1, 1);
    bodyGroup.scale.set(1, 1, 1);
    visual.rotation.x = 0;
    head.rotation.x = 0;
  }

  // -------- death: crumble + fade --------
  const DEATH_TOTAL = 2.2;
  let crumbleData = null;
  function beginDeath() {
    state.dying = true;
    state.deathT = 0;
    crumbleData = [head, ...rings].map(obj => ({
      obj,
      delay: Math.random() * 0.35,
      fallSpeed: 1.2 + Math.random() * 1.4,
      spinAxis: new THREE.Vector3(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).normalize(),
      spinSpeed: 2 + Math.random() * 3,
      startY: obj.position.y,
    }));
  }
  function animateDeath(dt) {
    state.deathT += dt;
    const t = state.deathT;
    if (crumbleData) {
      for (let i = 0; i < crumbleData.length; i++) {
        const p = crumbleData[i];
        const local = t - p.delay;
        if (local <= 0) continue;
        p.obj.position.y = p.startY - local * local * p.fallSpeed;
        p.obj.rotateOnAxis(p.spinAxis, p.spinSpeed * dt);
      }
    }
    const fadeF = Math.min(1, Math.max(0, (t - 0.3) / (DEATH_TOTAL - 0.3)));
    const fadeScale = 1 - fadeF;
    head.castShadow = fadeScale > 0.5;
    for (let i = 0; i < fadeMats.length; i++) {
      const m = fadeMats[i];
      m.opacity = Math.max(0, (m.userData.baseOpacity ?? 1) * fadeScale);
    }
    if (t >= DEATH_TOTAL && !state.dead) {
      state.dead = true;
      root.visible = false;
      for (let i = 0; i < state.listeners.deathComplete.length; i++) {
        state.listeners.deathComplete[i]();
      }
    }
  }

  // ================== PUBLIC API ==================
  let flashTimer = 0;
  let isFlashing = false;
  let recoilPitch = 0;
  let recoilRoll = 0;
  function flashDamage() {
    flashTimer = 0.15;
    recoilPitch = -0.32; // Immediate backward recoil tilt
    recoilRoll = (Math.random() - 0.5) * 0.25; // Slight asymmetric impact jolt
    if (!isFlashing) {
      isFlashing = true;
      // Apply fadeMats first, then glowMats so eye/mouth glow flashes pure white without being overwritten
      for (let i = 0; i < fadeMats.length; i++) fadeMats[i].color.setHex(0xffaaaa);
      for (let i = 0; i < glowMats.length; i++) glowMats[i].color.setHex(0xffffff);
    }
  }

  function update(dt) {
    if (state.action) state.actionT += dt;
    state.t += dt;
    if (state.dying) { animateDeath(dt); return; }
    animateIdleMove(dt);

    // Smoothly decay hit recoil back to 0
    if (Math.abs(recoilPitch) > 0.001) recoilPitch = THREE.MathUtils.lerp(recoilPitch, 0, dt * 6);
    else recoilPitch = 0;
    if (Math.abs(recoilRoll) > 0.001) recoilRoll = THREE.MathUtils.lerp(recoilRoll, 0, dt * 6);
    else recoilRoll = 0;

    if (isFlashing) {
      flashTimer -= dt;
      if (flashTimer <= 0) {
        isFlashing = false;
        for (let i = 0; i < fadeMats.length; i++) {
          const m = fadeMats[i];
          if (m.userData.originalColor !== undefined) m.color.setHex(m.userData.originalColor);
        }
        for (let i = 0; i < glowMats.length; i++) {
          const m = glowMats[i];
          if (m.userData.originalColor !== undefined) m.color.setHex(m.userData.originalColor);
        }
      }
    }

    // Update GPU vertex shader motes (zero CPU overhead, zero PCIe buffer transfers)
    moteUniforms.uTime.value = state.t;

    if (state.action === 'throw') animateThrow(dt, actionCb);
    else if (state.action === 'grab') animateGrab(dt, actionCb);
  }

  function setMoving(isMoving) { state.moving = !!isMoving; }
  function isBusy() { return !!state.action || state.dying; }

  function attackThrow(onRelease) {
    if (isBusy()) return false;
    state.action = 'throw'; state.actionT = 0;
    actionCb = { onRelease, fired: false };
    return true;
  }
  // onLift = peak reached (release the player), onImpact = golem lands, onLatch = reach done (grab connects)
  function attackGrab(onLift, onImpact, onLatch, liftHeight = LIFT_HEIGHT) {
    if (isBusy()) return false;
    state.action = 'grab'; state.actionT = 0;
    actionCb = { onLift, onImpact, onLatch, liftHeight, latchFired: false, liftFired: false, impactFired: false };
    return true;
  }
  function die(onComplete) {
    if (state.dying) return false;
    if (onComplete) state.listeners.deathComplete.push(onComplete);
    beginDeath();
    return true;
  }
  function onDeath(cb) { state.listeners.deathComplete.push(cb); }

  function reset() {
    state.moving = false; state.action = null; state.actionT = 0;
    state.dying = false; state.dead = false; state.deathT = 0;
    root.visible = true;
    visual.scale.set(1, 1, 1); bodyGroup.scale.set(1, 1, 1); lift.position.set(0, 0, 0);
    recoilPitch = 0; recoilRoll = 0;
    visual.rotation.x = 0; visual.rotation.z = 0; head.rotation.set(0, 0, 0);
    fadeMats.forEach(m => (m.opacity = m.userData.baseOpacity ?? 1));
    rings.forEach(r => (r.position.y = r.userData.origY));
    head.position.y = 0;
    head.castShadow = true;
    if (isFlashing) {
      isFlashing = false;
      glowMats.forEach(m => { if (m.userData.originalColor !== undefined) m.color.setHex(m.userData.originalColor); });
      fadeMats.forEach(m => { if (m.userData.originalColor !== undefined) m.color.setHex(m.userData.originalColor); });
    }
  }

  function dispose() {
    state.listeners.deathComplete.length = 0;
    crumbleData = null;
    actionCb = null;
    // Remove the root Object3D from the scene graph FIRST.
    // Without this, Three.js still traverses and shadow-updates these nodes
    // every frame even after geometry/materials have been freed — an orphan leak.
    if (root.parent) root.parent.remove(root);

    root.traverse(child => {
        if (child.geometry) child.geometry.dispose();
        if (child.material) {
            if (Array.isArray(child.material)) {
                child.material.forEach(m => m.dispose());
            } else {
                child.material.dispose();
            }
        }
    });
  }

  return {
    object3D: root,
    height: () => TOTAL_HEIGHT,
    update, setMoving, flashDamage, attackThrow, attackGrab, die, onDeath, reset, isBusy, dispose,
    cancelAction: endAction,          // abort throw/grab (hit interrupt) — snaps pose back to neutral
    liftY: () => lift.position.y,     // current grab lift offset, so the mob can carry the player with it
    state,
  };
}
