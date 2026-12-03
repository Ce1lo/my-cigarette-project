import * as THREE from 'three';

const SLOTS_PER_VARIANT = 24;
const EMBER_RADIUS = 0.35;

function hash3(ix, iy, iz, seed) {
  let h = Math.imul(ix, 374761393) ^ Math.imul(iy, 668265263) ^ Math.imul(iz, 1274126177) ^ Math.imul(seed, 1597334677);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function quintic(t) {
  return t * t * t * (t * (t * 6 - 15) + 10);
}

function noise3(x, y, z, seed) {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const zi = Math.floor(z);
  const fx = quintic(x - xi);
  const fy = quintic(y - yi);
  const fz = quintic(z - zi);
  const c = (dx, dy, dz) => hash3(xi + dx, yi + dy, zi + dz, seed);
  const x00 = c(0, 0, 0) + (c(1, 0, 0) - c(0, 0, 0)) * fx;
  const x10 = c(0, 1, 0) + (c(1, 1, 0) - c(0, 1, 0)) * fx;
  const x01 = c(0, 0, 1) + (c(1, 0, 1) - c(0, 0, 1)) * fx;
  const x11 = c(0, 1, 1) + (c(1, 1, 1) - c(0, 1, 1)) * fx;
  const y0 = x00 + (x10 - x00) * fy;
  const y1 = x01 + (x11 - x01) * fy;
  return y0 + (y1 - y0) * fz;
}

function fbm3(x, y, z, seed, octaves = 3) {
  let amp = 0.5;
  let freq = 1;
  let sum = 0;
  let norm = 0;
  for (let i = 0; i < octaves; i++) {
    sum += amp * noise3(x * freq, y * freq, z * freq, seed + i * 71);
    norm += amp;
    freq *= 2;
    amp *= 0.5;
  }
  return sum / norm;
}

function hexToRgb(hex) {
  return [((hex >> 16) & 255) / 255, ((hex >> 8) & 255) / 255, (hex & 255) / 255];
}

function createAshGeometry(baseGeo, { scale, noiseScale, noiseAmp, seed, lightHex, darkHex }) {
  const geo = baseGeo.index ? baseGeo.toNonIndexed() : baseGeo;
  if (baseGeo !== geo) baseGeo.dispose();

  const pos = geo.attributes.position;
  const count = pos.count;
  const colors = new Float32Array(count * 3);
  const light = hexToRgb(lightHex);
  const dark = hexToRgb(darkHex);

  let maxAbsY = 0.01;
  for (let i = 0; i < count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const len = Math.hypot(x, y, z) || 1;
    const nx = x / len;
    const ny = y / len;
    const nz = z / len;

    const dispNoise = fbm3(nx * noiseScale + 3.1, ny * noiseScale + 5.7, nz * noiseScale + 1.9, seed, 3);
    const radialFactor = Math.max(0.45, 1 + (dispNoise - 0.45) * 2 * noiseAmp);
    const dx = x * radialFactor * scale[0];
    const dy = y * radialFactor * scale[1];
    const dz = z * radialFactor * scale[2];
    pos.setXYZ(i, dx, dy, dz);
    if (Math.abs(dy) > maxAbsY) maxAbsY = Math.abs(dy);

    const grain = fbm3(nx * (noiseScale * 2.2) + 8.3, ny * (noiseScale * 2.2), nz * (noiseScale * 2.2), seed + 313, 2);
    const shade = THREE.MathUtils.clamp(dispNoise * 0.65 + grain * 0.35, 0, 1);
    const off = i * 3;
    colors[off] = dark[0] + (light[0] - dark[0]) * shade;
    colors[off + 1] = dark[1] + (light[1] - dark[1]) * shade;
    colors[off + 2] = dark[2] + (light[2] - dark[2]) * shade;
  }

  pos.needsUpdate = true;
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geo.computeVertexNormals();
  return { geometry: geo, halfHeight: maxAbsY };
}

function makeSlot(variant, indexInVariant) {
  return {
    variant,
    indexInVariant,
    active: false,
    resting: false,
    age: 0,
    maxLife: 4.5,
    restAge: 0,
    restLife: 11,
    baseScale: 1,
    halfHeight: 0.08,
    gravity: 3,
    drag: 0.5,
    flutterAmp: 0,
    flutterFreq: 4,
    flutterPhase: 0,
    pos: new THREE.Vector3(),
    vel: new THREE.Vector3(),
    rot: new THREE.Euler(),
    angVel: new THREE.Vector3(),
  };
}

export class AshSystem {
  constructor(scene, emitter = null, { random = Math.random } = {}) {
    this.scene = scene;
    this.emitter = emitter;
    this.random = random;
    this.disposed = false;

    this.emitterPosition = new THREE.Vector3(0, 0, 0);
    this.heatFactor = 1;
    this.burnProgress = 0;
    this.lastAshBurnProgress = 0;
    this.groundY = null;

    this.hasPrevMotion = false;
    this.prevTipPos = new THREE.Vector3();
    this.prevTipVel = new THREE.Vector3();
    this.shakeCooldown = 0;
    this.idleTimer = this.nextIdleWait();

    this.tipMatrix = new THREE.Matrix4();
    this.tmpOffset = new THREE.Vector3();
    this.tmpAxisX = new THREE.Vector3(1, 0, 0);
    this.tmpAxisZ = new THREE.Vector3(0, 0, 1);
    this.tmpQuat = new THREE.Quaternion();
    this.tmpScale = new THREE.Vector3();
    this.tmpMat = new THREE.Matrix4();

    this.material = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.96,
      metalness: 0.0,
      flatShading: true,
    });

    const variants = [
      createAshGeometry(new THREE.IcosahedronGeometry(0.115, 1), {
        scale: [1.3, 0.78, 0.9],
        noiseScale: 2.8,
        noiseAmp: 0.42,
        seed: 101,
        lightHex: 0x9a958e,
        darkHex: 0x2e2c2a,
      }),
      createAshGeometry(new THREE.IcosahedronGeometry(0.088, 1), {
        scale: [1.35, 0.30, 0.95],
        noiseScale: 3.4,
        noiseAmp: 0.45,
        seed: 211,
        lightHex: 0xb0aba3,
        darkHex: 0x595550,
      }),
      createAshGeometry(new THREE.DodecahedronGeometry(0.046, 0), {
        scale: [1.15, 0.85, 0.95],
        noiseScale: 4.0,
        noiseAmp: 0.38,
        seed: 307,
        lightHex: 0x7c7872,
        darkHex: 0x383532,
      }),
    ];

    this.geometries = variants.map(v => v.geometry);
    this.variantHalfHeights = variants.map(v => v.halfHeight);
    this.meshes = [];
    this.slotsByVariant = [];
    this.slots = [];

    this.group = new THREE.Group();
    this.group.name = 'FallingAsh';

    for (let v = 0; v < variants.length; v++) {
      const mesh = new THREE.InstancedMesh(this.geometries[v], this.material, SLOTS_PER_VARIANT);
      mesh.frustumCulled = false;
      mesh.instanceMatrix.setUsage?.(THREE.DynamicDrawUsage);
      mesh.name = `AshVariant_${v}`;
      this.group.add(mesh);
      this.meshes.push(mesh);

      const list = [];
      for (let i = 0; i < SLOTS_PER_VARIANT; i++) {
        const slot = makeSlot(v, i);
        list.push(slot);
        this.slots.push(slot);
      }
      this.slotsByVariant.push(list);
    }

    this.syncAllMatrices();
    this.scene.add(this.group);
  }

  nextIdleWait() {
    const heatScale = Math.max(0.35, this.heatFactor);
    return (6.0 + this.random() * 7.0) / heatScale;
  }

  updateEmitterPosition(pos) {
    if (!pos || !Number.isFinite(pos.x) || !Number.isFinite(pos.y) || !Number.isFinite(pos.z)) return;
    this.emitterPosition.copy(pos);
  }

  setHeatFactor(heat) {
    if (!Number.isFinite(heat)) return;
    this.heatFactor = THREE.MathUtils.clamp(heat, 0, 2);
  }

  setBurnProgress(progress) {
    if (!Number.isFinite(progress)) return;
    const clamped = THREE.MathUtils.clamp(progress, 0, 1);
    if (clamped < this.burnProgress - 0.05) {
      this.lastAshBurnProgress = clamped;
    }
    if (clamped - this.lastAshBurnProgress >= 0.08) {
      this.triggerAshFall({ clumps: 1, flakes: 2 + Math.floor(this.random() * 2) });
      this.lastAshBurnProgress = clamped;
    }
    this.burnProgress = clamped;
  }

  setGroundY(y) {
    this.groundY = Number.isFinite(y) ? y : null;
  }

  allocateSlot(variant) {
    const list = this.slotsByVariant[variant];
    if (!list) return null;
    for (const slot of list) {
      if (!slot.active) return slot;
    }
    // Pool full: recycle the oldest slot (prefer already resting ash first).
    let oldest = list[0];
    for (const slot of list) {
      if (slot.resting && !oldest.resting) {
        oldest = slot;
        continue;
      }
      if (slot.resting === oldest.resting && slot.age > oldest.age) {
        oldest = slot;
      }
    }
    return oldest;
  }

  syncTipOrigin() {
    if (this.emitter) {
      this.emitter.updateWorldMatrix(true, false);
      this.tipMatrix.copy(this.emitter.matrixWorld);
      this.tmpAxisX.set(1, 0, 0).transformDirection(this.tipMatrix);
      this.tmpAxisZ.set(0, 0, 1).transformDirection(this.tipMatrix);
    } else {
      this.tmpAxisX.set(1, 0, 0);
      this.tmpAxisZ.set(0, 0, 1);
    }
  }

  spawnPiece(variant, { radialScale = 0.85, forwardJitter = 0.08 } = {}) {
    const slot = this.allocateSlot(variant);
    if (!slot) return null;

    this.syncTipOrigin();
    const angle = this.random() * Math.PI * 2;
    const radius = EMBER_RADIUS * radialScale * Math.sqrt(this.random());
    const cx = Math.cos(angle) * radius;
    const cz = Math.sin(angle) * radius;

    slot.active = true;
    slot.resting = false;
    slot.age = 0;
    slot.restAge = 0;
    slot.restLife = 10 + this.random() * 4;
    slot.pos.copy(this.emitterPosition)
      .addScaledVector(this.tmpAxisX, cx)
      .addScaledVector(this.tmpAxisZ, cz);
    slot.pos.x += (this.random() - 0.35) * forwardJitter;
    slot.pos.y -= 0.04 + this.random() * 0.06;

    if (variant === 0) {
      // Main irregular clump.
      slot.baseScale = 0.78 + this.random() * 0.57;
      slot.gravity = 4.2 + this.random() * 1.6;
      slot.drag = 0.35;
      slot.flutterAmp = 0.04 + this.random() * 0.08;
      slot.flutterFreq = 2.5 + this.random() * 2.0;
      slot.maxLife = 4.2 + this.random() * 1.1;
      slot.vel.set((this.random() - 0.5) * 0.28, -0.25 - this.random() * 0.5, (this.random() - 0.5) * 0.28);
    } else if (variant === 1) {
      // Thin fluttering flake.
      slot.baseScale = 0.65 + this.random() * 0.60;
      slot.gravity = 1.7 + this.random() * 1.2;
      slot.drag = 1.15;
      slot.flutterAmp = 0.35 + this.random() * 0.50;
      slot.flutterFreq = 3.5 + this.random() * 3.0;
      slot.maxLife = 4.5 + this.random() * 1.0;
      slot.vel.set((this.random() - 0.5) * 0.45, -0.10 - this.random() * 0.32, (this.random() - 0.5) * 0.45);
    } else {
      // Fine soot grain.
      slot.baseScale = 0.60 + this.random() * 0.60;
      slot.gravity = 2.2 + this.random() * 1.6;
      slot.drag = 0.90;
      slot.flutterAmp = 0.18 + this.random() * 0.27;
      slot.flutterFreq = 4.0 + this.random() * 3.0;
      slot.maxLife = 4.2 + this.random() * 1.1;
      slot.vel.set((this.random() - 0.5) * 0.40, -0.12 - this.random() * 0.36, (this.random() - 0.5) * 0.40);
    }

    slot.halfHeight = this.variantHalfHeights[variant] * slot.baseScale;
    slot.flutterPhase = this.random() * Math.PI * 2;
    slot.rot.set(this.random() * Math.PI * 2, this.random() * Math.PI * 2, this.random() * Math.PI * 2);
    slot.angVel.set(
      (this.random() - 0.5) * 5.0,
      (this.random() - 0.5) * 5.0,
      (this.random() - 0.5) * 5.0,
    );
    return slot;
  }

  triggerAshFall(options = {}) {
    if (this.disposed) return 0;
    const clumps = options.clumps ?? (1 + (this.random() < 0.45 ? 1 : 0));
    const flakes = options.flakes ?? (4 + Math.floor(this.random() * 4));
    let spawned = 0;

    for (let i = 0; i < clumps; i++) {
      if (this.spawnPiece(0, { radialScale: 0.6, forwardJitter: 0.1 })) spawned++;
    }
    for (let i = 0; i < flakes; i++) {
      const variant = this.random() < 0.55 ? 1 : 2;
      if (this.spawnPiece(variant, { radialScale: 0.95, forwardJitter: 0.14 })) spawned++;
    }
    this.syncAllMatrices();
    return spawned;
  }

  syncAllMatrices() {
    for (let v = 0; v < this.meshes.length; v++) {
      const mesh = this.meshes[v];
      const list = this.slotsByVariant[v];
      for (let i = 0; i < list.length; i++) {
        const slot = list[i];
        if (!slot.active) {
          this.tmpScale.set(0, 0, 0);
          this.tmpQuat.set(0, 0, 0, 1);
          this.tmpMat.compose(slot.pos, this.tmpQuat, this.tmpScale);
        } else {
          let fade = 1;
          if (slot.resting) {
            const rem = slot.restLife - slot.restAge;
            if (rem < 1.2) fade = Math.max(0, rem / 1.2);
          } else {
            const rem = slot.maxLife - slot.age;
            if (rem < 0.6) fade = Math.max(0, rem / 0.6);
          }
          const s = slot.baseScale * fade;
          this.tmpScale.set(s, s, s);
          this.tmpQuat.setFromEuler(slot.rot);
          this.tmpMat.compose(slot.pos, this.tmpQuat, this.tmpScale);
        }
        mesh.setMatrixAt(i, this.tmpMat);
      }
      mesh.instanceMatrix.needsUpdate = true;
    }
  }

  update(deltaTime, wind = { x: 0, y: 0, z: 0 }) {
    if (
      this.disposed ||
      !Number.isFinite(deltaTime) ||
      deltaTime <= 0 ||
      !wind ||
      !Number.isFinite(wind.x) ||
      !Number.isFinite(wind.z)
    ) {
      return;
    }

    const dt = Math.min(deltaTime, 0.1);
    if (this.shakeCooldown > 0) this.shakeCooldown = Math.max(0, this.shakeCooldown - dt);

    // Shake / flick detection from tip acceleration.
    if (!this.hasPrevMotion) {
      this.prevTipPos.copy(this.emitterPosition);
      this.prevTipVel.set(0, 0, 0);
      this.hasPrevMotion = true;
    } else if (dt >= 1e-4) {
      const vx = (this.emitterPosition.x - this.prevTipPos.x) / dt;
      const vy = (this.emitterPosition.y - this.prevTipPos.y) / dt;
      const vz = (this.emitterPosition.z - this.prevTipPos.z) / dt;
      const acc = Math.hypot(
        (vx - this.prevTipVel.x) / dt,
        (vy - this.prevTipVel.y) / dt,
        (vz - this.prevTipVel.z) / dt,
      );
      this.prevTipPos.copy(this.emitterPosition);
      this.prevTipVel.set(vx, vy, vz);
      if (acc > 15 && this.shakeCooldown <= 0 && this.heatFactor > 0.01 && this.burnProgress < 0.999) {
        this.triggerAshFall({ clumps: 1, flakes: 2 + Math.floor(this.random() * 3) });
        this.shakeCooldown = 0.35;
      }
    }

    // Occasional idle ember crumbling while lit.
    if (this.heatFactor > 0.01 && this.burnProgress < 0.999) {
      let rem = dt;
      while (rem > 1e-9) {
        const step = Math.min(rem, this.idleTimer);
        this.idleTimer -= step;
        rem -= step;
        if (this.idleTimer <= 1e-9) {
          const count = 1 + (this.random() < 0.45 ? 1 : 0);
          for (let i = 0; i < count; i++) {
            this.spawnPiece(this.random() < 0.5 ? 1 : 2, { radialScale: 0.9, forwardJitter: 0.06 });
          }
          this.idleTimer = this.nextIdleWait();
        }
      }
    }

    for (const slot of this.slots) {
      if (!slot.active) continue;

      if (slot.resting) {
        slot.restAge += dt;
        if (slot.restAge >= slot.restLife) {
          slot.active = false;
        }
        continue;
      }

      slot.age += dt;
      if (slot.age >= slot.maxLife || (this.groundY === null && slot.pos.y < this.emitterPosition.y - 14)) {
        slot.active = false;
        continue;
      }

      const dragFactor = Math.exp(-slot.drag * dt);
      const windInfluence = 0.45 * slot.drag;
      slot.vel.x = slot.vel.x * dragFactor + wind.x * windInfluence * (1 - dragFactor);
      slot.vel.z = slot.vel.z * dragFactor + wind.z * windInfluence * (1 - dragFactor);
      slot.vel.y = slot.vel.y * dragFactor - slot.gravity * dt;

      const phase = slot.age * slot.flutterFreq + slot.flutterPhase;
      const flutterX = Math.sin(phase) * slot.flutterAmp;
      const flutterZ = Math.cos(phase * 0.87) * slot.flutterAmp;

      slot.pos.x += (slot.vel.x + flutterX) * dt;
      slot.pos.y += slot.vel.y * dt;
      slot.pos.z += (slot.vel.z + flutterZ) * dt;

      slot.rot.x += slot.angVel.x * dt;
      slot.rot.y += slot.angVel.y * dt;
      slot.rot.z += slot.angVel.z * dt;

      if (this.groundY !== null && slot.pos.y <= this.groundY + slot.halfHeight) {
        slot.pos.y = this.groundY + slot.halfHeight;
        slot.vel.set(0, 0, 0);
        slot.angVel.set(0, 0, 0);
        slot.resting = true;
        slot.restAge = 0;
      }
    }

    this.syncAllMatrices();
  }

  reset() {
    this.heatFactor = 1;
    this.burnProgress = 0;
    this.lastAshBurnProgress = 0;
    this.hasPrevMotion = false;
    this.shakeCooldown = 0;
    this.idleTimer = this.nextIdleWait();
    for (const slot of this.slots) slot.active = false;
    this.syncAllMatrices();
  }

  dispose() {
    this.disposed = true;
    this.group.removeFromParent();
    for (const mesh of this.meshes) mesh.dispose?.();
    for (const geo of this.geometries) geo.dispose();
    this.material.dispose();
    this.meshes = [];
    this.geometries = [];
  }
}
