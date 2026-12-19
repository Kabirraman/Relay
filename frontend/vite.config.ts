import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  const target = env.RELAY_API_TARGET || 'http://127.0.0.1:8080';
  return {
    plugins: [react()],
    server: {
      host: '127.0.0.1',
      port: Number(env.RELAY_FRONTEND_PORT || 5173),
      strictPort: true,
      proxy: {
        '/api': { target },
        '/health': { target },
        '/hubs': { target, ws: true },
      },
    },
  };
});
