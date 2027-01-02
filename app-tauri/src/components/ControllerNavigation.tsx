import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { safeStorageGet, safeStorageSet } from "../lib/storage";

export type Layout = "auto" | "handheld" | "desktop";
const compactScreen = "(max-width: 1100px), (max-width: 1280px) and (max-height: 820px)";

export function useDisplay() {
  const [layout, setLayout] = useState<Layout>(() => {
    const saved = safeStorageGet("dw_layout");
    return saved === "handheld" || saved === "desktop" ? saved : "auto";
  });
  const [gamepad, setGamepad] = useState(() => safeStorageGet("dw_pad") !== "off");
  const [small, setSmall] = useState(() => matchMedia(compactScreen).matches);
  useEffect(() => {
    const media = matchMedia(compactScreen);
    const resize = () => setSmall(media.matches);
    media.addEventListener("change", resize);
    return () => media.removeEventListener("change", resize);
  }, []);
  const handheld = layout === "handheld" || (layout === "auto" && small);
  useLayoutEffect(() => {
    document.documentElement.classList.toggle("handheld", handheld);
    safeStorageSet("dw_layout", layout);
    safeStorageSet("dw_pad", gamepad ? "on" : "off");
  }, [handheld, layout, gamepad]);
  return { layout, setLayout, handheld, gamepad, setGamepad };
}

export function DisplayControls({ display }: { display: ReturnType<typeof useDisplay> }) {
  return <div className="space-y-3 border-b border-white/10 pb-4 text-sm">
    <label className="flex items-center gap-3">
      <span className="flex-1"><strong className="block">Launcher layout</strong>
        <span className="text-xs text-zinc-400">Auto uses a compact sidebar and larger controls on small screens.</span>
      </span>
      <select className="rounded-lg border border-white/10 bg-black/25 px-3 py-2" value={display.layout}
        onChange={e=>display.setLayout(e.target.value as Layout)} aria-label="Launcher layout">
        <option value="auto">Auto</option><option value="handheld">Handheld</option><option value="desktop">Desktop</option>
      </select>
    </label>
    <label className="flex items-center gap-3">
      <span className="flex-1"><strong className="block">Controller navigation</strong>
        <span className="text-xs text-zinc-400">Use the D-pad or left stick to move and the right stick to scroll. Bumpers switch sections. Menu opens quick actions. Select a text field to type. Y / Triangle opens actions on a mod row.</span>
      </span>
      <input type="checkbox" aria-label="Controller navigation" className="size-4 accent-amber-400"
        checked={display.gamepad} onChange={e=>display.setGamepad(e.target.checked)}/>
    </label>
  </div>;
}

type Pad = "xbox" | "playstation";
const selector = 'button,a[href],summary,input:not([type="hidden"]),textarea,select,[tabindex="0"],[role="button"]';
function visible(el: HTMLElement) {
  const isVis = typeof el.checkVisibility === "function"
    ? el.checkVisibility({checkVisibilityCSS:true, checkOpacity:true})
    : getComputedStyle(el).visibility !== "hidden" && getComputedStyle(el).opacity !== "0";
  return el.getClientRects().length > 0 && isVis
    && !el.closest('[hidden],[inert],[aria-hidden="true"],[data-pad-ignore]');
}
function controls(root: HTMLElement) {
  return Array.from(root.querySelectorAll<HTMLElement>(selector)).filter(el =>
    !el.matches(':disabled,[aria-disabled="true"]') && visible(el));
}
function layer() {
  const dialogs = Array.from(document.querySelectorAll<HTMLDialogElement>("dialog[open]")).filter(visible);
  if (dialogs.length) return dialogs.find(el=>el.contains(document.activeElement)) ?? dialogs.at(-1)!;
  return Array.from(document.querySelectorAll<HTMLElement>(
    '[aria-modal="true"],[role="menu"],.fixed.inset-0:not(.pointer-events-none):not(dialog)'
  )).filter(visible).at(-1) ?? document.body;
}
function focus(el?: HTMLElement | null) {
  if (!el) return;
  el.focus({preventScroll:true});
  el.scrollIntoView({block:"nearest",inline:"nearest",behavior:"instant"});
}
function initial(list: HTMLElement[]) {
  return list.find(el=>el.matches('#home-panel [data-pad-start]'))
    ?? list.find(el=>el.matches('[data-pad-start],[aria-current="page"],.intro-enter'))
    ?? list.find(el=>el.getAttribute("aria-pressed")==="true")
    ?? list[0];
}

