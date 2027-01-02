import type { OutputAction, OutputInfo } from './output.js';
import type {
  DeckProject,
  SlideScene,
  SourceRevision,
  SourceUpdatePlan,
} from '@deckstage/project';
import type { PlaybackCommand, StagePlaybackState } from '@deckstage/playback';

export type WindowRole = 'studio' | 'audience' | 'presenter' | 'show-offline' | 'offline-check' | 'rehearsal' | 'rehearsal-output';

export interface ImportPptxIpcResult {
  canceled?: boolean;
  source?: SourceRevision;
  scenes?: SlideScene[];
  css?: string;
  stats?: {
    originalSize: number;
    slimSize: number;
    videoBytesSkipped: number;
    slideCount: number;
    videoCount: number;
    elapsedMs: number;
  };
  error?: string;
}

export interface PrepareSourceUpdateResult {
  canceled?: boolean;
  sourceId?: string;
  fileName?: string;
  newSource?: SourceRevision;
  newScenes?: SlideScene[];
  newCss?: string;
  plan?: SourceUpdatePlan;
  error?: string;
}

/** 写回时同时验证路径、库条目、项目及打开时的文件身份。 */
export interface ProjectBinding {
  projectId: string;
  filePath: string;
  libraryId?: string;
  identity: string;
}

export interface RecoveryCursor {
  key: string;
  generation: string;
  seq: number;
}

export interface RecoveryContext {
  key: string;
  binding?: ProjectBinding;
  cursor?: RecoveryCursor;
}

export interface RecoveryReceipt {
  ok: boolean;
  error?: string;
  needFull?: boolean;
  cursor?: RecoveryCursor;
}

export interface ProjectFileResult {
  binding?: ProjectBinding;
  canceled?: boolean;
  filePath?: string;
  project?: DeckProject;
  missingSources?: Array<{ sourceId: string; fileName: string; originalPath: string }>;
  error?: string;
}

export interface PublishResult {
  canceled?: boolean;
  outputPath?: string;
  summary?: string;
  error?: string;
}

export interface RecoveryCandidate {
  cursor?: RecoveryCursor;
  binding?: ProjectBinding;
  source: 'edit' | 'live';
  savedAt: string;
  projectId: string;
  projectName: string;
  projectRevision: number;
  lastMainSceneId: string | null;
  lastMainSceneTitle: string | null;
  slideCount: number;
  project: DeckProject;
  playbackSnapshot?: import('@deckstage/project').RecoverySnapshot | null;
}

export interface RecoveryInfo {
  candidates?: RecoveryCandidate[];
  warnings?: string[];
  available: boolean;
  editDraft?: RecoveryCandidate | null;
  liveShow?: RecoveryCandidate | null;
  source?: 'live' | 'edit';
  savedAt?: string;
  project?: DeckProject;
  lastMainSceneId?: string | null;
  playbackSnapshot?: import('@deckstage/project').RecoverySnapshot | null;
}

export interface PresentationBootstrap {
  role: WindowRole;
  project: DeckProject | null;
  state: StagePlaybackState | null;
  penTool: 'none' | 'laser' | 'pen';
  isOfflineShowMode: boolean;
  output?: OutputInfo;
  mediaWarning?: string;
  startupCheckMs?: number;
  gpuHardwareCompositing: boolean;
  preferredTheme: 'light' | 'dark';
}

export interface ProjectLibrarySourceDescriptor {
  sourceId: string;
  fileName: string;
  originalPath: string;
}

export interface ProjectLibraryEntry {
  creationToken?: string;
  commitId?: string;
  contentHash?: string;
  id: string;
  name: string;
  filePath: string;
  updatedAt: string;
  createdAt: string;
  slideCount: number;
  mainSlideCount: number;
  firstScene?: SlideScene | null;
  firstSceneCss?: string;
  coverSourcePath?: string;
  coverAssets?: Record<string, import('@deckstage/project').AssetEntry>;
  /** Independent small cover cache file path under library/covers/<id>.cover.json */
  coverCachePath?: string;
  /** Whether an independent cover asset is ready or should display an explicit placeholder */
  coverStatus?: 'ready' | 'placeholder';
  /** Recorded source PPTX descriptors for fast missing/moved detection without parsing full .deckstage */
  sourceDescriptors?: ProjectLibrarySourceDescriptor[];
  /** Live source availability status evaluated on list */
  sourceStatus?: 'ok' | 'moved' | 'missing';
  /** File names of disconnected/missing source PPTX files */
  missingSourceNames?: string[];
}

