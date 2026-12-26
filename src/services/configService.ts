import type { AgentConfig } from '../types/overlay';
import { isAndroidRuntime, readPersistedConfigRaw, writePersistedConfigRaw } from './tauriBridge';

export const DEFAULT_AGENT_CONFIG: AgentConfig = {
  agentName: 'Asisten',
  systemPrompt:
    'Kamu adalah asisten desktop 3D yang ramah, ringkas, dan membantu. Jawab dalam bahasa yang digunakan pengguna secara natural dan singkat (maksimal 2-4 kalimat kecuali diminta detail). Gunakan tool OS jika pengguna meminta membuka aplikasi, membuka tautan web, atau menutup aplikasi agen.',
  aiProvider: 'ollama',
  ollamaBaseUrl: 'http://localhost:11434',
  ollamaModel: 'gemma4:e4b',
  localGgufModel: '',
  cloudApiUrl: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
  cloudApiKey: '',
  cloudModel: 'gemini-2.5-flash',
  builtinAvatar: 'amber-chibi-3d',
  avatarScale: 1.0,
  idleAnimationEnabled: true,
  idlePoseMode: 0,
  disabledIdleKeys: [],
  vrmPath: null,
  vrmName: null,
  recentVrms: [],
  idleVrmaPath: null,
  idleVrmaName: null,
  thinkingVrmaPath: null,
  thinkingVrmaName: null,
  talkingVrmaPath: null,
  talkingVrmaName: null,
  customIdleVrmas: [],
  autoHideFullscreen: true,
  autoSpeakReplies: true,
  bubbleTheme: 'dark',
  dockPosition: 'left',
  sttLang: 'id-ID',
  ttsProvider: 'piper-local',
  ttsVoiceName: 'auto',
  ttsRate: 1.0,
  ttsEndpointUrl: 'http://localhost:5000/api/tts',
  ttsApiKey: '',
  ttsModel: 'tts-1',
  ttsClonePreset: 'custom-http',
  ttsCloneRefAudioPath: null,
};

export async function loadAgentConfig(): Promise<AgentConfig> {
  try {
    const raw = await readPersistedConfigRaw();
    if (!raw.trim()) {
      return { ...DEFAULT_AGENT_CONFIG };
    }
    const parsed = JSON.parse(raw) as Partial<AgentConfig>;
    const onAndroid = isAndroidRuntime();
    return {
      ...DEFAULT_AGENT_CONFIG,
      ...parsed,
      aiProvider:
        parsed.aiProvider === 'local-gguf' ||
        parsed.aiProvider === 'cloud-api' ||
        parsed.aiProvider === 'ollama'
          ? parsed.aiProvider
          : onAndroid
            ? 'local-gguf'
            : DEFAULT_AGENT_CONFIG.aiProvider,
      ttsProvider:
        onAndroid && (!parsed.ttsProvider || parsed.ttsProvider === 'piper-local')
          ? 'web-speech'
          : parsed.ttsProvider ?? DEFAULT_AGENT_CONFIG.ttsProvider,
      recentVrms: Array.isArray(parsed.recentVrms) ? parsed.recentVrms.slice(0, 8) : [],
      customIdleVrmas: Array.isArray(parsed.customIdleVrmas)
        ? parsed.customIdleVrmas.slice(0, 32)
        : [],
      avatarScale:
        typeof parsed.avatarScale === 'number' &&
        parsed.avatarScale >= 0.6 &&
        parsed.avatarScale <= 2.2
          ? parsed.avatarScale
          : DEFAULT_AGENT_CONFIG.avatarScale,
      builtinAvatar:
        parsed.builtinAvatar === 'custom' || parsed.builtinAvatar === 'amber-chibi-3d'
          ? parsed.builtinAvatar
          : DEFAULT_AGENT_CONFIG.builtinAvatar,
      idleAnimationEnabled:
        typeof parsed.idleAnimationEnabled === 'boolean'
          ? parsed.idleAnimationEnabled
          : DEFAULT_AGENT_CONFIG.idleAnimationEnabled,
      idlePoseMode:
        typeof parsed.idlePoseMode === 'number' &&
        Number.isInteger(parsed.idlePoseMode) &&
        parsed.idlePoseMode >= 0 &&
        parsed.idlePoseMode <= 64
          ? parsed.idlePoseMode
          : DEFAULT_AGENT_CONFIG.idlePoseMode,
      disabledIdleKeys: Array.isArray(parsed.disabledIdleKeys)
        ? parsed.disabledIdleKeys.filter((k): k is string => typeof k === 'string')
        : [],
      dockPosition:
        parsed.dockPosition === 'right' ||
        parsed.dockPosition === 'top' ||
        parsed.dockPosition === 'bottom' ||
        parsed.dockPosition === 'left'
          ? parsed.dockPosition
          : DEFAULT_AGENT_CONFIG.dockPosition,
      autoHideFullscreen:
        typeof parsed.autoHideFullscreen === 'boolean'
          ? parsed.autoHideFullscreen
          : DEFAULT_AGENT_CONFIG.autoHideFullscreen,
      autoSpeakReplies:
        typeof parsed.autoSpeakReplies === 'boolean'
          ? parsed.autoSpeakReplies
          : DEFAULT_AGENT_CONFIG.autoSpeakReplies,
      ttsRate:
        typeof parsed.ttsRate === 'number' && parsed.ttsRate >= 0.5 && parsed.ttsRate <= 2.0
          ? parsed.ttsRate
          : DEFAULT_AGENT_CONFIG.ttsRate,
      ttsClonePreset:
        parsed.ttsClonePreset === 'elevenlabs' ||
        parsed.ttsClonePreset === 'fish-audio' ||
        parsed.ttsClonePreset === 'xtts-local' ||
        parsed.ttsClonePreset === 'custom-http'
          ? parsed.ttsClonePreset
          : DEFAULT_AGENT_CONFIG.ttsClonePreset,
      ttsCloneRefAudioPath:
        typeof parsed.ttsCloneRefAudioPath === 'string' && parsed.ttsCloneRefAudioPath.trim()
          ? parsed.ttsCloneRefAudioPath.trim()
          : null,
    };
  } catch (err) {
    console.warn('Failed to load agent config, using defaults:', err);
    return { ...DEFAULT_AGENT_CONFIG };
  }
}

