import { useEffect, useState } from 'react';
import { loadKinesisWasm, type KinesisWasmModule } from './wasm';

export interface UseKinesisWasmResult {
  wasm: KinesisWasmModule | null;
  error: string | null;
}

/**
 * Lazily loads the compiled `kinesis-core` WASM module only inside views that
 * require biomechanical math or red-flag checking (keeps initial bundle lean).
 */
export function useKinesisWasm(enabled = true): UseKinesisWasmResult {
  const [wasm, setWasm] = useState<KinesisWasmModule | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!enabled) return;
    let active = true;
    loadKinesisWasm()
      .then((mod) => {
        if (active) {
          setWasm(mod);
          setError(null);
        }
      })
      .catch((err: unknown) => {
        if (active) {
          setError(err instanceof Error ? err.message : String(err));
        }
      });
    return () => {
      active = false;
    };
  }, [enabled]);

  return { wasm, error };
}
