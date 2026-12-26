export interface VisionController {
  stream: MediaStream;
  captureNow: () => string | null;
  getLatestSnapshot: () => string | null;
  stop: () => void;
}

const MAX_DIMENSION = 512;
const JPEG_QUALITY = 0.78;
const SNAPSHOT_INTERVAL_MS = 2000;
const VIRTUAL_CAMERA_PATTERN = /(iriun|droidcam|virtual|obs|manycam|snap camera|epoccam|ivcam)/i;

function isVirtualCameraLabel(label: string): boolean {
  return VIRTUAL_CAMERA_PATTERN.test(label);
}

async function openBestPhysicalCameraStream(): Promise<MediaStream> {
  const baseVideo: MediaTrackConstraints = {
    width: { ideal: 640 },
    height: { ideal: 480 },
    facingMode: 'user',
  };

  let stream = await navigator.mediaDevices.getUserMedia({
    video: baseVideo,
    audio: false,
  });

  const track = stream.getVideoTracks()[0];
  const currentLabel = track?.label || '';

  if (!track || track.readyState !== 'live' || isVirtualCameraLabel(currentLabel)) {
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      const cameras = devices.filter(
        (d) => d.kind === 'videoinput' && d.deviceId !== track?.getSettings().deviceId,
      );

      // Prefer real physical cameras over virtual webcam drivers (e.g. Iriun, OBS)
      cameras.sort(
        (a, b) => Number(isVirtualCameraLabel(a.label)) - Number(isVirtualCameraLabel(b.label)),
      );

      for (const cam of cameras) {
        if (isVirtualCameraLabel(cam.label)) continue;
        try {
          const alt = await navigator.mediaDevices.getUserMedia({
            video: {
              width: { ideal: 640 },
              height: { ideal: 480 },
              deviceId: { exact: cam.deviceId },
            },
            audio: false,
          });
          const altTrack = alt.getVideoTracks()[0];
          if (altTrack && altTrack.readyState === 'live') {
            stream.getTracks().forEach((t) => t.stop());
            stream = alt;
            break;
          }
          alt.getTracks().forEach((t) => t.stop());
        } catch {
          // Try next physical camera
        }
      }
    } catch {
      // Keep original stream if enumeration fails
    }
  }

  return stream;
}

export function isCameraSupported(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    typeof navigator.mediaDevices?.getUserMedia === 'function'
  );
}

/**
 * Captures a compressed JPEG frame (max 512x512) from a live HTMLVideoElement
 * and returns raw base64 (without `data:image/jpeg;base64,` prefix) for Ollama `/api/chat` `images`.
 */
export function captureCompressedSnapshot(
  video: HTMLVideoElement,
  canvas: HTMLCanvasElement,
): string | null {
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  if (!vw || !vh) return null;

  const scale = Math.min(1, MAX_DIMENSION / Math.max(vw, vh));
  const width = Math.max(1, Math.round(vw * scale));
  const height = Math.max(1, Math.round(vh * scale));

  if (canvas.width !== width) canvas.width = width;
  if (canvas.height !== height) canvas.height = height;

  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  ctx.drawImage(video, 0, 0, width, height);
  const dataUrl = canvas.toDataURL('image/jpeg', JPEG_QUALITY);
  const commaIdx = dataUrl.indexOf(',');
  return commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : dataUrl;
}

/**
 * Starts the webcam stream, maintains a rolling compressed snapshot (every 2s),
 * and guarantees full `MediaStreamTrack.stop()` cleanup when stopped.
 */
export async function startVisionStream(options?: {
  onSnapshot?: (base64Jpeg: string) => void;
}): Promise<VisionController> {
  if (!isCameraSupported()) {
    throw new Error('Kamera / WebRTC tidak tersedia di perangkat ini.');
  }

  let stream: MediaStream;
  try {
    stream = await openBestPhysicalCameraStream();
  } catch (err) {
    if (err instanceof DOMException && err.name === 'NotAllowedError') {
      throw new Error('Izin kamera ditolak. Aktifkan akses kamera di pengaturan Windows.');
    }
    if (err instanceof DOMException && err.name === 'NotFoundError') {
      throw new Error('Kamera tidak ditemukan di perangkat ini.');
    }
    throw new Error(
      `Gagal membuka kamera: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  // Offscreen video + canvas so periodic 2s snapshots work even when chat panel is collapsed
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.srcObject = stream;

  await video.play().catch(() => {});

  const canvas = document.createElement('canvas');
  let latestSnapshot: string | null = null;
  let stopped = false;

  const takeFrame = (): string | null => {
    if (stopped) return null;
    const snap = captureCompressedSnapshot(video, canvas);
    if (snap) {
      latestSnapshot = snap;
      options?.onSnapshot?.(snap);
    }
    return snap;
  };

  // Capture an initial frame shortly after video metadata is ready, then every 2s
  const warmupTimer = window.setTimeout(() => {
    takeFrame();
  }, 350);

  const intervalId = window.setInterval(() => {
    takeFrame();
  }, SNAPSHOT_INTERVAL_MS);

  const stop = () => {
    if (stopped) return;
    stopped = true;
    window.clearTimeout(warmupTimer);
    window.clearInterval(intervalId);
    stream.getTracks().forEach((track) => track.stop());
    video.pause();
    video.srcObject = null;
    latestSnapshot = null;
  };

  return {
    stream,
    captureNow: () => takeFrame(),
    getLatestSnapshot: () => latestSnapshot ?? takeFrame(),
    stop,
  };
}
