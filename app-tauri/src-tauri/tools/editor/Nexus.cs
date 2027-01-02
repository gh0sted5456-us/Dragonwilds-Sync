using System;
using System.IO;
using System.Linq;
using System.Text;
using System.Text.RegularExpressions;
using System.Web.Script.Serialization;
using System.Net;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using System.Windows.Input;
using System.Threading.Tasks;
using System.Collections.ObjectModel;

// No account, browser session, API key or project data is sent with public catalogue queries.
public static class Nexus {
    public const string SettingsMenuName="RSDW Settings Menu";
    public const string SettingsMenuDomain="runescapedragonwilds";
    public const int SettingsMenuModId=939;
    public const string SettingsMenuUrl="https://www.nexusmods.com/runescapedragonwilds/mods/939";
    public const string SettingsMenuNote="Required for PakLoader support to load cooked .pak files from the mod folder.";
    public static Requirement SettingsMenuRequirement(){
        return new Requirement{Name=SettingsMenuName,Url=SettingsMenuUrl,Plugin="",Note=SettingsMenuNote};
    }
    public static bool TryParseLink(string url,out string domain,out int modId){
        domain="";modId=0;
        if(String.IsNullOrWhiteSpace(url))return false;
        var m=Regex.Match(url.Trim(),@"\Ahttps://(?:www\.)?nexusmods\.com/(?:games/)?([a-z0-9_-]{1,80})/mods/([0-9]{1,10})(?:/edit(?:/general)?)?/?(?:[?#]\S*)?\z",RegexOptions.IgnoreCase|RegexOptions.CultureInvariant);
        if(!m.Success||!Int32.TryParse(m.Groups[2].Value,out modId)||modId<=0)return false;
        domain=m.Groups[1].Value.ToLowerInvariant();
        return true;
    }
    public static string CanonicalLink(string domain,int modId){
        return "https://www.nexusmods.com/"+domain.Trim().ToLowerInvariant()+"/mods/"+modId;
    }
    public static bool IsSettingsMenuLink(string url){
        string domain;int id;
        return TryParseLink(url,out domain,out id)&&domain==SettingsMenuDomain&&id==SettingsMenuModId;
    }
    public class Hit {
        public string Source="Nexus";
        public int modId;
        public string name,author,version,summary,thumbnailUrl,Slug,DirectUrl;
        public Uploader uploader;
        public string Domain;
        public bool Direct;
        public string AuthorName {get{return !String.IsNullOrWhiteSpace(author)?author.Trim():uploader!=null&&!String.IsNullOrWhiteSpace(uploader.name)?uploader.name.Trim():"";}}
        public string Link {get{return !String.IsNullOrEmpty(DirectUrl)?DirectUrl:CanonicalLink(Domain,modId);}}
        public override string ToString(){
            string tag=Source=="CurseForge"?" (CurseForge)":Source=="GitHub"?" (GitHub)":"";
            if(Direct)return name+"   ·   "+Domain+tag;
            return name+"   ·   "+AuthorName+(modId>0?"   #"+modId:"")+tag;
        }
    }
    public class Uploader { public string name; }
    class Reply { public Data data {get;set;} }
    class Data { public Results mods {get;set;} public GameInfo game {get;set;} }
    class Results { public Hit[] nodes {get;set;} }
    class GameInfo { public int id {get;set;} }
    static readonly System.Collections.Generic.Dictionary<string,int> gameIds=
        new System.Collections.Generic.Dictionary<string,int>(StringComparer.OrdinalIgnoreCase){{"runescapedragonwilds",7597}};
    static int ResolveGameId(string domain){
        lock(gameIds){
            int cached;
            if(gameIds.TryGetValue(domain,out cached))return cached;
        }
        var json=new JavaScriptSerializer{RecursionLimit=16};
        var query="{ game(domainName:"+json.Serialize(domain)+") { id } }";
        var result=json.Deserialize<Reply>(Encoding.UTF8.GetString(Fetch(new Uri("https://api.nexusmods.com/v2/graphql"),json.Serialize(new{query=query}))));
        if(result==null||result.data==null||result.data.game==null||result.data.game.id<=0)
            throw new IOException("Nexus game domain not found: "+domain);
        lock(gameIds){gameIds[domain]=result.data.game.id;}
        return result.data.game.id;
    }
    public static Hit Lookup(string url){
        string domain;int id;
        if(!TryParseLink(url,out domain,out id))
            throw new ArgumentException("Use the HTTPS link to a Nexus Mods mod page.");
        int gameId=ResolveGameId(domain);
        var json=new JavaScriptSerializer{RecursionLimit=16};
        var query="{ mods(filter:{gameId:[{value:"+json.Serialize(gameId.ToString())+",op:EQUALS}],modId:[{value:"+
            json.Serialize(id.ToString())+",op:EQUALS}]},count:1) { nodes { modId name author version summary thumbnailUrl uploader {name} } } }";
        var result=json.Deserialize<Reply>(Encoding.UTF8.GetString(Fetch(new Uri("https://api.nexusmods.com/v2/graphql"),json.Serialize(new{query=query}))));
        var hit=result==null||result.data==null||result.data.mods==null||result.data.mods.nodes==null?null:
            result.data.mods.nodes.FirstOrDefault(x=>x!=null&&x.modId==id);
        if(hit==null)throw new IOException("Mod #"+id+" was not found under "+domain+" on Nexus Mods.");
        hit.Domain=domain;
        return hit;
    }
    // Only retry read-only catalogue queries and image reads after a broken connection.
    internal static byte[] WithRetry(Func<byte[]> read){
        for(int attempt=0;;attempt++){
            try{return read();}
            catch(WebException ex){
                var response=ex.Response as HttpWebResponse;
                int code=response==null?0:(int)response.StatusCode;
                if(ex.Response!=null)ex.Response.Close();
                bool transient=ex.Status==WebExceptionStatus.ReceiveFailure||ex.Status==WebExceptionStatus.SendFailure||
                    ex.Status==WebExceptionStatus.ConnectionClosed||ex.Status==WebExceptionStatus.KeepAliveFailure||
                    ex.Status==WebExceptionStatus.Timeout||code==502||code==503||code==504;
                if(attempt==0&&transient){System.Threading.Thread.Sleep(400);continue;}
                throw new IOException(code==429?"Nexus is limiting requests. Try again later.":
                    code==403?"Nexus declined the search request.":
                    "Couldn’t reach Nexus Mods. Check your connection or try again later.",ex);
            }
            catch(IOException){
                if(attempt!=0)throw;
                System.Threading.Thread.Sleep(400);
            }
        }
    }
    internal static byte[] FetchUrl(Uri uri){return Fetch(uri);}
    static byte[] Fetch(Uri uri,string json=null){
        return WithRetry(()=>ReadResponse(uri,json));
    }
    static byte[] ReadResponse(Uri uri,string json){
        var req=(HttpWebRequest)WebRequest.Create(uri);
        req.UserAgent="FOMOD-Builder/"+BuilderUpdates.Current.ToString(3);
        req.KeepAlive=false;
        req.ServicePoint.Expect100Continue=false;
        req.AutomaticDecompression=DecompressionMethods.GZip|DecompressionMethods.Deflate;
        req.AllowAutoRedirect=false;req.Timeout=12000;req.ReadWriteTimeout=12000;
        if(json!=null){
            req.Method="POST";req.ContentType="application/json";
            byte[] body=Encoding.UTF8.GetBytes(json);
            req.ContentLength=body.Length;
            using(var w=req.GetRequestStream())w.Write(body,0,body.Length);
        }
        using(var resp=(HttpWebResponse)req.GetResponse())
        using(var data=resp.GetResponseStream())using(var ms=new MemoryStream()){
            if(resp.StatusCode!=HttpStatusCode.OK)throw new IOException("Nexus did not return a result.");
            byte[] block=new byte[16384];int n;
            while((n=data.Read(block,0,block.Length))>0){
                if(ms.Length+n>2097152)throw new InvalidDataException("Nexus response exceeds 2 MiB.");
                ms.Write(block,0,n);
            }
            return ms.ToArray();
        }
    }
    public static Hit[] Search(string game,string term){
        game=game.Trim().ToLowerInvariant();term=term.Trim();
        // Accept paste-in links even while offline. Never fetch user-supplied URLs here.
        string linkDomain;int id;
        if(TryParseLink(term,out linkDomain,out id))
            return new[]{new Hit{modId=id,Direct=true,Domain=linkDomain,name="Nexus mod "+id}};
        if(term.Contains("://"))throw new ArgumentException("Use the HTTPS link to a Nexus Mods mod page.");
        if(!Regex.IsMatch(game,"^[a-z0-9_-]{1,80}$")||term.Length<2||term.Length>120)
            throw new ArgumentException("Enter a Nexus game domain and 2–120 characters of the mod name.");
        var json=new JavaScriptSerializer{RecursionLimit=16};
        var query="{ mods(filter:{gameDomainName:[{value:"+json.Serialize(game)+",op:EQUALS}],name:[{value:"+
            json.Serialize(term)+",op:WILDCARD}]},count:30) { nodes { modId name author version summary thumbnailUrl uploader {name} } } }";
        var result=json.Deserialize<Reply>(Encoding.UTF8.GetString(Fetch(new Uri("https://api.nexusmods.com/v2/graphql"),json.Serialize(new{query=query}))));
        if(result==null||result.data==null||result.data.mods==null||result.data.mods.nodes==null)
            throw new IOException("Nexus search is unavailable. Paste a mod link manually.");
        var hits=result.data.mods.nodes.Where(x=>x!=null&&x.modId>0&&!String.IsNullOrWhiteSpace(x.name))
            .OrderByDescending(x=>String.Equals(x.name,term,StringComparison.OrdinalIgnoreCase)).ToArray();
        foreach(var hit in hits)hit.Domain=game;
        return hits;
    }
    public static byte[] Picture(string url){
        Uri uri;
        if(!Uri.TryCreate(url,UriKind.Absolute,out uri)||uri.Scheme!="https"||uri.Host!="staticdelivery.nexusmods.com"||
           !uri.IsDefaultPort||uri.UserInfo!=""||!uri.AbsolutePath.StartsWith("/mods/",StringComparison.Ordinal))
            throw new IOException("No Nexus thumbnail available.");
        return Encode(Decode(Fetch(uri)));
    }
    public static BitmapSource Decode(byte[] data){
        if(data.Length>2097152)throw new InvalidDataException("Thumbnail exceeds 2 MiB.");
        using(var s=new MemoryStream(data)){
            var frame=BitmapFrame.Create(s,BitmapCreateOptions.DelayCreation,BitmapCacheOption.None);
            int w=frame.PixelWidth,h=frame.PixelHeight;
            if(w<=0||h<=0||(long)w*h>16000000)throw new InvalidDataException("Invalid thumbnail dimensions.");
            s.Position=0;
            var image=new BitmapImage();
            image.BeginInit();image.CacheOption=BitmapCacheOption.OnLoad;
            if(w>320||h>320){if(w>h)image.DecodePixelWidth=320;else image.DecodePixelHeight=320;}
            image.StreamSource=s;image.EndInit();image.Freeze();return image;
        }
    }
    public static byte[] Encode(BitmapSource image){
        var png=new PngBitmapEncoder();png.Frames.Add(BitmapFrame.Create(image));
        using(var stream=new MemoryStream()){png.Save(stream);return stream.ToArray();}
    }
}

