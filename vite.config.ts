import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath, URL } from 'node:url';

const WS_TARGET = process.env.WS_TARGET ?? 'ws://127.0.0.1:8080';

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      '@shared': fileURLToPath(new URL('./shared', import.meta.url)),
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  server: {
    host: '0.0.0.0',
    port: 5173,
    strictPort: true,
    // The preview host is proxied by the platform, so any Host header must be accepted.
    allowedHosts: true,
    proxy: {
      // Single-origin in every environment: the app talks to /ws, Vite proxies to the room server.
      '/ws': { target: WS_TARGET, ws: true, changeOrigin: false },
      '/api': { target: 'http://127.0.0.1:8080', changeOrigin: false },
    },
  },
  build: {
    target: 'es2022',
    sourcemap: true,
    cssCodeSplit: false,
    reportCompressedSize: true,
  },
});
