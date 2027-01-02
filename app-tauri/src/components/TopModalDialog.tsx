import { useLayoutEffect, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";

interface TopModalDialogProps {
  ariaLabel: string;
  onClose: () => void;
  children: ReactNode;
  /** Width utility applied to the native top-layer <dialog> element. */
  widthClass?: string;
  /** Prevent Escape or backdrop dismissal while an async action is running. */
  busy?: boolean;
  /** Allow clicking outside the modal card to close it (default: true). */
  dismissOnBackdrop?: boolean;
  /** Close automatically when the app switches to an in-app web tab (default: false). */
  closeOnWebOpen?: boolean;
  /** Allow native context menu inside the dialog (default: true). */
  allowContextMenu?: boolean;
}

/**
 * Native HTML Top-Layer <dialog>.showModal() wrapper portaled to document.body.
 * Guarantees the modal always renders above Drawers (Inspector.tsx), Notifications,
 * and every other stacking context, isolates React synthetic events so clicks inside
 * never close parent drawers/cards, and only closes on primary clicks strictly outside
 * the inner panel bounds.
 */
export function TopModalDialog({
  ariaLabel,
  onClose,
  children,
  widthClass = "w-[min(36rem,94vw)]",
  busy = false,
  dismissOnBackdrop = true,
  closeOnWebOpen = false,
  allowContextMenu = true,
}: TopModalDialogProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const busyRef = useRef(busy);
  busyRef.current = busy;

  useLayoutEffect(() => {
    const el = dialogRef.current;
    if (!el) return;
    if (!el.open) el.showModal();
    const onWeb = () => {
      if (closeOnWebOpen && !busyRef.current) onCloseRef.current();
    };
    if (closeOnWebOpen) window.addEventListener("sync-open-web", onWeb);
    return () => {
      if (closeOnWebOpen) window.removeEventListener("sync-open-web", onWeb);
      if (el.open) el.close();
    };
  }, [closeOnWebOpen]);

  const isTopmostDialog = () => {
    const el = dialogRef.current;
    if (!el) return false;
    const openDialogs = Array.from(document.querySelectorAll("dialog[open]"));
    return openDialogs.length === 0 || openDialogs[openDialogs.length - 1] === el;
  };

  return createPortal(
    <dialog
      ref={dialogRef}
      data-top-modal=""
      aria-label={ariaLabel}
      onCancel={(e) => {
        e.preventDefault();
        e.stopPropagation();
        if (!busyRef.current && isTopmostDialog()) {
          onCloseRef.current();
        }
      }}
      onPointerDown={(e) => {
        e.stopPropagation();
        if (!dismissOnBackdrop || busyRef.current || e.button !== 0) return;
        if (!isTopmostDialog()) return;
        if (e.target !== dialogRef.current) return;
        const rect = contentRef.current?.getBoundingClientRect();
        if (
          !rect ||
          e.clientX < rect.left ||
          e.clientX > rect.right ||
          e.clientY < rect.top ||
          e.clientY > rect.bottom
        ) {
          onCloseRef.current();
        }
      }}
      onMouseDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => e.stopPropagation()}
      onContextMenu={(e) => {
        e.stopPropagation();
        if (!allowContextMenu) e.preventDefault();
      }}
      className={`m-auto ${widthClass} max-w-none max-h-[92vh] p-0 bg-transparent border-0 text-xs text-zinc-200 overflow-visible backdrop:bg-black/75 backdrop:backdrop-blur-[2px]`}
    >
      <div ref={contentRef} className="w-full flex flex-col">
        {children}
      </div>
    </dialog>,
    document.body
  );
}
