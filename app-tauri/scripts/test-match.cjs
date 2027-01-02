// Offline renderer checks. No network shares, credentials, game or host involved.
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||"playwright");
const assert=require("node:assert/strict");
const js=require("esbuild").buildSync({
 bundle:true,write:false,jsx:"automatic",define:{"process.env.NODE_ENV":'"production"'},
 stdin:{resolveDir:process.cwd(),loader:"tsx",contents:`
  import {createRoot} from "react-dom/client";
  import {ItemMenus} from "./src/components/ItemMenu";
  import {InstalledMods} from "./src/components/InstalledMods";
  import {ServerProfiles} from "./src/components/ServerProfiles";
  const root=createRoot(document.body.appendChild(document.createElement("main")));
  const mod=(name,data={})=>({name,path:"Mods/"+name,sourceKey:name,version:"1.0",lane:"UE4SS",enabled:true,...data});
  const mods=[mod("ConsoleCommandsMod"),mod("Protected",{protected:true}),mod("Receipt",{receipt:{project:1}}),
    mod("Known",{identity:{githubRepo:"owner/Known"}}),mod("Local",{identity:{projectUrl:"https://www.nexusmods.com/runescapedragonwilds/mods/20"}}),
    mod("Managed",{managedId:"managed"}),mod("Linked"),mod("CampTools"),mod("Hidden",{enabled:false,lane:"RuneSchema"}),mod("Smith",{managedId:"smith"})];
  localStorage.setItem("sync.source.v1.Linked",JSON.stringify({page:"https://github.com/test/Linked"}));
  window.calls=[];
  window.__TAURI_INTERNALS__={transformCallback:()=>1,invoke:async(cmd,args)=>{
    window.calls.push([cmd,args]);
    if(cmd==="installed_mods")return mods;
    if(cmd==="server_inventory")return [mod("ServerCamp"),mod("Known",{receipt:{project:-9}})];
    if(cmd==="profile_mod_origin")return args.id==="managed"?{source:{project:34}}:{};
    if(cmd==="search_nexus_mods"){
      if(args.query==="Hidden"&&args.sourceFilter==="nexus")throw Error("offline");
      if(args.query!=="Camp Tools")return [];
      if(args.sourceFilter==="curseforge")return [{name:"Camp Tools Plus",curseforgeUrl:"https://www.curseforge.com/runescape-dragonwilds/mods/camp",curseforgeModId:500}];
      return [{name:"Camp Tools Plus",pageUrl:"https://www.nexusmods.com/runescapedragonwilds/mods/1"},
        {name:"Camp Tools",author:"Builder",version:"2.0",pageUrl:"https://www.nexusmods.com/runescapedragonwilds/mods/2"}];
    }
    if(cmd==="search_mod_repos")return args.name==="Camp Tools"?["owner/Camp"]:args.name==="Hidden"?["tester/Hidden"]: [];
    if(cmd==="get_nexus_mod_detail")return {files:[],name:"Camp Tools"};
    return [];
  }};
  window.show=host=>root.render(<ItemMenus>{host?
    <ServerProfiles modActions={{active:{},revision:0}} worlds={[{id:"world",profileId:"host",installDir:"F:/fixture",name:"Dedicated",modsEnabled:true}]} statuses={{world:{hasBinary:true}}} logs={{}}/>:
    <InstalledMods root="F:/fixture" revision={0}/>}</ItemMenus>);
  window.show(false);
 `}}).outputFiles[0].text;
(async()=>{
 const browser=await chromium.launch({channel:"msedge",headless:true});
 try{
  const p=await browser.newPage({viewport:{width:1080,height:680}});
  const errors=[];p.on("pageerror",e=>{errors.push(e.message);console.error(e.message)});
  p.setDefaultTimeout(5000);
  await p.route("**/*",r=>r.fulfill({contentType:"text/html",body:'<body style="padding:24px;background:#0d0e12;color:#eee"></body>'}));
  await p.goto("https://fixture.invalid/");
  const styles=require("node:fs").readdirSync("dist/assets").find(n=>/^index-.*\.css$/.test(n));
  await p.addStyleTag({path:"dist/assets/"+styles});
  await p.addScriptTag({content:js});
  const btn=name=>p.getByRole("button",{name,exact:true});
  const queue=n=>p.getByText("Unmatched ("+n+")",{exact:true}).waitFor();
  const selected=name=>p.getByRole("heading",{name,exact:true}).waitFor();
  const stored=id=>p.evaluate(id=>JSON.parse(localStorage.getItem("sync.source.v1."+id)),id);
  await btn("Refresh").locator("..").getByText("Match",{exact:true}).click();
  await queue(3);
  await selected("CampTools");
  await p.getByText("Potential matches (4)").waitFor();
  assert.deepEqual(await p.evaluate(()=>window.calls.filter(([c])=>c==="search_mod_repos").map(([,a])=>a.name)),["Camp Tools"]);
  assert.equal(await stored("CampTools"),null);
  if(process.env.MATCH_SCREENSHOT)await p.screenshot({path:process.env.MATCH_SCREENSHOT});
  await btn("Skip").click();
  await selected("Hidden");
  await p.getByText(/Nexus unavailable/).waitFor();
  await p.locator('[title="https://github.com/tester/Hidden"]').waitFor();
  await p.setViewportSize({width:560,height:700});
  assert(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await btn("Manual match").click();
  await p.getByPlaceholder("https://…").fill("https://github.com.bad.invalid/owner/Hidden");
  await btn("Save link").click();
  await p.getByRole("alert").waitFor();
  assert.equal(await stored("Hidden"),null);
  await p.getByPlaceholder("https://…").fill("https://github.com/owner/Hidden/releases");
  await btn("Save link").click();
  await selected("Smith");
  await p.setViewportSize({width:1080,height:680});
  await queue(1);
  assert.equal((await stored("Hidden")).repo,"owner/Hidden");
  await btn("Skip").click();
  await btn("Review skipped").click();
  await selected("CampTools");
  await btn("Link source").first().click();
  await selected("Smith");
  assert.equal((await stored("CampTools")).project,2);
  await btn("Manual match").click();
  await p.getByPlaceholder("https://…").fill("https://www.curseforge.com/runescape-dragonwilds/mods/smith");
  await btn("Save link").click();
  await p.getByText("No unmatched mods to review.").waitFor();
  assert.equal((await stored("profile.smith")).slug,"smith");
  await btn("Refresh").click();
  await btn("Back to mods").click();
  await btn("Match").click();
  await p.getByText("No unmatched mods to review.").waitFor();
  await p.evaluate(()=>window.show(true));
  await btn("Refresh mods").locator("..").getByText("Match",{exact:true}).click();
  await queue(1);
  await selected("ServerCamp");
  await p.getByText(/No matches found/).waitFor();
  await p.getByLabel("Search mod name").fill("Camp Tools");
  await btn("Search").click();
  await p.getByText("Potential matches (4)").waitFor();
  await p.locator('[title="https://www.curseforge.com/runescape-dragonwilds/mods/camp"]').locator("..").getByRole("button",{name:"Link source"}).click();
  await p.getByText("No unmatched mods to review.").waitFor();
  assert.equal((await stored("ServerCamp")).project,-500);
  await btn("Back to mods").click();
  await p.getByText("ServerCamp",{exact:true}).waitFor();
  assert.deepEqual(errors,[]);
  console.log("Match passed: local, managed and host inventories, exclusions, provider ranking, manual links, skip, refresh and persistence.");
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
