import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

class Vector2 {
  constructor(x = 0, y = 0) { this.set(x, y); }
  set(x, y) { this.x = x; this.y = y; return this; }
  lerp(v, t) { this.x += (v.x - this.x) * t; this.y += (v.y - this.y) * t; return this; }
}
class Vector3 {
  constructor(x = 0, y = 0, z = 0) { this.set(x, y, z); }
  set(x, y, z) { Object.assign(this, { x, y, z }); return this; }
  copy(v) { return this.set(v.x, v.y, v.z); }
  multiplyScalar(s) { this.x *= s; this.y *= s; this.z *= s; return this; }
  addScaledVector(v, s) { this.x += v.x * s; this.y += v.y * s; this.z += v.z * s; return this; }
  applyMatrix4(m) {
    const e = m.elements ?? [1,0,0,0, 0,1,0,0, 0,0,1,0, m.x ?? 0, m.y ?? 0, m.z ?? 0, 1];
    const { x, y, z } = this;
    return this.set(e[0] * x + e[4] * y + e[8] * z + e[12], e[1] * x + e[5] * y + e[9] * z + e[13], e[2] * x + e[6] * y + e[10] * z + e[14]);
  }
  transformDirection() { const { x, y, z } = this; const length = Math.hypot(x, y, z) || 1; return this.set(y / length, -x / length, z / length); }
  toArray(a, offset) { a.set([this.x, this.y, this.z], offset); return a; }
}
class Matrix4 {
  constructor() { this.elements = [1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1]; }
  identity() { this.elements.splice(0, 16, 1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1); return this; }
  copy(m) {
    if (m.elements) this.elements = [...m.elements];
    else { this.identity(); this.elements[12] = m.x ?? 0; this.elements[13] = m.y ?? 0; this.elements[14] = m.z ?? 0; }
    return this;
  }
  makeTranslation(x, y, z) {
    this.elements = [1,0,0,0, 0,1,0,0, 0,0,1,0, x,y,z,1];
    return this;
  }
  makeRotationX(rad) {
    const c = Math.cos(rad), s = Math.sin(rad);
    this.elements = [1,0,0,0, 0,c,s,0, 0,-s,c,0, 0,0,0,1];
    return this;
  }
  compose(pos, _quat, scale) {
    this.elements = [scale.x,0,0,0, 0,scale.y,0,0, 0,0,scale.z,0, pos.x,pos.y,pos.z,1];
    return this;
  }
  multiply(m) {
    const a = this.elements, b = m.elements, out = new Array(16);
    for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) {
      out[c * 4 + r] = a[r]*b[c*4] + a[4+r]*b[c*4+1] + a[8+r]*b[c*4+2] + a[12+r]*b[c*4+3];
    }
    this.elements = out;
    return this;
  }
}
class Euler { constructor(x = 0, y = 0, z = 0) { this.set(x, y, z); } set(x, y, z) { Object.assign(this, { x, y, z }); return this; } }
class Quaternion { constructor(x = 0, y = 0, z = 0, w = 1) { this.set(x, y, z, w); } set(x, y, z, w) { Object.assign(this, { x, y, z, w }); return this; } setFromEuler() { return this; } }
class Attribute {
  constructor(array, itemSize) { Object.assign(this, { array, itemSize }); }
  get count() { return this.array.length / this.itemSize; }
  getX(i) { return this.array[i * this.itemSize]; }
  getY(i) { return this.array[i * this.itemSize + 1]; }
  getZ(i) { return this.array[i * this.itemSize + 2]; }
  setXYZ(i, x, y, z) { const o = i * this.itemSize; this.array[o] = x; this.array[o + 1] = y; this.array[o + 2] = z; }
  setUsage() { return this; }
}
class Geometry {
  constructor() { this.attributes = {}; }
  setAttribute(k, a) { this.attributes[k] = a; }
  setDrawRange() {}
  computeVertexNormals() { this.normalsComputed = true; }
  dispose() { this.disposed = true; }
}
function makePolyGeometry(radius) {
  const g = new Geometry();
  const pts = [
    radius, 0, 0, -radius, 0, 0, 0, radius, 0,
    0, -radius, 0, 0, 0, radius, 0, 0, -radius,
    radius * 0.6, radius * 0.6, radius * 0.5, -radius * 0.6, -radius * 0.6, -radius * 0.5, radius * 0.5, -radius * 0.6, radius * 0.6,
  ];
  g.setAttribute('position', new Attribute(new Float32Array(pts), 3));
  return g;
}
class Material { constructor(options) { Object.assign(this, options); } dispose() { this.disposed = true; } }
class Group {
  constructor() { this.children = []; this.parent = null; }
  add(o) { o.parent = this; this.children.push(o); }
  removeFromParent() { this.parent = null; this.removed = true; }
}
class InstancedMesh extends Group {
  constructor(geometry, material, count) {
    super();
    this.geometry = geometry;
    this.material = material;
    this.matrices = Array.from({ length: count }, () => new Array(16).fill(0));
    this.instanceMatrix = { setUsage() {}, needsUpdate: false };
  }
  setMatrixAt(i, m) { this.matrices[i] = [...m.elements]; }
  dispose() { this.disposed = true; }
}
class Points extends Group { constructor(geometry, material) { super(); Object.assign(this, { geometry, material }); } }
class DataTexture { constructor(data, width, height) { Object.assign(this, { data, width, height }); } dispose() { this.disposed = true; } }
const THREE = {
  Vector2, Vector3, Matrix4, Euler, Quaternion, BufferGeometry: Geometry, BufferAttribute: Attribute, ShaderMaterial: Material,
  IcosahedronGeometry: class extends Geometry { constructor(r = 0.1) { super(); this.attributes = makePolyGeometry(r).attributes; } },
  DodecahedronGeometry: class extends Geometry { constructor(r = 0.05) { super(); this.attributes = makePolyGeometry(r).attributes; } },
  MeshStandardMaterial: Material, InstancedMesh,
  MeshBasicMaterial: Material, DataTexture, RGBAFormat: 1023, UnsignedByteType: 1009, RepeatWrapping: 1000,
  LinearFilter: 1006, NoColorSpace: '', SRGBColorSpace: 'srgb', Color: class {}, Points, Group, DynamicDrawUsage: 1,
  NormalBlending: 1, AdditiveBlending: 2,
  MathUtils: { clamp: (v, lo, hi) => Math.min(hi, Math.max(lo, v)), smoothstep: (v, lo, hi) => { const t = Math.min(1, Math.max(0, (v - lo) / (hi - lo))); return t * t * (3 - 2 * t); } },
};
const SimplexNoise = class { noise(x, y) { return Math.sin(x * 0.37 + y * 0.81); } };
class QVec4 { constructor(x = 0, y = 0, z = 0, w = 1) { Object.assign(this, { x, y, z, w }); } copy(v) { return Object.assign(this, v); } }
const QUARKS = {
  BatchedRenderer: class extends Group {
    constructor() { super(); this.systems = []; }
    addSystem(ps) { this.systems.push(ps); }
    deleteSystem(ps) { this.systems = this.systems.filter(s => s !== ps); }
    update(dt) { for (const s of this.systems) s.update(dt); }
  },
  ParticleSystem: class {
    constructor(opts) {
      Object.assign(this, opts);
      this.emitter = new Group();
      this.emissionState = { time: 0, burstParticleIndex: 0 };
      this.particles = [];
    }
    spawn(count, _state, matrix) {
      const e = matrix.elements;
      const sx = e[12], sy = e[13], sz = e[14];
      for (let i = 0; i < count; i++) {
        const life = this.startLife.genValue();
        const speed = this.startSpeed.genValue();
        const r = this.shape.radius * Math.sqrt(Math.random());
        const ang = Math.random() * Math.PI * 2;
        const lx = Math.cos(ang) * r, ly = Math.sin(ang) * r, lz = 0;
        const pos = new Vector3(e[0]*lx + e[4]*ly + e[8]*lz + sx, e[1]*lx + e[5]*ly + e[9]*lz + sy, e[2]*lx + e[6]*ly + e[10]*lz + sz);
        const vx0 = Math.cos(ang) * speed, vy0 = Math.sin(ang) * speed, vz0 = 0;
        const vel = new Vector3(e[0]*vx0 + e[4]*vy0 + e[8]*vz0, e[1]*vx0 + e[5]*vy0 + e[9]*vz0, e[2]*vx0 + e[6]*vy0 + e[10]*vz0);
        const p = { age: 0, life, position: pos, velocity: vel, size: this.startSize.genValue(), color: new QVec4(1,1,1,1), uvTile: 0, rotation: 0, memory: {} };
        for (const b of this.behaviors) b.initialize?.(p, this);
        this.particles.push(p);
      }
    }
    update(dt) {
      let cur = this.emitter;
      while (cur.parent) cur = cur.parent;
      if (cur.type !== 'Scene') { this.dispose(); return; }
      this.emissionState.time += dt;
      for (const b of this.behaviors) b.frameUpdate?.(dt);
      const alive = [];
      for (const p of this.particles) {
        p.age += dt;
        if (p.age >= p.life) continue;
        p.position.addScaledVector(p.velocity, dt);
        for (const b of this.behaviors) b.update?.(p, dt);
        alive.push(p);
      }
      this.particles = alive;
    }
    restart() { this.particles = []; for (const b of this.behaviors) b.reset?.(); }
    dispose() { this.disposed = true; this.particles = []; }
  },
  RenderMode: { BillBoard: 0 },
  CircleEmitter: class { constructor(o) { Object.assign(this, o); } },
  ColorOverLife: class { constructor(gradient) { this.gradient = gradient; } initialize() {} update() {} },
  SizeOverLife: class { constructor(curve) { this.curve = curve; } initialize() {} update() {} },
  ApplyForce: class { constructor(dir, mag) { this.dir = dir; this.mag = mag; } initialize() {} update(p, dt) { const m = this.mag.genValue(); p.velocity.addScaledVector(this.dir, m * dt); } },
  Noise: class { constructor(...args) { this.args = args; } initialize() {} update() {} },
  Gradient: class { constructor(c, a) { this.c = c; this.a = a; } },
  PiecewiseBezier: class { constructor(c) { this.c = c; } },
  Bezier: class { constructor(a,b,c,d) { this.p = [a,b,c,d]; } },
  IntervalValue: class { constructor(a, b) { this.a = a; this.b = b; } genValue() { return this.a + Math.random() * (this.b - this.a); } },
  ConstantValue: class { constructor(v) { this.v = v; } genValue() { return this.v; } },
  ConstantColor: class { constructor(c) { this.c = c; } },
  EmitterMode: { Random: 0 },
  Vector3,
  Vector4: QVec4,
};
function load(file, name) {
  const source = readFileSync(new URL(file, import.meta.url), 'utf8')
    .replace(/^import[\s\S]*?from\s+['"][^'"]+['"];\s*$/gm, '')
    .replace(`export class ${name}`, `class ${name}`)
    .replaceAll('import.meta.url', JSON.stringify(new URL(file, import.meta.url).href));
  const { BatchedRenderer, ParticleSystem, RenderMode, ApplyForce, Bezier, CircleEmitter, ColorOverLife, ConstantColor, ConstantValue, EmitterMode, Gradient, IntervalValue, Noise, PiecewiseBezier, SizeOverLife } = QUARKS;
  return new Function(
    'THREE', 'SimplexNoise', 'CONFIG',
    'BatchedRenderer', 'ParticleSystem', 'RenderMode',
    'ApplyForce', 'Bezier', 'CircleEmitter', 'ColorOverLife', 'ConstantColor', 'ConstantValue',
    'EmitterMode', 'Gradient', 'IntervalValue', 'Noise', 'PiecewiseBezier', 'SizeOverLife', 'QVec3', 'QVec4',
    `${source}\nreturn ${name};`,
  )(THREE, SimplexNoise, { smokeDensity: 5, windStrength: 0.5 }, BatchedRenderer, ParticleSystem, RenderMode, ApplyForce, Bezier, CircleEmitter, ColorOverLife, ConstantColor, ConstantValue, EmitterMode, Gradient, IntervalValue, Noise, PiecewiseBezier, SizeOverLife, QUARKS.Vector3, QUARKS.Vector4);
}
const SmokeSystem = load('../smoke.js', 'SmokeSystem');
const scene = { type: 'Scene', add(o) { if (o && typeof o === 'object') o.parent = this; } };
function smokeAt(fps, seconds) {
  const smoke = new SmokeSystem(scene);
  smoke.windRandomState = 123;
  smoke.profileRandomState = 456;
  smoke.threadRandomState = 888;
  for (let i = 0; i < fps * seconds; i++) smoke.update(1 / fps);
  return smoke;
}
const a = smokeAt(30, 20), b = smokeAt(60, 20);
assert.ok(Math.abs(a.windDirection.x - b.windDirection.x) < 1e-8);
assert.ok(Math.abs(a.windDirection.y - b.windDirection.y) < 1e-8);
assert.equal(a.windRandomState, b.windRandomState, 'Wind schedule must not depend on frame count');
assert.equal(a.profileRandomState, b.profileRandomState, 'Smoke profile schedule must not depend on frame count');
assert.equal(a.threadRandomState, b.threadRandomState, 'Thread schedule must not depend on frame count');
assert.ok(Math.abs(a.threads[5].weight - b.threads[5].weight) < 1e-8, 'Thread weights must match across frame rates');
for (const key of ['splitStart', 'splitSpan', 'turbPeak', 'radius', 'density', 'riseSpeed', 'opacity', 'spacing']) {
  assert.ok(Math.abs(a.profileCurrent[key] - b.profileCurrent[key]) < 1e-8, `Profile ${key} must match across frame rates`);
}
assert.ok(a.windChangeMin >= 0.5 && a.windChangeMax >= a.windChangeMin, 'Wind change timing bounds must be valid');
a.setWindChangeTiming(5.5, 12.5);
assert.equal(a.windChangeMin, 5.5);
assert.equal(a.windChangeMax, 12.5);
const oldRandomState = a.randomState;
const oldProfileState = a.profileRandomState;
const oldThreadState = a.threadRandomState;
a.updateWind(1);
assert.equal(a.randomState, oldRandomState, 'Wind must not consume the smoke particle RNG');
assert.equal(a.profileRandomState, oldProfileState, 'Wind must not consume the smoke profile RNG');
assert.equal(a.threadRandomState, oldThreadState, 'Wind must not consume the thread RNG');
const oldWindStateAfterWind = a.windRandomState;
a.updateProfile(1);
assert.equal(a.randomState, oldRandomState, 'Profile scheduler must not consume the smoke particle RNG');
assert.equal(a.windRandomState, oldWindStateAfterWind, 'Profile scheduler must not consume the wind RNG');
assert.equal(a.threadRandomState, oldThreadState, 'Profile scheduler must not consume the thread RNG');
const oldProfileAfterProfile = a.profileRandomState;
a.updateThreads(1);
assert.equal(a.randomState, oldRandomState, 'Thread scheduler must not consume the smoke particle RNG');
assert.equal(a.windRandomState, oldWindStateAfterWind, 'Thread scheduler must not consume the wind RNG');
assert.equal(a.profileRandomState, oldProfileAfterProfile, 'Thread scheduler must not consume the profile RNG');
a.setWindStrength(0);
assert.deepEqual(a.getWindVector(new Vector3()), new Vector3());
a.setWindStrength(2);
const directions = new Set();
for (let i = 0; i < 600; i++) {
  a.update(0.05);
  const wind = a.getWindVector(new Vector3());
  assert.ok(Math.hypot(wind.x, wind.z) <= 2.000001);
  directions.add(`${Math.sign(wind.x)},${Math.sign(wind.z)}`);
}
assert.ok(directions.size >= 2, 'Wind should change direction');
const time = a.time;
a.update(NaN); a.update(Infinity); a.update(-1);
assert.equal(a.time, time);
for (const arr of [a.positions, a.velocities, a.sizes, a.opacities, a.erodeFactors, a.radii, a.riseSpeeds, a.baseOpacities]) assert.ok(arr.every(Number.isFinite));

