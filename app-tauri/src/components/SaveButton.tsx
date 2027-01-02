import { Check, LoaderCircle, Save } from "lucide-react";
import { useEffect, useRef, type ButtonHTMLAttributes, type ReactNode } from "react";

type Props = ButtonHTMLAttributes<HTMLButtonElement> & { saving?: boolean; shortcut?: boolean };

export function SaveButton({ saving, disabled, shortcut = true, children, type = "button", ...props }: Props) {
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!shortcut) return;
    function key(event: KeyboardEvent) {
      if (event.defaultPrevented || event.key.toLowerCase() !== "s" || !event.ctrlKey || event.altKey || event.shiftKey) return;
      const el = button.current;
      if (!el?.getClientRects().length || el.matches(":disabled") || el.closest("[inert], [hidden]")) return;
      const modal = Array.from(document.querySelectorAll("dialog[open], [aria-modal=true], [role=menu]")).reverse().find(node => node.getClientRects().length);
      if (modal && !modal.contains(el)) return;
      event.preventDefault();
      if (!event.repeat) el.click();
    }
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [shortcut]);

  return <button data-save ref={button} type={type} disabled={saving || disabled} aria-busy={!!saving}
    aria-keyshortcuts={shortcut ? "Control+s" : undefined} title={shortcut ? "Ctrl+S" : undefined}
    className="inline-flex min-h-9 shrink-0 items-center justify-center gap-2 rounded-lg border border-amber-200/30 bg-amber-200 px-4 py-2 text-[13px] font-semibold text-zinc-950 hover:bg-amber-100 focus-visible:outline focus-visible:outline-offset-2 focus-visible:outline-amber-200 disabled:cursor-default disabled:opacity-55"
    {...props}>
    {saving ? <><LoaderCircle aria-hidden size={16} className="animate-spin"/>Saving…</> : <><Save size={16} aria-hidden/>{children}</>}
  </button>;
}

export function SaveBar({ dirty, saving, error, status, children, ...props }: Props & {
  dirty: boolean; error?: string; status?: ReactNode;
}) {
  return <div className={`sticky top-0 z-10 flex flex-wrap items-center justify-between gap-2 rounded-xl border px-3.5 py-2 text-xs backdrop-blur transition-colors ${
    error
      ? "border-rose-400/30 bg-rose-950/80 shadow-md"
      : dirty
        ? "border-amber-300/30 bg-[#151412]/95 shadow-md"
        : "border-white/[.08] bg-zinc-900/75"
  }`}>
    <span role={error ? "alert" : "status"} className={"flex min-w-0 flex-1 items-center gap-2 break-words " +
      (error ? "text-rose-200" : dirty ? "text-amber-200" : "text-zinc-400")}>
      {!error && !saving && (dirty ? <span aria-hidden className="h-2 w-2 shrink-0 rounded-full bg-amber-300"/> : <Check aria-hidden className="shrink-0 text-emerald-400" size={14}/>)}
      <span className="min-w-0">{error || (saving ? "Saving changes…" : dirty ? "Unsaved changes" : status || "All changes saved")}</span>
    </span>
    <SaveButton saving={saving} {...props} disabled={!dirty || props.disabled}>{children}</SaveButton>
  </div>;
}
