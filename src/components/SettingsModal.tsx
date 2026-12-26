import { useEffect, useState } from 'react';
import { IconClose, IconRefresh, IconStop, IconVolume } from './Icons';
import { MIXAMO_IDLE_CLIPS } from './MixamoIdleCatalog';
import { fetchOllamaModels } from '../services/ollamaService';
import {
  deleteGgufModel,
  downloadGgufModel,
  getAutoStart,
  isAndroidRuntime,
  listLocalGgufModels,
  listPiperModels,
  openPiperModelsDir,
  pickAndImportPiperModel,
  pickVoiceSampleAudio,
  setAutoStart,
} from '../services/tauriBridge';
import {
  EDGE_NEURAL_VOICES,
  listSystemVoices,
  speakText,
  stopSpeaking,
  type SystemVoiceOption,
} from '../services/ttsService';
import type {
  AgentConfig,
  AiProvider,
  BubbleTheme,
  BuiltinAvatarId,
  DockPosition,
  GgufDownloadProgress,
  LocalGgufModel,
  OllamaModelInfo,
  TtsClonePreset,
  TtsProvider,
} from '../types/overlay';

const CURATED_GGUF_CATALOG: ReadonlyArray<{
  label: string;
  sizeLabel: string;
  filename: string;
  url: string;
}> = [
  {
    label: 'Gemma 3 1B Instruct (Ringan, RAM 6GB+)',
    sizeLabel: '~0.8 GB',
    filename: 'gemma-3-1b-it-Q4_K_M.gguf',
    url: 'https://huggingface.co/bartowski/google_gemma-3-1b-it-GGUF/resolve/main/google_gemma-3-1b-it-Q4_K_M.gguf',
  },
  {
    label: 'Qwen 2.5 1.5B Instruct (Seimbang, RAM 6GB+)',
    sizeLabel: '~1.0 GB',
    filename: 'qwen2.5-1.5b-instruct-q4_k_m.gguf',
    url: 'https://huggingface.co/Qwen/Qwen2.5-1.5B-Instruct-GGUF/resolve/main/qwen2.5-1.5b-instruct-q4_k_m.gguf',
  },
  {
    label: 'Llama 3.2 3B Instruct (Pintar, RAM 8GB+)',
    sizeLabel: '~2.0 GB',
    filename: 'Llama-3.2-3B-Instruct-Q4_K_M.gguf',
    url: 'https://huggingface.co/bartowski/Llama-3.2-3B-Instruct-GGUF/resolve/main/Llama-3.2-3B-Instruct-Q4_K_M.gguf',
  },
];

interface SettingsModalProps {
  config: AgentConfig;
  activeAvatarLabel: string;
  memoryFacts: string[];
  onClose: () => void;
  onStartDrag: () => void;
  onSave: (nextConfig: AgentConfig) => Promise<void>;
  onDeleteMemoryFact: (fact: string) => void;
  onImportVrm: () => Promise<void>;
  onImportVrma: (slot: 'idle' | 'thinking' | 'talking') => Promise<void>;
  onAddCustomIdleVrma: () => Promise<void>;
  onRemoveCustomIdleVrma: (path: string) => Promise<void>;
  onSelectBuiltinAvatar: (id: Exclude<BuiltinAvatarId, 'custom'>) => Promise<void>;
  onSelectSavedVrm: (entry: { name: string; path: string }) => Promise<void>;
  onPreviewDockPosition: (pos: DockPosition) => void;
  onPreviewIdleAnimationEnabled: (enabled: boolean) => void;
  onPreviewIdlePoseMode: (poseMode: number) => void;
  onPreviewDisabledIdleKeys: (keys: string[]) => void;
}

type StudioSection = 'identity' | 'avatar' | 'layout' | 'engine' | 'guide';

const NAV_CHANNELS: Array<{ id: StudioSection; index: string; label: string; hint: string }> = [
  { id: 'identity', index: '01', label: 'Identitas', hint: 'Nama, persona & memori' },
  { id: 'avatar', index: '02', label: 'Avatar & Gerak', hint: 'Model VRM & idle .vrma' },
  { id: 'layout', index: '03', label: 'Layar & Posisi', hint: 'Arah panel, tema & startup' },
  { id: 'engine', index: '04', label: 'Otak & Suara', hint: 'Ollama, Piper & cloning' },
  { id: 'guide', index: '05', label: 'Panduan', hint: 'Cara pakai & semua perintah' },
];

const POSITION_LABELS: Record<DockPosition, string> = {
  top: 'Atas',
  bottom: 'Bawah',
  left: 'Kiri',
  right: 'Kanan',
};

