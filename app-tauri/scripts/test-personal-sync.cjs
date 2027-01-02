// Offline renderer checks. No network shares, credentials, game or host involved.
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||"playwright");
const assert=require("node:assert/strict");
const js=require("esbuild").buildSync({
 bundle:true,write:false,jsx:"automatic",define:{"process.env.NODE_ENV":'"production"'},
 stdin:{resolveDir:process.cwd(),loader:"tsx",contents:`
  import {createRoot} from "react-dom/client";
  import {PersonalSync} from "./src/components/PersonalSync";
  import {WorldReview} from "./src/components/WorldReview";
  import {ServerWorlds} from "./src/components/ServerWorlds";
  import {FindMetadata} from "./src/components/FindMetadata";
  const root=createRoot(document.body.appendChild(document.createElement("main")));
  window.calls=[];
  window.__TAURI_INTERNALS__={invoke:async(cmd,args)=>{
   window.calls.push([cmd,args]);
   if(cmd==="personal_sync"){
    if(args.action==="status")return {};
    if(args.action==="preview")return {revision:"r",nexus:true,items:[{name:"Test rig",mods:["Camp"],updated:"2026-01-01",platform:"steam",saves:0},{name:"Woods",mods:[],updated:"2026-01-01",saves:1}]};
    if(args.action==="receive")return args.request.index?{review:{name:"Marsh"}}:{profile:"Test"};
    if(args.action==="publish")return {code:"example-only"};
   }
   if(cmd==="list_profiles")return [{name:"Managed",id:"one",storePlatform:"steam"},{name:"Do not export",id:"two",isServerProfile:true}];
   if(cmd==="preview_world_sync")return {approval:"accepted",name:"Friends",units:[{name:"Test DLL",version:"2",lane:"UE4SS",files:1,bytes:100,native:true}]};
   if(cmd==="sync_world_to_earmarked_profile")return new Promise(resolve=>window.finish=()=>resolve({profile:{id:"destination"}}));
   if(cmd==="world_shelf")return {active:args.selected||"A",worlds:[{name:"A",mode:"Hard",rules:[]},{name:"B",mode:"Standard",rules:[]}],card:{about:"",community:"",showWorld:false}};
   if(cmd==="search_nexus_mods")return [{name:"Camp",pageUrl:"https://www.nexusmods.com/runescapedragonwilds/mods/123"}];
   if(cmd==="search_mod_repos")return ["owner/Camp"];
   if(cmd==="get_nexus_mod_detail")return {files:[],name:"Camp"};
   return [];
  }};
  window.show=page=>root.render(page==="personal"?<PersonalSync incoming={{syncFile:"friends.sync"}} refresh={async()=>{}} review={x=>window.review=x}/>:
    page==="world"?<WorldReview progress={window.progress} target={{endpoint:"http://127.0.0.1",worldId:"abc",locked:false}} busy={()=>{}} refresh={async()=>{}} close={()=>{}} profiles={[]}/>:
    page==="meta"?<FindMetadata close={()=>{}} rows={[{name:"Camp",lane:"UE4SS",sourceKey:"camp"}]}/>:
    <ServerWorlds world={{id:"world"}} pending={()=>{}}/>);
  window.show("personal");
 `}}).outputFiles[0].text;
(async()=>{
 const browser=await chromium.launch({channel:"msedge",headless:true});
 try{
  const p=await browser.newPage();p.setDefaultTimeout(5000);
  const errors=[];p.on("pageerror",e=>{errors.push(e.message);console.log(e.message)});
  await p.route("**/*",r=>r.fulfill({contentType:"text/html",body:"<body></body>"}));
  await p.goto("https://fixture.invalid/");await p.addScriptTag({content:js});
  const btn=name=>p.getByRole("button",{name,exact:true});
  const show=s=>p.evaluate(s=>window.show(s),s);
  assert.equal(await p.getByLabel("LAN file").inputValue(),"friends.sync");
  await p.getByLabel("Pairing code").fill("fixture");
  await btn("Review file").click();
  await btn("Import profile").waitFor();
  assert(await btn("Import profile").isDisabled());
  await p.getByLabel(/I trust this PC/).check();
  await btn("Review saves").click();await p.waitForFunction(()=>window.review?.name==="Marsh");
  await btn("Create / update").click();
  assert.equal(await p.getByText("Do not export").count(),0);
  await p.getByLabel(/Managed/).check();
  await p.getByLabel("LAN file").fill("friends.sync");
  await btn("Save .sync").click();
  await p.getByLabel("Private pairing code").waitFor();
  const args=await p.evaluate(()=>window.calls.find(([n,a])=>n==="personal_sync"&&a.action==="publish")[1].request);
  assert.equal(args.keys,false);assert.equal(args.auto,false);assert.deepEqual(args.profiles,["one"]);
  await show("world");await btn("Download & follow").waitFor();
  assert(await btn("Download & follow").isDisabled());
  await p.getByLabel(/I trust this host/).check();await btn("Download & follow").click();
  await p.waitForFunction(()=>window.calls.some(([n,a])=>n==="sync_world_to_earmarked_profile"&&a.approval==="accepted"));
  await p.evaluate(()=>{window.progress={approval:"other",stage:"verify",completedFiles:1,totalFiles:1};window.show("world")});
  assert.equal(await p.getByText("Downloaded",{exact:true}).count(),0);
  await p.evaluate(()=>{window.progress={...window.progress,approval:"accepted"};window.show("world")});
  await p.locator("li .text-sky-400").filter({hasText:"Downloaded"}).waitFor();
  assert.equal(await p.getByText("Verified",{exact:true}).count(),0);
  await p.evaluate(()=>window.finish());
  await p.locator("li .text-emerald-300").filter({hasText:"Verified"}).waitFor();
  await show("shelf");await btn("Use next").click();await p.getByText(/Next start · B/).waitFor();
  await show("meta");
  await p.locator('[title="https://github.com/owner/Camp"]').waitFor();
  await p.locator('[title^="https://www.nexusmods.com/"]').locator("..").getByRole("button",{name:"Link source"}).click();
  assert.equal(await p.evaluate(()=>JSON.parse(localStorage.getItem("sync.source.v1.camp")).project),123);
  assert.deepEqual(errors,[]);
  console.log("LAN package import and export, trust prompts, world switching and metadata linking passed.");
 }finally{await browser.close()}
})().catch(err=>{console.error(err);process.exitCode=1});
