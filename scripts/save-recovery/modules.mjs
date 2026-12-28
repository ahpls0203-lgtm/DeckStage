import path from 'node:path';
import { desktop, root, run } from '../p0/support.mjs';

export const entry = path.join(run, 'storage.cjs');
desktop('esbuild').buildSync({
  absWorkingDir: root, stdin: { resolveDir: root, loader: 'ts',
    contents: ['project-file', 'library-store', 'recovery-store']
      .map(file => "export * from './apps/desktop/src/main/" + file + ".ts';").join('\n') },
  bundle: true, format: 'cjs', platform: 'node', outfile: entry, target: 'node22',
  alias: Object.fromEntries(['project', 'playback', 'assets'].map(name =>
    ['@deckstage/' + name, path.join(root, 'packages', name, 'src/index.ts')])),
});
export const { LibraryStore, RecoveryStore, readProjectFile, saveProjectFile } = desktop(entry);
