import { defineConfig } from 'vite'

// Tauri serves the built files; the dev server is only used by `tauri dev`.
export default defineConfig({
  clearScreen: false,
  server: { port: 1430, strictPort: true, host: '127.0.0.1' },
  build: {
    target: 'es2022',
    outDir: 'dist',
    emptyOutDir: true,
    // Two pages: the notch, and the small water reminder "Custom…" window.
    rollupOptions: { input: { main: 'index.html', water: 'water.html' } },
  },
})
