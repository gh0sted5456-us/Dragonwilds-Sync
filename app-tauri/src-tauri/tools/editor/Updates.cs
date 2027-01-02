using System;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Net;
using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;

// This executable is built with csc directly. Without the target attribute the CLR
// applies legacy networking compatibility switches instead of system TLS defaults.
[assembly: System.Runtime.Versioning.TargetFramework(".NETFramework,Version=v4.8")]
[assembly: AssemblyVersion("1.6.0.0")]
[assembly: AssemblyFileVersion("1.6.0.0")]

public static class BuilderUpdates {
    public const string Repository="gh0sted5456-us/FOMOD-Builder-Releases";
    public const string ReleasesUrl="https://github.com/"+Repository+"/releases";
    public static readonly Version Current=Assembly.GetExecutingAssembly().GetName().Version;
#if !SYNC_HEADLESS
    public class Asset {
        public string name {get;set;}
        public string browser_download_url {get;set;}
        public long size {get;set;}
    }
    public class Release {
        public string tag_name {get;set;}
        public string name {get;set;}
        public string body {get;set;}
        public bool draft {get;set;}
        public bool prerelease {get;set;}
        public Asset[] assets {get;set;}
    }
    public class PublishedTag {
        public string Tag,Title,DownloadUrl,Sha256Url,AssetName,ReleaseNotes;
        public long AssetSize;
        public Version Version;
        public bool Critical;
        public bool CanInstall {get{return !String.IsNullOrEmpty(Tag)&&!String.IsNullOrEmpty(DownloadUrl);}}
        public bool IsCurrent {get{return Version!=null&&Version==Current;}}
        public bool IsNewer {get{return Version!=null&&Version>Current;}}
        public override string ToString(){
            string state=IsCurrent?" (installed)":IsNewer?" (newer)":" (older)";
            return Tag+state+(Critical?"  [Critical]":"")+(CanInstall?"":"  ·  Manual download");
        }
    }
    public class Result {
        public string Message,Tag,DownloadUrl,Sha256Url,AssetName,ReleaseNotes;
        public long AssetSize;
        public bool Critical;
        public System.Collections.Generic.List<PublishedTag> Published=new System.Collections.Generic.List<PublishedTag>();
        public bool CanInstall {get{return !String.IsNullOrEmpty(Tag)&&!String.IsNullOrEmpty(DownloadUrl);}}
    }
    static bool IsAllowedReleaseHost(Uri uri){
        if(uri==null||uri.Scheme!="https"||!uri.IsDefaultPort||uri.UserInfo!="")return false;
        string host=uri.Host.ToLowerInvariant();
        return host=="github.com"||host=="objects.githubusercontent.com"||host=="release-assets.githubusercontent.com";
    }
    public static bool IsAllowedAssetUrl(string url){
        Uri uri;
        return Uri.TryCreate(url,UriKind.Absolute,out uri)&&uri.Scheme=="https"&&
            String.Equals(uri.Host,"github.com",StringComparison.OrdinalIgnoreCase)&&uri.IsDefaultPort&&uri.UserInfo==""&&
            uri.AbsolutePath.StartsWith("/"+Repository+"/releases/download/",StringComparison.OrdinalIgnoreCase);
    }
    static PublishedTag ToPublished(Release r,Version version){
        var item=new PublishedTag{
            Tag=r.tag_name,
            Title=(r.name??r.tag_name).Trim(),
            Version=version,
            Critical=Regex.IsMatch(r.name??"",@"^\s*\[critical\]",RegexOptions.IgnoreCase),
            ReleaseNotes=(r.body??"").Trim()
        };
        if(r.assets!=null){
            var zip=r.assets.FirstOrDefault(a=>a!=null&&!String.IsNullOrEmpty(a.name)&&
                a.name.EndsWith("-Standalone.zip",StringComparison.OrdinalIgnoreCase)&&IsAllowedAssetUrl(a.browser_download_url))
                ??r.assets.FirstOrDefault(a=>a!=null&&!String.IsNullOrEmpty(a.name)&&
                a.name.EndsWith(".zip",StringComparison.OrdinalIgnoreCase)&&IsAllowedAssetUrl(a.browser_download_url));
            if(zip!=null){
                item.AssetName=zip.name;
                item.DownloadUrl=zip.browser_download_url;
                item.AssetSize=zip.size;
                var sha=r.assets.FirstOrDefault(a=>a!=null&&
                    String.Equals(a.name,zip.name+".sha256",StringComparison.OrdinalIgnoreCase)&&IsAllowedAssetUrl(a.browser_download_url));
                if(sha!=null)item.Sha256Url=sha.browser_download_url;
            }
        }
        return item;
    }
    public static Result Parse(string json){
        var releases=new JavaScriptSerializer{MaxJsonLength=4194304,RecursionLimit=24}.Deserialize<Release[]>(json);
        if(releases==null)throw new InvalidDataException("No release list returned.");
        var published=new System.Collections.Generic.List<PublishedTag>();
        Version latest=null,critical=null;
        string tag=null,fix=null;
        PublishedTag latestItem=null;
        foreach(var r in releases){
            if(r==null||r.draft||r.prerelease||!Regex.IsMatch(r.tag_name??"",@"\Av?\d+\.\d+\.\d+\z"))continue;
            Version version;
            if(!Version.TryParse(r.tag_name.TrimStart('v')+".0",out version))continue;
            var item=ToPublished(r,version);
            published.Add(item);
            if(latest==null||version>latest){latest=version;tag=r.tag_name;latestItem=item;}
            if(version>Current&&(critical==null||version>critical)&&item.Critical){
                critical=version;fix=r.tag_name;
            }
        }
        published=published.OrderByDescending(x=>x.Version).ToList();
        if(latest==null)return new Result{Message="No stable versioned releases are published on this feed."};
        if(latest<=Current)return new Result{
            Published=published,
            Message="Up to date. Latest stable release is "+tag+"."
        };
        var result=new Result{
            Tag=tag,Critical=fix!=null,
            Published=published,
            ReleaseNotes=latestItem==null?"":latestItem.ReleaseNotes,
            Message=(fix==null?"":"Critical update "+fix+" is newer than this build.\n")+
                "Latest stable release is "+tag+". Review the release notes before updating."
        };
        if(latestItem!=null){
            result.AssetName=latestItem.AssetName;
            result.DownloadUrl=latestItem.DownloadUrl;
            result.AssetSize=latestItem.AssetSize;
            result.Sha256Url=latestItem.Sha256Url;
        }
        return result;
    }
    internal static HttpWebRequest ReleaseRequest(){
        var req=(HttpWebRequest)WebRequest.Create("https://api.github.com/repos/"+Repository+"/releases?per_page=100");
        req.Method="GET";
        req.UseDefaultCredentials=false;
        req.Credentials=null;
        req.CachePolicy=new System.Net.Cache.RequestCachePolicy(System.Net.Cache.RequestCacheLevel.NoCacheNoStore);
        req.Accept="application/vnd.github+json";
        req.UserAgent="FOMOD-Builder/"+Current.ToString(3);
        req.AllowAutoRedirect=false;req.Timeout=10000;req.ReadWriteTimeout=10000;
        return req;
    }
    public static Result Check(){
        var req=ReleaseRequest();
        try{
            using(var response=(HttpWebResponse)req.GetResponse())
            using(var reader=new StreamReader(response.GetResponseStream(),Encoding.UTF8)){
                if(response.StatusCode!=HttpStatusCode.OK)throw new InvalidDataException("Unexpected GitHub response.");
                var buffer=new char[8192];var data=new StringBuilder();
                int n;
                while((n=reader.Read(buffer,0,buffer.Length))>0){
                    if(data.Length+n>4194304)throw new InvalidDataException("Release list is too large.");
                    data.Append(buffer,0,n);
                }
                return Parse(data.ToString());
            }
        }catch(WebException ex){
            using(var response=ex.Response as HttpWebResponse){
                return new Result{Message=response==null?"GitHub is unavailable. Check your connection and try again.":
                    (int)response.StatusCode==403||(int)response.StatusCode==429?
                    "GitHub is limiting requests. Try again later or open the releases page.":
                    "Could not check GitHub (HTTP "+(int)response.StatusCode+"). Open the releases page or try again later."};
            }
        }
    }
    static void DownloadAsset(string url,string outputPath,long maxBytes,Action<int> progress){
        if(!IsAllowedAssetUrl(url))throw new InvalidDataException("Untrusted update download URL.");
        Uri current=new Uri(url);
        for(int hop=0;hop<6;hop++){
            if(!IsAllowedReleaseHost(current))throw new InvalidDataException("Blocked redirect to untrusted host: "+current.Host);
            var req=(HttpWebRequest)WebRequest.Create(current);
            req.Method="GET";
            req.UseDefaultCredentials=false;req.Credentials=null;
            req.UserAgent="FOMOD-Builder/"+Current.ToString(3);
            req.AllowAutoRedirect=false;req.Timeout=30000;req.ReadWriteTimeout=30000;
            using(var resp=(HttpWebResponse)req.GetResponse()){
                int code=(int)resp.StatusCode;
                if(code==301||code==302||code==303||code==307||code==308){
                    string loc=resp.Headers["Location"];
                    if(String.IsNullOrEmpty(loc))throw new IOException("Empty redirect location.");
                    current=new Uri(current,loc);
                    continue;
                }
                if(resp.StatusCode!=HttpStatusCode.OK)throw new IOException("Download failed (HTTP "+code+").");
                long total=resp.ContentLength;
                if(total>maxBytes)throw new InvalidDataException("Update download exceeds size limit.");
                using(var input=resp.GetResponseStream())
                using(var output=new FileStream(outputPath,FileMode.Create,FileAccess.Write,FileShare.None)){
                    byte[] buf=new byte[65536];
                    long done=0;int n,last=-1;
                    while((n=input.Read(buf,0,buf.Length))>0){
                        done+=n;
                        if(done>maxBytes)throw new InvalidDataException("Update download exceeds size limit.");
                        output.Write(buf,0,n);
                        if(progress!=null&&total>0){
                            int pct=(int)(100.0*done/total);
                            if(pct!=last){last=pct;progress(pct);}
                        }
                    }
                }
                return;
            }
        }
        throw new IOException("Too many redirects while downloading update.");
    }
    public static string ComputeSha256(string path){
        using(var sha=SHA256.Create())
        using(var stream=File.OpenRead(path))
            return BitConverter.ToString(sha.ComputeHash(stream)).Replace("-","").ToLowerInvariant();
    }
    public static string ParseSha256File(string text){
        var m=Regex.Match(text??"",@"\A\s*([a-fA-F0-9]{64})(?:\s|$)");
        if(!m.Success)throw new InvalidDataException("Invalid SHA-256 checksum file.");
        return m.Groups[1].Value.ToLowerInvariant();
    }
    public static string StageFromZip(string zipPath,string expectedSha256,string stageDir){
        Plan.Local(zipPath,false);
        Plan.Local(stageDir,true);
        if(!String.IsNullOrEmpty(expectedSha256)){
            string actual=ComputeSha256(zipPath);
            if(!String.Equals(actual,expectedSha256,StringComparison.OrdinalIgnoreCase))
                throw new InvalidDataException("Downloaded update failed SHA-256 verification.");
        }
        if(Directory.Exists(stageDir))Directory.Delete(stageDir,true);
        Directory.CreateDirectory(stageDir);
        string exeOut=null;
        using(var zip=ZipFile.OpenRead(zipPath)){
            foreach(var entry in zip.Entries){
                string file=Path.GetFileName(entry.FullName);
                if(String.IsNullOrEmpty(file))continue;
                if(!new[]{"FOMOD-Builder.exe","README.txt","Quick-start.md","Stores.launcher.xml"}.Contains(file,StringComparer.OrdinalIgnoreCase))continue;
                if(entry.Length<=0||entry.Length>33554432)throw new InvalidDataException("Unexpected update file size: "+file);
                string dest=Path.Combine(stageDir,file);
                using(var s=entry.Open())using(var o=File.Create(dest))s.CopyTo(o);
                if(String.Equals(file,"FOMOD-Builder.exe",StringComparison.OrdinalIgnoreCase))exeOut=dest;
            }
        }
        if(exeOut==null||!File.Exists(exeOut))throw new InvalidDataException("Update archive does not contain FOMOD-Builder.exe.");
        using(var fs=File.OpenRead(exeOut)){
            if(fs.ReadByte()!='M'||fs.ReadByte()!='Z')throw new InvalidDataException("Extracted FOMOD-Builder.exe is not a valid Windows executable.");
        }
        return stageDir;
    }
    public static string DownloadAndStage(Result release,Action<int> progress){
        if(release==null||!release.CanInstall)throw new InvalidOperationException("No downloadable update is available.");
        return DownloadAndStage(new PublishedTag{
            Tag=release.Tag,AssetName=release.AssetName,DownloadUrl=release.DownloadUrl,Sha256Url=release.Sha256Url
        },progress);
    }
    public static string DownloadAndStage(PublishedTag release,Action<int> progress){
        if(release==null||!release.CanInstall)throw new InvalidOperationException("No downloadable archive is attached to this release tag.");
        string tag=Plan.Safe(release.Tag);
        string updatesRoot=AppData.EnsureDir(AppData.UpdatesDir());
        string zipPath=Path.Combine(updatesRoot,Plan.FileLabel(release.AssetName??("FOMOD-Builder-"+tag+".zip")));
        string stageDir=Path.Combine(updatesRoot,"stage-"+tag);
        string expectedSha=null;
        if(!String.IsNullOrEmpty(release.Sha256Url)){
            string shaPath=zipPath+".sha256";
            DownloadAsset(release.Sha256Url,shaPath,4096,null);
            expectedSha=ParseSha256File(File.ReadAllText(shaPath,Encoding.UTF8));
        }
        DownloadAsset(release.DownloadUrl,zipPath,67108864,progress);
        return StageFromZip(zipPath,expectedSha,stageDir);
    }
}

