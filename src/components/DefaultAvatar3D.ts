import * as THREE from 'three';
import type { AiState, WindowCategory } from '../types/overlay';

export interface DefaultAvatarRig {
  root: THREE.Group;
  triggerReaction: () => void;
  update: (params: {
    elapsed: number;
    delta: number;
    lookX: number;
    lookY: number;
    blinkWeight: number;
    mouthOpen: number;
    mouthRound: number;
    aiState: AiState;
    visionActive: boolean;
    windowCategory?: WindowCategory;
  }) => void;
  dispose: () => void;
}

type PoseId =
  | 'standby'
  | 'wave'
  | 'listening'
  | 'sipping'
  | 'tablet'
  | 'curious'
  | 'stretch'
  | 'hovering'
  | 'drowsy'
  | 'vibing'
  | 'reading'
  | 'daydream'
  | 'notes'
  | 'salute'
  | 'airsit'
  | 'holowings'
  | 'vision';

const ALL_POSES: PoseId[] = [
  'standby',
  'wave',
  'listening',
  'sipping',
  'tablet',
  'curious',
  'stretch',
  'hovering',
  'drowsy',
  'vibing',
  'reading',
  'daydream',
  'notes',
  'salute',
  'airsit',
  'holowings',
  'vision',
];

const FLOATING_POSES = new Set<PoseId>(['hovering', 'airsit', 'holowings', 'vision']);

const IDLE_POOLS: Record<WindowCategory, PoseId[]> = {
  coding: ['standby', 'tablet', 'notes', 'sipping', 'stretch', 'airsit', 'hovering'],
  media: ['vibing', 'airsit', 'hovering', 'sipping', 'holowings', 'standby'],
  writing: ['reading', 'notes', 'sipping', 'daydream', 'standby', 'stretch'],
  browser: ['standby', 'tablet', 'hovering', 'sipping', 'curious', 'airsit'],
  other: ['standby', 'hovering', 'airsit', 'sipping', 'stretch', 'holowings', 'reading', 'vibing', 'drowsy'],
};

const THINKING_POSES: PoseId[] = ['curious', 'daydream', 'notes'];
const TALKING_POSES: PoseId[] = ['wave', 'salute'];
const REACTION_POSES: PoseId[] = ['wave', 'holowings', 'salute', 'vibing'];

function springStep(
  current: number,
  velocity: number,
  target: number,
  stiffness: number,
  damping: number,
  dt: number,
): [number, number] {
  const force = (target - current) * stiffness;
  const nextVel = (velocity + force * dt) * Math.exp(-damping * dt);
  const nextPos = current + nextVel * dt;
  return [nextPos, nextVel];
}

