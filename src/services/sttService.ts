export interface AudioRecorderCallbacks {
  onListening?: (deviceLabel?: string) => void;
  onLevel?: (level0to1: number) => void;
  onSpeechDetected?: () => void;
  onAudioCaptured?: (wavBase64: string) => void;
  onError?: (message: string) => void;
  onStopped?: () => void;
}

export interface LocalVoiceCapture {
  stop: () => void;
  finishNow: () => void;
}

export function isSttSupported(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    typeof navigator.mediaDevices?.getUserMedia === 'function' &&
    typeof window !== 'undefined' &&
    typeof window.MediaRecorder !== 'undefined' &&
    (typeof window.AudioContext !== 'undefined' ||
      typeof (window as unknown as { webkitAudioContext?: typeof AudioContext })
        .webkitAudioContext !== 'undefined')
  );
}

function downsampleTo16k(samples: Float32Array, inputSampleRate: number): Int16Array {
  const targetRate = 16000;
  if (inputSampleRate === targetRate) {
    const out = new Int16Array(samples.length);
    for (let i = 0; i < samples.length; i++) {
      const s = Math.max(-1, Math.min(1, samples[i]));
      out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
    }
    return out;
  }

  const ratio = inputSampleRate / targetRate;
  const outLength = Math.floor(samples.length / ratio);
  const out = new Int16Array(outLength);

  let offsetResult = 0;
  let offsetBuffer = 0;
  while (offsetResult < outLength) {
    const nextOffsetBuffer = Math.round((offsetResult + 1) * ratio);
    let accum = 0;
    let count = 0;
    for (let i = offsetBuffer; i < nextOffsetBuffer && i < samples.length; i++) {
      accum += samples[i];
      count++;
    }
    const avg = count > 0 ? accum / count : 0;
    const clamped = Math.max(-1, Math.min(1, avg));
    out[offsetResult] = clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff;
    offsetResult++;
    offsetBuffer = nextOffsetBuffer;
  }
  return out;
}

function encodeWavBase64(pcm16: Int16Array, sampleRate = 16000): string {
  const dataSize = pcm16.length * 2;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  const writeStr = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // Mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, dataSize, true);

  let offset = 44;
  for (let i = 0; i < pcm16.length; i++) {
    view.setInt16(offset, pcm16[i], true);
    offset += 2;
  }

  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

async function blobToWavBase64(blob: Blob): Promise<string | null> {
  if (blob.size < 256) return null;
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  const decodeCtx = new AudioCtx();
  try {
    const arrayBuffer = await blob.arrayBuffer();
    const audioBuffer = await decodeCtx.decodeAudioData(arrayBuffer);
    if (audioBuffer.duration < 0.2) {
      return null;
    }

    // Mix down to mono Float32Array
    const length = audioBuffer.length;
    const mono = new Float32Array(length);
    const channelCount = audioBuffer.numberOfChannels;
    for (let ch = 0; ch < channelCount; ch++) {
      const data = audioBuffer.getChannelData(ch);
      for (let i = 0; i < length; i++) {
        mono[i] += data[i] / channelCount;
      }
    }

    const pcm16 = downsampleTo16k(mono, audioBuffer.sampleRate);
    return encodeWavBase64(pcm16, 16000);
  } finally {
    void decodeCtx.close().catch(() => {});
  }
}

const VIRTUAL_MIC_PATTERN = /(iriun|droidcam|virtual|obs|vb-audio|cable|voicemeeter|steam)/i;

function isVirtualMicLabel(label: string): boolean {
  return VIRTUAL_MIC_PATTERN.test(label);
}

async function openBestActiveMicStream(): Promise<MediaStream> {
  const baseConstraints: MediaTrackConstraints = {
    echoCancellation: true,
    noiseSuppression: true,
    autoGainControl: true,
  };

  let stream = await navigator.mediaDevices.getUserMedia({
    audio: { ...baseConstraints, deviceId: { ideal: 'default' } },
  });

  const track = stream.getAudioTracks()[0];
  const currentLabel = track?.label || '';
  const shouldSearchHardwareMic =
    !track ||
    track.muted ||
    track.readyState !== 'live' ||
    isVirtualMicLabel(currentLabel);

  if (shouldSearchHardwareMic) {
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      const inputs = devices.filter(
        (d) =>
          d.kind === 'audioinput' &&
          d.deviceId !== 'default' &&
          d.deviceId !== 'communications' &&
          d.deviceId !== track?.getSettings().deviceId,
      );

      // Prefer real hardware microphones first, virtual mics last
      inputs.sort((a, b) => Number(isVirtualMicLabel(a.label)) - Number(isVirtualMicLabel(b.label)));

      for (const dev of inputs) {
        if (isVirtualMicLabel(dev.label)) continue;
        try {
          const alt = await navigator.mediaDevices.getUserMedia({
            audio: { ...baseConstraints, deviceId: { exact: dev.deviceId } },
          });
          const altTrack = alt.getAudioTracks()[0];
          if (altTrack && altTrack.readyState === 'live' && !altTrack.muted) {
            stream.getTracks().forEach((t) => t.stop());
            stream = alt;
            break;
          }
          alt.getTracks().forEach((t) => t.stop());
        } catch {
          // Try next hardware mic
        }
      }
    } catch {
      // Keep original stream
    }
  }

  return stream;
}

