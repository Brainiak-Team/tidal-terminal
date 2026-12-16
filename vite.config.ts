import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// The browser app (release 1). Dev server proxies the API to the Tidal server.
export default defineConfig({
  root: "web",
  plugins: [react()],
  build: { outDir: "dist", emptyOutDir: true },
  server: { proxy: { "/api": "http://127.0.0.1:8740", "/ws": { target: "ws://127.0.0.1:8740", ws: true } } },
});
