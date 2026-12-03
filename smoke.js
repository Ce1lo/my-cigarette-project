import * as THREE from "three";
import { SimplexNoise } from "three/addons/math/SimplexNoise.js";
import { CONFIG } from "./config.js";

const MAX_PARTICLES = 2000;
const MAX_HEIGHT = 4.5;
const TEX_SIZE = 128;
const EMBER_SURFACE_RADIUS = 0.37;
const PROFILE_KEYS = [
  "splitStart",
  "splitSpan",
  "turbPeak",
  "radius",
  "density",
  "riseSpeed",
  "opacity",
  "spacing",
];

let cachedAtlasBytes = null;

function hash2(ix, iy, seed) {
  let h = Math.imul(ix, 374761393) ^ Math.imul(iy, 668265263) ^ Math.imul(seed, 1274126177);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function quintic(t) {
  return t * t * t * (t * (t * 6 - 15) + 10);
}

function wrapInt(i, period) {
  const m = i % period;
  return m < 0 ? m + period : m;
}

function periodicNoise(u, v, px, py, seed) {
  const x = u * px;
  const y = v * py;
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const fx = quintic(x - x0);
  const fy = quintic(y - y0);
  const ax = wrapInt(x0, px);
  const bx = wrapInt(x0 + 1, px);
  const ay = wrapInt(y0, py);
  const by = wrapInt(y0 + 1, py);
  const n00 = hash2(ax, ay, seed);
  const n10 = hash2(bx, ay, seed);
  const n01 = hash2(ax, by, seed);
  const n11 = hash2(bx, by, seed);
  const nx0 = n00 + (n10 - n00) * fx;
  const nx1 = n01 + (n11 - n01) * fx;
  return nx0 + (nx1 - nx0) * fy;
}

function periodicFbm(u, v, px, py, octaves, seed) {
  let amp = 0.5;
  let sum = 0;
  let norm = 0;
  let freq = 1;
  for (let o = 0; o < octaves; o++) {
    sum += amp * periodicNoise(u, v, px * freq, py * freq, seed + o * 97);
    norm += amp;
    amp *= 0.5;
    freq *= 2;
  }
  return sum / norm;
}

function getSmokeAtlasBytes() {
  if (cachedAtlasBytes) return cachedAtlasBytes;
  const bytes = new Uint8Array(TEX_SIZE * TEX_SIZE * 4);
  const h = 1 / TEX_SIZE;
  for (let y = 0; y < TEX_SIZE; y++) {
    const v = y * h;
    for (let x = 0; x < TEX_SIZE; x++) {
      const u = x * h;
      const wx = periodicFbm(u, v, 3, 3, 3, 17) - 0.5;
      const wy = periodicFbm(u, v, 3, 3, 3, 73) - 0.5;
      const wu = u + wx * 0.08;
      const wv = v + wy * 0.08;
      const billow = periodicFbm(wu, wv, 4, 4, 3, 131);
      const silk = periodicFbm(wu, wv, 6, 2, 3, 257);
      const psiU1 = periodicFbm(u + h, v, 3, 3, 3, 401);
      const psiU0 = periodicFbm(u - h, v, 3, 3, 3, 401);
      const psiV1 = periodicFbm(u, v + h, 3, 3, 3, 401);
      const psiV0 = periodicFbm(u, v - h, 3, 3, 3, 401);
      const dxPsi = ((psiV1 - psiV0) / (2 * h)) * 0.10;
      const dyPsi = (-(psiU1 - psiU0) / (2 * h)) * 0.10;
      const curlX = dxPsi / (1 + Math.abs(dxPsi));
      const curlY = dyPsi / (1 + Math.abs(dyPsi));
      const offset = (y * TEX_SIZE + x) * 4;
      bytes[offset] = Math.round(THREE.MathUtils.clamp(billow, 0, 1) * 255);
      bytes[offset + 1] = Math.round(THREE.MathUtils.clamp(silk, 0, 1) * 255);
      bytes[offset + 2] = Math.round((curlX * 0.5 + 0.5) * 255);
      bytes[offset + 3] = Math.round((curlY * 0.5 + 0.5) * 255);
    }
  }
  cachedAtlasBytes = bytes;
  return bytes;
}

function makeProfileState() {
  return {
    splitStart: 0.28,
    splitSpan: 0.90,
    turbPeak: 0.26,
    radius: 0.37,
    density: 330,
    riseSpeed: 0.90,
    opacity: 1.55,
    spacing: 0.05,
  };
}

function makeThread(isCore, baseAngle, weight, radius, riseMult, scaleMult, opacityMult) {
  return {
    isCore,
    baseAngle,
    weight,
    targetWeight: weight,
    angle: baseAngle,
    targetAngle: baseAngle,
    radius,
    targetRadius: radius,
    riseMult,
    scaleMult,
    opacityMult,
    travelAccum: 0,
  };
}

function wrapAngleDelta(delta) {
  const tau = Math.PI * 2;
  let d = ((delta + Math.PI) % tau + tau) % tau - Math.PI;
  return d < -Math.PI ? d + tau : d;
}

function isFiniteVec3(v) {
  return v && Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z);
}

