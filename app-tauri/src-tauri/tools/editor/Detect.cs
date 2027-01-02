using System;
using System.Collections.Generic;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Text.RegularExpressions;
using System.Web.Script.Serialization;

public partial class Project {
    [System.Xml.Serialization.XmlIgnore] public string Recommendation="";
}

public class DiscoveredMod {
    public bool Selected {get;set;}
    public string Name {get;set;}
    public string RuntimeFolder {get;set;}
    public int Preset {get;set;} // 0=RuneSchema, 1=UE4SS, 2=Traditional
    public string PresetLabel {get{return new[]{"RuneSchema","UE4SS","Traditional"}[Math.Max(0,Math.Min(2,Preset))];}}
    public string Author="", Version="", Description="", Website="", Reason="";
    public int CurseForgeId;
    public string SourcePath="", Inside; // Inside == null for disk folder
    public bool PakFolderOnly;
    public List<string> ExtraPakDirs=new List<string>();
    public List<string> Excludes=new List<string>();
    public List<Requirement> Requirements=new List<Requirement>();
    public bool UsePakLoader;
    public int FileCount {get;set;}
    public long Bytes {get;set;}
    public string SizeText {
        get{
            return Bytes>=1048576?String.Format("{0:N2} MiB",Bytes/1048576.0):
                Bytes>=1024?String.Format("{0:N1} KiB",Bytes/1024.0):Bytes+" B";
        }
    }
    public string StripSummary {get{return Excludes.Count==0?"":Excludes.Count+" stripped";}}
    public string SourceLabel {get{return Inside==null?SourcePath:Path.GetFileName(SourcePath)+" › /"+Inside;}}
    public DiscoveredMod(){Selected=true;}
    public List<string> ListRelativeFiles(){
        var list=new List<string>();
        if(Inside!=null){
            var idx=new ArchiveIndex(SourcePath);
            string prefix=Inside==""?"":Inside+"\\";
            foreach(var p in idx.Paths){
                if(!p.StartsWith(prefix,StringComparison.OrdinalIgnoreCase))continue;
                list.Add(p.Substring(prefix.Length));
            }
        }else if(Directory.Exists(SourcePath)){
            foreach(var f in Plan.Walk(SourcePath)){
                if(Workspace.IsTemplateFile(f))continue;
                list.Add(f.Substring(SourcePath.Length+1));
            }
        }
        list.Sort(StringComparer.OrdinalIgnoreCase);
        return list;
    }
    public void ApplyJunkStrip(bool strip){
        Excludes.RemoveAll(Mapping.IsCommonJunk);
        if(!strip)return;
        foreach(var rel in ListRelativeFiles()){
            if(Mapping.IsCommonJunk(rel)&&!Excludes.Contains(rel,StringComparer.OrdinalIgnoreCase))
                Excludes.Add(rel);
        }
    }
    public List<Mapping> BuildMappings(){
        var result=new List<Mapping>();
        var main=new Mapping{
            Source=SourcePath,
            Inside=Inside,
            Destination=PakFolderOnly?"paks":"",
            Excludes=Excludes.ToList()
        };
        result.Add(main);
        foreach(var pakDir in ExtraPakDirs){
            if(!Directory.Exists(pakDir))continue;
            var pakExcludes=new List<string>();
            foreach(var f in Plan.Walk(pakDir)){
                string rel=f.Substring(pakDir.Length+1);
                string leaf=Path.GetFileName(rel);
                if(String.Equals(leaf,".keep",StringComparison.OrdinalIgnoreCase)||
                   leaf.EndsWith("-README.txt",StringComparison.OrdinalIgnoreCase)||
                   Mapping.IsCommonJunk(rel))
                    pakExcludes.Add(rel);
            }
            result.Add(new Mapping{Source=pakDir,Inside=null,Destination="paks",Excludes=pakExcludes});
        }
        return result;
    }
}

