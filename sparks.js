import * as THREE from 'three';
import { BatchedRenderer, ParticleSystem, RenderMode } from 'three.quarks';
import {
  ApplyForce,
  Bezier,
  CircleEmitter,
  ColorOverLife,
  ConstantColor,
  ConstantValue,
  EmitterMode,
  Gradient,
  IntervalValue,
  Noise,
  PiecewiseBezier,
  SizeOverLife,
  Vector3 as QVec3,
  Vector4 as QVec4,
} from 'quarks.core';

const ASSETS = new URL('./assets/ember-spark/', import.meta.url);
const DISK_TRANSFORM = new THREE.Matrix4()
  .makeTranslation(0, 0.03, 0)
  .multiply(new THREE.Matrix4().makeRotationX(-Math.PI / 2));

class EmberSparkBehavior {
  constructor(
    frameRanges,
    random = Math.random,
    wind = new THREE.Vector3(),
    tipNormal = new THREE.Vector3(1, 0, 0),
  ) {
    this.type = 'EmberSpark';
    this.frameRanges = frameRanges;
    this.random = random;
    this.wind = wind;
    this.tipNormal = tipNormal;
    this.time = 0;
  }

  initialize(particle) {
    const variantIdx = Math.floor(this.random() * this.frameRanges.length);
    const range = this.frameRanges[variantIdx];
    particle._emberRange = range;
    particle.uvTile = range[0];

    const falling = this.random() < 0.35;
    particle._emberExtraGravity = falling ? 1.25 + this.random() * 0.45 : 0.45 + this.random() * 0.25;
    particle._emberSeed = this.random();
    particle._emberSpin = (this.random() - 0.5) * 2.0;

    if (falling) {
      particle.velocity.addScaledVector(this.tipNormal, 0.35 + this.random() * 0.65);
      particle.velocity.y = -0.25 - this.random() * 0.55;
    } else {
      particle.velocity.addScaledVector(this.tipNormal, 0.75 + this.random() * 1.15);
      particle.velocity.y = Math.max(0.20, particle.velocity.y * 0.45 + 0.35 + this.random() * 0.65);
    }
  }

  frameUpdate(delta) {
    this.time += delta;
  }

  update(particle, delta) {
    const range = particle._emberRange;
    if (range) {
      const life = Math.max(particle.life, 1e-4);
      const p = Math.min(1, Math.max(0, particle.age / life));
      const [from, to] = range;
      particle.uvTile = from + Math.min(to - from, Math.floor(p * (to - from + 1)));
    }

    // Couple horizontal advection to wind and give falling motes extra downward pull.
    particle.velocity.x += this.wind.x * 0.55 * delta;
    particle.velocity.z += this.wind.z * 0.55 * delta;
    particle.velocity.y -= (particle._emberExtraGravity ?? 0) * delta;
    if (typeof particle.rotation === 'number') {
      particle.rotation += (particle._emberSpin ?? 0) * delta;
    }

    // Subtle high-frequency ember pulse on top of ColorOverLife cooling curve.
    const seed = particle._emberSeed ?? 0.5;
    const tick = this.time * (12 + seed * 7) + seed * 97;
    const f = tick - Math.floor(tick);
    const smooth = f * f * (3 - 2 * f);
    const h0 = Math.sin(Math.floor(tick) * 127.1 + seed * 311.7) * 43758.5453;
    const h1 = Math.sin((Math.floor(tick) + 1) * 127.1 + seed * 311.7) * 43758.5453;
    const pulse = (h0 - Math.floor(h0)) * (1 - smooth) + (h1 - Math.floor(h1)) * smooth;
    const gain = 0.78 + 0.42 * pulse;
    particle.color.x *= gain;
    particle.color.y *= gain;
    particle.color.z *= gain;
  }

  reset() {
    this.time = 0;
  }

  clone() {
    return new EmberSparkBehavior(this.frameRanges, this.random, this.wind, this.tipNormal);
  }
}

export class SparkSystem {
  constructor(scene, emitter, { radius = 0.36, random = Math.random } = {}) {
    this.scene = scene;
    this.emitter = emitter ?? null;
    this.radius = radius;
    this.random = random;
    this.baseRate = 1.8;
    this.heatFactor = 1;
    this.burnProgress = 0;
    this.nextPhase();
    this.wait = this.nextWait();
    this.disposed = false;
    this.loaded = false;

    this.tipOverride = null;
    this.wind = new THREE.Vector3();
    this.tipNormal = new THREE.Vector3(1, 0, 0);
    this.spawnMatrix = new THREE.Matrix4();
    this.frames = [];
    this.frameRanges = [[0, 8]];
    this.textures = [];
    this.material = null;
    this.particleSystem = null;

    this.batchRenderer = new BatchedRenderer();
    this.batchRenderer.name = 'EmberSparks';
    this.batchRenderer.visible = false;
    scene.add(this.batchRenderer);

    this.ready = this.loadAssets();
  }

