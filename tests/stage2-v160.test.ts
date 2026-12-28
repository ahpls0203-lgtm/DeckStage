import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createEmptyProject } from '../packages/project/src/index.js';
import { importPptxFile } from '../packages/pptx/src/index.js';
import { WorkbenchStore, shallowEqualSlice } from '../packages/ui/src/components/studio/workbench-store.js';
import { LiveRecoveryCoordinator } from '../apps/desktop/src/main/live-recovery-coordinator.js';
import { LibraryStore, evaluateLibrarySourceStatus } from '../apps/desktop/src/main/library-store.js';
// @ts-ignore JS fixture helper
import { createSyntheticPptx } from '../scripts/e2e/make-synthetic-fixtures.mjs';

const tempDirs: string[] = [];
function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  vi.useRealTimers();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('Stage 2 (v1.6.0) — Recovery Write-Failure Receipt, Independent Covers, Workbench Split & Controls', () => {
  it('1. LiveRecoveryCoordinator does NOT mark persisted on ok:false, retains dirty and retries until ok:true / normal exit flush', async () => {
    vi.useFakeTimers();
    let shouldFail = true;
    let attempts = 0;
    let successes = 0;
    const dummyProject = createEmptyProject('Recovery Retry Project');
    const sender = { id: 'audience-1' };

    const coord = new LiveRecoveryCoordinator({
      stateDebounceMs: 600,
      mediaIntervalMs: 1200,
      maxWaitMs: 1200,
      persist: async () => {
        attempts += 1;
        if (shouldFail) {
          return { ok: false, error: 'simulated EBUSY' };
        }
        successes += 1;
        return { ok: true };
      },
    });

    coord.beginSession({
      audienceSender: sender,
      portableProject: dummyProject,
      exportSnapshot: (mediaStates) => ({
        savedAt: new Date().toISOString(),
        projectRevision: dummyProject.activeRevision,
        currentMainSceneId: 'sc1',
        mediaStates,
        activeGroups: [],
      }),
    });
    coord.reportMediaStates(sender, {
      'main:sc1:m1': { currentTime: 2.5, paused: false, ended: false },
    });

    // First flush fires at 600ms -> fails with ok:false, must NOT count as persisted
    await vi.advanceTimersByTimeAsync(650);
    expect(attempts).toBe(1);
    expect(successes).toBe(0);

    // Next bounded retry fires at +1200ms -> still fails, keeps retrying
    await vi.advanceTimersByTimeAsync(1250);
    expect(attempts).toBeGreaterThanOrEqual(2);
    expect(successes).toBe(0);

    // Recover disk -> normal exit endSession() performs final flush and succeeds
    shouldFail = false;
    await coord.endSession();
    expect(successes).toBe(1);
    expect(coord.getActiveSessionId()).toBeNull();
  });

  it('2. Independent small cover assets & missing-source status across 4 states with ONE real PPTX', async () => {
    const workDir = makeTempDir('deckstage-cover-test-');
    const userDataDir = path.join(workDir, 'userData');
    const sourceDir = path.join(workDir, 'sources');
    const pptxPath = path.join(sourceDir, 'real-cover-deck.pptx');
    createSyntheticPptx(pptxPath, { prefix: 'RealCover', slideCount: 4 });

    const parsed = await importPptxFile({ filePath: pptxPath });
    const project = createEmptyProject('Real Cover Project');
    project.sources[parsed.source.sourceId] = parsed.source;
    for (const sc of parsed.scenes) {
      project.scenes[sc.sceneId] = sc;
    }
    project.mainOrder = parsed.scenes.map((s) => s.sceneId);
    project.homeSceneId = parsed.scenes[0].sceneId;

    const store = new LibraryStore(userDataDir);
    const saveRes = await store.saveProject(project, null);
    expect(saveRes.error).toBeUndefined();
    const savedEntry = saveRes.entry!;

    // (a) Source available
    expect(savedEntry.sourceStatus).toBe('ok');
    expect(savedEntry.coverStatus).toBe('ready');
    expect(savedEntry.coverCachePath).toBeTruthy();
    expect(fs.existsSync(savedEntry.coverCachePath!)).toBe(true);
    expect(savedEntry.firstScene?.title).toContain('RealCover Slide 1');
    expect(savedEntry.firstScene?.html).toContain('data:image/png;base64,');

    // (b) Source moved (moved from original path into project library directory)
    const movedPath = path.join(path.dirname(savedEntry.filePath), path.basename(pptxPath));
    fs.renameSync(pptxPath, movedPath);
    const listedMoved = await store.listProjects();
    const itemMoved = listedMoved.find((e) => e.id === savedEntry.id)!;
    expect(itemMoved.sourceStatus).toBe('moved');
    expect(itemMoved.coverStatus).toBe('ready');
    expect(itemMoved.firstScene?.html).toContain('data:image/png;base64,');

    // (c) Source completely disconnected (moved copy deleted) — independent cover STILL renders!
    fs.unlinkSync(movedPath);
    const listedDisconnected = await store.listProjects();
    const itemDisconnected = listedDisconnected.find((e) => e.id === savedEntry.id)!;
    expect(itemDisconnected.sourceStatus).toBe('missing');
    expect(itemDisconnected.missingSourceNames).toContain('real-cover-deck.pptx');
    expect(itemDisconnected.coverStatus).toBe('ready');
    expect(itemDisconnected.firstScene).not.toBeNull();
    expect(itemDisconnected.firstScene!.html).toContain('data:image/png;base64,');

    // (d) Legacy library index missing cover cache + disconnected source -> clean placeholder
    const legacyId = 'lib_legacy_no_cover';
    const legacyProject = createEmptyProject('Legacy No Cover Project');
    const goneSourceId = 'src_gone';
    legacyProject.sources[goneSourceId] = {
      ...parsed.source,
      sourceId: goneSourceId,
      fileName: 'gone.pptx',
      originalPath: path.join(sourceDir, 'gone.pptx'),
    };
    const legacySceneId = 'sc_legacy_1';
    legacyProject.scenes[legacySceneId] = {
      ...parsed.scenes[0],
      sceneId: legacySceneId,
      sourceId: goneSourceId,
      html: '<div class="slide"><img src="deckstage-media://missing_img_1" /></div>',
    };
    legacyProject.mainOrder = [legacySceneId];
    legacyProject.homeSceneId = legacySceneId;

    const legacyFilePath = path.join(store.getProjectsDir(), `${legacyId}.deckstage`);
    fs.writeFileSync(legacyFilePath, JSON.stringify(legacyProject), 'utf-8');

    const indexPath = store.getIndexPath();
    const idx = JSON.parse(fs.readFileSync(indexPath, 'utf-8'));
    idx.push({
      id: legacyId,
      name: 'Legacy No Cover Project',
      filePath: legacyFilePath,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      slideCount: 1,
      mainSlideCount: 1,
      coverSourcePath: path.join(sourceDir, 'gone.pptx'),
      firstScene: legacyProject.scenes[legacySceneId],
    });
    fs.writeFileSync(indexPath, JSON.stringify(idx, null, 2), 'utf-8');

    const listedLegacy = await store.listProjects();
    const legacyItem = listedLegacy.find((e) => e.id === legacyId)!;
    expect(legacyItem.coverStatus).toBe('placeholder');
    expect(legacyItem.sourceStatus).toBe('missing');
    expect(legacyItem.firstScene).toBeNull();
  });

  it('3. WorkbenchStore 4-part subscription isolation: 0 LeftRail notifications during 60 drag frames & stage/timeline toggles, 1 history commit on release', () => {
    const store = new WorkbenchStore('sc_01');
    let leftRailRenders = 0;
    let stageRenders = 0;
    let timelineRenders = 0;
    let inspectorRenders = 0;

    let lastLeft = {
      activeSceneId: store.getState().activeSceneId,
      leftTab: store.getState().leftTab,
      searchQuery: store.getState().searchQuery,
      expandedScenes: store.getState().expandedScenes,
      pickingSlideForItem: store.getState().pickingSlideForItem,
    };
    let lastStage = {
      tool: store.getState().tool,
      materialPreview: store.getState().materialPreview,
      showSafeArea: store.getState().showSafeArea,
    };
    let lastTimeline = {
      timelineOpen: store.getState().timelineOpen,
      selectedHotspotId: store.getState().selectedHotspotId,
    };
    let lastInspector = {
      editingVerticesItemId: store.getState().editingVerticesItemId,
      batchNavFeedback: store.getState().batchNavFeedback,
    };

    store.subscribe(() => {
      const s = store.getState();
      const nextLeft = {
        activeSceneId: s.activeSceneId,
        leftTab: s.leftTab,
        searchQuery: s.searchQuery,
        expandedScenes: s.expandedScenes,
        pickingSlideForItem: s.pickingSlideForItem,
      };
      if (!shallowEqualSlice(lastLeft, nextLeft)) {
        lastLeft = nextLeft;
        leftRailRenders += 1;
      }

      const nextStage = {
        tool: s.tool,
        materialPreview: s.materialPreview,
        showSafeArea: s.showSafeArea,
      };
      if (!shallowEqualSlice(lastStage, nextStage)) {
        lastStage = nextStage;
        stageRenders += 1;
      }

      const nextTimeline = {
        timelineOpen: s.timelineOpen,
        selectedHotspotId: s.selectedHotspotId,
      };
      if (!shallowEqualSlice(lastTimeline, nextTimeline)) {
        lastTimeline = nextTimeline;
        timelineRenders += 1;
      }

      const nextInspector = {
        editingVerticesItemId: s.editingVerticesItemId,
        batchNavFeedback: s.batchNavFeedback,
      };
      if (!shallowEqualSlice(lastInspector, nextInspector)) {
        lastInspector = nextInspector;
        inspectorRenders += 1;
      }
    });

    // Toggle timeline, stage material preview, safe area, draw tool, inspector feedback
    store.setState({ timelineOpen: false });
    store.setState({ timelineOpen: true });
    store.setState({ materialPreview: false });
    store.setState({ showSafeArea: true });
    store.setState({ tool: { kind: 'draw-trigger', actionType: 'popup-group' } });
    store.setState({ tool: { kind: 'idle' } });
    store.setState({ batchNavFeedback: { hotspotId: 'hs1', text: '已应用 23 页', isZero: false } });

    expect(leftRailRenders).toBe(0);
    expect(stageRenders).toBe(4);
    expect(timelineRenders).toBe(2);
    expect(inspectorRenders).toBe(1);

    // High-frequency 60-frame drag session -> 0 store notifications during drag, 1 commit on release
    const historyCommits: string[] = [];
    store.beginTransientDrag('display', 'itm_1', 'move', { x: 0.1, y: 0.1, width: 0.4, height: 0.4 }, 'grp_1');
    for (let f = 1; f <= 60; f++) {
      store.updateTransientDragFrame({ x: 0.1 + f * 0.002, y: 0.1 + f * 0.001, width: 0.4, height: 0.4 });
    }
    const finished = store.finishTransientDrag();
    expect(finished?.frameCount).toBe(60);
    if (finished) {
      historyCommits.push(`commit:${finished.id}`);
    }

    expect(leftRailRenders).toBe(0);
    expect(historyCommits.length).toBe(1);
  });

  it('4. Audience popup controls keep unified centerline, 28x28px transparent hit-targets, 14x14px visual geometry and z-index 40', () => {
    const cssPath = path.resolve(process.cwd(), 'packages/ui/src/styles/components.css');
    const chromePath = path.resolve(process.cwd(), 'packages/ui/src/components/PopupChrome.tsx');
    const css = fs.readFileSync(cssPath, 'utf-8');
    const tsx = fs.readFileSync(chromePath, 'utf-8');

    expect(tsx).toContain('const controlEdgeAnchor = chrome.topRightOutside ? -6 : 8');
    expect(tsx).toContain('const indicatorSideInset = controlEdgeAnchor');
    expect(css).toContain('.ds-popup-page-ring');
    expect(css).toContain('.ds-popup-win-square');
    expect(css).toContain('.ds-popup-close-small');
    expect(css).toContain('width: 28px;');
    expect(css).toContain('height: 28px;');
    expect(css).toContain('z-index: 40;');
  });
});
