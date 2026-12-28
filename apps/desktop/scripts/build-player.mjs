import { build } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';

const local = name => fileURLToPath(new URL('../' + name, import.meta.url));
const source = name => local('../../packages/' + name);
// 打包时即确定所有代码和样式。交付后无模块加载、网络请求或额外样式表。
await build({
  configFile: false, root: local('src/web'), publicDir: false, plugins: [react()],
  define: { 'process.env.NODE_ENV': '"production"', __DECKSTAGE_WEB__: 'true' },
  resolve: { alias: {
    '@deckstage/project': source('project/src/index.ts'),
    '@deckstage/playback': source('playback/src/index.ts'),
    '@deckstage/pptx/runtime': source('pptx/src/runtime.ts'),
    '@deckstage/ui': source('ui/src/components/AudienceStage.tsx'),
  } },
  build: {
    target: 'es2022', outDir: local('dist/web'), emptyOutDir: true,
    lib: {entry: local('src/web/player.tsx'), name: 'DeckStagePlayer', formats: ['iife'], fileName: () => 'player-bundle.js'},
    rollupOptions: {output: {inlineDynamicImports:true}},
  },
});
