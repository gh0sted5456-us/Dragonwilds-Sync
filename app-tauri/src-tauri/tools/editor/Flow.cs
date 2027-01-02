using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Xml;
using System.Xml.Linq;

public class InstallPage {
    public string Name="", Requires="", Picture="";
    public List<OptionGroup> Groups=new List<OptionGroup>();
}
public class OptionGroup {
    public static readonly string[] Modes={"SelectExactlyOne","SelectAny","SelectAtLeastOne","SelectAtMostOne","SelectAll"};
    public static readonly string[] Labels={"Exactly one","Any number","One or more","Zero or one","All required"};
    public string Id=Guid.NewGuid().ToString("N"),Name="",Mode=Modes[0];
    public bool Single {get{return Mode==Modes[0]||Mode==Modes[3];}}
    public bool Required {get{return Mode==Modes[0]||Mode==Modes[2];}}
}
public partial class Project {
    public string[] PlatformPictures=new string[4];
    public List<InstallPage> Pages=new List<InstallPage>();
    public IEnumerable<Choice> Options(OptionGroup group){return Choices.Skip(1).Where(c=>c.Group==group.Id);}
    public void Upgrade(){
        if(Pages.Count==0 && Choices.Count>1 && Choices.Skip(1).All(c=>String.IsNullOrEmpty(c.Group))){
            var group=new OptionGroup{Name="Choose a variant"};
            Pages.Add(new InstallPage{Name=group.Name,Groups={group}});
            foreach(var c in Choices.Skip(1))c.Group=group.Id;
        }
    }
    public void Structure(){
        if(Preset==0)Root=Roots[0];
        if(PlatformPictures==null||PlatformPictures.Length!=4)throw new InvalidDataException("Invalid platform pictures.");
        if((RuneText!=null&&RuneText.Length!=8)||(UE4SSText!=null&&UE4SSText.Length!=8))throw new InvalidDataException("Invalid platform descriptions.");
        Upgrade();
        var seen=new HashSet<string>();
        var ordered=new List<Choice>{Choices[0]};
        var ids=new HashSet<string>();
        foreach(var page in Pages){
            if(page==null||(!String.IsNullOrEmpty(page.Requires)&&!seen.Contains(page.Requires)))
                throw new InvalidDataException("A page condition must refer to a choice on an earlier page.");
            var here=new List<string>();
            foreach(var g in page.Groups){
                if(g==null||String.IsNullOrEmpty(g.Id)||!ids.Add(g.Id)||!OptionGroup.Modes.Contains(g.Mode))
                    throw new InvalidDataException("Invalid installer group.");
                foreach(var c in Options(g)){
                    if(!String.IsNullOrEmpty(c.Requires)&&!seen.Contains(c.Requires))
                        throw new InvalidDataException(c.Name+" needs a choice from an earlier page.");
                    if(String.IsNullOrEmpty(c.Id))throw new InvalidDataException("Missing choice ID.");
                    here.Add(c.Id);ordered.Add(c);
                }
            }
            foreach(var id in here)if(!seen.Add(id))throw new InvalidDataException("Duplicate choice ID.");
        }
        if(seen.Count!=Choices.Count-1)throw new InvalidDataException("Choice missing its group.");
        // Keep flag numbers, pictures and payload prefixes in the visible wizard order.
        if(!Choices.SequenceEqual(ordered)){Choices.Clear();Choices.AddRange(ordered);}
    }
}
public partial class Plan {
    readonly Dictionary<int,HashSet<int>> needs=new Dictionary<int,HashSet<int>>();
    readonly Dictionary<string,int> numbers=new Dictionary<string,int>();
    readonly HashSet<string> single=new HashSet<string>();
    static string Flag(int n){return "option"+n+"=yes";}
    public IEnumerable<int> WithParents(int n){return needs[n];}
    bool Compatible(int a,int b){
        if(a<=0||b<=0||a==b)return true;
        var both=needs[a].Union(needs[b]).ToList();
        if(both.SelectMany(i=>P.Choices[i].Checks).GroupBy(t=>t.File,CI).Any(g=>g.Select(x=>x.State).Distinct().Count()>1))return false;
        return both.Where(i=>single.Contains(P.Choices[i].Group))
            .Select(i=>P.Choices[i].Group).GroupBy(s=>s).All(g=>g.Count()==1);
    }
    void ValidateFlow(){
        P.Structure();
        needs[0]=new HashSet<int>();
        for(int i=1;i<P.Choices.Count;i++)numbers.Add(P.Choices[i].Id,i);
        foreach(var page in P.Pages){
            Check(!String.IsNullOrWhiteSpace(page.Name)&&page.Groups.Count>0,"Name each page and give it at least one group.");
            XmlConvert.VerifyXmlChars(page.Name);
            var prior=String.IsNullOrEmpty(page.Requires)?needs[0]:needs[numbers[page.Requires]];
            foreach(var g in page.Groups){
                if(g.Single)single.Add(g.Id);
                var options=P.Options(g).ToList();
                Check(!String.IsNullOrWhiteSpace(g.Name)&&options.Count>0,"Name each group and add a choice to "+g.Name+".");
                XmlConvert.VerifyXmlChars(g.Name);
                Check(options.Select(c=>c.Name).Distinct(CI).Count()==options.Count,"Duplicate choice in "+g.Name+".");
                Check(!g.Single||options.Count(c=>c.Kind=="Required"||c.Kind=="Recommended")<=1,
                    g.Name+" has multiple default selections. Keep one required or recommended option.");
                foreach(var c in options){
                    Check(Choice.Kinds.Contains(c.Kind),"Unknown option type.");
                    PluginCheck.Validate(c.Checks);
                    XmlConvert.VerifyXmlChars(c.Note??"");
                    Check(c.Checks.Count==0||c.Kind!="NotUsable","Choose a usable type for "+c.Name+" when detected.");
                    int n=numbers[c.Id];
                    var set=needs[n]=new HashSet<int>(prior);
                    if(!String.IsNullOrEmpty(c.Requires))set.UnionWith(needs[numbers[c.Requires]]);
                    set.Add(n);
                    var all=set.SelectMany(i=>P.Choices[i].Checks);
                    Check(all.GroupBy(t=>t.File,CI).All(x=>x.Select(t=>t.State).Distinct().Count()==1)
                        && !all.Any(t=>t.State!="Active"&&P.Requirements.Any(r=>CI.Equals(r.Plugin,t.File))),
                        c.Name+" expects conflicting states for the same plugin.");
                    Check(set.Where(i=>single.Contains(P.Choices[i].Group)).Select(i=>P.Choices[i].Group).Distinct().Count()
                        ==set.Count(i=>single.Contains(P.Choices[i].Group)),c.Name+" has mutually exclusive prerequisites.");
                }
                if(g.Required){
                    var usable=options.Where(c=>c.Kind!="NotUsable"&&c.Checks.All(t=>
                        (t.State=="Active"&&P.Requirements.Any(r=>CI.Equals(r.Plugin,t.File)))||
                        prior.SelectMany(i=>P.Choices[i].Checks).Any(x=>CI.Equals(x.File,t.File)&&x.State==t.State))).ToList();
                    var available=usable.Any(c=>String.IsNullOrEmpty(c.Requires)||prior.Contains(numbers[c.Requires]));
                    if(!available){
                        var triggers=new HashSet<string>(usable.Select(c=>c.Requires));
                        available=P.Pages.TakeWhile(x=>x!=page).Where(x=>String.IsNullOrEmpty(x.Requires)||prior.Contains(numbers[x.Requires]))
                            .SelectMany(x=>x.Groups).Where(x=>x.Required).Any(x=>P.Options(x).All(c=>triggers.Contains(c.Id)));
                    }
                    Check(available,g.Name+" needs an available choice on every branch. Add a fallback or make selection optional.");
                }
            }
        }
    }
    string Base(int route,int n){
        if(n<0)return "";
        var folder=P.Choices[n].Folder;
        return P.BasePath(route,n>0?folder:null,n>0?P.Choices[n].TargetPreset:-1);
    }
    void Notices(){
        var roots=Rules.Where(r=>r.Choice>=0&&P.ChoicePreset(r.Choice)!=2).GroupBy(r=>Base(0,r.Choice),CI).ToList();
        foreach(var root in roots){
            var members=root.Select(r=>r.Choice).Distinct().ToList();
            var included=root.Where(r=>r.Items.Any(i=>CI.Equals(Join(r.Destination,i.Relative),License))).ToList();
            foreach(var rule in included)foreach(var i in rule.Items.Where(i=>CI.Equals(Join(rule.Destination,i.Relative),License)))i.Notice=true;
            if(members.Contains(0)){
                Check(included.All(r=>r.Choice==0),"Place the notice in Always installed for a shared runtime folder.");
                members=new List<int>{0};
            }
            foreach(int n in members){
                if(included.Any(r=>r.Choice==n))continue;
                Generated(Join(payloadRoots[n],License),License,NoticeBytes(),n,true);
            }
        }
    }
    void CheckTargets(){
        var files=new Dictionary<string,List<int>>(CI);
        var dirs=new Dictionary<string,List<int>>(CI);
        foreach(var r in Rules){
            var prefix=RuleBase(0,r);
            foreach(var i in r.Items){
                var path=Join(prefix,Join(r.Destination,i.Relative));
                Register(path,r.Choice,files,dirs,true);
                for(var parent=Path.GetDirectoryName(path);!String.IsNullOrEmpty(parent);parent=Path.GetDirectoryName(parent)){
                    if(!Register(parent,r.Choice,dirs,files,false))break;
                }
            }
        }
    }
    bool Register(string path,int n,Dictionary<string,List<int>> same,Dictionary<string,List<int>> other,bool file){
        List<int> owners,opposite;
        if(!same.TryGetValue(path,out owners))same[path]=owners=new List<int>();
        if(!file && owners.Contains(n))return false;
        if((file&&owners.Any(a=>Compatible(a,n)))||(other.TryGetValue(path,out opposite)&&opposite.Any(a=>Compatible(a,n))))
            throw new InvalidDataException("Duplicate or conflicting destination: "+path);
        owners.Add(n);
        return true;
    }
    XElement PageXml(InstallPage page){
        var groups=new XElement("optionalFileGroups",new XAttribute("order","Explicit"));
        foreach(var g in page.Groups){
            var plugins=new XElement("plugins",new XAttribute("order","Explicit"));
            foreach(var c in P.Options(g)){
                int n=numbers[c.Id];
                string description=c.Description??"";
                if(!String.IsNullOrEmpty(c.Requires))description+="\nRequires "+P.Choices[numbers[c.Requires]].Name+".";
                if(P.ChoicePreset(n)==0&&!String.IsNullOrEmpty(c.Folder))description+="\nEnable "+c.Folder+@" : 1 in RuneSchema\mods\runeschema.txt.";
                if(c.Checks.Count>0)description+="\n\n"+c.CheckText;
                var item=Plugin(c.Name,Choice.Annotate(description.Trim(),c.Note),"option"+n,"yes");
                item.Element("typeDescriptor").Element("type").SetAttributeValue("name",c.Kind);
                if(!String.IsNullOrEmpty(c.Picture))AttachPicture(item,c.Picture,n);
                else if(!String.IsNullOrEmpty(page.Picture))AttachPicture(item,page.Picture,-5-P.Pages.IndexOf(page));
                if(!String.IsNullOrEmpty(c.Requires)||c.Checks.Count>0){
                    var conditions=Depends("dependencies",String.IsNullOrEmpty(c.Requires)?new string[0]:needs[numbers[c.Requires]].Select(Flag).ToArray());
                    conditions.Add(c.Checks.Select(t=>new XElement("fileDependency",new XAttribute("file",t.File),new XAttribute("state",t.State))));
                    item.Element("typeDescriptor").ReplaceNodes(new XElement("dependencyType",
                        new XElement("defaultType",new XAttribute("name","NotUsable")),
                        new XElement("patterns",new XElement("pattern",conditions,
                            new XElement("type",new XAttribute("name",c.Kind))))));
                }
                plugins.Add(item);
            }
            groups.Add(new XElement("group",new XAttribute("name",g.Name),new XAttribute("type",g.Mode),plugins));
        }
        return new XElement("installStep",new XAttribute("name",page.Name),
            String.IsNullOrEmpty(page.Requires)?null:Depends("visible",needs[numbers[page.Requires]].Select(Flag).ToArray()),groups);
    }
}