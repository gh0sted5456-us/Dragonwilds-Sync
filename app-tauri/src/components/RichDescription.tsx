import { Fragment, useMemo, type ReactNode } from "react";
import { ExternalLink, Play } from "lucide-react";
import { openLink } from "../lib/providerLinks";
import { parseRichMarkup, type RichNode } from "../lib/richMarkup";

interface RichDescriptionProps {
  text: string | null | undefined;
  /** Compact spacing and smaller typography for file descriptions, pickers, and FOMOD panes. */
  compact?: boolean;
  /** Optional fallback element when text is empty. */
  emptyFallback?: ReactNode;
  className?: string;
}

const SIZE_CLASSES: Record<"xs" | "sm" | "base" | "lg" | "xl" | "2xl", string> = {
  xs: "text-xs",
  sm: "text-[13px]",
  base: "text-sm",
  lg: "text-base font-medium",
  xl: "text-lg font-semibold",
  "2xl": "text-xl font-bold",
};

const COMPACT_SIZE_CLASSES: Record<"xs" | "sm" | "base" | "lg" | "xl" | "2xl", string> = {
  xs: "text-[11px]",
  sm: "text-xs",
  base: "text-xs",
  lg: "text-sm font-medium",
  xl: "text-sm font-semibold",
  "2xl": "text-base font-bold",
};

function alignClass(align?: "left" | "center" | "right"): string {
  if (align === "center") return "text-center";
  if (align === "right") return "text-right";
  return "";
}

