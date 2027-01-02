import { useSyncExternalStore } from "react";

export interface ActiveModDraftContext {
  modKey: string;
  modName: string;
  nexusModId?: number | null;
  curseforgeProjectId?: number | null;
  status: string;
  version: string;
  nexusSummary: string;
  nexusBbcode: string;
  cfHtml: string;
  nexusGalleryCount: number;
  cfGalleryCount: number;
  parityScorePct: number;
}

export interface ModPageAiPatch {
  id: number;
  modKey?: string;
  target: "nexus_bbcode" | "cf_html" | "nexus_summary";
  content: string;
}

interface BridgeState {
  activeDraft: ActiveModDraftContext | null;
  pendingPatch: ModPageAiPatch | null;
}

let state: BridgeState = {
  activeDraft: null,
  pendingPatch: null,
};
let patchSeq = 0;
const listeners = new Set<() => void>();

function emit() {
  listeners.forEach((fn) => fn());
}

export function publishActiveModDraft(ctx: ActiveModDraftContext | null) {
  state = { ...state, activeDraft: ctx };
  emit();
}

export function requestModPageAiPatch(
  target: ModPageAiPatch["target"],
  content: string,
  modKey?: string
) {
  state = {
    ...state,
    pendingPatch: {
      id: ++patchSeq,
      modKey: modKey ?? state.activeDraft?.modKey,
      target,
      content,
    },
  };
  emit();
}

export function consumeModPageAiPatch(id: number) {
  if (state.pendingPatch?.id === id) {
    state = { ...state, pendingPatch: null };
    emit();
  }
}

export function useAuthorAiBridge() {
  return useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    () => state
  );
}
