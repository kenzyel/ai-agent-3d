import { useEffect, useRef, useState } from 'react';
import {
  IconCamera,
  IconChat,
  IconClose,
  IconMic,
  IconMonitor,
  IconRefresh,
  IconSend,
  IconSettings,
  IconStop,
  IconVolume,
} from './Icons';
import type {
  AiState,
  BubbleTheme,
  ChatMessage,
  PerformanceMode,
  WindowCategory,
} from '../types/overlay';

interface ChatBubbleProps {
  agentName: string;
  bubbleTheme: BubbleTheme;
  activeWindowCategory: WindowCategory;
  aiState: AiState;
  performanceMode: PerformanceMode;
  messages: ChatMessage[];
  isOpen: boolean;
  autoSpeakReplies: boolean;
  voiceModeEnabled: boolean;
  isListening: boolean;
  micLevel: number;
  interimTranscript: string;
  sttSupported: boolean;
  visionEnabled: boolean;
  visionStream: MediaStream | null;
  screenVisionEnabled: boolean;
  activeTimer: { label: string; remainingSec: number } | null;
  errorText?: string | null;
  onToggleOpen: () => void;
  onCollapseDock: () => void;
  onToggleAutoSpeak: () => void;
  onToggleVoiceMode: () => void;
  onToggleVision: () => void;
  onAskVisionNow: () => void;
  onToggleScreenVision: () => void;
  onAskScreenNow: () => void;
  onCancelTimer: () => void;
  onTriggerListen: () => void;
  onOpenSettings: () => void;
  onSendMessage: (text: string) => void;
  onStopStreaming: () => void;
  onClearHistory: () => void;
  onActivity: () => void;
}

const STATE_LABELS: Record<AiState, string> = {
  idle: 'Siaga',
  listening: 'Mendengar...',
  thinking: 'Berpikir...',
  talking: 'Berbicara',
};

const PROACTIVE_PROMPTS: Record<WindowCategory, string> = {
  coding: 'Lagi ngoding? Ada error yang perlu dicek?',
  browser: 'Bantu cari referensi?',
  writing: 'Mau bantu susun atau rapikan tulisan?',
  media: 'Lagi santai? Panggil saja kalau butuh bantuan.',
  other: 'Bantu cari referensi?',
};

