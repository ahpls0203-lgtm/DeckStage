import { z } from 'zod';
import { bindVideoCues } from './media-cues.js';
import { copyScenesForSource, upgradeLegacyMedia } from './media-instances.js';

export const SCHEMA_VERSION = 2;
export const MAX_POPUP_ITEMS_PER_GROUP = 8;

export const NormalizedPointSchema = z.object({
  x: z.number().min(0).max(1),
  y: z.number().min(0).max(1),
});
export type NormalizedPoint = z.infer<typeof NormalizedPointSchema>;

export const NormalizedRectSchema = z.object({
  x: z.number().min(0).max(1),
  y: z.number().min(0).max(1),
  width: z.number().gt(0).max(1),
  height: z.number().gt(0).max(1),
});
export type NormalizedRect = z.infer<typeof NormalizedRectSchema>;

export const PopupSurfaceSchema = z.object({
  mode: z.enum(['solid', 'frosted-glass']).default('solid'),
  tint: z.enum(['dark', 'light', 'adaptive']).default('adaptive'),
  opacity: z.number().min(0).max(0.9).default(0.45),
  blurPx: z.number().min(0).max(28).default(14),
  hairline: z.boolean().default(true),
  stripPlates: z.boolean().default(true),
  keepChartPlate: z.boolean().default(false),
  solidFallbackOnHeavyLoad: z.boolean().default(false),
});
export type PopupSurface = z.infer<typeof PopupSurfaceSchema>;

export const PopupShapeSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('rect'), radius: z.number().min(0).max(0.5).default(0) }),
  z.object({ kind: z.literal('ellipse'), lockAspect: z.boolean().default(false) }),
  z.object({ kind: z.literal('capsule') }),
  z.object({ kind: z.literal('trapezoid'), topInset: z.number().min(0).max(0.45).default(0.12) }),
  z.object({ kind: z.literal('parallelogram'), skew: z.number().min(-0.4).max(0.4).default(0.16) }),
  z.object({ kind: z.literal('chamfer'), cut: z.number().min(0).max(0.4).default(0.12) }),
  z.object({ kind: z.literal('polygon'), points: z.array(NormalizedPointSchema).min(3).max(24) }),
  z.object({ kind: z.literal('path'), d: z.string().max(4000) }),
]);
export type PopupShape = z.infer<typeof PopupShapeSchema>;

export const SlidePlateInfoSchema = z.object({
  bgLuminance: z.number().min(0).max(1),
  ink: z.enum(['light', 'dark', 'mixed']),
  hideElementIds: z.array(z.string()).default([]),
  opaquePictureIds: z.array(z.string()).default([]),
  wouldHideAll: z.boolean().default(false),
});
export type SlidePlateInfo = z.infer<typeof SlidePlateInfoSchema>;

export const FitModeSchema = z.enum(['contain', 'stretch', 'native']);
export type FitMode = z.infer<typeof FitModeSchema>;

export const BackgroundModeSchema = z.enum(['clear', 'glass']);
export type BackgroundMode = z.infer<typeof BackgroundModeSchema>;

export const LowerVideoPolicySchema = z.enum(['continue', 'pause']);
export type LowerVideoPolicy = z.infer<typeof LowerVideoPolicySchema>;

export const PlayEndModeSchema = z.enum(['hold', 'loop']);
export type PlayEndMode = z.infer<typeof PlayEndModeSchema>;

export const EnterEffectSchema = z.enum([
  'hero-zoom',
  'glass-reveal',
  'bottom-sheet',
  'side-drawer',
  'none',
]);
export type EnterEffect = z.infer<typeof EnterEffectSchema>;

export const ExitEffectSchema = z.enum([
  'hero-zoom',
  'glass-reveal',
  'fade',
  'bottom-sheet',
  'side-drawer',
  'none',
]);
export type ExitEffect = z.infer<typeof ExitEffectSchema>;

export const MainTransitionSchema = z.enum([
  'fade',
  'push',
  'cover',
  'wipe',
  'depth-zoom',
  'blur-dissolve',
  'none',
]);
export type MainTransition = z.infer<typeof MainTransitionSchema>;

export const SlideTransitionOverrideSchema = z.union([
  z.literal('inherit'),
  MainTransitionSchema,
]);
export type SlideTransitionOverride = z.infer<typeof SlideTransitionOverrideSchema>;

export const ThemeModeSchema = z.enum(['dark', 'light']);
export type ThemeMode = z.infer<typeof ThemeModeSchema>;

