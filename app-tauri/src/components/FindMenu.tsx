import { useEffect, useRef, useState } from "react";
import {
  Box,
  CircleHelp,
  Compass,
  Database,
  FileJson2,
  Globe2,
  House,
  Keyboard,
  KeyRound,
  Layers,
  Search,
  Server,
  Settings,
  SlidersHorizontal,
  Smartphone,
  Sparkles,
  X,
  Youtube,
} from "lucide-react";
import { useAdvancedSettings } from "../lib/advancedSettings";
import type { ModRecord, NavTab } from "../types";

export const settingsTerms = {
  game: "game setup store folder paths detect Steam Epic Xbox Game Pass UE4SS RuneSchema Settings Menu core frameworks loaders",
  mods: "mod sources Nexus CurseForge key API nxm downloads fingerprint save scan",
  notifications: "alerts notifications launcher mod updates Nexus CurseForge news popups boards youtube frameworks poll",
  launch: "launch play startup minimize HUD hotkeys tray",
  companion: "game integration companion overlay bridge hotkey",
  appearance: "appearance background theme light dark glass acrylic transparent transparency opacity depth osrs glam 80s splash display intro controller handheld scaling",
  storage: "storage folders backups staging directory",
  multiplayer: "multiplayer server sync port discovery sync profile .sync pairing code transfer android phone mobile qr push companion",
  privacy: "browser privacy ad blocker cookies passwords autofill",
  discord: "Discord rich presence activity",
  chat: "AI chat support assistant models API keys Gemini OpenAI Ollama",
  mcp: "MCP server model context protocol json rpc bearer token antigravity claude desktop cursor permissions read write full control auto start",
  advanced: "advanced power user developer mod author FOMOD builder quick build save manifest override local version match online fingerprint save trace manual nxm curseforge link github tools captures media record screenshot clips video gif local share LAN network",
};
export type Category = keyof typeof settingsTerms;
export type SaveTab = "builder" | "cleanup" | "worlds" | "rssaves" | "convert" | "clean" | "backups";
export type Destination = {
  page: NavTab;
  label: string;
  terms?: string;
  category?: Category;
  syncFile?: string;
  save?: SaveTab;
  author?: "home" | "publish" | "bugs" | "youtube" | "studio" | "quick" | "manifest" | "audit";
  action?: "connections" | "frameworks" | "mobile";
  aiSubView?: "chat" | "images";
};
export const matchesTerms = (text: string, q: string) =>
  q
    .toLowerCase()
    .trim()
    .split(/\s+/)
    .every((word) => text.toLowerCase().includes(word));