export function ChatBubble({
  agentName,
  bubbleTheme,
  activeWindowCategory,
  aiState,
  performanceMode,
  messages,
  isOpen,
  autoSpeakReplies,
  voiceModeEnabled,
  isListening,
  micLevel,
  interimTranscript,
  sttSupported,
  visionEnabled,
  visionStream,
  screenVisionEnabled,
  activeTimer,
  errorText,
  onToggleOpen,
  onCollapseDock,
  onToggleAutoSpeak,
  onToggleVoiceMode,
  onToggleVision,
  onAskVisionNow,
  onToggleScreenVision,
  onAskScreenNow,
  onCancelTimer,
  onTriggerListen,
  onOpenSettings,
  onSendMessage,
  onStopStreaming,
  onClearHistory,
  onActivity,
}: ChatBubbleProps) {
  const [draft, setDraft] = useState('');
  const listRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const previewVideoRef = useRef<HTMLVideoElement | null>(null);

  const isBusy = aiState === 'thinking' || aiState === 'talking';

  useEffect(() => {
    const videoEl = previewVideoRef.current;
    if (!videoEl) return;
    if (visionEnabled && visionStream) {
      videoEl.srcObject = visionStream;
      void videoEl.play().catch(() => {});
    } else {
      videoEl.srcObject = null;
    }
  }, [visionEnabled, visionStream]);

  useEffect(() => {
    if (isOpen && listRef.current) {
      listRef.current.scrollTop = listRef.current.scrollHeight;
    }
  }, [messages, isOpen]);

  useEffect(() => {
    if (isOpen) {
      inputRef.current?.focus();
    }
  }, [isOpen]);

  const handleSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    const text = draft.trim();
    if (!text || isBusy) return;
    setDraft('');
    onSendMessage(text);
  };

  const latestAssistant = [...messages]
    .reverse()
    .find((m) => m.role === 'assistant' && m.content.trim().length > 0);

  const proactiveText = PROACTIVE_PROMPTS[activeWindowCategory] ?? PROACTIVE_PROMPTS.other;

  return (
    <div className={`chat-dock theme-${bubbleTheme}`} onPointerEnter={onActivity}>
      {/* Active countdown timer pill */}
      {activeTimer && (
        <div className="timer-live-pill" role="status">
          <span className="timer-time">
            {String(Math.floor(activeTimer.remainingSec / 60)).padStart(2, '0')}:
            {String(activeTimer.remainingSec % 60).padStart(2, '0')}
          </span>
          <span className="timer-label">{activeTimer.label}</span>
          <button
            type="button"
            className="icon-btn vision-close-btn"
            onClick={onCancelTimer}
            title="Batalkan Timer"
            aria-label="Batalkan Timer"
          >
            <IconClose size={11} />
          </button>
        </div>
      )}

      {/* Screen Vision quick action chip when Screen Vision Mode is ON */}
      {screenVisionEnabled && (
        <div className="screen-vision-pill">
          <span className="vision-badge">
            <span className="vision-live-dot" /> LAYAR
          </span>
          <button
            type="button"
            className="vision-ask-btn"
            disabled={isBusy}
            onClick={onAskScreenNow}
            title="Tangkap layar sekarang & minta agen membacanya"
          >
            Baca Layar
          </button>
          <button
            type="button"
            className="icon-btn vision-close-btn"
            onClick={onToggleScreenVision}
            title="Matikan Mode Baca Layar"
            aria-label="Matikan Mode Baca Layar"
          >
            <IconClose size={11} />
          </button>
        </div>
      )}

      {/* Compact live camera preview chip when Vision Mode is ON */}
      {visionEnabled && (
        <div className="vision-preview-card">
          <video ref={previewVideoRef} className="vision-video" muted playsInline />
          <div className="vision-preview-meta">
            <div className="vision-head-row">
              <span className="vision-badge">
                <span className="vision-live-dot" /> VISION
              </span>
              <button
                type="button"
                className="icon-btn vision-close-btn"
                onClick={onToggleVision}
                title="Matikan Kamera"
                aria-label="Matikan Kamera"
              >
                <IconClose size={11} />
              </button>
            </div>
            <button
              type="button"
              className="vision-ask-btn"
              disabled={isBusy}
              onClick={onAskVisionNow}
              title="Minta agen mengamati apa yang ada di depan kamera sekarang"
            >
              Lihat Sekarang
            </button>
          </div>
        </div>
      )}

      {/* Live voice status pill (clickable to finish & send immediately) */}
      {(isListening || interimTranscript) && (
        <button
          type="button"
          className="voice-live-pill"
          role="status"
          onClick={isListening ? onTriggerListen : undefined}
          title={isListening ? 'Klik untuk kirim ucapan sekarang' : undefined}
        >
          <span className={`status-dot ${isListening ? 'listening' : 'busy'}`} />
          {isListening && (
            <span className="mic-meter" aria-hidden="true">
              <span
                className="mic-meter-fill"
                style={{ width: `${Math.max(8, Math.round(micLevel * 100))}%` }}
              />
            </span>
          )}
          <span className="voice-live-text">
            {interimTranscript || 'Mendengarkan... silakan bicara'}
          </span>
        </button>
      )}

      {/* Floating error banner even when chat panel is collapsed */}
      {!isOpen && errorText && (
        <div className="chat-error floating-error" role="alert">
          {errorText}
        </div>
      )}

      {/* Sleek frosted companion card when chat drawer is collapsed */}
      {!isOpen && (
        <div className="companion-card">
          <div className="companion-top-row">
            <div className="companion-brand">
              <span
                className={`status-dot ${
                  isListening ? 'listening' : isBusy ? 'busy' : performanceMode
                }`}
              />
              <span className="companion-name">{agentName}</span>
              <span className="companion-state">{STATE_LABELS[aiState]}</span>
            </div>
            <button
              type="button"
              className="companion-hide-btn"
              onClick={onCollapseDock}
              title="Tutup panel (tampilkan avatar saja)"
              aria-label="Tutup panel obrolan"
            >
              <IconClose size={11} />
            </button>
          </div>

          <button
            type="button"
            className="companion-prompt-btn"
            onClick={onToggleOpen}
            title="Klik untuk membuka obrolan (atau tekan Alt+Space untuk bicara)"
          >
            {latestAssistant ? latestAssistant.content : proactiveText}
          </button>

          <div className="companion-controls">
            <button
              type="button"
              className="hud-icon-btn"
              onClick={onToggleOpen}
              title="Buka Obrolan Teks"
              aria-label="Buka Obrolan"
            >
              <IconChat size={13} />
            </button>
            <button
              type="button"
              className={`hud-icon-btn ${autoSpeakReplies ? 'voice-on' : ''}`}
              onClick={onToggleAutoSpeak}
              title={
                autoSpeakReplies
                  ? 'Mode Avatar Bicara AKTIF (balasan teks ikut dibacakan — klik untuk bisukan)'
                  : 'Aktifkan Mode Avatar Bicara (bacakan balasan teks tanpa mikrofon)'
              }
              aria-label="Toggle Mode Avatar Bicara"
              aria-pressed={autoSpeakReplies}
            >
              <IconVolume size={13} />
            </button>
            <button
              type="button"
              className={`hud-icon-btn ${voiceModeEnabled ? 'voice-on' : ''} ${
                isListening ? 'listening' : ''
              }`}
              onClick={onToggleVoiceMode}
              title={
                voiceModeEnabled
                  ? 'Mode Suara AKTIF (Alt+Space / klik untuk matikan)'
                  : 'Aktifkan Mode Suara (Alt+Space)'
              }
              aria-label="Toggle Mode Suara"
            >
              <IconMic size={13} />
            </button>
            <button
              type="button"
              className={`hud-icon-btn ${visionEnabled ? 'vision-on' : ''}`}
              onClick={onToggleVision}
              title={
                visionEnabled
                  ? 'Mode Kamera AKTIF (klik untuk matikan)'
                  : 'Aktifkan Mode Kamera (Vision)'
              }
              aria-label="Toggle Mode Kamera"
            >
              <IconCamera size={13} />
            </button>
            <button
              type="button"
              className={`hud-icon-btn ${screenVisionEnabled ? 'vision-on' : ''}`}
              onClick={onToggleScreenVision}
              title={
                screenVisionEnabled
                  ? 'Mode Baca Layar AKTIF (klik untuk matikan)'
                  : 'Aktifkan Mode Baca Layar (Screen Vision)'
              }
              aria-label="Toggle Mode Baca Layar"
            >
              <IconMonitor size={13} />
            </button>
            <button
              type="button"
              className="hud-icon-btn"
              onClick={onOpenSettings}
              title="Pengaturan Agen, Animasi & Suara"
              aria-label="Pengaturan"
            >
              <IconSettings size={13} />
            </button>
          </div>
        </div>
      )}

      {/* Expandable mini chat panel */}
      {isOpen && (
        <section className="chat-panel" aria-label={`Chat dengan ${agentName}`}>
          <header className="chat-header">
            <div className="chat-title-group">
              <span
                className={`status-dot ${
                  isListening ? 'listening' : isBusy ? 'busy' : performanceMode
                }`}
              />
              <span className="chat-agent-name">{agentName}</span>
              <span className="chat-state-tag">{STATE_LABELS[aiState]}</span>
            </div>
            <div className="chat-header-actions">
              {messages.length > 0 && (
                <button
                  type="button"
                  className="icon-btn"
                  onClick={onClearHistory}
                  title="Bersihkan percakapan"
                >
                  <IconRefresh size={12} />
                </button>
              )}
              <button
                type="button"
                className="icon-btn"
                onClick={onCollapseDock}
                title="Sembunyikan panel (tampilkan avatar saja)"
              >
                <IconClose size={13} />
              </button>
            </div>
          </header>

          <div ref={listRef} className="chat-messages">
            {messages.length === 0 ? (
              <p className="chat-empty">
                Halo! Saya <strong>{agentName}</strong>. {proactiveText} (Tekan{' '}
                <strong>Alt+Space</strong> kapan saja untuk bicara.)
              </p>
            ) : (
              messages.map((msg) => (
                <div key={msg.id} className={`chat-msg ${msg.role}`}>
                  <div className="chat-msg-bubble">
                    {msg.content || (msg.role === 'assistant' && isBusy ? '…' : '')}
                  </div>
                  {msg.toolNote && <div className="chat-tool-note">{msg.toolNote}</div>}
                </div>
              ))
            )}
          </div>

          {errorText && (
            <div className="chat-error" role="alert">
              {errorText}
            </div>
          )}

          <form className="chat-input-row" onSubmit={handleSubmit}>
            <input
              ref={inputRef}
              type="text"
              className="chat-input"
              placeholder={
                isListening ? 'Mendengarkan suara...' : `Ketik pesan ke ${agentName}...`
              }
              value={draft}
              onChange={(e) => {
                onActivity();
                setDraft(e.target.value);
              }}
              disabled={isBusy}
            />
            {sttSupported && voiceModeEnabled && !isBusy && (
              <button
                type="button"
                className={`chat-send-btn ${isListening ? 'listening' : ''}`}
                onClick={onTriggerListen}
                title={isListening ? 'Kirim rekaman sekarang' : 'Bicara sekarang'}
              >
                <IconMic size={13} />
              </button>
            )}
            {isBusy ? (
              <button
                type="button"
                className="chat-send-btn stop"
                onClick={onStopStreaming}
                title="Hentikan respons / suara"
              >
                <IconStop size={12} />
              </button>
            ) : (
              <button
                type="submit"
                className="chat-send-btn"
                disabled={!draft.trim()}
                title="Kirim pesan"
              >
                <IconSend size={13} />
              </button>
            )}
          </form>
        </section>
      )}

      {/* Compact HUD pill when expanded chat panel is open */}
      {isOpen && (
        <div className="hud-pill">
          <button
            type="button"
            className="hud-icon-btn active"
            onClick={onToggleOpen}
            title="Sembunyikan Chat"
            aria-label="Toggle Chat"
          >
            <IconChat size={13} />
          </button>
          <button
            type="button"
            className={`hud-icon-btn ${autoSpeakReplies ? 'voice-on' : ''}`}
            onClick={onToggleAutoSpeak}
            title={
              autoSpeakReplies
                ? 'Mode Avatar Bicara AKTIF (balasan teks ikut dibacakan — klik untuk bisukan)'
                : 'Aktifkan Mode Avatar Bicara (bacakan balasan teks tanpa mikrofon)'
            }
            aria-label="Toggle Mode Avatar Bicara"
            aria-pressed={autoSpeakReplies}
          >
            <IconVolume size={13} />
          </button>
          <button
            type="button"
            className={`hud-icon-btn ${voiceModeEnabled ? 'voice-on' : ''} ${
              isListening ? 'listening' : ''
            }`}
            onClick={onToggleVoiceMode}
            title={
              voiceModeEnabled
                ? 'Mode Suara AKTIF (Alt+Space / klik untuk matikan)'
                : 'Aktifkan Mode Suara (Alt+Space)'
            }
            aria-label="Toggle Mode Suara"
          >
            <IconMic size={13} />
          </button>
          <button
            type="button"
            className={`hud-icon-btn ${visionEnabled ? 'vision-on' : ''}`}
            onClick={onToggleVision}
            title={
              visionEnabled
                ? 'Mode Kamera AKTIF (klik untuk matikan)'
                : 'Aktifkan Mode Kamera (Vision)'
            }
            aria-label="Toggle Mode Kamera"
          >
            <IconCamera size={13} />
          </button>
          <button
            type="button"
            className={`hud-icon-btn ${screenVisionEnabled ? 'vision-on' : ''}`}
            onClick={onToggleScreenVision}
            title={
              screenVisionEnabled
                ? 'Mode Baca Layar AKTIF (klik untuk matikan)'
                : 'Aktifkan Mode Baca Layar (Screen Vision)'
            }
            aria-label="Toggle Mode Baca Layar"
          >
            <IconMonitor size={13} />
          </button>
          <button
            type="button"
            className="hud-icon-btn"
            onClick={onOpenSettings}
            title="Pengaturan Agen, Animasi & Suara"
            aria-label="Pengaturan"
          >
            <IconSettings size={13} />
          </button>
        </div>
      )}
    </div>
  );
}
