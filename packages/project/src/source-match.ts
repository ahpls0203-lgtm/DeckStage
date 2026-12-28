import type { DeckProject, SlideScene } from './schema.js';
import { mediaKey, sceneFingerprint, sceneReferences } from './scene-assets.js';

export interface SlideMatchResult {
  oldSceneId: string;
  newSlideIndex: number | null;
  confidence: 'exact-creationId' | 'exact-slideId' | 'content-hash' | 'ambiguous' | 'deleted' | 'manual';
  candidateIndices: number[];
  moved?: boolean;
  modified?: boolean;
}

type Key = 'creationId' | 'slideId' | 'contentHash' | 'visual' | 'artwork';

function features(scene: SlideScene) {
  const refs = sceneReferences(scene);
  const tokens = new Set([
    ...refs.filter(r => r.assetId).map(r => 'media:' + r.objectId + ':' + mediaKey(r.assetId)),
    ...scene.elementAnchors.flatMap(a => [
      a.creationId && 'creation:' + a.creationId,
      a.textHash && 'text:' + a.elementId + ':' + a.textHash,
      a.resourceHash && 'resource:' + a.elementId + ':' + a.resourceHash,
    ].filter((s): s is string => !!s)),
  ]);
  const { contentHash, creationId, slideId } = scene.identity;
  const substantive = refs.length || scene.elementAnchors.length || contentHash.length >= 64;
  const artwork = [...tokens].filter(t => t.startsWith('media:')).sort().join('|');
  return { scene, tokens, refs, artwork, creationId: creationId && !/^0+$/.test(creationId) ? creationId : '',
    slideId: slideId || '', contentHash, visual: substantive ? sceneFingerprint(scene) : '' };
}

type Row = ReturnType<typeof features>;
function index(rows: Row[], key: Key) {
  const map = new Map<string, number[]>();
  rows.forEach((row, i) => {
    if (!row[key]) return;
    const bucket = map.get(row[key]) ?? [];
    bucket.push(i);
    map.set(row[key], bucket);
  });
  return map;
}

// 旧版多次误追加时，只有当同一图元、原流与几何完全一致，且仅一代有完整索引，才保留其余为独立副本。
function splitLegacy(project: DeckProject, sourceId: string, rows: Row[]) {
  const source = project.sources[sourceId];
  const copies: Record<string, string> = {};
  if (!source || rows.length <= source.slideCount) return copies;
  for (const group of index(rows, 'visual').values()) {
    if (group.length < 2) continue;
    const current = group.filter(i => rows[i].refs.length && rows[i].refs.every(r => source.assets[r.assetId]));
    if (current.length !== 1) continue;
    const origin = rows[current[0]].scene;
    for (const i of group) {
      const { scene, refs } = rows[i];
      if (!scene.identity.slideId && !scene.identity.creationId && refs.length &&
          refs.every(r => r.assetId.startsWith(sourceId + '__') && !source.assets[r.assetId])) {
        copies[scene.sceneId] = origin.sceneId;
      }
    }
  }
  return rows.length - Object.keys(copies).length === source.slideCount ? copies : {};
}

