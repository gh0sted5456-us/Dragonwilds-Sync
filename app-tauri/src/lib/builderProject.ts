export type Mapping={Source:string; Inside:string|null; Destination:string; Excludes:string[]; Priority:number; Single:boolean};
export type Requirement={Name:string;Url:string;Plugin:string;Note:string;Thumbnail?:number[]};
export type Choice={
  Id:string; Name:string; Description:string; Kind:string; Folder:string; TargetPreset:number;
  Requires:string; Group:string; Note:string; Picture:string; Maps:Mapping[]; Checks:{File:string;State:string}[];
};
export type Group={Name:string; Id:string; Mode:string};
export type Page={Name:string; Requires:string; Picture:string; Groups:Group[]};
export type Route={Name:string; Destination:string; Instructions:string};
export type Project={
  Part:string; Name:string; Author:string; Version:string; Description:string; Website:string; CurseForgeId:number;
  Mod:string; Root:string; Preset:number; UsePakLoader:boolean; Documents:string[]; Banner:string;
  Requirements:Requirement[]; Choices:Choice[]; Pages:Page[]; Launchers:Route[]; LauncherPicture:string;
  PlatformPictures:string[]; RuneText?:string[]; UE4SSText?:string[]; SyncManifestJson?:string;
};
export type Workspace={Active:number;Downloads:Project[]};
export type Detected={
  name:string;folder:string;preset:number;description:string;author:string;version:string;website:string;cf:number;
  loader:boolean;maps:Mapping[];requirements:Requirement[];
};
export type Preview={bytes:number;groups:{id:string;files:string[];count:number}[]};
export const roots=["RSDragonwilds\\Binaries\\{platform}\\ue4ss\\Mods\\RuneSchema\\mods\\{mod}","RSDragonwilds\\Binaries\\{platform}\\ue4ss\\Mods\\{mod}",""];
export const types=["RuneSchema","UE4SS","Game root"];
export const routes=["Steam / Epic · Windows","Steam · Proton","Game Pass","Server · Windows","Server · Wine"];
export const modes={SelectExactlyOne:"Exactly one",SelectAny:"Any number",SelectAtLeastOne:"At least one",SelectAtMostOne:"At most one",SelectAll:"All required"};
const id=()=>crypto.randomUUID().replaceAll("-","");

export const CORE_REQUIREMENT_PRESETS: {
  id: string;
  name: string;
  url: string;
  plugin: string;
  note: string;
  badge: string;
}[] = [
  {
    id: "runeschema",
    name: "RuneSchema",
    url: "https://www.nexusmods.com/runescapedragonwilds/mods/570",
    plugin: "",
    note: "Required schema & content loader for Dragonwilds mods.",
    badge: "Nexus #570",
  },
  {
    id: "ue4ss",
    name: "UE4SS for Dragonwilds (Steam / Epic)",
    url: "https://www.nexusmods.com/runescapedragonwilds/mods/4",
    plugin: "",
    note: "Required UE4SS runtime for Lua and RuneSchema mods.",
    badge: "Nexus #4",
  },
  {
    id: "ue4ss-gamepass",
    name: "UE4SS for Dragonwilds (Game Pass)",
    url: "https://www.nexusmods.com/runescapedragonwilds/mods/935",
    plugin: "",
    note: "Required UE4SS WinGDK runtime & signatures for Xbox Game Pass.",
    badge: "Nexus #935",
  },
  {
    id: "settingsmenu",
    name: "RSDW Settings Menu",
    url: "https://www.nexusmods.com/runescapedragonwilds/mods/939",
    plugin: "",
    note: "In-game settings UI & PakLoader support.",
    badge: "Nexus #939",
  },
];

export const EXCLUDE_PRESETS: { label: string; patterns: string[] }[] = [
  {
    label: "Logs & temp",
    patterns: ["*.log", "*.tmp", "*.bak", "Thumbs.db", ".DS_Store"],
  },
  {
    label: "Dev & Git",
    patterns: [".git/*", ".vscode/*", "*.fomodproj", "*.lnk"],
  },
  {
    label: "Backups",
    patterns: ["*.backup", "*.orig", "*_old/*", "backups/*"],
  },
];

export type TemplateId = "single" | "core-addons" | "variants" | "bundle" | "building-kit";

