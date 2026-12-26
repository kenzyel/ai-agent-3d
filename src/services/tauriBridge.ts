import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { open } from '@tauri-apps/plugin-dialog';
import type {
  ActiveWindowInfo,
  CursorTelemetry,
  GgufDownloadProgress,
  InteractiveRegion,
  LocalGgufModel,
  VrmaAsset,
  VrmAsset,
} from '../types/overlay';

export function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

export function isAndroidRuntime(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /android/i.test(navigator.userAgent);
}

export async function syncInteractiveRegions(regions: InteractiveRegion[]): Promise<void> {
  if (!isTauriRuntime()) return;
  try {
    await invoke('set_interactive_regions', { regions });
  } catch (err) {
    console.warn('Failed to sync interactive regions:', err);
  }
}

export async function setAvatarPixelHit(hit: boolean): Promise<void> {
  if (!isTauriRuntime()) return;
  try {
    await invoke('set_avatar_pixel_hit', { hit });
  } catch {
    // Ignore transient IPC errors
  }
}

export async function setAutoHideFullscreen(enabled: boolean): Promise<void> {
  if (!isTauriRuntime()) return;
  try {
    await invoke('set_auto_hide_fullscreen', { enabled });
  } catch (err) {
    console.warn('Failed to update auto_hide_fullscreen:', err);
  }
}

export async function resizeOverlay(
  width: number,
  height: number,
  anchorX: 'left' | 'center' | 'right' = 'right',
  anchorY: 'top' | 'center' | 'bottom' = 'bottom',
): Promise<void> {
  if (!isTauriRuntime()) return;
  try {
    await invoke('resize_overlay', {
      width: Math.round(width),
      height: Math.round(height),
      anchorX,
      anchorY,
    });
  } catch (err) {
    console.warn('Failed to resize overlay:', err);
  }
}

export async function startOverlayDrag(): Promise<void> {
  if (!isTauriRuntime()) return;
  try {
    await invoke('set_dragging_state', { dragging: true });
    await getCurrentWindow().startDragging();
  } catch (err) {
    console.warn('Overlay drag failed:', err);
  } finally {
    await invoke('set_dragging_state', { dragging: false }).catch(() => {});
  }
}

export async function loadVrmBufferFromPath(path: string): Promise<ArrayBuffer> {
  return invoke<ArrayBuffer>('read_vrm_file', { path });
}

export async function loadVrmaBufferFromPath(path: string): Promise<ArrayBuffer> {
  return invoke<ArrayBuffer>('read_vrma_file', { path });
}

export async function synthesizePiperTts(
  text: string,
  rate: number,
  modelId?: string,
  noiseScale?: number,
  noiseW?: number,
): Promise<ArrayBuffer> {
  return invoke<ArrayBuffer>('synthesize_piper_tts', {
    text,
    rate,
    modelId: modelId ?? null,
    noiseScale: noiseScale ?? null,
    noiseW: noiseW ?? null,
  });
}

export async function listPiperModels(): Promise<string[]> {
  if (!isTauriRuntime()) return ['id_ID-news_tts-medium', 'en_US-amy-medium'];
  try {
    return await invoke<string[]>('list_piper_models');
  } catch {
    return [];
  }
}

export async function pickAndImportPiperModel(): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  const selected = await open({
    multiple: false,
    directory: false,
    title: 'Pilih Model Suara Piper (.onnx)',
    filters: [{ name: 'Piper ONNX Voice', extensions: ['onnx'] }],
  });
  if (!selected || Array.isArray(selected)) return null;
  return invoke<string>('import_piper_model', { onnxPath: selected });
}

export async function openPiperModelsDir(): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke<string>('open_piper_models_dir');
}

export async function pickVoiceSampleAudio(): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  const selected = await open({
    multiple: false,
    directory: false,
    title: 'Pilih Sampel Suara Referensi Cloning (5-15 detik)',
    filters: [{ name: 'Audio Sample', extensions: ['wav', 'mp3', 'flac', 'ogg'] }],
  });
  if (!selected || Array.isArray(selected)) return null;
  return selected;
}

export async function readAudioSampleBase64(path: string): Promise<string> {
  return invoke<string>('read_audio_sample_base64', { path });
}

export async function ttsProxyHttp(
  url: string,
  headers: Record<string, string>,
  body: string,
): Promise<ArrayBuffer> {
  return invoke<ArrayBuffer>('tts_proxy_http', { url, headers, body });
}

export async function getAutoStart(): Promise<boolean> {
  if (!isTauriRuntime()) return false;
  try {
    return await invoke<boolean>('get_auto_start');
  } catch {
    return false;
  }
}

