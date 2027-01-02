// Compile just the real portable handoff with two inert Windows entry points.
const fs=require("node:fs"),path=require("node:path"),assert=require("node:assert/strict"),{execFileSync}=require("node:child_process");
const tmp=fs.realpathSync(process.env.TEMP);
assert(/^[DF]:\\/i.test(tmp));
const test=fs.mkdtempSync(path.join(tmp,"sync-restart-"));
const deps=path.resolve(process.env.CARGO_TARGET_DIR,"release","deps");
const src=fs.readFileSync("src-tauri/src/launcher_update.rs","utf8");
const code=src.slice(src.indexOf("fn replace_portable("),src.indexOf("#[tauri::command]",src.indexOf("pub fn wait_for_exit()")));
assert(code.includes("pub fn wait_for_exit()"));
const args=["--edition","2021","-O","-L","dependency="+deps];
const store=path.join(process.env.CARGO_HOME,"registry","src");
for(const r of fs.readdirSync(store)){
  for(const w of fs.readdirSync(path.join(store,r)).filter(s=>s.startsWith("windows_x86_64_msvc-"))){
    args.push("-L","native="+path.join(store,r,w,"lib"));
  }
}
for(const lib of ["tempfile","self_replace","sysinfo"]){
  const file=fs.readdirSync(deps).find(n=>n.startsWith("lib"+lib+"-")&&n.endsWith(".rlib"));
  args.push("--extern",lib+"="+path.join(deps,file));
}
const opts={cwd:test,windowsHide:true,timeout:60000};
(async()=>{
  try{
    const program="use std::{fs, path::Path,time::Duration};type AppResult<T>=std::io::Result<T>;fn bad(s:&str)->std::io::Error{std::io::Error::other(s)}\n"+code+"\n";
    const old="Sync Fixture.exe", fresh="new.exe";
    for(const [out,body] of [[old,'let exe=std::env::current_exe().unwrap();replace_portable(&exe,&exe.with_file_name("new.exe")).unwrap();'],[fresh,'wait_for_exit();fs::write("result.txt","restarted").unwrap();']]){
      fs.writeFileSync(path.join(test,"test.rs"),program+"fn main(){"+body+"}");
      execFileSync("rustc.exe",[...args,"-A","dead_code","test.rs","-o",out],opts);
    }
    execFileSync(path.join(test,old),[],opts);
    for(let i=0;i<200&&!fs.existsSync(path.join(test,"result.txt"));i++)await new Promise(r=>setTimeout(r,100));
    assert.equal(fs.readFileSync(path.join(test,"result.txt"),"utf8"),"restarted");
    assert(fs.readFileSync(path.join(test,old)).equals(fs.readFileSync(path.join(test,fresh))));
    console.log("Portable self-replacement and relaunch passed with isolated Windows test executables.");
  }finally{
    if(path.dirname(test)===tmp&&fs.realpathSync(test)===test&&!fs.lstatSync(test).isSymbolicLink())fs.rmSync(test,{recursive:true,force:true,maxRetries:8,retryDelay:200});
  }
})().catch(e=>{console.error(e.message);process.exitCode=1});
