import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  Play,
  House,
  Check,
  ChevronLeft,
  ChevronRight,
  Server,
  PanelTop,
  RefreshCw,
  Layers,
  ChevronDown,
  Minus,
  Square,
  Copy,
  X,
  MessageSquare,
  Bug,
} from "lucide-react";
import { openLink, SYNC_NEXUS_BUGS, SYNC_NEXUS_FORUMS } from "../lib/providerLinks";
import type {
  GameInstallation,
  GamePlatform,
  ProfileRecord,
  ServerRuntimeStatus,
  ServerWorldRecord,
} from "../types";

export type StoreMenuAnchor = "sidebar" | null;

interface TopBarProps {
  notifications:React.ReactNode;
  home: boolean;
  storeOpen: StoreMenuAnchor;
  setStoreOpen: (open:StoreMenuAnchor)=>void;
  onHome: () => void;
  profiles: ProfileRecord[];
  networkProfile?: string | null;
  activeProfile: ProfileRecord | null;
  activeStore: GamePlatform;
  installations: GameInstallation[];
  busy: boolean;
  onSelectStore: (store: GamePlatform) => void;
  onSelectProfile: (profileId: string) => void;
  onDeploy: () => void;
  onLaunch: () => void;
  onOpenMenu: () => void;
  serverOnly?: boolean;
  hostMode: "open" | "available" | null;
  showClientSetup: boolean;
  direct: boolean;
  onHost: () => void;
  serverWorlds?: ServerWorldRecord[];
  serverStatuses?: ServerRuntimeStatus[];
  activeServerWorldId?: string | null;
  onSelectServerWorld?: (worldId: string) => void;
  onToggleServerWorld?: (worldId: string) => void;
  serverBusy?: boolean;
  canBack?: boolean;
  canForward?: boolean;
  onBack?: () => void;
  onForward?: () => void;
}

export const STORES: { id: GamePlatform; label: string; icon: string }[] = [
  { id: "steam", label: "Steam", icon: "/helpy/icons/steam.png" },
  { id: "epic", label: "Epic", icon: "/helpy/icons/epic.png" },
  { id: "gamepass", label: "Game Pass", icon: "/helpy/icons/xbox.png" },
];