export const FOMOD_TEMPLATES: {
  id: TemplateId;
  name: string;
  summary: string;
  preset: number;
}[] = [
  {
    id: "single",
    name: "Single Mod",
    summary: "Clean platform-aware installer with always-installed files.",
    preset: 0,
  },
  {
    id: "core-addons",
    name: "Core + Optional Add-ons",
    summary: "Always-installed base mod plus an optional add-ons page.",
    preset: 0,
  },
  {
    id: "variants",
    name: "Variant Picker (Choose One)",
    summary: "Players pick one variant (e.g. Standard / Balanced / Hardcore).",
    preset: 0,
  },
  {
    id: "bundle",
    name: "Multi-Mod Pack",
    summary: "Bundle multiple independent mods with checkboxes so players pick what they want.",
    preset: 0,
  },
  {
    id: "building-kit",
    name: "Building Kit / Decor Pack",
    summary: "RuneSchema preset with RuneSchema requirement & optional add-on page ready.",
    preset: 0,
  },
];

export function choice(Group="",Name="Always installed"):Choice{
  return {Id:id(),Name,Group,Maps:[],Kind:"Optional",Description:"",Note:"",Checks:[],Requires:"",Picture:"",Folder:"",TargetPreset:-1};
}
export function group(Name="Options",Mode="SelectAny"):Group{return {Id:id(),Name,Mode}}
export function page(Name="Choose your mods",firstGroup?:Group):Page{
  return {Name,Groups:[firstGroup??group()],Requires:"",Picture:""};
}
export function newProject(Part="Main"):Project{
  return {Part,Name:"",Author:"",Version:"1.0",Description:"",Website:"",CurseForgeId:0,
    Root:roots[0],Preset:0,Mod:"",UsePakLoader:false,Choices:[choice()],Pages:[],Documents:[],Requirements:[],
    Banner:"",Launchers:[],LauncherPicture:"",PlatformPictures:["","","",""],SyncManifestJson:""};
}
export function blank():Workspace{return {Active:0,Downloads:[newProject()]}}
export function preset(p:Project,n:number){p.Preset=n;p.Root=roots[n]}
export function move<T>(xs:T[],i:number,j:number){if(j>=0&&j<xs.length)xs.splice(j,0,xs.splice(i,1)[0])}
export function removeChoices(p:Project,ids:string[]){
  p.Choices=p.Choices.filter(c=>!ids.includes(c.Id));
  for(const c of [...p.Pages,...p.Choices])if(ids.includes(c.Requires))c.Requires="";
}

export function applyTemplate(p:Project,templateId:TemplateId,defaultAuthor?:string){
  const keepAuthor=p.Author||defaultAuthor||"";
  const keepName=p.Name;
  const keepMod=p.Mod;
  const keepVersion=p.Version||"1.0";
  const base=newProject(p.Part||"Main");
  base.Author=keepAuthor;
  base.Name=keepName;
  base.Mod=keepMod;
  base.Version=keepVersion;
  if(templateId==="core-addons"){
    const g=group("Optional Add-ons","SelectAny");
    base.Pages=[page("Optional Add-ons",g)];
    const c1=choice(g.Id,"Add-on 1");
    c1.Description="Optional add-on installed alongside the core mod.";
    base.Choices.push(c1);
  }else if(templateId==="variants"){
    const g=group("Choose Variant","SelectExactlyOne");
    base.Pages=[page("Choose Variant",g)];
    const std=choice(g.Id,"Standard (Recommended)");
    std.Kind="Recommended";
    std.Description="Default balanced configuration.";
    const alt=choice(g.Id,"Alternate Variant");
    alt.Description="Alternate configuration — replaces Standard.";
    base.Choices.push(std,alt);
  }else if(templateId==="bundle"){
    const g=group("Included Mods","SelectAtLeastOne");
    base.Pages=[page("Select Mods to Install",g)];
    const m1=choice(g.Id,"Module 1");
    m1.Kind="Recommended";
    const m2=choice(g.Id,"Module 2");
    base.Choices.push(m1,m2);
  }else if(templateId==="building-kit"){
    preset(base,0);
    const rs=CORE_REQUIREMENT_PRESETS[0];
    base.Requirements.push({Name:rs.name,Url:rs.url,Plugin:rs.plugin,Note:rs.note});
    const g=group("Kit Components","SelectAny");
    base.Pages=[page("Optional Decorations & Add-ons",g)];
    const opt=choice(g.Id,"Bonus Pieces");
    opt.Description="Optional extra pieces for this building kit.";
    base.Choices.push(opt);
  }
  Object.assign(p,base);
}

