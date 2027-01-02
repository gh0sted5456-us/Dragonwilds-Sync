import { useMemo, useState } from "react";
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { CheckCircle2, ImageIcon, Play, RotateCcw } from "lucide-react";
import { modes, type Workspace } from "../lib/builderProject";
import { RichDescription } from "./RichDescription";

type Toggle={id:number;on:boolean};
type SimOption={
  id:number;name:string;description:string;chosen:boolean;hint:string;disabled:boolean;
};
type Simulation={
  states:Record<string,string>;blocked:string;files:string[];count:number;
  pages:{name:string;problem:string;groups:{name:string;mode:keyof typeof modes;options:SimOption[]}[]}[];
};

function imgUrl(path?:string):string|null{
  const s=(path||"").trim();
  if(!s)return null;
  if(/^https?:\/\//i.test(s)||s.startsWith("data:"))return s;
  try{return convertFileSrc(s)}catch{return null}
}

export function BuilderPreview({workspace,run}:{workspace:Workspace;run:(task:string,fn:()=>Promise<void>)=>Promise<void>}){
  const [report,setReport]=useState<Simulation>();
  const [toggles,setToggles]=useState<Toggle[]>([]);
  const [step,setStep]=useState(0);
  const [focused,setFocused]=useState<SimOption|null>(null);
  const [fileQuery,setFileQuery]=useState("");

  const activeProject=workspace.Downloads[workspace.Active];
  const page=report?.pages[step];

  // Match simulated option back to Choice for artwork & author notes
  const choiceByName=useMemo(()=>{
    const map=new Map<string,{picture:string;note:string}>();
    for(const c of activeProject?.Choices??[]){
      if(c.Name)map.set(c.Name.toLowerCase(),{picture:c.Picture,note:c.Note});
    }
    return map;
  },[activeProject]);

  const pageMeta=useMemo(()=>{
    if(!page)return null;
    return activeProject?.Pages.find(pg=>pg.Name.toLowerCase()===page.name.toLowerCase())??null;
  },[activeProject,page]);

  const filteredFiles=useMemo(()=>{
    if(!report)return [];
    const q=fileQuery.trim().toLowerCase();
    if(!q)return report.files;
    return report.files.filter(f=>f.toLowerCase().includes(q));
  },[report,fileQuery]);

  function update(next:Toggle[]=[],states:Record<string,string>={},index=0){
    void run("Previewing installer",async()=>{
      const data=await invoke<Simulation>("fomod_builder",{request:{action:"studioDemo",workspace,toggles:next,states}});
      setReport(data);setToggles(next);
      const clamped=Math.max(0,Math.min(index,data.pages.length-1));
      setStep(clamped);
      const firstOpt=data.pages[clamped]?.groups[0]?.options[0]??null;
      setFocused(firstOpt);
    });
  }

  const bannerSrc=imgUrl(activeProject?.Banner);
  const previewChoice=focused??page?.groups.flatMap(g=>g.options).find(o=>o.chosen)??page?.groups[0]?.options[0]??null;
  const previewExtra=previewChoice?choiceByName.get(previewChoice.name.toLowerCase()):undefined;
  const previewPicSrc=imgUrl(previewExtra?.picture)||imgUrl(pageMeta?.Picture)||bannerSrc;

  return <section>
    <div className="line">
      <div>
        <h3>Interactive installer preview</h3>
        <p className="mt-0.5">Walk through every installer step as a player and inspect the exact output paths.</p>
      </div>
      <button type="button" className="accent" onClick={()=>update()}>
        {report?<><RotateCcw size={13}/>Restart preview</>:<><Play size={13}/>Launch simulator</>}
      </button>
    </div>

    {report&&(
      <div className="space-y-3">
        {bannerSrc&&(
          <div className="rounded-xl overflow-hidden border border-white/10 max-h-32 bg-black/40">
            <img src={bannerSrc} alt="Installer banner" className="w-full h-32 object-cover"/>
          </div>
        )}

        {/* Step progress breadcrumbs */}
        {report.pages.length>0&&(
          <div className="flex flex-wrap items-center gap-1.5">
            {report.pages.map((pg,idx)=>(
              <button
                key={idx}
                type="button"
                aria-pressed={idx===step}
                onClick={()=>{
                  setStep(idx);
                  setFocused(pg.groups[0]?.options[0]??null);
                }}
                className="!px-2.5 !py-1 text-[11px]"
              >
                <span className="opacity-70">{idx+1}.</span> {pg.name}
              </button>
            ))}
          </div>
        )}

        {Object.keys(report.states).length>0&&(
          <details>
            <summary>Simulated plugin checks · {Object.keys(report.states).length}</summary>
            <div className="grid2">
              {Object.entries(report.states).map(([key,v])=>(
                <label key={key}>{key}
                  <select value={v} onChange={e=>update([],{...report.states,[key]:e.target.value})}>
                    {["Active","Inactive","Missing"].map(s=><option key={s}>{s}</option>)}
                  </select>
                </label>
              ))}
            </div>
          </details>
        )}

        {report.blocked ? (
          <p role="alert" className="rounded-lg border border-rose-400/30 bg-rose-500/10 p-3 text-rose-200">{report.blocked}</p>
        ) : page && (
          <div className="builder-preview-grid">
            {/* Left: interactive options */}
            <div className="space-y-3 min-w-0">
              <div className="text-xs font-semibold text-amber-200">
                Step {step+1} of {report.pages.length} · {page.name}
              </div>
              {page.groups.map((g,j)=>{
                const isRadio=g.mode==="SelectExactlyOne"||g.mode==="SelectAtMostOne";
                return (
                  <div key={j} className="rounded-xl border border-white/10 bg-black/25 p-3 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <strong className="text-zinc-100">{g.name}</strong>
                      <span className="text-[10px] uppercase tracking-wider text-zinc-400">{modes[g.mode]}</span>
                    </div>
                    <div className="space-y-1.5">
                      {g.options.map(o=>(
                        <label
                          key={o.id}
                          onMouseEnter={()=>setFocused(o)}
                          onFocus={()=>setFocused(o)}
                          className={`flex items-start gap-2.5 rounded-lg border px-2.5 py-2 cursor-pointer transition-colors ${
                            o.chosen
                              ? "border-amber-400/40 bg-amber-500/10"
                              : "border-white/[0.07] bg-white/[0.02] hover:border-white/15"
                          } ${o.disabled?"opacity-55 cursor-not-allowed":""}`}
                        >
                          <input
                            type={isRadio?"radio":"checkbox"}
                            name={isRadio?`sim-group-${step}-${j}`:undefined}
                            checked={o.chosen}
                            disabled={o.disabled}
                            onChange={e=>{
                              setFocused(o);
                              update([...toggles,{id:o.id,on:e.target.checked}],report.states,step);
                            }}
                            className="mt-0.5 shrink-0"
                          />
                          <span className="min-w-0 flex-1">
                            <span className="font-medium text-zinc-100 block">{o.name}</span>
                            {o.hint&&<span className="text-[11px] text-amber-200 block mt-0.5">{o.hint}</span>}
                          </span>
                        </label>
                      ))}
                    </div>
                  </div>
                );
              })}

              {page.problem&&(
                <p role="alert" className="text-xs text-rose-300">{page.problem}</p>
              )}

              <div className="line">
                <button type="button" disabled={!step} onClick={()=>{const prev=step-1;setStep(prev);setFocused(report.pages[prev]?.groups[0]?.options[0]??null)}}>Previous</button>
                {step+1<report.pages.length ? (
                  <button type="button" className="accent" disabled={!!page.problem} onClick={()=>{const next=step+1;setStep(next);setFocused(report.pages[next]?.groups[0]?.options[0]??null)}}>Next step</button>
                ) : (
                  <span className="inline-flex items-center gap-1.5 text-emerald-300 text-xs font-medium">
                    <CheckCircle2 size={14}/>Ready to install ({report.count} files)
                  </span>
                )}
              </div>
            </div>

            {/* Right: live player description & artwork preview */}
            <aside className="rounded-xl border border-white/10 bg-black/30 p-3 space-y-2.5 flex flex-col">
              <div className="text-[10px] uppercase tracking-wider text-zinc-400">Player detail view</div>
              {previewPicSrc ? (
                <img src={previewPicSrc} alt="" className="w-full h-36 rounded-lg object-cover border border-white/10 bg-black/40"/>
              ) : (
                <div className="w-full h-28 rounded-lg border border-dashed border-white/10 bg-white/[0.02] flex flex-col items-center justify-center gap-1 text-zinc-500 text-[11px]">
                  <ImageIcon size={18}/>
                  <span>No artwork set for this choice</span>
                </div>
              )}
              {previewChoice ? (
                <div className="space-y-1.5 min-w-0">
                  <div className="font-semibold text-zinc-100">{previewChoice.name}</div>
                  <RichDescription
                    compact
                    text={previewChoice.description}
                    emptyFallback={
                      <p className="text-xs text-zinc-400">
                        No description provided for this choice.
                      </p>
                    }
                  />
                  {previewExtra?.note&&(
                    <div className="rounded-lg border border-amber-400/25 bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-200">
                      {previewExtra.note}
                    </div>
                  )}
                </div>
              ) : (
                <p className="text-zinc-500 text-xs">Hover or select an option to preview its artwork and description.</p>
              )}
            </aside>
          </div>
        )}

        <details open={!!page&&!page.problem&&step+1===report.pages.length}>
          <summary>Output files installed · {report.count}</summary>
          <div className="space-y-2">
            {report.files.length>8&&(
              <div className="relative">
                <input
                  aria-label="Filter output files"
                  placeholder="Filter destination paths…"
                  value={fileQuery}
                  onChange={e=>setFileQuery(e.target.value)}
                />
              </div>
            )}
            <pre className="overflow-auto max-h-56 text-[11px] font-mono text-zinc-300 bg-black/30 rounded-lg p-2.5 border border-white/[0.07]">
              {filteredFiles.length ? filteredFiles.join("\n") : (fileQuery ? "No paths match your filter." : "No files selected.")}
            </pre>
            {report.count>report.files.length&&<p className="text-[11px] text-zinc-400">Showing the first {report.files.length} of {report.count} paths.</p>}
          </div>
        </details>
      </div>
    )}
  </section>;
}