function renderNodes(nodes: RichNode[], compact: boolean, keyPrefix = "n"): ReactNode {
  return nodes.map((node, i) => {
    const key = `${keyPrefix}-${i}`;
    switch (node.type) {
      case "text":
        return <Fragment key={key}>{node.text}</Fragment>;

      case "br":
        return <br key={key} />;

      case "hr":
        return (
          <hr
            key={key}
            className={compact ? "border-white/10 my-2" : "border-zinc-800 my-3"}
          />
        );

      case "heading": {
        const headingClass = compact
          ? node.level <= 2
            ? "text-xs font-semibold text-amber-300 pt-1.5"
            : "text-xs font-semibold text-zinc-100 pt-1"
          : node.level === 1
            ? "text-lg font-bold text-amber-300 pt-3 pb-0.5 border-b border-white/[0.08]"
            : node.level === 2
              ? "text-base font-semibold text-amber-300 pt-2.5"
              : node.level === 3
                ? "text-sm font-semibold text-zinc-100 pt-2"
                : "text-sm font-medium text-zinc-200 pt-1.5";
        return (
          <h3 key={key} className={headingClass}>
            {renderNodes(node.children, compact, key)}
          </h3>
        );
      }

      case "paragraph":
        return (
          <p
            key={key}
            className={`break-words ${alignClass(node.align)}`}
          >
            {renderNodes(node.children, compact, key)}
          </p>
        );

      case "align":
        return (
          <div
            key={key}
            className={`${compact ? "space-y-1.5" : "space-y-2"} ${alignClass(node.align)}`}
          >
            {renderNodes(node.children, compact, key)}
          </div>
        );

      case "bold":
        return (
          <strong key={key} className="font-semibold text-zinc-100">
            {renderNodes(node.children, compact, key)}
          </strong>
        );

      case "italic":
        return (
          <em key={key} className="italic">
            {renderNodes(node.children, compact, key)}
          </em>
        );

      case "underline":
        return (
          <span key={key} className="underline underline-offset-2">
            {renderNodes(node.children, compact, key)}
          </span>
        );

      case "strike":
        return (
          <del key={key} className="line-through text-zinc-500">
            {renderNodes(node.children, compact, key)}
          </del>
        );

      case "sub":
        return <sub key={key}>{renderNodes(node.children, compact, key)}</sub>;

      case "sup":
        return <sup key={key}>{renderNodes(node.children, compact, key)}</sup>;

      case "inlineCode":
        return (
          <code
            key={key}
            className="px-1.5 py-0.5 rounded bg-white/[0.07] border border-white/[0.08] font-mono text-[0.9em] text-amber-200 break-all"
          >
            {node.text}
          </code>
        );

      case "codeBlock":
        return (
          <pre
            key={key}
            className={`rounded-lg border border-white/10 bg-black/55 font-mono text-zinc-200 overflow-x-auto whitespace-pre-wrap break-words select-text ${
              compact ? "p-2 text-[11px]" : "p-3 text-xs leading-relaxed"
            }`}
          >
            <code>{node.text}</code>
          </pre>
        );

      case "color":
        return (
          <span key={key} style={{ color: node.color }}>
            {renderNodes(node.children, compact, key)}
          </span>
        );

      case "size":
        return (
          <span
            key={key}
            className={compact ? COMPACT_SIZE_CLASSES[node.scale] : SIZE_CLASSES[node.scale]}
          >
            {renderNodes(node.children, compact, key)}
          </span>
        );

      case "link":
        return (
          <button
            key={key}
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              void openLink(node.href);
            }}
            title={node.href}
            className="text-amber-300 hover:text-amber-200 hover:underline break-words inline text-left"
          >
            {renderNodes(node.children, compact, key)}
          </button>
        );

      case "image":
        return (
          <span key={key} className={compact ? "inline-block py-1" : "block py-1.5"}>
            <img
              src={node.src}
              alt={node.alt || "Mod image"}
              loading="lazy"
              style={node.width ? { maxWidth: `min(100%, ${node.width}px)` } : undefined}
              onError={(e) => {
                (e.currentTarget as HTMLImageElement).style.display = "none";
              }}
              className={`max-w-full rounded-xl border border-zinc-800 object-contain bg-zinc-950 ${
                compact ? "max-h-48" : "max-h-96"
              }`}
            />
          </span>
        );

      case "youtube":
        return (
          <button
            key={key}
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              void openLink(node.url);
            }}
            className="group my-1.5 flex items-center gap-3 rounded-xl border border-white/10 bg-black/40 hover:border-amber-400/40 hover:bg-black/60 p-2 text-left transition-colors max-w-md"
          >
            <div className="relative w-24 h-14 rounded-lg overflow-hidden bg-zinc-900 shrink-0 border border-white/10">
              <img
                src={`https://img.youtube.com/vi/${node.videoId}/hqdefault.jpg`}
                alt="YouTube preview"
                loading="lazy"
                className="w-full h-full object-cover opacity-85 group-hover:opacity-100 transition-opacity"
              />
              <span className="absolute inset-0 flex items-center justify-center bg-black/35">
                <Play className="w-5 h-5 text-white fill-white/90" />
              </span>
            </div>
            <div className="min-w-0 flex-1 space-y-0.5">
              <div className="text-xs font-semibold text-zinc-100 group-hover:text-amber-200 inline-flex items-center gap-1">
                Watch on YouTube <ExternalLink className="w-3 h-3" />
              </div>
              <div className="text-[11px] font-mono text-zinc-400 truncate">
                {node.url}
              </div>
            </div>
          </button>
        );

      case "list": {
        const ListTag = node.ordered ? "ol" : "ul";
        return (
          <ListTag
            key={key}
            className={`${
              node.ordered ? "list-decimal" : "list-disc"
            } pl-5 space-y-1 marker:text-amber-400/90`}
          >
            {node.items.map((item, idx) => (
              <li key={`${key}-li-${idx}`} className="pl-0.5 break-words">
                {renderNodes(item, compact, `${key}-li-${idx}`)}
              </li>
            ))}
          </ListTag>
        );
      }

      case "quote":
        return (
          <blockquote
            key={key}
            className={`rounded-r-lg border-l-2 border-amber-400/50 bg-white/[0.03] ${
              compact ? "pl-3 pr-2 py-1.5 space-y-1" : "pl-3.5 pr-3 py-2 space-y-1.5"
            }`}
          >
            {node.author && (
              <div className="text-[11px] font-semibold text-amber-300/90">
                {node.author} wrote:
              </div>
            )}
            <div className="text-zinc-300/95 space-y-1.5">
              {renderNodes(node.children, compact, key)}
            </div>
          </blockquote>
        );

      case "spoiler":
        return (
          <details
            key={key}
            className="rounded-lg border border-white/10 bg-white/[0.025] px-3 py-2"
          >
            <summary className="cursor-pointer select-none text-xs font-semibold text-amber-200 hover:text-amber-100">
              {node.title || "Spoiler (click to reveal)"}
            </summary>
            <div className={`mt-2 pt-2 border-t border-white/[0.07] ${compact ? "space-y-1.5" : "space-y-2"}`}>
              {renderNodes(node.children, compact, key)}
            </div>
          </details>
        );

      case "table":
        return (
          <div key={key} className="overflow-x-auto rounded-lg border border-white/10">
            <table className="w-full border-collapse text-left text-xs">
              <tbody>
                {node.rows.map((row, rIdx) => (
                  <tr
                    key={`${key}-r-${rIdx}`}
                    className="border-b border-white/[0.07] last:border-b-0 odd:bg-white/[0.015]"
                  >
                    {row.cells.map((cell, cIdx) => {
                      const CellTag = cell.header ? "th" : "td";
                      return (
                        <CellTag
                          key={`${key}-r-${rIdx}-c-${cIdx}`}
                          className={`px-2.5 py-1.5 align-top border-r border-white/[0.06] last:border-r-0 ${
                            cell.header
                              ? "font-semibold text-zinc-100 bg-white/[0.04]"
                              : "text-zinc-300"
                          }`}
                        >
                          {renderNodes(cell.children, compact, `${key}-r-${rIdx}-c-${cIdx}`)}
                        </CellTag>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );
    }
  });
}

export function RichDescription({
  text,
  compact = false,
  emptyFallback = null,
  className = "",
}: RichDescriptionProps) {
  const nodes = useMemo(() => parseRichMarkup(text), [text]);
  if (nodes.length === 0) {
    return <>{emptyFallback}</>;
  }
  return (
    <div
      className={`${
        compact
          ? "space-y-1.5 text-xs text-zinc-300 leading-relaxed"
          : "space-y-2.5 text-sm text-zinc-300 leading-relaxed"
      } ${className}`}
    >
      {renderNodes(nodes, compact)}
    </div>
  );
}
