// Exercise the packaged Help Center with generated, private files only.
const assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path");
module.exports=async function exercise(page,dir){
  page.setDefaultTimeout(7500);
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  const invoke=(name,args)=>page.evaluate(([n,a])=>window.__TAURI_INTERNALS__.invoke(n,a),[name,args]);
  const button=name=>page.getByRole("button",{name,exact:true}).first();
  const press=name=>button(name).evaluate(b=>b.click());
  const capture=async name=>{if(process.env.BUILDER_EVIDENCE)await page.screenshot({path:path.join(process.env.BUILDER_EVIDENCE,"builder-"+name+".png")})};
  const put=(p,text)=>{fs.mkdirSync(path.dirname(p),{recursive:true});fs.writeFileSync(p,text)};
  const game=path.join(dir,"game"),ue=path.join(game,"RSDragonwilds/Binaries/Win64/ue4ss");
  const rs=path.join(ue,"Mods/RuneSchema");
  const ueFile=path.join(ue,"UE4SS.log"),rsFile=path.join(rs,"logs/runtime.log");
  const ueConfig=path.join(ue,"UE4SS-settings.ini"),rsConfig=path.join(rs,"settings/settings.ini");
  const helper=path.join(rs,"Helpy/Helpy.ini"),bridge=path.join(dir,"JBM/NativeBridge.log");
  put(ueConfig,"[General]\r\nExample = 1\r\n");put(rsConfig,"[Test]\nValue = 5");
  put(ueFile,"[UE4SS] Ready\n");put(rsFile,"[RuneSchema] Loaded settings\n");
  const notice=fs.readFileSync(path.join(__dirname,"../license-jonesing4space.txt"));
  put(path.join(rs,"license-jonesing4space.txt"),notice);
  await page.evaluate(()=>localStorage.setItem("dw_skip_intro","1"));
  await page.reload();
  await press("Skip setup");
  await page.locator("dialog[data-setup-guide][open]").waitFor({state:"hidden"});
  const settings=await invoke("get_settings");
  assert(path.resolve(settings.backupsDir).startsWith(dir+path.sep));
  await invoke("save_settings",{settings:{...settings,activePlatform:"steam",steamRootOverride:game}});
  await page.reload();
  await page.waitForFunction(()=>document.body.innerText.includes("Default Modded"));
  await page.evaluate(()=>{if(document.hidden)Object.defineProperty(document,"hidden",{value:false,configurable:true})});
  const go=()=>page.locator('aside [data-page="crashes"]').first().evaluate(b=>b.click());
  const file=page.getByLabel("Configuration file");
  const waitText=text=>page.waitForFunction(s=>document.querySelector("pre[aria-label='Live log output']")?.textContent.includes(s),text);
  const output=page.getByLabel("Live log output");
  await go();
  await press("UE4SS");
  await waitText("[UE4SS] Ready");
  const companion=path.join(ue,"Mods/RSDWSync");
  const input=page.getByLabel("Console command");
  assert(await input.isDisabled());
  fs.cpSync(path.join(__dirname,"../companion/RSDWSync"),companion,{recursive:true});
  put(path.join(companion,"enabled.txt"),"");
  put(path.join(companion,"heartbeat"),"ready:123456789-555555");
  await page.waitForFunction(()=>!document.querySelector('[aria-label="Console command"]')?.disabled);
  const ticket=path.join(companion,"console.request");
  await input.fill("stat fps | quit");await press("Send");
  await page.getByText(/Chaining and scripts/).waitFor();
  assert(!fs.existsSync(ticket));
  await input.fill("stat fps");await input.press("Enter");
  for(let i=0;i<60&&!fs.existsSync(ticket);i++)await page.waitForTimeout(40);
  const [sid,id,deadline,cmd]=fs.readFileSync(ticket,"utf8").match(/^(\S+) (\S+) (\d+) (.+)$/).slice(1);
  assert.equal(cmd,"stat fps");assert.equal(sid,"123456789-555555");assert(+deadline>=Date.now()/1000);
  if(process.env.SYNC_LUA_TEST){
    // Use the packaged Lua script and the real Windows files. Stub only the
    // UE4SS host APIs and session seed, without opening a real game.
    require("node:child_process").execFileSync("python.exe",["-B","-c",`
from lupa.lua54 import LuaRuntime
LuaRuntime().execute("""
local time = os.time
os.time = function() os.time = time return 123456789 end
math.random = function() return 555555 end
local pc = {IsValid=function()return true end, IsLocalPlayerController=function()return true end}
local calls = 0
package.loaded.UEHelpers = {
  GetPlayerController=function()return pc end,
  GetKismetSystemLibrary=function()return {
    IsValid=function()return true end,
    ExecuteConsoleCommand=function(_,ctx,line,player)
      assert(ctx==pc and player==pc and line=="stat fps")
      calls = calls + 1
    end
  } end
}
function ExecuteInGameThread(cb) cb() end
function LoopAsync(_,cb) tick = cb end
dofile("./Scripts/main.lua")
tick()
tick()
assert(calls==1)
""")
`],{cwd:companion,windowsHide:true});
    console.log("Packaged app, Windows file handoff and Lua companion dispatch passed");
  }else put(path.join(companion,"console.reply"),id+" dispatched");
  await page.getByText(/Sent to Unreal/).waitFor();
  assert(!fs.existsSync(ticket));
  await input.press("ArrowUp");assert.equal(await input.inputValue(),"stat fps");await input.press("ArrowDown");
  assert.equal(await input.inputValue(),"");
  await capture("console");
  await press("Native console");
  await page.getByText(/Ctrl\+O/).waitFor();
  console.log("Offline guard, single-command validation, acknowledgement, history and native GUI fallback passed");
  await press("UE4SS settings");
  await file.waitFor();
  await file.fill("[General]\nExample = 2");
  await press("Save changes");
  await page.waitForFunction(()=>[...document.querySelectorAll("button")].some(b=>b.textContent.includes("Save changes")&&b.disabled));
  assert.match(fs.readFileSync(ueConfig,"utf8"),/Example = 1/);
  await press("Live console");await press("UE4SS settings");
  await page.waitForFunction(()=>document.querySelector("textarea[aria-label='Configuration file']")?.value.includes("Example = 2"));
  console.log("Profile override stored separately from installed settings");
  await page.getByLabel("Profile",{exact:true}).evaluate(el=>{el.value="@installed";el.dispatchEvent(new Event("change",{bubbles:true}))});
  await page.waitForTimeout(350);
  await go();
  await press("RuneSchema");await waitText("Loaded settings");
  assert.equal(await button("Helpy settings").count(),0);
  put(path.join(rs,"Helpy/Helpy.dll"),"fixture");
  put(path.join(rs,"Helpy/license-jonesing4space.txt"),notice);
  put(helper,"[HUD]\nEnabled = true");
  await press("Rescan");
  await press("Helpy settings");await file.waitFor();assert.match(await file.inputValue(),/Enabled = true/);
  await file.fill("[HUD]\nEnabled = false");
  await press("RuneSchema settings");await file.waitFor();assert.match(await file.inputValue(),/Value = 5/);
  await press("Helpy settings");await file.waitFor();assert.match(await file.inputValue(),/Enabled = false/);
  if(!process.env.SYNC_TEST_GAME_OPEN){
    await press("Save changes");
    await page.waitForFunction(()=>[...document.querySelectorAll("button")].some(b=>b.textContent.includes("Save changes")&&b.disabled));
    assert.match(fs.readFileSync(helper,"utf8"),/Enabled = false/);
  }
  await press("Live log");
  fs.appendFileSync(rsFile,"[RuneSchema] Finished loading mods\n");
  await waitText("Finished loading mods");
  await capture("rune-live");
  console.log("Conditional Helpy, separate settings, draft retention and RuneSchema live refresh passed");
  await press("Link mod log");
  await page.getByPlaceholder("e.g. ModMenu Debug Log").fill("JBM Log");
  await page.getByPlaceholder("Select a .log/.txt file or a folder containing mod logs").fill(bridge);
  await press("Link log");
  await button("JBM Log").waitFor();
  await waitText("Waiting for a log file");
  put(bridge,"[JBM] Native bridge online\n");
  await waitText("Native bridge online");
  await press("Pause");fs.appendFileSync(bridge,"[JBM] New message\n");
  await page.waitForTimeout(1250);
  assert(!(await output.innerText()).includes("New message"));
  await press("Resume");await waitText("New message");
  await page.getByLabel("Filter log lines").fill("New message");
  assert(!(await output.innerText()).includes("bridge online"));
  await page.getByLabel("Filter log lines").fill("");
  await press("Mods & colors");
  await page.getByLabel("Filter JBM",{exact:true}).check();
  await page.getByLabel("Color for JBM",{exact:true}).evaluate(e=>{
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(e,"#72eeca");
    e.dispatchEvent(new Event("input",{bubbles:true}));
  });
  await page.waitForFunction(()=>localStorage.getItem("sync.live-log.colors.v1")?.includes("#72eeca"));
  await press("Show all");
  await press("Mods & colors");
  await capture("linked-live");
  await press("Save snapshot");
  await page.getByText("Saved log · NativeBridge.log",{exact:true}).first().waitFor();
  const saved=(await invoke("discover_crashes")).find(x=>x.sourceKind==="archived_log");
  assert(saved&&path.resolve(saved.path).startsWith(dir+path.sep));
  assert.equal(await page.getByText(/UE4SS Runtime Log|RuneSchema Runtime Log/).count(),0);
  await press("Saved");
  await page.getByText("Saved log · NativeBridge.log",{exact:true}).first().waitFor();
  put(bridge,"[JBM] After snapshot");
  assert.match(fs.readFileSync(path.join(saved.path,"NativeBridge.log"),"utf8"),/New message/);
  assert(!await page.getByText(/UE4SS Runtime Log/).count());
  await press("JBM Log");await waitText("After snapshot");await press("Unlink");
  await button("JBM Log").waitFor({state:"detached"});
  assert(fs.existsSync(bridge));assert.deepEqual(errors,[]);
  console.log("Link, creation, pause, resume, filter, snapshot isolation, unlink and history passed");
  await press("UE4SS");await waitText("[UE4SS] Ready");
  await press("Save snapshot");
  await page.getByText("Saved log · UE4SS.log",{exact:true}).first().waitFor();
  await press("RuneSchema");await waitText("Finished loading mods");
  await press("Save snapshot");
  await page.getByText("Saved log · runtime.log",{exact:true}).first().waitFor();
  await page.getByText("Saved log · UE4SS.log",{exact:true}).first().waitFor();
  console.log("Both loader snapshots visible in Crashes & Dumps");
  const jbm=path.join(ue,"Mods/JBM");
  const schema=path.join(rs,"mods/Recipes");
  for(const p of [jbm,schema])put(path.join(p,"license-jonesing4space.txt"),notice);
  const current=path.join(jbm,"NativeBridge.log");
  put(current,"[JBM] auto ready");
  put(path.join(jbm,"NativeBridge.prev.log"),"wrong");
  put(path.join(schema,"ID.txt"),"Name: Recipes Plus");
  put(path.join(schema,"logs/runtime.log"),"[Schema] custom recipes");
  await press("Rescan");
  await press("Recipes Plus");await waitText("custom recipes");
  await press("JBM");await waitText("auto ready");
  fs.appendFileSync(current," new line");
  await waitText("new line");
  await capture("detected");
  await press("Hide tab");await button("JBM").waitFor({state:"detached"});
  await press("Rescan");await page.waitForTimeout(450);
  assert.equal(await button("JBM").count(),0);
  assert(fs.existsSync(current));
  await press("Link mod log");
  await press("Restore hidden log tabs (1)");await press("Cancel");
  await press("JBM");await waitText("auto ready");
  await press("Link mod log");
  const auto=page.getByLabel("Automatically link installed mod logs");
  await auto.uncheck();await press("Cancel");
  await button("JBM").waitFor({state:"detached"});
  await press("Link mod log");await auto.check();await press("Cancel");
  await press("Recipes Plus");await waitText("custom recipes");
  fs.unlinkSync(current);
  await press("Rescan");await button("JBM").waitFor({state:"detached"});
  assert.deepEqual(errors,[]);
  console.log("Both loader mod tabs, ID.txt name, rotation, hide/restore, disable/re-enable and removal passed");
};
module.exports.seed=dir=>{
  const db=new (require("node:sqlite").DatabaseSync)(path.join(dir,"launcher.db"));
  db.exec("CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT NOT NULL)");
  db.prepare("INSERT INTO settings(key,value) VALUES(?,?)").run("discord_presence_application","");
  db.prepare("INSERT INTO settings(key,value) VALUES(?,?)").run("companion_root",path.join(dir,"game/RSDragonwilds/Binaries/Win64/ue4ss/Mods/RSDWSync"));
  db.close();
};