// Compare distance between facing edges and penalize controls outside the
// current row/column. Keep off-screen controls reachable in scrolling lists.
function neighbour(active: HTMLElement, list: HTMLElement[], dx: number, dy: number) {
  const a = active.getBoundingClientRect();
  let best: HTMLElement | undefined;
  let score = Infinity;
  for (const el of list) {
    if (el===active) continue;
    const b=el.getBoundingClientRect();
    const x=b.x+b.width/2-a.x-a.width/2, y=b.y+b.height/2-a.y-a.height/2;
    const ahead=x*dx+y*dy;
    if (ahead < 2) continue;
    const across=Math.abs(dx?y:x);
    const overlap= dx ? (a.height+b.height)/2 : (a.width+b.width)/2;
    const distance=ahead-(dx?(a.width+b.width):(a.height+b.height))/2;
    if (distance < -4 && across >= overlap) continue;
    const cost=Math.max(0,distance)+across*.38+Math.max(0,across-overlap)*3+(across>=overlap?48:0);
    if (cost<score) { best=el; score=cost; }
  }
  return best;
}
function scroll(root:HTMLElement, amount:number) {
  let el = document.activeElement instanceof HTMLElement && root.contains(document.activeElement)
    ? document.activeElement : null;
  while (el && el!==document.body) {
    if (el.scrollHeight>el.clientHeight+1 && /auto|scroll/.test(getComputedStyle(el).overflowY)) {
      const before=el.scrollTop;
      el.scrollTop+=amount;
      if (before!==el.scrollTop) return;
    }
    if (el===root) break;
    el=el.parentElement;
  }
  (root===document.body ? document.querySelector('main:not([inert]),.home-drawer[data-open="true"] #home-panel') : root)?.scrollBy(0,amount);
}
function back(root: HTMLElement, list: HTMLElement[]) {
  const explicit = list.find(el=>el.hasAttribute("data-controller-back"));
  if (explicit) return explicit.click();
  if (root instanceof HTMLDialogElement) {
    if (root.dispatchEvent(new Event("cancel",{cancelable:true}))) root.close();
    return;
  }
  // A menu item like "Back up" must never be treated as the Back command.
  if (root.matches('[role="menu"]')) {
    root.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true}));
    return;
  }
  if (root!==document.body) {
    const dismiss=list.find(el=>/^(cancel|close|back|dismiss|open workspace)(\b|$)/i.test(
      el.ariaLabel || el.title || el.innerText.trim()));
    if (dismiss) dismiss.click();
    else root.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true}));
    return;
  }
  const panel = document.activeElement?.closest('main[data-page="settings"] [id^="settings-"]');
  if (panel) return focus(document.querySelector<HTMLElement>('nav [aria-controls="' + CSS.escape(panel.id) + '"]'));
  const current = document.querySelector<HTMLElement>('button[data-page][aria-current="page"]');
  if (current !== document.activeElement) focus(current);
  else document.querySelector<HTMLElement>('button[data-page="home"]')?.click();
}

