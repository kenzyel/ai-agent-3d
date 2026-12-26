export type AiState = 'idle' | 'listening' | 'thinking' | 'talking';

export type SpeechEmotion = 'neutral' | 'happy' | 'angry' | 'sad' | 'surprised';

export type PerformanceMode = 'standby' | 'active';

export type WindowCategory = 'coding' | 'media' | 'writing' | 'browser' | 'other';

export type TtsProvider = 'piper-local' | 'edge-neural' | 'web-speech' | 'local-http' | 'online-api';

export type TtsClonePreset = 'custom-http' | 'elevenlabs' | 'fish-audio' | 'xtts-local';

export type AiProvider = 'ollama' | 'local-gguf' | 'cloud-api';

export interface LocalGgufModel {
  filename: string;
  sizeBytes: number;
  path: string;
}

export interface GgufDownloadProgress {
  filename: string;
  downloadedBytes: number;
  totalBytes: number;
  percent: number;
}

export type BubbleTheme = 'light' | 'dark';

export type DockPosition = 'left' | 'right' | 'top' | 'bottom';

export type BuiltinAvatarId = 'amber-chibi-3d' | 'custom';

export interface ActiveWindowInfo {
  title: string;
  category: WindowCategory;
  isFullscreen: boolean;
}

export interface InteractiveRegion {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface CursorTelemetry {
  normX: number;
  normY: number;
  localX?: number;
  localY?: number;
  overInteractive: boolean;
}

export interface VrmAsset {
  name: string;
  source: 'default' | 'builtin-url' | 'builtin-glb' | 'local-path' | 'browser-file';
  url?: string;
  path?: string;
  buffer?: ArrayBuffer;
}

export interface VrmaAsset {
  name: string;
  path?: string;
  buffer?: ArrayBuffer;
}

export interface VrmaLibrary {
  idle: VrmaAsset | null;
  thinking: VrmaAsset | null;
  talking: VrmaAsset | null;
  customIdles?: VrmaAsset[];
}

export interface SavedVrmEntry {
  name: string;
  path: string;
}

export interface AgentConfig {
  agentName: string;
  systemPrompt: string;
  aiProvider: AiProvider;
  ollamaBaseUrl: string;
  ollamaModel: string;
  localGgufModel: string;
  cloudApiUrl: string;
  cloudApiKey: string;
  cloudModel: string;
  builtinAvatar: BuiltinAvatarId;
  avatarScale: number;
  idleAnimationEnabled: boolean;
  idlePoseMode: number;
  disabledIdleKeys: string[];
  vrmPath: string | null;
  vrmName: string | null;
  recentVrms: SavedVrmEntry[];
  idleVrmaPath: string | null;
  idleVrmaName: string | null;
  thinkingVrmaPath: string | null;
  thinkingVrmaName: string | null;
  talkingVrmaPath: string | null;
  talkingVrmaName: string | null;
  customIdleVrmas: SavedVrmEntry[];
  // Fase 3: Screen Context & Hybrid Voice (STT / TTS)
  autoHideFullscreen: boolean;
  autoSpeakReplies: boolean;
  bubbleTheme: BubbleTheme;
  dockPosition: DockPosition;
  sttLang: string;
  ttsProvider: TtsProvider;
  ttsVoiceName: string;
  ttsRate: number;
  ttsEndpointUrl: string;
  ttsApiKey: string;
  ttsModel: string;
  ttsClonePreset: TtsClonePreset;
  ttsCloneRefAudioPath: string | null;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  toolNote?: string;
}

export interface OllamaModelInfo {
  name: string;
  sizeBytes?: number;
}
