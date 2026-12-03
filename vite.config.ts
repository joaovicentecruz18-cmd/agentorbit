// Build da interface: src/web → dist/ (servido pelo servidor local).
// Dev (npm run dev): Vite em 127.0.0.1:5173 com proxy para o servidor, que
// precisa rodar com `start --dev` para aceitar essa origem no WebSocket.
import { resolve } from 'node:path';
import { defineConfig } from 'vite';

// AGENTORBIT_PORT permite apontar o Vite para um servidor de simulação em outra porta.
const SERVER = `http://127.0.0.1:${process.env.AGENTORBIT_PORT ?? '4747'}`;

export default defineConfig({
  root: resolve(import.meta.dirname, 'src/web'),
  base: './',
  build: {
    outDir: resolve(import.meta.dirname, 'dist'),
    emptyOutDir: true,
    target: 'es2022',
    chunkSizeWarningLimit: 1200,
  },
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    // changeOrigin reescreve o Host para 127.0.0.1:4747 (o servidor recusa outros);
    // o Origin continua http://127.0.0.1:5173, aceito só com `start --dev`.
    proxy: {
      '/stream': { target: SERVER.replace('http', 'ws'), ws: true, changeOrigin: true },
      '/api': { target: SERVER, changeOrigin: true },
    },
  },
});
