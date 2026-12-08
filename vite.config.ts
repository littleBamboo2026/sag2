import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  build: { outDir: 'dist', emptyOutDir: true },
  server: {
    port: 5173,
    // `npm run dev` expects the Worker API on 8787 (`npx wrangler dev`).
    proxy: { '/api': 'http://127.0.0.1:8787' },
  },
});