export class SmokeSystem {
  constructor(scene) {
    this.emitterPosition = new THREE.Vector3();
    this.randomState = 0x51a7;
    this.noise = new SimplexNoise({ random: () => this.random() });
    this.time = 0;
    this.density = 0;
    this.densityMin = 0;
    this.densityMax = 0;
    this.activeLimit = 0;
    this.radiusMin = 0.27;
    this.radiusMax = 0.48;
    this.opacityMin = 1.1;
    this.opacityMax = 2.0;
    this.spacingMin = 0.0;
    this.spacingMax = 0.1;
    this.windStrength = 0;
    this.windChangeMin = 1;
    this.windChangeMax = 17;
    this.windDirectionDeg = 0;
    this.windSpreadDeg = 180;
    this.oxygenLevel = 1.0;
    this.burnProgress = 0.0;
    this.heatFactor = 1.0;
    this.emissionFactor = 1.0;
    this.windDilution = 1.0;
    this.ashSystem = null;
    this.windRandomState = (Math.random() * 4294967296) >>> 0;
    this.windDirection = new THREE.Vector2();
    this.windTarget = new THREE.Vector2();
    this.windTimer = 0;
    this.profileRandomState = ((Math.random() * 4294967296) >>> 0) || 0x9e3779b9;
    this.profileFrom = makeProfileState();
    this.profileCurrent = makeProfileState();
    this.profileTarget = makeProfileState();
    this.profileDuration = 1;
    this.profileElapsed = 1;
    this.profileTimer = 0;

    this.lastSpawnPos = new THREE.Vector3();
    this.hasSpawnedOnce = false;
    this.spawnTravelAccum = 0;

    this.colliderEnabled = false;
    this.colliderRadius = 0.4;
    this.colliderA = new THREE.Vector3();
    this.colliderB = new THREE.Vector3();
    this.colliderPrevA = new THREE.Vector3();
    this.colliderPrevB = new THREE.Vector3();
    this.colliderVelA = new THREE.Vector3();
    this.colliderVelB = new THREE.Vector3();
    this.colliderHasPrev = false;

    this.threadRandomState = ((Math.random() * 4294967296) >>> 0) || 0x243f6a88;
    this.threadTimer = 0;
    this.activeThreadCount = 6;
    this.threads = [
      makeThread(true, 0.5, 1.00, 0.04, 1.14, 1.04, 1.15),
      makeThread(true, 2.6, 0.85, 0.10, 1.08, 0.96, 1.06),
      makeThread(true, 4.7, 0.72, 0.14, 1.03, 0.90, 0.98),
      makeThread(false, 0.30, 0.44, 0.23, 0.92, 0.78, 0.82),
      makeThread(false, 1.56, 0.40, 0.26, 0.88, 0.74, 0.76),
      makeThread(false, 2.81, 0.36, 0.29, 0.85, 0.70, 0.72),
      makeThread(false, 4.07, 0.00, 0.32, 0.82, 0.67, 0.69),
      makeThread(false, 5.33, 0.00, 0.34, 0.80, 0.64, 0.66),
    ];

    this.tipAxis = new THREE.Vector3(1, 0, 0);
    this.tipUp = new THREE.Vector3(0, 1, 0);
    this.tipSide = new THREE.Vector3(0, 0, 1);

    this.positions = new Float32Array(MAX_PARTICLES * 3);
    this.velocities = new Float32Array(MAX_PARTICLES * 3);
    this.seeds = Float32Array.from({ length: MAX_PARTICLES }, () =>
      this.random(),
    );
    this.sizes = new Float32Array(MAX_PARTICLES);
    this.opacities = new Float32Array(MAX_PARTICLES);
    this.ages = new Float32Array(MAX_PARTICLES);
    this.lifetimes = new Float32Array(MAX_PARTICLES);
    this.spawnHeights = new Float32Array(MAX_PARTICLES);
    this.dormant = new Uint8Array(MAX_PARTICLES);
    this.dormant.fill(1);
    this.radialNorms = new Float32Array(MAX_PARTICLES);
    this.threadIds = new Uint8Array(MAX_PARTICLES);
    this.splitStarts = new Float32Array(MAX_PARTICLES);
    this.splitSpans = new Float32Array(MAX_PARTICLES);
    this.turbPeaks = new Float32Array(MAX_PARTICLES);
    this.radii = new Float32Array(MAX_PARTICLES);
    this.riseSpeeds = new Float32Array(MAX_PARTICLES);
    this.baseOpacities = new Float32Array(MAX_PARTICLES);
    this.erodeFactors = new Float32Array(MAX_PARTICLES);

    this.noiseTexture = new THREE.DataTexture(
      getSmokeAtlasBytes(),
      TEX_SIZE,
      TEX_SIZE,
      THREE.RGBAFormat,
      THREE.UnsignedByteType,
    );
    if (THREE.NoColorSpace !== undefined) {
      this.noiseTexture.colorSpace = THREE.NoColorSpace;
    }
    this.noiseTexture.wrapS = THREE.RepeatWrapping;
    this.noiseTexture.wrapT = THREE.RepeatWrapping;
    this.noiseTexture.minFilter = THREE.LinearFilter;
    this.noiseTexture.magFilter = THREE.LinearFilter;
    this.noiseTexture.needsUpdate = true;

    this.geometry = new THREE.BufferGeometry();
    this.geometry.setAttribute(
      "position",
      new THREE.BufferAttribute(this.positions, 3).setUsage(
        THREE.DynamicDrawUsage,
      ),
    );
    this.geometry.setAttribute(
      "particleVelocity",
      new THREE.BufferAttribute(this.velocities, 3).setUsage(
        THREE.DynamicDrawUsage,
      ),
    );
    this.geometry.setAttribute(
      "particleSize",
      new THREE.BufferAttribute(this.sizes, 1).setUsage(THREE.DynamicDrawUsage),
    );
    this.geometry.setAttribute(
      "particleOpacity",
      new THREE.BufferAttribute(this.opacities, 1).setUsage(
        THREE.DynamicDrawUsage,
      ),
    );
    this.geometry.setAttribute(
      "particleErode",
      new THREE.BufferAttribute(this.erodeFactors, 1).setUsage(
        THREE.DynamicDrawUsage,
      ),
    );
    this.geometry.setAttribute(
      "particleSeed",
      new THREE.BufferAttribute(this.seeds, 1),
    );
    this.material = new THREE.ShaderMaterial({
      uniforms: {
        viewportHeight: { value: 1 },
        time: { value: 0 },
        smokeColor: { value: new THREE.Color(0xc2c9d2) },
        smokeMap: { value: this.noiseTexture },
      },
      vertexShader: `
                uniform float viewportHeight;
                uniform float time;
                attribute vec3 particleVelocity;
                attribute float particleSize;
                attribute float particleOpacity;
                attribute float particleErode;
                attribute float particleSeed;
                varying float opacity;
                varying float seed;
                varying float expansion;
                varying float vFlowTilt;
                varying vec2 vRotCS;
                void main() {
                    vec4 viewPosition = modelViewMatrix * vec4(position, 1.0);
                    float depth = projectionMatrix[2][3] == -1.0 ? max(0.01, -viewPosition.z) : 1.0;
                    gl_PointSize = max(1.0, particleSize * viewportHeight * projectionMatrix[1][1] / (2.0 * depth));
                    gl_Position = projectionMatrix * viewPosition;
                    vec2 viewVel = (modelViewMatrix * vec4(particleVelocity, 0.0)).xy;
                    float speedSq = dot(viewVel, viewVel);
                    float flowAngle = speedSq > 0.0004 ? atan(viewVel.x, viewVel.y) : 0.0;
                    vFlowTilt = clamp(sqrt(max(0.0, speedSq)) * 1.4, 0.0, 1.0);
                    opacity = particleOpacity;
                    seed = particleSeed;
                    expansion = clamp((particleErode - 0.06) / 0.62, 0.0, 1.0);
                    float a = flowAngle + (seed - 0.5) * mix(0.45, 1.35, expansion) + time * (seed - 0.5) * 0.08;
                    vRotCS = vec2(cos(a), sin(a));
                }
            `,
      fragmentShader: `
                uniform vec3 smokeColor;
                uniform float time;
                uniform sampler2D smokeMap;
                varying float opacity;
                varying float seed;
                varying float expansion;
                varying float vFlowTilt;
                varying vec2 vRotCS;

                void main() {
                    if (opacity < 0.0001) discard;
                    vec2 raw = gl_PointCoord - 0.5;
                    vec2 guard = vec2(1.0) - smoothstep(vec2(0.24), vec2(0.50), abs(raw));
                    float edge = guard.x * guard.y;
                    vec2 uv = vec2(vRotCS.x * raw.x + vRotCS.y * raw.y, -vRotCS.y * raw.x + vRotCS.x * raw.y);

                    // 2-phase curl-flowmap advection on smooth periodic noise atlas (NaN-safe, zero marble ridge).
                    float e = clamp(expansion, 0.0, 1.0);
                    vec2 baseUv = uv * (1.15 - e * 0.22) + vec2(seed * 3.17, seed * 7.43);
                    vec2 flow = (texture2D(smokeMap, baseUv * 0.80 - vec2(0.0, time * 0.025)).ba * 2.0 - 1.0)
                        * mix(0.035, 0.075, e);
                    float fTime = time * 0.18 + seed * 1.7;
                    float p0 = fract(fTime);
                    float p1 = fract(fTime + 0.5);
                    float blend = abs(p0 * 2.0 - 1.0);
                    vec2 field = mix(
                        texture2D(smokeMap, baseUv + flow * p0).rg,
                        texture2D(smokeMap, baseUv + flow * p1).rg,
                        blend
                    );

                    vec2 q = uv;
                    q.x += (seed - 0.5) * 0.40 * uv.y * uv.y + (field.g - 0.5) * 0.045;
                    q.y += (field.r - 0.5) * 0.025;
                    vec2 elongated = mix(vec2(2.05, 0.88), vec2(1.65, 0.98), e);
                    q *= mix(vec2(1.38, 1.02), elongated, vFlowTilt);
                    q.x *= mix(0.86, 1.14, field.r);
                    float envelope = exp(-13.5 * dot(q, q));

                    float density = mix(0.32, 1.0, smoothstep(0.12, 0.88, field.r));
                    float wisp = mix(0.72, 1.0, smoothstep(0.10, 0.90, field.g));
                    float disperse = mix(1.0, 0.58, e);
                    float tau = clamp(opacity * 1.85 * envelope * edge * density * wisp * disperse, 0.0, 8.0);
                    float alpha = 1.0 - exp(-tau);
                    if (alpha < 0.0005) discard;
                    gl_FragColor = vec4(smokeColor, alpha);
                    #include <tonemapping_fragment>
                    #include <colorspace_fragment>
                }
            `,
      transparent: true,
      depthWrite: false,
    });
    this.points = new THREE.Points(this.geometry, this.material);
    // Particle positions are world coordinates; move only the emitter, not this object.
    this.points.frustumCulled = false;
    const viewport = new THREE.Vector2();
    this.points.onBeforeRender = (renderer) => {
      this.material.uniforms.viewportHeight.value =
        renderer.getDrawingBufferSize(viewport).y;
    };
    if (
      Number.isFinite(CONFIG.smokeRadiusMin) &&
      Number.isFinite(CONFIG.smokeRadiusMax)
    ) {
      this.setSmokeRadiusRange(CONFIG.smokeRadiusMin, CONFIG.smokeRadiusMax);
    }
    if (
      Number.isFinite(CONFIG.smokeOpacityMin) &&
      Number.isFinite(CONFIG.smokeOpacityMax)
    ) {
      this.setSmokeOpacityRange(CONFIG.smokeOpacityMin, CONFIG.smokeOpacityMax);
    }
    if (
      Number.isFinite(CONFIG.smokeSpacingMin) &&
      Number.isFinite(CONFIG.smokeSpacingMax)
    ) {
      this.setSmokeSpacingRange(CONFIG.smokeSpacingMin, CONFIG.smokeSpacingMax);
    }
    if (
      Number.isFinite(CONFIG.windChangeMin) &&
      Number.isFinite(CONFIG.windChangeMax)
    ) {
      this.setWindChangeTiming(CONFIG.windChangeMin, CONFIG.windChangeMax);
    }
    if (
      Number.isFinite(CONFIG.windDirectionDeg) &&
      Number.isFinite(CONFIG.windSpreadDeg)
    ) {
      this.setWindDirectionRange(CONFIG.windDirectionDeg, CONFIG.windSpreadDeg);
    }
    if (Number.isFinite(CONFIG.oxygenLevel)) {
      this.setOxygenLevel(CONFIG.oxygenLevel);
    }
    if (
      Number.isFinite(CONFIG.smokeDensityMin) &&
      Number.isFinite(CONFIG.smokeDensityMax)
    ) {
      this.setSmokeDensityRange(CONFIG.smokeDensityMin, CONFIG.smokeDensityMax);
    } else {
      this.setSmokeDensity(CONFIG.smokeDensity);
    }
    this.setWindStrength(CONFIG.windStrength);
    scene.add(this.points);
  }