export const DiagnosticSeveritySchema = z.enum(['info', 'warning', 'error']);
export type DiagnosticSeverity = z.infer<typeof DiagnosticSeveritySchema>;

export const DiagnosticSchema = z.object({
  id: z.string(),
  severity: DiagnosticSeveritySchema,
  code: z.string(),
  message: z.string(),
  sourceId: z.string().optional(),
  sceneId: z.string().optional(),
  slideIndex: z.number().int().optional(),
  objectId: z.string().optional(),
  assetId: z.string().optional(),
  sourcePart: z.string().optional(),
  relationshipId: z.string().optional(),
  partPath: z.string().optional(),
  hotspotId: z.string().optional(),
  itemId: z.string().optional(),
});
export type Diagnostic = z.infer<typeof DiagnosticSchema>;

const MediaSoundSchema = z.object({ muted: z.boolean(), volume: z.number().min(0).max(1) });
const PageSoundSchema = z.record(z.string(), MediaSoundSchema.partial());
export type PageSound = z.infer<typeof PageSoundSchema>;
export const MediaSlotRefSchema = z.object({
  slotId: z.string(),
  objectId: z.string().optional(),
  layer: z.enum(['master', 'layout', 'slide']).optional(),
  creationId: z.string().optional(),
  sourceSound: MediaSoundSchema.optional(),
  soundOverrides: MediaSoundSchema.partial().optional(),
  partPath: z.string(),
  assetId: z.string(),
  kind: z.enum(['video', 'audio']),
  mimeType: z.string(),
  crc32: z.number().optional(),
  byteLength: z.number().optional(),
  durationSec: z.number().optional(),
  trimInMs: z.number().default(0),
  trimOutMs: z.number().optional(),
  loop: z.boolean().default(false),
  muted: z.boolean().default(false),
  volume: z.number().min(0).max(1).default(1),
  autoPlay: z.boolean().default(true),
  posterUrl: z.string().optional(),
  optimizedAssetId: z.string().optional(),
  codecWarning: z.string().optional(),
});
export type MediaSlotRef = z.infer<typeof MediaSlotRefSchema>;

export const SlideIdentitySchema = z.object({
  creationId: z.string().optional(),
  slideId: z.string().optional(),
  contentHash: z.string(),
  originalSlideNumber: z.number().int().min(1),
});
export type SlideIdentity = z.infer<typeof SlideIdentitySchema>;

export const SlideElementAnchorSchema = z.object({
  elementId: z.string(),
  creationId: z.string().optional(),
  name: z.string().optional(),
  textHash: z.string().optional(),
  resourceHash: z.string().optional(),
  kind: z.string().optional(),
  // 图元局部单位矩形到舞台归一化空间的仿射变换。
  transform: z.tuple([z.number(), z.number(), z.number(), z.number(), z.number(), z.number()]).optional(),
  rect: NormalizedRectSchema,
});
export type SlideElementAnchor = z.infer<typeof SlideElementAnchorSchema>;

// 关系 ID 只在所属 XML 部件内唯一。和可重建的媒体槽分开，保留原始用途与未解析声明。
const MediaReferenceSchema = z.object({
  sourcePart: z.string(), relationshipId: z.string(), objectId: z.string(),
  role: z.enum(['picture', 'poster', 'video', 'audio']),
  partPath: z.string().optional(), assetId: z.string().optional(),
});
export type MediaReference = z.infer<typeof MediaReferenceSchema>;

export const SlideSceneSchema = z.object({
  sceneId: z.string(),
  sourceId: z.string(),
  // 兼容把隐藏状态保存在页面本身的旧工程，另存与冷开都不能丢失。
  hidden: z.union([z.boolean(),z.string(),z.number()]).optional(),
  mediaReferences: z.array(MediaReferenceSchema).optional(),
  title: z.string(),
  identity: SlideIdentitySchema,
  width: z.number().positive(),
  height: z.number().positive(),
  html: z.string(),
  css: z.string().default(''),
  playerSlideData: z.unknown().optional(),
  mediaSlots: z.array(MediaSlotRefSchema).default([]),
  mediaSound: PageSoundSchema.optional(),
  fonts: z.array(z.string()).default([]),
  missingFonts: z.array(z.string()).default([]),
  elementAnchors: z.array(SlideElementAnchorSchema).default([]),
  plate: SlidePlateInfoSchema.optional(),
  transition: SlideTransitionOverrideSchema.optional(),
  clonedFromSceneId: z.string().optional(),
  thumbnailDataUrl: z.string().optional(),
  diagnostics: z.array(DiagnosticSchema).default([]),
}).transform(scene => ({ ...scene, mediaSlots: upgradeLegacyMedia(scene) }));
export type SlideScene = z.infer<typeof SlideSceneSchema>;