export function duplicateChoice(p:Project,choiceId:string):Choice|null{
  const idx=p.Choices.findIndex(c=>c.Id===choiceId);
  if(idx<=0)return null;
  const src=p.Choices[idx];
  const copy:Choice={
    ...structuredClone(src),
    Id:id(),
    Name:(src.Name||"Choice")+" (Copy)",
  };
  p.Choices.splice(idx+1,0,copy);
  return copy;
}

export function duplicatePage(p:Project,pageIndex:number):number{
  const src=p.Pages[pageIndex];
  if(!src)return pageIndex;
  const idMap=new Map<string,string>();
  const newGroups:Group[]=src.Groups.map(g=>{
    const nextId=id();
    idMap.set(g.Id,nextId);
    return {Id:nextId,Name:g.Name,Mode:g.Mode};
  });
  const newPage:Page={
    Name:(src.Name||"Page")+" (Copy)",
    Requires:src.Requires,
    Picture:src.Picture,
    Groups:newGroups,
  };
  p.Pages.splice(pageIndex+1,0,newPage);
  const srcChoices=p.Choices.filter(c=>idMap.has(c.Group));
  for(const c of srcChoices){
    p.Choices.push({
      ...structuredClone(c),
      Id:id(),
      Group:idMap.get(c.Group)!,
    });
  }
  return pageIndex+1;
}

export function addChoicesToGroup(p:Project,groupId:string,mods:Detected[]):Choice[]{
  const created:Choice[]=[];
  for(const m of mods){
    if(!p.Mod&&m.folder){preset(p,m.preset);p.Mod=m.folder;}
    if(!p.Name&&m.name){p.Name=m.name;p.Version=m.version||p.Version;}
    p.Author||=m.author;
    const c=choice(groupId,m.name||m.folder||"Option");
    c.Description=m.description;
    c.Folder=m.preset===2||m.folder===p.Mod?"":m.folder;
    c.TargetPreset=m.preset===p.Preset?-1:m.preset;
    c.Maps.push(...m.maps);
    p.Choices.push(c);
    created.push(c);
    for(const req of m.requirements){
      if(!p.Requirements.some(r=>r.Name.toLowerCase()===req.Name.toLowerCase()))p.Requirements.push(req);
    }
  }
  return created;
}

export function addMods(p:Project,mods:Detected[]){
  const first=mods[0];
  const fresh=p.Choices.length===1&&!p.Choices[0].Maps.length&&!p.Pages.length;
  if(fresh){
    if(!p.Mod){preset(p,first.preset);p.Mod=first.folder}
    if(!p.Name){p.Name=first.name;p.Version=first.version||p.Version}
    p.Author||=first.author;p.Description||=first.description;p.Website||=first.website;
    p.CurseForgeId||=first.cf;p.UsePakLoader||=first.loader;
  }
  const required=fresh&&mods.length===1;
  const section=page();
  if(!required)p.Pages.push(section);
  for(const m of mods){
    const c=required?p.Choices[0]:choice(section.Groups[0].Id,m.name);
    if(!required){
      c.Description=m.description;
      c.Folder=m.preset===2||m.folder===p.Mod?"":m.folder;
      c.TargetPreset=m.preset===p.Preset?-1:m.preset;
      p.Choices.push(c);
    }
    c.Maps.push(...m.maps);
    for(const req of m.requirements)if(!p.Requirements.some(r=>r.Name.toLowerCase()===req.Name.toLowerCase()))p.Requirements.push(req);
  }
}

export function computeMappingDestination(p:Project,c:Choice,m:Mapping):string{
  const targetPreset=c.TargetPreset>=0?c.TargetPreset:p.Preset;
  const modFolder=(c.Folder||p.Mod||"<ModFolder>").trim();
  const base=(targetPreset===2?p.Root:roots[targetPreset]||p.Root)
    .replaceAll("{mod}",modFolder);
  const rel=m.Destination.trim().replace(/^[/\\]+/,"");
  if(!base)return rel||"(Game root)";
  return rel?`${base}\\${rel}`:base;
}

export type ReadinessIssue={
  level:"error"|"warn"|"ok";
  label:string;
  detail?:string;
  target:string;
};

