// Offline UI regression. Never launch or install a real package.
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||"playwright");
const assert=require("node:assert/strict");
const fs=require("node:fs"),path=require("node:path");
const js=require("esbuild").buildSync({
  bundle:true,write:false,jsx:"automatic",define:{"process.env.NODE_ENV":'"production"'},
  stdin:{resolveDir:process.cwd(),loader:"tsx",contents:`
    import {createRoot} from "react-dom/client";
    import {Home,Bell,ChevronDown} from "lucide-react";
    import {LauncherUpdate} from "./src/components/LauncherUpdate";
    const root=createRoot(document.body);
    window.calls=[];
    const original=window.setTimeout;
    window.setTimeout=(fn,ms)=>original(fn,ms===5000?25:ms);
    window.__TAURI_EVENT_PLUGIN_INTERNALS__={unregisterListener(){}};
    window.__TAURI_INTERNALS__={
      transformCallback:fn=>{window.progress=fn;return 1},
      invoke:async(cmd,args)=>{
        window.calls.push([cmd,args]);
        if(cmd==="launcher_update_check")return window.offer;
        if(cmd==="launcher_update_install"){
          window.progress({payload:50});
          await new Promise(resolve=>window.finish=resolve);
          throw "Update verification failed. Your launcher is unchanged.";
        }
        return 1;
      }
    };
    window.show=(key,busy=false)=>root.render(<div className="launcher-topbar" style={{height:50,background:"#101015",borderBottom:"1px solid #ffffff11"}}><div/><div className="home-slot"><div className="home-notch"><button><Home size={14}/><span>Home</span></button><button className="store-trigger"><ChevronDown size={15}/></button></div>
      <div className="home-notch notification-notch"><button aria-label="Notifications"><Bell size={15}/></button></div>
      <LauncherUpdate key={key} busy={busy} ready/></div><div/></div>);
    window.show(1);
  `},
}).outputFiles[0].text;
(async()=>{
  const browser=await chromium.launch({channel:"msedge",headless:true});
  try{
    const page=await browser.newPage({viewport:{width:1240,height:420}});
    page.setDefaultTimeout(4000);
    await page.route("**/*",r=>r.fulfill({contentType:"text/html",body:"<body style='background:#101015;color:white'></body>"}));
    await page.goto("https://fixture.invalid/");
    const css=fs.readdirSync("dist/assets").find(s=>/^index-.*css$/.test(s));
    await page.addStyleTag({path:"dist/assets/"+css});
    await page.addScriptTag({content:js});
    const btn=name=>page.getByRole("button",{name,exact:true});
    await page.waitForFunction(()=>window.calls.length);
    assert.equal(await page.locator(".update-notch").count(),0);
    await page.evaluate(()=>{
      window.offer={current:"0.2.21",version:"0.3.0",installed:false,size:55000000,notes:"Example release for offline testing."};
      window.show(2,true);
    });
    const open=()=>btn("Update Sync to v0.3.0").click();
    await open();
    await page.getByText(/Dragonwilds can stay open/).waitFor();
    assert(await btn("Update & restart Sync").isDisabled());
    await btn("Later").click();
    assert(!await page.evaluate(()=>window.calls.some(([k])=>k==="launcher_update_install")));
    await page.evaluate(()=>window.show(2,false));
    await open();
    if(process.env.BUILDER_EVIDENCE)await page.screenshot({path:path.join(process.env.BUILDER_EVIDENCE,"update-fixture.png")});
    await btn("Update & restart Sync").click();
    await page.getByText("Downloading… 50%").waitFor();
    assert(await btn("Update & restart Sync").isDisabled());
    await page.evaluate(()=>window.finish());
    await page.getByRole("alert").waitFor();
    assert.deepEqual(await page.evaluate(()=>window.calls.filter(([k])=>k==="launcher_update_install")),[["launcher_update_install",{version:"0.3.0"}]]);
    await btn("Later").click();
    console.log("Update notch, busy state, Later, progress, verification error and version-only handoff passed");
  }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
