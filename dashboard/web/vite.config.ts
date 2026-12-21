import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

// The dashboard is served by `ssdiskdb-dashboard` from the same origin as its
// JSON API. `npm run dev` proxies the API to the Go dashboard on port 8970.
const apiTarget = process.env.SSDISKDB_DASHBOARD_URL ?? "http://127.0.0.1:8970";

export default defineConfig({
  plugins: [react()],
  base: "/",
  build: {
    outDir: "dist",
    assetsDir: "assets",
    emptyOutDir: true,
    sourcemap: false
  },
  server: {
    proxy: {
      "/api": { target: apiTarget, changeOrigin: false },
      "/health": { target: apiTarget, changeOrigin: false }
    }
  },
  test: {
    environment: "jsdom",
    setupFiles: ["./src/test/setup.ts"],
    restoreMocks: true
  }
});