  random() {
    this.randomState =
      (Math.imul(this.randomState, 1664525) + 1013904223) >>> 0;
    return this.randomState / 4294967296;
  }

  windRandom() {
    this.windRandomState =
      (Math.imul(this.windRandomState, 1664525) + 1013904223) >>> 0;
    return this.windRandomState / 4294967296;
  }

  profileRandom() {
    this.profileRandomState =
      (Math.imul(this.profileRandomState, 1664525) + 1013904223) >>> 0;
    return this.profileRandomState / 4294967296;
  }

  threadRandom() {
    this.threadRandomState =
      (Math.imul(this.threadRandomState, 1664525) + 1013904223) >>> 0;
    return this.threadRandomState / 4294967296;
  }

  pickNextThreads() {
    const count = 5 + Math.min(3, Math.floor(this.threadRandom() * 4));
    this.activeThreadCount = count;
    this.threadTimer = 2.0 + this.threadRandom() * 3.4;

    for (let i = 0; i < 3; i++) {
      const th = this.threads[i];
      const rW = this.threadRandom();
      const rR = this.threadRandom();
      const rA = this.threadRandom();
      th.targetWeight = 0.70 + rW * 0.35;
      th.targetRadius = 0.02 + rR * 0.13;
      th.targetAngle = th.baseAngle + (rA - 0.5) * 1.1;
    }

    const outerActive = count - 3;
    const outerOffset = Math.floor(this.threadRandom() * 5);
    for (let k = 0; k < 5; k++) {
      const idx = 3 + ((outerOffset + k) % 5);
      const th = this.threads[idx];
      const rW = this.threadRandom();
      const rR = this.threadRandom();
      const rA = this.threadRandom();
      if (k < outerActive) {
        th.targetWeight = 0.28 + rW * 0.30;
        th.targetRadius = 0.19 + rR * 0.17;
        th.targetAngle = th.baseAngle + (rA - 0.5) * 0.75;
      } else {
        th.targetWeight = 0;
      }
    }
  }

  updateThreads(dt) {
    while (dt > 0) {
      if (this.threadTimer <= 0) this.pickNextThreads();
      const step = Math.min(dt, this.threadTimer);
      const k = 1 - Math.exp(-step * 1.5);
      for (let i = 0; i < this.threads.length; i++) {
        const th = this.threads[i];
        th.weight += (th.targetWeight - th.weight) * k;
        th.radius += (th.targetRadius - th.radius) * k;
        th.angle += wrapAngleDelta(th.targetAngle - th.angle) * k;
      }
      this.threadTimer -= step;
      dt -= step;
    }
  }

