import { useEffect, useState } from "react";
import { safeStorageJson, safeStorageSet } from "./storage";

export type UiViewMode = "normal" | "advanced";

export interface AdvancedSettings {
  /** Global UI density mode: "normal" keeps screens clean & uncluttered; "advanced" unlocks power-user toolbars & badges. */
  uiMode: UiViewMode;
  /** Show the Mod Author sidebar tab (FOMOD Builder, Quick Build, Save Manifest). */
  showModAuthorTools: boolean;
  /** Show "Override local version number to match online" in mod context menus & Update dialogs. */
  allowVersionOverride: boolean;
  /** Show right-click Mod Fingerprinting and save-reference fingerprint tracing controls. */
  showFingerprintTools: boolean;
  /** Show the Captures (Media) sidebar tab and capture settings. */
  showCaptures: boolean;
  /** Show the Local Share (LAN) sidebar tab and share settings. */
  showLocalShare: boolean;
}

export const DEFAULT_ADVANCED_SETTINGS: AdvancedSettings = {
  uiMode: "normal",
  showModAuthorTools: false,
  allowVersionOverride: false,
  showFingerprintTools: false,
  showCaptures: false,
  showLocalShare: false,
};

const STORAGE_KEY = "dw_advanced_settings_v1";
const EVENT_NAME = "sync-advanced-settings-changed";

function isPartialRecord(v: unknown): v is Record<string, unknown> {
  return Boolean(v && typeof v === "object" && !Array.isArray(v));
}

export function getAdvancedSettings(): AdvancedSettings {
  const raw = safeStorageJson<Record<string, unknown>>(
    STORAGE_KEY,
    {},
    isPartialRecord
  );
  const showModAuthorTools = Boolean(raw.showModAuthorTools);
  const allowVersionOverride = Boolean(raw.allowVersionOverride);
  const showFingerprintTools = Boolean(raw.showFingerprintTools);
  const showCaptures = Boolean(raw.showCaptures);
  const showLocalShare = Boolean(raw.showLocalShare);
  // Preserve existing power users who enabled advanced tools before uiMode existed
  const inferredDefault: UiViewMode =
    showModAuthorTools ||
    allowVersionOverride ||
    showFingerprintTools ||
    showCaptures ||
    showLocalShare
      ? "advanced"
      : "normal";
  const uiMode: UiViewMode =
    raw.uiMode === "advanced" || raw.uiMode === "normal"
      ? raw.uiMode
      : inferredDefault;
  return {
    uiMode,
    showModAuthorTools,
    allowVersionOverride,
    showFingerprintTools,
    showCaptures,
    showLocalShare,
  };
}

export function updateAdvancedSettings(
  patch: Partial<AdvancedSettings>
): AdvancedSettings {
  const next: AdvancedSettings = {
    ...getAdvancedSettings(),
    ...patch,
  };
  safeStorageSet(STORAGE_KEY, JSON.stringify(next));
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event(EVENT_NAME));
  }
  return next;
}

export function setUiMode(mode: UiViewMode): AdvancedSettings {
  return updateAdvancedSettings({ uiMode: mode });
}

export function setAllAdvancedSettings(enabled: boolean): AdvancedSettings {
  return updateAdvancedSettings({
    uiMode: enabled ? "advanced" : "normal",
    showModAuthorTools: enabled,
    allowVersionOverride: enabled,
    showFingerprintTools: enabled,
    showCaptures: enabled,
    showLocalShare: enabled,
  });
}

export function useAdvancedSettings(): AdvancedSettings {
  const [state, setState] = useState<AdvancedSettings>(getAdvancedSettings);

  useEffect(() => {
    const sync = () => setState(getAdvancedSettings());
    window.addEventListener(EVENT_NAME, sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener(EVENT_NAME, sync);
      window.removeEventListener("storage", sync);
    };
  }, []);

  return state;
}
