import { cp } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const desktopDir = path.resolve(__dirname, '..');

async function main() {
  await cp(path.join(desktopDir,'brand'),path.join(desktopDir,'dist/brand'),{recursive:true});
  // Bundle Electron main process (CJS) with all workspace & pure-JS deps bundled
  await build({
    entryPoints: [path.resolve(desktopDir, 'src/main/index.ts')],
    outfile: path.resolve(desktopDir, 'dist/main/index.cjs'),
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node22',
    external: ['electron'],
    sourcemap: false,
    logLevel: 'info',
  });

  // Bundle Electron preload script (CJS)
  await build({
    entryPoints: [path.resolve(desktopDir, 'src/preload/index.ts')],
    outfile: path.resolve(desktopDir, 'dist/preload/index.cjs'),
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node22',
    external: ['electron'],
    sourcemap: false,
    logLevel: 'info',
  });

  // Bundle background PPTX import Worker (CJS)
  await build({
    entryPoints: [path.resolve(desktopDir, 'src/main/import-worker.ts')],
    outfile: path.resolve(desktopDir, 'dist/main/import-worker.cjs'),
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node22',
    external: ['electron'],
    sourcemap: false,
    logLevel: 'info',
  });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