// Native select popups can't be driven by synthetic key events in WebView2.
function choose(select:HTMLSelectElement, dialogRef:{current:HTMLDialogElement|null}) {
  if (dialogRef.current) {
    if (dialogRef.current.open) dialogRef.current.close();
    dialogRef.current.remove();
    dialogRef.current = null;
  }
  const dialog=document.createElement("dialog");
  dialog.className="pad-options";
  dialog.ariaLabel=select.ariaLabel || "Choose an option";
  const close=document.createElement("button");
  close.textContent="Cancel";
  close.onclick=()=>dialog.close();
  dialog.append(close);
  let current: HTMLButtonElement | undefined;
  for (const option of select.options) {
    if (option.hidden || option.matches(":disabled")) continue;
    const button=document.createElement("button");
    button.textContent=option.label;
    button.setAttribute("aria-pressed",String(option.selected));
    if (option.selected) current=button;
    button.onclick=()=>{
      dialog.close();
      if (!select.isConnected || select.disabled || !select.contains(option) || option.selected) return;
      select.selectedIndex=option.index;
      select.dispatchEvent(new Event("change",{bubbles:true}));
    };
    dialog.append(button);
  }
  dialog.onclose=()=>{
    if (dialogRef.current === dialog) dialogRef.current = null;
    dialog.remove();
    if(select.isConnected) focus(select);
  };
  document.body.append(dialog);
  dialogRef.current = dialog;
  dialog.showModal();
  focus(current ?? close);
}

// Keep entry local to the dialog until Done. Native password fields, pasted logs,
// and embedded providers use their own keyboard and autofill behavior.
function PadKeyboard({field,close}:{field:HTMLInputElement; close:()=>void}) {
  const ref=useRef<HTMLDialogElement>(null);
  const [text,setText]=useState(field.value);
  const [caps,setCaps]=useState(false);
  const [symbols,setSymbols]=useState(false);
  useEffect(()=>{
    const dialog=ref.current!;
    dialog.showModal();
    dialog.querySelector<HTMLButtonElement>("[data-pad-start]")?.focus();
    return ()=>dialog.close();
  },[]);
  const chars=symbols ? ["1234567890","!@#$%^&*()","_-+=[]{}:;","/\\.,?<>|'~"] :
    ["1234567890","qwertyuiop","asdfghjkl-","zxcvbnm.,_"];
  function insert(value:string) {
    if (field.maxLength < 0 || text.length + value.length <= field.maxLength) setText(text + value);
  }
  function finish(apply:boolean) {
    ref.current?.close();
    if (apply && field.isConnected && !field.readOnly && !field.disabled) {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value")?.set?.call(field,text);
      field.dispatchEvent(new Event("input",{bubbles:true}));
    }
    close();
    if (field.isConnected) focus(field);
  }
  return <dialog className="pad-keyboard" aria-label="On-screen keyboard" ref={ref}
    onCancel={e=>{e.preventDefault();finish(false)}}>
    <div className="mb-3 flex items-center gap-3">
      <output className="min-w-0 flex-1 truncate text-right">{text || field.placeholder || "Type here"}</output>
      <button type="button" onClick={()=>finish(false)}>Cancel</button>
    </div>
    <div className="grid grid-cols-10 gap-1.5">
      {chars.join("").split("").map((key,i)=>{
        const label=caps?key.toUpperCase():key;
        return <button key={i} data-pad-start={i===10?"":undefined} type="button" onClick={()=>insert(label)}>{label}</button>;
      })}
      <button type="button" className="col-span-2" aria-pressed={caps} onClick={()=>setCaps(!caps)}>Shift</button>
      <button type="button" className="col-span-2" onClick={()=>setSymbols(!symbols)}>{symbols?"ABC":"!@#"}</button>
      <button type="button" className="col-span-2" onClick={()=>insert(" ")}>Space</button>
      <button type="button" className="col-span-2" onClick={()=>setText(Array.from(text).slice(0,-1).join(""))}>Delete</button>
      <button type="button" className="col-span-2 text-amber-200" onClick={()=>finish(true)}>Done</button>
    </div>
  </dialog>;
}

