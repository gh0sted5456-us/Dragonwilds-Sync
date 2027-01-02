// Render the real views in isolation. No game files, provider calls or launcher state.
const {chromium}=require(process.env.PLAYWRIGHT_MODULE);
const assert=require("node:assert/strict");
const fs=require("node:fs");
const bundle=require("esbuild").buildSync({write:false,bundle:true,jsx:"automatic",define:{"process.env.NODE_ENV":'"production"'},stdin:{resolveDir:process.cwd(),loader:"tsx",contents:`
import {createRoot} from "react-dom/client";
import {SavesBackupsView} from "./src/views/SavesBackupsView";
import {SaveImportDialog} from "./src/components/SaveImportDialog";
import {HomeView} from "./src/views/HomeView";
import {usePresence,usePresenceFocus} from "./src/lib/presence";
import {DiscordPresenceSettings} from "./src/components/DiscordPresenceSettings";
const root=createRoot(document.body.appendChild(document.createElement("main")));
window.calls=[];
const saves=["Marsh","Mira","Harbor"].map((name,i)=>({id:name,name,path:name+".sav",saveType:i===1?"player":"world",sourceLabel:"Local Xbox save",format:"wgs",sizeBytes:500000,wgsSlot:i===2?"Backup":"Current"}));
window.__TAURI_INTERNALS__={invoke:async(cmd,args)=>{
 window.calls.push([cmd,args]);
 if(cmd==="get_discord_presence")return "1537292761303097364";
 if(cmd==="refresh_discord_presence")return true;
 if(cmd==="discover_worlds_and_saves")return saves;
 if(cmd==="inspect_save_play_type")return {detectedPlayType:args.savePath==="Mira.sav"?"Creative":"Hard"};
 if(cmd==="list_server_worlds")return [{name:"Host",id:"srv"}];
 if(cmd==="plugin:dialog|save")return "Share.zip";
 if(cmd==="plugin:dialog|open")return ["Pair.zip"];
 if(cmd==="import_save_pack")return args.hashes.length;
 if(cmd==="get_home_dashboard")return null;
 return [];
}};
window.library=()=>root.render(<SavesBackupsView onImport={paths=>window.paths=paths}/>);
window.dialog=()=>root.render(<SaveImportDialog key={Math.random()} report={{archiveName:"Pair.zip",downloadSource:{project:-1},sessionId:"tmp",saves:saves.slice(0,2).map(s=>({name:s.name,kind:s.saveType,hash:s.name,size:500000}))}} close={()=>{}} done={n=>window.result=n}/>);
function Activity({page}){
  const value=usePresence(page,false,"gamepass",12);
  usePresenceFocus("detail","nexus","nexus","RSDW Dev Kit");
  return <DiscordPresenceSettings {...value}/>;
}
window.activity=page=>root.render(<Activity page={page}/>);
window.home=()=>root.render(<HomeView profileMods={[]} direct={true}/>);
`}}).outputFiles[0].text;
(async()=>{
 const browser=await chromium.launch({channel:"msedge",headless:true});
 try{
 const page=await browser.newPage({viewport:{width:990,height:680}});
 page.setDefaultTimeout(4000);
 page.on("pageerror",e=>console.error(e));
 await page.route("**/*",r=>r.request().url()==="https://sync.test/"?r.fulfill({contentType:"text/html",body:"<body></body>"}):r.abort());
 await page.route("https://sync.test/helpy/icons/*",r=>{
   const leaf=new URL(r.request().url()).pathname.split("/").pop();
   if(!/^[a-z0-9-]+\.png$/i.test(leaf))return r.abort();
   const path="dist/helpy/icons/"+leaf;
   return fs.existsSync(path)?r.fulfill({path}):r.abort();
 });
 await page.goto("https://sync.test/");
 const css=fs.readdirSync("dist/assets").find(f=>/^index-.*css$/.test(f));
 await page.addStyleTag({path:"dist/assets/"+css});
 await page.addScriptTag({content:bundle});
 const button=name=>page.getByRole("button",{name,exact:true});
 await page.evaluate(()=>window.library());
 await page.getByTitle("Creative character").waitFor();
 await page.getByTitle("Hard world").first().waitFor();
 await page.waitForFunction(()=>[...document.querySelectorAll('[data-save-library] img')].filter(i=>i.naturalWidth>0).length===3);
 await button("Select all worlds").click();
 await page.getByRole("searchbox").fill("Mira");
 await button("Select visible characters").click();
 await button("Export ZIP (3)").click();
 await page.waitForFunction(()=>window.calls.find(c=>c[0]==="export_save_pack"));
 assert.equal(await page.evaluate(()=>window.calls.find(c=>c[0]==="export_save_pack")[1].saves.length),3);
 await button("Import").click();
 await page.waitForFunction(()=>window.paths?.[0]==="Pair.zip");
 await page.evaluate(()=>window.dialog());
 await page.getByText("CurseForge · Pair.zip").waitFor();
 const dest=page.locator("dialog select").first();
 await dest.selectOption("srv");
 assert(await button("Import selected").isDisabled());
 await page.getByRole("checkbox",{name:/Mira/}).uncheck();
 assert(await button("Import selected").isEnabled());
 await dest.selectOption("xbox");
 assert(await button("Back up and replace").isDisabled());
 await page.getByLabel("Game Pass slot").selectOption("Marsh.sav");
 assert.equal(await page.getByLabel("Game Pass slot").locator("option").count(),2);
 assert(await button("Back up and replace").isDisabled());
 await page.getByRole("checkbox",{name:/Back up/}).check();
 await button("Back up and replace").click();
 await page.waitForFunction(()=>window.result===1);
 const req=await page.evaluate(()=>window.calls.find(c=>c[0]==="import_save_pack")[1]);
 assert.equal(req.target.path,"Marsh.sav");assert.deepEqual(req.hashes,["Marsh"]);
 await page.evaluate(()=>window.home());
 await button("Community").click();
 for(const name of ["RSDW Base Builder","RSDW Dev Kit","Settings Menu","Mod Menu"]){
  await button(name+" on Nexus Mods").click();
 }
 await button("Mod Menu on CurseForge").click();
 assert.equal(await page.evaluate(()=>window.calls.find(c=>c[0]==="browse_curseforge")[1].page),"https://www.curseforge.com/runescape-dragonwilds/ue4ss-mods/mod-menu");
 assert.deepEqual(await page.evaluate(()=>window.calls.filter(c=>c[0]==="browse_nexus").map(c=>c[1].page.split("/").pop())),["1083","238","939","548"]);
 for(const width of [620,800,1280]){
   await page.setViewportSize({width,height:650});
   const region=page.getByRole("region",{name:/Recommended/});
   assert(await region.evaluate(el=>el.scrollWidth<=el.clientWidth));
 }
 await page.evaluate(()=>window.activity("nexus"));
 const waitPresence=(test)=>page.waitForFunction(test);
 await waitPresence(()=>window.calls.some(([cmd,args])=>cmd==="refresh_discord_presence"&&args.view==="nexus"&&args.showStore&&!args.title));
 await page.getByText("Public mod titles",{exact:false}).click();
 await waitPresence(()=>window.calls.some(([cmd,args])=>cmd==="refresh_discord_presence"&&args.title==="RSDW Dev Kit"));
 await page.evaluate(()=>window.activity("saves"));
 await waitPresence(()=>window.calls.some(([cmd,args])=>cmd==="refresh_discord_presence"&&args.view==="saves"&&!args.title&&!args.provider));
 console.log("PASS storefront, mod title opt-in, clearing titles, offline mode icons, responsive cards");
 console.log("PASS mixed selection, hidden selections, ZIP export, import picker, server and Xbox safeguards, Community links");
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
