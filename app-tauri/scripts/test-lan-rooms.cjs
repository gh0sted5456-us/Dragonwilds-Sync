// Offline renderer checks. No network shares, credentials, game or host involved.
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||"playwright");
const assert=require("node:assert/strict");
const js=require("esbuild").buildSync({
 bundle:true,write:false,jsx:"automatic",define:{"process.env.NODE_ENV":'"production"'},
 stdin:{resolveDir:process.cwd(),loader:"tsx",contents:`
  import {createRoot} from "react-dom/client";
  import {ItemMenus} from "./src/components/ItemMenu";
  import {NetworkView,ServerPushReview} from "./src/views/NetworkView";
  import {TopBar} from "./src/components/TopBar";
  const root=createRoot(document.body.appendChild(document.createElement("main")));
  const group="0123456789abcdef01234567";
  const host={ip:"192.168.1.42",index:3,group,role:"server"};
  window.calls=[];
  window.__TAURI_INTERNALS__={metadata:{currentWindow:{label:"main"}},transformCallback:()=>1,invoke:async(cmd,args)=>{
    window.calls.push([cmd,args]);
    if(cmd==="network_rooms")return [host];
    if(cmd==="verify_room"){
      if(args.code?.includes("zzz"))throw Error("That code doesn’t match the selected room.");
      return host;
    }
    if(cmd==="create_profile")return {id:"profile"};
    if(cmd==="list_server_worlds")return [{id:"local",name:"Steam Server",profileId:"dedicated",modsEnabled:true,inherited:true,installDir:"F:/fixture"}];
    return 1;
  }};
  const peers=[{ip:host.ip,pingMs:3,server:true,receiver:true},...[9,71,170].map((pingMs,i)=>({ip:"192.168.1."+(10+i),pingMs,creator:false}))];
  const profile={id:"profile",name:"Network mods"};
  window.show=(paired,review=false)=>{
    const share={status:{enabled:true,incoming:review?{id:"review",ip:"192.168.1.10",name:"Steam server",path:"D:/Server",replacements:0,mods:[{lane:"UE4SS",folder:"Camp",name:"Camp",version:"1",enabled:true,files:1,bytes:12}]}:null,localIps:["192.168.1.11"],mods:[{name:"Camp",folder:"Camp",version:"1",serverReady:true,bytes:12,enabled:true}],peers:[],conflicts:[],...(paired?{profileId:profile.id,peers,group,revision:"testing",message:"Profile checked"}:{})},
      control:(cmd,args)=>{window.calls.push([cmd,args]);if(cmd==="join"){window.show(true);return {profileId:"profile"}}},setError:e=>window.error=e};
    root.render(<ItemMenus>
      <ServerPushReview share={share}/>
      <TopBar home={false} direct profiles={[profile]} activeStore="steam" installations={[]} notifications={<button>Alerts</button>}/>
      <NetworkView share={share} profiles={[profile,{id:"dedicated",isServerProfile:true}]}  refresh={async()=>{}} platform="steam"/>
    </ItemMenus>);
  };
  window.show(false);
 `}}).outputFiles[0].text;
(async()=>{
 const browser=await chromium.launch({channel:"msedge",headless:true});
 try{
  const p=await browser.newPage({viewport:{width:1080,height:680}});
  const errors=[];p.on("pageerror",e=>{errors.push(e.message);console.error(e.message)});
  p.setDefaultTimeout(5000);
  await p.route("**/*",r=>r.fulfill({contentType:"text/html",body:'<body style="padding:24px;background:#0d0e12;color:#eee"></body>'}));
  await p.goto("https://fixture.invalid/");
  const styles=require("node:fs").readdirSync("dist/assets").find(n=>/^index-.*\.css$/.test(n));
  await p.addStyleTag({path:"dist/assets/"+styles});
  await p.addScriptTag({content:js});
  const btn=name=>p.getByRole("button",{name,exact:true});
  const calls=()=>p.evaluate(()=>window.calls);
  await btn("Join room").click();
  assert.equal(await p.getByLabel("Host IP").inputValue(),"192.168.1.42");
  const trust=p.getByLabel(/I trust everyone/);
  assert(!await trust.isChecked());
  assert(await p.getByLabel("Co-op",{exact:true}).isChecked());
  await p.getByLabel("Pairing code").fill("DW1-"+"z".repeat(43));
  await trust.check();
  await btn("Join network profile").click();
  await p.waitForFunction(()=>window.error?.includes("doesn’t match"));
  assert(!(await calls()).some(([c])=>c==="create_profile"||c==="join"));
  await p.getByLabel("Pairing code").fill("DW1-"+"a".repeat(43));
  assert(!await trust.isChecked());
  await trust.check();await btn("Join network profile").click();
  await p.getByText("4 connected").waitFor();
  assert.equal((await calls()).find(([c])=>c==="join")[1].endpoint.index,3);
  assert(await p.locator(".lucide-crown").count()===1);
  assert.match(await p.getByText("192.168.1.42",{exact:true}).getAttribute("class"),/text-amber/);
  for(const [label,color] of [["Good · 9 ms","emerald"],["Poor · 71 ms","yellow"],["Bad · 170 ms","red"]]){
    assert((await p.getByText(label,{exact:true}).getAttribute("class")).includes(color));
  }
  assert(await btn("Push to server").isEnabled());
  for(const width of [860,1230]){
    await p.setViewportSize({width,height:790});
    await p.locator("header").scrollIntoViewIfNeeded();
    const result=await p.evaluate(()=>{
      const profile=document.querySelector("header select").getBoundingClientRect();
      const home=document.querySelector(".home-slot").getBoundingClientRect();
      const y=profile.top+profile.height/2;
      const draggable=x=>document.elementFromPoint(x,y).hasAttribute("data-tauri-drag-region");
      return [draggable((profile.right+home.left)/2),draggable(profile.left+12),draggable(home.left+18)];
    });
    assert.deepEqual(result,[true,false,false]);
  }
  assert.equal(await p.locator(".home-notch .notch-action").count(),1);
  assert.equal(await p.locator(".home-notch .store-trigger").count(),0);
  await btn("Push to server").click();
  assert.equal((await calls()).find(([n])=>n==="push")[1].address,"192.168.1.42");
  await p.evaluate(()=>window.show(true,true));
  await btn("Accept & stage").click();
  assert.equal((await calls()).find(([n])=>n==="approve")[1].requestId,"review");
  await p.evaluate(()=>window.show(true,false));
  await btn("Create lobby").click();
  assert(await btn("Create pairing code").isDisabled());
  await btn("Cancel").click();
  await btn("Join lobby").click();
  await btn("Cancel").click();
  assert(!(await calls()).some(([n])=>n==="leave"));
  await p.getByLabel("Receiving server").selectOption("dedicated");
  assert(await btn("Receive on server").isDisabled());
  await p.getByLabel(/I trust this lobby/).check();
  await btn("Receive on server").click();
  const target=(await calls()).find(([n])=>n==="receive")[1];
  assert.equal(target.profileId,"dedicated");assert.equal(target.replaceGroup,"0123456789abcdef01234567");
  if(process.env.ROOM_SCREENSHOT)await p.screenshot({path:process.env.ROOM_SCREENSHOT});
  assert.deepEqual(errors,[]);
  console.log("LAN picker, preflight, trust, host crown, client latency and title bar hit targets passed.");
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
