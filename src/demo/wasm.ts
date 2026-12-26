import init, {
  KinesisSessionWasm,
  check_red_flags,
  compute_ldlj_wasm,
  evaluate_joint_angle,
  version,
} from '../wasm/kinesis_core/kinesis_core.js';
import wasmUrl from '../wasm/kinesis_core/kinesis_core_bg.wasm?url';

export interface KinesisWasmModule {
  KinesisSessionWasm: typeof KinesisSessionWasm;
  check_red_flags: typeof check_red_flags;
  compute_ldlj_wasm: typeof compute_ldlj_wasm;
  evaluate_joint_angle: typeof evaluate_joint_angle;
  version: typeof version;
}

let cachedPromise: Promise<KinesisWasmModule> | null = null;

export function loadKinesisWasm(): Promise<KinesisWasmModule> {
  if (!cachedPromise) {
    cachedPromise = init({ module_or_path: wasmUrl })
      .then(() => ({
        KinesisSessionWasm,
        check_red_flags,
        compute_ldlj_wasm,
        evaluate_joint_angle,
        version,
      }))
      .catch((err) => {
        cachedPromise = null;
        throw err;
      });
  }
  return cachedPromise;
}
