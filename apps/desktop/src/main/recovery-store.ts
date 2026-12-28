import { randomUUID } from 'node:crypto';
import fsp from 'node:fs/promises';
import path from 'node:path';
import {
  DeckProjectSchema, RecoveryPatchSchema as PatchSchema, RecoverySnapshotSchema, type DeckProject, type RecoverySnapshot,
} from '@deckstage/project';
import type {
  ProjectBinding, RecoveryCandidate, RecoveryContext, RecoveryCursor,
  RecoveryInfo, RecoveryProjectPatch, RecoveryReceipt,
} from '../shared/ipc.js';
import { digest, missing, optionalRead, syncDirectory, sameStoredValue, writeAtomicFile } from './project-file.js';

export type RecoveryClearScope = 'all' | 'edit' | 'live';
export type RecoveryStoreCheckResult = RecoveryInfo;
type Scope = RecoveryCandidate['source'];
type RecordState = RecoveryCursor & {
  format: 2;
  projectId: string;
  projectRevision: number;
  binding?: ProjectBinding;
  savedAt: string;
  lastMainSceneId: string | null;
  project: DeckProject;
  playbackSnapshot?: RecoverySnapshot | null;
};
type Entry = RecoveryCursor & {
  savedAt: string;
  lastMainSceneId: string | null;
  patch: RecoveryProjectPatch;
};
const WAL_COMPACT_THRESHOLD = 50;
const ROOT = 'root';
const LEGACY = 'legacy';
const validKey = /^[a-f0-9-]{36,64}$/;

