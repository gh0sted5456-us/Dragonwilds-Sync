import { useEffect, useRef, useState } from "react";
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  ArrowDown,
  ArrowLeftRight,
  ArrowUp,
  Blocks,
  Check,
  Code,
  Columns2,
  Copy,
  Eraser,
  ExternalLink,
  Eye,
  FileCode2,
  FileText,
  Heading,
  Image as ImageIcon,
  Link2,
  List,
  ListOrdered,
  Monitor,
  Palette,
  PenLine,
  Quote,
  Redo2,
  Search,
  Smartphone,
  Strikethrough,
  Table2,
  Tablet,
  Trash2,
  Type,
  Underline,
  Undo2,
  X,
  Youtube,
} from "lucide-react";
import { openUrl } from "@tauri-apps/plugin-opener";
import {
  bbcodeToMarkdown,
  bbcodeToVisualHtml,
  cleanNexusLineBreaks,
  extractYouTubeVideoId,
  finalizeVisualHtmlForHtmlMode,
  htmlToBbcode,
  lintModPageMarkup,
  prepareHtmlForVisualEditor,
  sanitizeEditableHtml,
} from "../lib/modPageTemplates";
import {
  AUTHOR_PAGE_BLOCKS,
  formatVideoSnippet,
  parseVideoUrl,
} from "../lib/authorExtras";
import type { AuthorNexusGalleryImage } from "../types";
import { RichDescription } from "./RichDescription";
import { SmartMediaFinderPanel, type MediaAlignment } from "./SmartMediaFinderModal";

const COLOR_SWATCHES = [
  { hex: "#FEEAA1", name: "Sync Gold" },
  { hex: "#F59E0B", name: "Amber" },
  { hex: "#34D399", name: "Emerald" },
  { hex: "#38BDF8", name: "Sky" },
  { hex: "#FB7185", name: "Rose" },
  { hex: "#D4D4D8", name: "Silver" },
  { hex: "#FFFFFF", name: "White" },
];

const SIZE_OPTIONS = [
  { n: 1, label: "Tiny", px: "11px" },
  { n: 2, label: "Small", px: "12px" },
  { n: 3, label: "Normal", px: "14px" },
  { n: 4, label: "Large", px: "18px" },
  { n: 5, label: "Title", px: "22px" },
  { n: 6, label: "Banner", px: "28px" },
];

type EditorViewMode = "visual" | "split" | "code" | "preview";

const EDITOR_LAYOUT_KEY = "sync.author.editorLayout.v1";

function loadSavedEditorLayout(): { viewMode: EditorViewMode; flipped: boolean } {
  try {
    const raw = localStorage.getItem(EDITOR_LAYOUT_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as { viewMode?: string; flipped?: boolean };
      const vm =
        parsed.viewMode === "visual" ||
        parsed.viewMode === "split" ||
        parsed.viewMode === "code" ||
        parsed.viewMode === "preview"
          ? parsed.viewMode
          : "visual";
      return { viewMode: vm, flipped: Boolean(parsed.flipped) };
    }
  } catch {}
  return { viewMode: "visual", flipped: false };
}

interface SelectedVisualMedia {
  kind: "image" | "youtube";
  element: HTMLElement;
  src: string;
  youtubeId?: string;
  align: MediaAlignment;
  linkHref: string;
}

interface RichTwoWayEditorProps {
  mode: "bbcode" | "html";
  value: string;
  onChange: (next: string) => void;
  onCtrlS?: () => void;
  onBeforeBulkEdit?: (label: string) => void;
  onTypingEdit?: (label: string) => void;
  onUndo?: () => void;
  onRedo?: () => void;
  onToggleHistory?: () => void;
  canUndo?: boolean;
  canRedo?: boolean;
  undoCount?: number;
  redoCount?: number;
  galleryImages?: AuthorNexusGalleryImage[];
  onInspectImageUrl?: (url: string) => void;
  textareaRef?: React.RefObject<HTMLTextAreaElement | null>;
  placeholder?: string;
}