export const AssetEntrySchema = z.object({
  assetId: z.string(),
  partPath: z.string(),
  mimeType: z.string(),
  compressionMethod: z.number().int(),
  crc32: z.number(),
  sha256: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  uncompressedSize: z.number(),
  compressedSize: z.number(),
  localHeaderOffset: z.number(),
  dataOffset: z.number().optional(),
  cachedFilePath: z.string().optional(),
  optimizedFilePath: z.string().optional(),
  // 只有选用后才随工程保留，绑定生成时核实的原流与副本。
  optimizedProof: z.object({
    source: z.string().regex(/^[a-f0-9]{64}$/), copy: z.string().regex(/^[a-f0-9]{64}$/),
    width: z.number().int().positive(), height: z.number().int().positive(),
    audioTracks: z.number().int().nonnegative(), videoCodec: z.literal('h264'),
  }).optional(),
  optimizedSize: z.number().int().nonnegative().optional(),
  optimizedQuickHash: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  optimizedSha256: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  posterFilePath: z.string().optional(),
});
export type AssetEntry = z.infer<typeof AssetEntrySchema>;

export const SourceRevisionSchema = z.object({
  sourceId: z.string(),
  revisionId: z.string(),
  fileName: z.string(),
  originalPath: z.string(),
  role: z.enum(['primary', 'material']).optional(),
  fileSize: z.number().nonnegative(),
  packageHash: z.string().optional(),
  quickHash: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  mtimeMs: z.number().nonnegative(),
  importedAt: z.string(),
  slideCount: z.number().int().nonnegative(),
  assets: z.record(z.string(), AssetEntrySchema).default({}),
  diagnostics: z.array(DiagnosticSchema).default([]),
});
export type SourceRevision = z.infer<typeof SourceRevisionSchema>;

export const AnchorRefSchema = z.object({
  elementId: z.string(),
  creationId: z.string().optional(),
  name: z.string().optional(),
  textHash: z.string().optional(),
  resourceHash: z.string().optional(),
  kind: z.string().optional(),
  // 热区可跨出图元边界；相对图元的坐标不受整张页面的归一化范围限制。
  relativeRect: z.object({ x: z.number().finite(), y: z.number().finite(),
    width: z.number().finite().positive(), height: z.number().finite().positive() }),
});
export type AnchorRef = z.infer<typeof AnchorRefSchema>;

export const HotspotActionSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('nav-next') }),
  z.object({ type: z.literal('nav-prev') }),
  z.object({ type: z.literal('nav-home') }),
  z.object({ type: z.literal('nav-last') }),
  z.object({ type: z.literal('nav-goto'), targetSceneId: z.string() }),
  z.object({ type: z.literal('popup-group'), groupId: z.string() }),
]);
export type HotspotAction = z.infer<typeof HotspotActionSchema>;

export const HotspotSchema = z.object({
  hotspotId: z.string(),
  hostSceneId: z.string(),
  label: z.string().default(''),
  rect: NormalizedRectSchema,
  anchorMode: z.enum(['fixed', 'element']).default('fixed'),
  anchorRef: AnchorRefSchema.optional(),
  action: HotspotActionSchema,
  disabled: z.boolean().default(false),
  tombstoneReason: z.string().optional(),
  appliedToAll: z.boolean().optional(),
  autoPopupNavGroupId: z.string().optional(),
});
export type Hotspot = z.infer<typeof HotspotSchema>;

export const CueSchema = z.object({
  type: z.enum(['immediate', 'afterDelay', 'afterMediaEnd']).default('immediate'),
  base: z.enum(['group', 'prevItem']).default('group'),
  baseItemId: z.string().optional(),
  delayMs: z.number().nonnegative().default(0),
  sourceItemId: z.string().optional(),
  sourcePageId: z.string().optional(),
  sourceSceneId: z.string().optional(),
  mediaSlotId: z.string().optional(),
});
export type Cue = z.infer<typeof CueSchema>;

export const PopupPageSchema = z.object({
  pageId: z.string(),
  sceneId: z.string(),
  mediaSound: PageSoundSchema.optional(),
  label: z.string().default(''),
});
export type PopupPage = z.infer<typeof PopupPageSchema>;