export function createDefaultAvatarRig(): DefaultAvatarRig {
  const root = new THREE.Group();
  const stage = new THREE.Group();
  stage.position.y = 0.02;
  root.add(stage);

  const TARGET_SIZE = 1.18;
  const loader = new THREE.TextureLoader();
  const textures = new Map<PoseId, THREE.Texture>();

  for (const id of ALL_POSES) {
    const tex = loader.load(`/avatars/poses/${id}.png`);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.minFilter = THREE.LinearFilter;
    tex.magFilter = THREE.LinearFilter;
    textures.set(id, tex);
  }

  const planeGeo = new THREE.PlaneGeometry(TARGET_SIZE, TARGET_SIZE);

  // Dual-layer smooth crossfade planes (zero pop/snap between poses!)
  const frontMat = new THREE.MeshBasicMaterial({
    map: textures.get('standby') ?? null,
    transparent: true,
    opacity: 1,
    alphaTest: 0.02,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const backMat = new THREE.MeshBasicMaterial({
    map: textures.get('standby') ?? null,
    transparent: true,
    opacity: 0,
    alphaTest: 0.02,
    depthWrite: false,
    side: THREE.DoubleSide,
  });

  const frontPlane = new THREE.Mesh(planeGeo, frontMat);
  frontPlane.position.set(0, TARGET_SIZE * 0.5, 0.002);
  stage.add(frontPlane);

  const backPlane = new THREE.Mesh(planeGeo, backMat);
  backPlane.position.set(0, TARGET_SIZE * 0.5, -0.002);
  backPlane.visible = false;
  stage.add(backPlane);

  // Warm amber-gold holographic ground ring matching the new character palette!
  const floorRing = new THREE.Mesh(
    new THREE.RingGeometry(0.19, 0.24, 32),
    new THREE.MeshBasicMaterial({
      color: 0xf59e0b,
      transparent: true,
      opacity: 0.3,
      side: THREE.DoubleSide,
    }),
  );
  floorRing.rotation.x = -Math.PI / 2;
  floorRing.position.y = 0.008;
  root.add(floorRing);

  // Pose state machine
  let currentPose: PoseId = 'standby';
  let fadeProgress = 1;
  let nextIdleSwitchAt = 8.5;
  let lastAiState: AiState = 'idle';
  let reactionPose: PoseId | null = null;
  let reactionTimer = 0;
  let reactionIdx = 0;

  // Spring physics states
  let yaw = 0;
  let yawVel = 0;
  let pitch = 0;
  let pitchVel = 0;
  let tilt = 0;
  let tiltVel = 0;
  let bounceY = 0;
  let bounceVel = 0;
  let floatY = 0;

  const switchPose = (next: PoseId) => {
    if (next === currentPose) return;
    backMat.map = frontMat.map;
    backMat.needsUpdate = true;
    frontMat.map = textures.get(next) ?? frontMat.map;
    frontMat.needsUpdate = true;
    currentPose = next;
    fadeProgress = 0;
  };

  return {
    root,
    triggerReaction: () => {
      bounceVel = 0.46;
      reactionPose = REACTION_POSES[reactionIdx % REACTION_POSES.length];
      reactionIdx++;
      reactionTimer = 2.6;
      switchPose(reactionPose);
    },
    update: ({
      elapsed,
      delta,
      lookX,
      lookY,
      mouthOpen,
      aiState,
      visionActive,
      windowCategory = 'other',
    }) => {
      const dt = Math.min(delta, 0.05);

      if (reactionTimer > 0) {
        reactionTimer = Math.max(0, reactionTimer - dt);
        if (reactionTimer === 0) {
          reactionPose = null;
        }
      }

      // Select pose cleanly based on priority: Vision > Listening > Thinking > Talking > Click Reaction > Living Idle Routine
      if (visionActive) {
        switchPose('vision');
      } else if (aiState === 'listening') {
        switchPose('listening');
      } else if (aiState === 'thinking') {
        if (lastAiState !== 'thinking') {
          const pick = THINKING_POSES[Math.floor(Math.random() * THINKING_POSES.length)];
          switchPose(pick);
        }
      } else if (aiState === 'talking') {
        if (lastAiState !== 'talking') {
          const pick = TALKING_POSES[Math.floor(Math.random() * TALKING_POSES.length)];
          switchPose(pick);
        }
      } else if (reactionPose) {
        switchPose(reactionPose);
      } else {
        // Living Idle Routine: gently cycle poses every 9–14s matching active window context
        if (lastAiState !== 'idle') {
          switchPose('standby');
          nextIdleSwitchAt = elapsed + 7 + Math.random() * 4;
        } else if (elapsed >= nextIdleSwitchAt) {
          const pool = IDLE_POOLS[windowCategory] ?? IDLE_POOLS.other;
          const candidates = pool.filter((p) => p !== currentPose);
          const next = candidates[Math.floor(Math.random() * candidates.length)] ?? 'standby';
          switchPose(next);
          nextIdleSwitchAt = elapsed + 9 + Math.random() * 5;
        }
      }
      lastAiState = aiState;

      // Smooth 0.28s cross-fade between outgoing & incoming pose
      if (fadeProgress < 1) {
        fadeProgress = Math.min(1, fadeProgress + dt / 0.28);
        const smooth = fadeProgress * fadeProgress * (3 - 2 * fadeProgress);
        frontMat.opacity = smooth;
        backMat.opacity = 1 - smooth;
        backPlane.visible = backMat.opacity > 0.02;
      } else {
        frontMat.opacity = 1;
        backMat.opacity = 0;
        backPlane.visible = false;
      }

      // Silky 60 FPS spring-damped breathing, hover, talking bounce, and cursor parallax
      const breathPhase = elapsed * 1.6;
      const breath = (Math.sin(breathPhase) + 0.22 * Math.sin(breathPhase * 2 - 0.5)) * 0.5;
      const isFloating = FLOATING_POSES.has(currentPose);
      const targetFloatY = isFloating ? 0.075 + Math.sin(elapsed * 2.3) * 0.028 : 0;
      floatY += (targetFloatY - floatY) * Math.min(1, dt * 5);

      const targetYaw = THREE.MathUtils.clamp(lookX * 0.16, -0.22, 0.22);
      const targetPitch = THREE.MathUtils.clamp(
        lookY * 0.07 +
          (aiState === 'listening' ? 0.04 : 0) +
          (aiState === 'talking' ? Math.sin(elapsed * 5.0) * 0.025 : 0),
        -0.12,
        0.12,
      );
      const targetTilt =
        aiState === 'thinking'
          ? 0.05 + Math.sin(elapsed * 1.4) * 0.02
          : aiState === 'talking'
            ? Math.sin(elapsed * 2.8) * 0.03
            : isFloating
              ? Math.sin(elapsed * 1.4) * 0.035
              : Math.sin(elapsed * 0.85) * 0.018 - lookX * 0.02;

      [yaw, yawVel] = springStep(yaw, yawVel, targetYaw, 36, 9.0, dt);
      [pitch, pitchVel] = springStep(pitch, pitchVel, targetPitch, 38, 9.5, dt);
      [tilt, tiltVel] = springStep(tilt, tiltVel, targetTilt, 24, 7.8, dt);
      [bounceY, bounceVel] = springStep(bounceY, bounceVel, 0, 95, 11.0, dt);

      const talkBob = aiState === 'talking' ? mouthOpen * 0.022 : 0;
      stage.position.y = 0.02 + floatY + Math.max(0, bounceY) + breath * 0.01 + talkBob;
      stage.rotation.y = yaw;
      stage.rotation.x = pitch;
      stage.rotation.z = -tilt * 0.55;

      const scaleY = 1 + breath * 0.012 + talkBob * 0.45;
      const scaleX = 1 - breath * 0.006;
      stage.scale.set(scaleX, scaleY, 1);

      const ringMat = floorRing.material as THREE.MeshBasicMaterial;
      ringMat.opacity = visionActive ? 0.62 : isFloating ? 0.5 : aiState === 'listening' ? 0.52 : 0.28;
      floorRing.rotation.z += dt * (aiState === 'idle' && !isFloating ? 0.3 : 1.5);
    },
    dispose: () => {
      textures.forEach((tex) => tex.dispose());
      planeGeo.dispose();
      frontMat.dispose();
      backMat.dispose();
      floorRing.geometry.dispose();
      (floorRing.material as THREE.Material).dispose();
    },
  };
}
