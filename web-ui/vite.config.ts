import { defineConfig } from 'vite';

export default defineConfig({
  cacheDir: process.env.UI_CACHE_DIR || "node_modules/.vite",
  server: {
    port: 5173,
    proxy: { '/api': { target: process.env.HARNESS_URL || 'http://127.0.0.1:3001', changeOrigin: false } }
  }
});
