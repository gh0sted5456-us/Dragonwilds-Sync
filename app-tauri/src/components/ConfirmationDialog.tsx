import { useLayoutEffect, useRef, useSyncExternalStore } from "react";
import { CircleAlert, HelpCircle, Trash2 } from "lucide-react";

type Choice = "cancel" | "accept" | "delete";
type Options = {
  title?: string;
  kind?: "warning" | "error" | "info";
  okLabel?: string;
  cancelLabel?: string;
};
type Prompt = Options & {
  body: string;
  mode: "question" | "world" | "notice";
  finish: (result: Choice) => void;
};

const queue: Prompt[] = [];
const listeners = new Set<() => void>();
const subscribe = (update: () => void) => {
  listeners.add(update);
  return () => { listeners.delete(update); };
};
function notify() { listeners.forEach(update => update()); }
function ask(mode: Prompt["mode"], body: string, options: Options) {
  return new Promise<Choice>(finish => {
    queue.push({ ...options, body, mode, finish });
    notify();
  });
}
export async function confirm(body: string, options: Options = {}) {
  return await ask("question", body, options) === "accept";
}
export async function message(body: string, options: Options = {}) {
  await ask("notice", body, options);
}
export function chooseWorldDeletion(name: string, source: string, path: string) {
  return ask("world", source + "\n" + path, {
    title: "Delete “" + name + "”?", kind: "warning", okLabel: "Back up and delete",
  });
}
export function useConfirmationOpen() {
  return useSyncExternalStore(subscribe, () => queue.length > 0);
}
export function ConfirmationDialog() {
  const request = useSyncExternalStore(subscribe, () => queue[0]);
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current;
    if (!request || !dialog) return;
    dialog.showModal();
    dialog.querySelector<HTMLElement>("[data-pad-start]")?.focus();
    return () => dialog.close();
  }, [request]);
  if (!request) return null;
  function settle(result: Choice) {
    if (queue[0] !== request) return;
    queue.shift();
    notify();
    request.finish(result);
  }
  const notice = request.mode === "notice";
  const world = request.mode === "world";
  const Icon = world ? Trash2 : request.kind ? CircleAlert : HelpCircle;
  const button = "px-3.5 py-2.5 rounded-lg text-xs font-semibold border focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-200";
  return <dialog ref={ref} aria-labelledby="sync-confirm-title" aria-describedby="sync-confirm-message"
    className="m-auto w-[min(32rem,94vw)] max-h-[90vh] overflow-y-auto rounded-2xl border border-white/15 bg-[#131419] text-zinc-100 shadow-2xl backdrop:bg-black/70 backdrop:backdrop-blur-sm"
    onCancel={event => { event.preventDefault(); settle("cancel"); }}>
    <div className="p-5">
      <header className="flex items-center gap-3">
        <span className="rounded-lg bg-amber-300/10 p-2 text-amber-200"><Icon size={18} /></span>
        <h2 className="text-base font-semibold [overflow-wrap:anywhere]" id="sync-confirm-title">
          {request.title ?? (notice ? "Dragonwilds: Sync" : "Confirm action")}
        </h2>
      </header>
      <div id="sync-confirm-message" className="mt-4 text-sm text-zinc-300 leading-relaxed space-y-3">
        {world && <p>Sync can verify a backup first so you can restore this world in Backups &amp; Rollback. <strong className="text-rose-200 font-medium">Just delete</strong> permanently removes this world without creating a backup.</p>}
        <p className={"whitespace-pre-wrap [overflow-wrap:anywhere] " + (world ? "rounded-lg bg-black/25 px-3 py-2 text-xs leading-5 text-zinc-400" : "")}>{request.body}</p>
      </div>
    </div>
    <footer className="flex flex-wrap items-center justify-end gap-2 px-5 py-4 border-t border-white/[.07]">
      {!notice && <button data-controller-back data-pad-start className={button+" mr-auto text-zinc-300 border-white/10 hover:bg-white/5"}
        onClick={() => settle("cancel")}>{request.cancelLabel ?? "Cancel"}</button>}
      {world && <button className={button+" border-rose-400/25 text-rose-200 hover:bg-rose-400/10"}
        onClick={() => settle("delete")}>Just delete</button>}
      <button data-pad-start={notice || undefined} data-controller-back={notice || undefined}
        className={button+" border-amber-300/25 text-amber-200 bg-amber-300/10 hover:bg-amber-300/20"}
        onClick={() => settle("accept")}>{request.okLabel ?? (notice ? "OK" : "Continue")}</button>
    </footer>
  </dialog>;
}
