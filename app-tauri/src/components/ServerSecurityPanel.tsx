import { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { AlertTriangle, Ban, Check, Globe, RefreshCw, ShieldAlert, Trash2 } from "lucide-react";

interface ServerBanEntry {
  id: string;
  fingerprintHash: string;
  profileId: string;
  ip: string;
  computerName: string;
  macHash: string;
  region: string;
  reason: string;
  bannedAt: string;
}

interface ClientAccessRecord {
  ip: string;
  region: string;
  computerName: string;
  macHash: string;
  profileId: string;
  fingerprintHash: string;
  lastSeen: string;
  blocked: boolean;
  blockReason: string;
}

interface ServerAccessPolicy {
  broadcastMode: "open" | "blacklist" | "whitelist" | string;
  blockedRegions: string[];
  allowedRegions: string[];
  blockedIps: string[];
  allowedIps: string[];
  bans: ServerBanEntry[];
}

interface ServerSecuritySnapshot {
  policy: ServerAccessPolicy;
  recentClients: ClientAccessRecord[];
}

const inputCls =
  "block w-full rounded-md bg-black/35 border border-white/10 px-2.5 py-1.5 text-xs text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-amber-300/50";
const btnCls =
  "inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.04] hover:bg-white/[0.08] px-2.5 py-1.5 text-xs font-medium text-zinc-100 disabled:opacity-50";

function splitCsv(s: string): string[] {
  return s
    .split(/[\s,;]+/)
    .map((x) => x.trim())
    .filter(Boolean);
}

export function ServerSecurityPanel() {
  const [snap, setSnap] = useState<ServerSecuritySnapshot | null>(null);
  const [mode, setMode] = useState<string>("open");
  const [blockedRegions, setBlockedRegions] = useState("");
  const [allowedRegions, setAllowedRegions] = useState("");
  const [blockedIps, setBlockedIps] = useState("");
  const [allowedIps, setAllowedIps] = useState("");
  const [manualIp, setManualIp] = useState("");
  const [manualPc, setManualPc] = useState("");
  const [manualReason, setManualReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  async function refresh() {
    setBusy(true);
    setError("");
    try {
      const data = await invoke<ServerSecuritySnapshot>("get_server_security");
      setSnap(data);
      setLoaded(true);
      setMode(data.policy.broadcastMode || "open");
      setBlockedRegions(data.policy.blockedRegions.join(", "));
      setAllowedRegions(data.policy.allowedRegions.join(", "));
      setBlockedIps(data.policy.blockedIps.join(", "));
      setAllowedIps(data.policy.allowedIps.join(", "));
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  async function savePolicy() {
    if (!snap) return;
    setBusy(true);
    setNotice("");
    setError("");
    try {
      const next = await invoke<ServerSecuritySnapshot>("save_server_security_policy", {
        policy: {
          broadcastMode: mode,
          blockedRegions: splitCsv(blockedRegions).map((r) => r.toUpperCase()),
          allowedRegions: splitCsv(allowedRegions).map((r) => r.toUpperCase()),
          blockedIps: splitCsv(blockedIps),
          allowedIps: splitCsv(allowedIps),
          bans: snap.policy.bans,
        },
      });
      setSnap(next);
      setNotice("Broadcast IP/region policy saved.");
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  async function banClient(c: ClientAccessRecord) {
    setBusy(true);
    setNotice("");
    setError("");
    try {
      const next = await invoke<ServerSecuritySnapshot>("ban_server_client", {
        entry: {
          id: "",
          fingerprintHash: c.fingerprintHash,
          profileId: c.profileId,
          ip: c.ip,
          computerName: c.computerName,
          macHash: c.macHash,
          region: c.region,
          reason: "Banned by host (device fingerprint)",
          bannedAt: "",
        },
      });
      setSnap(next);
      setNotice(`Banned ${c.computerName || c.ip} across IP, computer name, region & MAC fingerprint.`);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  async function addManualBan() {
    if (!manualIp.trim() && !manualPc.trim()) return;
    setBusy(true);
    setNotice("");
    setError("");
    try {
      const next = await invoke<ServerSecuritySnapshot>("ban_server_client", {
        entry: {
          id: "",
          fingerprintHash: "",
          profileId: "",
          ip: manualIp.trim(),
          computerName: manualPc.trim(),
          macHash: "",
          region: "",
          reason: manualReason.trim() || "Manual host ban",
          bannedAt: "",
        },
      });
      setSnap(next);
      setManualIp("");
      setManualPc("");
      setManualReason("");
      setNotice("Ban entry added.");
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  async function unban(banId: string) {
    setBusy(true);
    setNotice("");
    setError("");
    try {
      const next = await invoke<ServerSecuritySnapshot>("unban_server_client", { banId });
      setSnap(next);
      setNotice("Ban removed.");
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <details
      className="rounded-xl border border-white/10 bg-black/20 p-3 space-y-3"
      onToggle={(e) => {
        if ((e.currentTarget as HTMLDetailsElement).open && !loaded && !busy) {
          void refresh();
        }
      }}
    >
      <summary className="cursor-pointer font-semibold text-[13px] text-zinc-200 flex items-center gap-2">
        <ShieldAlert size={14} className="text-amber-300" /> Broadcast IP/Region Filter &amp; Fingerprint Bans
      </summary>

      <div className="pt-2 space-y-3 text-xs text-zinc-300">
        {error && (
          <div role="alert" className="rounded-md border border-rose-500/35 bg-rose-500/10 px-2.5 py-1.5 text-rose-200 flex items-center gap-1.5">
            <AlertTriangle size={13} className="shrink-0" /> {error}
          </div>
        )}
        {notice && (
          <div className="rounded-md border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1.5 text-emerald-200 flex items-center gap-1.5">
            <Check size={13} className="shrink-0" /> {notice}
          </div>
        )}

        <div className="grid grid-cols-2 gap-2.5">
          <label className="col-span-2">
            <span className="text-[11px] text-zinc-400">Broadcast &amp; Sync access mode</span>
            <select className={inputCls + " mt-1"} value={mode} onChange={(e) => setMode(e.target.value)}>
              <option value="open">Open (enforce fingerprint bans only)</option>
              <option value="blacklist">Blacklist (block listed IPs &amp; regions)</option>
              <option value="whitelist">Whitelist (allow ONLY listed IPs or regions)</option>
            </select>
          </label>

          {mode === "blacklist" && (
            <>
              <label>
                <span className="text-[11px] text-zinc-400 inline-flex items-center gap-1">
                  <Globe size={11} /> Blocked regions (ISO codes)
                </span>
                <input
                  className={inputCls + " mt-1"}
                  value={blockedRegions}
                  onChange={(e) => setBlockedRegions(e.target.value)}
                  placeholder="e.g. RU, CN, KP"
                />
              </label>
              <label>
                <span className="text-[11px] text-zinc-400">Blocked IPs / prefixes</span>
                <input
                  className={inputCls + " mt-1"}
                  value={blockedIps}
                  onChange={(e) => setBlockedIps(e.target.value)}
                  placeholder="e.g. 203.0.113., 198.51.100.4"
                />
              </label>
            </>
          )}

          {mode === "whitelist" && (
            <>
              <label>
                <span className="text-[11px] text-zinc-400 inline-flex items-center gap-1">
                  <Globe size={11} /> Allowed regions (ISO codes)
                </span>
                <input
                  className={inputCls + " mt-1"}
                  value={allowedRegions}
                  onChange={(e) => setAllowedRegions(e.target.value)}
                  placeholder="e.g. US, CA, GB, AU"
                />
              </label>
              <label>
                <span className="text-[11px] text-zinc-400">Allowed IPs / prefixes</span>
                <input
                  className={inputCls + " mt-1"}
                  value={allowedIps}
                  onChange={(e) => setAllowedIps(e.target.value)}
                  placeholder="e.g. 192.168.1., 10.0.0."
                />
              </label>
            </>
          )}
        </div>

        <div className="flex gap-2">
          <button type="button" disabled={busy} onClick={savePolicy} className={btnCls}>
            Save Access Filter
          </button>
          <button type="button" disabled={busy} onClick={refresh} className={btnCls}>
            <RefreshCw size={12} /> Refresh Clients
          </button>
        </div>

        {/* Recent Connecting Clients */}
        {snap && snap.recentClients.length > 0 && (
          <div className="space-y-1.5 pt-1">
            <div className="text-[11px] font-semibold text-zinc-400 uppercase tracking-wide">
              Recent Clients ({snap.recentClients.length})
            </div>
            {snap.recentClients.slice(0, 10).map((c, idx) => (
              <div
                key={`${c.ip}-${c.fingerprintHash}-${idx}`}
                className="flex items-center justify-between gap-2 rounded-lg bg-black/30 border border-white/[0.06] px-2.5 py-1.5"
              >
                <div className="min-w-0">
                  <div className="text-zinc-100 truncate">
                    <strong>{c.computerName || "Unknown PC"}</strong> · {c.ip}
                    {c.region ? ` (${c.region})` : ""}
                    {c.blocked && <span className="ml-2 text-rose-300 text-[10px]">BLOCKED</span>}
                  </div>
                  <div className="text-[10px] text-zinc-500 truncate">
                    FP: {c.fingerprintHash ? c.fingerprintHash.slice(0, 12) : "—"} · MAC: {c.macHash ? c.macHash.slice(0, 10) : "—"}
                  </div>
                </div>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => banClient(c)}
                  className="inline-flex items-center gap-1 rounded-md border border-rose-500/30 bg-rose-500/10 hover:bg-rose-500/20 px-2 py-1 text-[11px] text-rose-200 shrink-0"
                >
                  <Ban size={11} /> Ban
                </button>
              </div>
            ))}
          </div>
        )}

        {/* Manual Ban + Active Bans */}
        <div className="space-y-2 pt-1 border-t border-white/[0.07]">
          <div className="text-[11px] font-semibold text-zinc-400 uppercase tracking-wide">
            Active Fingerprint Bans ({snap?.policy.bans.length ?? 0})
          </div>
          <div className="grid grid-cols-3 gap-2">
            <input className={inputCls} value={manualIp} onChange={(e) => setManualIp(e.target.value)} placeholder="IP or prefix" />
            <input className={inputCls} value={manualPc} onChange={(e) => setManualPc(e.target.value)} placeholder="Computer name" />
            <input className={inputCls} value={manualReason} onChange={(e) => setManualReason(e.target.value)} placeholder="Reason" />
          </div>
          <button type="button" disabled={busy} onClick={addManualBan} className={btnCls}>
            <Ban size={12} className="text-rose-300" /> Add Ban
          </button>

          {snap && snap.policy.bans.length > 0 && (
            <div className="space-y-1">
              {snap.policy.bans.map((b) => (
                <div
                  key={b.id}
                  className="flex items-center justify-between gap-2 rounded-lg bg-rose-500/[0.07] border border-rose-500/20 px-2.5 py-1.5"
                >
                  <div className="min-w-0 text-[11px]">
                    <span className="text-zinc-100 font-medium">
                      {[b.computerName, b.ip, b.region].filter(Boolean).join(" · ") || b.fingerprintHash.slice(0, 12)}
                    </span>
                    <span className="text-zinc-400 ml-2">{b.reason}</span>
                  </div>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => unban(b.id)}
                    className="p-1 rounded text-zinc-400 hover:text-zinc-100"
                    title="Unban"
                  >
                    <Trash2 size={12} />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </details>
  );
}
