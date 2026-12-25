import { loadKinesisWasm, type KinesisWasmModule } from '../demo/wasm';
import { computeMeanLuma } from './adapters';
import { MediaPipeVisionProvider } from './mediapipeProvider';
import type {
  ClosableBitmap,
  VisionWorkerRequest,
  VisionWorkerResponse,
} from './types';
import { VisionWorkerPipeline } from './workerPipeline';

const LUMA_WIDTH = 16;
const LUMA_HEIGHT = 12;
const FALLBACK_LUMA = 128;

const workerScope = self as unknown as {
  postMessage: (msg: VisionWorkerResponse, transfer?: Transferable[]) => void;
  onmessage: ((ev: MessageEvent<VisionWorkerRequest>) => void) | null;
};

let lumaCanvas: OffscreenCanvas | null = null;
let lumaCtx: OffscreenCanvasRenderingContext2D | null = null;
let lumaUnavailable = false;

// VisionWorkerPipeline restricts calls to pre-start framing and >= 10_000 ms idle checks
// so getImageData never stalls Chromium/WebView2 mid-rep.
function sampleBitmapLuma(bitmap: ClosableBitmap): number {
  if (lumaUnavailable) return FALLBACK_LUMA;
  try {
    if (!lumaCanvas) {
      if (typeof OffscreenCanvas === 'undefined') {
        lumaUnavailable = true;
        return FALLBACK_LUMA;
      }
      lumaCanvas = new OffscreenCanvas(LUMA_WIDTH, LUMA_HEIGHT);
      lumaCtx = lumaCanvas.getContext('2d', { willReadFrequently: true });
      if (!lumaCtx) {
        lumaUnavailable = true;
        return FALLBACK_LUMA;
      }
    }
    if (!lumaCtx) return FALLBACK_LUMA;
    lumaCtx.drawImage(bitmap as unknown as CanvasImageSource, 0, 0, LUMA_WIDTH, LUMA_HEIGHT);
    const imageData = lumaCtx.getImageData(0, 0, LUMA_WIDTH, LUMA_HEIGHT);
    return computeMeanLuma(imageData.data);
  } catch {
    return FALLBACK_LUMA;
  }
}

let wasmModule: KinesisWasmModule | null = null;
let pipeline: VisionWorkerPipeline | null = null;
let queue: Promise<void> = Promise.resolve();

function post(msg: VisionWorkerResponse): void {
  workerScope.postMessage(msg);
}

async function ensurePipeline(): Promise<VisionWorkerPipeline> {
  if (pipeline) return pipeline;
  if (!wasmModule) {
    wasmModule = await loadKinesisWasm();
  }
  const wasm = wasmModule;
  pipeline = new VisionWorkerPipeline({
    provider: new MediaPipeVisionProvider(),
    createSession: (protocolJson) => new wasm.KinesisSessionWasm(protocolJson),
    emit: post,
    sampleLuma: sampleBitmapLuma,
  });
  return pipeline;
}

async function dispatch(req: VisionWorkerRequest): Promise<void> {
  if (req.type === 'dispose') {
    if (pipeline) {
      await pipeline.handle(req);
      pipeline = null;
    } else {
      post({ type: 'disposed' });
    }
    return;
  }

  if (req.type === 'init') {
    try {
      const instance = await ensurePipeline();
      await instance.handle(req);
    } catch (err) {
      post({
        type: 'error',
        error: {
          code: 'INIT_ERROR',
          message: err instanceof Error ? err.message : String(err),
          recoverable: false,
        },
      });
    }
    return;
  }

  if (!pipeline) {
    if (req.type === 'frame') {
      try {
        req.bitmap.close();
      } catch {
        // Ignore already-closed bitmap.
      }
      post({
        type: 'error',
        error: {
          code: 'FRAME_ERROR',
          message: 'Vision worker is not initialized.',
          recoverable: true,
        },
      });
    } else if (req.type === 'synthetic_frame') {
      post({
        type: 'error',
        error: {
          code: 'FRAME_ERROR',
          message: 'Vision worker is not initialized.',
          recoverable: true,
        },
      });
    }
    return;
  }

  await pipeline.handle(req);
}

workerScope.onmessage = (ev: MessageEvent<VisionWorkerRequest>) => {
  const req = ev.data;
  queue = queue.then(
    () => dispatch(req),
    () => dispatch(req),
  );
};