  selectThreadForSlot(index) {
    let totalW = 0;
    for (let i = 0; i < this.threads.length; i++) totalW += this.threads[i].weight;
    if (totalW <= 1e-4) return 0;
    const tSeed = (index * 0.61803398875 + this.seeds[index] * 0.37) % 1;
    let pick = tSeed * totalW;
    for (let i = 0; i < this.threads.length; i++) {
      pick -= this.threads[i].weight;
      if (pick <= 0) return i;
    }
    return this.threads.length - 1;
  }

  updateWind(dt) {
    // ponytail: one shared horizontal gust, not a fluid solver; add spatial wind only if needed.
    while (dt > 0) {
      if (this.windTimer <= 0) {
        const rAngle = this.windRandom();
        const rStrength = this.windRandom();
        const rDuration = this.windRandom();
        const dirRad = (this.windDirectionDeg * Math.PI) / 180;
        const spreadRad = (this.windSpreadDeg * Math.PI) / 180;
        const angle =
          this.windSpreadDeg >= 180
            ? dirRad + rAngle * Math.PI * 2
            : dirRad + (rAngle * 2 - 1) * spreadRad;
        const strength = 0.25 + rStrength * 0.75;
        this.windTarget.set(Math.cos(angle) * strength, Math.sin(angle) * strength);
        this.windTimer =
          this.windChangeMin +
          rDuration * (this.windChangeMax - this.windChangeMin);
      }
      const step = Math.min(dt, this.windTimer);
      this.windDirection.lerp(this.windTarget, 1 - Math.exp(-step * 0.45));
      this.windTimer -= step;
      dt -= step;
    }
  }

  updateCombustion() {
    const wx = this.windDirection.x * this.windStrength;
    const wz = this.windDirection.y * this.windStrength;
    const v = Math.hypot(wx, wz);
    const headwind = Math.max(0, -(wx * this.tipAxis.x + wz * this.tipAxis.z));
    const vEff = 0.6 * v + 0.4 * headwind;
    const o = this.oxygenLevel;
    const oxygenDrive = o <= 1 ? o * o : 1 + 0.55 * (o - 1);
    const fan = 1 + (0.35 * vEff) / (0.5 + vEff);
    const burnFactor = this.burnProgress >= 0.999 ? 0 : Math.max(0, 1 - this.burnProgress * 0.85);
    this.heatFactor = THREE.MathUtils.clamp(oxygenDrive * fan * burnFactor, 0, 2);
    const smolderYield = o < 1 ? 1 + 0.45 * (1 - o) : 1;
    this.emissionFactor = THREE.MathUtils.clamp(this.heatFactor * smolderYield, 0, 1.85);
    this.windDilution = 1 / (1 + 0.22 * v);
  }

  getEffectiveDensityTarget() {
    if (this.emissionFactor <= 0.001) return 0;
    const base = THREE.MathUtils.clamp(
      this.profileCurrent.density,
      this.densityMin,
      this.densityMax,
    );
    return Math.min(this.densityMax, Math.round(base * this.emissionFactor));
  }

  pickNextProfile() {
    for (const key of PROFILE_KEYS) {
      this.profileFrom[key] = this.profileCurrent[key];
    }
    this.profileElapsed = 0;

    const roll = this.profileRandom();
    const r1 = this.profileRandom();
    const r2 = this.profileRandom();
    const r3 = this.profileRandom();
    const r4 = this.profileRandom();
    const r5 = this.profileRandom();
    const r6 = this.profileRandom();
    const r7 = this.profileRandom();
    const r8 = this.profileRandom();
    const dSpan = this.densityMax - this.densityMin;
    const radSpan = this.radiusMax - this.radiusMin;
    const opSpan = this.opacityMax - this.opacityMin;
    const spSpan = this.spacingMax - this.spacingMin;

    if (roll < 0.36) {
      // Brisk laminar thread rising faster and slender.
      this.profileTarget.splitStart = 0.50 + r1 * 0.65;
      this.profileTarget.splitSpan = 0.85 + r2 * 0.80;
      this.profileTarget.turbPeak = 0.15 + r3 * 0.11;
      this.profileTarget.radius = this.radiusMin + (r4 ** 1.7) * radSpan;
      this.profileTarget.density =
        this.densityMin + (0.28 + 0.52 * (r5 ** 1.3)) * dSpan;
      this.profileTarget.riseSpeed = 0.94 + r7 * 0.46;
      this.profileTarget.opacity =
        this.opacityMin + (0.45 + 0.55 * (r6 ** 1.1)) * opSpan;
      this.profileTarget.spacing = this.spacingMin + (r8 ** 1.6) * spSpan;
      this.profileDuration = 0.75 + this.profileRandom() * 1.95;
    } else if (roll < 0.76) {
      // Early tip-split into slower, wider billowing sheets.
      this.profileTarget.splitStart = 0.01 + r1 * 0.16;
      this.profileTarget.splitSpan = 0.28 + r2 * 0.52;
      this.profileTarget.turbPeak = 0.32 + r3 * 0.20;
      this.profileTarget.radius =
        this.radiusMin + (1 - (1 - r4) ** 1.6) * radSpan;
      this.profileTarget.density =
        this.densityMin + (0.52 + 0.48 * (1 - (1 - r5) ** 1.7)) * dSpan;
      this.profileTarget.riseSpeed = 0.50 + r7 * 0.38;
      this.profileTarget.opacity =
        this.opacityMin + (0.35 + 0.65 * (1 - (1 - r6) ** 1.5)) * opSpan;
      this.profileTarget.spacing = this.spacingMin + (0.30 + 0.70 * r8) * spSpan;
      this.profileDuration = 0.55 + this.profileRandom() * 1.65;
    } else {
      // Sparse lull / detachment gap dropping near densityMin & opacityMin.
      this.profileTarget.splitStart = 0.06 + r1 * 0.42;
      this.profileTarget.splitSpan = 0.40 + r2 * 0.60;
      this.profileTarget.turbPeak = 0.22 + r3 * 0.18;
      this.profileTarget.radius = this.radiusMin + (r4 ** 1.25) * radSpan;
      this.profileTarget.density = this.densityMin + (r5 ** 2.2) * 0.28 * dSpan;
      this.profileTarget.riseSpeed = 0.42 + r7 * 0.34;
      this.profileTarget.opacity = this.opacityMin + (r6 ** 2.0) * 0.28 * opSpan;
      this.profileTarget.spacing =
        this.spacingMin + (1 - (1 - r8) ** 1.8) * spSpan;
      this.profileDuration = 0.25 + this.profileRandom() * 0.50;
    }
    this.profileTimer = this.profileDuration;
  }

