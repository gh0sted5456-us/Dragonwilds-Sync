using System;
using System.IO;
using System.Linq;
using System.Collections.Generic;
using System.Text;
using System.Web.Script.Serialization;

// Shared engine for the integrated workspace and Quick Build.
sealed class SyncBuilder {
    public class Row {
        public int index, preset;
        public string name,folder,description,key;
        public bool selected;
    }
    public class Toggle { public int id; public bool on; }
    public class Request {
        public Toggle[] toggles;
        public Dictionary<string,string> states;
        public string action,output,project,title,author,version,description,page,mode,extension;
        public string[] sources;
        public Row[] rows;
        public int download,route;
        public bool strip;
        public Workspace workspace;
        public string stamp,provider,term,domain;
        public bool offline;
    }
    static string Key(DiscoveredMod m){return m.SourcePath+"|"+m.Inside;}
    static object Summary(Project p){return new {title=p.Name,author=p.Author,version=p.Version,description=p.Description,part=p.Part,options=p.Choices.Count-1};}
    // Transfer only persisted project fields. In particular, never evaluate Mapping.Folder
    // (which probes the disk) for every field while building the editor response.
    static object Shape(object value){
        if(value==null||value is string||value.GetType().IsPrimitive)return value;
        var items=value as System.Collections.IEnumerable;
        if(items!=null)return items.Cast<object>().Select(Shape).ToArray();
        var result=new Dictionary<string,object>();
        foreach(var f in value.GetType().GetFields()){
            if(f.IsStatic||Attribute.IsDefined(f,typeof(System.Xml.Serialization.XmlIgnoreAttribute)))continue;
            result[f.Name]=Shape(f.GetValue(value));
        }
        foreach(var property in value.GetType().GetProperties()){
            if(property.CanWrite&&!Attribute.IsDefined(property,typeof(System.Xml.Serialization.XmlIgnoreAttribute)))
                result[property.Name]=Shape(property.GetValue(value,null));
        }
        return result;
    }
    static string Revision(string path){
        using(var hash=System.Security.Cryptography.SHA256.Create())
        using(var stream=File.OpenRead(path))return Convert.ToBase64String(hash.ComputeHash(stream));
    }
    static object Studio(Request r){
        if(r.action=="studioSearch")return BuilderCatalog.Search(r.provider,r.domain,r.term,r.offline);
        if(r.action=="studioThumbnail")return BuilderCatalog.Picture(r.provider,r.term);
        if(r.action=="studioExample")return new{workspace=Shape(new Workspace{Downloads={Editor.Example(r.output)}})};
        if(r.action=="studioPreset"){
            using(var file=typeof(SyncBuilder).Assembly.GetManifestResourceStream("Stores.launcher.xml"))
                return new{routes=Shape(LauncherRoute.ReadProfile(file))};
        }
        if(r.action=="studioWriteRoutes"){
            Plan.Local(r.output,true);
            if(!r.output.EndsWith(".xml",StringComparison.OrdinalIgnoreCase)||File.Exists(r.output))
                throw new IOException("Choose a new launcher profile ending in .xml.");
            LauncherRoute.Write(r.output,r.workspace.Downloads[r.workspace.Active].Launchers);
            return new{output=r.output};
        }
        if(r.action=="studioShortcut"){
            Workspace.Read(r.project);
            return new{output=Workspace.Shortcut(r.project)};
        }
        if(r.action=="studioOpen"){
            var stamp=Revision(r.project);
            var loaded=Workspace.Read(r.project);
            if(stamp!=Revision(r.project))throw new IOException("Project changed during loading. Open it again.");
            return new{workspace=Shape(loaded),stamp};
        }
        if(r.action=="studioImport"){
            var imported=FomodImport.Read(r.project);
            imported.Structure();
            return new{workspace=Shape(new Workspace{Downloads={imported}})};
        }
        if(r.action=="studioAdd"){
            if(r.sources==null||r.sources.Length==0)throw new IOException("Choose a folder or archive first.");
            if(r.sources.Length==1&&File.Exists(r.sources[0])&&Archives.Supported(r.sources[0])){
                var index=new ArchiveIndex(r.sources[0]);
                if(index.Paths.Any(path=>path.Equals(@"fomod\ModuleConfig.xml",StringComparison.OrdinalIgnoreCase)||
                    path.EndsWith(@"\fomod\ModuleConfig.xml",StringComparison.OrdinalIgnoreCase)))return new{installer=true};
            }
            var mods=ModDiscovery.ScanPaths(r.sources);
            if(mods.Count==0)throw new IOException("No mod folders found. Use Add files for individual payloads.");
            return new{mods=mods.Select(m=>{
                if(r.strip)m.ApplyJunkStrip(true);
                return new{name=m.Name,folder=m.RuntimeFolder,preset=m.Preset,description=m.Description,author=m.Author,version=m.Version,
                    website=m.Website,cf=m.CurseForgeId,loader=m.UsePakLoader,maps=Shape(m.BuildMappings()),requirements=Shape(m.Requirements)};
            }).ToArray()};
        }
        if(r.action=="studioRoutes")return new{routes=Shape(LauncherRoute.Read(r.project))};
        if(r.action=="studioArchive"){
            var index=new ArchiveIndex(r.project);
            var dirs=new SortedSet<string>(StringComparer.OrdinalIgnoreCase);
            foreach(string file in index.Paths)
                for(int i=file.IndexOf('\\');i>0;i=file.IndexOf('\\',i+1))dirs.Add(file.Substring(0,i));
            return new{folders=dirs.Take(5000).ToArray()};
        }
        var w=r.workspace;
        if(w==null||w.Active<0||w.Active>=w.Downloads.Count)throw new IOException("Choose a download.");
        if(r.action=="studioSave"){
            w.Outside(r.output);
            bool replace=!String.IsNullOrEmpty(r.stamp);
            if(replace&&(!File.Exists(r.output)||Revision(r.output)!=r.stamp))
                throw new IOException("This project changed outside Sync. Reopen it or use Save as to keep both copies.");
            w.Save(r.output,replace);
            return new{stamp=Revision(r.output)};
        }
        if(r.action=="studioAll"){
            w.Outside(r.output);
            var plans=w.ValidateAll();
            Workspace.ExportSet(plans,r.output,delegate(long done){},r.extension);
            return new{outputs=plans.Select(p=>Path.Combine(r.output,Workspace.ArchiveName(p.P.Part,r.extension))).ToArray()};
        }
        var project=w.Downloads[w.Active];
        project.Structure();
        var plan=new Plan(project);
        if(r.action=="studioExport"){
            var output=Workspace.OutputPath(r.output);
            w.Outside(output);
            plan.Export(output,delegate(long done){});
            return new{outputs=new[]{output}};
        }
        if(r.action=="studioDemo"){
            // Use the actual FOMOD XML, including generated platform pages and conditions.
            var sim=new Simulation(plan);
            if(r.states!=null)foreach(var pair in r.states)sim.SetState(pair.Key,pair.Value);
            var options=sim.Xml.Descendants("plugin").ToList();
            if(r.toggles!=null)foreach(var pair in r.toggles){
                if(pair.id>=0&&pair.id<options.Count)sim.Choose(options[pair.id],pair.on);
            }
            var pages=sim.Pages.Select(step=>new{
                name=(string)step.Attribute("name"),problem=sim.Problem(step),
                groups=step.Descendants("group").Select(g=>new{
                    name=(string)g.Attribute("name"),mode=Simulation.Mode(g),
                    options=g.Descendants("plugin").Select(c=>new{
                        id=options.IndexOf(c),name=(string)c.Attribute("name"),description=(string)c.Element("description"),
                        hint=sim.DetectionHint(c),chosen=sim.Checked(c),disabled=sim.Locked(c)||!sim.Available(c)
                    }).ToArray()
                }).ToArray()
            }).ToArray();
            var paths=sim.Paths;
            return new{pages,blocked=sim.Blocked,states=sim.Plugins.ToDictionary(file=>file,file=>sim.State(file)),
                count=paths.Count,files=paths.Take(400).ToArray()};
        }
        if(r.action!="studioCheck")throw new IOException("Unknown editor action.");
        int route=Math.Max(0,Math.Min(r.route,project.RouteCount-1));
        var previews=project.Choices.Select((c,i)=>new{id=c.Id,files=plan.Preview(route,i).Distinct(StringComparer.OrdinalIgnoreCase).ToArray()}).ToArray();
        int remaining=1500;
        return new{bytes=plan.Bytes,groups=previews.Select(row=>{
            var files=row.files.Take(remaining).ToArray(); remaining-=files.Length;
            return new{id=row.id,files,count=row.files.Length};
        }).ToArray()};
    }
    static object Process(Request r){
        if(r.action.StartsWith("studio",StringComparison.Ordinal))return Studio(r);
        Workspace w;
        Project p;
        if(!String.IsNullOrEmpty(r.project)){
            w=Workspace.Read(r.project);
            if(r.download<0||r.download>=w.Downloads.Count)throw new Exception("Choose a valid download.");
            p=w.Downloads[r.download]; w.Active=r.download;
            if(r.action=="exportAll"){
                var all=w.ValidateAll();
                var ext=r.extension??".zip";
                Workspace.ExportSet(all,r.output,delegate(long done){},ext);
                return new{files=all.Select(item=>Path.Combine(r.output,Workspace.ArchiveName(item.P.Part,ext))).ToArray()};
            }
            if(r.action=="scan")return new{projects=w.Downloads.Select(Summary).ToArray()};
        }else{
            if(r.sources==null||r.sources.Length==0)throw new Exception("Choose a folder or archive first.");
            var found=ModDiscovery.ScanPaths(r.sources);
            if(found.Count==0)throw new Exception("No supported mod files found.");
            if(r.action=="scan")return new{rows=found.Select((m,i)=>new{index=i,key=Key(m),name=m.Name,folder=m.RuntimeFolder,preset=m.Preset,description=m.Description,author=m.Author,version=m.Version,selected=m.Selected,source=m.SourceLabel,files=m.FileCount,bytes=m.Bytes}).ToArray()};
            var choices=r.rows.Where(a=>a.selected).ToArray();
            if(choices.Length==0)throw new Exception("Select at least one mod.");
            var first=choices.FirstOrDefault(a=>a.preset!=2)??choices[0];
            if(first.preset<0||first.preset>=Project.Roots.Length)throw new Exception("Unknown installer target.");
            p=new Project{Mod=first.folder,Preset=first.preset,Root=Project.Roots[first.preset]};
            w=new Workspace{Downloads={p}};
            OptionGroup group=null;
            if(r.mode!="Always"){
                if(!OptionGroup.Modes.Contains(r.mode))throw new Exception("Choose a selection rule.");
                group=new OptionGroup{Name=r.page,Mode=r.mode};
                p.Pages.Add(new InstallPage{Name=r.page,Groups={group}});
            }else if(choices.Length>1)throw new Exception("Use All required to include more than one mod.");
            foreach(var row in choices){
                if(row.index<0||row.index>=found.Count)throw new Exception("Source changed. Rescan before continuing.");
                var src=found[row.index];
                if(Key(src)!=row.key)throw new Exception("Source changed. Rescan before continuing.");
                if(row.preset<0||row.preset>=Project.Roots.Length)throw new Exception("Unknown installer target.");
                src.Preset=row.preset;src.RuntimeFolder=row.folder;
                if(r.strip)src.ApplyJunkStrip(true);
                var c=p.Choices[0];
                if(group!=null){
                    c=new Choice{Name=row.name,Description=row.description??"",Group=group.Id,
                        Kind=r.mode=="SelectAll"?"Required":"Optional",
                        TargetPreset=row.preset==first.preset?-1:row.preset,
                        Folder=row.preset==2||row.folder==first.folder?"":row.folder};
                    p.Choices.Add(c);
                }
                c.Maps.AddRange(src.BuildMappings());
                foreach(var req in src.Requirements)if(!p.Requirements.Any(t=>String.Equals(t.Name,req.Name,StringComparison.OrdinalIgnoreCase)))p.Requirements.Add(req.Copy());
            }
        }
        p.Name=r.title;p.Version=r.version;p.Author=r.author;p.Description=r.description??"";
        p.Structure();
        var plan=new Plan(p);
        int route=Math.Max(0,Math.Min(r.route,Plan.Routes.Length-1));
        if(p.HasLaunchers||!p.Dragon)route=0;
        var files=Enumerable.Range(0,p.Choices.Count).SelectMany(i=>plan.Preview(route,i)).Distinct(StringComparer.OrdinalIgnoreCase).ToArray();
        if(r.action=="save"){w.Outside(r.output);w.Save(r.output,false);}
        else if(r.action=="export"){
            r.output=Workspace.OutputPath(r.output);
            w.Outside(r.output);
            plan.Export(r.output,delegate(long done){});
        }else if(r.action!="validate")throw new Exception("Unknown action.");
        return new{files=files.Take(300).ToArray(),count=files.Length,bytes=plan.Bytes,output=r.output,options=p.Choices.Count-1,owned=p.Owned};
    }
    [STAThread] static int Main(string[] args){
        var json=new JavaScriptSerializer{MaxJsonLength=33554432};
        try{
            Console.InputEncoding=new UTF8Encoding(false);Console.OutputEncoding=new UTF8Encoding(false);
            if(args.Length!=0)throw new ArgumentException("Builder accepts requests only from Sync.");
            var req=json.Deserialize<Request>(Console.In.ReadToEnd());
            Console.Write(json.Serialize(Process(req)));return 0;
        }catch(Exception e){Console.Error.Write(e.GetBaseException().Message);return 1;}
    }
}
