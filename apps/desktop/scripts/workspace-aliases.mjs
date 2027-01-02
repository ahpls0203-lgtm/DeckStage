import { fileURLToPath } from 'node:url';

const source = file => fileURLToPath(new URL('../../../packages/' + file, import.meta.url));

// 所有打包入口直读当前工作树，避免局部构建读到旧 dist。Vite 先匹配子路径。
export const workspaceAliases = {
  '@deckstage/pptx/runtime': source('pptx/src/runtime.ts'),
  '@deckstage/ui/styles': source('ui/src/styles'),
  '@deckstage/project': source('project/src/index.ts'),
  '@deckstage/playback': source('playback/src/index.ts'),
  '@deckstage/assets': source('assets/src/index.ts'),
  '@deckstage/pptx': source('pptx/src/index.ts'),
  '@deckstage/ui': source('ui/src/index.ts'),
};

// 网页播放器只引入观众组件，避免带入编辑器样式和字体。
export const playerAliases = {
  ...workspaceAliases,
  '@deckstage/ui': source('ui/src/components/AudienceStage.tsx'),
};