public partial class Editor {
    Task<BuilderUpdates.Result> updateCheck;
    async Task<BuilderUpdates.Result> CheckUpdates(bool force=false){
        if(force||updateCheck==null||updateCheck.IsCompleted)updateCheck=Task.Run(()=>BuilderUpdates.Check());
        BuilderUpdates.Result result;
        try{result=await updateCheck;}
        catch(Exception){result=new BuilderUpdates.Result{Message="Could not read GitHub releases. Open the releases page or try again later."};}
        var button=Btn("Updates");
        button.Content=result.Critical?"Critical update":result.Tag==null?"Updates":"Update "+result.Tag;
        button.SetResourceReference(Control.ForegroundProperty,result.Critical?"Error":result.Tag!=null?"Accent":"Ink");
        button.SetResourceReference(Control.BackgroundProperty,result.Tag!=null?"Highlight":"Field");
        button.ToolTip=result.Message;
        return result;
    }
    void UpdateEvents(){
        On("Updates",UpdatesDialog);
        Btn("Updates").ToolTip="Check GitHub releases   ·   v"+BuilderUpdates.Current.ToString(3);
    }
    async void StartupCheck(object sender,RoutedEventArgs e){
        if(settings==null||settings.CheckUpdatesOnStartup)await CheckUpdates();
    }
    void UpdatesDialog(){
        var dialog=new Window{Owner=Window,Title="GitHub updates",Resources=Window.Resources,Width=600,
            SizeToContent=SizeToContent.Height,MaxHeight=SystemParameters.WorkArea.Height-40,
            ResizeMode=ResizeMode.NoResize,WindowStartupLocation=WindowStartupLocation.CenterOwner,
            FontSize=14,Background=(Brush)Window.Resources["Card"],Foreground=(Brush)Window.Resources["Ink"]};
        var body=new StackPanel{Margin=new Thickness(22)};
        body.Children.Add(new TextBlock{Text="RSDW: FOMOD Builder   v"+BuilderUpdates.Current.ToString(3),FontSize=20,FontWeight=FontWeights.SemiBold});
        body.Children.Add(new TextBlock{Text="Public releases   ·   "+BuilderUpdates.Repository,TextWrapping=TextWrapping.Wrap,Margin=new Thickness(0,6,0,14)});
        var statusLine=new TextBlock{TextWrapping=TextWrapping.Wrap};
        body.Children.Add(new Border{Child=statusLine,Padding=new Thickness(14),CornerRadius=new CornerRadius(8),Background=(Brush)Window.Resources["Field"]});
        var tagPanel=new StackPanel{Margin=new Thickness(0,12,0,0),Visibility=Visibility.Collapsed};
        var tagCombo=new ComboBox{Margin=new Thickness(0,4,0,0)};
        tagPanel.Children.Add(new Label{Content="Published GitHub release tags",Target=tagCombo});
        tagPanel.Children.Add(tagCombo);
        body.Children.Add(tagPanel);
        var notesBox=new TextBox{IsReadOnly=true,TextWrapping=TextWrapping.Wrap,VerticalScrollBarVisibility=ScrollBarVisibility.Auto,
            MaxHeight=155,Margin=new Thickness(0,10,0,0),Visibility=Visibility.Collapsed,FontSize=13};
        body.Children.Add(notesBox);
        var dlProgress=new ProgressBar{Height=6,Margin=new Thickness(0,10,0,0),Visibility=Visibility.Collapsed,Foreground=(Brush)Window.Resources["Accent"]};
        body.Children.Add(dlProgress);
        var autoCheck=new CheckBox{Content="Check GitHub when FOMOD Builder opens",
            IsChecked=settings==null||settings.CheckUpdatesOnStartup,Margin=new Thickness(0,14,0,6)};
        autoCheck.SetResourceReference(Control.ForegroundProperty,"Ink");
        autoCheck.Checked+=(s,e)=>{if(settings!=null){settings.CheckUpdatesOnStartup=true;AppData.SaveSettings(settings);}};
        autoCheck.Unchecked+=(s,e)=>{if(settings!=null){settings.CheckUpdatesOnStartup=false;AppData.SaveSettings(settings);}};
        body.Children.Add(autoCheck);
        body.Children.Add(new TextBlock{Text="The embedded editor updates with Dragonwilds Sync. Choose a release to download a separate copy of Builder and verify its SHA-256 checksum.",
            TextWrapping=TextWrapping.Wrap,Margin=new Thickness(0,2,0,16),FontSize=12.5,Foreground=(Brush)Window.Resources["Muted"]});
        var bar=new StackPanel{Orientation=Orientation.Horizontal,HorizontalAlignment=HorizontalAlignment.Right};
        var retry=new Button{Content="Check again"};
        var open=new Button{Content="View on GitHub ↗"};
        var install=new Button{Content="Download",Background=(Brush)Window.Resources["Primary"],Foreground=(Brush)Window.Resources["OnPrimary"],Visibility=Visibility.Collapsed};
        var close=new Button{Content="Close",IsCancel=true};
        string url=BuilderUpdates.ReleasesUrl;
        BuilderUpdates.PublishedTag selectedTag=null;
        bool busyUpdating=false;
        Action syncSelected=()=>{
            selectedTag=tagCombo.SelectedItem as BuilderUpdates.PublishedTag;
            if(selectedTag==null){
                url=BuilderUpdates.ReleasesUrl;
                open.Content="View on GitHub ↗";
                notesBox.Visibility=Visibility.Collapsed;
                install.Visibility=Visibility.Collapsed;
                return;
            }
            url=BuilderUpdates.ReleasesUrl+"/tag/"+selectedTag.Tag;
            open.Content="View "+selectedTag.Tag+" ↗";
            notesBox.Text=selectedTag.ReleaseNotes??"";
            notesBox.Visibility=String.IsNullOrWhiteSpace(selectedTag.ReleaseNotes)?Visibility.Collapsed:Visibility.Visible;
            install.Visibility=selectedTag.CanInstall?Visibility.Visible:Visibility.Collapsed;
            install.Content="Download "+selectedTag.Tag;
            install.IsEnabled=selectedTag.CanInstall&&!busyUpdating;
        };
        tagCombo.SelectionChanged+=(s,e)=>syncSelected();
        Action<bool> runCheck=async force=>{
            retry.IsEnabled=false;install.IsEnabled=false;tagCombo.IsEnabled=false;statusLine.Text="Checking published GitHub releases…";
            var result=await CheckUpdates(force);
            statusLine.Text=result.Message;
            statusLine.Foreground=(Brush)Window.Resources[result.Critical?"Error":"Ink"];
            tagCombo.ItemsSource=result.Published;
            tagPanel.Visibility=result.Published!=null&&result.Published.Count>0?Visibility.Visible:Visibility.Collapsed;
            if(result.Published!=null&&result.Published.Count>0)tagCombo.SelectedIndex=0;
            syncSelected();
            tagCombo.IsEnabled=true;
            retry.IsEnabled=true;
        };
        install.Click+=async (s,e)=>{
            if(selectedTag==null||!selectedTag.CanInstall||busyUpdating)return;
            if(!Confirm("Download standalone Builder "+selectedTag.Tag+"? The editor inside Sync updates with Sync."))return;
            busyUpdating=true;retry.IsEnabled=false;install.IsEnabled=false;tagCombo.IsEnabled=false;close.IsEnabled=false;
            dlProgress.Visibility=Visibility.Visible;dlProgress.IsIndeterminate=false;dlProgress.Value=0;
            statusLine.Text="Downloading "+selectedTag.AssetName+" and verifying SHA-256…";
            try{
                IProgress<int> reporter=new Progress<int>(v=>dlProgress.Value=v);
                string staged=await Task.Run(()=>BuilderUpdates.DownloadAndStage(selectedTag,v=>reporter.Report(v)));
                statusLine.Text="Verified standalone download saved in "+staged;
                Process.Start("explorer.exe","\""+staged+"\"");
            }catch(Exception ex){
                statusLine.Text="Update failed: "+ex.GetBaseException().Message;
                statusLine.Foreground=(Brush)Window.Resources["Error"];
            }finally{
                busyUpdating=false;retry.IsEnabled=true;tagCombo.IsEnabled=true;
                install.IsEnabled=selectedTag!=null&&selectedTag.CanInstall;
                close.IsEnabled=true;dlProgress.Visibility=Visibility.Collapsed;
            }
        };
        open.Click+=(s,e)=>Run(()=>Process.Start(new ProcessStartInfo(url){UseShellExecute=true}));
        bar.Children.Add(retry);bar.Children.Add(open);bar.Children.Add(close);bar.Children.Add(install);body.Children.Add(bar);
        dialog.Content=body;dialog.SourceInitialized+=(s,e)=>Frame(dialog,"Card");
        retry.Click+=(s,e)=>runCheck(true);
        dialog.Loaded+=(s,e)=>runCheck(false);
        dialog.ShowDialog();
    }
#endif
}
