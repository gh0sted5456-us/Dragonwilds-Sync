import { useEffect, useState } from "react";
import { safeStorageJson, safeStorageSet } from "./storage";

const STORAGE_KEY = "sync.ignored.updates.v1";
export const IGNORED_UPDATES_EVENT = "sync-ignored-updates-changed";

export function readIgnoredUpdates(): string[] {
  return safeStorageJson<unknown[]>(STORAGE_KEY, [], Array.isArray).filter(
    (k): k is string => typeof k === "string"
  );
}

function writeIgnoredUpdates(next: string[]): boolean {
  const deduped = Array.from(new Set(next)).slice(-600);
  const ok = safeStorageSet(STORAGE_KEY, JSON.stringify(deduped));
  if (ok) window.dispatchEvent(new Event(IGNORED_UPDATES_EVENT));
  return ok;
}

export function buildUpdateIgnoreKey(
  modKey: string,
  providerOrProject: number | string,
  releaseId: number | string
): string {
  return JSON.stringify([modKey.toLowerCase(), providerOrProject, String(releaseId)]);
}

export function isUpdateIgnored(key: string): boolean {
  return readIgnoredUpdates().includes(key);
}

export function setUpdateIgnored(key: string, ignored: boolean): boolean {
  const current = readIgnoredUpdates();
  const next = ignored
    ? [...current, key]
    : current.filter((item) => item !== key);
  return writeIgnoredUpdates(next);
}

export function clearIgnoredUpdates(keys?: string[]): boolean {
  if (!keys) return writeIgnoredUpdates([]);
  const drop = new Set(keys);
  return writeIgnoredUpdates(readIgnoredUpdates().filter((k) => !drop.has(k)));
}

export function useIgnoredUpdates() {
  const [keys, setKeys] = useState<string[]>(readIgnoredUpdates);
  useEffect(() => {
    const sync = () => setKeys(readIgnoredUpdates());
    window.addEventListener(IGNORED_UPDATES_EVENT, sync);
    return () => window.removeEventListener(IGNORED_UPDATES_EVENT, sync);
  }, []);
  return {
    keys,
    isIgnored: (key: string) => keys.includes(key),
    setIgnored: (key: string, ignored: boolean) => setUpdateIgnored(key, ignored),
    clear: (subset?: string[]) => clearIgnoredUpdates(subset),
  };
}
