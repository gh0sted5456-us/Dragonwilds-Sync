using System;
using System.Collections.Generic;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Text;
using System.Text.RegularExpressions;
using System.Xml;
using System.Xml.Linq;
using System.Reflection;

public class Mapping {
    public string Source {get;set;}
    public string Inside {get;set;} // null for disk, empty for the whole ZIP
    public string Destination {get;set;}
    public List<string> Excludes=new List<string>();
    public bool Single;
    public int Priority;
    public bool Folder {get{return Inside!=null?!Single:Directory.Exists(Source);}}
    public string Leaf {get{return Path.GetFileName(Inside??Source);}}
    public bool IsExcluded(string relativePath){
        if(Excludes==null||Excludes.Count==0||String.IsNullOrEmpty(relativePath))return false;
        string norm=relativePath.Replace('/','\\').Trim('\\');
        foreach(var raw in Excludes){
            if(String.IsNullOrWhiteSpace(raw))continue;
            string ex=raw.Replace('/','\\').Trim('\\');
            if(String.Equals(norm,ex,StringComparison.OrdinalIgnoreCase)||
               norm.StartsWith(ex+"\\",StringComparison.OrdinalIgnoreCase))return true;
        }
        return false;
    }
    static readonly string[] JunkExt={".log",".tmp",".bak",".old",".dmp",".pdb",".cache"};
    static readonly string[] JunkNames={"thumbs.db","desktop.ini",".ds_store","health-report.txt"};
    static readonly string[] JunkDirs={"logs","backups","cache",".git",".vs","__pycache__"};
    public static bool IsCommonJunk(string relativePath){
        if(String.IsNullOrWhiteSpace(relativePath))return false;
        string norm=relativePath.Replace('/','\\').Trim('\\');
        var parts=norm.Split('\\');
        string file=parts[parts.Length-1];
        if(JunkNames.Contains(file,StringComparer.OrdinalIgnoreCase))return true;
        string ext=Path.GetExtension(file);
        if(JunkExt.Contains(ext,StringComparer.OrdinalIgnoreCase))return true;
        for(int i=0;i<parts.Length-1;i++)
            if(JunkDirs.Contains(parts[i],StringComparer.OrdinalIgnoreCase))return true;
        return false;
    }
    public string RuntimeDestination(bool addon){
        string dest=Destination??"";
        if(!addon)return dest;
        if(Folder)return dest==""&&String.Equals(Leaf,"paks",StringComparison.OrdinalIgnoreCase)?Leaf:dest;
        if(dest!=""&&dest!=Leaf)return dest;
        var parent=Path.GetFileName(Path.GetDirectoryName(Inside??Source));
        return String.Equals(parent,"paks",StringComparison.OrdinalIgnoreCase)?parent+"\\"+Leaf:dest;
    }
    public string ShortName {get{return Inside==null?Path.GetFileName(Source):Path.GetFileName(Source)+"  ›  /"+Inside;}}
    public string Target {
        get{
            string baseTarget=!String.IsNullOrEmpty(Destination)?Destination:!Folder?Leaf:"Base folder";
            int stripped=Excludes==null?0:Excludes.Count;
            return stripped>0?baseTarget+"  ("+stripped+" stripped)":baseTarget;
        }
    }
    public string Display {
        get{
            string path=Inside==null ? Source : Source+"  ›  /"+Inside;
            return Excludes!=null&&Excludes.Count>0?path+"\nStripped: "+String.Join(", ",Excludes.Take(8))+(Excludes.Count>8?"…":""):path;
        }
    }
}
public class Requirement {
    public string Name {get;set;}
    public string Url {get;set;}
    public string Plugin {get;set;}
    public string Note {get;set;}
    public byte[] Thumbnail;
    public string ArtStatus {get{return Thumbnail==null?"":"PNG";}}
    public Requirement Copy(){return (Requirement)MemberwiseClone();}
}
public class PluginCheck {
    public static readonly string[] States={"Active","Inactive","Missing"};
    public string File="", State="Active";
    public static void Validate(IEnumerable<PluginCheck> list){
        var seen=new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach(var check in list){
            if(check==null||!States.Contains(check.State)||String.IsNullOrWhiteSpace(check.File)||
               Plan.Safe(check.File).Contains("\\")||!seen.Add(check.File))
                throw new InvalidDataException("Enter each plugin filename once, without a folder, and choose its state.");
        }
    }
}
public class Choice {
    public string Note="";
    public List<PluginCheck> Checks=new List<PluginCheck>();
    public string CheckText {get{return Checks.Count==0?"":"Compatibility patch · "+
        String.Join(", ",Checks.Select(t=>t.File+" ("+t.State.ToLowerInvariant()+")"));}}
    public const string NoteLabel="Author note: ";
    public static string Annotate(string text,string note){
        return String.IsNullOrWhiteSpace(note)?text:(text.Trim()+"\n\n"+NoteLabel+note.Trim()).Trim();
    }
    public static readonly string[] Kinds={"Optional","Recommended","Required","NotUsable","CouldBeUsable"};
    public string Id=Guid.NewGuid().ToString("N"),Group="",Requires="",Folder="";
    public int TargetPreset=-1; // -1 inherits Project.Preset; 0=RuneSchema, 1=UE4SS, 2=Traditional/Game root
    public string Picture="",Kind="Optional";
    public string Name {get;set;}
    public string Description {get;set;}
    public List<Mapping> Maps = new List<Mapping>();
}
public partial class Project {
    public string Library="";
    public string[] RuneText,UE4SSText;
    [System.Xml.Serialization.XmlIgnore]
    public string[] PlatformText {
        get{return Preset==0?RuneText:UE4SSText;}
        set{if(Preset==0)RuneText=value;else UE4SSText=value;}
    }
    public List<string> Documents=new List<string>();
    public string Banner="", Website="", Description="", SyncManifestJson="";
    public List<Requirement> Requirements=new List<Requirement>();
    public int Preset;
    public bool UsePakLoader;
    public int CurseForgeId;
    public string Name="", Version="1.0", Mod="", Root=Roots[0];
    // Keep the single Author element readable by older projects and mod managers.
    [System.Xml.Serialization.XmlIgnore]
    public string[] Authors=new string[0];
    public string Author {
        get{return String.Join("; ",Authors);}
        set{
            var seen=new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            Authors=(value??"").Split(';','\r','\n').Select(s=>s.Trim())
                .Where(s=>s.Length>0&&seen.Add(s)).ToArray();
        }
    }
    public List<Choice> Choices = new List<Choice>{new Choice{Name="Always installed"}};
    public static readonly string[] Roots={
        @"RSDragonwilds\Binaries\{platform}\ue4ss\Mods\RuneSchema\mods\{mod}",
        @"RSDragonwilds\Binaries\{platform}\ue4ss\Mods\{mod}", ""};
    public bool Dragon {get{return Preset!=2;}}
    public bool Owned {get{return Dragon && Author.IndexOf("Jonesing4Space",StringComparison.OrdinalIgnoreCase)>=0;}}
    public int ChoicePreset(int choice){
        if(choice>0&&choice<Choices.Count){
            int tp=Choices[choice].TargetPreset;
            if(tp>=0&&tp<=2)return tp;
        }
        return Preset;
    }
    public string BasePath(int route,string folder=null,int presetOverride=-1) {
        if(HasLaunchers)return Launchers[route].Destination;
        int activePreset=presetOverride>=0&&presetOverride<=2?presetOverride:Preset;
        if(activePreset==2)return presetOverride==2?(folder??""):Root;
        string template=activePreset==0?Roots[0]:(Preset==1?Root:Roots[1]);
        return template.Replace("{platform}",route==2?"WinGDK":"Win64").Replace("{mod}",String.IsNullOrEmpty(folder)?Mod:folder);
    }
}
public class Item {
    public string ZipName, Relative, Entry, Source;
    public long Size;
    public DateTime Stamp;
    public byte[] Data;
    public bool Notice;
}
public class Rule {
    public int Choice,Priority;
    public int[] AnyChoice;
    public List<int[]> Combinations;
    public bool Included(HashSet<int> selected){
        if(Combinations!=null)return Combinations.Any(group=>group.All(selected.Contains));
        return AnyChoice==null ? Choice<=0||selected.Contains(Choice) : AnyChoice.Any(selected.Contains);
    }
    public string Source, Destination;
    public bool Folder, GameRoot;
    public List<Item> Items=new List<Item>();
}
public partial class Plan {
    public const string License="license-jonesing4space.txt";
    public const string Override="vortex_override_instructions.json";
    public const string IdFile="ID.txt";
    internal const string ModsDir=@"RSDragonwilds\Content\Paks\~mods\";
    public const string Marker=ModsDir+".keep", AddonMarker=ModsDir+".kpeep";
    public const string Hint="In Vortex choose Root Folder if the mod type shows Default.";
    public static string SplitPaksFolder(string folder){return ModsDir+Safe(folder+"_Paks");}
    public static bool IsPakFile(string path){
        string ext=Path.GetExtension(path);
        return CI.Equals(ext,".pak")||CI.Equals(ext,".utoc")||CI.Equals(ext,".ucas");
    }
    static string SplitPakRelative(string runtimePath){
        return runtimePath.StartsWith(@"paks\",StringComparison.OrdinalIgnoreCase)?runtimePath.Substring(5):runtimePath;
    }
    public static List<Requirement> ActiveRequirements(Project p){
        var list=p.Requirements.ToList();
        if(p.Dragon&&p.UsePakLoader&&!list.Any(r=>r!=null&&(Nexus.IsSettingsMenuLink(r.Url)||CI.Equals((r.Name??"").Trim(),Nexus.SettingsMenuName))))
            list.Add(Nexus.SettingsMenuRequirement());
        return list;
    }
    public static string BuildIdText(Project p,string modFolder){
        string domain;int modId;
        if(Nexus.TryParseLink(p.Website,out domain,out modId)){
            var lines=new List<string>{
                "id="+modId,
                "source=nexus",
                "name="+(p.Name??"").Trim(),
                "author="+(p.Author??"").Trim(),
                "version="+(p.Version??"").Trim(),
                "mod="+(modFolder??"").Trim(),
                "url="+Nexus.CanonicalLink(domain,modId)
            };
            return String.Join("\r\n",lines)+"\r\n";
        }
        string cfGame,cfSec,cfSlug;
        if(CurseForge.TryParseLink(p.Website,out cfGame,out cfSec,out cfSlug)){
            var lines=new List<string>{
                "id="+(p.CurseForgeId>0?p.CurseForgeId.ToString():cfSlug),
                "source=curseforge",
                "name="+(p.Name??"").Trim(),
                "author="+(p.Author??"").Trim(),
                "version="+(p.Version??"").Trim(),
                "mod="+(modFolder??"").Trim(),
                "url="+CurseForge.CanonicalLink(cfGame,cfSec,cfSlug)
            };
            return String.Join("\r\n",lines)+"\r\n";
        }
        int numericId;
        const string cfPrefix="https://www.curseforge.com/projects/";
        if(p.Website!=null&&p.Website.StartsWith(cfPrefix,StringComparison.OrdinalIgnoreCase)&&
            CurseForge.TryParseId(p.Website.Substring(cfPrefix.Length),out numericId)){
            return String.Join("\r\n",new[]{"id="+numericId,"source=curseforge","name="+p.Name,"author="+p.Author,
                "version="+p.Version,"mod="+modFolder,"url="+cfPrefix+numericId})+"\r\n";
        }
        string ghOwner,ghRepo;
        if(GitHubMods.TryParseLink(p.Website,out ghOwner,out ghRepo)){
            var lines=new List<string>{
                "id="+ghOwner+"/"+ghRepo,
                "source=github",
                "name="+(p.Name??"").Trim(),
                "author="+(p.Author??"").Trim(),
                "version="+(p.Version??"").Trim(),
                "mod="+(modFolder??"").Trim(),
                "url="+GitHubMods.CanonicalLink(ghOwner,ghRepo)
            };
            return String.Join("\r\n",lines)+"\r\n";
        }
        return null;
    }
    public static readonly string[] Routes={"Player  /  Steam  /  Windows","Player  /  Steam  /  Linux + Proton",
        "Player  /  Game Pass  /  Windows","Server  /  Windows","Server  /  Linux + Wine"};
    public readonly Project P;
    public List<Rule> Rules=new List<Rule>();
    public List<Item> Items=new List<Item>();
    public long Bytes {get{return Items.Sum(i=>i.Size);}}
    static readonly StringComparer CI=StringComparer.OrdinalIgnoreCase;
    static void Check(bool ok,string message){if(!ok)throw new InvalidDataException(message);}
    public static string Safe(string path,bool blank=false){
        if(blank && path=="")return "";
        Check(!String.IsNullOrWhiteSpace(path),"Enter a valid relative path.");
        path=path.Replace('/','\\');
        XmlConvert.VerifyXmlChars(path);
        foreach(string part in path.Split('\\')){
            Check(part.Length>0 && part.Length<=255 && part.Trim()==part && !part.EndsWith(".") &&
                part.IndexOfAny(Path.GetInvalidFileNameChars())<0 &&
                !Regex.IsMatch(part,@"^(CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³]) *(?:\.|$)",RegexOptions.IgnoreCase),
                "Unsafe or invalid relative path: "+path);
        }
        return path;
    }
    internal static bool IsLocalPath(string path){
        return !String.IsNullOrWhiteSpace(path) && Regex.IsMatch(path,@"^[a-zA-Z]:\\");
    }
    public static void Local(string path,bool output){
        Check(IsLocalPath(path),"Choose a full path on a local drive.");
        Safe(path.Substring(3));
        // .NET expands 8.3 names (e.g. the runner's temp directory). Validate
        // every component before expansion and inspect the resolved parents.
        path=Path.GetFullPath(path);
        Check(IsLocalPath(path),"Use a full local path.");
        Safe(path.Substring(3));
        for(string p=path;p!=null;p=Path.GetDirectoryName(p)){
            if(output && p==path && !File.Exists(p) && !Directory.Exists(p))continue;
            Check((File.GetAttributes(p)&FileAttributes.ReparsePoint)==0,"Links are not supported: "+p);
        }
    }
    internal static IEnumerable<string> Walk(string dir){
        foreach(var path in Directory.EnumerateFileSystemEntries(dir)){
            var attrs=File.GetAttributes(path);
            Check((attrs&FileAttributes.ReparsePoint)==0,"Linked payload: "+path);
            if((attrs&FileAttributes.Directory)==0)yield return path;
            else foreach(var child in Walk(path))yield return child;
        }
    }
    static string Join(string dir,string rel){return dir==""?rel:rel==""?dir:dir+"\\"+rel;}
    readonly Dictionary<string,ArchiveIndex> archives=new Dictionary<string,ArchiveIndex>(CI);
    internal static string FileLabel(string name){
        var invalid=Path.GetInvalidFileNameChars();
        var text=new string(name.Select(c=>invalid.Contains(c)?'_':c).ToArray()).Trim().TrimEnd('.');
        try{return Safe(text);}catch(InvalidDataException){return "Installer";}
    }
    readonly Dictionary<int,string> payloadRoots=new Dictionary<int,string>();
    readonly HashSet<string> optionNames=new HashSet<string>(CI);
    string PayloadRoot(int choice){
        int tp=P.ChoicePreset(choice);
        string mod=P.Dragon&&tp!=2?Path.GetFileName(Base(0,choice)):FileLabel(choice>0&&!String.IsNullOrEmpty(P.Choices[choice].Folder)?P.Choices[choice].Folder:P.Name);
        if(choice==0)return Join("payload",mod);
        string label=FileLabel(P.Choices[choice].Name),unique=label;
        for(int i=2;!optionNames.Add(unique);i++){
            string suffix=" ("+i+")";
            unique=(label.Length+suffix.Length<=255?label:"Option")+suffix;
        }
        return Join(Join("options",unique),mod);
    }
    // A FOMOD folder installs its entire subtree. Never include a nested mapping twice.
    IEnumerable<Rule> PackChoice(IGrouping<int,Rule> group,bool gameRoot){
        if(group.Key<0||!group.Any(r=>r.Folder)||group.Count()==1)return group;
        var folders=new HashSet<string>(CI);
        var overlaps=new HashSet<string>(CI);
        foreach(var rule in group){
            if(rule.Folder&&!folders.Add(rule.Source))overlaps.Add(rule.Source);
            for(string dir=Path.GetDirectoryName(rule.Source);!String.IsNullOrEmpty(dir);dir=Path.GetDirectoryName(dir))
                if(!overlaps.Add(dir))break;
        }
        if(!folders.Overlaps(overlaps))return group;
        int priority=group.First().Priority;
        if(group.All(r=>r.Priority==priority)){
            bool tradChoice=P.Dragon&&P.ChoicePreset(group.Key)==2;
            string mod=P.Dragon&&!tradChoice?Path.GetFileName(Base(0,group.Key)):"";
            string rootSource=gameRoot&&!tradChoice?payloadRoots[group.Key]+"_Paks":payloadRoots[group.Key];
            string rootDest=gameRoot?(tradChoice?Base(0,group.Key):SplitPaksFolder(mod)):"";
            var root=new Rule{Choice=group.Key,Priority=priority,Folder=true,GameRoot=gameRoot,Source=rootSource,Destination=rootDest};
            foreach(var rule in group)foreach(var item in rule.Items){
                string sub=gameRoot?(rootDest==""?rule.Destination:rule.Destination.Length>rootDest.Length?rule.Destination.Substring(rootDest.Length+1):""):rule.Destination;
                item.Relative=Join(sub,item.Relative);
                root.Items.Add(item);
            }
            return new[]{root};
        }
        // Different priorities must stay separate. Expand only the overlapping folders.
        return group.SelectMany(r=>r.Folder&&overlaps.Contains(r.Source)?IndividualFiles(r):new[]{r});
    }
    static IEnumerable<Rule> IndividualFiles(Rule rule){
        foreach(var item in rule.Items){
            var dest=Join(rule.Destination,item.Relative);
            item.Relative="";
            yield return new Rule{Choice=rule.Choice,Priority=rule.Priority,GameRoot=rule.GameRoot,Source=item.ZipName,Destination=dest,Items={item}};
        }
    }
    void Add(Mapping m,int choice){
        Local(m.Source,false);
        bool folder=m.Folder;
        int tp=P.ChoicePreset(choice);
        bool dragonChoice=P.Dragon&&tp!=2;
        bool tradInDragon=P.Dragon&&tp==2;
        string dest=Safe(m.RuntimeDestination(dragonChoice),true);
        if(!folder && dest=="")dest=Safe(m.Leaf);
        string effectiveDest=tradInDragon?Join(Base(0,choice),dest):dest;
        Rule rule=new Rule{Priority=m.Priority,Choice=choice,Folder=folder,GameRoot=tradInDragon,Destination=effectiveDest,Source=Join(payloadRoots[choice],dest)};
        if(m.Inside!=null){
            ArchiveIndex index;
            if(!archives.TryGetValue(m.Source,out index))archives[m.Source]=index=new ArchiveIndex(m.Source);
            index.Map(m,rule);
        }else{
            foreach(string file in folder?Walk(m.Source):new[]{m.Source}){
                if(Workspace.IsTemplateFile(file)){
                    Check(folder,"Builder templates and shortcuts cannot be installed.");
                    continue;
                }
                string rel=folder?Safe(file.Substring(m.Source.Length+1)):"";
                if(folder&&m.IsExcluded(rel))continue;
                var info=new FileInfo(file);
                rule.Items.Add(new Item{ZipName=Join(rule.Source,rel),Relative=rel,Source=file,Size=info.Length,Stamp=info.LastWriteTimeUtc});
            }
        }
        Check(rule.Items.Count>0,"Empty, missing or fully stripped payload: "+m.Display);
        if(dragonChoice&&!P.UsePakLoader){
            var runtimeItems=new List<Item>();
            var pakItems=new List<Item>();
            foreach(var item in rule.Items){
                string fullRel=Join(dest,item.Relative);
                if(IsPakFile(fullRel))pakItems.Add(item);
                else runtimeItems.Add(item);
            }
            if(pakItems.Count>0){
                string mod=Path.GetFileName(Base(0,choice));
                string pakRoot=payloadRoots[choice]+"_Paks";
                string pakDestRoot=SplitPaksFolder(mod);
                if(folder){
                    var pakRule=new Rule{Priority=m.Priority,Choice=choice,Folder=true,GameRoot=true,Source=pakRoot,Destination=pakDestRoot};
                    foreach(var item in pakItems){
                        string pakRel=Safe(SplitPakRelative(Join(dest,item.Relative)));
                        item.Relative=pakRel;
                        item.ZipName=Join(pakRoot,pakRel);
                        pakRule.Items.Add(item);
                    }
                    pakRule.Items.Sort((a,b)=>CI.Compare(a.Relative,b.Relative));
                    Rules.Add(pakRule);
                    Items.AddRange(pakRule.Items);
                }else{
                    var item=pakItems[0];
                    string pakRel=Safe(SplitPakRelative(dest));
                    string pakZip=Join(pakRoot,pakRel);
                    item.Relative="";
                    item.ZipName=pakZip;
                    var pakRule=new Rule{Priority=m.Priority,Choice=choice,Folder=false,GameRoot=true,Source=pakZip,Destination=Join(pakDestRoot,pakRel),Items={item}};
                    Rules.Add(pakRule);
                    Items.Add(item);
                }
                if(runtimeItems.Count==0)return;
                rule.Items=runtimeItems;
            }
        }
        if(folder)rule.Items.Sort((a,b)=>CI.Compare(a.Relative,b.Relative));
        Rules.Add(rule);
        Items.AddRange(rule.Items);
    }
    Rule Generated(string source,string dest,byte[] data,int choice=-1,bool notice=false){
        var item=new Item{ZipName=source,Relative="",Data=data,Size=data.Length,Notice=notice};
        Items.Add(item);
        var rule=new Rule{Source=source,Destination=dest,Choice=choice,Items={item}};
        Rules.Add(rule);return rule;
    }
    static byte[] NoticeBytes(){
        using(var stream=Assembly.GetExecutingAssembly().GetManifestResourceStream(License))
        using(var ms=new MemoryStream()){stream.CopyTo(ms);return ms.ToArray();}
    }
    static void Link(string value){
        Uri uri;
        Check(Uri.TryCreate(value,UriKind.Absolute,out uri) && (uri.Scheme=="http"||uri.Scheme=="https") &&
            !String.IsNullOrWhiteSpace(uri.Host) && uri.UserInfo=="" && !Regex.IsMatch(value,@"[\s\\]"),
            "Use a full http or https URL: "+value);
        XmlConvert.VerifyXmlChars(value);
    }
    public static void Details(Project p){
        if(!String.IsNullOrEmpty(p.Website))Link(p.Website);
        XmlConvert.VerifyXmlChars(p.Description);
        var seen=new HashSet<string>(CI);
        foreach(var r in p.Requirements){
            Check(r!=null && !String.IsNullOrWhiteSpace(r.Name) && seen.Add(r.Name.Trim()),"Give every requirement a unique name.");
            XmlConvert.VerifyXmlChars(r.Name+(r.Note??""));
            Check(!String.IsNullOrEmpty(r.Url)||!String.IsNullOrEmpty(r.Plugin),"Add a link for "+r.Name+" in Pictures & requirements or remove the requirement.");
            if(!String.IsNullOrEmpty(r.Url))Link(r.Url);
            if(!String.IsNullOrEmpty(r.Plugin))Check(!Safe(r.Plugin).Contains("\\"),"Enter just the active plugin filename.");
        }
    }
    static string ArtPath(string file,int index){
        string ext=Path.GetExtension(file.Split('|').Last()).ToLowerInvariant();
        // Negative indices reserve pages 1–4 for platform questions. Positive indices are choices.
        return @"fomod\images\"+(index<0?"page-"+(-index):index==0?"banner":"choice-"+index)+(ext==".webp"?".png":ext);
    }
    static void AttachPicture(XElement plugin,string file,int index){
        plugin.Element("description").AddAfterSelf(new XElement("image",new XAttribute("path",ArtPath(file,index))));
    }
    public static System.Windows.Media.Imaging.BitmapImage Thumbnail(string file,int width=720){
        var parts=file.Split('|');
        Local(parts[0],false);
        Check(Regex.IsMatch(parts.Last(),@"\.(webp|png|jpe?g|bmp)$",RegexOptions.IgnoreCase),"Choose a WebP, PNG, BMP or JPEG picture.");
        var image=new System.Windows.Media.Imaging.BitmapImage();
        using(var zip=parts.Length==1?null:Archives.Open(parts[0]))
        using(Stream stream=zip==null?(Stream)File.OpenRead(file):ArchiveIndex.Entry(zip,parts[1],33554432).Open()){
            using(var memory=new MemoryStream()){
            if(zip!=null){
                var block=new byte[65536];int count;
                while((count=stream.Read(block,0,block.Length))>0){
                    Check(memory.Length+count<=33554432,"Image exceeds 32 MiB.");
                    memory.Write(block,0,count);
                }
                memory.Position=0;
            }
            var data=zip==null?stream:memory;
            Check(data.Length<=33554432,"Image exceeds 32 MiB.");
            System.Windows.Media.Imaging.BitmapFrame frame;
            try{frame=System.Windows.Media.Imaging.BitmapFrame.Create(data,System.Windows.Media.Imaging.BitmapCreateOptions.DelayCreation,System.Windows.Media.Imaging.BitmapCacheOption.None);}
            catch(NotSupportedException){throw new InvalidDataException("Cannot decode this image. For WebP, check the Windows WebP Image Extension.");}
            int w=frame.PixelWidth,h=frame.PixelHeight;
            Check(w>0&&h>0&&(long)w*h<=64000000,"Image exceeds 64 megapixels.");
            data.Position=0;
            image.BeginInit();
            image.CacheOption=System.Windows.Media.Imaging.BitmapCacheOption.OnLoad;
            if(Math.Max(w,h)>width){
                if(w>h)image.DecodePixelWidth=width;else image.DecodePixelHeight=width;
            }
            image.StreamSource=zip==null?stream:memory;
            image.EndInit();
            }
        }
        image.Freeze();return image;
    }
    void Art(string file,int index){
        if(String.IsNullOrEmpty(file))return;
        bool webp=file.EndsWith(".webp",StringComparison.OrdinalIgnoreCase);
        var picture=Thumbnail(file,webp?2048:720);
        Resource(file,ArtPath(file,index));
        if(webp){
            var encoder=new System.Windows.Media.Imaging.PngBitmapEncoder();
            encoder.Frames.Add(System.Windows.Media.Imaging.BitmapFrame.Create(picture));
            using(var buffer=new MemoryStream()){
                encoder.Save(buffer);
                var item=Items.Last();
                item.Data=buffer.ToArray();item.Size=item.Data.Length;
            }
        }
    }
    void Resource(string file,string path){
        var parts=file.Split('|');
        Local(parts[0],false);
        var f=new FileInfo(parts[0]);
        var item=new Item{Source=f.FullName,ZipName=Safe(path),Stamp=f.LastWriteTimeUtc,Size=f.Length};
        if(parts.Length>1)using(var z=Archives.Open(parts[0])){
            var entry=ArchiveIndex.Entry(z,parts[1],long.MaxValue);
            item.Entry=entry.FullName;item.Size=entry.Length;
        }
        Items.Add(item);
    }
    static string RequirementImage(int i){return @"fomod\images\requirement-"+(i+1)+".png";}
    void Extras(){
        Details(P);
        foreach(var doc in P.Documents)Resource(doc,Path.GetFileName(doc.Split('|').Last()));
        Art(P.Banner,0);
        if(P.HasLaunchers)Art(P.LauncherPicture,-1);
        if(P.Dragon)for(int i=0;i<4;i++)Art(P.PlatformPictures[i],-1-i);
        for(int i=0;i<P.Pages.Count;i++)Art(P.Pages[i].Picture,-5-i);
        for(int i=1;i<P.Choices.Count;i++)Art(P.Choices[i].Picture,i);
        var reqs=ActiveRequirements(P);
        if(reqs.Count==0)return;
        for(int i=0;i<reqs.Count;i++){
            var thumbnail=reqs[i].Thumbnail;
            if(thumbnail==null)continue;
            var bytes=Nexus.Encode(Nexus.Decode(thumbnail));
            Items.Add(new Item{ZipName=RequirementImage(i),Data=bytes,Size=bytes.Length});
        }
        var html=new XElement("html",new XElement("head",new XElement("meta",new XAttribute("charset","utf-8")),
            new XElement("title",P.Name+" requirements")),
            new XElement("body",new XElement("h1",P.Name+" requirements"),new XElement("ul",
            reqs.Select((r,i)=>new XElement("li",
                r.Thumbnail==null?null:new XElement("img",new XAttribute("src",RequirementImage(i).Replace('\\','/')),new XAttribute("alt",""),new XAttribute("width","120")),String.IsNullOrEmpty(r.Url)?(object)r.Name:new XElement("a",new XAttribute("href",r.Url),r.Name),
                String.IsNullOrEmpty(r.Plugin)?"":" — active plugin: "+r.Plugin,
                String.IsNullOrWhiteSpace(r.Note)?null:new XElement("p",r.Note))))));
        var data=Encoding.UTF8.GetBytes("<!doctype html>\n"+html);
        Items.Add(new Item{ZipName="Requirements.html",Data=data,Size=data.Length});
    }
    public Plan(Project p){
        P=p;
        Check(p.Preset>=0 && p.Preset<3 && p.Choices.Count>=1,"Invalid preset or project.");
        Check(!String.IsNullOrWhiteSpace(p.Name) && !String.IsNullOrWhiteSpace(p.Version) && !String.IsNullOrWhiteSpace(p.Author),
            "Enter a mod name, at least one author and a version.");
        XmlConvert.VerifyXmlChars(p.Name+p.Author+p.Version);
        if(p.HasLaunchers)LauncherRoute.Validate(p.Launchers);
        if(p.Preset==0)p.Root=Project.Roots[0];
        if(p.Dragon){
            Check(Safe(p.Mod).IndexOf('\\')<0 && (p.Preset!=0||Regex.IsMatch(p.Mod,@"^[a-zA-Z0-9_-]+$")),
                "Use a single mod folder name. For RuneSchema use letters, digits, underscores or dashes.");
            Check(p.Root.Contains("{platform}") && p.Root.EndsWith(@"\{mod}"),@"Keep {platform} and the final \{mod} in the path.");
            Check(!Regex.IsMatch(p.BasePath(0),@"[{}]"),"Unknown placement token.");
        }
        ValidateFlow();
        for(int n=0;n<p.Choices.Count;n++){
            var c=p.Choices[n];
            Check(!String.IsNullOrWhiteSpace(c.Name) ,"Name every choice.");
            XmlConvert.VerifyXmlChars(c.Name+c.Description);
            Check(c.TargetPreset>=-1&&c.TargetPreset<=2,"Invalid target preset for "+c.Name+".");
            if(p.Dragon&&!String.IsNullOrEmpty(c.Folder)){
                int tp=p.ChoicePreset(n);
                if(tp==2)Safe(c.Folder);
                else Check(!Safe(c.Folder).Contains("\\")&&!Regex.IsMatch(c.Folder,@"[{}]")&&(tp!=0||Regex.IsMatch(c.Folder,@"^[a-zA-Z0-9_-]+$")),"Invalid runtime folder for "+c.Name+".");
            }
            if(c.Maps.Count>0)payloadRoots[n]=PayloadRoot(n);
            foreach(var m in c.Maps)Add(m,n);
        }
        Check(Items.Count>0,"Add a file, folder or archive folder to begin.");
        archives.Clear();
        if(p.Dragon&&p.UsePakLoader)PakLoaders();
        if(p.Dragon)IdTexts();
        SyncManifests();
        if(p.Owned)Notices();
        int payloadCount=Items.Count;
        Extras();
        if(p.Dragon){
            if(p.UsePakLoader)AddonMarkers();
            if(p.Preset==1){
                Generated(p.Mod+"-Paks-README.txt",ModsDir+p.Mod+"-README.txt",
                    Encoding.UTF8.GetBytes(p.Name+" uses this folder for Dragonwilds. Leave .keep in place.\r\n"+Instructions(p)));
                Generated(p.Mod+"-Paks.keep",Marker,new byte[0]);
            }
            Generated(Override,Override,Encoding.UTF8.GetBytes("[{\"value\":\"runescapedragonwilds-root\",\"type\":\"setmodtype\"}]"));
        }
        for(int r=0;r<p.RouteCount;r++)Safe(p.BasePath(r),!p.Dragon);
        // Installer resources precede the named payloads, regardless of input format.
        var resources=Items.GetRange(payloadCount,Items.Count-payloadCount);
        Items.RemoveRange(payloadCount,resources.Count);
        Items.InsertRange(0,resources.OrderBy(i=>i.ZipName.StartsWith("fomod\\")?0:1).ThenBy(i=>i.ZipName,CI));
        CheckTargets();
        Rules=Rules.Where(r=>r.Combinations==null&&!r.GameRoot).GroupBy(r=>r.Choice).SelectMany(g=>PackChoice(g,false))
            .Concat(Rules.Where(r=>r.Combinations==null&&r.GameRoot).GroupBy(r=>r.Choice).SelectMany(g=>PackChoice(g,true)))
            .Concat(Rules.Where(r=>r.Combinations!=null)).ToList();
        Check(Items.Select(i=>i.ZipName).Distinct(CI).Count()==Items.Count,"Repeated archive entry. Check source paths and documentation.");
    }
    void IdTexts(){
        string text=BuildIdText(P,P.Mod);
        if(text==null)return;
        string mainBase=P.BasePath(0,P.Mod);
        bool supplied=Rules.Any(r=>r.Choice>=0&&!r.GameRoot&&CI.Equals(Base(0,r.Choice),mainBase)&&
            r.Items.Any(i=>CI.Equals(Join(r.Destination,i.Relative),IdFile)));
        if(supplied)return;
        if(!payloadRoots.ContainsKey(0))payloadRoots[0]=PayloadRoot(0);
        Generated(Join(payloadRoots[0],IdFile),IdFile,Encoding.UTF8.GetBytes(text),0);
    }
    internal const string SyncManifestFile="dragonwilds-sync.json";
    void SyncManifests(){
        if(String.IsNullOrWhiteSpace(P.SyncManifestJson))return;
        string json=P.SyncManifestJson.Trim();
        byte[] bytes=Encoding.UTF8.GetBytes(json.EndsWith("\n")?json:json+"\n");
        if(P.Dragon){
            string mainBase=P.BasePath(0,P.Mod);
            bool supplied=Rules.Any(r=>r.Choice>=0&&!r.GameRoot&&CI.Equals(Base(0,r.Choice),mainBase)&&
                r.Items.Any(i=>CI.Equals(Join(r.Destination,i.Relative),SyncManifestFile)));
            if(supplied)return;
            if(!payloadRoots.ContainsKey(0))payloadRoots[0]=PayloadRoot(0);
            Generated(Join(payloadRoots[0],SyncManifestFile),SyncManifestFile,bytes,0);
        }else{
            bool supplied=Rules.Any(r=>r.Items.Any(i=>CI.Equals(Join(r.Destination,i.Relative),SyncManifestFile)));
            if(supplied)return;
            if(!payloadRoots.ContainsKey(0))payloadRoots[0]=PayloadRoot(0);
            Generated(Join(payloadRoots[0],SyncManifestFile),SyncManifestFile,bytes,0);
        }
    }
    string RuleBase(int route,Rule r){return r.GameRoot||r.Choice<0?"":Base(route,r.Choice);}
    internal const string LoaderFile="PAKLoader.json";
    internal const string LoaderJson="{\"version\": 1}";
    void PakLoaders(){
        // Inspect the layout the player will receive, including renames and ZIP subfolders.
        foreach(var root in Rules.Where(r=>r.Choice>=0&&!r.GameRoot&&P.ChoicePreset(r.Choice)==1).GroupBy(r=>Base(0,r.Choice),CI).ToList()){
            string mod=Path.GetFileName(root.Key);
            if(root.Key.Split('\\').Any(part=>CI.Equals(part,"RuneSchema")))continue;
            var code=new HashSet<int>();
            var cooked=new HashSet<int>();
            var supplied=new HashSet<int>();
            string folder=null;
            foreach(var rule in root)foreach(var item in rule.Items){
                string path=Join(rule.Destination,item.Relative);
                if(CI.Equals(path,@"Scripts\main.lua")||CI.Equals(path,@"dlls\main.dll"))code.Add(rule.Choice);
                if(CI.Equals(path,@"paks\"+LoaderFile))supplied.Add(rule.Choice);
                if(path.StartsWith(@"paks\",StringComparison.OrdinalIgnoreCase)&&CI.Equals(Path.GetExtension(path),".pak")){
                    cooked.Add(rule.Choice);
                    if(folder==null)folder=path.Substring(0,4);
                }
            }
            if(code.Count==0||cooked.Count==0||supplied.Contains(0))continue;
            // An authored loader takes precedence on every branch where it could install.
            var triggers=new List<int[]>();
            foreach(int a in code)foreach(int b in cooked){
                if(!Compatible(a,b)||supplied.Any(s=>Compatible(a,s)&&Compatible(b,s)))continue;
                int[] pair=a==0||needs[b].Contains(a)?new[]{b}:
                    b==0||needs[a].Contains(b)?new[]{a}:new[]{a,b};
                if(triggers.Any(t=>t.All(n=>n==0||needs[a].Contains(n)||needs[b].Contains(n))))continue;
                triggers.RemoveAll(t=>pair.All(n=>n==0||t.Any(x=>needs[x].Contains(n))));
                triggers.Add(pair);
            }
            if(triggers.Count==0)continue;
            string dest=Join(folder,LoaderFile);
            byte[] bytes=Encoding.UTF8.GetBytes(LoaderJson);
            // Keep the file inside the named mod folder whenever one choice owns it.
            if(triggers.All(t=>t.Length==1)&&!triggers.Any(t=>triggers.Any(u=>t!=u&&Compatible(t[0],u[0])))){
                foreach(var t in triggers)Generated(Join(payloadRoots[t[0]],dest),dest,bytes,t[0]);
            }else{
                // Independently selectable components share a single conditional source.
                var rule=Generated(Join(Join("shared",mod),dest),dest,bytes,triggers[0][0]);
                rule.Combinations=triggers;
            }
        }
    }
    public static string KeepPath(string folder){return ModsDir+folder+@"\.keep";}
    void AddonMarkers(){
        // A shared marker is unconditional. Otherwise install it once if any owning choice is selected.
        var groups=Rules.Where(r=>r.Choice>=0&&!r.GameRoot&&P.ChoicePreset(r.Choice)==0&&
                r.Items.Any(i=>("\\"+Join(r.Destination,i.Relative)).IndexOf(@"\paks\",StringComparison.OrdinalIgnoreCase)>=0))
            .GroupBy(r=>Path.GetFileName(Base(0,r.Choice)),CI).ToList();
        foreach(var group in groups){
            var rule=Generated(group.Key+"-Paks.keep",KeepPath(group.Key),new byte[0]);
            var owners=group.Select(r=>r.Choice).Distinct().ToArray();
            if(!owners.Contains(0))rule.AnyChoice=owners;
        }
    }
    static string Instructions(Project project){
        return Hint+" Requires working UE4SS."+(project.Preset==0?
            @" Requires RuneSchema. In RuneSchema\mods\runeschema.txt enable each selected add-on as FolderName : 1.":"");
    }
    public List<string> Preview(int route,int choice){
        return SelectedFiles(route,needs[choice]);
    }
    public List<string> SelectedFiles(int route,HashSet<int> selected){
        var files=new HashSet<string>(CI);
        var dirs=new HashSet<string>(CI);
        var list=new List<string>();
        foreach(var rule in Rules.Where(t=>t.Included(selected))){
            foreach(var i in rule.Items){
                string dest=Join(RuleBase(route,rule),Join(rule.Destination,i.Relative));
                Check(files.Add(dest)&&!dirs.Contains(dest),"Duplicate or conflicting destination: "+dest);
                for(string d=Path.GetDirectoryName(dest);!String.IsNullOrEmpty(d);d=Path.GetDirectoryName(d)){
                    Check(!files.Contains(d),"File is also a directory: "+d);
                    if(!dirs.Add(d))break;
                }
                list.Add(dest);
            }
        }
        return list;
    }
    static XElement Depends(string element,params string[] flags){
        return new XElement(element,new XAttribute("operator","And"),flags.Select(s=>{
            var pair=s.Split('=');
            return new XElement("flagDependency",new XAttribute("flag",pair[0]),new XAttribute("value",pair[1]));
        }));
    }
    static XElement Plugin(string name,string description,string flag,string value){
        return new XElement("plugin",new XAttribute("name",name),new XElement("description",description??""),
            new XElement("conditionFlags",new XElement("flag",new XAttribute("name",flag),value)),
            new XElement("typeDescriptor",new XElement("type",new XAttribute("name","Optional"))));
    }
    static XElement Step(string name,XElement visible,params XElement[] plugins){
        return new XElement("installStep",new XAttribute("name",name),visible,
            new XElement("optionalFileGroups",new XAttribute("order","Explicit"),
            new XElement("group",new XAttribute("name",name),new XAttribute("type","SelectExactlyOne"),
            new XElement("plugins",new XAttribute("order","Explicit"),plugins))));
    }
    IEnumerable<XElement> Files(int choice,int route,bool gameRoot=false){
        return Rules.Where(r=>r.Choice==choice&&r.GameRoot==gameRoot&&r.AnyChoice==null&&r.Combinations==null).Select(r=>new XElement(r.Folder?"folder":"file",
            new XAttribute("source",r.Source),new XAttribute("destination",Join(RuleBase(route,r),r.Destination)),
            new XAttribute("priority",r.Priority)));
    }
    public static XElement[] PlatformSteps(Project project){
        var steps=new[]{
            Step("Player or Server",null,
                Plugin("Player","Play Dragonwilds. "+Instructions(project),"target","Player"),
                Plugin("Server","Dedicated server. "+Instructions(project),"target","Server")),
            Step("Steam or Game Pass",Depends("visible","target=Player"),
                Plugin("Steam","Use the Steam game root. Next, choose Windows or Linux / Proton.","storefront","Steam"),
                Plugin("Game Pass","Use the Game Pass Content root on Windows. This selects WinGDK and skips the operating system question.","storefront","GamePass")),
            Step("Steam Operating System",Depends("visible","target=Player","storefront=Steam"),
                Plugin("Windows","Steam on Windows.","playerOs","Windows"),
                Plugin("Linux / Proton","Steam or Steam Deck through Proton.","playerOs","Linux")),
            Step("Server Operating System",Depends("visible","target=Server"),
                Plugin("Windows","Windows dedicated server.","serverOs","Windows"),
                Plugin("Linux","Windows server through Proton or Wine.","serverOs","Linux"))
        };
        int i=0;
        foreach(var step in steps){
            step.Descendants("group").Single().SetAttributeValue("name",(string)step.Attribute("name")+"?");
            var picture=project.PlatformPictures[i/2];
            if(!String.IsNullOrEmpty(picture))
                foreach(var option in step.Descendants("plugin").ToList())AttachPicture(option,picture,-1-i/2);
            foreach(var text in step.Descendants("description")){
                if(project.PlatformText!=null&&!String.IsNullOrWhiteSpace(project.PlatformText[i]))
                    text.Value=XmlConvert.VerifyXmlChars(project.PlatformText[i]);
                i++;
            }
        }
        return steps;
    }
    public XElement Config(){
        XNamespace xsi="http://www.w3.org/2001/XMLSchema-instance";
        var config=new XElement("config",new XAttribute(XNamespace.Xmlns+"xsi",xsi),
            new XAttribute(xsi+"noNamespaceSchemaLocation","http://qconsulting.ca/fo3/ModConfig5.0.xsd"),new XElement("moduleName",P.Name));
        if(!String.IsNullOrEmpty(P.Banner))config.Add(new XElement("moduleImage",new XAttribute("path",ArtPath(P.Banner,0)),new XAttribute("showImage",true)));
        var reqs=ActiveRequirements(P);
        var enforced=reqs.Where(r=>!String.IsNullOrEmpty(r.Plugin));
        if(enforced.Any())config.Add(new XElement("moduleDependencies",new XAttribute("operator","And"),
            enforced.Select(r=>new XElement("fileDependency",new XAttribute("file",r.Plugin),new XAttribute("state","Active")))));
        var required=Files(-1,0,false).Concat(Files(-1,0,true));
        if(P.Dragon)required=required.Concat(Files(0,0,true));
        else if(!P.HasLaunchers)required=required.Concat(Files(0,0,false));
        if(required.Any())config.Add(new XElement("requiredInstallFiles",required));
        var steps=new XElement("installSteps",new XAttribute("order","Explicit"));
        if(reqs.Count>0){
            var step=Step("Requirements",null,reqs.Select((r,i)=>{
                var item=Plugin(r.Name,Choice.Annotate("Install this mod first:\n"+(r.Url??"")+
                    (String.IsNullOrEmpty(r.Plugin)?"":"\nActive plugin: "+r.Plugin)+
                    "\n\nOpen Requirements.html in the archive for clickable links.",r.Note),"requirement"+i,"yes");
                if(r.Thumbnail!=null)item.Element("description").AddAfterSelf(new XElement("image",new XAttribute("path",RequirementImage(i))));
                item.Descendants("type").Single().SetAttributeValue("name","Required");
                return item;
            }).ToArray());
            step.Descendants("group").Single().SetAttributeValue("type","SelectAll");
            steps.Add(step);
        }
        if(P.Dragon)steps.Add(PlatformSteps(P));
        else if(P.HasLaunchers)steps.Add(LauncherStep(P));
        foreach(var page in P.Pages)steps.Add(PageXml(page));
        if(steps.HasElements)config.Add(steps);
        var patterns=new XElement("patterns");
        string[][] routes={
            new[]{"target=Player","storefront=Steam","playerOs=Windows"},
            new[]{"target=Player","storefront=Steam","playerOs=Linux"},
            new[]{"target=Player","storefront=GamePass"},
            new[]{"target=Server","serverOs=Windows"},new[]{"target=Server","serverOs=Linux"}};
        for(int i=0;i<P.RouteCount;i++){
            for(int c=P.Dragon||P.HasLaunchers?0:1;c<P.Choices.Count;c++){
                if(P.Choices[c].Maps.Count==0 && c!=0)continue;
                var files=Files(c,i,false);
                if(!files.Any())continue;
                var flags=P.Dragon?routes[i].ToList():new List<string>();
                if(P.HasLaunchers)flags.Add("builderLauncher="+i);
                if(c>0)flags.AddRange(needs[c].Select(Flag));
                patterns.Add(new XElement("pattern",Depends("dependencies",flags.ToArray()),new XElement("files",files)));
            }
            foreach(var rule in Rules.Where(r=>r.Combinations!=null)){
                var when=Depends("dependencies",routes[i]);
                when.Add(new XElement("dependencies",new XAttribute("operator","Or"),
                    rule.Combinations.Select(group=>Depends("dependencies",group.Select(Flag).ToArray()))));
                patterns.Add(new XElement("pattern",when,new XElement("files",new XElement("file",
                    new XAttribute("source",rule.Source),new XAttribute("destination",Join(Base(i,rule.Choice),rule.Destination))))));
            }
        }
        if(P.Dragon){
            for(int c=1;c<P.Choices.Count;c++){
                var paks=Files(c,0,true);
                if(!paks.Any())continue;
                patterns.Add(new XElement("pattern",Depends("dependencies",needs[c].Select(Flag).ToArray()),new XElement("files",paks)));
            }
        }
        foreach(var marker in Rules.Where(r=>r.AnyChoice!=null)){
            var when=Depends("dependencies",marker.AnyChoice.Select(Flag).ToArray());
            when.SetAttributeValue("operator","Or");
            patterns.Add(new XElement("pattern",when,new XElement("files",new XElement("file",
                new XAttribute("source",marker.Source),new XAttribute("destination",marker.Destination)))));
        }
        if(patterns.HasElements)config.Add(new XElement("conditionalFileInstalls",patterns));
        return config;
    }
    static void Xml(ZipArchive z,string name,XElement xml){
        using(var stream=z.CreateEntry("fomod/"+name+".xml").Open())
        using(var writer=XmlWriter.Create(stream,new XmlWriterSettings{Encoding=new UTF8Encoding(false),Indent=true}))
            xml.Save(writer);
    }
    void Copy(Item item,Stream input,ZipArchive archive,byte[] buffer,ref long done,Action<long> report){
        long count=0;
        using(var output=archive.CreateEntry(item.ZipName.Replace('\\','/'),CompressionLevel.Fastest).Open()){
            int n;
            while((n=input.Read(buffer,0,buffer.Length))>0){
                output.Write(buffer,0,n);
                count+=n;done+=n;
                report(done);
            }
        }
        Check(count==item.Size,"Payload changed while writing: "+item.ZipName);
    }
    public void OutsidePayload(string path){
        Local(path,true);
        foreach(var m in P.Choices.SelectMany(c=>c.Maps)){
            if(CI.Equals(path,m.Source)||path.StartsWith(m.Source+"\\",StringComparison.OrdinalIgnoreCase))
                throw new IOException("Choose a location outside the payload.");
        }
    }
    public void Export(string path,Action<long> report){
        OutsidePayload(path);
        Check(!File.Exists(path),"Choose a new archive name. Existing files are preserved.");
        string temp=path+"."+Guid.NewGuid().ToString("N")+".partial";
        byte[] buffer=new byte[262144];
        long done=0;
        try{
            using(var fs=new FileStream(temp,FileMode.CreateNew,FileAccess.Write,FileShare.None))
            using(var zip=new ZipArchive(fs,ZipArchiveMode.Create)){
                Xml(zip,"info",new XElement("fomod",new XElement("Name",P.Name),new XElement("Author",P.Author),new XElement("Version",P.Version),
                    String.IsNullOrEmpty(P.Website)?null:new XElement("Website",P.Website),
                    String.IsNullOrEmpty(P.Description)?null:new XElement("Description",P.Description)));
                Xml(zip,"ModuleConfig",Config());
                ZipArchive src=null;
                string current=null;
                try{
                    foreach(var i in Items){
                        if(i.Source!=null){
                            Local(i.Source,false);
                            Check(File.GetLastWriteTimeUtc(i.Source)==i.Stamp,"Changed source: "+i.Source);
                        }
                        if(i.Entry!=null&&!CI.Equals(current,i.Source)){
                            if(src!=null)src.Dispose();
                            src=Archives.Open(i.Source);
                            current=i.Source;
                        }
                        using(Stream stream=i.Data!=null?(Stream)new MemoryStream(i.Data):
                            i.Entry!=null?src.GetEntry(i.Entry).Open():File.OpenRead(i.Source))
                            Copy(i,stream,zip,buffer,ref done,report);
                    }
                }finally{if(src!=null)src.Dispose();}
            }
            using(var z=ZipFile.OpenRead(temp)){
                Check(z.Entries.Count==Items.Count+2,"Incomplete ZIP.");
                foreach(var i in Items){
                    var e=z.GetEntry(i.ZipName.Replace('\\','/'));
                    Check(e!=null && e.Length==i.Size,"Invalid ZIP entry: "+i.ZipName);
                    if(i.Notice){
                        var expected=NoticeBytes();
                        Check(e.Length==expected.Length,"Incorrect ownership notice.");
                        using(var s=e.Open())foreach(byte b in expected)Check(s.ReadByte()==b,"Incorrect ownership notice.");
                    }
                }
            }
            Archives.Finish(temp,path);
        }finally{if(File.Exists(temp))File.Delete(temp);}
    }
}
