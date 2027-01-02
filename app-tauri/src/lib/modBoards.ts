import { useSyncExternalStore } from "react";

export interface FollowedModBoard {
  id: string;
  provider: "nexus" | "curseforge" | "github";
  modId: number;
  repo?: string | null;
  name: string;
  author?: string | null;
  domain: string;
  postsUrl: string;
  bugsUrl?: string | null;
  isOwnMod?: boolean;
  followedAt: number;
  lastCheckedAt?: number;
  lastKnownBugs?: number;
  lastKnownVersion?: string;
  lastKnownUpdatedAt?: string;
  lastKnownComments?: number;
  unreadCount: number;
  lastSummary?: string;
}

const STORAGE_KEY = "sync.followedBoards.v1";

let boards: FollowedModBoard[] = loadInitial();
const listeners = new Set<() => void>();

function loadInitial(): FollowedModBoard[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as FollowedModBoard[]) : [];
  } catch {
    return [];
  }
}

function persist() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(boards));
  } catch {}
  listeners.forEach((fn) => fn());
}

export function subscribeFollowedBoards(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function getFollowedBoards(): FollowedModBoard[] {
  return boards;
}

export function useFollowedBoards(): FollowedModBoard[] {
  return useSyncExternalStore(subscribeFollowedBoards, getFollowedBoards);
}

export interface ModPageSectionLink {
  id: string;
  provider: "nexus" | "curseforge" | "github";
  kind: "posts" | "bugs" | "images" | "videos" | "files" | "changelogs" | "relations" | "permissions";
  label: string;
  url: string;
}

/**
 * Generates direct deep-links to all major store page tabs/sections (Posts/Forums,
 * Bug Reports, Gallery/Images, Videos, Files, Changelogs, Relations) for any mod
 * across Nexus Mods, CurseForge, and GitHub.
 */
export function buildModPageSectionLinks(opts: {
  nexusModId?: number | null;
  domain?: string | null;
  curseforgeUrl?: string | null;
  githubRepo?: string | null;
  pageUrl?: string | null;
  preferForum?: boolean;
}): ModPageSectionLink[] {
  const out: ModPageSectionLink[] = [];
  const domain = (opts.domain || "runescapedragonwilds").trim() || "runescapedragonwilds";

  let nxId = opts.nexusModId && opts.nexusModId > 0 ? opts.nexusModId : null;
  let nxDomain = domain;
  if (!nxId && opts.pageUrl) {
    const m = /nexusmods\.com\/(?:games\/)?([^/]+)\/mods\/(\d+)/i.exec(opts.pageUrl);
    if (m) {
      nxDomain = m[1];
      nxId = Number(m[2]);
    }
  }

  if (nxId && nxId > 0) {
    const base = `https://www.nexusmods.com/${nxDomain}/mods/${nxId}`;
    const useForum = Boolean(opts.preferForum || nxId === 1092);
    out.push(
      useForum
        ? { id: `nx-forum-${nxId}`, provider: "nexus", kind: "posts", label: "Forum", url: `${base}?tab=forum` }
        : { id: `nx-posts-${nxId}`, provider: "nexus", kind: "posts", label: "Posts / Forums", url: `${base}?tab=posts` },
      { id: `nx-bugs-${nxId}`, provider: "nexus", kind: "bugs", label: "Bug Reports", url: `${base}?tab=bugs` },
      { id: `nx-images-${nxId}`, provider: "nexus", kind: "images", label: "Images", url: `${base}?tab=images` },
      { id: `nx-videos-${nxId}`, provider: "nexus", kind: "videos", label: "Videos", url: `${base}?tab=videos` },
      { id: `nx-logs-${nxId}`, provider: "nexus", kind: "changelogs", label: "Changelogs", url: `${base}?tab=logs` },
      { id: `nx-files-${nxId}`, provider: "nexus", kind: "files", label: "Nexus Files", url: `${base}?tab=files` }
    );
  }

  const cfRaw =
    opts.curseforgeUrl ||
    (opts.pageUrl && /curseforge\.com\//i.test(opts.pageUrl) ? opts.pageUrl : null);
  if (cfRaw) {
    const cfBase = cfRaw
      .split("?")[0]
      .split("#")[0]
      .replace(/\/(?:files(?:\/all)?|comments|gallery|relations(?:\/dependencies)?|issues)\/?$/i, "")
      .replace(/\/+$/, "");
    const prefix = nxId ? "CF " : "";
    out.push(
      { id: `cf-comments`, provider: "curseforge", kind: "posts", label: `${prefix}Comments`, url: `${cfBase}/comments` },
      { id: `cf-gallery`, provider: "curseforge", kind: "images", label: `${prefix}Gallery`, url: `${cfBase}/gallery` },
      { id: `cf-files`, provider: "curseforge", kind: "files", label: `${prefix}Files`, url: `${cfBase}/files/all` },
      { id: `cf-relations`, provider: "curseforge", kind: "relations", label: `${prefix}Relations`, url: `${cfBase}/relations/dependencies` }
    );
  }

  if (opts.githubRepo?.trim()) {
    const repo = opts.githubRepo
      .trim()
      .replace(/^https?:\/\/(?:www\.)?github\.com\//i, "")
      .replace(/\.git$/i, "")
      .replace(/\/+$/, "");
    if (/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) {
      out.push(
        { id: `gh-issues`, provider: "github", kind: "bugs", label: "GitHub Issues", url: `https://github.com/${repo}/issues` },
        { id: `gh-releases`, provider: "github", kind: "files", label: "GitHub Releases", url: `https://github.com/${repo}/releases` }
      );
    }
  }

  return out;
}

export function buildModCommentsUrl(opts: {
  nexusModId?: number | null;
  domain?: string | null;
  curseforgeUrl?: string | null;
  githubRepo?: string | null;
  pageUrl?: string | null;
}): {
  id: string;
  provider: "nexus" | "curseforge" | "github";
  modId: number;
  postsUrl: string;
  bugsUrl: string | null;
  domain: string;
  repo: string | null;
} | null {
  const domain = (opts.domain || "runescapedragonwilds").trim() || "runescapedragonwilds";
  if (opts.nexusModId && opts.nexusModId > 0) {
    const base = `https://www.nexusmods.com/${domain}/mods/${opts.nexusModId}`;
    return {
      id: `nexus:${opts.nexusModId}`,
      provider: "nexus",
      modId: opts.nexusModId,
      postsUrl: `${base}?tab=posts`,
      bugsUrl: `${base}?tab=bugs`,
      domain,
      repo: null,
    };
  }
  if (opts.githubRepo?.trim()) {
    const repo = opts.githubRepo.trim().replace(/^https?:\/\/github\.com\//i, "").replace(/\/+$/, "");
    return {
      id: `github:${repo.toLowerCase()}`,
      provider: "github",
      modId: 0,
      postsUrl: `https://github.com/${repo}/issues`,
      bugsUrl: `https://github.com/${repo}/issues`,
      domain,
      repo,
    };
  }
  const cf = opts.curseforgeUrl || (opts.pageUrl && /curseforge\.com/i.test(opts.pageUrl) ? opts.pageUrl : null);
  if (cf) {
    const clean = cf.replace(/#.*$/, "").replace(/\/+$/, "");
    const idSlug = clean.split("/").pop() || clean;
    return {
      id: `cf:${idSlug.toLowerCase()}`,
      provider: "curseforge",
      modId: 0,
      postsUrl: `${clean}#comments`,
      bugsUrl: null,
      domain,
      repo: null,
    };
  }
  if (opts.pageUrl && /nexusmods\.com\/([^/]+)\/mods\/(\d+)/i.test(opts.pageUrl)) {
    const m = /nexusmods\.com\/([^/]+)\/mods\/(\d+)/i.exec(opts.pageUrl)!;
    const d = m[1];
    const idNum = Number(m[2]);
    const base = `https://www.nexusmods.com/${d}/mods/${idNum}`;
    return {
      id: `nexus:${idNum}`,
      provider: "nexus",
      modId: idNum,
      postsUrl: `${base}?tab=posts`,
      bugsUrl: `${base}?tab=bugs`,
      domain: d,
      repo: null,
    };
  }
  return null;
}

export function isFollowingBoard(id: string): boolean {
  return boards.some((b) => b.id === id);
}

export function followModBoard(
  entry: Omit<FollowedModBoard, "followedAt" | "unreadCount"> & {
    followedAt?: number;
    unreadCount?: number;
  }
): FollowedModBoard {
  const existing = boards.find((b) => b.id === entry.id);
  if (existing) {
    boards = boards.map((b) =>
      b.id === entry.id
        ? {
            ...b,
            name: entry.name || b.name,
            author: entry.author ?? b.author,
            postsUrl: entry.postsUrl || b.postsUrl,
            bugsUrl: entry.bugsUrl ?? b.bugsUrl,
            isOwnMod: entry.isOwnMod ?? b.isOwnMod,
          }
        : b
    );
    persist();
    return boards.find((b) => b.id === entry.id)!;
  }
  const created: FollowedModBoard = {
    ...entry,
    followedAt: entry.followedAt ?? Date.now(),
    unreadCount: entry.unreadCount ?? 0,
  };
  boards = [created, ...boards];
  persist();
  return created;
}

export function unfollowModBoard(id: string) {
  const next = boards.filter((b) => b.id !== id);
  if (next.length !== boards.length) {
    boards = next;
    persist();
  }
}

export function toggleFollowModBoard(
  entry: Omit<FollowedModBoard, "followedAt" | "unreadCount">
): boolean {
  if (isFollowingBoard(entry.id)) {
    unfollowModBoard(entry.id);
    return false;
  }
  followModBoard(entry);
  return true;
}

export function markBoardRead(id: string) {
  boards = boards.map((b) =>
    b.id === id ? { ...b, unreadCount: 0 } : b
  );
  persist();
}

export function updateBoardSnapshot(
  id: string,
  patch: Partial<FollowedModBoard>
) {
  boards = boards.map((b) => (b.id === id ? { ...b, ...patch } : b));
  persist();
}