// Irregular smoke profile variety (density, radius, opacity, spacing, riseSpeed) & per-particle latching tests
const irregular = new SmokeSystem(scene);
irregular.profileRandomState = 777;
irregular.setSmokeRadiusRange(0.16, 0.52);
irregular.setSmokeOpacityRange(0.25, 0.95);
irregular.setSmokeSpacingRange(0.03, 0.22);
irregular.setSmokeDensityRange(120, 480);
const observedSplitStarts = [];
const observedRadii = [];
const observedRiseSpeeds = [];
const observedDensities = [];
const observedBaseOpacities = [];
const observedSpawnOffsets = [];
let minVy = Infinity;
let maxVy = -Infinity;
for (let step = 0; step < 900; step++) {
  irregular.update(0.05);
  observedDensities.push(irregular.density);
  for (let i = 0; i < irregular.activeLimit; i++) {
    if (!irregular.dormant[i] && irregular.ages[i] >= 0) {
      const vy = irregular.velocities[i * 3 + 1];
      if (vy < minVy) minVy = vy;
      if (vy > maxVy) maxVy = vy;
      if (irregular.ages[i] < 0.055) {
        observedSplitStarts.push(irregular.splitStarts[i]);
        observedRadii.push(irregular.radii[i]);
        observedRiseSpeeds.push(irregular.riseSpeeds[i]);
        observedBaseOpacities.push(irregular.baseOpacities[i]);
        observedSpawnOffsets.push(Math.hypot(irregular.positions[i * 3], irregular.positions[i * 3 + 2]));
      }
    }
  }
}
assert.ok(Math.min(...observedSplitStarts) < 0.20, 'Should emit early tip-splitting puffs');
assert.ok(Math.max(...observedSplitStarts) > 0.50, 'Should emit tight laminar threads');
assert.ok(Math.min(...observedRadii) < 0.26 && Math.max(...observedRadii) > 0.40, 'Smoke radii must vary within configured range');
assert.ok(Math.max(...observedRiseSpeeds) - Math.min(...observedRiseSpeeds) > 0.45, 'Upward rise speeds must vary across phases and seeds');
assert.ok(maxVy - minVy > 0.35, 'Vertical velocities must vary rather than stay uniform');
assert.ok(Math.min(...observedDensities) >= 120 && Math.max(...observedDensities) <= 480);
assert.ok(Math.max(...observedDensities) - Math.min(...observedDensities) > 120, 'Active density must vary non-linearly within [min, max]');
assert.ok(Math.max(...observedBaseOpacities) - Math.min(...observedBaseOpacities) > 0.30, 'Base opacity must vary within [opacityMin, opacityMax]');
assert.ok(Math.max(...observedSpawnOffsets) > 0.01, 'Spawn spacing should spread initial positions around emitter');

