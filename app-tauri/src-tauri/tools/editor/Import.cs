using System;
using System.Collections.Generic;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Text.RegularExpressions;
using System.Xml;
using System.Xml.Linq;

public class FomodImport {
    readonly Project project=new Project{Preset=2,Root=""};
    readonly Dictionary<string,Choice> flags=new Dictionary<string,Choice>();
    readonly Dictionary<Choice,HashSet<Choice>> parents=new Dictionary<Choice,HashSet<Choice>>();
    readonly HashSet<string> used=new HashSet<string>(StringComparer.OrdinalIgnoreCase);
    readonly List<string> dependencies=new List<string>();
    readonly List<string> docs=new List<string>();
    readonly List<XElement> splitRequired=new List<XElement>();
    string root,prefix="";
    ArchiveIndex index;
    static void Require(bool ok,string issue){
        if(!ok)throw new InvalidDataException("Cannot import this installer safely. "+issue);
    }
    static string Attr(XElement node,string key="name"){
        return node==null?"":(string)node.Attribute(key)??"";
    }
    static string Rel(string path){
        return Plan.Safe(path.TrimEnd('/','\\'));
    }
    string Disk(string relative){
        var path=Path.Combine(root,Rel(relative));
        Plan.Local(path,false);return path;
    }
    string Resource(string relative){
        used.Add(relative);
        return index==null?Disk(relative):root+"|"+index.Exact(prefix+Rel(relative));
    }
    XElement ReadXml(string name,bool optional=false){
        var key=prefix+name;
        if(optional && (index==null?!File.Exists(Path.Combine(root,name)):
            !index.Paths.Contains(key,StringComparer.OrdinalIgnoreCase)))return new XElement("fomod");
        using(var zip=index==null?null:Archives.Open(root))
        using(Stream s=zip==null?(Stream)File.OpenRead(Disk(name)):ArchiveIndex.Entry(zip,index.Exact(key),8388608).Open())
        using(var reader=XmlReader.Create(s,new XmlReaderSettings{IgnoreWhitespace=true,XmlResolver=null,DtdProcessing=DtdProcessing.Prohibit,MaxCharactersInDocument=8388608}))
            return XElement.Load(reader);
    }
    public static Project Read(string path){return Read(path,null);}
    public static Project Read(string path,ArchiveIndex index){return new FomodImport{index=index}.Load(path);}
    static string Annotation(ref string description){
        var text="\n\n"+description.Replace("\r\n","\n");
        int split=text.IndexOf("\n\n"+Choice.NoteLabel,StringComparison.Ordinal);
        if(split<0)return "";
        description=text.Substring(0,split).Trim();
        return text.Substring(split+2+Choice.NoteLabel.Length).Trim();
    }
    Project Load(string path){
        Plan.Local(path,false);
        const string config=@"fomod\ModuleConfig.xml";
        if(Path.GetExtension(path).Equals(".xml",StringComparison.OrdinalIgnoreCase)){
            Require(path.EndsWith("\\"+config,StringComparison.OrdinalIgnoreCase),@"Select fomod\ModuleConfig.xml.");
            root=path.Substring(0,path.Length-config.Length-1);
            Plan.Local(root,false);
            docs.AddRange(Directory.EnumerateFiles(root).Select(Path.GetFileName));
        }else{
            root=path;if(index==null)index=new ArchiveIndex(path);
            var names=index.Paths.Where(x=>x.Equals(config,StringComparison.OrdinalIgnoreCase)||x.EndsWith("\\"+config,StringComparison.OrdinalIgnoreCase)).ToList();
            Require(names.Count==1,"Select an archive with exactly one fomod/ModuleConfig.xml.");
            prefix=names[0].Substring(0,names[0].Length-config.Length);
            docs.AddRange(index.Paths.Where(x=>x.StartsWith(prefix,StringComparison.OrdinalIgnoreCase)).Select(x=>x.Substring(prefix.Length)).Where(x=>!x.Contains("\\")));
        }
        project.Library=root;
        var xml=ReadXml(config);
        Require(xml.Name=="config"&&xml.Element("moduleName")!=null,"Missing FOMOD config or module name.");
        var info=ReadXml(@"fomod\info.xml",true);
        Func<string,string> field=key=>info.Elements().Where(x=>x.Name.LocalName.Equals(key,StringComparison.OrdinalIgnoreCase)).Select(x=>x.Value.Trim()).FirstOrDefault()??"";
        project.Name=field("Name");if(project.Name=="")project.Name=xml.Element("moduleName").Value;
        project.Author=String.Join("; ",info.Elements().Where(x=>
            x.Name.LocalName.Equals("Author",StringComparison.OrdinalIgnoreCase)||
            x.Name.LocalName.Equals("Authors",StringComparison.OrdinalIgnoreCase))
            .SelectMany(x=>x.HasElements?x.Elements().Select(a=>a.Value):new[]{x.Value}));
        project.Description=field("Description");project.Website=field("Website");
        if(field("Version")!="")project.Version=field("Version");
        var art=Attr(xml.Element("moduleImage"),"path");
        if(art!="")project.Banner=Resource(art);
        var checks=xml.Element("moduleDependencies");
        if(checks!=null){
            Require(Attr(checks,"operator")!="Or","Alternative module dependencies are unsupported.");
            foreach(var file in checks.Elements()){
                Require(file.Name=="fileDependency"&&Attr(file,"state")=="Active","Only active plugin requirements are supported.");
                dependencies.Add(Plan.Safe(Attr(file,"file")));
            }
        }
        var steps=InOrder(xml.Element("installSteps"),"installStep").ToList();
        if(steps.Count>0&&Attr(steps[0])=="Requirements"&&steps[0].Descendants("flag").Any(x=>Attr(x)=="requirement0")){
            foreach(var plugin in steps[0].Descendants("plugin")){
                Require(!plugin.Descendants("files").Any(),"Unexpected requirement mappings.");
                string description=plugin.Element("description").Value;
                var note=Annotation(ref description);
                var lines=description.Split('\n').Select(x=>x.Trim()).ToArray();
                Require(lines.Length>=2&&lines[0]=="Install this mod first:","Unrecognized requirements page.");
                var active=lines.FirstOrDefault(x=>x.StartsWith("Active plugin: "));
                var file=active==null?"":active.Substring(15);
                if(file!="")Require(dependencies.Remove(file),"Inconsistent required plugin.");
                var picture=Attr(plugin.Element("image"),"path");
                project.Requirements.Add(new Requirement{Name=Attr(plugin),Url=lines[1],Plugin=file,Note=note,
                    Thumbnail=picture==""?null:Nexus.Encode(Plan.Thumbnail(Resource(picture),320))});
            }
            steps.RemoveAt(0);
        }
        foreach(var file in dependencies)project.Requirements.Add(new Requirement{Name=file,Plugin=file,Url=""});
        var required=xml.Elements("requiredInstallFiles").Elements().ToList();
        var patterns=xml.Elements("conditionalFileInstalls").Elements("patterns").Elements("pattern").ToList();
        bool dragon=required.Any(x=>Attr(x,"destination")==Plan.Override)&&steps.Count>=4&&Attr(steps[0])=="Player or Server";
        if(dragon)Dragon(steps,required,patterns);
        else if(steps.Count>0&&Attr(steps[0])=="Choose your launcher"&&steps[0].Descendants("flag").Any(x=>Attr(x)=="builderLauncher")){
            Require(required.Count==0,"Unexpected files outside launcher routes.");
            ReadLaunchers(steps[0],patterns);steps.RemoveAt(0);
        }
        else foreach(var file in required)Map(project.Choices[0],file);
        foreach(var file in splitRequired)Map(project.Choices[0],file);
        foreach(var step in steps)Page(step);
        foreach(var pattern in patterns){
            var c=Trigger(pattern.Element("dependencies"));
            foreach(var file in pattern.Elements("files").Elements())Map(c??project.Choices[0],file);
        }
        StripGeneratedIdTxt();
        foreach(var doc in docs.Where(x=>Regex.IsMatch(x,@"\.(txt|md|rtf)$",RegexOptions.IgnoreCase)&&!used.Contains(x)))
            project.Documents.Add(Resource(doc));
        project.Structure();
        return project;
    }
    void StripGeneratedIdTxt(){
        if(!project.Dragon)return;
        string cfGame,cfSec,cfSlug;
        bool isCf=CurseForge.TryParseLink(project.Website,out cfGame,out cfSec,out cfSlug);
        project.Choices[0].Maps.RemoveAll(m=>{
            if(m.Folder||!String.Equals(m.Destination,Plan.IdFile,StringComparison.OrdinalIgnoreCase))return false;
            try{
                string actual;
                if(m.Inside!=null){
                    using(var zip=Archives.Open(m.Source))
                    using(var r=new StreamReader(ArchiveIndex.Entry(zip,index.Exact(m.Inside),65536).Open()))actual=r.ReadToEnd();
                }else actual=File.ReadAllText(m.Source);
                if(isCf&&project.CurseForgeId==0){
                    var idMatch=Regex.Match(actual,@"(?m)^id=([0-9]{1,9})\r?$");
                    int parsedId;
                    if(idMatch.Success&&actual.IndexOf("source=curseforge",StringComparison.OrdinalIgnoreCase)>=0&&
                        Int32.TryParse(idMatch.Groups[1].Value,out parsedId)&&parsedId>0)
                        project.CurseForgeId=parsedId;
                }
                string expected=Plan.BuildIdText(project,project.Mod);
                return expected!=null&&actual==expected;
            }catch(Exception){return false;}
        });
    }
    static bool TryParseSplitPak(string dest,out string mod,out string sub){
        mod="";sub="";
        if(!dest.StartsWith(Plan.ModsDir,StringComparison.OrdinalIgnoreCase))return false;
        var rest=dest.Substring(Plan.ModsDir.Length);
        var pair=rest.Split(new[]{'\\'},2);
        if(!pair[0].EndsWith("_Paks",StringComparison.OrdinalIgnoreCase)||pair[0].Length<=5)return false;
        mod=pair[0].Substring(0,pair[0].Length-5);
        sub=pair.Length==2?pair[1]:"";
        return true;
    }
    void Map(Choice c,XElement file){
        Require(file.Name=="file"||file.Name=="folder","Unexpected file element "+file.Name);
        Require(!new[]{"alwaysInstall","installIfUsable"}.Any(a=>new[]{"true","1"}.Contains(Attr(file,a))),"Special installation rules on "+Attr(file,"source"));
        string source=Rel(Attr(file,"source"));
        bool single=file.Name=="file";
        string dest=((string)file.Attribute("destination")??source).Replace('/','\\');
        if(single&&(dest==""||dest.EndsWith("\\")))dest+=Path.GetFileName(source);
        Require(!dest.StartsWith("\\"),"Absolute destination: "+dest);
        dest=Plan.Safe(dest.TrimEnd('\\'),true);
        if(project.Dragon){
            const string addonRoot=@"RSDragonwilds\Binaries\Win64\ue4ss\Mods\RuneSchema\mods\";
            const string ueRoot=@"RSDragonwilds\Binaries\Win64\ue4ss\Mods\";
            string splitMod,splitSub;
            if(TryParseSplitPak(dest,out splitMod,out splitSub)){
                Require(c==project.Choices[0]?String.Equals(splitMod,project.Mod,StringComparison.OrdinalIgnoreCase):
                    c.Maps.Count==0||String.Equals(splitMod,c.Folder==""?project.Mod:c.Folder,StringComparison.OrdinalIgnoreCase),"A choice maps to several runtime folders.");
                c.Folder=String.Equals(splitMod,project.Mod,StringComparison.OrdinalIgnoreCase)?"":splitMod;
                dest=splitSub==""?"paks":"paks\\"+splitSub;
                Require(!single||splitSub!="","Missing file destination.");
            }else if(dest.StartsWith(addonRoot,StringComparison.OrdinalIgnoreCase)){
                var pair=dest.Substring(addonRoot.Length).Split(new[]{'\\'},2);
                var mod=pair[0];
                Require(c==project.Choices[0]?mod==project.Mod:c.Maps.Count==0||mod==(c.Folder==""?project.Mod:c.Folder),"A choice maps to several runtime folders.");
                if(c!=project.Choices[0]&&project.Preset!=0)c.TargetPreset=0;
                c.Folder=mod==project.Mod?"":mod;
                dest=pair.Length==2?pair[1]:"";
                Require(!single||dest!="","Missing file destination.");
            }else if(dest.StartsWith(ueRoot,StringComparison.OrdinalIgnoreCase)){
                var pair=dest.Substring(ueRoot.Length).Split(new[]{'\\'},2);
                var mod=pair[0];
                Require(c==project.Choices[0]?mod==project.Mod:c.Maps.Count==0||mod==(c.Folder==""?project.Mod:c.Folder),"A choice maps to several runtime folders.");
                if(c!=project.Choices[0]&&project.Preset!=1)c.TargetPreset=1;
                c.Folder=mod==project.Mod?"":mod;
                dest=pair.Length==2?pair[1]:"";
                Require(!single||dest!="","Missing file destination.");
            }else{
                Require(c!=project.Choices[0],"Unexpected Dragonwilds path "+dest);
                c.TargetPreset=2;
            }
            var suffix="Enable "+project.Mod+@" : 1 in RuneSchema\mods\runeschema.txt.";
            var activeMod=c.Folder==""?project.Mod:c.Folder;
            var modSuffix="Enable "+activeMod+@" : 1 in RuneSchema\mods\runeschema.txt.";
            if(c.Description!=null&&c.Description.EndsWith(modSuffix,StringComparison.Ordinal))c.Description=c.Description.Substring(0,c.Description.Length-modSuffix.Length).TrimEnd();
            else if(c.Description!=null&&c.Description.EndsWith(suffix,StringComparison.Ordinal))c.Description=c.Description.Substring(0,c.Description.Length-suffix.Length).TrimEnd();
        }
        int priority=(int?)file.Attribute("priority")??0;
        used.Add(source);
        var m=new Mapping{Destination=dest,Priority=priority};
        if(index==null){
            m.Source=Disk(source);
            Require(single==File.Exists(m.Source),"File/folder mismatch: "+source);
        }else{
            m.Source=root;m.Inside=prefix+source;m.Single=single;
            if(single)index.Exact(m.Inside);
            else Require(index.Paths.Any(x=>x.StartsWith(m.Inside+"\\",StringComparison.OrdinalIgnoreCase)),"Missing folder: "+source);
        }
        c.Maps.Add(m);
    }
    static string Key(string name,string value){return name+"\n"+value;}
    Choice Trigger(XElement deps){
        if(deps==null)return null;
        var targets=new List<Choice>();
        foreach(var d in deps.Elements()){
            Choice c;
            Require(d.Name=="flagDependency","Only selection-based page and choice conditions can be edited.");
            string id=Key(Attr(d,"flag"),Attr(d,"value"));
            Require(flags.TryGetValue(id,out c)&&c!=null,"Missing or ambiguous flag "+Attr(d,"flag"));
            targets.Add(c);
        }
        if(targets.Count==0)return null;
        Require(targets.Count==1||Attr(deps,"operator")!="Or","OR conditions cannot be represented by one trigger.");
        var trigger=targets.FirstOrDefault(t=>targets.All(x=>t==x||parents[t].Contains(x)));
        Require(trigger!=null,"Independent simultaneous conditions cannot be represented by one trigger.");
        return trigger;
    }
    static IEnumerable<XElement> InOrder(XElement parent,string name){
        if(parent==null)return Enumerable.Empty<XElement>();
        var items=parent.Elements(name);
        if(Attr(parent,"order")=="Ascending")return items.OrderBy(x=>Attr(x),StringComparer.OrdinalIgnoreCase);
        if(Attr(parent,"order")=="Descending")return items.OrderByDescending(x=>Attr(x),StringComparer.OrdinalIgnoreCase);
        return items;
    }
    void Page(XElement step){
        var prior=Trigger(step.Element("visible"));
        var page=new InstallPage{Name=Attr(step),Requires=prior==null?"":prior.Id};
        project.Pages.Add(page);
        foreach(var element in InOrder(step.Element("optionalFileGroups"),"group")){
            var g=new OptionGroup{Name=Attr(element),Mode=Attr(element,"type")};
            Require(OptionGroup.Modes.Contains(g.Mode),"Unsupported group type "+g.Mode);
            page.Groups.Add(g);
            foreach(var plugin in InOrder(element.Element("plugins"),"plugin")){
                var c=new Choice{Name=Attr(plugin),Group=g.Id,Description=(string)plugin.Element("description")??""};
                string description=c.Description;c.Note=Annotation(ref description);c.Description=description;
                string image=Attr(plugin.Element("image"),"path");
                if(Regex.IsMatch(image,@"^fomod[\\/]images[\\/]page-\d+\.",RegexOptions.IgnoreCase)){
                    var resource=Resource(image);
                    if(page.Picture=="")page.Picture=resource;
                    else if(page.Picture!=resource)c.Picture=resource;
                }else if(image!="")c.Picture=Resource(image);
                var descriptor=plugin.Element("typeDescriptor");
                Choice condition=null;
                if(descriptor!=null&&descriptor.Element("dependencyType")!=null){
                    var dep=descriptor.Element("dependencyType");
                    var patterns=dep.Elements("patterns").Elements("pattern").ToList();
                    Require(Attr(dep.Element("defaultType"))=="NotUsable"&&patterns.Count==1,"Unsupported conditional type for "+c.Name);
                    c.Kind=Attr(patterns[0].Element("type"));
                    Require(Choice.Kinds.Contains(c.Kind),"Unknown conditional option type.");
                    var deps=patterns[0].Element("dependencies");
                    Require(deps!=null&&(Attr(deps,"operator")!="Or"||deps.Elements().Count()==1),"Unsupported patch condition for "+c.Name);
                    foreach(var check in deps.Elements("fileDependency").ToList()){
                        c.Checks.Add(new PluginCheck{File=Attr(check,"file"),State=Attr(check,"state")});
                        check.Remove();
                    }
                    PluginCheck.Validate(c.Checks);
                    if(c.Checks.Count>0&&c.Description.EndsWith(c.CheckText,StringComparison.Ordinal))
                        c.Description=c.Description.Substring(0,c.Description.Length-c.CheckText.Length).TrimEnd();
                    condition=Trigger(deps);
                    Require(condition!=null||c.Checks.Count>0,"Missing trigger on "+c.Name);
                    if(condition!=null){
                        c.Requires=condition.Id;
                        var suffix="Requires "+condition.Name+".";
                        if(c.Description.EndsWith(suffix,StringComparison.Ordinal))c.Description=c.Description.Substring(0,c.Description.Length-suffix.Length).TrimEnd();
                    }
                }else if(descriptor!=null){
                    c.Kind=Attr(descriptor.Element("type"));
                    Require(Choice.Kinds.Contains(c.Kind),"Unsupported choice type "+c.Kind);
                }
                var closure=parents[c]=new HashSet<Choice>();
                foreach(var parent in new[]{prior,condition}.Where(x=>x!=null)){closure.Add(parent);closure.UnionWith(parents[parent]);}
                foreach(var f in plugin.Elements("files").Elements())Map(c,f);
                project.Choices.Add(c);
                foreach(var flag in plugin.Elements("conditionFlags").Elements("flag")){
                    var key=Key(Attr(flag),flag.Value);
                    flags[key]=flags.ContainsKey(key)?null:c;
                }
            }
        }
    }
    // Only re-create a shared conditional loader when it is the builder's stock file.
    bool IsSharedLoader(XElement pattern){
        if(!pattern.Elements("dependencies").Elements("dependencies").Any())return false;
        var files=pattern.Elements("files").Elements().ToList();
        if(files.Count!=1||files[0].Name!="file")return false;
        string source=Attr(files[0],"source").Replace('/','\\');
        string dest=Attr(files[0],"destination").Replace('/','\\');
        var parts=source.Split('\\');
        if(parts.Length!=4||parts[0]!="shared"||!parts[2].Equals("paks",StringComparison.OrdinalIgnoreCase)||
            parts[3]!=Plan.LoaderFile||!dest.EndsWith(@"\ue4ss\Mods\"+source.Substring(@"shared\".Length),StringComparison.OrdinalIgnoreCase))return false;
        string path=Rel(source);
        using(var zip=index==null?null:Archives.Open(root))
        using(Stream s=zip==null?(Stream)File.OpenRead(Disk(path)):ArchiveIndex.Entry(zip,index.Exact(prefix+path),128).Open()){
            foreach(byte b in System.Text.Encoding.UTF8.GetBytes(Plan.LoaderJson))if(s.ReadByte()!=b)return false;
            return s.ReadByte()==-1;
        }
    }
    static bool IsAddonMarker(XElement file){
        if(file.Name!="file")return false;
        var dest=Attr(file,"destination").Replace('/','\\');
        if(!dest.StartsWith(Plan.ModsDir,StringComparison.OrdinalIgnoreCase))return false;
        var folder=Path.GetFileName(Path.GetDirectoryName(dest));
        return dest==Plan.AddonMarker||
            (dest==Plan.KeepPath(folder)&&Attr(file,"source")==folder+"-Paks.keep");
    }
    void ReadLaunchers(XElement step,List<XElement> patterns){
        Require(!step.Descendants("files").Any()&&!step.Descendants("visible").Any()&&
            Attr(step.Descendants("group").Single(),"type")=="SelectExactlyOne","Unsupported launcher page.");
        foreach(var option in step.Descendants("plugin")){
            var flags=option.Descendants("flag").ToArray();
            Require(flags.Length==2&&flags.Single(x=>Attr(x)=="builderLauncher").Value==project.Launchers.Count.ToString(),"Invalid launcher option.");
            var path=flags.Single(x=>Attr(x)=="builderRoot").Value;
            project.Launchers.Add(new LauncherRoute{Name=Attr(option),Destination=path=="."?"":path,Instructions=(string)option.Element("description")});
        }
        var pictures=step.Descendants("plugin").Select(x=>Attr(x.Element("image"),"path")).Distinct().ToList();
        Require(pictures.Count==1,"All launchers must share the same page picture.");
        if(pictures[0]!="")project.LauncherPicture=Resource(pictures[0]);
        LauncherRoute.Validate(project.Launchers);
        var sets=project.Launchers.Select(r=>new List<XElement>()).ToArray();
        foreach(var pattern in patterns){
            var deps=pattern.Element("dependencies");
            var flag=deps.Elements("flagDependency").Single(x=>Attr(x,"flag")=="builderLauncher");
            int i=-1;
            Require(Attr(deps,"operator")=="And"&&Int32.TryParse(Attr(flag,"value"),out i)&&i>=0&&i<sets.Length,"Invalid launcher condition.");
            flag.Remove();
            string root=project.Launchers[i].Destination;
            if(root!="")foreach(var file in pattern.Elements("files").Elements()){
                string path=Attr(file,"destination");
                Require(path==root||path.StartsWith(root+"\\",StringComparison.Ordinal),"Unexpected launcher path.");
                file.SetAttributeValue("destination",path==root?"":path.Substring(root.Length+1));
            }
            sets[i].Add(pattern);
        }
        foreach(var set in sets.Skip(1))Require(set.Select(x=>x.ToString()).SequenceEqual(sets[0].Select(x=>x.ToString())),
            "Launchers have different files. This profile format shares relative files across launchers.");
        patterns.Clear();patterns.AddRange(sets[0]);
    }
    bool HasRuntimePaks(IEnumerable<XElement> patterns){
        foreach(var file in patterns.SelectMany(p=>p.Descendants("files").Elements())){
            string dest=Attr(file,"destination").Replace('/','\\');
            if(Plan.IsPakFile(dest))return true;
            if(file.Name!="folder")continue;
            string source=Rel(Attr(file,"source"));
            if(index!=null){
                string full=prefix+source+"\\";
                if(index.Paths.Any(x=>x.StartsWith(full,StringComparison.OrdinalIgnoreCase)&&Plan.IsPakFile(x)))return true;
            }else{
                var dir=Disk(source);
                if(Directory.Exists(dir)&&Plan.Walk(dir).Any(Plan.IsPakFile))return true;
            }
        }
        return false;
    }
    void Dragon(List<XElement> steps,List<XElement> required,List<XElement> patterns){
        string[] routes={"playerOs=Windows,storefront=Steam,target=Player","playerOs=Linux,storefront=Steam,target=Player",
            "storefront=GamePass,target=Player","serverOs=Windows,target=Server","serverOs=Linux,target=Server"};
        var expected=new[]{"target","storefront","playerOs","serverOs"};
        for(int n=0;n<4;n++){
            var step=steps[n];
            Require(!step.Descendants("files").Any()&&step.Descendants("flag").Count(x=>Attr(x)==expected[n])==2,"Unsupported Dragonwilds platform page.");
        }
        string splitModTmp="",splitSubTmp="";
        var splitPats=new List<XElement>();
        var gameRootPats=new List<XElement>();
        foreach(var f in required.ToList()){
            var dest=Attr(f,"destination").Replace('/','\\');
            if(TryParseSplitPak(dest,out splitModTmp,out splitSubTmp)){splitRequired.Add(f);required.Remove(f);}
        }
        foreach(var pat in patterns.ToList()){
            var deps=pat.Element("dependencies");
            var files=pat.Elements("files").Elements().ToList();
            if(deps!=null&&!deps.Elements().Any(d=>expected.Contains(Attr(d,"flag")))&&files.Count>0){
                if(files.All(f=>TryParseSplitPak(Attr(f,"destination").Replace('/','\\'),out splitModTmp,out splitSubTmp))){
                    splitPats.Add(pat);patterns.Remove(pat);
                }else if(!(files.Count==1&&IsAddonMarker(files[0]))){
                    gameRootPats.Add(pat);patterns.Remove(pat);
                }
            }
        }
        const string addonRoot=@"RSDragonwilds\Binaries\Win64\ue4ss\Mods\RuneSchema\mods\";
        const string ueRoot=@"RSDragonwilds\Binaries\Win64\ue4ss\Mods\";
        var runtime=patterns.SelectMany(x=>x.Descendants("files").Elements()).Select(f=>Attr(f,"destination").Replace('/','\\'))
            .FirstOrDefault(d=>d.StartsWith(addonRoot,StringComparison.OrdinalIgnoreCase));
        var ueRuntime=patterns.SelectMany(x=>x.Descendants("files").Elements()).Select(f=>Attr(f,"destination").Replace('/','\\'))
            .FirstOrDefault(d=>d.StartsWith(ueRoot,StringComparison.OrdinalIgnoreCase)&&!d.StartsWith(addonRoot,StringComparison.OrdinalIgnoreCase));
        var readme=required.FirstOrDefault(x=>Attr(x,"destination").EndsWith("-README.txt",StringComparison.OrdinalIgnoreCase));
        var step0Desc=steps[0].Descendants("description").Select(d=>d.Value).FirstOrDefault()??"";
        project.Preset=readme!=null?1:runtime!=null?0:step0Desc.IndexOf("Requires RuneSchema",StringComparison.OrdinalIgnoreCase)>=0?0:1;
        if(readme!=null){
            var leaf=Path.GetFileName(Attr(readme,"destination"));
            project.Mod=leaf.Substring(0,leaf.Length-"-README.txt".Length);
        }else if(runtime!=null){
            project.Mod=runtime.Substring(addonRoot.Length).Split('\\')[0];
        }else if(ueRuntime!=null){
            project.Mod=ueRuntime.Substring(ueRoot.Length).Split('\\')[0];
        }else{
            var firstSplit=splitRequired.Concat(splitPats.SelectMany(x=>x.Elements("files").Elements())).FirstOrDefault();
            Require(firstSplit!=null&&TryParseSplitPak(Attr(firstSplit,"destination").Replace('/','\\'),out splitModTmp,out splitSubTmp),"Missing Dragonwilds runtime folder.");
            project.Mod=splitModTmp;
        }
        var answers=steps.Take(4).SelectMany(s=>s.Descendants("plugin")).ToList();
        var defaults=Plan.PlatformSteps(project).SelectMany(s=>s.Descendants("plugin")).ToList();
        Require(answers.Count==defaults.Count,"Unsupported platform choices.");
        for(int i=0;i<defaults.Count;i++){
            var flag=defaults[i].Descendants("flag").Single();
            var answer=answers.SingleOrDefault(a=>a.Descendants("flag").Any(f=>Attr(f)==Attr(flag)&&f.Value==flag.Value));
            Require(answer!=null,"Missing platform choice "+Attr(defaults[i]));
            string image=Attr(answer.Element("image"),"path");
            if(image!="")project.PlatformPictures[i/2]=Resource(image);
            var description=(string)answer.Element("description");
            if(!String.IsNullOrWhiteSpace(description)&&description!=(string)defaults[i].Element("description")){
                if(project.PlatformText==null)project.PlatformText=new string[8];
                project.PlatformText[i]=description;
            }
        }
        steps.RemoveRange(0,4);
        bool hadAddonMarkers=false;
        // Regenerate legacy and per-addon markers from the imported payload (including mixed RuneSchema choices).
        hadAddonMarkers=required.RemoveAll(IsAddonMarker)>0;
        hadAddonMarkers|=patterns.RemoveAll(x=>x.Descendants("files").Elements().Count()==1&&IsAddonMarker(x.Descendants("files").Elements().Single()))>0;
        Require(required.Count(f=>Attr(f,"destination")==Plan.Override)==1&&required.All(f=>f==readme||
            Attr(f,"destination")==Plan.Override||Attr(f,"destination").Replace('/','\\')==Plan.Marker),"Custom Dragonwilds bootstrap files.");
        foreach(var f in required)used.Add(Attr(f,"source"));
        project.Root=Project.Roots[project.Preset];
        var sets=new List<XElement>[5];
        for(int n=0;n<5;n++)sets[n]=new List<XElement>();
        foreach(var pattern in patterns){
            var deps=pattern.Element("dependencies");
            Require(deps!=null&&Attr(deps,"operator")!="Or","Invalid platform dependencies.");
            var route=deps.Elements().Where(d=>expected.Contains(Attr(d,"flag"))).ToArray();
            string key=String.Join(",",route.Select(d=>Attr(d,"flag")+"="+Attr(d,"value")).OrderBy(x=>x,StringComparer.Ordinal));
            int i=Array.IndexOf(routes,key);
            Require(i>=0,"Unrecognized Dragonwilds route "+key);
            foreach(var d in route)d.Remove();
            foreach(var file in pattern.Descendants("files").Elements()){
                var dest=Attr(file,"destination").Replace('/','\\');
                Require(dest.Contains(i==2?@"\WinGDK\":@"\Win64\"),"Unexpected platform folder.");
                file.SetAttributeValue("destination",dest.Replace(@"\WinGDK\",@"\Win64\"));
            }
            sets[i].Add(pattern);
        }
        foreach(var set in sets.Skip(1))Require(set.Select(x=>x.ToString()).SequenceEqual(sets[0].Select(x=>x.ToString())),"Platform payloads differ. This editor requires the same relative files on all five routes.");
        bool hadSharedLoader=sets[0].RemoveAll(IsSharedLoader)>0;
        bool hasSplit=splitRequired.Count>0||splitPats.Count>0;
        project.UsePakLoader=!hasSplit&&(hadAddonMarkers||hadSharedLoader||HasRuntimePaks(sets[0])||project.Requirements.Any(r=>Nexus.IsSettingsMenuLink(r.Url)));
        patterns.Clear();patterns.AddRange(sets[0]);patterns.AddRange(splitPats);patterns.AddRange(gameRootPats);
    }
}