  updateProfile(dt) {
    while (dt > 0) {
      if (this.profileTimer <= 0) this.pickNextProfile();
      const step = Math.min(dt, this.profileTimer);
      this.profileElapsed += step;
      this.profileTimer -= step;
      const u = THREE.MathUtils.clamp(
        this.profileElapsed / Math.max(1e-4, this.profileDuration),
        0,
        1,
      );
      const s = u * u * (3 - 2 * u);
      for (const key of PROFILE_KEYS) {
        this.profileCurrent[key] =
          this.profileFrom[key] +
          (this.profileTarget[key] - this.profileFrom[key]) * s;
      }
      dt -= step;
    }
  }

  getWindVector(target) {
    return target.set(
      this.windDirection.x * this.windStrength || 0,
      0,
      this.windDirection.y * this.windStrength || 0,
    );
  }

  retireSlot(index) {
    this.dormant[index] = 1;
    this.opacities[index] = 0;
    this.sizes[index] = 0;
  }

  resetParticle(index, delay = 0, forcedThreadId = -1) {
    this.dormant[index] = 0;
    const offset = index * 3;
    const u = this.seeds[index];
    const threadId = forcedThreadId >= 0 ? forcedThreadId : this.selectThreadForSlot(index);
    this.threadIds[index] = threadId;
    const th = this.threads[threadId];
    const rNorm = THREE.MathUtils.clamp(th.radius / EMBER_SURFACE_RADIUS, 0, 1);
    this.radialNorms[index] = rNorm;

    const localAx = 0.02 + (1 - rNorm) * 0.065;
    const sinAz = Math.sin(th.angle);
    const cosAz = Math.cos(th.angle);
    const microAng = u * Math.PI * 2 + this.time * 1.1;
    const microRad = 0.024 * (0.3 + 0.7 * u);
    const localUp = sinAz * th.radius + Math.sin(microAng) * microRad;
    const localSide = cosAz * th.radius + Math.cos(microAng) * microRad;

    const baseX =
      this.emitterPosition.x +
      this.tipAxis.x * localAx +
      this.tipUp.x * localUp +
      this.tipSide.x * localSide;
    const baseY =
      this.emitterPosition.y +
      this.tipAxis.y * localAx +
      this.tipUp.y * localUp +
      this.tipSide.y * localSide;
    const baseZ =
      this.emitterPosition.z +
      this.tipAxis.z * localAx +
      this.tipUp.z * localUp +
      this.tipSide.z * localSide;

    const jitter = u - 0.5;
    const heatRise = 0.75 + 0.25 * Math.min(this.heatFactor, 2);
    const heatOpacity = 0.78 + 0.22 * Math.min(this.emissionFactor, 1.85);
    const r = THREE.MathUtils.clamp(
      this.profileCurrent.radius * th.scaleMult * (1 + jitter * 0.22),
      0.04,
      2.5,
    );
    const rise = THREE.MathUtils.clamp(
      this.profileCurrent.riseSpeed * th.riseMult * heatRise * (1 + jitter * 0.42),
      0.24,
      2.2,
    );
    const splitStart = Math.max(
      0.005,
      this.profileCurrent.splitStart + jitter * 0.06,
    );
    this.radii[index] = r;
    this.riseSpeeds[index] = rise;
    this.splitStarts[index] = splitStart;
    this.splitSpans[index] = Math.max(
      0.22,
      this.profileCurrent.splitSpan * (1 + jitter * 0.14),
    );
    this.turbPeaks[index] = this.profileCurrent.turbPeak * (1 + jitter * 0.15);
    this.baseOpacities[index] = THREE.MathUtils.clamp(
      this.profileCurrent.opacity * th.opacityMult * heatOpacity * (1 + jitter * 0.24),
      0.02,
      2.2,
    );
    this.erodeFactors[index] = 0.06;

    const s = this.profileCurrent.spacing;
    const oy = s * 0.22 * u;

    this.positions[offset] = baseX;
    this.positions[offset + 1] = baseY + oy;
    this.positions[offset + 2] = baseZ;
    this.spawnHeights[index] = this.positions[offset + 1];
    this.lastSpawnPos.copy(this.emitterPosition);
    this.hasSpawnedOnce = true;

    const angle = u * Math.PI * 2;
    const fan = (0.012 + (1 - Math.min(1, splitStart * 2.5)) * 0.028) * (0.5 + r);
    const converge = rNorm > 0.30 ? -0.04 * rNorm : 0;
    const radDirX = this.tipUp.x * sinAz + this.tipSide.x * cosAz;
    const radDirY = this.tipUp.y * sinAz + this.tipSide.y * cosAz;
    const radDirZ = this.tipUp.z * sinAz + this.tipSide.z * cosAz;
    this.velocities[offset] = Math.cos(angle) * fan + radDirX * converge;
    this.velocities[offset + 1] = 0.32 + 0.42 * rise + radDirY * converge;
    this.velocities[offset + 2] = Math.sin(angle) * fan + radDirZ * converge;
    this.ages[index] = -delay;
    this.lifetimes[index] =
      (3.6 + this.random() * 2.8) *
      THREE.MathUtils.clamp(1.22 - r * 0.45, 0.72, 1.25);
    this.sizes[index] = Math.max(0.035, r * 0.22);
    this.opacities[index] = 0;
  }

