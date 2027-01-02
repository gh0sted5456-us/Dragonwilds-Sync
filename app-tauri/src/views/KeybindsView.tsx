import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronUp,
  Keyboard,
  Loader2,
  Mouse,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Sparkles,
  X,
} from "lucide-react";
import { api } from "../lib/tauri";
import type { GamePlatform, KeybindEntry, KeybindsSnapshot } from "../types";

interface Props {
  activeStore: GamePlatform;
  onNotify?: (msg: string) => void;
}

interface KeyDef {
  id: string;
  label: string;
  width?: number; // exact ANSI unit width (every main row sums to 15)
}

// Function row: 15 units total (Esc 1.2 + gap + F1-F4 + gap + F5-F8 + gap + F9-F12)
const FN_ROW: (KeyDef | { gap: number })[] = [
  { id: "Escape", label: "Esc", width: 1.2 },
  { gap: 0.6 },
  { id: "F1", label: "F1", width: 1 },
  { id: "F2", label: "F2", width: 1 },
  { id: "F3", label: "F3", width: 1 },
  { id: "F4", label: "F4", width: 1 },
  { gap: 0.6 },
  { id: "F5", label: "F5", width: 1 },
  { id: "F6", label: "F6", width: 1 },
  { id: "F7", label: "F7", width: 1 },
  { id: "F8", label: "F8", width: 1 },
  { gap: 0.6 },
  { id: "F9", label: "F9", width: 1 },
  { id: "F10", label: "F10", width: 1 },
  { id: "F11", label: "F11", width: 1 },
  { id: "F12", label: "F12", width: 1 },
];

// Every main ANSI row sums to exactly 15.0 units so nothing can ever overflow or overlap
const MAIN_ROWS: KeyDef[][] = [
  [
    { id: "Tilde", label: "`", width: 1 },
    { id: "1", label: "1", width: 1 },
    { id: "2", label: "2", width: 1 },
    { id: "3", label: "3", width: 1 },
    { id: "4", label: "4", width: 1 },
    { id: "5", label: "5", width: 1 },
    { id: "6", label: "6", width: 1 },
    { id: "7", label: "7", width: 1 },
    { id: "8", label: "8", width: 1 },
    { id: "9", label: "9", width: 1 },
    { id: "0", label: "0", width: 1 },
    { id: "Hyphen", label: "-", width: 1 },
    { id: "Equals", label: "=", width: 1 },
    { id: "BackSpace", label: "Bksp", width: 2 },
  ],
  [
    { id: "Tab", label: "Tab", width: 1.5 },
    { id: "Q", label: "Q", width: 1 },
    { id: "W", label: "W", width: 1 },
    { id: "E", label: "E", width: 1 },
    { id: "R", label: "R", width: 1 },
    { id: "T", label: "T", width: 1 },
    { id: "Y", label: "Y", width: 1 },
    { id: "U", label: "U", width: 1 },
    { id: "I", label: "I", width: 1 },
    { id: "O", label: "O", width: 1 },
    { id: "P", label: "P", width: 1 },
    { id: "LeftBracket", label: "[", width: 1 },
    { id: "RightBracket", label: "]", width: 1 },
    { id: "Backslash", label: "\\", width: 1.5 },
  ],
  [
    { id: "CapsLock", label: "Caps", width: 1.75 },
    { id: "A", label: "A", width: 1 },
    { id: "S", label: "S", width: 1 },
    { id: "D", label: "D", width: 1 },
    { id: "F", label: "F", width: 1 },
    { id: "G", label: "G", width: 1 },
    { id: "H", label: "H", width: 1 },
    { id: "J", label: "J", width: 1 },
    { id: "K", label: "K", width: 1 },
    { id: "L", label: "L", width: 1 },
    { id: "Semicolon", label: ";", width: 1 },
    { id: "Apostrophe", label: "'", width: 1 },
    { id: "Enter", label: "Enter", width: 2.25 },
  ],
  [
    { id: "LeftShift", label: "LShift", width: 2.25 },
    { id: "Z", label: "Z", width: 1 },
    { id: "X", label: "X", width: 1 },
    { id: "C", label: "C", width: 1 },
    { id: "V", label: "V", width: 1 },
    { id: "B", label: "B", width: 1 },
    { id: "N", label: "N", width: 1 },
    { id: "M", label: "M", width: 1 },
    { id: "Comma", label: ",", width: 1 },
    { id: "Period", label: ".", width: 1 },
    { id: "Slash", label: "/", width: 1 },
    { id: "RightShift", label: "RShift", width: 2.75 },
  ],
  [
    { id: "LeftControl", label: "LCtrl", width: 1.5 },
    { id: "LeftAlt", label: "LAlt", width: 1.5 },
    { id: "SpaceBar", label: "Space", width: 9 },
    { id: "RightAlt", label: "RAlt", width: 1.5 },
    { id: "RightControl", label: "RCtrl", width: 1.5 },
  ],
];