export type ReadinessReport={
  errors:number;
  warnings:number;
  passed:number;
  totalChecks:number;
  ready:boolean;
  items:ReadinessIssue[];
};

export function analyzeProjectReadiness(p:Project):ReadinessReport{
  const items:ReadinessIssue[]=[];
  const totalMaps=p.Choices.reduce((sum,c)=>sum+c.Maps.length,0);

  if(!p.Name.trim()){
    items.push({level:"error",label:"Mod name is missing",detail:"Set the installer title in Setup.",target:"setup"});
  }else{
    items.push({level:"ok",label:`Installer named “${p.Name.trim()}”`,target:"setup"});
  }

  if(!p.Author.trim()){
    items.push({level:"warn",label:"Author is blank",detail:"Adding your author name helps Sync & Nexus identify your mod.",target:"setup"});
  }else{
    items.push({level:"ok",label:`Author: ${p.Author.trim()}`,target:"setup"});
  }

  if(p.Preset!==2&&!p.Mod.trim()){
    items.push({level:"error",label:"Runtime folder name is missing",detail:"Set the target folder under RuneSchema/mods or ue4ss/Mods.",target:"setup"});
  }else{
    items.push({level:"ok",label:p.Preset===2?"Game root install path configured":`Runtime folder: ${p.Mod.trim()}`,target:"setup"});
  }

  if(totalMaps===0){
    items.push({level:"error",label:"No files mapped yet",detail:"Drop a mod folder/archive or map files under Always installed or a choice.",target:p.Choices[0]?.Id||"setup"});
  }else{
    items.push({level:"ok",label:`${totalMaps} file source${totalMaps===1?"":"s"} mapped across ${p.Choices.filter(c=>c.Maps.length>0).length} option${p.Choices.filter(c=>c.Maps.length>0).length===1?"":"s"}`,target:p.Choices[0]?.Id||"setup"});
  }

  // Check empty pages / groups / choices without files
  p.Pages.forEach((pg,pi)=>{
    if(!pg.Groups.length){
      items.push({level:"warn",label:`Page ${pi+1} (“${pg.Name||"Untitled"}”) has no groups`,target:"page"+pi});
    }
    for(const g of pg.Groups){
      const groupChoices=p.Choices.filter(c=>c.Group===g.Id);
      if(!groupChoices.length){
        items.push({level:"warn",label:`Group “${g.Name||"Untitled"}” on page ${pi+1} has no choices`,target:"page"+pi});
      }
      for(const c of groupChoices){
        if(!c.Name.trim()){
          items.push({level:"error",label:`Untitled choice on page ${pi+1}`,target:c.Id});
        }
        if(c.Maps.length===0&&c.Kind!=="NotUsable"){
          items.push({level:"warn",label:`Choice “${c.Name||"Untitled"}” installs no files`,detail:"Map files or remove the empty choice if unintended.",target:c.Id});
        }
      }
    }
  });

  // Check requirements with blank names
  const unnamedReqs=p.Requirements.filter(r=>!r.Name.trim());
  if(unnamedReqs.length>0){
    items.push({level:"warn",label:`${unnamedReqs.length} requirement${unnamedReqs.length===1?" is":"s are"} missing a name`,target:"requirements"});
  }else if(p.Requirements.length>0){
    items.push({level:"ok",label:`${p.Requirements.length} requirement${p.Requirements.length===1?"":"s"} configured`,target:"requirements"});
  }

  // Check broken conditional references
  const validChoiceIds=new Set(p.Choices.map(c=>c.Id));
  p.Pages.forEach((pg,pi)=>{
    if(pg.Requires&&!validChoiceIds.has(pg.Requires)){
      items.push({level:"error",label:`Page ${pi+1} references a removed condition`,target:"page"+pi});
    }
  });
  for(const c of p.Choices){
    if(c.Requires&&!validChoiceIds.has(c.Requires)){
      items.push({level:"error",label:`Choice “${c.Name||"Untitled"}” references a removed condition`,target:c.Id});
    }
  }

  const errors=items.filter(i=>i.level==="error").length;
  const warnings=items.filter(i=>i.level==="warn").length;
  const passed=items.filter(i=>i.level==="ok").length;
  return {
    errors,
    warnings,
    passed,
    totalChecks:items.length,
    ready:errors===0,
    items,
  };
}