function act(key: string, menu: () => void, type: (field:HTMLInputElement)=>void, optionsDialogRef:{current:HTMLDialogElement|null}) {
  const root=layer();
  const list=controls(root);
  if (key==="back") return back(root,list);
  if (key==="menu") {
    if (root===document.body || root.matches(".launcher-menu")) menu();
    return;
  }
  if (root===document.body && (key==="prev" || key==="next")) {
    const pages=list.filter(el=>el.matches('button[data-page="home"]')).concat(list.filter(el=>el.matches("aside [data-page]")));
    if (!pages.length) return;
    const i=pages.findIndex(el=>el.ariaCurrent==="page");
    const page=pages[(i+pages.length+(key==="next"?1:-1))%pages.length];
    focus(page);
    page.click();
    return;
  }
  const active=document.activeElement;
  if (key==="toolbar" && root===document.body) {
    if (active?.closest(".launcher-topbar")) focus(list.find(el=>el.matches('button[data-page][aria-current="page"]')));
    else focus(list.find(el=>el.matches('.launcher-topbar select')) ?? list.find(el=>el.closest(".launcher-topbar")));
    return;
  }
  if (root===document.body && active?.matches('button[data-page="home"][aria-current="page"]') && key==="down") {
    return focus(list.find(el=>el.matches('#home-panel [data-pad-start]')) ?? list.find(el=>el.closest("#home-panel")));
  }
  if (root===document.body && active?.matches("aside [data-page]") && key==="right") {
    const content = list.filter(el=>el.closest("main,#home-panel"));
    if (content.length) return focus(content.find(el=>el.hasAttribute("data-pad-start")) ?? content[0]);
  }
  if (!(active instanceof HTMLElement) || !list.includes(active)) return focus(initial(list));
  if (key==="right" && active.matches('nav [aria-controls^="settings-"]')) {
    const id = active.getAttribute("aria-controls")!;
    if (active.ariaCurrent!=="true") active.click();
    requestAnimationFrame(()=>{
      const target=document.getElementById(id);
      if (target) focus(controls(target)[0]);
    });
    return;
  }
  if (key==="select") {
    if (active instanceof HTMLSelectElement) return choose(active, optionsDialogRef);
    if (active instanceof HTMLInputElement && ["text","search"].includes(active.type)
        && !active.readOnly && active.autocomplete!=="off") return type(active);
    active.click();
    return;
  }
  if (key==="actions" && active.closest("[data-load-mod],[data-staged-mod],[data-item-menu]")) {
    const rect=active.getBoundingClientRect();
    active.dispatchEvent(new MouseEvent("contextmenu",{bubbles:true,cancelable:true,clientX:rect.left,clientY:rect.bottom}));
    return;
  }
  const dx=key==="right"?1:key==="left"?-1:0;
  const dy=key==="down"?1:key==="up"?-1:0;
  if (!dx && !dy) return;
  if (dx && active instanceof HTMLInputElement && active.type==="range") {
    if (dx>0) active.stepUp(); else active.stepDown();
    active.dispatchEvent(new Event("input",{bubbles:true}));
    return;
  }
  focus(neighbour(active,list,dx,dy));
}