// Lowering density range must not pop living particles above the new max out of mid-air
irregular.setSmokeDensityRange(5, 10);
irregular.resetParticle(50);
irregular.ages[50] = 0.5;
irregular.opacities[50] = 0.05;
irregular.update(0.05);
assert.equal(irregular.dormant[50], 0, 'Living particle above lowered density must finish its life naturally');
assert.ok(irregular.opacities[50] > 0, 'Living particle must not disappear abruptly');

// Per-particle latched radius, riseSpeed & opacity invariance across profile shifts
irregular.resetParticle(0);
const latchedSplit = irregular.splitStarts[0];
const latchedRadius = irregular.radii[0];
const latchedRise = irregular.riseSpeeds[0];
const latchedOpacity = irregular.baseOpacities[0];
irregular.updateProfile(5);
irregular.update(0.05);
assert.equal(irregular.splitStarts[0], latchedSplit, 'Living particle must keep its spawned splitStart');
assert.equal(irregular.radii[0], latchedRadius, 'Living particle must keep its spawned radius');
assert.equal(irregular.riseSpeeds[0], latchedRise, 'Living particle must keep its spawned riseSpeed');
assert.equal(irregular.baseOpacities[0], latchedOpacity, 'Living particle must keep its spawned baseOpacity');

// Cigarette capsule collider must push smoke outside body and deflect inward velocity
irregular.setColliderCapsule(new Vector3(-0.4, 0, 0), new Vector3(-8.0, 0, 0), 0.4);
irregular.resetParticle(1);
irregular.ages[1] = 0.25;
irregular.positions[3] = -2.0;
irregular.positions[4] = 0.05;
irregular.positions[5] = 0.0;
irregular.velocities[3] = 0.0;
irregular.velocities[4] = -0.6;
irregular.velocities[5] = 0.0;
irregular.update(0.05);
const distFromAxis = Math.hypot(irregular.positions[4], irregular.positions[5]);
assert.ok(distFromAxis >= 0.4, 'Smoke particle inside cigarette collider must be pushed outside radius');
assert.ok(irregular.velocities[4] > -0.1, 'Inward velocity into cigarette collider must be deflected outward');

