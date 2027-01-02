import { useEffect, useRef, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { ArrowDownToLine, RefreshCw, X } from "lucide-react";
import { notify } from "./Notifications";

export type LauncherOffer = {
  current: string;
  version: string;
  size: number;
  installed: boolean;
  notes: string;
};

type UpdateStoreState = {
  offer: LauncherOffer | null;
  open: boolean;
  checking: boolean;
  progress: number | null;
  error: string;
  lastChecked: number | null;
};

const POLL_INTERVAL_MS = 15 * 60 * 1000; // Re-check GitHub every 15 minutes
const FOCUS_THROTTLE_MS = 5 * 60 * 1000; // Re-check on focus if > 5 min old
const ERROR_RETRY_MS = 5 * 60 * 1000;

let state: UpdateStoreState = {
  offer: null,
  open: false,
  checking: false,
  progress: null,
  error: "",
  lastChecked: null,
};
let nextAllowedCheck = 0;
let inFlightCheck: Promise<LauncherOffer | null> | null = null;
let progressStop: (() => void) | undefined;
const listeners = new Set<() => void>();

function emit() {
  listeners.forEach((fn) => fn());
}
function setState(patch: Partial<UpdateStoreState>) {
  state = { ...state, ...patch };
  emit();
}
function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}
function getSnapshot() {
  return state;
}

export function useLauncherUpdateState() {
  return useSyncExternalStore(subscribe, getSnapshot);
}

export function getLauncherUpdateError() {
  return state.error;
}

export async function checkForLauncherUpdate(
  force = false
): Promise<LauncherOffer | null> {
  if (inFlightCheck) return inFlightCheck;
  if (!force && (Date.now() < nextAllowedCheck || document.hidden)) {
    return state.offer;
  }
  setState({ checking: true, ...(force ? { error: "" } : {}) });
  inFlightCheck = invoke<LauncherOffer | null>("launcher_update_check")
    .then((result) => {
      nextAllowedCheck = Date.now() + POLL_INTERVAL_MS;
      const now = Date.now();
      setState({
        offer: result,
        checking: false,
        lastChecked: now,
        error: "",
      });
      if (result) {
        notify(
          `Dragonwilds: Sync v${result.version} is ready to install in app`,
          "system",
          `launcher-update:${result.version}`,
          undefined,
          "launcher-update"
        );
      }
      return result;
    })
    .catch((e) => {
      nextAllowedCheck = Date.now() + ERROR_RETRY_MS;
      setState({
        checking: false,
        lastChecked: Date.now(),
        ...(force
          ? { error: String(e).replace(/^Configuration error:\s*/, "") }
          : {}),
      });
      return state.offer;
    })
    .finally(() => {
      inFlightCheck = null;
    });
  return inFlightCheck;
}

export function openLauncherUpdate() {
  setState({ open: true, error: "" });
}

export function closeLauncherUpdate() {
  if (state.progress !== null) return;
  setState({ open: false });
}

export async function installLauncherUpdate(busy = false) {
  const offer = state.offer;
  if (!offer || busy || state.progress !== null) return;
  setState({ progress: 0, error: "" });
  progressStop?.();
  progressStop = undefined;
  try {
    const stop = await listen<number>("launcher-update-progress", (e) => {
      setState({ progress: e.payload });
    });
    progressStop = stop;
    await invoke("launcher_update_install", { version: offer.version });
  } catch (e) {
    nextAllowedCheck = 0;
    setState({
      progress: null,
      error: String(e).replace(/^Configuration error:\s*/, ""),
    });
  } finally {
    progressStop?.();
    progressStop = undefined;
  }
}

