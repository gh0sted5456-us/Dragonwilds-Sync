// NSIS is an x86 process, even when it installs the x64 launcher.
if (process.platform !== "win32" || (process.env.TAURI_ENV_PLATFORM && process.env.TAURI_ENV_PLATFORM !== "windows")) process.exit(0);
const {execFileSync} = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const root = path.resolve(__dirname, "../src-tauri");
const out = path.join(root, "gen/installer");
fs.mkdirSync(out, {recursive:true});
const finder = path.join(process.env["ProgramFiles(x86)"],"Microsoft Visual Studio/Installer/vswhere.exe");
const vs = execFileSync(finder, ["-latest","-products","*","-requires","Microsoft.VisualStudio.Component.VC.Tools.x86.x64","-property","installationPath"], {encoding:"utf8",windowsHide:true}).trim();
if (!vs) throw Error("Setup requires Visual Studio C++ x86/x64 build tools.");
const kit = path.join(process.env["ProgramFiles(x86)"], "Windows Kits/10");
const latest = (parent,file) => {
  const version=fs.readdirSync(parent).filter(v=>fs.existsSync(path.join(parent,v,file)))
    .sort((a,b)=>a.localeCompare(b,"en",{numeric:true})).pop();
  if (!version) throw Error("Missing x86 tools under "+parent);
  return version;
};
const base = path.join(vs,"VC/Tools/MSVC");
const tool = path.join(base,latest(base,"bin/Hostx64/x86/cl.exe"));
const sdk = latest(path.join(kit,"Lib"),"um/x86/dwmapi.lib");
const includes = ["ucrt","shared","um"].map(name=>path.join(kit,"Include",sdk,name));
const libs = ["ucrt","um"].map(name=>path.join(kit,"Lib",sdk,name,"x86"));
execFileSync(path.join(tool,"bin/Hostx64/x86/cl.exe"),[
  "/nologo","/std:c++17","/O2","/W4","/MT","/LD","/DUNICODE","/D_UNICODE",
  ...[path.join(tool,"include"),...includes].map(folder=>"/I"+folder),
  path.join(root,"tools/SetupTheme.cpp"),"/link","/OUT:SyncFrame.dll","/EXPORT:Apply",
  ...[path.join(tool,"lib/x86"),...libs].map(folder=>"/LIBPATH:"+folder),
  "user32.lib","gdi32.lib","comctl32.lib","dwmapi.lib","uxtheme.lib"
], {
  cwd:out, windowsHide:true, stdio:"inherit",
});
