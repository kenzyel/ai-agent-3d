import type { AgentConfig, SpeechEmotion } from '../types/overlay';
import {
  isTauriRuntime,
  readAudioSampleBase64,
  synthesizeEdgeTts,
  synthesizePiperTts,
  ttsProxyHttp,
} from './tauriBridge';

export interface EdgeNeuralVoiceOption {
  id: string;
  label: string;
  edgeName: string;
}

export const EDGE_NEURAL_VOICES: readonly EdgeNeuralVoiceOption[] = [
  {
    id: 'id-ID-GadisNeural',
    label: 'Gadis — Indonesia (Perempuan Natural)',
    edgeName: 'Microsoft Server Speech Text to Speech Voice (id-ID, GadisNeural)',
  },
  {
    id: 'id-ID-ArdiNeural',
    label: 'Ardi — Indonesia (Laki-laki Natural)',
    edgeName: 'Microsoft Server Speech Text to Speech Voice (id-ID, ArdiNeural)',
  },
  {
    id: 'en-US-AnaNeural',
    label: 'Ana — English (Cute / Chibi)',
    edgeName: 'Microsoft Server Speech Text to Speech Voice (en-US, AnaNeural)',
  },
  {
    id: 'en-US-AriaNeural',
    label: 'Aria — English (Expressive)',
    edgeName: 'Microsoft Server Speech Text to Speech Voice (en-US, AriaNeural)',
  },
  {
    id: 'ja-JP-NanamiNeural',
    label: 'Nanami — Jepang (Anime Natural)',
    edgeName: 'Microsoft Server Speech Text to Speech Voice (ja-JP, NanamiNeural)',
  },
  {
    id: 'ja-JP-KeitaNeural',
    label: 'Keita — Jepang (Laki-laki)',
    edgeName: 'Microsoft Server Speech Text to Speech Voice (ja-JP, KeitaNeural)',
  },
] as const;

function resolveEdgeVoiceName(config: AgentConfig): string {
  const byId = EDGE_NEURAL_VOICES.find((v) => v.id === config.ttsVoiceName);
  if (byId) return byId.edgeName;
  if (config.ttsVoiceName.startsWith('Microsoft Server Speech')) {
    return config.ttsVoiceName;
  }
  if (config.sttLang.startsWith('ja')) return EDGE_NEURAL_VOICES[4].edgeName;
  if (config.sttLang.startsWith('en')) return EDGE_NEURAL_VOICES[2].edgeName;
  return EDGE_NEURAL_VOICES[0].edgeName;
}

export interface TtsCallbacks {
  onStart?: () => void;
  onEnd?: () => void;
  onEmotionChange?: (emotion: SpeechEmotion) => void;
  onError?: (message: string) => void;
}

interface EmotionProsody {
  rateMult: number;
  pitchFactor: number;
  piperNoiseScale: number;
  piperNoiseW: number;
  edgePitch: number;
  webPitch: number;
}

const EMOTION_PROSODY: Record<SpeechEmotion, EmotionProsody> = {
  neutral: {
    rateMult: 1.0,
    pitchFactor: 1.0,
    piperNoiseScale: 0.667,
    piperNoiseW: 0.8,
    edgePitch: 0,
    webPitch: 1.0,
  },
  happy: {
    rateMult: 1.07,
    pitchFactor: 1.06,
    piperNoiseScale: 0.82,
    piperNoiseW: 0.94,
    edgePitch: 6,
    webPitch: 1.14,
  },
  angry: {
    rateMult: 1.11,
    pitchFactor: 0.93,
    piperNoiseScale: 0.88,
    piperNoiseW: 0.7,
    edgePitch: -5,
    webPitch: 0.86,
  },
  sad: {
    rateMult: 0.86,
    pitchFactor: 0.94,
    piperNoiseScale: 0.44,
    piperNoiseW: 0.62,
    edgePitch: -7,
    webPitch: 0.88,
  },
  surprised: {
    rateMult: 1.06,
    pitchFactor: 1.08,
    piperNoiseScale: 0.86,
    piperNoiseW: 0.96,
    edgePitch: 8,
    webPitch: 1.18,
  },
};