export function LauncherUpdate({
  ready,
  busy,
}: {
  ready: boolean;
  busy: boolean;
}) {
  const { offer, open, progress, error } = useLauncherUpdateState();
  const dialog = useRef<HTMLDialogElement>(null);
  const updating = progress !== null;
  const shown = !!offer && open;

  useEffect(() => {
    if (!ready) return;
    const first = window.setTimeout(() => {
      void checkForLauncherUpdate(true);
    }, 3000);
    const timer = window.setInterval(() => {
      if (!document.hidden && !state.open && state.progress === null) {
        void checkForLauncherUpdate(false);
      }
    }, 60 * 1000);
    const onVisible = () => {
      if (
        !document.hidden &&
        state.progress === null &&
        (!state.lastChecked || Date.now() - state.lastChecked >= FOCUS_THROTTLE_MS)
      ) {
        void checkForLauncherUpdate(true);
      }
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onVisible);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onVisible);
    };
  }, [ready]);

  useEffect(() => {
    if (!shown) return;
    const node = dialog.current;
    if (node && !node.open) node.showModal();
    return () => {
      if (node?.open) node.close();
    };
  }, [shown]);

  if (!offer) return null;
  const title = "Update Sync to v" + offer.version;
  return (
    <>
      <button
        type="button"
        title={title}
        aria-label={title}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={openLauncherUpdate}
        className="inline-flex items-center gap-1 h-7 px-2 rounded-md border border-amber-300/30 bg-amber-400/10 text-xs font-medium text-amber-200 hover:bg-amber-400/20 transition-colors"
      >
        <ArrowDownToLine size={13} />
        <span className="hidden md:inline">Update v{offer.version}</span>
      </button>
      {shown &&
        createPortal(
          <dialog
            ref={dialog}
            className="sync-inbox text-xs text-zinc-200"
            aria-label="Launcher update"
            onCancel={(e) => {
              e.preventDefault();
              closeLauncherUpdate();
            }}
          >
            <div className="p-4 flex items-center gap-2 border-b border-white/10">
              <ArrowDownToLine size={16} className="text-amber-200" />
              <h2 className="font-semibold text-sm mr-auto">
                Update Dragonwilds: Sync
              </h2>
              <button
                type="button"
                aria-label="Close update"
                disabled={updating}
                data-controller-back
                className="p-1.5"
                onClick={closeLauncherUpdate}
              >
                <X size={15} />
              </button>
            </div>
            <div className="p-4 space-y-3">
              <p className="flex flex-wrap gap-2">
                <strong className="text-amber-200">
                  v{offer.current} → v{offer.version}
                </strong>
                <span className="text-zinc-400">
                  In-app update · {offer.installed ? "Installer" : "Portable"} ·{" "}
                  {(offer.size / 1048576).toFixed(1)} MB
                </span>
              </p>
              {offer.notes && (
                <p className="whitespace-pre-wrap break-words max-h-44 overflow-auto leading-5">
                  {offer.notes}
                </p>
              )}
              {updating ? (
                <div role="status">
                  <p>
                    {progress === 100
                      ? "Verifying and restarting…"
                      : "Downloading… " + progress + "%"}
                  </p>
                  <progress
                    className="w-full mt-2 accent-amber-200"
                    max={100}
                    value={progress ?? 0}
                  />
                </div>
              ) : (
                <p className="text-zinc-400 leading-5">
                  Sync downloads, SHA-256 verifies, and restarts automatically
                  without leaving the app. Dragonwilds can stay open.
                </p>
              )}
              {error && (
                <p role="alert" className="text-rose-200 break-words">
                  {error}
                </p>
              )}
              {busy && <p>Finish the current task before updating.</p>}
              <div className="flex gap-3 justify-end">
                <button
                  type="button"
                  disabled={updating}
                  onClick={closeLauncherUpdate}
                >
                  Later
                </button>
                <button
                  type="button"
                  disabled={busy || updating}
                  className="inline-flex items-center gap-2 px-3 py-2 rounded-lg bg-amber-200/10 border border-amber-200/25 text-amber-200 font-semibold disabled:opacity-50"
                  onClick={() => void installLauncherUpdate(busy)}
                >
                  <RefreshCw
                    size={13}
                    className={updating ? "animate-spin" : ""}
                  />
                  Update &amp; restart Sync
                </button>
              </div>
            </div>
          </dialog>,
          document.body
        )}
    </>
  );
}