export function RichTwoWayEditor({
  mode,
  value,
  onChange,
  onCtrlS,
  onBeforeBulkEdit,
  onTypingEdit,
  onUndo,
  onRedo,
  onToggleHistory,
  canUndo = false,
  canRedo = false,
  undoCount = 0,
  redoCount = 0,
  galleryImages = [],
  onInspectImageUrl,
  textareaRef: externalRef,
  placeholder,
}: RichTwoWayEditorProps) {
  const internalRef = useRef<HTMLTextAreaElement | null>(null);
  const codeRef = externalRef ?? internalRef;
  const visualRef = useRef<HTMLDivElement | null>(null);
  const savedRangeRef = useRef<Range | null>(null);
  const syncingFromVisualRef = useRef(false);

  const [pickedColor, setPickedColor] = useState("#FEEAA1");
  const [pickedSize, setPickedSize] = useState(3);
  const [activeBlock, setActiveBlock] = useState<"p" | "h2" | "h3" | "blockquote">("p");
  const [activeFormats, setActiveFormats] = useState({
    bold: false,
    italic: false,
    underline: false,
    strike: false,
    left: false,
    center: false,
    right: false,
    ul: false,
    ol: false,
  });
  const [viewMode, setViewMode] = useState<EditorViewMode>(
    () => loadSavedEditorLayout().viewMode
  );
  const activeSideRef = useRef<"code" | "visual">(
    loadSavedEditorLayout().viewMode === "code" ? "code" : "visual"
  );
  const [splitFlipped, setSplitFlipped] = useState<boolean>(
    () => loadSavedEditorLayout().flipped
  );
  const [previewWidth, setPreviewWidth] = useState<"full" | "nexus" | "compact">("full");
  const [blocksOpen, setBlocksOpen] = useState(false);
  const [imageFinderOpen, setImageFinderOpen] = useState(false);
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState("");
  const [replaceQuery, setReplaceQuery] = useState("");
  const [videoPopoverOpen, setVideoPopoverOpen] = useState(false);
  const [videoUrlInput, setVideoUrlInput] = useState("");
  const [videoTitleInput, setVideoTitleInput] = useState("");
  const [videoAlign, setVideoAlign] = useState<MediaAlignment>("center");
  const [linkPopoverOpen, setLinkPopoverOpen] = useState(false);
  const [linkUrlInput, setLinkUrlInput] = useState("");
  const [linkTextInput, setLinkTextInput] = useState("");
  const [selectedMedia, setSelectedMedia] = useState<SelectedVisualMedia | null>(null);
  const [mediaLinkEdit, setMediaLinkEdit] = useState("");
  const [mediaLinkEditorOpen, setMediaLinkEditorOpen] = useState(false);
  const [copiedFlag, setCopiedFlag] = useState<string | null>(null);

  const clearSelectedMediaHighlight = () => {
    const root = visualRef.current;
    if (root) {
      root.querySelectorAll("[data-sync-selected]").forEach((node) => {
        node.removeAttribute("data-sync-selected");
      });
    }
    setSelectedMedia(null);
    setMediaLinkEditorOpen(false);
  };

  const detectElementAlignment = (el: HTMLElement): MediaAlignment => {
    const root = visualRef.current;
    let cur: HTMLElement | null = el.parentElement;
    while (cur && cur !== root) {
      const ta = (cur.style.textAlign || cur.getAttribute("align") || "").toLowerCase();
      if (ta === "center") return "center";
      if (ta === "right") return "right";
      if (ta === "left") return "left";
      if (cur.tagName === "CENTER") return "center";
      cur = cur.parentElement;
    }
    return "left";
  };

  const selectVisualMediaElement = (mediaEl: HTMLElement) => {
    const root = visualRef.current;
    if (!root || !root.contains(mediaEl)) return;
    root.querySelectorAll("[data-sync-selected]").forEach((node) => {
      node.removeAttribute("data-sync-selected");
    });
    mediaEl.setAttribute("data-sync-selected", "true");
    const isYt = mediaEl.getAttribute("data-sync-media") === "youtube";
    const youtubeId = isYt ? mediaEl.getAttribute("data-youtube-id") || undefined : undefined;
    const src = isYt
      ? `https://www.youtube.com/watch?v=${youtubeId ?? ""}`
      : mediaEl.getAttribute("src") || "";
    const anchor = mediaEl.closest("a");
    const linkHref = anchor && root.contains(anchor) ? anchor.getAttribute("href") || "" : "";
    const align = detectElementAlignment(mediaEl);
    activeSideRef.current = "visual";
    setSelectedMedia({
      kind: isYt ? "youtube" : "image",
      element: mediaEl,
      src,
      youtubeId,
      align,
      linkHref,
    });
    setMediaLinkEdit(linkHref);
    setMediaLinkEditorOpen(false);
  };

  const alignSelectedMedia = (nextAlign: MediaAlignment) => {
    const root = visualRef.current;
    if (!selectedMedia || !root || !root.contains(selectedMedia.element)) return false;
    onBeforeBulkEdit?.(`Align ${selectedMedia.kind} ${nextAlign}`);
    const anchor = selectedMedia.element.closest("a");
    const unit: HTMLElement =
      anchor && root.contains(anchor) ? anchor : selectedMedia.element;
    const parent = unit.parentElement;

    const isDirectAlignWrapper =
      parent &&
      parent !== root &&
      (parent.tagName === "DIV" || parent.tagName === "P" || parent.tagName === "CENTER") &&
      Array.from(parent.childNodes).every(
        (n) =>
          n === unit ||
          (n.nodeType === Node.TEXT_NODE && !n.textContent?.trim()) ||
          (n.nodeType === Node.ELEMENT_NODE && (n as HTMLElement).tagName === "BR")
      );

    if (isDirectAlignWrapper && parent) {
      if (parent.tagName === "CENTER") {
        const div = document.createElement("div");
        div.style.textAlign = nextAlign;
        parent.replaceWith(div);
        div.appendChild(unit);
      } else {
        parent.style.textAlign = nextAlign;
        parent.removeAttribute("align");
      }
    } else {
      const wrapper = document.createElement("div");
      wrapper.style.textAlign = nextAlign;
      unit.parentNode?.insertBefore(wrapper, unit);
      wrapper.appendChild(unit);
    }

    flushVisualToCode();
    selectVisualMediaElement(selectedMedia.element);
    return true;
  };

  const resizeSelectedImage = (maxWidthCss: string) => {
    const root = visualRef.current;
    if (!selectedMedia || selectedMedia.kind !== "image" || !root || !root.contains(selectedMedia.element)) {
      return;
    }
    onBeforeBulkEdit?.("Resize image");
    selectedMedia.element.style.maxWidth = maxWidthCss;
    selectedMedia.element.style.width = maxWidthCss === "100%" ? "" : maxWidthCss;
    flushVisualToCode();
    selectVisualMediaElement(selectedMedia.element);
  };

  const updateSelectedMediaLink = (hrefRaw: string) => {
    const root = visualRef.current;
    if (!selectedMedia || selectedMedia.kind !== "image" || !root || !root.contains(selectedMedia.element)) {
      return;
    }
    const href = hrefRaw.trim();
    onBeforeBulkEdit?.(href ? "Set image link" : "Remove image link");
    const existingAnchor = selectedMedia.element.closest("a");
    if (existingAnchor && root.contains(existingAnchor)) {
      if (!href) {
        existingAnchor.replaceWith(selectedMedia.element);
      } else {
        existingAnchor.setAttribute("href", href);
      }
    } else if (href) {
      const a = document.createElement("a");
      a.setAttribute("href", href);
      selectedMedia.element.parentNode?.insertBefore(a, selectedMedia.element);
      a.appendChild(selectedMedia.element);
    }
    flushVisualToCode();
    selectVisualMediaElement(selectedMedia.element);
    setMediaLinkEditorOpen(false);
  };

  const moveSelectedMedia = (dir: -1 | 1) => {
    const root = visualRef.current;
    if (!selectedMedia || !root || !root.contains(selectedMedia.element)) return;
    let block: HTMLElement = selectedMedia.element;
    while (block.parentElement && block.parentElement !== root) {
      block = block.parentElement;
    }
    if (block.parentElement !== root) return;
    const sibling = dir < 0 ? block.previousElementSibling : block.nextElementSibling;
    if (!sibling) return;
    onBeforeBulkEdit?.(dir < 0 ? "Move media up" : "Move media down");
    if (dir < 0) {
      root.insertBefore(block, sibling);
    } else {
      root.insertBefore(sibling, block);
    }
    flushVisualToCode();
    selectVisualMediaElement(selectedMedia.element);
  };

  const deleteSelectedMedia = () => {
    const root = visualRef.current;
    if (!selectedMedia || !root || !root.contains(selectedMedia.element)) return;
    onBeforeBulkEdit?.(`Remove ${selectedMedia.kind}`);
    const anchor = selectedMedia.element.closest("a");
    const unit: HTMLElement =
      anchor && root.contains(anchor) ? anchor : selectedMedia.element;
    const parent = unit.parentElement;
    unit.remove();
    if (
      parent &&
      parent !== root &&
      !parent.textContent?.trim() &&
      parent.querySelectorAll("img,[data-sync-media]").length === 0
    ) {
      parent.remove();
    }
    clearSelectedMediaHighlight();
    flushVisualToCode();
  };

  const insertAlignedImage = (opts: {
    url: string;
    caption?: string;
    linkUrl?: string;
    align: MediaAlignment;
  }) => {
    const cleanUrl = opts.url.trim();
    const safeUrl = cleanUrl.replace(/"/g, "&quot;");
    const cleanCap = opts.caption?.trim() || "";
    const cleanLink = opts.linkUrl?.trim() || "";
    const imgBb = cleanLink
      ? `[url=${cleanLink}][img]${cleanUrl}[/img][/url]`
      : `[img]${cleanUrl}[/img]`;
    const bbCore = cleanCap ? `${imgBb}\n[size=2][i]${cleanCap}[/i][/size]` : imgBb;
    const bbFinal =
      opts.align === "center"
        ? `[center]${bbCore}[/center]`
        : opts.align === "right"
          ? `[right]${bbCore}[/right]`
          : bbCore;

    const imgHtml = cleanLink
      ? `<a href="${cleanLink.replace(/"/g, "&quot;")}"><img src="${safeUrl}" alt="${cleanCap.replace(/"/g, "&quot;") || "Image"}" style="display:inline-block;max-width:100%;border-radius:8px;margin:6px 0;" /></a>`
      : `<img src="${safeUrl}" alt="${cleanCap.replace(/"/g, "&quot;") || "Image"}" style="display:inline-block;max-width:100%;border-radius:8px;margin:6px 0;" />`;
    const capHtml = cleanCap ? `<br /><span style="font-size:12px;"><em>${cleanCap}</em></span>` : "";
    const htmlFinal = `<div style="text-align:${opts.align};">${imgHtml}${capHtml}</div>`;

    insertRichBlock(bbFinal, htmlFinal, "Insert image");
  };

  const insertComparisonTable = () => {
    const bb =
      `[heading]Feature Overview[/heading]\n[list]\n[*][b]Feature 1[/b] — Description here\n[*][b]Feature 2[/b] — Description here\n[*][b]Feature 3[/b] — Description here\n[/list]`;
    const html =
      `<table><thead><tr><th>Feature</th><th>Details</th></tr></thead><tbody><tr><td>Feature 1</td><td>Description here</td></tr><tr><td>Feature 2</td><td>Description here</td></tr></tbody></table>`;
    insertRichBlock(bb, html, "Insert feature table");
  };

  const findMatchCount = (() => {
    const q = findQuery.trim();
    if (!q) return 0;
    const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return (value.match(new RegExp(escaped, "gi")) ?? []).length;
  })();

  const handleReplace = (all: boolean) => {
    const q = findQuery;
    if (!q) return;
    const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const re = new RegExp(escaped, all ? "gi" : "i");
    if (!re.test(value)) return;
    onBeforeBulkEdit?.(all ? "Replace all" : "Replace text");
    onChange(value.replace(re, replaceQuery));
  };

  const visualEditable = viewMode === "visual" || viewMode === "split";
  const showCodePane = viewMode === "code" || viewMode === "split";
  const showVisualPane = viewMode === "visual" || viewMode === "split" || viewMode === "preview";

  const captureVisualSelection = () => {
    const el = visualRef.current;
    if (!el) return;
    const sel = window.getSelection();
    if (sel && sel.rangeCount > 0) {
      const range = sel.getRangeAt(0);
      if (el.contains(range.commonAncestorContainer)) {
        savedRangeRef.current = range.cloneRange();
        try {
          setActiveFormats({
            bold: document.queryCommandState("bold"),
            italic: document.queryCommandState("italic"),
            underline: document.queryCommandState("underline"),
            strike: document.queryCommandState("strikeThrough"),
            left: document.queryCommandState("justifyLeft"),
            center: document.queryCommandState("justifyCenter"),
            right: document.queryCommandState("justifyRight"),
            ul: document.queryCommandState("insertUnorderedList"),
            ol: document.queryCommandState("insertOrderedList"),
          });
          const blockVal = String(document.queryCommandValue("formatBlock") || "")
            .toLowerCase()
            .replace(/[<>]/g, "");
          if (blockVal === "h1" || blockVal === "h2") setActiveBlock("h2");
          else if (blockVal === "h3") setActiveBlock("h3");
          else if (blockVal === "blockquote") setActiveBlock("blockquote");
          else setActiveBlock("p");
        } catch {
          // ignore queryCommandState failures
        }
      }
    }
  };

  const restoreVisualSelection = () => {
    const el = visualRef.current;
    if (!el) return;
    el.focus();
    const sel = window.getSelection();
    if (!sel) return;
    if (savedRangeRef.current && el.contains(savedRangeRef.current.commonAncestorContainer)) {
      sel.removeAllRanges();
      sel.addRange(savedRangeRef.current);
    }
  };

  useEffect(() => {
    if (!visualEditable) return;
    const onSel = () => captureVisualSelection();
    document.addEventListener("selectionchange", onSel);
    return () => document.removeEventListener("selectionchange", onSel);
  }, [visualEditable]);

  useEffect(() => {
    try {
      localStorage.setItem(
        EDITOR_LAYOUT_KEY,
        JSON.stringify({ viewMode, flipped: splitFlipped })
      );
    } catch {}
    if (viewMode === "visual") activeSideRef.current = "visual";
    else if (viewMode === "code") activeSideRef.current = "code";
  }, [viewMode, splitFlipped]);

  const handleFlipView = () => {
    if (viewMode === "split") {
      setSplitFlipped((f) => !f);
    } else if (viewMode === "code") {
      setViewMode("visual");
    } else {
      setViewMode("code");
    }
  };

  const lint = lintModPageMarkup(value, mode);
  const accent = mode === "bbcode" ? "amber" : "orange";

  // Sync code -> editable visual DOM whenever code changes externally or when switching into Visual/Split
  useEffect(() => {
    if (!visualEditable || !visualRef.current) return;
    if (syncingFromVisualRef.current) {
      syncingFromVisualRef.current = false;
      return;
    }
    const targetHtml =
      mode === "bbcode"
        ? bbcodeToVisualHtml(value)
        : prepareHtmlForVisualEditor(value);
    if (visualRef.current.innerHTML !== targetHtml) {
      visualRef.current.innerHTML = targetHtml;
      setSelectedMedia(null);
      setMediaLinkEditorOpen(false);
    }
  }, [value, mode, visualEditable, viewMode, splitFlipped]);

  const flushVisualToCode = () => {
    if (!visualRef.current) return;
    onTypingEdit?.(mode === "bbcode" ? "Visual edit" : "Visual HTML edit");
    const rawHtml = sanitizeEditableHtml(visualRef.current.innerHTML);
    syncingFromVisualRef.current = true;
    if (mode === "bbcode") {
      onChange(htmlToBbcode(rawHtml));
    } else {
      onChange(finalizeVisualHtmlForHtmlMode(rawHtml));
    }
  };

  const handleEditorKeyDown = (
    e: React.KeyboardEvent<HTMLTextAreaElement | HTMLDivElement>,
    side: "code" | "visual"
  ) => {
    const mod = e.ctrlKey || e.metaKey;
    const key = e.key.toLowerCase();

    if (mod && !e.altKey) {
      // Ctrl+Z -> Undo revision history; Ctrl+Shift+Z or Ctrl+Y -> Redo revision history
      if (key === "z" && !e.shiftKey) {
        if (onUndo) {
          e.preventDefault();
          e.stopPropagation();
          onUndo();
          return;
        }
      }
      if ((key === "z" && e.shiftKey) || key === "y") {
        if (onRedo) {
          e.preventDefault();
          e.stopPropagation();
          onRedo();
          return;
        }
      }
      // Ctrl+A -> Select all strictly within the active editor pane (never the whole window!)
      if (key === "a") {
        e.preventDefault();
        e.stopPropagation();
        if (side === "code" && codeRef.current) {
          codeRef.current.focus();
          codeRef.current.setSelectionRange(0, codeRef.current.value.length);
        } else if (side === "visual" && visualRef.current) {
          visualRef.current.focus();
          const range = document.createRange();
          range.selectNodeContents(visualRef.current);
          const sel = window.getSelection();
          sel?.removeAllRanges();
          sel?.addRange(range);
        }
        return;
      }
      // Ctrl+S -> Save to Nexus / Copy CurseForge HTML
      if (key === "s") {
        e.preventDefault();
        e.stopPropagation();
        onCtrlS?.();
        return;
      }
      // Ctrl+Shift+H -> Toggle Change History panel
      if (key === "h" && e.shiftKey && onToggleHistory) {
        e.preventDefault();
        e.stopPropagation();
        onToggleHistory();
        return;
      }
      // Fast Word-style formatting shortcuts: Ctrl+B/I/U/K + Ctrl+E (Center), Ctrl+L (Left), Ctrl+R (Right)
      if (key === "b") {
        e.preventDefault();
        e.stopPropagation();
        applyFormat("bold");
        return;
      }
      if (key === "i") {
        e.preventDefault();
        e.stopPropagation();
        applyFormat("italic");
        return;
      }
      if (key === "u") {
        e.preventDefault();
        e.stopPropagation();
        applyFormat("underline");
        return;
      }
      if (key === "k") {
        e.preventDefault();
        e.stopPropagation();
        openLinkPopover();
        return;
      }
      if (key === "f") {
        e.preventDefault();
        e.stopPropagation();
        setFindOpen((v) => !v);
        return;
      }
      if (key === "e") {
        e.preventDefault();
        e.stopPropagation();
        applyFormat("center");
        return;
      }
      if (key === "l") {
        e.preventDefault();
        e.stopPropagation();
        applyFormat("left");
        return;
      }
      if (key === "r" && side === "visual") {
        e.preventDefault();
        e.stopPropagation();
        applyFormat("right");
        return;
      }
    }

    if (side === "visual" && selectedMedia && (e.key === "Delete" || e.key === "Backspace")) {
      e.preventDefault();
      e.stopPropagation();
      deleteSelectedMedia();
      return;
    }
    if (side === "visual" && selectedMedia && e.key === "Escape") {
      clearSelectedMediaHighlight();
      return;
    }

    // Tab inserts 2 spaces inside Code editor instead of jumping focus away
    if (side === "code" && e.key === "Tab" && !mod && !e.altKey && codeRef.current) {
      e.preventDefault();
      const el = codeRef.current;
      const start = el.selectionStart ?? value.length;
      const end = el.selectionEnd ?? value.length;
      onTypingEdit?.("Indent");
      onChange(value.slice(0, start) + "  " + value.slice(end));
      requestAnimationFrame(() => {
        el.focus();
        el.setSelectionRange(start + 2, start + 2);
      });
    }
  };

  const wrapCode = (openTag: string, closeTag?: string) => {
    const el = codeRef.current;
    if (!el) {
      onChange(value ? `${value}\n${openTag}${closeTag ?? ""}` : `${openTag}${closeTag ?? ""}`);
      return;
    }
    const start = el.selectionStart ?? value.length;
    const end = el.selectionEnd ?? value.length;
    const selected = value.slice(start, end);
    const inserted = closeTag ? `${openTag}${selected || "text"}${closeTag}` : openTag;
    onChange(value.slice(0, start) + inserted + value.slice(end));
    requestAnimationFrame(() => {
      el.focus();
      const pos = start + inserted.length;
      el.setSelectionRange(pos, pos);
    });
  };

  const isVisualActive = () =>
    visualEditable &&
    Boolean(visualRef.current) &&
    (viewMode === "visual" || activeSideRef.current === "visual");

  const openLinkPopover = () => {
    setBlocksOpen(false);
    setVideoPopoverOpen(false);
    if (isVisualActive()) {
      captureVisualSelection();
      const selText = savedRangeRef.current?.toString() || window.getSelection()?.toString() || "";
      setLinkTextInput(selText);
    } else if (codeRef.current) {
      const el = codeRef.current;
      const sel = value.slice(el.selectionStart ?? 0, el.selectionEnd ?? 0);
      setLinkTextInput(sel);
    }
    setLinkUrlInput("https://");
    setLinkPopoverOpen((v) => !v);
  };

  const insertRichBlock = (bbcodeSnippet: string, htmlSnippet: string, label: string) => {
    onBeforeBulkEdit?.(label);
    if (isVisualActive()) {
      restoreVisualSelection();
      const snippetHtml =
        mode === "bbcode"
          ? bbcodeToVisualHtml(bbcodeSnippet)
          : sanitizeEditableHtml(htmlSnippet);
      try {
        document.execCommand("insertHTML", false, snippetHtml);
      } catch {
        if (visualRef.current) {
          visualRef.current.innerHTML += snippetHtml;
        }
      }
      flushVisualToCode();
      captureVisualSelection();
      return;
    }
    wrapCode(`\n${mode === "bbcode" ? bbcodeSnippet : htmlSnippet}\n`);
  };

  const applyFormat = (
    cmd:
      | "bold"
      | "italic"
      | "underline"
      | "strike"
      | "heading"
      | "paragraph"
      | "clear"
      | "left"
      | "center"
      | "right"
      | "ul"
      | "ol"
      | "quote"
      | "spoiler"
      | "code"
      | "link"
      | "youtube"
      | "hr"
      | "color"
      | "size",
    arg?: string | number
  ) => {
    onBeforeBulkEdit?.(`Format: ${cmd}`);
    const onVisual = isVisualActive();

    if (onVisual) {
      if (
        (cmd === "left" || cmd === "center" || cmd === "right") &&
        selectedMedia &&
        visualRef.current?.contains(selectedMedia.element)
      ) {
        if (alignSelectedMedia(cmd)) return;
      }
      restoreVisualSelection();
      try {
        switch (cmd) {
          case "bold":
            document.execCommand("bold");
            break;
          case "italic":
            document.execCommand("italic");
            break;
          case "underline":
            document.execCommand("underline");
            break;
          case "strike":
            document.execCommand("strikeThrough");
            break;
          case "heading":
            document.execCommand("formatBlock", false, String(arg || "h2"));
            break;
          case "paragraph":
            document.execCommand("formatBlock", false, "p");
            break;
          case "clear":
            document.execCommand("removeFormat");
            document.execCommand("formatBlock", false, "p");
            break;
          case "left":
            document.execCommand("justifyLeft");
            break;
          case "center":
            document.execCommand("justifyCenter");
            break;
          case "right":
            document.execCommand("justifyRight");
            break;
          case "ul":
            document.execCommand("insertUnorderedList");
            break;
          case "ol":
            document.execCommand("insertOrderedList");
            break;
          case "quote":
            document.execCommand("formatBlock", false, "blockquote");
            break;
          case "hr":
            document.execCommand("insertHorizontalRule");
            break;
          case "color":
            document.execCommand("foreColor", false, String(arg || pickedColor));
            break;
          case "size": {
            const n = Number(arg || pickedSize);
            const opt = SIZE_OPTIONS.find((o) => o.n === n) ?? SIZE_OPTIONS[2];
            const sel = window.getSelection();
            const txt = sel?.toString() || "Styled text";
            document.execCommand(
              "insertHTML",
              false,
              `<span style="font-size:${opt.px};">${txt}</span>`
            );
            break;
          }
          case "link": {
            const url = String(arg || "https://");
            const sel = window.getSelection()?.toString() || linkTextInput.trim() || url;
            document.execCommand(
              "insertHTML",
              false,
              `<a href="${url.replace(/"/g, "&quot;")}">${sel}</a>`
            );
            break;
          }
          case "code": {
            const sel = window.getSelection()?.toString() || "code";
            document.execCommand("insertHTML", false, `<code>${sel}</code>`);
            break;
          }
          case "spoiler": {
            const sel = window.getSelection()?.toString() || "Hidden details";
            document.execCommand(
              "insertHTML",
              false,
              `<details open><summary>Spoiler</summary>${sel}</details>`
            );
            break;
          }
          case "youtube":
            document.execCommand(
              "insertHTML",
              false,
              mode === "bbcode" ? "[youtube]VIDEO_ID[/youtube]" : "https://www.youtube.com/watch?v=VIDEO_ID"
            );
            break;
        }
      } catch {
        // fallback handled by flush
      }
      flushVisualToCode();
      captureVisualSelection();
      return;
    }

    // Code-side insertion
    if (mode === "bbcode") {
      switch (cmd) {
        case "bold": wrapCode("[b]", "[/b]"); break;
        case "italic": wrapCode("[i]", "[/i]"); break;
        case "underline": wrapCode("[u]", "[/u]"); break;
        case "strike": wrapCode("[s]", "[/s]"); break;
        case "heading": wrapCode("[heading]", "[/heading]"); break;
        case "paragraph": break;
        case "clear": {
          const el = codeRef.current;
          if (el) {
            const start = el.selectionStart ?? 0;
            const end = el.selectionEnd ?? 0;
            if (end > start) {
              const stripped = value.slice(start, end).replace(/\[\/?[a-z]+(?:=[^\]]*)?\]/gi, "");
              onChange(value.slice(0, start) + stripped + value.slice(end));
            }
          }
          break;
        }
        case "left": wrapCode("[left]", "[/left]"); break;
        case "center": wrapCode("[center]", "[/center]"); break;
        case "right": wrapCode("[right]", "[/right]"); break;
        case "ul": wrapCode("[list]\n[*]", "\n[/list]"); break;
        case "ol": wrapCode("[list=1]\n[*]", "\n[/list]"); break;
        case "quote": wrapCode("[quote]", "[/quote]"); break;
        case "spoiler": wrapCode("[spoiler]\n", "\n[/spoiler]"); break;
        case "code": wrapCode("[code]", "[/code]"); break;
        case "link": wrapCode(`[url=${String(arg || "https://")}]`, "[/url]"); break;
        case "youtube": wrapCode("[youtube]", "[/youtube]"); break;
        case "hr": wrapCode("\n[line]\n"); break;
        case "color": wrapCode(`[color=${String(arg || pickedColor)}]`, "[/color]"); break;
        case "size": wrapCode(`[size=${Number(arg || pickedSize)}]`, "[/size]"); break;
      }
    } else {
      switch (cmd) {
        case "bold": wrapCode("<strong>", "</strong>"); break;
        case "italic": wrapCode("<em>", "</em>"); break;
        case "underline": wrapCode("<u>", "</u>"); break;
        case "strike": wrapCode("<del>", "</del>"); break;
        case "heading": wrapCode("<h2>", "</h2>"); break;
        case "paragraph": wrapCode("<p>", "</p>"); break;
        case "clear": {
          const el = codeRef.current;
          if (el) {
            const start = el.selectionStart ?? 0;
            const end = el.selectionEnd ?? 0;
            if (end > start) {
              const stripped = value.slice(start, end).replace(/<[^>]+>/g, "");
              onChange(value.slice(0, start) + stripped + value.slice(end));
            }
          }
          break;
        }
        case "left": wrapCode('<div style="text-align:left;">', "</div>"); break;
        case "center": wrapCode('<div style="text-align:center;">', "</div>"); break;
        case "right": wrapCode('<div style="text-align:right;">', "</div>"); break;
        case "ul": wrapCode("<ul>\n  <li>", "</li>\n</ul>"); break;
        case "ol": wrapCode("<ol>\n  <li>", "</li>\n</ol>"); break;
        case "quote": wrapCode("<blockquote>", "</blockquote>"); break;
        case "spoiler": wrapCode("<details><summary>Spoiler</summary>\n", "\n</details>"); break;
        case "code": wrapCode("<pre><code>", "</code></pre>"); break;
        case "link": wrapCode(`<a href="${String(arg || "https://")}">`, "</a>"); break;
        case "youtube": wrapCode('<a href="https://www.youtube.com/watch?v=">', "</a>"); break;
        case "hr": wrapCode("\n<hr />\n"); break;
        case "color": wrapCode(`<span style="color:${String(arg || pickedColor)};">`, "</span>"); break;
        case "size": {
          const opt = SIZE_OPTIONS.find((o) => o.n === Number(arg || pickedSize)) ?? SIZE_OPTIONS[2];
          wrapCode(`<span style="font-size:${opt.px};">`, "</span>");
          break;
        }
      }
    }
  };

  const flashCopy = (k: string) => {
    setCopiedFlag(k);
    setTimeout(() => setCopiedFlag((p) => (p === k ? null : p)), 1800);
  };

  const hasBrTags = mode === "bbcode" && /<br\s*\/?>/i.test(value);

  const codePaneNode = (
    <div className="space-y-1.5 min-w-0 flex flex-col">
      <div className="flex items-center justify-between gap-2">
        <span
          className={`text-xs font-semibold ${
            accent === "amber" ? "text-amber-200" : "text-orange-300"
          }`}
        >
          {mode === "bbcode" ? "BBCode Source" : "CurseForge HTML Source"}
        </span>
        <div className="flex items-center gap-1">
          <button
            type="button"
            className="text-[11px] text-zinc-400 hover:text-zinc-100 inline-flex items-center gap-1 px-2 py-0.5 rounded bg-white/[.04]"
            onClick={async () => {
              await navigator.clipboard.writeText(value);
              flashCopy("raw");
            }}
          >
            {copiedFlag === "raw" ? (
              <Check size={11} className="text-emerald-300" />
            ) : mode === "bbcode" ? (
              <Copy size={11} />
            ) : (
              <FileCode2 size={11} />
            )}
            {mode === "bbcode" ? "Copy BBCode" : "Copy HTML"}
          </button>
          {mode === "bbcode" && (
            <button
              type="button"
              className="text-[11px] text-zinc-400 hover:text-zinc-100 inline-flex items-center gap-1 px-2 py-0.5 rounded bg-white/[.04]"
              onClick={async () => {
                await navigator.clipboard.writeText(bbcodeToMarkdown(value));
                flashCopy("md");
              }}
            >
              {copiedFlag === "md" ? (
                <Check size={11} className="text-emerald-300" />
              ) : (
                <FileText size={11} />
              )}
              Copy Markdown
            </button>
          )}
        </div>
      </div>

      <textarea
        ref={codeRef}
        rows={20}
        onFocus={() => {
          activeSideRef.current = "code";
        }}
        onKeyDown={(e) => handleEditorKeyDown(e, "code")}
        className="w-full rounded-lg bg-black/40 border border-white/10 px-3 py-2.5 font-mono text-[12px] text-zinc-100 placeholder:text-zinc-500 leading-relaxed min-h-[440px] flex-1 resize-y focus:outline-none focus:border-amber-400/50"
        placeholder={placeholder}
        value={value}
        onChange={(e) => {
          onTypingEdit?.(mode === "bbcode" ? "Edit BBCode" : "Edit HTML");
          onChange(e.target.value);
        }}
      />
    </div>
  );

  const visualPaneNode = (
    <div className="space-y-1.5 min-w-0 flex flex-col">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-semibold text-zinc-200 flex items-center gap-2">
          {viewMode === "preview"
            ? "Read-Only Page Preview"
            : "Visual Editor (Click & Type)"}
        </span>
        <div className="inline-flex rounded-md border border-white/10 bg-black/35 p-0.5 text-zinc-400">
          <button
            type="button"
            title="Full width"
            onClick={() => setPreviewWidth("full")}
            className={`p-1 rounded ${previewWidth === "full" ? "bg-white/10 text-zinc-100" : "hover:text-zinc-200"}`}
          >
            <Monitor size={11} />
          </button>
          <button
            type="button"
            title="Nexus / CurseForge column width"
            onClick={() => setPreviewWidth("nexus")}
            className={`p-1 rounded ${previewWidth === "nexus" ? "bg-white/10 text-zinc-100" : "hover:text-zinc-200"}`}
          >
            <Tablet size={11} />
          </button>
          <button
            type="button"
            title="Compact / mobile width"
            onClick={() => setPreviewWidth("compact")}
            className={`p-1 rounded ${previewWidth === "compact" ? "bg-white/10 text-zinc-100" : "hover:text-zinc-200"}`}
          >
            <Smartphone size={11} />
          </button>
        </div>
      </div>

      {visualEditable ? (
        <div className="rounded-lg border border-amber-400/25 bg-zinc-950/90 overflow-hidden flex-1 flex flex-col max-h-[620px] min-h-[440px]">
          {/* Selected Media (Image / Video) Control Bar */}
          {selectedMedia && (
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-400/30 bg-amber-400/[0.08] px-3 py-1.5 text-[11px] shrink-0">
              <div className="flex items-center gap-2 min-w-0">
                <span className="inline-flex items-center gap-1 rounded-full bg-amber-400/20 border border-amber-400/40 px-2 py-0.5 text-[10px] font-semibold text-amber-200 shrink-0">
                  {selectedMedia.kind === "youtube" ? <Youtube size={11} /> : <ImageIcon size={11} />}
                  {selectedMedia.kind === "youtube"
                    ? `YouTube · ${selectedMedia.youtubeId}`
                    : "Selected Image"}
                </span>

                <div className="inline-flex items-center rounded-md border border-white/10 bg-black/50 p-0.5">
                  {(
                    [
                      { id: "left" as const, icon: AlignLeft, label: "Left" },
                      { id: "center" as const, icon: AlignCenter, label: "Center" },
                      { id: "right" as const, icon: AlignRight, label: "Right" },
                    ]
                  ).map(({ id, icon: Icon, label }) => (
                    <button
                      key={id}
                      type="button"
                      title={`Align ${label}`}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => alignSelectedMedia(id)}
                      className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10.5px] font-medium ${
                        selectedMedia.align === id
                          ? "bg-amber-400 text-zinc-950"
                          : "text-zinc-300 hover:text-white"
                      }`}
                    >
                      <Icon size={11} /> {label}
                    </button>
                  ))}
                </div>

                {selectedMedia.kind === "image" && (
                  <div className="hidden sm:inline-flex items-center rounded-md border border-white/10 bg-black/50 p-0.5 text-[10px]">
                    {[
                      { label: "Small", val: "320px" },
                      { label: "Medium", val: "560px" },
                      { label: "Full", val: "100%" },
                    ].map((sz) => (
                      <button
                        key={sz.label}
                        type="button"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => resizeSelectedImage(sz.val)}
                        className="rounded px-1.5 py-0.5 text-zinc-300 hover:bg-white/10 hover:text-amber-200"
                      >
                        {sz.label}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <div className="flex items-center gap-1 shrink-0">
                {selectedMedia.kind === "image" && (
                  <>
                    <button
                      type="button"
                      title="Wrap or edit image click-through link"
                      onClick={() => setMediaLinkEditorOpen((v) => !v)}
                      className={`inline-flex items-center gap-1 rounded px-2 py-1 border ${
                        selectedMedia.linkHref
                          ? "border-amber-400/40 bg-amber-400/15 text-amber-200"
                          : "border-white/10 bg-black/40 text-zinc-300 hover:text-white"
                      }`}
                    >
                      <Link2 size={11} /> {selectedMedia.linkHref ? "Edit Link" : "Link"}
                    </button>
                    {onInspectImageUrl && selectedMedia.src && (
                      <button
                        type="button"
                        title="Open full image lightbox"
                        onClick={() => onInspectImageUrl(selectedMedia.src)}
                        className="inline-flex items-center gap-1 rounded px-2 py-1 border border-white/10 bg-black/40 text-zinc-300 hover:text-white"
                      >
                        <Eye size={11} /> View
                      </button>
                    )}
                  </>
                )}
                {selectedMedia.kind === "youtube" && selectedMedia.youtubeId && (
                  <button
                    type="button"
                    title="Watch video on YouTube"
                    onClick={() =>
                      void openUrl(`https://www.youtube.com/watch?v=${selectedMedia.youtubeId}`).catch(() => {})
                    }
                    className="inline-flex items-center gap-1 rounded px-2 py-1 border border-white/10 bg-black/40 text-zinc-200 hover:text-amber-200"
                  >
                    <ExternalLink size={11} /> Watch
                  </button>
                )}
                <button
                  type="button"
                  title="Move block up"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => moveSelectedMedia(-1)}
                  className="p-1 rounded border border-white/10 bg-black/40 text-zinc-300 hover:text-white"
                >
                  <ArrowUp size={11} />
                </button>
                <button
                  type="button"
                  title="Move block down"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => moveSelectedMedia(1)}
                  className="p-1 rounded border border-white/10 bg-black/40 text-zinc-300 hover:text-white"
                >
                  <ArrowDown size={11} />
                </button>
                <button
                  type="button"
                  title="Remove selected media"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => deleteSelectedMedia()}
                  className="p-1 rounded border border-rose-400/30 bg-rose-500/15 text-rose-200 hover:bg-rose-500/25"
                >
                  <Trash2 size={11} />
                </button>
                <button
                  type="button"
                  title="Deselect"
                  onClick={() => clearSelectedMediaHighlight()}
                  className="p-1 rounded text-zinc-400 hover:text-white"
                >
                  <X size={12} />
                </button>
              </div>

              {mediaLinkEditorOpen && selectedMedia.kind === "image" && (
                <div className="w-full flex items-center gap-1.5 pt-1 border-t border-white/10">
                  <input
                    autoFocus
                    className="flex-1 h-7 rounded-md bg-black/60 border border-white/15 px-2 text-[11px] text-zinc-100 placeholder:text-zinc-500"
                    placeholder="https://... (leave empty to remove link)"
                    value={mediaLinkEdit}
                    onChange={(e) => setMediaLinkEdit(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        updateSelectedMediaLink(mediaLinkEdit);
                      }
                    }}
                  />
                  <button
                    type="button"
                    onClick={() => updateSelectedMediaLink(mediaLinkEdit)}
                    className="h-7 rounded-md bg-amber-400 hover:bg-amber-300 text-zinc-950 font-semibold px-2.5 text-[11px]"
                  >
                    Apply Link
                  </button>
                </div>
              )}
            </div>
          )}

          <div className="overflow-y-auto flex-1 flex justify-center">
            <div
              ref={visualRef}
              contentEditable
              suppressContentEditableWarning
              onFocus={() => {
                activeSideRef.current = "visual";
                captureVisualSelection();
              }}
              onClick={(e) => {
                const target = e.target as HTMLElement | null;
                const ytBox = target?.closest?.('[data-sync-media="youtube"]') as HTMLElement | null;
                if (ytBox && visualRef.current?.contains(ytBox)) {
                  e.preventDefault();
                  e.stopPropagation();
                  selectVisualMediaElement(ytBox);
                  return;
                }
                const img = target?.closest?.("img") as HTMLElement | null;
                if (img && visualRef.current?.contains(img)) {
                  e.preventDefault();
                  e.stopPropagation();
                  selectVisualMediaElement(img);
                  return;
                }
                if (selectedMedia) {
                  clearSelectedMediaHighlight();
                }
              }}
              onMouseUp={captureVisualSelection}
              onKeyUp={captureVisualSelection}
              onContextMenu={(e) => {
                const img = (e.target as HTMLElement)?.closest?.("img");
                if (img && onInspectImageUrl) {
                  const src = img.getAttribute("src");
                  if (src) {
                    e.preventDefault();
                    e.stopPropagation();
                    onInspectImageUrl(src);
                  }
                }
              }}
              onDoubleClick={(e) => {
                const ytBox = (e.target as HTMLElement)?.closest?.('[data-sync-media="youtube"]') as HTMLElement | null;
                if (ytBox) {
                  const vid = ytBox.getAttribute("data-youtube-id");
                  if (vid) void openUrl(`https://www.youtube.com/watch?v=${vid}`).catch(() => {});
                  return;
                }
                const img = (e.target as HTMLElement)?.closest?.("img");
                if (img && onInspectImageUrl) {
                  const src = img.getAttribute("src");
                  if (src) onInspectImageUrl(src);
                }
              }}
              onInput={flushVisualToCode}
              onKeyDown={(e) => handleEditorKeyDown(e, "visual")}
              className={`w-full p-4 text-[13.5px] leading-relaxed text-zinc-200 select-text focus:outline-none [&_h2]:text-base [&_h2]:font-semibold [&_h2]:text-amber-300 [&_h2]:mt-3 [&_h2]:mb-1 [&_ul]:list-disc [&_ul]:pl-5 [&_ol]:list-decimal [&_ol]:pl-5 [&_a]:text-amber-300 [&_a]:underline [&_blockquote]:border-l-2 [&_blockquote]:border-amber-400/40 [&_blockquote]:pl-3 [&_blockquote]:text-zinc-400 [&_hr]:border-white/15 [&_hr]:my-3 [&_pre]:rounded [&_pre]:bg-black/60 [&_pre]:p-2 [&_pre]:font-mono [&_pre]:text-xs [&_img]:inline-block [&_img]:cursor-pointer [&_img[data-sync-selected='true']]:ring-2 [&_img[data-sync-selected='true']]:ring-amber-400 [&_img[data-sync-selected='true']]:ring-offset-2 [&_img[data-sync-selected='true']]:ring-offset-zinc-950 [&_[data-sync-media='youtube'][data-sync-selected='true']]:ring-2 [&_[data-sync-media='youtube'][data-sync-selected='true']]:ring-amber-400 [&_[data-sync-media='youtube'][data-sync-selected='true']]:ring-offset-2 [&_[data-sync-media='youtube'][data-sync-selected='true']]:ring-offset-zinc-950 ${
                previewWidth === "compact"
                  ? "max-w-[390px] border-x border-white/10"
                  : previewWidth === "nexus"
                    ? "max-w-[680px] border-x border-white/[.06]"
                    : ""
              }`}
            />
          </div>
        </div>
      ) : (
        <div
          className="rounded-lg border border-white/10 bg-zinc-950/85 overflow-y-auto max-h-[580px] min-h-[440px] flex-1 flex justify-center"
          onContextMenu={(e) => {
            const img = (e.target as HTMLElement)?.closest?.("img");
            if (img && onInspectImageUrl) {
              const src = img.getAttribute("src");
              if (src) {
                e.preventDefault();
                e.stopPropagation();
                onInspectImageUrl(src);
              }
            }
          }}
          onDoubleClick={(e) => {
            const img = (e.target as HTMLElement)?.closest?.("img");
            if (img && onInspectImageUrl) {
              const src = img.getAttribute("src");
              if (src) onInspectImageUrl(src);
            }
          }}
        >
          <div
            className={`w-full p-4 ${
              previewWidth === "compact"
                ? "max-w-[390px] border-x border-white/10"
                : previewWidth === "nexus"
                  ? "max-w-[680px] border-x border-white/[.06]"
                  : ""
            }`}
          >
            <RichDescription
              text={value}
              emptyFallback={
                <p className="text-xs text-zinc-500 italic">
                  Nothing written yet.
                </p>
              }
            />
          </div>
        </div>
      )}
    </div>
  );

  return (
    <div className="space-y-2.5">
      {/* Top Bar: Clear View Switcher (Visual | Split | Code | Preview) + Flip Button */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-white/10 bg-black/45 px-2.5 py-1.5">
        <div className="inline-flex items-center gap-1 rounded-lg border border-white/10 bg-zinc-950/70 p-0.5 text-[11px]">
          {(
            [
              { id: "visual", label: "Visual", icon: PenLine, title: "Full-width visual click-and-type editor" },
              { id: "split", label: "Split", icon: Columns2, title: "Side-by-side Visual and Code editor" },
              { id: "code", label: "Code", icon: Code, title: `Full-width ${mode === "bbcode" ? "BBCode" : "HTML"} source editor` },
              { id: "preview", label: "Preview", icon: Eye, title: "Read-only rendered preview" },
            ] as const
          ).map(({ id, label, icon: Icon, title }) => (
            <button
              key={id}
              type="button"
              title={title}
              onClick={() => setViewMode(id)}
              className={`inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 font-semibold whitespace-nowrap transition-colors ${
                viewMode === id
                  ? "bg-amber-400 text-zinc-950"
                  : "text-zinc-300 hover:text-zinc-100 hover:bg-white/[.06]"
              }`}
            >
              <Icon size={12} /> {label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={handleFlipView}
            title={
              viewMode === "split"
                ? "Swap Visual and Code sides (Left ↔ Right)"
                : viewMode === "code"
                  ? "Flip to Visual editor"
                  : "Flip to Code view"
            }
            className="inline-flex h-7 items-center gap-1.5 rounded-lg border border-amber-400/35 bg-amber-400/15 hover:bg-amber-400/25 px-2.5 text-[11px] font-semibold text-amber-200 transition-colors whitespace-nowrap"
          >
            <ArrowLeftRight size={12} />
            {viewMode === "split"
              ? "Swap Sides"
              : viewMode === "code"
                ? "Flip to Visual"
                : "Flip to Code"}
          </button>

          {hasBrTags && (
            <button
              type="button"
              title="Replace Nexus <br /> tags with clean line breaks"
              onClick={() => {
                onBeforeBulkEdit?.("Clean <br /> tags");
                onChange(cleanNexusLineBreaks(value));
              }}
              className="inline-flex h-7 items-center justify-center gap-1 rounded-lg px-2.5 text-[11px] font-medium bg-amber-400/15 text-amber-200 border border-amber-400/30 hover:bg-amber-400/25 whitespace-nowrap"
            >
              <Eraser size={12} /> Fix &lt;br /&gt;
            </button>
          )}
        </div>
      </div>

      {/* Word-Style Formatting Ribbon (hidden in read-only Preview mode so reading is clean!) */}
      {viewMode !== "preview" && (
      <div className="flex flex-wrap items-center gap-1 rounded-xl border border-white/10 bg-black/35 px-2 py-1.5">
        {onUndo && (
          <>
            <button
              type="button"
              disabled={!canUndo}
              title={undoCount > 0 ? `Undo (${undoCount}) · Ctrl+Z` : "Undo (Ctrl+Z)"}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => onUndo()}
              className="h-7 w-7 inline-flex items-center justify-center rounded-md text-zinc-300 hover:bg-white/10 hover:text-amber-200 disabled:opacity-35"
            >
              <Undo2 size={13} />
            </button>
            <button
              type="button"
              disabled={!canRedo}
              title={redoCount > 0 ? `Redo (${redoCount}) · Ctrl+Y` : "Redo (Ctrl+Y / Ctrl+Shift+Z)"}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => onRedo?.()}
              className="h-7 w-7 inline-flex items-center justify-center rounded-md text-zinc-300 hover:bg-white/10 hover:text-amber-200 disabled:opacity-35"
            >
              <Redo2 size={13} />
            </button>
            <span className="h-4 w-px bg-white/10 mx-0.5" />
          </>
        )}

        {/* Word Paragraph Style Dropdown (Normal / Heading / Subheading / Quote) */}
        <select
          aria-label="Text style"
          title="Paragraph style (Normal, Heading, Quote)"
          value={activeBlock}
          onChange={(e) => {
            const next = e.target.value as "p" | "h2" | "h3" | "blockquote";
            setActiveBlock(next);
            if (next === "p") applyFormat("paragraph");
            else if (next === "blockquote") applyFormat("quote");
            else applyFormat("heading", next);
          }}
          className="h-7 rounded-md bg-black/50 border border-white/10 px-2 text-[11px] font-medium text-zinc-200 focus:outline-none focus:border-amber-400/50"
        >
          <option value="p">Normal</option>
          <option value="h2">Heading</option>
          <option value="h3">Subheading</option>
          <option value="blockquote">Quote</option>
        </select>

        {/* Font Size Picker */}
        <div className="inline-flex items-center gap-1">
          <Type size={12} className="text-zinc-400" />
          <select
            aria-label="Font size"
            value={pickedSize}
            onChange={(e) => {
              const n = Number(e.target.value);
              setPickedSize(n);
              applyFormat("size", n);
            }}
            className="h-7 rounded-md bg-black/50 border border-white/10 px-1.5 text-[11px] text-zinc-200 focus:outline-none focus:border-amber-400/50"
          >
            {SIZE_OPTIONS.map((o) => (
              <option key={o.n} value={o.n}>
                {o.label}
              </option>
            ))}
          </select>
        </div>

        <span className="h-4 w-px bg-white/10 mx-0.5" />

        <button type="button" title="Heading" onMouseDown={(e) => e.preventDefault()} onClick={() => applyFormat("heading")} className={`h-7 w-7 inline-flex items-center justify-center rounded-md text-xs transition-colors ${activeBlock === "h2" ? "bg-amber-400/20 text-amber-200 border border-amber-400/40" : "text-zinc-300 hover:bg-white/10 hover:text-amber-200"}`}><Heading size={13} /></button>
        <button type="button" title="Bold (Ctrl+B)" onMouseDown={(e) => e.preventDefault()} onClick={() => applyFormat("bold")} className={`h-7 w-7 inline-flex items-center justify-center rounded-md text-xs font-bold transition-colors ${activeFormats.bold ? "bg-amber-400/20 text-amber-200 border border-amber-400/40" : "text-zinc-300 hover:bg-white/10 hover:text-amber-200"}`}>B</button>
        <button type="button" title="Italic (Ctrl+I)" onMouseDown={(e) => e.preventDefault()} onClick={() => applyFormat("italic")} className={`h-7 w-7 inline-flex items-center justify-center rounded-md text-xs italic transition-colors ${activeFormats.italic ? "bg-amber-400/20 text-amber-200 border border-amber-400/40" : "text-zinc-300 hover:bg-white/10 hover:text-amber-200"}`}>I</button>
        <button type="button" title="Underline (Ctrl+U)" onMouseDown={(e) => e.preventDefault()} onClick={() => applyFormat("underline")} className={`h-7 w-7 inline-flex items-center justify-center rounded-md text-xs transition-colors ${activeFormats.underline ? "bg-amber-400/20 text-amber-200 border border-amber-400/40" : "text-zinc-300 hover:bg-white/10 hover:text-amber-200"}`}><Underline size={13} /></button>
        <button type="button" title="Strikethrough" onMouseDown={(e) => e.preventDefault()} onClick={() => applyFormat("strike")} className={`h-7 w-7 inline-flex items-center justify-center rounded-md text-xs transition-colors ${activeFormats.strike ? "bg-amber-400/20 text-amber-200 border border-amber-400/40" : "text-zinc-300 hover:bg-white/10 hover:text-amber-200"}`}><Strikethrough size={13} /></button>

        <span className="h-4 w-px bg-white/10 mx-0.5" />

        {/* Color Wheel + Quick Palette */}
        <label
          title="Text color — applies to selected text"
          className="inline-flex h-7 items-center gap-1 rounded-md px-1.5 border border-white/10 bg-white/[.04] hover:bg-white/[.09] cursor-pointer"
        >
          <Palette size={12} className="text-amber-300" />
          <input
            type="color"
            value={pickedColor}
            onChange={(e) => {
              const hex = e.target.value.toUpperCase();
              setPickedColor(hex);
              applyFormat("color", hex);
            }}
            className="w-4 h-4 rounded border-0 bg-transparent cursor-pointer p-0"
          />
        </label>
        <div className="hidden xl:flex items-center gap-1 ml-0.5">
          {COLOR_SWATCHES.map((sw) => (
            <button
              key={sw.hex}
              type="button"
              title={`${sw.name} (${sw.hex})`}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                setPickedColor(sw.hex);
                applyFormat("color", sw.hex);
              }}
              className="w-3.5 h-3.5 rounded-full border border-white/25 hover:scale-125 transition-transform"
              style={{ backgroundColor: sw.hex }}
            />
          ))}
        </div>

        <span className="h-4 w-px bg-white/10 mx-0.5" />

        <button type="button" title="Align Left (Ctrl+L)" onMouseDown={(e) => e.preventDefault()} onClick={() => applyFormat("left")} className={`h-7 w-7 inline-flex items-center justify-center rounded-md transition-colors ${activeFormats.left ? "bg-amber-400/20 text-amber-200 border border-amber-400/40" : "text-zinc-300 hover:bg-white/10 hover:text-amber-200"}`}><AlignLeft size={13} /></button>
        <button type="button" title="Align Center (Ctrl+E)" onMouseDown={(e) => e.preventDefault()} onClick={() => applyFormat("center")} className={`h-7 w-7 inline-flex items-center justify-center rounded-md transition-colors ${activeFormats.center ? "bg-amber-400/20 text-amber-200 border border-amber-400/40" : "text-zinc-300 hover:bg-white/10 hover:text-amber-200"}`}><AlignCenter size={13} /></button>
        <button type="button" title="Align Right (Ctrl+R)" onMouseDown={(e) => e.preventDefault()} onClick={() => applyFormat("right")} className={`h-7 w-7 inline-flex items-center justify-center rounded-md transition-colors ${activeFormats.right ? "bg-amber-400/20 text-amber-200 border border-amber-400/40" : "text-zinc-300 hover:bg-white/10 hover:text-amber-200"}`}><AlignRight size={13} /></button>

        <span className="h-4 w-px bg-white/10 mx-0.5" />

        <button type="button" title="Bullet List" onMouseDown={(e) => e.preventDefault()} onClick={() => applyFormat("ul")} className={`h-7 w-7 inline-flex items-center justify-center rounded-md transition-colors ${activeFormats.ul ? "bg-amber-400/20 text-amber-200 border border-amber-400/40" : "text-zinc-300 hover:bg-white/10 hover:text-amber-200"}`}><List size={13} /></button>
        <button type="button" title="Numbered List" onMouseDown={(e) => e.preventDefault()} onClick={() => applyFormat("ol")} className={`h-7 w-7 inline-flex items-center justify-center rounded-md transition-colors ${activeFormats.ol ? "bg-amber-400/20 text-amber-200 border border-amber-400/40" : "text-zinc-300 hover:bg-white/10 hover:text-amber-200"}`}><ListOrdered size={13} /></button>
        <button type="button" title="Insert Link (Ctrl+K)" onMouseDown={(e) => e.preventDefault()} onClick={() => openLinkPopover()} className={`h-7 w-7 inline-flex items-center justify-center rounded-md transition-colors ${linkPopoverOpen ? "bg-amber-400/20 text-amber-200 border border-amber-400/40" : "text-zinc-300 hover:bg-white/10 hover:text-amber-200"}`}><Link2 size={13} /></button>
        <button type="button" title="Spoiler" onMouseDown={(e) => e.preventDefault()} onClick={() => applyFormat("spoiler")} className="h-7 w-7 inline-flex items-center justify-center rounded-md text-zinc-300 hover:bg-white/10 hover:text-amber-200"><Eye size={13} /></button>
        <button type="button" title="Quote" onMouseDown={(e) => e.preventDefault()} onClick={() => applyFormat("quote")} className={`h-7 w-7 inline-flex items-center justify-center rounded-md transition-colors ${activeBlock === "blockquote" ? "bg-amber-400/20 text-amber-200 border border-amber-400/40" : "text-zinc-300 hover:bg-white/10 hover:text-amber-200"}`}><Quote size={13} /></button>
        <button type="button" title="Inline Code" onMouseDown={(e) => e.preventDefault()} onClick={() => applyFormat("code")} className="h-7 w-7 inline-flex items-center justify-center rounded-md text-zinc-300 hover:bg-white/10 hover:text-amber-200"><Code size={13} /></button>
        <button
          type="button"
          title="Smart Image Finder — insert from Mod Gallery, Wikis, Wikimedia, or external URL"
          onClick={() => {
            setImageFinderOpen((v) => !v);
            setVideoPopoverOpen(false);
            setBlocksOpen(false);
            setLinkPopoverOpen(false);
          }}
          className={`inline-flex h-7 items-center gap-1 rounded-md px-2 text-[11px] font-medium transition-colors whitespace-nowrap ${
            imageFinderOpen
              ? "bg-amber-400/20 text-amber-200 border border-amber-400/40"
              : "text-zinc-200 hover:bg-white/10 hover:text-amber-200"
          }`}
        >
          <ImageIcon size={13} /> Image
        </button>
        <button
          type="button"
          title="Insert YouTube / Streamable / Vimeo video"
          onClick={() => {
            setVideoPopoverOpen((v) => !v);
            setImageFinderOpen(false);
            setBlocksOpen(false);
            setLinkPopoverOpen(false);
          }}
          className={`inline-flex h-7 items-center gap-1 rounded-md px-2 text-[11px] font-medium transition-colors whitespace-nowrap ${
            videoPopoverOpen
              ? "bg-amber-400/20 text-amber-200 border border-amber-400/40"
              : "text-zinc-200 hover:bg-white/10 hover:text-amber-200"
          }`}
        >
          <Youtube size={13} /> Video
        </button>
        <button
          type="button"
          title="Insert Feature Table / Grid"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => insertComparisonTable()}
          className="h-7 w-7 inline-flex items-center justify-center rounded-md text-zinc-300 hover:bg-white/10 hover:text-amber-200"
        >
          <Table2 size={13} />
        </button>
        <button type="button" title="Insert Horizontal Divider" onMouseDown={(e) => e.preventDefault()} onClick={() => applyFormat("hr")} className="h-7 px-2 inline-flex items-center justify-center rounded-md text-[11px] font-medium text-zinc-300 hover:bg-white/10 hover:text-amber-200 whitespace-nowrap">Divider</button>
        <button
          type="button"
          title="Find & Replace (Ctrl+F)"
          onClick={() => setFindOpen((v) => !v)}
          className={`h-7 w-7 inline-flex items-center justify-center rounded-md transition-colors ${
            findOpen
              ? "bg-amber-400/20 text-amber-200 border border-amber-400/40"
              : "text-zinc-300 hover:bg-white/10 hover:text-amber-200"
          }`}
        >
          <Search size={13} />
        </button>
        <button type="button" title="Clear Formatting" onMouseDown={(e) => e.preventDefault()} onClick={() => applyFormat("clear")} className="h-7 w-7 inline-flex items-center justify-center rounded-md text-zinc-400 hover:bg-white/10 hover:text-rose-200"><Eraser size={13} /></button>

        <span className="h-4 w-px bg-white/10 mx-0.5" />

        <button
          type="button"
          title="Insert a ready-to-use section (Features, Install Guide, Requirements, Credits)"
          onClick={() => {
            setBlocksOpen((v) => !v);
            setImageFinderOpen(false);
            setVideoPopoverOpen(false);
            setLinkPopoverOpen(false);
          }}
          className={`inline-flex h-7 items-center justify-center gap-1 rounded-md px-2.5 text-[11px] font-medium border transition-colors whitespace-nowrap ${
            blocksOpen
              ? "border-amber-400/40 bg-amber-400/15 text-amber-200"
              : "border-white/10 bg-white/[.04] hover:bg-white/[.1] text-zinc-200"
          }`}
        >
          <Blocks size={12} /> + Insert Section
        </button>
      </div>
      )}

      {/* Smart Image & Media Finder Drawer */}
      {imageFinderOpen && (
        <SmartMediaFinderPanel
          galleryImages={galleryImages}
          onInsertImage={(opts) => {
            insertAlignedImage(opts);
            setImageFinderOpen(false);
          }}
          onClose={() => setImageFinderOpen(false)}
        />
      )}

      {/* Find & Replace Bar */}
      {findOpen && (
        <div className="rounded-xl border border-white/15 bg-zinc-950/95 p-2.5 flex flex-wrap items-center gap-2 text-xs">
          <Search size={13} className="text-amber-300 shrink-0" />
          <input
            autoFocus
            className="h-7 w-48 rounded-md bg-black/50 border border-white/10 px-2 text-xs text-zinc-100 placeholder:text-zinc-500"
            placeholder="Find text…"
            value={findQuery}
            onChange={(e) => setFindQuery(e.target.value)}
          />
          <input
            className="h-7 w-48 rounded-md bg-black/50 border border-white/10 px-2 text-xs text-zinc-100 placeholder:text-zinc-500"
            placeholder="Replace with…"
            value={replaceQuery}
            onChange={(e) => setReplaceQuery(e.target.value)}
          />
          <span className="text-[11px] text-zinc-400 min-w-[70px]">
            {findQuery.trim() ? `${findMatchCount} match${findMatchCount === 1 ? "" : "es"}` : ""}
          </span>
          <button
            type="button"
            disabled={!findMatchCount}
            onClick={() => handleReplace(false)}
            className="h-7 rounded-md border border-white/10 bg-white/5 hover:bg-white/10 px-2.5 text-[11px] text-zinc-200 disabled:opacity-40"
          >
            Replace
          </button>
          <button
            type="button"
            disabled={!findMatchCount}
            onClick={() => handleReplace(true)}
            className="h-7 rounded-md bg-amber-400/20 border border-amber-400/35 hover:bg-amber-400/30 px-2.5 text-[11px] font-medium text-amber-200 disabled:opacity-40"
          >
            Replace All
          </button>
          <button
            type="button"
            onClick={() => setFindOpen(false)}
            className="ml-auto p-1 text-zinc-400 hover:text-zinc-100"
          >
            <X size={13} />
          </button>
        </div>
      )}

      {/* Inline Insert Link Popover */}
      {linkPopoverOpen && (
        <div className="rounded-xl border border-amber-400/30 bg-zinc-950/95 p-3 flex flex-wrap items-end gap-2 text-xs">
          <label className="flex-1 min-w-[200px] space-y-1 text-zinc-400">
            <span className="text-[11px]">Destination URL</span>
            <input
              autoFocus
              className="w-full h-8 rounded-lg bg-black/50 border border-white/10 px-2.5 text-xs text-zinc-100 placeholder:text-zinc-500"
              placeholder="https://www.nexusmods.com/..."
              value={linkUrlInput}
              onChange={(e) => setLinkUrlInput(e.target.value)}
            />
          </label>
          <label className="w-48 space-y-1 text-zinc-400">
            <span className="text-[11px]">Link Label</span>
            <input
              className="w-full h-8 rounded-lg bg-black/50 border border-white/10 px-2.5 text-xs text-zinc-100 placeholder:text-zinc-500"
              placeholder="Click here"
              value={linkTextInput}
              onChange={(e) => setLinkTextInput(e.target.value)}
            />
          </label>
          <button
            type="button"
            disabled={!linkUrlInput.trim() || linkUrlInput.trim() === "https://"}
            onClick={() => {
              const url = linkUrlInput.trim();
              const label = linkTextInput.trim() || url;
              insertRichBlock(
                `[url=${url}]${label}[/url]`,
                `<a href="${url.replace(/"/g, "&quot;")}">${label}</a>`,
                `Insert link: ${label}`
              );
              setLinkPopoverOpen(false);
            }}
            className="inline-flex h-8 items-center justify-center rounded-lg px-3 text-xs font-semibold bg-amber-400 hover:bg-amber-300 text-zinc-950 disabled:opacity-40"
          >
            Insert Link
          </button>
          <button
            type="button"
            onClick={() => setLinkPopoverOpen(false)}
            className="inline-flex h-8 items-center justify-center rounded-lg px-2.5 text-xs border border-white/10 bg-white/[.05] text-zinc-300"
          >
            Cancel
          </button>
        </div>
      )}

      {/* Inline Video URL Popover with Live Preview & Alignment */}
      {videoPopoverOpen && (() => {
        const previewYtId = extractYouTubeVideoId(videoUrlInput);
        const parsedVid = parseVideoUrl(videoUrlInput, videoTitleInput);
        return (
          <div className="rounded-xl border border-amber-400/30 bg-zinc-950/95 p-3 space-y-2.5 text-xs">
            <div className="flex flex-wrap items-end gap-2">
              <label className="flex-1 min-w-[200px] space-y-1 text-zinc-400">
                <span className="text-[11px]">YouTube, Streamable, or Vimeo URL (or 11-char YouTube ID)</span>
                <input
                  autoFocus
                  className="w-full h-8 rounded-lg bg-black/50 border border-white/10 px-2.5 text-xs text-zinc-100 placeholder:text-zinc-500"
                  placeholder="https://www.youtube.com/watch?v=... or BlCyhYirEKU"
                  value={videoUrlInput}
                  onChange={(e) => setVideoUrlInput(e.target.value)}
                />
              </label>
              <label className="w-44 space-y-1 text-zinc-400">
                <span className="text-[11px]">Caption (optional)</span>
                <input
                  className="w-full h-8 rounded-lg bg-black/50 border border-white/10 px-2.5 text-xs text-zinc-100 placeholder:text-zinc-500"
                  placeholder="Showcase Trailer"
                  value={videoTitleInput}
                  onChange={(e) => setVideoTitleInput(e.target.value)}
                />
              </label>
              <div className="inline-flex h-8 items-center rounded-lg border border-white/10 bg-black/50 p-0.5 text-[10.5px]">
                {(
                  [
                    { id: "left" as const, icon: AlignLeft, label: "Left" },
                    { id: "center" as const, icon: AlignCenter, label: "Center" },
                    { id: "right" as const, icon: AlignRight, label: "Right" },
                  ]
                ).map(({ id, icon: Icon, label }) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setVideoAlign(id)}
                    className={`inline-flex h-full items-center gap-1 rounded px-2 font-medium ${
                      videoAlign === id
                        ? "bg-amber-400 text-zinc-950"
                        : "text-zinc-400 hover:text-zinc-100"
                    }`}
                  >
                    <Icon size={11} /> {label}
                  </button>
                ))}
              </div>
              <button
                type="button"
                disabled={!parsedVid}
                onClick={() => {
                  if (!parsedVid) return;
                  const rawBb = formatVideoSnippet(parsedVid, "bbcode");
                  const rawHtml = formatVideoSnippet(parsedVid, "html");
                  const bb =
                    videoAlign === "center"
                      ? `[center]${rawBb}[/center]`
                      : videoAlign === "right"
                        ? `[right]${rawBb}[/right]`
                        : rawBb;
                  const html = `<div style="text-align:${videoAlign};">${rawHtml}</div>`;
                  insertRichBlock(bb, html, `Insert video: ${parsedVid.title}`);
                  setVideoUrlInput("");
                  setVideoTitleInput("");
                  setVideoPopoverOpen(false);
                }}
                className="inline-flex h-8 items-center justify-center rounded-lg px-3 text-xs font-semibold bg-amber-400 hover:bg-amber-300 text-zinc-950 disabled:opacity-40"
              >
                Insert Video
              </button>
              <button
                type="button"
                onClick={() => setVideoPopoverOpen(false)}
                className="h-8 rounded-lg px-2.5 text-xs border border-white/10 bg-white/[.05] text-zinc-300"
              >
                Cancel
              </button>
            </div>
            {previewYtId && (
              <div className="flex items-center gap-3 rounded-lg border border-white/10 bg-black/50 p-2">
                <img
                  src={`https://i.ytimg.com/vi/${previewYtId}/hqdefault.jpg`}
                  alt="YouTube preview"
                  className="w-28 aspect-video object-cover rounded border border-white/10"
                />
                <div className="min-w-0 text-[11px]">
                  <div className="font-semibold text-emerald-300">YouTube video ready · {previewYtId}</div>
                  <div className="text-zinc-400">
                    Will insert as a selectable visual video box ({videoAlign}-aligned). Click it anytime in the editor to re-align or move.
                  </div>
                </div>
              </div>
            )}
          </div>
        );
      })()}

      {/* Inline Rich Page Blocks Popover */}
      {blocksOpen && (
        <div className="rounded-xl border border-amber-400/25 bg-zinc-950/95 p-2.5 grid sm:grid-cols-2 lg:grid-cols-3 gap-2">
          {AUTHOR_PAGE_BLOCKS.map((blk) => (
            <button
              key={blk.id}
              type="button"
              onClick={() => {
                insertRichBlock(blk.bbcode, blk.html, `Insert block: ${blk.label}`);
                setBlocksOpen(false);
              }}
              className="text-left rounded-lg border border-white/10 bg-white/[.03] hover:border-amber-400/40 hover:bg-amber-400/[.07] p-2.5 space-y-0.5 transition-colors"
            >
              <div className="text-[11.5px] font-semibold text-zinc-100">{blk.label}</div>
              <div className="text-[10.5px] text-zinc-400">{blk.description}</div>
            </button>
          ))}
        </div>
      )}

      {/* Dynamic Single or Flippable Split Editor Panes */}
      {viewMode === "split" ? (
        <div className="grid lg:grid-cols-2 gap-4 items-stretch">
          {splitFlipped ? (
            <>
              {visualPaneNode}
              {codePaneNode}
            </>
          ) : (
            <>
              {codePaneNode}
              {visualPaneNode}
            </>
          )}
        </div>
      ) : showCodePane ? (
        codePaneNode
      ) : showVisualPane ? (
        visualPaneNode
      ) : null}

      {/* Live Linter & Stats Strip */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-zinc-400 px-1">
        <span>
          {lint.words} words · {lint.chars.toLocaleString()} chars · {lint.headings} headings ·{" "}
          {lint.images} images · Ctrl+Z/Y undo/redo · Ctrl+A select all · Ctrl+B/I/U/K format · Ctrl+S {mode === "bbcode" ? "save" : "copy"}
        </span>
        {lint.issues.length === 0 ? (
          <span className="text-emerald-300">
            ✓ Clean {mode === "bbcode" ? "BBCode" : "HTML"}
          </span>
        ) : (
          <span
            className="text-amber-300 truncate max-w-[380px]"
            title={lint.issues.map((x) => x.message).join(" | ")}
          >
            ⚠ {lint.issues[0].message}
          </span>
        )}
      </div>
    </div>
  );
}