export function ControllerNavigation({enabled, onMenu}:{enabled:boolean; onMenu:()=>void}) {
  const [pad,setPad]=useState<Pad>();
  const [keyboard,setKeyboard]=useState<HTMLInputElement>();
  const optionsDialogRef=useRef<HTMLDialogElement|null>(null);
  const menu=useRef(onMenu);
  menu.current=onMenu;
  useEffect(()=>{
    const closeOptionsDialog=()=>{
      const d=optionsDialogRef.current;
      if(d){
        optionsDialogRef.current=null;
        if(d.open)d.close();
        d.remove();
      }
    };
    if (!enabled) { closeOptionsDialog(); setPad(undefined); return; }
    let previous = new Set<string>();
    let index=-1, repeat=0;
    const html=document.documentElement;
    const pointer=()=>{html.classList.remove("pad-focus");};
    const reset=()=>{index=-1;previous.clear();pointer();setPad(undefined);};
    const poll=()=>{
      if (document.hidden || !document.hasFocus()) { if (index!==-1) reset(); return; }
      const pads=Array.from(navigator.getGamepads?.()??[]).filter((p):p is Gamepad=>!!p?.connected && p.mapping==="standard");
      const gamepad=pads.find(p=>p.buttons.some(b=>b.pressed)||p.axes.some(a=>Math.abs(a)>.58))
        ?? pads.find(p=>p.index===index) ?? pads[0];
      if (!gamepad) { if (index!==-1) reset(); return; }
      const ps=/dualshock|dualsense|playstation|054c/i.test(gamepad.id);
      const button=(i:number)=>gamepad.buttons[i]?.pressed;
      const [x=0,y=0,,s=0]=gamepad.axes;
      const horizontal=Math.abs(x)>Math.abs(y);
      const keys=new Set(Object.entries({
        toolbar:button(2),actions:button(3),back:button(1),menu:button(9),select:button(0),prev:button(4),next:button(5),
        up:button(12)||(!horizontal&&y<-.58),down:button(13)||(!horizontal&&y>.58),
        left:button(14)||(horizontal&&x<-.58),right:button(15)||(horizontal&&x>.58),
      }).filter(([,v])=>v).map(([k])=>k));
      if (index===gamepad.index) {
        const now=performance.now();
        const key=[...keys].find(k=>!previous.has(k) || (now>=repeat && /^(up|down|left|right)$/.test(k)));
        if (key || Math.abs(s)>.25) {
          setPad(ps?"playstation":"xbox");
          html.classList.add("pad-focus");
          if (key) {
            repeat=now+(previous.has(key)?110:370);
            act(key,menu.current,setKeyboard,optionsDialogRef);
          } else scroll(layer(),Math.round(s*23));
        }
      }
      previous=keys;
      index=gamepad.index;
    };
    let timer:number|undefined;
    function schedule(){
      window.clearTimeout(timer);
      poll();
      if(!document.hidden&&document.hasFocus())timer=window.setTimeout(schedule,index===-1?400:32);
    }
    const pause=()=>{window.clearTimeout(timer);reset()};
    document.addEventListener("visibilitychange",schedule);
    window.addEventListener("focus",schedule);
    window.addEventListener("gamepadconnected",schedule);
    schedule();
    window.addEventListener("blur",pause);
    window.addEventListener("pointerdown",pointer,true);
    window.addEventListener("keydown",pointer,true);
    return ()=>{
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange",schedule);
      window.removeEventListener("focus",schedule);
      window.removeEventListener("gamepadconnected",schedule);
      window.removeEventListener("blur",pause);
      window.removeEventListener("pointerdown",pointer,true);
      window.removeEventListener("keydown",pointer,true);
      closeOptionsDialog();
      reset();
    };
  },[enabled]);
  if (!enabled) return null;
  const ps=pad==="playstation";
  return <>
  {keyboard && <PadKeyboard field={keyboard} close={()=>setKeyboard(undefined)}/>}
  {pad && <div className="pad-hints">
    <span><kbd>{ps?"✕":"A"}</kbd> Select</span>
    <span><kbd>{ps?"○":"B"}</kbd> Back</span>
    <span><kbd>{ps?"□":"X"}</kbd> Toolbar</span>
    <span><kbd>{ps?"L1 / R1":"LB / RB"}</kbd> Sections</span>
    <span><kbd>{ps?"△":"Y"}</kbd> Actions</span>
    <span><kbd>R</kbd> Scroll</span>
    <span><kbd>{ps?"Options":"Menu"}</kbd> Quick menu</span>
  </div>}
  </>;
}