const NAV_TOP_ROW: KeyDef[] = [
  { id: "PrintScreen", label: "PrtSc", width: 1 },
  { id: "ScrollLock", label: "ScrLk", width: 1 },
  { id: "Pause", label: "Pause", width: 1 },
];

const NAV_ROWS: KeyDef[][] = [
  [
    { id: "Insert", label: "Ins", width: 1 },
    { id: "Home", label: "Home", width: 1 },
    { id: "PageUp", label: "PgUp", width: 1 },
  ],
  [
    { id: "Delete", label: "Del", width: 1 },
    { id: "End", label: "End", width: 1 },
    { id: "PageDown", label: "PgDn", width: 1 },
  ],
];

const NUMPAD_ROWS: KeyDef[][] = [
  [
    { id: "NumPadSeven", label: "7", width: 1 },
    { id: "NumPadEight", label: "8", width: 1 },
    { id: "NumPadNine", label: "9", width: 1 },
    { id: "Add", label: "+", width: 1 },
  ],
  [
    { id: "NumPadFour", label: "4", width: 1 },
    { id: "NumPadFive", label: "5", width: 1 },
    { id: "NumPadSix", label: "6", width: 1 },
    { id: "Subtract", label: "-", width: 1 },
  ],
  [
    { id: "NumPadOne", label: "1", width: 1 },
    { id: "NumPadTwo", label: "2", width: 1 },
    { id: "NumPadThree", label: "3", width: 1 },
    { id: "Multiply", label: "*", width: 1 },
  ],
  [
    { id: "NumPadZero", label: "0", width: 2 },
    { id: "Decimal", label: ".", width: 1 },
    { id: "Divide", label: "/", width: 1 },
  ],
];

const MOUSE_KEYS: KeyDef[] = [
  { id: "LeftMouseButton", label: "LMB" },
  { id: "RightMouseButton", label: "RMB" },
  { id: "MiddleMouseButton", label: "MMB" },
  { id: "ThumbMouseButton", label: "Mouse 4" },
  { id: "ThumbMouseButton2", label: "Mouse 5" },
  { id: "MouseScrollUp", label: "Wheel ↑" },
  { id: "MouseScrollDown", label: "Wheel ↓" },
];

function browserCodeToCanonicalKey(code: string): string | null {
  if (/^Key([A-Z])$/.test(code)) return code.slice(3);
  if (/^Digit([0-9])$/.test(code)) return code.slice(5);
  if (/^F([1-9]|1[0-2])$/.test(code)) return code;
  const map: Record<string, string> = {
    Space: "SpaceBar",
    Escape: "Escape",
    Tab: "Tab",
    CapsLock: "CapsLock",
    ShiftLeft: "LeftShift",
    ShiftRight: "RightShift",
    ControlLeft: "LeftControl",
    ControlRight: "RightControl",
    AltLeft: "LeftAlt",
    AltRight: "RightAlt",
    Enter: "Enter",
    NumpadEnter: "Enter",
    Backspace: "BackSpace",
    Insert: "Insert",
    Delete: "Delete",
    Home: "Home",
    End: "End",
    PageUp: "PageUp",
    PageDown: "PageDown",
    ArrowUp: "Up",
    ArrowDown: "Down",
    ArrowLeft: "Left",
    ArrowRight: "Right",
    PrintScreen: "PrintScreen",
    ScrollLock: "ScrollLock",
    Pause: "Pause",
    Backquote: "Tilde",
    Minus: "Hyphen",
    Equal: "Equals",
    BracketLeft: "LeftBracket",
    BracketRight: "RightBracket",
    Backslash: "Backslash",
    Semicolon: "Semicolon",
    Quote: "Apostrophe",
    Comma: "Comma",
    Period: "Period",
    Slash: "Slash",
    Numpad0: "NumPadZero",
    Numpad1: "NumPadOne",
    Numpad2: "NumPadTwo",
    Numpad3: "NumPadThree",
    Numpad4: "NumPadFour",
    Numpad5: "NumPadFive",
    Numpad6: "NumPadSix",
    Numpad7: "NumPadSeven",
    Numpad8: "NumPadEight",
    Numpad9: "NumPadNine",
    NumpadAdd: "Add",
    NumpadSubtract: "Subtract",
    NumpadMultiply: "Multiply",
    NumpadDivide: "Divide",
    NumpadDecimal: "Decimal",
  };
  return map[code] ?? null;
}

