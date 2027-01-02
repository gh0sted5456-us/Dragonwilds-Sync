// In-memory providers only. No account, real logs, external requests or disk writes.
const {chromium}=require(process.env.PLAYWRIGHT_MODULE);
const assert=require("node:assert/strict");
const source=`
import {createRoot} from "react-dom/client";
import {SupportChat} from "./src/views/SupportChat";
import {CleanSave} from "./src/components/CleanSave";
window.requests=[];
window.__TAURI_INTERNALS__={invoke:async(name,args)=>{
  if(name==="review_key")return args.provider==="openai";
  if(name==="local_chat_models")return ["local:small"];
  if(name==="prepare_review")return [{name:"Prompt.txt",text:"zip"}, {name:"Analysis.txt",text:"fake crash"},...(args.includeLogs?[{name:"UE4SS.log",text:"test log"}]:[])];
  if(name==="support_chat"){window.requests.push(args.request); return "Offline fixture reply "+window.requests.length;}
  if(name==="clean_character"){
    if(args.export)throw Error("Unexpected export");
    return {version:1,catalog:{packages:1,ids:2,ledgers:0,fileIds:1,build:"test"},summary:{
      changes:{Recipes:1},kept:1,unverified:{Items:["new"]},removed:{Recipes:["stale"]},matched:{Camp:{Recipes:["stale"]}}
    }};
  }
  throw Error("Unexpected command "+name);
}};
createRoot(document.getElementById("app")).render(<><SupportChat report={{headline:"Example"}}/><CleanSave saves={[]} /></>);
`;
const app=require("esbuild").buildSync({write:false,bundle:true,jsx:"automatic",define:{"process.env.NODE_ENV":'"production"'},stdin:{resolveDir:process.cwd(),loader:"tsx",contents:source}}).outputFiles[0].text;
(async()=>{
 const browser=await chromium.launch({channel:"msedge",headless:true});
 try{
   const page=await browser.newPage();
   await page.route("**/*",route=>route.fulfill({contentType:"text/html",body:'<main id="app"></main>'}));
   await page.goto("http://sync.test/");
   page.setDefaultTimeout(3500);
   const errors=[];page.on("pageerror",e=>errors.push(e.message));
   await page.addScriptTag({content:app});
   const button=name=>page.getByRole("button",{name,exact:true});
   const press=async name=>button(name).click();
   await press("AI chat");
   await press("Find local models");
   await page.getByLabel("Help for").selectOption("host");
   await page.getByLabel("Reply style").selectOption("detailed");
   const input=page.getByLabel("Question",{exact:true});
   await input.fill("Example question");
   assert(await button("Send").isDisabled());
   const confirm=page.getByRole("checkbox");
   await confirm.check();
   await press("Attach findings + logs");
   await page.getByText("UE4SS.log",{exact:true}).waitFor();
   assert(!await confirm.isChecked());
   assert(await button("Send").isDisabled());
   await confirm.check();await press("Send");
   await page.getByText("Offline fixture reply 1").waitFor();
   await input.fill("Next check?");await press("Send");
   await page.getByText("Offline fixture reply 2").waitFor();
   await press("New chat");
   await page.getByLabel(/Provider/).selectOption("openai");
   await page.getByText("Key saved on this device").waitFor();
   await input.fill("Chat only");await confirm.check();await press("Send");
   await page.getByText("Offline fixture reply 3").waitFor();
   const [a,b,c]=await page.evaluate(()=>window.requests);
   assert.equal(a.focus,"host");assert.equal(a.length,"detailed");assert.equal(a.provider,"ollama");
   assert.equal(a.files.length,3);assert.deepEqual(b.messages.map(m=>m.role),["user","assistant","user"]);
   assert.equal(c.provider,"openai");assert.equal(c.files.length,0);assert.equal(c.messages.length,1);
   await press("Close chat");await press("AI chat");
   assert.equal(await page.getByRole("log").count(),0);
   await page.getByLabel(/Provider/).selectOption("gemini");
   await page.getByLabel("Google Gemini API key").waitFor();
   assert(await button("Send").isDisabled());await press("Close chat");
   await page.evaluate(()=>window.dispatchEvent(new CustomEvent("sync-clean-drop",{detail:"test.sav"})));
   await press("Choose mods");await press("Preview changes");
   await page.getByLabel(/^Camp/).check();
   assert.equal(await button("Save clean copy").count(),0);
   await press("Update preview");await button("Save clean copy").waitFor();
   await press("Revert to Vanilla");
   assert.equal(await button("Save clean copy").count(),0);
   await page.getByText(/newer vanilla content/).waitFor();
   assert.deepEqual(errors,[]);
   console.log("Offline support chat, consent, follow-ups, reset, switching providers and cleanup preview passed");
 }finally{await browser.close()}
})().catch(err=>{console.error(err);process.exitCode=1});