  async loadAssets() {
    const response = await fetch(new URL('ember-spark.json', ASSETS));
    if (!response.ok) throw new Error(`Spark metadata: HTTP ${response.status}`);
    const data = await response.json();
    const { w, h } = data.meta?.size ?? {};
    const info = data.meta?.beanfx;

    if (
      !(w > 0 && h > 0 && Number.isFinite(w) && Number.isFinite(h)) ||
      !Array.isArray(data.frames) ||
      !data.frames.length ||
      data.frames.length > 64
    ) {
      throw new Error('Invalid spark atlas metadata');
    }

    this.frames = data.frames.map(({ frame: f }) => {
      if (
        !f ||
        ![f.x, f.y, f.w, f.h].every(Number.isFinite) ||
        f.x < 0 ||
        f.y < 0 ||
        f.w < 2 ||
        f.h < 2 ||
        f.x + f.w > w ||
        f.y + f.h > h
      ) {
        throw new Error('Invalid spark atlas frame');
      }
      return [(f.x + 0.5) / w, (f.y + 0.5) / h, (f.w - 1) / w, (f.h - 1) / h];
    });

    this.frameRanges = (data.meta.frameTags ?? []).map(({ from, to }) => {
      if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to < from || to >= this.frames.length) {
        throw new Error('Invalid spark variant frame range');
      }
      return [from, to];
    });
    if (!this.frameRanges.length || this.frameRanges.length > 255) {
      throw new Error('Missing spark variants');
    }

    const sheetName = info?.sheet ?? data.meta?.image;
    if (typeof sheetName !== 'string' || !/^[a-zA-Z0-9_-]+\.png$/.test(sheetName)) {
      throw new Error('Invalid spark texture filename');
    }

    const loader = new THREE.TextureLoader();
    const texture = await loader.loadAsync(new URL(sheetName, ASSETS).href);
    if (this.disposed) {
      texture.dispose();
      return;
    }

    texture.colorSpace = THREE.SRGBColorSpace;
    texture.minFilter = THREE.LinearFilter;
    texture.magFilter = THREE.LinearFilter;
    texture.generateMipmaps = false;
    this.textures = [texture];

    const firstFrame = data.frames[0].frame;
    const uTileCount = Math.max(1, Math.round(w / firstFrame.w));
    const vTileCount = Math.max(1, Math.round(h / firstFrame.h));

    this.material = new THREE.MeshBasicMaterial({
      map: texture,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });

    this.sparkBehavior = new EmberSparkBehavior(this.frameRanges, this.random, this.wind, this.tipNormal);
    this.particleSystem = new ParticleSystem({
      duration: 5,
      looping: true,
      prewarm: false,
      worldSpace: true,
      autoDestroy: false,
      startLife: new IntervalValue(0.30, 0.80),
      startSpeed: new IntervalValue(0.30, 0.75),
      startSize: new IntervalValue(0.30, 0.62),
      startRotation: new IntervalValue(0, Math.PI * 2),
      startColor: new ConstantColor(new QVec4(1, 1, 1, 1)),
      emissionOverTime: new ConstantValue(0),
      emissionOverDistance: new ConstantValue(0),
      shape: new CircleEmitter({
        radius: this.radius,
        arc: Math.PI * 2,
        thickness: 1,
        mode: EmitterMode.Random,
      }),
      behaviors: [
        new ColorOverLife(
          new Gradient(
            [
              [new QVec3(1.85, 1.50, 0.95), 0],
              [new QVec3(1.65, 0.82, 0.24), 0.55],
              [new QVec3(1.1, 0.30, 0.05), 1],
            ],
            [
              [0.4, 0],
              [1, 0.06],
              [1, 0.72],
              [0, 1],
            ],
          ),
        ),
        new SizeOverLife(new PiecewiseBezier([[new Bezier(0.95, 1.18, 0.96, 0.55), 0]])),
        new ApplyForce(new QVec3(0, -1, 0), new ConstantValue(1.45)),
        new Noise(new ConstantValue(1.5), new ConstantValue(0.22), new ConstantValue(0.10), new ConstantValue(0)),
        this.sparkBehavior,
      ],
      renderMode: RenderMode.BillBoard,
      uTileCount,
      vTileCount,
      blendTiles: false,
      material: this.material,
    });

