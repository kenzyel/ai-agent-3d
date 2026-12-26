import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { VRM, VRMLoaderPlugin, VRMUtils } from '@pixiv/three-vrm';
import {
  createVRMAnimationClip,
  type VRMAnimation,
  VRMAnimationLoaderPlugin,
} from '@pixiv/three-vrm-animation';
import { createDefaultAvatarRig, type DefaultAvatarRig } from './DefaultAvatar3D';
import { MIXAMO_IDLE_CLIPS, type MixamoIdleClipDef } from './MixamoIdleCatalog';
import type {
  AiState,
  CursorTelemetry,
  PerformanceMode,
  SpeechEmotion,
  VrmaAsset,
  VrmaLibrary,
  VrmAsset,
  WindowCategory,
} from '../types/overlay';

interface Character3DProps {
  vrmAsset: VrmAsset | null;
  vrmaLibrary: VrmaLibrary;
  avatarScale: number;
  idleAnimationEnabled?: boolean;
  idlePoseMode?: number;
  disabledIdleKeys?: string[];
  aiState: AiState;
  speechEmotion?: SpeechEmotion;
  performanceMode: PerformanceMode;
  activeWindowCategory?: WindowCategory;
  visionActive?: boolean;
  cursorTelemetryRef: React.MutableRefObject<CursorTelemetry>;
  onFpsUpdate?: (fps: number) => void;
  onAvatarPixelHitChange?: (hit: boolean) => void;
  onZoomWheel?: (direction: 1 | -1) => void;
  onResetZoom?: () => void;
  onAvatarStatusChange?: (status: {
    usingPlaceholder: boolean;
    label: string;
    error?: string;
  }) => void;
  onPointerDownAvatar?: () => void;
}

function frameDefaultAvatarCamera(camera: THREE.PerspectiveCamera): void {
  camera.position.set(0, 0.58, 2.38);
  camera.lookAt(0, 0.56, 0);
}

function frameObject3DToCamera(obj: THREE.Object3D, camera: THREE.PerspectiveCamera): void {
  const box = new THREE.Box3().setFromObject(obj);
  const size = new THREE.Vector3();
  const center = new THREE.Vector3();
  box.getSize(size);
  box.getCenter(center);

  obj.position.x -= center.x;
  obj.position.y -= box.min.y;
  obj.position.z -= center.z;

  const height = Math.max(size.y, 0.5);
  const targetY = height * 0.5;
  const dist = height * 2.15;
  camera.position.set(0, targetY + 0.04, dist);
  camera.lookAt(0, targetY, 0);
}

function disposePlainObject3D(obj: THREE.Object3D): void {
  obj.traverse((child) => {
    if (child instanceof THREE.Mesh) {
      child.geometry?.dispose();
      if (Array.isArray(child.material)) {
        child.material.forEach((m) => m.dispose());
      } else {
        child.material?.dispose();
      }
    }
  });
}

function frameVrmToCamera(vrm: VRM, camera: THREE.PerspectiveCamera): { height: number; baseDist: number } {
  const box = new THREE.Box3().setFromObject(vrm.scene);
  const size = new THREE.Vector3();
  const center = new THREE.Vector3();
  box.getSize(size);
  box.getCenter(center);

  vrm.scene.position.x -= center.x;
  vrm.scene.position.y -= box.min.y;
  vrm.scene.position.z -= center.z;

  const height = Math.max(size.y, 1.0);
  const targetY = height * 0.47;
  // Tight yet safe framing so shoes sit just above the underfoot bar and head/ears never clip
  const baseDist = height * 2.12;
  camera.position.set(0, targetY + 0.02, baseDist);
  camera.lookAt(0, targetY, 0);
  return { height, baseDist };
}

function isGlbBuffer(buf: ArrayBuffer): boolean {
  if (buf.byteLength < 12) return false;
  const v = new Uint8Array(buf, 0, 4);
  // Binary glTF / VRM / VRMA magic header: 'g' 'l' 'T' 'F'
  return v[0] === 0x67 && v[1] === 0x6c && v[2] === 0x54 && v[3] === 0x46;
}

async function loadVrmAnimationClip(
  loader: GLTFLoader,
  vrm: VRM,
  asset: VrmaAsset | null,
  fallbackPublicUrl: string,
): Promise<THREE.AnimationClip | null> {
  try {
    let gltf;
    if (asset?.buffer) {
      gltf = await loader.parseAsync(asset.buffer.slice(0), '');
    } else {
      if (!fallbackPublicUrl) return null;
      const res = await fetch(fallbackPublicUrl).catch(() => null);
      if (!res || !res.ok) {
        return null;
      }
      const buf = await res.arrayBuffer();
      if (!isGlbBuffer(buf)) return null;
      gltf = await loader.parseAsync(buf, '');
    }

    const vrmAnimations = gltf.userData.vrmAnimations as VRMAnimation[] | undefined;
    const firstAnim = vrmAnimations?.[0];
    if (!firstAnim) return null;

    return createVRMAnimationClip(firstAnim, vrm);
  } catch (err) {
    console.warn(`Gagal memuat animasi VRMA (${asset?.name ?? fallbackPublicUrl}):`, err);
    return null;
  }
}