/**
 * Infers conversational emotion from emojis, punctuation, and Indonesian/English cues
 * BEFORE emojis are stripped from spoken text.
 */
export function detectSpeechEmotion(rawText: string): SpeechEmotion {
  const t = rawText.trim();
  if (!t) return 'neutral';

  // 1. Explicit emoji cues (highest signal)
  if (/[😠😡🤬😤💢😒]/.test(t)) return 'angry';
  if (/[😢😭😔😞☹️🙁💔😿🥺]/.test(t)) return 'sad';
  if (/[😮😲😱🤯😳]/.test(t)) return 'surprised';
  if (/[😂🤣😆😄😁😊🙂🥰😍🥳🤩✨🎉❤️💕👍]/.test(t)) return 'happy';

  // 2. Conversational text cues (Indonesian + English)
  const lower = t.toLowerCase();
  if (/\b(wkwk\w*|haha\w*|hehe\w*|hihi\w*|ketawa|ngakak|lucu banget|senang|asyik|hore|yeay|mantap|keren banget|selamat)\b/.test(lower)) {
    return 'happy';
  }
  if (/\b(marah|kesal|sebel|menyebalkan|geram|awas ya|hentikan sekarang|nggak sopan)\b/.test(lower)) {
    return 'angry';
  }
  if (/\b(maaf banget|mohon maaf|sedih|kasihan|turut berduka|sayang sekali|kecewa|menangis|galau)\b/.test(lower)) {
    return 'sad';
  }
  if (/\b(wah|wow|astaga|waduh|kaget|seriusan|masa sih|luar biasa)\b/.test(lower) || /!\?|\?!/.test(t)) {
    return 'surprised';
  }

  return 'neutral';
}

export interface SystemVoiceOption {
  name: string;
  lang: string;
}

let activeAudio: HTMLAudioElement | null = null;
let activeObjectUrl: string | null = null;