export const PopupPageSwitchModeSchema = z.enum(['manual', 'auto']);
export type PopupPageSwitchMode = z.infer<typeof PopupPageSwitchModeSchema>;

export const PopupItemSchema = z.object({
  itemId: z.string(),
  sceneId: z.string().nullable(),
  label: z.string().default(''),
  pages: z.array(PopupPageSchema).optional(),
  pageSwitchMode: PopupPageSwitchModeSchema.default('manual'),
  pageIntervalMs: z.number().positive().default(5000),
  pageTransition: MainTransitionSchema.default('fade'),
  stageRect: NormalizedRectSchema,
  fitMode: FitModeSchema.default('contain'),
  backgroundMode: BackgroundModeSchema.default('clear'),
  glassIntensity: z.number().min(0).max(1).default(0.65),
  lowerVideoPolicy: LowerVideoPolicySchema.default('continue'),
  playEndMode: PlayEndModeSchema.default('hold'),
  enterEffect: EnterEffectSchema.default('hero-zoom'),
  exitEffect: ExitEffectSchema.default('hero-zoom'),
  retainAcrossPages: z.boolean().default(false),
  cue: CueSchema.default({ type: 'immediate', base: 'group', delayMs: 0 }),
  replaceItemIds: z.array(z.string()).default([]),
  surface: PopupSurfaceSchema.optional(),
  shape: PopupShapeSchema.optional(),
});
export type PopupItem = z.infer<typeof PopupItemSchema>;

/**
 * Resolve the ordered list of pages inside a single PopupItem.
 * Backward-compatible with legacy single-page PopupItems that only set `sceneId`.
 */
export function getPopupItemPages(item: Pick<PopupItem, 'itemId' | 'sceneId' | 'label' | 'pages'>): PopupPage[] {
  if (item.pages && item.pages.length > 0) {
    return item.pages;
  }
  if (item.sceneId) {
    return [{ pageId: `${item.itemId}_p1`, sceneId: item.sceneId, label: item.label || '' }];
  }
  return [];
}

export function getPopupItemSceneIds(item: Pick<PopupItem, 'itemId' | 'sceneId' | 'label' | 'pages'>): string[] {
  return getPopupItemPages(item).map((p) => p.sceneId);
}

export const PopupGroupSchema = z.object({
  groupId: z.string(),
  hotspotId: z.string(),
  name: z.string().default('弹窗组'),
  items: z.array(PopupItemSchema).max(MAX_POPUP_ITEMS_PER_GROUP),
});
export type PopupGroup = z.infer<typeof PopupGroupSchema>;

export const MediaPlaybackRecoveryStateSchema = z.object({
  currentTime: z.number().nonnegative(),
  paused: z.boolean().default(false),
  ended: z.boolean().default(false),
  muted: z.boolean().optional(),
  volume: z.number().min(0).max(1).optional(),
  trimInMs: z.number().nonnegative().optional(),
  trimOutMs: z.number().nonnegative().optional(),
  mediaRunId: z.string().optional(),
  directlyControlled: z.boolean().optional(),
});
export type MediaPlaybackRecoveryState = z.infer<typeof MediaPlaybackRecoveryStateSchema>;

// 延迟尚未结束时 elapsedMs 为负数，未启动的步骤用 null，与正在运行的零时刻区分。
export const AnimationRecoveryStateSchema = z.object({
  step: z.number().int().nonnegative(),
  elapsedMs: z.number().finite().nullable(),
  lastMainMediaAgoMs: z.number().finite().nullable(),
  doneCommands: z.array(z.string()),
  triggers: z.array(z.object({
    index: z.number().int().nonnegative(),
    step: z.number().int().nonnegative(),
    elapsedMs: z.number().finite().nullable(),
  })),
});
export type AnimationRecoveryState = z.infer<typeof AnimationRecoveryStateSchema>;

export const RecoveryItemStateSchema = z.object({
  activePageIndex: z.number().int().nonnegative(),
  mediaRunId: z.string().optional(),
  pageTransitionKey: z.number().int().nonnegative().optional(),
  zOrder: z.number().optional(),
  activePageId: z.string().optional(),
  pagePinned: z.boolean().default(false),
  pageManualTakeover: z.boolean().default(false),
  pageRemainingMs: z.number().nonnegative().default(5000),
  remainingDelayMs: z.number().nonnegative().optional(),
  delayStarted: z.boolean().optional(),
  status: z
    .enum(['waiting', 'ready-while-paused', 'entering', 'visible', 'exiting', 'replaced'])
    .optional(),
});
export type RecoveryItemState = z.infer<typeof RecoveryItemStateSchema>;