function message(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

function cursor({ key, generation, seq }: RecoveryCursor): RecoveryCursor {
  return { key, generation, seq };
}

function matches(actual: RecoveryCursor, expected?: RecoveryCursor): boolean {
  return actual.key === expected?.key && actual.generation === expected.generation &&
    actual.seq === expected.seq;
}

function encode(record: RecordState | Entry): string {
  const data = JSON.stringify(record);
  return JSON.stringify({ ...record, checksum: digest(data) });
}

function verify(record: { checksum?: string }) {
  const { checksum, ...data } = record;
  if (!checksum || checksum !== digest(JSON.stringify(data))) throw Error('恢复记录校验失败');
}

function validateSnapshot(project: DeckProject, snapshot: RecoverySnapshot) {
  RecoverySnapshotSchema.parse(snapshot);
  if (snapshot.projectRevision !== project.activeRevision || !project.scenes[snapshot.currentMainSceneId]) {
    throw Error('放映快照与工程版本或页面不匹配');
  }
}

function decode(bytes: Buffer, key: string, scope?: Scope): RecordState {
  const raw = JSON.parse(bytes.toString('utf8'));
  const project = DeckProjectSchema.parse(raw.project);
  if (raw.format !== undefined) {
    if (raw.format !== 2 || raw.key !== key || !validKey.test(raw.generation) ||
        !Number.isSafeInteger(raw.seq) || raw.seq < 0) throw Error('恢复格式、归属或代次不匹配');
    verify(raw);
  } else if (key !== ROOT && key !== LEGACY) {
    throw Error('恢复记录缺少版本');
  }
  if ((raw.projectId !== undefined && raw.projectId !== project.projectId) ||
      (raw.projectRevision !== undefined && raw.projectRevision !== project.activeRevision) ||
      (raw.binding && raw.binding.projectId !== project.projectId)) throw Error('恢复项目或版本不匹配');
  if (scope && Boolean(raw.playbackSnapshot) !== (scope === 'live')) throw Error('编辑和现场记录不匹配');
  if (raw.playbackSnapshot) validateSnapshot(project, raw.playbackSnapshot);
  if (!Number.isFinite(Date.parse(raw.savedAt))) throw Error('恢复时间无效');
  return {
    format: 2, key, generation: raw.format ? raw.generation : digest(bytes), seq: raw.format ? raw.seq : 0,
    projectId: project.projectId, projectRevision: project.activeRevision,
    binding: raw.format ? raw.binding : undefined, savedAt: raw.savedAt,
    lastMainSceneId: raw.playbackSnapshot?.currentMainSceneId ?? raw.lastMainSceneId ?? null,
    project, playbackSnapshot: raw.playbackSnapshot ?? null,
  };
}

function candidate(state: RecordState): RecoveryCandidate {
  const { project, savedAt, lastMainSceneId, playbackSnapshot, binding } = state;
  const scene = (lastMainSceneId && project.scenes[lastMainSceneId] ? lastMainSceneId : null) ??
    project.homeSceneId ?? project.mainOrder[0] ?? Object.keys(project.scenes)[0] ?? null;
  return {
    source: playbackSnapshot ? 'live' : 'edit', cursor: cursor(state), binding, savedAt,
    projectId: project.projectId, projectName: project.name, projectRevision: project.activeRevision,
    lastMainSceneId: scene, lastMainSceneTitle: scene ? project.scenes[scene]?.title ?? null : null,
    slideCount: Object.keys(project.scenes).length, project, playbackSnapshot,
  };
}

function merge(project: DeckProject, patch: RecoveryProjectPatch): DeckProject {
  if (patch.projectId !== project.projectId || 'scenes' in patch || 'sources' in patch ||
      'sourceStyles' in patch) throw Error('日志项目或静态内容不匹配');
  // 静态场景已随基线校验，只验证小增量，避免每行反复解析整份大稿。
  return {
    ...PatchSchema.parse(patch), scenes: project.scenes, sources: project.sources,
    ...(project.sourceStyles ? { sourceStyles: project.sourceStyles } : {}),
  };
}

/** 只接受同一基线代的连续前缀。重复行幂等，乱序可按序号还原，缺口不得跨过。 */
function replay(base: RecordState, bytes: Buffer | null, warnings: string[]) {
  const valid: string[] = [];
  let current = base;
  const raw = bytes?.toString('utf8') ?? '';
  const lines = raw.split('\n');
  if (lines.pop()) warnings.push('日志末行未提交，已隔离断尾');
  const entries = new Map<number, { entry: Entry; line: string }>();
  for (const line of lines) {
    try {
      const entry = JSON.parse(line);
      if (entry.key !== base.key || entry.generation !== base.generation ||
          entry.patch?.projectId !== base.projectId || !Number.isSafeInteger(entry.seq) ||
          entry.seq <= base.seq) throw Error('旧代、跨项目或无序号日志');
      verify(entry);
      if (entries.has(entry.seq)) {
        if (entries.get(entry.seq)?.line !== line) throw Error('同序号日志冲突');
        continue;
      }
      entries.set(entry.seq, { entry, line });
    } catch (error) {
      warnings.push('已隔离日志：' + message(error));
    }
  }
  while (entries.has(current.seq + 1)) {
    const { entry, line } = entries.get(current.seq + 1)!;
    try {
      const project = merge(current.project, entry.patch);
      current = { ...current, project, projectRevision: project.activeRevision, seq: entry.seq,
        savedAt: entry.savedAt, lastMainSceneId: entry.lastMainSceneId };
      valid.push(line);
    } catch (error) {
      warnings.push('日志损坏：' + message(error));
      break;
    }
  }
  if (entries.size > valid.length) warnings.push('日志缺序，仅恢复到第 ' + current.seq + ' 条');
  return { current, valid };
}

export class RecoveryStore {
  private queue: Promise<void> = Promise.resolve();
  constructor(private readonly dir: string) {}

  private directory(key: string) {
    if (key === ROOT || key === LEGACY) return this.dir;
    if (!validKey.test(key)) throw Error('恢复标识无效');
    return path.join(this.dir, 'recovery', key);
  }

  getLegacyPath() { return path.join(this.dir, 'deckstage-recovery.json'); }
  getBasePath(key = ROOT) { return path.join(this.directory(key), 'deckstage-recovery.base.json'); }
  getWalPath(key = ROOT) { return path.join(this.directory(key), 'deckstage-recovery.wal.ndjson'); }
  getLiveSnapshotPath(key = ROOT) { return path.join(this.directory(key), 'deckstage-live-snapshot.json'); }

  private enqueue<T>(operation: () => Promise<T>) {
    const result = this.queue.then(operation);
    this.queue = result.then(() => undefined, () => undefined);
    return result;
  }

  private write(operation: () => Promise<RecoveryReceipt>): Promise<RecoveryReceipt> {
    return this.enqueue(operation).catch(error => ({ ok: false, error: message(error) }));
  }

  private file(scope: Scope, key: string) {
    if (key === LEGACY) return this.getLegacyPath();
    return scope === 'live' ? this.getLiveSnapshotPath(key) : this.getBasePath(key);
  }

  private async selectKey(id: string, scope: Scope, context?: RecoveryContext) {
    if (context) {
      if (!validKey.test(context.key) || (context.binding && context.binding.projectId !== id)) {
        throw Error('恢复目标与当前项目不匹配');
      }
      return context.key;
    }
    // 兼容旧调用。旧根目录内的另一项目或无代次记录永不被挤掉。
    const other = digest(id);
    if (await optionalRead(this.file(scope, other))) return other;
    const previous = await optionalRead(this.file(scope, ROOT));
    if (!previous) return ROOT;
    const state = decode(previous, ROOT, scope);
    return state.projectId === id && state.generation.length === 36 ? ROOT : digest(id);
  }

  private async read(key: string, scope: Scope, warnings: string[]) {
    const bytes = await optionalRead(this.file(scope, key));
    if (!bytes) return null;
    const base = decode(bytes, key, scope);
    if (scope === 'live' || key === LEGACY) return { current: base, valid: [], wal: null };
    const wal = await optionalRead(this.getWalPath(key));
    return { ...replay(base, wal, warnings), wal };
  }

  private async preserveLegacy() {
    const file = this.getLegacyPath();
    const bytes = await optionalRead(file);
    if (!bytes) return;
    const state = decode(bytes, LEGACY);
    const scope = state.playbackSnapshot ? 'live' : 'edit';
    const root = this.file(scope, ROOT);
    const key = await optionalRead(root) ? digest(bytes) : ROOT;
    const target = this.file(scope, key);
    const migrated = encode({ ...state, key, generation: randomUUID() });
    await writeAtomicFile(target, migrated);
    const saved = await fsp.readFile(target);
    if (digest(saved) !== digest(migrated)) throw Error('旧记录迁移回读失败');
    decode(saved, key, scope);
    await fsp.rename(file, file + '.backup.' + randomUUID());
    await syncDirectory(this.dir);
  }

  private async commitBase(state: RecordState) {
    const base = { ...state, generation: randomUUID() };
    await writeAtomicFile(this.getBasePath(state.key), encode(base));
    // 先提交新代，旧日志即使在此处因断电遗留也无法匹配新代。
    await fsp.rm(this.getWalPath(state.key), { force: true });
    return { ok: true, cursor: cursor(base) };
  }

  saveBase(project: DeckProject, lastMainSceneId: string | null, context?: RecoveryContext) {
    return this.write(async () => {
      DeckProjectSchema.parse(project);
      if (!context) await this.preserveLegacy();
      const key = await this.selectKey(project.projectId, 'edit', context);
      const old = await this.read(key, 'edit', []);
      if (old && old.current.projectId !== project.projectId) throw Error('不能替换另一项目的草稿');
      if (context && (old ? !matches(old.current, context.cursor) : context.cursor)) {
        throw Error('草稿代次已变化，已阻止迟到的全量写入');
      }
      if (old && old.current.lastMainSceneId === lastMainSceneId &&
          sameStoredValue(old.current.binding, context?.binding) &&
          sameStoredValue(old.current.project, DeckProjectSchema.parse(project))) {
        return { ok: true, cursor: cursor(old.current) };
      }
      return this.commitBase({
        format: 2, key, generation: '', seq: 0, projectId: project.projectId,
        projectRevision: project.activeRevision, project, savedAt: new Date().toISOString(),
        lastMainSceneId, binding: context?.binding,
      });
    });
  }

  saveDelta(patch: RecoveryProjectPatch, lastMainSceneId: string | null, context?: RecoveryContext) {
    return this.write(async () => {
      const key = await this.selectKey(patch.projectId, 'edit', context);
      const warnings: string[] = [];
      const old = await this.read(key, 'edit', warnings);
      if (!old || old.current.projectId !== patch.projectId) return { ok: false, needFull: true };
      const { current, valid, wal } = old;
      if (context && !matches(current, context.cursor)) throw Error('日志基线已变化，请重新读取草稿');
      const project = merge(current.project, patch);
      // 压实换名后可能仍有旧代日志。即便它触发隔离告警，重试也不能追加第二次。
      if (current.lastMainSceneId === lastMainSceneId &&
          sameStoredValue(PatchSchema.parse(current.project), PatchSchema.parse(project))) {
        return { ok: true, cursor: cursor(current) };
      }
      const savedAt = new Date().toISOString();
      const next = { ...current, seq: current.seq + 1, project, projectRevision: project.activeRevision,
        lastMainSceneId, savedAt };
      if (warnings.length && wal) {
        await writeAtomicFile(this.getWalPath(key) + '.isolated.' + randomUUID(), wal);
      }
      if (valid.length + 1 >= WAL_COMPACT_THRESHOLD) return this.commitBase(next);
      // 小日志最多 49 行，整文件换名避免失败写入污染上一条已确认记录。
      valid.push(encode({ ...cursor(next), savedAt, patch, lastMainSceneId }));
      await writeAtomicFile(this.getWalPath(key), valid.join('\n') + '\n');
      return { ok: true, cursor: cursor(next) };
    });
  }

  saveLiveSnapshot(project: DeckProject, snapshot: RecoverySnapshot, context?: RecoveryContext) {
    return this.write(async () => {
      DeckProjectSchema.parse(project);
      validateSnapshot(project, snapshot);
      const key = await this.selectKey(project.projectId, 'live', context);
      const old = await this.read(key, 'live', []);
      if (old && old.current.projectId !== project.projectId) throw Error('不能替换另一项目的现场');
      if (context && (old ? !matches(old.current, context.cursor) : context.cursor)) {
        throw Error('现场代次已变化，旧会话不可覆盖');
      }
      if (old && sameStoredValue(old.current.binding, context?.binding) &&
          sameStoredValue(old.current.playbackSnapshot, snapshot) &&
          sameStoredValue(old.current.project, DeckProjectSchema.parse(project))) {
        return { ok: true, cursor: cursor(old.current) };
      }
      const state: RecordState = {
        format: 2, key, generation: randomUUID(), seq: 0, projectId: project.projectId,
        projectRevision: project.activeRevision, project, savedAt: snapshot.savedAt,
        lastMainSceneId: snapshot.currentMainSceneId, playbackSnapshot: snapshot, binding: context?.binding,
      };
      await writeAtomicFile(this.getLiveSnapshotPath(key), encode(state));
      return { ok: true, cursor: cursor(state) };
    });
  }

  private async collect() {
    const warnings: string[] = [];
    const candidates: RecoveryCandidate[] = [];
    const children = await fsp.readdir(path.join(this.dir, 'recovery'), { withFileTypes: true })
      .catch(error => {
        if (!missing(error)) warnings.push(message(error));
        return [];
      });
    const keys = [ROOT, ...children.filter(d => d.isDirectory() && validKey.test(d.name)).map(d => d.name)];
    for (const key of keys) {
      for (const scope of ['edit', 'live'] as const) {
        try {
          const state = await this.read(key, scope, warnings);
          if (state) candidates.push(candidate(state.current));
        } catch (error) {
          warnings.push(this.file(scope, key) + '：' + message(error));
        }
      }
    }
    try {
      const legacy = await optionalRead(this.getLegacyPath());
      if (legacy) candidates.push(candidate(decode(legacy, LEGACY)));
    } catch (error) {
      warnings.push('旧记录保留未动：' + message(error));
    }
    candidates.sort((a, b) => Date.parse(b.savedAt) - Date.parse(a.savedAt));
    return { candidates, warnings: [...new Set(warnings)] };
  }

  checkRecovery(): Promise<RecoveryInfo> {
    return this.enqueue(async () => {
      const { candidates, warnings } = await this.collect();
      const liveShow = candidates.find(c => c.source === 'live') ?? null;
      const editDraft = candidates.find(c => c.source === 'edit') ?? null;
      const primary = liveShow ?? editDraft;
      return {
        available: Boolean(primary), candidates, warnings, editDraft, liveShow,
        source: primary?.source, project: primary?.project, savedAt: primary?.savedAt,
        playbackSnapshot: primary?.playbackSnapshot ?? null, lastMainSceneId: primary?.lastMainSceneId ?? null,
      };
    });
  }

  clearScope(scope: RecoveryClearScope, expected?: RecoveryCursor): Promise<void> {
    return this.enqueue(async () => {
      const { candidates } = await this.collect();
      const selected = candidates.filter(c => (scope === 'all' || scope === c.source) &&
        (!expected || (c.cursor && matches(c.cursor, expected))));
      if (expected && selected.length !== 1) throw Error('恢复项已变化，拒绝清除其他代次');
      if (!expected && scope !== 'all' && selected.length > 1) throw Error('请指定要丢弃的记录');
      for (const c of selected) {
        const { key, generation } = c.cursor!;
        const file = this.file(c.source, key);
        if (generation.length === 64) await fsp.rename(file, file + '.backup.' + randomUUID());
        else await fsp.unlink(file);
        if (c.source === 'edit' && key !== LEGACY) {
          const wal = this.getWalPath(key);
          if (generation.length === 64 && await optionalRead(wal)) {
            await fsp.rename(wal, wal + '.backup.' + randomUUID());
          } else await fsp.rm(wal, { force: true });
        }
        await syncDirectory(this.directory(key));
      }
    });
  }

  clearAll() { return this.clearScope('all'); }
}
