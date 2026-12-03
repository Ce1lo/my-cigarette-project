import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

import { DragControls } from 'three/addons/controls/DragControls.js';
import { GUI } from 'lil-gui';

import { CIGARETTE, createCigarette, setGlowIntensity } from './cigarette.js';
import { SmokeSystem } from './smoke.js?v=ash1';
import { SparkSystem } from './sparks.js?v=ash1';
import { AshSystem } from './ash.js?v=ash1';
import { CONFIG } from './config.js';

const SETTINGS_SCHEMA = {
    glowIntensity: { min: 0, max: 5, integer: false },
    oxygenLevel: { min: 0, max: 2, integer: false },
    smokeDensityMin: { min: 0, max: 2000, integer: true },
    smokeDensityMax: { min: 0, max: 2000, integer: true },
    smokeRadiusMin: { min: 0.05, max: 2.00, integer: false },
    smokeRadiusMax: { min: 0.05, max: 2.00, integer: false },
    smokeOpacityMin: { min: 0.05, max: 2.00, integer: false },
    smokeOpacityMax: { min: 0.05, max: 2.00, integer: false },
    smokeSpacingMin: { min: 0, max: 0.60, integer: false },
    smokeSpacingMax: { min: 0, max: 0.60, integer: false },
    windStrength: { min: 0, max: 2, integer: false },
    windChangeMin: { min: 1, max: 30, integer: false },
    windChangeMax: { min: 1, max: 30, integer: false },
    windDirectionDeg: { min: 0, max: 360, integer: false },
    windSpreadDeg: { min: 0, max: 180, integer: false },
};

const RANGE_PAIRS = [
    ['smokeDensityMin', 'smokeDensityMax'],
    ['smokeRadiusMin', 'smokeRadiusMax'],
    ['smokeOpacityMin', 'smokeOpacityMax'],
    ['smokeSpacingMin', 'smokeSpacingMax'],
    ['windChangeMin', 'windChangeMax'],
];

function normalizeSettings(raw, fallback) {
    const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    const out = {
        enableMovement: typeof src.enableMovement === 'boolean'
            ? src.enableMovement
            : Boolean(fallback.enableMovement),
    };
    for (const [key, spec] of Object.entries(SETTINGS_SCHEMA)) {
        const candidate = typeof src[key] === 'number' && Number.isFinite(src[key])
            ? src[key]
            : fallback[key];
        const clamped = THREE.MathUtils.clamp(Number(candidate) || 0, spec.min, spec.max);
        out[key] = spec.integer ? Math.round(clamped) : Math.round(clamped * 10000) / 10000;
    }
    for (const [minKey, maxKey] of RANGE_PAIRS) {
        if (out[minKey] > out[maxKey]) {
            const tmp = out[minKey];
            out[minKey] = out[maxKey];
            out[maxKey] = tmp;
        }
    }
    if (out.windDirectionDeg >= 360) out.windDirectionDeg = 0;
    return out;
}

async function loadSavedSettings() {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 2000);
    try {
        const response = await fetch('./smoke-settings.json', {
            cache: 'no-store',
            signal: controller.signal,
        });
        if (response.status === 404) return null;
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const data = await response.json();
        const normalized = normalizeSettings(data, CONFIG);
        Object.assign(CONFIG, normalized, { smokeDensity: normalized.smokeDensityMax });
        return normalized;
    } catch (error) {
        console.warn('Không tải được smoke-settings.json, dùng CONFIG mặc định:', error);
        return null;
    } finally {
        clearTimeout(timeoutId);
    }
}

await loadSavedSettings();

// KHỞI TẠO SCENE, CAMERA, RENDERER
const container = document.getElementById('canvas-container');
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x0a0a0a);

const camera = new THREE.PerspectiveCamera(
    60, 
    window.innerWidth / window.innerHeight, 
    0.1, 
    1000
);
camera.position.set(9.75, 5.85, 15.6);

const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.shadowMap.enabled = true;
container.appendChild(renderer.domElement);

// ÁNH SÁNG MÔI TRƯỜNG & ORBIT CONTROLS
const ambientLight = new THREE.AmbientLight(0xffffff, 0.6);
scene.add(ambientLight);

const dirLight = new THREE.DirectionalLight(0xffffff, 0.8);
dirLight.position.set(5, 10, 7);
scene.add(dirLight);

