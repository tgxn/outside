import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    // Listen on all interfaces so the phone can reach the dev server over the LAN.
    host: true,
    // Same-origin in dev too, so the session cookie and SSE just work.
    proxy: { "/api": { target: "http://localhost:3000" } },
  },
  // maplibre-gl alone is ~1.1 MB minified and already in its own chunk.
  build: { outDir: "dist", sourcemap: true, chunkSizeWarningLimit: 1600 },
});
