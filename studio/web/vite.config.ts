import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// The shared composition/types modules live one level above the web root.
const sharedDir = fileURLToPath(new URL("..", import.meta.url));

export default defineConfig({
  plugins: [react()],
  server: {
    host: "0.0.0.0",
    port: 5173,
    strictPort: true,
    allowedHosts: true,
    fs: { allow: [sharedDir] },
    proxy: {
      "/api": "http://127.0.0.1:8080",
    },
  },
  build: { outDir: "dist" },
});