  update(deltaTime) {
    if (!Number.isFinite(deltaTime) || deltaTime <= 0) return;
    // ponytail: cap background-tab gaps at 100 ms; use substeps if real-time catch-up is needed.
    const dt = Math.min(deltaTime, 0.1);
    this.time += dt;
    this.updateWind(dt);
    this.updateCombustion();
    this.updateProfile(dt);
    this.updateThreads(dt);
    this.material.uniforms.time.value = this.time;

    const targetCount = this.getEffectiveDensityTarget();
    this.density = targetCount;
    for (let i = 0; i < targetCount; i++) {
      if (this.dormant[i]) {
        this.resetParticle(i, this.random() * 1.15);
      }
    }

    const spacingReq = this.profileCurrent.spacing;
    const driftSpeed = Math.hypot(
      this.windDirection.x * this.windStrength,
      0.35 + 0.35 * this.profileCurrent.riseSpeed,
      this.windDirection.y * this.windStrength,
    );
    const emitterMove = this.hasSpawnedOnce
      ? Math.hypot(
          this.emitterPosition.x - this.lastSpawnPos.x,
          this.emitterPosition.y - this.lastSpawnPos.y,
          this.emitterPosition.z - this.lastSpawnPos.z,
        )
      : 0;
    const maxAccum = Math.max(spacingReq * 3, 0.25);
    this.spawnTravelAccum = Math.min(
      maxAccum,
      this.spawnTravelAccum + driftSpeed * dt + emitterMove,
    );
    for (let t = 0; t < this.threads.length; t++) {
      const th = this.threads[t];
      th.travelAccum = Math.min(
        maxAccum,
        th.travelAccum + driftSpeed * th.riseMult * dt + emitterMove,
      );
    }

    let abX = 0;
    let abY = 0;
    let abZ = 0;
    let abLenSq = 1;
    if (this.colliderEnabled) {
      abX = this.colliderB.x - this.colliderA.x;
      abY = this.colliderB.y - this.colliderA.y;
      abZ = this.colliderB.z - this.colliderA.z;
      abLenSq = abX * abX + abY * abY + abZ * abZ;
      if (this.colliderHasPrev) {
        const invDt = 1 / dt;
        this.colliderVelA.set(
          (this.colliderA.x - this.colliderPrevA.x) * invDt,
          (this.colliderA.y - this.colliderPrevA.y) * invDt,
          (this.colliderA.z - this.colliderPrevA.z) * invDt,
        );
        this.colliderVelB.set(
          (this.colliderB.x - this.colliderPrevB.x) * invDt,
          (this.colliderB.y - this.colliderPrevB.y) * invDt,
          (this.colliderB.z - this.colliderPrevB.z) * invDt,
        );
      } else {
        this.colliderVelA.set(0, 0, 0);
        this.colliderVelB.set(0, 0, 0);
        this.colliderHasPrev = true;
      }
      this.colliderPrevA.copy(this.colliderA);
      this.colliderPrevB.copy(this.colliderB);
    }

    const response = 1 - Math.exp(-dt * 3);
    const epsilon = 0.08;
    for (let i = 0; i < this.activeLimit; i++) {
      if (this.dormant[i]) continue;
      const previousAge = this.ages[i];
      this.ages[i] += dt;
      if (this.ages[i] < 0) {
        if (i >= targetCount) this.retireSlot(i);
        continue;
      }
      if (previousAge < 0) {
        if (i < targetCount) {
          const threadId = this.selectThreadForSlot(i);
          const th = this.threads[threadId];
          if (spacingReq <= 0.001 || th.travelAccum >= spacingReq) {
            if (spacingReq > 0.001) th.travelAccum -= spacingReq;
            this.resetParticle(i, 0, threadId);
          } else {
            this.ages[i] = -0.02;
            this.opacities[i] = 0;
            this.sizes[i] = 0;
          }
        } else {
          this.retireSlot(i);
        }
        continue;
      }

      const offset = i * 3;
      const x = this.positions[offset];
      const y = this.positions[offset + 1];
      const z = this.positions[offset + 2];
      const progress = this.ages[i] / this.lifetimes[i];
      if (progress >= 1 || y - this.spawnHeights[i] >= MAX_HEIGHT) {
        if (i < targetCount) {
          const threadId = this.selectThreadForSlot(i);
          const th = this.threads[threadId];
          if (spacingReq <= 0.001 || th.travelAccum >= spacingReq) {
            if (spacingReq > 0.001) th.travelAccum -= spacingReq;
            this.resetParticle(i, 0, threadId);
          } else {
            this.ages[i] = -0.02;
            this.opacities[i] = 0;
            this.sizes[i] = 0;
          }
        } else {
          this.retireSlot(i);
        }
        continue;
      }

      const r = this.radii[i];
      const radFactor = 0.42 + r * 1.25;
      const height = Math.max(0, y - this.spawnHeights[i]);
      const split = THREE.MathUtils.smoothstep(
        height,
        this.splitStarts[i],
        this.splitStarts[i] + this.splitSpans[i],
      );
      const turbulence = (0.014 + split * this.turbPeaks[i]) * radFactor;
      const phase = this.time * 0.22;
      const nx = x * 1.3;
      const ny = y * 1.3 - phase;
      const nz = z * 1.3;
      // Curl of two evolving Simplex potentials: coherent rolls, not unrelated sideways jitter.
      const curlX =
        (this.noise.noise(nx, ny + epsilon) -
          this.noise.noise(nx, ny - epsilon)) /
        (2 * epsilon);
      const curlZ =
        (this.noise.noise(nz + 31, ny + epsilon) -
          this.noise.noise(nz + 31, ny - epsilon)) /
        (2 * epsilon);
      const curlY =
        -(
          this.noise.noise(nx + epsilon, ny) -
          this.noise.noise(nx - epsilon, ny) +
          this.noise.noise(nz + 31 + epsilon, ny) -
          this.noise.noise(nz + 31 - epsilon, ny)
        ) /
        (2 * epsilon);
      const thPhase = this.threadIds[i] * 2.39996;
      const lobeMag =
        (this.seeds[i] < 0.5 ? -1 : 1) * split * r * 0.26;
      const lobeAngle = phase * 0.55 + this.seeds[i] * 2.1 + thPhase;
      const spreadScale = 0.035 * radFactor;
      const spreadX =
        this.noise.noise(this.seeds[i] * 8 + thPhase, phase + 17) * spreadScale +
        Math.cos(lobeAngle) * lobeMag;
      const spreadZ =
        this.noise.noise(this.seeds[i] * 8 + 31 + thPhase, phase - 9) * spreadScale +
        Math.sin(lobeAngle) * lobeMag;
      const targetX =
        this.windDirection.x * this.windStrength + curlX * turbulence + spreadX;
      const thermal =
        this.riseSpeeds[i] * (1.06 - 0.52 * (progress ** 0.65) - 0.18 * split);
      const vertWave =
        this.noise.noise(this.seeds[i] * 6.3 + 11, phase * 1.35) *
        (0.13 + split * 0.16);
      const targetY = THREE.MathUtils.clamp(
        0.58 * thermal + vertWave + curlY * turbulence * 0.48,
        0.09,
        1.38,
      );
      const targetZ =
        this.windDirection.y * this.windStrength + curlZ * turbulence + spreadZ;
      this.velocities[offset] += (targetX - this.velocities[offset]) * response;
      this.velocities[offset + 1] +=
        (targetY - this.velocities[offset + 1]) * response;
      this.velocities[offset + 2] +=
        (targetZ - this.velocities[offset + 2]) * response;
      this.positions[offset] += this.velocities[offset] * dt;
      this.positions[offset + 1] += this.velocities[offset + 1] * dt;
      this.positions[offset + 2] += this.velocities[offset + 2] * dt;

      const startSize = Math.max(0.035, r * 0.22);
      const size = startSize + (progress ** 0.82 * 1.28 + split * 0.30) * r;
      this.sizes[i] = size;

      if (this.colliderEnabled) {
        const px = this.positions[offset];
        const py = this.positions[offset + 1];
        const pz = this.positions[offset + 2];
        const apX = px - this.colliderA.x;
        const apY = py - this.colliderA.y;
        const apZ = pz - this.colliderA.z;
        const t =
          abLenSq > 1e-8
            ? THREE.MathUtils.clamp(
                (apX * abX + apY * abY + apZ * abZ) / abLenSq,
                0,
                1,
              )
            : 0;
        const qx = this.colliderA.x + abX * t;
        const qy = this.colliderA.y + abY * t;
        const qz = this.colliderA.z + abZ * t;
        const dx = px - qx;
        const dy = py - qy;
        const dz = pz - qz;
        const distSq = dx * dx + dy * dy + dz * dz;
        const pad = Math.min(0.18, size * 0.24) * Math.min(1, this.ages[i] / 0.18);
        const minDist = this.colliderRadius + pad;
        const softDist = minDist + 0.24;
        if (distSq < softDist * softDist) {
          const dist = Math.sqrt(distSq);
          let nx = 0;
          let ny = 1;
          let nz = 0;
          if (dist > 1e-5) {
            const invDist = 1 / dist;
            nx = dx * invDist;
            ny = dy * invDist;
            nz = dz * invDist;
          }
          const cvx =
            this.colliderVelA.x + (this.colliderVelB.x - this.colliderVelA.x) * t;
          const cvy =
            this.colliderVelA.y + (this.colliderVelB.y - this.colliderVelA.y) * t;
          const cvz =
            this.colliderVelA.z + (this.colliderVelB.z - this.colliderVelA.z) * t;
          const vx = this.velocities[offset];
          const vy = this.velocities[offset + 1];
          const vz = this.velocities[offset + 2];
          const vn = (vx - cvx) * nx + (vy - cvy) * ny + (vz - cvz) * nz;
          if (dist < minDist) {
            this.positions[offset] = qx + nx * minDist;
            this.positions[offset + 1] = qy + ny * minDist;
            this.positions[offset + 2] = qz + nz * minDist;
            if (vn < 0) {
              const push = vn * 1.18;
              this.velocities[offset] -= nx * push;
              this.velocities[offset + 1] -= ny * push;
              this.velocities[offset + 2] -= nz * push;
              this.velocities[offset + 1] += 0.08 * (1 - Math.abs(ny));
            }
          } else if (vn < 0) {
            const cushion = 1 - (dist - minDist) / (softDist - minDist);
            const push = vn * cushion * 0.55;
            this.velocities[offset] -= nx * push;
            this.velocities[offset + 1] -= ny * push;
            this.velocities[offset + 2] -= nz * push;
          }
        }
      }

      const thin = THREE.MathUtils.clamp(
        0.58 / Math.sqrt(Math.max(0.10, r)),
        0.65,
        1.38,
      );
      this.opacities[i] =
        this.baseOpacities[i] *
        0.135 *
        thin *
        this.windDilution *
        THREE.MathUtils.smoothstep(this.ages[i], 0, 0.25) *
        (1 - progress) ** 1.35;
      this.erodeFactors[i] = THREE.MathUtils.clamp(
        0.06 + split * 0.22 + progress ** 1.15 * 0.46,
        0.04,
        0.74,
      );
    }
    this.geometry.attributes.position.needsUpdate = true;
    this.geometry.attributes.particleVelocity.needsUpdate = true;
    this.geometry.attributes.particleSize.needsUpdate = true;
    this.geometry.attributes.particleOpacity.needsUpdate = true;
    this.geometry.attributes.particleErode.needsUpdate = true;
  }

