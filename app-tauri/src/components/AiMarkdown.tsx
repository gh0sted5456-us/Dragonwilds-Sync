import { useState, type ReactNode } from "react";
import { Check, Copy, Wand2 } from "lucide-react";
import { openLink } from "../lib/providerLinks";

interface AiMarkdownProps {
  text: string;
  hasActiveModDraft?: boolean;
  onApplyCodeBlock?: (target: "nexus_bbcode" | "cf_html", code: string) => void;
}

type Block =
  | { kind: "code"; lang: string; code: string }
  | { kind: "heading"; level: number; text: string }
  | { kind: "ul"; items: string[] }
  | { kind: "ol"; items: string[] }
  | { kind: "quote"; lines: string[] }
  | { kind: "hr" }
  | { kind: "p"; text: string };

function parseMarkdownBlocks(raw: string): Block[] {
  const lines = raw.replace(/\r\n/g, "\n").split("\n");
  const blocks: Block[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i++;
      continue;
    }

    // Fenced code block ```lang
    const fence = /^```([a-zA-Z0-9_-]*)\s*$/.exec(trimmed);
    if (fence) {
      const lang = (fence[1] || "").toLowerCase();
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith("```")) {
        codeLines.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++;
      blocks.push({ kind: "code", lang, code: codeLines.join("\n") });
      continue;
    }

    // Horizontal rule
    if (/^(?:---|\*\*\*|___)\s*$/.test(trimmed)) {
      blocks.push({ kind: "hr" });
      i++;
      continue;
    }

    // Heading
    const h = /^(#{1,4})\s+(.+)$/.exec(trimmed);
    if (h) {
      blocks.push({ kind: "heading", level: h[1].length, text: h[2].trim() });
      i++;
      continue;
    }

    // Blockquote
    if (trimmed.startsWith("> ")) {
      const qLines: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith(">")) {
        qLines.push(lines[i].trim().replace(/^>\s?/, ""));
        i++;
      }
      blocks.push({ kind: "quote", lines: qLines });
      continue;
    }

    // Unordered list
    if (/^[-*+]\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^[-*+]\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^[-*+]\s+/, ""));
        i++;
      }
      blocks.push({ kind: "ul", items });
      continue;
    }

    // Ordered list
    if (/^\d+\.\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^\d+\.\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^\d+\.\s+/, ""));
        i++;
      }
      blocks.push({ kind: "ol", items });
      continue;
    }

    // Paragraph (coalesce contiguous plain lines)
    const pLines: string[] = [line];
    i++;
    while (
      i < lines.length &&
      lines[i].trim() &&
      !lines[i].trim().startsWith("```") &&
      !/^#{1,4}\s+/.test(lines[i].trim()) &&
      !/^[-*+]\s+/.test(lines[i].trim()) &&
      !/^\d+\.\s+/.test(lines[i].trim()) &&
      !lines[i].trim().startsWith("> ") &&
      !/^(?:---|\*\*\*|___)\s*$/.test(lines[i].trim())
    ) {
      pLines.push(lines[i]);
      i++;
    }
    blocks.push({ kind: "p", text: pLines.join("\n") });
  }

  return blocks;
}

function renderInline(text: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  const tokenRegex =
    /(`[^`\n]+`|\*\*[^*\n]+\*\*|\*[^*\n]+\*|~~[^~\n]+~~|\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)|(https?:\/\/[^\s<)]+))/g;
  let last = 0;
  let match: RegExpExecArray | null;
  let key = 0;

  while ((match = tokenRegex.exec(text)) !== null) {
    if (match.index > last) {
      nodes.push(text.slice(last, match.index));
    }
    const token = match[0];
    if (token.startsWith("`")) {
      nodes.push(
        <code
          key={key++}
          className="px-1.5 py-0.5 rounded bg-white/[.08] border border-white/10 font-mono text-[11px] text-amber-200"
        >
          {token.slice(1, -1)}
        </code>
      );
    } else if (token.startsWith("**")) {
      nodes.push(
        <strong key={key++} className="font-semibold text-zinc-50">
          {token.slice(2, -2)}
        </strong>
      );
    } else if (token.startsWith("*")) {
      nodes.push(
        <em key={key++} className="italic text-zinc-200">
          {token.slice(1, -1)}
        </em>
      );
    } else if (token.startsWith("~~")) {
      nodes.push(
        <del key={key++} className="text-zinc-400">
          {token.slice(2, -2)}
        </del>
      );
    } else if (match[2] && match[3]) {
      const href = match[3];
      nodes.push(
        <button
          key={key++}
          type="button"
          onClick={() => void openLink(href)}
          className="text-amber-300 hover:underline font-medium inline"
        >
          {match[2]}
        </button>
      );
    } else if (match[4]) {
      const href = match[4];
      nodes.push(
        <button
          key={key++}
          type="button"
          onClick={() => void openLink(href)}
          className="text-amber-300 hover:underline break-all inline"
        >
          {href}
        </button>
      );
    }
    last = match.index + token.length;
  }
  if (last < text.length) {
    nodes.push(text.slice(last));
  }
  return nodes;
}

