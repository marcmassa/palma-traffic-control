import path from 'node:path';
import { defineConfig } from 'vite';
import baseConfig from './vite.config';

export default defineConfig({
  ...baseConfig,
  envDir: false,
  envPrefix: 'PUBLIC_CITIZEN_',
  build: {
    ...baseConfig.build,
    outDir: path.resolve(__dirname, '../dist/citizen'),
    rollupOptions: {
      ...baseConfig.build?.rollupOptions,
      input: path.resolve(__dirname, 'ciutada/index.html'),
    },
  },
});
