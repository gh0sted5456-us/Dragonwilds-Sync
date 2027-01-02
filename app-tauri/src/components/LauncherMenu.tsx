import { useEffect, useRef, useState } from "react";
import { Archive, CircleHelp, FileJson2, Globe2, Images, Layers, Pin, Search, Settings, Smartphone, Sparkles, X } from "lucide-react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useAdvancedSettings } from "../lib/advancedSettings";

export const launcherBackgrounds = [
  { name: "Dragonwilds", src: "/helpy/backgrounds/page_bg_raw.jpg" },
  { name: "Into the Wild", src: "/helpy/backgrounds/into-the-wild.jpg" },
  { name: "Ruined Village", src: "/helpy/backgrounds/the-ruined-village.jpg" },
  { name: "Timberlands", src: "/helpy/backgrounds/chop-chop.jpg" },
  { name: "Dragonwilds logo", src: "/helpy/backgrounds/Dragonwilds.jpg" },
];

interface Props {
  open: boolean;
  onClose: () => void;
  onHelp: () => void;
  onBrowse: () => void;
  onInstall: () => void;
  onProfiles: () => void;
  onSaves?: () => void;
  onMobile?: () => void;
  onCaptures: () => void;
  onAi?: () => void;
  onAuthor?: () => void;
  onSettings: () => void;
  background: number;
  onBackground: (index: number) => void;
  busy: boolean;
}

export function LauncherMenu(props: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const advanced = useAdvancedSettings();
  const [pinned, setPinned] = useState(false);
  const [windowError, setWindowError] = useState("");

  useEffect(() => {
    const menu = dialog.current;
    if (props.open && menu && !menu.open) {
      menu.showModal();
      menu.querySelector<HTMLButtonElement>(".launcher-actions button")?.focus();
    }
    if (!props.open && menu?.open) menu.close();
  }, [props.open]);

  const actions = [
    { name: "Browse mods", icon: Search, action: props.onBrowse },
    { name: "Install archive", icon: Archive, action: props.onInstall, disabled: props.busy },
    { name: "Profiles & mods", icon: Layers, action: props.onProfiles },
    ...(props.onSaves ? [{ name: "Saves & worlds", icon: Globe2, action: props.onSaves }] : []),
    ...(props.onMobile ? [{ name: "Phone companion", icon: Smartphone, action: props.onMobile }] : []),
    ...(props.onAi ? [{ name: "Sync AI", icon: Sparkles, action: props.onAi }] : []),
    ...(advanced.showModAuthorTools && props.onAuthor
      ? [{ name: "Mod Author", icon: FileJson2, action: props.onAuthor }]
      : []),
    ...(advanced.showCaptures
      ? [{ name: "Captures", icon: Images, action: props.onCaptures }]
      : []),
    { name: "Help Center", icon: CircleHelp, action: props.onHelp },
    { name: "Settings", icon: Settings, action: props.onSettings },
  ];

  async function togglePin() {
    try {
      await getCurrentWindow().setAlwaysOnTop(!pinned);
      setPinned(!pinned);
      setWindowError("");
    } catch {
      setWindowError("Windows could not change the launcher’s pinned state.");
    }
  }

  return (
    <dialog ref={dialog} className="launcher-menu" aria-labelledby="launcher-menu-title"
      onClose={props.onClose} onCancel={props.onClose}>
      <header className="launcher-menu-header">
        <div>
          <h2 id="launcher-menu-title" className="flex items-center gap-2"><img src="/dragonwilds-sync.svg" width="22" height="22" alt="" />Quick menu</h2>
          <p><kbd>F2</kbd> Launcher <span aria-hidden="true">·</span> <kbd>Ctrl</kbd> <kbd>Shift</kbd> <kbd>F2</kbd> Desktop</p>
        </div>
        <button type="button" className="launcher-icon-button" onClick={props.onClose} aria-label="Close quick menu"><X size={18} /></button>
      </header>
      <nav className="launcher-actions" aria-label="Launcher actions">
        {actions.map(({ name, icon: Icon, action, disabled }) => (
          <button key={name} type="button" disabled={disabled} onClick={() => { props.onClose(); action(); }}>
            <Icon size={17} aria-hidden="true" /> {name}
          </button>
        ))}
      </nav>
      <section className="launcher-wallpaper" aria-labelledby="launcher-wallpaper-title">
        <h3 id="launcher-wallpaper-title"><Images size={16} aria-hidden="true" /> Background</h3>
        <div className="launcher-wallpaper-grid">
          {launcherBackgrounds.map((item, index) => (
            <button key={item.name} type="button" aria-pressed={index === props.background}
              onClick={() => props.onBackground(index)}>
              <img src={item.src} alt="" />
              <span>{item.name}</span>
            </button>
          ))}
        </div>
      </section>
      <footer className="launcher-menu-footer">
        <button type="button" aria-pressed={pinned} onClick={togglePin}>
          <Pin size={15} aria-hidden="true" /> {pinned ? "Launcher pinned" : "Pin above other windows"}
        </button>
      </footer>
      {windowError && <p role="alert" className="text-sm text-rose-300">{windowError}</p>}
    </dialog>
  );
}
