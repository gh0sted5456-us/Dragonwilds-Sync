// Headless component test. No external provider or install commands.
const {chromium}=require(process.env.PLAYWRIGHT_MODULE);
const assert=require('node:assert/strict');
const app=require('esbuild').buildSync({write:false,bundle:true,jsx:'automatic',define:{'process.env.NODE_ENV':'"production"'},stdin:{resolveDir:process.cwd(),loader:'tsx',contents:`
import { createRoot } from 'react-dom/client';
import { UpdateDialog } from './src/components/UpdateDialog';
import { InstallModModal } from './src/components/InstallModModal';
const root=createRoot(document.body.appendChild(document.createElement('main')));
const payload={suggestedFolderName:"WeaponHolster",suggestedLane:"ue4ss_mod",detectedFilesPreview:["dlls/main.dll"],reason:"dlls/main.dll",contentRoot:"fixture"};
const report={...payload,payloads:[payload],archiveName:"WeaponHolster.zip",suggestedName:"WeaponHolster",author:"",version:"2.0",sessionId:"test",tempExtractDir:"test"};
window.mockRows=[{name:"WeaponHolster",folder:"WeaponHolster",id:"old",enabled:false}];
window.__TAURI_INTERNALS__={invoke:async(cmd,args)=>{
  if(cmd==="mod_update_files")return {url:"",files:[{name:"WeaponHolster",version:"2",fileId:22,fileName:"WeaponHolster.zip",categoryName:"MAIN"}]};
  if(cmd==="server_inventory"){
    if(args.worldId!=="beta" || args.expectedDir!=="D:/beta")throw Error("Server changed");
    return window.serverRows;
  }
  if(cmd==="update_candidates")return window.mockRows;
  return [];
}};
const show=(project,file,direct=true)=>root.render(<InstallModModal key={Math.random()} inspection={{...report,downloadSource:{project,file:file.fileId}}} direct={direct} activeProfileId={direct?null:"p"} onInstall={async req=>window.saved=req} />);
window.server=(mode)=>{
  const host={name:"Beta",worldId:"beta",expectedDir:"D:/beta",path:"D:/beta/WeaponHolster"};
  window.serverRows=mode==="gone"?[]:[{name:"WeaponHolster",lane:"UE4SS",path:host.path,enabled:false}];
  if(mode==="wrong")window.serverRows.unshift({name:"Other",path:"D:/beta/Other",lane:"UE4SS"});
  root.render(<UpdateDialog key={Math.random()} item={{id:host.path,project:12,name:"WeaponHolster",host}} close={()=>{}}
    download={async(project,file)=>root.render(<InstallModModal host={host} inspection={{...report,payloads:[{...payload,suggestedFolderName:mode==="wrong"?"Other":"WeaponHolster"}],downloadSource:{project,file:file.fileId}}}
      activeProfileId="client" onInstall={async(req,target)=>window.result={req,target}} />)} />);
};
window.staged=()=>{window.saved=null;window.mockRows=["one","two"].map(id=>({id,installedAt:"t",name:id,folder:"WeaponHolster"}));show(-5,{fileId:88},false)};
root.render(<UpdateDialog item={{id:"old",project:12,name:"WeaponHolster"}} close={()=>{}} download={async(project,file)=>show(project,file)} />);
`}}).outputFiles[0].text;
(async()=>{
const browser=await chromium.launch({channel:"msedge",headless:true});
try{
 const page=await browser.newPage({viewport:{width:860,height:540}});
 page.setDefaultTimeout(4000);
 page.on("pageerror",e=>console.log(e.message));
 await page.addScriptTag({content:app});
 await page.getByText("Check online files").click();
 await page.getByText("WeaponHolster.zip").click();
 const submit=page.getByRole("button",{name:"Update mod",exact:true});
 await submit.click();
 const req=await page.evaluate(()=>window.saved);
 assert.equal(req.updatePath,"old");assert.deepEqual(req.source,{project:12,file:22});
 await page.evaluate(()=>window.staged());
 await page.getByText("Choose an installed copy").waitFor();
 assert(await page.locator("button[type=submit]").last().isDisabled());
 await page.getByText("Update two").click();
 await submit.click();
 const r=await page.evaluate(()=>window.saved);
 assert.deepEqual(r.update,{id:"two",installedAt:"t",manual:true});
 assert.deepEqual(r.source,{project:-5,file:88});
 for(const mode of ["ok","gone","wrong"]){
   await page.evaluate(mode=>window.server(mode),mode);
   await page.getByText("Check online files").click();
   await page.getByText("WeaponHolster.zip").click();
   if(mode==="ok"){
     await page.getByRole("button",{name:"Update server mod",exact:true}).click();
     const {req,target}=await page.evaluate(()=>window.result);
     assert.equal(req.profileId,null);
     assert.deepEqual(req.source,{project:12,file:22});
     assert.deepEqual(target,{worldId:"beta",expectedDir:"D:/beta",includeClient:false,updatePath:"D:/beta/WeaponHolster"});
   }else{
     await page.getByText(mode==="gone"?/selected mod is unavailable/:/matches another server mod/).waitFor();
     assert(await page.locator("button[type=submit]").last().isDisabled());
   }
 }
 console.log("Server provider file selection, removed targets and wrong archives passed");
 console.log("Provider file selection, direct target, duplicate profile chooser, Nexus and CurseForge source IDs passed");
}finally{await browser.close()}
})().catch(err=>{console.error(err);process.exitCode=1});