irregular.dispose();

// 5-8 center-weighted ember-surface threads test
const surface = new SmokeSystem(scene);
surface.threadRandomState = 321;
surface.setColliderCapsule(new Vector3(-0.4, 0, 0), new Vector3(-8.0, 0, 0), 0.4);
surface.setSmokeSpacingRange(0, 0);
surface.setSmokeDensityRange(160, 160);
const seenCounts = new Set();
const seenThreadIds = new Set();
let innerCount = 0;
let outerCount = 0;
let innerRiseSum = 0;
let outerRiseSum = 0;
let innerOpSum = 0;
let outerOpSum = 0;
let maxRadialDist = 0;
for (let step = 0; step < 900; step++) {
  surface.update(0.05);
  seenCounts.add(surface.activeThreadCount);
  assert.ok(surface.activeThreadCount >= 5 && surface.activeThreadCount <= 8, 'Active thread count must stay within 5-8');
  for (let i = 0; i < surface.activeLimit; i++) {
    if (!surface.dormant[i] && surface.ages[i] >= 0 && surface.ages[i] < 0.055) {
      seenThreadIds.add(surface.threadIds[i]);
      const rx = surface.positions[i * 3];
      const ry = surface.positions[i * 3 + 1];
      const rz = surface.positions[i * 3 + 2];
      const radialDist = Math.hypot(ry, rz);
      if (radialDist > maxRadialDist) maxRadialDist = radialDist;
      const distToCapStart = Math.hypot(rx - (-0.4), ry, rz);
      assert.ok(distToCapStart >= 0.4, 'Ember surface spawn must stay outside cigarette cylinder');
      if (surface.radialNorms[i] < 0.5) {
        innerCount++;
        innerRiseSum += surface.riseSpeeds[i];
        innerOpSum += surface.baseOpacities[i];
      } else {
        outerCount++;
        outerRiseSum += surface.riseSpeeds[i];
        outerOpSum += surface.baseOpacities[i];
      }
    }
  }
}
assert.ok(seenCounts.size >= 2, 'Active thread count should breathe between 5 and 8');
assert.ok(seenThreadIds.size >= 5, 'At least 5 distinct threads must emit smoke across the ember face');
assert.ok(maxRadialDist > 0.24 && maxRadialDist <= 0.42, 'Smoke threads must span across the full glowing ember disk');
assert.ok(innerCount > outerCount && outerCount >= 10, 'Center core threads must carry more smoke than outer surface threads');
assert.ok(innerRiseSum / innerCount > outerRiseSum / outerCount, 'Center threads must rise warmer/faster than outer rim threads');
assert.ok(innerOpSum / innerCount > outerOpSum / outerCount, 'Center threads must be denser/more opaque than outer rim threads');
surface.dispose();

