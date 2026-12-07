import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import path from "path";

export default defineConfig({
  plugins: [react()],
  root: path.resolve(__dirname),
  base: "./",
  build: {
    outDir: path.resolve(__dirname, "../ui-dist"),
    emptyOutDir: true,
  },
  server: {
    // The dev script waits for and loads http://127.0.0.1:5173. Vite's default
    // host "localhost" can bind IPv6 only, which leaves Electron waiting forever.
    host: "127.0.0.1",
    port: 5173,
    strictPort: true,
  },
});