const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.dampingFactor = 0.05;

// THÊM ĐỐI TƯỢNG TỪ TV1 VÀ TV2
const cigaretteGroup = createCigarette();
scene.add(cigaretteGroup);

const emberCap = cigaretteGroup.getObjectByName('EmberCap');
const smokeSystem = new SmokeSystem(scene);
const ashSystem = new AshSystem(scene, emberCap);
smokeSystem.attachAshSystem(ashSystem);
const sparkSystem = new SparkSystem(scene, emberCap);
sparkSystem.ready.catch(error => {
    console.error('Tia lửa beanfx:', error);
    const message = document.createElement('p');
    message.setAttribute('role', 'alert');
    message.textContent = 'Không tải được sprite tia lửa. Kiểm tra kết nối và thư mục assets/ember-spark.';
    message.style.cssText = 'position:fixed;bottom:16px;left:16px;color:white;background:#411;padding:12px;z-index:10';
    container.appendChild(message);
});
const emitterPos = new THREE.Vector3();
const windVector = new THREE.Vector3();
const colliderA = new THREE.Vector3();
const colliderB = new THREE.Vector3();

// 2. CẤU HÌNH KÉO THẢ CHUỘT (DRAG CONTROLS) CHO ĐIẾU THUỐC
let isDragging = false;

const dragControls = new DragControls([cigaretteGroup], camera, renderer.domElement);
dragControls.transformGroup = true;

dragControls.addEventListener('dragstart', () => {
    isDragging = true;
    controls.enabled = false;
    document.body.style.cursor = 'grabbing';
});

dragControls.addEventListener('dragend', () => {
    isDragging = false;
    controls.enabled = true;
    document.body.style.cursor = 'auto';
});

dragControls.addEventListener('hoveron', () => {
    if (!isDragging) document.body.style.cursor = 'grab';
});
dragControls.addEventListener('hoveroff', () => {
    if (!isDragging) document.body.style.cursor = 'auto';
});

// THIẾT LẬP BẢNG ĐIỀU KHIỂN UI (LIL-GUI)
const gui = new GUI({ title: 'ĐIỀU KHIỂN MÔ PHỎNG' });

const params = normalizeSettings(CONFIG, CONFIG);

function syncGlow() {
    const effectiveGlow = THREE.MathUtils.clamp(
        params.glowIntensity * smokeSystem.getHeatFactor(),
        0,
        3,
    );
    setGlowIntensity(cigaretteGroup, effectiveGlow);
}

syncGlow();

function refreshGui() {
    gui.controllersRecursive().forEach(c => c.updateDisplay());
}

function applySettings(values) {
    const canonical = normalizeSettings(values, CONFIG);
    Object.assign(CONFIG, canonical, { smokeDensity: canonical.smokeDensityMax });
    Object.assign(params, canonical);
    smokeSystem.setOxygenLevel(canonical.oxygenLevel);
    smokeSystem.setWindDirectionRange(canonical.windDirectionDeg, canonical.windSpreadDeg);
    smokeSystem.setWindChangeTiming(canonical.windChangeMin, canonical.windChangeMax);
    smokeSystem.setWindStrength(canonical.windStrength);
    smokeSystem.setSmokeRadiusRange(canonical.smokeRadiusMin, canonical.smokeRadiusMax);
    smokeSystem.setSmokeOpacityRange(canonical.smokeOpacityMin, canonical.smokeOpacityMax);
    smokeSystem.setSmokeSpacingRange(canonical.smokeSpacingMin, canonical.smokeSpacingMax);
    smokeSystem.setSmokeDensityRange(canonical.smokeDensityMin, canonical.smokeDensityMax);
    syncGlow();
    refreshGui();
    return canonical;
}

function addRangeRow(folder, label, obj, minKey, maxKey, lo, hi, step, onChange) {
    const row = document.createElement('div');
    row.className = 'range-row';
    const nameEl = document.createElement('div');
    nameEl.className = 'name';
    nameEl.textContent = label;
    nameEl.title = label;
    const pair = document.createElement('div');
    pair.className = 'range-pair';
    row.append(nameEl, pair);
    folder.$children.appendChild(row);

    const minCtrl = folder.add(obj, minKey, lo, hi, step).name('Min').onChange(onChange);
    const maxCtrl = folder.add(obj, maxKey, lo, hi, step).name('Max').onChange(onChange);
    pair.append(minCtrl.domElement, maxCtrl.domElement);
    return [minCtrl, maxCtrl];
}