export function Character3D({
  vrmAsset,
  vrmaLibrary,
  avatarScale,
  idleAnimationEnabled = true,
  idlePoseMode = 0,
  disabledIdleKeys = [],
  aiState,
  speechEmotion = 'neutral',
  performanceMode,
  activeWindowCategory = 'other',
  visionActive = false,
  cursorTelemetryRef,
  onFpsUpdate,
  onAvatarPixelHitChange,
  onZoomWheel,
  onResetZoom,
  onAvatarStatusChange,
  onPointerDownAvatar,
}: Character3DProps) {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const sceneRef = useRef<THREE.Scene | null>(null);
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const vrmRef = useRef<VRM | null>(null);
  const glbGroupRef = useRef<THREE.Group | null>(null);
  const glbBounceVelRef = useRef<number>(0);
  const glbBouncePosRef = useRef<number>(0);
  const mixerRef = useRef<THREE.AnimationMixer | null>(null);
  const idleActionRef = useRef<THREE.AnimationAction | null>(null);
  const idlePlaylistRef = useRef<Map<number, { def: MixamoIdleClipDef; action: THREE.AnimationAction }>>(
    new Map(),
  );
  const idleStateRef = useRef<{
    currentId: number;
    timer: number;
    duration: number;
    bag: number[];
    baseY: number;
    smoothFloatY: number;
  }>({
    currentId: 1,
    timer: 0,
    duration: 5.5,
    bag: [],
    baseY: 0,
    smoothFloatY: 0,
  });
  const thinkingActionRef = useRef<THREE.AnimationAction | null>(null);
  const talkingActionRef = useRef<THREE.AnimationAction | null>(null);
  const activeActionRef = useRef<THREE.AnimationAction | null>(null);
  const defaultAvatarRef = useRef<DefaultAvatarRig | null>(null);
  const idleAnimEnabledRef = useRef<boolean>(idleAnimationEnabled);
  const idlePoseModeRef = useRef<number>(idlePoseMode);
  const disabledIdleKeysRef = useRef<Set<string>>(new Set(disabledIdleKeys));
  const onFpsUpdateRef = useRef(onFpsUpdate);
  const onPixelHitRef = useRef(onAvatarPixelHitChange);
  const vrmBaseCamDistRef = useRef<number>(3.4);
  const vrmCamTargetYRef = useRef<number>(0.7);
  const lookAtTargetRef = useRef<THREE.Object3D>(new THREE.Object3D());
  const aiStateRef = useRef<AiState>(aiState);
  const speechEmotionRef = useRef<SpeechEmotion>(speechEmotion);
  const perfModeRef = useRef<PerformanceMode>(performanceMode);
  const windowCategoryRef = useRef<WindowCategory>(activeWindowCategory);
  const visionActiveRef = useRef<boolean>(visionActive);
  const avatarScaleRef = useRef<number>(avatarScale);
  // Full 360-degree horizontal + vertical pitch + scroll zoom orbit controls
  const turntableRootRef = useRef<THREE.Group>(new THREE.Group());
  const targetYaw360Ref = useRef<number>(0);
  const currentYaw360Ref = useRef<number>(0);
  const targetPitchRef = useRef<number>(0);
  const currentPitchRef = useRef<number>(0);
  const targetZoomRef = useRef<number>(1.0);
  const currentZoomRef = useRef<number>(1.0);
  const rotatingDragRef = useRef<{ active: boolean; lastX: number; lastY: number }>({
    active: false,
    lastX: 0,
    lastY: 0,
  });
  const touchStateRef = useRef<{
    mode: 'none' | 'orbit' | 'move' | 'pinch';
    lastX: number;
    lastY: number;
    lastMidX: number;
    lastMidY: number;
    lastPinchDist: number;
    lastTapAt: number;
  }>({
    mode: 'none',
    lastX: 0,
    lastY: 0,
    lastMidX: 0,
    lastMidY: 0,
    lastPinchDist: 0,
    lastTapAt: 0,
  });

  const [vrmVersion, setVrmVersion] = useState(0);

  aiStateRef.current = aiState;
  speechEmotionRef.current = speechEmotion;
  perfModeRef.current = performanceMode;
  windowCategoryRef.current = activeWindowCategory;
  visionActiveRef.current = visionActive;
  avatarScaleRef.current = avatarScale;
  idleAnimEnabledRef.current = idleAnimationEnabled;
  idlePoseModeRef.current = idlePoseMode;
  disabledIdleKeysRef.current = new Set(disabledIdleKeys);
  onFpsUpdateRef.current = onFpsUpdate;
  onPixelHitRef.current = onAvatarPixelHitChange;

  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    const width = container.clientWidth || 176;
    const height = container.clientHeight || 248;

    const scene = new THREE.Scene();
    sceneRef.current = scene;

    const camera = new THREE.PerspectiveCamera(32, width / height, 0.1, 20);
    frameDefaultAvatarCamera(camera);
    cameraRef.current = camera;

    const renderer = new THREE.WebGLRenderer({
      alpha: true,
      antialias: true,
      powerPreference: 'low-power',
    });
    const isAndroid = typeof navigator !== 'undefined' && /android/i.test(navigator.userAgent);
    renderer.setClearColor(0x000000, 0);
    // Cap pixelRatio at 1.5 on Android to cut GPU fill-rate ~60% and prevent phone overheating
    renderer.setPixelRatio(
      isAndroid ? Math.min(window.devicePixelRatio, 1.5) : Math.min(window.devicePixelRatio, 2),
    );
    renderer.setSize(width, height);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.domElement.style.display = 'block';
    renderer.domElement.style.width = '100%';
    renderer.domElement.style.height = '100%';
    container.appendChild(renderer.domElement);

    // Soft, warm anime studio lighting (warm peach bounce + gentle front face fill so bangs never cast creepy dark shadows)
    const hemiLight = new THREE.HemisphereLight(0xfffaf5, 0xc7a898, 1.75);
    scene.add(hemiLight);

    const keyLight = new THREE.DirectionalLight(0xfff8f0, 1.15);
    keyLight.position.set(1.1, 2.0, 2.6);
    scene.add(keyLight);

    const faceFillLight = new THREE.DirectionalLight(0xfff3e6, 0.72);
    faceFillLight.position.set(-0.4, 0.65, 3.0);
    scene.add(faceFillLight);

    const rimLight = new THREE.DirectionalLight(0xffe4c4, 0.45);
    rimLight.position.set(-1.5, 1.6, -1.5);
    scene.add(rimLight);

    const lookAtTarget = lookAtTargetRef.current;
    lookAtTarget.position.set(0, 1.25, 1.5);
    scene.add(lookAtTarget);

    // Turntable group holds all avatars so right-click drag spins any avatar 360 degrees
    const turntable = turntableRootRef.current;
    turntable.rotation.set(0, 0, 0);
    scene.add(turntable);

    const defaultAvatar = createDefaultAvatarRig();
    defaultAvatarRef.current = defaultAvatar;
    turntable.add(defaultAvatar.root);

    const resizeObserver = new ResizeObserver(() => {
      if (!container) return;
      const w = container.clientWidth || 176;
      const h = container.clientHeight || 248;
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
    });
    resizeObserver.observe(container);

    let rafId = 0;
    const clock = new THREE.Clock();
    let elapsed = 0;
    let fpsFrames = 0;
    let fpsLastSample = performance.now();
    let lastRenderedMs = 0;
    let lastInteractionMs = performance.now();
    let lastLookX = 0;
    let lastLookY = 0;
    let nextBlinkAt = 2.5 + Math.random() * 4.0;
    let blinkProgress = -1;
    let smoothAa = 0;
    let smoothOu = 0;
    const smoothLook = new THREE.Vector2(0, 0);
    const desiredLookPos = new THREE.Vector3(0, 1.3, 2.0);
    let savedChestNode: THREE.Object3D | null = null;
    const savedChestQuat = new THREE.Quaternion();
    let savedNeckNode: THREE.Object3D | null = null;
    const savedNeckQuat = new THREE.Quaternion();
    const additiveEuler = new THREE.Euler(0, 0, 0, 'YXZ');
    const additiveQuat = new THREE.Quaternion();
    const gl = renderer.getContext();
    const pixelPatch = new Uint8Array(5 * 5 * 4);
    let lastPixelHit = false;
    let lastHitCheckMs = 0;

    const animate = () => {
      rafId = requestAnimationFrame(animate);

      // Pause 100% (0 FPS) when phone screen is off, or app is hidden without floating overlay active
      const rootClasses = document.documentElement.classList;
      const isFloatingOverlay = rootClasses.contains('android-floating');
      const isScreenOff = rootClasses.contains('android-screen-off');
      if (isScreenOff || (document.hidden && !isFloatingOverlay)) {
        clock.getDelta();
        return;
      }

      const nowMs = performance.now();
      const state = aiStateRef.current;
      const telemetryNow = cursorTelemetryRef.current;
      const cursorMoved =
        Math.abs(telemetryNow.normX - lastLookX) > 0.015 ||
        Math.abs(telemetryNow.normY - lastLookY) > 0.015;
      if (cursorMoved) {
        lastLookX = telemetryNow.normX;
        lastLookY = telemetryNow.normY;
      }

      const isUserInteracting =
        state !== 'idle' ||
        perfModeRef.current === 'active' ||
        rotatingDragRef.current.active ||
        touchStateRef.current.mode !== 'none' ||
        cursorMoved ||
        Math.abs(targetYaw360Ref.current - currentYaw360Ref.current) > 0.004 ||
        Math.abs(targetPitchRef.current - currentPitchRef.current) > 0.004 ||
        Math.abs(targetZoomRef.current - currentZoomRef.current) > 0.004;

      if (isUserInteracting) {
        lastInteractionMs = nowMs;
      }

      // Adaptive FPS governor (1-144 FPS):
      // - Active / interacting: up to 144 FPS on desktop, capped at 60 FPS on Android (cool & battery-friendly)
      // - Blinking: 30 FPS so blink stays smooth
      // - Playing custom VRMA idle: 30 FPS desktop / 24 FPS Android
      // - Resting calm with no idle clip: drops to 8 FPS after 3.5s, then 1 FPS deep standby after 10s!
      const idleAgeMs = nowMs - lastInteractionMs;
      const hasActiveCustomIdle = Boolean(
        idleAnimEnabledRef.current && idlePlaylistRef.current.size > 0,
      );
      let targetFps: number;
      if (isUserInteracting || idleAgeMs < 3500) {
        targetFps = isAndroid ? 60 : 144;
      } else if (blinkProgress >= 0) {
        targetFps = 30;
      } else if (hasActiveCustomIdle) {
        targetFps = isAndroid ? 24 : 30;
      } else if (idleAgeMs < 10000) {
        targetFps = 8;
      } else {
        targetFps = 1;
      }

      const minFrameMs = targetFps >= 120 ? 0 : 1000 / targetFps;
      if (minFrameMs > 0 && nowMs - lastRenderedMs < minFrameMs) {
        // Still report accurate low FPS (e.g. 1 FPS) once per second
        const sampleElapsed = nowMs - fpsLastSample;
        if (sampleElapsed >= 1000) {
          onFpsUpdateRef.current?.(Math.max(1, Math.round((fpsFrames * 1000) / sampleElapsed)));
          fpsFrames = 0;
          fpsLastSample = nowMs;
        }
        return;
      }
      lastRenderedMs = nowMs;

      const delta = Math.min(clock.getDelta(), 0.25);
      elapsed += delta;

      // Measure real live FPS every 1000ms (accurate down to 1 FPS)
      fpsFrames += 1;
      const fpsElapsedMs = nowMs - fpsLastSample;
      if (fpsElapsedMs >= 1000) {
        const liveFps = Math.max(1, Math.round((fpsFrames * 1000) / fpsElapsedMs));
        onFpsUpdateRef.current?.(liveFps);
        fpsFrames = 0;
        fpsLastSample = nowMs;
      }

      // Smooth 360-degree horizontal + vertical pitch + zoom orbit interpolation
      const orbitAlpha = Math.min(1, delta * 12);
      currentYaw360Ref.current += (targetYaw360Ref.current - currentYaw360Ref.current) * orbitAlpha;
      currentPitchRef.current += (targetPitchRef.current - currentPitchRef.current) * orbitAlpha;
      currentZoomRef.current += (targetZoomRef.current - currentZoomRef.current) * orbitAlpha;
      turntableRootRef.current.rotation.y = currentYaw360Ref.current;

      if (vrmRef.current) {
        const dist = vrmBaseCamDistRef.current * currentZoomRef.current;
        const targetY = vrmCamTargetYRef.current;
        const pitch = currentPitchRef.current;
        camera.position.set(
          0,
          targetY + 0.04 + Math.sin(pitch) * dist,
          Math.cos(pitch) * dist,
        );
        camera.lookAt(0, targetY, 0);
      }

      const telemetry = cursorTelemetryRef.current;
      const lerpAlpha = Math.min(1, delta * 8);
      smoothLook.x += (telemetry.normX - smoothLook.x) * lerpAlpha;
      smoothLook.y += (telemetry.normY - smoothLook.y) * lerpAlpha;

      // Natural asymmetric random auto-blink every 2.5–6.5 seconds
      let blinkWeight = 0;
      if (blinkProgress < 0 && elapsed >= nextBlinkAt) {
        blinkProgress = 0;
      }
      if (blinkProgress >= 0) {
        blinkProgress += delta * 6.5;
        if (blinkProgress >= 1) {
          blinkProgress = -1;
          nextBlinkAt = elapsed + 2.5 + Math.random() * 4.0;
        } else {
          blinkWeight =
            blinkProgress < 0.35
              ? Math.sin((blinkProgress / 0.35) * (Math.PI / 2))
              : Math.cos(((blinkProgress - 0.35) / 0.65) * (Math.PI / 2));
        }
      }

      // Procedural lip-sync weights (`aa` / `ou`) when talking
      const targetAa =
        state === 'talking'
          ? 0.22 +
            0.52 * Math.abs(Math.sin(elapsed * 12.2)) * (0.55 + 0.45 * Math.sin(elapsed * 4.7))
          : 0;
      const targetOu =
        state === 'talking'
          ? 0.12 +
            0.34 * Math.abs(Math.cos(elapsed * 8.6)) * (0.5 + 0.5 * Math.cos(elapsed * 3.1))
          : 0;
      const lipAlpha = Math.min(1, delta * 16);
      smoothAa += (targetAa - smoothAa) * lipAlpha;
      smoothOu += (targetOu - smoothOu) * lipAlpha;

      const breath = Math.sin(elapsed * 1.9);
      const thinkTilt = state === 'thinking' ? Math.sin(elapsed * 2.4) * 0.09 : 0;
      const talkNod = state === 'talking' ? Math.sin(elapsed * 5.2) * 0.035 : 0;

      const currentVrm = vrmRef.current;

      if (currentVrm) {
        // Select & smoothly crossfade real Mixamo VRMA motion-capture clips
        const mixer = mixerRef.current;
        const playlist = idlePlaylistRef.current;
        const idleSt = idleStateRef.current;
        const pinnedId = idlePoseModeRef.current;

        let activeIdleEntry = playlist.get(idleSt.currentId) ?? playlist.get(1);

        if (state === 'idle' && playlist.size > 0) {
          const disabledSet = disabledIdleKeysRef.current;
          const enabledEntries = Array.from(playlist.entries()).filter(
            ([, entry]) => !disabledSet.has(entry.def.key),
          );

          if (!idleAnimEnabledRef.current || enabledEntries.length === 0) {
            // Idle motion disabled (or all individual clips off): stay calmly on Breathing Idle (01)
            idleSt.currentId = 1;
            idleSt.timer = 0;
          } else if (
            pinnedId >= 1 &&
            playlist.has(pinnedId) &&
            !disabledSet.has(playlist.get(pinnedId)!.def.key)
          ) {
            if (idleSt.currentId !== pinnedId) {
              idleSt.currentId = pinnedId;
              idleSt.timer = 0;
            }
          } else {
            const currentStillEnabled = enabledEntries.some(([id]) => id === idleSt.currentId);
            idleSt.timer += delta;
            if (!currentStillEnabled || (enabledEntries.length > 1 && idleSt.timer >= idleSt.duration)) {
              const enabledIds = enabledEntries.map(([id]) => id);
              idleSt.bag = idleSt.bag.filter((id) => enabledIds.includes(id));
              if (idleSt.bag.length === 0) {
                const pool =
                  enabledIds.length > 1
                    ? enabledIds.filter((id) => id !== idleSt.currentId)
                    : enabledIds;
                for (let i = pool.length - 1; i > 0; i--) {
                  const j = Math.floor(Math.random() * (i + 1));
                  [pool[i], pool[j]] = [pool[j], pool[i]];
                }
                idleSt.bag = pool;
              }
              const nextId = idleSt.bag.pop() ?? enabledIds[0] ?? 1;
              const nextEntry = playlist.get(nextId);
              idleSt.currentId = nextId;
              idleSt.timer = 0;
              const minS = nextEntry?.def.minSec ?? 5.5;
              const maxS = nextEntry?.def.maxSec ?? 8.5;
              idleSt.duration = minS + Math.random() * (maxS - minS);
            }
          }
          activeIdleEntry = playlist.get(idleSt.currentId) ?? playlist.get(1);
        }

        const desiredAction =
          state === 'talking'
            ? talkingActionRef.current ?? idleActionRef.current
            : state === 'thinking'
              ? thinkingActionRef.current ?? idleActionRef.current
              : activeIdleEntry?.action ?? idleActionRef.current;

        if (desiredAction && desiredAction !== activeActionRef.current) {
          const prev = activeActionRef.current;
          const fadeSec = state === 'idle' ? 0.8 : 0.45;
          const speed = state === 'idle' ? 0.92 : 1.0;
          desiredAction.reset().setEffectiveTimeScale(speed).setEffectiveWeight(1).play();
          if (prev) {
            prev.crossFadeTo(desiredAction, fadeSec, true);
          }
          activeActionRef.current = desiredAction;
        } else if (!desiredAction && activeActionRef.current) {
          activeActionRef.current.fadeOut(0.4);
          activeActionRef.current = null;
        }

        // Restore pre-additive bone quaternions before mixer.update so additive offsets NEVER accumulate across frames
        if (savedChestNode) {
          savedChestNode.quaternion.copy(savedChestQuat);
          savedChestNode = null;
        }
        if (savedNeckNode) {
          savedNeckNode.quaternion.copy(savedNeckQuat);
          savedNeckNode = null;
        }

        const hasVrmaClip = Boolean(mixer && activeActionRef.current);
        if (mixer && hasVrmaClip) {
          mixer.update(delta);
        } else {
          // Calm natural relaxed standing pose (VRM 1.0 normalized: -Z lowers left arm, +Z lowers right arm)
          const lArm = currentVrm.humanoid?.getNormalizedBoneNode('leftUpperArm');
          const rArm = currentVrm.humanoid?.getNormalizedBoneNode('rightUpperArm');
          if (lArm) lArm.rotation.set(0.04, 0, -0.95 - breath * 0.02);
          if (rArm) rArm.rotation.set(0.04, 0, 0.95 + breath * 0.02);
        }

        // Gentle mid-air float lift ONLY when clip requests extra floatLift
        const targetFloatY =
          state === 'idle' && activeIdleEntry?.def.floatLift
            ? activeIdleEntry.def.floatLift + Math.sin(elapsed * 2.2) * 0.04
            : 0;
        idleSt.smoothFloatY += (targetFloatY - idleSt.smoothFloatY) * Math.min(1, delta * 3.5);
        currentVrm.scene.position.y = idleSt.baseY + idleSt.smoothFloatY;

        // Smooth non-accumulating additive cursor head tracking & subtle breathing on top of VRMA
        const chest =
          currentVrm.humanoid?.getNormalizedBoneNode('chest') ??
          currentVrm.humanoid?.getNormalizedBoneNode('spine');
        if (chest) {
          savedChestNode = chest;
          savedChestQuat.copy(chest.quaternion);
          const addBreath = breath * (hasVrmaClip ? 0.012 : 0.028) + (state === 'listening' ? 0.045 : 0);
          additiveEuler.set(addBreath, 0, 0, 'YXZ');
          additiveQuat.setFromEuler(additiveEuler);
          chest.quaternion.multiply(additiveQuat);
        }

        const neck =
          currentVrm.humanoid?.getNormalizedBoneNode('neck') ??
          currentVrm.humanoid?.getNormalizedBoneNode('head');
        if (neck) {
          savedNeckNode = neck;
          savedNeckQuat.copy(neck.quaternion);
          const addYaw = THREE.MathUtils.clamp(smoothLook.x * 0.22, -0.34, 0.34) * (hasVrmaClip ? 0.6 : 1);
          const addPitch = THREE.MathUtils.clamp(smoothLook.y * 0.13 + talkNod, -0.2, 0.2) * (hasVrmaClip ? 0.6 : 1);
          const addRoll = thinkTilt * (hasVrmaClip ? 0.6 : 1);
          additiveEuler.set(addPitch, addYaw, addRoll, 'YXZ');
          additiveQuat.setFromEuler(additiveEuler);
          neck.quaternion.multiply(additiveQuat);
        }

        // Smooth eye & head tracking toward global cursor
        desiredLookPos.set(smoothLook.x * 1.2, 1.3 - smoothLook.y * 0.7, 2.0);
        lookAtTarget.position.lerp(desiredLookPos, Math.min(1, delta * 5.0));

        // Natural auto-blink and talking lip-sync only (no manual expression overlays)
        const exprMgr = currentVrm.expressionManager;
        if (exprMgr) {
          const eeVal = state === 'talking' ? Math.max(0, Math.sin(elapsed * 10.4) * 0.35) : 0;
          const ihVal = state === 'talking' ? Math.max(0, Math.cos(elapsed * 13.8) * 0.28) : 0;
          const ohVal = state === 'talking' ? Math.max(0, Math.sin(elapsed * 7.2 + 1.1) * 0.36) : 0;

          exprMgr.setValue('blink', blinkWeight);
          exprMgr.setValue('aa', state === 'talking' ? smoothAa : 0);
          exprMgr.setValue('ou', state === 'talking' ? smoothOu : 0);
          exprMgr.setValue('ee', eeVal);
          exprMgr.setValue('ih', ihVal);
          exprMgr.setValue('oh', ohVal);
          const activeEmotion = state === 'talking' ? speechEmotionRef.current : 'neutral';
          exprMgr.setValue('happy', activeEmotion === 'happy' ? 0.78 : 0);
          exprMgr.setValue('sad', activeEmotion === 'sad' ? 0.78 : 0);
          exprMgr.setValue('angry', activeEmotion === 'angry' ? 0.78 : 0);
          exprMgr.setValue('surprised', activeEmotion === 'surprised' ? 0.78 : 0);
          exprMgr.setValue('relaxed', 0);
        }

        // Required for SpringBone hair & clothing physics
        currentVrm.update(delta);
      } else if (glbGroupRef.current) {
        // Smooth 60 FPS spring-damped 3D animation for unrigged PBR .glb models (e.g. Tripo3D Chibi)
        const grp = glbGroupRef.current;
        const dt = Math.min(delta, 0.05);
        const k = Math.min(1, dt * 7.5);
        const glbBreath = (Math.sin(elapsed * 1.65) + 0.2 * Math.sin(elapsed * 3.3)) * 0.5;

        const force = -glbBouncePosRef.current * 95;
        glbBounceVelRef.current = (glbBounceVelRef.current + force * dt) * Math.exp(-11 * dt);
        glbBouncePosRef.current += glbBounceVelRef.current * dt;

        const talkBob = state === 'talking' ? smoothAa * 0.025 : 0;
        const targetRotY = THREE.MathUtils.clamp(smoothLook.x * 0.42, -0.58, 0.58);
        const targetRotX = THREE.MathUtils.clamp(
          smoothLook.y * 0.2 +
            (state === 'listening' ? 0.08 : 0) +
            (state === 'talking' ? Math.sin(elapsed * 5.0) * 0.04 : 0),
          -0.25,
          0.25,
        );
        const targetRotZ =
          state === 'thinking'
            ? 0.08 + Math.sin(elapsed * 1.8) * 0.03
            : state === 'talking'
              ? Math.sin(elapsed * 3.2) * 0.045
              : Math.sin(elapsed * 0.9) * 0.02;

        grp.rotation.y += (targetRotY - grp.rotation.y) * k;
        grp.rotation.x += (targetRotX - grp.rotation.x) * k;
        grp.rotation.z += (targetRotZ - grp.rotation.z) * k;
        grp.position.y = Math.max(0, glbBouncePosRef.current) + glbBreath * 0.015 + talkBob;
        const s = 1 + glbBreath * 0.012;
        grp.scale.set(1, s, 1);
      } else if (defaultAvatarRef.current) {
        defaultAvatarRef.current.update({
          elapsed,
          delta,
          lookX: smoothLook.x,
          lookY: smoothLook.y,
          blinkWeight,
          mouthOpen: smoothAa,
          mouthRound: smoothOu,
          aiState: state,
          visionActive: visionActiveRef.current,
          windowCategory: windowCategoryRef.current,
        });
      }

      renderer.render(scene, camera);

      // Pixel-perfect silhouette hit-test: ONLY opaque pixels of the 3D avatar block clicks;
      // transparent pixels around the avatar pass clicks straight through to Windows underneath!
      if (nowMs - lastHitCheckMs >= 45) {
        lastHitCheckMs = nowMs;
        const lx = telemetry.localX;
        const ly = telemetry.localY;
        let hitNow = false;
        if (typeof lx === 'number' && typeof ly === 'number') {
          const rect = renderer.domElement.getBoundingClientRect();
          if (lx >= rect.left && lx <= rect.right && ly >= rect.top && ly <= rect.bottom) {
            const dpr = renderer.getPixelRatio();
            const cw = gl.drawingBufferWidth;
            const ch = gl.drawingBufferHeight;
            const cx = Math.floor((lx - rect.left) * dpr);
            const cy = Math.floor((rect.bottom - ly) * dpr);
            const sx = Math.max(0, Math.min(cw - 5, cx - 2));
            const sy = Math.max(0, Math.min(ch - 5, cy - 2));
            if (cw >= 5 && ch >= 5) {
              gl.readPixels(sx, sy, 5, 5, gl.RGBA, gl.UNSIGNED_BYTE, pixelPatch);
              for (let i = 3; i < pixelPatch.length; i += 4) {
                if (pixelPatch[i] >= 18) {
                  hitNow = true;
                  break;
                }
              }
            }
          }
        }
        if (hitNow !== lastPixelHit) {
          lastPixelHit = hitNow;
          onPixelHitRef.current?.(hitNow);
        }
      }
    };

    rafId = requestAnimationFrame(animate);

    return () => {
      cancelAnimationFrame(rafId);
      resizeObserver.disconnect();

      mixerRef.current?.stopAllAction();
      mixerRef.current = null;
      idleActionRef.current = null;
      thinkingActionRef.current = null;
      talkingActionRef.current = null;
      activeActionRef.current = null;

      if (vrmRef.current) {
        idlePlaylistRef.current.clear();
        turntableRootRef.current.remove(vrmRef.current.scene);
        VRMUtils.deepDispose(vrmRef.current.scene);
        vrmRef.current = null;
      }
      if (glbGroupRef.current) {
        turntableRootRef.current.remove(glbGroupRef.current);
        disposePlainObject3D(glbGroupRef.current);
        glbGroupRef.current = null;
      }
      if (defaultAvatarRef.current) {
        turntableRootRef.current.remove(defaultAvatarRef.current.root);
        defaultAvatarRef.current.dispose();
        defaultAvatarRef.current = null;
      }

      renderer.dispose();
      if (renderer.domElement.parentNode === container) {
        container.removeChild(renderer.domElement);
      }
    };
  }, [cursorTelemetryRef]);

  // Load VRM model dynamically
  useEffect(() => {
    const scene = sceneRef.current;
    const camera = cameraRef.current;
    if (!scene || !camera) return;

    let cancelled = false;

    const loader = new GLTFLoader();
    loader.register((parser) => new VRMLoaderPlugin(parser));

    const turntable = turntableRootRef.current;

    const clearGlb = () => {
      if (glbGroupRef.current) {
        turntable.remove(glbGroupRef.current);
        disposePlainObject3D(glbGroupRef.current);
        glbGroupRef.current = null;
      }
    };

    const resetToDefaultAvatar = () => {
      mixerRef.current?.stopAllAction();
      mixerRef.current = null;
      idleActionRef.current = null;
      thinkingActionRef.current = null;
      talkingActionRef.current = null;
      activeActionRef.current = null;
      clearGlb();

      if (vrmRef.current) {
        idlePlaylistRef.current.clear();
        turntable.remove(vrmRef.current.scene);
        VRMUtils.deepDispose(vrmRef.current.scene);
        vrmRef.current = null;
      }
      if (defaultAvatarRef.current) {
        defaultAvatarRef.current.root.visible = true;
      }
      frameDefaultAvatarCamera(camera);
    };

    const mountLoadedGlb = (rootObj: THREE.Object3D, label: string) => {
      if (cancelled) {
        disposePlainObject3D(rootObj);
        return;
      }

      mixerRef.current?.stopAllAction();
      mixerRef.current = null;
      idleActionRef.current = null;
      thinkingActionRef.current = null;
      talkingActionRef.current = null;
      activeActionRef.current = null;
      clearGlb();

      if (vrmRef.current) {
        turntable.remove(vrmRef.current.scene);
        VRMUtils.deepDispose(vrmRef.current.scene);
        vrmRef.current = null;
      }
      if (defaultAvatarRef.current) {
        defaultAvatarRef.current.root.visible = false;
      }

      const pivot = new THREE.Group();
      const box = new THREE.Box3().setFromObject(rootObj);
      const size = new THREE.Vector3();
      box.getSize(size);
      const scaleFactor = size.y > 0.001 ? 1.25 / size.y : 1;
      rootObj.scale.multiplyScalar(scaleFactor);

      rootObj.traverse((child) => {
        if (child instanceof THREE.Mesh && child.material instanceof THREE.MeshStandardMaterial) {
          child.material.metalness = Math.min(child.material.metalness, 0.25);
          child.material.roughness = Math.max(child.material.roughness, 0.45);
        }
      });

      pivot.add(rootObj);
      frameObject3DToCamera(rootObj, camera);
      turntable.add(pivot);
      glbGroupRef.current = pivot;

      onAvatarStatusChange?.({
        usingPlaceholder: false,
        label,
      });
    };

    const mountLoadedVrm = (vrm: VRM, label: string) => {
      if (cancelled) {
        VRMUtils.deepDispose(vrm.scene);
        return;
      }

      VRMUtils.removeUnnecessaryVertices(vrm.scene);
      VRMUtils.combineSkeletons(vrm.scene);
      VRMUtils.rotateVRM0(vrm);

      mixerRef.current?.stopAllAction();
      mixerRef.current = null;
      idleActionRef.current = null;
      thinkingActionRef.current = null;
      talkingActionRef.current = null;
      activeActionRef.current = null;
      clearGlb();

      if (vrmRef.current) {
        turntable.remove(vrmRef.current.scene);
        VRMUtils.deepDispose(vrmRef.current.scene);
        vrmRef.current = null;
      }

      if (defaultAvatarRef.current) {
        defaultAvatarRef.current.root.visible = false;
      }

      if (vrm.lookAt) {
        vrm.lookAt.target = lookAtTargetRef.current;
      }

      // Ensure smooth anime shading & warm eyelid skin tone on loaded VRM meshes
      vrm.scene.traverse((child) => {
        if (!(child instanceof THREE.Mesh)) return;
        const mats = Array.isArray(child.material) ? child.material : [child.material];
        for (const mat of mats) {
          if (!mat) continue;
          if ('flatShading' in mat && (mat as THREE.MeshStandardMaterial).flatShading) {
            (mat as THREE.MeshStandardMaterial).flatShading = false;
            mat.needsUpdate = true;
          }
          if (mat.name === 'ChibiLidSkin' && 'color' in mat && mat.color instanceof THREE.Color) {
            mat.color.setHex(0xe8c4ae);
            if ('roughness' in mat) (mat as THREE.MeshStandardMaterial).roughness = 0.94;
            if ('metalness' in mat) (mat as THREE.MeshStandardMaterial).metalness = 0.0;
          } else if ('roughness' in mat && 'metalness' in mat) {
            const std = mat as THREE.MeshStandardMaterial;
            std.roughness = Math.max(std.roughness, 0.8);
            std.metalness = Math.min(std.metalness, 0.05);
          }
        }
      });

      const { height, baseDist } = frameVrmToCamera(vrm, camera);
      vrmBaseCamDistRef.current = baseDist;
      vrmCamTargetYRef.current = height * 0.52;
      targetPitchRef.current = 0;
      targetZoomRef.current = 1.0;
      idleStateRef.current.baseY = vrm.scene.position.y;
      idleStateRef.current.smoothFloatY = 0;
      idleStateRef.current.currentId = 1;
      idleStateRef.current.timer = 0;
      idleStateRef.current.bag = [];
      turntable.add(vrm.scene);
      vrmRef.current = vrm;
      mixerRef.current = new THREE.AnimationMixer(vrm.scene);
      setVrmVersion((v) => v + 1);

      onAvatarStatusChange?.({
        usingPlaceholder: false,
        label,
      });
    };

    const load = async () => {
      try {
        if (vrmAsset?.source === 'default') {
          if (!cancelled) {
            resetToDefaultAvatar();
            onAvatarStatusChange?.({
              usingPlaceholder: true,
              label: 'Chibi AI (17 Pose)',
            });
          }
          return;
        }

        if (vrmAsset?.buffer) {
          const gltf = await loader.parseAsync(vrmAsset.buffer.slice(0), '');
          const vrm = gltf.userData.vrm as VRM | undefined;
          if (!vrm) {
            throw new Error('File tidak berisi data VRM yang valid.');
          }
          mountLoadedVrm(vrm, vrmAsset.name);
          return;
        }

        if (vrmAsset?.source === 'builtin-glb' && vrmAsset.url) {
          const res = await fetch(vrmAsset.url).catch(() => null);
          if (res && res.ok) {
            const buf = await res.arrayBuffer();
            if (isGlbBuffer(buf)) {
              const plainLoader = new GLTFLoader();
              const gltf = await plainLoader.parseAsync(buf, '');
              mountLoadedGlb(gltf.scene, vrmAsset.name);
              return;
            }
          }
        }

        if (vrmAsset?.source === 'builtin-url' && vrmAsset.url) {
          const res = await fetch(vrmAsset.url).catch(() => null);
          if (res && res.ok) {
            const buf = await res.arrayBuffer();
            if (isGlbBuffer(buf)) {
              const gltf = await loader.parseAsync(buf, '');
              const vrm = gltf.userData.vrm as VRM | undefined;
              if (vrm) {
                mountLoadedVrm(vrm, vrmAsset.name);
                return;
              }
            }
          }
        }

        // Default fallback order: amber-chibi-girl.vrm -> amber-chibi.vrm -> default
        for (const candidate of ['/models/amber-chibi-girl.vrm', '/models/amber-chibi.vrm']) {
          const res = await fetch(candidate).catch(() => null);
          if (res && res.ok) {
            const buf = await res.arrayBuffer();
            if (isGlbBuffer(buf)) {
              const gltf = await loader.parseAsync(buf, '');
              const vrm = gltf.userData.vrm as VRM | undefined;
              if (vrm) {
                const fileName = candidate.split('/').pop() || 'amber-chibi-girl.vrm';
                mountLoadedVrm(vrm, fileName);
                return;
              }
            }
          }
        }

        if (!cancelled) {
          resetToDefaultAvatar();
          onAvatarStatusChange?.({
            usingPlaceholder: true,
            label: 'Chibi 3D',
          });
        }
      } catch (err) {
        if (!cancelled) {
          const message = err instanceof Error ? err.message : 'Gagal memuat file VRM';
          onAvatarStatusChange?.({
            usingPlaceholder: !vrmRef.current,
            label: vrmRef.current ? 'VRM Aktif' : 'Chibi Bawaan',
            error: message,
          });
        }
      }
    };

    void load();

    return () => {
      cancelled = true;
    };
  }, [vrmAsset, onAvatarStatusChange]);

  // Load `.vrma` clips via VRMAnimationLoaderPlugin whenever a VRM or VRMA library updates
  useEffect(() => {
    const vrm = vrmRef.current;
    const mixer = mixerRef.current;
    if (!vrm || !mixer) return;

    let cancelled = false;
    const animLoader = new GLTFLoader();
    animLoader.register((parser) => new VRMAnimationLoaderPlugin(parser));

    const bindAnimations = async () => {
      const customIdleAssets = vrmaLibrary.customIdles ?? [];
      const [thinkingClip, talkingClip, builtinIdleClips, customIdleClips] = await Promise.all([
        loadVrmAnimationClip(animLoader, vrm, vrmaLibrary.thinking, '/animations/thinking.vrma'),
        loadVrmAnimationClip(animLoader, vrm, vrmaLibrary.talking, '/animations/talking.vrma'),
        Promise.all(
          MIXAMO_IDLE_CLIPS.map((def) =>
            loadVrmAnimationClip(
              animLoader,
              vrm,
              def.id === 1 ? vrmaLibrary.idle : null,
              def.url,
            ),
          ),
        ),
        Promise.all(
          customIdleAssets.map((asset) => loadVrmAnimationClip(animLoader, vrm, asset, '')),
        ),
      ]);

      if (cancelled || vrmRef.current !== vrm || mixerRef.current !== mixer) {
        return;
      }

      mixer.stopAllAction();
      idleActionRef.current = null;
      idlePlaylistRef.current.clear();
      thinkingActionRef.current = null;
      talkingActionRef.current = null;
      activeActionRef.current = null;

      MIXAMO_IDLE_CLIPS.forEach((def, idx) => {
        const clip = builtinIdleClips[idx];
        if (!clip) return;
        const action = mixer.clipAction(clip);
        action.setLoop(THREE.LoopRepeat, Infinity);
        idlePlaylistRef.current.set(def.id, { def, action });
        if (def.id === 1) {
          idleActionRef.current = action;
        }
      });

      customIdleAssets.forEach((asset, idx) => {
        const clip = customIdleClips[idx];
        if (!clip) return;
        const id = MIXAMO_IDLE_CLIPS.length + 1 + idx;
        const action = mixer.clipAction(clip);
        action.setLoop(THREE.LoopRepeat, Infinity);
        idlePlaylistRef.current.set(id, {
          def: {
            id,
            key: `custom:${asset.path ?? asset.name}`,
            label: asset.name,
            url: '',
            minSec: 5.5,
            maxSec: 8.5,
          },
          action,
        });
      });

      if (!idleActionRef.current) {
        const first = idlePlaylistRef.current.values().next().value;
        if (first) idleActionRef.current = first.action;
      }

      if (thinkingClip) {
        const action = mixer.clipAction(thinkingClip);
        action.setLoop(THREE.LoopRepeat, Infinity);
        thinkingActionRef.current = action;
      }

      if (talkingClip) {
        const action = mixer.clipAction(talkingClip);
        action.setLoop(THREE.LoopRepeat, Infinity);
        talkingActionRef.current = action;
      }

      const pinned = idlePoseModeRef.current;
      const startIdleAction =
        (pinned >= 1 ? idlePlaylistRef.current.get(pinned)?.action : null) ??
        idleActionRef.current;

      const initialAction =
        aiStateRef.current === 'talking'
          ? talkingActionRef.current ?? startIdleAction
          : aiStateRef.current === 'thinking'
            ? thinkingActionRef.current ?? startIdleAction
            : startIdleAction;
      if (initialAction) {
        initialAction.reset().play();
        activeActionRef.current = initialAction;
      }
    };

    void bindAnimations();

    return () => {
      cancelled = true;
    };
  }, [vrmVersion, vrmaLibrary]);

  const handlePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    // Right-click drag (or Shift + Left-click drag) orbits 360° horizontally AND pitches up/down!
    if (event.button === 2 || event.shiftKey) {
      event.preventDefault();
      event.stopPropagation();
      event.currentTarget.setPointerCapture(event.pointerId);
      rotatingDragRef.current = { active: true, lastX: event.clientX, lastY: event.clientY };
      return;
    }

    defaultAvatarRef.current?.triggerReaction();
    glbBounceVelRef.current = 0.48;
    onPointerDownAvatar?.();
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!rotatingDragRef.current.active) return;
    const dx = event.clientX - rotatingDragRef.current.lastX;
    const dy = event.clientY - rotatingDragRef.current.lastY;
    rotatingDragRef.current.lastX = event.clientX;
    rotatingDragRef.current.lastY = event.clientY;
    targetYaw360Ref.current += dx * 0.015;
    targetPitchRef.current = THREE.MathUtils.clamp(targetPitchRef.current + dy * 0.01, -0.58, 0.72);
  };

  const handleWheel = (event: React.WheelEvent<HTMLDivElement>) => {
    event.preventDefault();
    if (onZoomWheel) {
      // Scroll up (deltaY < 0) zooms IN (+1), scroll down zooms OUT (-1) by scaling the whole canvas+window
      onZoomWheel(event.deltaY < 0 ? 1 : -1);
      return;
    }
    const next = targetZoomRef.current + (event.deltaY > 0 ? 0.08 : -0.08);
    targetZoomRef.current = THREE.MathUtils.clamp(next, 0.5, 1.8);
  };

  const handlePointerUp = (event: React.PointerEvent<HTMLDivElement>) => {
    if (rotatingDragRef.current.active) {
      rotatingDragRef.current.active = false;
      try {
        event.currentTarget.releasePointerCapture(event.pointerId);
      } catch {
        // Ignore if not captured
      }
    }
  };

  const getAndroidOverlayBridge = () =>
    (
      window as unknown as {
        AndroidOverlay?: {
          moveOverlayBy?: (dxPx: number, dyPx: number) => void;
          resizeOverlayBy?: (scaleFactor: number) => void;
          resetOverlaySize?: () => void;
        };
      }
    ).AndroidOverlay;

  const isCompactAndroidFloating = () => {
    const cls = document.documentElement.classList;
    return (
      cls.contains('android-floating') &&
      !cls.contains('android-floating-dock') &&
      !cls.contains('android-floating-full')
    );
  };

  const isAndroidRotateMode = () =>
    document.documentElement.classList.contains('android-rotate-mode');

  const handleDoubleClick = () => {
    // Smoothly reset 360-degree rotation, vertical pitch, and zoom back to front view
    targetYaw360Ref.current = 0;
    targetPitchRef.current = 0;
    targetZoomRef.current = 1.0;
    onResetZoom?.();
    if (isCompactAndroidFloating()) {
      getAndroidOverlayBridge()?.resetOverlaySize?.();
    }
  };

  const handleTouchStart = (event: React.TouchEvent<HTMLDivElement>) => {
    const ts = touchStateRef.current;
    if (event.touches.length === 1) {
      const now = Date.now();
      if (now - ts.lastTapAt < 280) {
        ts.lastTapAt = 0;
        handleDoubleClick();
        return;
      }
      ts.lastTapAt = now;
      if (isCompactAndroidFloating() && !isAndroidRotateMode()) {
        ts.mode = 'move';
        ts.lastX = event.touches[0].screenX;
        ts.lastY = event.touches[0].screenY;
      } else {
        ts.mode = 'orbit';
        ts.lastX = event.touches[0].clientX;
        ts.lastY = event.touches[0].clientY;
      }
    } else if (event.touches.length === 2) {
      const dx = event.touches[0].clientX - event.touches[1].clientX;
      const dy = event.touches[0].clientY - event.touches[1].clientY;
      ts.mode = 'pinch';
      ts.lastPinchDist = Math.hypot(dx, dy);
      ts.lastMidX = (event.touches[0].clientX + event.touches[1].clientX) * 0.5;
      ts.lastMidY = (event.touches[0].clientY + event.touches[1].clientY) * 0.5;
    }
  };

  const handleTouchMove = (event: React.TouchEvent<HTMLDivElement>) => {
    const ts = touchStateRef.current;
    if (event.touches.length === 1 && ts.mode === 'move') {
      const dx = event.touches[0].screenX - ts.lastX;
      const dy = event.touches[0].screenY - ts.lastY;
      ts.lastX = event.touches[0].screenX;
      ts.lastY = event.touches[0].screenY;
      const dpr = window.devicePixelRatio || 1;
      const moveX = Math.round(dx * dpr);
      const moveY = Math.round(dy * dpr);
      if (moveX !== 0 || moveY !== 0) {
        getAndroidOverlayBridge()?.moveOverlayBy?.(moveX, moveY);
      }
    } else if (event.touches.length === 1 && ts.mode === 'orbit') {
      const dx = event.touches[0].clientX - ts.lastX;
      const dy = event.touches[0].clientY - ts.lastY;
      ts.lastX = event.touches[0].clientX;
      ts.lastY = event.touches[0].clientY;
      targetYaw360Ref.current += dx * 0.015;
      targetPitchRef.current = THREE.MathUtils.clamp(targetPitchRef.current + dy * 0.01, -0.58, 0.72);
    } else if (event.touches.length === 2) {
      const dx = event.touches[0].clientX - event.touches[1].clientX;
      const dy = event.touches[0].clientY - event.touches[1].clientY;
      const dist = Math.hypot(dx, dy);
      const midX = (event.touches[0].clientX + event.touches[1].clientX) * 0.5;
      const midY = (event.touches[0].clientY + event.touches[1].clientY) * 0.5;

      // 2-finger pinch: Zoom In / Zoom Out (scales the floating window itself on compact Android!)
      if (ts.lastPinchDist > 12 && dist > 12) {
        if (isCompactAndroidFloating()) {
          const ratio = dist / ts.lastPinchDist;
          if (Math.abs(ratio - 1) > 0.012) {
            getAndroidOverlayBridge()?.resizeOverlayBy?.(ratio);
          }
        } else {
          const deltaScale = (ts.lastPinchDist - dist) * 0.004;
          targetZoomRef.current = THREE.MathUtils.clamp(targetZoomRef.current + deltaScale, 0.55, 1.85);
        }
      }

      // 2-finger slide: Smooth 360° horizontal orbit & vertical pitch even while compact!
      if (ts.mode === 'pinch') {
        const midDx = midX - ts.lastMidX;
        const midDy = midY - ts.lastMidY;
        targetYaw360Ref.current += midDx * 0.02;
        targetPitchRef.current = THREE.MathUtils.clamp(targetPitchRef.current + midDy * 0.01, -0.58, 0.72);
      }

      ts.mode = 'pinch';
      ts.lastPinchDist = dist;
      ts.lastMidX = midX;
      ts.lastMidY = midY;
    }
  };

  const handleTouchEnd = (event: React.TouchEvent<HTMLDivElement>) => {
    const ts = touchStateRef.current;
    if (event.touches.length === 0) {
      ts.mode = 'none';
      ts.lastPinchDist = 0;
    } else if (event.touches.length === 1) {
      if (isCompactAndroidFloating() && !isAndroidRotateMode()) {
        ts.mode = 'move';
        ts.lastX = event.touches[0].screenX;
        ts.lastY = event.touches[0].screenY;
      } else {
        ts.mode = 'orbit';
        ts.lastX = event.touches[0].clientX;
        ts.lastY = event.touches[0].clientY;
      }
      ts.lastPinchDist = 0;
    }
  };

  return (
    <div
      ref={mountRef}
      className="avatar-canvas-wrap"
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
      onWheel={handleWheel}
      onDoubleClick={handleDoubleClick}
      onTouchStart={handleTouchStart}
      onTouchMove={handleTouchMove}
      onTouchEnd={handleTouchEnd}
      onContextMenu={(e) => e.preventDefault()}
      title="Klik kiri + seret: geser · Klik kanan + seret: putar 360° & atas-bawah · Scroll: zoom · Klik ganda: reset"
    />
  );
}
