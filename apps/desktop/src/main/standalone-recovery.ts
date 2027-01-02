import { randomUUID } from 'node:crypto';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { MessageBoxOptions } from 'electron';
import { snapshotMatches } from '@deckstage/playback';
import {
  getPopupItemPages, RecoverySnapshotSchema, type DeckProject, type RecoverySnapshot,
} from '@deckstage/project';
import { digest, missing, optionalRead, syncDirectory } from './project-file.js';

type Confirm = (options: MessageBoxOptions) => Promise<number>;
type Candidate = { snapshot?: RecoverySnapshot; warning?: string };
type Startup = Candidate & { cancelled: boolean; discarded?: boolean };
type Receipt = { ok: boolean; error?: string };
type Slot = { file: string; seq: number; snapshot: RecoverySnapshot };
const files = ['first.json', 'second.json'];
const incomplete = '现场记录缺少版本、时码或动画进度，或与本次放映内容不符。';
const unreadable = '无法读写现场记录。请检查用户目录的权限和可用空间。';
const busy = '此演示包正在另一窗口放映。请先结束那次放映。';
const changed = '此处的演示包已更换版本。原版本的现场仍保留，不能用于本次放映。';

async function names(dir: string): Promise<string[]> {
  try { return await fsp.readdir(dir); }
  catch (error) {
    if (missing(error)) return [];
    throw error;
  }
}

function check(ok: unknown): asserts ok {
  if (!ok) throw Error(incomplete);
}

// 兼容编辑器旧档的 schema 允许缺字段。独立包只能接续已采齐的现场，不能用默认时码或默认播停补齐。
function validateScene(project: DeckProject, scene: RecoverySnapshot, raw: RecoverySnapshot) {
  check(scene.formatVersion === 1 && scene.projectId === project.projectId && scene.mainOrder &&
    scene.sceneFingerprints && scene.mode && scene.instanceId && scene.epoch !== undefined &&
    scene.mainTransitionKey !== undefined && new Date(scene.savedAt).toISOString() === scene.savedAt &&
    snapshotMatches(project, scene));
  check(!scene.ink || scene.ink.startsWith('data:image/png;base64,'));
  const slots = new Set<string>();
  const layers = new Set<string>();
  const addLayer = (layer: string, id: string, run?: string) => {
    const source = project.scenes[id];
    const key = layer + ':' + id;
    check(source && scene.sceneFingerprints?.[id] && !layers.has(key));
    layers.add(key);
    if ((source.playerSlideData as { timing?: unknown } | undefined)?.timing) check(scene.animationStates?.[key]);
    for (const slot of source.mediaSlots) {
      const name = key + ':' + slot.slotId;
      const media = raw.mediaStates?.[name];
      check(media && Number.isFinite(media.currentTime) && typeof media.paused === 'boolean' &&
        typeof media.ended === 'boolean' && (!run || !media.mediaRunId || media.mediaRunId === run) && !slots.has(name));
      slots.add(name);
    }
  };
  addLayer('main', scene.currentMainSceneId);
  for (const [index, group] of scene.activeGroups.entries()) {
    const action = project.hotspots[group.hotspotId]?.action;
    check(action?.type === 'popup-group' && action.groupId === group.groupId && group.itemStates &&
      typeof group.paused === 'boolean' && typeof group.retained === 'boolean' &&
      (!group.pinnedItemId || group.visibleItemIds.includes(group.pinnedItemId)) &&
      new Set(group.visibleItemIds).size === group.visibleItemIds.length);
    const definitions = project.popupGroups[group.groupId].items;
    let count = 0;
    for (const definition of definitions) {
      const pages = getPopupItemPages(definition);
      if (!pages.length) continue;
      ++count;
      const item = group.itemStates[definition.itemId];
      const page = pages[item?.activePageIndex];
      const original = raw.activeGroups[index].itemStates?.[definition.itemId];
      check(original && typeof original.pagePinned === 'boolean' && typeof original.pageManualTakeover === 'boolean' &&
        Number.isFinite(original.pageRemainingMs) && Number.isFinite(original.remainingDelayMs));
      check(item?.status && item.status !== 'exiting' && item.status !== 'entering' &&
        item.mediaRunId && page && page.pageId === item.activePageId &&
        (item.status === 'visible') === group.visibleItemIds.includes(definition.itemId));
      if (item.status === 'visible') {
        const suffix = pages.length > 1 ? ':page:' + encodeURIComponent(page.pageId) : '';
        addLayer(group.runtimeInstanceId + ':' + definition.itemId + suffix, page.sceneId, item.mediaRunId);
      }
    }
    check(Object.keys(group.itemStates).length === count);
  }
  check(Object.keys(scene.mediaStates ?? {}).length === slots.size &&
    Object.keys(scene.animationStates ?? {}).every(key => layers.has(key)));
  for (const group of scene.activeGroups) {
    for (const [key, time] of Object.entries(group.mediaTimes)) check(scene.mediaStates?.[key]?.currentTime === time);
  }
  // 错误详情可能含本地路径，重启时只保留需要人工核准的事实。
  if (scene.fault) scene.fault = '请核对设备和画面后再继续。';
}