  // Radius range in scene units, clamped to 0.04–2.5.
  setSmokeRadiusRange(minVal, maxVal) {
    if (!Number.isFinite(minVal) || !Number.isFinite(maxVal)) return;
    const lo = THREE.MathUtils.clamp(Math.min(minVal, maxVal), 0.04, 2.5);
    const hi = THREE.MathUtils.clamp(Math.max(minVal, maxVal), 0.04, 2.5);
    const firstInit = this.activeLimit === 0 && this.time === 0;
    this.radiusMin = lo;
    this.radiusMax = hi;
    if (firstInit) {
      const mid = (lo + hi) * 0.5;
      this.profileFrom.radius = mid;
      this.profileCurrent.radius = mid;
      this.profileTarget.radius = mid;
    } else {
      this.profileFrom.radius = THREE.MathUtils.clamp(this.profileFrom.radius, lo, hi);
      this.profileCurrent.radius = THREE.MathUtils.clamp(this.profileCurrent.radius, lo, hi);
      this.profileTarget.radius = THREE.MathUtils.clamp(this.profileTarget.radius, lo, hi);
    }
  }

  // Opacity multiplier range per phase, clamped to 0.02–2.0.
  setSmokeOpacityRange(minVal, maxVal) {
    if (!Number.isFinite(minVal) || !Number.isFinite(maxVal)) return;
    const lo = THREE.MathUtils.clamp(Math.min(minVal, maxVal), 0.02, 2.0);
    const hi = THREE.MathUtils.clamp(Math.max(minVal, maxVal), 0.02, 2.0);
    const firstInit = this.activeLimit === 0 && this.time === 0;
    this.opacityMin = lo;
    this.opacityMax = hi;
    if (firstInit) {
      const mid = (lo + hi) * 0.5;
      this.profileFrom.opacity = mid;
      this.profileCurrent.opacity = mid;
      this.profileTarget.opacity = mid;
    } else {
      this.profileFrom.opacity = THREE.MathUtils.clamp(this.profileFrom.opacity, lo, hi);
      this.profileCurrent.opacity = THREE.MathUtils.clamp(this.profileCurrent.opacity, lo, hi);
      this.profileTarget.opacity = THREE.MathUtils.clamp(this.profileTarget.opacity, lo, hi);
    }
  }

  // Spawn spacing range in scene units, clamped to 0–0.8.
  setSmokeSpacingRange(minVal, maxVal) {
    if (!Number.isFinite(minVal) || !Number.isFinite(maxVal)) return;
    const lo = THREE.MathUtils.clamp(Math.min(minVal, maxVal), 0, 0.8);
    const hi = THREE.MathUtils.clamp(Math.max(minVal, maxVal), 0, 0.8);
    const firstInit = this.activeLimit === 0 && this.time === 0;
    this.spacingMin = lo;
    this.spacingMax = hi;
    if (firstInit) {
      const mid = (lo + hi) * 0.5;
      this.profileFrom.spacing = mid;
      this.profileCurrent.spacing = mid;
      this.profileTarget.spacing = mid;
    } else {
      this.profileFrom.spacing = THREE.MathUtils.clamp(this.profileFrom.spacing, lo, hi);
      this.profileCurrent.spacing = THREE.MathUtils.clamp(this.profileCurrent.spacing, lo, hi);
      this.profileTarget.spacing = THREE.MathUtils.clamp(this.profileTarget.spacing, lo, hi);
    }
  }

  // Wind direction change interval [minSec, maxSec], clamped to 0.5–60s.
  setWindChangeTiming(minSec, maxSec) {
    if (!Number.isFinite(minSec) || !Number.isFinite(maxSec)) return;
    const lo = THREE.MathUtils.clamp(Math.min(minSec, maxSec), 0.5, 60);
    const hi = THREE.MathUtils.clamp(Math.max(minSec, maxSec), 0.5, 60);
    this.windChangeMin = lo;
    this.windChangeMax = hi;
    if (this.windTimer > hi) this.windTimer = hi;
  }

