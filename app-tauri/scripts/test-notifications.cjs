// Run offline with Playwright. No launcher data, accounts or provider network traffic.
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || "playwright");
const assert = require("node:assert/strict");
const js = require("esbuild").buildSync({
  bundle:true, write:false, jsx:"automatic", define:{"process.env.NODE_ENV":'"production"'},
  stdin:{resolveDir:process.cwd(),loader:"tsx",contents:`
    import { createRoot } from "react-dom/client";
    import { useState } from "react";
    import { NotificationNotch, useNotifications, NotificationOptions } from "./src/components/Notifications";
    window.calls=[];
    window.__TAURI_INTERNALS__={invoke:async(c,a)=>{
      if(c!=="search_nexus_mods")throw Error(c);
      window.calls.push(a.sourceFilter);
      return [{name:a.sourceFilter+" sample",modId:a.sourceFilter==="nexus"?1:-2,version:"1",updatedAt:"2026"}]
    }};
    function Demo(){
      const [on,toggle]=useState(false);
      useNotifications([{project:99,file:{fileId:12,version:"2"},installed:{name:"Test",version:"1"}}],true,location.hash!=="#no-key");
      return <><NotificationNotch open={on} setOpen={toggle} visit={(k,card)=>window.visit=[k,card?.modId]}/><NotificationOptions/></>
    }
    createRoot(document.body).render(<Demo/>);
  `},
}).outputFiles[0].text;

(async()=>{
  const browser=await chromium.launch({channel:"msedge",headless:true});
  try {
    const page=await browser.newPage();
    page.setDefaultTimeout(6000);
    await page.route("**/*",route=>route.fulfill({contentType:"text/html",body:"<html><body></body></html>"}));
    const load=async(hash="")=>{
      await page.goto("https://fixture.invalid/"+hash);
      await page.reload();
      await page.addScriptTag({content:js});
      await page.getByLabel("Nexus Mods news").waitFor();
    };
    const bell=page.getByRole("button",{name:"Notifications",exact:true});
    const calls=()=>page.evaluate(()=>window.calls);
    const tick=()=>page.evaluate(()=>document.dispatchEvent(new Event("visibilitychange")));
    await load();
    await tick();
    assert.deepEqual(await calls(),[]);
    await bell.click();
    await page.getByText("Test · 1 → 2").waitFor();
    await page.keyboard.press("Escape");
    await page.getByLabel("Installed mod updates").uncheck();
    await page.getByLabel("Nexus Mods news").check();
    await page.waitForFunction(()=>window.calls.length===1);
    await tick();
    assert.deepEqual(await calls(),["nexus"]);
    await bell.click();
    await page.getByText("nexus sample · 1").click();
    assert.deepEqual(await page.evaluate(()=>window.visit),["nexus",1]);
    await page.getByLabel("Nexus Mods news").uncheck();
    await page.getByLabel("CurseForge news").check();
    await load("#no-key");
    await tick();
    assert.deepEqual(await calls(),[]);
    assert.equal(await page.getByLabel("Installed mod updates").isChecked(),false);
    await load();
    await page.waitForFunction(()=>window.calls.length===1);
    assert.deepEqual(await calls(),["curseforge"]);
    await bell.click();
    await page.getByText("curseforge sample · 1").click();
    assert.deepEqual(await page.evaluate(()=>window.visit),["curseforge",-2]);
    await load();
    await page.waitForFunction(()=>window.calls.length===1);
    await bell.click();
    await page.getByText("No notifications this session.").waitFor();
    console.log("PASS notifications, provider opt-ins, key gating, navigation, preferences and deduplication");
  } finally { await browser.close(); }
})().catch(e=>{console.error(e);process.exitCode=1});
