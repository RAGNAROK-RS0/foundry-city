import { defineConfig, loadEnv } from 'vite';

// Local-only dev proxy to the optional read-only Orbital Foundry dashboard API.
// The existing dashboard is never modified; this only reads /api/* during `npm run dev`.
// FOUNDRY_API may be set in the environment or in .env.local (see .env.example).
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  const apiTarget = env.FOUNDRY_API || process.env.FOUNDRY_API || 'http://127.0.0.1:8791';
  return {
    server: {
      host: '127.0.0.1',
      port: 3027,
      strictPort: true,
      proxy: {
        '/api': { target: apiTarget, changeOrigin: true },
      },
    },
    preview: { host: '127.0.0.1', port: 3027, strictPort: true },
    build: { target: 'es2022', chunkSizeWarningLimit: 1200 },
  };
});
