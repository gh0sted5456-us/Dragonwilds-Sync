import { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Check, Download, ImagePlus, Link2, Search, Sparkles } from "lucide-react";
import { api } from "../lib/tauri";
import { parseRequirementReference } from "../lib/syncManifest";
import { ProviderBadge } from "./ProviderBadge";
import type { Project } from "../lib/builderProject";
import type { AuthorNexusMod, NexusModCard } from "../types";

type Hit={
  source:"Nexus"|"CurseForge"|"GitHub";
  name:string;
  author:string;
  version:string;
  link:string;
  id:number;
  summary:string;
  thumbnail:string;
  offline:boolean;
  downloads?:number;
};
type Props={p:Project; edit:(fn:(p:Project)=>void)=>void; run:(label:string,job:()=>Promise<void>)=>Promise<void>; finish:(status:string)=>void};
const fields={Name:"Mod name",Author:"Authors",Version:"Version",Description:"Description",Website:"Project website"};
type Field=keyof typeof fields;
const keys=Object.keys(fields) as Field[];
const providerOf=(link:string)=>/github\.com\//i.test(link)?"github":/curseforge\.com\//i.test(link)?"curseforge":"all";
function values(h:Hit){return {Name:h.name,Author:h.author,Version:h.version,Description:h.summary,Website:h.link}}

function formatDl(n?:number){
  if(!n||n<=0)return null;
  if(n>=1_000_000)return (n/1_000_000).toFixed(1)+"M";
  if(n>=1_000)return (n/1_000).toFixed(1)+"K";
  return String(n);
}

