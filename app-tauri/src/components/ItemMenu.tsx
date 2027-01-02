import { createContext, useContext, useLayoutEffect, useRef, useState } from "react";
import type { ReactNode, KeyboardEvent, MouseEvent } from "react";
import { createPortal } from "react-dom";
import { message } from "./ConfirmationDialog";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { PanelRight, Copy, FolderOpen, MoreHorizontal, type LucideIcon } from "lucide-react";

export type ItemAction = {
  label: string;
  icon: LucideIcon;
  run: () => unknown;
  disabled?: boolean;
  danger?: boolean;
  dividerBefore?: boolean;
};
type Choice = ItemAction | false | undefined | null;
type Popup = {
  row: HTMLElement;
  focus: HTMLElement | null;
  x: number;
  y: number;
  label: string;
  actions: ItemAction[];
};

const MenuVisible = createContext(false);
export function useItemMenuVisible() {
  return useContext(MenuVisible);
}

const OpenMenu = createContext<(popup: Popup) => void>(() => {});

export function fileActions(path: string): ItemAction[] {
  return [
    { label: "Show in folder", icon: FolderOpen, run: () => revealItemInDir(path) },
    { label: "Copy path", icon: Copy, run: () => navigator.clipboard.writeText(path) },
  ];
}

export function useItemMenu() {
  const show = useContext(OpenMenu);
  return (label: string, choices: Choice[]) => {
    function open(e: MouseEvent<HTMLElement> | KeyboardEvent<HTMLElement>) {
      const target = e.target as HTMLElement;
      if (target.closest('input:not([type=checkbox]),textarea,select,[contenteditable=true]')) return;
      e.preventDefault();
      e.stopPropagation();
      const row = e.currentTarget;
      const focus = target.closest<HTMLElement>('button,a,input,[tabindex="0"]')
        ?? row.querySelector<HTMLElement>('button:enabled,a,[tabindex="0"]');
      const rect = (focus ?? row).getBoundingClientRect();
      const pointer = "clientX" in e && (e.clientX || e.clientY);
      const inspect=row.querySelector<HTMLButtonElement>("button[data-inspect]");
      const actions=choices.filter((a): a is ItemAction => !!a);
      if(inspect)actions.unshift({label:"Details",icon:PanelRight,run:()=>inspect.click()});
      if(!actions.length)return;
      show({ row, focus, label, actions,
        x: pointer ? e.clientX : rect.left, y: pointer ? e.clientY : rect.bottom });
    }
    return {
      "data-item-menu": label,
      onContextMenu: open,
      onKeyDown: (e: KeyboardEvent<HTMLElement>) => {
        if (e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey)) open(e);
      },
    };
  };
}

export function MoreActions({name}: {name: string}) {
  return <button type="button" aria-label={"Actions for " + name} aria-haspopup="menu"
    title="More actions" className="shrink-0 rounded-md p-1.5 text-zinc-400 hover:bg-white/10 hover:text-zinc-100"
    onClick={e => {
      e.stopPropagation();
      e.currentTarget.dispatchEvent(new window.MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    }}><MoreHorizontal size={16}/></button>;
}

export function ItemMenus({ children }: { children: ReactNode }) {
  const [popup, setPopup] = useState<Popup | null>(null);
  return <OpenMenu.Provider value={setPopup}>
    <MenuVisible.Provider value={!!popup}>{children}</MenuVisible.Provider>
    {popup && createPortal(<Menu popup={popup} close={() => setPopup(null)} />, document.body)}
  </OpenMenu.Provider>;
}

function Menu({ popup, close }: { popup: Popup; close: () => void }) {
  const menu = useRef<HTMLDivElement>(null);
  function dismiss() {
    close();
    popup.focus?.focus({preventScroll: true});
  }
  useLayoutEffect(() => {
    const el = menu.current!;
    const rect = el.getBoundingClientRect();
    el.style.left = Math.max(6, Math.min(popup.x, innerWidth - rect.width - 6)) + "px";
    el.style.top = Math.max(6, Math.min(popup.y, innerHeight - rect.height - 6)) + "px";
    (el.querySelector<HTMLButtonElement>("button:enabled") ?? el).focus({preventScroll:true});
    const outside = (e: Event) => { if (!el.contains(e.target as Node)) close(); };
    // A scroll event queued before right-click can arrive after the popup opens.
    // Dismiss only when the anchor actually moves.
    const anchor = popup.row.getBoundingClientRect();
    const onScroll = () => {
      const next = popup.row.getBoundingClientRect();
      if (next.x !== anchor.x || next.y !== anchor.y) close();
    };
    const observer = new MutationObserver(() => {
      if (!popup.row.isConnected || popup.row.closest("[inert]") || popup.row.dataset.itemMenu !== popup.label) close();
    });
    observer.observe(document.body,{childList:true,subtree:true,attributes:true,attributeFilter:["inert","data-item-menu"]});
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", close);
    window.addEventListener("blur", close);
    return () => {
      observer.disconnect();
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", close);
      window.removeEventListener("blur", close);
    };
  }, [popup, close]);

  return <div ref={menu} role="menu" tabIndex={-1} aria-label={popup.label}
    className="fixed z-[10000] max-h-[calc(100vh-16px)] w-64 max-w-[calc(100vw-16px)] overflow-y-auto rounded-xl border border-white/15 bg-[#14161e]/95 backdrop-blur-md p-1.5 text-xs text-zinc-100 shadow-2xl"
    onContextMenu={e => e.preventDefault()}
    onKeyDown={e => {
      e.stopPropagation();
      if (e.key === "Escape" || e.key === "Tab") { e.preventDefault(); dismiss(); return; }
      if (!["ArrowUp","ArrowDown","Home","End"].includes(e.key)) return;
      e.preventDefault();
      const buttons = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>("button:enabled"));
      const i = buttons.indexOf(document.activeElement as HTMLButtonElement);
      const j = e.key === "Home" ? 0 : e.key === "End" ? buttons.length-1 : i+(e.key==="ArrowUp"?-1:1);
      buttons[(j+buttons.length)%buttons.length]?.focus();
    }}>
    <div className="mx-1 mb-1 truncate border-b border-white/[0.08] px-2 py-1.5 text-[11px] font-semibold tracking-tight text-zinc-400" title={popup.label}>{popup.label}</div>
    {popup.actions.map(({label, icon: Icon, run, danger, disabled, dividerBefore}, idx) => (
      <div key={label}>
        {dividerBefore && idx > 0 && <hr className="my-1 border-white/[0.08]" />}
        <button type="button" role="menuitem" tabIndex={-1} disabled={disabled}
          className={"group flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left outline-none transition-colors disabled:opacity-45 " +
            (danger
              ? "text-rose-300 enabled:hover:bg-rose-500/15 focus-visible:bg-rose-500/15"
              : "text-zinc-200 enabled:hover:bg-white/[0.09] focus-visible:bg-white/[0.09]")}
          onClick={async () => {
            dismiss();
            try { await run(); }
            catch (error) { await message(String(error), {title: label, kind:"error"}); }
          }}>
          <Icon size={14} className={"shrink-0 " + (danger ? "text-rose-400" : "text-zinc-400 group-hover:text-amber-300")} />
          <span className="truncate">{label}</span>
        </button>
      </div>
    ))}
  </div>;
}
