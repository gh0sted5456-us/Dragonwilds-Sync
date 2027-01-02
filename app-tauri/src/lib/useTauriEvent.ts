import { useEffect, useRef } from "react";
import { listen, type Event } from "@tauri-apps/api/event";

export function useTauriEvent<T = unknown>(
  eventName: string,
  handler: (event: Event<T>) => void,
  enabled = true
) {
  const handlerRef = useRef(handler);
  handlerRef.current = handler;

  useEffect(() => {
    if (!enabled) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;

    listen<T>(eventName, (event) => {
      if (!disposed) {
        handlerRef.current(event);
      }
    })
      .then((fn) => {
        if (disposed) {
          fn();
        } else {
          unlisten = fn;
        }
      })
      .catch(() => {});

    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [eventName, enabled]);
}
