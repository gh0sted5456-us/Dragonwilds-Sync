// Exercise review and confirmation against in-memory data. No game or Tauri process.
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || "playwright");
const assert=require("node:assert/strict");
const js=require("esbuild").buildSync({
  bundle:true,write:false,jsx:"automatic",define:{"process.env.NODE_ENV":'"production"'},
  stdin:{resolveDir:process.cwd(),loader:"tsx",contents:`
    import {createRoot} from "react-dom/client";
    import {DeploymentReview} from "./src/components/DeploymentReview";
    import {ConfirmationDialog} from "./src/components/ConfirmationDialog";
    const root=createRoot(document.body.appendChild(document.createElement("main")));
    const mod=(modId,version="1",lane="ue4ss_mod")=>({modId,version,lane,name:modId,folderName:modId,sortOrder:0,isMaster:false});
    const rows=[mod("off"),mod("on"),mod("changed","2"),mod("core","1","ue4ss_core")].map(m=>({modId:m.modId,enabled:m.modId==="off",modRecord:m}));
    window.calls=[];
    window.draw=(id,legacy)=>root.render(<>
      <ConfirmationDialog/>
      <DeploymentReview key={id+legacy} name="Fixtures" profileId="active" rows={rows} busy={false}
        restore={async(ids,enabled)=>window.calls.push({ids,enabled})} conflicts={[]}
        manifest={{profileName:"Fixtures",profileId:id,deployedAt:"2026-10-01T12:00:00Z",selection:legacy?undefined:[mod("on"),mod("changed"),mod("core","1","ue4ss_core"),mod("missing")]}}/>
    </>);
  `},
}).outputFiles[0].text;
(async()=>{
  const browser=await chromium.launch({channel:"msedge",headless:true});
  try{
    const page=await browser.newPage({viewport:{width:860,height:540}});
    await page.route("**/*",r=>r.abort());await page.setContent("<body></body>");
    await page.addScriptTag({content:js});page.setDefaultTimeout(3000);
    const press=name=>page.getByRole("button",{name}).first().click();
    for(const [id,legacy] of [["other",false],["active",true],["active",false]]){
      await page.evaluate(([p,l])=>window.draw(p,l),[id,legacy]);
      await press(/Review deployment/);
      if(id!=="active"||legacy){
        assert.equal(await page.getByText(/Restore enabled states/).count(),0);
        await press("Close panel");continue;
      }
      await press("Restore enabled states (2)");await press("Cancel");
      assert.deepEqual(await page.evaluate(()=>window.calls),[]);
      await press("Restore enabled states (2)");await press("Restore states");
      await page.getByText(/Restored 2/).waitFor();
      assert.deepEqual(await page.evaluate(()=>window.calls),[{ids:["off"],enabled:false},{ids:["on"],enabled:true}]);
      console.log("Restore state confirmation, cancellation, correct targets, changed versions, missing mods, core and cross-profile exclusions passed");
    }
  }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
