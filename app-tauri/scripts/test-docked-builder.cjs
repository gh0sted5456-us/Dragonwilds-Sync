// Windows packaged regression. Close Sync first. Set CARGO_TARGET_DIR, TEMP
// and PLAYWRIGHT_MODULE (or install Playwright), then run from app-tauri:
// node scripts/test-docked-builder.cjs
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || "playwright");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const http = require("node:http");
const { spawn, execFileSync } = require("node:child_process");
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

async function exercise(page, dir, panel) {
  page.setDefaultTimeout(10000);
  const invoke = (name, args) => page.evaluate(
    ([cmd, params]) => window.__TAURI_INTERNALS__.invoke(cmd, params), [name, args]);
  const builder = request => invoke("fomod_builder", { request });
  const navigate = tab => page.locator('aside [data-page="' + tab + '"]').first().evaluate(el => el.click());
  const press = name => page.getByRole("button",{ name, exact:true }).first().evaluate(el => el.click());
  const ready = () => page.waitForFunction(() => {
    const slot = document.querySelector("[data-builder-slot]");
    const alert=document.querySelector(".builder-status[role=alert]");
    if (alert) throw Error(alert.innerText);
    return slot?.clientWidth > 300 && slot.clientHeight > 180 && !slot.disabled && !!slot.querySelector('nav[aria-label="Installer outline"]');
  }, null, { timeout:16000, polling:100 });

  await page.evaluate(() => localStorage.setItem("dw_skip_intro","1"));
  await page.reload();
  await press("Skip setup");
  await page.locator("dialog[data-setup-guide][open]").waitFor({state:"hidden"});
  // A previously opened child webview must not interfere with project editing.
  await invoke("browse_server_panel", { page:panel });
  await delay(650);
  const started=Date.now();
  await navigate("author");
  await ready();
  console.log("Inline Builder ready after "+(Date.now()-started)+" ms with a browser tab attached");
  const cdp=await page.context().newCDPSession(page);
  for(const [width,height] of [[1280,800],[860,540],[1100,700]]){
    await cdp.send("Emulation.setDeviceMetricsOverride",{width,height,deviceScaleFactor:1,mobile:false});
    await delay(150);
    await ready();
    const overflow=await page.locator("[data-builder-slot]").evaluate(el=>el.scrollWidth-el.clientWidth);
    assert(overflow<3,"Builder overflows by "+overflow);
    if(process.env.BUILDER_EVIDENCE)await page.screenshot({path:path.join(process.env.BUILDER_EVIDENCE,"builder-"+width+".png")});
  }


  const folder = path.join(dir,"TestLights");
  const project = path.join(dir,"Lights.fomodproj");
  fs.mkdirSync(path.join(folder,"Scripts"),{ recursive:true });
  fs.writeFileSync(path.join(folder,"Scripts/main.lua"),"-- inert test fixture");
  fs.copyFileSync(path.join(__dirname,"../license-jonesing4space.txt"),path.join(folder,"license-jonesing4space.txt"));
  const { rows } = await builder({ action:"scan", sources:[folder] });
  Object.assign(rows[0],{ selected:true, preset:1, folder:"TestLights" });
  const req = { sources:[folder], title:"Test Lights", author:"Jonesing4Space",
    version:"1.0", rows, strip:true, mode:"Always" };
  await builder({ ...req, action:"save", output:project });
  await invoke("plugin:event|emit_to", {
    target:{ kind:"Webview", label:"main" }, event:"tauri://drag-drop",
    payload:{ paths:[project], position:{ x:350, y:280 } }
  });
  const title = page.locator('.builder-tools > span[title="Lights.fomodproj"]');
  await title.first().waitFor({ state:"attached" });
  await ready();
  const modName=page.locator("label").filter({hasText:/^Mod name/}).locator("input").first();
  assert.equal(await modName.inputValue(),req.title);
  await modName.fill("Edited Lights");
  await page.locator(".project-menu summary").evaluate(el=>el.click());
  await press("Undo edit · Ctrl+Z");
  assert.equal(await modName.inputValue(),req.title);
  await page.locator(".project-menu summary").evaluate(el=>el.click());
  await press("Redo edit · Ctrl+Y");
  assert.equal(await modName.inputValue(),"Edited Lights");
  await page.waitForFunction(()=>localStorage.getItem("sync.builder.recovery.1")?.includes("Edited Lights"));
  console.log("Builder undo, redo and local draft checkpoint passed");
  await press("Add page");
  await press("Add choice");
  const name=page.getByLabel("Choice name",{exact:true});
  await name.fill("Optional lights");
  await navigate("profiles");
  await navigate("author");
  assert.equal(await name.inputValue(),"Optional lights");
  await press("Quick Build");
  await delay(100);
  await press("Save Manifest");
  await press("FOMOD Builder");
  await ready();
  assert.equal(await name.inputValue(),"Optional lights");
  const mtime = fs.statSync(project).mtimeMs;
  await page.evaluate(() => window.dispatchEvent(
    new KeyboardEvent("keydown",{ key:"s", ctrlKey:true, cancelable:true })));
  await page.locator(".builder-status", {hasText:"Project saved"}).first().waitFor({state:"attached"});
  assert.notEqual(fs.statSync(project).mtimeMs, mtime, "Ctrl+S failed");
  const reopened=await builder({action:"studioOpen",project});
  const active=reopened.workspace.Downloads[0];
  assert.equal(active.Name,"Edited Lights");
  assert.equal(active.Choices[1].Name,"Optional lights");
  assert.equal(active.Choices[1].Group,active.Pages[0].Groups[0].Id);
  await press("Setup");
  await modName.fill("Toolbar save");
  await press("Save");
  await ready();
  assert.equal((await builder({action:"studioOpen",project})).workspace.Downloads[0].Name,"Toolbar save");
  await press("Validate");
  await ready();
  await press("Try installer");
  await ready();
  await page.getByText("Player or Server",{exact:false}).first().waitFor({state:"attached"});
  await page.locator(".builder-scroll label").filter({has:page.getByText("Player",{exact:true})}).locator("input").first().evaluate(el=>el.click());
  await ready();
  await press("Next");
  await page.getByText("Steam or Game Pass",{exact:false}).first().waitFor({state:"attached"});
  console.log("Installer simulation followed the player branch");
  for(let i=0;i<6;i++){
    await navigate("profiles");await delay(40);await navigate("author");await ready();
  }
  assert.equal(await title.count(),1);
  console.log("Inline choices, unsaved navigation, Ctrl+S, toolbar save and repeated page switches passed");
  const fresh=await builder({action:"studioOpen",project});
  // An empty option may be saved in a draft. Use the shared mapping for this single-file export.
  fresh.workspace.Downloads[0].Choices.splice(1);
  fresh.workspace.Downloads[0].Pages=[];
  const {outputs}=await builder({action:"studioExport",workspace:fresh.workspace,output:path.join(dir,"Lights.zip")});
  const result={output:outputs[0]};
  assert.equal(result.output, path.join(dir,"Lights_FOMOD.zip"));
  const archive = await invoke("inspect_mod_archive",{ archivePath:result.output });
  assert(archive.hasFomod && archive.fomod);
  await invoke("cancel_mod_inspection",{ tempExtractDir:archive.tempExtractDir });
  const detection = await builder({action:"studioAdd",sources:[result.output]});
  assert.equal(detection.installer,true);
  const imported = await builder({action:"studioImport",project:result.output});
  assert.equal(imported.workspace.Downloads[0].Name,"Toolbar save");
  console.log("Sync recognized and imported the exported installer without installing it");
  const jump=async text=>{
    await page.evaluate(()=>window.dispatchEvent(new KeyboardEvent("keydown",{key:"k",ctrlKey:true,cancelable:true})));
    const field=page.getByRole("textbox",{name:"Find a menu or setting"});
    await field.fill(text);
    await field.evaluate(el=>el.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true,cancelable:true})));
    await field.waitFor({state:"hidden"});
    await page.locator('nav[aria-label="Mod Author"]:visible button[aria-pressed=true]').filter({hasText:text}).waitFor({state:"visible"});
  };
  await jump("Quick Build");await jump("Save Manifest");await jump("FOMOD Builder");
  await ready();
  await press("Setup");
  await modName.fill("Unsaved draft");
  await invoke("plugin:window|close",{label:"main"});
  await press("Keep editing");
  assert.equal(await modName.inputValue(),"Unsaved draft");
  await press("Save");await ready();
  console.log("Author search destinations and unsaved close prompt passed");
  const art = async label=>{
    if(process.env.BUILDER_EVIDENCE)await page.screenshot({path:path.join(process.env.BUILDER_EVIDENCE,"builder-"+label+".png")});
  };
  const tab=label=>page.locator('.builder-body nav').getByRole("button",{name:label,exact:true}).evaluate(b=>b.click());
  const go=label=>page.locator(".builder-scroll").getByRole("button",{name:label,exact:true}).first().evaluate(b=>b.click());
  const search=async(text,online=false)=>{
    await page.getByLabel("Project link or search").fill(text);
    await go(online?"Search":"Use link offline");
    await ready();
    await page.getByText("Apply selected fields",{exact:true}).waitFor({state:"visible"});
  };
  await modName.fill("My unsaved title");
  await go("Pull info");
  await search("https://www.nexusmods.com/games/runescapedragonwilds/mods/1092/edit/general");
  await go("Apply selected fields");
  assert.equal(await modName.inputValue(),"My unsaved title");
  await tab("Metadata");
  await search("https://github.com/example/requirement");
  await go("Add requirement");await ready();
  await press("Save");await ready();
  const row=(await builder({action:"studioOpen",project})).workspace.Downloads[0];
  assert.equal(row.Name,"My unsaved title");
  assert.equal(row.Website,"https://www.nexusmods.com/runescapedragonwilds/mods/1092");
  assert.equal(row.Requirements[0].Url,"https://github.com/example/requirement");
  await tab("Updates");
  await page.getByText(/Sync .* includes FOMOD Builder 1\.6\.0/).waitFor({state:"visible"});
  assert.equal(await page.locator('button:visible').filter({hasText:"Advanced tools"}).count(),0);
  assert.equal(await page.getByLabel("Check both GitHub release feeds",{exact:false}).isChecked(),false);
  console.log("Offline metadata, requirement, preserving draft and bundled version passed");
  if(process.argv.includes("--builder-online")){
    page.setDefaultTimeout(50000);
    const checkFeed=async()=>{
      await go("Check for updates");
      await page.waitForFunction(()=>{
        const el=document.querySelector(".builder-scroll");
        const error=el.querySelector('[role=alert]');
        if(error)throw Error(error.textContent);
        return !!el.querySelector("label select option");
      },null,{polling:100,timeout:30000});
      await page.getByLabel("Release history").waitFor({state:"visible"});
    };
    await checkFeed();
    const notes=page.getByRole("region",{name:"Release notes"});
    if(await notes.count())assert.doesNotMatch(await notes.textContent(),/^## |\*\*portable\.exe\*\*/m);
    await art("updates");
    await go("Standalone Builder");await checkFeed();
    const config=await invoke("get_settings");
    assert(path.resolve(config.stagingDir).toLowerCase().startsWith(dir.toLowerCase()+path.sep),"Private staging required");
    await go("Download");
    await page.waitForFunction(()=>{
      const el=document.querySelector(".builder-scroll");
      const error=el.querySelector('[role=alert]');if(error)throw Error(error.textContent);
      return el.textContent.includes("Verified ·");
    },null,{polling:100,timeout:60000});
    const downloaded=path.join(config.stagingDir,"downloads","builder-updates","Builder");
    assert(fs.readdirSync(downloaded,{recursive:true}).some(name=>name.endsWith(".zip")));
    console.log("Both GitHub feeds and verified download to isolated staging passed");
    await tab("Metadata");
    await search("https://www.nexusmods.com/runescapedragonwilds/mods/939",true);
    await art("metadata");
    await search("https://github.com/gh0sted5456-us/Dragonwilds-Sync",true);
    await page.getByLabel("Metadata source").selectOption("curseforge");
    await search("1700528",true);
    await page.getByText("Mod Menu",{exact:true}).first().waitFor({state:"visible"});
    await go("Add requirement");await ready();await press("Save");await ready();
    const updated=(await builder({action:"studioOpen",project})).workspace.Downloads[0];
    assert.equal(updated.Requirements.length,2);
    assert.equal(updated.Name,"My unsaved title");
    console.log("Public catalogues returned metadata, saved without touching the existing name");
  }
  await page.locator(".project-menu summary").evaluate(b=>b.click());
  await press("Try an example");await ready();
  await page.locator(".builder-status").filter({hasText:"Sample project loaded"}).waitFor({state:"visible"});
  assert.equal(await modName.inputValue(),"Valley Lights");
  await page.locator(".project-menu summary").evaluate(b=>b.click());
  await press("Lights.fomodproj");
  await press("Discard");await ready();
  assert.equal(await modName.inputValue(),"My unsaved title");
  console.log("Example project and recent project reopening passed");
  await modName.fill("Recover unsaved fixture");
  await page.waitForFunction(()=>localStorage.getItem("sync.builder.recovery.1")?.includes("Recover unsaved fixture"));
  await page.reload();await navigate("author");
  await press("Recover draft");await ready();
  assert.equal(await modName.inputValue(),"Recover unsaved fixture");
  assert.equal((await builder({action:"studioOpen",project})).workspace.Downloads[0].Name,"My unsaved title");
  await page.locator(".project-menu summary").evaluate(b=>b.click());
  await press("New project");await press("Discard");await ready();
  console.log("Recovery after reload left saved project unchanged");
}

