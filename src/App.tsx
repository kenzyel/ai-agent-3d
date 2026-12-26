import { useCallback, useEffect, useRef, useState } from 'react';
import { Character3D } from './components/Character3D';
import { ChatBubble } from './components/ChatBubble';
import { IconChat } from './components/Icons';
import { SettingsModal } from './components/SettingsModal';
import {
  DEFAULT_AGENT_CONFIG,
  loadAgentConfig,
  registerRecentVrm,
  saveAgentConfig,
} from './services/configService';
import { loadAgentMemory, saveAgentMemory } from './services/memoryService';
import {
  streamOllamaChat,
  transcribeAudioWithOllama,
  type OllamaMessage,
} from './services/ollamaService';
import {
  isSttSupported,
  startLocalVoiceCapture,
  type LocalVoiceCapture,
} from './services/sttService';
import {
  captureScreenBase64,
  isAndroidRuntime,
  isTauriRuntime,
  loadVrmaBufferFromPath,
  loadVrmBufferFromPath,
  pickVrmaAsset,
  pickVrmAsset,
  resizeOverlay,
  setAutoHideFullscreen,
  setAvatarPixelHit,
  startLocalLlamaServer,
  startOverlayDrag,
  subscribeActiveWindow,
  subscribeCursorTelemetry,
  subscribeHotkeyVoiceToggle,
  subscribeTrayEvents,
  syncInteractiveRegions,
  warmEdgeTts,
} from './services/tauriBridge';
import {
  createStreamingSpeechQueue,
  speakText,
  stopSpeaking,
  type StreamingSpeechQueue,
} from './services/ttsService';
import { startVisionStream, type VisionController } from './services/visionService';
import type {
  ActiveWindowInfo,
  AgentConfig,
  AiState,
  BuiltinAvatarId,
  ChatMessage,
  CursorTelemetry,
  InteractiveRegion,
  PerformanceMode,
  SpeechEmotion,
  VrmaLibrary,
  VrmAsset,
} from './types/overlay';

const IDLE_COOLDOWN_MS = 2500;
const MAX_HISTORY_TURNS = 12;

function builtinAvatarToAsset(_id: Exclude<BuiltinAvatarId, 'custom'>): VrmAsset {
  return {
    name: 'Chibi Boy 3D (.vrm)',
    source: 'builtin-url',
    url: '/models/amber-chibi.vrm',
  };
}

