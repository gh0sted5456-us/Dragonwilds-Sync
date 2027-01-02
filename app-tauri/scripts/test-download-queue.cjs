// Exercise the built UI with local assets and in-memory Tauri responses.
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||"playwright");
const assert=require("node:assert/strict");
const path=require("node:path");
(async()=>{
  const browser=await chromium.launch({channel:"msedge",headless:true});
  try {
    const page=await browser.newPage({viewport:{width:1270,height:760}});
    page.setDefaultTimeout(4000);
    page.on("pageerror",e=>console.log(e.message));
    await page.route("**/*",route=>{
      const u=new URL(route.request().url());
      const asset=u.pathname==="/"?"index.html":u.pathname.slice(1);
      if(u.origin!=="https://sync.test"||!/^([\w-]+\/)*[\w.-]+\.(js|html|css|png|webp|woff2|svg|jpg|ico)$/.test(asset))return route.abort();
      const file=path.join("dist",asset);
      return require("node:fs").existsSync(file)?route.fulfill({path:file}):route.abort();
    });
    await page.addInitScript(()=>{
      localStorage.setItem("dw_skip_intro","1");
      window.calls=[];
      window.__TAURI_EVENT_PLUGIN_INTERNALS__={unregisterListener(){}};
      window.__TAURI_INTERNALS__={
        metadata:{currentWindow:{label:"main"},currentWebview:{label:"main"}},
        transformCallback:()=>1,unregisterCallback(){},convertFileSrc:()=>"",
        invoke:async(cmd,args)=>{
          if(cmd==="get_settings")return {activePlatform:"steam",nexusApiKeyConfigured:true,setupPending:false};
          if(cmd==="list_profiles")return [{name:"Default",id:"p",active:true,storePlatform:"steam"}];
          if(cmd==="search_nexus_mods")return [{name:"Nest",author:"Example",modId:12,pageUrl:"https://example.invalid",summary:"Mod",downloads:20,endorsements:3}];
          if(cmd==="get_nexus_mod_files")return [1,2,3].map(fileId=>({fileId,name:"Archive "+fileId,fileName:fileId+".zip",version:"1",categoryName:fileId===1?"MAIN":"OPTIONAL",sizeKb:10}));
          if(cmd==="download_browser_file"){
            const n=args.fileId;
            window.calls.push(["download",args.modId,n]);
            const p={suggestedFolderName:"Test"+n,suggestedLane:"ue4ss_mod",detectedFilesPreview:["Scripts/main.lua"],reason:"Script",contentRoot:"fixture"};
            return {...p,payloads:[p],archiveName:n+".zip",suggestedName:"Test"+n,version:"1",author:"Example",sessionId:"test"+n,tempExtractDir:"test"+n};
          }
          if(cmd==="commit_mod_install"||cmd==="install_direct"){
            window.calls.push(["commit",args.source.project,args.source.file]);
            return {name:args.request.name};
          }
          if(cmd==="cancel_mod_inspection")window.calls.push(["cancel",args.tempExtractDir]);
          if(cmd.startsWith("take_pending_")||cmd==="get_deployment_manifest"||cmd==="audit_active_mod_directory")return null;
          return [];
        }
      };
    });
    await page.goto("https://sync.test/");
    const press=name=>page.getByRole("button",{name,exact:true}).first().click();
    await page.locator('aside [data-page="nexus"]').first().click();
    await press("Download");
    for(const n of [2,3])await page.getByRole("checkbox",{name:new RegExp("Archive "+n)}).check();
    await press("Download selected (3)");
    const install=page.getByRole("dialog",{name:"Install mod"});
    await install.getByText("1.zip",{exact:true}).first().waitFor();
    await install.locator('[data-provider="nexus"]').first().waitFor();
    assert.deepEqual(await page.evaluate(()=>window.calls),[["download",12,1]]);
    await install.locator('button[type="submit"]').first().click();
    await install.getByText("2.zip",{exact:true}).first().waitFor();
    await install.getByText("Cancel",{exact:true}).click();
    await install.waitFor({state:"hidden"});
    await page.waitForTimeout(250);
    assert.deepEqual(await page.evaluate(()=>window.calls),[["download",12,1],["commit",12,1],["download",12,2],["cancel","test2"]]);
    console.log("PASS: built launcher reviews main first, commits provider IDs and cancels remaining downloads");
  } finally {await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
