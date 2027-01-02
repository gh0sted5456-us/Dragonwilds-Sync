import { useState } from "react";
import { useItemMenu } from "./ItemMenu";
import { safeStorageGet, safeStorageJson, safeStorageSet } from "../lib/storage";
import { setUiMode, useAdvancedSettings } from "../lib/advancedSettings";
import { Pin, PinOff, Eye, EyeOff, RotateCcw, ArrowUp, ArrowDown, Camera, Compass, CircleHelp, CloudDownload, Globe2, FileJson2, Info, Keyboard, Layers, Network, PanelLeftClose, Search, Server, Settings, SlidersHorizontal, Sparkles, User, Wrench } from "lucide-react";
import type { GameInstallation, NavTab } from "../types";
import { STORES } from "./TopBar";

interface SidebarProps {
  find:()=>void;
  activeStore: GameInstallation["platform"];
  storeMenuOpen: boolean;
  onStoreMenu: ()=>void;
  onProfileMenu: ()=>void;
  gamePid?: { running: boolean; pid: number | null; exeName?: string | null; storefront?: string | null };
  storeBusy: boolean;
  sharing: boolean;
  handheld: boolean;
  activeTab: NavTab;
  onSelectTab: (tab: NavTab) => void;
  updateCount: number;
  crashCount: number;
  hostActive: boolean;
  dedicated: boolean;
  installation: GameInstallation | null;
  nexusConfigured: boolean;
  curseforgeConfigured: boolean;
}

interface NavItemDef {
  id: NavTab;
  label: string;
  shortLabel: string;
  icon: typeof Layers;
}

