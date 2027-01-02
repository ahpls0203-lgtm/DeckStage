import { afterEach, describe, expect, it, vi } from 'vitest';
import { createEmptyProject, type RecoverySnapshot } from '@deckstage/project';
import { LiveRecoveryCoordinator } from '../apps/desktop/src/main/live-recovery-coordinator.js';
import { audioRouteKey, describeOutput, hasPrivateScreen, insideDisplay, outputKey } from '../apps/desktop/src/shared/output.js';

function display(id: number, x: number, y = 0, scaleFactor = 1) {
  return { id, bounds: { x, y, width: 1280, height: 720 }, scaleFactor,
    displayFrequency: 60, rotation: 0 } as Electron.Display;
}
const primary = display(1,0);
const target = display(2,-1280,0,1.5);

describe('会场设备核验与现场持久化', () => {
  afterEach(() => vi.useRealTimers());

  it('负坐标独立副屏可用，单屏、镜像、重叠、未知主屏与同标识均不暴露操作端', () => {
    expect(hasPrivateScreen(primary, [primary, target])).toBe(true);
    expect(hasPrivateScreen(primary, [primary, display(9, 0, -720)])).toBe(true);
    for (const next of [[primary], [primary,display(2,0)], [primary,target,display(5,0)],
      [primary,{...target,id:-1}], [primary,{...target,id:-10}], [primary,{...target,scaleFactor:0}], [primary,{...target,bounds:{...target.bounds,y:NaN}}],
      [{...primary,rotation:90},target], [primary,display(2,-1279)], [primary,display(1,1280)], [target,display(6,1280)]]) {
      expect(hasPrivateScreen(primary, next)).toBe(false);
    }
    expect(insideDisplay(target.bounds,target.bounds)).toBe(true);
    expect(insideDisplay({...primary.bounds,x:-1},primary.bounds)).toBe(false);
    expect(describeOutput(target, primary)).toMatchObject({width:1920, height:1080, scale:1.5, hz:60, primary:false});
    expect(outputKey(target)).not.toEqual(outputKey({...target,scaleFactor:1}));
  });

  it('隐藏输出信息和默认设备别名不足以复音，忽略输入设备及非默认项顺序', () => {
    const sound = (deviceId:string, groupId = '') => ({kind:'audiooutput' as const, deviceId, groupId, label:''});
    const mic = {...sound('mic'), kind:'audioinput' as const};
    const hdmi = sound('projector','external'), speaker = sound('computer','internal');
    const alias = sound('default','external');
    for (const list of [[],[mic],[sound('')],[sound('default')],[alias,speaker],[alias,hdmi,sound('other','external')]]) {
      expect(audioRouteKey(list)).toBeUndefined();
    }
    const stable = audioRouteKey([alias,hdmi,speaker]);
    expect(stable).toBeTruthy();
    expect(audioRouteKey([mic,alias,speaker,hdmi])).toBe(stable);
    expect(audioRouteKey([sound('default','internal'),hdmi,speaker])).not.toBe(stable);
    expect(audioRouteKey([hdmi,speaker])).not.toBe(audioRouteKey([speaker,hdmi]));
  });

  it('换窗时拒绝旧进程采样，单次关键切换立即写入，正在写盘时保留最后状态', async () => {
    vi.useFakeTimers();
    const writes: string[] = [];
    let page = 'A';
    let done!: () => void;
    const gate = new Promise<void>(resolve => {done = resolve;});
    const save = new LiveRecoveryCoordinator({persist:async(_,v) => {
      writes.push(v.currentMainSceneId);
      if (writes.length === 1) await gate;
    }});
    const first = {}, second = {};
    const snap = ():RecoverySnapshot => ({ savedAt:new Date().toISOString(), projectRevision:1,
      currentMainSceneId:page,activeGroups:[] });
    save.beginSession({ portableProject:createEmptyProject('核验'),audienceSender:first,exportSnapshot:snap });
    save.notifyPlaybackStateChanged(true);
    expect(writes).toEqual(['A']);
    expect(save.replaceAudience({}, second)).toBe(false);
    expect(save.replaceAudience(first, second)).toBe(true);
    expect(save.reportMediaStates(first,{})).toBe(false);
    expect(save.reportMediaStates(second,{})).toBe(true);
    page = 'B';
    save.notifyPlaybackStateChanged(true);
    expect(writes).toEqual(['A']);
    done();
    await vi.advanceTimersByTimeAsync(1);
    expect(writes).toEqual(['A','B']);
    await save.endSession();
    expect(save.replaceAudience(second, first)).toBe(false);
    expect(writes).toEqual(['A','B']);
  });
});