const RecoverySceneSchema = z.object({
  formatVersion: z.literal(1).optional(),
  projectId: z.string().optional(),
  instanceId: z.string().optional(),
  epoch: z.number().int().nonnegative().optional(),
  mainTransitionKey: z.number().int().nonnegative().optional(),
  mainOrder: z.array(z.string()).optional(),
  sceneFingerprints: z.record(z.string(), z.string()).optional(),
  mode: z.enum(['live', 'hold', 'black']).optional(),
  fault: z.string().optional(),
  showAudienceHotspotHints: z.boolean().optional(),
  animationStates: z.record(z.string(), AnimationRecoveryStateSchema).optional(),
  ink: z.string().optional(),
  savedAt: z.string(),
  projectRevision: z.number().int(),
  currentMainSceneId: z.string(),
  mediaStates: z.record(z.string(), MediaPlaybackRecoveryStateSchema).optional(),
  activeGroups: z.array(
    z.object({
      runtimeInstanceId: z.string(),
      groupId: z.string(),
      hotspotId: z.string(),
      hostInstanceId: z.string(),
      visibleItemIds: z.array(z.string()),
      retained: z.boolean().optional(),
      originRect: z.object({ x: z.number(), y: z.number(), width: z.number(), height: z.number() }).optional(),
      mediaTimes: z.record(z.string(), z.number()),
      pinnedItemId: z.string().nullable().optional(),
      focusedItemId: z.string().nullable().optional(),
      paused: z.boolean().optional(),
      itemStates: z.record(z.string(), RecoveryItemStateSchema).optional(),
    })
  ),
});
// 顶层永远是主线，临时查看只有一份独立进度，禁止递归返回栈。
export const RecoverySnapshotSchema = RecoverySceneSchema.extend({ reference: RecoverySceneSchema.optional() });
export type RecoverySnapshot = z.infer<typeof RecoverySnapshotSchema>;

/**
 * Unified CSS resolver shared by Desktop Stage, Presenter, Library, and Light Single-HTML exporter.
 * Supports both new deduplicated `project.sourceStyles[scene.sourceId]` and legacy per-scene `scene.css`.
 */
export function resolveSceneCss(
  scene: Pick<SlideScene, 'sourceId' | 'css'> | null | undefined,
  sourceStyles?: Record<string, string>
): string {
  if (!scene) return '';
  if (scene.css && scene.css.length > 0) return scene.css;
  return sourceStyles?.[scene.sourceId] ?? '';
}

const ProjectDataSchema = z.object({
  schemaVersion: z.number().int().default(SCHEMA_VERSION),
  projectId: z.string(),
  name: z.string(),
  activeRevision: z.number().int().default(1),
  createdAt: z.string(),
  updatedAt: z.string(),
  theme: ThemeModeSchema.default('light'),
  mainTransition: MainTransitionSchema.default('fade'),
  sources: z.record(z.string(), SourceRevisionSchema).default({}),
  sourceStyles: z.record(z.string(), z.string()).optional(),
  scenes: z.record(z.string(), SlideSceneSchema).default({}),
  mainOrder: z.array(z.string()).default([]),
  homeSceneId: z.string().nullable().default(null),
  hotspots: z.record(z.string(), HotspotSchema).default({}),
  popupGroups: z.record(z.string(), PopupGroupSchema).default({}),
  recoverySnapshot: RecoverySnapshotSchema.optional(),
});
export type DeckProject = z.infer<typeof ProjectDataSchema>;
// 增量恢复记录尚无场景，等合入完整工程后再解析视频引用。
export const RecoveryPatchSchema = ProjectDataSchema.omit({ scenes: true, sources: true, sourceStyles: true });
export const DeckProjectSchema = ProjectDataSchema.transform(project => bindVideoCues(project));

