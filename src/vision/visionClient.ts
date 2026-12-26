import type {
  ActiveSide,
  ModelLoadProgress,
  VisionDelegate,
  VisionFrameOutput,
  VisionModality,
  VisionTier,
  VisionWorkerError,
  VisionWorkerRequest,
  VisionWorkerResponse,
} from './types';

export interface WorkerLike {
  onmessage: ((ev: MessageEvent<VisionWorkerResponse>) => void) | null;
  onerror: ((ev: ErrorEvent) => void) | null;
  postMessage(message: VisionWorkerRequest, transfer?: Transferable[]): void;
  terminate(): void;
}

export interface VisionClientDeps {
  createWorker?: () => WorkerLike;
  createBitmap?: (source: CanvasImageSource) => Promise<ImageBitmap>;
}

export type VisionReadyInfo = Extract<VisionWorkerResponse, { type: 'ready' }>;
export type VisionCalibrationIkEvent = Extract<VisionWorkerResponse, { type: 'calibration_ik' }>;
export type VisionThermalStepDownEvent = Extract<VisionWorkerResponse, { type: 'thermal_step_down' }>;
export type VisionDelegateFallbackEvent = Extract<VisionWorkerResponse, { type: 'delegate_fallback' }>;

export interface VisionClientCallbacks {
  onProgress?: (progress: ModelLoadProgress) => void;
  onReady?: (info: VisionReadyInfo) => void;
  onResult?: (output: VisionFrameOutput) => void;
  onCalibrationIk?: (event: VisionCalibrationIkEvent) => void;
  onThermalStepDown?: (event: VisionThermalStepDownEvent) => void;
  onDelegateFallback?: (event: VisionDelegateFallbackEvent) => void;
  onError?: (error: VisionWorkerError) => void;
}

export type VisionClientInitOptions = Omit<Extract<VisionWorkerRequest, { type: 'init' }>, 'type'>;
export type VisionSyntheticFramePayload = Omit<
  Extract<VisionWorkerRequest, { type: 'synthetic_frame' }>,
  'type'
>;

function defaultCreateWorker(): WorkerLike {
  return new Worker(new URL('./visionWorker.ts', import.meta.url), {
    type: 'module',
  }) as unknown as WorkerLike;
}

const DEFAULT_INFERENCE_WIDTH = 320;
const MIN_INFERENCE_WIDTH = 192;
const MAX_INFERENCE_WIDTH = 640;

function clampInferenceWidth(width: number): number {
  if (!Number.isFinite(width)) return DEFAULT_INFERENCE_WIDTH;
  return Math.max(MIN_INFERENCE_WIDTH, Math.min(MAX_INFERENCE_WIDTH, Math.round(width)));
}

/**
 * Reusable `OffscreenCanvas` downscaler avoiding Chromium's 17+ ms worst-case
 * `createImageBitmap(video, { resizeWidth })` GPU-readback stalls while keeping
 * the visible `<video>` element at crisp HD resolution.
 */
class FastFrameDownscaler {
  private canvas: OffscreenCanvas | null = null;
  private ctx: OffscreenCanvasRenderingContext2D | null = null;
  private unavailable = false;

  capture(source: CanvasImageSource, maxWidth: number): Promise<ImageBitmap> {
    if (typeof HTMLVideoElement !== 'undefined' && source instanceof HTMLVideoElement) {
      const vw = source.videoWidth;
      const vh = source.videoHeight;
      if (vw > maxWidth && vh > 0) {
        const targetW = maxWidth;
        const targetH = Math.max(2, Math.round((vh * targetW) / vw));

        if (!this.unavailable && typeof OffscreenCanvas !== 'undefined') {
          try {
            if (!this.canvas) {
              this.canvas = new OffscreenCanvas(targetW, targetH);
              this.ctx = this.canvas.getContext('2d', {
                alpha: false,
                desynchronized: true,
              });
              if (this.ctx) {
                this.ctx.imageSmoothingEnabled = true;
                this.ctx.imageSmoothingQuality = 'low';
              } else {
                this.unavailable = true;
              }
            }
            if (this.canvas && this.ctx) {
              if (this.canvas.width !== targetW || this.canvas.height !== targetH) {
                this.canvas.width = targetW;
                this.canvas.height = targetH;
              }
              this.ctx.drawImage(source, 0, 0, targetW, targetH);
              return Promise.resolve(this.canvas.transferToImageBitmap());
            }
          } catch {
            this.unavailable = true;
          }
        }

        return globalThis
          .createImageBitmap(source, {
            resizeWidth: targetW,
            resizeHeight: targetH,
            resizeQuality: 'low',
          })
          .catch(() => globalThis.createImageBitmap(source));
      }
    }
    return globalThis.createImageBitmap(source);
  }

