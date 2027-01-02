import { WorldReview, WorldAssociation, CardDetail, type Destination } from "../components/WorldReview";
import { useEffect, useRef, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import {
  Copy,
  Radio,
  Play,
  Square,
  RefreshCw,
  FolderOpen,
  Lock,
  CheckCircle2,
  DownloadCloud,
  Layers,
  X,
} from "lucide-react";
import { useItemMenu } from "../components/ItemMenu";
import { ServerLink } from "../components/ServerLink";
import { ServerProfiles, type HostModActions } from "../components/ServerProfiles";
import { ServerPanel } from "../components/ServerPanel";
import { TopModalDialog } from "../components/TopModalDialog";
import { api, formatBytes } from "../lib/tauri";
import type {
  ProfileRecord,
  PublicWorldListing,
  ServerRuntimeStatus,
  ServerWorldRecord,
  SyncHostStatus,
  SyncProgressEvent,
} from "../types";

interface HostSyncViewProps {
  modActions:HostModActions;
  mode: "join" | "host";
  selectedWorld: string | null;
  profiles: ProfileRecord[];
  syncProgress: SyncProgressEvent | null;
  liveLogs: Record<string, string[]>;
  onRefreshApp: () => Promise<void>;
  onSwitchAndDeployProfile: (profileId: string) => Promise<void>;
  onJumpToProfile: (profileId: string) => void;
  onNotify: (msg: string) => void;
}

export function HostSyncView({
  modActions,
  mode,
  selectedWorld,
  profiles,
  syncProgress,
  liveLogs,
  onRefreshApp,
  onSwitchAndDeployProfile,
  onJumpToProfile,
  onNotify,
}: HostSyncViewProps) {

  const itemMenu = useItemMenu();
  // Join / Client Sync state
  const [directIp, setDirectIp] = useState("");
  const [review,show]=useState<Destination>();
  const [discovered, setDiscovered] = useState<PublicWorldListing[]>([]);
  const [scanning, setScanning] = useState(false);
  const [syncingWorldId, setSyncingWorldId] = useState<string | null>(null);

  // Host / Server state
  const [worlds, setWorlds] = useState<ServerWorldRecord[]>([]);
  const [statuses, setStatuses] = useState<Record<string, ServerRuntimeStatus>>({});
  const [syncHostStatus, setSyncHostStatus] = useState<SyncHostStatus | null>(null);
  const [showNewWorld, setShowNewWorld] = useState(false);
  const [newWorldName, setNewWorldName] = useState("");
  const [newWorldDir, setNewWorldDir] = useState("");
  const [newWorldPort, setNewWorldPort] = useState(7777);
  const [newWorldMaxPlayers, setNewWorldMaxPlayers] = useState(4);
  const [newWorldSyncPass, setNewWorldSyncPass] = useState("");
  const [newWorldProfileId, setNewWorldProfileId] = useState("");
  const [busy, setBusy] = useState(false);

  const refreshSeq = useRef(0);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; ++refreshSeq.current; };
  }, []);

  async function refreshHostState() {
    const seq = ++refreshSeq.current;
    const [wList, stList, syncSt] = await Promise.all([
      api.listServerWorlds(),
      api.getServerStatuses(),
      api.getSyncHostStatus(),
    ]);
    if (!mounted.current || seq !== refreshSeq.current) return;
    setWorlds(wList);
    const map: Record<string, ServerRuntimeStatus> = {};
    stList.forEach((s) => {
      map[s.worldId] = s;
    });
    setStatuses(map);
    setSyncHostStatus(syncSt);
  }

  useEffect(() => {
    if (!showNewWorld) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy) {
        e.preventDefault();
        setShowNewWorld(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [showNewWorld, busy]);

  useEffect(() => {
    if (mode !== "join") return;
    let live = true;
    setScanning(true);
    api.scanLanWorlds()
      .then((list) => { if (live) setDiscovered(list); })
      .catch(() => {})
      .finally(() => { if (live) setScanning(false); });
    return () => { live = false; };
  }, [mode]);

  useEffect(() => {
    if (mode !== "host") return;
    let active = true;
    let timer: number | undefined;
    async function poll() {
      if (timer===undefined || !document.hidden) await refreshHostState().catch(() => {});
      if (active) timer = window.setTimeout(poll, 5000);
    }
    void poll();
    return () => { active=false; window.clearTimeout(timer); };
  }, [mode]);

  async function handleScanLan() {
    setScanning(true);
    try {
      const list = await api.scanLanWorlds();
      setDiscovered(list);
      if (list.length === 0) {
        onNotify(
          "No Dragonwilds: Sync hosts on this network responded on UDP 27051. You can still connect by IP:Port below."
        );
      } else {
        onNotify(`Found ${list.length} LAN World(s).`);
      }
    } catch (e) {
      onNotify(String(e));
    } finally {
      setScanning(false);
    }
  }

  async function handleProbeDirect(e: React.FormEvent) {
    e.preventDefault();
    if (!directIp.trim()) return;
    setScanning(true);
    try {
      const list = await api.probeDirectSyncHost(directIp.trim());
      setDiscovered(list);
      if(list.length===1)handleSyncWorld(list[0].queriedIp||directIp.trim(),list[0].worldId,list[0]);
      if (list.length === 0) {
        onNotify("Host is reachable, but no Worlds have Sync enabled.");
      }
    } catch (err) {
      onNotify(String(err));
    } finally {
      setScanning(false);
    }
  }

  function handleSyncWorld(endpoint:string,worldId:string,world?:PublicWorldListing){
    show({endpoint,worldId,locked:world?.passwordRequired??true,card:world?.card});
  }

  async function handleToggleSyncHost() {
    setBusy(true);
    try {
      if (syncHostStatus?.running) {
        const st = await api.stopSyncHost();
        setSyncHostStatus(st);
        onNotify("Client-Host File Sync server stopped.");
      } else {
        const st = await api.startSyncHost();
        setSyncHostStatus(st);
        onNotify(
          `File Sync server listening on TCP ${st.syncPort}${
            st.lanBroadcasting ? " + LAN Discovery UDP 27051" : ""
          }.`
        );
      }
    } catch (e) {
      onNotify(String(e));
    } finally {
      setBusy(false);
    }
  }

  async function handleCreateServerWorld(e: React.FormEvent) {
    e.preventDefault();
    if (!newWorldName.trim()||busy) return;
    setBusy(true);
    try {
      await api.createServerWorld(
        newWorldName.trim(),
        newWorldDir.trim(),
        newWorldProfileId || null,
        newWorldPort,
        newWorldMaxPlayers,
        newWorldSyncPass
      );
      setShowNewWorld(false);
      setNewWorldName("");
      setNewWorldDir("");
      setNewWorldSyncPass("");
      setNewWorldProfileId("");
      await Promise.all([refreshHostState(), onRefreshApp()]);
      onNotify("Profile created. Use Install via SteamCMD to download missing server files.");
    } catch (err) {
      onNotify(String(err));
    } finally {
      setBusy(false);
    }
  }

  async function pickServerFolder() {
    try {
      const selected = await open({ directory: true, multiple: false });
      if (typeof selected === "string") setNewWorldDir(selected);
    } catch (err) {
      onNotify(String(err));
    }
  }

  const serverProfiles = profiles.filter((p) => p.isServerProfile && p.syncEndpoint);
  return (
    <div className="space-y-5 max-w-6xl">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-zinc-100">
            {mode === "join" ? "Join & Sync" : "Host"}
          </h1>
          <p className="text-xs text-zinc-400 mt-0.5">
            {mode === "join"
              ? "Choose a LAN world or enter an external HTTPS address. Review the mod list, download and verify before deploying."
              : "Start dedicated servers, check their mods and update each installation in place."}
          </p>
        </div>

      </div>

      {/* Sync Progress Bar */}
      {syncingWorldId && syncProgress && syncProgress.stage !== "ready" && (
        <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-4 space-y-2">
          <div className="flex items-center justify-between text-xs text-amber-200">
            <span className="font-semibold uppercase tracking-wider">
              {syncProgress.stage}: {syncProgress.worldName}
            </span>
            <span>
              {syncProgress.completedFiles}/{syncProgress.totalFiles} files •{" "}
              {formatBytes(syncProgress.downloadedBytes)} /{" "}
              {formatBytes(syncProgress.totalBytes)}
              {syncProgress.reusedFiles > 0
                ? ` (${syncProgress.reusedFiles} cached)`
                : ""}
            </span>
          </div>
          <div className="text-[11px] font-mono text-zinc-300 truncate">
            {syncProgress.currentFile}
          </div>
          <div className="w-full h-1.5 rounded-full bg-zinc-800 overflow-hidden">
            <div
              className="h-full bg-amber-400 transition-all"
              style={{
                width:
                  syncProgress.totalFiles > 0
                    ? `${Math.min(
                        100,
                        (syncProgress.completedFiles / syncProgress.totalFiles) *
                          100
                      )}%`
                    : "25%",
              }}
            />
          </div>
        </div>
      )}



      {mode === "join" ? (
        <div className="space-y-5">
          <ServerLink profiles={profiles} refreshing={!!syncingWorldId}/>
          {/* LAN Scan + Direct IP Connect */}
          <section className="rounded-xl border border-zinc-800 bg-zinc-900/50 p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-sm font-semibold text-zinc-200">
                  Discover or Connect to a Host
                </h2>
                <p className="text-xs text-zinc-400 mt-0.5">
                  Sync follows one server while open and reconnects on launch. Choose a trusted host. LAN HTTP is unencrypted. Passwords are saved in the system credential store.
                </p>
              </div>
              <button
                type="button"
                disabled={scanning}
                onClick={handleScanLan}
                className="px-3.5 py-2 rounded-lg bg-amber-500 hover:bg-amber-400 text-zinc-950 text-xs font-semibold inline-flex items-center gap-1.5"
              >
                <Radio className={`w-4 h-4 ${scanning ? "animate-pulse" : ""}`} />
                {scanning ? "Scanning LAN..." : "Scan LAN"}
              </button>
            </div>

            <form
              onSubmit={handleProbeDirect}
              className="grid grid-cols-1 md:grid-cols-12 gap-2.5"
            >
              <input
                type="text"
                value={directIp}
                onChange={(e) => setDirectIp(e.target.value)}
                placeholder="LAN IP:4318 or https://your-server.example"
                className="md:col-span-10 bg-zinc-950 border border-zinc-800 rounded-lg px-3 py-2 text-xs font-mono text-zinc-100 focus:outline-none focus:border-amber-500"
              />
              <button
                type="submit"
                disabled={scanning || !directIp.trim()}
                className="md:col-span-2 px-3 py-2 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-100 text-xs font-semibold disabled:opacity-40"
              >
                Check Host
              </button>
            </form>

            {review&&<WorldReview target={review} progress={syncProgress} openProfile={onJumpToProfile} profiles={profiles} busy={setSyncingWorldId} close={()=>show(undefined)} refresh={async()=>{await onRefreshApp();onNotify("Server profile synced. Switch & deploy when ready.")}}/>}
            {discovered.length > 0 && (
              <div className="space-y-2 pt-2">
                {discovered.map((w) => {
                  const ep = w.queriedIp?.includes("://") ? w.queriedIp : `http://${w.queriedIp ?? "127.0.0.1"}:${w.syncPort}`;
                  return (
                    <div
                      key={`${w.worldId}-${ep}`}
                      {...itemMenu(w.name, [
                        {label:"Review mods",icon:DownloadCloud,disabled:!!syncingWorldId,run:()=>handleSyncWorld(ep,w.worldId,w)},
                        {label:"Copy address",icon:Copy,run:()=>navigator.clipboard.writeText(ep).catch(err=>onNotify(String(err)))},
                      ])}
                      className="p-3.5 rounded-xl border border-zinc-800 bg-zinc-950/70 flex flex-wrap items-center justify-between gap-3"
                    >
                      <div>
                        <div className="text-sm font-semibold text-zinc-100 flex items-center gap-2">
                          {w.name}
                          {w.passwordRequired && (
                            <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-300 inline-flex items-center gap-1">
                              <Lock className="w-3 h-3" /> Password
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] text-zinc-400 font-mono mt-0.5">
                          {ep} • Game Port {w.gamePort} • {w.modCount} synced mod(s)
                        </div>
                        <CardDetail card={w.card}/>
                      </div>
                      <button
                        type="button"
                        disabled={!!syncingWorldId}
                        onClick={() =>
                          handleSyncWorld(ep, w.worldId, w)
                        }
                        className="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-50"
                      >
                        <DownloadCloud className="w-4 h-4" />
                        {syncingWorldId === w.worldId
                          ? "Syncing..."
                          : "Review mods"}
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* Existing Earmarked Server Profiles */}
          <section className="rounded-xl border border-zinc-800 bg-zinc-900/50 p-5 space-y-3">
            <h2 className="text-sm font-semibold text-zinc-200 flex items-center gap-2">
              <Layers className="w-4 h-4 text-amber-400" />
              Synced profiles ({serverProfiles.length})
            </h2>
            {serverProfiles.length === 0 ? (
              <div className="text-xs text-zinc-500 py-4 text-center">
                Scan the LAN or enter a host IP to sync your first profile.
              </div>
            ) : (
              <div className="space-y-2">
                {serverProfiles.map((p) => (
                  <div
                    key={p.id}
                    {...itemMenu(p.name, [
                      !!p.syncEndpoint && !!p.serverWorldId && {label:"Reconnect",icon:RefreshCw,disabled:!!syncingWorldId,run:()=>handleSyncWorld(p.syncEndpoint!,p.serverWorldId!)},
                      {label:"Switch & deploy",icon:CheckCircle2,disabled:!!syncingWorldId,run:()=>onSwitchAndDeployProfile(p.id)},
                      !!p.syncEndpoint && {label:"Copy address",icon:Copy,run:()=>navigator.clipboard.writeText(p.syncEndpoint!).catch(err=>onNotify(String(err)))},
                    ])}
                    className="p-3.5 rounded-xl border border-zinc-800 bg-zinc-950/60 flex flex-wrap items-center justify-between gap-3"
                  >
                    <div>
                      <div className="text-sm font-semibold text-zinc-100 flex items-center gap-2">
                        {p.name}
                        {p.isActive && (
                          <span className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300">
                            Active
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] font-mono text-zinc-500 mt-0.5">
                        {p.syncEndpoint}
                        {p.lastSyncedAt
                          ? ` • Last synced ${new Date(
                              p.lastSyncedAt
                            ).toLocaleString()}`
                          : ""}
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      {p.syncEndpoint && p.serverWorldId && (
                        <button
                          type="button"
                          disabled={!!syncingWorldId}
                          onClick={() =>
                            handleSyncWorld(
                              p.syncEndpoint!,
                              p.serverWorldId!
                            )
                          }
                          className="px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 text-xs font-medium inline-flex items-center gap-1"
                        >
                          <RefreshCw className="w-3.5 h-3.5" /> Reconnect
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => onSwitchAndDeployProfile(p.id)}
                        className="px-3 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-zinc-950 text-xs font-semibold inline-flex items-center gap-1"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" /> Switch &amp; Deploy
                      </button>
                    </div>
                    <WorldAssociation key={p.id+p.updatedAt} profile={p} profiles={profiles} jump={onJumpToProfile}/>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      ) : (
        /* HOST DEDICATED SERVER & FILE SYNC TAB */
        <div className="space-y-5">
          <ServerProfiles modActions={modActions} key={selectedWorld ?? "default"} selectedWorld={selectedWorld} worlds={worlds} statuses={statuses} create={()=>setShowNewWorld(true)}
            refresh={async()=>{await Promise.all([refreshHostState(),onRefreshApp()])}} notify={onNotify}
            jump={onJumpToProfile} logs={liveLogs}/>
          <ServerPanel lanActive={Boolean(syncHostStatus?.lanBroadcasting)} />
          {/* File Sync Server Master Switch */}
          <section className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-4 flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-center gap-3">
              <div
                className={`w-10 h-10 rounded-xl flex items-center justify-center border ${
                  syncHostStatus?.running
                    ? "bg-emerald-500/15 border-emerald-500/40 text-emerald-400"
                    : "bg-zinc-800 border-zinc-700 text-zinc-400"
                }`}
              >
                <Radio className="w-5 h-5" />
              </div>
              <div>
                <div className="text-sm font-semibold text-zinc-100">
                  Client-Host File Sync Server —{" "}
                  <span
                    className={
                      syncHostStatus?.running
                        ? "text-emerald-400"
                        : "text-zinc-400"
                    }
                  >
                    {syncHostStatus?.running ? "ONLINE" : "STOPPED"}
                  </span>
                </div>
                <div className="text-xs text-zinc-400">
                  HTTP Sync Port{" "}
                  <span className="font-mono text-zinc-200">
                    {syncHostStatus?.syncPort ?? 4318}
                  </span>{" "}
                  • LAN Broadcast UDP 27051:{" "}
                  {syncHostStatus?.lanBroadcasting ? "Active" : "Off"} •{" "}
                  {syncHostStatus?.publishedWorlds ?? 0} shared world(s)
                </div>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={handleToggleSyncHost}
                className={`px-4 py-2 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 ${
                  syncHostStatus?.running
                    ? "bg-rose-500/20 hover:bg-rose-500/30 text-rose-200 border border-rose-500/30"
                    : "bg-emerald-600 hover:bg-emerald-500 text-white"
                }`}
              >
                {syncHostStatus?.running ? (
                  <>
                    <Square className="w-3.5 h-3.5" /> Stop File Sync
                  </>
                ) : (
                  <>
                    <Play className="w-3.5 h-3.5" /> Start File Sync
                  </>
                )}
              </button>
            </div>
          </section>
        </div>
      )}

      {/* Create Server World Modal */}
      {showNewWorld && (
        <TopModalDialog
          ariaLabel="New server profile"
          onClose={() => setShowNewWorld(false)}
          busy={busy}
          widthClass="w-[min(32rem,94vw)]"
        >
          <form
            onSubmit={handleCreateServerWorld}
            className="w-full rounded-2xl border border-zinc-700 bg-zinc-900 p-5 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold text-zinc-100">
                New server profile
              </h2>
              <button
                type="button"
                aria-label="Close"
                onClick={() => setShowNewWorld(false)}
                className="text-zinc-400 hover:text-zinc-200"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div>
              <label className="block text-xs text-zinc-400 mb-1">
                Profile name
              </label>
              <input
                type="text"
                required
                value={newWorldName}
                onChange={(e) => setNewWorldName(e.target.value)}
                placeholder="e.g. Ashenfall Co-op"
                className="w-full bg-zinc-950 border border-zinc-800 rounded-lg px-3 py-2 text-sm text-zinc-100"
              />
            </div>

            <div>
              <label className="block text-xs text-zinc-400 mb-1">
                Server folder · leave blank for a private installation
              </label>
              <div className="flex gap-2">
                <input
                  type="text"
                  value={newWorldDir}
                  onChange={(e) => setNewWorldDir(e.target.value)}
                  placeholder="Automatic · RSDW / Profiles"
                  className="flex-1 bg-zinc-950 border border-zinc-800 rounded-lg px-3 py-2 text-xs font-mono text-zinc-100"
                />
                <button
                  type="button"
                  onClick={pickServerFolder}
                  className="px-3 py-2 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 text-xs inline-flex items-center gap-1"
                >
                  <FolderOpen className="w-3.5 h-3.5" /> Browse
                </button>
              </div>
            </div>

            <div className="grid grid-cols-3 gap-3">
              <div>
                <label className="block text-xs text-zinc-400 mb-1">
                  Game Port
                </label>
                <input
                  type="number"
                  min={1} max={65535} required
                  value={newWorldPort}
                  onChange={(e) => setNewWorldPort(Number(e.target.value))}
                  className="w-full bg-zinc-950 border border-zinc-800 rounded-lg px-3 py-2 text-xs text-zinc-100"
                />
              </div>
              <div>
                <label className="block text-xs text-zinc-400 mb-1">
                  Max Players
                </label>
                <input
                  type="number"
                  min={1}
                  max={128} required
                  value={newWorldMaxPlayers}
                  onChange={(e) =>
                    setNewWorldMaxPlayers(Number(e.target.value))
                  }
                  className="w-full bg-zinc-950 border border-zinc-800 rounded-lg px-3 py-2 text-xs text-zinc-100"
                />
              </div>
              <div>
                <label className="block text-xs text-zinc-400 mb-1">
                  Sync Password
                </label>
                <input
                  type="password"
                  value={newWorldSyncPass}
                  onChange={(e) => setNewWorldSyncPass(e.target.value)}
                  placeholder="Optional"
                  className="w-full bg-zinc-950 border border-zinc-800 rounded-lg px-3 py-2 text-xs text-zinc-100"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs text-zinc-400 mb-1">
                Staged mods
              </label>
              <select
                value={newWorldProfileId}
                onChange={(e) => setNewWorldProfileId(e.target.value)}
                className="w-full bg-zinc-950 border border-zinc-800 rounded-lg px-3 py-2 text-xs text-zinc-100"
              >
                <option value="">
                  Auto-create dedicated profile &quot;Host: {newWorldName || "World"}&quot;
                </option>
                {profiles.map((p) => (
                  <option key={p.id} value={p.id}>
                    Use existing profile: {p.name}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowNewWorld(false)}
                className="px-4 py-2 rounded-lg text-sm text-zinc-300 hover:bg-zinc-800"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busy}
                className="px-5 py-2 rounded-lg text-sm font-semibold bg-amber-500 hover:bg-amber-400 text-zinc-950"
              >
                Create profile
              </button>
            </div>
          </form>
        </TopModalDialog>
      )}
    </div>
  );
}
