import { useCallback, useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import QRCode from "qrcode";
import {
  Check,
  Copy,
  ExternalLink,
  FileArchive,
  FolderOpen,
  KeyRound,
  Link2,
  Loader2,
  Power,
  QrCode,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  Trash2,
  Wifi,
} from "lucide-react";
import { api, formatBytes } from "../lib/tauri";
import { openLink } from "../lib/providerLinks";
import type { MobileBridgeStatus, MobileInboxItem } from "../types";

interface MobileCompanionPanelProps {
  onInstallFile?: (path: string) => void;
  onNotify?: (msg: string) => void;
}

export function MobileCompanionPanel({
  onInstallFile,
  onNotify,
}: MobileCompanionPanelProps) {
  const [status, setStatus] = useState<MobileBridgeStatus | null>(null);
  const [inbox, setInbox] = useState<MobileInboxItem[]>([]);
  const [portInput, setPortInput] = useState("47892");
  const [selectedHost, setSelectedHost] = useState("");
  const [allowKeySync, setAllowKeySync] = useState(true);
  const [qrSvg, setQrSvg] = useState<string>("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState("");

  const refresh = useCallback(async () => {
    try {
      const [st, items] = await Promise.all([
        api.mobileBridgeStatus(),
        api.mobileBridgeListInbox().catch(() => []),
      ]);
      setStatus(st);
      setInbox(items);
      setPortInput(String(st.port));
      if (!selectedHost && st.endpoints.length > 0) {
        setSelectedHost(st.endpoints[0].url);
      }
    } catch (e) {
      setError(String(e));
    }
  }, [selectedHost]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let disposed = false;
    listen("mobile-bridge-changed", () => {
      if (!disposed) void refresh();
    })
      .then((fn) => {
        if (disposed) fn();
        else unlisten = fn;
      })
      .catch(() => {});
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [refresh]);

  // Render crisp SVG QR code whenever active pairing URL changes
  useEffect(() => {
    const url = status?.activePairing?.pairingUrl;
    if (!url) {
      setQrSvg("");
      return;
    }
    let live = true;
    QRCode.toString(url, {
      type: "svg",
      width: 210,
      margin: 2,
      color: { dark: "#090a10", light: "#ffffff" },
    })
      .then((svg) => {
        if (live) setQrSvg(svg);
      })
      .catch(() => {
        if (live) setQrSvg("");
      });
    return () => {
      live = false;
    };
  }, [status?.activePairing?.pairingUrl]);

  const flashCopy = (k: string, text: string) => {
    void navigator.clipboard.writeText(text);
    setCopied(k);
    window.setTimeout(() => setCopied((p) => (p === k ? "" : p)), 1800);
  };

  async function toggleBridge() {
    setBusy(true);
    setError("");
    try {
      const next = status?.running
        ? await api.mobileBridgeStop()
        : await api.mobileBridgeStart(Number(portInput) || 47892);
      setStatus(next);
      if (next.endpoints.length > 0) setSelectedHost(next.endpoints[0].url);
      onNotify?.(
        next.running
          ? `Mobile Companion Bridge started on port ${next.port}.`
          : "Mobile Companion Bridge stopped."
      );
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  async function generatePairing() {
    setBusy(true);
    setError("");
    try {
      const next = await api.mobileBridgeCreatePairing(
        allowKeySync,
        selectedHost || null
      );
      setStatus(next);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  async function revokeDevice(deviceId: string) {
    setBusy(true);
    setError("");
    try {
      const next = await api.mobileBridgeRevokeDevice(deviceId);
      setStatus(next);
      onNotify?.("Phone unpaired and token revoked.");
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4 text-xs text-zinc-200">
      {/* Bridge Header & Toggle */}
      <section className="rounded-xl border border-white/10 bg-zinc-900/70 p-4 space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <div
              className={`w-10 h-10 rounded-xl border flex items-center justify-center shrink-0 ${
                status?.running
                  ? "border-emerald-400/35 bg-emerald-500/10 text-emerald-300"
                  : "border-white/10 bg-white/[.04] text-zinc-400"
              }`}
            >
              <Smartphone size={18} />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-sm font-semibold text-zinc-100">
                  Android &amp; Phone Companion Bridge
                </h3>
                <span
                  className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[10.5px] font-medium border ${
                    status?.running
                      ? "border-emerald-400/30 bg-emerald-500/10 text-emerald-200"
                      : "border-white/10 bg-white/[.04] text-zinc-400"
                  }`}
                >
                  <span
                    className={`w-1.5 h-1.5 rounded-full ${
                      status?.running ? "bg-emerald-400" : "bg-zinc-500"
                    }`}
                  />
                  {status?.running ? `Listening · :${status.port}` : "Stopped"}
                </span>
              </div>
              <p className="text-[11px] text-zinc-400 mt-1 leading-relaxed max-w-xl">
                Pair your Android phone over Wi-Fi or Tailscale to copy API keys securely, push downloaded mod archives (<code>.zip</code>/<code>.7z</code>/<code>.rar</code>) &amp; links straight to this PC, view your load order, and reply to Nexus Bug Reports &amp; GitHub Issues.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <input
              aria-label="Mobile bridge port"
              type="number"
              min={1024}
              max={65535}
              disabled={busy || status?.running}
              value={portInput}
              onChange={(e) => setPortInput(e.target.value)}
              className="w-20 rounded-lg border border-white/10 bg-black/40 px-2.5 py-1.5 text-xs text-zinc-100 font-mono disabled:opacity-50"
            />
            <button
              type="button"
              disabled={busy}
              onClick={() => void toggleBridge()}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 font-semibold border transition-colors disabled:opacity-45 ${
                status?.running
                  ? "border-rose-400/35 bg-rose-500/15 hover:bg-rose-500/25 text-rose-200"
                  : "border-amber-300/35 bg-amber-400 hover:bg-amber-300 text-zinc-950"
              }`}
            >
              {busy ? <Loader2 size={13} className="animate-spin" /> : <Power size={13} />}
              {status?.running ? "Stop Bridge" : "Start Bridge"}
            </button>
          </div>
        </div>

        {error && (
          <p role="alert" className="text-rose-300 text-[11px]">
            {error}
          </p>
        )}

        {/* Network Endpoint Selector + QR Pairing */}
        {status?.running && (
          <div className="grid md:grid-cols-[1fr_230px] gap-4 pt-3 border-t border-white/[.08]">
            <div className="space-y-3">
              <div className="space-y-1.5">
                <label className="text-[11px] text-zinc-400 flex items-center gap-1.5">
                  <Wifi size={12} className="text-amber-300" />
                  Address for QR Code (Wi-Fi LAN or Tailscale Remote)
                </label>
                <select
                  value={selectedHost}
                  onChange={(e) => setSelectedHost(e.target.value)}
                  className="w-full rounded-lg border border-white/10 bg-black/45 px-2.5 py-2 text-xs text-zinc-100 font-mono"
                >
                  {status.endpoints.map((ep) => (
                    <option key={ep.url} value={ep.url}>
                      {ep.label} — {ep.url}
                    </option>
                  ))}
                </select>
              </div>

              <label className="flex items-start gap-2.5 rounded-lg border border-white/[.08] bg-black/25 p-2.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={allowKeySync}
                  onChange={(e) => setAllowKeySync(e.target.checked)}
                  className="mt-0.5 accent-amber-400"
                />
                <div>
                  <div className="font-medium text-zinc-100 flex items-center gap-1.5">
                    <KeyRound size={12} className="text-amber-300" />
                    Copy Nexus, CurseForge &amp; GitHub keys to this phone during pairing
                  </div>
                  <div className="text-[10.5px] text-zinc-400 mt-0.5">
                    Optional. Single-use pairing code expires in 5 minutes and locks after 5 bad PINs.
                  </div>
                </div>
              </label>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void generatePairing()}
                  className="inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 font-semibold bg-amber-400 hover:bg-amber-300 text-zinc-950"
                >
                  <QrCode size={14} />
                  {status.activePairing ? "Regenerate QR & PIN" : "Generate Pairing QR & PIN"}
                </button>
                {selectedHost && (
                  <button
                    type="button"
                    onClick={() => flashCopy("pwa", selectedHost)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-white/[.04] hover:bg-white/[.09] px-3 py-2 text-zinc-200"
                  >
                    {copied === "pwa" ? <Check size={13} className="text-emerald-300" /> : <Copy size={13} />}
                    Copy Phone URL
                  </button>
                )}
              </div>

              {status.activePairing && (
                <div className="rounded-lg border border-amber-400/30 bg-amber-400/[.06] p-3 space-y-1.5">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] text-amber-200 font-medium">
                      6-Digit Pairing PIN (single-use · expires in {Math.ceil(status.activePairing.expiresInSecs / 60)}m)
                    </span>
                    <button
                      type="button"
                      onClick={() => flashCopy("url", status.activePairing!.pairingUrl)}
                      className="inline-flex items-center gap-1 text-[11px] text-amber-200 hover:underline"
                    >
                      {copied === "url" ? <Check size={11} /> : <Copy size={11} />}
                      Copy Pairing Link
                    </button>
                  </div>
                  <div className="text-2xl font-mono font-bold tracking-[0.25em] text-zinc-50">
                    {status.activePairing.pin}
                  </div>
                  <p className="text-[10.5px] text-zinc-400">
                    Scan the QR code with your Android camera (opens instant installable PWA in Chrome) or with the <strong>Dragonwilds: Sync Android APK</strong>.
                  </p>
                </div>
              )}
            </div>

            {/* QR Box */}
            <div className="rounded-xl border border-white/10 bg-black/30 p-3 flex flex-col items-center justify-center min-h-[210px]">
              {qrSvg ? (
                <div
                  className="rounded-lg overflow-hidden bg-white p-1.5 shadow-lg"
                  dangerouslySetInnerHTML={{ __html: qrSvg }}
                />
              ) : (
                <div className="text-center text-zinc-500 space-y-2 px-3">
                  <QrCode size={36} className="mx-auto opacity-45" />
                  <p className="text-[11px]">
                    Click <strong>Generate Pairing QR &amp; PIN</strong> to pair a phone.
                  </p>
                </div>
              )}
            </div>
          </div>
        )}
      </section>

      {/* Paired Devices */}
      <section className="rounded-xl border border-white/10 bg-zinc-900/60 p-4 space-y-2.5">
        <div className="flex items-center justify-between">
          <h4 className="font-semibold text-zinc-100 flex items-center gap-1.5">
            <ShieldCheck size={14} className="text-emerald-300" />
            Paired Devices ({status?.devices.length ?? 0})
          </h4>
          <button
            type="button"
            onClick={() => void refresh()}
            className="inline-flex items-center gap-1 text-[11px] text-zinc-400 hover:text-zinc-100"
          >
            <RefreshCw size={11} /> Refresh
          </button>
        </div>
        {!status?.devices.length ? (
          <p className="text-[11px] text-zinc-500">
            No phones paired yet. Start the bridge and scan a QR code to connect your Android device.
          </p>
        ) : (
          <div className="divide-y divide-white/[.06] rounded-lg border border-white/[.08] bg-black/20">
            {status.devices.map((d) => (
              <div key={d.deviceId} className="flex items-center justify-between gap-2 px-3 py-2">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="font-medium text-zinc-100 truncate">{d.deviceName}</span>
                    <span className="rounded px-1.5 py-0.5 text-[10px] bg-white/[.06] text-zinc-300">
                      {d.platform}
                    </span>
                    {d.keysSynced && (
                      <span className="rounded px-1.5 py-0.5 text-[10px] bg-amber-400/15 text-amber-200">
                        Keys synced
                      </span>
                    )}
                  </div>
                  <div className="text-[10.5px] text-zinc-500">
                    Last seen {d.lastSeenAt.slice(0, 19).replace("T", " ")}
                  </div>
                </div>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void revokeDevice(d.deviceId)}
                  className="inline-flex items-center gap-1 rounded-md border border-rose-400/30 bg-rose-500/10 hover:bg-rose-500/20 px-2.5 py-1 text-[11px] text-rose-200"
                >
                  <Trash2 size={11} /> Revoke
                </button>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Phone Push Inbox */}
      <section className="rounded-xl border border-white/10 bg-zinc-900/60 p-4 space-y-2.5">
        <div className="flex items-center justify-between">
          <h4 className="font-semibold text-zinc-100 flex items-center gap-1.5">
            <FileArchive size={14} className="text-amber-300" />
            Phone Push Inbox ({inbox.length})
          </h4>
          {inbox.length > 0 && (
            <button
              type="button"
              onClick={async () => {
                await api.mobileBridgeClearInbox();
                await refresh();
              }}
              className="text-[11px] text-zinc-400 hover:text-rose-300"
            >
              Clear Inbox
            </button>
          )}
        </div>
        {!inbox.length ? (
          <p className="text-[11px] text-zinc-500">
            Mod archives and links pushed from your Android phone appear here automatically.
          </p>
        ) : (
          <div className="divide-y divide-white/[.06] rounded-lg border border-white/[.08] bg-black/20 max-h-56 overflow-y-auto">
            {inbox.map((item) => (
              <div key={item.id} className="flex items-center justify-between gap-2 px-3 py-2">
                <div className="flex items-center gap-2 min-w-0 flex-1">
                  {item.kind === "file" ? (
                    <FileArchive size={14} className="text-amber-300 shrink-0" />
                  ) : (
                    <Link2 size={14} className="text-sky-300 shrink-0" />
                  )}
                  <div className="min-w-0">
                    <div className="font-medium text-zinc-100 truncate">{item.label}</div>
                    <div className="text-[10.5px] text-zinc-500 truncate">
                      From {item.deviceName}
                      {item.sizeBytes ? ` · ${formatBytes(item.sizeBytes)}` : ""} ·{" "}
                      {item.receivedAt.slice(0, 19).replace("T", " ")}
                    </div>
                  </div>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  {item.kind === "file" ? (
                    <>
                      {onInstallFile && (
                        <button
                          type="button"
                          onClick={() => onInstallFile(item.pathOrUrl)}
                          className="rounded-md bg-amber-400/15 hover:bg-amber-400/25 border border-amber-300/35 px-2.5 py-1 text-[11px] font-medium text-amber-200"
                        >
                          Install
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => void revealItemInDir(item.pathOrUrl)}
                        title="Show file in Explorer"
                        className="rounded-md border border-white/10 bg-white/[.04] hover:bg-white/[.1] p-1 text-zinc-400 hover:text-zinc-100"
                      >
                        <FolderOpen size={12} />
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      onClick={() => void openLink(item.pathOrUrl)}
                      className="inline-flex items-center gap-1 rounded-md border border-white/10 bg-white/[.05] hover:bg-white/[.12] px-2.5 py-1 text-[11px] text-amber-200"
                    >
                      Open <ExternalLink size={11} />
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