  dispose(): void {
    if (this.canvas) {
      try {
        this.canvas.width = 0;
        this.canvas.height = 0;
      } catch {
        // Ignore cleanup errors.
      }
    }
    this.canvas = null;
    this.ctx = null;
  }
}

function formatError(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}

/**
 * Main-thread client for the dedicated Vision Web Worker enforcing strict
 * 1-in-flight drop-oldest backpressure so zero `ImageBitmap` queues accumulate.
 */
export class VisionClient {
  private readonly callbacks: VisionClientCallbacks;
  private readonly createWorkerFn: () => WorkerLike;
  private readonly customCreateBitmapFn:
    | ((source: CanvasImageSource) => Promise<ImageBitmap>)
    | undefined;
  private readonly downscaler = new FastFrameDownscaler();

  private worker: WorkerLike | null = null;
  private initialized = false;
  private disposed = false;
  private _inFlight = false;
  private _droppedFrames = 0;
  private droppedSinceLast = 0;
  private _inferenceWidth = DEFAULT_INFERENCE_WIDTH;

  constructor(callbacks: VisionClientCallbacks = {}, deps: VisionClientDeps = {}) {
    this.callbacks = callbacks;
    this.createWorkerFn = deps.createWorker ?? defaultCreateWorker;
    this.customCreateBitmapFn = deps.createBitmap;
  }

  get isInFlight(): boolean {
    return this._inFlight;
  }

  get droppedFrames(): number {
    return this._droppedFrames;
  }

  get inferenceWidth(): number {
    return this._inferenceWidth;
  }

  /**
   * Adjusts the aspect-preserving inference transfer width without restarting
   * or blurring the user's live HD `<video>` feed.
   */
  setInferenceWidth(width: number): void {
    this._inferenceWidth = clampInferenceWidth(width);
  }

  init(options: VisionClientInitOptions): void {
    if (this.disposed) {
      this.callbacks.onError?.({
        code: 'INIT_ERROR',
        message: 'VisionClient has already been disposed.',
        recoverable: false,
      });
      return;
    }

    if (!this.worker) {
      const worker = this.createWorkerFn();
      worker.onmessage = (ev) => this.handleMessage(ev.data);
      worker.onerror = (ev) => {
        this._inFlight = false;
        this.initialized = false;
        this.callbacks.onError?.({
          code: 'WORKER_ERROR',
          message: ev?.message || 'Unhandled Vision Worker error.',
          recoverable: false,
        });
      };
      this.worker = worker;
    }

    this.initialized = false;
    this._inFlight = false;
    this.worker.postMessage({ type: 'init', ...options });
  }

  submitVideoFrame(source: CanvasImageSource, tsMs: number): boolean {
    if (this._inFlight || this.disposed || !this.initialized || !this.worker) {
      this._droppedFrames += 1;
      this.droppedSinceLast += 1;
      return false;
    }

    this._inFlight = true;
    const workerRef = this.worker;
    const dropped = this.droppedSinceLast;
    this.droppedSinceLast = 0;
    const safeTsMs = Number.isFinite(tsMs) ? tsMs : 0;

    let bitmapPromise: Promise<ImageBitmap>;
    try {
      bitmapPromise = this.customCreateBitmapFn
        ? this.customCreateBitmapFn(source)
        : this.downscaler.capture(source, this._inferenceWidth);
    } catch (err) {
      this._inFlight = false;
      this._droppedFrames += 1;
      this.droppedSinceLast += dropped + 1;
      if (!this.disposed) {
        this.callbacks.onError?.({
          code: 'BITMAP_ERROR',
          message: formatError(err),
          recoverable: true,
        });
      }
      return false;
    }

    void bitmapPromise.then(
      (bitmap) => {
        if (this.disposed || this.worker !== workerRef || !this.initialized) {
          try {
            bitmap.close();
          } catch {
            // Ignore already-closed bitmap.
          }
          this._inFlight = false;
          this._droppedFrames += 1;
          this.droppedSinceLast += dropped + 1;
          return;
        }

        try {
          workerRef.postMessage(
            {
              type: 'frame',
              bitmap,
              tsMs: safeTsMs,
              droppedSinceLast: dropped,
            },
            [bitmap],
          );
        } catch (err) {
          try {
            bitmap.close();
          } catch {
            // Ignore already-closed bitmap.
          }
          this._inFlight = false;
          this._droppedFrames += 1;
          this.droppedSinceLast += dropped + 1;
          if (!this.disposed) {
            this.callbacks.onError?.({
              code: 'FRAME_ERROR',
              message: formatError(err),
              recoverable: true,
            });
          }
        }
      },
      (err) => {
        this._inFlight = false;
        this._droppedFrames += 1;
        this.droppedSinceLast += dropped + 1;
        if (!this.disposed) {
          this.callbacks.onError?.({
            code: 'BITMAP_ERROR',
            message: formatError(err),
            recoverable: true,
          });
        }
      },
    );

    return true;
  }

