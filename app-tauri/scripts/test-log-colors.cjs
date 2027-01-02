// Offline renderer checks. No network shares, credentials, game or host involved.
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||"playwright");
const assert=require("node:assert/strict");
const js=require("esbuild").buildSync({
 bundle:true,write:false,jsx:"automatic",define:{"process.env.NODE_ENV":'"production"'},
 stdin:{resolveDir:process.cwd(),loader:"tsx",contents:`
  import {createRoot} from "react-dom/client";
  import {LiveLog} from "./src/components/LiveLog";
  import {usePresence} from "./src/lib/presence";
  import {DiscordPresenceSettings} from "./src/components/DiscordPresenceSettings";
  const root=createRoot(document.body.appendChild(document.createElement("main")));
  window.calls=[];
  Object.defineProperty(navigator,"clipboard",{value:{writeText:async t=>window.copied=t}});
  window.__TAURI_INTERNALS__={transformCallback:()=>1,invoke:async(cmd,args)=>{
    window.calls.push([cmd,args]);
    if(cmd==="open_runtime_log")return {token:"test"};
    if(cmd==="read_runtime_log")return {version:"1",path:"fixture.log",text:[
      "2026-12-28 14:16:41  [FarmersQoL] spell assist ready (on)",
      "2026-12-28 14:16:49  [SettingsMenu] ready",
      "[2026-12-28 14:16:50] [Lua] [FarmersQoL] load complete",
      "[2026-12-28 14:16:51] [C++] [StacksWeights] inventory",
      "Plain line [this is not a tag]"
    ].join("\\n")};
    if(cmd==="get_discord_presence")return "1537292761303097364";
    return true;
  }};
  function Discord(){
    const status=usePresence("home",false,"steam",2);
    return <><DiscordPresenceSettings {...status}/><button onClick={status.launched}>Launch test</button></>
  }
  window.show=kind=>root.render(kind==="discord"?<Discord/>:
    <LiveLog key={kind} kind={kind} drafts={new Map()} direct server={null} notify={()=>{}}/>);
  window.show("mod:test");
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
  const output=p.getByLabel("Live log output");
  await btn("Mods & colors").click();
  await p.getByLabel("Filter FarmersQoL").check();
  await p.getByLabel("Color for FarmersQoL",{exact:true}).evaluate(e=>{
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(e,'#8decba');
    e.dispatchEvent(new Event("input",{bubbles:true}));
  });
  await p.waitForFunction(()=>localStorage.getItem("sync.live-log.colors.v1")?.includes("8decba"));
  assert.equal((await output.textContent()).split("\n").length,2);
  await p.getByLabel("Filter SettingsMenu").check();
  await p.getByLabel("Filter log lines").fill("ready");
  await btn("Copy").click();
  const copied=await p.evaluate(()=>window.copied);
  assert.equal(copied,await output.textContent());
  assert(!copied.includes("inventory")&&copied.includes("spell assist")&&copied.includes("SettingsMenu")&&!copied.includes("load complete"));
  if(process.env.LOG_SCREENSHOT)await p.screenshot({path:process.env.LOG_SCREENSHOT});
  await p.evaluate(()=>window.show("runeschema"));
  await btn("Mods & colors").click();
  assert.equal(await p.getByLabel("Color for FarmersQoL",{exact:true}).inputValue(),"#8decba");
  assert(!await p.getByLabel("Filter FarmersQoL").isChecked());
  assert((await output.textContent()).includes("Plain line"));
  await p.getByLabel("Reset FarmersQoL color").click();
  await p.evaluate(()=>window.show("discord"));
  const details=p.getByLabel(/World type and difficulty/);
  const names=p.getByLabel(/Server or multiplayer world name/);
  await details.waitFor();
  assert(!await details.isChecked()&&await names.isDisabled());
  await details.check();await names.check();await btn("Launch test").click();
  await p.waitForFunction(()=>window.calls.some(([c,a])=>c==="refresh_discord_presence"&&a.view==="launching"&&a.worldDetails&&a.worldNames));
  await details.uncheck();assert(!await names.isChecked());
  assert.deepEqual(errors,[]);
  console.log("Log tag filtering, persistent colors, plain copy and opt-in Discord launch status passed.");
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
