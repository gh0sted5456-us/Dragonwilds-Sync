using System;
using System.IO;
using System.Linq;
using System.Net;
using System.Text;
using System.Text.RegularExpressions;
using System.Web.Script.Serialization;

// Keyless CurseForge mod metadata lookup via the public CFWidget API (api.cfwidget.com).
// No account, browser session, API key or project data is sent.
public static class CurseForge {
    public const string DefaultGame="runescape-dragonwilds";
    public class Member {
        public string username {get;set;}
        public string title {get;set;}
    }
    public class Urls {
        public string curseforge {get;set;}
        public string project {get;set;}
    }
    public class Download {
        public string display {get;set;}
        public string name {get;set;}
        public string version {get;set;}
    }
    class WidgetReply {
        public int id {get;set;}
        public string title {get;set;}
        public string summary {get;set;}
        public string game {get;set;}
        public string thumbnail {get;set;}
        public Member[] members {get;set;}
        public Urls urls {get;set;}
        public Download download {get;set;}
    }
    public static bool TryParseLink(string url,out string game,out string section,out string slug){
        game="";section="";slug="";
        if(String.IsNullOrWhiteSpace(url))return false;
        var m=Regex.Match(url.Trim(),
            @"\Ahttps://(?:www\.)?curseforge\.com/([a-z0-9-]{2,80})/([a-z0-9-]{2,80})/([a-z0-9-]{1,120})(?:/(?:files|comments|gallery|relations|issues|source|wiki|changelog)(?:/[^\s?#]*)?)?/?(?:[?#]\S*)?\z",
            RegexOptions.IgnoreCase|RegexOptions.CultureInvariant);
        if(!m.Success)return false;
        game=m.Groups[1].Value.ToLowerInvariant();
        section=m.Groups[2].Value.ToLowerInvariant();
        slug=m.Groups[3].Value.ToLowerInvariant();
        return true;
    }
    public static bool TryParseId(string input,out int projectId){
        projectId=0;
        if(String.IsNullOrWhiteSpace(input))return false;
        string s=input.Trim().TrimStart('#');
        return Regex.IsMatch(s,@"\A[0-9]{1,9}\z")&&Int32.TryParse(s,out projectId)&&projectId>0;
    }
    public static string CanonicalLink(string game,string section,string slug){
        return "https://www.curseforge.com/"+game.Trim().ToLowerInvariant()+"/"+section.Trim().ToLowerInvariant()+"/"+slug.Trim().ToLowerInvariant();
    }
    static string SlugTitle(string slug){
        return String.Join(" ",slug.Split(new[]{'-','_'},StringSplitOptions.RemoveEmptyEntries)
            .Select(w=>w.Length==1?w.ToUpperInvariant():Char.ToUpperInvariant(w[0])+w.Substring(1)));
    }
    public static Nexus.Hit ParseOffline(string term){
        string game,section,slug;
        if(TryParseLink(term,out game,out section,out slug)){
            return new Nexus.Hit{
                Source="CurseForge",Direct=true,Domain=game,Slug=slug,
                DirectUrl=CanonicalLink(game,section,slug),name=SlugTitle(slug)
            };
        }
        int id;
        if(TryParseId(term,out id)){
            return new Nexus.Hit{
                Source="CurseForge",Direct=true,modId=id,Domain=DefaultGame,
                DirectUrl="https://www.curseforge.com/projects/"+id,name="CurseForge mod "+id
            };
        }
        throw new ArgumentException("Enter a CurseForge mod page URL (https://www.curseforge.com/<game>/<section>/<slug>) or numeric project ID.");
    }
    static byte[] ReadWidget(Uri uri){
        for(int warm=0;warm<2;warm++){
            var req=(HttpWebRequest)WebRequest.Create(uri);
            req.UserAgent="FOMOD-Builder/"+BuilderUpdates.Current.ToString(3);
            req.Accept="application/json";
            req.KeepAlive=false;
            req.AutomaticDecompression=DecompressionMethods.GZip|DecompressionMethods.Deflate;
            req.AllowAutoRedirect=false;req.Timeout=12000;req.ReadWriteTimeout=12000;
            try{
                using(var resp=(HttpWebResponse)req.GetResponse())
                using(var data=resp.GetResponseStream())using(var ms=new MemoryStream()){
                    if(resp.StatusCode==HttpStatusCode.Accepted){
                        if(warm==0){System.Threading.Thread.Sleep(1200);continue;}
                        throw new IOException("CurseForge metadata is warming up. Try again in a few seconds.");
                    }
                    if(resp.StatusCode!=HttpStatusCode.OK)throw new IOException("CurseForge lookup did not return a result.");
                    byte[] block=new byte[16384];int n;
                    while((n=data.Read(block,0,block.Length))>0){
                        if(ms.Length+n>16777216)throw new InvalidDataException("CurseForge response exceeds 16 MiB.");
                        ms.Write(block,0,n);
                    }
                    return ms.ToArray();
                }
            }catch(WebException ex){
                var response=ex.Response as HttpWebResponse;
                int code=response==null?0:(int)response.StatusCode;
                if(ex.Response!=null)ex.Response.Close();
                if(code==404)throw new IOException("Mod not found on CurseForge.",ex);
                if(code==429)throw new IOException("CurseForge metadata service is limiting requests. Try again later.",ex);
                throw;
            }
        }
        throw new IOException("CurseForge lookup timed out.");
    }
    static string ExtractVersion(Download dl){
        if(dl==null)return "";
        string text=dl.display??dl.name??"";
        var m=Regex.Match(text,@"(?<![0-9.])v?(\d+\.\d+(?:\.\d+){0,2})(?![0-9.])",RegexOptions.IgnoreCase);
        if(m.Success)return m.Groups[1].Value;
        return !String.IsNullOrWhiteSpace(dl.version)?dl.version.Trim():"";
    }
    public static Nexus.Hit Lookup(string term){
        string game,section,slug;
        int projectId=0;
        Uri endpoint;
        string fallbackUrl="";
        if(TryParseLink(term,out game,out section,out slug)){
            endpoint=new Uri("https://api.cfwidget.com/"+game+"/"+section+"/"+slug);
            fallbackUrl=CanonicalLink(game,section,slug);
        }else if(TryParseId(term,out projectId)){
            endpoint=new Uri("https://api.cfwidget.com/"+projectId);
        }else{
            throw new ArgumentException("Enter a CurseForge mod page URL or numeric project ID.");
        }
        var raw=Nexus.WithRetry(()=>ReadWidget(endpoint));
        var json=new JavaScriptSerializer{MaxJsonLength=16777216,RecursionLimit=24};
        var reply=json.Deserialize<WidgetReply>(Encoding.UTF8.GetString(raw));
        if(reply==null||reply.id<=0||String.IsNullOrWhiteSpace(reply.title))
            throw new IOException("CurseForge returned incomplete mod details.");
        string url=reply.urls!=null&&!String.IsNullOrWhiteSpace(reply.urls.curseforge)?reply.urls.curseforge.Trim():
            reply.urls!=null&&!String.IsNullOrWhiteSpace(reply.urls.project)?reply.urls.project.Trim():fallbackUrl;
        string parsedGame,parsedSec,parsedSlug;
        if(TryParseLink(url,out parsedGame,out parsedSec,out parsedSlug)){
            url=CanonicalLink(parsedGame,parsedSec,parsedSlug);
            game=parsedGame;slug=parsedSlug;
        }else if(!String.IsNullOrEmpty(fallbackUrl)&&TryParseLink(fallbackUrl,out parsedGame,out parsedSec,out parsedSlug)){
            url=CanonicalLink(parsedGame,parsedSec,parsedSlug);
            game=parsedGame;slug=parsedSlug;
        }else{
            url="https://www.curseforge.com/projects/"+reply.id;
        }
        string authors="";
        if(reply.members!=null&&reply.members.Length>0){
            var owners=reply.members.Where(m=>m!=null&&!String.IsNullOrWhiteSpace(m.username)&&
                (String.Equals(m.title,"Owner",StringComparison.OrdinalIgnoreCase)||String.Equals(m.title,"Author",StringComparison.OrdinalIgnoreCase)))
                .Select(m=>m.username.Trim()).Distinct(StringComparer.OrdinalIgnoreCase).ToList();
            if(owners.Count==0)owners=reply.members.Where(m=>m!=null&&!String.IsNullOrWhiteSpace(m.username))
                .Select(m=>m.username.Trim()).Distinct(StringComparer.OrdinalIgnoreCase).ToList();
            authors=String.Join("; ",owners);
        }
        return new Nexus.Hit{
            Source="CurseForge",
            modId=reply.id,
            name=reply.title.Trim(),
            author=authors,
            version=ExtractVersion(reply.download),
            summary=(reply.summary??"").Trim(),
            thumbnailUrl=(reply.thumbnail??"").Trim(),
            Domain=!String.IsNullOrEmpty(game)?game:(reply.game??"").Trim().ToLowerInvariant(),
            Slug=slug??"",
            DirectUrl=url,
            Direct=false
        };
    }
    public static byte[] Picture(string url){
        Uri uri;
        if(!Uri.TryCreate(url,UriKind.Absolute,out uri)||uri.Scheme!="https"||
           !String.Equals(uri.Host,"media.forgecdn.net",StringComparison.OrdinalIgnoreCase)||
           !uri.IsDefaultPort||uri.UserInfo!="")
            throw new IOException("No CurseForge thumbnail available.");
        return Nexus.Encode(Nexus.Decode(Nexus.FetchUrl(uri)));
    }
}
