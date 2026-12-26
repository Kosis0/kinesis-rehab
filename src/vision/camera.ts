export interface CameraDeviceInfo {
  deviceId: string;
  label: string;
}

export type CameraErrorCode =
  | 'not_supported'
  | 'permission_denied'
  | 'not_found'
  | 'in_use'
  | 'overconstrained'
  | 'unknown';

export interface CameraError {
  code: CameraErrorCode;
  message: string;
}

export interface StartCameraOptions {
  deviceId?: string;
  width: number;
  height: number;
  frameRate?: number;
}

const VALID_ERROR_CODES = new Set<string>([
  'not_supported',
  'permission_denied',
  'not_found',
  'in_use',
  'overconstrained',
  'unknown',
]);

class CameraStreamError extends Error implements CameraError {
  readonly code: CameraErrorCode;

  constructor(code: CameraErrorCode, message: string) {
    super(message);
    this.name = 'CameraStreamError';
    this.code = code;
  }
}

export function isCameraSupported(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    typeof navigator.mediaDevices?.getUserMedia === 'function'
  );
}

export function classifyCameraError(err: unknown): CameraError {
  if (err && typeof err === 'object') {
    const maybe = err as { code?: unknown; name?: unknown; message?: unknown };
    if (
      typeof maybe.code === 'string' &&
      VALID_ERROR_CODES.has(maybe.code) &&
      typeof maybe.message === 'string'
    ) {
      return { code: maybe.code as CameraErrorCode, message: maybe.message };
    }
    const name = typeof maybe.name === 'string' ? maybe.name : '';
    const detail = typeof maybe.message === 'string' ? maybe.message.trim() : '';

    switch (name) {
      case 'NotAllowedError':
      case 'PermissionDeniedError':
      case 'SecurityError':
        return {
          code: 'permission_denied',
          message: 'Camera permission was denied. Allow camera access in your browser or OS settings and retry.',
        };
      case 'NotFoundError':
      case 'DevicesNotFoundError':
        return {
          code: 'not_found',
          message: 'No camera was detected. Connect a webcam or select another input device.',
        };
      case 'NotReadableError':
      case 'TrackStartError':
      case 'AbortError':
        return {
          code: 'in_use',
          message: 'The camera could not be opened because it may be in use by another application.',
        };
      case 'OverconstrainedError':
      case 'ConstraintNotSatisfiedError':
        return {
          code: 'overconstrained',
          message: 'The selected camera does not support the requested resolution or frame rate.',
        };
      case 'TypeError':
        if (!isCameraSupported()) {
          return {
            code: 'not_supported',
            message: 'Camera access is not supported in this browser or insecure context.',
          };
        }
        break;
      default:
        break;
    }

    if (detail) {
      return { code: 'unknown', message: detail };
    }
  }

  return {
    code: 'unknown',
    message: typeof err === 'string' && err.trim() ? err.trim() : 'An unexpected camera error occurred.',
  };
}

export async function listVideoDevices(): Promise<CameraDeviceInfo[]> {
  if (
    typeof navigator === 'undefined' ||
    typeof navigator.mediaDevices?.enumerateDevices !== 'function'
  ) {
    return [];
  }
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    const cameras: CameraDeviceInfo[] = [];
    for (let i = 0; i < devices.length; i += 1) {
      const dev = devices[i];
      if (!dev || dev.kind !== 'videoinput') continue;
      const label = dev.label.trim() || `Camera ${cameras.length + 1}`;
      cameras.push({ deviceId: dev.deviceId, label });
    }
    return cameras;
  } catch {
    return [];
  }
}

export async function startCameraStream(options: StartCameraOptions): Promise<MediaStream> {
  if (!isCameraSupported()) {
    throw new CameraStreamError(
      'not_supported',
      'Camera access is not supported in this browser or insecure context.',
    );
  }

  const videoConstraints: MediaTrackConstraints = {
    width: { ideal: options.width },
    height: { ideal: options.height },
  };
  if (options.frameRate !== undefined && Number.isFinite(options.frameRate)) {
    videoConstraints.frameRate = { ideal: options.frameRate };
  }
  if (options.deviceId) {
    videoConstraints.deviceId = { exact: options.deviceId };
  } else {
    videoConstraints.facingMode = { ideal: 'user' };
  }

  try {
    return await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: videoConstraints,
    });
  } catch (err) {
    const classified = classifyCameraError(err);
    throw new CameraStreamError(classified.code, classified.message);
  }
}

export async function applyCameraResolution(
  stream: MediaStream | null,
  width: number,
  height: number,
): Promise<boolean> {
  if (!stream) return false;
  const track = stream.getVideoTracks()[0];
  if (!track || typeof track.applyConstraints !== 'function') {
    return false;
  }
  try {
    await track.applyConstraints({
      width: { ideal: width },
      height: { ideal: height },
    });
    return true;
  } catch {
    return false;
  }
}

export function stopCameraStream(stream: MediaStream | null): void {
  if (!stream) return;
  const tracks = stream.getTracks();
  for (let i = 0; i < tracks.length; i += 1) {
    try {
      tracks[i]?.stop();
    } catch {
      // Ignore tracks that are already stopped.
    }
  }
}

type VideoFrameCb = (now: DOMHighResTimeStamp, metadata: { mediaTime?: number }) => void;

interface VideoWithRvfc {
  requestVideoFrameCallback(callback: VideoFrameCb): number;
  cancelVideoFrameCallback(handle: number): void;
}

export function startVideoFrameLoop(
  video: HTMLVideoElement,
  onFrame: (tsMs: number) => void,
): () => void {
  let stopped = false;

  const maybeRvfc = video as unknown as Partial<VideoWithRvfc>;
  if (
    typeof maybeRvfc.requestVideoFrameCallback === 'function' &&
    typeof maybeRvfc.cancelVideoFrameCallback === 'function'
  ) {
    const rvfcVideo = maybeRvfc as VideoWithRvfc;
    let handle = 0;
    let lastMediaTime = -1;

    const tick: VideoFrameCb = (now, metadata) => {
      if (stopped) return;
      handle = rvfcVideo.requestVideoFrameCallback(tick);
      if (video.readyState < 2) return;
      const mediaTime = metadata?.mediaTime;
      // Safari can report mediaTime === 0 repeatedly on live camera streams.
      if (mediaTime !== undefined && mediaTime > 0) {
        if (mediaTime === lastMediaTime) return;
        lastMediaTime = mediaTime;
      }
      onFrame(now);
    };

    handle = rvfcVideo.requestVideoFrameCallback(tick);
    return () => {
      stopped = true;
      try {
        rvfcVideo.cancelVideoFrameCallback(handle);
      } catch {
        // Ignore cancellation after detach.
      }
    };
  }

  let rafId = 0;
  let lastCurrentTime = -1;

  const tick = (now: number): void => {
    if (stopped) return;
    rafId = requestAnimationFrame(tick);
    if (video.readyState >= 2 && video.currentTime !== lastCurrentTime) {
      lastCurrentTime = video.currentTime;
      onFrame(now);
    }
  };

  rafId = requestAnimationFrame(tick);
  return () => {
    stopped = true;
    cancelAnimationFrame(rafId);
  };
}
