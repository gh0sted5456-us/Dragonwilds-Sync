export interface RevisionFrame<T> {
  snapshot: T;
  label: string;
  at: number;
}

export interface RevisionState<T> {
  past: RevisionFrame<T>[];
  future: RevisionFrame<T>[];
  lastTypingAt: number;
}

export function createRevisionState<T>(): RevisionState<T> {
  return {
    past: [],
    future: [],
    lastTypingAt: 0,
  };
}

export function pushRevision<T>(
  state: RevisionState<T>,
  snapshot: T,
  label: string,
  options?: {
    coalesce?: boolean;
    now?: number;
    maxEntries?: number;
    isEqual?: (a: T, b: T) => boolean;
  }
): RevisionState<T> {
  const now = options?.now ?? Date.now();
  const maxEntries = options?.maxEntries ?? 80;
  const coalesce = Boolean(options?.coalesce);
  const isEqual =
    options?.isEqual ??
    ((a: T, b: T) => JSON.stringify(a) === JSON.stringify(b));

  const last = state.past[state.past.length - 1];

  // When typing continuously within 650ms, keep the pre-burst snapshot on top
  // so Ctrl+Z undoes the whole word/phrase cleanly rather than 1 character at a time.
  if (coalesce && last && state.lastTypingAt > 0 && now - state.lastTypingAt < 650) {
    return {
      past: state.past,
      future: [],
      lastTypingAt: now,
    };
  }

  // Avoid pushing consecutive identical snapshots
  if (last && isEqual(last.snapshot, snapshot)) {
    return {
      past: state.past,
      future: [],
      lastTypingAt: coalesce ? now : 0,
    };
  }

  const nextPast = [...state.past, { snapshot, label, at: now }];
  const trimmedPast =
    nextPast.length > maxEntries
      ? nextPast.slice(nextPast.length - maxEntries)
      : nextPast;

  return {
    past: trimmedPast,
    future: [],
    lastTypingAt: coalesce ? now : 0,
  };
}

export function undoRevision<T>(
  state: RevisionState<T>,
  currentSnapshot: T,
  now = Date.now(),
  maxEntries = 80
): { state: RevisionState<T>; restored: RevisionFrame<T> | null } {
  if (state.past.length === 0) {
    return { state, restored: null };
  }
  const restored = state.past[state.past.length - 1];
  const nextPast = state.past.slice(0, -1);
  const nextFuture = [
    ...state.future,
    { snapshot: currentSnapshot, label: restored.label, at: now },
  ];
  const trimmedFuture =
    nextFuture.length > maxEntries
      ? nextFuture.slice(nextFuture.length - maxEntries)
      : nextFuture;
  return {
    state: {
      past: nextPast,
      future: trimmedFuture,
      lastTypingAt: 0,
    },
    restored,
  };
}

export function redoRevision<T>(
  state: RevisionState<T>,
  currentSnapshot: T,
  now = Date.now(),
  maxEntries = 80
): { state: RevisionState<T>; restored: RevisionFrame<T> | null } {
  if (state.future.length === 0) {
    return { state, restored: null };
  }
  const restored = state.future[state.future.length - 1];
  const nextFuture = state.future.slice(0, -1);
  const nextPast = [
    ...state.past,
    { snapshot: currentSnapshot, label: restored.label, at: now },
  ];
  const trimmedPast =
    nextPast.length > maxEntries
      ? nextPast.slice(nextPast.length - maxEntries)
      : nextPast;
  return {
    state: {
      past: trimmedPast,
      future: nextFuture,
      lastTypingAt: 0,
    },
    restored,
  };
}