// Combustion simulation (O2 + wind airflow + headwind) and selectable wind direction tests
const comb = new SmokeSystem(scene);
comb.setSmokeDensityRange(100, 300);
comb.setSmokeSpacingRange(0, 0);
comb.setWindStrength(0);
comb.setOxygenLevel(0);
assert.equal(comb.getHeatFactor(), 0, 'Zero oxygen must extinguish combustion heat');
assert.equal(comb.getEmissionFactor(), 0, 'Zero oxygen must stop new smoke emission');
comb.resetParticle(0);
comb.ages[0] = 0.4;
comb.opacities[0] = 0.05;
comb.setWindStrength(2);
comb.update(0.05);
assert.equal(comb.dormant[0], 0, 'Existing mid-air smoke must finish fading naturally when O2 drops to 0');
assert.equal(comb.dormant[1], 1, 'Strong wind must not spawn new smoke when O2 is 0');

comb.setWindStrength(0);
comb.setOxygenLevel(0.3);
const heatLow = comb.getHeatFactor();
const emitLow = comb.getEmissionFactor();
comb.setOxygenLevel(1.0);
const heatAmb = comb.getHeatFactor();
const emitAmb = comb.getEmissionFactor();
comb.setOxygenLevel(2.0);
const heatHigh = comb.getHeatFactor();
const emitHigh = comb.getEmissionFactor();
assert.ok(heatLow < heatAmb && heatAmb < heatHigh, 'Heat must rise monotonically with O2');
assert.ok(emitLow < emitAmb && emitAmb < emitHigh, 'Smoke emission factor must rise with O2');