function prettyKey(canonical: string): string {
  const map: Record<string, string> = {
    SpaceBar: "Space",
    LeftShift: "L-Shift",
    RightShift: "R-Shift",
    LeftControl: "L-Ctrl",
    RightControl: "R-Ctrl",
    LeftAlt: "L-Alt",
    RightAlt: "R-Alt",
    BackSpace: "Backspace",
    LeftMouseButton: "Left Click",
    RightMouseButton: "Right Click",
    MiddleMouseButton: "Middle Click",
    ThumbMouseButton: "Mouse 4",
    ThumbMouseButton2: "Mouse 5",
    MouseScrollUp: "Wheel Up",
    MouseScrollDown: "Wheel Down",
    Tilde: "` / ~",
    Hyphen: "-",
    Equals: "=",
    LeftBracket: "[",
    RightBracket: "]",
    Backslash: "\\",
    Semicolon: ";",
    Apostrophe: "'",
    Comma: ",",
    Period: ".",
    Slash: "/",
    NumPadZero: "Num 0",
    NumPadOne: "Num 1",
    NumPadTwo: "Num 2",
    NumPadThree: "Num 3",
    NumPadFour: "Num 4",
    NumPadFive: "Num 5",
    NumPadSix: "Num 6",
    NumPadSeven: "Num 7",
    NumPadEight: "Num 8",
    NumPadNine: "Num 9",
  };
  return map[canonical] ?? (canonical || "Unbound");
}

function sourceBadge(source: string) {
  switch (source) {
    case "game":
      return {
        label: "Game",
        pill: "bg-amber-400/15 text-amber-200 border-amber-400/30",
        dot: "bg-amber-400",
        cap: "border-amber-400/40 bg-amber-400/[0.08] text-amber-100",
      };
    case "settingsmenu":
      return {
        label: "Settings Menu",
        pill: "bg-emerald-400/15 text-emerald-200 border-emerald-400/30",
        dot: "bg-emerald-400",
        cap: "border-emerald-400/45 bg-emerald-400/[0.09] text-emerald-100",
      };
    case "modmenu":
      return {
        label: "Mod Menu",
        pill: "bg-violet-400/15 text-violet-200 border-violet-400/30",
        dot: "bg-violet-400",
        cap: "border-violet-400/45 bg-violet-400/[0.09] text-violet-100",
      };
    default:
      return {
        label: "UE4SS",
        pill: "bg-sky-400/15 text-sky-200 border-sky-400/30",
        dot: "bg-sky-400",
        cap: "border-sky-400/45 bg-sky-400/[0.09] text-sky-100",
      };
  }
}

