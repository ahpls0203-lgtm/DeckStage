import storage from '../storage/session.cjs';
storage.guard();
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const root = fileURLToPath(new URL('../../', import.meta.url));
export const desktop = createRequire(path.join(root, 'apps/desktop/package.json'));
const source = process.env.DS_VERIFY_SOURCE || root;
export const dist = path.resolve(process.env.DS_VERIFY_DIST || path.join(root, 'apps/desktop/dist'));
export const run = fs.mkdtempSync(path.join(fs.realpathSync(process.env.DS_VERIFY_DIR || os.tmpdir()), 'ds-p0-'));
export const sha = bytes => createHash('sha256').update(bytes).digest('hex');
export const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
export const log = (event, data) => console.log(JSON.stringify({ event, ...data }));
export function directory(name) {
  const dir = path.join(run, name);
  fs.mkdirSync(dir);
  return dir;
}

// 与主进程相同的打包器，直接编译受测源码，避免 dist 过期及污染主仓。
const output = path.join(run, 'core.cjs');
desktop('esbuild').buildSync({
  absWorkingDir: root,
  stdin: {
    resolveDir: source, loader: 'ts',
    contents: [
      'packages/project/src/index', 'packages/playback/src/index', 'packages/assets/src/index',
      'apps/desktop/src/main/recovery-store', 'apps/desktop/src/main/library-store',
      'apps/desktop/src/main/publisher',
    ].map(file => "export * from './" + file + ".ts';").join('\n'),
  },
  alias: Object.fromEntries(['project', 'playback', 'assets'].map(name =>
    ['@deckstage/' + name, path.join(source, 'packages', name, 'src/index.ts')])),
  nodePaths: ['assets', 'project', 'playback'].map(n => path.join(root, 'packages', n, 'node_modules')),
  platform: 'node', target: 'node22', bundle: true, format: 'cjs', outfile: output,
});
export const core = desktop(output);
export const corePath = output;
log('环境', { node: process.version, os: process.platform, run, dist, source, core: sha(fs.readFileSync(output)) });

export function project(id, ids = ['M', 'Z']) {
  const p = core.createEmptyProject('工程-' + id);
  p.projectId = 'project-' + id;
  for (const sceneId of ids) {
    p.scenes[sceneId] = {
      sceneId, sourceId: 'src-' + id, title: id + '-' + sceneId,
      identity: { contentHash: id + sceneId, originalSlideNumber: ids.indexOf(sceneId) + 1 },
      width: 1280, height: 720, html: '<div class="pp-slide">' + id + sceneId + '</div>',
      css: '', mediaSlots: [], fonts: [], missingFonts: [], elementAnchors: [], diagnostics: [],
    };
  }
  p.mainOrder = ids;
  p.homeSceneId = ids[0];
  return core.DeckProjectSchema.parse(p);
}

export function snapshot(p) {
  const engine = new core.PlaybackEngine(p);
  try {
    engine.dispatch({ type: 'nav-goto', sceneId: 'Z' });
    const saved = engine.exportRecoverySnapshot();
    assert.equal(saved.currentMainSceneId, 'Z');
    return saved;
  } finally {
    engine.destroy();
  }
}

export function stamp(file) {
  const stat = fs.statSync(file, { bigint: true });
  return { hash: sha(fs.readFileSync(file)), ino: String(stat.ino), mtime: String(stat.mtimeNs) };
}
