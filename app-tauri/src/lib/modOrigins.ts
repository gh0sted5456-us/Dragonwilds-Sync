import type { ArchiveInspection } from "../types";
import { safeStorageGet, safeStorageRemove, safeStorageSet } from "./storage";

export type Marker=ArchiveInspection["identity"];
export type Receipt={project?:number|null;file?:number|null;version?:string;author?:string;archive?:string;name?:string};
export type DiskSource={sourceKey?:string;managedId?:string;receipt?:Receipt;identity?:Marker;project?:number|null;page?:string|null;version?:string|null};
export type Origin={repo?:string;project?:number;slug?:string;file?:number;fileName?:string;fileCategory?:string;page:string;version?:string;archive?:string;asset?:number;tag?:string};
export const sourceEvent="sync-source-changed";
export const profileKey=(id:string)=>"profile."+id;
export const diskKey=(m:DiskSource)=>m.managedId?profileKey(m.managedId):m.sourceKey;
const key=(id:string)=>"sync.source.v1."+id;
export function savedOrigin(id?:string):Origin|undefined{
  if(!id)return;
  try {
    const entry=JSON.parse(safeStorageGet(key(id))||"null");
    if(!entry || typeof entry!=="object")return;
    const clean=parsePage(entry.page);
    if(clean.slug && Number.isSafeInteger(entry.project) && entry.project<0)clean.project=entry.project;
    if(!clean.file && Number.isSafeInteger(entry.file) && entry.file>0)clean.file=entry.file;
    if(typeof entry.fileName==="string" && entry.fileName.trim())clean.fileName=entry.fileName;
    if(typeof entry.fileCategory==="string" && entry.fileCategory.trim())clean.fileCategory=entry.fileCategory;
    if(clean.repo && entry.asset && Number.isSafeInteger(entry.asset)){
      clean.asset=entry.asset;clean.tag=entry.tag;clean.archive=entry.archive;
    }
    if(typeof entry.version==="string")clean.version=entry.version;
    return clean;
  }catch{return}
}
export function saveOrigin(id:string,origin?:Origin){
  if(origin)safeStorageSet(key(id),JSON.stringify(origin));
  else safeStorageRemove(key(id));
  window.dispatchEvent(new Event(sourceEvent));
}

function validId(v:string){
  if(!/^\d+$/.test(v)||!Number.isSafeInteger(+v)||+v<=0)throw Error("Invalid project or file number.");
  return +v;
}
export function parsePage(input:string):Origin{
  const invalid=Error("Paste a public Dragonwilds Nexus Mods or CurseForge project link, or a GitHub repository link.");
  if(!/^https:\/\/[a-z0-9.]+\//i.test(input.trim())||input.includes("\\")||input.length>2048)throw invalid;
  const url=new URL(input.trim());
  const site=url.hostname.replace(/^www\./,"");
  const path=url.pathname.replace(/\/+$/,"");
  if(site==="github.com"){
    const match=/^\/([a-z0-9][a-z0-9-]{0,38})\/([a-z0-9_.-]{1,100})(?:\/(?:releases|tags|tree|blob)(?:\/.*)?)?$/i.exec(path);
    if(match){
      const name=match[2].replace(/\.git$/,"");
      if(!name||name==="."||name===".."||match[1].endsWith("-"))throw invalid;
      const repo=match[1]+"/"+name;
      return {repo,page:"https://github.com/"+repo};
    }
  }
  if(site==="nexusmods.com"){
    const match=/^\/(?:games\/)?runescapedragonwilds\/mods\/(\d+)(?:\/files(?:\/(\d+))?)?$/i.exec(path);
    if(match){
      const project=validId(match[1]);
      const value=match[2]||url.searchParams.get("file_id");
      const file=value?validId(value):undefined;
      return {project,file,page:"https://www.nexusmods.com/runescapedragonwilds/mods/"+project+(file?"?tab=files&file_id="+file:"")};
    }
  }
  if(site==="curseforge.com"){
    const match=/^\/runescape-dragonwilds\/(mods|ue4ss-mods|runeschema-mods|pak-mods)\/([a-z0-9_-]{1,200})(?:\/(?:files|download)(?:\/(\d+))?)?$/i.exec(path);
    if(match){
      const file=match[3]?validId(match[3]):undefined;
      return {slug:match[2],file,page:"https://www.curseforge.com/runescape-dragonwilds/"+match[1]+"/"+match[2]+(file?"/files/"+file:"")};
    }
  }
  throw invalid;
}
export function syncOriginAfterUpdate(
  oldKey: string | null | undefined,
  newKey: string | null | undefined,
  project?: number | null,
  file?: number | null,
  version?: string | null
) {
  const fromKey = oldKey || newKey;
  const toKey = newKey || oldKey;
  if (!fromKey || !toKey) return;
  const existing = savedOrigin(fromKey) ?? (toKey !== fromKey ? savedOrigin(toKey) : undefined);
  if (!existing) return;
  const next: Origin = { ...existing };
  if (project && existing.project === project) {
    if (file && file > 0 && (!existing.file || file >= existing.file)) {
      next.file = file;
      if (project > 0) {
        next.page = `https://www.nexusmods.com/runescapedragonwilds/mods/${project}?tab=files&file_id=${file}`;
      }
    }
    if (version && version.trim()) {
      next.version = version.trim();
    }
  } else if (!project && version && version.trim()) {
    next.version = version.trim();
  }
  if (fromKey !== toKey) {
    saveOrigin(fromKey, undefined);
  }
  saveOrigin(toKey, next);
}

export function sourceFor(m:DiskSource){
  const id=diskKey(m);
  const saved=savedOrigin(id);
  const marker=m.identity;
  const project=saved?.project??m.receipt?.project??m.project??(marker?.projectId && marker.provider ?
    (marker.provider==="curseforge"?-marker.projectId:marker.projectId):undefined);
  const receiptFile = m.receipt?.project===project && m.receipt ? m.receipt.file : undefined;
  // Never let an older manually-linked file ID override a newer installed update receipt.
  const file =
    receiptFile && (!saved?.file || receiptFile > saved.file)
      ? receiptFile
      : (saved?.file ?? receiptFile ?? marker?.fileId);
  const repo=saved?.repo||marker?.githubRepo;
  const version=m.receipt?.version||(saved?.asset && saved.version)||marker?.version||saved?.version||(!marker?.githubRepo?m.version:undefined);
  const identity=repo?{...marker,modId:marker?.modId||repo,githubRepo:repo,version,
    provider:marker?.provider??null,projectUrl:marker?.projectUrl??null,runtimeRole:marker?.runtimeRole??null,hotload:marker?.hotload??null}:marker;
  const page=saved?.repo?undefined:saved?.page||marker?.projectUrl||m.page;
  return {id,saved,project,file,fileName:saved?.fileName,fileCategory:saved?.fileCategory,identity,page,repo,version};
}