export async function setAutoStart(enabled: boolean): Promise<boolean> {
  if (!isTauriRuntime()) return enabled;
  return invoke<boolean>('set_auto_start', { enabled });
}

export async function getSystemStatus(): Promise<string> {
  if (!isTauriRuntime()) return 'Info sistem hanya tersedia di aplikasi desktop Windows.';
  return invoke<string>('get_system_status');
}

export async function lockOsScreen(): Promise<string> {
  if (!isTauriRuntime()) return 'Lock screen hanya tersedia di aplikasi desktop Windows.';
  return invoke<string>('lock_screen');
}

export async function synthesizeEdgeTts(
  text: string,
  voiceName: string,
  rate: number,
  pitch?: number,
): Promise<ArrayBuffer> {
  return invoke<ArrayBuffer>('synthesize_edge_tts', {
    text,
    voiceName,
    rate,
    pitch: pitch ?? null,
  });
}

export async function warmEdgeTts(): Promise<void> {
  if (!isTauriRuntime()) return;
  try {
    await invoke('warm_edge_tts');
  } catch {
    // Best-effort background warmup
  }
}

export async function ollamaProxyJson(
  url: string,
  method: 'GET' | 'POST',
  body?: string,
): Promise<string> {
  return invoke<string>('ollama_proxy_json', { url, method, body: body ?? null });
}

export async function ollamaProxyChatStream(
  url: string,
  body: string,
  onLine: (line: string) => void,
  signal?: AbortSignal,
  headers?: Record<string, string>,
): Promise<void> {
  const streamId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const eventName = `ollama-stream-${streamId}`;
  const unlisten = await listen<string>(eventName, (event) => {
    if (!signal?.aborted) {
      onLine(event.payload);
    }
  });
  try {
    await invoke('ollama_proxy_chat_stream', {
      url,
      body,
      streamId,
      headers: headers ?? null,
    });
  } finally {
    unlisten();
  }
}

export async function listLocalGgufModels(): Promise<LocalGgufModel[]> {
  if (!isTauriRuntime()) return [];
  try {
    return await invoke<LocalGgufModel[]>('list_local_gguf_models');
  } catch {
    return [];
  }
}

export async function downloadGgufModel(
  url: string,
  filename: string,
  onProgress?: (p: GgufDownloadProgress) => void,
): Promise<LocalGgufModel> {
  const downloadId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const eventName = `gguf-download-${downloadId}`;
  const unlisten = await listen<GgufDownloadProgress>(eventName, (ev) => {
    onProgress?.(ev.payload);
  });
  try {
    return await invoke<LocalGgufModel>('download_gguf_model', {
      url,
      filename,
      downloadId,
    });
  } finally {
    unlisten();
  }
}

export async function deleteGgufModel(filename: string): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke('delete_gguf_model', { filename });
}

export async function startLocalLlamaServer(filename: string): Promise<string> {
  return invoke<string>('start_local_llama_server', { filename });
}

export async function pickVrmaAsset(title = 'Pilih Animasi VRM (.vrma)'): Promise<VrmaAsset | null> {
  if (isTauriRuntime()) {
    const selected = await open({
      multiple: false,
      directory: false,
      title,
      filters: [{ name: 'VRM Animation', extensions: ['vrma'] }],
    });

    if (!selected || typeof selected !== 'string') {
      return null;
    }

    const buffer = await loadVrmaBufferFromPath(selected);
    const segments = selected.split(/[\\/]/);
    const name = segments[segments.length - 1] || 'animation.vrma';
    return { name, path: selected, buffer };
  }

  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.vrma';
    input.onchange = async () => {
      const file = input.files?.[0];
      if (!file) {
        resolve(null);
        return;
      }
      const buffer = await file.arrayBuffer();
      resolve({ name: file.name, buffer });
    };
    input.click();
  });
}

export async function openOsApp(appName: string): Promise<string> {
  if (!isTauriRuntime()) {
    return `[Simulasi browser] Perintah buka aplikasi '${appName}' hanya aktif di mode desktop Tauri.`;
  }
  return invoke<string>('open_app', { appName });
}

export async function openOsUrl(url: string): Promise<string> {
  if (!isTauriRuntime()) {
    window.open(url, '_blank', 'noopener,noreferrer');
    return `Membuka tautan ${url} di tab browser baru.`;
  }
  return invoke<string>('open_url', { url });
}

export async function openOsPath(target: string): Promise<string> {
  if (!isTauriRuntime()) {
    return `[Simulasi browser] Perintah buka folder/file '${target}' hanya aktif di mode desktop Tauri.`;
  }
  return invoke<string>('open_path', { target });
}