const cigFolder = gui.addFolder('Điếu thuốc');
cigFolder.add(params, 'glowIntensity', 0, 5, 0.1)
   .name('Độ sáng Than')
   .onChange(() => syncGlow());
cigFolder.add(params, 'oxygenLevel', 0, 2, 0.05)
   .name('Mức Oxy (O₂)')
   .onChange(val => {
       smokeSystem.setOxygenLevel(val);
       syncGlow();
   });
cigFolder.add(params, 'enableMovement').name('Thuốc đung đưa');
const cigActions = {
    flickAsh: () => smokeSystem.triggerAshFall(),
    resetCigarette: () => {
        cigaretteGroup.resetCigarette?.();
        smokeSystem.reset();
        sparkSystem.reset();
        ashSystem.reset();
        syncGlow();
    },
};
cigFolder.add(cigActions, 'flickAsh').name('Gạt tàn');
cigFolder.add(cigActions, 'resetCigarette').name('Châm điếu mới');

const smokeFolder = gui.addFolder('Hệ thống Khói');
const updateDensityRange = () => smokeSystem.setSmokeDensityRange(params.smokeDensityMin, params.smokeDensityMax);
addRangeRow(smokeFolder, 'Mật độ', params, 'smokeDensityMin', 'smokeDensityMax', 0, 2000, 10, updateDensityRange);

const updateRadiusRange = () => smokeSystem.setSmokeRadiusRange(params.smokeRadiusMin, params.smokeRadiusMax);
addRangeRow(smokeFolder, 'Bán kính', params, 'smokeRadiusMin', 'smokeRadiusMax', 0.05, 2.00, 0.01, updateRadiusRange);

const updateOpacityRange = () => smokeSystem.setSmokeOpacityRange(params.smokeOpacityMin, params.smokeOpacityMax);
addRangeRow(smokeFolder, 'Độ mờ', params, 'smokeOpacityMin', 'smokeOpacityMax', 0.05, 2.00, 0.05, updateOpacityRange);

const updateSpacingRange = () => smokeSystem.setSmokeSpacingRange(params.smokeSpacingMin, params.smokeSpacingMax);
addRangeRow(smokeFolder, 'Khoảng cách', params, 'smokeSpacingMin', 'smokeSpacingMax', 0, 0.60, 0.01, updateSpacingRange);

const windFolder = gui.addFolder('Gió');
windFolder.add(params, 'windStrength', 0, 2, 0.05)
   .name('Sức gió')
   .onChange(val => smokeSystem.setWindStrength(val));
const updateWindDir = () => {
    if (params.windDirectionDeg >= 360) params.windDirectionDeg = 0;
    smokeSystem.setWindDirectionRange(params.windDirectionDeg, params.windSpreadDeg);
};
const windDirCtrl = windFolder.add(params, 'windDirectionDeg', 0, 360, 5)
   .name('Hướng thổi (°)')
   .onChange(updateWindDir);
windDirCtrl.domElement.title = 'Hướng gió thổi TỚI (world XZ): 0°=+X (ra xa than), 90°=+Z, 180°=-X (vào mặt than), 270°=-Z';
const windSpreadCtrl = windFolder.add(params, 'windSpreadDeg', 0, 180, 5)
   .name('Độ lệch (°)')
   .onChange(updateWindDir);
windSpreadCtrl.domElement.title = '0° = hướng cố định, 15-45° = hướng chủ đạo, 180° = ngẫu nhiên toàn vòng 360°';
const updateWindTiming = () => smokeSystem.setWindChangeTiming(params.windChangeMin, params.windChangeMax);
addRangeRow(windFolder, 'Đổi hướng (s)', params, 'windChangeMin', 'windChangeMax', 1, 30, 0.5, updateWindTiming);

