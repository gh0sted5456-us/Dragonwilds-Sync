import { useEffect, useRef, useState } from "react";
import { Image as ImageIcon, Layers } from "lucide-react";
import { api } from "../lib/tauri";
import { safeStorageGet, safeStorageSet } from "../lib/storage";

const PREF_KEY = "dw_mod_thumbnails_v1";
const PREF_EVENT = "sync-mod-thumbnails-pref";
const UPDATE_EVENT = "sync-mod-thumbnail-updated";

export interface ModThumbnailData {
  dataUrl: string;
  sourceUrl?: string | null;
  filePath: string;
  updated: boolean;
}

type CacheEntry =
  | { status: "ready"; dataUrl: string; sourceUrl?: string | null }
  | { status: "none" };

const cache = new Map<string, CacheEntry>();
const inFlight = new Map<string, Promise<CacheEntry>>();

// Limit concurrent Rust/network thumbnail fetches so enabling thumbnails on 90+ mods stays smooth.
const MAX_CONCURRENT = 4;
let activeJobs = 0;
const queue: Array<() => void> = [];

function enqueue<T>(fn: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const run = () => {
      activeJobs++;
      fn()
        .then(resolve, reject)
        .finally(() => {
          activeJobs--;
          const next = queue.shift();
          if (next) next();
        });
    };
    if (activeJobs < MAX_CONCURRENT) run();
    else queue.push(run);
  });
}

function normPathKey(modPath: string): string {
  return modPath.trim().toLowerCase().replace(/[\\/]+/g, "/");
}

function notifyUpdated(key: string) {
  window.dispatchEvent(new CustomEvent<string>(UPDATE_EVENT, { detail: key }));
}

export function getShowModThumbnails(): boolean {
  return safeStorageGet(PREF_KEY) === "1";
}

export function setShowModThumbnails(next: boolean) {
  safeStorageSet(PREF_KEY, next ? "1" : "0");
  window.dispatchEvent(new Event(PREF_EVENT));
}

export function useModThumbnails() {
  const [enabled, setEnabled] = useState<boolean>(getShowModThumbnails);

  useEffect(() => {
    const sync = () => setEnabled(getShowModThumbnails());
    window.addEventListener(PREF_EVENT, sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener(PREF_EVENT, sync);
      window.removeEventListener("storage", sync);
    };
  }, []);

  const toggle = () => setShowModThumbnails(!enabled);

  const control = (
    <button
      type="button"
      aria-pressed={enabled}
      onClick={toggle}
      title={
        enabled
          ? "Hide mod thumbnails (saved thumbnails stay cached with each mod)"
          : "Show small mod thumbnails (downloaded once and saved with each mod)"
      }
      className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-white/10 bg-black/20 px-2.5 py-1.5 text-xs text-zinc-400 hover:text-zinc-100 aria-pressed:border-amber-300/35 aria-pressed:bg-amber-200/10 aria-pressed:text-amber-200 transition-colors"
    >
      <ImageIcon size={14} aria-hidden="true" />
      <span>Thumbnails</span>
    </button>
  );

  return { enabled, toggle, setEnabled: setShowModThumbnails, control };
}

/**
 * Ensures a thumbnail is loaded (from disk first, or downloaded once and saved with the mod).
 * Automatically overwrites the saved thumbnail if `imageUrl` differs from the saved URL or `force` is true.
 */
export function ensureModThumbnail(
  modPath: string,
  project?: number | null,
  imageUrl?: string | null,
  force = false
): Promise<CacheEntry> {
  const key = normPathKey(modPath);
  if (!key) return Promise.resolve({ status: "none" });

  const cached = cache.get(key);
  const hint = imageUrl?.trim() || null;
  if (!force && cached) {
    if (
      cached.status === "ready" &&
      (!hint || !cached.sourceUrl || cached.sourceUrl === hint)
    ) {
      return Promise.resolve(cached);
    }
    if (cached.status === "none" && !project && !hint) {
      return Promise.resolve(cached);
    }
  }

  const flightKey = force ? `${key}#force` : key;
  const existingPromise = inFlight.get(flightKey);
  if (existingPromise) return existingPromise;

  const promise = enqueue(async (): Promise<CacheEntry> => {
    try {
      // 1) If not forcing and no new imageUrl hint, try fast local disk read first
      if (!force && !hint) {
        const local = await api.modThumbnailRead(modPath).catch(() => null);
        if (local?.dataUrl) {
          const entry: CacheEntry = {
            status: "ready",
            dataUrl: local.dataUrl,
            sourceUrl: local.sourceUrl,
          };
          cache.set(key, entry);
          notifyUpdated(key);
          return entry;
        }
      }

      // 2) Download once (or overwrite if URL changed / forced) and save right alongside the mod
      if (project || hint || force) {
        const synced = await api
          .modThumbnailSync(modPath, project ?? null, hint, force)
          .catch(() => null);
        if (synced?.dataUrl) {
          const entry: CacheEntry = {
            status: "ready",
            dataUrl: synced.dataUrl,
            sourceUrl: synced.sourceUrl,
          };
          cache.set(key, entry);
          notifyUpdated(key);
          return entry;
        }
      }

      const fallbackLocal = await api.modThumbnailRead(modPath).catch(() => null);
      if (fallbackLocal?.dataUrl) {
        const entry: CacheEntry = {
          status: "ready",
          dataUrl: fallbackLocal.dataUrl,
          sourceUrl: fallbackLocal.sourceUrl,
        };
        cache.set(key, entry);
        notifyUpdated(key);
        return entry;
      }

      const none: CacheEntry = { status: "none" };
      cache.set(key, none);
      notifyUpdated(key);
      return none;
    } finally {
      inFlight.delete(flightKey);
    }
  });

  inFlight.set(flightKey, promise);
  return promise;
}

