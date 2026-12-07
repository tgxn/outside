import { readFileSync } from "node:fs";
import { defineConfig } from "tsup";

// Third-party deps of the internal packages we bundle (e.g. yauzl via @outside/importers) must stay
// external like the server's own deps: some are CommonJS that can't be inlined into an ESM bundle.
// `yarn workspaces focus @outside/server --production` installs them in the image.
const internalDeps = ["shared", "importers", "map-styles", "pipeline"].flatMap((pkg) => {
  const json = JSON.parse(readFileSync(new URL(`../../packages/${pkg}/package.json`, import.meta.url), "utf8")) as {
    dependencies?: Record<string, string>;
  };
  return Object.keys(json.dependencies ?? {}).filter((d) => !d.startsWith("@outside/"));
});

export default defineConfig({
  entry: { index: "src/index.ts", migrate: "src/scripts/migrate.ts" },
  format: ["esm"],
  platform: "node",
  target: "node22",
  outDir: "dist",
  clean: true,
  sourcemap: true,
  splitting: false,
  // Internal workspace packages export TS source: bundle them. Third-party deps stay external.
  noExternal: [/^@outside\//],
  external: internalDeps,
  // Ship migrations next to the bundle so the default migrations dir resolves in production.
  onSuccess: "node -e \"require('fs').cpSync('src/db/migrations','dist/migrations',{recursive:true})\"",
});
