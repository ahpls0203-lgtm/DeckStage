import { useRef, useSyncExternalStore } from 'react';
import type { NormalizedRect } from '@deckstage/project';
import type { WorkbenchUiState } from './types.js';

export type WorkbenchListener = () => void;

export interface TransientDragSession {
  target: 'hotspot' | 'display' | 'confirm-display';
  id: string;
  groupId?: string;
  mode: 'move' | 'resize';
  startRect: NormalizedRect;
  currentRect: NormalizedRect;
  frameCount: number;
}

/**
 * Lightweight fine-grained subscription store for StudioWorkbench.
 *
 * Isolates the 4 primary workbench panels (LeftRail, StageCanvas, Inspector, TimelineBar)
 * so changes in stage tool state, timeline collapse, material preview, or transient drag
 * frames never trigger unrelated re-renders or DOM reflows in the left thumbnail rail.
 */
export class WorkbenchStore {
  private state: WorkbenchUiState;
  private listeners = new Set<WorkbenchListener>();
  private transientDrag: TransientDragSession | null = null;

  constructor(initialSceneId: string | null) {
    this.state = {
      activeSceneId: initialSceneId,
      selectedHotspotId: null,
      selectedItemId: null,
      tool: { kind: 'idle' },
      pickingSlideForItem: null,
      previewPageIndexByItem: {},
      batchNavFeedback: null,
      timelineOpen: true,
      expandedScenes: {},
      leftTab: 'main',
      searchQuery: '',
      breadcrumbStack: [],
      confirmRemoveSourceId: null,
      editingVerticesItemId: null,
      materialPreview: true,
      showSafeArea: false,
      pendingInsertSceneId: null,
      gapPickerIndex: null,
    };
  }

  getState = (): WorkbenchUiState => this.state;

  subscribe = (listener: WorkbenchListener): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  setState(patch: Partial<WorkbenchUiState> | ((prev: WorkbenchUiState) => Partial<WorkbenchUiState>)): void {
    const partial = typeof patch === 'function' ? patch(this.state) : patch;
    let changed = false;
    for (const key of Object.keys(partial) as Array<keyof WorkbenchUiState>) {
      if (!Object.is(this.state[key], partial[key])) {
        changed = true;
        break;
      }
    }
    if (!changed) return;
    this.state = { ...this.state, ...partial };
    for (const l of this.listeners) {
      l();
    }
  }

  /**
   * Begin a high-frequency drag/resize session without notifying React subscribers.
   * DOM updates during pointermove use direct GPU `translate3d` / width+height writes.
   */
  beginTransientDrag(
    target: TransientDragSession['target'],
    id: string,
    mode: TransientDragSession['mode'],
    startRect: NormalizedRect,
    groupId?: string
  ): void {
    this.transientDrag = {
      target,
      id,
      groupId,
      mode,
      startRect,
      currentRect: startRect,
      frameCount: 0,
    };
  }

  /**
   * Record a high-frequency drag frame locally (ZERO store notifications, ZERO React re-renders).
   */
  updateTransientDragFrame(nextRect: NormalizedRect): TransientDragSession | null {
    if (!this.transientDrag) return null;
    this.transientDrag.currentRect = nextRect;
    this.transientDrag.frameCount += 1;
    return this.transientDrag;
  }

  getTransientDrag(): TransientDragSession | null {
    return this.transientDrag;
  }

  /**
   * Finish drag session and return final rect so caller commits a SINGLE history entry.
   */
  finishTransientDrag(): TransientDragSession | null {
    const finished = this.transientDrag;
    this.transientDrag = null;
    return finished;
  }

  cancelTransientDrag(): void {
    this.transientDrag = null;
  }
}

export function shallowEqualSlice<T extends Record<string, unknown>>(a: T, b: T): boolean {
  if (Object.is(a, b)) return true;
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  for (const k of keysA) {
    if (!Object.is(a[k], b[k])) return false;
  }
  return true;
}

/**
 * Subscribe to a derived slice of WorkbenchStore with custom equality so components
 * only re-render when their subscribed fields actually change.
 */
export function useWorkbenchSelector<T>(
  store: WorkbenchStore,
  selector: (state: WorkbenchUiState) => T,
  isEqual: (a: T, b: T) => boolean = Object.is
): T {
  const lastSliceRef = useRef<T | null>(null);
  const hasRef = useRef(false);

  const getSnapshot = () => {
    const next = selector(store.getState());
    if (hasRef.current && lastSliceRef.current !== null && isEqual(lastSliceRef.current, next)) {
      return lastSliceRef.current;
    }
    lastSliceRef.current = next;
    hasRef.current = true;
    return next;
  };

  return useSyncExternalStore(store.subscribe, getSnapshot, getSnapshot);
}