export const FIND_MENU_ITEMS: Destination[] = [
  { page: "profiles", label: "Profiles & Mods", terms: "install drop archive zip update history load order enable disable deploy status" },
  { page: "gamesettings", label: "Game Settings (GameUserSettings.ini & Engine.ini)", terms: "game settings resolution graphics fps vsync audio camera gameplay accessibility ini engine scalability" },
  { page: "keybinds", label: "Keybinds & Interactive Keyboard", terms: "keybinds hotkeys keyboard remap conflicts settings menu mod menu ue4ss input ini" },
  { page: "settings", category: "game", action: "frameworks", label: "Core Frameworks (UE4SS · RuneSchema · Settings Menu · Mod Menu)", terms: "ue4ss runeschema settings menu mod menu optional loader install update repair rssaves" },
  { page: "nexus", label: "Mod Browser", terms: "search download nexus curseforge browse website" },
  { page: "home", action: "connections", label: "Connections & API Keys (Sync Profile)", terms: "accounts nexus curseforge github youtube token vault api keys author credentials usb sync profile" },
  { page: "home", action: "mobile", label: "Android & Phone Companion (QR Pair & Push Mods)", terms: "android phone mobile companion qr code pin tailscale push zip download keys reply bugs discussions" },
  { page: "saves", save: "rssaves", label: "RSSaves (RuneSchema Save Extensions)", terms: "rssaves j4ssaves runeschema sqlite sidecar recovery vault backup restore" },
  { page: "saves", save: "clean", label: "Clean Save", terms: "character remove mods vanilla restore rssaves j4ssaves" },
  { page: "ai", aiSubView: "chat", label: "Sync AI Assistant", terms: "ai chat assistant gemini claude openai grok ollama deepseek mod author draft" },
  { page: "ai", aiSubView: "images", label: "AI Image Studio (Generate & Edit Art)", terms: "ai image art cover banner icon screenshot edit gemini imagen openai dall-e grok" },
  { page: "settings", category: "mcp", label: "MCP Server & Rules (Read / Write / Full Control)", terms: "mcp model context protocol json rpc bearer token antigravity claude desktop cursor auto start read write full control" },
  { page: "crashes", label: "Help Center", terms: "crash reports logs export zip AI chat analysis support certainty assets" },
  { page: "servers", label: "Host", terms: "dedicated server profile console steamcmd install" },
  { page: "settings", category: "mods", label: "Mod sources" },
  { page: "settings", category: "notifications", label: "Notifications & Polling" },
  { page: "settings", category: "chat", label: "AI chat" },
  { page: "saves", save: "worlds", label: "Saves & Worlds", terms: "characters delete backup" },
  { page: "saves", save: "cleanup", label: "Clean World", terms: "buildings reset" },
  { page: "saves", save: "builder", label: "Save Builder", terms: "recovery items inventory journal recipes unlock" },
  { page: "saves", save: "convert", label: "Convert save", terms: "store character type world" },
  { page: "saves", save: "backups", label: "Backups & Rollback", terms: "restore" },
  { page: "home", label: "Home & Community (Collections · News)", terms: "launch play news community discord collections maxxfilth tats notes" },
  { page: "captures", label: "Captures", terms: "media clips screenshots GIF edit video" },
  { page: "sync", label: "Join & Sync", terms: "multiplayer connect" },
  { page: "network", label: "Local share", terms: "LAN network" },
  { page: "author", author: "home", label: "Mod Author Home", terms: "mod author hub tiles manage publish edit package" },
  { page: "author", author: "publish", label: "Mod Management & Pages (Nexus ↔ CurseForge)", terms: "mod author edit page bbcode html port parity gallery templates upload release github" },
  { page: "author", author: "bugs", label: "Consolidated Bug Triage (Nexus Mods)", terms: "bug reports bugs triage acknowledge replies nexus fixed known issue" },
  { page: "author", author: "youtube", label: "YouTube Upload Suite & Studio Center", terms: "youtube upload video oauth studio showcase trailer thumbnail embed mod author" },
  { page: "author", author: "studio", label: "FOMOD Builder", terms: "mod author project installer export choices" },
  { page: "author", author: "quick", label: "Quick Build", terms: "mod author FOMOD archive" },
  { page: "author", author: "manifest", label: "Save Manifest", terms: "mod author fingerprint save IDs" },
  { page: "author", author: "audit", label: "Mod Audit & Similarity", terms: "mod author forensic compare pak blueprints theft similarity" },
  { page: "settings", category: "game", label: "Game setup" },
  { page: "settings", category: "launch", label: "Launch & HUD" },
  { page: "settings", category: "companion", label: "Game Integration" },
  { page: "settings", category: "advanced", label: "Captures & Local Share", terms: "captures sharing record screenshot clips video gif local share LAN network" },
  { page: "settings", category: "appearance", label: "Appearance" },
  { page: "settings", category: "storage", label: "Storage & backups" },
  { page: "settings", category: "multiplayer", label: "Multiplayer" },
  { page: "settings", category: "multiplayer", label: "Sync Profile", terms: "import open encrypted .sync file pair code", syncFile: "" },
  { page: "settings", category: "privacy", label: "Browser privacy" },
  { page: "settings", category: "discord", label: "Discord" },
  { page: "settings", category: "advanced", label: "Advanced settings" },
  { page: "about", label: "About", terms: "version launcher" },
];

function iconForDestination(d: Destination & { mod?: ModRecord }) {
  if (d.action === "connections") return KeyRound;
  if (d.action === "mobile") return Smartphone;
  if (d.action === "frameworks") return Box;
  if (d.author === "youtube") return Youtube;
  if (d.save === "rssaves") return Database;
  if (d.author) return FileJson2;
  if (d.category) return Settings;
  switch (d.page) {
    case "profiles": return Layers;
    case "nexus": return Compass;
    case "saves": return Globe2;
    case "gamesettings": return SlidersHorizontal;
    case "keybinds": return Keyboard;
    case "ai": return Sparkles;
    case "crashes": return CircleHelp;
    case "servers":
    case "sync": return Server;
    case "home": return House;
    default: return Settings;
  }
}

