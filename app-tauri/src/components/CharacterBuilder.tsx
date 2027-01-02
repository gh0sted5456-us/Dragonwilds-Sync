import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open, save } from "@tauri-apps/plugin-dialog";
import { useItemMenu } from "./ItemMenu";
import { SaveButton } from "./SaveButton";
import { Check, Copy, RotateCcw, FolderOpen, Plus, X } from "lucide-react";
import type { DiscoveredSaveFile } from "../types";

import { RecordIcons } from "./RecordIcons";
import { CharacterRecords, labels, type Choices, type Catalog, type Item, type Row } from "./CharacterRecords";

type Preview={fingerprint:string;version:number;template:string;name:string;skipped:number;partial:boolean;rows:Row[];output?:string};
const input="w-full min-w-0 rounded-md border border-white/10 bg-zinc-950/70 px-3 py-2 text-zinc-200 focus:border-amber-300/40";
const btn="inline-flex gap-2 items-center justify-center border border-white/10 rounded-lg bg-white/[0.025] hover:bg-white/[0.06] text-zinc-200 px-3 py-2 font-medium disabled:opacity-40";
const panel="rounded-xl border border-white/[0.09] bg-zinc-950/45 p-4 space-y-3 min-w-0";
const fileName=(s:string)=>s.split(/[\\/]/).pop()||s;
const change=(keys:string[],key:string)=>keys.includes(key)?keys.filter(k=>k!==key):[...keys,key];
export function CharacterBuilder({saves,drop}:{saves:DiscoveredSaveFile[];drop?:{path:string}}){
  const itemMenu = useItemMenu();
  const [template,setTemplate]=useState("");
  const [donor,setDonor]=useState(drop?.path??"");
  const [body,setBody]=useState("");
  const [name,setName]=useState("");
  const [vanilla,setVanilla]=useState(true);
  const [recover,setRecover]=useState(Object.keys(labels));
  const [unlock,setUnlock]=useState<string[]>([]);
  const [items,setItems]=useState<Item[]>([]);
  const [choices,setChoices]=useState<Choices>({});
  const [icons,setIcons]=useState(false);
  const [picker,setPicker]=useState("");
  const [catalog,setCatalog]=useState<Catalog>();
  const [catalogError,setCatalogError]=useState("");
  useEffect(()=>{invoke<Catalog>("character_records").then(setCatalog).catch(e=>setCatalogError(String(e)))},[]);
  const [result,setResult]=useState<Preview>();
  const [error,setError]=useState("");
  const [saved,setSaved]=useState("");
  const [busy,setBusy]=useState(false);
  const options=JSON.stringify({template,donor:donor||null,body,name,vanilla,recover,unlock,items,choices});
  useEffect(()=>{if(drop)setDonor(drop.path)},[drop]);
  useEffect(()=>{
    let live=true;setError("");setSaved("");
    if(!template){setResult(undefined);setBusy(false);return}
    setBusy(true);
    const timer=setTimeout(()=>{
      invoke<Preview>("build_character",{options:JSON.parse(options)}).then(data=>{if(live)setResult(data)})
        .catch(e=>{if(live){setError(String(e));setResult(undefined)}}).finally(()=>{if(live)setBusy(false)});
    },260);
    return ()=>{live=false;clearTimeout(timer)};
  },[options,template]);
  async function browse(old:boolean){
    try{
      const path=await open({multiple:false,title:old?"Recover progress from an old character":"Select a healthy local character"});
      if(typeof path==="string"){if(old)setDonor(path);else setTemplate(path)}
    }catch(e){setError(String(e))}
  }
  async function exportCopy(){
    if(!result||busy)return;
    setBusy(true);setError("");
    try{
      const output=await save({title:"Export a new character file",defaultPath:"Character-"+Date.now()+".json",filters:[{name:"Character save",extensions:["json","sav"]}]});
      if(!output)return;
      await invoke("build_character",{options:{...JSON.parse(options),expected:result.fingerprint,output}});
      setSaved("Verified new file · "+output);
    }catch(e){setError(String(e))}finally{setBusy(false)}
  }
  function toggleAll(key:string) {
    setChoices({...choices,[key]:[]});
    setUnlock(change(unlock,key));
  }
  const all=result?.rows.filter(r=>r.catalog>0&&r.key!=="Quests").map(r=>r.key)??[];
  const allOn=all.length>0&&all.every(k=>unlock.includes(k));
  function source(old:boolean){
    const value=old?donor:template;
    return <div className="space-y-1.5">
      <label htmlFor={old?"donor":"template"}>{old?"Recover from an old save · optional":"Healthy character template"}</label>
      <div className="flex gap-2">
        <select id={old?"donor":"template"} className={input} value={value} onChange={e=>(old?setDonor:setTemplate)(e.target.value)}>
          <option value="">{old?"None":"Select a local character"}</option>
          {value&&!saves.some(s=>s.path===value)&&<option value={value}>{fileName(value)}</option>}
          {[...saves].sort((a,b)=>Number(b.path.endsWith(".json"))-Number(a.path.endsWith(".json"))).map(s=><option key={s.path} value={s.path}>{s.name} · {s.sourceLabel}</option>)}
        </select>
        <button type="button" aria-label={old?"Browse old save":"Browse template"} className={btn} onClick={()=>browse(old)}><FolderOpen size={14}/></button>
      </div>
    </div>
  }
  return <div data-character-builder className="space-y-4 text-xs text-zinc-400">
    <div className="sticky top-0 z-10 flex flex-wrap justify-between gap-3 items-center rounded-xl border border-white/10 bg-[#121318]/95 p-3 backdrop-blur">
      <div className="min-w-[14rem] flex-1"><h2 className="text-zinc-100 font-semibold text-base">Character builder <span className="ml-1.5 align-middle rounded border border-amber-300/20 text-amber-200/90 px-2 py-0.5 font-normal text-[10px]">Experimental</span></h2>
        <p className="mt-1">Save a new character with its own ID. The original stays in place.</p></div>
      <SaveButton disabled={busy||!result} onClick={exportCopy}>Save new character</SaveButton>
    </div>
    {picker&&result&&catalog&&<CharacterRecords icons={icons} initial={picker} catalog={catalog} rows={result.rows} choices={choices} items={items} unlock={unlock}
      close={()=>setPicker("")} apply={(records,bag,bulk)=>{setChoices(records);setItems(bag);setUnlock(bulk);setPicker("")}}/>}
    {catalogError&&<p role="alert">{catalogError}</p>}
    {(error||saved)&&<div role="status" className={"break-all rounded-lg px-3 py-2 bg-white/5 "+(error?"text-rose-200":"text-emerald-200")}>{error||saved}</div>}
    <div className="grid gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
      <div className="space-y-4 min-w-0">
        <div className={panel}>
          <h3 className="text-sm font-medium text-zinc-200">Identity</h3>
          {source(false)}
          <label className="block space-y-1.5"><span>Character name</span><input className={input} maxLength={48} value={name} onChange={e=>setName(e.target.value)} placeholder={result?.template||"Keep template name"}/></label>
          <label className="block space-y-1.5"><span>Gender / body type</span>
            <select className={input} value={body} onChange={e=>setBody(e.target.value)}><option value="">Keep template appearance</option><option value="female">Female · default face</option><option value="male">Male · default face</option></select>
          </label>
          <label className="flex gap-2 items-center text-zinc-300"><input type="checkbox" className="accent-amber-300" checked={vanilla} onChange={e=>setVanilla(e.target.checked)}/>Keep verified vanilla content only</label>
          <p className="leading-relaxed">Unrecognized IDs can include newer game content. Review the counts before exporting.</p>
        </div>
        <div className={panel}>
          <RecordIcons ready={setIcons}/>
        </div>
        <div className={panel}>
          <h3 className="text-sm font-medium text-zinc-200">Recovery</h3>
          {source(true)}
          <p className="leading-relaxed">Drop an old save here to recover intact sections. Only recognized IDs transfer. Occupied inventory slots are kept.</p>
          {result?.partial&&<p className="text-amber-200">Partial recovery · only intact sections could be read.</p>}
          {result&&donor&&<p>{result.skipped} unsupported or conflicting entries skipped.</p>}
        </div>
      </div>
      <div className="space-y-4 min-w-0">
        <div className={panel}>
          <div className="flex items-center justify-between gap-2"><h3 className="text-sm font-medium text-zinc-200">Progress</h3>
            {result&&<button className={btn} title="Applies to all categories except quests and inventory" onClick={()=>{setChoices(choices.Quests?{Quests:choices.Quests}:{});setUnlock(allOn?[]:all)}}>{allOn?"Clear unlocks":"Unlock catalog"}</button>}</div>
          {result?<><table className="w-full text-left"><thead className="text-zinc-500"><tr><th className="font-normal py-2">Category</th><th className="font-normal">Recover</th><th className="font-normal">Unlock all</th><th className="text-right font-normal">Final</th></tr></thead>
          <tbody>{result.rows.map(r=><tr key={r.key} {...itemMenu(labels[r.key], [
            {label:"Browse records",icon:Plus,disabled:!catalog||busy,run:()=>setPicker(r.key)},
            !!r.available && {label:recover.includes(r.key)?"Skip recovery":"Recover from old save",icon:RotateCcw,disabled:busy,run:()=>setRecover(change(recover,r.key))},
            !!r.catalog && r.key!=="Quests" && {label:unlock.includes(r.key)?"Clear unlock all":"Unlock all in category",icon:Check,disabled:busy,run:()=>toggleAll(r.key)},
          ])} className="border-t border-white/[0.06]">
            <td className="text-zinc-200"><button className="inline-flex gap-1.5 items-center py-3 hover:text-amber-100" disabled={!catalog||busy} onClick={()=>setPicker(r.key)} data-open-records={r.key}>{labels[r.key]} <Plus size={12} className="text-zinc-500"/></button></td>
            <td>{r.available?<label><input aria-label={"Recover "+labels[r.key]} className="accent-amber-300 mr-1" type="checkbox" checked={recover.includes(r.key)} onChange={()=>setRecover(change(recover,r.key))}/>{r.available}</label>:"—"}</td>
            <td>{r.catalog&&r.key!=="Quests"?<label><input aria-label={"Unlock all "+labels[r.key]} className="accent-amber-300 mr-1" type="checkbox" checked={unlock.includes(r.key)} onChange={()=>toggleAll(r.key)}/>{r.catalog}</label>:"—"}</td>
            <td className="text-right tabular-nums">{r.total}{r.added>0&&<span className="text-emerald-300/80 ml-1">(+{r.added})</span>}{r.updated>0&&<span className="text-amber-100 ml-1">{r.updated} changed</span>}</td>
          </tr>)}</tbody></table>
          <div className="flex items-center gap-3">
            <button className={btn+" shrink-0"} disabled={!catalog||busy} onClick={()=>setPicker("RecipesUnlocked")}>Browse records</button>
            <p className="leading-relaxed">Select a category to add individual records. Bulk unlocks skip quests and inventory.</p>
          </div></>:<p className="py-6 leading-relaxed">{busy?"Reading template…":"Choose a template to preview unlocks and recoverable progress."}</p>}
        </div>
        <div className={panel}>
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-medium text-zinc-200">Inventory additions</h3>
            <button className={btn} disabled={!result||!catalog||busy} onClick={()=>setPicker("Inventory")}><Plus size={13}/>Add items</button>
          </div>
          {items.length===0&&<p>Choose items by name and stack size. Discovering an item alone leaves inventory unchanged.</p>}
          {items.map((item,i)=><div className="flex justify-between" key={i} {...itemMenu(item.id, [
            {label:"Copy item ID",icon:Copy,run:async()=>{try{await navigator.clipboard.writeText(item.id)}catch(e){setError(String(e))}}},
            {label:"Remove from build",icon:X,disabled:busy,run:()=>setItems(items.filter((_,idx)=>idx!==i))},
          ])}><span>{catalog?.groups.Item.find(e=>e.id===item.id)?.name||item.id} × {item.count}</span><button aria-label="Remove item" onClick={()=>setItems(items.filter((_,idx)=>idx!==i))}><X size={14}/></button></div>)}
        </div>
      </div>
    </div>
  </div>
}
