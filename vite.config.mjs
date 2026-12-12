import { defineConfig } from 'vite';
import { resolve } from 'node:path';
import { superdocRu } from './web/superdoc-ru.js';

// Сборка страниц: web/index.html (вход и список документов) и web/doc.html (редактор) → web/dist
export default defineConfig({
  root: 'web',
  plugins: [superdocRu()],
  optimizeDeps: {exclude: ['superdoc']},
  // относительные адреса сборки: страницы работают и под базовым путём (портал DSH), и без него
  base: './',
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    target: 'es2022',
    rollupOptions: { input: { index: resolve('web/index.html'), doc: resolve('web/doc.html') } },
  },
  server: {
    port: 5173,
    proxy: {
      '/api': 'http://127.0.0.1:8080',
      '/collab': { target: 'ws://127.0.0.1:8080', ws: true },
    },
  },
});