export function FindMenu({
  pick,
  close,
  sharing,
  mods,
  update,
}: {
  mods: ModRecord[];
  update: (m: ModRecord) => void;
  pick: (item: Destination) => void;
  close: () => void;
  sharing: boolean;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const advanced = useAdvancedSettings();
  const [query, search] = useState("");
  const [index, highlight] = useState(0);
  const list: (Destination & { mod?: ModRecord })[] = FIND_MENU_ITEMS.filter(
    (i) =>
      (advanced.showLocalShare || sharing || i.page !== "network") &&
      (advanced.showCaptures || i.page !== "captures") &&
      (advanced.showModAuthorTools || i.page !== "author") &&
      matchesTerms([i.label, i.page, i.terms, i.category && settingsTerms[i.category]].join(" "), query)
  );
  if (query.trim().length >= 2)
    for (const m of mods) {
      if (matchesTerms([m.name, m.author, m.folderName, "update mod manual online"].join(" "), query))
        list.push({ page: "profiles", label: "Update " + m.name, mod: m });
      if (list.length >= 40) break;
    }
  const choose = (d: Destination & { mod?: ModRecord }) => (d.mod ? update(d.mod) : pick(d));
  useEffect(() => {
    const d = dialog.current!;
    d.showModal();
    d.querySelector("input")?.focus();
    return () => d.close();
  }, []);
  useEffect(() => {
    dialog.current?.querySelector("[data-current=true]")?.scrollIntoView({ block: "nearest" });
  }, [index, query]);

  return (
    <dialog
      ref={dialog}
      onCancel={close}
      aria-label="Find in Sync"
      className="m-auto w-[min(560px,93vw)] border border-white/10 rounded-2xl bg-[#14151a] text-zinc-100 shadow-2xl backdrop:bg-black/70"
    >
      <div className="flex gap-3 items-center p-4 border-b border-white/10">
        <Search className="text-amber-200" size={17} />
        <input
          aria-label="Find a menu or setting"
          placeholder="Jump to any view, framework, tool, or setting…"
          className="flex-1 min-w-0 bg-transparent outline-none text-sm"
          value={query}
          onChange={(e) => {
            search(e.target.value);
            highlight(0);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && list[index]) choose(list[index]);
            if (list.length && ["ArrowDown", "ArrowUp"].includes(e.key)) {
              e.preventDefault();
              highlight((i) => (i + (e.key === "ArrowDown" ? 1 : -1) + list.length) % list.length);
            }
          }}
        />
        <button aria-label="Close search" onClick={close}>
          <X size={16} />
        </button>
      </div>
      <div className="max-h-[55vh] overflow-y-auto p-2">
        {list.map((i, n) => {
          const Icon = iconForDestination(i);
          return (
            <button
              key={i.mod?.id ?? i.page + i.label}
              onClick={() => choose(i)}
              data-current={index === n}
              className="w-full flex items-center justify-between gap-2 px-3 py-2.5 rounded-lg text-[13px] hover:bg-white/5 data-[current=true]:text-amber-200 data-[current=true]:bg-amber-200/10"
            >
              <span className="flex items-center gap-2.5 min-w-0">
                <Icon size={14} className="shrink-0 opacity-75" />
                <span className="truncate">{i.label}</span>
              </span>
              <span className="text-zinc-400 text-xs shrink-0">
                {i.mod
                  ? "Active profile"
                  : i.action === "connections"
                    ? "Connections"
                    : i.action === "mobile"
                      ? "Android Companion"
                      : i.action === "frameworks"
                      ? "Core Frameworks"
                      : i.author
                        ? "Mod Author"
                        : i.category
                          ? "Settings"
                          : i.save
                            ? "Saves & Worlds"
                            : "Launcher"}
              </span>
            </button>
          );
        })}
        {!list.length && (
          <p className="p-4 text-sm text-zinc-400">
            No matches. Try “frameworks”, “rssaves”, “youtube”, “author”, or “backup”.
          </p>
        )}
      </div>
      <div className="flex items-center justify-between px-4 py-2 border-t border-white/[0.07] text-[10.5px] text-zinc-500">
        <span>↑↓ Navigate · Enter Open · Esc Close</span>
        <span>Alt+← / Alt+→ History</span>
      </div>
    </dialog>
  );
}