import { ActivityCenter } from "./ActivityCenter";
export function TopBar({
  notifications,home, onHome, storeOpen, setStoreOpen,
  profiles,
  networkProfile,
  activeProfile,
  activeStore,
  installations,
  busy,
  onSelectStore,
  onSelectProfile,
  onDeploy,
  onLaunch,
  onOpenMenu,
  serverOnly,
  hostMode,
  showClientSetup,
  direct,
  onHost,
  serverWorlds = [],
  serverStatuses = [],
  activeServerWorldId = null,
  onSelectServerWorld,
  onToggleServerWorld,
  serverBusy = false,
  canBack = false,
  canForward = false,
  onBack,
  onForward,
}: TopBarProps) {
  const menu=useRef<HTMLDivElement>(null);
  const [notchMenu, setNotchMenu] = useState<"play" | "server" | null>(null);
  const notchRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!notchMenu) return;
    const onDown = (e: Event) => {
      if (!(e.target instanceof Element && notchRef.current?.contains(e.target))) {
        setNotchMenu(null);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setNotchMenu(null);
    };
    document.addEventListener("pointerdown", onDown, true);
    window.addEventListener("keydown", onKey);
    window.addEventListener("blur", () => setNotchMenu(null));
    return () => {
      document.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("keydown", onKey);
    };
  }, [notchMenu]);
  const playProfiles = profiles.filter((p) => !p.isServerProfile || !!p.syncEndpoint);
  const activeServerWorld =
    serverWorlds.find((w) => w.id === activeServerWorldId) ?? serverWorlds[0] ?? null;
  const activeServerStatus = activeServerWorld
    ? serverStatuses.find((s) => s.worldId === activeServerWorld.id) ?? null
    : null;
  const activeServerRunning = !!activeServerStatus?.running;
  const allowStore=!hostMode || showClientSetup;
  function closeStores(){
    const anchor=document.querySelector<HTMLButtonElement>(".active-store");
    setStoreOpen(null);
    anchor?.focus({preventScroll:true});
  }
  useEffect(()=>{
    if(!storeOpen)return;
    if(!allowStore){setStoreOpen(null);return}
    (menu.current?.querySelector<HTMLButtonElement>('[aria-checked="true"]') ?? menu.current?.querySelector<HTMLButtonElement>('button'))?.focus({preventScroll:true});
    const outside=(e:Event)=>{
      if(!(e.target instanceof Element && e.target.closest("#store-menu,.active-store")))setStoreOpen(null);
    };
    const dismiss=()=>setStoreOpen(null);
    document.addEventListener("pointerdown",outside,true);
    document.addEventListener("focusin",outside,true);
    window.addEventListener("blur",dismiss);
    return ()=>{
      document.removeEventListener("pointerdown",outside,true);
      document.removeEventListener("focusin",outside,true);
      window.removeEventListener("blur",dismiss);
    };
  },[storeOpen,allowStore,setStoreOpen]);
  const [maximized, setMaximized] = useState(false);
  const installation =
    installations.find((i) => i.platform === activeStore && i.isValid) ??
    installations.find((i) => i.platform === activeStore) ??
    null;

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    const win = getCurrentWindow();
    win
      .isMaximized()
      .then((val) => { if (!disposed) setMaximized(val); })
      .catch(() => {});
    win
      .onResized(() => {
        if (disposed) return;
        win
          .isMaximized()
          .then((val) => { if (!disposed) setMaximized(val); })
          .catch(() => {});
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
  }, []);

  async function handleMinimize() {
    await getCurrentWindow().minimize().catch(() => {});
  }

  async function handleToggleMaximize() {
    const win = getCurrentWindow();
    await win.toggleMaximize().catch(() => {});
    win
      .isMaximized()
      .then(setMaximized)
      .catch(() => {});
  }

  async function handleClose() {
    await getCurrentWindow().close().catch(() => {});
  }

  const sidebarSlot=storeOpen==="sidebar" ? document.getElementById("sidebar-store-slot") : null;
  const picker=storeOpen && allowStore && <div ref={menu} className="store-menu" id="store-menu" role="menu" aria-label="Storefront"
          onKeyDown={e=>{
            if(e.key==="Escape"){e.stopPropagation();closeStores();return}
            const buttons=Array.from(e.currentTarget.querySelectorAll("button"));
            const i=buttons.indexOf(document.activeElement as HTMLButtonElement);
            const n=buttons.length;
            const next:Record<string,number>={ArrowDown:(i+1)%n,ArrowUp:(i+n-1)%n,Home:0,End:n-1};
            if(e.key in next){e.preventDefault();buttons[next[e.key]]?.focus()}
          }}>
          <div className="store-pane">
            <p>Storefront</p>
            {STORES.map(s=>{
              const inst=installations.find(i=>i.platform===s.id&&i.isValid);
              return <button key={s.id} type="button" role="menuitemradio" aria-checked={activeStore===s.id}
                aria-label={s.label} onClick={()=>{closeStores();onSelectStore(s.id)}}>
                <img src={s.icon} width="18" height="18" alt=""/>
                <span>
                  {s.label}
                  <small>{inst ? (s.id==="gamepass" ? "Detected · WinGDK" : "Detected · Win64") : "Set up game folder"}</small>
                </span>
                {activeStore===s.id&&<Check size={15}/>}
              </button>
            })}
          </div>
        </div>;

  return (
    <header
      data-tauri-drag-region
      onDoubleClick={(e) => {
        if ((e.target as HTMLElement).hasAttribute("data-tauri-drag-region")) {
          handleToggleMaximize();
        }
      }}
      className="launcher-topbar h-11 shrink-0 border-b border-white/[0.06] bg-[#0a0b10]/35 backdrop-blur-[3px] pl-4 pr-1.5 flex items-center justify-between gap-3 select-none"
    >
      {/* Left Controls */}
      <div data-tauri-drag-region className="flex items-center gap-2 min-w-0">
        {onBack && onForward && (
          <div className="flex items-center gap-0.5 shrink-0">
            <button
              type="button"
              onClick={onBack}
              disabled={!canBack}
              title="Back (Alt+Left)"
              aria-label="Back"
              className="w-7 h-7 rounded-md flex items-center justify-center text-zinc-400 hover:text-zinc-100 hover:bg-white/[0.08] disabled:opacity-25 disabled:pointer-events-none transition-colors"
            >
              <ChevronLeft size={15} strokeWidth={1.9} />
            </button>
            <button
              type="button"
              onClick={onForward}
              disabled={!canForward}
              title="Forward (Alt+Right)"
              aria-label="Forward"
              className="w-7 h-7 rounded-md flex items-center justify-center text-zinc-400 hover:text-zinc-100 hover:bg-white/[0.08] disabled:opacity-25 disabled:pointer-events-none transition-colors"
            >
              <ChevronRight size={15} strokeWidth={1.9} />
            </button>
          </div>
        )}
        {!allowStore && <>
          <span className="inline-flex shrink-0 items-center gap-2 text-xs text-zinc-300">
            <Server size={14} className="text-amber-300"/> Dedicated · Win64
          </span>
          <div className="h-4 w-px bg-white/[0.07] shrink-0" />
        </>}

        {/* Clean Profile Picker */}
        <div className="relative flex items-center min-w-0">
          <Layers
            strokeWidth={1.75}
            className="w-3.5 h-3.5 text-zinc-500 absolute left-2.5 pointer-events-none"
          />
          <select
            aria-label="Profile"
            title={direct?serverOnly?"Manage the detected server installation":"Launch with the current game folder":activeProfile?.name ?? "Choose a profile"}
            value={direct?"@installed":activeProfile?.id ?? ""}
            onChange={(e) => onSelectProfile(e.target.value)}
            disabled={busy}
            className="appearance-none bg-white/[0.04] hover:bg-white/[0.07] border border-white/[0.07] rounded-lg pl-8 pr-7 py-1 text-[12.5px] font-medium text-zinc-100 focus:outline-none focus:border-amber-500/60 min-w-[150px] max-w-[230px] truncate transition-colors cursor-pointer"
          >
            <option value="@installed">{serverOnly?"Server · As installed":"As installed"}</option>
            {profiles.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}{p.id===networkProfile?" · LAN":""}
                {p.isServerProfile
                  ? p.syncEndpoint ? " (Synced)" : /^Host:/i.test(p.name) ? "" : " (Server)"
                  : p.excludeMasters && !/\bvanilla\b/i.test(p.name)
                  ? " (Vanilla)"
                  : ""}
              </option>
            ))}
          </select>
          <ChevronDown
            strokeWidth={1.75}
            className="w-3.5 h-3.5 text-zinc-500 absolute right-2 pointer-events-none"
          />
        </div>
      </div>

      {/* Expandable Drag Spacer */}
      <div data-tauri-drag-region className="home-slot" ref={notchRef}>
        <div className="home-notch" data-active={home}>
          <button type="button" aria-label="Home" title="Home" data-page="home"
            aria-expanded={home} aria-controls="home-panel"
            aria-current={home?"page":undefined} onClick={()=>{setStoreOpen(null);setNotchMenu(null);onHome()}}>
            <House size={15} strokeWidth={1.8}/><span>Home</span>
          </button>
          {!home && !serverOnly && (
            <div className="notch-split">
              <button type="button" className="notch-action notch-split-main" aria-label="Play"
                title={direct ? "Launch with installed mods" : `Deploy & launch · ${activeProfile?.name ?? activeStore}`}
                onClick={() => { setNotchMenu(null); onLaunch(); }}
                disabled={busy || !installation?.isValid || (!direct && !activeProfile)}>
                <Play size={13} fill="currentColor"/><span>Play</span>
              </button>
              <button type="button" className="notch-split-arrow"
                aria-label="Hotswap game profile"
                aria-expanded={notchMenu === "play"}
                title={`Hotswap Play profile (${direct ? "As installed" : activeProfile?.name ?? "None"})`}
                disabled={busy}
                onClick={() => setNotchMenu((cur) => (cur === "play" ? null : "play"))}>
                <ChevronDown size={12} strokeWidth={2.2}/>
              </button>
            </div>
          )}
          {!home && (serverWorlds.length > 0 || hostMode) && (
            <div className="notch-split">
              <button type="button"
                className={`notch-action notch-server notch-split-main ${activeServerRunning ? "is-running" : ""}`}
                aria-label={activeServerWorld ? (activeServerRunning ? `Stop ${activeServerWorld.name}` : `Start ${activeServerWorld.name}`) : "Manage server"}
                title={
                  activeServerWorld
                    ? activeServerRunning
                      ? `Stop server: ${activeServerWorld.name} (Port ${activeServerWorld.gamePort})`
                      : `Start server: ${activeServerWorld.name} (Port ${activeServerWorld.gamePort})`
                    : "Open Host server manager"
                }
                disabled={busy || serverBusy}
                onClick={() => {
                  setNotchMenu(null);
                  if (activeServerWorld && onToggleServerWorld) {
                    onToggleServerWorld(activeServerWorld.id);
                  } else {
                    onHost();
                  }
                }}>
                <Server size={13}/>
                <span>{activeServerRunning ? "Stop" : "Server"}</span>
                {activeServerRunning && <i className="notch-live-dot" aria-hidden="true" />}
              </button>
              {serverWorlds.length > 0 && (
                <button type="button" className="notch-split-arrow notch-server-arrow"
                  aria-label="Hotswap server profile"
                  aria-expanded={notchMenu === "server"}
                  title={`Hotswap Server (${activeServerWorld?.name ?? "Server"})`}
                  disabled={busy || serverBusy}
                  onClick={() => setNotchMenu((cur) => (cur === "server" ? null : "server"))}>
                  <ChevronDown size={12} strokeWidth={2.2}/>
                </button>
              )}
            </div>
          )}
        </div>

        {/* Play Profile Hotswap Menu */}
        {notchMenu === "play" && (
          <div className="store-menu notch-dropdown" role="menu" aria-label="Hotswap Play profile">
            <div className="store-pane">
              <p>Play Profile · {activeStore.toUpperCase()}</p>
              <button type="button" role="menuitemradio" aria-checked={direct}
                onClick={() => { setNotchMenu(null); onSelectProfile("@installed"); }}>
                <Layers size={14} className="text-amber-300 shrink-0"/>
                <span>
                  As installed
                  <small>Launch directly from the game folder</small>
                </span>
                {direct && <Check size={14} className="text-amber-300 shrink-0"/>}
              </button>
              {playProfiles.map((p) => {
                const selected = !direct && activeProfile?.id === p.id;
                return (
                  <button key={p.id} type="button" role="menuitemradio" aria-checked={selected}
                    onClick={() => { setNotchMenu(null); onSelectProfile(p.id); }}>
                    <Layers size={14} className="text-zinc-400 shrink-0"/>
                    <span>
                      {p.name}{p.id === networkProfile ? " · LAN" : ""}
                      <small>{p.storePlatform.toUpperCase()}{p.excludeMasters ? " · Vanilla" : ""}</small>
                    </span>
                    {selected && <Check size={14} className="text-amber-300 shrink-0"/>}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* Server Profile Hotswap Menu */}
        {notchMenu === "server" && serverWorlds.length > 0 && (
          <div className="store-menu notch-dropdown" role="menu" aria-label="Hotswap Server profile">
            <div className="store-pane">
              <p>Dedicated Servers ({serverWorlds.length})</p>
              {serverWorlds.map((w) => {
                const st = serverStatuses.find((s) => s.worldId === w.id);
                const isSelected = activeServerWorld?.id === w.id;
                const boundProfile = profiles.find((p) => p.id === w.profileId);
                return (
                  <button key={w.id} type="button" role="menuitemradio" aria-checked={isSelected}
                    onClick={() => {
                      setNotchMenu(null);
                      onSelectServerWorld?.(w.id);
                    }}>
                    <Server size={14} className={st?.running ? "text-emerald-400 shrink-0" : "text-zinc-400 shrink-0"}/>
                    <span>
                      {w.name}
                      <small>
                        {st?.running ? "Online · " : "Stopped · "}Port {w.gamePort}
                        {boundProfile ? ` · ${boundProfile.name}` : ""}
                      </small>
                    </span>
                    {isSelected && <Check size={14} className="text-emerald-300 shrink-0"/>}
                  </button>
                );
              })}
              <div className="store-pane-divider" />
              <button type="button" onClick={() => { setNotchMenu(null); onHost(); }}>
                <Server size={14} className="text-amber-300 shrink-0"/>
                <span>Open Host &amp; Server Console</span>
              </button>
            </div>
          </div>
        )}
        {sidebarSlot ? createPortal(picker,sidebarSlot) : picker}
      </div>

      {/* Right Actions + Blended Window Controls */}
      <div data-tauri-drag-region className="flex items-center gap-1 shrink-0">
        {!home&&!hostMode&&!direct&&<button
          type="button"
          onClick={onDeploy}
          title="Apply staged changes without starting the game"
          disabled={busy || !installation?.isValid || !activeProfile}
          className="inline-flex items-center gap-1.5 h-7 px-2.5 rounded-md text-xs font-medium bg-white/[0.04] hover:bg-white/[0.09] text-zinc-200 border border-white/[0.07] disabled:opacity-40 transition-colors"
        >
          <RefreshCw
            strokeWidth={1.75}
            className={`w-3.5 h-3.5 ${busy ? "animate-spin" : ""}`}
          />
          <span className="hidden sm:inline">Deploy</span>
        </button>}
        <button
          type="button"
          onClick={() => void openLink(SYNC_NEXUS_FORUMS)}
          className="w-8 h-8 rounded-md flex items-center justify-center text-zinc-400 hover:text-sky-200 hover:bg-sky-500/15 transition-colors"
          aria-label="Dragonwilds Sync Discussion Forums"
          title="Dragonwilds: Sync Discussion Forums (Nexus #1092)"
        >
          <MessageSquare size={15} strokeWidth={1.75} aria-hidden="true" />
        </button>
        <button
          type="button"
          onClick={() => void openLink(SYNC_NEXUS_BUGS)}
          className="w-8 h-8 rounded-md flex items-center justify-center text-zinc-400 hover:text-rose-200 hover:bg-rose-500/15 transition-colors"
          aria-label="Dragonwilds Sync Bug Reports"
          title="Dragonwilds: Sync Bug Reports (Nexus #1092)"
        >
          <Bug size={15} strokeWidth={1.75} aria-hidden="true" />
        </button>
        {notifications}
        <ActivityCenter/>
        <button type="button" onClick={onOpenMenu} className="w-8 h-8 rounded-md flex items-center justify-center text-zinc-400 hover:text-zinc-100 hover:bg-white/[0.08] transition-colors" aria-label="Open quick menu" title="Quick menu (F2)">
          <PanelTop size={15} strokeWidth={1.75} aria-hidden="true" />
        </button>

        <div className="h-4 w-px bg-white/[0.08] mx-1" />

        {/* Native-feel Blended Window Buttons */}
        <div data-pad-ignore className="flex items-center">
          <button
            type="button"
            onClick={handleMinimize}
            aria-label="Minimize"
            title="Minimize"
            className="w-8 h-8 rounded-md flex items-center justify-center text-zinc-400 hover:text-zinc-100 hover:bg-white/[0.08] transition-colors"
          >
            <Minus strokeWidth={1.75} className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={handleToggleMaximize}
            aria-label={maximized ? "Restore" : "Maximize"}
            title={maximized ? "Restore" : "Maximize"}
            className="w-8 h-8 rounded-md flex items-center justify-center text-zinc-400 hover:text-zinc-100 hover:bg-white/[0.08] transition-colors"
          >
            {maximized ? (
              <Copy strokeWidth={1.75} className="w-3 h-3" />
            ) : (
              <Square strokeWidth={1.75} className="w-3 h-3" />
            )}
          </button>
          <button
            type="button"
            onClick={handleClose}
            aria-label="Close"
            title="Close"
            className="w-8 h-8 rounded-md flex items-center justify-center text-zinc-400 hover:text-white hover:bg-rose-600 transition-colors"
          >
            <X strokeWidth={1.75} className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    </header>
  );
}
