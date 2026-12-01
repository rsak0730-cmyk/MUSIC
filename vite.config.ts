import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
import { copyFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const WS_TARGET = process.env.WS_TARGET ?? 'ws://127.0.0.1:8080';
const root = fileURLToPath(new URL('.', import.meta.url));

/**
 * Copies the service worker and PWA manifest into the build output and stamps
 * the worker with a build id so each deploy invalidates the shell cache.
 */
function pwaAssets() {
  return {
    name: 'syncbeat-pwa-assets',
    apply: 'build' as const,
    closeBundle() {
      const dist = join(root, 'dist');
      const sw = join(root, 'sw.js');
      if (!existsSync(sw)) return;
      const buildId = Date.now().toString(36);
      let source = readFileSync(sw, 'utf8');
      source = source.replace("const VERSION = 'v2.0.0';", `const VERSION = 'build-${buildId}';`);
      writeFileSync(join(dist, 'sw.js'), source);
      const manifest = join(root, 'manifest.webmanifest');
      if (existsSync(manifest)) copyFileSync(manifest, join(dist, 'manifest.webmanifest'));
    },
  };
}

const pkgVersion = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')).version as string;

export default defineConfig({
  define: {
    __APP_VERSION__: JSON.stringify(pkgVersion),
  },
  plugins: [react(), pwaAssets()],
  resolve: {
    alias: {
      '@shared': join(root, 'shared'),
      '@': join(root, 'src'),
    },
  },
  server: {
    host: '0.0.0.0',
    port: 5173,
    strictPort: true,
    // The platform preview proxies requests, so any Host header must be accepted.
    allowedHosts: true,
    proxy: {
      // Single origin in every environment: the client only ever talks to /ws.
      '/ws': { target: WS_TARGET, ws: true, changeOrigin: false },
      '/api': { target: 'http://127.0.0.1:8080', changeOrigin: false },
    },
  },
  build: {
    target: 'es2022',
    sourcemap: true,
    cssCodeSplit: false,
    reportCompressedSize: true,
    rollupOptions: {
      output: {
        manualChunks(id: string) {
          if (id.includes('node_modules')) {
            if (id.includes('react')) return 'react';
            return 'vendor';
          }
          return undefined;
        },
      },
    },
  },
});
