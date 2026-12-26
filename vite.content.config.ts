import { resolve } from 'node:path';
import { defineConfig } from 'vite';

/**
 * Separate Vite config to compile the content script into a self-contained IIFE bundle
 * so it can be reliably injected via manifest content_scripts or chrome.scripting.executeScript
 * without ES module chunk resolution issues.
 */
export default defineConfig({
  publicDir: false,
  build: {
    outDir: 'dist',
    emptyOutDir: false,
    sourcemap: false,
    lib: {
      entry: resolve(__dirname, 'src/content/index.ts'),
      name: 'DsarPolicyAuditorContent',
      formats: ['iife'],
      fileName: () => 'content.js',
    },
    rollupOptions: {
      output: {
        extend: true,
      },
    },
  },
});
