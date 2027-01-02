// Offline UI regression fixture. All native requests are mocked.
const assert=require("node:assert/strict");
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||"playwright");
const js=require("esbuild").buildSync({
  bundle:true,write:false,jsx:"automatic",define:{"process.env.NODE_ENV":'"production"'},
  stdin:{resolveDir:process.cwd(),loader:"tsx",contents:`
    import {createRoot} from "react-dom/client";
    import {ItemMenus} from "./src/components/ItemMenu";
    import {NetworkView} from "./src/views/NetworkView";
    import {ServerProfiles} from "./src/components/ServerProfiles";
    import {NexusBrowserView} from "./src/views/NexusBrowserView";
    import {useModCategories,usePaneFilters} from "./src/components/ModCategories";
    const root=createRoot(document.body.appendChild(document.createElement("main")));
    const profiles=[{id:"pc",name:"Gamer"},{id:"host",name:"Server",isServerProfile:true},{id:"remote",name:"Remote",syncEndpoint:"remote"}];
    const worlds=[{id:"world",profileId:"host",installDir:"F:/fixture",name:"Dedicated",modsEnabled:true}];
    const mods=[{id:"a",name:"Camp",enabled:true,version:"2",lane:"UE4SS",path:"Camp",serverLoader:false},
      {id:"b",name:"SettingsMenu",enabled:false,version:"10",lane:"UE4SS",path:"SettingsMenu",serverLoader:true}];
    window.calls=[];
    window.__TAURI_INTERNALS__={transformCallback:()=>1,invoke:async(cmd,args)=>{
      window.calls.push([cmd,args]);
      if(cmd==="create_profile")return {id:"new"};
      if(cmd==="list_server_worlds")return worlds;
      if(cmd==="list_nexus_categories")return [{id:1,name:"Crafting"}];
      if(cmd==="server_inventory")return mods.map(x=>({...x}));
      if(cmd==="server_storage")return {build:"123",engineLink:true,sharedFiles:2};
      if(cmd==="set_server_loader_role"){mods[0].serverLoader=args.enabled;mods[0].loaderOverride=true}
      return [];
    }};
    const share={status:{enabled:true,mods:[],peers:[],conflicts:[]},control:async(...args)=>{window.calls.push(args)},setError:()=>{}};
    function Filters({scope}){
      const f=useModCategories(false,scope);
      return <>{f.toolbar}<output>{f.organize(mods,m=>m).map(m=>m.name).join(",")}</output></>;
    }
    function SplitFilters(){
      const f=useModCategories(false,"installed");
      const a=usePaneFilters("installed","UE4SS",f.shared),b=usePaneFilters("installed","RuneSchema",f.shared);
      return <><section id="ue">{a.tools}</section><section id="rs">{b.tools}</section></>;
    }
    window.show=screen=>root.render(<ItemMenus>{
      screen==="split"?<SplitFilters/>:
      screen==="lan"?<NetworkView share={share} profiles={profiles} platform="steam" refresh={async()=>{}}/>:
      screen==="host"?<ServerProfiles modActions={{active:{},revision:0}} worlds={worlds} statuses={{world:{hasBinary:true}}} logs={{}}/>:
      screen==="catalog"?<NexusBrowserView installedMods={[]} nexusDownloads={[]} nexusConfigured curseforgeConfigured/>:
      <Filters key={screen} scope={screen}/>
    }</ItemMenus>);
    window.show("lan");
  `}}).outputFiles[0].text;
