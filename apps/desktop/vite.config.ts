import fs from 'node:fs';
import { execSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '../..');
const pkg = JSON.parse(fs.readFileSync(path.resolve(__dirname, 'package.json'), 'utf8')) as { version: string };
let gitShort = 'nogit';
try {
  gitShort = execSync('git rev-parse --short HEAD', { cwd: rootDir, encoding: 'utf8' }).trim() || 'nogit';
} catch {
  // fallback if git is unavailable
}
const now = new Date();
const pad = (n: number) => String(n).padStart(2, '0');
const buildStamp = `v${pkg.version} · ${gitShort} · ${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}`;

export default defineConfig({
  root: path.resolve(__dirname, 'src/renderer'),
  base: './',
  plugins: [react()],
  define: {
    __DECKSTAGE_BUILD_STAMP__: JSON.stringify(buildStamp),
  },
  resolve: {
    alias: {
      '@deckstage/project': path.resolve(rootDir, 'packages/project/src/index.ts'),
      '@deckstage/playback': path.resolve(rootDir, 'packages/playback/src/index.ts'),
      '@deckstage/pptx/runtime': path.resolve(rootDir, 'packages/pptx/src/runtime.ts'),
      '@deckstage/ui': path.resolve(rootDir, 'packages/ui/src/index.ts'),
    },
  },
  build: {
    outDir: path.resolve(__dirname, 'dist/renderer'),
    emptyOutDir: true,
    sourcemap: false,
    target: 'es2022',
  },
});
