import type { DeckProject } from '@deckstage/project';
import type { OutputDisplay } from './output.js';
import type { TrialRoute } from './rehearsal-plan.js';

export type RehearsalRole = 'rehearsal' | 'rehearsal-output';
export type TrialMode = 'idle' | 'pattern' | 'pen' | 'sound' | 'load';
export type TrialTask = Extract<TrialMode, 'sound' | 'load'>;
export type CheckStatus = '未测' | '通过' | '提醒' | '阻断';
export interface TrackSample {
  index: number;
  firstFrameMs?: number;
  frames?: number;
  dropped?: number;
  progressed: boolean;
  audible: boolean;
  muted: boolean;
  volume: number;
  error?: string;
}
export interface TrialSample {
  elapsedMs: number;
  reached: boolean;
  windows: number;
  tracks: TrackSample[];
  closed?: boolean;
  cut?: boolean;
  error?: string;
}
export interface TrialCatalog {
  routes: TrialRoute[];
  errors: string[];
  warnings: string[];
  fontCheck: boolean;
}
export interface TrialFrame {
  serial: number;
  epoch: number;
  mode: TrialMode;
  penPage: number;
  control?: 'close' | 'cut';
}
export interface TrialConsole extends TrialFrame {
  role: 'rehearsal';
  theme: DeckProject['theme'];
  offline: boolean;
  displays: OutputDisplay[];
  target: number;
  dual: boolean;
  verified: boolean;
  painted: boolean;
  permission: number;
  check: 'checking' | 'blocked' | 'ready';
  catalogVersion: number;
  audioVersion: number;
  routeId?: string;
  latest?: TrialSample;
  sampleKey?: string;
  notice?: string;
  closeRequested?: number;
}
export type TrialView = TrialConsole | (TrialFrame & { role: 'rehearsal-output' });
export interface TrialMaterial {
  project: DeckProject;
  route: TrialRoute;
  gpu: boolean;
}
export type TrialAction =
  | { type: 'identify'; display: number }
  | { type: 'confirm' | 'pen' | 'stop' | 'exit' | 'retry' | 'device' | 'painted' | 'close' | 'cut' }
  | { type: 'page'; page: number }
  | { type: 'play'; task: TrialTask; route: string; acceptFonts: boolean }
  | { type: 'report'; sample: TrialSample };

export interface RehearsalBridge {
  open(project: DeckProject, filePath?: string | null): Promise<void>;
  read(): Promise<TrialView>;
  watch(fn: (view: TrialView) => void): () => void;
  act(epoch: number, action: TrialAction): Promise<void>;
  catalog(permission: number): Promise<TrialCatalog | null>;
  material(epoch: number): Promise<TrialMaterial | null>;
}

declare global {
  interface Window { deckstageRehearsal: RehearsalBridge }
}