export function SettingsModal({
  config,
  activeAvatarLabel,
  memoryFacts,
  onClose,
  onStartDrag,
  onSave,
  onDeleteMemoryFact,
  onImportVrm,
  onImportVrma,
  onAddCustomIdleVrma,
  onRemoveCustomIdleVrma,
  onSelectBuiltinAvatar,
  onSelectSavedVrm,
  onPreviewDockPosition,
  onPreviewIdleAnimationEnabled,
  onPreviewIdlePoseMode,
  onPreviewDisabledIdleKeys,
}: SettingsModalProps) {
  const [section, setSection] = useState<StudioSection>('identity');
  const [sidebarOpen, setSidebarOpen] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth > 540 : true,
  );
  const [agentName, setAgentName] = useState(config.agentName);
  const [systemPrompt, setSystemPrompt] = useState(config.systemPrompt);
  const [idleAnimationEnabled, setIdleAnimationEnabled] = useState(config.idleAnimationEnabled);
  const [idlePoseMode, setIdlePoseMode] = useState(config.idlePoseMode);
  const [disabledIdleKeys, setDisabledIdleKeys] = useState<string[]>(config.disabledIdleKeys);
  const [ollamaBaseUrl, setOllamaBaseUrl] = useState(config.ollamaBaseUrl);
  const [ollamaModel, setOllamaModel] = useState(config.ollamaModel);
  const [aiProvider, setAiProvider] = useState<AiProvider>(config.aiProvider);
  const [localGgufModel, setLocalGgufModel] = useState(config.localGgufModel);
  const [cloudApiUrl, setCloudApiUrl] = useState(config.cloudApiUrl);
  const [cloudApiKey, setCloudApiKey] = useState(config.cloudApiKey);
  const [cloudModel, setCloudModel] = useState(config.cloudModel);
  const [ggufModels, setGgufModels] = useState<LocalGgufModel[]>([]);
  const [downloadingGguf, setDownloadingGguf] = useState<GgufDownloadProgress | null>(null);
  const [ggufError, setGgufError] = useState<string | null>(null);
  const onAndroid = isAndroidRuntime();

  const [autoHideFullscreen, setAutoHideFullscreen] = useState(config.autoHideFullscreen);
  const [autoSpeakReplies, setAutoSpeakReplies] = useState(config.autoSpeakReplies);
  const [bubbleTheme, setBubbleTheme] = useState<BubbleTheme>(config.bubbleTheme);
  const [dockPosition, setDockPosition] = useState<DockPosition>(config.dockPosition);
  const [sttLang, setSttLang] = useState(config.sttLang);
  const [ttsProvider, setTtsProvider] = useState<TtsProvider>(config.ttsProvider);
  const [ttsVoiceName, setTtsVoiceName] = useState(config.ttsVoiceName);
  const [ttsRate, setTtsRate] = useState(config.ttsRate);
  const [ttsEndpointUrl, setTtsEndpointUrl] = useState(config.ttsEndpointUrl);
  const [ttsApiKey, setTtsApiKey] = useState(config.ttsApiKey);
  const [ttsModel, setTtsModel] = useState(config.ttsModel);
  const [ttsClonePreset, setTtsClonePreset] = useState<TtsClonePreset>(config.ttsClonePreset);
  const [ttsCloneRefAudioPath, setTtsCloneRefAudioPath] = useState<string | null>(
    config.ttsCloneRefAudioPath,
  );
  const [piperImportNote, setPiperImportNote] = useState<string | null>(null);

  const [models, setModels] = useState<OllamaModelInfo[]>([]);
  const [loadingModels, setLoadingModels] = useState(false);
  const [modelError, setModelError] = useState<string | null>(null);
  const [piperModels, setPiperModels] = useState<string[]>([]);
  const [autoStartEnabled, setAutoStartEnabled] = useState(false);
  const [autoStartBusy, setAutoStartBusy] = useState(false);
  const [systemVoices, setSystemVoices] = useState<SystemVoiceOption[]>([]);
  const [testingVoice, setTestingVoice] = useState(false);
  const [voiceTestError, setVoiceTestError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const refreshModels = async (url: string) => {
    setLoadingModels(true);
    setModelError(null);
    try {
      const list = await fetchOllamaModels(url);
      setModels(list);
      if (list.length === 0) {
        setModelError('Ollama terhubung, tetapi belum ada model yang terunduh.');
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Gagal terhubung ke Ollama.';
      setModelError(msg);
      setModels([]);
    } finally {
      setLoadingModels(false);
    }
  };

  useEffect(() => {
    void refreshModels(config.ollamaBaseUrl);
    void listPiperModels().then(setPiperModels);
    void listLocalGgufModels().then(setGgufModels);
    void getAutoStart().then(setAutoStartEnabled);
  }, [config.ollamaBaseUrl]);

  useEffect(() => {
    const syncVoices = () => setSystemVoices(listSystemVoices());
    syncVoices();
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.addEventListener('voiceschanged', syncVoices);
      return () => {
        window.speechSynthesis.removeEventListener('voiceschanged', syncVoices);
      };
    }
    return undefined;
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        stopSpeaking();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const buildDraftConfig = (): AgentConfig => ({
    ...config,
    agentName: agentName.trim() || config.agentName,
    systemPrompt: systemPrompt.trim() || config.systemPrompt,
    aiProvider,
    ollamaBaseUrl: ollamaBaseUrl.trim().replace(/\/+$/, '') || 'http://localhost:11434',
    ollamaModel: ollamaModel.trim() || config.ollamaModel,
    localGgufModel: localGgufModel.trim(),
    cloudApiUrl: cloudApiUrl.trim() || config.cloudApiUrl,
    cloudApiKey: cloudApiKey.trim(),
    cloudModel: cloudModel.trim() || 'gemini-2.5-flash',
    idleAnimationEnabled,
    idlePoseMode,
    disabledIdleKeys,
    autoHideFullscreen,
    autoSpeakReplies,
    bubbleTheme,
    dockPosition,
    sttLang,
    ttsProvider,
    ttsVoiceName: ttsVoiceName.trim(),
    ttsRate,
    ttsEndpointUrl: ttsEndpointUrl.trim(),
    ttsApiKey: ttsApiKey.trim(),
    ttsModel: ttsModel.trim() || 'tts-1',
    ttsClonePreset,
    ttsCloneRefAudioPath,
  });

  const handleSave = async (event: React.FormEvent) => {
    event.preventDefault();
    setSaving(true);
    try {
      await onSave(buildDraftConfig());
      onClose();
    } finally {
      setSaving(false);
    }
  };

  const handleTestVoice = async () => {
    if (testingVoice) {
      stopSpeaking();
      setTestingVoice(false);
      return;
    }
    setVoiceTestError(null);
    setTestingVoice(true);
    const draft = buildDraftConfig();
    const sample = draft.sttLang.startsWith('en')
      ? `Hello! I am ${draft.agentName}, your 3D desktop assistant.`
      : `Halo! Saya ${draft.agentName}, asisten desktop 3D kamu.`;

    await speakText(sample, draft, {
      onEnd: () => setTestingVoice(false),
      onError: (msg) => {
        setVoiceTestError(msg);
        setTestingVoice(false);
      },
    });
  };

  const handlePickDockPosition = (nextPos: DockPosition) => {
    setDockPosition(nextPos);
    onPreviewDockPosition(nextPos);
  };

  const modelExistsInList = models.some((m) => m.name === ollamaModel);
  const activeChannel = NAV_CHANNELS.find((c) => c.id === section) ?? NAV_CHANNELS[0];
  const totalIdleCount = MIXAMO_IDLE_CLIPS.length + config.customIdleVrmas.length;
  const enabledIdleCount = Math.max(0, totalIdleCount - disabledIdleKeys.length);

  return (
    <div
      className="settings-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="studio-console-title"
    >
      <form
        className={`studio-console theme-${bubbleTheme} ${sidebarOpen ? '' : 'sidebar-collapsed'}`}
        onSubmit={(e) => void handleSave(e)}
      >
        {/* Left Vertical Channel Rail */}
        <aside className="studio-rail" aria-label="Kategori Pengaturan">
          <div
            className="studio-brand-block studio-drag-handle"
            onPointerDown={(e) => {
              if (e.button === 0) onStartDrag();
            }}
            title="Seret untuk menggeser jendela pengaturan"
          >
            <span className="studio-serial">DECK / 01</span>
            <h2 id="studio-console-title" className="studio-title">
              Konfigurasi
            </h2>
          </div>

          <nav className="studio-nav">
            {NAV_CHANNELS.map((ch) => {
              const isActive = ch.id === section;
              return (
                <button
                  key={ch.id}
                  type="button"
                  className={`studio-nav-item ${isActive ? 'active' : ''}`}
                  aria-current={isActive ? 'page' : undefined}
                  onClick={() => {
                    setSection(ch.id);
                    if (typeof window !== 'undefined' && window.innerWidth <= 540) {
                      setSidebarOpen(false);
                    }
                  }}
                >
                  <span className="studio-nav-index">{ch.index}</span>
                  <span className="studio-nav-copy">
                    <span className="studio-nav-label">{ch.label}</span>
                    <span className="studio-nav-hint">{ch.hint}</span>
                  </span>
                </button>
              );
            })}
          </nav>

          <div className="studio-rail-foot">
            <span className="studio-keycap-row">
              <kbd>Alt</kbd>+<kbd>Space</kbd> Suara
            </span>
            <span className="studio-keycap-row">
              <kbd>Esc</kbd> Tutup
            </span>
          </div>
        </aside>

        {/* Right Active Deck */}
        <div className="studio-main">
          <header
            className="studio-main-head studio-drag-handle"
            onPointerDown={(e) => {
              if (e.button !== 0) return;
              if ((e.target as HTMLElement).closest('button')) return;
              onStartDrag();
            }}
            title="Seret bagian atas ini untuk menggeser jendela pengaturan"
          >
            <div className="studio-head-meta">
              <button
                type="button"
                className="studio-close-btn studio-sidebar-toggle"
                onClick={() => setSidebarOpen((prev) => !prev)}
                aria-expanded={sidebarOpen}
                aria-label={sidebarOpen ? 'Tutup sidebar menu' : 'Buka sidebar menu'}
                title={sidebarOpen ? 'Tutup sidebar menu' : 'Buka sidebar menu'}
              >
                {sidebarOpen ? '‹' : '☰'}
              </button>
              <span className="studio-head-index">{activeChannel.index}</span>
              <div>
                <h3 className="studio-head-title">{activeChannel.label}</h3>
                <p className="studio-head-sub">{activeChannel.hint}</p>
              </div>
            </div>
            <button
              type="button"
              className="studio-close-btn"
              onClick={() => {
                stopSpeaking();
                onClose();
              }}
              aria-label="Tutup pengaturan"
              title="Tutup pengaturan (Esc)"
            >
              <IconClose size={14} />
            </button>
          </header>

          <div className="studio-scroll">
            {section === 'identity' && (
              <div className="studio-stack">
                <label className="studio-field">
                  <span className="studio-label">Nama Agen</span>
                  <input
                    type="text"
                    className="studio-input"
                    value={agentName}
                    onChange={(e) => setAgentName(e.target.value)}
                    placeholder="Masukkan nama agen..."
                  />
                </label>

                <label className="studio-field">
                  <span className="studio-label">Arahan Kepribadian (System Prompt)</span>
                  <textarea
                    className="studio-textarea"
                    rows={4}
                    value={systemPrompt}
                    onChange={(e) => setSystemPrompt(e.target.value)}
                    placeholder="Tentukan gaya bicara dan peran agen..."
                  />
                </label>

                <div className="studio-block">
                  <div className="studio-row-between">
                    <span className="studio-label">Memori Jangka Panjang</span>
                    <span className="studio-counter">{memoryFacts.length} catatan</span>
                  </div>
                  {memoryFacts.length === 0 ? (
                    <p className="studio-empty-note">
                      Belum ada fakta tersimpan. Ketik atau ucapkan &ldquo;ingat namaku ...&rdquo; di
                      obrolan agar agen menyimpannya otomatis.
                    </p>
                  ) : (
                    <div className="studio-memory-list">
                      {memoryFacts.map((fact) => (
                        <div key={fact} className="studio-memory-row">
                          <span className="studio-memory-text">{fact}</span>
                          <button
                            type="button"
                            className="studio-mini-btn"
                            onClick={() => onDeleteMemoryFact(fact)}
                            aria-label={`Hapus memori ${fact}`}
                            title="Hapus catatan ini"
                          >
                            Hapus
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            )}

            {section === 'avatar' && (
              <div className="studio-stack">
                <div className="studio-block">
                  <div className="studio-row-between">
                    <span className="studio-label">Model Avatar 3D (.vrm)</span>
                    <button
                      type="button"
                      className="studio-action-btn"
                      onClick={() => void onImportVrm()}
                    >
                      Impor .vrm
                    </button>
                  </div>
                  <div className="studio-readout" title={config.vrmPath ?? activeAvatarLabel}>
                    Aktif: {activeAvatarLabel}
                  </div>
                  <div className="studio-choice-grid">
                    <button
                      type="button"
                      className={`studio-choice-btn ${
                        config.builtinAvatar === 'amber-chibi-3d' ? 'active' : ''
                      }`}
                      onClick={() => void onSelectBuiltinAvatar('amber-chibi-3d')}
                    >
                      Chibi Boy 3D
                    </button>
                    {config.recentVrms.map((entry) => (
                      <button
                        key={entry.path}
                        type="button"
                        className={`studio-choice-btn ${
                          config.builtinAvatar === 'custom' && config.vrmPath === entry.path
                            ? 'active'
                            : ''
                        }`}
                        onClick={() => void onSelectSavedVrm(entry)}
                        title={entry.path}
                      >
                        {entry.name}
                      </button>
                    ))}
                  </div>
                  <p className="studio-note">
                    Gunakan scroll mouse langsung di atas avatar untuk zoom in/out, dan klik kanan +
                    seret untuk memutar 360 derajat.
                  </p>
                </div>

                <div className="studio-block">
                  <div className="studio-row-between">
                    <span className="studio-label">Tambah File Idle Manual (.vrma)</span>
                    <button
                      type="button"
                      className="studio-action-btn"
                      onClick={() => void onAddCustomIdleVrma()}
                    >
                      + Tambah .vrma
                    </button>
                  </div>
                  <p className="studio-note">
                    Tambahkan animasi idle buatan sendiri atau hasil konversi Mixamo/FBX2VRMA agar ikut diputar otomatis.
                  </p>
                  {config.customIdleVrmas.length > 0 && (
                    <div className="studio-memory-list">
                      {config.customIdleVrmas.map((entry) => (
                        <div key={entry.path} className="studio-memory-row">
                          <span className="studio-memory-text" title={entry.path}>
                            {entry.name}
                          </span>
                          <button
                            type="button"
                            className="studio-mini-btn"
                            onClick={() => void onRemoveCustomIdleVrma(entry.path)}
                            title={`Hapus ${entry.name}`}
                          >
                            Hapus
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <label className="studio-switch-row">
                  <span className="studio-switch-copy">
                    <span className="studio-label">Animasi Idle Gerak Bebas</span>
                    <span className="studio-note">
                      {idleAnimationEnabled
                        ? `${enabledIdleCount} dari ${totalIdleCount} gerakan aktif`
                        : 'Avatar diam di pose standar'}
                    </span>
                  </span>
                  <input
                    type="checkbox"
                    className="studio-checkbox"
                    checked={idleAnimationEnabled}
                    onChange={(e) => {
                      const next = e.target.checked;
                      setIdleAnimationEnabled(next);
                      onPreviewIdleAnimationEnabled(next);
                    }}
                  />
                </label>

                {idleAnimationEnabled && (
                  <div className="studio-block">
                    <div className="studio-field">
                      <span className="studio-label">Mode Pemutaran Idle</span>
                      <div className="studio-choice-grid">
                        <button
                          type="button"
                          className={`studio-choice-btn ${idlePoseMode === 0 ? 'active' : ''}`}
                          onClick={() => {
                            setIdlePoseMode(0);
                            onPreviewIdlePoseMode(0);
                          }}
                        >
                          Otomatis (Acak)
                        </button>
                        {MIXAMO_IDLE_CLIPS.map((clip) => (
                          <button
                            key={clip.id}
                            type="button"
                            className={`studio-choice-btn ${idlePoseMode === clip.id ? 'active' : ''}`}
                            onClick={() => {
                              setIdlePoseMode(clip.id);
                              onPreviewIdlePoseMode(clip.id);
                            }}
                          >
                            {clip.label}
                          </button>
                        ))}
                        {config.customIdleVrmas.map((entry, idx) => {
                          const modeId = MIXAMO_IDLE_CLIPS.length + 1 + idx;
                          return (
                            <button
                              key={entry.path}
                              type="button"
                              className={`studio-choice-btn ${idlePoseMode === modeId ? 'active' : ''}`}
                              onClick={() => {
                                setIdlePoseMode(modeId);
                                onPreviewIdlePoseMode(modeId);
                              }}
                            >
                              Custom: {entry.name}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    <div className="studio-row-between">
                      <span className="studio-label">Daftar Gerakan Idle</span>
                      <div className="studio-inline-actions">
                        <button
                          type="button"
                          className="studio-mini-btn"
                          onClick={() => {
                            setDisabledIdleKeys([]);
                            onPreviewDisabledIdleKeys([]);
                          }}
                        >
                          Semua ON
                        </button>
                        <button
                          type="button"
                          className="studio-mini-btn"
                          onClick={() => {
                            const allKeys = [
                              ...MIXAMO_IDLE_CLIPS.map((c) => c.key),
                              ...config.customIdleVrmas.map((e) => `custom:${e.path}`),
                            ];
                            setDisabledIdleKeys(allKeys);
                            onPreviewDisabledIdleKeys(allKeys);
                          }}
                        >
                          Semua OFF
                        </button>
                      </div>
                    </div>

                    <div className="studio-idle-list">
                      {MIXAMO_IDLE_CLIPS.length === 0 && config.customIdleVrmas.length === 0 && (
                        <p className="studio-empty-note" style={{ gridColumn: '1 / -1' }}>
                          Belum ada animasi idle terpasang. Klik &ldquo;+ Tambah .vrma&rdquo; di atas untuk menambahkan animasi idle Anda sendiri.
                        </p>
                      )}
                      {MIXAMO_IDLE_CLIPS.map((clip) => {
                        const isOn = !disabledIdleKeys.includes(clip.key);
                        return (
                          <label key={clip.key} className={`studio-idle-item ${isOn ? 'on' : 'off'}`}>
                            <input
                              type="checkbox"
                              className="studio-checkbox"
                              checked={isOn}
                              onChange={(e) => {
                                const next = e.target.checked
                                  ? disabledIdleKeys.filter((k) => k !== clip.key)
                                  : [...disabledIdleKeys, clip.key];
                                setDisabledIdleKeys(next);
                                onPreviewDisabledIdleKeys(next);
                              }}
                            />
                            <span>{clip.label}</span>
                          </label>
                        );
                      })}
                      {config.customIdleVrmas.map((entry) => {
                        const cKey = `custom:${entry.path}`;
                        const isOn = !disabledIdleKeys.includes(cKey);
                        return (
                          <label key={cKey} className={`studio-idle-item ${isOn ? 'on' : 'off'}`}>
                            <input
                              type="checkbox"
                              className="studio-checkbox"
                              checked={isOn}
                              onChange={(e) => {
                                const next = e.target.checked
                                  ? disabledIdleKeys.filter((k) => k !== cKey)
                                  : [...disabledIdleKeys, cKey];
                                setDisabledIdleKeys(next);
                                onPreviewDisabledIdleKeys(next);
                              }}
                            />
                            <span>Custom: {entry.name}</span>
                          </label>
                        );
                      })}
                    </div>
                  </div>
                )}

                <div className="studio-block">
                  <span className="studio-label">Slot Animasi Utama (.vrma)</span>
                  <div className="studio-slot-list">
                    <div className="studio-slot-row">
                      <span className="studio-slot-name">
                        Idle Utama: {config.idleVrmaName ?? 'Bawaan Mixamo'}
                      </span>
                      <button
                        type="button"
                        className="studio-mini-btn"
                        onClick={() => void onImportVrma('idle')}
                      >
                        Ganti
                      </button>
                    </div>
                    <div className="studio-slot-row">
                      <span className="studio-slot-name">
                        Thinking: {config.thinkingVrmaName ?? 'Bawaan Mixamo'}
                      </span>
                      <button
                        type="button"
                        className="studio-mini-btn"
                        onClick={() => void onImportVrma('thinking')}
                      >
                        Ganti
                      </button>
                    </div>
                    <div className="studio-slot-row">
                      <span className="studio-slot-name">
                        Talking: {config.talkingVrmaName ?? 'Bawaan Mixamo'}
                      </span>
                      <button
                        type="button"
                        className="studio-mini-btn"
                        onClick={() => void onImportVrma('talking')}
                      >
                        Ganti
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {section === 'layout' && (
              <div className="studio-stack">
                <div className="studio-block">
                  <div className="studio-row-between">
                    <span className="studio-label">Posisi Layar Obrolan terhadap Avatar</span>
                    <span className="studio-counter">{POSITION_LABELS[dockPosition]}</span>
                  </div>
                  <p className="studio-note">
                    Pilih sisi tempat jendela obrolan muncul relatif terhadap posisi avatar.
                  </p>

                  <div className="studio-compass" role="group" aria-label="Posisi layar obrolan">
                    <button
                      type="button"
                      className={`compass-btn compass-top ${dockPosition === 'top' ? 'active' : ''}`}
                      onClick={() => handlePickDockPosition('top')}
                      aria-pressed={dockPosition === 'top'}
                    >
                      Atas
                    </button>
                    <button
                      type="button"
                      className={`compass-btn compass-left ${dockPosition === 'left' ? 'active' : ''}`}
                      onClick={() => handlePickDockPosition('left')}
                      aria-pressed={dockPosition === 'left'}
                    >
                      Kiri
                    </button>
                    <div className="compass-center" aria-hidden="true">
                      <span>AVATAR</span>
                    </div>
                    <button
                      type="button"
                      className={`compass-btn compass-right ${dockPosition === 'right' ? 'active' : ''}`}
                      onClick={() => handlePickDockPosition('right')}
                      aria-pressed={dockPosition === 'right'}
                    >
                      Kanan
                    </button>
                    <button
                      type="button"
                      className={`compass-btn compass-bottom ${dockPosition === 'bottom' ? 'active' : ''}`}
                      onClick={() => handlePickDockPosition('bottom')}
                      aria-pressed={dockPosition === 'bottom'}
                    >
                      Bawah
                    </button>
                  </div>
                </div>

                <div className="studio-block">
                  <span className="studio-label">Tema Permukaan</span>
                  <div className="studio-theme-pair">
                    <button
                      type="button"
                      className={`studio-theme-btn ${bubbleTheme === 'dark' ? 'active' : ''}`}
                      onClick={() => setBubbleTheme('dark')}
                      aria-pressed={bubbleTheme === 'dark'}
                    >
                      <span className="theme-swatch swatch-dark" aria-hidden="true" />
                      <span>Gelap (Charcoal)</span>
                    </button>
                    <button
                      type="button"
                      className={`studio-theme-btn ${bubbleTheme === 'light' ? 'active' : ''}`}
                      onClick={() => setBubbleTheme('light')}
                      aria-pressed={bubbleTheme === 'light'}
                    >
                      <span className="theme-swatch swatch-light" aria-hidden="true" />
                      <span>Terang (Kertas)</span>
                    </button>
                  </div>
                </div>

                <label className="studio-switch-row">
                  <span className="studio-switch-copy">
                    <span className="studio-label">Jalankan Otomatis Saat Windows Menyala</span>
                    <span className="studio-note">
                      Avatar langsung muncul saat login Windows. Untuk mematikan penuh kapan saja, klik kanan ikon tray lalu pilih Keluar Sepenuhnya atau ucapkan &ldquo;keluar&rdquo;.
                    </span>
                  </span>
                  <input
                    type="checkbox"
                    className="studio-checkbox"
                    checked={autoStartEnabled}
                    disabled={autoStartBusy}
                    onChange={(e) => {
                      const next = e.target.checked;
                      setAutoStartBusy(true);
                      void setAutoStart(next)
                        .then((applied) => setAutoStartEnabled(applied))
                        .finally(() => setAutoStartBusy(false));
                    }}
                  />
                </label>

                <label className="studio-switch-row">
                  <span className="studio-switch-copy">
                    <span className="studio-label">Sembunyikan Saat Fullscreen</span>
                    <span className="studio-note">
                      Otomatis menyingkir ketika game atau video layar penuh aktif.
                    </span>
                  </span>
                  <input
                    type="checkbox"
                    className="studio-checkbox"
                    checked={autoHideFullscreen}
                    onChange={(e) => setAutoHideFullscreen(e.target.checked)}
                  />
                </label>
              </div>
            )}

            {section === 'engine' && (
              <div className="studio-stack">
                <div className="studio-block">
                  <div className="studio-field">
                    <span className="studio-label">Sumber Otak AI</span>
                    <div className="studio-choice-grid">
                      {(
                        [
                          { id: 'ollama', label: 'Ollama (Lokal PC / Wi-Fi)' },
                          { id: 'local-gguf', label: 'On-Device Lokal (.gguf)' },
                          { id: 'cloud-api', label: 'Cloud API (Gemini / Groq)' },
                        ] as const
                      ).map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          className={`studio-choice-btn ${aiProvider === opt.id ? 'active' : ''}`}
                          onClick={() => setAiProvider(opt.id as AiProvider)}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {aiProvider === 'ollama' && (
                    <>
                      <label className="studio-field">
                        <span className="studio-label">Server Ollama (Lokal / IP Wi-Fi Laptop)</span>
                        <div className="studio-inline-row">
                          <input
                            type="text"
                            className="studio-input"
                            value={ollamaBaseUrl}
                            onChange={(e) => setOllamaBaseUrl(e.target.value)}
                            placeholder={onAndroid ? 'http://192.168.1.10:11434' : 'http://localhost:11434'}
                          />
                          <button
                            type="button"
                            className="studio-action-btn"
                            onClick={() => void refreshModels(ollamaBaseUrl)}
                            disabled={loadingModels}
                            title="Muat ulang daftar model dari Ollama"
                          >
                            <IconRefresh size={13} />
                            <span>{loadingModels ? 'Memuat...' : 'Cek'}</span>
                          </button>
                        </div>
                      </label>

                      <div className="studio-field">
                        <span className="studio-label">Model AI Aktif</span>
                        {models.length > 0 ? (
                          <div className="studio-choice-grid">
                            {!modelExistsInList && (
                              <button
                                type="button"
                                className="studio-choice-btn active"
                                onClick={() => setOllamaModel(ollamaModel)}
                              >
                                {ollamaModel} (belum terunduh)
                              </button>
                            )}
                            {models.map((m) => (
                              <button
                                key={m.name}
                                type="button"
                                className={`studio-choice-btn ${ollamaModel === m.name ? 'active' : ''}`}
                                onClick={() => setOllamaModel(m.name)}
                              >
                                {m.name}
                              </button>
                            ))}
                          </div>
                        ) : (
                          <input
                            type="text"
                            className="studio-input"
                            value={ollamaModel}
                            onChange={(e) => setOllamaModel(e.target.value)}
                            placeholder="gemma4:e4b"
                          />
                        )}
                        {modelError && <span className="studio-error-note">{modelError}</span>}
                      </div>
                    </>
                  )}

                  {aiProvider === 'local-gguf' && (
                    <>
                      <div className="studio-field">
                        <span className="studio-label">
                          Model Terunduh ({ggufModels.length} file .gguf)
                        </span>
                        {ggufModels.length === 0 ? (
                          <p className="studio-empty-note">
                            Belum ada model .gguf terunduh. Pilih salah satu model di bawah untuk mengunduh langsung ke perangkat (100% offline tanpa Termux).
                          </p>
                        ) : (
                          <div className="studio-memory-list">
                            {ggufModels.map((m) => (
                              <div key={m.filename} className="studio-memory-row">
                                <button
                                  type="button"
                                  className={`studio-choice-btn ${
                                    localGgufModel === m.filename ? 'active' : ''
                                  }`}
                                  onClick={() => setLocalGgufModel(m.filename)}
                                >
                                  {m.filename} ({(m.sizeBytes / (1024 * 1024 * 1024)).toFixed(2)} GB)
                                </button>
                                <button
                                  type="button"
                                  className="studio-mini-btn"
                                  onClick={async () => {
                                    await deleteGgufModel(m.filename);
                                    const list = await listLocalGgufModels();
                                    setGgufModels(list);
                                    if (localGgufModel === m.filename) {
                                      setLocalGgufModel(list[0]?.filename ?? '');
                                    }
                                  }}
                                >
                                  Hapus
                                </button>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>

                      <div className="studio-field">
                        <span className="studio-label">Unduh Model Lokal (.gguf)</span>
                        <div className="studio-slot-list">
                          {CURATED_GGUF_CATALOG.map((item) => {
                            const already = ggufModels.some((m) => m.filename === item.filename);
                            const isThisDownloading = downloadingGguf?.filename === item.filename;
                            return (
                              <div key={item.filename} className="studio-slot-row">
                                <span className="studio-memory-text">
                                  {item.label} ({item.sizeLabel})
                                </span>
                                <button
                                  type="button"
                                  className="studio-mini-btn"
                                  disabled={already || downloadingGguf !== null}
                                  onClick={async () => {
                                    setGgufError(null);
                                    setDownloadingGguf({
                                      filename: item.filename,
                                      downloadedBytes: 0,
                                      totalBytes: 0,
                                      percent: 0,
                                    });
                                    try {
                                      const saved = await downloadGgufModel(
                                        item.url,
                                        item.filename,
                                        (p) => setDownloadingGguf(p),
                                      );
                                      const list = await listLocalGgufModels();
                                      setGgufModels(list);
                                      setLocalGgufModel(saved.filename);
                                    } catch (err) {
                                      setGgufError(
                                        err instanceof Error ? err.message : 'Gagal mengunduh model.',
                                      );
                                    } finally {
                                      setDownloadingGguf(null);
                                    }
                                  }}
                                >
                                  {already
                                    ? 'Terunduh'
                                    : isThisDownloading
                                      ? `${downloadingGguf.percent.toFixed(0)}%`
                                      : 'Unduh'}
                                </button>
                              </div>
                            );
                          })}
                        </div>
                        {ggufError && <span className="studio-error-note">{ggufError}</span>}
                      </div>
                    </>
                  )}

                  {aiProvider === 'cloud-api' && (
                    <>
                      <div className="studio-choice-grid">
                        <button
                          type="button"
                          className="studio-choice-btn"
                          onClick={() => {
                            setCloudApiUrl(
                              'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
                            );
                            setCloudModel('gemini-2.5-flash');
                          }}
                        >
                          Google Gemini
                        </button>
                        <button
                          type="button"
                          className="studio-choice-btn"
                          onClick={() => {
                            setCloudApiUrl('https://api.groq.com/openai/v1/chat/completions');
                            setCloudModel('llama-3.3-70b-versatile');
                          }}
                        >
                          Groq (Cepat)
                        </button>
                        <button
                          type="button"
                          className="studio-choice-btn"
                          onClick={() => {
                            setCloudApiUrl('https://openrouter.ai/api/v1/chat/completions');
                            setCloudModel('google/gemini-2.5-flash');
                          }}
                        >
                          OpenRouter
                        </button>
                      </div>
                      <label className="studio-field">
                        <span className="studio-label">Endpoint Chat Completions URL</span>
                        <input
                          type="text"
                          className="studio-input"
                          value={cloudApiUrl}
                          onChange={(e) => setCloudApiUrl(e.target.value)}
                          placeholder="https://generativelanguage.googleapis.com/v1beta/openai/chat/completions"
                        />
                      </label>
                      <div className="studio-two-col">
                        <label className="studio-field">
                          <span className="studio-label">Nama Model</span>
                          <input
                            type="text"
                            className="studio-input"
                            value={cloudModel}
                            onChange={(e) => setCloudModel(e.target.value)}
                            placeholder="gemini-2.5-flash"
                          />
                        </label>
                        <label className="studio-field">
                          <span className="studio-label">API Key</span>
                          <input
                            type="password"
                            className="studio-input"
                            value={cloudApiKey}
                            onChange={(e) => setCloudApiKey(e.target.value)}
                            placeholder="AIza... / gsk_..."
                          />
                        </label>
                      </div>
                    </>
                  )}
                </div>

                <label className="studio-switch-row">
                  <span className="studio-switch-copy">
                    <span className="studio-label">Mode Avatar Bicara Saat Chat Teks</span>
                    <span className="studio-note">
                      Avatar otomatis membacakan setiap balasan dengan suara & ekspresi meski Anda hanya mengetik (tanpa mikrofon).
                    </span>
                  </span>
                  <input
                    type="checkbox"
                    className="studio-checkbox"
                    checked={autoSpeakReplies}
                    onChange={(e) => setAutoSpeakReplies(e.target.checked)}
                  />
                </label>

                <div className="studio-block">
                  <div className="studio-field">
                    <span className="studio-label">Bahasa Mikrofon (STT)</span>
                    <div className="studio-choice-grid">
                      {[
                        { id: 'id-ID', label: 'Indonesia (id-ID)' },
                        { id: 'en-US', label: 'English (en-US)' },
                        { id: 'ja-JP', label: '日本語 (ja-JP)' },
                      ].map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          className={`studio-choice-btn ${sttLang === opt.id ? 'active' : ''}`}
                          onClick={() => setSttLang(opt.id)}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="studio-field">
                    <span className="studio-label">Provider Suara (TTS)</span>
                    <div className="studio-choice-grid">
                      {(
                        [
                          { id: 'piper-local', label: 'Piper Lokal (Offline)' },
                          { id: 'edge-neural', label: 'Edge Neural (Cloud)' },
                          { id: 'web-speech', label: 'Suara Lokal HP / OS (Offline)' },
                          { id: 'local-http', label: 'Voice Clone Lokal' },
                          { id: 'online-api', label: 'Voice Clone Cloud' },
                        ] as const
                      ).map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          className={`studio-choice-btn ${ttsProvider === opt.id ? 'active' : ''}`}
                          onClick={() => {
                            const next = opt.id as TtsProvider;
                            setTtsProvider(next);
                            if (
                              next === 'edge-neural' &&
                              !EDGE_NEURAL_VOICES.some((v) => v.id === ttsVoiceName)
                            ) {
                              setTtsVoiceName('id-ID-GadisNeural');
                            }
                          }}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {ttsProvider === 'piper-local' ? (
                    <div className="studio-field">
                      <div className="studio-row-between">
                        <span className="studio-label">Model Suara Piper Lokal (.onnx)</span>
                        <div className="studio-inline-actions">
                          <button
                            type="button"
                            className="studio-mini-btn"
                            onClick={async () => {
                              setPiperImportNote(null);
                              try {
                                const importedId = await pickAndImportPiperModel();
                                if (!importedId) return;
                                const updatedList = await listPiperModels();
                                setPiperModels(updatedList);
                                setTtsVoiceName(importedId);
                                setPiperImportNote(`Model "${importedId}" berhasil diimpor & dipilih.`);
                              } catch (err) {
                                setPiperImportNote(
                                  err instanceof Error ? err.message : 'Gagal mengimpor model .onnx.',
                                );
                              }
                            }}
                          >
                            + Impor .onnx
                          </button>
                          <button
                            type="button"
                            className="studio-mini-btn"
                            onClick={() => void openPiperModelsDir()}
                            title="Buka folder model Piper di Windows Explorer"
                          >
                            Buka Folder
                          </button>
                        </div>
                      </div>
                      <div className="studio-choice-grid">
                        {[
                          { id: 'auto', label: 'Otomatis (ID ↔ EN)' },
                          { id: 'id_ID-cowok', label: '[ID] Cowok Lokal' },
                          ...piperModels.map((id) => {
                            const langPrefix = id.slice(0, 2).toUpperCase();
                            const tag =
                              id === 'en_US-ryan-medium'
                                ? ' (Cowok)'
                                : id === 'en_US-amy-medium' || id === 'id_ID-news_tts-medium'
                                  ? ' (Cewek)'
                                  : '';
                            return { id, label: `[${langPrefix}] ${id}${tag}` };
                          }),
                        ].map((opt) => {
                          const activeVal =
                            ttsVoiceName === 'auto' ||
                            ttsVoiceName === 'id_ID-cowok' ||
                            piperModels.includes(ttsVoiceName)
                              ? ttsVoiceName
                              : 'auto';
                          return (
                            <button
                              key={opt.id}
                              type="button"
                              className={`studio-choice-btn ${activeVal === opt.id ? 'active' : ''}`}
                              onClick={() => setTtsVoiceName(opt.id)}
                            >
                              {opt.label}
                            </button>
                          );
                        })}
                      </div>
                      {piperImportNote && <span className="studio-counter">{piperImportNote}</span>}
                      <span className="studio-note">
                        Bisa impor file .onnx + .onnx.json hasil training suara custom sendiri (otomatis disalin ke folder Piper lokal).
                      </span>
                    </div>
                  ) : ttsProvider === 'edge-neural' ? (
                    <div className="studio-field">
                      <span className="studio-label">Pilihan Suara Neural</span>
                      <div className="studio-choice-grid">
                        {EDGE_NEURAL_VOICES.map((v) => {
                          const activeVal = EDGE_NEURAL_VOICES.some((x) => x.id === ttsVoiceName)
                            ? ttsVoiceName
                            : 'id-ID-GadisNeural';
                          return (
                            <button
                              key={v.id}
                              type="button"
                              className={`studio-choice-btn ${activeVal === v.id ? 'active' : ''}`}
                              onClick={() => setTtsVoiceName(v.id)}
                            >
                              {v.label}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  ) : ttsProvider === 'web-speech' ? (
                    <div className="studio-field">
                      <span className="studio-label">Suara Sistem</span>
                      <div className="studio-choice-grid">
                        <button
                          type="button"
                          className={`studio-choice-btn ${!ttsVoiceName ? 'active' : ''}`}
                          onClick={() => setTtsVoiceName('')}
                        >
                          Otomatis sesuai bahasa
                        </button>
                        {systemVoices.slice(0, 12).map((v) => (
                          <button
                            key={`${v.name}-${v.lang}`}
                            type="button"
                            className={`studio-choice-btn ${ttsVoiceName === v.name ? 'active' : ''}`}
                            onClick={() => setTtsVoiceName(v.name)}
                          >
                            {v.name} ({v.lang})
                          </button>
                        ))}
                      </div>
                    </div>
                  ) : (
                    <>
                      <div className="studio-field">
                        <span className="studio-label">Preset Platform Voice Cloning / Custom</span>
                        <div className="studio-choice-grid">
                          {(
                            [
                              { id: 'custom-http', label: 'VoiceStudio / Custom HTTP' },
                              { id: 'xtts-local', label: 'XTTS / F5-TTS Lokal' },
                              { id: 'elevenlabs', label: 'ElevenLabs Cloud' },
                              { id: 'fish-audio', label: 'Fish Audio Cloud' },
                            ] as const
                          ).map((opt) => (
                            <button
                              key={opt.id}
                              type="button"
                              className={`studio-choice-btn ${ttsClonePreset === opt.id ? 'active' : ''}`}
                              onClick={() => {
                                const next = opt.id as TtsClonePreset;
                                setTtsClonePreset(next);
                                if (next === 'elevenlabs') {
                                  setTtsEndpointUrl('https://api.elevenlabs.io/v1/text-to-speech/{voice_id}');
                                  if (!ttsModel || ttsModel === 'tts-1') setTtsModel('eleven_multilingual_v2');
                                } else if (next === 'fish-audio') {
                                  setTtsEndpointUrl('https://api.fish.audio/v1/tts');
                                } else if (next === 'xtts-local') {
                                  setTtsEndpointUrl('http://127.0.0.1:8020/tts_to_audio');
                                } else if (ttsProvider === 'local-http') {
                                  setTtsEndpointUrl('http://127.0.0.1:5000/api/tts');
                                }
                              }}
                            >
                              {opt.label}
                            </button>
                          ))}
                        </div>
                      </div>

                      <label className="studio-field">
                        <span className="studio-label">Endpoint URL TTS</span>
                        <input
                          type="text"
                          className="studio-input"
                          value={ttsEndpointUrl}
                          onChange={(e) => setTtsEndpointUrl(e.target.value)}
                          placeholder={
                            ttsClonePreset === 'elevenlabs'
                              ? 'https://api.elevenlabs.io/v1/text-to-speech/{voice_id}'
                              : ttsClonePreset === 'fish-audio'
                                ? 'https://api.fish.audio/v1/tts'
                                : ttsClonePreset === 'xtts-local'
                                  ? 'http://127.0.0.1:8020/tts_to_audio'
                                  : 'http://127.0.0.1:5000/api/tts'
                          }
                        />
                      </label>

                      <label className="studio-field">
                        <span className="studio-label">Voice ID / Nama Suara Clone</span>
                        <input
                          type="text"
                          className="studio-input"
                          value={ttsVoiceName}
                          onChange={(e) => setTtsVoiceName(e.target.value)}
                          placeholder={
                            ttsClonePreset === 'elevenlabs'
                              ? 'Tempel ElevenLabs Voice ID...'
                              : ttsClonePreset === 'fish-audio'
                                ? 'Tempel Fish Audio Reference ID...'
                                : 'Nama voice / speaker clone...'
                          }
                        />
                      </label>

                      {(ttsProvider === 'local-http' || ttsClonePreset === 'xtts-local' || ttsClonePreset === 'custom-http') && (
                        <div className="studio-field">
                          <div className="studio-row-between">
                            <span className="studio-label">Sampel Suara Referensi Cloning (.wav/.mp3)</span>
                            <div className="studio-inline-actions">
                              <button
                                type="button"
                                className="studio-mini-btn"
                                onClick={async () => {
                                  const picked = await pickVoiceSampleAudio();
                                  if (picked) setTtsCloneRefAudioPath(picked);
                                }}
                              >
                                Pilih Audio
                              </button>
                              {ttsCloneRefAudioPath && (
                                <button
                                  type="button"
                                  className="studio-mini-btn"
                                  onClick={() => setTtsCloneRefAudioPath(null)}
                                >
                                  Hapus
                                </button>
                              )}
                            </div>
                          </div>
                          <div className="studio-readout" title={ttsCloneRefAudioPath ?? 'Belum dipilih'}>
                            {ttsCloneRefAudioPath
                              ? ttsCloneRefAudioPath.split(/[\\/]/).pop()
                              : 'Opsional: pilih klip 5-15 detik suara asli/clone Anda'}
                          </div>
                        </div>
                      )}

                      {(ttsProvider === 'online-api' ||
                        ttsClonePreset === 'elevenlabs' ||
                        ttsClonePreset === 'fish-audio') && (
                        <div className="studio-two-col">
                          <label className="studio-field">
                            <span className="studio-label">Model TTS</span>
                            <input
                              type="text"
                              className="studio-input"
                              value={ttsModel}
                              onChange={(e) => setTtsModel(e.target.value)}
                              placeholder={
                                ttsClonePreset === 'elevenlabs' ? 'eleven_multilingual_v2' : 'tts-1'
                              }
                            />
                          </label>
                          <label className="studio-field">
                            <span className="studio-label">API Key</span>
                            <input
                              type="password"
                              className="studio-input"
                              value={ttsApiKey}
                              onChange={(e) => setTtsApiKey(e.target.value)}
                              placeholder="sk-... / xi-api-key..."
                            />
                          </label>
                        </div>
                      )}
                    </>
                  )}

                  <div className="studio-rate-row">
                    <label className="studio-field" style={{ flex: 1 }}>
                      <span className="studio-label">
                        Kecepatan Bicara: <strong className="studio-num">{ttsRate.toFixed(2)}x</strong>
                      </span>
                      <input
                        type="range"
                        className="studio-range"
                        min={0.6}
                        max={1.6}
                        step={0.05}
                        value={ttsRate}
                        onChange={(e) => setTtsRate(Number(e.target.value))}
                      />
                    </label>
                    <button
                      type="button"
                      className="studio-action-btn"
                      onClick={() => void handleTestVoice()}
                    >
                      {testingVoice ? (
                        <>
                          <IconStop size={11} /> Hentikan
                        </>
                      ) : (
                        <>
                          <IconVolume size={13} /> Uji Suara
                        </>
                      )}
                    </button>
                  </div>
                  {voiceTestError && <span className="studio-error-note">{voiceTestError}</span>}
                </div>
              </div>
            )}

            {section === 'guide' && (
              <div className="studio-stack">
                <div className="studio-block">
                  <span className="studio-label">1. Kontrol Avatar 3D & Shortcut</span>
                  <div className="studio-slot-list">
                    <div className="studio-slot-row">
                      <span className="studio-memory-text">Geser posisi avatar</span>
                      <span className="studio-slot-name">Klik kiri + seret tubuh</span>
                    </div>
                    <div className="studio-slot-row">
                      <span className="studio-memory-text">Putar 360° & atas-bawah</span>
                      <span className="studio-slot-name">Klik kanan + seret</span>
                    </div>
                    <div className="studio-slot-row">
                      <span className="studio-memory-text">Perbesar / perkecil (Zoom)</span>
                      <span className="studio-slot-name">Scroll mouse di atas avatar</span>
                    </div>
                    <div className="studio-slot-row">
                      <span className="studio-memory-text">Reset rotasi & ukuran</span>
                      <span className="studio-slot-name">Klik ganda pada avatar</span>
                    </div>
                    <div className="studio-slot-row">
                      <span className="studio-memory-text">Panggil & bicara instan</span>
                      <span className="studio-slot-name">Alt + Space (global)</span>
                    </div>
                    <div className="studio-slot-row">
                      <span className="studio-memory-text">Tutup jendela pengaturan</span>
                      <span className="studio-slot-name">Esc / seret header atas</span>
                    </div>
                  </div>
                </div>

                <div className="studio-block">
                  <span className="studio-label">2. Tombol Cepat di Layar Obrolan</span>
                  <div className="studio-slot-list">
                    <div className="studio-slot-row">
                      <span className="studio-memory-text">Buka / Tutup (bawah kaki)</span>
                      <span className="studio-slot-name">Tampilkan/sembunyikan panel + FPS</span>
                    </div>
                    <div className="studio-slot-row">
                      <span className="studio-memory-text">Ikon Speaker</span>
                      <span className="studio-slot-name">Avatar bicara walau hanya mengetik</span>
                    </div>
                    <div className="studio-slot-row">
                      <span className="studio-memory-text">Ikon Mikrofon</span>
                      <span className="studio-slot-name">Mode suara hands-free real-time</span>
                    </div>
                    <div className="studio-slot-row">
                      <span className="studio-memory-text">Ikon Kamera</span>
                      <span className="studio-slot-name">Webcam Vision + tombol Lihat Sekarang</span>
                    </div>
                    <div className="studio-slot-row">
                      <span className="studio-memory-text">Ikon Monitor</span>
                      <span className="studio-slot-name">Screen Vision (baca layar/error)</span>
                    </div>
                  </div>
                </div>

                <div className="studio-block">
                  <span className="studio-label">3. Tambah Animasi Idle (.vrma) & Avatar (.vrm)</span>
                  <p className="studio-note">
                    1) Unduh animasi dari Mixamo (Format FBX Binary .fbx, Without Skin, 60 FPS).
                    2) Konversi .fbx ke .vrma lewat web fbx2vrma-converter atau Blender VRM Add-on.
                    3) Buka tab 02 Avatar &amp; Gerak lalu klik &ldquo;+ Tambah .vrma&rdquo; (atau impor .vrm / drag-and-drop .vrm langsung ke avatar).
                  </p>
                </div>

                <div className="studio-block">
                  <span className="studio-label">4. Suara Piper Lokal &amp; Voice Cloning</span>
                  <p className="studio-note">
                    Piper Neural Lokal berjalan 100% offline (~140 ms), mendukung deteksi otomatis ID/EN, suara cowok/cewek, nada emosi otomatis (senang, marah, sedih, kaget), dan tidak membacakan emoji. Untuk suara custom/clone dari VoiceStudio, ElevenLabs, Fish Audio, atau XTTS/F5-TTS/GPT-SoVITS lokal, pilih provider Voice Cloning di tab 04 Otak &amp; Suara atau impor file .onnx langsung.
                  </p>
                </div>

                <div className="studio-block">
                  <span className="studio-label">5. Daftar Perintah AI &amp; Tool OS</span>
                  <div className="studio-slot-list">
                    <div className="studio-slot-row">
                      <span className="studio-memory-text">Buka Aplikasi / Web</span>
                      <span className="studio-slot-name">&ldquo;Buka WhatsApp / Spotify / YouTube&rdquo;</span>
                    </div>
                    <div className="studio-slot-row">
                      <span className="studio-memory-text">Buka Folder Lokal</span>
                      <span className="studio-slot-name">&ldquo;Buka folder Downloads / Dokumen&rdquo;</span>
                    </div>
                    <div className="studio-slot-row">
                      <span className="studio-memory-text">Volume &amp; Media</span>
                      <span className="studio-slot-name">&ldquo;Kecilkan volume / Pause / Next lagu&rdquo;</span>
                    </div>
                    <div className="studio-slot-row">
                      <span className="studio-memory-text">Timer &amp; Pengingat</span>
                      <span className="studio-slot-name">&ldquo;Ingatkan 5 menit lagi istirahat&rdquo;</span>
                    </div>
                    <div className="studio-slot-row">
                      <span className="studio-memory-text">Cek Laptop &amp; Kunci</span>
                      <span className="studio-slot-name">&ldquo;Cek baterai &amp; RAM&rdquo; / &ldquo;Kunci layar&rdquo;</span>
                    </div>
                    <div className="studio-slot-row">
                      <span className="studio-memory-text">Memori Permanen</span>
                      <span className="studio-slot-name">&ldquo;Ingat namaku ...&rdquo; / &ldquo;Lupakan ...&rdquo;</span>
                    </div>
                    <div className="studio-slot-row">
                      <span className="studio-memory-text">Baca Layar / Kamera</span>
                      <span className="studio-slot-name">&ldquo;Lihat layar, error ini kenapa?&rdquo;</span>
                    </div>
                  </div>
                </div>

                <div className="studio-block">
                  <span className="studio-label">6. Sembunyikan vs Matikan Penuh</span>
                  <p className="studio-note">
                    Klik kiri ikon tray (pojok kanan bawah) hanya menyembunyikan avatar sementara. Untuk mematikan aplikasi sepenuhnya (0 proses latar belakang termasuk piper.exe), klik kanan ikon tray lalu pilih Keluar Sepenuhnya, atau ucapkan/ketik &ldquo;keluar&rdquo; pada agen.
                  </p>
                </div>
              </div>
            )}
          </div>

          <footer className="studio-footer">
            <button
              type="button"
              className="studio-ghost-btn"
              onClick={() => {
                stopSpeaking();
                onClose();
              }}
            >
              Batal
            </button>
            <button type="submit" className="studio-save-btn" disabled={saving}>
              {saving ? 'Menyimpan...' : 'Simpan Perubahan'}
            </button>
          </footer>
        </div>
      </form>
    </div>
  );
}