export function BuilderMetadata({p,edit,run,finish}:Props){
  const [provider,setProvider]=useState<string>(p.Website?providerOf(p.Website):"all");
  const [domain,setDomain]=useState("runescapedragonwilds");
  const [term,setTerm]=useState(p.Website||p.Name);
  const [hits,setHits]=useState<Hit[]>();
  const [index,setIndex]=useState(0);
  const [picked,setPicked]=useState<Field[]>([]);
  const [art,setArt]=useState("");
  const [target,setTarget]=useState(-1);
  const hit=hits?.[index];
  const info=hit&&values(hit);

  function pick(list:Hit[],n:number){
    const h=list[n];
    setIndex(n);setArt("");setTarget(-1);
    if(!h)return;
    const incoming=values(h);
    setPicked(keys.filter(k=>{
      if(k==="Website")return !!incoming.Website&&(incoming.Website!==p.Website||
        (h.source==="CurseForge"&&h.id>0&&h.id!==p.CurseForgeId));
      if(h.offline||!incoming[k]||incoming[k]===p[k])return false;
      return !p[k]?.trim()||(k==="Version"&&p.Version==="1.0");
    }));
  }

  function loadMyNexusMods(){
    void run("Loading your Nexus mods & drafts",async()=>{
      const list:AuthorNexusMod[]=await api.authorListNexusMods(true);
      const rows:Hit[]=list
        .filter(m=>m.modId>0)
        .map(m=>({
          source:"Nexus",
          name:m.name,
          author:"You",
          version:"",
          link:m.pageUrl||`https://www.nexusmods.com/${m.gameDomain||domain}/mods/${m.modId}`,
          id:m.modId,
          summary:m.status.toLowerCase()!=="published"?`Unpublished Draft · NX #${m.modId}`:`Published · NX #${m.modId}`,
          thumbnail:m.thumbnailUrl||"",
          offline:false,
          downloads:m.downloads,
        }));
      setHits(rows);pick(rows,0);
    });
  }

  function search(offline=false,query=term){
    const q=query.trim();
    if(!q)return;
    void run("Searching mod catalogs",async()=>{
      setHits(undefined);
      let rows:Hit[]=[];
      const parsedRef=parseRequirementReference(q,domain);
      if(parsedRef?.provider==="nexus"&&parsedRef.nexusModId){
        // Check author's own Nexus mods/drafts first so unpublished draft mod numbers resolve cleanly!
        try{
          const own=await api.authorListNexusMods(true);
          const match=own.find(m=>m.modId===parsedRef.nexusModId);
          if(match){
            rows=[{
              source:"Nexus",
              name:match.name,
              author:"You",
              version:"",
              link:parsedRef.url,
              id:match.modId,
              summary:match.status.toLowerCase()!=="published"?`Unpublished Draft · NX #${match.modId}`:`Published · NX #${match.modId}`,
              thumbnail:match.thumbnailUrl||"",
              offline:false,
              downloads:match.downloads,
            }];
            setHits(rows);pick(rows,0);
            return;
          }
        }catch{
          // fall through to public lookup or offline draft link
        }
        if(offline){
          rows=[{
            source:"Nexus",
            name:`Nexus Mod #${parsedRef.nexusModId}`,
            author:"",
            version:"",
            link:parsedRef.url,
            id:parsedRef.nexusModId,
            summary:`Direct link to Nexus Mod #${parsedRef.nexusModId} (works for unpublished drafts).`,
            thumbnail:"",
            offline:true,
          }];
          setHits(rows);pick(rows,0);
          return;
        }
      }
      const isUrl=/^https?:\/\//i.test(q);
      if(!offline&&!isUrl&&(provider==="all"||provider==="nexus"||provider==="curseforge")){
        const filter=provider==="nexus"?"nexus":provider==="curseforge"?"curseforge":"all";
        const cards:NexusModCard[]=await api.searchNexusMods(q,"","downloads",1,filter);
        rows=cards.slice(0,20).map(c=>{
          const isCf=c.modId<0||(c.sources.includes("curseforge")&&!c.sources.includes("nexus"));
          const cfId=c.curseforgeModId??(c.modId<0?Math.abs(c.modId):0);
          return {
            source:isCf?"CurseForge":"Nexus",
            name:c.name,
            author:c.author,
            version:c.version||"",
            link:(isCf?c.curseforgeUrl||c.pageUrl:c.pageUrl)||(c.modId>0?`https://www.nexusmods.com/runescapedragonwilds/mods/${c.modId}`:""),
            id:isCf?cfId:c.modId,
            summary:(c.summary||"").replace(/<[^>]*>/g," ").trim(),
            thumbnail:c.pictureUrl||"",
            offline:false,
            downloads:c.downloads,
          };
        });
      }else{
        const studioProv=isUrl
          ? (/github\.com\//i.test(q)?"github":/curseforge\.com\//i.test(q)?"curseforge":"nexus")
          : (provider==="all"?"nexus":provider);
        try{
          rows=await invoke<Hit[]>("fomod_builder",{request:{action:"studioSearch",provider:studioProv,domain,term:q,offline}});
        }catch(e){
          if(!offline&&isUrl&&!String(e).includes("cancelled"))throw String(e)+" Use link offline to keep the project URL and enter details manually.";
          throw e;
        }
      }
      setHits(rows);pick(rows,0);
    });
  }

  function apply(){
    if(!hit||!info)return;
    edit(d=>{
      for(const field of picked)d[field]=info[field];
      if(picked.includes("Website"))d.CurseForgeId=hit.source==="CurseForge"?hit.id||(p.Website===hit.link?p.CurseForgeId:0):0;
    });
    finish("Metadata applied to "+p.Part+". Save to keep changes.");
  }

  function requirement(){
    if(!hit)return;
    void run("Adding requirement",async()=>{
      const row=p.Requirements[target];
      const name=hit.offline&&row?.Name?row.Name:hit.name;
      if(p.Requirements.some((r,i)=>i!==target&&(r.Name.toLowerCase()===name.toLowerCase()||r.Url===hit.link)))
        throw Error("Already listed. Select the existing requirement to update it.");
      let thumbBytes:number[]|undefined=row?.Thumbnail;
      if(art){
        thumbBytes=Array.from(atob(art),c=>c.charCodeAt(0));
      }else if(hit.thumbnail&&!hit.offline){
        try{
          const b64=await invoke<string>("fomod_builder",{request:{action:"studioThumbnail",provider:hit.source,term:hit.thumbnail}});
          if(b64)thumbBytes=Array.from(atob(b64),c=>c.charCodeAt(0));
        }catch{
          // thumbnail optional
        }
      }
      const entry={...row,Plugin:row?.Plugin??"",Note:row?.Note??"",Name:name,Url:hit.link,...(thumbBytes?{Thumbnail:thumbBytes}:{})};
      edit(d=>{if(target<0)d.Requirements.push(entry);else d.Requirements[target]=entry});
      finish("Requirements updated. Save to keep changes.");
    });
  }

  return <>
    <section>
      <h3>Find mod metadata</h3>
      <p>Search Nexus Mods, CurseForge, and GitHub by mod name, or paste any direct mod or repository URL to auto-fill installer details.</p>
      <div className="catalog-query">
        <select aria-label="Metadata source" value={provider} onChange={e=>{setProvider(e.target.value);setHits(undefined)}}>
          <option value="all">Nexus &amp; CurseForge</option>
          <option value="nexus">Nexus Mods</option>
          <option value="curseforge">CurseForge</option>
          <option value="github">GitHub</option>
        </select>
        <input aria-label="Project link or search" placeholder="Mod name or project URL…" value={term}
          onChange={e=>{setTerm(e.target.value);setHits(undefined);if(/^https?:\/\//i.test(e.target.value))setProvider(providerOf(e.target.value))}}
          onKeyDown={e=>{if(e.key==="Enter"&&term.trim()){e.preventDefault();search()}}}/>
        <button type="button" className="accent" disabled={!term.trim()} onClick={()=>search()}><Search size={14}/>Search</button>
      </div>
      <div className="flex flex-wrap gap-2 items-center">
        <button type="button" onClick={loadMyNexusMods}><Sparkles size={14}/>My Nexus Mods &amp; Drafts</button>
        <button type="button" disabled={!term.trim()} onClick={()=>search(true)}><Link2 size={14}/>Use link / Mod # offline</button>
        <span className="text-zinc-400">Supports published mods AND unpublished Nexus drafts by mod # (e.g. 1078).</span>
      </div>
      {provider==="nexus"&&<details><summary>Nexus game domain</summary><input aria-label="Nexus game domain" value={domain} onChange={e=>setDomain(e.target.value)}/></details>}
    </section>

    {hits&&!hits.length&&<section><p>No results found. Try a different mod name, switch provider, or paste a direct URL.</p></section>}

    {hits&&hits.length>1&&(
      <section>
        <h3>Matching mods · {hits.length}</h3>
        <div className="grid sm:grid-cols-2 gap-2 max-h-60 overflow-y-auto pr-1">
          {hits.map((row,i)=>{
            const active=i===index;
            const dl=formatDl(row.downloads);
            return (
              <button
                key={i}
                type="button"
                aria-pressed={active}
                onClick={()=>pick(hits,i)}
                className="!justify-start !p-2 text-left"
              >
                {row.thumbnail&&(
                  <img src={row.thumbnail} alt="" className="w-11 h-8 rounded object-cover shrink-0 border border-white/10"/>
                )}
                <div className="min-w-0 flex-1">
                  <div className="font-medium text-zinc-100 truncate">{row.name}</div>
                  <div className="flex items-center gap-1.5 text-[10px] text-zinc-400 mt-0.5">
                    <span className="truncate">{row.author}</span>
                    {dl&&<span className="inline-flex items-center gap-0.5 shrink-0"><Download size={9}/>{dl}</span>}
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      </section>
    )}

    {hit&&info&&<section>
      <div className="flex items-center gap-3">
        {hit.thumbnail&&(
          <img src={hit.thumbnail} alt="" className="w-16 h-11 rounded-lg object-cover border border-white/15 shrink-0"/>
        )}
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 flex-wrap">
            {hit.source==="GitHub"?<strong>GitHub</strong>:<ProviderBadge provider={hit.source==="Nexus"?"nexus":"curseforge"}/>}
            <span className="text-zinc-400">{hit.offline?"Offline link":hits!.length+" result"+(hits!.length===1?"":"s")}</span>
          </div>
          <h3 className="mt-1">{hit.name}</h3>
        </div>
      </div>
      {hit.source==="GitHub"&&!hit.version&&!hit.offline&&<button type="button" onClick={()=>{setTerm(hit.link);search(false,hit.link)}}>Look up latest release</button>}
      <p>Check the fields to apply to {p.Part}. Unchecked fields keep your edits.</p>
      {keys.map(k=>info[k]&&<label className="meta-field" key={k}>
        <input type="checkbox" checked={picked.includes(k)} disabled={p[k]===info[k]&&!(k==="Website"&&hit.source==="CurseForge"&&hit.id&&hit.id!==p.CurseForgeId)} onChange={e=>setPicked(e.target.checked?[...picked,k]:picked.filter(v=>v!==k))}/>
        <span>{fields[k]}</span>
        <span className="break-all">{info[k]}{p[k]&&p[k]!==info[k]&&<span className="block text-zinc-400 mt-1">Current · {p[k]}</span>}</span>
      </label>)}
      <button type="button" className="accent" disabled={!picked.length} onClick={apply}><Check size={14}/>Apply selected fields</button>
    </section>}

    {hit&&<section>
      <h3>Or add as a requirement</h3>
      <p>Keep your project details and attach this mod as a dependency (thumbnail embeds automatically).</p>
      <select aria-label="Requirement destination" value={target} onChange={e=>setTarget(+e.target.value)}>
        <option value={-1}>New requirement</option>
        {p.Requirements.map((r,i)=><option key={i} value={i}>Update · {r.Name||"Untitled"}</option>)}
      </select>
      <div className="flex gap-2 items-center flex-wrap">
        {art&&<img className="max-w-24 max-h-16 rounded" alt="Requirement thumbnail" src={"data:image/png;base64,"+art}/>}
        {hit.thumbnail&&<button type="button" onClick={()=>art?setArt(""):void run("Reading thumbnail",async()=>{
          setArt(await invoke<string>("fomod_builder",{request:{action:"studioThumbnail",provider:hit.source,term:hit.thumbnail}}));
        })}><ImagePlus size={14}/>{art?"Omit thumbnail":"Preview thumbnail"}</button>}
        <button type="button" className="accent" onClick={requirement}>{target<0?"Add requirement":"Update requirement"}</button>
      </div>
    </section>}
  </>
}
