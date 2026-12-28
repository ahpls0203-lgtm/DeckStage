#!/usr/bin/env node
/**
 * DeckStage In-Repo Dual-Deck & ZIP64 Stress + Workbench Isolation Baseline (v1.6.0)
 *
 * Runs completely headless in an isolated temp profile using synthetic dual 24-slide
 * and dual 50-slide ZIP64 PPTX decks (never touches user's real projects).
 */
import fs from 'node:fs';
import storage from '../storage/session.cjs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { generateAllFixtures } from './make-synthetic-fixtures.mjs';

const repoRoot = process.cwd();
storage.guard();
const managed = process.platform === 'darwin';
const outDir = managed ? process.env.DS_STORAGE_RUN : path.join(repoRoot, 'test-results', 'stress');
fs.mkdirSync(outDir, { recursive: true });

const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'deckstage-stress-'));

async function main() {
  const { importPptxFile } = await import(path.join(repoRoot, 'packages/pptx/dist/index.js'));
  const { createEmptyProject } = await import(path.join(repoRoot, 'packages/project/dist/index.js'));

  const fixtures = generateAllFixtures(managed ? storage.newArea(workDir) : path.join(workDir, 'fixtures'));
  if (managed) for (const f of Object.values(fixtures)) storage.input(f,{recipe:'fixtures'});
  const results = {
    generatedAt: new Date().toISOString(),
    benchmarkKind: 'node-synthetic-import-only',
    note: 'Fast headless Node synthetic import benchmark (does NOT measure real-package GUI editing, >4GiB Range streaming, or 3x1080p decode; run `pnpm test:stress:real` for real-package GUI stress).',
    dual24: {},
    dual50Zip64: {},
    memoryMB: {},
  };

  // Dual 24-slide import & merge benchmark
  const t0 = performance.now();
  const p24a = await importPptxFile({ filePath: fixtures.primary24 });
  const p24b = await importPptxFile({ filePath: fixtures.secondary24 });
  const dual24Ms = Math.round((performance.now() - t0) * 100) / 100;
  const proj24 = createEmptyProject('Dual-24 Stress');
  proj24.sources[p24a.source.sourceId] = p24a.source;
  proj24.sources[p24b.source.sourceId] = p24b.source;
  for (const sc of [...p24a.scenes, ...p24b.scenes]) {
    proj24.scenes[sc.sceneId] = sc;
  }
  proj24.mainOrder = p24a.scenes.map((s) => s.sceneId);
  results.dual24 = {
    importMs: dual24Ms,
    primarySlides: p24a.scenes.length,
    secondarySlides: p24b.scenes.length,
    totalScenes: Object.keys(proj24.scenes).length,
    ok: p24a.scenes.length === 24 && p24b.scenes.length === 24,
  };

  // Dual 50-slide ZIP64 import & merge benchmark
  const t1 = performance.now();
  const p50a = await importPptxFile({ filePath: fixtures.primary50Zip64 });
  const p50b = await importPptxFile({ filePath: fixtures.secondary50Zip64 });
  const dual50Ms = Math.round((performance.now() - t1) * 100) / 100;
  results.dual50Zip64 = {
    importMs: dual50Ms,
    primarySlides: p50a.scenes.length,
    secondarySlides: p50b.scenes.length,
    totalScenes: p50a.scenes.length + p50b.scenes.length,
    ok: p50a.scenes.length === 50 && p50b.scenes.length === 50,
  };

  const mem = process.memoryUsage();
  results.memoryMB = {
    rss: Math.round((mem.rss / 1048576) * 10) / 10,
    heapUsed: Math.round((mem.heapUsed / 1048576) * 10) / 10,
  };

  fs.writeFileSync(path.join(outDir, 'stress-baseline.json'), JSON.stringify(results, null, 2));
  console.log(JSON.stringify(results, null, 2));

  if (!managed) fs.rmSync(workDir, { recursive: true, force: true });
  if (!results.dual24.ok || !results.dual50Zip64.ok) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error('[Stress] Failed:', err);
  if (!managed) fs.rmSync(workDir, { recursive: true, force: true });
  process.exitCode = 1;
});
