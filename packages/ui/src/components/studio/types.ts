import type { NormalizedRect } from '@deckstage/project';

export type ToolMode =
  | { kind: 'idle' }
  | { kind: 'pick-anchor'; hotspotId: string }
  | {
      kind: 'draw-trigger';
      actionType: 'popup-group' | 'nav-next' | 'nav-prev' | 'nav-home' | 'nav-last' | 'nav-goto';
    }
  | {
      kind: 'confirm-trigger';
      actionType: 'popup-group' | 'nav-next' | 'nav-prev' | 'nav-home' | 'nav-last' | 'nav-goto';
      rect: NormalizedRect;
    }
  | { kind: 'draw-display'; hotspotId: string; groupId: string }
  | { kind: 'confirm-display'; hotspotId: string; groupId: string; rect: NormalizedRect };

export interface PickingSlideState {
  groupId: string;
  itemId: string;
  keepInMainFlow: boolean;
  mode?: 'replace-item' | 'add-page' | 'replace-page';
  pageId?: string;
  batch?: { ids: string[]; anchor?: { tab: string; id: string } };
}

export interface BatchNavFeedback {
  hotspotId: string;
  text: string;
  isZero: boolean;
}

export interface BreadcrumbEntry {
  sceneId: string;
  label: string;
}

export interface WorkbenchUiState {
  activeSceneId: string | null;
  selectedHotspotId: string | null;
  selectedItemId: string | null;
  tool: ToolMode;
  pickingSlideForItem: PickingSlideState | null;
  previewPageIndexByItem: Record<string, number>;
  batchNavFeedback: BatchNavFeedback | null;
  timelineOpen: boolean;
  expandedScenes: Record<string, boolean>;
  leftTab: 'main' | string;
  searchQuery: string;
  breadcrumbStack: BreadcrumbEntry[];
  confirmRemoveSourceId: string | null;
  editingVerticesItemId: string | null;
  materialPreview: boolean;
  showSafeArea: boolean;
  pendingInsertSceneId: string | null;
  gapPickerIndex: number | null;
}

export const SERIES_COLORS = [
  'var(--series-1)',
  'var(--series-2)',
  'var(--series-3)',
  'var(--series-4)',
  'var(--series-5)',
  'var(--series-6)',
  'var(--series-7)',
  'var(--series-8)',
] as const;

export const CIRCLED_NUMS = ['①', '②', '③', '④', '⑤', '⑥', '⑦', '⑧'] as const;