function pickRecorderMimeType(): string | undefined {
  const candidates = [
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/ogg;codecs=opus',
    'audio/mp4',
  ];
  return candidates.find((type) => MediaRecorder.isTypeSupported(type));
}

/**
 * Captures one spoken utterance using AnalyserNode (live RMS metering & VAD) + MediaRecorder,
 * automatically rebinding to the active Windows microphone whenever `devicechange` fires.
 */
export async function startLocalVoiceCapture(
  callbacks: AudioRecorderCallbacks,
): Promise<LocalVoiceCapture | null> {
  if (!isSttSupported()) {
    callbacks.onError?.('Mikrofon / MediaRecorder tidak tersedia di perangkat ini.');
    return null;
  }

  const SPEECH_RMS_THRESHOLD = 0.012;
  const SILENCE_AFTER_SPEECH_MS = 850;
  const MAX_RECORDING_MS = 12000;

  let closed = false;
  let stream: MediaStream | null = null;
  let audioCtx: AudioContext | null = null;
  let analyser: AnalyserNode | null = null;
  let recorder: MediaRecorder | null = null;
  let pollTimer: number | null = null;
  let recordedChunks: Blob[] = [];
  let speechStarted = false;
  let speechStartAt = 0;
  let lastSpeechAt = 0;
  let shouldEmitOnStop = false;

  const stopInternalMedia = () => {
    if (pollTimer !== null) {
      window.clearInterval(pollTimer);
      pollTimer = null;
    }
    if (recorder && recorder.state !== 'inactive') {
      try {
        recorder.stop();
      } catch {
        // Ignore
      }
    }
    recorder = null;
    if (stream) {
      stream.getTracks().forEach((t) => t.stop());
      stream = null;
    }
    if (audioCtx) {
      void audioCtx.close().catch(() => {});
      audioCtx = null;
    }
    analyser = null;
  };

  const cleanupAll = () => {
    if (closed) return;
    closed = true;
    navigator.mediaDevices.removeEventListener('devicechange', handleDeviceChange);
    stopInternalMedia();
  };

  const finalizeRecording = () => {
    if (closed || !recorder) return;
    shouldEmitOnStop = true;
    if (pollTimer !== null) {
      window.clearInterval(pollTimer);
      pollTimer = null;
    }
    if (recorder.state !== 'inactive') {
      recorder.stop();
    }
  };

  const startStreamPipeline = async () => {
    stopInternalMedia();
    if (closed) return;

    try {
      stream = await openBestActiveMicStream();
    } catch (err) {
      cleanupAll();
      const msg =
        err instanceof DOMException && err.name === 'NotAllowedError'
          ? 'Izin mikrofon ditolak. Aktifkan akses mikrofon di pengaturan Windows.'
          : err instanceof DOMException && err.name === 'NotFoundError'
            ? 'Mikrofon tidak ditemukan di perangkat ini.'
            : `Gagal mengakses mikrofon: ${err instanceof Error ? err.message : String(err)}`;
      callbacks.onError?.(msg);
      return;
    }

    if (closed) {
      stopInternalMedia();
      return;
    }

    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    audioCtx = new AudioCtx();
    if (audioCtx.state === 'suspended') {
      await audioCtx.resume().catch(() => {});
    }

    const source = audioCtx.createMediaStreamSource(stream);
    analyser = audioCtx.createAnalyser();
    analyser.fftSize = 1024;
    analyser.smoothingTimeConstant = 0.2;
    const silentGain = audioCtx.createGain();
    silentGain.gain.value = 0;
    source.connect(analyser);
    analyser.connect(silentGain);
    silentGain.connect(audioCtx.destination);

    const mimeType = pickRecorderMimeType();
    recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
    recordedChunks = [];
    speechStarted = false;
    shouldEmitOnStop = false;

    recorder.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) {
        recordedChunks.push(ev.data);
      }
    };

    recorder.onstop = async () => {
      const emit = shouldEmitOnStop;
      const chunksCopy = [...recordedChunks];
      const type = recorder?.mimeType || 'audio/webm';

      if (!emit) return;

      cleanupAll();
      try {
        const blob = new Blob(chunksCopy, { type });
        const wavBase64 = await blobToWavBase64(blob);
        if (wavBase64) {
          callbacks.onAudioCaptured?.(wavBase64);
        } else {
          callbacks.onStopped?.();
        }
      } catch (err) {
        callbacks.onError?.(
          `Gagal memproses rekaman audio: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    };

    // Start recording in 250ms timeslices so manual/VAD stop always has data
    recorder.start(250);

    const timeData = new Float32Array(analyser.fftSize);
    pollTimer = window.setInterval(() => {
      if (closed || !analyser) return;
      analyser.getFloatTimeDomainData(timeData);

      let sumSq = 0;
      for (let i = 0; i < timeData.length; i++) {
        sumSq += timeData[i] * timeData[i];
      }
      const rms = Math.sqrt(sumSq / timeData.length);
      const level = Math.min(1, rms / 0.08);
      callbacks.onLevel?.(level);

      const now = performance.now();
      if (!speechStarted) {
        if (rms >= SPEECH_RMS_THRESHOLD) {
          speechStarted = true;
          speechStartAt = now;
          lastSpeechAt = now;
          callbacks.onSpeechDetected?.();
        }
        return;
      }

      if (rms >= SPEECH_RMS_THRESHOLD * 0.7) {
        lastSpeechAt = now;
      }

      if (
        now - lastSpeechAt >= SILENCE_AFTER_SPEECH_MS ||
        now - speechStartAt >= MAX_RECORDING_MS
      ) {
        finalizeRecording();
      }
    }, 65);

    const activeLabel = stream.getAudioTracks()[0]?.label || 'Mikrofon Default';
    callbacks.onListening?.(activeLabel);
  };

  // Automatically switch to the newly active Windows mic when user plugs/unplugs headset
  const handleDeviceChange = () => {
    if (closed || speechStarted) return;
    void startStreamPipeline();
  };

  navigator.mediaDevices.addEventListener('devicechange', handleDeviceChange);
  await startStreamPipeline();

  if (closed) {
    return null;
  }

  return {
    stop: () => {
      if (closed) return;
      shouldEmitOnStop = false;
      cleanupAll();
      callbacks.onStopped?.();
    },
    finishNow: () => {
      if (closed) return;
      finalizeRecording();
    },
  };
}
