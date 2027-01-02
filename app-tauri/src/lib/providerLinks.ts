import { openUrl } from "@tauri-apps/plugin-opener";
import { message } from "../components/ConfirmationDialog";
import { api } from "./tauri";
import {
  NEXUS_MODS,
  SYNC_NEXUS_PAGE,
  SYNC_NEXUS_FORUMS,
  SYNC_NEXUS_BUGS,
  resolveProviderRoute,
  buildModSharePayload,
  type ModShareInput,
  type ModSharePayload,
  type ProviderRoute,
} from "./providerRoute";

export {
  NEXUS_MODS,
  SYNC_NEXUS_PAGE,
  SYNC_NEXUS_FORUMS,
  SYNC_NEXUS_BUGS,
  resolveProviderRoute,
  buildModSharePayload,
  type ModShareInput,
  type ModSharePayload,
  type ProviderRoute,
};

export async function openLink(page: string) {
  try {
    const route = resolveProviderRoute(page);
    if (route.kind === "nexus") {
      window.dispatchEvent(new Event("sync-open-web"));
      await api.browseNexus(route.href);
    } else if (route.kind === "curseforge") {
      window.dispatchEvent(new Event("sync-open-web"));
      await api.browseCurseforge(route.href);
    } else if (route.kind === "kofi") {
      window.dispatchEvent(new Event("sync-open-web"));
      await api.browseKofi(route.href);
    } else {
      await openUrl(route.href);
    }
  } catch (error) {
    await message(String(error), { title: "Could not open page", kind: "error" });
  }
}

export async function copyTextToClipboard(text: string): Promise<boolean> {
  if (!text) return false;
  try {
    if (navigator?.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fallback below
  }
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    ta.style.pointerEvents = "none";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}