comb.setOxygenLevel(1.0);
comb.setWindDirectionRange(90, 0);
comb.setWindStrength(1.5);
for (let s = 0; s < 320; s++) comb.update(0.05);
const windPlusZ = comb.getWindVector(new Vector3());
assert.ok(windPlusZ.z > 0.25 && Math.abs(windPlusZ.x) < 1e-2, '90 deg spread=0 must blow strictly toward +Z');
const heatCross = comb.getHeatFactor();

comb.setWindDirectionRange(0, 0);
comb.windRandomState = 42;
comb.windTimer = 0;
comb.windDirection.set(0, 0);
for (let s = 0; s < 320; s++) comb.update(0.05);
const windAway = comb.getWindVector(new Vector3());
assert.ok(windAway.x > 0.25 && Math.abs(windAway.z) < 1e-2, '0 deg spread=0 must blow toward +X');
const heatTailwind = comb.getHeatFactor();

comb.setWindDirectionRange(180, 0);
comb.windRandomState = 42;
comb.windTimer = 0;
comb.windDirection.set(0, 0);
for (let s = 0; s < 320; s++) comb.update(0.05);
const windInto = comb.getWindVector(new Vector3());
assert.ok(windInto.x < -0.25 && Math.abs(windInto.z) < 1e-2, '180 deg spread=0 must blow toward -X into ember');
const heatHeadwind = comb.getHeatFactor();
assert.ok(heatHeadwind > heatTailwind && heatTailwind > 1.0, `Headwind (${heatHeadwind}) into ember must fan combustion harder than tailwind (${heatTailwind}) and calm air (v=${windInto.x}, ${windAway.x})`);
assert.ok(heatCross > 1.0, 'Crosswind must still fan combustion');

comb.setWindDirectionRange(360, 0);
assert.equal(comb.windDirectionDeg, 0, '360 deg must canonicalize to 0');
comb.windTimer = 4.2;
comb.setWindDirectionRange(0, 0);
assert.equal(comb.windTimer, 4.2, 'Identical wind direction/spread must not reset windTimer');
comb.dispose();

a.dispose();
assert.equal(a.geometry.disposed, true);
assert.equal(a.noiseTexture.disposed, true);

const SparkSystem = load('../sparks.js', 'SparkSystem');
let failLoad = false;
const textures = [];
THREE.TextureLoader = class {
  async loadAsync() {
    if (failLoad) throw new Error('test texture failure');
    const texture = { dispose() { this.disposed = true; } };
    textures.push(texture);
    return texture;
  }
};
const metadata = JSON.parse(readFileSync(new URL('../assets/ember-spark/ember-spark.json', import.meta.url)));
const originalFetch = globalThis.fetch;
globalThis.fetch = async () => ({ ok: true, json: async () => metadata });
const rng = seed => () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
const emitter = { matrixWorld: new Matrix4(), updateWorldMatrix() {} };
const wind = new Vector3(0.2, 0, -0.1);

assert.equal(metadata.frames.length, 36, 'Atlas must contain 36 frames (6x6)');
assert.deepEqual(metadata.meta.size, { w: 192, h: 192 }, 'Atlas dimensions must be 192x192');
assert.deepEqual(metadata.meta.frameTags.map(tag => tag.name), ['mote', 'flake', 'cinder', 'glint'], 'Expected 4 compact ember variants');

async function sparksAt(fps) {
  emitter.matrixWorld.identity();
  const sparks = new SparkSystem(scene, emitter, { random: rng(7) });
  await sparks.ready;
  let count = 0;
  const seenPhases = [];
  const spawnBurst = sparks.spawnBurst.bind(sparks);
  sparks.spawnBurst = () => { count++; spawnBurst(); };
  for (let i = 0; i < 12 * fps; i++) {
    sparks.update(1 / fps, wind);
    seenPhases.push(sparks.phaseRate);
  }
  return { sparks, count, seenPhases };
}
const s30 = await sparksAt(30), s60 = await sparksAt(60);
assert.equal(s30.count, s60.count, 'Random emission events must be per second across phases');
assert.ok(s30.count >= 2, 'Must emit intermittent bursts over 12s');
assert.ok(s30.seenPhases.some(r => r < 0.3) && s30.seenPhases.some(r => r > 0.4), 'Spark intensity must alternate between quiet pauses and active crackles');

