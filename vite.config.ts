import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig({
  plugins: [
    react(),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['icon.svg'],
      manifest: {
        name: 'LEELA AI',
        short_name: 'LEELA',
        description: 'Помощник проводника игры самопознания Лила (офлайн)',
        lang: 'ru',
        start_url: '.',
        display: 'standalone',
        background_color: '#ffffff',
        theme_color: '#3b3a6b',
        icons: [{ src: 'icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' }],
      },
      workbox: {
        // Content is bundled into JS, so precaching the build caches all 72 cards.
        globPatterns: ['**/*.{js,css,html,svg,json,webmanifest,ttf,wasm}'],
        navigateFallback: 'index.html',
        maximumFileSizeToCacheInBytes: 8 * 1024 * 1024,
      },
    }),
  ],
  optimizeDeps: { exclude: ['harfbuzzjs'] },
});
