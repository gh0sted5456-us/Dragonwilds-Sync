// Local UI fixtures, no credentials, provider traffic, or install commands.
const {chromium}=require(process.env.PLAYWRIGHT_MODULE);
const assert=require("node:assert/strict");
const bundle=require("esbuild").buildSync({write:false,bundle:true,jsx:"automatic",define:{"process.env.NODE_ENV":'"production"'},stdin:{resolveDir:process.cwd(),loader:"tsx",contents:`
import {createRoot} from "react-dom/client";
import {SourceCard} from "./src/components/SourceCard";
import {UpdateDialog} from "./src/components/UpdateDialog";
import {NotificationNotch} from "./src/components/Notifications";
import {useGitHubUpdates} from "./src/components/GitHubUpdates";
import {parsePage,sourceFor} from "./src/lib/modOrigins";
const root=createRoot(document.body.appendChild(document.createElement("main")));
window.counts={};
window.__TAURI_INTERNALS__={invoke:async(cmd,args)=>{
  window.counts[cmd]=(window.counts[cmd]||0)+1;
  if(cmd==="github_mod_release")return {tag_name:"v1.10",assets:["win.zip","server.zip"].map((name,id)=>({id:id+1,name,size:24000}))};
  if(cmd==="get_nexus_mod_detail")return {name:args.modId>0?"Tower":"Curse Tower",author:"Dev",summary:"A home",category:"Mods",pageUrl:args.modId>0?"https://www.nexusmods.com/runescapedragonwilds/mods/12":"https://www.curseforge.com/runescape-dragonwilds/mods/tower",files:[{fileId:350,fileName:"Tower.zip",version:"2"}]};
  if(cmd==="curseforge_project_for_slug")return 88;
  throw Error(cmd);
}};
window.invalid=url=>{try{parsePage(url);return false}catch{return true}};
window.card=()=>root.render(<SourceCard key={Math.random()} item={{sourceKey:"test",version:"1.9"}}/>);
window.link=()=>sourceFor({sourceKey:"test",version:"1.9"});
function Alerts(){
 const {found}=useGitHubUpdates(["1.9","v1.10","unknown",undefined,"1.11"].map((version,i)=>({name:"Mod"+i,id:"id"+i,identity:{githubRepo:"owner/mod",modId:"mod"+i,version}})),"profiles");
 return <><p id="count">{found.size}</p><NotificationNotch open={true} setOpen={()=>{}} visit={()=>{}}/></>
}
window.alerts=()=>root.render(<Alerts/>);
window.dialog=githubAsset=>root.render(<UpdateDialog key={Math.random()} item={{name:"Mod",id:"one",identity:{githubRepo:"owner/mod",version:"1.9",githubAsset}}} close={()=>{}} github={async(...args)=>{window.download=args}}/>);
window.card();
`}}).outputFiles[0].text;
(async()=>{
 const browser=await chromium.launch({channel:"msedge",headless:true});
 try{
  const p=await browser.newPage();
  p.setDefaultTimeout(5000);
  p.on("pageerror",e=>console.error(e.message));
  await p.route("https://sync.test/**",r=>r.fulfill({contentType:"text/html",body:"<body></body>"}));
  await p.goto("https://sync.test/");
  await p.addScriptTag({content:bundle});
  for(const url of ["http://github.com/owner/mod","https://github.com.evil/one/two","https://github.com@bad.test/a/b","https://www.nexusmods.com/other/mods/12","https://www.curseforge.com/other/mods/tower"])assert(await p.evaluate(url=>window.invalid(url),url));
  async function link(url){
    await p.getByRole("button",{name:/Link source|Edit link/}).click();
    await p.locator("input").first().fill(url);
    await p.getByText("Save source").click();
  }
  await link("https://www.nexusmods.com/games/runescapedragonwilds/mods/12?file_id=350&key=ignored");
  await p.getByText("Tower.zip").waitFor();
  assert.equal(await p.evaluate(()=>window.link().file),350);
  assert(!await p.evaluate(()=>JSON.stringify(localStorage).includes("ignored")));
  await p.evaluate(()=>window.card());
  await p.getByText("Tower.zip").waitFor();
  assert.equal(await p.evaluate(()=>window.counts.get_nexus_mod_detail),1);
  await link("https://www.curseforge.com/runescape-dragonwilds/mods/tower/files/350");
  await p.getByText("Curse Tower").waitFor();
  assert.equal(await p.evaluate(()=>window.link().project),-88);
  await link("https://github.com/owner/mod/releases/latest");
  await p.getByText("owner/mod",{exact:true}).waitFor();
  assert.equal(await p.evaluate(()=>window.link().repo),"owner/mod");
  await p.evaluate(()=>window.alerts());
  await p.getByText("Mod0 · 1.9 → v1.10 · GitHub").waitFor();
  assert.equal(await p.locator("#count").textContent(),"1");
  await p.evaluate(()=>window.dialog());
  await p.getByText("win.zip").waitFor();
  await p.getByText("server.zip").waitFor();
  await p.evaluate(()=>window.dialog("server.zip"));
  await p.getByText("win.zip").waitFor({state:"detached"});
  await p.getByText("server.zip").click();
  assert.deepEqual(await p.evaluate(()=>window.download),["owner/mod","v1.10",2]);
  assert.equal(await p.evaluate(()=>window.counts.github_mod_release),1);
  console.log("Passed source linking, normalized URLs, snapshot caching, alerts, version ordering and GitHub file selection.");
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
