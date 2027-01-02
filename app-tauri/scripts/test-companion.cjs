// Private launcher data only. Simulate the exact files produced by a Settings Menu press.
const assert=require("node:assert/strict");
const path=require("node:path");
const fs=require("node:fs");
const mod=dir=>path.join(dir,"Mods/RSDWSync");
exports.seed=dir=>{
  const root=mod(dir);
  fs.cpSync(path.join(__dirname,"../companion/RSDWSync"),root,{recursive:true});
  fs.writeFileSync(path.join(root,"enabled.txt"),"");
  fs.writeFileSync(path.join(root,"launcher.request"),"menu");
  const db=new (require("node:sqlite").DatabaseSync)(path.join(dir,"launcher.db"));
  db.exec("CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT NOT NULL)");
  db.prepare("INSERT INTO settings(key,value) VALUES(?,?)").run("companion_root",root);
  db.close();
};
exports.run=async(page,dir)=>{
  page.setDefaultTimeout(7500);
  const root=mod(dir),file=path.join(root,"launcher.request");
  const status=()=>page.evaluate(()=>window.__TAURI_INTERNALS__.invoke("companion_status"));
  const skip=page.getByRole("button",{name:"Skip setup"});
  if(await skip.count())await skip.first().evaluate(b=>b.click());
  await page.locator("dialog.launcher-menu[open]").waitFor({state:"attached"});
  assert(!fs.existsSync(file));
  await page.getByLabel("Close quick menu").evaluate(b=>b.click());
  await page.waitForTimeout(450);
  if(await skip.count())await skip.first().evaluate(b=>b.click());
  await page.locator("dialog[data-setup-guide][open]").waitFor({state:"hidden"});
  assert(!(await status()).needsUpdate);
  fs.writeFileSync(path.join(root,"heartbeat"),"ready");
  assert((await status()).connected);
  for(const target of ["captures","profiles"]){
    fs.writeFileSync(file,target);
    await page.locator('main[data-page="'+target+'"]').waitFor({state:"attached"}).catch(async err=>{
      console.log("pending:",fs.existsSync(file),"panels:",await page.evaluate(()=>[...document.querySelectorAll('dialog[open],[aria-modal=true],main')].map(n=>n.className.slice(0,40)+" "+n.dataset.page)));throw err});
    assert(!fs.existsSync(file));
  }
  fs.renameSync(path.join(root,"enabled.txt"),path.join(root,"enabled.txt.off"));
  assert(!(await status()).enabled);
  fs.writeFileSync(file,"captures");
  await page.waitForTimeout(700);
  assert(fs.existsSync(file));
  assert.equal(await page.locator("main").getAttribute("data-page"),"profiles");
  console.log("Packaged cold-start menu request, live heartbeat, captures, profiles and disabled companion passed");
};
