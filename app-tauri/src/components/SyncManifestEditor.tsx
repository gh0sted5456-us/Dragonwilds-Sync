import { useEffect, useMemo, useState } from "react";
import {
  Check,
  ExternalLink,
  FileJson2,
  Link2,
  Loader2,
  Plus,
  Scale,
  Search,
  ShieldCheck,
  Sparkles,
  Trash2,
  Users,
  X,
} from "lucide-react";
import { api } from "../lib/tauri";
import { openLink } from "../lib/providerLinks";
import type { AuthorNexusMod } from "../types";
import {
  applyLicensePreset,
  inferSourceFromUrl,
  parseRequirementReference,
  sanitizeManifestModId,
  SHARING_EXCEPTION_PRESETS,
  SYNC_LICENSE_PRESETS,
  SYNC_PERMISSION_ROWS,
  type SyncModCredit,
  type SyncModManifest,
  type SyncModPermissions,
  type SyncModRequirement,
  type SyncPermissionKey,
  type SyncPermissionState,
} from "../lib/syncManifest";

const CORE_MANIFEST_REQ_PRESETS: SyncModRequirement[] = [
  {
    id: "UE4SS",
    name: "UE4SS",
    provider: "github",
    url: "https://github.com/UE4SS-RE/RE-UE4SS",
  },
  {
    id: "RuneSchema",
    name: "RuneSchema",
    provider: "nexus",
    nexusModId: 570,
    url: "https://www.nexusmods.com/runescapedragonwilds/mods/570",
  },
  {
    id: "SettingsMenu",
    name: "RSDW Settings Menu",
    provider: "nexus",
    nexusModId: 939,
    url: "https://www.nexusmods.com/runescapedragonwilds/mods/939",
  },
  {
    id: "ModMenu",
    name: "Mod Menu",
    provider: "nexus",
    nexusModId: 548,
    url: "https://www.nexusmods.com/runescapedragonwilds/mods/548",
  },
  {
    id: "JonesysBuildingCore",
    name: "Building Essentials Core",
    provider: "nexus",
    nexusModId: 1078,
    isDraft: true,
    url: "https://www.nexusmods.com/runescapedragonwilds/mods/1078",
  },
];

interface SyncManifestEditorProps {
  value: SyncModManifest;
  onChange: (next: SyncModManifest) => void;
  /** Show identity/source fields (used in Mod Packager; hidden in FOMOD Builder where Setup owns them) */
  showIdentityFields?: boolean;
  /** Compact spacing for modals */
  compact?: boolean;
}

const DEFAULT_PERMS: SyncModPermissions = {
  reupload: "denied",
  modify: "ask",
  assetUse: "denied",
  conversions: "denied",
  modpacks: "ask",
  collections: "allowed",
  serverSync: "allowed",
  commercial: "denied",
  creditRequired: true,
};

const STATE_OPTIONS: {
  id: SyncPermissionState;
  label: string;
  activeCls: string;
}[] = [
  {
    id: "allowed",
    label: "Allowed",
    activeCls: "border-emerald-400/50 bg-emerald-500/20 text-emerald-200 font-semibold",
  },
  {
    id: "ask",
    label: "Ask first",
    activeCls: "border-amber-400/50 bg-amber-500/20 text-amber-200 font-semibold",
  },
  {
    id: "denied",
    label: "Not allowed",
    activeCls: "border-rose-400/50 bg-rose-500/20 text-rose-200 font-semibold",
  },
];