export type RecoveryProjectPatch = Omit<DeckProject, 'sources' | 'scenes' | 'sourceStyles'>;

export interface DeckStageBridge {
  getWindowBootstrap: () => Promise<PresentationBootstrap>;
  outputAction: (action: OutputAction) => Promise<void>;
  onOutputChange: (cb: (output: OutputInfo) => void) => () => void;
  onRequestEnd: (cb: () => void) => () => void;
  setThemePreference: (theme: 'light' | 'dark') => Promise<void>;
  getPathForFile: (file: File) => string;
  importPptxDialog: () => Promise<ImportPptxIpcResult>;
  importPptxPath: (filePath: string) => Promise<ImportPptxIpcResult>;
  finishSourceUpdate: (revisionId: string, confirm: boolean, retained?: SourceRevision) => Promise<{ ok: boolean; error?: string }>;
  prepareSourceUpdate: (project: DeckProject, sourceId: string) => Promise<PrepareSourceUpdateResult>;
  openProjectDialog: () => Promise<ProjectFileResult>;
  saveProject: (project: DeckProject, filePath?: string | null, binding?: ProjectBinding) => Promise<ProjectFileResult>;
  listLibraryProjects: () => Promise<ProjectLibraryEntry[]>;
  saveProjectToLibrary: (
    project: DeckProject,
    existingId?: string | null,
    binding?: ProjectBinding,
    creationKey?: string
  ) => Promise<{ binding?: ProjectBinding; entry?: ProjectLibraryEntry; error?: string }>;
  openLibraryProject: (id: string) => Promise<ProjectFileResult & { id?: string }>;
  duplicateLibraryProject: (id: string) => Promise<{ entry?: ProjectLibraryEntry; error?: string }>;
  deleteLibraryProject: (id: string) => Promise<{ ok: boolean; error?: string }>;
  onRequestClose: (cb: () => void) => () => void;
  confirmClose: (action: 'quit' | 'cancel') => Promise<void>;
  saveRecoverySnapshot: (
    project: DeckProject, lastMainSceneId: string | null, context?: RecoveryContext
  ) => Promise<RecoveryReceipt>;
  saveRecoveryDelta: (
    patch: RecoveryProjectPatch, lastMainSceneId: string | null, context?: RecoveryContext
  ) => Promise<RecoveryReceipt>;
  checkRecovery: () => Promise<RecoveryInfo>;
  clearRecovery: (scope: 'edit' | 'live', cursor: RecoveryCursor) => Promise<void>;
  optimizeVideo: (
    project: DeckProject,
    assetId: string
  ) => Promise<{ ok: boolean; optimizedPath?: string; optimizedProof?: import('@deckstage/project').AssetEntry['optimizedProof']; optimizedSha256?: string; optimizedSize?: number; optimizedQuickHash?: string; url?: string; error?: string }>;
  inspectDelivery: (project: DeckProject) => Promise<import('@deckstage/project').PreflightReport>;
  publishOfflineBundle: (project: DeckProject) => Promise<PublishResult>;
  publishLightHtml: (project: DeckProject) => Promise<PublishResult>;
  publishWebBundle: (project: DeckProject, format: 'directory'|'zip') => Promise<PublishResult>;
  startPresentation: (
    project: DeckProject,
    startSceneId?: string | null,
    restoreSnapshot?: import('@deckstage/project').RecoverySnapshot | null,
    pauseOnRestore?: boolean,
    context?: RecoveryContext,
    requestId?: string
  ) => Promise<{ ok: boolean; dualScreen: boolean }>;
  cancelPresentationStart: (requestId: string) => Promise<void>;
  onRecoveryError: (cb: (message: string) => void) => () => void;
  stopPresentation: () => Promise<RecoveryReceipt>;
  sendPlaybackCommand: (cmd: PlaybackCommand) => Promise<void>;
  reportMediaStates: (
    states: Record<string, import('@deckstage/project').MediaPlaybackRecoveryState>
  ) => void;
  setPenTool: (tool: 'none' | 'laser' | 'pen') => Promise<void>;
  onPlaybackState: (cb: (state: StagePlaybackState) => void) => () => void;
  onMediaWarning: (cb: (message: string) => void) => () => void;
  onPenToolChange: (cb: (tool: 'none' | 'laser' | 'pen') => void) => () => void;
  onImportProgress: (cb: (progress: { stage: string; pct: number }) => void) => () => void;
}
