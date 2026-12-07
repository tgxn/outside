// Runs @outside/pipeline off the main thread for the processing editor's live preview
// (docs/09-processing.md#processing-editor-web-track-detail--processing).
import { type Override, type RawPoint, type ResolvedConfig, runPipeline } from "@outside/pipeline";

export interface PipelineRequest {
  id: number;
  points: RawPoint[];
  config: ResolvedConfig;
  overrides: Override[];
}

const scope = self as unknown as {
  onmessage: ((e: MessageEvent<PipelineRequest>) => void) | null;
  postMessage(message: unknown): void;
};

scope.onmessage = (e) => {
  const { id, points, config, overrides } = e.data;
  const t0 = performance.now();
  try {
    const result = runPipeline(points, config, overrides);
    scope.postMessage({ id, result, ms: Math.round(performance.now() - t0) });
  } catch (err) {
    scope.postMessage({ id, error: err instanceof Error ? err.message : String(err) });
  }
};
