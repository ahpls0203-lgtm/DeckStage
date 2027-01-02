import { cp } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { workspaceAliases } from './workspace-aliases.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const desktopDir = path.resolve(__dirname, '..');

async function main() {
  await cp(path.join(desktopDir, 'brand'), path.join(desktopDir, 'dist/brand'), { recursive: true });
  for (const [entry, output] of [
    ['src/main/index.ts', 'dist/main/index.cjs'],
    ['src/preload/index.ts', 'dist/preload/index.cjs'],
    ['src/main/import-worker.ts', 'dist/main/import-worker.cjs'],
  ]) {
    await build({
      entryPoints: [path.resolve(desktopDir, entry)],
      outfile: path.resolve(desktopDir, output),
      alias: workspaceAliases,
      bundle: true,
      platform: 'node',
      format: 'cjs',
      target: 'node22',
      external: ['electron'],
      sourcemap: false,
      logLevel: 'info',
    });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
