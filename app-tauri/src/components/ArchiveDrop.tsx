import { Upload } from "lucide-react";

export function ArchiveDrop({browse,disabled,server}:{server?:string;browse:()=>void;disabled?:boolean}){
  return (
    <button type="button" onClick={()=>browse()} disabled={disabled}
      className="archive-drop w-full rounded-xl border border-dashed border-white/20 hover:border-amber-200/50 bg-white/[0.025] hover:bg-amber-200/[0.04] px-4 py-3 transition-colors flex items-center justify-center gap-3 text-left disabled:opacity-50">
      <Upload size={19} className="text-amber-200 shrink-0" aria-hidden="true"/>
      <span>
        <span className="block text-sm font-medium text-zinc-200">Drop a mod {server?"for "+server:"here"} or <span className="text-amber-200">browse files</span></span>
        <span className="block text-xs text-zinc-400 mt-0.5">ZIP, 7z or RAR · Review matches before installing or updating.</span>
      </span>
    </button>
  );
}
