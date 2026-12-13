import { defineConfig } from "vite";

const api = process.env.API_ORIGIN ?? "http://127.0.0.1:8787";

export default defineConfig({
  root: "web",
  build: { outDir: "dist", emptyOutDir: true, target: "es2022", chunkSizeWarningLimit: 1200 },
  server: {
    port: 5173,
    proxy: { "/rpc": api, "/bundler": api, "/api": api, "/healthz": api },
  },
});