const sparks = new SparkSystem(scene, emitter, { random: rng(9) });
await sparks.ready;
assert.equal(sparks.particleSystem.uTileCount, 6);
assert.equal(sparks.particleSystem.vTileCount, 6);
assert.equal(sparks.particleSystem.renderMode, QUARKS.RenderMode.BillBoard);
assert.equal(sparks.frameRanges.length, 4);

sparks.spawnBurst();
const firstSpawned = sparks.particleSystem.particles[0];
assert.ok(firstSpawned, 'spawnBurst must emit particle(s)');
assert.ok(firstSpawned.life >= 0.30 && firstSpawned.life <= 0.80, `Spark lifetime (${firstSpawned.life}) must be in [0.30, 0.80]`);
assert.ok(Math.hypot(firstSpawned.position.x, firstSpawned.position.z) <= 0.361);
assert.ok(Math.abs(firstSpawned.position.y - 0.03) < 1e-6, 'Spark must spawn slightly outside transformed ember disk');

const original = { x: firstSpawned.position.x, y: firstSpawned.position.y, z: firstSpawned.position.z };
emitter.matrixWorld.elements[12] = 30;
sparks.wait = 10;
sparks.update(0.05, wind);
assert.notEqual(sparks.particleSystem.disposed, true, 'ParticleSystem must remain active with Scene root');
assert.ok(Math.abs(firstSpawned.position.x - original.x) < 0.2, 'Moving emitter must not move existing world-space spark');

// updateEmitterPosition override + falling/rising + all 4 variants coverage
sparks.reset();
assert.equal(sparks.particleSystem.particles.length, 0, 'reset() must clear active particles');
sparks.updateEmitterPosition(new Vector3(4, 2, -1));
for (let i = 0; i < 40; i++) sparks.spawnBurst();
const spawned = sparks.particleSystem.particles;
assert.ok(spawned.length >= 40);
const variants = new Set(spawned.map(p => sparks.frameRanges.findIndex(([f, t]) => p.uvTile >= f && p.uvTile <= t)));
assert.equal(variants.size, 4, 'All 4 sprite variants should be selectable');
for (const p of spawned) {
  assert.ok(p.life >= 0.30 && p.life <= 0.80, 'All spark lifetimes must stay in 0.30-0.80s');
  assert.ok(Math.hypot(p.position.x - 4, p.position.z + 1) <= 0.361, 'Sparks must spawn around updateEmitterPosition disk');
}
const falling = spawned.filter(p => p.velocity.y < 0);
assert.ok(falling.length >= 6 && falling.length < spawned.length, 'Both falling and rising sparks must exist');

// Regression test: Noise rotation must stay 0 (quarks.core@0.18.0 lastRotNoise bug) and spin must be FPS-independent
const noiseBehavior = sparks.particleSystem.behaviors.find(b => Array.isArray(b.args));
assert.ok(noiseBehavior && noiseBehavior.args[3].genValue() === 0, 'Noise rotationAmount must be 0 to avoid upstream lastRotNoise spin');
async function sparkSpinAt(fps) {
  const s = new SparkSystem(scene, emitter, { random: rng(42) });
  await s.ready;
  s.spawnBurst();
  const p = s.particleSystem.particles[0];
  p.life = 0.8;
  p.rotation = 0;
  s.wait = 10;
  for (let i = 0; i < Math.round(0.4 * fps); i++) s.update(1 / fps, wind);
  const rot = p.rotation;
  s.dispose();
  return rot;
}
const rot30 = await sparkSpinAt(30);
const rot60 = await sparkSpinAt(60);
assert.ok(Math.abs(rot30 - rot60) < 1e-6, `Spark rotation must be FPS-independent (${rot30} vs ${rot60})`);
assert.ok(Math.abs(rot30) <= 0.5, `Spark rotation over 0.4s must stay bounded (${rot30})`);

// Step simulation and verify variant frame stays within bounds & particles expire cleanly
sparks.wait = 10;
sparks.update(0.1, wind);
for (const p of sparks.particleSystem.particles) {
  const [from, to] = p._emberRange;
  assert.ok(p.uvTile >= from && p.uvTile <= to, 'uvTile must stay inside chosen variant range');
}
sparks.wait = 10;
for (let i = 0; i < 20; i++) sparks.update(0.1, wind);
assert.equal(sparks.particleSystem.particles.length, 0, 'All sparks must expire within ~0.80s');

// Heat factor and burn progress coupling
sparks.setHeatFactor(0);
sparks.wait = 0.01;
sparks.update(0.1, wind);
assert.equal(sparks.particleSystem.particles.length, 0, 'Zero heatFactor must stop new spark bursts');
sparks.setHeatFactor(1);
sparks.setBurnProgress(1);
sparks.wait = 0.01;
sparks.update(0.1, wind);
assert.equal(sparks.particleSystem.particles.length, 0, 'Full burnProgress must stop new spark bursts');