function CodeBlockCard({
  lang,
  code,
  hasActiveModDraft,
  onApplyCodeBlock,
}: {
  lang: string;
  code: string;
  hasActiveModDraft?: boolean;
  onApplyCodeBlock?: (target: "nexus_bbcode" | "cf_html", code: string) => void;
}) {
  const [copied, setCopied] = useState(false);
  const isBb = lang === "bbcode" || lang === "bb" || /\[heading\]|\[b\]|\[list\]/i.test(code);
  const isHtml = lang === "html" || (/<h[1-4]>|<ul|<strong|<p>/i.test(code) && !isBb);

  return (
    <div className="my-2 rounded-xl border border-white/12 bg-zinc-950/95 overflow-hidden">
      <div className="flex items-center justify-between gap-2 px-3 py-1.5 border-b border-white/10 bg-white/[.03] text-[10.5px]">
        <span className="font-mono uppercase tracking-wider text-zinc-400">
          {lang || (isBb ? "bbcode" : isHtml ? "html" : "code")}
        </span>
        <div className="flex items-center gap-1.5">
          {hasActiveModDraft && onApplyCodeBlock && isBb && (
            <button
              type="button"
              onClick={() => onApplyCodeBlock("nexus_bbcode", code)}
              className="inline-flex items-center gap-1 rounded px-2 py-0.5 font-semibold bg-amber-400/15 hover:bg-amber-400 hover:text-zinc-950 text-amber-200 border border-amber-400/35 transition-colors"
            >
              <Wand2 size={10} /> Apply → Nexus
            </button>
          )}
          {hasActiveModDraft && onApplyCodeBlock && isHtml && (
            <button
              type="button"
              onClick={() => onApplyCodeBlock("cf_html", code)}
              className="inline-flex items-center gap-1 rounded px-2 py-0.5 font-semibold bg-orange-500/15 hover:bg-orange-400 hover:text-zinc-950 text-orange-200 border border-orange-400/35 transition-colors"
            >
              <Wand2 size={10} /> Apply → CurseForge
            </button>
          )}
          <button
            type="button"
            onClick={async () => {
              await navigator.clipboard.writeText(code).catch(() => {});
              setCopied(true);
              window.setTimeout(() => setCopied(false), 1800);
            }}
            className="inline-flex items-center gap-1 rounded px-2 py-0.5 bg-white/[.06] hover:bg-white/[.14] text-zinc-300"
          >
            {copied ? <Check size={10} className="text-emerald-300" /> : <Copy size={10} />}
            {copied ? "Copied" : "Copy"}
          </button>
        </div>
      </div>
      <pre className="p-3 overflow-x-auto font-mono text-[11.5px] leading-relaxed text-zinc-200 select-text">
        {code}
      </pre>
    </div>
  );
}

export function AiMarkdown({
  text,
  hasActiveModDraft,
  onApplyCodeBlock,
}: AiMarkdownProps) {
  const blocks = parseMarkdownBlocks(text);
  return (
    <div className="space-y-2 text-xs leading-relaxed text-zinc-200 select-text">
      {blocks.map((b, idx) => {
        switch (b.kind) {
          case "code":
            return (
              <CodeBlockCard
                key={idx}
                lang={b.lang}
                code={b.code}
                hasActiveModDraft={hasActiveModDraft}
                onApplyCodeBlock={onApplyCodeBlock}
              />
            );
          case "heading": {
            const cls =
              b.level === 1
                ? "text-sm font-bold text-amber-200 pt-1"
                : b.level === 2
                  ? "text-[13px] font-bold text-zinc-50 pt-1"
                  : "text-xs font-semibold text-zinc-100 pt-0.5";
            return (
              <div key={idx} className={cls}>
                {renderInline(b.text)}
              </div>
            );
          }
          case "hr":
            return <hr key={idx} className="border-white/10 my-2" />;
          case "quote":
            return (
              <blockquote
                key={idx}
                className="border-l-2 border-amber-400/50 pl-3 py-0.5 text-zinc-300 italic space-y-1"
              >
                {b.lines.map((l, j) => (
                  <p key={j}>{renderInline(l)}</p>
                ))}
              </blockquote>
            );
          case "ul":
            return (
              <ul key={idx} className="list-disc pl-5 space-y-1">
                {b.items.map((item, j) => (
                  <li key={j}>{renderInline(item)}</li>
                ))}
              </ul>
            );
          case "ol":
            return (
              <ol key={idx} className="list-decimal pl-5 space-y-1">
                {b.items.map((item, j) => (
                  <li key={j}>{renderInline(item)}</li>
                ))}
              </ol>
            );
          case "p":
            return (
              <p key={idx} className="whitespace-pre-wrap break-words">
                {renderInline(b.text)}
              </p>
            );
        }
      })}
    </div>
  );
}
