import { useState, type ReactNode } from "react";
import {
  ArrowUpCircle,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  Fingerprint,
  Layers,
  PenLine,
  Power,
  Sparkles,
  Trash2,
} from "lucide-react";
import type { SmartModGroup } from "../lib/smartModGroups";
import { LoaderPill } from "./ModCategories";
import { ModBannerBackdrop, ModThumbnail } from "./ModThumbnail";
import { MoreActions, useItemMenu } from "./ItemMenu";
import {
  isVerifiedSelfAuthor,
  resolveApiAuthorOwner,
  type VerifiedAuthorIdentity,
} from "../lib/verifiedAuthor";
import { openLink } from "../lib/providerLinks";
import { cachedSnapshot } from "./SourceCard";

const btn =
  "inline-flex items-center justify-center gap-1.5 text-xs px-2.5 py-1.5 rounded-lg border border-white/10 text-zinc-200 hover:bg-white/5 disabled:opacity-50 whitespace-nowrap transition-colors";

export interface SmartModGroupListProps<T> {
  groups: SmartModGroup<T>[];
  showThumbnails: boolean;
  busy?: boolean;
  disabledReason?: string;
  verifiedAuthor: VerifiedAuthorIdentity;
  autoExpand?: boolean;
  renderRow: (item: T) => ReactNode;
  onToggleGroup: (items: T[], enabled: boolean) => void | Promise<void>;
  onUninstallGroup?: (items: T[], title: string) => void | Promise<void>;
  onSmartLinkGroup?: (group: SmartModGroup<T>) => void | Promise<void>;
  onEditOwnedGroup?: (group: SmartModGroup<T>) => void;
}

