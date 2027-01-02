import { spawnSync } from 'node:child_process';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PlaybackEngine } from '../packages/playback/src/index.js';
import { createEmptyProject, HotspotSchema, PopupGroupSchema, SlideSceneSchema } from '../packages/project/src/index.js';
import { RecoveryStore } from '../apps/desktop/src/main/recovery-store.js';
import { StandaloneRecovery } from '../apps/desktop/src/main/standalone-recovery.js';
import { digest } from '../apps/desktop/src/main/project-file.js';

function fixture() {
  const project = createEmptyProject('机密项目名称');
  project.mainOrder = ['cover', 'main', 'reference'];
  project.homeSceneId = 'main';
  for (const sceneId of [...project.mainOrder, 'detail']) {
    project.scenes[sceneId] = SlideSceneSchema.parse({
      sceneId, sourceId: 'deck', title: '机密页名', width: 1280, height: 720, html: '机密正文',
      identity: { originalSlideNumber: 1, contentHash: sceneId },
      playerSlideData: sceneId === 'main' ? { timing: {} } : undefined,
      mediaSlots: ['main', 'detail'].includes(sceneId) ? [{
        slotId: 'clip', assetId: 'shared', kind: 'video', mimeType: 'video/mp4', partPath: '机密素材.mp4',
      }] : [],
    });
  }
  const rect = { x: 0, y: 0, width: 1, height: 1 };
  project.hotspots.open = HotspotSchema.parse({
    hotspotId: 'open', hostSceneId: 'main', rect, action: { type: 'popup-group', groupId: 'popup' },
  });
  project.popupGroups.popup = PopupGroupSchema.parse({
    groupId: 'popup', hotspotId: 'open', items: [{ itemId: 'inner', sceneId: 'detail', stageRect: rect }],
  });
  const engine = new PlaybackEngine(project, { requireStageAck: true });
  engine.dispatch({ type: 'trigger-hotspot', hostInstanceId: 'main', hotspotId: 'open' });
  const group = engine.getState().activeGroups[0];
  const inner = group.runtimeInstanceId + ':inner:detail:clip';
  const mediaStates = {
    'main:main:clip': { currentTime: 8.125, paused: false, ended: false, muted: false, volume: 0.6 },
    [inner]: { currentTime: 3, paused: true, ended: false, muted: true, volume: 0.2, mediaRunId: group.items[0].mediaRunId },
  };
  const animationStates = { 'main:main': { step: 1, elapsedMs: 70, lastMainMediaAgoMs: null, doneCommands: [], triggers: [] } };
  engine.dispatch({ type: 'stage-sample', ...engine.getState().live, mediaStates, animationStates });
  const main = engine.exportStableRecoverySnapshot();
  engine.dispatch({ type: 'stage-send', sceneId: 'reference' });
  engine.dispatch({ type: 'stage-captured', ...engine.getState().live, mediaStates, animationStates });
  engine.dispatch({ type: 'stage-ready', ...engine.getState().live, mediaStates: {}, animationStates: {} });
  engine.dispatch({ type: 'stage-black' });
  const visiting = engine.exportStableRecoverySnapshot();
  engine.destroy();
  return { project, main, visiting, inner };
}