export async function saveAgentConfig(config: AgentConfig): Promise<void> {
  const sanitized: AgentConfig = {
    agentName: config.agentName.trim() || DEFAULT_AGENT_CONFIG.agentName,
    systemPrompt: config.systemPrompt.trim() || DEFAULT_AGENT_CONFIG.systemPrompt,
    aiProvider:
      config.aiProvider === 'local-gguf' || config.aiProvider === 'cloud-api'
        ? config.aiProvider
        : 'ollama',
    ollamaBaseUrl:
      config.ollamaBaseUrl.trim().replace(/\/+$/, '') || DEFAULT_AGENT_CONFIG.ollamaBaseUrl,
    ollamaModel: config.ollamaModel.trim() || DEFAULT_AGENT_CONFIG.ollamaModel,
    localGgufModel: (config.localGgufModel ?? '').trim(),
    cloudApiUrl:
      (config.cloudApiUrl ?? '').trim() || DEFAULT_AGENT_CONFIG.cloudApiUrl,
    cloudApiKey: (config.cloudApiKey ?? '').trim(),
    cloudModel: (config.cloudModel ?? '').trim() || DEFAULT_AGENT_CONFIG.cloudModel,
    builtinAvatar: config.builtinAvatar === 'custom' ? 'custom' : 'amber-chibi-3d',
    avatarScale: Math.max(0.6, Math.min(2.2, Number(config.avatarScale) || 1.0)),
    idleAnimationEnabled: Boolean(config.idleAnimationEnabled),
    idlePoseMode: Math.max(0, Math.min(64, Math.round(Number(config.idlePoseMode) || 0))),
    disabledIdleKeys: Array.isArray(config.disabledIdleKeys)
      ? Array.from(new Set(config.disabledIdleKeys.filter((k) => typeof k === 'string')))
      : [],
    vrmPath: config.vrmPath,
    vrmName: config.vrmName,
    recentVrms: config.recentVrms.slice(0, 8),
    idleVrmaPath: config.idleVrmaPath,
    idleVrmaName: config.idleVrmaName,
    thinkingVrmaPath: config.thinkingVrmaPath,
    thinkingVrmaName: config.thinkingVrmaName,
    talkingVrmaPath: config.talkingVrmaPath,
    talkingVrmaName: config.talkingVrmaName,
    customIdleVrmas: Array.isArray(config.customIdleVrmas)
      ? config.customIdleVrmas.slice(0, 32)
      : [],
    autoHideFullscreen: Boolean(config.autoHideFullscreen),
    autoSpeakReplies: Boolean(config.autoSpeakReplies),
    bubbleTheme: config.bubbleTheme === 'dark' ? 'dark' : 'light',
    dockPosition:
      config.dockPosition === 'right' ||
      config.dockPosition === 'top' ||
      config.dockPosition === 'bottom'
        ? config.dockPosition
        : 'left',
    sttLang: config.sttLang.trim() || DEFAULT_AGENT_CONFIG.sttLang,
    ttsProvider: config.ttsProvider,
    ttsVoiceName: config.ttsVoiceName.trim(),
    ttsRate: Math.max(0.5, Math.min(2.0, Number(config.ttsRate) || 1.0)),
    ttsEndpointUrl: config.ttsEndpointUrl.trim(),
    ttsApiKey: config.ttsApiKey.trim(),
    ttsModel: config.ttsModel.trim() || DEFAULT_AGENT_CONFIG.ttsModel,
    ttsClonePreset:
      config.ttsClonePreset === 'elevenlabs' ||
      config.ttsClonePreset === 'fish-audio' ||
      config.ttsClonePreset === 'xtts-local'
        ? config.ttsClonePreset
        : 'custom-http',
    ttsCloneRefAudioPath: config.ttsCloneRefAudioPath?.trim() || null,
  };

  await writePersistedConfigRaw(JSON.stringify(sanitized, null, 2));
}

export function registerRecentVrm(
  config: AgentConfig,
  entry: { name: string; path: string },
): AgentConfig {
  const filtered = config.recentVrms.filter((item) => item.path !== entry.path);
  return {
    ...config,
    builtinAvatar: 'custom',
    vrmPath: entry.path,
    vrmName: entry.name,
    recentVrms: [entry, ...filtered].slice(0, 8),
  };
}