function sanitizeForSpeech(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, ' kode ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    // Strip all Unicode emojis, pictographs, regional flags, skin-tone modifiers, ZWJ & variation selectors
    .replace(/[\p{Extended_Pictographic}\p{Emoji_Presentation}\uFE0E\uFE0F\u200D\u20E3]/gu, ' ')
    // Strip common ASCII emoticons like :), :D, :(, ;), ^_^, T_T, >_<, XD
    .replace(/(^|\s)(?:[:;=8][-o*']?[)D(\][pP/\\|]|[\^><][_-][\^><]|T_T|xD|XD)(?=\s|$|[.,!?])/g, '$1')
    .replace(/[*_~#>]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function stopSpeaking(): void {
  if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
    window.speechSynthesis.cancel();
  }
  const androidBridge =
    typeof window !== 'undefined'
      ? (window as unknown as { AndroidOverlay?: { stopNativeSpeech?: () => void } }).AndroidOverlay
      : undefined;
  androidBridge?.stopNativeSpeech?.();
  if (activeAudio) {
    activeAudio.pause();
    activeAudio.src = '';
    activeAudio = null;
  }
  if (activeObjectUrl) {
    URL.revokeObjectURL(activeObjectUrl);
    activeObjectUrl = null;
  }
}

export function listSystemVoices(): SystemVoiceOption[] {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
    return [];
  }
  return window.speechSynthesis.getVoices().map((v) => ({
    name: v.name,
    lang: v.lang,
  }));
}

function speakWithWebSpeech(
  cleanText: string,
  config: AgentConfig,
  callbacks: TtsCallbacks,
  emotion: SpeechEmotion = 'neutral',
): Promise<void> {
  return new Promise((resolve) => {
    const prosody = EMOTION_PROSODY[emotion];
    const rate = Math.max(0.5, Math.min(2.0, (config.ttsRate || 1.0) * prosody.rateMult));
    const lang = config.sttLang || 'id-ID';

    // Native Android TextToSpeech bridge (Android WebView does not expose window.speechSynthesis)
    const win = typeof window !== 'undefined'
      ? (window as unknown as {
          AndroidOverlay?: {
            isNativeTtsAvailable?: () => boolean;
            speakNative?: (text: string, lang: string, rate: number, pitch: number) => boolean;
          };
          __onAndroidTtsDone?: (() => void) | null;
        })
      : undefined;

    if (win?.AndroidOverlay?.speakNative) {
      let finished = false;
      const done = () => {
        if (finished) return;
        finished = true;
        win.__onAndroidTtsDone = null;
        callbacks.onEnd?.();
        resolve();
      };
      win.__onAndroidTtsDone = done;
      callbacks.onStart?.();
      const ok = win.AndroidOverlay.speakNative(cleanText, lang, rate, prosody.webPitch);
      if (!ok) {
        callbacks.onError?.('Mesin suara (TTS) Android belum siap. Coba lagi sebentar.');
        done();
        return;
      }
      // Safety timeout in case Android TTS callback is skipped on an OEM device
      const estMs = Math.max(4000, Math.min(35000, cleanText.length * 140));
      window.setTimeout(done, estMs);
      return;
    }

    if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
      callbacks.onError?.('Web Speech Synthesis tidak tersedia di sistem ini.');
      callbacks.onEnd?.();
      resolve();
      return;
    }

    const utterance = new SpeechSynthesisUtterance(cleanText);
    utterance.rate = rate;
    utterance.pitch = prosody.webPitch;
    utterance.lang = lang;

    const voices = window.speechSynthesis.getVoices();
    const chosen =
      voices.find((v) => v.name === config.ttsVoiceName) ??
      voices.find((v) => v.lang.toLowerCase().startsWith(utterance.lang.toLowerCase().slice(0, 2)));
    if (chosen) {
      utterance.voice = chosen;
    }

    utterance.onstart = () => callbacks.onStart?.();
    utterance.onend = () => {
      callbacks.onEnd?.();
      resolve();
    };
    utterance.onerror = (event) => {
      if (event.error !== 'interrupted' && event.error !== 'canceled') {
        callbacks.onError?.(`TTS lokal gagal: ${event.error}`);
      }
      callbacks.onEnd?.();
      resolve();
    };

    window.speechSynthesis.speak(utterance);
  });
}

let cachedRefAudio: { path: string; base64: string } | null = null;

async function getReferenceAudioBase64(path: string | null): Promise<string | null> {
  if (!path || !isTauriRuntime()) return null;
  if (cachedRefAudio && cachedRefAudio.path === path) {
    return cachedRefAudio.base64;
  }
  try {
    const b64 = await readAudioSampleBase64(path);
    cachedRefAudio = { path, base64: b64 };
    return b64;
  } catch (err) {
    console.warn('Gagal membaca sampel audio referensi voice cloning:', err);
    return null;
  }
}

async function fetchCustomTtsAudioBlob(
  cleanText: string,
  config: AgentConfig,
  effectiveSpeed: number,
): Promise<Blob> {
  const preset = config.ttsClonePreset || 'custom-http';
  const voiceId = config.ttsVoiceName.trim();
  const apiKey = config.ttsApiKey.trim();
  const model = config.ttsModel.trim();

  let url = config.ttsEndpointUrl.trim();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  let payload: Record<string, unknown>;

  if (preset === 'elevenlabs') {
    const resolvedVoice = voiceId || '21m00Tcm4TlvDq8ikWAM';
    url = url
      ? url.replace('{voice_id}', encodeURIComponent(resolvedVoice))
      : `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(resolvedVoice)}`;
    if (apiKey) headers['xi-api-key'] = apiKey;
    headers.Accept = 'audio/mpeg';
    payload = {
      text: cleanText,
      model_id: model || 'eleven_multilingual_v2',
      voice_settings: { stability: 0.5, similarity_boost: 0.78 },
    };
  } else if (preset === 'fish-audio') {
    url = url || 'https://api.fish.audio/v1/tts';
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
    payload = {
      text: cleanText,
      reference_id: voiceId || undefined,
      format: 'mp3',
    };
  } else if (preset === 'xtts-local') {
    url = url || 'http://127.0.0.1:8020/tts_to_audio';
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
    const refBase64 = await getReferenceAudioBase64(config.ttsCloneRefAudioPath);
    payload = {
      text: cleanText,
      input: cleanText,
      language: config.sttLang.slice(0, 2).toLowerCase() || 'id',
      speaker_wav: config.ttsCloneRefAudioPath || voiceId || undefined,
      reference_audio_base64: refBase64 || undefined,
      voice: voiceId || undefined,
      speed: effectiveSpeed,
    };
  } else {
    if (!url) {
      throw new Error('URL endpoint TTS / VoiceStudio belum diisi di Pengaturan.');
    }
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
    const refBase64 = await getReferenceAudioBase64(config.ttsCloneRefAudioPath);
    payload =
      config.ttsProvider === 'online-api'
        ? {
            model: model || 'tts-1',
            input: cleanText,
            text: cleanText,
            voice: voiceId || 'alloy',
            speed: effectiveSpeed,
            ...(refBase64 ? { reference_audio_base64: refBase64 } : {}),
          }
        : {
            text: cleanText,
            input: cleanText,
            voice: voiceId || undefined,
            speaker_wav: config.ttsCloneRefAudioPath || undefined,
            reference_audio_base64: refBase64 || undefined,
            speed: effectiveSpeed,
          };
  }

  const bodyStr = JSON.stringify(payload);

  if (isTauriRuntime()) {
    const buffer = await ttsProxyHttp(url, headers, bodyStr);
    const view = new Uint8Array(buffer, 0, Math.min(4, buffer.byteLength));
    const isWav =
      view.length >= 4 &&
      view[0] === 0x52 &&
      view[1] === 0x49 &&
      view[2] === 0x46 &&
      view[3] === 0x46;
    return new Blob([buffer], { type: isWav ? 'audio/wav' : 'audio/mpeg' });
  }

  const res = await fetch(url, { method: 'POST', headers, body: bodyStr });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(errText || `HTTP ${res.status}`);
  }
  return res.blob();
}

async function speakWithHttpEndpoint(
  cleanText: string,
  config: AgentConfig,
  callbacks: TtsCallbacks,
  emotion: SpeechEmotion = 'neutral',
): Promise<void> {
  try {
    const prosody = EMOTION_PROSODY[emotion];
    const blob = await fetchCustomTtsAudioBlob(
      cleanText,
      config,
      (config.ttsRate || 1.0) * prosody.rateMult,
    );
    const url = URL.createObjectURL(blob);
    callbacks.onEmotionChange?.(emotion);
    await playBlobUrlOnce(url, () => callbacks.onStart?.(), 1.0);
    callbacks.onEnd?.();
  } catch (err) {
    stopSpeaking();
    const msg = err instanceof Error ? err.message : 'Gagal menghubungi server TTS.';
    callbacks.onError?.(`TTS (${config.ttsProvider}) error: ${msg}`);
    callbacks.onEnd?.();
  }
}

async function speakWithEdgeNeural(
  cleanText: string,
  config: AgentConfig,
  callbacks: TtsCallbacks,
  emotion: SpeechEmotion = 'neutral',
): Promise<void> {
  if (!isTauriRuntime()) {
    await speakWithWebSpeech(cleanText, config, callbacks, emotion);
    return;
  }

  try {
    const prosody = EMOTION_PROSODY[emotion];
    const voiceName = resolveEdgeVoiceName(config);
    const mp3Buffer = await synthesizeEdgeTts(
      cleanText,
      voiceName,
      (config.ttsRate || 1.0) * prosody.rateMult,
      prosody.edgePitch,
    );
    if (!mp3Buffer || mp3Buffer.byteLength === 0) {
      throw new Error('Audio kosong dari Edge Neural TTS.');
    }

    const blob = new Blob([mp3Buffer], { type: 'audio/mpeg' });
    const url = URL.createObjectURL(blob);
    callbacks.onEmotionChange?.(emotion);
    await playBlobUrlOnce(url, () => callbacks.onStart?.(), 1.0);
    callbacks.onEnd?.();
  } catch (err) {
    console.warn('Edge Neural TTS gagal, fallback ke Web Speech offline:', err);
    await speakWithWebSpeech(cleanText, config, callbacks, emotion);
  }
}

const PIPER_ID_MALE_VIRTUAL = 'id_ID-cowok';
const PIPER_ID_MALE_PITCH = 0.84;

function resolvePiperModelSpec(
  cleanText: string,
  config: AgentConfig,
): { modelId: string; basePitch: number } {
  const chosen = config.ttsVoiceName.trim();
  if (chosen === PIPER_ID_MALE_VIRTUAL) {
    return { modelId: 'id_ID-news_tts-medium', basePitch: PIPER_ID_MALE_PITCH };
  }
  if (chosen && chosen !== 'auto' && !chosen.includes('Neural')) {
    return { modelId: chosen, basePitch: 1.0 };
  }
  // Auto-detect Indonesian vs English so Piper seamlessly switches between local models
  const lower = cleanText.toLowerCase();
  const enHits = (
    lower.match(
      /\b(the|is|are|you|your|have|with|this|that|hello|here|please|thank|thanks|can|will|what|how|from|for|and|but|sure|done|ready|okay)\b/g,
    ) ?? []
  ).length;
  const idHits = (
    lower.match(
      /\b(yang|dan|di|ke|dari|ini|itu|aku|kamu|saya|anda|bisa|tidak|gak|nggak|sudah|ada|untuk|dengan|atau|halo|terima|kasih|bantu|buka|layar)\b/g,
    ) ?? []
  ).length;
  if (enHits >= 2 && enHits > idHits) {
    return { modelId: 'en_US-ryan-medium', basePitch: 1.0 };
  }
  return { modelId: 'id_ID-news_tts-medium', basePitch: 1.0 };
}

async function speakWithPiperLocal(
  cleanText: string,
  config: AgentConfig,
  callbacks: TtsCallbacks,
  emotion: SpeechEmotion = 'neutral',
): Promise<void> {
  if (!isTauriRuntime()) {
    await speakWithWebSpeech(cleanText, config, callbacks, emotion);
    return;
  }

  try {
    const prosody = EMOTION_PROSODY[emotion];
    const { modelId, basePitch } = resolvePiperModelSpec(cleanText, config);
    const totalPitch = basePitch * prosody.pitchFactor;
    // Compensate Piper length_scale for totalPitch so speaking speed stays natural while pitch shifts cleanly
    const effectiveRate = ((config.ttsRate || 1.0) * prosody.rateMult) / totalPitch;
    const wavBuffer = await synthesizePiperTts(
      cleanText,
      effectiveRate,
      modelId,
      prosody.piperNoiseScale,
      prosody.piperNoiseW,
    );
    if (!wavBuffer || wavBuffer.byteLength === 0) {
      throw new Error('Audio kosong dari Piper TTS lokal.');
    }
    const url = URL.createObjectURL(new Blob([wavBuffer], { type: 'audio/wav' }));
    callbacks.onEmotionChange?.(emotion);
    await playBlobUrlOnce(url, () => callbacks.onStart?.(), totalPitch);
    callbacks.onEnd?.();
  } catch (err) {
    console.warn('Piper TTS lokal gagal, fallback ke Web Speech:', err);
    await speakWithWebSpeech(cleanText, config, callbacks, emotion);
  }
}

export async function speakText(
  text: string,
  config: AgentConfig,
  callbacks: TtsCallbacks = {},
): Promise<void> {
  stopSpeaking();
  const emotion = detectSpeechEmotion(text);
  const cleanText = sanitizeForSpeech(text);
  if (!cleanText) {
    callbacks.onEnd?.();
    return;
  }

  if (config.ttsProvider === 'piper-local') {
    await speakWithPiperLocal(cleanText, config, callbacks, emotion);
    return;
  }

  if (config.ttsProvider === 'edge-neural') {
    await speakWithEdgeNeural(cleanText, config, callbacks, emotion);
    return;
  }

  if (config.ttsProvider === 'web-speech') {
    callbacks.onEmotionChange?.(emotion);
    await speakWithWebSpeech(cleanText, config, callbacks, emotion);
    return;
  }

  callbacks.onEmotionChange?.(emotion);
  await speakWithHttpEndpoint(cleanText, config, callbacks, emotion);
}

export interface StreamingSpeechQueue {
  pushToken: (token: string) => void;
  finish: () => Promise<void>;
  cancel: () => void;
}

async function prefetchAudioUrl(
  cleanText: string,
  config: AgentConfig,
  emotion: SpeechEmotion,
): Promise<string | null> {
  const prosody = EMOTION_PROSODY[emotion];

  if (config.ttsProvider === 'piper-local' && isTauriRuntime()) {
    try {
      const { modelId, basePitch } = resolvePiperModelSpec(cleanText, config);
      const totalPitch = basePitch * prosody.pitchFactor;
      const effectiveRate = ((config.ttsRate || 1.0) * prosody.rateMult) / totalPitch;
      const wavBuffer = await synthesizePiperTts(
        cleanText,
        effectiveRate,
        modelId,
        prosody.piperNoiseScale,
        prosody.piperNoiseW,
      );
      if (wavBuffer && wavBuffer.byteLength > 0) {
        return URL.createObjectURL(new Blob([wavBuffer], { type: 'audio/wav' }));
      }
    } catch (err) {
      console.warn('Prefetch Piper TTS lokal gagal, fallback ke Web Speech:', err);
    }
    return null;
  }

  if (config.ttsProvider === 'edge-neural' && isTauriRuntime()) {
    try {
      const voiceName = resolveEdgeVoiceName(config);
      const mp3Buffer = await synthesizeEdgeTts(
        cleanText,
        voiceName,
        (config.ttsRate || 1.0) * prosody.rateMult,
        prosody.edgePitch,
      );
      if (mp3Buffer && mp3Buffer.byteLength > 0) {
        return URL.createObjectURL(new Blob([mp3Buffer], { type: 'audio/mpeg' }));
      }
    } catch (err) {
      console.warn('Prefetch Edge Neural TTS gagal, fallback ke Web Speech:', err);
    }
    return null;
  }

  if (config.ttsProvider === 'local-http' || config.ttsProvider === 'online-api') {
    try {
      const blob = await fetchCustomTtsAudioBlob(
        cleanText,
        config,
        (config.ttsRate || 1.0) * prosody.rateMult,
      );
      return URL.createObjectURL(blob);
    } catch (err) {
      console.warn('Prefetch custom/cloned TTS gagal, fallback ke Web Speech:', err);
      return null;
    }
  }

  return null;
}

function playBlobUrlOnce(
  url: string,
  onPlayStart?: () => void,
  pitchFactor = 1.0,
): Promise<void> {
  return new Promise<void>((resolve) => {
    const audio = new Audio(url);
    activeAudio = audio;
    activeObjectUrl = url;

    if (pitchFactor !== 1.0) {
      const a = audio as HTMLAudioElement & {
        preservesPitch?: boolean;
        webkitPreservesPitch?: boolean;
      };
      a.preservesPitch = false;
      a.webkitPreservesPitch = false;
      audio.playbackRate = pitchFactor;
    }

    const cleanup = () => {
      if (activeAudio === audio) activeAudio = null;
      if (activeObjectUrl === url) activeObjectUrl = null;
      URL.revokeObjectURL(url);
    };

    audio.onplay = () => onPlayStart?.();
    audio.onended = () => {
      cleanup();
      resolve();
    };
    audio.onerror = () => {
      cleanup();
      resolve();
    };
    void audio.play().catch(() => {
      cleanup();
      resolve();
    });
  });
}

/**
 * Low-latency serialized sentence-streaming TTS queue with automatic emotion prosody:
 * Strips emojis so they are never spoken, detects sentence emotion (happy/angry/sad/surprised/neutral),
 * modulates Piper/Edge/WebSpeech voice tone, and notifies the 3D avatar to match its facial expression.
 */
export function createStreamingSpeechQueue(
  config: AgentConfig,
  callbacks: TtsCallbacks = {},
): StreamingSpeechQueue {
  stopSpeaking();
  let cancelled = false;
  let started = false;
  let buffer = '';
  let emittedCount = 0;

  interface QueueItem {
    text: string;
    emotion: SpeechEmotion;
    url: string | null;
    readyPromise: Promise<void>;
  }

  const queue: QueueItem[] = [];
  let synthChain: Promise<void> = Promise.resolve();
  let drainPromise: Promise<void> | null = null;

  const notifyStartOnce = () => {
    if (!started && !cancelled) {
      started = true;
      callbacks.onStart?.();
    }
  };

  const drain = async () => {
    while (queue.length > 0 && !cancelled) {
      const item = queue.shift()!;
      await item.readyPromise;
      if (cancelled) {
        if (item.url) URL.revokeObjectURL(item.url);
        break;
      }
      callbacks.onEmotionChange?.(item.emotion);
      const basePitch =
        config.ttsProvider === 'piper-local' && config.ttsVoiceName.trim() === PIPER_ID_MALE_VIRTUAL
          ? PIPER_ID_MALE_PITCH
          : 1.0;
      const pitchFactor =
        config.ttsProvider === 'piper-local'
          ? basePitch * EMOTION_PROSODY[item.emotion].pitchFactor
          : 1.0;
      if (item.url) {
        await playBlobUrlOnce(item.url, notifyStartOnce, pitchFactor);
      } else {
        await speakWithWebSpeech(
          item.text,
          config,
          { onStart: notifyStartOnce },
          item.emotion,
        );
      }
    }
    drainPromise = null;
  };

  const enqueueChunk = (rawChunk: string) => {
    const emotion = detectSpeechEmotion(rawChunk);
    const clean = sanitizeForSpeech(rawChunk);
    if (!clean || cancelled) return;
    emittedCount += 1;

    const item: QueueItem = {
      text: clean,
      emotion,
      url: null,
      readyPromise: Promise.resolve(),
    };

    if (config.ttsProvider !== 'web-speech') {
      const thisItemPromise = synthChain.then(async () => {
        if (cancelled) return;
        item.url = await prefetchAudioUrl(item.text, config, item.emotion);
      });
      item.readyPromise = thisItemPromise;
      synthChain = thisItemPromise;
    }

    queue.push(item);
    if (!drainPromise) {
      drainPromise = drain();
    }
  };

  const extractReadyChunks = () => {
    // Require whitespace or newline after sentence punctuation so abbreviations/numbers don't split prematurely
    while (true) {
      const sentenceMatch = buffer.match(/^([\s\S]*?[.!?])\s+/);
      if (sentenceMatch && sentenceMatch[1].trim().length >= 8) {
        enqueueChunk(sentenceMatch[1]);
        buffer = buffer.slice(sentenceMatch[0].length);
        continue;
      }
      const newlineMatch = buffer.match(/^([\s\S]+?)\n+/);
      if (newlineMatch && newlineMatch[1].trim().length >= 8) {
        enqueueChunk(newlineMatch[1]);
        buffer = buffer.slice(newlineMatch[0].length);
        continue;
      }
      if (emittedCount === 0 && buffer.length >= 36) {
        const clauseMatch = buffer.match(/^([\s\S]{24,}?[,;:])\s+/);
        if (clauseMatch) {
          enqueueChunk(clauseMatch[1]);
          buffer = buffer.slice(clauseMatch[0].length);
          continue;
        }
      }
      break;
    }
  };

  return {
    pushToken(token: string) {
      if (cancelled) return;
      buffer += token;
      extractReadyChunks();
    },
    async finish() {
      if (!cancelled && buffer.trim()) {
        enqueueChunk(buffer);
        buffer = '';
      }
      while (drainPromise && !cancelled) {
        await drainPromise;
      }
      if (!cancelled) {
        callbacks.onEnd?.();
      }
    },
    cancel() {
      cancelled = true;
      buffer = '';
      while (queue.length > 0) {
        const dropped = queue.shift()!;
        if (dropped.url) URL.revokeObjectURL(dropped.url);
      }
      stopSpeaking();
    },
  };
}