export function matchSource(project: DeckProject, sourceId: string, incoming: SlideScene[],
  choices: Record<string, number | 'keep'>) {
  const originals = Object.values(project.scenes)
    .filter(s => s.sourceId === sourceId && !s.clonedFromSceneId).map(features);
  const copies = splitLegacy(project, sourceId, originals);
  const old = originals.filter(o => !copies[o.scene.sceneId]);
  const next = incoming.map(features);
  const keys: Key[] = ['creationId', 'slideId', 'visual', 'contentHash', 'artwork'];
  const maps = new Map(keys.map(key => [key, { left: index(old, key), right: index(next, key) }]));
  const candidates = (i: number, key: Key) => maps.get(key)!.right.get(old[i][key]) ?? [];
  const unique = (i: number, key: Key) => {
    const hits = candidates(i, key);
    return hits.length === 1 && maps.get(key)!.left.get(old[i][key])?.length === 1 ? hits[0] : undefined;
  };
  const matches = new Map<number, SlideMatchResult>();
  const claimed = new Set<number>();
  function assign(i: number, j: number | null, confidence: SlideMatchResult['confidence'], options: number[] = []) {
    const scene = old[i].scene;
    const fresh = j === null ? null : incoming[j];
    if (j !== null) {
      if (!fresh || claimed.has(j)) throw Error('同一张新版页面只能绑定一次。');
      claimed.add(j);
    }
    matches.set(i, {
      oldSceneId: scene.sceneId, newSlideIndex: j, confidence, candidateIndices: j === null ? options : [j],
      moved: !!fresh && scene.identity.originalSlideNumber !== fresh.identity.originalSlideNumber,
      modified: !!fresh && ((!/^[0-9a-f]{16}$/i.test(scene.identity.contentHash) && scene.identity.contentHash !== fresh.identity.contentHash) ||
        (j !== null && old[i].visual !== next[j].visual)),
    });
  }
  function sameContent(i: number, j: number) {
    const a = old[i], b = next[j];
    // 旧版短文本摘要只作候选，不能把空白签名或相同标题当成独立证据。
    return !!(a.visual && a.visual === b.visual) || (!!a.contentHash && a.contentHash === b.contentHash &&
      !/^[0-9a-f]{16}$/i.test(a.contentHash));
  }
  function shared(i: number, j: number) {
    return unique(i, 'artwork') === j ||
      (lineage && [...old[i].tokens].some(t => next[j].tokens.has(t) && t.startsWith('creation:')));
  }
  const strong = old.map((_, i) => {
    const v = unique(i, 'visual'), h = unique(i, 'contentHash');
    return v ?? (h !== undefined && sameContent(i, h) ? h : undefined);
  });
  const lineage = strong.some(j => j !== undefined);
  const evidence = (i: number, j: number) => {
    if (strong[i] !== undefined && strong[i] !== j) return false;
    return sameContent(i, j) || shared(i, j);
  };
  // 双侧唯一性在完整谱系上判定，先占一个位置不会使另一个重复 ID 变得可信。
  for (const key of keys) {
    old.forEach((_, i) => {
      if (matches.has(i)) return;
      const j = unique(i, key);
      if (j === undefined || claimed.has(j)) return;
      if (key === 'creationId' || key === 'slideId') {
        if (!evidence(i, j)) return;
        if (key === 'slideId' && old[i].creationId && next[j].creationId &&
          old[i].creationId !== next[j].creationId) return;
      } else if (key === 'artwork') {
        // 仅无 ID 老稿以完整、双向唯一的图元原流组找回移动后的图片页。
        if (old[i].creationId || old[i].slideId || strong[i] !== undefined) return;
      } else if (!sameContent(i, j)) return;
      assign(i, j, key === 'creationId' ? 'exact-creationId' : key === 'slideId' ? 'exact-slideId' : 'content-hash');
    });
  }
  // 无标识的旧稿可用两个已经独立确认的相邻页消歧；不能仅凭当前工程的手排顺序猜。
  const neighbors = old.map((_, i) => i).sort((a, b) =>
    old[a].scene.identity.originalSlideNumber - old[b].scene.identity.originalSlideNumber);
  neighbors.forEach((i, k) => {
    if (matches.has(i)) return;
    const left = matches.get(neighbors[k - 1])?.newSlideIndex;
    const right = matches.get(neighbors[k + 1])?.newSlideIndex;
    if (left == null || right !== left + 2 || claimed.has(left + 1)) return;
    const j = left + 1;
    if (!old[i].creationId && !old[i].slideId && sameContent(i, j) && old[i].tokens.size > 0 &&
        old.filter((_, n) => !matches.has(n) && sameContent(n, j)).length === 1) assign(i, j, 'content-hash');
  });

  const pending = new Map<number, number[]>();
  old.forEach((_, i) => {
    if (matches.has(i)) return;
    const options = new Set(keys.flatMap(key => candidates(i, key)).filter(j => !claimed.has(j)));
    next.forEach((_, j) => { if (!claimed.has(j) && shared(i, j)) options.add(j); });
    pending.set(i, [...options]);
  });
  const unknown = !matches.size && ![...pending.values()].some(v => v.length);
  for (const [i, options] of pending) {
    const choice = choices[old[i].scene.sceneId];
    if (choice !== undefined) {
      if (choice !== 'keep' && !unknown && !options.includes(choice)) throw Error('请选择本页的候选页面。');
      assign(i, choice === 'keep' ? null : choice, choice === 'keep' ? 'deleted' : 'manual');
    } else if (unknown || options.length) {
      assign(i, null, 'ambiguous', unknown ? next.map((_, j) => j) : options);
    } else assign(i, null, 'deleted');
  }
  const slideMatches = old.map((_, i) => matches.get(i)!);
  const reserved = new Set(slideMatches.flatMap(m => m.candidateIndices));
  const addedSlideIndices = next.map((_, j) => j).filter(j => !reserved.has(j));
  return { copies, slideMatches, addedSlideIndices };
}
