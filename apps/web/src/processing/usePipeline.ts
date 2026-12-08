import type { Override, PipelineResult, RawPoint, ResolvedConfig } from "@outside/pipeline";
import { useEffect, useRef, useState } from "react";
import type { PipelineRequest } from "./pipeline.worker.ts";

export interface PreviewState {
  result: PipelineResult | null;
  ms: number | null;
  running: boolean;
  error: string | null;
}

/** Re-runs the pipeline in a Web Worker 300 ms after the inputs settle. Nothing is saved. */
export function usePipeline(
  points: RawPoint[] | null,
  config: ResolvedConfig | null,
  overrides: Override[],
): PreviewState {
  const worker = useRef<Worker | null>(null);
  const seq = useRef(0);
  const [state, setState] = useState<PreviewState>({ result: null, ms: null, running: false, error: null });

  useEffect(() => {
    const w = new Worker(new URL("./pipeline.worker.ts", import.meta.url), { type: "module" });
    w.onmessage = (e: MessageEvent<{ id: number; result?: PipelineResult; ms?: number; error?: string }>) => {
      if (e.data.id !== seq.current) return; // a newer run is on its way
      setState({ result: e.data.result ?? null, ms: e.data.ms ?? null, running: false, error: e.data.error ?? null });
    };
    worker.current = w;
    return () => w.terminate();
  }, []);

  useEffect(() => {
    if (!points || !config) return;
    setState((s) => ({ ...s, running: true }));
    const timer = setTimeout(() => {
      const id = ++seq.current;
      const req: PipelineRequest = { id, points, config, overrides };
      worker.current?.postMessage(req);
    }, 300);
    return () => clearTimeout(timer);
  }, [points, config, overrides]);

  return state;
}
