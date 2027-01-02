import { useState } from "react";
import { FolderPlus, Pencil, Trash2, Columns2, List, Braces, Blocks, Package, FileCog, Swords, Hammer, Map, PanelsTopLeft, Wrench, Palette, Backpack, Tag, ChevronDown } from "lucide-react";
import { confirm } from "./ConfirmationDialog";
import { safeStorageGet, safeStorageJson, safeStorageSet } from "../lib/storage";

const modLayout="dw_mod_load_view_v1";

export type ModLayoutMode = "list" | "split";

export function useModLayout(scope?: string) {
  const storageKey = scope ? `${modLayout}_${scope}` : modLayout;
  const [mode, setMode] = useState<ModLayoutMode>(() => {
    const saved = safeStorageGet(storageKey) || (scope ? safeStorageGet(modLayout) : null);
    return saved === "split" ? "split" : "list";
  });
  function choose(next: ModLayoutMode) {
    setMode(next);
    safeStorageSet(storageKey, next);
  }
  const options: Array<{ value: ModLayoutMode; label: string; title: string; Icon: typeof List }> = [
    {
      value: "list",
      label: "List",
      title: "Smart consolidated list grouping mod families & UE4SS + RuneSchema hybrids",
      Icon: List,
    },
    {
      value: "split",
      label: "Split",
      title: "Show UE4SS and RuneSchema side by side",
      Icon: Columns2,
    },
  ];
  const control = (
    <div role="group" aria-label="Load order layout" className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-white/10 bg-black/20 p-0.5">
      {options.map(({ value, label, title, Icon }) => (
        <button
          type="button"
          key={value}
          aria-pressed={mode === value}
          title={title}
          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-xs text-zinc-400 hover:text-zinc-100 aria-pressed:bg-amber-200/10 aria-pressed:text-amber-200 transition-colors"
          onClick={() => choose(value)}
        >
          <Icon size={14} />
          {label}
        </button>
      ))}
    </div>
  );
  // List mode IS the consolidated smart list; Split mode shows side-by-side UE4SS / RuneSchema panes.
  return { mode, split: mode === "split", smart: mode === "list", control };
}

const chip="inline-flex items-center gap-1.5 rounded-full text-[11px] font-medium border px-2 py-0.5 whitespace-nowrap";
export function LoaderPill({lane}:{lane:string}){
  const key=lane.toLowerCase();
  const rs=key.startsWith("runeschema"),ue=key.startsWith("ue4ss");
  const Icon=rs?Braces:ue?Blocks:key.includes("pak")?Package:FileCog;
  const label=rs?"RuneSchema":ue?"UE4SS":key==="vanilla_pak"?"PAK":key==="loose_config"?"Config":lane;
  return <span className={chip+" "+(rs?"border-teal-300/20 bg-teal-300/[.06] text-teal-200":ue?"border-sky-300/20 bg-sky-300/[.06] text-sky-200":"border-violet-300/20 bg-violet-300/[.06] text-violet-200")}>
    <Icon size={12} aria-hidden/>{label}{key.endsWith("_core")?" core":""}
  </span>;
}

function categoryIcon(name:string){
  if(/weapon|combat|arme?ou?r|sword|gear/i.test(name))return Swords;
  if(/build|structure|house|craft/i.test(name))return Hammer;
  if(/map|travel|world/i.test(name))return Map;
  if(/interface|hud|menu|\bui\b/i.test(name))return PanelsTopLeft;
  if(/framework|core|loader|utilit|tool/i.test(name))return Wrench;
  if(/visual|appearance|dye|color|colour/i.test(name))return Palette;
  if(/inventory|storage|bag/i.test(name))return Backpack;
  return Tag;
}

export function LoaderPane({lane,count,children,tools}:{tools?:React.ReactNode;lane:string;count:number;children:React.ReactNode}){
  return <section className="min-w-0 space-y-2" aria-label={lane+" load order"}>
    <div className="flex items-center gap-2 px-1 text-xs"><LoaderPill lane={lane}/><span className="text-zinc-400 tabular-nums">{count} {count===1?"mod":"mods"}</span></div>
    {tools}
    <div className="max-h-[clamp(220px,calc(100dvh-435px),540px)] overflow-y-auto overscroll-contain pr-1 pb-1">
      {count?children:<p className="rounded-xl border border-dashed border-white/10 p-6 text-xs text-center text-zinc-500">No matching {lane} mods.</p>}
    </div>
  </section>;
}