(async()=>{
 const browser=await chromium.launch({channel:"msedge",headless:true});
 try{
  const p=await browser.newPage();
  const errors=[];
  p.on("pageerror",e=>{console.error(e.message);errors.push(e.message)});
  p.setDefaultTimeout(4000);
  await p.route("**/*",r=>r.fulfill({contentType:"text/html",body:"<body></body>"}));
  // ItemMenus uses a fixed overlay that closes on scroll. Load the real layout utilities.
  const styles=require("node:fs").readdirSync("dist/assets").find(n=>/^index-.*\.css$/.test(n));
  const init=async()=>{
    await p.goto("https://fixture.invalid/");
    await p.addStyleTag({path:"dist/assets/"+styles});
    await p.addScriptTag({content:js});
  };
  const show=s=>p.evaluate(s=>window.show(s),s);
  const calls=()=>p.evaluate(()=>window.calls);
  const btn=name=>p.getByRole("button",{name,exact:true});
  const trust=p.getByLabel(/I trust everyone/);
  await init();
  assert(await p.getByLabel("Co-op",{exact:true}).isChecked());
  assert(await btn("Create pairing code").isDisabled());
  assert.deepEqual(await p.locator("select option").allTextContents(),["Create a separate profile","Gamer"]);
  await trust.check();await btn("Create pairing code").click();
  await p.waitForFunction(()=>window.calls.some(([n])=>n==="create"));
  assert.deepEqual((await calls()).find(([n])=>n==="create")[1],{profileId:"new",server:false,receiver:false,code:null});
  await btn("Join lobby").click();
  await p.locator("select").selectOption("pc");
  await trust.check();
  await p.getByLabel("Pairing code").fill("DW1-"+"a".repeat(43));
  assert(await btn("Join network profile").isDisabled());
  await trust.check();await btn("Join network profile").click();
  const join=(await calls()).find(([n])=>n==="join")[1];
  assert.equal(join.server,false);assert.equal(join.receiver,false);assert.equal(join.profileId,"pc");
  assert(!(await calls()).some(([n])=>n!=="list_server_worlds"&&/server|steamcmd/.test(n)));
  await btn("Create lobby").click();await p.getByLabel("Dedicated Server",{exact:true}).check();
  assert(await btn("Create pairing code").isDisabled());
  await p.locator("select").selectOption("host");await trust.check();
  await btn("Join lobby").click();assert(!(await trust.isChecked()));
  assert.equal(await p.getByLabel("Pairing code").inputValue(),"");
  await p.getByLabel("Pairing code").fill("DW1-"+"b".repeat(43));
  await p.locator("select").selectOption("host");await trust.check();await btn("Join network profile").click();
  assert((await calls()).filter(([n])=>n==="join").at(-1)[1].receiver);
  console.log("Co-op create and join, trust resets and dedicated receiver passed");
  await show("installed");
  const sort=p.getByLabel("Sort mods"),status=p.getByLabel("Filter by mod status");
  await sort.selectOption("version");
  assert.equal(await p.locator("output").innerText(),"SettingsMenu,Camp");
  await status.selectOption("disabled");assert.equal(await p.locator("output").innerText(),"SettingsMenu");
  await show("catalog");
  await p.getByLabel("Mod search category").selectOption("Crafting");
  await p.getByLabel("Sort search results").selectOption("updated");
  await init();await show("catalog");
  await p.waitForFunction(()=>window.calls.some(([n,a])=>n==="search_nexus_mods"&&a.sortBy==="updated"&&a.category==="Crafting"));
  await show("profile");assert.equal(await sort.inputValue(),"default");
  await show("installed");await p.getByText("SettingsMenu",{exact:true}).waitFor();
  assert.equal(await sort.inputValue(),"version");assert.equal(await status.inputValue(),"disabled");
  console.log("Reload and separate mod list and search preferences passed");
  await show("split");
  const ue=p.locator("#ue"),rs=p.locator("#rs");
  await ue.getByLabel("Sort mods").selectOption("asc");
  await rs.getByLabel("Filter by mod status").selectOption("disabled");
  await ue.getByLabel("Filter UE4SS").fill("Camp");
  await show("installed");await p.locator("output").waitFor();await show("split");
  assert.equal(await ue.getByLabel("Sort mods").inputValue(),"asc");
  assert.equal(await rs.getByLabel("Sort mods").inputValue(),"default");
  assert.equal(await ue.getByLabel("Filter UE4SS").inputValue(),"Camp");
  assert.equal(await rs.getByLabel("Filter RuneSchema").inputValue(),"");
  assert.equal(await ue.getByLabel("Filter by mod status").inputValue(),"all");
  assert.equal(await rs.getByLabel("Filter by mod status").inputValue(),"disabled");
  console.log("Independent split-pane controls passed");
  await show("host");
  await p.getByText(/Default loader/).waitFor();
  await p.getByRole("button",{name:"Actions for Camp"}).click();
  await p.getByRole("menuitem",{name:"Elevate to server loader"}).click();
  await p.getByText(/Profile override/).waitFor();
  await btn("Storage").click();await p.getByText(/Steam build 123/).waitFor();
  assert.deepEqual(errors,[]);
  console.log("Host promotion and shared storage status passed");
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