  submitSyntheticFrame(payload: VisionSyntheticFramePayload): boolean {
    if (this._inFlight || this.disposed || !this.initialized || !this.worker) {
      this._droppedFrames += 1;
      this.droppedSinceLast += 1;
      return false;
    }

    this._inFlight = true;
    try {
      this.worker.postMessage({ type: 'synthetic_frame', ...payload });
      return true;
    } catch (err) {
      this._inFlight = false;
      this._droppedFrames += 1;
      this.droppedSinceLast += 1;
      this.callbacks.onError?.({
        code: 'FRAME_ERROR',
        message: formatError(err),
        recoverable: true,
      });
      return false;
    }
  }

  setProtocol(
    protocolJson: string,
    modality: VisionModality,
    activeSide: ActiveSide,
    targetRomOverride?: number | null,
    enableGestures?: boolean,
  ): void {
    this.postControl({
      type: 'set_protocol',
      protocolJson,
      modality,
      activeSide,
      targetRomOverride: targetRomOverride ?? null,
      ...(enableGestures !== undefined ? { enableGestures } : {}),
    });
  }

  setGestures(enabled: boolean): void {
    this.postControl({ type: 'set_gestures', enabled });
  }

  setSide(activeSide: ActiveSide): void {
    this.postControl({ type: 'set_side', activeSide });
  }

  setTargetRom(deg: number | null): void {
    this.postControl({ type: 'set_target_rom', deg });
  }

  calibrateIk(targetFrames?: number): void {
    this.postControl(
      targetFrames === undefined
        ? { type: 'calibrate_ik' }
        : { type: 'calibrate_ik', targetFrames },
    );
  }

  calibrateNeutralPosture(): void {
    this.postControl({ type: 'calibrate_neutral_posture' });
  }

  resetSession(): void {
    this.postControl({ type: 'reset_session' });
  }

  setTier(tier: VisionTier): void {
    this.postControl({ type: 'set_tier', tier });
  }

  setDelegate(delegate: VisionDelegate): void {
    this.postControl({ type: 'set_delegate', delegate });
  }

  simulateContextLost(): void {
    this.postControl({ type: 'simulate_context_lost' });
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.initialized = false;
    this._inFlight = false;
    this.downscaler.dispose();

    const worker = this.worker;
    this.worker = null;
    if (!worker) return;
    worker.onerror = null;
    let terminated = false;
    const forceTerminate = () => {
      if (terminated) return;
      terminated = true;
      worker.onmessage = null;
      try {
        worker.terminate();
      } catch {
        // Ignore terminate failure.
      }
    };
    const timer = globalThis.setTimeout(forceTerminate, 150);
    worker.onmessage = (ev) => {
      if (ev?.data?.type === 'disposed') {
        globalThis.clearTimeout(timer);
        forceTerminate();
      }
    };
    try {
      worker.postMessage({ type: 'dispose' });
    } catch {
      globalThis.clearTimeout(timer);
      forceTerminate();
    }
  }

  private postControl(message: VisionWorkerRequest): void {
    if (this.disposed || !this.worker) return;
    this.worker.postMessage(message);
  }

  private handleMessage(msg: VisionWorkerResponse): void {
    if (this.disposed || !msg) return;

    switch (msg.type) {
      case 'progress':
        this.callbacks.onProgress?.(msg.progress);
        break;
      case 'ready':
        this.initialized = true;
        this.callbacks.onReady?.(msg);
        break;
      case 'result':
        this._inFlight = false;
        this.callbacks.onResult?.(msg.output);
        break;
      case 'calibration_ik':
        this.callbacks.onCalibrationIk?.(msg);
        break;
      case 'thermal_step_down':
        this.callbacks.onThermalStepDown?.(msg);
        break;
      case 'delegate_fallback':
        this.callbacks.onDelegateFallback?.(msg);
        break;
      case 'error':
        if (msg.error.code === 'FRAME_ERROR') {
          this._inFlight = false;
        }
        this.callbacks.onError?.(msg.error);
        break;
      case 'disposed':
        this.initialized = false;
        this._inFlight = false;
        break;
    }
  }
}