export function SyncManifestEditor({
  value,
  onChange,
  showIdentityFields = false,
  compact = false,
}: SyncManifestEditorProps) {
  const [customException, setCustomException] = useState("");
  const [creditName, setCreditName] = useState("");
  const [creditRole, setCreditRole] = useState("");
  const [creditLicense, setCreditLicense] = useState("");
  const [creditUrl, setCreditUrl] = useState("");

  // Requirements editor state (supports unpublished Nexus drafts via mod # or author list!)
  const [reqRefInput, setReqRefInput] = useState("");
  const [reqNameInput, setReqNameInput] = useState("");
  const [reqIdInput, setReqIdInput] = useState("");
  const [reqMinVerInput, setReqMinVerInput] = useState("");
  const [reqOptionalInput, setReqOptionalInput] = useState(false);
  const [reqDraftInput, setReqDraftInput] = useState(false);
  const [showMyModsPicker, setShowMyModsPicker] = useState(false);
  const [myNexusMods, setMyNexusMods] = useState<AuthorNexusMod[]>([]);
  const [loadingMyMods, setLoadingMyMods] = useState(false);
  const [myModsQuery, setMyModsQuery] = useState("");

  useEffect(() => {
    if (!showMyModsPicker || myNexusMods.length > 0 || loadingMyMods) return;
    let live = true;
    setLoadingMyMods(true);
    api
      .authorListNexusMods(true)
      .then((list) => {
        if (live) setMyNexusMods(list);
      })
      .catch(() => {})
      .finally(() => {
        if (live) setLoadingMyMods(false);
      });
    return () => {
      live = false;
    };
  }, [showMyModsPicker, myNexusMods.length, loadingMyMods]);

  const filteredMyNexusMods = useMemo(() => {
    const q = myModsQuery.trim().toLowerCase();
    if (!q) return myNexusMods;
    return myNexusMods.filter(
      (m) =>
        m.name.toLowerCase().includes(q) ||
        String(m.modId).includes(q) ||
        m.status.toLowerCase().includes(q)
    );
  }, [myNexusMods, myModsQuery]);

  const requires = value.requires ?? [];

  function setRequires(next: SyncModRequirement[]) {
    onChange({ ...value, requires: next });
  }

  function hasRequirement(candidate: SyncModRequirement): boolean {
    return requires.some(
      (r) =>
        (candidate.nexusModId && r.nexusModId === candidate.nexusModId) ||
        (candidate.id && r.id && r.id.toLowerCase() === candidate.id.toLowerCase()) ||
        (candidate.url && r.url && r.url.toLowerCase() === candidate.url.toLowerCase()) ||
        r.name.toLowerCase() === candidate.name.toLowerCase()
    );
  }

  function addRequirement(req: SyncModRequirement) {
    if (hasRequirement(req)) return;
    setRequires([...requires, req]);
  }

  function addRequirementFromAuthorMod(mod: AuthorNexusMod) {
    const isDraft = mod.status.toLowerCase() !== "published";
    const entry: SyncModRequirement = {
      id: sanitizeManifestModId(mod.name),
      name: mod.name,
      provider: "nexus",
      nexusModId: mod.modId > 0 ? mod.modId : undefined,
      isDraft,
      url:
        mod.pageUrl ||
        (mod.modId > 0
          ? `https://www.nexusmods.com/${mod.gameDomain || "runescapedragonwilds"}/mods/${mod.modId}`
          : undefined),
    };
    addRequirement(entry);
  }

  function handleAddManualRequirement() {
    const parsed = parseRequirementReference(reqRefInput);
    const matchedOwn =
      parsed?.nexusModId
        ? myNexusMods.find((m) => m.modId === parsed.nexusModId)
        : undefined;
    const name =
      reqNameInput.trim() ||
      matchedOwn?.name ||
      parsed?.suggestedName ||
      reqIdInput.trim();
    if (!name) return;
    const isDraft =
      reqDraftInput ||
      Boolean(matchedOwn && matchedOwn.status.toLowerCase() !== "published");
    const entry: SyncModRequirement = {
      id: reqIdInput.trim() || undefined,
      name,
      provider: parsed?.provider ?? null,
      nexusModId: parsed?.nexusModId ?? null,
      curseforgeModId: parsed?.curseforgeModId ?? null,
      isDraft,
      url: parsed?.url ?? (matchedOwn?.pageUrl || null),
      minVersion: reqMinVerInput.trim() || undefined,
      optional: reqOptionalInput,
    };
    addRequirement(entry);
    setReqRefInput("");
    setReqNameInput("");
    setReqIdInput("");
    setReqMinVerInput("");
    setReqOptionalInput(false);
    setReqDraftInput(false);
  }

  const legal = value.legal ?? {};
  const perms: SyncModPermissions = legal.permissions ?? DEFAULT_PERMS;
  const exceptions = legal.sharingExceptions ?? [];
  const credits = legal.credits ?? [];
  const activePreset =
    SYNC_LICENSE_PRESETS.find((p) => p.id === (legal.licensePreset || "all-rights-reserved")) ??
    SYNC_LICENSE_PRESETS[0];

  function patchLegal(patch: Partial<NonNullable<SyncModManifest["legal"]>>) {
    onChange({
      ...value,
      legal: {
        ...legal,
        ...patch,
      },
    });
  }

  function setPerm(key: SyncPermissionKey, state: SyncPermissionState) {
    patchLegal({
      permissions: {
        ...perms,
        [key]: state,
      },
    });
  }

  function toggleException(text: string) {
    const exists = exceptions.some(
      (e) => e.toLowerCase() === text.toLowerCase()
    );
    const next = exists
      ? exceptions.filter((e) => e.toLowerCase() !== text.toLowerCase())
      : [...exceptions, text];
    patchLegal({ sharingExceptions: next });
  }

  function addCustomException() {
    const trimmed = customException.trim();
    if (!trimmed) return;
    if (!exceptions.some((e) => e.toLowerCase() === trimmed.toLowerCase())) {
      patchLegal({ sharingExceptions: [...exceptions, trimmed] });
    }
    setCustomException("");
  }

  function addCredit() {
    const name = creditName.trim();
    if (!name) return;
    const entry: SyncModCredit = {
      name,
      ...(creditRole.trim() ? { role: creditRole.trim() } : {}),
      ...(creditLicense.trim() ? { license: creditLicense.trim() } : {}),
      ...(creditUrl.trim() ? { url: creditUrl.trim() } : {}),
    };
    patchLegal({ credits: [...credits, entry] });
    setCreditName("");
    setCreditRole("");
    setCreditLicense("");
    setCreditUrl("");
  }

  function removeCredit(index: number) {
    patchLegal({ credits: credits.filter((_, i) => i !== index) });
  }

  const cardCls = compact
    ? "rounded-xl border border-white/10 bg-black/25 p-3.5 space-y-3"
    : "rounded-xl border border-white/10 bg-white/[0.025] p-4 space-y-3.5";

  const inputCls =
    "w-full rounded-lg border border-white/10 bg-black/40 px-2.5 py-1.5 text-xs text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-amber-400/50";

  return (
    <div className="space-y-3.5 text-xs">
      {/* Intro banner */}
      <div className="rounded-xl border border-amber-400/25 bg-amber-500/[0.06] px-3.5 py-2.5 flex items-start gap-2.5">
        <FileJson2 className="w-4 h-4 text-amber-300 shrink-0 mt-0.5" />
        <div className="text-[11.5px] text-zinc-300 leading-relaxed">
          <strong className="text-amber-200">Unified dragonwilds-sync.json</strong>{" "}
          packages your license, permissions matrix, sharing exceptions, attributions,
          and metadata in a single plain UTF-8 JSON file (no nested ZIPs — passes Nexus
          Mods security cleanly). Sync reads it back automatically whenever players
          download or install your mod.
        </div>
      </div>

      {/* Optional Identity & Source section (used in Mod Packager) */}
      {showIdentityFields && (
        <section className={cardCls}>
          <div className="flex items-center gap-2 text-zinc-200 font-semibold">
            <Sparkles className="w-3.5 h-3.5 text-amber-300" />
            <span>Mod Identity &amp; Online Source</span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <label className="space-y-1">
              <span className="text-[11px] text-zinc-400">Mod ID (unique key)</span>
              <input
                type="text"
                className={inputCls + " font-mono"}
                value={value.mod.id}
                onChange={(e) =>
                  onChange({ ...value, mod: { ...value.mod, id: e.target.value } })
                }
                placeholder="e.g. NorthrendBuildingKit"
              />
            </label>
            <label className="space-y-1">
              <span className="text-[11px] text-zinc-400">Display Name</span>
              <input
                type="text"
                className={inputCls}
                value={value.mod.name ?? ""}
                onChange={(e) =>
                  onChange({ ...value, mod: { ...value.mod, name: e.target.value } })
                }
                placeholder="e.g. Northrend Building Kit"
              />
            </label>
            <label className="space-y-1">
              <span className="text-[11px] text-zinc-400">Author</span>
              <input
                type="text"
                className={inputCls}
                value={value.mod.author ?? ""}
                onChange={(e) =>
                  onChange({ ...value, mod: { ...value.mod, author: e.target.value } })
                }
                placeholder="e.g. Jonesing4Space"
              />
            </label>
            <label className="space-y-1">
              <span className="text-[11px] text-zinc-400">Version</span>
              <input
                type="text"
                className={inputCls + " font-mono"}
                value={value.mod.version ?? ""}
                onChange={(e) =>
                  onChange({ ...value, mod: { ...value.mod, version: e.target.value } })
                }
                placeholder="1.0.0"
              />
            </label>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-[1fr_140px] gap-2.5">
            <label className="space-y-1">
              <span className="text-[11px] text-zinc-400">
                Mod Page URL (Nexus Mods, CurseForge, or GitHub)
              </span>
              <input
                type="text"
                className={inputCls}
                value={value.source?.projectUrl ?? ""}
                onChange={(e) => {
                  const nextUrl = e.target.value;
                  const inferred = inferSourceFromUrl(nextUrl);
                  onChange({
                    ...value,
                    source: {
                      ...value.source,
                      ...inferred,
                      projectUrl: nextUrl,
                    },
                  });
                }}
                placeholder="https://www.nexusmods.com/runescapedragonwilds/mods/..."
              />
            </label>
            <label className="space-y-1">
              <span className="text-[11px] text-zinc-400">Runtime Role</span>
              <select
                className={inputCls}
                value={value.mod.runtimeRole ?? "both"}
                onChange={(e) =>
                  onChange({
                    ...value,
                    mod: { ...value.mod, runtimeRole: e.target.value },
                  })
                }
              >
                <option value="both">Client &amp; Server</option>
                <option value="client">Client only</option>
                <option value="server">Server only</option>
              </select>
            </label>
          </div>
        </section>
      )}

      {/* 0. Mod Requirements & Dependencies (supports unpublished Nexus drafts by mod #!) */}
      <section className={cardCls}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-zinc-200 font-semibold">
            <Link2 className="w-3.5 h-3.5 text-amber-300" />
            <span>Mod Requirements &amp; Dependencies</span>
            {requires.length > 0 && (
              <span className="px-1.5 py-0.2 rounded-full bg-amber-400/15 text-amber-200 text-[10px]">
                {requires.length}
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={() => setShowMyModsPicker((v) => !v)}
            className="inline-flex items-center gap-1 rounded-lg border border-amber-400/35 bg-amber-500/15 hover:bg-amber-500/25 px-2.5 py-1 text-[11px] font-medium text-amber-100"
          >
            <Sparkles className="w-3 h-3" />
            {showMyModsPicker ? "Hide My Nexus Mods & Drafts" : "Pick from My Nexus Mods & Drafts"}
          </button>
        </div>
        <p className="text-[11px] text-zinc-400">
          Link required or optional mods — including <strong>unpublished Nexus drafts</strong> using their mod number (e.g. <code className="font-mono text-zinc-200">1078</code> or <code className="font-mono text-zinc-200">NX #1078</code>). Non-optional IDs can also sync into packaged <code className="font-mono text-zinc-200">mod.json</code>.
        </p>

        {/* Core framework quick-adds */}
        <div className="flex flex-wrap gap-1.5">
          {CORE_MANIFEST_REQ_PRESETS.map((preset) => {
            const added = hasRequirement(preset);
            return (
              <button
                key={preset.name}
                type="button"
                disabled={added}
                onClick={() => addRequirement(preset)}
                className={
                  "inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] transition-colors " +
                  (added
                    ? "border-emerald-400/35 bg-emerald-500/10 text-emerald-200"
                    : "border-white/10 bg-white/[0.03] text-zinc-300 hover:bg-white/[0.08]")
                }
              >
                {added ? <Check className="w-3 h-3" /> : <Plus className="w-3 h-3" />}
                <span>{preset.name}</span>
                {preset.nexusModId && (
                  <span className="font-mono text-[10px] opacity-70">#{preset.nexusModId}</span>
                )}
              </button>
            );
          })}
        </div>

        {/* Picker for Author's own Nexus Mods & Unpublished Drafts */}
        {showMyModsPicker && (
          <div className="rounded-lg border border-amber-400/25 bg-black/35 p-2.5 space-y-2">
            <div className="flex items-center gap-2">
              <div className="relative flex-1">
                <Search className="w-3 h-3 text-zinc-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  className={inputCls + " pl-7"}
                  placeholder="Filter your Nexus mods & unpublished drafts by name or mod #…"
                  value={myModsQuery}
                  onChange={(e) => setMyModsQuery(e.target.value)}
                />
              </div>
              {loadingMyMods && <Loader2 className="w-3.5 h-3.5 animate-spin text-amber-300 shrink-0" />}
            </div>
            {!loadingMyMods && filteredMyNexusMods.length === 0 ? (
              <p className="text-[11px] text-zinc-400 px-1">
                No Nexus mods found (connect your Nexus API key in Settings → Accounts, or enter any Nexus mod # below).
              </p>
            ) : (
              <div className="grid sm:grid-cols-2 gap-1.5 max-h-44 overflow-y-auto pr-1">
                {filteredMyNexusMods.map((mod) => {
                  const isDraft = mod.status.toLowerCase() !== "published";
                  const added = requires.some(
                    (r) =>
                      (mod.modId > 0 && r.nexusModId === mod.modId) ||
                      r.name.toLowerCase() === mod.name.toLowerCase()
                  );
                  return (
                    <button
                      key={mod.v3Id}
                      type="button"
                      disabled={added}
                      onClick={() => addRequirementFromAuthorMod(mod)}
                      className={
                        "text-left px-2.5 py-1.5 rounded-lg border flex items-center gap-2 transition-colors " +
                        (added
                          ? "border-emerald-400/35 bg-emerald-500/10 text-emerald-200"
                          : "border-white/10 bg-white/[0.03] hover:bg-white/[0.08] text-zinc-200")
                      }
                    >
                      {added ? (
                        <Check className="w-3.5 h-3.5 text-emerald-300 shrink-0" />
                      ) : (
                        <Plus className="w-3.5 h-3.5 text-amber-300 shrink-0" />
                      )}
                      <div className="min-w-0 flex-1">
                        <div className="truncate font-medium">{mod.name}</div>
                        <div className="flex items-center gap-1.5 text-[10px] text-zinc-400">
                          {mod.modId > 0 && <span className="font-mono text-amber-300">NX #{mod.modId}</span>}
                          {isDraft && (
                            <span className="px-1 rounded bg-violet-500/20 text-violet-200 border border-violet-400/30">
                              {mod.status === "hidden" ? "Hidden" : "Draft"}
                            </span>
                          )}
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* Current Requirements List */}
        {requires.length > 0 && (
          <div className="space-y-1.5">
            {requires.map((r, idx) => (
              <div
                key={`${r.name}-${r.nexusModId ?? idx}`}
                className="rounded-lg border border-white/10 bg-black/30 p-2.5 space-y-2"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 flex-wrap min-w-0">
                    <span className="font-semibold text-zinc-100 truncate">{r.name}</span>
                    {r.nexusModId && (
                      <span className="px-1.5 py-0.2 rounded bg-amber-400/15 text-amber-200 border border-amber-400/25 font-mono text-[10px]">
                        NX #{r.nexusModId}
                      </span>
                    )}
                    {r.isDraft && (
                      <span className="px-1.5 py-0.2 rounded bg-violet-500/20 text-violet-200 border border-violet-400/30 text-[10px]">
                        Unpublished Draft
                      </span>
                    )}
                    <button
                      type="button"
                      onClick={() =>
                        setRequires(
                          requires.map((item, i) =>
                            i === idx ? { ...item, optional: !item.optional } : item
                          )
                        )
                      }
                      className={
                        "px-1.5 py-0.2 rounded border text-[10px] font-medium " +
                        (r.optional
                          ? "border-sky-400/30 bg-sky-500/15 text-sky-200"
                          : "border-emerald-400/30 bg-emerald-500/15 text-emerald-200")
                      }
                      title="Click to toggle Required vs Optional"
                    >
                      {r.optional ? "Optional" : "Required"}
                    </button>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    {r.url && (
                      <button
                        type="button"
                        onClick={() => openLink(r.url!)}
                        className="p-1 text-zinc-400 hover:text-amber-300"
                        title={r.url}
                      >
                        <ExternalLink className="w-3.5 h-3.5" />
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setRequires(requires.filter((_, i) => i !== idx))}
                      className="p-1 text-zinc-400 hover:text-rose-300"
                      title="Remove requirement"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
                <div className="grid sm:grid-cols-3 gap-1.5">
                  <input
                    type="text"
                    className={inputCls + " font-mono"}
                    placeholder="Mod ID for mod.json (e.g. JonesysBuildingCore)"
                    value={r.id ?? ""}
                    onChange={(e) =>
                      setRequires(
                        requires.map((item, i) =>
                          i === idx ? { ...item, id: e.target.value } : item
                        )
                      )
                    }
                  />
                  <input
                    type="text"
                    className={inputCls + " font-mono"}
                    placeholder="Min version (optional)"
                    value={r.minVersion ?? ""}
                    onChange={(e) =>
                      setRequires(
                        requires.map((item, i) =>
                          i === idx ? { ...item, minVersion: e.target.value } : item
                        )
                      )
                    }
                  />
                  <input
                    type="text"
                    className={inputCls}
                    placeholder="Note (e.g. Required for shared materials)"
                    value={r.notes ?? ""}
                    onChange={(e) =>
                      setRequires(
                        requires.map((item, i) =>
                          i === idx ? { ...item, notes: e.target.value } : item
                        )
                      )
                    }
                  />
                </div>
              </div>
            ))}
          </div>
        )}

        {/* Direct Add by Nexus Mod # (works for unpublished drafts!), URL, or Name */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
          <input
            type="text"
            className={inputCls}
            value={reqRefInput}
            onChange={(e) => {
              const v = e.target.value;
              setReqRefInput(v);
              const parsed = parseRequirementReference(v);
              if (parsed?.nexusModId) {
                const own = myNexusMods.find((m) => m.modId === parsed.nexusModId);
                if (own) {
                  if (!reqNameInput.trim()) setReqNameInput(own.name);
                  if (own.status.toLowerCase() !== "published") setReqDraftInput(true);
                }
              }
            }}
            placeholder="Nexus Mod # (e.g. 1078) or Mod / Edit URL…"
          />
          <input
            type="text"
            className={inputCls}
            value={reqNameInput}
            onChange={(e) => setReqNameInput(e.target.value)}
            placeholder="Requirement display name (e.g. Building Kit)"
          />
          <input
            type="text"
            className={inputCls + " font-mono"}
            value={reqIdInput}
            onChange={(e) => setReqIdInput(e.target.value)}
            placeholder="RuneSchema Mod ID (optional, for mod.json)"
          />
          <div className="flex items-center gap-1.5">
            <input
              type="text"
              className={inputCls + " font-mono"}
              value={reqMinVerInput}
              onChange={(e) => setReqMinVerInput(e.target.value)}
              placeholder="Min ver"
            />
            <label className="inline-flex items-center gap-1 text-[10.5px] text-zinc-300 shrink-0 cursor-pointer">
              <input
                type="checkbox"
                checked={reqDraftInput}
                onChange={(e) => setReqDraftInput(e.target.checked)}
                className="accent-violet-400"
              />
              Draft
            </label>
            <label className="inline-flex items-center gap-1 text-[10.5px] text-zinc-300 shrink-0 cursor-pointer">
              <input
                type="checkbox"
                checked={reqOptionalInput}
                onChange={(e) => setReqOptionalInput(e.target.checked)}
                className="accent-sky-400"
              />
              Opt
            </label>
            <button
              type="button"
              onClick={handleAddManualRequirement}
              disabled={!reqRefInput.trim() && !reqNameInput.trim() && !reqIdInput.trim()}
              className="inline-flex items-center gap-1 rounded-lg border border-amber-400/35 bg-amber-500/15 hover:bg-amber-500/25 px-2.5 py-1.5 text-[11px] font-semibold text-amber-200 disabled:opacity-40 shrink-0"
            >
              <Plus className="w-3 h-3" /> Add
            </button>
          </div>
        </div>
      </section>

      {/* 1. License Preset & Identity */}
      <section className={cardCls}>
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-zinc-200 font-semibold">
            <Scale className="w-3.5 h-3.5 text-amber-300" />
            <span>License</span>
          </div>
          {legal.spdx && (
            <span className="px-2 py-0.5 rounded-md border border-amber-400/30 bg-amber-500/10 text-[10.5px] font-mono text-amber-200">
              {legal.spdx}
            </span>
          )}
        </div>

        <div className="space-y-1.5">
          <label className="block space-y-1">
            <span className="text-[11px] text-zinc-400">Choose a license preset</span>
            <select
              aria-label="License preset"
              className={inputCls}
              value={legal.licensePreset || "all-rights-reserved"}
              onChange={(e) => onChange(applyLicensePreset(value, e.target.value))}
            >
              {SYNC_LICENSE_PRESETS.map((preset) => (
                <option key={preset.id} value={preset.id}>
                  {preset.label}
                </option>
              ))}
            </select>
          </label>
          <p className="text-[11px] text-zinc-400">{activePreset.summary}</p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          <label className="space-y-1">
            <span className="text-[11px] text-zinc-400">License display name</span>
            <input
              type="text"
              className={inputCls}
              value={legal.licenseName ?? ""}
              onChange={(e) => patchLegal({ licenseName: e.target.value })}
              placeholder="e.g. All Rights Reserved, MIT License"
            />
          </label>
          <label className="space-y-1">
            <span className="text-[11px] text-zinc-400">License / Terms URL (optional)</span>
            <input
              type="text"
              className={inputCls}
              value={legal.licenseUrl ?? ""}
              onChange={(e) => patchLegal({ licenseUrl: e.target.value })}
              placeholder="https://opensource.org/licenses/MIT"
            />
          </label>
        </div>
      </section>

      {/* 2. Structured Permissions Matrix */}
      <section className={cardCls}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-zinc-200 font-semibold">
            <ShieldCheck className="w-3.5 h-3.5 text-emerald-300" />
            <span>Permissions Matrix</span>
          </div>
          <label className="inline-flex items-center gap-2 text-[11px] text-zinc-200 cursor-pointer select-none">
            <input
              type="checkbox"
              className="accent-amber-400"
              checked={perms.creditRequired}
              onChange={(e) =>
                patchLegal({
                  permissions: { ...perms, creditRequired: e.target.checked },
                })
              }
            />
            <span>Author credit required</span>
          </label>
        </div>

        <div className="divide-y divide-white/[0.06]">
          {SYNC_PERMISSION_ROWS.map((row) => {
            const current = perms[row.key] ?? "ask";
            return (
              <div
                key={row.key}
                className="py-2 first:pt-0.5 last:pb-0.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2"
              >
                <div className="min-w-0">
                  <div className="font-medium text-zinc-100">{row.label}</div>
                  <div className="text-[11px] text-zinc-400">{row.description}</div>
                </div>
                <div
                  role="group"
                  aria-label={row.label}
                  className="inline-flex items-center gap-1 shrink-0"
                >
                  {STATE_OPTIONS.map((opt) => {
                    const active = current === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        aria-pressed={active}
                        onClick={() => setPerm(row.key, opt.id)}
                        className={
                          "px-2 py-1 rounded-md border text-[11px] transition-colors " +
                          (active
                            ? opt.activeCls
                            : "border-white/10 bg-white/[0.03] text-zinc-400 hover:text-zinc-200 hover:bg-white/[0.07]")
                        }
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* 3. Sharing Exceptions */}
      <section className={cardCls}>
        <div className="space-y-0.5">
          <div className="flex items-center gap-2 text-zinc-200 font-semibold">
            <Check className="w-3.5 h-3.5 text-sky-300" />
            <span>Sharing Exceptions</span>
            {exceptions.length > 0 && (
              <span className="px-1.5 py-0.2 rounded-full bg-sky-500/15 text-sky-300 text-[10px]">
                {exceptions.length}
              </span>
            )}
          </div>
          <p className="text-[11px] text-zinc-400">
            Explicitly allow specific community sharing scenarios (Sync displays these cleanly in the mod&apos;s Permissions popup).
          </p>
        </div>

        <div className="flex flex-wrap gap-1.5">
          {SHARING_EXCEPTION_PRESETS.map((preset) => {
            const active = exceptions.some(
              (e) => e.toLowerCase() === preset.toLowerCase()
            );
            return (
              <button
                key={preset}
                type="button"
                aria-pressed={active}
                onClick={() => toggleException(preset)}
                className={
                  "inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11px] text-left transition-colors " +
                  (active
                    ? "border-sky-400/45 bg-sky-500/15 text-sky-100 font-medium"
                    : "border-white/10 bg-white/[0.03] text-zinc-300 hover:bg-white/[0.08]")
                }
              >
                {active ? (
                  <Check className="w-3 h-3 text-sky-300 shrink-0" />
                ) : (
                  <Plus className="w-3 h-3 text-zinc-500 shrink-0" />
                )}
                <span>{preset}</span>
              </button>
            );
          })}
        </div>

        {/* Custom exceptions added beyond presets */}
        {exceptions
          .filter(
            (ex) =>
              !SHARING_EXCEPTION_PRESETS.some(
                (p) => p.toLowerCase() === ex.toLowerCase()
              )
          )
          .map((custom) => (
            <div
              key={custom}
              className="flex items-center justify-between gap-2 rounded-lg border border-sky-400/30 bg-sky-500/10 px-2.5 py-1.5 text-[11px] text-sky-100"
            >
              <span className="break-words">{custom}</span>
              <button
                type="button"
                onClick={() => toggleException(custom)}
                className="text-sky-300 hover:text-rose-300 p-0.5 shrink-0"
                title="Remove exception"
              >
                <X className="w-3 h-3" />
              </button>
            </div>
          ))}

        <div className="flex gap-2">
          <input
            type="text"
            className={inputCls}
            value={customException}
            onChange={(e) => setCustomException(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                addCustomException();
              }
            }}
            placeholder="Add a custom sharing exception (e.g. Allowed on RP servers with link)…"
          />
          <button
            type="button"
            onClick={addCustomException}
            disabled={!customException.trim()}
            className="inline-flex items-center gap-1 rounded-lg border border-white/15 bg-white/[0.06] hover:bg-white/[0.12] px-3 py-1.5 text-[11px] font-medium text-zinc-100 disabled:opacity-40 shrink-0"
          >
            <Plus className="w-3 h-3" /> Add
          </button>
        </div>

        <label className="block space-y-1 pt-1">
          <span className="text-[11px] text-zinc-400">
            Additional permissions / usage notes (optional)
          </span>
          <textarea
            rows={2}
            className={inputCls}
            value={legal.permissionsNotes ?? ""}
            onChange={(e) => patchLegal({ permissionsNotes: e.target.value })}
            placeholder="Any extra conditions, contact instructions, or redistribution notes…"
          />
        </label>
      </section>

      {/* 4. Credits & Attributions */}
      <section className={cardCls}>
        <div className="flex items-center gap-2 text-zinc-200 font-semibold">
          <Users className="w-3.5 h-3.5 text-amber-300" />
          <span>Credits &amp; Attributions</span>
          {credits.length > 0 && (
            <span className="px-1.5 py-0.2 rounded-full bg-white/10 text-zinc-300 text-[10px]">
              {credits.length}
            </span>
          )}
        </div>

        {credits.length > 0 && (
          <div className="space-y-1.5">
            {credits.map((c, idx) => (
              <div
                key={`${c.name}-${idx}`}
                className="flex items-center justify-between gap-2 rounded-lg border border-white/10 bg-black/30 px-2.5 py-1.5"
              >
                <div className="min-w-0">
                  <div className="font-medium text-zinc-100 truncate">
                    {c.name}
                    {c.role && (
                      <span className="text-zinc-400 font-normal"> · {c.role}</span>
                    )}
                    {c.license && (
                      <span className="ml-1.5 px-1.5 py-0.2 rounded bg-white/10 text-[10px] font-mono text-amber-200">
                        {c.license}
                      </span>
                    )}
                  </div>
                  {c.url && (
                    <div className="text-[10.5px] text-sky-300/80 truncate">
                      {c.url}
                    </div>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => removeCredit(idx)}
                  className="text-zinc-400 hover:text-rose-300 p-1 shrink-0"
                  title="Remove credit"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            ))}
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          <input
            type="text"
            className={inputCls}
            value={creditName}
            onChange={(e) => setCreditName(e.target.value)}
            placeholder="Creator / project name (e.g. RE-UE4SS Team)"
          />
          <input
            type="text"
            className={inputCls}
            value={creditRole}
            onChange={(e) => setCreditRole(e.target.value)}
            placeholder="Role / asset (e.g. Base mesh, UE4SS)"
          />
          <input
            type="text"
            className={inputCls}
            value={creditLicense}
            onChange={(e) => setCreditLicense(e.target.value)}
            placeholder="License (e.g. MIT, CC BY 4.0)"
          />
          <div className="flex gap-1.5">
            <input
              type="text"
              className={inputCls}
              value={creditUrl}
              onChange={(e) => setCreditUrl(e.target.value)}
              placeholder="Source URL (optional)"
            />
            <button
              type="button"
              onClick={addCredit}
              disabled={!creditName.trim()}
              className="inline-flex items-center gap-1 rounded-lg border border-amber-400/35 bg-amber-500/15 hover:bg-amber-500/25 px-2.5 py-1.5 text-[11px] font-semibold text-amber-200 disabled:opacity-40 shrink-0"
            >
              <Plus className="w-3 h-3" /> Add
            </button>
          </div>
        </div>
      </section>
    </div>
  );
}
