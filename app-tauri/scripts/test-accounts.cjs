// Simulated providers only. No remote pages, keys or account changes.
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||"playwright");
const assert=require("node:assert/strict");
const js=require("esbuild").buildSync({
  bundle:true,write:false,jsx:"automatic",define:{"process.env.NODE_ENV":'"production"'},
  stdin:{resolveDir:process.cwd(),loader:"tsx",contents:`
    import {createRoot} from "react-dom/client";
    import {ApiKeyGuide} from "./src/components/ApiKeyGuide";
    const root=createRoot(document.body);
    window.calls=[];
    window.__TAURI_INTERNALS__={invoke:async(cmd,args)=>{
      if(cmd==="browser_privacy")return {nexus:false,curseforge:true};
      window.calls.push([cmd,args]);
      if(cmd==="check_provider_access")return "Fixture API verified";
      if(cmd==="set_provider_session" && window.block)throw Error("Close site tabs");
    }};
    window.show=(pending=false)=>root.render(<ApiKeyGuide accounts initial="nexus"
      connected={{nexus:true,curseforge:false}} pending={pending} save={()=>{throw Error("Unexpected save")}}
      close={()=>root.render(null)} />);
    window.show();
  `},
}).outputFiles[0].text;
(async()=>{
  const browser=await chromium.launch({channel:"msedge",headless:true});
  try{
    const page=await browser.newPage();
    page.setDefaultTimeout(4500);
    await page.route("**/*",r=>r.fulfill({contentType:"text/html",body:"<body></body>"}));
    await page.goto("https://fixture.invalid/");
    await page.addScriptTag({content:js});
    const btn=name=>page.getByRole("button",{name,exact:true});
    const calls=()=>page.evaluate(()=>window.calls);
    const remember=page.getByLabel("Remember this website session on this PC");
    await btn("Check API access").click();
    await page.getByText("Fixture API verified").waitFor();
    assert.deepEqual(await calls(),[["check_provider_access",{provider:"nexus"}]]);
    assert(!await remember.isChecked());
    await remember.check();
    await page.evaluate(()=>{window.block=true});
    await btn("Sign in to Nexus Mods").click();
    await page.getByRole("alert").waitFor();
    assert.equal((await calls()).length,2);
    await page.evaluate(()=>{window.block=false;window.calls=[]});
    await btn("Sign in to Nexus Mods").click();
    await page.locator("dialog").waitFor({state:"detached"});
    const results=await calls();
    assert.deepEqual(results[0],["set_provider_session",{provider:"nexus",remember:true}]);
    assert.equal(results[1][0],"browse_nexus");
    const login=new URL(results[1][1].page);
    assert.equal(login.origin+login.pathname,"https://users.nexusmods.com/login");
    assert.equal(login.searchParams.get("redirect_to"),"https://www.nexusmods.com/games/runescapedragonwilds/mods");
    await page.evaluate(()=>{window.calls=[];window.show()});
    await btn("CurseForge").click();
    await page.waitForFunction(()=>document.querySelector("input:checked"));
    assert.equal(await btn("Check API access").count(),0);
    await btn("Open CurseForge to sign in").click();
    await page.locator("dialog").waitFor({state:"detached"});
    assert.deepEqual(await calls(),[["browse_curseforge",{page:"https://www.curseforge.com/runescape-dragonwilds"}]]);
    await page.evaluate(()=>window.show(true));
    await page.getByText("Connect Nexus to continue").waitFor();
    assert.equal(await remember.count(),0);
    console.log("PASS account routes, explicit API check, privacy conflicts, per-provider isolation and pending NXM");
  } finally{await browser.close()}
})().catch(err=>{console.error(err);process.exitCode=1});