#if !SYNC_HEADLESS
public partial class Editor {
    void SearchMods(DataGrid grid,ObservableCollection<Requirement> rows){
        grid.CommitEdit();grid.CommitEdit(DataGridEditingUnit.Row,true);
        var existing=grid.SelectedItem as Requirement;
        var body=new StackPanel();
        var source=new ComboBox{Width=196,Margin=new Thickness(8,0,0,4)};
        source.Items.Add("Nexus Mods");source.Items.Add("CurseForge (URL / ID)");source.Items.Add("GitHub (repo / search)");source.SelectedIndex=0;
        var game=new TextBox{Text="runescapedragonwilds",Width=178,Margin=new Thickness(0,0,8,0)};
        var query=new TextBox{Text=existing==null?"":existing.Name,MaxLength=1024};
        var find=new Button{Content="Search"};
        var controls=new DockPanel();
        DockPanel.SetDock(find,Dock.Right);controls.Children.Add(find);controls.Children.Add(game);controls.Children.Add(query);
        var header=new DockPanel();
        var promptLabel=new Label{Content="Nexus game domain     /     Mod name or Nexus / CF / GitHub link",Target=query,VerticalAlignment=VerticalAlignment.Bottom};
        DockPanel.SetDock(source,Dock.Right);header.Children.Add(source);header.Children.Add(promptLabel);
        body.Children.Add(header);
        body.Children.Add(controls);
        var status=new TextBlock{Text="Search Nexus or GitHub by name, or paste a Nexus Mods, CurseForge or GitHub link.",TextWrapping=TextWrapping.Wrap,Margin=new Thickness(0,10,0,8)};
        body.Children.Add(status);
        source.SelectionChanged+=(s,e)=>{
            int idx=source.SelectedIndex;
            game.Visibility=idx==0?Visibility.Visible:Visibility.Collapsed;
            find.Content=idx==1?"Look up":"Search";
            promptLabel.Content=idx==1?"CurseForge mod URL or numeric project ID":
                idx==2?"GitHub repository search keywords or https://github.com/owner/repo":
                "Nexus game domain     /     Mod name or Nexus / CF / GitHub link";
            status.Text=idx==1?"Paste a CurseForge mod URL (e.g. https://www.curseforge.com/runescape-dragonwilds/mods/...) or project ID. No API key needed.":
                idx==2?"Search public GitHub repositories by name or paste a GitHub repository URL. No sign-in needed.":
                "Search Nexus or GitHub by name, or paste a Nexus Mods, CurseForge or GitHub link.";
        };
        var list=new ListBox{Height=215};
        var preview=new StackPanel{Width=238,Margin=new Thickness(12,0,0,0)};
        var art=new Image{Height=130,Stretch=Stretch.Uniform};
        var link=new TextBlock{TextWrapping=TextWrapping.Wrap,Margin=new Thickness(0,8,0,0),FontSize=12};
        preview.Children.Add(art);preview.Children.Add(link);
        var results=new DockPanel();
        DockPanel.SetDock(preview,Dock.Right);results.Children.Add(preview);results.Children.Add(list);body.Children.Add(results);
        var use=new CheckBox{Content="Include this thumbnail in the installer (only with permission)",IsEnabled=false,Margin=new Thickness(0,14,0,0)};
        var replace=new CheckBox{Content="Update selected requirement: "+(existing==null?"":existing.Name),IsChecked=existing!=null&&String.IsNullOrEmpty(existing.Url),
            Visibility=existing==null?Visibility.Collapsed:Visibility.Visible,Margin=new Thickness(0,10,0,0)};
        foreach(var check in new[]{use,replace}){check.SetResourceReference(Control.ForegroundProperty,"Ink");body.Children.Add(check);}
        byte[] image=null;
        int version=0;
        list.SelectionChanged+=async (s,e)=>{
            int current=++version;
            use.IsChecked=use.IsEnabled=false;image=null;art.Source=null;link.Text="";
            var hit=list.SelectedItem as Nexus.Hit;
            if(hit==null)return;
            link.Text=hit.Link;
            if(hit.Direct){status.Text="Link ready. Choose Apply, then edit the requirement name if needed.";return;}
            if(String.IsNullOrWhiteSpace(hit.thumbnailUrl)){status.Text="Apply adds the mod name and link. No thumbnail available.";return;}
            status.Text="Loading preview…";
            try{
                var bytes=await Task.Run(()=>hit.Source=="CurseForge"?CurseForge.Picture(hit.thumbnailUrl):
                    hit.Source=="GitHub"?GitHubMods.Picture(hit.thumbnailUrl):Nexus.Picture(hit.thumbnailUrl));
                if(current!=version)return;
                art.Source=Nexus.Decode(bytes);image=bytes;use.IsEnabled=true;
                status.Text="Apply adds the mod name and link. The thumbnail is optional.";
            }catch(Exception){if(current==version)status.Text="Preview unavailable. You can still use the link.";}
        };
        find.Click+=async (s,e)=>{
            string domain=game.Text,term=query.Text.Trim();
            string cfG,cfS,cfSlug,nxDom,ghOwner,ghRepo;int nxId;
            if(CurseForge.TryParseLink(term,out cfG,out cfS,out cfSlug))source.SelectedIndex=1;
            else if(GitHubMods.TryParseLink(term,out ghOwner,out ghRepo))source.SelectedIndex=2;
            else if(Nexus.TryParseLink(term,out nxDom,out nxId))source.SelectedIndex=0;
            int idx=source.SelectedIndex;
            find.IsEnabled=false;list.ItemsSource=null;status.Text=idx==1?"Looking up CurseForge mod…":idx==2?"Searching GitHub…":"Searching Nexus Mods…";
            try{
                var hits=await Task.Run(()=>{
                    if(idx==1){
                        try{return new[]{CurseForge.Lookup(term)};}
                        catch(ArgumentException){throw;}
                        catch(Exception){return new[]{CurseForge.ParseOffline(term)};}
                    }
                    if(idx==2){
                        string o,r;
                        if(GitHubMods.TryParseLink(term,out o,out r)){
                            try{return new[]{GitHubMods.Lookup(term)};}
                            catch(Exception){return new[]{GitHubMods.ParseOffline(term)};}
                        }
                        return GitHubMods.Search(term);
                    }
                    string linkDomain;int linkId;
                    if(Nexus.TryParseLink(term,out linkDomain,out linkId)){
                        try{return new[]{Nexus.Lookup(term)};}
                        catch(Exception){return Nexus.Search(domain,term);}
                    }
                    return Nexus.Search(domain,term);
                });
                list.ItemsSource=hits;status.Text=hits.Length==0?"No matches. Try different keywords or paste a direct link.":"Select a result to preview it.";
                if(hits.Length==1){
                    list.SelectedIndex=0;
                }
            }catch(ArgumentException ex){status.Text=ex.Message;}
            catch(Exception ex){
                status.Text=(ex.InnerException is WebException?ex.Message:(idx==1?"CurseForge lookup is unavailable.":idx==2?"GitHub search is unavailable.":"Nexus search is unavailable."))+
                    " You can paste a Nexus, CurseForge or GitHub URL above to add it offline.";
            }
            finally{find.IsEnabled=true;}
        };
        query.PreviewKeyDown+=(s,e)=>{if(e.Key==Key.Enter){e.Handled=true;if(find.IsEnabled)find.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));}};
        Requirement added=null;
        if(!Dialog("Search Nexus / CF / GitHub",body,query,780,()=>{
            var hit=list.SelectedItem as Nexus.Hit;
            if(hit==null)throw new IOException("Select a mod from the search results.");
            bool update=replace.IsChecked==true;
            string label=hit.Direct&&update&&!String.IsNullOrWhiteSpace(existing.Name)?existing.Name:hit.name;
            if(rows.Any(r=>(!update||r!=existing)&&String.Equals(r.Name,label,StringComparison.OrdinalIgnoreCase)))
                throw new IOException("That requirement already exists. Select its row to update it.");
            added=update?existing.Copy():new Requirement();
            added.Name=label;added.Url=hit.Link;added.Thumbnail=use.IsChecked==true?image:null;
            if(update)rows[rows.IndexOf(existing)]=added;else rows.Add(added);
        },System.Windows.Window.GetWindow(grid)))return;
        grid.SelectedItem=added;grid.ScrollIntoView(added);
    }
}
#endif