  // Wind blow-toward azimuth (0–360 deg, 0=+X, 90=+Z, 180=-X) and half-spread (0–180 deg).
  setWindDirectionRange(directionDeg, spreadDeg) {
    if (!Number.isFinite(directionDeg) || !Number.isFinite(spreadDeg)) return;
    let deg = ((directionDeg % 360) + 360) % 360;
    if (deg >= 360) deg = 0;
    const spread = THREE.MathUtils.clamp(spreadDeg, 0, 180);
    const changed =
      Math.abs(deg - this.windDirectionDeg) > 1e-6 ||
      Math.abs(spread - this.windSpreadDeg) > 1e-6;
    this.windDirectionDeg = deg;
    this.windSpreadDeg = spread;
    if (changed) this.windTimer = 0;
  }

  // Relative oxygen multiplier (0=starved, 1=ambient air, 2=oxygen-rich).
  setOxygenLevel(val) {
    if (!Number.isFinite(val)) return;
    this.oxygenLevel = THREE.MathUtils.clamp(val, 0, 2);
    this.updateCombustion();
  }

  // Cigarette burn progress in [0, 1]; thins and extinguishes new emission near 1.
  setBurnProgress(progress) {
    if (!Number.isFinite(progress)) return;
    this.burnProgress = THREE.MathUtils.clamp(progress, 0, 1);
    this.updateCombustion();
  }

  attachAshSystem(ashSystem) {
    this.ashSystem = ashSystem ?? null;
  }

  triggerAshFall(options) {
    return this.ashSystem ? this.ashSystem.triggerAshFall(options) : 0;
  }

  reset() {
    this.burnProgress = 0;
    this.time = 0;
    this.hasSpawnedOnce = false;
    this.spawnTravelAccum = 0;
    this.updateCombustion();
    for (let i = 0; i < MAX_PARTICLES; i++) {
      this.retireSlot(i);
    }
    const target = this.getEffectiveDensityTarget();
    this.density = target;
    for (let i = 0; i < target; i++) {
      this.resetParticle(i, this.random() * 4.8);
    }
    this.geometry.attributes.position.needsUpdate = true;
    this.geometry.attributes.particleVelocity.needsUpdate = true;
    this.geometry.attributes.particleSize.needsUpdate = true;
    this.geometry.attributes.particleOpacity.needsUpdate = true;
    this.geometry.attributes.particleErode.needsUpdate = true;
  }

  getHeatFactor() {
    return this.heatFactor;
  }

  getEmissionFactor() {
    return this.emissionFactor;
  }

  // Capsule collider (e.g. cigarette body) in world space to deflect smoke around solid geometry.
  setColliderCapsule(startPos, endPos, radius) {
    if (!isFiniteVec3(startPos) || !isFiniteVec3(endPos) || !Number.isFinite(radius) || radius <= 0) {
      return;
    }
    this.colliderA.copy(startPos);
    this.colliderB.copy(endPos);
    this.colliderRadius = radius;
    this.colliderEnabled = true;

    const ax = startPos.x - endPos.x;
    const ay = startPos.y - endPos.y;
    const az = startPos.z - endPos.z;
    const len = Math.hypot(ax, ay, az);
    if (len > 1e-5) {
      const fx = ax / len;
      const fy = ay / len;
      const fz = az / len;
      this.tipAxis.set(fx, fy, fz);
      // side = normalize(worldUp × tipAxis); fall back to +Z when nearly vertical.
      let sx = fz;
      let sy = 0;
      let sz = -fx;
      const sLen = Math.hypot(sx, sy, sz);
      if (sLen > 1e-4) {
        sx /= sLen;
        sy /= sLen;
        sz /= sLen;
      } else {
        sx = 0;
        sy = 0;
        sz = 1;
      }
      // up = normalize(tipAxis × side)
      let ux = fy * sz - fz * sy;
      let uy = fz * sx - fx * sz;
      let uz = fx * sy - fy * sx;
      if (uy < 0) {
        ux = -ux;
        uy = -uy;
        uz = -uz;
        sx = -sx;
        sy = -sy;
        sz = -sz;
      }
      this.tipSide.set(sx, sy, sz);
      this.tipUp.set(ux, uy, uz);
    }
    this.updateCombustion();
  }

  clearCollider() {
    this.colliderEnabled = false;
    this.colliderHasPrev = false;
  }

  // Density range is an active particle count window, clamped to 0–2000.
  setSmokeDensityRange(minVal, maxVal) {
    if (!Number.isFinite(minVal) || !Number.isFinite(maxVal)) return;
    const lo = Math.round(
      THREE.MathUtils.clamp(Math.min(minVal, maxVal), 0, MAX_PARTICLES),
    );
    const hi = Math.round(
      THREE.MathUtils.clamp(Math.max(minVal, maxVal), 0, MAX_PARTICLES),
    );
    const firstInit = this.activeLimit === 0 && this.time === 0;
    this.densityMin = lo;
    this.densityMax = hi;
    if (firstInit) {
      const mid = Math.round((lo + hi) * 0.5);
      this.profileFrom.density = mid;
      this.profileCurrent.density = mid;
      this.profileTarget.density = mid;
    } else {
      this.profileFrom.density = THREE.MathUtils.clamp(this.profileFrom.density, lo, hi);
      this.profileCurrent.density = THREE.MathUtils.clamp(this.profileCurrent.density, lo, hi);
      this.profileTarget.density = THREE.MathUtils.clamp(this.profileTarget.density, lo, hi);
    }
    const target = this.getEffectiveDensityTarget();
    this.density = target;
    if (hi > this.activeLimit) {
      for (let i = this.activeLimit; i < hi; i++) {
        this.retireSlot(i);
      }
      this.activeLimit = hi;
      this.geometry.setDrawRange(0, this.activeLimit);
    }
    for (let i = 0; i < target; i++) {
      if (this.dormant[i]) {
        this.resetParticle(i, firstInit ? this.random() * 4.8 : this.random() * 1.2);
      }
    }
    this.geometry.attributes.position.needsUpdate = true;
    this.geometry.attributes.particleVelocity.needsUpdate = true;
    this.geometry.attributes.particleSize.needsUpdate = true;
    this.geometry.attributes.particleOpacity.needsUpdate = true;
    this.geometry.attributes.particleErode.needsUpdate = true;
  }

  // Backward-compatible fixed density setter.
  setSmokeDensity(val) {
    if (!Number.isFinite(val)) return;
    this.setSmokeDensityRange(val, val);
  }

  // Signed strength of the shared random XZ gust, in scene units per second.
  setWindStrength(val) {
    if (Number.isFinite(val)) {
      this.windStrength = THREE.MathUtils.clamp(val, -3, 3);
      this.updateCombustion();
    }
  }

  // Pass the ember's world position; existing smoke remains where it was emitted.
  updateEmitterPosition(pos) {
    if (!isFiniteVec3(pos)) return;
    this.emitterPosition.copy(pos);
  }

  dispose() {
    this.points.removeFromParent();
    this.geometry.dispose();
    this.material.dispose();
    this.noiseTexture.dispose();
  }
}