public static class ModDiscovery {
    static readonly StringComparer CI=StringComparer.OrdinalIgnoreCase;
    static readonly HashSet<string> StockUe4ss=new HashSet<string>(CI){
        "shared","ActorDumperMod","BPML_GenericFunctions","BPModLoaderMod",
        "CheatManagerEnablerMod","ConsoleCommandsMod","ConsoleEnablerMod",
        "Keybinds","LineTraceMod","SplitScreenMod"
    };
    static readonly HashSet<string> SkipScanDirs=new HashSet<string>(CI){
        ".git",".vs","node_modules","__pycache__","Saved","Logs","Intermediate","DerivedDataCache"
    };
    static string Field(Dictionary<string,object> data,string key){
        object value;
        return data!=null&&data.TryGetValue(key,out value)&&value is string?((string)value).Trim():"";
    }
    internal static Dictionary<string,object> ParseJsonText(string text){
        var empty=new Dictionary<string,object>();
        if(String.IsNullOrEmpty(text)||text.Length>524288)return empty;
        try{
            var parser=new JavaScriptSerializer{MaxJsonLength=524288,RecursionLimit=32};
            return parser.DeserializeObject(text) as Dictionary<string,object>??empty;
        }catch(ArgumentException){return empty;}catch(InvalidOperationException){return empty;}
    }
    static Dictionary<string,object> ReadDiskJson(string file){
        try{
            var info=new FileInfo(file);
            if(!info.Exists||info.Length>524288)return new Dictionary<string,object>();
            return ParseJsonText(File.ReadAllText(file));
        }catch(Exception){return new Dictionary<string,object>();}
    }
    static Dictionary<string,string> ParseIdText(string text){
        var map=new Dictionary<string,string>(CI);
        if(String.IsNullOrEmpty(text))return map;
        foreach(var raw in text.Split(new[]{'\r','\n'},StringSplitOptions.RemoveEmptyEntries)){
            int eq=raw.IndexOf('=');
            if(eq<=0)continue;
            string k=raw.Substring(0,eq).Trim();
            string v=raw.Substring(eq+1).Trim();
            if(k.Length>0&&v.Length>0&&!map.ContainsKey(k))map[k]=v;
        }
        return map;
    }
    static void ApplyMetadata(DiscoveredMod mod,Dictionary<string,object> meta,Dictionary<string,string> idTxt){
        string id=Field(meta,"id"),label=Field(meta,"name"),author=Field(meta,"author"),
            ver=Field(meta,"version"),desc=Field(meta,"description"),web=Field(meta,"website");
        if(web=="")web=Field(meta,"url");
        if(label!="")mod.Name=label;
        if(mod.Preset==0&&id!="")mod.RuntimeFolder=id;
        if(author!="")mod.Author=author;
        if(ver!="")mod.Version=ver;
        if(desc!="")mod.Description=desc;
        if(web.StartsWith("http://",StringComparison.OrdinalIgnoreCase)||web.StartsWith("https://",StringComparison.OrdinalIgnoreCase))mod.Website=web;
        object requires;
        if(mod.Preset==0&&meta!=null&&meta.TryGetValue("requires",out requires)&&requires is object[])
            foreach(string dep in ((object[])requires).OfType<string>().Where(s=>!String.IsNullOrWhiteSpace(s)).Distinct(CI))
                mod.Requirements.Add(new Requirement{Name=dep,Url="",Plugin="",Note=""});
        if(idTxt!=null&&idTxt.Count>0){
            string v;
            if(String.IsNullOrEmpty(mod.Name)&&idTxt.TryGetValue("name",out v))mod.Name=v;
            if(String.IsNullOrEmpty(mod.Author)&&idTxt.TryGetValue("author",out v))mod.Author=v;
            if(String.IsNullOrEmpty(mod.Version)&&idTxt.TryGetValue("version",out v))mod.Version=v;
            if(String.IsNullOrEmpty(mod.Website)&&idTxt.TryGetValue("url",out v)&&
                (v.StartsWith("http://",StringComparison.OrdinalIgnoreCase)||v.StartsWith("https://",StringComparison.OrdinalIgnoreCase)))
                mod.Website=v;
            if(idTxt.TryGetValue("source",out v)&&CI.Equals(v,"curseforge")&&idTxt.TryGetValue("id",out v)){
                int cfId;
                if(Int32.TryParse(v,out cfId)&&cfId>0)mod.CurseForgeId=cfId;
            }
        }
    }
    static void WalkSafe(string root,string dir,int depth,List<string> relFiles){
        if(depth>8||relFiles.Count>=15000)return;
        foreach(var entry in Directory.EnumerateFileSystemEntries(dir)){
            FileAttributes attrs;
            try{attrs=File.GetAttributes(entry);}catch(Exception){continue;}
            if((attrs&FileAttributes.ReparsePoint)!=0)continue;
            if((attrs&FileAttributes.Directory)!=0){
                string name=Path.GetFileName(entry);
                if(SkipScanDirs.Contains(name))continue;
                WalkSafe(root,entry,depth+1,relFiles);
            }else{
                if(Workspace.IsTemplateFile(entry))continue;
                relFiles.Add(entry.Substring(root.Length+1));
                if(relFiles.Count>=15000)return;
            }
        }
    }
    static bool IsRuneSchemaManifest(Dictionary<string,object> data){
        return Field(data,"contentRoot").StartsWith("/Game/Mods/",StringComparison.OrdinalIgnoreCase)||
            (data.ContainsKey("format")&&Field(data,"id")!="");
    }
    static string CleanModName(string folderName){
        return folderName.EndsWith("_Paks",StringComparison.OrdinalIgnoreCase)&&folderName.Length>5?
            folderName.Substring(0,folderName.Length-5):folderName;
    }
    public static List<DiscoveredMod> ScanDirectory(string rootDir){
        Plan.Local(rootDir,false);
        if(!Directory.Exists(rootDir))throw new DirectoryNotFoundException("Folder not found: "+rootDir);
        string normRoot=rootDir.TrimEnd('\\');
        var relFiles=new List<string>();
        WalkSafe(normRoot,normRoot,0,relFiles);
        if(relFiles.Count==0)throw new InvalidDataException("No files found in "+rootDir);

        var roots=new Dictionary<string,int>(CI); // relDir -> preset
        var reasons=new Dictionary<string,string>(CI);
        var metas=new Dictionary<string,Dictionary<string,object>>(CI);
        var loosePaks=new List<string>(); // relDir under ~mods\<name>

        foreach(var file in relFiles){
            var rs=Regex.Match(file,@"^(?<folder>(?:.*\\)?RuneSchema\\mods\\[^\\]+)\\",RegexOptions.IgnoreCase);
            if(rs.Success){
                string f=rs.Groups["folder"].Value;
                roots[f]=0;reasons[f]="RuneSchema add-on folder";
            }else{
                var ue=Regex.Match(file,@"^(?<folder>(?:.*\\)?ue4ss\\mods\\[^\\]+)\\",RegexOptions.IgnoreCase);
                if(ue.Success){
                    string f=ue.Groups["folder"].Value;
                    string leaf=Path.GetFileName(f);
                    if(!CI.Equals(leaf,"shared")&&!CI.Equals(leaf,"RuneSchema")&&!roots.ContainsKey(f)){
                        roots[f]=1;
                        reasons[f]=StockUe4ss.Contains(leaf)?"Stock UE4SS mod (unchecked by default)":"UE4SS mod folder";
                    }
                }
            }
            var pakMatch=Regex.Match(file,@"^(?<folder>(?:.*\\)?Content\\Paks\\~mods\\[^\\]+)\\",RegexOptions.IgnoreCase);
            if(pakMatch.Success&&Plan.IsPakFile(file)){
                string f=pakMatch.Groups["folder"].Value;
                if(!loosePaks.Contains(f,CI))loosePaks.Add(f);
            }
            string fileName=Path.GetFileName(file);
            string parent=Path.GetDirectoryName(file)??"";
            if(CI.Equals(fileName,"mod.json")&&metas.Count<64){
                var data=ReadDiskJson(Path.Combine(normRoot,file));
                metas[parent]=data;
                if(IsRuneSchemaManifest(data)){roots[parent]=0;reasons[parent]="RuneSchema mod.json";}
            }
            if((CI.Equals(fileName,"main.lua")&&CI.Equals(Path.GetFileName(parent),"scripts"))||
               (CI.Equals(fileName,"main.dll")&&CI.Equals(Path.GetFileName(parent),"dlls"))){
                string dir=Path.GetDirectoryName(parent)??"";
                if(!roots.ContainsKey(dir)){roots[dir]=1;reasons[dir]="UE4SS entry file";}
            }
        }
        // Keep non-overlapping top roots (but allow RuneSchema\mods\* even if RuneSchema was also scanned).
        var ordered=roots.Keys.OrderBy(x=>x.Length).ToList();
        var top=new List<string>();
        foreach(var dir in ordered){
            if(!top.Any(d=>d==""||dir.StartsWith(d+"\\",StringComparison.OrdinalIgnoreCase)))top.Add(dir);
        }

        // Check if rootDir itself was inside ...\RuneSchema\mods\<name> or ...\ue4ss\Mods\<name>
        int parentHint=-1;
        string rootLeaf=Path.GetFileName(normRoot);
        if(Regex.IsMatch(normRoot,@"\\RuneSchema\\mods\\[^\\]+$",RegexOptions.IgnoreCase))parentHint=0;
        else if(Regex.IsMatch(normRoot,@"\\ue4ss\\mods\\[^\\]+$",RegexOptions.IgnoreCase)&&!CI.Equals(rootLeaf,"RuneSchema"))parentHint=1;
        else if(Regex.IsMatch(normRoot,@"\\Content\\Paks\\~mods\\[^\\]+$",RegexOptions.IgnoreCase))parentHint=1;

        var discovered=new List<DiscoveredMod>();
        if(top.Count==0&&loosePaks.Count==0){
            var dataRoots=relFiles.Select(x=>Regex.Match(x,@"^((?:[^\\]+\\)?Data)\\",RegexOptions.IgnoreCase))
                .Where(m=>m.Success).Select(m=>m.Groups[1].Value).Distinct(CI).ToList();
            if(dataRoots.Count>0){
                foreach(var dr in dataRoots){top.Add(dr);roots[dr]=2;reasons[dr]="Data folder";}
            }else if(!relFiles.Any(f=>!f.Contains("\\"))&&!relFiles.Any(f=>f.StartsWith(@"paks\",StringComparison.OrdinalIgnoreCase))&&
                     relFiles.Select(f=>f.Split('\\')[0]).Distinct(CI).Count()>1){
                // Collection folder containing multiple unzipped mod folders side-by-side.
                foreach(var child in relFiles.Select(f=>f.Split('\\')[0]).Distinct(CI).OrderBy(x=>x,CI)){
                    bool hasPaks=relFiles.Any(f=>f.StartsWith(child+@"\",StringComparison.OrdinalIgnoreCase)&&Plan.IsPakFile(f));
                    top.Add(child);
                    roots[child]=parentHint>=0?parentHint:(hasPaks?1:2);
                    reasons[child]=hasPaks?"Unzipped folder with paks":"Unzipped mod folder";
                }
            }else{
                bool hasPaks=relFiles.Any(Plan.IsPakFile);
                top.Add("");
                roots[""]=parentHint>=0?parentHint:2;
                reasons[""]=parentHint==0?"RuneSchema folder":parentHint==1?"UE4SS folder":hasPaks?"Unzipped folder with paks":"Unzipped folder";
            }
        }

        foreach(var relDir in top){
            string fullDir=relDir==""?normRoot:Path.Combine(normRoot,relDir);
            string leaf=Path.GetFileName(fullDir);
            string prefix=relDir==""?"":relDir+"\\";
            var filesHere=relFiles.Where(f=>f.StartsWith(prefix,StringComparison.OrdinalIgnoreCase)).ToList();
            long bytes=0;
            bool hasLoader=false;
            foreach(var f in filesHere){
                try{bytes+=new FileInfo(Path.Combine(normRoot,f)).Length;}catch(Exception){}
                if(CI.Equals(f.Substring(prefix.Length),@"paks\"+Plan.LoaderFile))hasLoader=true;
            }
            bool onlyPaks=filesHere.Count>0&&filesHere.All(f=>Plan.IsPakFile(f)||CI.Equals(Path.GetFileName(f),".keep")||Path.GetFileName(f).EndsWith("-README.txt",StringComparison.OrdinalIgnoreCase))&&
                !filesHere.Any(f=>f.Substring(prefix.Length).StartsWith(@"paks\",StringComparison.OrdinalIgnoreCase));
            var mod=new DiscoveredMod{
                Selected=!StockUe4ss.Contains(leaf),
                Name=CleanModName(leaf),
                RuntimeFolder=CleanModName(leaf),
                Preset=roots[relDir],
                SourcePath=fullDir,
                Inside=null,
                PakFolderOnly=onlyPaks&&roots[relDir]!=2,
                Reason=reasons.ContainsKey(relDir)?reasons[relDir]:"Detected folder",
                UsePakLoader=hasLoader,
                FileCount=filesHere.Count,
                Bytes=bytes
            };
            Dictionary<string,object> meta;
            metas.TryGetValue(relDir,out meta);
            string idPath=Path.Combine(fullDir,Plan.IdFile);
            var idTxt=File.Exists(idPath)?ParseIdText(File.ReadAllText(idPath)):null;
            ApplyMetadata(mod,meta,idTxt);
            discovered.Add(mod);
        }

        // Pair ~mods\<Mod>_Paks or ~mods\<Mod> folders with discovered UE4SS/RuneSchema mods, or add as standalone.
        foreach(var pakRel in loosePaks){
            string fullPak=Path.Combine(normRoot,pakRel);
            string baseName=CleanModName(Path.GetFileName(fullPak));
            var match=discovered.FirstOrDefault(m=>m.Preset!=2&&CI.Equals(m.RuntimeFolder,baseName));
            var pakFiles=relFiles.Where(f=>f.StartsWith(pakRel+"\\",StringComparison.OrdinalIgnoreCase)&&Plan.IsPakFile(f)).ToList();
            long pakBytes=pakFiles.Sum(f=>{try{return new FileInfo(Path.Combine(normRoot,f)).Length;}catch{return 0L;}});
            if(match!=null){
                match.ExtraPakDirs.Add(fullPak);
                match.FileCount+=pakFiles.Count;
                match.Bytes+=pakBytes;
                match.Reason+=" + paired ~mods paks";
            }else{
                discovered.Add(new DiscoveredMod{
                    Selected=true,Name=baseName,RuntimeFolder=baseName,Preset=1,
                    SourcePath=fullPak,Inside=null,PakFolderOnly=true,
                    Reason="Installed ~mods pak folder",FileCount=pakFiles.Count,Bytes=pakBytes
                });
            }
        }
        return discovered;
    }

    public static List<DiscoveredMod> ScanArchive(string path){
        path=Archives.Resolve(path);
        var index=new ArchiveIndex(path);
        var names=index.Paths.ToList();
        if(names.Count==0)throw new InvalidDataException("This archive has no files: "+Path.GetFileName(path));
        var roots=new Dictionary<string,int>(CI);
        var reasons=new Dictionary<string,string>(CI);
        var metas=new Dictionary<string,Dictionary<string,object>>(CI);
        foreach(var file in names){
            var rs=Regex.Match(file,@"^(?<folder>(?:.*\\)?RuneSchema\\mods\\[^\\]+)\\",RegexOptions.IgnoreCase);
            if(rs.Success){roots[rs.Groups["folder"].Value]=0;reasons[rs.Groups["folder"].Value]="RuneSchema folder";}
            else{
                var ue=Regex.Match(file,@"^(?<folder>(?:.*\\)?ue4ss\\mods\\[^\\]+)\\",RegexOptions.IgnoreCase);
                if(ue.Success&&!roots.ContainsKey(ue.Groups["folder"].Value)){
                    roots[ue.Groups["folder"].Value]=1;reasons[ue.Groups["folder"].Value]="UE4SS folder";
                }
            }
            if(CI.Equals(Path.GetFileName(file),"mod.json")&&metas.Count<64){
                string dir=Path.GetDirectoryName(file)??"";
                var data=metas[dir]=ZipStart.Metadata(path,index.Exact(file));
                if(IsRuneSchemaManifest(data)){roots[dir]=0;reasons[dir]="RuneSchema mod.json";}
            }
            var parent=Path.GetDirectoryName(file)??"";
            if((CI.Equals(Path.GetFileName(file),"main.lua")&&CI.Equals(Path.GetFileName(parent),"scripts"))||
               (CI.Equals(Path.GetFileName(file),"main.dll")&&CI.Equals(Path.GetFileName(parent),"dlls"))){
                string dir=Path.GetDirectoryName(parent)??"";
                if(!roots.ContainsKey(dir)){roots[dir]=1;reasons[dir]="UE4SS entry file";}
            }
        }
        var candidates=roots.Keys.OrderBy(x=>x.Length).ToList();
        var top=new List<string>();
        foreach(var dir in candidates)
            if(!top.Any(d=>d==""||dir.StartsWith(d+"\\",StringComparison.OrdinalIgnoreCase)))top.Add(dir);
        if(top.Count==0){
            var dataRoots=names.Select(x=>Regex.Match(x,@"^((?:[^\\]+\\)?Data)\\",RegexOptions.IgnoreCase))
                .Where(m=>m.Success).Select(m=>m.Groups[1].Value).Distinct(CI).ToList();
            if(dataRoots.Count>0)foreach(var d in dataRoots){top.Add(d);roots[d]=2;reasons[d]="Data folder";}
            else if(metas.Count==1){string d=metas.Keys.First();top.Add(d);roots[d]=2;reasons[d]="Unrecognized mod.json";}
            else{
                string wrapper=names[0].Split('\\')[0];
                if(names.All(x=>x.StartsWith(wrapper+"\\",StringComparison.OrdinalIgnoreCase))&&
                   names.Any(x=>x.StartsWith(wrapper+@"\paks\",StringComparison.OrdinalIgnoreCase))){
                    top.Add(wrapper);roots[wrapper]=2;reasons[wrapper]="Paks found. Confirm mod type";
                }else{
                    top.Add("");roots[""]=2;reasons[""]="Archive root";
                }
            }
        }
        var result=new List<DiscoveredMod>();
        using(var zip=Archives.Open(path)){
            foreach(var folder in top){
                string prefix=folder==""?"":folder+"\\";
                var filesHere=names.Where(n=>n.StartsWith(prefix,StringComparison.OrdinalIgnoreCase)).ToList();
                long bytes=0;
                bool hasLoader=false;
                Dictionary<string,string> idTxt=null;
                foreach(var f in filesHere){
                    var entry=zip.GetEntry(index.Exact(f));
                    if(entry!=null)bytes+=entry.Length;
                    string rel=f.Substring(prefix.Length);
                    if(CI.Equals(rel,@"paks\"+Plan.LoaderFile))hasLoader=true;
                    if(CI.Equals(rel,Plan.IdFile)&&entry!=null&&entry.Length<=65536){
                        using(var sr=new StreamReader(entry.Open()))idTxt=ParseIdText(sr.ReadToEnd());
                    }
                }
                string leaf=folder==""||CI.Equals(Path.GetFileName(folder),"Data")?Path.GetFileNameWithoutExtension(path):Path.GetFileName(folder);
                var mod=new DiscoveredMod{
                    Selected=true,Name=CleanModName(leaf),RuntimeFolder=CleanModName(leaf),
                    Preset=roots[folder],SourcePath=path,Inside=folder,
                    Reason=reasons.ContainsKey(folder)?reasons[folder]:"Archive",
                    UsePakLoader=hasLoader,FileCount=filesHere.Count,Bytes=bytes
                };
                Dictionary<string,object> meta;
                metas.TryGetValue(folder,out meta);
                ApplyMetadata(mod,meta,idTxt);
                result.Add(mod);
            }
        }
        return result;
    }

    public static List<DiscoveredMod> ScanPaths(IEnumerable<string> paths){
        var all=new List<DiscoveredMod>();
        var seen=new HashSet<string>(CI);
        foreach(var raw in paths){
            if(String.IsNullOrWhiteSpace(raw))continue;
            List<DiscoveredMod> found;
            if(Directory.Exists(raw))found=ScanDirectory(raw);
            else if(Archives.Supported(raw))found=ScanArchive(raw);
            else continue;
            foreach(var m in found){
                string key=m.SourcePath+"|"+(m.Inside??"");
                if(seen.Add(key))all.Add(m);
            }
        }
        // Pair separately dropped <Mod> and <Mod>_Paks disk folders.
        for(int i=all.Count-1;i>=0;i--){
            var cand=all[i];
            if(cand.Inside!=null||!cand.PakFolderOnly)continue;
            var host=all.FirstOrDefault(m=>m!=cand&&m.Inside==null&&!m.PakFolderOnly&&m.Preset!=2&&CI.Equals(m.RuntimeFolder,cand.RuntimeFolder));
            if(host!=null){
                host.ExtraPakDirs.Add(cand.SourcePath);
                host.FileCount+=cand.FileCount;
                host.Bytes+=cand.Bytes;
                host.Reason+=" + paired paks";
                all.RemoveAt(i);
            }
        }
        return all;
    }
}

public class ZipStart {
    public Project Project;
    public ArchiveIndex Index;
    static readonly StringComparer CI=StringComparer.OrdinalIgnoreCase;
    static string Field(Dictionary<string,object> data,string key){
        object value;
        return data.TryGetValue(key,out value)&&value is string?((string)value).Trim():"";
    }
    internal static Dictionary<string,object> Metadata(string zip,string path){
        var empty=new Dictionary<string,object>();
        using(var source=Archives.Open(zip)){
            var entry=source.GetEntry(path);
            if(entry.Length>524288)return empty;
            using(var input=entry.Open())
            using(var reader=new StreamReader(input)){
                var buf=new char[524289];
                int count=reader.ReadBlock(buf,0,buf.Length);
                if(count==buf.Length)return empty;
                return ModDiscovery.ParseJsonText(new string(buf,0,count));
            }
        }
    }
    public static ZipStart Read(string path){
        if(path.EndsWith(".xml",StringComparison.OrdinalIgnoreCase))return new ZipStart{Project=FomodImport.Read(path)};
        path=Archives.Resolve(path);
        var index=new ArchiveIndex(path);
        if(index.Paths.Any(x=>CI.Equals(x,@"fomod\ModuleConfig.xml")||x.EndsWith(@"\fomod\ModuleConfig.xml",StringComparison.OrdinalIgnoreCase))){
            var imported=FomodImport.Read(path,index);
            imported.Recommendation="Existing FOMOD   ·   Review the imported preset and pages.";
            return new ZipStart{Project=imported,Index=index};
        }
        if(!index.Paths.Any())throw new InvalidDataException("This archive has no files.");
        var roots=new Dictionary<string,int>(CI);
        var metadata=new Dictionary<string,Dictionary<string,object>>(CI);
        var names=index.Paths.ToList();
        foreach(var file in names){
            var match=Regex.Match(file,@"^(?<folder>(?:.*\\)?RuneSchema\\mods\\[^\\]+)\\",RegexOptions.IgnoreCase);
            if(match.Success)roots[match.Groups["folder"].Value]=0;
            else{
                var ue=Regex.Match(file,@"^(?<folder>(?:.*\\)?ue4ss\\mods\\[^\\]+)\\",RegexOptions.IgnoreCase);
                if(ue.Success&&!roots.ContainsKey(ue.Groups["folder"].Value))roots[ue.Groups["folder"].Value]=1;
            }
            if(CI.Equals(Path.GetFileName(file),"mod.json")){
                string dir=Path.GetDirectoryName(file)??"";
                if(metadata.Count>=32)throw new InvalidDataException("Too many manifests. Browse the archive and select one runtime folder.");
                var data=metadata[dir]=Metadata(path,index.Exact(file));
                if(Field(data,"contentRoot").StartsWith("/Game/Mods/",StringComparison.OrdinalIgnoreCase)||
                    (data.ContainsKey("format")&&Field(data,"id")!=""))roots[dir]=0;
            }
            var parent=Path.GetDirectoryName(file)??"";
            if((CI.Equals(Path.GetFileName(file),"main.lua")&&CI.Equals(Path.GetFileName(parent),"scripts"))||
               (CI.Equals(Path.GetFileName(file),"main.dll")&&CI.Equals(Path.GetFileName(parent),"dlls"))){
                string dir=Path.GetDirectoryName(parent)??"";
                if(!roots.ContainsKey(dir))roots[dir]=1;
            }
        }
        var candidates=roots.Keys.OrderBy(x=>x.Length).ToList();
        var top=new List<string>();
        foreach(var dir in candidates){
            if(!top.Any(d=>d==""||dir.StartsWith(d+"\\",StringComparison.OrdinalIgnoreCase)))top.Add(dir);
            if(top.Count>1)break;
        }
        bool multiple=top.Count>1;
        string folder=top.Count==1?top[0]:"";
        int type=top.Count==1?roots[folder]:2;
        string why=type==0?"RuneSchema folder or mod.json":type==1?"UE4SS folder or entry file":"No recognized runtime layout";
        if(top.Count==0){
            var dataRoots=names.Select(x=>Regex.Match(x,@"^((?:[^\\]+\\)?Data)\\",RegexOptions.IgnoreCase))
                .Where(m=>m.Success).Select(m=>m.Groups[1].Value).Distinct(CI).ToList();
            if(dataRoots.Count==1){folder=dataRoots[0];why="Data folder";}
            else if(metadata.Count==1){
                folder=metadata.Keys.First();
                why="Unrecognized mod.json";
            }else{
                string wrapper=names[0].Split('\\')[0];
                if(names.All(x=>x.StartsWith(wrapper+"\\",StringComparison.OrdinalIgnoreCase))&&
                    names.Any(x=>x.StartsWith(wrapper+@"\paks\",StringComparison.OrdinalIgnoreCase))){
                    folder=wrapper;
                    why="Paks found. Confirm the mod type";
                }
            }
        }
        Dictionary<string,object> meta;
        if(!metadata.TryGetValue(folder,out meta))meta=new Dictionary<string,object>();
        string id=Field(meta,"id"),label=Field(meta,"name");
        string leaf=folder==""||CI.Equals(Path.GetFileName(folder),"Data")?Path.GetFileNameWithoutExtension(path):Path.GetFileName(folder);
        var p=new Project{Library=path,Preset=type,Root=Project.Roots[type],Name=label!=""?label:leaf,
            Mod=type==0&&id!=""?id:leaf,Author=Field(meta,"author"),Description=Field(meta,"description")};
        string website=Field(meta,"website");if(website=="")website=Field(meta,"url");
        if(website.StartsWith("http://",StringComparison.OrdinalIgnoreCase)||website.StartsWith("https://",StringComparison.OrdinalIgnoreCase))p.Website=website;
        if(p.Dragon&&!multiple){
            string subPrefix=folder==""?"":folder+"\\";
            if(names.Any(x=>x.StartsWith(subPrefix,StringComparison.OrdinalIgnoreCase)&&
                CI.Equals(x.Substring(subPrefix.Length),@"paks\"+Plan.LoaderFile)))
                p.UsePakLoader=true;
        }
        if(Field(meta,"version")!="")p.Version=Field(meta,"version");
        object requires;
        if(type==0&&meta.TryGetValue("requires",out requires)&&requires is object[])
            foreach(string dep in ((object[])requires).OfType<string>().Where(s=>!String.IsNullOrWhiteSpace(s)).Distinct(CI))
                p.Requirements.Add(new Requirement{Name=dep,Url="",Plugin="",Note=""});
        if(!multiple)p.Choices[0].Maps.Add(new Mapping{Source=path,Inside=folder,Destination=""});
        p.Recommendation=multiple?"Multiple runtime folders   ·   Choose a preset and drag each component from Source files.":
            "Suggested "+new[]{"RuneSchema","UE4SS","Traditional"}[type]+"   ·   "+why+"   ·   "+(folder==""?"Archive root":folder)+"   ·   Review files before export.";
        return new ZipStart{Project=p,Index=index};
    }
}