export function Sidebar({
  find,
  activeStore,storeMenuOpen,onStoreMenu,onProfileMenu,gamePid,storeBusy,
  sharing,
  handheld,
  activeTab,
  onSelectTab,
  updateCount,
  crashCount,
  hostActive,
  dedicated,
  installation,
  nexusConfigured,
  curseforgeConfigured,
}: SidebarProps) {
  const [expanded, setExpanded] = useState(false);
  const [desktopCompact, setCompact] = useState<boolean>(() =>
    safeStorageGet("dw_nav_compact") === "true"
  );
  const advanced = useAdvancedSettings();

  const store=STORES.find(s=>s.id===activeStore)!;
  const compact = handheld ? !expanded : desktopCompact;
  function toggleCompact() {
    if (handheld) { setExpanded(!expanded); return; }
    const next = !compact;
    setCompact(next);
    safeStorageSet("dw_nav_compact", String(next));
  }

  function navigate(page: NavTab) {
    if (handheld) setExpanded(false);
    onSelectTab(page);
  }

  const isAdvanced = advanced.uiMode === "advanced";
  const rawSections: { title: string; items: NavItemDef[] }[] = [
    {
      title: "Play",
      items: [
        { id: "profiles", label: "Profiles & Mods", shortLabel: "Mods", icon: Layers },
        { id: "nexus", label: "Mod Browser", shortLabel: "Browse", icon: Compass },
        { id: "saves", label: "Saves & Worlds", shortLabel: "Saves", icon: Globe2 },
        ...(isAdvanced
          ? [
              { id: "gamesettings" as NavTab, label: "Game Settings", shortLabel: "Config", icon: SlidersHorizontal },
              { id: "keybinds" as NavTab, label: "Keybinds", shortLabel: "Keys", icon: Keyboard },
            ]
          : []),
      ],
    },
    {
      title: "Multiplayer",
      items: [
        { id: "sync", label: "Join & Sync", shortLabel: "Join", icon: CloudDownload },
        { id: "servers", label: "Host", shortLabel: "Host", icon: Server },
      ],
    },
    {
      title: "Advanced",
      items: [
        ...(isAdvanced && advanced.showCaptures
          ? [{ id: "captures" as NavTab, label: "Captures", shortLabel: "Media", icon: Camera }]
          : []),
        ...((isAdvanced && advanced.showLocalShare) || sharing
          ? [{ id: "network" as NavTab, label: "Local share", shortLabel: "Share", icon: Network }]
          : []),
        ...(isAdvanced && advanced.showModAuthorTools
          ? [{ id: "author" as NavTab, label: "Mod Author", shortLabel: "Author", icon: FileJson2 }]
          : []),
      ],
    },
  ];
  const sectionDefs = rawSections.filter((sec) => sec.items.length > 0);
  const groups: NavItemDef[][] = sectionDefs.map((s) => s.items);

  const systemItems: NavItemDef[] = [
    ...(isAdvanced
      ? [
          {
            id: "ai" as NavTab,
            label: "Sync AI",
            shortLabel: "AI",
            icon: Sparkles,
          },
        ]
      : []),
    {
      id: "crashes",
      label: "Help Center",
      shortLabel: "Help",
      icon: CircleHelp,
    },
    {
      id: "settings",
      label: "Settings",
      shortLabel: "Settings",
      icon: Settings,
    },
    { id: "about", label: "About", shortLabel: "About", icon: Info },
  ];

  const itemMenu=useItemMenu();
  const [layout,changeLayout]=useState<{pinned:NavTab[];hidden:NavTab[]}>(()=>
    safeStorageJson<{pinned:NavTab[];hidden:NavTab[]}>(
      "sync.sidebar",
      {pinned:[],hidden:[]},
      (value): value is {pinned:NavTab[];hidden:NavTab[]} => {
        if(!value||typeof value!=="object"||Array.isArray(value))return false;
        const v=value as Record<string,unknown>;
        return Array.isArray(v.pinned)&&v.pinned.every(x=>typeof x==="string")
          &&Array.isArray(v.hidden)&&v.hidden.every(x=>typeof x==="string");
      }
    )
  );
  function arrange(pinned:NavTab[],hidden=layout.hidden){
    changeLayout({pinned,hidden});
    safeStorageSet("sync.sidebar",JSON.stringify({pinned,hidden}));
  }
  const links=groups.flat();
  const pins=layout.pinned.flatMap(id=>links.filter(item=>item.id===id));
  const orderedSections=[
    ...(pins.length ? [{ title: "Pinned", items: pins }] : []),
    ...sectionDefs.map(sec => ({
      title: sec.title,
      items: sec.items.filter(item => !layout.pinned.includes(item.id) && !layout.hidden.includes(item.id)),
    })),
  ].filter(sec => sec.items.length > 0);
  const hasSidebarCustom = layout.pinned.length > 0 || layout.hidden.length > 0;
  const restore=[
    ...links.filter(l=>layout.hidden.includes(l.id)).map((l, idx)=>({label:"Show "+l.label,icon:Eye,dividerBefore:idx===0,
      run:()=>arrange(layout.pinned,layout.hidden.filter(id=>id!==l.id))})),
    ...(hasSidebarCustom ? [{label:"Reset sidebar",icon:RotateCcw,dividerBefore:true,run:()=>arrange([],[])}] : []),
  ];
  function renderNavItem(item: NavItemDef) {
    const movable=links.includes(item);
    const index=layout.pinned.indexOf(item.id);
    const rest=layout.pinned.filter(i=>i!==item.id);
    function shift(delta:number){
      const next=rest.slice();next.splice(index+delta,0,item.id);arrange(next);
    }
    const active = activeTab === item.id;
    const isServer = item.id === "servers";
    const badge =
      item.id === "profiles" && updateCount > 0
        ? { count: updateCount, tone: "amber" as const }
        : item.id === "crashes" && crashCount > 0
        ? { count: crashCount, tone: "rose" as const }
        : null;
    const Icon = item.icon;

    return (
      <button
        key={item.id}
        {...itemMenu(item.label,[
          movable&&{label:index<0?"Pin to top":"Unpin",icon:index<0?Pin:PinOff,run:()=>arrange(index<0?[...layout.pinned,item.id]:rest)},
          index>0&&{label:"Move up",icon:ArrowUp,run:()=>shift(-1)},
          index>=0&&index<layout.pinned.length-1&&{label:"Move down",icon:ArrowDown,run:()=>shift(1)},
          movable&&item.id!=="profiles"&&{label:"Hide from sidebar",icon:EyeOff,run:()=>arrange(rest,[...layout.hidden,item.id])},
          ...restore
        ])}
        type="button"
        onClick={() => navigate(item.id)}
        data-page={item.id}
        aria-label={item.label}
        title={badge ? item.label+" · "+badge.count+(item.id==="profiles"?" mod updates":" crash reports") : compact ? item.label : undefined}
        aria-current={active ? "page" : undefined}
        className={`group relative w-full rounded-lg transition-all ${
          compact
            ? "flex flex-col items-center justify-center py-1.5 px-1 gap-1"
            : "flex items-center justify-between px-2.5 py-1.5"
        } ${
          active
            ? "bg-white/[0.09] text-zinc-50 shadow-[inset_0_1px_0_rgba(255,255,255,0.08)]"
            : "text-zinc-400 hover:text-zinc-100 hover:bg-white/[0.045]"
        }`}
      >
        {active && (
          <span
            className={`absolute left-0 top-2 bottom-2 w-[2.5px] rounded-r-full ${
              isServer ? "bg-emerald-400" : "bg-amber-400"
            }`}
          />
        )}

        <span
          className={`flex items-center ${
            compact ? "flex-col gap-1" : "gap-2.5 min-w-0"
          }`}
        >
          <Icon aria-hidden="true" strokeWidth={1.8} className={`w-4 h-4 shrink-0 ${active ? "text-amber-300" : "text-zinc-400 group-hover:text-zinc-200"}`} />
          <span
            className={
              compact
                ? "text-[10px] font-medium leading-none"
                : "text-[12.5px] font-medium truncate"
            }
          >
            {compact ? item.shortLabel : item.label}
          </span>
        </span>

        {((item.id === "servers" && hostActive) || (item.id === "network" && sharing)) && (
          <span
            title={item.id === "network" ? "Local LAN Share Active" : "Server or Sync Host Running"}
            className={`${
              compact ? "absolute top-1.5 right-1.5" : ""
            } w-1.5 h-1.5 rounded-full bg-emerald-400 shadow-[0_0_6px_rgba(52,211,153,0.9)]`}
          />
        )}

        {badge && (
          <span
            className={`${
              compact
                ? "absolute top-1 right-1 min-w-[14px] h-[14px] px-1"
                : "px-1.5 py-0.2"
            } text-[10px] rounded-full font-semibold flex items-center justify-center ${
              badge.tone === "amber"
                ? "bg-amber-500/20 text-amber-300"
                : "bg-rose-500/20 text-rose-300"
            }`}
          >
            {badge.count}
          </span>
        )}
      </button>
    );
  }

  return (
    <aside data-compact={compact}
      className={`shrink-0 border-r border-white/[0.06] bg-[linear-gradient(to_bottom,rgba(10,11,16,.35)_44px,rgba(8,9,14,.78)_44px)] backdrop-blur-[3px] flex flex-col transition-all duration-150 select-none ${
        compact ? "w-[62px]" : "w-[196px]"
      }`}
    >
      {/* Blended Frameless Top Drag Area */}
      <div
        data-tauri-drag-region
        className={`h-11 shrink-0 border-b border-white/[0.06] flex items-center ${
          compact ? "justify-center px-2" : "justify-between px-3"
        }`}
      >
        <div data-tauri-drag-region className="flex items-center gap-2 min-w-0 rounded-md text-zinc-100 [&>*]:pointer-events-none">
          <img src="/dragonwilds-sync.svg" width="24" height="24" alt="" className="shrink-0" />
          {!compact && <span className="whitespace-nowrap text-xs font-semibold tracking-tight">
            Dragonwilds: <span className="text-[#feeaa1]">Sync</span>
          </span>}
        </div>
        <button
          type="button"
          onClick={toggleCompact}
          aria-label={compact ? "Expand navigation" : "Collapse navigation"}
          title={compact ? "Expand navigation" : "Collapse navigation"}
          className="p-1.5 rounded-md text-zinc-500 hover:text-zinc-200 hover:bg-white/[0.06] transition-colors"
        >
          <PanelLeftClose className={compact ? "w-[14px] h-[14px] rotate-180" : "w-[15px] h-[15px]"} strokeWidth={1.75} />
        </button>
      </div>

      <button type="button" {...itemMenu("Sidebar",restore)} aria-label="Find a menu or setting" title="Find in Sync (Ctrl+K) · Right-click to restore sidebar items" aria-keyshortcuts="Control+k" onClick={find}
        className="mx-2 mt-2.5 flex shrink-0 items-center justify-center gap-2 rounded-lg border border-white/[0.09] bg-white/[0.03] px-2.5 py-1.5 text-xs text-zinc-400 hover:border-white/20 hover:bg-white/[0.06] hover:text-zinc-100 transition-colors">
        <Search size={13}/>{!compact&&<><span>Quick search</span><kbd className="ml-auto rounded border border-white/10 bg-black/30 px-1 py-0.5 text-[9.5px] text-zinc-500">Ctrl K</kbd></>}
      </button>
      <nav className="flex-1 py-2.5 px-2 overflow-y-auto flex flex-col justify-between gap-3">
        <div className="space-y-3">
          {orderedSections.map(sec => (
            <div key={sec.title} className="space-y-0.5">
              {!compact && (
                <div className="px-2.5 pb-0.5 text-[9.5px] font-semibold uppercase tracking-[0.1em] text-zinc-500/85">
                  {sec.title}
                </div>
              )}
              {sec.items.map(renderNavItem)}
            </div>
          ))}
        </div>

        <div className="space-y-0.5 pt-2.5 border-t border-white/[0.06]">
          {!compact && (
            <div className="px-2.5 pb-0.5 text-[9.5px] font-semibold uppercase tracking-[0.1em] text-zinc-500/85">
              System
            </div>
          )}
          {systemItems.map(renderNavItem)}
        </div>
      </nav>

      {/* Normal / Advanced View Switch */}
      <div className="px-2 pb-2 shrink-0">
        {compact ? (
          <button
            type="button"
            onClick={() => setUiMode(isAdvanced ? "normal" : "advanced")}
            title={
              isAdvanced
                ? "Advanced View active — click for clean Normal View"
                : "Normal View active — click to unlock Advanced View controls"
            }
            aria-label={isAdvanced ? "Switch to Normal View" : "Switch to Advanced View"}
            className={`w-full rounded-lg border py-1.5 flex flex-col items-center justify-center gap-0.5 text-[9.5px] font-semibold transition-colors ${
              isAdvanced
                ? "border-amber-400/35 bg-amber-400/12 text-amber-200 hover:bg-amber-400/20"
                : "border-white/10 bg-white/[.03] text-zinc-400 hover:bg-white/[.07] hover:text-zinc-200"
            }`}
          >
            <Wrench size={13} />
            <span>{isAdvanced ? "Adv" : "Simple"}</span>
          </button>
        ) : (
          <div
            role="group"
            aria-label="Interface complexity mode"
            className="grid grid-cols-2 rounded-lg border border-white/[.08] bg-black/30 p-0.5 text-[10.5px] font-medium"
          >
            <button
              type="button"
              aria-pressed={!isAdvanced}
              onClick={() => setUiMode("normal")}
              title="Clean, uncluttered everyday interface"
              className={`rounded-md py-1 transition-colors ${
                !isAdvanced
                  ? "bg-white/[.12] text-zinc-100 font-semibold shadow-sm"
                  : "text-zinc-400 hover:text-zinc-200"
              }`}
            >
              Normal
            </button>
            <button
              type="button"
              aria-pressed={isAdvanced}
              onClick={() => setUiMode("advanced")}
              title="Show all power-user toolbars, dependency pills, batch controls & tools"
              className={`rounded-md py-1 inline-flex items-center justify-center gap-1 transition-colors ${
                isAdvanced
                  ? "bg-amber-400/20 text-amber-200 font-semibold"
                  : "text-zinc-400 hover:text-zinc-200"
              }`}
            >
              <Wrench size={10} />
              Advanced
            </button>
          </div>
        )}
      </div>

      <div id="sidebar-store-slot">
        <div className="sidebar-footer-bar">
          {!dedicated && (
            <button type="button"
              className={`active-store ${gamePid?.running ? "!border-emerald-400/45 !bg-emerald-500/15 !text-emerald-200" : ""}`}
              onClick={onStoreMenu}
              aria-label={"Storefront · "+store.label+(gamePid?.running ? ` · Running PID ${gamePid.pid}` : "")} aria-haspopup="menu"
              aria-controls={storeMenuOpen?"store-menu":undefined} aria-expanded={storeMenuOpen}
              disabled={storeBusy} onKeyDown={e=>{if(e.key==="ArrowUp"&&!storeMenuOpen){e.preventDefault();onStoreMenu()}}}
              title={store.label+" · "+(gamePid?.running ? `Game running (PID ${gamePid.pid})` : (installation?.isValid ? (activeStore==="gamepass"?"WinGDK":"Win64") : "Game not found"))}>
              <span className="store-id">
                <span className="relative inline-flex items-center justify-center shrink-0">
                  <img src={store.icon} width="16" height="16" alt=""
                    className={gamePid?.running ? "drop-shadow-[0_0_6px_rgba(52,211,153,0.95)] brightness-125" : ""} />
                  {gamePid?.running && (
                    <span className="absolute -top-0.5 -right-1 w-2 h-2 rounded-full bg-emerald-400 ring-2 ring-[#08090e] shadow-[0_0_6px_rgba(52,211,153,0.95)]" />
                  )}
                </span>
                {!compact && <span className="truncate">{store.label}</span>}
              </span>
              {!compact && <span className={`store-build ${gamePid?.running ? "!text-emerald-300 font-semibold" : ""}`}>
                {gamePid?.running ? `PID ${gamePid.pid}` : (installation?.isValid ? (activeStore==="gamepass"?"WinGDK":"Win64") : "Not found")}
              </span>}
            </button>
          )}
          <button type="button" className="active-profile-btn" onClick={onProfileMenu}
            aria-label="Sync Profile & Vault"
            disabled={storeBusy}
            title={`Sync Profile & Accounts · Nexus: ${nexusConfigured ? "Connected" : "Not linked"} · CurseForge: ${curseforgeConfigured ? "Connected" : "Not linked"}`}>
            <span className="relative inline-flex items-center justify-center shrink-0">
              <User size={15} strokeWidth={1.85} />
              <span
                className={`absolute -top-0.5 -right-1 w-2 h-2 rounded-full ring-2 ring-[#08090e] ${
                  nexusConfigured || curseforgeConfigured ? "bg-emerald-400" : "bg-amber-400/80"
                }`}
              />
            </span>
            {!compact && <span>Profile</span>}
          </button>
        </div>
      </div>
    </aside>
  );
}
