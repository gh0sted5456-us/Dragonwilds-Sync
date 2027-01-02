import { test } from "node:test";
import assert from "node:assert/strict";
import { findUpdate, formatModTimestamp, formatUpdateTimeDelta, matchArchive, archiveSource } from "../src/lib/modUpdates.ts";

const old = {id:"staged", name:"Map Compass",folderName:"Compass",archiveName:"Map Compass-73-1-2-1711111111.zip",tags:[],version:"1.2"};
const source={project:73,file:42};
const file=(fileId,version,categoryName="MAIN",name="Map Compass "+version)=>({fileId,version,categoryName,name,fileName:""});
const previous=file(42,"1.2","ARCHIVED");
const latest=file(61,"1.10");
const list=(...files)=>({files,url:"https://www.nexusmods.com/runescapedragonwilds/mods/73"});
const catalog=list(previous,latest,file(72,"3.0","OPTIONAL","Map Compass - French"),file(80,"10","OLD_VERSION"));

test("compare actual release versions, skip old and optional files and deep link to the exact file",()=>{
  const next=findUpdate(old,source,catalog);
  assert.equal(next.file.fileId,61);
  assert.equal(next.url,list().url+"?tab=files&file_id=61");
  assert.equal(findUpdate(old,{...source,file:61},catalog),undefined);
  assert.equal(findUpdate({...old,archiveName:null,version:"1.10.0"},{...source,file:null},catalog),undefined);
  assert.equal(findUpdate({...old,archiveName:"Map Compass-73-1-10-1711111111.zip",version:"1.0.0"},{...source,file:null},catalog),undefined);
  assert.equal(findUpdate(old,source,list(previous,file(70,"1.1"))),undefined);
  assert.equal(findUpdate(old,source,list(previous,file(70,"v1.2.0"))),undefined);
  assert.equal(findUpdate(old,source,list(previous,file(70,"2.0-beta"))),undefined);
});

test("archived file metadata wins over the project version saved by older clients",()=>{
  assert.equal(findUpdate({...old,version:"1.10"},source,catalog).file.fileId,61);
  assert.equal(findUpdate(old,source,list(previous,file(30,"9.0"))),undefined);
});

test("keep optional downloads, game builds and server variants separate",()=>{
  const opt=file(42,"1.2","ARCHIVED","Compass - Spanish");
  assert.equal(findUpdate(old,source,list(opt,latest)),undefined);
  assert.equal(findUpdate({...old,tags:["WinGDK"]},source,list(previous,file(52,"2.0","MAIN","Map Compass Win64"))),undefined);
  assert.equal(findUpdate(old,{project:73,file:null},list(file(90,"2.0","MAIN","Dedicated Server"))),undefined);
  assert.equal(findUpdate(old,source,list(opt,latest,file(63,"2","OPTIONAL","Compass - Spanish"))).file.fileId,63);
});

test("CurseForge file IDs remain separate and identify same-day uploads",()=>{
  const cf=file(45,"2026-12-20","CURSEFORGE","Map Compass 2.2");
  const update=findUpdate(old,{project:-91,file:44},{url:"https://www.curseforge.com/runescape-dragonwilds/mods/compass/",files:[cf]});
  assert.equal(update.url,"https://www.curseforge.com/runescape-dragonwilds/mods/compass/download/45");
  assert.equal(archiveSource({identity:{provider:"curseforge",projectId:91,fileId:45}}).project,-91);
  assert.equal(findUpdate(old,{project:-91,file:45},list(cf)),undefined);
});

test("manual, NXM and launcher downloads associate only with the matching update",()=>{
  const update=findUpdate(old,source,catalog);
  const report={archiveName:"Map Compass-73-1-10-1744444444.zip",nexusModId:73};
  assert.equal(matchArchive(report,[update],"staged"),update);
  assert.equal(matchArchive(report,[update]),update);
  assert.equal(matchArchive({...report,archiveName:"Optional-73-1-10-1744444444.zip"},[update]),undefined);
  assert.equal(matchArchive({...report,archiveName:old.archiveName},[update],"staged"),undefined);
  assert.equal(matchArchive({...report,nexusFileId:50},[update],"staged"),undefined);
  assert.equal(matchArchive({...report,downloadSource:{project:-73,file:61}},[update],"staged"),undefined);
  assert.equal(matchArchive({...report,nexusFileId:61},[update]),update);
  assert.equal(matchArchive({...report,nexusFileId:61},[update,update]),undefined);
});

test("never shows an update when the installed mod has a higher version number",()=>{
  // Installed v2.0.0 is strictly newer than online v1.10 even with a higher fileId
  assert.equal(findUpdate({...old,version:"2.0.0"},source,catalog),undefined);
  // Installed dev build 0.2.0-dev.3 is strictly newer than online 0.1.9
  const devMod={...old,name:"Stained Glass",folderName:"StainedGlass",archiveName:null,version:"0.2.0-dev.3"};
  const nexusCat=list(file(10,"0.1.0","ARCHIVED","Stained Glass 0.1.0"),file(20,"0.1.9","MAIN","Stained Glass 0.1.9"));
  assert.equal(findUpdate(devMod,{project:73,file:10},nexusCat),undefined);
  // CurseForge: installed v2.5.0 must not show update for online v2.2
  const cfOld=file(45,"2026-12-20","CURSEFORGE","Map Compass 2.2");
  assert.equal(
    findUpdate({...old,version:"2.5.0"},{project:-91,file:44},{url:"https://www.curseforge.com/runescape-dragonwilds/mods/compass/",files:[cfOld]}),
    undefined
  );
});

test("formats installed and available update timestamps and computes relative time deltas", () => {
  const formatted = formatModTimestamp("2027-01-01T14:30:00Z");
  assert.ok(formatted.length > 6, "ISO timestamp should format cleanly");
  assert.equal(formatModTimestamp(null), "");
  assert.equal(formatModTimestamp("not-a-date"), "");

  assert.equal(
    formatUpdateTimeDelta("2026-12-29T12:00:00Z", "2027-01-01T12:00:00Z"),
    "3d newer"
  );
  assert.equal(
    formatUpdateTimeDelta("2027-01-01T10:00:00Z", "2027-01-01T15:00:00Z"),
    "5h newer"
  );
  assert.equal(
    formatUpdateTimeDelta("2027-01-01T12:00:00Z", "2027-01-01T12:02:00Z"),
    "Same time"
  );
  assert.equal(
    formatUpdateTimeDelta("2027-01-02T12:00:00Z", "2027-01-01T12:00:00Z"),
    "24h older"
  );
});
