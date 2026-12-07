// @outside/pipeline: track processing as pure TypeScript (docs/adr/0008-pure-ts-pipeline.md).
// Runs in the server's worker and in the browser's processing editor. No Node or DOM APIs.

/** Bump when output changes for the same input and config: the worker re-runs every track. */
export const PIPELINE_VERSION = "2";

export * from "./config";
export * from "./fixture";
export * from "./geo";
export * from "./live";
export * from "./run";
export * from "./types";