export function SmartModGroupList<T>({
  groups,
  showThumbnails,
  busy = false,
  disabledReason,
  verifiedAuthor,
  autoExpand = false,
  renderRow,
  onToggleGroup,
  onUninstallGroup,
  onSmartLinkGroup,
  onEditOwnedGroup,
}: SmartModGroupListProps<T>) {
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const itemMenu = useItemMenu();

  if (!groups.length) return null;

  return (
    <div className="rounded-xl border border-white/10 divide-y divide-white/5 bg-zinc-950/40 overflow-hidden">
      {groups.map((group) => {
        if (group.kind === "single") {
          return <div key={group.id}>{renderRow(group.primary.raw)}</div>;
        }

        const isOpen = autoExpand || Boolean(expanded[group.id]);
        const toggleOpen = () =>
          setExpanded((prev) => ({ ...prev, [group.id]: !isOpen }));

        const allEnabled = group.enabledCount === group.totalCount;
        const someEnabled = group.enabledCount > 0 && !allEnabled;
        const anyProtected = group.items.some((i) => i.protected || i.master);
        const allLinkedOnly = group.items.every((i) => i.linked && !i.raw);
        const locked = busy || Boolean(disabledReason);

        const cachedImg =
          group.project != null
            ? cachedSnapshot({ project: group.project, page: "" })?.image ?? null
            : null;
        const masterUrl =
          group.project && group.project > 0
            ? `https://www.nexusmods.com/runescapedragonwilds/mods/${group.project}`
            : null;

        const isSelfAuthor = isVerifiedSelfAuthor(
          group.author,
          verifiedAuthor.username,
          {
            nexusModId: group.project && group.project > 0 ? group.project : null,
            identity: verifiedAuthor,
          }
        );
        const apiOwner = resolveApiAuthorOwner(group.author, {
          nexusModId: group.project && group.project > 0 ? group.project : null,
        });
        const ownerNote =
          apiOwner &&
          group.author &&
          apiOwner.owner.toLowerCase() !== group.author.toLowerCase()
            ? ` · API owner: ${apiOwner.owner}`
            : "";

        return (
          <div key={group.id} className="bg-zinc-950/30">
            <div
              {...itemMenu(group.title, [
                {
                  label: isOpen ? "Collapse parts" : `Expand ${group.totalCount} parts`,
                  icon: isOpen ? ChevronDown : ChevronRight,
                  run: toggleOpen,
                },
                {
                  label: allEnabled
                    ? `Disable all (${group.totalCount})`
                    : `Enable all (${group.totalCount})`,
                  icon: Power,
                  disabled: locked || allLinkedOnly,
                  run: () => void onToggleGroup(group.items.map((i) => i.raw), !allEnabled),
                },
                group.unlinkedCount > 0 &&
                  !!onSmartLinkGroup && {
                    label: `Smart link family (${group.unlinkedCount})`,
                    icon: Sparkles,
                    disabled: locked,
                    run: () => void onSmartLinkGroup(group),
                  },
                isSelfAuthor &&
                  !!onEditOwnedGroup && {
                    label: "Edit Mod",
                    icon: PenLine,
                    run: () => onEditOwnedGroup(group),
                  },
                !!masterUrl && {
                  label: "Open master mod page",
                  icon: ExternalLink,
                  dividerBefore: true,
                  run: () => void openLink(masterUrl),
                },
                !anyProtected &&
                  !!onUninstallGroup && {
                    label: `Uninstall all ${group.totalCount} parts cleanly…`,
                    icon: Trash2,
                    danger: true,
                    dividerBefore: true,
                    disabled: locked,
                    run: () =>
                      void onUninstallGroup(
                        group.items.map((i) => i.raw),
                        group.title
                      ),
                  },
              ])}
              className={
                "group relative isolate overflow-hidden flex items-center gap-2 px-2.5 py-2.5 transition-colors [&>*:not([data-banner-bg])]:relative [&>*:not([data-banner-bg])]:z-[1] " +
                (group.hasUpdate
                  ? "bg-amber-400/[.06] ring-1 ring-inset ring-amber-400/35 hover:bg-amber-400/[.09]"
                  : "hover:bg-white/[.035]")
              }
            >
              <ModBannerBackdrop
                modPath={group.primary.path || ""}
                project={group.project}
                imageUrl={cachedImg}
                variant="row"
                warm={group.hasUpdate}
              />

              <button
                type="button"
                onClick={toggleOpen}
                aria-expanded={isOpen}
                aria-label={`${isOpen ? "Collapse" : "Expand"} ${group.title}`}
                className="p-1 rounded-md text-zinc-400 hover:text-amber-200 hover:bg-white/10 shrink-0 transition-colors"
              >
                {isOpen ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
              </button>

              {showThumbnails && (
                <ModThumbnail
                  modPath={group.primary.path || ""}
                  project={group.project}
                  imageUrl={cachedImg}
                  alt={group.title}
                />
              )}

              <div
                className="flex-1 min-w-0 flex flex-wrap items-center gap-x-2 gap-y-1 cursor-pointer"
                onClick={toggleOpen}
              >
                <span className="font-semibold text-zinc-100 truncate max-w-[280px]" title={group.title}>
                  {group.title}
                </span>

                {group.kind === "hybrid" ? (
                  <span
                    className="inline-flex items-center gap-1 rounded-full border border-sky-400/35 bg-sky-400/12 px-2 py-0.5 text-[10px] font-semibold text-sky-200"
                    title="Hybrid multi-loader mod — toggling or uninstalling handles every part cleanly together"
                  >
                    <Layers size={10} />
                    Hybrid · {group.totalCount} parts
                  </span>
                ) : (
                  <span
                    className="inline-flex items-center gap-1 rounded-full border border-amber-300/30 bg-amber-300/10 px-2 py-0.5 text-[10px] font-medium text-amber-200"
                    title={`${group.totalCount} grouped mods sharing this master mod family`}
                  >
                    <Layers size={10} />
                    {group.totalCount} parts
                  </span>
                )}

                {group.author && (
                  <span
                    className={
                      "inline-flex items-center gap-1 text-[10px] max-w-[190px] " +
                      (isSelfAuthor
                        ? "text-emerald-300/90 font-medium"
                        : "text-zinc-400/90")
                    }
                    title={`By: ${group.author}${ownerNote}${
                      isSelfAuthor ? " · Verified author (your Nexus Mods account)" : ""
                    }`}
                  >
                    <span className="truncate">By: {group.author}</span>
                    <Fingerprint
                      size={11}
                      className={
                        "shrink-0 " +
                        (isSelfAuthor
                          ? "text-emerald-400/90"
                          : group.project
                            ? "text-amber-300/80"
                            : "text-zinc-500/80")
                      }
                    />
                  </span>
                )}

                {group.hasUpdate && (
                  <span className="inline-flex items-center gap-1 rounded-md border border-amber-300/35 bg-amber-400/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-200">
                    <ArrowUpCircle size={11} />
                    Update available
                  </span>
                )}

                {group.unlinkedCount > 0 && onSmartLinkGroup && (
                  <button
                    type="button"
                    disabled={locked}
                    onClick={(e) => {
                      e.stopPropagation();
                      void onSmartLinkGroup(group);
                    }}
                    className="inline-flex items-center gap-1 rounded-md border border-sky-400/35 bg-sky-500/15 hover:bg-sky-500/25 px-1.5 py-0.5 text-[10px] font-medium text-sky-200 transition-colors"
                    title="Auto-link unlinked parts in this group to their exact file downloads"
                  >
                    <Sparkles size={10} />
                    Smart link ({group.unlinkedCount})
                  </button>
                )}
              </div>

              <div className="flex items-center gap-1 shrink-0">
                {group.lanes.map((ln) => (
                  <LoaderPill key={ln} lane={ln} />
                ))}
              </div>

              <span
                className="inline-flex items-center gap-1.5 text-[11px] text-zinc-400 tabular-nums shrink-0"
                title={`${group.enabledCount} of ${group.totalCount} parts enabled`}
              >
                <span
                  className={
                    "h-1.5 w-1.5 rounded-full " +
                    (allEnabled
                      ? "bg-emerald-300/85"
                      : someEnabled
                        ? "bg-amber-300/85"
                        : "bg-zinc-500")
                  }
                />
                <span>
                  {group.enabledCount}/{group.totalCount}
                </span>
              </span>

              <button
                type="button"
                disabled={locked}
                title={disabledReason || (allEnabled ? "Disable all parts" : "Enable all parts")}
                onClick={() => void onToggleGroup(group.items.map((i) => i.raw), !allEnabled)}
                className={btn + " min-w-[4.5rem]"}
              >
                {allEnabled ? "Disable all" : "Enable all"}
              </button>
              <MoreActions name={group.title} />
            </div>

            {isOpen && (
              <div className="border-t border-white/[.06] bg-black/25 pl-5 divide-y divide-white/[.05]">
                {group.items.map((member) => (
                  <div key={member.id} className="border-l-2 border-amber-300/20">
                    {renderRow(member.raw)}
                  </div>
                ))}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
