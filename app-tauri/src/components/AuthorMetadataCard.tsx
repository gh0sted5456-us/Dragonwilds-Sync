import { useState } from "react";
import {
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  ExternalLink,
  Plus,
  ShieldAlert,
  Sparkles,
  Tag,
  X,
} from "lucide-react";
import { openLink } from "../lib/providerLinks";
import {
  AI_DISCLOSURE_TIERS,
  CURATED_DRAGONWILDS_TAGS,
  FALLBACK_DRAGONWILDS_CATEGORIES,
  mapNexusCategoryToCurseForge,
  type AiDisclosureTier,
  type AuthorPageExtras,
} from "../lib/authorExtras";
import type { NexusCategory } from "../types";

interface AuthorMetadataCardProps {
  extras: AuthorPageExtras;
  categories: NexusCategory[];
  nexusEditDetailsUrl?: string | null;
  onChange: (next: AuthorPageExtras, reason: string) => void;
  onInsertAiDisclosure: (target: "nexus" | "curseforge" | "both") => void;
}

export function AuthorMetadataCard({
  extras,
  categories,
  nexusEditDetailsUrl,
  onChange,
  onInsertAiDisclosure,
}: AuthorMetadataCardProps) {
  const [expanded, setExpanded] = useState(false);
  const [customTag, setCustomTag] = useState("");
  const [copiedTags, setCopiedTags] = useState(false);

  const catList = categories.length > 0 ? categories : FALLBACK_DRAGONWILDS_CATEGORIES;
  const cfCategory = mapNexusCategoryToCurseForge(extras.categoryName);
  const activeTier =
    AI_DISCLOSURE_TIERS.find((t) => t.id === extras.aiDisclosure.tier) ??
    AI_DISCLOSURE_TIERS[0];

  const toggleTag = (tag: string) => {
    const exists = extras.tags.includes(tag);
    const nextTags = exists
      ? extras.tags.filter((t) => t !== tag)
      : [...extras.tags, tag];
    onChange({ ...extras, tags: nextTags }, exists ? `Removed tag "${tag}"` : `Added tag "${tag}"`);
  };

  const addCustomTag = () => {
    const clean = customTag.trim();
    if (!clean || extras.tags.includes(clean)) {
      setCustomTag("");
      return;
    }
    onChange({ ...extras, tags: [...extras.tags, clean] }, `Added tag "${clean}"`);
    setCustomTag("");
  };

  const setTier = (tier: AiDisclosureTier) => {
    onChange(
      {
        ...extras,
        aiDisclosure: {
          ...extras.aiDisclosure,
          tier,
          includesMediaTag: tier === "none" ? false : extras.aiDisclosure.includesMediaTag,
        },
      },
      `Set AI Disclosure → ${AI_DISCLOSURE_TIERS.find((t) => t.id === tier)?.label ?? tier}`
    );
  };

  return (
    <section className="rounded-xl border border-white/10 bg-zinc-900/70 overflow-hidden">
      {/* Compact Summary Bar */}
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="w-full px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-left hover:bg-white/[.02] transition-colors"
      >
        <div className="flex flex-wrap items-center gap-2 text-xs">
          {expanded ? (
            <ChevronDown size={14} className="text-zinc-400" />
          ) : (
            <ChevronRight size={14} className="text-zinc-400" />
          )}
          <Tag size={13} className="text-amber-300" />
          <span className="font-semibold text-zinc-100">
            Category, Tags &amp; AI Disclosure
          </span>
          {extras.categoryName && (
            <span className="px-2 py-0.5 rounded-full text-[10.5px] bg-white/[.06] border border-white/10 text-zinc-200">
              {extras.categoryName}
            </span>
          )}
          <span
            className={`px-2 py-0.5 rounded-full text-[10.5px] border ${
              extras.aiDisclosure.tier === "none"
                ? "bg-emerald-500/12 border-emerald-400/25 text-emerald-300"
                : "bg-amber-400/15 border-amber-400/35 text-amber-200"
            }`}
          >
            {activeTier.nexusTag}
          </span>
          {extras.tags.length > 0 && (
            <span className="text-[11px] text-zinc-400">
              {extras.tags.length} tag{extras.tags.length === 1 ? "" : "s"}
            </span>
          )}
        </div>
        <span className="text-[11px] text-zinc-400">
          {expanded ? "Hide" : "Configure Nexus metadata & AI disclosure"}
        </span>
      </button>

      {expanded && (
        <div className="px-4 pb-4 pt-2 border-t border-white/[.07] space-y-4 text-xs">
          {/* Row 1: Live Nexus Category + Auto-Mapped CurseForge Category */}
          <div className="grid md:grid-cols-2 gap-3">
            <label className="space-y-1 text-zinc-400">
              <span>Nexus Mods Category (RuneScape: Dragonwilds)</span>
              <select
                className="w-full rounded-lg bg-black/40 border border-white/10 px-3 py-2 text-xs text-zinc-100 focus:outline-none focus:border-amber-400/50"
                value={extras.categoryName}
                onChange={(e) => {
                  const name = e.target.value;
                  const found = catList.find((c) => c.name === name);
                  onChange(
                    {
                      ...extras,
                      categoryId: found?.id ?? null,
                      categoryName: name,
                    },
                    `Set category → ${name || "Unset"}`
                  );
                }}
              >
                <option value="">Select Nexus category…</option>
                {catList.map((c) => (
                  <option key={c.id} value={c.name}>
                    {c.name}
                  </option>
                ))}
              </select>
            </label>

            <div className="rounded-lg border border-white/[.08] bg-black/25 px-3 py-2 flex flex-col justify-center space-y-1">
              <div className="text-[10.5px] uppercase tracking-wider text-zinc-500 font-semibold">
                CurseForge Category Mapping
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-orange-200 font-medium">{cfCategory}</span>
                {nexusEditDetailsUrl && (
                  <button
                    type="button"
                    onClick={() => openLink(nexusEditDetailsUrl)}
                    className="inline-flex items-center gap-1 text-[11px] text-amber-300 hover:underline"
                  >
                    <ExternalLink size={11} /> Nexus Details Step
                  </button>
                )}
              </div>
            </div>
          </div>

          {/* Row 2: Interactive Tag Picker */}
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-zinc-300 font-medium">
                Tags ({extras.tags.length})
              </span>
              <div className="flex items-center gap-1.5">
                {extras.tags.length > 0 && (
                  <button
                    type="button"
                    onClick={async () => {
                      await navigator.clipboard.writeText(extras.tags.join(", "));
                      setCopiedTags(true);
                      setTimeout(() => setCopiedTags(false), 1800);
                    }}
                    className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] border border-white/10 bg-white/[.04] hover:bg-white/[.1] text-zinc-300"
                  >
                    {copiedTags ? <Check size={11} className="text-emerald-300" /> : <Copy size={11} />}
                    Copy Tags
                  </button>
                )}
              </div>
            </div>

            <div className="flex flex-wrap gap-1.5">
              {CURATED_DRAGONWILDS_TAGS.map((tag) => {
                const selected = extras.tags.includes(tag);
                return (
                  <button
                    key={tag}
                    type="button"
                    onClick={() => toggleTag(tag)}
                    className={`rounded-full px-2.5 py-1 text-[11px] border transition-colors ${
                      selected
                        ? "bg-amber-400/20 border-amber-400/45 text-amber-100 font-medium"
                        : "bg-white/[.03] border-white/10 text-zinc-400 hover:text-zinc-100 hover:bg-white/[.08]"
                    }`}
                  >
                    {selected ? "✓ " : "+ "}
                    {tag}
                  </button>
                );
              })}
              {extras.tags
                .filter((t) => !(CURATED_DRAGONWILDS_TAGS as readonly string[]).includes(t))
                .map((tag) => (
                  <span
                    key={tag}
                    className="inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] bg-sky-500/15 border border-sky-400/35 text-sky-200"
                  >
                    {tag}
                    <button
                      type="button"
                      onClick={() => toggleTag(tag)}
                      className="hover:text-rose-300"
                    >
                      <X size={10} />
                    </button>
                  </span>
                ))}
            </div>

            <div className="flex items-center gap-1.5 max-w-xs">
              <input
                className="flex-1 rounded-lg bg-black/40 border border-white/10 px-2.5 py-1.5 text-[11px] text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-amber-400/50"
                placeholder="Add custom tag…"
                value={customTag}
                onChange={(e) => setCustomTag(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    addCustomTag();
                  }
                }}
              />
              <button
                type="button"
                onClick={addCustomTag}
                className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-[11px] border border-white/10 bg-white/[.05] hover:bg-white/[.12] text-zinc-200"
              >
                <Plus size={11} /> Add
              </button>
            </div>
          </div>

          {/* Row 3: Mandatory Nexus AI Disclosure Wizard */}
          <div className="rounded-xl border border-amber-400/20 bg-black/30 p-3.5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <ShieldAlert size={14} className="text-amber-300" />
                <span className="font-semibold text-zinc-100">
                  Nexus Generative AI Disclosure
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => onInsertAiDisclosure("nexus")}
                  className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-[11px] font-medium bg-amber-400/15 hover:bg-amber-400 hover:text-zinc-950 text-amber-200 border border-amber-400/35 transition-colors"
                >
                  <Sparkles size={11} /> Insert into Nexus
                </button>
                <button
                  type="button"
                  onClick={() => onInsertAiDisclosure("both")}
                  className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-[11px] font-medium bg-white/[.06] hover:bg-white/[.14] text-zinc-200 border border-white/10 transition-colors"
                >
                  Insert into Both Platforms
                </button>
              </div>
            </div>

            <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-2">
              {AI_DISCLOSURE_TIERS.map((tier) => {
                const active = extras.aiDisclosure.tier === tier.id;
                return (
                  <button
                    key={tier.id}
                    type="button"
                    onClick={() => setTier(tier.id)}
                    className={`text-left rounded-lg border p-2.5 space-y-1 transition-colors ${
                      active
                        ? "border-amber-400/50 bg-amber-400/12 text-zinc-50"
                        : "border-white/10 bg-white/[.02] text-zinc-400 hover:bg-white/[.06] hover:text-zinc-200"
                    }`}
                  >
                    <div className="text-[11.5px] font-semibold">{tier.label}</div>
                    <p className="text-[10px] leading-snug opacity-85">{tier.shortDesc}</p>
                  </button>
                );
              })}
            </div>

            {extras.aiDisclosure.tier !== "none" && (
              <div className="grid md:grid-cols-2 gap-2.5 pt-1">
                <label className="space-y-1 text-zinc-400">
                  <span className="text-[11px]">Tools / Models Used (required by Nexus for AI-Assisted)</span>
                  <input
                    className="w-full rounded-lg bg-black/40 border border-white/10 px-2.5 py-1.5 text-xs text-zinc-100 placeholder:text-zinc-500"
                    placeholder="e.g. Gemini Nano Banana for seamless wood albedo textures"
                    value={extras.aiDisclosure.tools}
                    onChange={(e) =>
                      onChange(
                        {
                          ...extras,
                          aiDisclosure: { ...extras.aiDisclosure, tools: e.target.value },
                        },
                        "Updated AI tools disclosure"
                      )
                    }
                  />
                </label>
                <label className="space-y-1 text-zinc-400">
                  <span className="text-[11px]">Where AI Output Appears</span>
                  <input
                    className="w-full rounded-lg bg-black/40 border border-white/10 px-2.5 py-1.5 text-xs text-zinc-100 placeholder:text-zinc-500"
                    placeholder="e.g. Base wood plank texture upscaling & gallery hero banner"
                    value={extras.aiDisclosure.details}
                    onChange={(e) =>
                      onChange(
                        {
                          ...extras,
                          aiDisclosure: { ...extras.aiDisclosure, details: e.target.value },
                        },
                        "Updated AI usage details"
                      )
                    }
                  />
                </label>
                {extras.aiDisclosure.tier !== "media_only" && (
                  <label className="md:col-span-2 inline-flex items-center gap-2 text-[11px] text-zinc-300 cursor-pointer">
                    <input
                      type="checkbox"
                      className="accent-amber-400"
                      checked={extras.aiDisclosure.includesMediaTag}
                      onChange={(e) =>
                        onChange(
                          {
                            ...extras,
                            aiDisclosure: {
                              ...extras.aiDisclosure,
                              includesMediaTag: e.target.checked,
                            },
                          },
                          "Toggled AI Media secondary tag"
                        )
                      }
                    />
                    Also used AI for promotional thumbnails, gallery art, or page media (adds <strong>AI Media</strong> tag)
                  </label>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
