import type { DeckProject } from './schema.js';

export interface HistoryEntry {
  label: string;
  timestamp: number;
  project: DeckProject;
}

export interface HistoryState {
  past: HistoryEntry[];
  present: DeckProject;
  future: HistoryEntry[];
  maxEntries: number;
}

export function createHistory(initial: DeckProject, maxEntries = 80): HistoryState {
  return {
    past: [],
    present: initial,
    future: [],
    maxEntries,
  };
}

export function commitHistory(
  state: HistoryState,
  nextProject: DeckProject,
  label: string
): HistoryState {
  const bumped: DeckProject = {
    ...nextProject,
    activeRevision: state.present.activeRevision + 1,
    updatedAt: new Date().toISOString(),
  };
  const past = [
    ...state.past,
    { label, timestamp: Date.now(), project: state.present },
  ].slice(-state.maxEntries);

  return {
    ...state,
    past,
    present: bumped,
    future: [],
  };
}

export function undoHistory(state: HistoryState): HistoryState {
  if (state.past.length === 0) return state;
  const previous = state.past[state.past.length - 1];
  return {
    ...state,
    past: state.past.slice(0, -1),
    present: previous.project,
    future: [
      { label: previous.label, timestamp: Date.now(), project: state.present },
      ...state.future,
    ].slice(0, state.maxEntries),
  };
}

export function redoHistory(state: HistoryState): HistoryState {
  if (state.future.length === 0) return state;
  const next = state.future[0];
  return {
    ...state,
    past: [
      ...state.past,
      { label: next.label, timestamp: Date.now(), project: state.present },
    ].slice(-state.maxEntries),
    present: next.project,
    future: state.future.slice(1),
  };
}