function verified(project: DeckProject, raw: RecoverySnapshot) {
  const snapshot = RecoverySnapshotSchema.parse(raw);
  const id = snapshot.currentMainSceneId;
  check(project.mainOrder.includes(id) || project.homeSceneId === id || Object.values(project.hotspots).some(hotspot =>
    !hotspot.disabled && hotspot.action.type === 'nav-goto' && hotspot.action.targetSceneId === id));
  validateScene(project, snapshot, raw);
  if (snapshot.reference) {
    check(snapshot.reference.instanceId !== snapshot.instanceId && raw.reference && !('reference' in raw.reference));
    validateScene(project, snapshot.reference, raw.reference);
  }
  return snapshot;
}

function ask(confirm: Confirm, message: string, detail: string, choices: string[]) {
  const cancelId = choices.length;
  return confirm({ title: '离线放映', message, detail, buttons: [...choices, '取消'],
    noLink: true, defaultId: cancelId, cancelId });
}

/** 先准备非空目录再换名，Windows 和 macOS 都不能覆盖另一进程已持有的非空目录。 */
class ShowLease {
  private readonly owner = process.pid + '-' + randomUUID();
  constructor(private readonly dir: string) {}

  async acquire() {
    const pending = this.dir + '.' + this.owner;
    await fsp.mkdir(pending, { recursive: true, mode: 0o700 });
    try {
      await fsp.writeFile(path.join(pending, this.owner), '', { flag: 'wx', mode: 0o600 });
      try {
        await fsp.rename(pending, this.dir);
      } catch (error) {
        const owners = await fsp.readdir(this.dir).catch(() => { throw error; });
        if (owners.length > 1) throw Error(busy);
        const [owner] = owners;
        if (owner) {
          const pid = /^(\d+)-[a-f0-9-]{36}$/.exec(owner)?.[1];
          if (!pid || Number(pid) <= 0) throw Error(busy);
          let exited = false;
          try { process.kill(Number(pid), 0); }
          catch (failure) { exited = (failure as NodeJS.ErrnoException).code === 'ESRCH'; }
          if (!exited) throw Error(busy);
          // 仅移除已退出进程的唯一标识。并发接管时不会删到新持有人的标识。
          await fsp.unlink(path.join(this.dir, owner));
        }
        await fsp.rmdir(this.dir);
        await fsp.rename(pending, this.dir);
      }
    } finally {
      await fsp.rm(pending, { recursive: true, force: true });
    }
  }

  async assertOwner() { await fsp.access(path.join(this.dir, this.owner)); }

  async release() {
    await this.assertOwner();
    const retired = this.dir + '.' + this.owner;
    await fsp.rename(this.dir, retired);
    await fsp.rm(retired, { recursive: true, force: true });
  }
}

/** 路径和清单分别取摘要，定位一次。周期写入只处理当前主线及可选的临时现场。 */
export class StandaloneRecovery {
  private readonly root: string;
  private readonly version: string;
  private readonly dir: string;
  private readonly lease: ShowLease;
  private active = false;
  private last?: Pick<Slot, 'file' | 'seq'>;
  private queue: Promise<void> = Promise.resolve();

  constructor(userDataDir: string, manifestPath: string, rawManifest: string | Buffer, private readonly project: DeckProject) {
    const absolute = path.resolve(manifestPath);
    const location = digest(process.platform === 'win32' ? absolute.toLowerCase() : absolute);
    this.root = path.join(userDataDir, 'standalone-recovery', location);
    this.version = digest(location + digest(rawManifest));
    this.dir = path.join(this.root, this.version);
    this.lease = new ShowLease(path.join(this.root, 'owner'));
  }

  private enqueue<T>(operation: () => Promise<T>) {
    const result = this.queue.then(operation);
    this.queue = result.then(() => undefined, () => undefined);
    return result;
  }

  private async inspect(): Promise<Candidate & { last?: Slot }> {
    const inputs = await Promise.all(files.map(file => optionalRead(path.join(this.dir, 'live', file))));
    let last: Slot | undefined;
    let failed = false;
    for (const [index, bytes] of inputs.entries()) {
      if (!bytes) continue;
      try {
        const { checksum, body } = JSON.parse(bytes.toString('utf8'));
        check(body.format === 1 && body.version === this.version && Number.isSafeInteger(body.seq) &&
          body.seq > 0 && checksum === digest(JSON.stringify(body)));
        const snapshot = verified(this.project, body.snapshot);
        if (!last || last.seq < body.seq) last = { file: files[index], seq: body.seq, snapshot };
      } catch { failed = true; }
    }
    if (last) {
      const snapshot = last.snapshot;
      snapshot.mode = snapshot.mode === 'black' || snapshot.reference?.mode === 'black' ? 'black' : 'hold';
      return { last, snapshot, warning: failed ? '部分记录已损坏，只能恢复到下列已核实的现场。' : undefined };
    }
    if (failed) return { warning: '无法核实上次现场。' + incomplete };
    const siblings = await names(this.root);
    if (!siblings.includes(this.version)) {
      for (const name of siblings.filter(name => /^[a-f0-9]{64}$/.test(name))) {
        const others = await names(path.join(this.root, name, 'live'));
        if (others.some(file => files.includes(file))) return { warning: changed };
      }
    }
    return {};
  }

