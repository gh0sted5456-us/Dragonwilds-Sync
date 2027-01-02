import type {ModSnapshotEntry, ProfileModEntry} from "../types";

// Compare relative order within each loader. Adding a mod must not mark all
// following mods as moved, and UE4SS and RuneSchema use independent lists.
export function changesSince(rows:ProfileModEntry[],before?:ModSnapshotEntry[]|null){
  const current=rows.filter(e=>e.enabled);
  const ids=new Set(current.map(e=>e.modId));
  const prior=new Map(before?.map(r=>[r.modId,r]));
  const changes:{name:string;action:string;info:string}[]=[];
  const ranks=(values:{modId:string;sortOrder:number;lane:string}[])=>{
    const counts=new Map<string,number>();
    return new Map(values.sort((a,b)=>a.sortOrder-b.sortOrder).map(row=>{
      const n=(counts.get(row.lane)??0)+1;
      counts.set(row.lane,n);
      return [row.modId,n];
    }));
  };
  const was=ranks((before??[]).filter(r=>ids.has(r.modId)));
  const now=ranks(current.filter(e=>prior.has(e.modId)).map(e=>({modId:e.modId,lane:e.modRecord.lane,sortOrder:e.sortOrder})));
  for(const row of current){
    const old=prior.get(row.modId);
    const mod=row.modRecord;
    if(!old)changes.push({name:mod.name,action:before?"Enabled now":"Selected",info:mod.version});
    else if(old.version!==mod.version||old.lane!==mod.lane||old.folderName!==mod.folderName)
      changes.push({name:mod.name,action:"Changed",info:old.version!==mod.version?old.version+" → "+mod.version:"Loader or folder changed"});
    else if(was.get(row.modId)!==now.get(row.modId)||old.isMaster!==mod.isMaster)
      changes.push({name:mod.name,action:"Order",info:old.isMaster!==mod.isMaster?"Master setting changed":"Load order changed"});
  }
  for(const old of before??[])if(!ids.has(old.modId))changes.push({name:old.name,action:"No longer enabled",info:old.version});
  return changes;
}