sparks.update(NaN, wind);
sparks.update(0.1, { x: NaN, z: 0 });
sparks.dispose();
assert.equal(sparks.batchRenderer.removed, true);
assert.ok(sparks.textures.every(t => t.disposed));

failLoad = true;
const broken = new SparkSystem(scene, emitter);
await assert.rejects(broken.ready, /test texture failure/);
broken.dispose();
failLoad = false;
const early = new SparkSystem(scene, emitter);
early.dispose();
await early.ready;
assert.equal(early.loaded, false);
globalThis.fetch = async () => ({ ok: false, status: 404 });
const missing = new SparkSystem(scene, emitter);
await assert.rejects(missing.ready, /HTTP 404/);
missing.dispose();
globalThis.fetch = originalFetch;

// Module 3 tests: Smoke burnProgress/reset + Falling Ash 3D procedural system + triggerAshFall()
const AshSystem = load('../ash.js', 'AshSystem');
const ash = new AshSystem(scene, emitter, { random: rng(21) });
assert.equal(ash.meshes.length, 3, 'AshSystem must expose 3 instanced 3D variant meshes');
assert.equal(ash.geometries.length, 3);
for (const g of ash.geometries) {
  assert.ok(g.attributes.color, 'Procedural ash geometry must include vertex colors');
  assert.equal(g.normalsComputed, true, 'Procedural ash geometry must compute vertex normals');
}

// Wire SmokeSystem.attachAshSystem + burnProgress + triggerAshFall + reset
const smokeBurn = new SmokeSystem(scene);
smokeBurn.attachAshSystem(ash);
smokeBurn.setSmokeDensityRange(80, 120);
smokeBurn.setSmokeSpacingRange(0, 0);
smokeBurn.resetParticle(0);
smokeBurn.ages[0] = 0.4;
smokeBurn.setBurnProgress(1);
assert.equal(smokeBurn.getEmissionFactor(), 0, 'burnProgress=1 must extinguish new smoke emission');
assert.equal(smokeBurn.getHeatFactor(), 0, 'burnProgress=1 must dim heatFactor to 0');
smokeBurn.update(0.05);
assert.equal(smokeBurn.dormant[0], 0, 'Existing mid-air smoke must keep aging when burnProgress hits 1');
assert.equal(smokeBurn.dormant[1], 1, 'burnProgress=1 must not spawn new smoke slots');

smokeBurn.reset();
assert.equal(smokeBurn.burnProgress, 0);
assert.ok(smokeBurn.getEmissionFactor() > 0.5, 'SmokeSystem.reset() must restore smoke emission');

const triggeredCount = smokeBurn.triggerAshFall({ clumps: 2, flakes: 5 });
assert.equal(triggeredCount, 7, 'smokeSystem.triggerAshFall() must spawn requested clumps + flakes');
assert.equal(ash.slots.filter(s => s.active).length, 7);

// Gravity -Y, wind drift, ground resting & recycle
ash.setGroundY(-3);
const clumpSlot = ash.slots.find(s => s.active && s.variant === 0);
const yStart = clumpSlot.pos.y;
const strongWind = new Vector3(1.5, 0, -0.8);
for (let i = 0; i < 6; i++) ash.update(0.05, strongWind);
assert.ok(clumpSlot.pos.y < yStart, 'Falling ash clump must descend under -Y gravity');
assert.ok(Math.abs(clumpSlot.vel.x) > 0, 'Falling ash must drift with XZ wind');

for (let i = 0; i < 40; i++) ash.update(0.05, strongWind);
assert.equal(clumpSlot.resting, true, 'Ash hitting groundY must stop and rest');
assert.ok(Math.abs(clumpSlot.pos.y - (-3 + clumpSlot.halfHeight)) < 1e-6);

// burnProgress auto-shed & shake jolt
ash.reset();
assert.equal(ash.slots.filter(s => s.active).length, 0, 'ash.reset() must clear all ash pieces');
ash.setBurnProgress(0.10);
assert.ok(ash.slots.filter(s => s.active).length >= 3, 'Burn progress >= 0.08 must auto-shed ash');

ash.reset();
ash.updateEmitterPosition(new Vector3(0, 0, 0));
ash.update(0.05, strongWind);
ash.updateEmitterPosition(new Vector3(2.5, 0, 0));
ash.update(0.05, strongWind);
assert.ok(ash.slots.filter(s => s.active).length >= 3, 'Sudden tip shake must shed ash');

smokeBurn.dispose();
ash.dispose();
assert.equal(ash.group.removed, true);
assert.ok(ash.geometries.every(g => g.disposed));
assert.equal(ash.material.disposed, true);

console.log('vfx: wind, frame-rate-independent events, 4 variants, 0.30-0.80s life, world space, heat/burn coupling, disposal, load failure and Module 3 3D ash passed');