async function test() {
  assert.equal(process.platform, "win32");
  const app = path.resolve(process.env.CARGO_TARGET_DIR,"release/Dragonwilds Sync.exe");
  assert(fs.existsSync(app));
  const running = execFileSync("tasklist.exe",["/NH","/FO","CSV"],{ encoding:"utf8", windowsHide:true });
  assert(!/^"(Dragonwilds Sync|rsdw-sync-tauri)\.exe"/im.test(running), "Close Sync before running this test");
  const temp = fs.realpathSync(process.env.TEMP);
  const dir = fs.mkdtempSync(path.join(temp,"sync-fomod-test-"));
  const env = { ...process.env, LOCALAPPDATA:dir, APPDATA:dir, TEMP:dir, TMP:dir,
    RSDW_SYNC_DATA_DIR:dir, RSDW_SYNC_TEST_HIDDEN:"1",
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:"--remote-debugging-address=127.0.0.1 --remote-debugging-port=0 " +
      "--disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows " +
      '--host-resolver-rules="MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE tauri.localhost"' };
  delete env.WEBVIEW2_USER_DATA_FOLDER;
  const server = http.createServer((_, res) => res.end("Local test panel"));
  let child, browser, page;
  try {
    await new Promise(resolve => server.listen(0,"127.0.0.1",resolve));
    if(process.argv.includes("--companion"))require("./test-companion.cjs").seed(dir);
    if(process.argv.includes("--live-logs"))require("./test-live-logs.cjs").seed(dir);
    child = spawn(app,[],{ cwd:dir, env, windowsHide:true, stdio:"ignore" });
    const files = ["EBWebView",""].map(s => path.join(dir,"LauncherWebView",s,"DevToolsActivePort"));
    for (let i=0; i<150 && !files.some(fs.existsSync) && child.exitCode==null; i++) await delay(100);
    const portFile = files.find(fs.existsSync);
    assert(portFile,"No isolated WebView2 test session");
    const [port, endpoint] = fs.readFileSync(portFile,"utf8").trim().split(/\r?\n/);
    browser = await chromium.connectOverCDP("ws://127.0.0.1:"+port+endpoint,{ timeout:5000 });
    for (let i=0; i<80 && !page; i++) {
      page = browser.contexts()[0].pages().find(t => /^https?:\/\/tauri\.localhost\//.test(t.url()));
      if (!page) await delay(100);
    }
    assert(page,"No launcher WebView");
    const run = process.argv.includes("--steam-server") ? require("./test-steam-server.cjs") : process.argv.includes("--live-logs") ? require("./test-live-logs.cjs") : process.argv.includes("--companion") ? require("./test-companion.cjs").run : process.argv.includes("--server-updates") ? require("./test-server-updates.cjs") : process.argv.includes("--installed") ? require("./test-installed.cjs") : process.argv.includes("--launcher") ? require("./test-launcher.cjs") : exercise;
    await run(page,dir,"http://127.0.0.1:"+server.address().port+"/");
  } finally {
    if (page) await page.evaluate(() => window.__TAURI_INTERNALS__.invoke(
      "plugin:window|close",{ label:"main" })).catch(()=>{});
    if (browser) await browser.close().catch(()=>{});
    server.close();
    if (child) {
      for (let i=0; i<50 && child.exitCode==null; i++) await delay(100);
      if (child.exitCode==null) child.kill();
    }
    await delay(1000);
    assert(path.dirname(dir)===temp && fs.realpathSync(dir)===dir && path.basename(dir).startsWith("sync-fomod-test-"));
    fs.rmSync(dir,{ recursive:true, force:true, maxRetries:8 });
  }
}
test().catch(error => { console.error(error); process.exitCode=1; });