export function createEmptyProject(name = '未命名演示工程'): DeckProject {
  const now = new Date().toISOString();
  return {
    schemaVersion: SCHEMA_VERSION,
    projectId: `proj_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
    name,
    activeRevision: 1,
    createdAt: now,
    updatedAt: now,
    theme: 'light',
    mainTransition: 'fade',
    sources: {},
    scenes: {},
    mainOrder: [],
    homeSceneId: null,
    hotspots: {},
    popupGroups: {},
  };
}

export function createId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * Clone an existing slide scene into an independent editable scene and insert it into mainOrder.
 * Preserves all HTML/CSS/mediaSlots/plate/elementAnchors while giving it a fresh sceneId.
 */
export function cloneSceneToMainFlow(
  project: DeckProject,
  sourceSceneId: string,
  insertAfterSceneId?: string | null
): { project: DeckProject; clonedSceneId: string } | null {
  const source = project.scenes[sourceSceneId];
  if (!source) return null;
  const scenes = copyScenesForSource(project, source.sourceId);
  const src = scenes[sourceSceneId];
  const clonedSceneId = createId('sc');
  const clonedScene: SlideScene = {
    ...src,
    sceneId: clonedSceneId,
    clonedFromSceneId: src.sceneId,
    title: src.title.endsWith(' (副本)') ? src.title : `${src.title} (副本)`,
    identity: {
      ...src.identity,
      creationId: undefined,
      slideId: undefined,
    },
    mediaSlots: structuredClone(src.mediaSlots),
    ...(src.mediaSound ? { mediaSound: structuredClone(src.mediaSound) } : {}),
    fonts: [...src.fonts],
    missingFonts: [...src.missingFonts],
    elementAnchors: src.elementAnchors.map((a) => ({ ...a, rect: { ...a.rect } })),
    plate: src.plate
      ? {
          ...src.plate,
          hideElementIds: [...src.plate.hideElementIds],
          opaquePictureIds: [...src.plate.opaquePictureIds],
        }
      : undefined,
    mediaReferences: src.mediaReferences?.map(r => ({ ...r })),
    diagnostics: src.diagnostics.map((d, i) => ({ ...d, sceneId: clonedSceneId, id: clonedSceneId + '_diag_' + i })),
  };
  const nextOrder = [...project.mainOrder];
  const afterIdx = insertAfterSceneId ? nextOrder.indexOf(insertAfterSceneId) : -1;
  if (afterIdx >= 0) {
    nextOrder.splice(afterIdx + 1, 0, clonedSceneId);
  } else {
    nextOrder.push(clonedSceneId);
  }
  return {
    clonedSceneId,
    project: {
      ...project,
      scenes: { ...scenes, [clonedSceneId]: clonedScene },
      mainOrder: nextOrder,
      homeSceneId: project.homeSceneId ?? clonedSceneId,
      updatedAt: new Date().toISOString(),
    },
  };
}

/**
 * Count how many scenes from a given source PPT are referenced in mainOrder or bound as popups.
 */
export function getSourceReferenceSummary(
  project: DeckProject,
  sourceId: string
): {
  inMainCount: number;
  inPopupCount: number;
  inNavGotoCount: number;
  clonedCount: number;
  totalScenes: number;
} {
  const allSourceScenes = Object.values(project.scenes).filter((s) => s.sourceId === sourceId);
  const sourceSceneIds = new Set(allSourceScenes.map((s) => s.sceneId));
  const clonedCount = allSourceScenes.filter((s) => Boolean(s.clonedFromSceneId)).length;
  const originalSceneCount = allSourceScenes.length - clonedCount;
  const inMainCount = project.mainOrder.filter((id) => sourceSceneIds.has(id)).length;
  let inPopupCount = 0;
  for (const grp of Object.values(project.popupGroups)) {
    for (const it of grp.items) {
      for (const page of getPopupItemPages(it)) {
        if (sourceSceneIds.has(page.sceneId)) inPopupCount += 1;
      }
    }
  }
  let inNavGotoCount = 0;
  for (const hs of Object.values(project.hotspots)) {
    if (
      !hs.disabled &&
      !sourceSceneIds.has(hs.hostSceneId) &&
      hs.action.type === 'nav-goto' &&
      sourceSceneIds.has(hs.action.targetSceneId)
    ) {
      inNavGotoCount += 1;
    }
  }
  return {
    inMainCount,
    inPopupCount,
    inNavGotoCount,
    clonedCount,
    totalScenes: originalSceneCount,
  };
}

/**
 * Safely remove a source PPT and all of its scenes/hotspots/popup references from the project.
 */
export function removeSourceFromProject(project: DeckProject, sourceId: string): DeckProject {
  if (!project.sources[sourceId]) return project;
  const removedSceneIds = new Set(
    Object.values(project.scenes)
      .filter((s) => s.sourceId === sourceId)
      .map((s) => s.sceneId)
  );
  const nextSources = { ...project.sources };
  delete nextSources[sourceId];

  const nextScenes: Record<string, SlideScene> = {};
  for (const [id, sc] of Object.entries(project.scenes)) {
    if (!removedSceneIds.has(id)) nextScenes[id] = sc;
  }

  const nextMainOrder = project.mainOrder.filter((id) => !removedSceneIds.has(id));
  const nextHomeSceneId =
    project.homeSceneId && !removedSceneIds.has(project.homeSceneId)
      ? project.homeSceneId
      : nextMainOrder[0] ?? Object.keys(nextScenes)[0] ?? null;

  const nextHotspots: Record<string, Hotspot> = {};
  const removedGroupIds = new Set<string>();
  for (const [hid, hs] of Object.entries(project.hotspots)) {
    if (removedSceneIds.has(hs.hostSceneId)) {
      if (hs.action.type === 'popup-group') removedGroupIds.add(hs.action.groupId);
      continue;
    }
    if (hs.action.type === 'nav-goto' && removedSceneIds.has(hs.action.targetSceneId)) {
      nextHotspots[hid] = { ...hs, disabled: true, tombstoneReason: '目标页所属源 PPT 已移除' };
      continue;
    }
    nextHotspots[hid] = hs;
  }

  const nextGroups: Record<string, PopupGroup> = {};
  for (const [gid, grp] of Object.entries(project.popupGroups)) {
    if (removedGroupIds.has(gid)) continue;
    nextGroups[gid] = {
      ...grp,
      items: grp.items.map((it) => {
        const prevPages = getPopupItemPages(it);
        const pages = prevPages.filter((p) => !removedSceneIds.has(p.sceneId));
        if (prevPages.length > 0 && pages.length !== prevPages.length) {
          return {
            ...it,
            pages,
            sceneId: pages[0]?.sceneId ?? null,
            label: pages.length === 0 ? `${it.label || '窗口'} (已解绑)` : it.label,
          };
        }
        return it;
      }),
    };
  }

  return {
    ...project,
    sources: nextSources,
    scenes: nextScenes,
    mainOrder: nextMainOrder,
    homeSceneId: nextHomeSceneId,
    hotspots: nextHotspots,
    popupGroups: nextGroups,
    updatedAt: new Date().toISOString(),
  };
}

const BATCH_NAV_ACTION_TYPES = new Set(['nav-next', 'nav-prev', 'nav-home', 'nav-last']);

/**
 * Apply a navigation hotspot (nav-next, nav-prev, nav-home, nav-last) to all mainOrder pages
 * that do not already have an active hotspot of the same action type.
 * Excludes popup-bound scenes.
 */
export function applyNavHotspotToAllMain(
  project: DeckProject,
  sourceHotspotId: string
): {
  project: DeckProject;
  addedCount: number;
  skippedExistingCount: number;
  skippedPopupCount: number;
} {
  const src = project.hotspots[sourceHotspotId];
  if (!src || !BATCH_NAV_ACTION_TYPES.has(src.action.type)) {
    return { project, addedCount: 0, skippedExistingCount: 0, skippedPopupCount: 0 };
  }

  const popupBoundSceneIds = new Set<string>();
  for (const grp of Object.values(project.popupGroups)) {
    for (const it of grp.items) {
      for (const page of getPopupItemPages(it)) {
        popupBoundSceneIds.add(page.sceneId);
      }
    }
  }

  const nextHotspots: Record<string, Hotspot> = { ...project.hotspots };
  let addedCount = 0;
  let skippedExistingCount = 0;
  let skippedPopupCount = 0;

  for (const sceneId of project.mainOrder) {
    if (sceneId === src.hostSceneId) continue;
    if (popupBoundSceneIds.has(sceneId)) {
      skippedPopupCount += 1;
      continue;
    }
    const alreadyHasAction = Object.values(nextHotspots).some(
      (hs) => !hs.disabled && hs.hostSceneId === sceneId && hs.action.type === src.action.type
    );
    if (alreadyHasAction) {
      skippedExistingCount += 1;
      continue;
    }

    const hotspotId = createId('hs');
    nextHotspots[hotspotId] = {
      hotspotId,
      hostSceneId: sceneId,
      label: src.label,
      rect: { ...src.rect },
      anchorMode: 'fixed',
      action: { ...src.action },
      disabled: false,
      appliedToAll: true,
    };
    addedCount += 1;
  }

  if (addedCount === 0) {
    return { project, addedCount: 0, skippedExistingCount, skippedPopupCount };
  }

  return {
    addedCount,
    skippedExistingCount,
    skippedPopupCount,
    project: {
      ...project,
      hotspots: nextHotspots,
      updatedAt: new Date().toISOString(),
    },
  };
}

/**
 * Remove batch-applied navigation hotspots from a scene (e.g. when it becomes a popup or leaves mainOrder).
 */
export function removeBatchNavHotspotsFromScene(
  project: DeckProject,
  sceneId: string
): DeckProject {
  let changed = false;
  const nextHotspots: Record<string, Hotspot> = {};
  for (const [id, hs] of Object.entries(project.hotspots)) {
    if (hs.hostSceneId === sceneId && hs.appliedToAll) {
      changed = true;
      continue;
    }
    nextHotspots[id] = hs;
  }
  if (!changed) return project;
  return {
    ...project,
    hotspots: nextHotspots,
    updatedAt: new Date().toISOString(),
  };
}

export function popupNavRect(type: 'nav-prev' | 'nav-next') {
  return { x: type === 'nav-prev' ? 0.018 : 0.927, y: 0.9, width: 0.055, height: 0.075 };
}

/**
 * Automatically synchronize small bottom-left (nav-prev) and bottom-right (nav-next)
 * hotspots ONLY on scenes belonging to a PopupItem that has >= 2 internal pages.
 * Independent single-page popup windows do NOT get auto nav hotspots.
 */
export function syncMultiPagePopupNavHotspots(
  project: DeckProject,
  groupId: string
): DeckProject {
  const grp = project.popupGroups[groupId];
  const multiPageSceneSet = new Set<string>();
  if (grp) {
    for (const it of grp.items) {
      const pages = getPopupItemPages(it);
      if (pages.length >= 2) {
        for (const p of pages) multiPageSceneSet.add(p.sceneId);
      }
    }
  }
  const boundSceneIds = Array.from(multiPageSceneSet);
  const isMultiPage = boundSceneIds.length > 0;

  // Find fallback multi-page popup group for any scene in case ownership needs transfer
  const findFallbackOwner = (sceneId: string): string | null => {
    for (const [gid, g] of Object.entries(project.popupGroups)) {
      if (gid === groupId) continue;
      for (const it of g.items) {
        const pages = getPopupItemPages(it);
        if (pages.length >= 2 && pages.some((p) => p.sceneId === sceneId)) {
          return gid;
        }
      }
    }
    return null;
  };

  let changed = false;
  const nextHotspots: Record<string, Hotspot> = {};

  for (const [id, hs] of Object.entries(project.hotspots)) {
    if (hs.autoPopupNavGroupId === groupId) {
      if (!isMultiPage || !boundSceneIds.includes(hs.hostSceneId)) {
        const fallbackGroupId = findFallbackOwner(hs.hostSceneId);
        if (fallbackGroupId) {
          nextHotspots[id] = { ...hs, autoPopupNavGroupId: fallbackGroupId };
          changed = true;
          continue;
        }
        changed = true;
        continue;
      }
    }
    nextHotspots[id] = hs;
  }

  if (isMultiPage) {
    for (const sceneId of boundSceneIds) {
      const hasPrev = Object.values(nextHotspots).some(
        (hs) => !hs.disabled && hs.hostSceneId === sceneId && hs.action.type === 'nav-prev'
      );
      if (!hasPrev) {
        const prevId = createId('hs');
        nextHotspots[prevId] = {
          hotspotId: prevId,
          hostSceneId: sceneId,
          label: '上一页',
          rect: popupNavRect('nav-prev'),
          anchorMode: 'fixed',
          action: { type: 'nav-prev' },
          disabled: false,
          autoPopupNavGroupId: groupId,
        };
        changed = true;
      }

      const hasNext = Object.values(nextHotspots).some(
        (hs) => !hs.disabled && hs.hostSceneId === sceneId && hs.action.type === 'nav-next'
      );
      if (!hasNext) {
        const nextId = createId('hs');
        nextHotspots[nextId] = {
          hotspotId: nextId,
          hostSceneId: sceneId,
          label: '下一页',
          rect: popupNavRect('nav-next'),
          anchorMode: 'fixed',
          action: { type: 'nav-next' },
          disabled: false,
          autoPopupNavGroupId: groupId,
        };
        changed = true;
      }
    }
  }

  if (!changed) return project;
  return {
    ...project,
    hotspots: nextHotspots,
    updatedAt: new Date().toISOString(),
  };
}