    this.batchRenderer.add(this.particleSystem.emitter);
    this.batchRenderer.addSystem(this.particleSystem);
    this.loaded = true;
    this.batchRenderer.visible = true;
  }

  nextPhase() {
    const u = this.random();
    if (u < 0.45) {
      // Quiet pause: occasional single stray spark.
      this.phaseRate = 0.08 + this.random() * 0.14;
      this.phaseTimer = 1.4 + this.random() * 2.2;
      this.phaseMaxBurst = 1;
    } else if (u < 0.83) {
      // Steady gentle embers.
      this.phaseRate = 0.45 + this.random() * 0.4;
      this.phaseTimer = 1.2 + this.random() * 1.4;
      this.phaseMaxBurst = 2;
    } else {
      // Brief crackling flurry.
      this.phaseRate = 1.4 + this.random() * 0.7;
      this.phaseTimer = 0.5 + this.random() * 0.8;
      this.phaseMaxBurst = 3;
    }
  }

  getEffectiveRate() {
    if (this.heatFactor <= 0.01 || this.burnProgress >= 0.999) return 0;
    const burnAtten = Math.max(0, 1 - this.burnProgress * 0.85);
    return this.baseRate * this.phaseRate * (0.25 + 1.45 * this.heatFactor) * burnAtten;
  }

  nextWait(rate = this.getEffectiveRate()) {
    if (!(rate > 0)) return Infinity;
    const u = Math.min(1 - 1e-7, Math.max(1e-7, this.random()));
    return Math.max(0.01, -Math.log1p(-u) / rate);
  }

  updateEmitterPosition(position) {
    if (!position || !Number.isFinite(position.x) || !Number.isFinite(position.y) || !Number.isFinite(position.z)) {
      return;
    }
    if (!this.tipOverride) this.tipOverride = new THREE.Vector3();
    this.tipOverride.copy(position);
  }

  setHeatFactor(heat) {
    if (!Number.isFinite(heat)) return;
    this.heatFactor = Math.min(2, Math.max(0, heat));
    if (this.heatFactor > 0.01 && !Number.isFinite(this.wait)) {
      this.wait = this.nextWait();
    }
  }

  setBurnProgress(progress) {
    if (!Number.isFinite(progress)) return;
    this.burnProgress = Math.min(1, Math.max(0, progress));
    if (this.burnProgress < 0.999 && !Number.isFinite(this.wait)) {
      this.wait = this.nextWait();
    }
  }

  syncSpawnMatrix() {
    if (this.emitter) {
      this.emitter.updateWorldMatrix(true, false);
      this.spawnMatrix.copy(this.emitter.matrixWorld);
      this.tipNormal.set(0, 1, 0).transformDirection(this.emitter.matrixWorld);
    } else {
      this.spawnMatrix.identity();
      this.tipNormal.set(1, 0, 0);
    }
    if (this.tipOverride) {
      this.spawnMatrix.elements[12] = this.tipOverride.x;
      this.spawnMatrix.elements[13] = this.tipOverride.y;
      this.spawnMatrix.elements[14] = this.tipOverride.z;
    }
    // CircleEmitter emits in local XY (+Z normal); align with EmberCap local XZ (+Y normal) and offset slightly outward.
    this.spawnMatrix.multiply(DISK_TRANSFORM);
  }

  spawnBurst() {
    if (!this.particleSystem) return;
    this.syncSpawnMatrix();
    this.particleSystem.normalMatrix?.getNormalMatrix?.(this.spawnMatrix);
    const count = 1 + Math.floor(this.random() * this.phaseMaxBurst);
    this.particleSystem.spawn(count, this.particleSystem.emissionState, this.spawnMatrix);
  }

  update(deltaTime, wind) {
    if (
      this.disposed ||
      !this.loaded ||
      !this.particleSystem ||
      !Number.isFinite(deltaTime) ||
      deltaTime <= 0 ||
      !wind ||
      !Number.isFinite(wind.x) ||
      !Number.isFinite(wind.z)
    ) {
      return;
    }

    const dt = Math.min(deltaTime, 0.1);
    this.wind.set(wind.x, wind.y ?? 0, wind.z);
    let rate = this.getEffectiveRate();

    // Split substeps at phase and Poisson event times so emission stays FPS-independent.
    let remaining = dt;
    while (remaining > 1e-9) {
      const step = rate > 0
        ? Math.min(remaining, this.wait, this.phaseTimer)
        : Math.min(remaining, this.phaseTimer);
      if (step > 0) {
        this.batchRenderer.update(step);
        this.phaseTimer -= step;
        if (rate > 0) this.wait -= step;
        else this.wait = Infinity;
        remaining -= step;
      }
      if (this.phaseTimer <= 1e-9) {
        this.nextPhase();
        rate = this.getEffectiveRate();
        this.wait = this.nextWait(rate);
      } else if (rate > 0 && this.wait <= 1e-9) {
        this.spawnBurst();
        this.wait = this.nextWait(rate);
      }
    }
  }

  reset() {
    this.heatFactor = 1;
    this.burnProgress = 0;
    this.tipOverride = null;
    this.nextPhase();
    this.wait = this.nextWait();
    this.particleSystem?.restart();
  }

  dispose() {
    this.disposed = true;
    this.loaded = false;
    this.batchRenderer.removeFromParent();
    if (this.particleSystem) {
      this.particleSystem.emitter?.removeFromParent();
      this.batchRenderer.deleteSystem(this.particleSystem);
      this.particleSystem.dispose();
      this.particleSystem = null;
    }
    this.material?.dispose();
    this.material = null;
    for (const texture of this.textures) texture.dispose();
    this.textures = [];
  }
}
