import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';

/** Dev and preview: `/ciutada` (no slash) would fall back to the operator page; static hosts redirect it. */
function citizenViewRedirect(): Plugin {
  const redirect = (
    req: { url?: string },
    res: { writeHead(status: number, headers: Record<string, string>): void; end(): void },
    next: () => void
  ) => {
    const [pathname, query] = (req.url ?? '').split('?');
    if (pathname !== '/ciutada') return next();
    res.writeHead(302, { Location: `/ciutada/${query ? `?${query}` : ''}` });
    res.end();
  };
  return {
    name: 'citizen-view-redirect',
    configureServer: (server) => void server.middlewares.use(redirect),
    configurePreviewServer: (server) => void server.middlewares.use(redirect),
  };
}

export default defineConfig({
  root: path.resolve(__dirname),
  envDir: path.resolve(__dirname, '..'),
  plugins: [react(), citizenViewRedirect()],
  resolve: {
    alias: {
      '@shared': path.resolve(__dirname, '../shared'),
    },
  },
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://localhost:3001',
        changeOrigin: true,
      },
      '/ws': {
        target: 'ws://localhost:3001',
        ws: true,
      },
    },
  },
  build: {
    outDir: path.resolve(__dirname, '../dist/client'),
    emptyOutDir: true,
    rollupOptions: {
      input: {
        main: path.resolve(__dirname, 'index.html'),
        ciutada: path.resolve(__dirname, 'ciutada/index.html'),
      },
    },
  },
});
