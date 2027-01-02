import type { GamePlatform, ProfileRecord } from "../types";

type Choice = { id: string | null; direct: boolean };
const key = (store: GamePlatform) => "sync.profile.v1." + store;

// The deployed profile is machine-wide. A storefront selection is only a UI
// preference and must never trigger a deploy, save swap or launch by itself.
export function readChoice(storage: Storage | null, store: GamePlatform): Choice {
  if (!storage) return {id: null, direct: false};
  try {
    const raw = storage.getItem(key(store));
    if (raw) {
      const parsed = JSON.parse(raw);
      return {id: typeof parsed?.id === "string" ? parsed.id : null, direct: parsed?.direct === true};
    }
    return {id: null, direct: storage.getItem("sync.asInstalled") === "yes"};
  } catch {
    return {id: null, direct: false};
  }
}

export function rememberChoice(storage: Storage | null, store: GamePlatform, profile: ProfileRecord | null, direct: boolean) {
  if (!storage) return;
  // Visiting a local dedicated server should leave the gaming profile intact.
  if (profile?.isServerProfile && (!profile.syncEndpoint || profile.storePlatform !== store)) return;
  if (!profile && !direct) return;
  try {
    storage.setItem(key(store), JSON.stringify({id: profile?.id ?? null, direct}));
    storage.removeItem("sync.asInstalled");
  } catch {
    // Private WebView sessions can disable persistent storage.
  }
}

export function chooseProfile(profiles: ProfileRecord[], store: GamePlatform, remembered: string | null) {
  const clients = profiles.filter(p => !p.isServerProfile || (p.syncEndpoint && p.storePlatform === store));
  const assigned = clients.filter(p => p.targetStores?.length ? p.targetStores.includes(store) : p.storePlatform === store);
  return clients.find(p => p.id === remembered)
    ?? assigned.find(p => p.isActive)
    ?? assigned[0]
    ?? clients.find(p => p.isActive)
    ?? clients[0]
    ?? null;
}