describe('独立演示包的异常恢复', () => {
  const { project, main, visiting, inner } = fixture();
  const raw = JSON.stringify(project);
  let dir: string;
  let manifest: string;
  const open = (bytes = raw, file = manifest) => new StandaloneRecovery(dir, file, bytes, project);
  type Confirm = Parameters<StandaloneRecovery['start']>[0];
  const cancel = vi.fn<Confirm>(async options => options.cancelId!);
  const record = async (file = 'first.json') => {
    const item = (await fsp.readdir(dir, { recursive: true })).find(name => name.endsWith(file));
    expect(item).toBeTruthy();
    return path.join(dir, item!);
  };
  beforeEach(async () => {
    dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'deckstage-offline-'));
    manifest = path.join(dir, '机密路径', 'manifest.json');
    await fsp.mkdir(path.dirname(manifest));
    await fsp.writeFile(manifest, raw);
    cancel.mockClear();
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await fsp.rm(dir, { recursive: true, force: true });
  });

  it('正常直开，编辑器隔离，取消保留，异常恢复优先主线且保持更严格的黑屏', async () => {
    const editor = new RecoveryStore(dir);
    expect((await editor.saveBase(project, 'cover')).ok).toBe(true);
    const show = open();
    expect((await show.start(cancel)).cancelled).toBe(false);
    expect(cancel).not.toHaveBeenCalled();
    expect((await show.persist({ ...visiting, fault: '机密错误' })).ok).toBe(true);
    expect(await fsp.readFile(await record(), 'utf8')).not.toContain('机密');
    await show.close();
    expect((await open().start(cancel)).cancelled).toBe(true);
    const options = cancel.mock.calls[0][0];
    expect(options).toMatchObject({ buttons: ['恢复现场', '放弃并重新开始', '取消'], defaultId: 2, cancelId: 2 });
    expect(JSON.stringify(options)).not.toContain('机密');
    expect(options.detail).toContain('版本 1 · 第 2 页');
    expect(options.detail).toContain('原主线');
    const restart = open();
    const { snapshot } = await restart.start(async () => 0);
    expect(snapshot).toMatchObject({ currentMainSceneId: 'main', mode: 'black', reference: { currentMainSceneId: 'reference' } });
    const engine = new PlaybackEngine(project, { requireStageAck: true });
    engine.dispatch({ type: 'restore-snapshot', snapshot: snapshot! });
    expect(engine.getState()).toMatchObject({ currentMainSceneId: 'main', live: { mode: 'black' },
      awaitingRecoveryResume: true, restoredMediaStates: main.mediaStates, restoredAnimationStates: main.animationStates });
    engine.destroy();
    expect((await restart.clear()).ok).toBe(true);
    expect(await open().read()).toEqual({});
    expect(await editor.checkRecovery()).toMatchObject({ editDraft: { lastMainSceneId: 'cover' }, liveShow: null });
    expect(await fsp.readFile(manifest, 'utf8')).toBe(raw);
  });

  it('按路径和原清单隔离，确认新版本从头开始只影响新版本', async () => {
    const show = open();
    await show.start(cancel);
    expect((await show.persist(main)).ok).toBe(true);
    await show.close();
    expect(await open(raw, manifest + '.copy').read()).toEqual({});
    const newer = open(raw + '\n');
    expect(await newer.read()).toMatchObject({ warning: expect.stringContaining('更换版本'), snapshot: undefined });
    expect((await newer.start(cancel)).cancelled).toBe(true);
    const fresh = await newer.start(async () => 0);
    expect(fresh).toMatchObject({ cancelled: false, discarded: false, snapshot: undefined });
    expect((await newer.clear()).ok).toBe(true);
    expect(await newer.read()).toEqual({});
    expect((await open().read()).snapshot?.mode).toBe('hold');
    const old = open();
    expect(await old.start(async () => 1)).toMatchObject({ discarded: true, snapshot: undefined });
    expect((await old.read()).snapshot).toBeUndefined();
    await old.close();
  });

  it('拒收旧快照、错误指纹、漏采弹窗时码、错误批次和缺失动画，失败保留上次完整记录', async () => {
    const show = open();
    await show.start(cancel);
    expect((await show.persist(main)).ok).toBe(true);
    const previous = await fsp.readFile(await record());
    const states = main.mediaStates!;
    for (const change of [
      { formatVersion: undefined }, { projectRevision: 2 }, { mainOrder: ['main'] },
      { sceneFingerprints: { main: 'changed' } }, { animationStates: undefined },
      { activeGroups: [{ ...main.activeGroups[0], itemStates: undefined }] },
      { mediaStates: { 'main:main:clip': states['main:main:clip'] } },
      { mediaStates: { ...states, [inner]: { ...states[inner], mediaRunId: 'other' } } },
      { mediaStates: { ...states, [inner]: { ...states[inner], currentTime: NaN } } },
    ]) expect((await show.persist({ ...main, ...change })).ok).toBe(false);
    expect(await fsp.readFile(await record())).toEqual(previous);
    expect((await show.read()).snapshot?.mediaStates).toEqual(main.mediaStates);
    await show.close();
  });

  it('写盘失败和尾档损坏能退回上一份，旧格式不默许从头播放', async () => {
    const show = open();
    await show.start(cancel);
    expect((await show.persist(main)).ok).toBe(true);
    vi.spyOn(fsp, 'rename').mockRejectedValueOnce(Error('机密路径'));
    expect(await show.persist(visiting)).toEqual({ ok: false, error: expect.not.stringContaining('机密') });
    expect((await show.read()).snapshot?.reference).toBeUndefined();
    expect((await show.persist(visiting)).ok).toBe(true);
    await show.close();
    const newest = await record('second.json');
    await fsp.writeFile(newest, '{');
    const recovered = await open().read();
    expect(recovered.warning).toContain('损坏');
    expect(recovered.snapshot?.mediaStates).toEqual(main.mediaStates);
    const first = await record();
    const { body } = JSON.parse(await fsp.readFile(first, 'utf8'));
    delete body.snapshot.mediaStates[inner];
    await fsp.writeFile(first, JSON.stringify({ body, checksum: digest(JSON.stringify(body)) }));
    const rejected = open();
    expect((await rejected.start(cancel)).cancelled).toBe(true);
    expect(cancel.mock.calls[0][0].buttons).toEqual(['放弃并重新开始', '取消']);
    expect(cancel.mock.calls[0][0].detail).toContain('时码');
    expect((await rejected.start(async () => 0)).discarded).toBe(true);
    expect(await rejected.read()).toEqual({});
    await rejected.close();
  });

  it('双实例只有一方接管，旧实例迟到写入与清除均不生效，正常结束串行等待', async () => {
    const a = open(), b = open();
    const results = await Promise.all([a.start(cancel), b.start(cancel)]);
    expect(results.filter(r => !r.cancelled)).toHaveLength(1);
    const [active, stale] = results[0].cancelled ? [b, a] : [a, b];
    expect((await active.persist(main)).ok).toBe(true);
    expect((await stale.persist(visiting)).ok).toBe(false);
    expect((await stale.clear()).ok).toBe(false);
    expect((await stale.read()).snapshot?.mediaStates).toEqual(main.mediaStates);
    expect(await Promise.all([active.persist(visiting), active.clear()])).toEqual([{ ok: true }, { ok: true }]);
    expect((await active.persist(main)).ok).toBe(false);
    expect(await stale.read()).toEqual({});
  });

  it('异常退出的进程标识可被接管，旧持有者不能删除新进程存档', async () => {
    const old = open();
    await old.start(cancel);
    expect((await old.persist(main)).ok).toBe(true);
    const child = spawnSync(process.execPath, ['-e', 'process.exit(0)']);
    expect(child.status).toBe(0);
    const entries = await fsp.readdir(dir, { recursive: true });
    const marker = entries.find(name => path.basename(path.dirname(name)) === 'owner')!;
    const stale = path.basename(marker).replace(/^\d+-/, child.pid + '-');
    await fsp.rename(path.join(dir, marker), path.join(dir, path.dirname(marker), stale));
    const current = open();
    expect((await current.start(async () => 0)).snapshot?.mode).toBe('hold');
    expect((await current.persist(visiting)).ok).toBe(true);
    expect((await old.persist(main)).ok).toBe(false);
    expect((await old.clear()).ok).toBe(false);
    expect((await current.read()).snapshot?.mode).toBe('black');
    expect((await current.clear()).ok).toBe(true);
  });

  it('只读或磁盘失败明确重试和取消，且不泄露系统错误', async () => {
    const show = open();
    vi.spyOn(fsp, 'mkdir').mockRejectedValueOnce(Error('机密路径'));
    expect((await show.start(cancel)).cancelled).toBe(true);
    expect(cancel.mock.calls[0][0].buttons).toEqual(['重试', '取消']);
    expect(JSON.stringify(cancel.mock.calls)).not.toContain('机密');
    vi.mocked(fsp.mkdir).mockRejectedValueOnce(Error('机密路径'));
    const retry = vi.fn(async () => 0);
    expect((await show.start(retry)).cancelled).toBe(false);
    expect(retry).toHaveBeenCalledTimes(1);
    await show.close();
  });
});