export function App() {
  const [config, setConfig] = useState<AgentConfig>(DEFAULT_AGENT_CONFIG);
  const [vrmAsset, setVrmAsset] = useState<VrmAsset | null>(null);
  const [vrmaLibrary, setVrmaLibrary] = useState<VrmaLibrary>({
    idle: null,
    thinking: null,
    talking: null,
    customIdles: [],
  });
  const [aiState, setAiState] = useState<AiState>('idle');
  const [speechEmotion, setSpeechEmotion] = useState<SpeechEmotion>('neutral');
  const [performanceMode, setPerformanceMode] = useState<PerformanceMode>('standby');
  const [liveFps, setLiveFps] = useState<number>(60);
  const [activeWindow, setActiveWindow] = useState<ActiveWindowInfo | null>(null);
  const [isDockVisible, setIsDockVisible] = useState(() => !isAndroidRuntime());
  const [isChatOpen, setIsChatOpen] = useState(false);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [androidRotateMode, setAndroidRotateMode] = useState(false);
  const [voiceModeEnabled, setVoiceModeEnabled] = useState(false);
  const [isListening, setIsListening] = useState(false);
  const [micLevel, setMicLevel] = useState(0);
  const [interimTranscript, setInterimTranscript] = useState('');
  const [visionEnabled, setVisionEnabled] = useState(false);
  const [visionStream, setVisionStream] = useState<MediaStream | null>(null);
  const [screenVisionEnabled, setScreenVisionEnabled] = useState(false);
  const [memoryFacts, setMemoryFacts] = useState<string[]>([]);
  const [memoryLoaded, setMemoryLoaded] = useState(false);
  const [activeTimer, setActiveTimer] = useState<{ label: string; remainingSec: number } | null>(
    null,
  );
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [chatError, setChatError] = useState<string | null>(null);
  const [avatarStatus, setAvatarStatus] = useState<{
    usingPlaceholder: boolean;
    label: string;
    error?: string;
  }>({
    usingPlaceholder: true,
    label: 'Placeholder 3D',
  });
  const [isDragOver, setIsDragOver] = useState(false);

  const cursorTelemetryRef = useRef<CursorTelemetry>({
    normX: 0,
    normY: 0,
    overInteractive: false,
  });
  const idleTimerRef = useRef<number | null>(null);
  const talkingTimerRef = useRef<number | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const speechQueueRef = useRef<StreamingSpeechQueue | null>(null);
  const sttSessionRef = useRef<LocalVoiceCapture | null>(null);
  const sttRestartTimerRef = useRef<number | null>(null);
  const visionRef = useRef<VisionController | null>(null);
  const voiceModeRef = useRef(voiceModeEnabled);
  const aiStateRef = useRef(aiState);
  voiceModeRef.current = voiceModeEnabled;
  aiStateRef.current = aiState;

  const avatarHitboxRef = useRef<HTMLDivElement | null>(null);
  const footBarRef = useRef<HTMLDivElement | null>(null);
  const chatDockRef = useRef<HTMLDivElement | null>(null);
  const settingsWrapRef = useRef<HTMLDivElement | null>(null);

  const inTauri = isTauriRuntime();
  const isMobile = isAndroidRuntime();
  const sttSupported = isSttSupported();

  // Sync Android floating overlay 3-state mode (compact / dock side-by-side / full chat or settings)
  useEffect(() => {
    if (!isMobile) return;
    const bridge = (
      window as unknown as {
        AndroidOverlay?: {
          setOverlayMode?: (mode: string) => void;
          setOverlayExpanded?: (expanded: boolean) => void;
        };
      }
    ).AndroidOverlay;
    const mode = isSettingsOpen || (isDockVisible && isChatOpen) ? 'full' : isDockVisible ? 'dock' : 'compact';
    if (bridge?.setOverlayMode) {
      bridge.setOverlayMode(mode);
    } else {
      bridge?.setOverlayExpanded?.(mode !== 'compact');
    }
  }, [isMobile, isDockVisible, isChatOpen, isSettingsOpen]);

  // Pre-warm on-device local .gguf llama-server in background so first chat replies immediately without 503
  useEffect(() => {
    if (!inTauri || config.aiProvider !== 'local-gguf' || !config.localGgufModel) return;
    void startLocalLlamaServer(config.localGgufModel).catch(() => {
      // Errors will surface when the user sends a message
    });
  }, [inTauri, config.aiProvider, config.localGgufModel]);

  useEffect(() => {
    if (!isMobile) return;
    document.documentElement.classList.toggle('android-rotate-mode', androidRotateMode);
  }, [isMobile, androidRotateMode]);

  const bumpActivity = useCallback(() => {
    setPerformanceMode('active');
    if (idleTimerRef.current !== null) {
      window.clearTimeout(idleTimerRef.current);
    }
    idleTimerRef.current = window.setTimeout(() => {
      setPerformanceMode('standby');
    }, IDLE_COOLDOWN_MS);
  }, []);

  // Load persisted long-term memory & chat history on startup
  useEffect(() => {
    let active = true;
    void loadAgentMemory().then((store) => {
      if (!active) return;
      setMemoryFacts(store.facts);
      setMessages(store.history);
      setMemoryLoaded(true);
    });
    return () => {
      active = false;
    };
  }, []);

  // Auto-persist long-term memory & chat history whenever updated
  useEffect(() => {
    if (!memoryLoaded) return;
    const handle = window.setTimeout(() => {
      void saveAgentMemory({ facts: memoryFacts, history: messages });
    }, 350);
    return () => window.clearTimeout(handle);
  }, [memoryFacts, messages, memoryLoaded]);

  // Live 1-second timer countdown with chime & spoken Neural TTS reminder when finished
  const configRef = useRef(config);
  configRef.current = config;

  useEffect(() => {
    if (!activeTimer) return;
    const interval = window.setInterval(() => {
      setActiveTimer((prev) => {
        if (!prev) return null;
        if (prev.remainingSec <= 1) {
          const finishedLabel = prev.label;
          // Play soft chime bell via Web Audio API
          try {
            const ctx = new AudioContext();
            const osc = ctx.createOscillator();
            const gain = ctx.createGain();
            osc.type = 'sine';
            osc.frequency.setValueAtTime(880, ctx.currentTime);
            osc.frequency.exponentialRampToValueAtTime(1320, ctx.currentTime + 0.18);
            gain.gain.setValueAtTime(0.18, ctx.currentTime);
            gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.7);
            osc.connect(gain);
            gain.connect(ctx.destination);
            osc.start();
            osc.stop(ctx.currentTime + 0.72);
            window.setTimeout(() => void ctx.close(), 900);
          } catch {
            // Ignore audio chime error
          }
          const alertText = `Waktu habis! Pengingat: ${finishedLabel}.`;
          setIsDockVisible(true);
          setMessages((msgs) => [
            ...msgs,
            { id: `timer-${Date.now()}`, role: 'assistant', content: `⏱ ${alertText}` },
          ]);
          void speakText(alertText, configRef.current, {
            onStart: () => setAiState('talking'),
            onEnd: () => setAiState('idle'),
          });
          return null;
        }
        return { ...prev, remainingSec: prev.remainingSec - 1 };
      });
    }, 1000);
    return () => window.clearInterval(interval);
  }, [activeTimer !== null]);

  // Load persisted config + saved local VRM on startup
  useEffect(() => {
    let active = true;
    void loadAgentConfig().then(async (loaded) => {
      if (!active) return;
      setConfig(loaded);
      void setAutoHideFullscreen(loaded.autoHideFullscreen);

      if (loaded.builtinAvatar === 'custom' && loaded.vrmPath && isTauriRuntime()) {
        try {
          const buffer = await loadVrmBufferFromPath(loaded.vrmPath);
          if (active) {
            setVrmAsset({
              name: loaded.vrmName || 'custom.vrm',
              source: 'local-path',
              path: loaded.vrmPath,
              buffer,
            });
          }
        } catch (err) {
          console.warn('Saved VRM path unavailable, falling back to Chibi Boy 3D:', err);
          if (active) setVrmAsset(builtinAvatarToAsset('amber-chibi-3d'));
        }
      } else {
        setVrmAsset(builtinAvatarToAsset('amber-chibi-3d'));
      }

      if (isTauriRuntime()) {
        const nextLib: VrmaLibrary = { idle: null, thinking: null, talking: null, customIdles: [] };
        if (loaded.idleVrmaPath) {
          try {
            const buffer = await loadVrmaBufferFromPath(loaded.idleVrmaPath);
            nextLib.idle = {
              name: loaded.idleVrmaName || 'idle.vrma',
              path: loaded.idleVrmaPath,
              buffer,
            };
          } catch (err) {
            console.warn('Saved idle VRMA unavailable:', err);
          }
        }
        if (loaded.thinkingVrmaPath) {
          try {
            const buffer = await loadVrmaBufferFromPath(loaded.thinkingVrmaPath);
            nextLib.thinking = {
              name: loaded.thinkingVrmaName || 'thinking.vrma',
              path: loaded.thinkingVrmaPath,
              buffer,
            };
          } catch (err) {
            console.warn('Saved thinking VRMA unavailable:', err);
          }
        }
        if (loaded.talkingVrmaPath) {
          try {
            const buffer = await loadVrmaBufferFromPath(loaded.talkingVrmaPath);
            nextLib.talking = {
              name: loaded.talkingVrmaName || 'talking.vrma',
              path: loaded.talkingVrmaPath,
              buffer,
            };
          } catch (err) {
            console.warn('Saved talking VRMA unavailable:', err);
          }
        }
        if (loaded.customIdleVrmas.length > 0) {
          const loadedCustoms = [];
          for (const entry of loaded.customIdleVrmas) {
            try {
              const buffer = await loadVrmaBufferFromPath(entry.path);
              loadedCustoms.push({ name: entry.name, path: entry.path, buffer });
            } catch (err) {
              console.warn(`Saved custom idle VRMA unavailable (${entry.name}):`, err);
            }
          }
          nextLib.customIdles = loadedCustoms;
        }
        if (
          active &&
          (nextLib.idle ||
            nextLib.thinking ||
            nextLib.talking ||
            (nextLib.customIdles && nextLib.customIdles.length > 0))
        ) {
          setVrmaLibrary(nextLib);
        }
      }
    });

    return () => {
      active = false;
    };
  }, []);

  // Subscribe to Rust 3-second active window watcher
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    void subscribeActiveWindow((info) => {
      setActiveWindow(info);
    }).then((fn) => {
      unlisten = fn;
    });

    return () => {
      unlisten?.();
    };
  }, []);

  const handleSaveConfig = useCallback(async (nextConfig: AgentConfig) => {
    setConfig(nextConfig);
    await saveAgentConfig(nextConfig);
    void setAutoHideFullscreen(nextConfig.autoHideFullscreen);
  }, []);

  const handleImportVrm = useCallback(async () => {
    bumpActivity();
    const asset = await pickVrmAsset();
    if (!asset) return;

    setVrmAsset(asset);
    if (asset.path) {
      setConfig((prev) => {
        const updated = registerRecentVrm(prev, { name: asset.name, path: asset.path! });
        void saveAgentConfig(updated);
        return updated;
      });
    }
  }, [bumpActivity]);

  const handleImportVrma = useCallback(
    async (slot: 'idle' | 'thinking' | 'talking') => {
      bumpActivity();
      const title =
        slot === 'idle'
          ? 'Pilih Animasi Idle (.vrma)'
          : slot === 'thinking'
            ? 'Pilih Animasi Thinking (.vrma)'
            : 'Pilih Animasi Talking (.vrma)';
      const asset = await pickVrmaAsset(title);
      if (!asset) return;

      setVrmaLibrary((prev) => ({ ...prev, [slot]: asset }));
      setConfig((prev) => {
        const updated: AgentConfig =
          slot === 'idle'
            ? { ...prev, idleVrmaPath: asset.path ?? null, idleVrmaName: asset.name }
            : slot === 'thinking'
              ? { ...prev, thinkingVrmaPath: asset.path ?? null, thinkingVrmaName: asset.name }
              : { ...prev, talkingVrmaPath: asset.path ?? null, talkingVrmaName: asset.name };
        void saveAgentConfig(updated);
        return updated;
      });
    },
    [bumpActivity],
  );

  const handleAddCustomIdleVrma = useCallback(async () => {
    bumpActivity();
    const asset = await pickVrmaAsset('Tambah Animasi Idle Mixamo (.vrma)');
    if (!asset) return;

    const entryKey = asset.path ?? `browser:${asset.name}:${Date.now()}`;
    setVrmaLibrary((prev) => {
      const existing = prev.customIdles ?? [];
      const filtered = existing.filter((item) => (item.path ?? item.name) !== entryKey);
      return { ...prev, customIdles: [...filtered, { ...asset, path: entryKey }] };
    });

    if (asset.path) {
      setConfig((prev) => {
        const filtered = prev.customIdleVrmas.filter((item) => item.path !== asset.path);
        const updated: AgentConfig = {
          ...prev,
          customIdleVrmas: [...filtered, { name: asset.name, path: asset.path! }].slice(0, 32),
        };
        void saveAgentConfig(updated);
        return updated;
      });
    }
  }, [bumpActivity]);

  const handleRemoveCustomIdleVrma = useCallback(
    async (pathToRemove: string) => {
      bumpActivity();
      setVrmaLibrary((prev) => ({
        ...prev,
        customIdles: (prev.customIdles ?? []).filter((item) => item.path !== pathToRemove),
      }));
      setConfig((prev) => {
        const updated: AgentConfig = {
          ...prev,
          idlePoseMode: 0,
          customIdleVrmas: prev.customIdleVrmas.filter((item) => item.path !== pathToRemove),
        };
        void saveAgentConfig(updated);
        return updated;
      });
    },
    [bumpActivity],
  );

  const handleSelectSavedVrm = useCallback(
    async (entry: { name: string; path: string }) => {
      bumpActivity();
      try {
        const buffer = await loadVrmBufferFromPath(entry.path);
        setVrmAsset({
          name: entry.name,
          source: 'local-path',
          path: entry.path,
          buffer,
        });
        setConfig((prev) => {
          const updated = registerRecentVrm(prev, entry);
          void saveAgentConfig(updated);
          return updated;
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'File VRM tidak ditemukan.';
        setAvatarStatus((prev) => ({ ...prev, error: msg }));
      }
    },
    [bumpActivity],
  );

  const handleSelectBuiltinAvatar = useCallback(
    async (id: Exclude<BuiltinAvatarId, 'custom'>) => {
      bumpActivity();
      setVrmAsset(builtinAvatarToAsset(id));
      setConfig((prev) => {
        const updated: AgentConfig = { ...prev, builtinAvatar: id };
        void saveAgentConfig(updated);
        return updated;
      });
    },
    [bumpActivity],
  );

  // Sync interactive UI hitboxes to Rust cursor poller so empty space stays 100% click-through on desktop
  const reportInteractiveRegions = useCallback(() => {
    if (isMobile) return;
    if (isSettingsOpen && settingsWrapRef.current) {
      const rect = settingsWrapRef.current.getBoundingClientRect();
      void syncInteractiveRegions([
        { x: rect.left, y: rect.top, width: rect.width, height: rect.height },
      ]);
      return;
    }

    // Do NOT include the rectangular avatarHitboxRef here — Character3D reports exact opaque-pixel hits
    // via setAvatarPixelHit so transparent space around the avatar is 100% click-through!
    const regions: InteractiveRegion[] = [];
    for (const el of [chatDockRef.current, footBarRef.current]) {
      if (!el) continue;
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        regions.push({
          x: rect.left,
          y: rect.top,
          width: rect.width,
          height: rect.height,
        });
      }
    }
    void syncInteractiveRegions(regions);
  }, [isSettingsOpen]);

  useEffect(() => {
    reportInteractiveRegions();
    const observer = new ResizeObserver(reportInteractiveRegions);
    if (avatarHitboxRef.current) observer.observe(avatarHitboxRef.current);
    if (footBarRef.current) observer.observe(footBarRef.current);
    if (chatDockRef.current) observer.observe(chatDockRef.current);
    if (settingsWrapRef.current) observer.observe(settingsWrapRef.current);
    window.addEventListener('resize', reportInteractiveRegions);

    return () => {
      observer.disconnect();
      window.removeEventListener('resize', reportInteractiveRegions);
    };
  }, [
    reportInteractiveRegions,
    isDockVisible,
    config.dockPosition,
    isChatOpen,
    isSettingsOpen,
    isListening,
    interimTranscript,
    visionEnabled,
    screenVisionEnabled,
    activeTimer !== null,
    chatError,
    messages.length,
  ]);

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    void subscribeCursorTelemetry((telemetry) => {
      cursorTelemetryRef.current = telemetry;
      if (telemetry.overInteractive) {
        bumpActivity();
      }
    }).then((fn) => {
      unlisten = fn;
    });

    return () => {
      unlisten?.();
      sttSessionRef.current?.stop();
      visionRef.current?.stop();
      visionRef.current = null;
      stopSpeaking();
      if (idleTimerRef.current !== null) window.clearTimeout(idleTimerRef.current);
      if (talkingTimerRef.current !== null) window.clearTimeout(talkingTimerRef.current);
      if (sttRestartTimerRef.current !== null) window.clearTimeout(sttRestartTimerRef.current);
    };
  }, [bumpActivity]);

  // Dynamic avatar canvas & window scaling driven directly by scroll wheel:
  // keeps feet hugging the underfoot bar & chat panel snug at EVERY zoom level with zero clipping!
  const zoomScale = Math.max(0.6, Math.min(2.2, config.avatarScale || 1.0));
  const avatarBoxWidth = Math.round(204 * zoomScale);
  const avatarBoxHeight = Math.round(244 * zoomScale);

  const handleZoomWheel = useCallback(
    (direction: 1 | -1) => {
      bumpActivity();
      setConfig((prev) => {
        const current = Number(prev.avatarScale) || 1.0;
        const next = Math.round(Math.max(0.6, Math.min(2.2, current + direction * 0.1)) * 100) / 100;
        if (next === current) return prev;
        const updated = { ...prev, avatarScale: next };
        void saveAgentConfig(updated);
        return updated;
      });
    },
    [bumpActivity],
  );

  const handleResetZoom = useCallback(() => {
    bumpActivity();
    setConfig((prev) => {
      if (prev.avatarScale === 1.0) return prev;
      const updated = { ...prev, avatarScale: 1.0 };
      void saveAgentConfig(updated);
      return updated;
    });
  }, [bumpActivity]);

  useEffect(() => {
    if (isMobile) return;
    const anchorX: 'left' | 'center' | 'right' =
      config.dockPosition === 'right'
        ? 'left'
        : config.dockPosition === 'top' || config.dockPosition === 'bottom'
          ? 'center'
          : 'right';
    const anchorY: 'top' | 'center' | 'bottom' =
      config.dockPosition === 'bottom' ? 'top' : 'bottom';

    if (isSettingsOpen) {
      void resizeOverlay(620, 520, 'center', 'center');
      return;
    }

    const footBarHeight = 36;
    const isVerticalDock = config.dockPosition === 'top' || config.dockPosition === 'bottom';
    if (!isDockVisible) {
      void resizeOverlay(
        Math.max(168, avatarBoxWidth + 12),
        avatarBoxHeight + footBarHeight + 12,
        anchorX,
        anchorY,
      );
      return;
    }

    const extraChipsHeight =
      (visionEnabled ? 112 : 0) +
      (screenVisionEnabled ? 42 : 0) +
      (activeTimer ? 42 : 0) +
      (isListening || interimTranscript ? 42 : 0);

    if (isVerticalDock) {
      const dockExtraHeight = (isChatOpen ? 304 : 148) + extraChipsHeight;
      void resizeOverlay(
        Math.max(avatarBoxWidth + 12, 288),
        avatarBoxHeight + footBarHeight + dockExtraHeight + 16,
        anchorX,
        anchorY,
      );
    } else {
      const dockWidth = 268;
      const minHeightForDock = (isChatOpen ? 320 : 184) + extraChipsHeight;
      void resizeOverlay(
        avatarBoxWidth + dockWidth + 16,
        Math.max(minHeightForDock, avatarBoxHeight + footBarHeight + 12),
        anchorX,
        anchorY,
      );
    }
  }, [
    isDockVisible,
    isSettingsOpen,
    isChatOpen,
    config.dockPosition,
    avatarBoxWidth,
    avatarBoxHeight,
    visionEnabled,
    screenVisionEnabled,
    activeTimer !== null,
    isListening,
    Boolean(interimTranscript),
  ]);

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    void subscribeTrayEvents({
      onImportVrm: () => {
        void handleImportVrm();
      },
      onOpenSettings: () => {
        bumpActivity();
        setIsDockVisible(true);
        setIsSettingsOpen(true);
      },
    }).then((fn) => {
      unlisten = fn;
    });

    return () => {
      unlisten?.();
    };
  }, [handleImportVrm, bumpActivity]);

  const handleAvatarPointerDown = useCallback(() => {
    bumpActivity();
    if (!isMobile) {
      void startOverlayDrag();
    }
  }, [bumpActivity, isMobile]);

  const stopStt = useCallback(() => {
    if (sttRestartTimerRef.current !== null) {
      window.clearTimeout(sttRestartTimerRef.current);
      sttRestartTimerRef.current = null;
    }
    sttSessionRef.current?.stop();
    sttSessionRef.current = null;
    setIsListening(false);
    setMicLevel(0);
    setInterimTranscript('');
  }, []);

  const startListeningRef = useRef<() => void>(() => {});

  const scheduleAutoRelisten = useCallback((delayMs: number) => {
    if (sttRestartTimerRef.current !== null) {
      window.clearTimeout(sttRestartTimerRef.current);
    }
    sttRestartTimerRef.current = window.setTimeout(() => {
      sttRestartTimerRef.current = null;
      if (voiceModeRef.current && aiStateRef.current === 'idle') {
        startListeningRef.current();
      }
    }, delayMs);
  }, []);

  const handleStopStreaming = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    speechQueueRef.current?.cancel();
    speechQueueRef.current = null;
    stopSpeaking();
    stopStt();
    setAiState('idle');
    setSpeechEmotion('neutral');
    bumpActivity();
  }, [bumpActivity, stopStt]);

  const handleSendMessage = useCallback(
    async (text: string) => {
      bumpActivity();
      setChatError(null);
      speechQueueRef.current?.cancel();
      speechQueueRef.current = null;
      stopSpeaking();
      stopStt();

      if (talkingTimerRef.current !== null) {
        window.clearTimeout(talkingTimerRef.current);
        talkingTimerRef.current = null;
      }

      const userMsg: ChatMessage = {
        id: `u-${Date.now()}`,
        role: 'user',
        content: text,
      };
      const assistantId = `a-${Date.now() + 1}`;
      const placeholderAssistant: ChatMessage = {
        id: assistantId,
        role: 'assistant',
        content: '',
      };

      const historyPayload: OllamaMessage[] = [
        ...messages.slice(-MAX_HISTORY_TURNS).map((m) => ({
          role: m.role,
          content: m.content,
        })),
        { role: 'user', content: text },
      ];

      setMessages((prev) => [...prev, userMsg, placeholderAssistant]);
      setAiState('thinking');

      const controller = new AbortController();
      abortRef.current = controller;

      try {
        let receivedFirstToken = false;
        const shouldSpeakReply = voiceModeRef.current || config.autoSpeakReplies;
        if (shouldSpeakReply && config.ttsProvider === 'edge-neural') {
          // Pre-warm Edge Neural WebSocket immediately in parallel while Ollama thinks
          void warmEdgeTts();
        }
        const speechQueue = shouldSpeakReply
          ? createStreamingSpeechQueue(config, {
              onStart: () => setAiState('talking'),
              onEmotionChange: (emotion) => setSpeechEmotion(emotion),
              onError: (errMsg) => setChatError(errMsg),
            })
          : null;
        speechQueueRef.current = speechQueue;

        const visionImageBase64 = visionRef.current
          ? visionRef.current.captureNow() ?? visionRef.current.getLatestSnapshot()
          : null;

        const wantsScreenLook =
          screenVisionEnabled ||
          /\b(lihat layar|baca layar|cek layar|di layar|screenshot|error di layar)\b/i.test(text);
        let screenImageBase64: string | null = null;
        if (wantsScreenLook && isTauriRuntime()) {
          try {
            screenImageBase64 = await captureScreenBase64();
          } catch (screenErr) {
            console.warn('Screen capture gagal:', screenErr);
          }
        }

        const result = await streamOllamaChat({
          config,
          history: historyPayload,
          activeWindow,
          visionImageBase64,
          screenImageBase64,
          memoryFacts,
          toolHooks: {
            onSaveMemory: (fact) => {
              setMemoryFacts((prev) => Array.from(new Set([...prev, fact])).slice(0, 40));
            },
            onDeleteMemory: (keyword) => {
              const kw = keyword.toLowerCase();
              let removed = 0;
              setMemoryFacts((prev) => {
                const next = prev.filter((item) => {
                  const match = item.toLowerCase().includes(kw);
                  if (match) removed += 1;
                  return !match;
                });
                return next;
              });
              return removed;
            },
            onSetTimer: (seconds, label) => {
              setActiveTimer({ label, remainingSec: seconds });
            },
          },
          signal: controller.signal,
          onToken: (token) => {
            if (!receivedFirstToken) {
              receivedFirstToken = true;
              setAiState('talking');
            }
            if (speechQueue && (voiceModeRef.current || configRef.current.autoSpeakReplies)) {
              speechQueue.pushToken(token);
            }
            setMessages((prev) =>
              prev.map((m) =>
                m.id === assistantId ? { ...m, content: m.content + token } : m,
              ),
            );
          },
          onToolEvent: (note) => {
            setMessages((prev) =>
              prev.map((m) =>
                m.id === assistantId
                  ? { ...m, toolNote: m.toolNote ? `${m.toolNote} · ${note}` : note }
                  : m,
              ),
            );
          },
        });

        // Finish draining any remaining streamed sentences (already prefetched in parallel!)
        if (
          speechQueue &&
          (voiceModeRef.current || configRef.current.autoSpeakReplies) &&
          result.finalContent.trim()
        ) {
          await speechQueue.finish();
          if (speechQueueRef.current === speechQueue) {
            speechQueueRef.current = null;
          }
          setAiState('idle');
          setSpeechEmotion('neutral');
          bumpActivity();
          // Only re-open microphone automatically if hands-free Voice Mode is ON
          if (voiceModeRef.current) {
            scheduleAutoRelisten(350);
          }
        } else {
          speechQueue?.cancel();
          if (speechQueueRef.current === speechQueue) {
            speechQueueRef.current = null;
          }
          setAiState('talking');
          talkingTimerRef.current = window.setTimeout(() => {
            setAiState('idle');
            bumpActivity();
          }, 700);
        }
      } catch (err) {
        speechQueueRef.current?.cancel();
        speechQueueRef.current = null;
        if (controller.signal.aborted) {
          setAiState('idle');
          return;
        }
        const msg =
          err instanceof Error
            ? err.message
            : typeof err === 'string' && err.trim()
              ? err
              : 'Gagal terhubung ke model AI. Periksa pengaturan 04 Otak & Suara.';
        setChatError(msg);
        setMessages((prev) =>
          prev.filter((m) => !(m.id === assistantId && !m.content.trim())),
        );
        setAiState('idle');
      } finally {
        if (abortRef.current === controller) {
          abortRef.current = null;
        }
      }
    },
    [activeWindow, bumpActivity, config, memoryFacts, messages, screenVisionEnabled, stopStt],
  );

  const startListening = useCallback(async () => {
    if (!sttSupported) {
      setChatError('Mikrofon / Web Audio API tidak didukung di perangkat ini.');
      setVoiceModeEnabled(false);
      voiceModeRef.current = false;
      return;
    }
    stopSpeaking();
    stopStt();
    setChatError(null);
    bumpActivity();

    const capture = await startLocalVoiceCapture({
      onListening: (deviceLabel) => {
        setIsListening(true);
        setMicLevel(0);
        const shortMic = deviceLabel
          ? deviceLabel.replace(/^Default\s*-\s*/i, '').slice(0, 22)
          : 'Mic';
        setInterimTranscript(`Dengar (${shortMic})...`);
        setAiState('listening');
      },
      onLevel: (level) => {
        setMicLevel(level);
      },
      onSpeechDetected: () => {
        setInterimTranscript('Merekam... (diam / klik untuk kirim)');
      },
      onAudioCaptured: async (wavBase64) => {
        sttSessionRef.current = null;
        setIsListening(false);
        setMicLevel(0);
        setInterimTranscript('Memproses ucapan...');
        setAiState('thinking');
        if (config.ttsProvider === 'edge-neural') {
          // Start TLS+WebSocket handshake right now while Ollama transcribes + thinks!
          void warmEdgeTts();
        }

        try {
          const transcript = await transcribeAudioWithOllama({
            config,
            wavBase64,
          });
          setInterimTranscript('');
          if (transcript) {
            void handleSendMessage(transcript);
          } else {
            setAiState('idle');
            if (voiceModeRef.current) {
              scheduleAutoRelisten(300);
            }
          }
        } catch (err) {
          setInterimTranscript('');
          const msg =
            err instanceof Error ? err.message : 'Gagal memproses audio di Ollama.';
          setChatError(msg);
          setAiState('idle');
          setVoiceModeEnabled(false);
          voiceModeRef.current = false;
        }
      },
      onError: (errMsg) => {
        sttSessionRef.current = null;
        setChatError(errMsg);
        setIsListening(false);
        setInterimTranscript('');
        setAiState((prev) => (prev === 'listening' ? 'idle' : prev));
        setVoiceModeEnabled(false);
        voiceModeRef.current = false;
      },
      onStopped: () => {
        sttSessionRef.current = null;
        setIsListening(false);
        setInterimTranscript('');
        setAiState((prev) => (prev === 'listening' ? 'idle' : prev));
      },
    });

    if (capture) {
      sttSessionRef.current = capture;
    }
  }, [bumpActivity, config, handleSendMessage, scheduleAutoRelisten, stopStt, sttSupported]);

  startListeningRef.current = () => {
    void startListening();
  };

  const handleToggleAutoSpeak = useCallback(() => {
    bumpActivity();
    setConfig((prev) => {
      const nextEnabled = !prev.autoSpeakReplies;
      if (!nextEnabled) {
        speechQueueRef.current?.cancel();
        speechQueueRef.current = null;
        stopSpeaking();
        setSpeechEmotion('neutral');
        setAiState((s) => (s === 'talking' ? 'idle' : s));
      }
      const updated: AgentConfig = { ...prev, autoSpeakReplies: nextEnabled };
      void saveAgentConfig(updated);
      return updated;
    });
  }, [bumpActivity]);

  const handleToggleVoiceMode = useCallback(() => {
    bumpActivity();
    if (voiceModeEnabled) {
      setVoiceModeEnabled(false);
      voiceModeRef.current = false;
      speechQueueRef.current?.cancel();
      speechQueueRef.current = null;
      stopSpeaking();
      stopStt();
      setAiState((prev) => (prev === 'listening' || prev === 'talking' ? 'idle' : prev));
      return;
    }

    setIsDockVisible(true);
    setVoiceModeEnabled(true);
    voiceModeRef.current = true;
    setChatError(null);
    if (sttSupported) {
      void startListening();
    } else {
      setChatError('Mikrofon tidak didukung di perangkat ini.');
      setVoiceModeEnabled(false);
      voiceModeRef.current = false;
    }
  }, [bumpActivity, startListening, stopStt, sttSupported, voiceModeEnabled]);

  const toggleVoiceRef = useRef<() => void>(() => {});
  toggleVoiceRef.current = handleToggleVoiceMode;

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    void subscribeHotkeyVoiceToggle(() => {
      toggleVoiceRef.current();
    }).then((fn) => {
      unlisten = fn;
    });
    return () => {
      unlisten?.();
    };
  }, []);

  const handleTriggerListen = useCallback(() => {
    if (isListening) {
      // Allow manual immediate send while recording
      sttSessionRef.current?.finishNow();
    } else {
      void startListening();
    }
  }, [isListening, startListening]);

  const handleToggleVision = useCallback(async () => {
    bumpActivity();
    if (visionEnabled) {
      visionRef.current?.stop();
      visionRef.current = null;
      setVisionStream(null);
      setVisionEnabled(false);
      return;
    }

    setChatError(null);
    try {
      const controller = await startVisionStream();
      visionRef.current = controller;
      setVisionStream(controller.stream);
      setVisionEnabled(true);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Gagal mengaktifkan kamera.';
      setChatError(msg);
      setVisionEnabled(false);
      setVisionStream(null);
    }
  }, [bumpActivity, visionEnabled]);

  const handleAskVisionNow = useCallback(() => {
    if (!visionEnabled) return;
    void handleSendMessage('Apa yang kamu lihat di depan kamera sekarang? Jelaskan singkat.');
  }, [handleSendMessage, visionEnabled]);

  const handleToggleScreenVision = useCallback(() => {
    bumpActivity();
    setScreenVisionEnabled((prev) => !prev);
  }, [bumpActivity]);

  const handleAskScreenNow = useCallback(() => {
    void handleSendMessage('Tolong lihat layar laptop saya sekarang dan jelaskan singkat apa yang tampil atau jika ada error.');
  }, [handleSendMessage]);

  const handleDrop = useCallback(
    async (event: React.DragEvent<HTMLDivElement>) => {
      event.preventDefault();
      setIsDragOver(false);
      const file = event.dataTransfer.files?.[0];
      if (!file || !file.name.toLowerCase().endsWith('.vrm')) {
        setAvatarStatus((prev) => ({
          ...prev,
          error: 'Format tidak didukung. Pilih file .vrm',
        }));
        return;
      }
      bumpActivity();
      const buffer = await file.arrayBuffer();
      setVrmAsset({
        name: file.name,
        source: 'browser-file',
        buffer,
      });
    },
    [bumpActivity],
  );

  return (
    <main
      className={`overlay-root ${inTauri ? 'tauri-mode' : 'browser-preview'} ${
        isMobile ? `mobile-mode theme-${config.bubbleTheme}` : ''
      } ${isDragOver ? 'drag-over' : ''}`}
      onDragOver={(e) => {
        e.preventDefault();
        setIsDragOver(true);
      }}
      onDragLeave={() => setIsDragOver(false)}
      onDrop={handleDrop}
    >
      <div className={`overlay-stage dock-pos-${config.dockPosition}`}>
        <div className="avatar-column">
          <div
            ref={avatarHitboxRef}
            className={`avatar-hitbox ${!isDockVisible ? 'dock-hidden' : ''}`}
            style={
              isMobile
                ? undefined
                : { width: `${avatarBoxWidth}px`, height: `${avatarBoxHeight}px` }
            }
            onPointerEnter={bumpActivity}
          >
            <Character3D
              vrmAsset={vrmAsset}
              vrmaLibrary={vrmaLibrary}
              avatarScale={1.0}
              idleAnimationEnabled={config.idleAnimationEnabled}
              idlePoseMode={config.idlePoseMode}
              disabledIdleKeys={config.disabledIdleKeys}
              aiState={aiState}
              speechEmotion={speechEmotion}
              performanceMode={performanceMode}
              activeWindowCategory={activeWindow?.category ?? 'other'}
              visionActive={visionEnabled}
              cursorTelemetryRef={cursorTelemetryRef}
              onFpsUpdate={setLiveFps}
              onAvatarPixelHitChange={(hit) => {
                void setAvatarPixelHit(hit);
              }}
              onZoomWheel={handleZoomWheel}
              onResetZoom={handleResetZoom}
              onAvatarStatusChange={setAvatarStatus}
              onPointerDownAvatar={handleAvatarPointerDown}
            />
          </div>

          {!isSettingsOpen && (
            <div
              ref={footBarRef}
              className={`avatar-foot-bar theme-${config.bubbleTheme}`}
              onPointerEnter={bumpActivity}
            >
              <button
                type="button"
                className={`foot-toggle-btn ${isDockVisible ? 'open' : ''}`}
                onClick={() => {
                  bumpActivity();
                  setIsDockVisible((prev) => !prev);
                }}
                aria-expanded={isDockVisible}
                aria-label={isDockVisible ? 'Tutup layar obrolan' : 'Buka layar obrolan'}
                title={isDockVisible ? 'Tutup layar obrolan' : 'Buka layar obrolan'}
              >
                <IconChat size={13} />
                <span>{isDockVisible ? 'Tutup' : 'Buka'}</span>
              </button>
              {isMobile && !isDockVisible && (
                <>
                  <span className="foot-sep" aria-hidden="true" />
                  <button
                    type="button"
                    className="foot-mini-ctrl"
                    onClick={() => {
                      bumpActivity();
                      (
                        window as unknown as {
                          AndroidOverlay?: { stepOverlayZoom?: (dir: number) => void };
                        }
                      ).AndroidOverlay?.stepOverlayZoom?.(-1);
                    }}
                    aria-label="Perkecil avatar"
                    title="Perkecil avatar"
                  >
                    −
                  </button>
                  <button
                    type="button"
                    className="foot-mini-ctrl"
                    onClick={() => {
                      bumpActivity();
                      (
                        window as unknown as {
                          AndroidOverlay?: { stepOverlayZoom?: (dir: number) => void };
                        }
                      ).AndroidOverlay?.stepOverlayZoom?.(1);
                    }}
                    aria-label="Perbesar avatar"
                    title="Perbesar avatar"
                  >
                    +
                  </button>
                  <button
                    type="button"
                    className={`foot-mini-ctrl ${androidRotateMode ? 'active' : ''}`}
                    onClick={() => {
                      bumpActivity();
                      setAndroidRotateMode((prev) => !prev);
                    }}
                    aria-pressed={androidRotateMode}
                    aria-label={androidRotateMode ? 'Mode geser posisi' : 'Mode putar 360 derajat'}
                    title={androidRotateMode ? 'Aktif: Putar 360° (ketuk untuk geser posisi)' : 'Ketuk untuk putar 360°'}
                  >
                    ↻
                  </button>
                </>
              )}
              {isMobile &&
                !(
                  window as unknown as {
                    AndroidOverlay?: { canDrawOverlays?: () => boolean };
                  }
                ).AndroidOverlay?.canDrawOverlays?.() && (
                  <>
                    <span className="foot-sep" aria-hidden="true" />
                    <button
                      type="button"
                      className="foot-toggle-btn"
                      onClick={() => {
                        bumpActivity();
                        const bridge = (
                          window as unknown as {
                            AndroidOverlay?: { enterFloatingMode?: () => void };
                          }
                        ).AndroidOverlay;
                        bridge?.enterFloatingMode?.();
                      }}
                      aria-label="Aktifkan izin mengambang di luar aplikasi"
                      title="Aktifkan izin overlay Android"
                    >
                      <span>Izin Overlay</span>
                    </button>
                  </>
                )}
              <span className="foot-sep" aria-hidden="true" />
              <span
                className={`status-dot ${
                  isListening
                    ? 'listening'
                    : aiState === 'thinking' || aiState === 'talking'
                      ? 'busy'
                      : performanceMode
                }`}
                aria-hidden="true"
              />
              <span className="foot-fps" title="Frame rate real-time">
                {liveFps} FPS
              </span>
            </div>
          )}
        </div>

        {isDockVisible && !isSettingsOpen && (
          <div ref={chatDockRef} className="chat-dock-wrapper">
            <ChatBubble
              agentName={config.agentName}
              bubbleTheme={config.bubbleTheme}
              activeWindowCategory={activeWindow?.category ?? 'other'}
              aiState={aiState}
              performanceMode={performanceMode}
              messages={messages}
              isOpen={isChatOpen}
              autoSpeakReplies={config.autoSpeakReplies}
              voiceModeEnabled={voiceModeEnabled}
              isListening={isListening}
              micLevel={micLevel}
              interimTranscript={interimTranscript}
              sttSupported={sttSupported}
              visionEnabled={visionEnabled}
              visionStream={visionStream}
              screenVisionEnabled={screenVisionEnabled}
              activeTimer={activeTimer}
              errorText={chatError}
              onToggleOpen={() => {
                bumpActivity();
                setIsChatOpen((prev) => !prev);
              }}
              onCollapseDock={() => {
                bumpActivity();
                setIsChatOpen(false);
                setIsDockVisible(false);
              }}
              onToggleAutoSpeak={handleToggleAutoSpeak}
              onToggleVoiceMode={handleToggleVoiceMode}
              onToggleVision={() => void handleToggleVision()}
              onAskVisionNow={handleAskVisionNow}
              onToggleScreenVision={handleToggleScreenVision}
              onAskScreenNow={handleAskScreenNow}
              onCancelTimer={() => setActiveTimer(null)}
              onTriggerListen={handleTriggerListen}
              onOpenSettings={() => {
                bumpActivity();
                setIsSettingsOpen(true);
              }}
              onSendMessage={(text) => void handleSendMessage(text)}
              onStopStreaming={handleStopStreaming}
              onClearHistory={() => {
                setMessages([]);
                setChatError(null);
              }}
              onActivity={bumpActivity}
            />
          </div>
        )}

        {avatarStatus.error && !isSettingsOpen && (
          <div className="hud-error" role="status">
            {avatarStatus.error}
          </div>
        )}

        {isSettingsOpen && (
          <div ref={settingsWrapRef} className="settings-overlay-wrap">
            <SettingsModal
              config={config}
              activeAvatarLabel={avatarStatus.label}
              memoryFacts={memoryFacts}
              onClose={() => setIsSettingsOpen(false)}
              onStartDrag={handleAvatarPointerDown}
              onSave={handleSaveConfig}
              onDeleteMemoryFact={(fact) =>
                setMemoryFacts((prev) => prev.filter((item) => item !== fact))
              }
              onImportVrm={handleImportVrm}
              onImportVrma={handleImportVrma}
              onAddCustomIdleVrma={handleAddCustomIdleVrma}
              onRemoveCustomIdleVrma={handleRemoveCustomIdleVrma}
              onSelectBuiltinAvatar={handleSelectBuiltinAvatar}
              onSelectSavedVrm={handleSelectSavedVrm}
              onPreviewDockPosition={(nextPos) =>
                setConfig((prev) => ({ ...prev, dockPosition: nextPos }))
              }
              onPreviewIdleAnimationEnabled={(enabled) =>
                setConfig((prev) => ({ ...prev, idleAnimationEnabled: enabled }))
              }
              onPreviewIdlePoseMode={(nextPoseMode) =>
                setConfig((prev) => ({ ...prev, idlePoseMode: nextPoseMode }))
              }
              onPreviewDisabledIdleKeys={(nextKeys) =>
                setConfig((prev) => ({ ...prev, disabledIdleKeys: nextKeys }))
              }
            />
          </div>
        )}
      </div>
    </main>
  );
}

export default App;
