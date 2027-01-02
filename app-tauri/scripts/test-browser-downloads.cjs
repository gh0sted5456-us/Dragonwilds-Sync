// Run with PLAYWRIGHT_MODULE pointing at a local Playwright installation.
// All provider responses are fixtures. No credentials or game files are used.
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || "playwright");
const assert = require("node:assert/strict");
const app = require("esbuild").buildSync({
  write:false, bundle:true, jsx:"automatic", define:{"process.env.NODE_ENV":'"production"'},
  stdin:{resolveDir:process.cwd(),loader:"tsx",contents:`
    import { createRoot } from "react-dom/client";
    import { NexusBrowserView } from "./src/views/NexusBrowserView";
    const root = createRoot(document.body.appendChild(document.createElement("main")));
    const card = {name:"Nest",version:"1",modId:12,downloads:3,endorsements:1,author:"Example",
      pageUrl:"https://www.nexusmods.com/runescapedragonwilds/mods/12",summary:"Test",requirements:[],sources:["nexus"]};
    window.__TAURI_INTERNALS__ = {invoke:async(cmd,args)=>{
      if(cmd==="search_nexus_mods")return [window.card];
      if(cmd==="get_nexus_mod_files")return window.files[args.modId] || [];
      return [];
    }};
    window.show = ({nx=true,cf=false,merged=false,onlyCF=false,files,fail=false})=>{
      const curseforgeUrl="https://www.curseforge.com/runescape-dragonwilds/mods/nest";
      window.card=onlyCF?{...card,modId:-23,pageUrl:curseforgeUrl,sources:["curseforge"]}:
        merged?{...card,curseforgeModId:23,curseforgeUrl,sources:["nexus","curseforge"]}:card;
      window.files=files;
      window.calls=[];
      root.render(<NexusBrowserView key={Math.random()} installedMods={[]} nexusDownloads={[]}
        nexusConfigured={nx} curseforgeConfigured={cf} tabCount={0}
        onDownloadBatch={async(...args)=>{window.calls.push(args);if(fail)throw Error("Use the provider file page")}}/>);
    };
  `},
}).outputFiles[0].text;

(async()=>{
  const browser=await chromium.launch({channel:"msedge",headless:true});
  try {
    const page=await browser.newPage();
    page.setDefaultTimeout(4500);
    page.on("pageerror", e=>console.error(e.message));
    await page.route("**/*",route=>route.abort());
    await page.route("https://fixture.invalid/",route=>route.fulfill({status:200,contentType:"text/html",body:"<body></body>"}));
    await page.goto("https://fixture.invalid/");
    await page.addScriptTag({content:app});
    const button=name=>page.getByRole("button",{name,exact:true});
    const dl=button("Download"), files=button("Files for Nest");
    const show=async options=>{
      await page.evaluate(o=>window.show(o),options);
      await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
      await files.waitFor();
    };
    const verify=async expected=>{
      await page.waitForFunction(()=>window.calls.length>0);
      assert.deepEqual(await page.evaluate(()=>window.calls),[expected]);
    };
    const file=(fileId,categoryName="MAIN",primary=false,description="")=>({
      fileId, categoryName, primary, name:"Archive "+fileId, fileName:fileId+".zip",version:"2",sizeKb:100,description
    });
    const main=file(1), cf=file(8,"CURSEFORGE",true,"https://example.invalid/mod.zip");
    await show({nx:false,files:{12:[main]}});
    assert.equal(await dl.count(),0);
    await button("Bookmark Nest").first().click();
    await button("Saved · 1").click();
    assert.equal(await button("Bookmark Nest").first().getAttribute("aria-pressed"),"true");
    await button("Bookmark Nest").first().click();
    await button("Saved · 0").click();
    console.log("Saving, opening and removing a bookmark passed");
    await files.click();
    await button("Set up API keys").waitFor();
    await show({files:{12:[main,file(3,"ARCHIVED"),file(7,"OLD_VERSION"),main]}});
    await dl.click();
    await verify([12,1,[]]);
    await show({files:{12:[file(3,"MISCELLANEOUS"),file(2,"OPTIONAL"),main,file(5,"REMOVED")]}});
    await page.getByTitle("List view").click();
    await dl.click();
    await button("Download selected (1)").waitFor();
    assert.equal(await page.getByRole("checkbox").count(),3);
    await page.getByRole("checkbox",{name:/Archive 2/}).check();
    await button("Download selected (2)").click();
    await verify([12,1,[2]]);
    await show({files:{12:[main,file(6)]}});
    await dl.click();
    assert(await button("Download selected (0)").isDisabled());
    await page.getByRole("checkbox",{name:/Archive 1/}).check();
    await page.getByRole("checkbox",{name:/Archive 6/}).check();
    await button("Download selected (1)").click();
    await verify([12,6,[]]);
    await show({merged:true,cf:true,files:{12:[main,file(6,"MAIN",true)],"-23":[cf]}});
    await dl.click();
    await page.locator("dialog label").filter({hasText:"Archive 6"}).getByText("Primary").waitFor();
    await page.locator("dialog button[data-provider],dialog button").filter({hasText:"CurseForge"}).click();
    await page.getByRole("checkbox",{name:/Archive 8/}).waitFor();
    await button("Download selected (1)").click();
    await verify([-23,8,[]]);
    await show({nx:false,cf:true,onlyCF:true,files:{"-23":[cf]}});
    await dl.click();
    await verify([-23,8,[]]);
    await show({nx:false,cf:true,merged:true,files:{"-23":[{...cf,description:""}]}});
    await dl.click();
    assert(await page.getByRole("checkbox",{name:/Archive 8/}).isDisabled());
    await button("File page").waitFor();
    assert.deepEqual(await page.evaluate(()=>window.calls),[]);
    await show({fail:true,files:{12:[main]}});
    await dl.click();
    await page.getByRole("alert").waitFor();
    await button("File page").waitFor();
    await verify([12,1,[]]);
    console.log("PASS: eight Mod Browser scenarios with offline provider fixtures");
  } finally {await browser.close()}
})().catch(error=>{console.error(error);process.exitCode=1});
