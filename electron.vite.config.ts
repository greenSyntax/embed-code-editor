import { resolve } from 'node:path'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'electron-vite'
import type { Plugin } from 'vite'

const CONTENT_POLICY = [
  "default-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "font-src 'self' data:",
  "img-src 'self' data:",
  "worker-src 'self' blob:"
].join('; ')

// Only for builds: the dev server's hot reload needs inline scripts.
const contentPolicy: Plugin = {
  name: 'content-policy',
  apply: 'build',
  transformIndexHtml: () => [
    {
      tag: 'meta',
      attrs: { 'http-equiv': 'Content-Security-Policy', content: CONTENT_POLICY },
      injectTo: 'head-prepend'
    }
  ]
}

export default defineConfig({
  main: {},
  // A sandboxed preload script must be CommonJS.
  preload: { build: { rollupOptions: { output: { format: 'cjs', entryFileNames: '[name].js' } } } },
  renderer: {
    plugins: [react(), contentPolicy],
    // Fonts live in /Assets, outside the renderer root.
    server: { fs: { allow: [resolve(__dirname)] } },
    build: { chunkSizeWarningLimit: 6000 }
  }
})
