import { defineConfig } from 'vite';
import solid from 'vite-plugin-solid';

// The gateway owns /api/v1 (HTTP + WebSocket upgrade on /api/v1/stream).
// Keep the prefix intact so the browser and production reverse proxy share
// exactly the same paths.
export default defineConfig({
  plugins: [solid()],
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:8080',
        changeOrigin: false,
        ws: true,
      },
    },
  },
  preview: {
    host: '127.0.0.1',
    port: 4173,
    strictPort: true,
  },
  build: {
    target: 'es2022',
    sourcemap: false,
  },
});
