import { invoke } from "@tauri-apps/api/core";
import { safeStorageGet, safeStorageSet } from "./storage";

export type AppThemeId = "dark" | "light" | "glass" | "osrs" | "glam80s";

export interface AppThemeDef {
  id: AppThemeId;
  name: string;
  badge?: string;
  tagline: string;
  swatches: [string, string, string];
  defaultBgOpacity: number;
}

export const APP_THEMES: AppThemeDef[] = [
  {
    id: "dark",
    name: "Dark",
    badge: "Default",
    tagline: "Obsidian slate, warm forge ember & gold",
    swatches: ["#090a10", "#181922", "#f3d48a"],
    defaultBgOpacity: 24,
  },
  {
    id: "light",
    name: "Light",
    badge: "Daylight",
    tagline: "Sunlit alabaster guild hall & crisp ink",
    swatches: ["#f3f4f6", "#ffffff", "#d97706"],
    defaultBgOpacity: 18,
  },
  {
    id: "glass",
    name: "Glass",
    badge: "Acrylic",
    tagline: "True transparent desktop with liquid prism sheen",
    swatches: ["rgba(14,22,38,0.45)", "rgba(255,255,255,0.22)", "#7dd3fc"],
    defaultBgOpacity: 22,
  },
  {
    id: "osrs",
    name: "OSRS",
    badge: "2007 Classic",
    tagline: "Chiseled stone bevels, crimson & rune yellow",
    swatches: ["#3d3326", "#7c241b", "#ffff00"],
    defaultBgOpacity: 28,
  },
  {
    id: "glam80s",
    name: "80's Glam",
    badge: "Electric",
    tagline: "Neon lightning bolts, laser sunset grid & chrome",
    swatches: ["#180533", "#ff2bd6", "#00f0ff"],
    defaultBgOpacity: 32,
  },
];

const THEME_STORAGE_KEY = "dw_app_theme";
const BG_OPACITY_STORAGE_KEY = "dw_bg_opacity";

export function isAppThemeId(value: string | null | undefined): value is AppThemeId {
  return APP_THEMES.some((t) => t.id === value);
}

export function getSavedTheme(): AppThemeId {
  const saved = safeStorageGet(THEME_STORAGE_KEY);
  return isAppThemeId(saved) ? saved : "dark";
}

export function saveTheme(theme: AppThemeId): void {
  safeStorageSet(THEME_STORAGE_KEY, theme);
}

export function getSavedBgOpacity(): number {
  const raw = Number(safeStorageGet(BG_OPACITY_STORAGE_KEY));
  if (Number.isFinite(raw) && raw >= 0 && raw <= 100) {
    return Math.round(raw);
  }
  return 24;
}

export function saveBgOpacity(value: number): void {
  const clamped = Math.max(0, Math.min(100, Math.round(value)));
  safeStorageSet(BG_OPACITY_STORAGE_KEY, String(clamped));
}

export function applyThemeToDocument(theme: AppThemeId, bgOpacity: number): void {
  const root = document.documentElement;
  root.dataset.theme = theme;
  root.style.setProperty("--dw-bg-opacity", String(Math.max(0, Math.min(100, bgOpacity)) / 100));
  void invoke("set_window_theme_effect", { theme }).catch(() => {});
}