function downloadSettingsJson(snapshot) {
    const blob = new Blob([JSON.stringify(snapshot, null, 2) + '\n'], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'smoke-settings.json';
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

let isSaving = false;
let resetLabelTimer = null;
let saveController = null;
const presetActions = {
    async saveJson() {
        if (isSaving || !saveController) return;
        isSaving = true;
        clearTimeout(resetLabelTimer);
        saveController.disable(true);
        saveController.name('Đang lưu...');
        const canonical = applySettings(params);
        try {
            const res = await fetch('./api/save-settings', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(canonical, null, 2),
            });
            if (res.ok) {
                saveController.name('Đã lưu smoke-settings.json ✓');
                resetLabelTimer = setTimeout(() => saveController.name('Lưu JSON'), 2000);
                return;
            }
            if (res.status === 404 || res.status === 405 || res.status === 501) {
                downloadSettingsJson(canonical);
                saveController.name('Đã tải file JSON ↓');
                resetLabelTimer = setTimeout(() => saveController.name('Lưu JSON'), 2500);
                return;
            }
            const detail = await res.text().catch(() => '');
            console.error('Lỗi lưu smoke-settings.json:', res.status, detail);
            saveController.name('Lỗi lưu JSON!');
            resetLabelTimer = setTimeout(() => saveController.name('Lưu JSON'), 2500);
        } catch (error) {
            console.warn('Server không hỗ trợ lưu trực tiếp, tải xuống file JSON:', error);
            downloadSettingsJson(canonical);
            saveController.name('Đã tải file JSON ↓');
            resetLabelTimer = setTimeout(() => saveController.name('Lưu JSON'), 2500);
        } finally {
            isSaving = false;
            saveController.disable(false);
        }
    }
};
saveController = gui.add(presetActions, 'saveJson').name('Lưu JSON');

// ANIMATION LOOP
const timer = new THREE.Timer();
timer.connect(document);

function animate(timestamp) {
    requestAnimationFrame(animate);

    timer.update(timestamp);
    const deltaTime = timer.getDelta();
    const elapsedTime = timer.getElapsed();

    if (params.enableMovement && !isDragging) {
        cigaretteGroup.position.x = Math.sin(elapsedTime * 0.8) * 0.5;
        cigaretteGroup.position.y = Math.cos(elapsedTime * 0.6) * 0.3;
        cigaretteGroup.position.z = Math.sin(elapsedTime * 0.5) * 0.2;
    }

    if (cigaretteGroup.update) {
        cigaretteGroup.update(deltaTime);
    }
    cigaretteGroup.updateMatrixWorld();
    if (cigaretteGroup.getTipWorldPosition) {
        cigaretteGroup.getTipWorldPosition(emitterPos);
    } else {
        cigaretteGroup.getWorldPosition(emitterPos);
    }
    if (Number.isFinite(cigaretteGroup.burnProgress)) {
        smokeSystem.setBurnProgress(cigaretteGroup.burnProgress);
        sparkSystem.setBurnProgress(cigaretteGroup.burnProgress);
        ashSystem.setBurnProgress(cigaretteGroup.burnProgress);
    }
    syncGlow();

    colliderA.set(-CIGARETTE.radius, 0, 0).applyMatrix4(cigaretteGroup.matrixWorld);
    colliderB.set(-(CIGARETTE.totalLength - CIGARETTE.radius), 0, 0).applyMatrix4(cigaretteGroup.matrixWorld);
    smokeSystem.setColliderCapsule(colliderA, colliderB, CIGARETTE.radius);

    smokeSystem.updateEmitterPosition(emitterPos);
    smokeSystem.update(deltaTime);
    smokeSystem.getWindVector(windVector);
    const heatFactor = smokeSystem.getHeatFactor();
    sparkSystem.setHeatFactor(heatFactor);
    sparkSystem.updateEmitterPosition(emitterPos);
    sparkSystem.update(deltaTime, windVector);
    ashSystem.setHeatFactor(heatFactor);
    ashSystem.updateEmitterPosition(emitterPos);
    ashSystem.update(deltaTime, windVector);

    controls.update();
    renderer.render(scene, camera);
}

animate();

window.addEventListener('pagehide', event => {
    if (event.persisted) return;
    timer.dispose();
    smokeSystem.dispose();
    sparkSystem.dispose();
    ashSystem.dispose();
    dragControls.dispose();
    controls.dispose();
    gui.destroy();
    renderer.dispose();
});

// XỬ LÝ RESIZE CỬA SỔ
window.addEventListener('resize', () => {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
});
