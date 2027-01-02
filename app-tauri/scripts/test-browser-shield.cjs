// Offline tab events and mock WebView commands. No accounts, network or user data.
const { chromium }=require(process.env.PLAYWRIGHT_MODULE||"playwright");
const assert=require("node:assert/strict");
const js=require("esbuild").buildSync({
 bundle:true,write:false,jsx:"automatic",define:{"process.env.NODE_ENV":'"production"'},
 stdin:{resolveDir:process.cwd(),loader:"tsx",contents:`
  import {createRoot} from "react-dom/client";
  import {BrowserPrivacy} from "./src/components/BrowserPrivacy";
  import {ModWebTabs} from "./src/components/ModWebTabs";
  const root=createRoot(document.body.appendChild(document.createElement("main")));
  const handlers={};
  window.events={};window.actions=[];
  window.__TAURI_INTERNALS__={
    transformCallback:cb=>{const id=Object.keys(handlers).length+1;handlers[id]=cb;return id},
    invoke:async(cmd,args)=>{
      if(cmd==="plugin:event|listen"){window.events[args.event]=handlers[args.handler];return args.handler}
      if(cmd==="layout_provider_tab")return;
      if(cmd==="browser_privacy")return {webkitgtk:window.linux,blockAds:true,nexus:false,curseforge:false,nexusOptions:{},curseforgeOptions:{}};
      if(cmd==="plugin:event|unlisten")return;
      window.actions.push([cmd,args]);
      if(cmd==="set_tab_filter"&&window.reject)throw Error("Save failed");
    }
  };
  window.show=panel=>root.render(<ModWebTabs panel={panel} visible onCount={()=>{}} onShow={()=>{}}/>);
  window.show(false);
  window.__TAURI_EVENT_PLUGIN_INTERNALS__={unregisterListener(){}};
  window.privacy=linux=>{window.linux=linux;root.render(<BrowserPrivacy key={String(linux)}/>)};
  window.tab=(provider,id,host,title)=>window.events["provider-tab-opened"]({payload:{id,provider,filter:true,private:true,host,title}});
 `}}).outputFiles[0].text;
(async()=>{
 const browser=await chromium.launch({channel:"msedge",headless:true});
 try{
  const p=await browser.newPage();
  p.setDefaultTimeout(4500);
  await p.route("**/*",r=>r.fulfill({contentType:"text/html",body:"<body></body>"}));
  await p.goto("https://fixture.invalid/");
  await p.addScriptTag({content:js});
  await p.waitForFunction(()=>window.events["provider-tab-opened"]);
  await p.evaluate(()=>{
    window.tab("curseforge","cf","www.curseforge.com","Curse");
    window.tab("nexus","mods","www.nexusmods.com","Mods");
    window.tab("nexus","login","users.nexusmods.com","Attention Required! | Cloudflare");
  });
  const btn=name=>p.getByRole("button",{name});
  const tab=name=>p.getByRole("tab",{name,exact:true});
  await btn(/Open in browser/).click();
  assert.equal(await p.evaluate(()=>window.actions[0][1].url),"https://users.nexusmods.com/login");
  await btn("Ad blocker on").click();
  assert.equal(await btn("Ad blocker off").getAttribute("aria-pressed"),"false");
  assert.deepEqual(await p.evaluate(()=>window.actions[1]),["set_tab_filter",{id:"login",enabled:false}]);
  await tab("Mods").click();
  await btn("Ad blocker off").waitFor();
  await tab("Curse").click();
  await btn("Ad blocker on").waitFor();
  await p.evaluate(()=>window.reject=true);
  await btn("Ad blocker on").click();
  await p.getByText("Error: Save failed").waitFor();
  await btn("Ad blocker on").waitFor();
  await p.evaluate(()=>{window.show(true);window.tab("panel","lan","http://127.0.0.1","LAN")});
  await p.getByText("LAN",{exact:true}).waitFor();
  assert.equal(await btn(/Ad blocker/).count(),0);
  await p.evaluate(()=>window.privacy(true));
  await p.getByText("Hide ad spaces",{exact:true}).waitFor();
  assert.equal(await p.getByText("Save passwords",{exact:true}).count(),0);
  await p.getByLabel("Remember Nexus Mods sign-in").check();
  assert.equal(await p.evaluate(()=>window.actions.at(-1)[1].options.nexus),true);
  await p.evaluate(()=>window.privacy(false));
  await p.getByLabel("Block ads and trackers").waitFor();
  assert.equal(await p.getByText("Save passwords",{exact:true}).count(),2);
  console.log("Passed sign-in fallback, provider-scoped toolbar, LAN exclusion and WebKitGTK/WebView2 privacy settings.");
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