export function ModThumbnail({
  modPath,
  project,
  imageUrl,
  alt,
}: {
  modPath?: string | null;
  project?: number | null;
  imageUrl?: string | null;
  alt: string;
}) {
  const key = modPath ? normPathKey(modPath) : "";
  const [entry, setEntry] = useState<CacheEntry | null>(() =>
    key ? cache.get(key) ?? null : null
  );

  useEffect(() => {
    if (!key) {
      setEntry(null);
      return;
    }
    const onUpdated = (e: Event) => {
      const detail = (e as CustomEvent<string>).detail;
      if (detail === key) {
        setEntry(cache.get(key) ?? null);
      }
    };
    window.addEventListener(UPDATE_EVENT, onUpdated);
    let live = true;
    void ensureModThumbnail(modPath!, project, imageUrl, false).then((res) => {
      if (live) setEntry(res);
    });
    return () => {
      live = false;
      window.removeEventListener(UPDATE_EVENT, onUpdated);
    };
  }, [key, modPath, project, imageUrl]);

  if (entry?.status === "ready") {
    return (
      <img
        src={entry.dataUrl}
        alt=""
        aria-hidden="true"
        title={alt}
        loading="lazy"
        decoding="async"
        className="w-10 h-6 rounded-md object-cover border border-white/10 bg-zinc-900 shrink-0 select-none"
      />
    );
  }

  return (
    <span
      aria-hidden="true"
      className="w-10 h-6 rounded-md border border-white/[0.08] bg-white/[0.03] grid place-items-center text-zinc-600 shrink-0"
    >
      <Layers size={11} />
    </span>
  );
}

/**
 * Full-bleed fainted mod banner artwork backdrop with a dark readability scrim.
 * Accepts either a direct image URL (Mod Browser / Author) or a local mod path + project ID
 * (lazy-loaded on viewport entry from the shared disk thumbnail cache).
 */
export function ModBannerBackdrop({
  directUrl,
  modPath,
  project,
  imageUrl,
  variant = "row",
  warm = false,
}: {
  directUrl?: string | null;
  modPath?: string | null;
  project?: number | null;
  imageUrl?: string | null;
  variant?: "row" | "card";
  warm?: boolean;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const key = !directUrl && modPath ? normPathKey(modPath) : "";
  const [visible, setVisible] = useState<boolean>(() =>
    Boolean(directUrl || (key && cache.has(key)))
  );
  const [entry, setEntry] = useState<CacheEntry | null>(() =>
    key ? cache.get(key) ?? null : null
  );

  useEffect(() => {
    if (directUrl || visible) return;
    const el = containerRef.current;
    if (!el || typeof IntersectionObserver === "undefined") {
      setVisible(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setVisible(true);
          observer.disconnect();
        }
      },
      { rootMargin: "240px" }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [directUrl, visible]);

  useEffect(() => {
    if (directUrl || !key || !visible) return;
    const onUpdated = (e: Event) => {
      const detail = (e as CustomEvent<string>).detail;
      if (detail === key) {
        setEntry(cache.get(key) ?? null);
      }
    };
    window.addEventListener(UPDATE_EVENT, onUpdated);
    let live = true;
    void ensureModThumbnail(modPath!, project, imageUrl, false).then((res) => {
      if (live) setEntry(res);
    });
    return () => {
      live = false;
      window.removeEventListener(UPDATE_EVENT, onUpdated);
    };
  }, [directUrl, key, modPath, project, imageUrl, visible]);

  const src = directUrl?.trim() || (entry?.status === "ready" ? entry.dataUrl : null);

  return (
    <div
      ref={containerRef}
      data-banner-bg="1"
      aria-hidden="true"
      className="pointer-events-none select-none absolute inset-0 z-0 overflow-hidden rounded-[inherit]"
    >
      {src && (
        <>
          <img
            src={src}
            alt=""
            loading="lazy"
            decoding="async"
            className={
              variant === "card"
                ? "h-full w-full object-cover object-center opacity-[0.15] group-hover:opacity-[0.25] group-hover:scale-[1.03] transition-all duration-300"
                : "h-full w-full object-cover object-center opacity-[0.17] group-hover:opacity-[0.27] group-hover:scale-[1.02] transition-all duration-300"
            }
          />
          <div
            className={
              variant === "card"
                ? "absolute inset-0 bg-gradient-to-b from-zinc-950/90 via-zinc-950/82 to-zinc-950/68"
                : warm
                  ? "absolute inset-0 bg-gradient-to-r from-zinc-950/90 via-zinc-950/76 to-amber-950/45"
                  : "absolute inset-0 bg-gradient-to-r from-zinc-950/92 via-zinc-950/78 to-zinc-950/48"
            }
          />
        </>
      )}
    </div>
  );
}