export function KeybindsView({ activeStore, onNotify }: Props) {
  const [snapshot, setSnapshot] = useState<KeybindsSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [savingId, setSavingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sourceFilter, setSourceFilter] = useState<
    "all" | "game" | "settingsmenu" | "modmenu" | "ue4ss" | "conflicts"
  >("all");
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const [capturing, setCapturing] = useState<KeybindEntry | null>(null);
  const [assignOpen, setAssignOpen] = useState(false);
  const [assignQuery, setAssignQuery] = useState("");
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerSearch, setDrawerSearch] = useState("");
  const popupRef = useRef<HTMLDivElement>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const snap = await api.scanAllKeybinds(activeStore);
      setSnapshot(snap);
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  }, [activeStore]);

  useEffect(() => {
    void load();
  }, [load]);

  const applyRemap = useCallback(
    async (entry: KeybindEntry, newKey: string, modifiers: string[] = []) => {
      setSavingId(entry.id);
      setCapturing(null);
      setAssignOpen(false);
      setAssignQuery("");
      setError(null);
      try {
        const next = await api.saveKeybindRemap({
          id: entry.id,
          newKey,
          modifiers,
          platform: activeStore,
        });
        setSnapshot(next);
        setActiveKey(newKey);
        onNotify?.(`Remapped "${entry.label}" to ${prettyKey(newKey)}.`);
      } catch (e) {
        setError(String(e));
      } finally {
        setSavingId(null);
      }
    },
    [activeStore, onNotify]
  );

  // Live keyboard capture when remapping an action
  useEffect(() => {
    if (!capturing) return;
    const onKeyDown = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.code === "Escape" && !e.shiftKey && !e.ctrlKey && !e.altKey) {
        setCapturing(null);
        return;
      }
      const canonical = browserCodeToCanonicalKey(e.code);
      if (!canonical) return;
      const mods: string[] = [];
      if (e.ctrlKey && !canonical.includes("Control")) mods.push("Ctrl");
      if (e.shiftKey && !canonical.includes("Shift")) mods.push("Shift");
      if (e.altKey && !canonical.includes("Alt")) mods.push("Alt");
      void applyRemap(capturing, canonical, mods);
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [capturing, applyRemap]);

  // Close key popup on Escape (when not capturing)
  useEffect(() => {
    if (!activeKey || capturing) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setActiveKey(null);
        setAssignOpen(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [activeKey, capturing]);

  const byKey = useMemo(() => {
    const map = new Map<string, KeybindEntry[]>();
    for (const kb of snapshot?.keybinds ?? []) {
      if (!kb.key) continue;
      const list = map.get(kb.key) ?? [];
      list.push(kb);
      map.set(kb.key, list);
    }
    return map;
  }, [snapshot]);

  const activeKeyBindings = useMemo(
    () => (activeKey ? byKey.get(activeKey) ?? [] : []),
    [activeKey, byKey]
  );

  const assignCandidates = useMemo(() => {
    if (!activeKey) return [];
    const q = assignQuery.trim().toLowerCase();
    return (snapshot?.keybinds ?? [])
      .filter((kb) => kb.editable && kb.key !== activeKey)
      .filter((kb) => {
        if (!q) return true;
        return (
          kb.label.toLowerCase().includes(q) ||
          kb.sourceName.toLowerCase().includes(q) ||
          kb.category.toLowerCase().includes(q)
        );
      })
      .slice(0, 12);
  }, [snapshot, activeKey, assignQuery]);

  const drawerBindings = useMemo(() => {
    const list = snapshot?.keybinds ?? [];
    const q = drawerSearch.trim().toLowerCase();
    return list.filter((kb) => {
      if (sourceFilter === "conflicts" && kb.conflictsWith.length === 0) return false;
      if (
        sourceFilter !== "all" &&
        sourceFilter !== "conflicts" &&
        kb.source !== sourceFilter
      ) {
        return false;
      }
      if (!q) return true;
      return (
        kb.label.toLowerCase().includes(q) ||
        kb.action.toLowerCase().includes(q) ||
        kb.sourceName.toLowerCase().includes(q) ||
        kb.category.toLowerCase().includes(q) ||
        prettyKey(kb.key).toLowerCase().includes(q)
      );
    });
  }, [snapshot, sourceFilter, drawerSearch]);

  function matchesActiveFilter(binds: KeybindEntry[]): boolean {
    if (sourceFilter === "all") return true;
    if (sourceFilter === "conflicts") return binds.some((b) => b.conflictsWith.length > 0);
    return binds.some((b) => b.source === sourceFilter);
  }

  function renderKeyCap(def: KeyDef) {
    const binds = byKey.get(def.id) ?? [];
    const visibleBinds =
      sourceFilter === "all"
        ? binds
        : sourceFilter === "conflicts"
          ? binds.filter((b) => b.conflictsWith.length > 0)
          : binds.filter((b) => b.source === sourceFilter);
    const hasConflict = binds.some((b) => b.conflictsWith.length > 0);
    const isSelected = activeKey === def.id;
    const sources = Array.from(new Set(visibleBinds.map((b) => b.source)));
    const primary = visibleBinds[0];
    const tone = primary ? sourceBadge(primary.source) : null;
    const dimmed = sourceFilter !== "all" && !matchesActiveFilter(binds);

    let styleClass =
      "border-white/[0.08] bg-white/[0.03] text-zinc-400 hover:bg-white/[0.08] hover:text-zinc-100";
    if (!dimmed && hasConflict) {
      styleClass =
        "border-rose-400/75 bg-rose-500/15 text-rose-100 shadow-[0_0_10px_rgba(244,63,94,0.28)]";
    } else if (!dimmed && tone) {
      styleClass = `${tone.cap} hover:brightness-125`;
    }
    if (dimmed) {
      styleClass += " opacity-30";
    }
    if (isSelected) {
      styleClass += " ring-2 ring-amber-300 ring-offset-1 ring-offset-[#0b0d13] z-10";
    }

    const tooltip = binds.length
      ? `${prettyKey(def.id)}: ${binds.map((b) => `${b.label} (${sourceBadge(b.source).label})`).join(" · ")}`
      : `${prettyKey(def.id)} (Unbound — click to assign)`;

    return (
      <button
        key={def.id}
        type="button"
        style={{ flex: `${def.width ?? 1} 1 0%` }}
        title={tooltip}
        onClick={() => {
          if (capturing) {
            void applyRemap(capturing, def.id, []);
          } else {
            setAssignOpen(false);
            setAssignQuery("");
            setActiveKey((prev) => (prev === def.id ? null : def.id));
          }
        }}
        className={`relative h-12 min-w-0 overflow-hidden rounded-lg border px-1.5 py-1 flex flex-col items-start justify-between text-left transition-all select-none ${styleClass}`}
      >
        <div className="w-full flex items-center justify-between gap-0.5 min-w-0">
          <span className="text-[11px] font-semibold leading-none tracking-tight truncate">
            {def.label}
          </span>
          {sources.length > 0 && !dimmed && (
            <span className="flex items-center gap-0.5 shrink-0">
              {sources.slice(0, 3).map((src) => (
                <span
                  key={src}
                  className={`w-1.5 h-1.5 rounded-full ${
                    hasConflict ? "bg-rose-400" : sourceBadge(src).dot
                  }`}
                />
              ))}
            </span>
          )}
        </div>
        <span className="w-full text-[9px] leading-tight truncate opacity-80">
          {!dimmed && visibleBinds.length > 1
            ? `${visibleBinds.length} binds`
            : !dimmed && primary
              ? primary.label.replace(/^[^:]+:\s*/, "")
              : ""}
        </span>
      </button>
    );
  }

  return (
    <div className="max-w-[1280px] mx-auto space-y-4 pb-8">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex items-center gap-2.5">
          <div className="w-9 h-9 rounded-xl bg-amber-400/15 border border-amber-400/30 flex items-center justify-center text-amber-300 shrink-0">
            <Keyboard size={18} />
          </div>
          <div>
            <h1 className="text-xl font-semibold text-zinc-50 tracking-tight">
              Keybinds
            </h1>
            <p className="text-xs text-zinc-400">
              Click any key or mouse button to inspect its bindings and remap live across Game, Settings Menu, Mod Menu, and UE4SS.
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {snapshot && snapshot.conflictCount > 0 && (
            <button
              type="button"
              onClick={() => {
                setSourceFilter("conflicts");
                setDrawerOpen(true);
              }}
              className="inline-flex h-8 items-center justify-center gap-1.5 px-3 rounded-lg text-xs font-medium whitespace-nowrap bg-rose-500/15 hover:bg-rose-500/25 border border-rose-400/40 text-rose-200 transition-colors"
            >
              <AlertTriangle size={14} />
              {snapshot.conflictCount} Conflict{snapshot.conflictCount === 1 ? "" : "s"}
            </button>
          )}
          <button
            type="button"
            onClick={() => void load()}
            disabled={loading}
            className="inline-flex h-8 items-center justify-center gap-1.5 px-3 rounded-lg text-xs font-medium whitespace-nowrap bg-white/[0.04] hover:bg-white/[0.08] border border-white/[0.08] text-zinc-200 disabled:opacity-50 transition-colors"
          >
            <RefreshCw size={14} className={loading ? "animate-spin" : ""} />
            Rescan
          </button>
        </div>
      </div>

      {error && (
        <div className="rounded-xl border border-rose-500/35 bg-rose-500/10 px-4 py-3 text-xs text-rose-200">
          {error}
        </div>
      )}

      {/* Live Key Capture Banner */}
      {capturing && (
        <div className="rounded-xl border border-amber-400/55 bg-amber-400/10 px-4 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 text-xs text-amber-100">
            <Sparkles size={15} className="text-amber-300 shrink-0 animate-pulse" />
            <span>
              <strong>Press any key</strong> (or click any key/mouse button below) to remap{" "}
              <strong className="text-amber-300">{capturing.label}</strong>. Press{" "}
              <kbd className="px-1.5 py-0.5 rounded bg-black/40 border border-white/15">Esc</kbd> to cancel.
            </span>
          </div>
          <button
            type="button"
            onClick={() => setCapturing(null)}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-black/30 hover:bg-black/50 border border-white/15 text-xs text-zinc-200"
          >
            <X size={13} />
            Cancel
          </button>
        </div>
      )}

      {/* Source Highlight Filters */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1.5">
          {(
            [
              ["all", "All Sources"],
              ["game", "Game"],
              ["settingsmenu", "Settings Menu"],
              ["modmenu", "Mod Menu & Mods"],
              ["ue4ss", "UE4SS"],
              ["conflicts", "Conflicts"],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setSourceFilter(id)}
              className={`inline-flex h-8 items-center justify-center px-3 rounded-lg text-xs font-medium whitespace-nowrap border transition-colors ${
                sourceFilter === id
                  ? "bg-amber-400/15 text-amber-200 border-amber-400/35"
                  : "bg-white/[0.03] text-zinc-400 border-white/[0.07] hover:text-zinc-100 hover:bg-white/[0.06]"
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-3 text-[11px] text-zinc-400">
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2 h-2 rounded-full bg-amber-400" /> Game
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2 h-2 rounded-full bg-emerald-400" /> Settings Menu
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2 h-2 rounded-full bg-violet-400" /> Mod Menu
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2 h-2 rounded-full bg-sky-400" /> UE4SS
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2 h-2 rounded-full bg-rose-400" /> Conflict
          </span>
        </div>
      </div>

      {/* Visual Interactive Keyboard (mathematically proportioned 15 : 3 : 4 tracks — zero overlap) */}
      <section className="rounded-2xl border border-white/[0.08] bg-[#0e1017]/90 p-4 space-y-3.5 shadow-[0_14px_38px_-20px_rgba(0,0,0,0.85)]">
        {loading ? (
          <div className="flex items-center justify-center py-20 text-zinc-400 text-sm gap-2">
            <Loader2 size={16} className="animate-spin" />
            Scanning Game, Settings Menu, Mod Menu, and UE4SS keybinds…
          </div>
        ) : (
          <>
            <div className="overflow-x-auto pb-1">
              <div
                className="min-w-[960px] grid gap-4 items-stretch"
                style={{ gridTemplateColumns: "minmax(0, 15fr) minmax(0, 3.1fr) minmax(0, 4.1fr)" }}
              >
                {/* Main ANSI Block (15 units wide) */}
                <div className="min-w-0 space-y-1.5">
                  <div className="flex gap-1.5 mb-2">
                    {FN_ROW.map((item, idx) =>
                      "gap" in item ? (
                        <div key={`g-${idx}`} style={{ flex: `${item.gap} 1 0%` }} />
                      ) : (
                        renderKeyCap(item)
                      )
                    )}
                  </div>
                  {MAIN_ROWS.map((row, idx) => (
                    <div key={idx} className="flex gap-1.5">
                      {row.map(renderKeyCap)}
                    </div>
                  ))}
                </div>

                {/* Nav & Arrow Cluster (3 units wide) */}
                <div className="min-w-0 flex flex-col justify-between">
                  <div className="space-y-1.5">
                    <div className="flex gap-1.5 mb-2">{NAV_TOP_ROW.map(renderKeyCap)}</div>
                    {NAV_ROWS.map((row, idx) => (
                      <div key={idx} className="flex gap-1.5">
                        {row.map(renderKeyCap)}
                      </div>
                    ))}
                  </div>
                  <div className="space-y-1.5 pt-2">
                    <div className="grid grid-cols-3 gap-1.5">
                      <div />
                      {renderKeyCap({ id: "Up", label: "↑" })}
                      <div />
                    </div>
                    <div className="grid grid-cols-3 gap-1.5">
                      {renderKeyCap({ id: "Left", label: "←" })}
                      {renderKeyCap({ id: "Down", label: "↓" })}
                      {renderKeyCap({ id: "Right", label: "→" })}
                    </div>
                  </div>
                </div>

                {/* Numpad Cluster (4 units wide) */}
                <div className="min-w-0 flex flex-col justify-end space-y-1.5">
                  <div className="h-12 mb-2 flex items-end pb-1">
                    <span className="text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
                      Numpad
                    </span>
                  </div>
                  {NUMPAD_ROWS.map((row, idx) => (
                    <div key={idx} className="flex gap-1.5">
                      {row.map(renderKeyCap)}
                    </div>
                  ))}
                </div>
              </div>
            </div>

            {/* Mouse Buttons Strip */}
            <div className="pt-3 border-t border-white/[0.06] flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-zinc-400 mr-1 shrink-0">
                <Mouse size={13} /> Mouse:
              </span>
              <div className="flex-1 flex flex-wrap gap-1.5 min-w-0">
                {MOUSE_KEYS.map((m) => (
                  <div key={m.id} className="min-w-[92px] flex-1 max-w-[138px]">
                    {renderKeyCap(m)}
                  </div>
                ))}
              </div>
            </div>
          </>
        )}
      </section>

      {/* Compact Collapsible "Search / All Bindings" Drawer Bar */}
      <div className="rounded-xl border border-white/[0.07] bg-[#101219]/75 overflow-hidden">
        <button
          type="button"
          onClick={() => setDrawerOpen((v) => !v)}
          className="w-full px-4 py-2.5 flex items-center justify-between gap-3 text-xs text-zinc-300 hover:bg-white/[0.03] transition-colors"
        >
          <span className="flex items-center gap-2">
            <Search size={13} className="text-zinc-400" />
            <span className="font-medium">
              Search or Browse All Bindings ({snapshot?.keybinds.length ?? 0})
            </span>
            {snapshot && snapshot.conflictCount > 0 && (
              <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-rose-500/15 text-rose-200 border border-rose-400/35">
                {snapshot.conflictCount} conflict{snapshot.conflictCount === 1 ? "" : "s"}
              </span>
            )}
          </span>
          <span className="inline-flex items-center gap-1 text-[11px] text-zinc-500">
            {drawerOpen ? "Hide list" : "Expand"}
            {drawerOpen ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
          </span>
        </button>

        {drawerOpen && (
          <div className="border-t border-white/[0.06] p-3 space-y-2.5">
            <div className="relative max-w-sm">
              <Search
                size={13}
                className="absolute left-3 top-1/2 -translate-y-1/2 text-zinc-500"
              />
              <input
                type="text"
                value={drawerSearch}
                onChange={(e) => setDrawerSearch(e.target.value)}
                placeholder="Find action, mod, or key…"
                className="w-full pl-8 pr-3 py-1.5 rounded-lg bg-zinc-950/80 border border-white/10 text-xs text-zinc-100 placeholder:text-zinc-500 focus:border-amber-400/50 focus:outline-none"
              />
            </div>

            <div className="max-h-[280px] overflow-y-auto divide-y divide-white/[0.05] rounded-lg border border-white/[0.06] bg-black/20">
              {drawerBindings.length === 0 ? (
                <div className="p-5 text-center text-xs text-zinc-500">
                  No bindings match this filter.
                </div>
              ) : (
                drawerBindings.map((kb) => {
                  const badge = sourceBadge(kb.source);
                  return (
                    <div
                      key={kb.id}
                      className="px-3 py-2 flex items-center justify-between gap-3 text-xs hover:bg-white/[0.03]"
                    >
                      <div className="min-w-0 flex items-center gap-2">
                        <span className="font-medium text-zinc-100 truncate">{kb.label}</span>
                        <span
                          className={`px-1.5 py-0.5 rounded-full border text-[10px] shrink-0 ${badge.pill}`}
                        >
                          {badge.label}
                        </span>
                        {kb.conflictsWith.length > 0 && (
                          <span className="text-[10px] text-rose-300 shrink-0">Conflict</span>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={() => setActiveKey(kb.key || null)}
                        className="px-2 py-0.5 rounded bg-black/45 border border-white/15 font-mono text-[11px] font-semibold text-amber-200 hover:border-amber-400/50 shrink-0"
                      >
                        {prettyKey(kb.key)}
                      </button>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        )}
      </div>

      {/* Floating Mini Window when Clicking Any Key */}
      {activeKey && (
        <div
          className="fixed inset-0 z-40 bg-black/45 backdrop-blur-[2px] flex items-center justify-center p-4"
          onPointerDown={(e) => {
            if (e.target === e.currentTarget && !capturing) {
              setActiveKey(null);
              setAssignOpen(false);
            }
          }}
        >
          <div
            ref={popupRef}
            role="dialog"
            aria-modal="true"
            aria-label={`Key ${prettyKey(activeKey)} bindings`}
            className="w-full max-w-md rounded-2xl border border-white/15 bg-[#13151e] shadow-2xl overflow-hidden"
          >
            {/* Popup Header */}
            <div className="px-4 py-3 border-b border-white/[0.08] flex items-center justify-between gap-3 bg-white/[0.02]">
              <div className="flex items-center gap-2.5 min-w-0">
                <kbd className="px-2.5 py-1 rounded-lg bg-amber-400/15 border border-amber-400/40 font-mono text-xs font-bold text-amber-200 shrink-0">
                  {prettyKey(activeKey)}
                </kbd>
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-zinc-100">
                    {activeKeyBindings.length === 0
                      ? "Unbound Key"
                      : `${activeKeyBindings.length} Binding${activeKeyBindings.length === 1 ? "" : "s"}`}
                  </div>
                  {activeKeyBindings.some((b) => b.conflictsWith.length > 0) && (
                    <div className="text-[11px] text-rose-300 flex items-center gap-1">
                      <AlertTriangle size={11} /> Shared by multiple actions
                    </div>
                  )}
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  setActiveKey(null);
                  setAssignOpen(false);
                }}
                className="p-1 rounded-lg text-zinc-400 hover:text-white hover:bg-white/10"
              >
                <X size={15} />
              </button>
            </div>

            {/* Popup Body */}
            <div className="p-3.5 space-y-2.5 max-h-[60vh] overflow-y-auto">
              {activeKeyBindings.length === 0 ? (
                <p className="text-xs text-zinc-400 py-2 text-center">
                  Nothing is bound to <strong className="text-zinc-200">{prettyKey(activeKey)}</strong> yet.
                </p>
              ) : (
                activeKeyBindings.map((kb) => {
                  const badge = sourceBadge(kb.source);
                  const isRemapping = capturing?.id === kb.id;
                  const isSaving = savingId === kb.id;
                  return (
                    <div
                      key={kb.id}
                      className="rounded-xl border border-white/[0.08] bg-black/30 p-3 space-y-2"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0 space-y-1">
                          <div className="text-[13px] font-semibold text-zinc-100 leading-snug">
                            {kb.label}
                          </div>
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span
                              className={`px-2 py-0.5 rounded-full border text-[10px] font-medium ${badge.pill}`}
                            >
                              {badge.label}
                            </span>
                            <span className="text-[10.5px] text-zinc-500">{kb.category}</span>
                            {kb.isCustom && (
                              <span className="text-[10px] text-amber-300 font-medium">
                                Custom
                              </span>
                            )}
                          </div>
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            disabled={!kb.editable || isSaving}
                            onClick={() => setCapturing(isRemapping ? null : kb)}
                            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium border transition-colors ${
                              isRemapping
                                ? "bg-amber-400 text-zinc-950 border-amber-300"
                                : "bg-white/[0.06] hover:bg-white/[0.12] text-zinc-100 border-white/10"
                            }`}
                          >
                            {isSaving ? (
                              <Loader2 size={12} className="animate-spin" />
                            ) : isRemapping ? (
                              <Check size={12} />
                            ) : null}
                            {isRemapping ? "Press key…" : "Remap"}
                          </button>

                          {kb.isCustom && kb.defaultKey && (
                            <button
                              type="button"
                              disabled={isSaving}
                              title={`Reset to default (${prettyKey(kb.defaultKey)})`}
                              onClick={() => void applyRemap(kb, kb.defaultKey, [])}
                              className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-white/10 border border-white/10"
                            >
                              <RotateCcw size={12} />
                            </button>
                          )}
                        </div>
                      </div>

                      <div
                        className="text-[10px] font-mono text-zinc-500 truncate"
                        title={kb.filePath}
                      >
                        {kb.filePath.split(/[\\/]/).slice(-2).join("/")} · {kb.configKey}
                      </div>
                    </div>
                  );
                })
              )}

              {/* Quick Assign Another Action to This Key */}
              <div className="pt-1 border-t border-white/[0.06]">
                {!assignOpen ? (
                  <button
                    type="button"
                    onClick={() => setAssignOpen(true)}
                    className="w-full py-2 px-3 rounded-lg border border-dashed border-white/15 hover:border-amber-400/45 hover:bg-amber-400/[0.05] text-xs font-medium text-zinc-300 hover:text-amber-200 inline-flex items-center justify-center gap-1.5 transition-colors"
                  >
                    <Plus size={13} />
                    Assign an action to {prettyKey(activeKey)}
                  </button>
                ) : (
                  <div className="space-y-2">
                    <input
                      type="text"
                      autoFocus
                      value={assignQuery}
                      onChange={(e) => setAssignQuery(e.target.value)}
                      placeholder="Type action or mod name to bind here…"
                      className="w-full px-2.5 py-1.5 rounded-lg bg-zinc-950/90 border border-white/15 text-xs text-zinc-100 placeholder:text-zinc-500 focus:border-amber-400/50 focus:outline-none"
                    />
                    <div className="max-h-40 overflow-y-auto divide-y divide-white/[0.05] rounded-lg border border-white/10 bg-black/30">
                      {assignCandidates.map((cand) => (
                        <button
                          key={cand.id}
                          type="button"
                          onClick={() => void applyRemap(cand, activeKey, [])}
                          className="w-full px-2.5 py-1.5 flex items-center justify-between gap-2 text-left text-xs hover:bg-white/[0.07] transition-colors"
                        >
                          <span className="truncate text-zinc-200">{cand.label}</span>
                          <span className="text-[10px] font-mono text-zinc-500 shrink-0">
                            now {prettyKey(cand.key)}
                          </span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