type Categories={names:string[]; assignments:Record<string,string>};
const storage="dw_mod_categories_v1";
const field="rounded-md border border-white/10 bg-black/30 px-2 py-1.5 text-zinc-200 text-xs";
import { usePreference } from "../lib/navigation";
type SharedCategories={data:Categories;set:(next:Categories)=>void};
function isCategories(value: unknown): value is Categories {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const v = value as Record<string, unknown>;
  if (!Array.isArray(v.names) || !v.names.every((n): n is string => typeof n === "string")) return false;
  if (!v.assignments || typeof v.assignments !== "object" || Array.isArray(v.assignments)) return false;
  return Object.values(v.assignments as Record<string, unknown>).every((val) => typeof val === "string");
}
export function useModCategories(server=false,scope=server?"server":"profile",shared?:SharedCategories){
  const [local,setLocal]=useState<Categories>(()=>
    safeStorageJson<Categories>(storage,{names:[],assignments:{}},isCategories)
  );
  const {data,set}=shared??{data:local,set:setLocal};
  const [saved,filterBy]=usePreference<string>("category."+scope,"*");
  const filter=saved===""||data.names.includes(saved)?saved:"*";
  const [order,sortBy]=usePreference<string>("order."+scope,"default",["default","asc","desc","category","enabled","disabled","loader","version"]);
  const [status,setStatus]=usePreference<string>("status."+scope,"all",["all","enabled","disabled"]);
  const [editor,edit]=useState<string|null>(null);
  const [draft,type]=useState("");
  const valid=draft.trim()&&draft.trim()!=="*"&&!data.names.some(n=>n.toLowerCase()===draft.trim().toLowerCase());
  function save(next:Categories){safeStorageSet(storage,JSON.stringify(next));set(next)}
  function change(old:string,name:string){
    const names=data.names.filter(n=>n!==old);
    if(name)names.push(name);
    const assignments={...data.assignments};
    if(old)for(const [k,v] of Object.entries(assignments))if(v===old)assignments[k]=name;
    save({names:names.sort((a,b)=>a.localeCompare(b)),assignments});
    if(old)filterBy(name||"*");
    edit(null);
  }
  function category(id:string){return data.assignments[id]||""}
  function organize<T>(rows:T[],read:(item:T)=>{id:string;name:string;enabled?:boolean|null;lane?:string;version?:string|null}){
    const result=rows.filter(item=>{
      const row=read(item);
      return (filter==="*"||category(row.id)===filter)&&(status==="all"||(status==="enabled"?!!row.enabled:!row.enabled));
    });
    if(order==="default")return result;
    return result.sort((a,b)=>{
      const x=read(a),y=read(b);
      if(order==="category"){
        const n=(category(x.id)||"\uffff").localeCompare(category(y.id)||"\uffff");
        if(n)return n;
      }
      if((order==="enabled"||order==="disabled")&&!!x.enabled!==!!y.enabled)return !!x.enabled===(order==="enabled")?-1:1;
      if(order==="loader"&&x.lane!==y.lane)return (x.lane||"").localeCompare(y.lane||"");
      if(order==="version"&&x.version!==y.version)return (y.version||"").localeCompare(x.version||"",undefined,{numeric:true});
      return x.name.localeCompare(y.name,undefined,{numeric:true,sensitivity:"base"})*(order==="desc"?-1:1);
    });
  }
  const choices=data.names.map(n=><option key={n}>{n}</option>);
  function picker(id:string,name:string){
    if(!data.names.length)return null;
    const label=category(id),Icon=categoryIcon(label);
    return <label className={chip+" relative max-w-36 focus-within:ring-1 focus-within:ring-amber-200 "+(label?"border-amber-200/20 bg-amber-200/[.06] text-amber-100":"border-white/10 bg-white/[.02] text-zinc-400")} title={label||"Choose category"}>
      <Icon size={12} className="shrink-0"/><span className="truncate">{label||"Category"}</span><ChevronDown size={11} className="shrink-0"/>
      <select aria-label={"Category for "+name} value={label}
        onChange={e=>save({...data,assignments:{...data.assignments,[id]:e.target.value}})}
        className="absolute inset-0 w-full h-full opacity-0 cursor-pointer">
        <option value="">Uncategorized</option>{choices}
      </select>
    </label>
  }
  const toolbar=<div className="flex flex-wrap items-center gap-2 text-xs">
    <select aria-label="Filter by category" value={filter} className={field+" max-w-48"} onChange={e=>{filterBy(e.target.value);edit(null)}}>
      <option value="*">All categories</option><option value="">Uncategorized</option>{choices}
    </select>
    {filter&&filter!=="*"&&<>
      <button title="Rename category" onClick={()=>{edit(filter);type(filter)}}><Pencil size={14}/></button>
      <button title="Delete category" onClick={async()=>{if(await confirm("Delete "+filter+"? Its mods will become uncategorized.", {title:"Delete category?",kind:"warning",okLabel:"Delete category"}))change(filter,"")}}><Trash2 size={14}/></button>
    </>}
    {editor===null?<button className={field+" inline-flex items-center gap-2 hover:border-amber-300/50"} onClick={()=>{edit("");type("")}}><FolderPlus size={13}/>New category</button>:
      <form className="flex items-center gap-2" onSubmit={e=>{e.preventDefault();if(valid)change(editor,draft.trim())}}>
        <input className={field+" w-36"} autoFocus maxLength={40} value={draft} placeholder="Category name" onChange={e=>type(e.target.value)} onKeyDown={e=>{if(e.key==="Escape")edit(null)}}/>
        <button disabled={!valid} className="text-amber-200 disabled:opacity-40">{editor?"Rename":"Create"}</button>
        <button type="button" onClick={()=>edit(null)}>Cancel</button>
      </form>}
    <select aria-label="Filter by mod status" className={field} value={status} onChange={e=>setStatus(e.target.value)}>
      <option value="all">All statuses</option><option value="enabled">Enabled</option><option value="disabled">Disabled</option>
    </select>
    <select aria-label="Sort mods" className={field+" ml-auto"} value={order} onChange={e=>sortBy(e.target.value)}>
      <option value="default">{server?"Default order":"Load order"}</option>
      <option value="asc">Name A–Z</option><option value="desc">Name Z–A</option>
      <option value="enabled">Enabled first</option><option value="disabled">Disabled first</option>
      <option value="category">Category</option><option value="loader">Loader</option><option value="version">Version ↓</option>
    </select>
    {(status!=="all"||filter!=="*"||order!=="default")&&<button type="button" className="text-amber-200" onClick={()=>{setStatus("all");filterBy("*");sortBy("default");edit(null)}}>Reset view</button>}
  </div>;
  function importCategories(entries:Record<string,string>){
    const names=[...data.names],assignments={...data.assignments};
    for(const [id,name] of Object.entries(entries)){
      const prior=names.find(n=>n.toLowerCase()===name.toLowerCase());
      if(!prior)names.push(name);
      assignments[id]=prior??name;
    }
    save({names:names.sort((a,b)=>a.localeCompare(b)),assignments});
    filterBy("*");
  }
  return {shared:{data,set},toolbar,picker,organize,importCategories,category,manual:filter==="*"&&status==="all"&&order==="default"};
}

export function usePaneFilters(scope:string,lane:string,shared:SharedCategories){
  const key=scope+"."+lane;
  const filters=useModCategories(false,key,shared);
  const [query,setQuery]=usePreference<string>("filter."+key,"");
  const term=query.trim().toLowerCase();
  const tools=<div className="space-y-2">
    <input type="search" aria-label={"Filter "+lane} placeholder={"Search "+lane+" mods"} className={field+" w-full"} value={query} onChange={e=>setQuery(e.target.value)}/>
    {filters.toolbar}
  </div>;
  return {...filters,tools,manual:filters.manual&&!term,matches:(text:string)=>!term||text.toLowerCase().includes(term)};
}
