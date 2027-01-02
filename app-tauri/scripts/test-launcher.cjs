// Packaged, isolated WebView2 checks. Times are warm reloads, not cold starts.
const assert = require("node:assert/strict");
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

module.exports = async function exercise(page){
  page.setDefaultTimeout(10000);
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message.slice(0,85)));
  await page.evaluate(()=>localStorage.setItem("dw_skip_intro","1"));
  await page.addInitScript(()=>{
    window.stalls=[];
    new PerformanceObserver(list=>window.stalls.push(...list.getEntries().map(e=>Math.round(e.duration)))).observe({type:'longtask',buffered:true});
    window.readiness={};
    new MutationObserver(()=>{
      const t=Math.round(performance.now());
      if(document.querySelector('main'))window.readiness.shell??=t;
      if(document.querySelector('dialog[data-setup-guide][open]'))window.readiness.setup??=t;
      if(document.body?.innerText.includes("Default Modded"))window.readiness.profile??=t;
    }).observe(document,{childList:true,subtree:true,characterData:true});
  });
  await page.reload();
  const skip=page.getByRole("button",{name:"Skip setup"});
  await skip.waitFor({state:"attached"});
  console.log('Setup displayed',await page.evaluate(()=>Math.round(performance.now())));
  await skip.evaluate(b=>b.click());
  await page.waitForTimeout(1200);
  const stats=()=>page.evaluate(()=>({marks:window.readiness,stalls:window.stalls.splice(0)}));
  console.log('Setup',JSON.stringify(await stats()));
  for(let i=0;i<5;i++){
    await page.reload();
    await page.waitForTimeout(1050);
    const s=await stats();
    assert(s.marks.profile,"Default profile did not appear");
    console.log('Startup',JSON.stringify(s));
  }
  const cdp=await page.context().newCDPSession(page);
  await cdp.send("Emulation.setDeviceMetricsOverride",{width:860,height:540,deviceScaleFactor:1,mobile:false});
  for(const tab of ["settings","saves","captures","sync","servers","crashes","about","profiles"]){
    await page.locator('aside [data-page="'+tab+'"]').first().evaluate(e=>e.click());
    await delay(650);
    const info=await page.evaluate(()=>{
      const main=document.querySelector("main");
      const buttons=[...document.querySelectorAll('button:enabled')].filter(e=>e.getClientRects().length&&!e.closest('[inert]'));
      return {over:main.scrollWidth-main.clientWidth, blank:buttons.filter(b=>!b.innerText.trim()&&!b.title&&!b.getAttribute('aria-label')).length,
       overflow:buttons.filter(b=>b.getBoundingClientRect().right>innerWidth+1).length};
    });
    assert.equal(info.over,0,tab+" horizontal overflow");
    assert.equal(info.overflow,0,tab+" off-screen controls");
    console.log(tab,JSON.stringify(info),JSON.stringify(await stats()));
  }

  const press=async el=>el.first().evaluate(b=>b.click());
  const go=async tab=>{await press(page.locator('aside [data-page="'+tab+'"]'));await delay(380)};
  const select=page.getByLabel("Profile",{exact:true});
  await go("saves");
  await press(page.getByRole("button",{name:"Convert",exact:true}));
  await go("settings");
  await page.evaluate(()=>window.dispatchEvent(new KeyboardEvent("keydown",{altKey:true,key:"ArrowLeft"})));
  await page.locator('main[data-page=saves] button[aria-pressed=true]').filter({hasText:"Convert"}).first().waitFor({state:"attached"});
  await page.evaluate(()=>window.dispatchEvent(new MouseEvent("mouseup",{button:4})));
  await page.locator('main[data-page=settings]').waitFor({state:"attached"});
  await go("profiles");
  console.log("Keyboard back, mouse forward and saved submenu passed");
  const authorLink=page.locator('aside [data-page="author"]');
  await authorLink.dispatchEvent("contextmenu",{clientX:45,clientY:100});
  await press(page.getByRole("menuitem",{name:"Pin to top"}));
  await page.waitForFunction(()=>document.querySelector("aside nav [data-page]")?.dataset.page==="author");
  await authorLink.dispatchEvent("contextmenu",{clientX:45,clientY:100});
  await press(page.getByRole("menuitem",{name:"Hide from sidebar"}));
  await authorLink.waitFor({state:"detached"});
  await page.locator("aside [aria-keyshortcuts='Control+k']").dispatchEvent("contextmenu",{clientX:45,clientY:100});
  await press(page.getByRole("menuitem",{name:"Reset sidebar"}));
  await authorLink.waitFor({state:"visible"});
  console.log("Sidebar pin, hide and reset passed");
  const times=[];
  for(let i=0;i<8;i++){
    times.push(await select.evaluate(async (el,i)=>{
      const t=performance.now(),id=el.options[1+(i+1)%2].value;
      el.value=id;el.dispatchEvent(new Event("change",{bubbles:true}));
      await new Promise(r=>setTimeout(r,0));
      while(el.disabled||el.value!==id){
        if(performance.now()-t>4000)throw Error("Profile switch timed out");
        await new Promise(r=>setTimeout(r,2));
      }
      return Math.round(performance.now()-t);
    },i));
  }
  console.log("Profile switches",times);
  await go("settings");
  const folder=page.getByLabel('Game folder',{exact:true});
  const setText=async (el,value)=>el.evaluate((input,v)=>{
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,v);
    input.dispatchEvent(new Event('input',{bubbles:true}));
  },value);
  await setText(folder,"F:/Test draft");
  await delay(120);
  const nav=page.locator('nav[aria-label="Settings categories"]');
  const category=async name=>{await press(nav.getByRole('button',{name}));await delay(180)};
  await category('Launch & HUD');
  assert.equal(await page.locator('#settings-captures fieldset').count(),0);
  const checkbox=page.getByLabel("Show in-game HUD");
  await press(checkbox);
  await category('Captures & sharing');
  await category('Launch & HUD');
  assert(await checkbox.isChecked());
  await category('Game setup');
  assert.equal(await folder.inputValue(),'F:/Test draft');
  for(const button of await nav.locator("button").all()){
    await press(button);await delay(150);
    const dims=await page.evaluate(()=>{
      const m=document.querySelector('main'),target=document.querySelector("nav[aria-label='Settings categories'] [aria-current=true]").getAttribute('aria-controls');
      return [target,document.getElementById(target)?.clientHeight??0,m.scrollWidth-m.clientWidth, m.scrollTop];
    });
    console.log("Category",dims);assert(dims[1]>0);assert.equal(dims[2],0);
  }
  await setText(page.getByLabel("Search settings"),"nexus");
  await delay(160);
  assert.equal(await nav.locator("button").count(),2);
  await category("Mod sources");
  const fingerprint=page.getByRole("checkbox",{name:"Fingerprint save references"});
  assert.equal(await fingerprint.isChecked(),false);
  await press(fingerprint);
  assert.equal(await page.evaluate(()=>localStorage.getItem("sync.scan.save.ids")),"on");
  await press(fingerprint);
  await press(page.locator("button[aria-haspopup=dialog][aria-label=Notifications]"));
  const inbox=page.getByRole("dialog",{name:"Notifications",exact:true});
  await press(inbox.getByLabel("Notification settings"));
  const check=inbox.getByRole("checkbox",{name:"Installed mod updates"});
  await press(check);
  assert(!await check.isChecked());
  assert(!await inbox.getByLabel("Nexus Mods news").isChecked());
  assert(!await inbox.getByLabel("CurseForge news").isChecked());
  await press(inbox.getByLabel("Close notifications"));
  await category("Notifications");
  assert(!await page.getByRole("checkbox",{name:"Installed mod updates"}).isChecked());
  await category("Mod sources");
  console.log("Notch preferences and scan default in settings passed");
  await press(page.getByRole("button",{name:/Manage account for Nexus Mods/}));
  const account=page.getByRole("dialog",{name:"Mod accounts"});
  await account.getByText("Sign in to Nexus Mods",{exact:true}).waitFor();
  const remembered=account.getByLabel("Remember this website session on this PC");
  await page.waitForFunction(()=>document.querySelector("[data-key-setup] input[type=checkbox]:enabled"));
  if(process.env.BUILDER_EVIDENCE)await page.screenshot({path:require("path").join(process.env.BUILDER_EVIDENCE,"builder-accounts.png")});
  const prev=await remembered.isChecked();
  await press(remembered);
  assert.equal(await remembered.isChecked(),!prev);
  await press(account.getByRole("button",{name:/^CurseForge/}));
  await account.getByText("Open CurseForge to sign in",{exact:true}).waitFor();
  await press(account.getByRole("button",{name:/^Nexus Mods/}));
  await page.waitForFunction(()=>document.querySelector("[data-key-setup] input[type=checkbox]:enabled"));
  assert.equal(await remembered.isChecked(),prev);
  await press(account.getByRole("button",{name:/^(Set up|Manage) API key$/}));
  await press(page.getByRole("button",{name:/Back to account/}));
  await press(account.getByRole("button",{name:"Close setup"}));
  console.log("Packaged account switch, private session draft isolation and API guide passed");
  const find=async (q,label)=>{
    await page.evaluate(()=>window.dispatchEvent(new KeyboardEvent("keydown",{ctrlKey:true,key:"k"})));
    const d=page.locator('dialog[aria-label="Find in Sync"]');
    await setText(d.locator("input"),q);
    await press(d.locator("button").filter({hasText:label}).first());
    await delay(380);
  };
  await find("Ollama","AI chat");
  assert.equal(await nav.locator("[aria-current=true]").getAttribute("aria-controls"),"settings-chat");
  await find("clean save","Clean Save");
  await page.locator("[data-clean-save]").waitFor({state:"attached"});
  await page.evaluate(()=>window.__TAURI_INTERNALS__.invoke("plugin:event|emit_to",{target:{kind:"Webview",label:"main"},event:"tauri://drag-drop",payload:{paths:["F:/Test/example.sav"],position:{x:300,y:180}}}));
  await delay(200);
  assert.equal(await page.getByLabel("Character save",{exact:true}).inputValue(),"F:/Test/example.sav");
  const path=require("node:path"),fs=require("node:fs");
  const evidence=path.join(process.env.CARGO_TARGET_DIR,"../launcher-evidence");
  fs.mkdirSync(evidence,{recursive:true});
  await page.screenshot({path:path.join(evidence,"cleanup-0210.png")});
  await find("crash","Help Center");
  await press(page.getByRole("button",{name:"AI chat",exact:true}));
  const chat=page.locator('dialog[aria-label="Support chat"]');
  await chat.waitFor({state:"attached"});
  await delay(180);
  assert(await chat.getByRole("button",{name:"Send",exact:true}).isDisabled());
  assert(await chat.evaluate(el=>el.scrollWidth===el.clientWidth && el.querySelector('[title="Ctrl+Enter"]').getBoundingClientRect().bottom<=el.getBoundingClientRect().bottom));
  await page.screenshot({path:path.join(evidence,"chat-0210.png")});
  await assert.rejects(page.evaluate(()=>window.__TAURI_INTERNALS__.invoke("support_chat",{request:{
    provider:"ollama",model:"fixture",focus:"player",length:"short",confirmed:false,files:[],messages:[{role:"user",text:"Unapproved test"}]
  }})),/confirm the conversation/);
  await press(chat.getByLabel("Close chat"));
  console.log("Find in Sync, settings search, dropped save routing and chat passed");
  await go('about');
  await press(page.getByText('Privacy & data sharing'));
  await delay(200);
  assert.equal(await page.getByLabel("Privacy guidance by region").locator("option").count(),7);
  await go("saves");
  await press(page.getByRole('button',{name:"Convert",exact:true}));
  await delay(250);
  await go("profiles");
  await press(page.locator('button[data-page="home"]'));await delay(600);
  assert.equal(await page.locator(".home-drawer").getAttribute("data-open"),"true");
  await press(page.locator('button[data-page="home"]'));await delay(350);
  assert.equal(await page.locator(".home-drawer").evaluate(el=>getComputedStyle(el).visibility),"hidden");
  assert.deepEqual(errors,[]);
  console.log("Settings drafts, privacy and Home passed");
  // Host resolution is blocked in test-docked-builder. No credentials or live sign-in.
  await go("nexus");
  const accounts=page.getByRole("button",{name:"Accounts",exact:true});
  await press(accounts);
  const enter=async name=>{
    const button=account.getByRole("button",{name,exact:true});
    await button.waitFor();
    await page.waitForFunction(()=>document.querySelector("[data-key-setup] input[type=checkbox]:enabled"));
    await press(button);
    await account.waitFor({state:"hidden"});
  };
  await enter("Sign in to Nexus Mods");
  const web=page.getByLabel("Mod websites");
  await web.getByText("users.nexusmods.com",{exact:true}).last().waitFor();
  await press(web.getByRole("button",{name:"Accounts",exact:true}));
  await press(account.getByRole("button",{name:/^CurseForge/}));
  await enter("Open CurseForge to sign in");
  await web.getByText("www.curseforge.com",{exact:true}).last().waitFor();
  assert.equal(await web.getByRole("tab").count(),2);
  for(const count of [2,1]){
    await press(web.getByTitle("Close tab").last());
    await page.waitForFunction(n=>document.querySelectorAll('[aria-label="Open mod pages"] [role="tab"]').length<n,count);
  }
  await press(web.getByRole("button",{name:"Catalog",exact:true}));
  await delay(1200);
  assert.deepEqual(errors,[]);
  console.log("Both account routes opened distinct internal WWW tabs in the offline launcher");
};
