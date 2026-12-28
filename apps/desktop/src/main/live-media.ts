import { QUICK_LIMIT } from '@deckstage/assets';
import { realpath } from 'node:fs/promises';
import type { DeckProject, SourceRevision } from '@deckstage/project';
import { fileDigest, fileStamp, sourceIssues } from './delivery.js';

// 不依赖播放器是否又发起请求。供稿已缓存、视频仍在推进时也能发现移盘或错供。
export function watchPresentationMedia(project: DeckProject, initial: ReadonlyMap<string, string>,
  offline: boolean, restore: (source: SourceRevision) => void, notify: (message: string) => void) {
  const files = Object.values(project.sources).flatMap(source => {
    const list = [{ file: source.originalPath, hash: source.packageHash, part: '', size: source.fileSize, source }];
    for (const asset of Object.values(source.assets)) {
      if (asset.optimizedFilePath) list.push({ file: asset.optimizedFilePath, hash: asset.optimizedSha256,
        part: asset.partPath, size: asset.optimizedSize ?? Infinity, source });
    }
    return list.map(item => ({ ...item, stamp: initial.get(item.file), bad: false }));
  });
  const waiting = new Set<SourceRevision>();
  let stopped = false, running = false, last = '';
  function publish() {
    const messages = [];
    for (const source of waiting) {
      const failed = files.filter(f => f.source === source && f.bad);
      if (!failed.length) continue;
      const parts = failed.some(f => !f.part) ? [] : failed.map(f => f.part);
      messages.push(...sourceIssues(project, source, parts.length ? '优化副本中断或已更换' : '供稿中断或已更换',
        parts).map(d => d.message));
    }
    const next = messages.join('\n');
    if (!stopped && last !== next) {
      last = next;
      notify(next);
    }
  }
  const stamp = (file: string) => fileStamp(file).catch(() => '');
  async function check() {
    if (running || stopped) return;
    running = true;
    try {
      const current = await Promise.all(files.map(f => stamp(f.file)));
      const changed = files.filter((f, i) => {
        if (f.stamp === current[i]) return false;
        f.stamp = current[i];
        f.bad = true;
        waiting.add(f.source);
        return true;
      });
      if (!changed.length || stopped) return;
      publish();
      // 同名、等长及能解码的替代文件均不撤警。只接受刚才已完整核验过的相同字节。
      for (const f of changed) {
        if (stopped) return;
        if (!f.stamp || !f.hash) continue;
        try {
          if (offline && await realpath(f.file) !== f.file) continue;
          if (await fileDigest(f.file) !== f.hash) continue;
          if (await stamp(f.file) === f.stamp) f.bad = false;
        } catch {
          f.stamp = '';
        }
      }
      for (const source of waiting) {
        const group = files.filter(f => f.source === source);
        if (group.some(f => f.bad)) continue;
        const fresh = await Promise.all(group.map(f => stamp(f.file)));
        if (stopped) return;
        if (group.some((f, i) => !fresh[i] || f.stamp !== fresh[i])) continue;
        try {
          restore(source);
          waiting.delete(source);
        } catch {
          for (const f of group) { f.stamp = ''; f.bad = true; }
        }
      }
      publish();
    } finally {
      running = false;
    }
  }
  // 大件首检不占用开播。整件摘要在后台复核，若期间文件被换，以新一轮变更检测为准。
  const controller = new AbortController();
  async function audit() {
    for (const f of files) {
      if (stopped) break;
      if (!f.hash || f.size <= QUICK_LIMIT) continue;
      const initialStamp = f.stamp;
      const sha = await fileDigest(f.file, undefined, controller.signal).catch(() => '');
      if (stopped || initialStamp !== f.stamp || sha === f.hash) continue;
      f.bad = true;
      waiting.add(f.source);
      publish();
    }
  }
  void audit();
  const timer = setInterval(() => void check(), 250);
  void check();
  return () => { stopped = true; controller.abort(); clearInterval(timer); };
}