export async function controlMedia(action: string): Promise<string> {
  if (!isTauriRuntime()) {
    return `[Simulasi browser] Kontrol media '${action}' hanya aktif di mode desktop Tauri.`;
  }
  return invoke<string>('media_control', { action });
}

export async function captureScreenBase64(): Promise<string> {
  if (!isTauriRuntime()) {
    throw new Error('Screen Vision hanya tersedia di aplikasi desktop Tauri.');
  }
  return invoke<string>('capture_screen_base64');
}

export async function exitOverlayApp(): Promise<void> {
  if (!isTauriRuntime()) {
    return;
  }
  await invoke('exit_app');
}

export async function readPersistedConfigRaw(): Promise<string> {
  if (!isTauriRuntime()) {
    return window.localStorage.getItem('ai-agent-3d:config') ?? '';
  }
  return invoke<string>('load_config');
}

export async function writePersistedConfigRaw(content: string): Promise<void> {
  if (!isTauriRuntime()) {
    window.localStorage.setItem('ai-agent-3d:config', content);
    return;
  }
  await invoke('save_config', { content });
}

export async function readPersistedMemoryRaw(): Promise<string> {
  if (!isTauriRuntime()) {
    return window.localStorage.getItem('ai-agent-3d:memory') ?? '';
  }
  return invoke<string>('load_memory');
}

export async function writePersistedMemoryRaw(content: string): Promise<void> {
  if (!isTauriRuntime()) {
    window.localStorage.setItem('ai-agent-3d:memory', content);
    return;
  }
  await invoke('save_memory', { content });
}

export async function pickVrmAsset(): Promise<VrmAsset | null> {
  if (isTauriRuntime()) {
    const selected = await open({
      multiple: false,
      directory: false,
      title: 'Pilih Avatar 3D (.vrm)',
      filters: [{ name: 'VRM Avatar', extensions: ['vrm'] }],
    });

    if (!selected || typeof selected !== 'string') {
      return null;
    }

    const buffer = await loadVrmBufferFromPath(selected);
    const segments = selected.split(/[\\/]/);
    const name = segments[segments.length - 1] || 'custom.vrm';

    return {
      name,
      source: 'local-path',
      path: selected,
      buffer,
    };
  }

  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.vrm';
    input.onchange = async () => {
      const file = input.files?.[0];
      if (!file) {
        resolve(null);
        return;
      }
      const buffer = await file.arrayBuffer();
      resolve({
        name: file.name,
        source: 'browser-file',
        buffer,
      });
    };
    input.click();
  });
}

export async function subscribeCursorTelemetry(
  handler: (telemetry: CursorTelemetry) => void,
): Promise<UnlistenFn> {
  if (!isTauriRuntime()) {
    const onMove = (event: PointerEvent) => {
      const cx = window.innerWidth * 0.5;
      const cy = window.innerHeight * 0.42;
      const normX = Math.max(-2, Math.min(2, (event.clientX - cx) / (window.innerWidth * 0.8)));
      const normY = Math.max(-2, Math.min(2, (event.clientY - cy) / (window.innerHeight * 0.8)));
      handler({
        normX,
        normY,
        localX: event.clientX,
        localY: event.clientY,
        overInteractive: true,
      });
    };
    window.addEventListener('pointermove', onMove, { passive: true });
    return () => window.removeEventListener('pointermove', onMove);
  }

  return listen<CursorTelemetry>('cursor-telemetry', (event) => {
    handler(event.payload);
  });
}

export async function subscribeActiveWindow(
  handler: (info: ActiveWindowInfo) => void,
): Promise<UnlistenFn> {
  if (!isTauriRuntime()) {
    return () => {};
  }
  return listen<ActiveWindowInfo>('active-window-changed', (event) => {
    handler(event.payload);
  });
}

export async function subscribeHotkeyVoiceToggle(handler: () => void): Promise<UnlistenFn> {
  if (!isTauriRuntime()) {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.altKey && event.code === 'Space') {
        event.preventDefault();
        handler();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }
  return listen('hotkey-voice-toggle', () => {
    handler();
  });
}

export async function subscribeTrayEvents(handlers: {
  onImportVrm: () => void;
  onOpenSettings: () => void;
}): Promise<UnlistenFn> {
  if (!isTauriRuntime()) {
    return () => {};
  }

  const unlistenImport = await listen('tray-import-vrm', () => handlers.onImportVrm());
  const unlistenSettings = await listen('tray-open-settings', () => handlers.onOpenSettings());

  return () => {
    unlistenImport();
    unlistenSettings();
  };
}
