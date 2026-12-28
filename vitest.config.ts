import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  // 直接解析工作区源码，避免新检出或切换提交后读到旧 dist。
  resolve: {
    alias: {
      '@deckstage/pptx/runtime': fileURLToPath(new URL('./packages/pptx/src/runtime.ts', import.meta.url)),
      ...Object.fromEntries(['project', 'playback', 'assets', 'pptx', 'ui'].map(name =>
        ['@deckstage/' + name, fileURLToPath(new URL('./packages/' + name + '/src/index.ts', import.meta.url))])),
    },
  },
  test: {
    environment: 'node',
    testTimeout: 30000,
    include: ['tests/**/*.test.ts'],
  },
});