  read(): Promise<Candidate> {
    return this.enqueue(async () => {
      const { snapshot, warning } = await this.inspect();
      return { snapshot, warning };
    }).catch(() => ({ warning: unreadable }));
  }

  start(confirm: Confirm): Promise<Startup> {
    return this.enqueue(async () => {
      if (this.active) return { cancelled: true, warning: busy };
      for (;;) {
        let acquired = false;
        try {
          await this.lease.acquire();
          acquired = true;
          const { snapshot, warning, last } = await this.inspect();
          let discarded = false;
          if (snapshot) {
            const id = snapshot.currentMainSceneId;
            const page = this.project.mainOrder.indexOf(id) + 1 || this.project.scenes[id].identity.originalSlideNumber;
            const position = '版本 ' + snapshot.projectRevision + ' · 第 ' + page + ' 页 · ' +
              new Date(snapshot.savedAt).toLocaleString('zh-CN', { hour12: false });
            const detail = [warning, position, snapshot.reference && '临时查看中断，将返回原主线。',
              snapshot.mode === 'black' ? '恢复后保持黑屏和静音。' : '恢复后先定格并静音。'].filter(Boolean).join('\n');
            const choice = await ask(confirm, '上次放映意外中断', detail, ['恢复现场', '放弃并重新开始']);
            if (choice !== 0 && choice !== 1) return { cancelled: true };
            discarded = choice === 1;
          } else if (warning) {
            const choices = [warning === changed ? '从头开始' : '放弃并重新开始'];
            if (await ask(confirm, '无法恢复上次现场', warning, choices) !== 0) return { cancelled: true };
            discarded = warning !== changed;
          }
          const live = path.join(this.dir, 'live');
          await fsp.mkdir(live, { recursive: true, mode: 0o700 });
          await fsp.access(live, fsp.constants.W_OK);
          if (discarded) await this.discard();
          this.last = discarded || !last ? undefined : { file: last.file, seq: last.seq };
          this.active = true;
          return { cancelled: false, discarded, snapshot: discarded ? undefined : snapshot, warning };
        } catch (error) {
          const warning = error instanceof Error && error.message === busy ? busy : unreadable;
          if (await ask(confirm, '暂时无法开始放映', warning, ['重试']) !== 0) return { cancelled: true, warning };
        } finally {
          if (acquired && !this.active) await this.lease.release();
        }
      }
    });
  }

  persist(input: RecoverySnapshot): Promise<Receipt> {
    if (!this.active) return Promise.resolve({ ok: false, error: '本次放映尚未开始或已经结束。' });
    let snapshot: RecoverySnapshot;
    try { snapshot = verified(this.project, input); }
    catch { return Promise.resolve({ ok: false, error: incomplete }); }
    return this.enqueue(async () => {
      check(this.active);
      const seq = (this.last?.seq ?? 0) + 1;
      const file = this.last?.file === files[0] ? files[1] : files[0];
      const dir = path.join(this.dir, 'live');
      // 批注图可能较大，正文只序列化一次，校验和覆盖同一串字节。
      const body = JSON.stringify({ format: 1, version: this.version, seq, snapshot });
      const bytes = Buffer.from('{"checksum":"' + digest(body) + '","body":' + body + '}');
      await this.lease.assertOwner();
      await fsp.mkdir(dir, { recursive: true, mode: 0o700 });
      const temp = path.join(dir, 'next.tmp');
      try {
        // 独占会话下只清上次断电留下的临时文件。两个已提交槽至少保留上一份完整现场。
        await fsp.rm(temp, { force: true });
        await fsp.writeFile(temp, bytes, { flag: 'wx', mode: 0o600, flush: true });
        check(bytes.equals(await fsp.readFile(temp)));
        await this.lease.assertOwner();
        await fsp.rename(temp, path.join(dir, file));
        await syncDirectory(dir);
        this.last = { file, seq };
      } finally {
        await fsp.rm(temp, { force: true });
      }
      return { ok: true };
    }).catch(() => ({ ok: false, error: '未能保存本次现场，请检查用户目录和磁盘空间。' }));
  }

  private async discard() {
    await this.lease.assertOwner();
    const retired = path.join(this.dir, 'retired-' + randomUUID());
    await fsp.rename(path.join(this.dir, 'live'), retired).catch(error => { if (!missing(error)) throw error; });
    await syncDirectory(this.dir);
    await fsp.rm(retired, { recursive: true, force: true });
  }

  /** 只有操作员确认结束才清除。退出或启动中止时 close 仅释放占用。 */
  clear(): Promise<Receipt> {
    return this.enqueue(async () => {
      check(this.active);
      await this.discard();
      await this.release();
      return { ok: true };
    }).catch(() => ({ ok: false, error: '未能清除本次现场记录。' }));
  }

  private async release() {
    if (!this.active) return;
    this.active = false;
    this.last = undefined;
    await this.lease.release();
  }

  close() { return this.enqueue(() => this.release()); }
}
