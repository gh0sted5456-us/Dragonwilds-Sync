using System;
using System.IO;
using System.Linq;
using System.Net;
using System.Text;
using System.Text.RegularExpressions;
using System.Web.Script.Serialization;

// Anonymous public GitHub repository search and release metadata lookup.
// No GitHub account, token, browser session or project data is sent.
public static class GitHubMods {
    public class Owner {
        public string login {get;set;}
        public string avatar_url {get;set;}
    }
    public class Repo {
        public string name {get;set;}
        public string full_name {get;set;}
        public string html_url {get;set;}
        public string description {get;set;}
        public int stargazers_count {get;set;}
        public Owner owner {get;set;}
    }
    class SearchReply {
        public Repo[] items {get;set;}
    }
    class LatestRelease {
        public string tag_name {get;set;}
    }
    public static bool TryParseLink(string url,out string owner,out string repo){
        owner="";repo="";
        if(String.IsNullOrWhiteSpace(url))return false;
        var m=Regex.Match(url.Trim(),
            @"\Ahttps://(?:www\.)?github\.com/([a-z0-9](?:[a-z0-9-]{0,38}))/([a-z0-9._-]{1,100})(?:\.git)?(?:/(?:releases(?:/[^\s?#]*)?|tree/[^\s?#]*|blob/[^\s?#]*|issues(?:/[^\s?#]*)?|wiki(?:/[^\s?#]*)?)?)?/?(?:[?#]\S*)?\z",
            RegexOptions.IgnoreCase|RegexOptions.CultureInvariant);
        if(!m.Success)return false;
        string r=m.Groups[2].Value;
        if(r.EndsWith(".git",StringComparison.OrdinalIgnoreCase))r=r.Substring(0,r.Length-4);
        if(r==""||r=="."||r=="..")return false;
        owner=m.Groups[1].Value;
        repo=r;
        return true;
    }
    public static string CanonicalLink(string owner,string repo){
        return "https://github.com/"+owner.Trim()+"/"+repo.Trim();
    }
    public static Nexus.Hit ParseOffline(string url){
        string owner,repo;
        if(!TryParseLink(url,out owner,out repo))
            throw new ArgumentException("Enter a GitHub repository URL (https://github.com/<owner>/<repo>) or search term.");
        return new Nexus.Hit{
            Source="GitHub",Direct=true,Domain=owner,Slug=owner+"/"+repo,
            DirectUrl=CanonicalLink(owner,repo),name=repo,author=owner
        };
    }
    static byte[] ReadApi(Uri uri,bool allow404=false){
        return Nexus.WithRetry(()=>{
            var req=(HttpWebRequest)WebRequest.Create(uri);
            req.Method="GET";
            req.UseDefaultCredentials=false;
            req.Credentials=null;
            req.Accept="application/vnd.github+json";
            req.UserAgent="FOMOD-Builder/"+BuilderUpdates.Current.ToString(3);
            req.KeepAlive=false;
            req.AutomaticDecompression=DecompressionMethods.GZip|DecompressionMethods.Deflate;
            req.AllowAutoRedirect=false;req.Timeout=12000;req.ReadWriteTimeout=12000;
            try{
                using(var resp=(HttpWebResponse)req.GetResponse())
                using(var data=resp.GetResponseStream())using(var ms=new MemoryStream()){
                    if(resp.StatusCode!=HttpStatusCode.OK)throw new IOException("GitHub did not return a result.");
                    byte[] block=new byte[16384];int n;
                    while((n=data.Read(block,0,block.Length))>0){
                        if(ms.Length+n>2097152)throw new InvalidDataException("GitHub response exceeds 2 MiB.");
                        ms.Write(block,0,n);
                    }
                    return ms.ToArray();
                }
            }catch(WebException ex){
                var response=ex.Response as HttpWebResponse;
                int code=response==null?0:(int)response.StatusCode;
                if(ex.Response!=null)ex.Response.Close();
                if(allow404&&code==404)return null;
                if(code==404)throw new IOException("GitHub repository not found.",ex);
                if(code==403||code==429)throw new IOException("GitHub is limiting anonymous requests. Try again later.",ex);
                throw;
            }
        });
    }
    static string CleanTag(string tag){
        if(String.IsNullOrWhiteSpace(tag))return "";
        tag=tag.Trim();
        if(tag.Length>1&&(tag[0]=='v'||tag[0]=='V')&&Char.IsDigit(tag[1]))return tag.Substring(1);
        return tag;
    }
    static Nexus.Hit ToHit(Repo repo,string version=""){
        string owner=repo.owner!=null&&!String.IsNullOrWhiteSpace(repo.owner.login)?repo.owner.login.Trim():"";
        string slug=!String.IsNullOrWhiteSpace(repo.full_name)?repo.full_name.Trim():owner+"/"+repo.name;
        string parsedOwner,parsedRepo;
        string rawUrl=!String.IsNullOrWhiteSpace(repo.html_url)?repo.html_url.Trim():"";
        string url=TryParseLink(rawUrl,out parsedOwner,out parsedRepo)
            ?CanonicalLink(parsedOwner,parsedRepo)
            :CanonicalLink(owner,repo.name);
        return new Nexus.Hit{
            Source="GitHub",
            name=(repo.name??"").Trim(),
            author=owner,
            version=version??"",
            summary=(repo.description??"").Trim(),
            thumbnailUrl=repo.owner!=null?(repo.owner.avatar_url??"").Trim():"",
            Domain=owner,
            Slug=slug,
            DirectUrl=url,
            Direct=false
        };
    }
    public static Nexus.Hit Lookup(string url){
        string owner,repoName;
        if(!TryParseLink(url,out owner,out repoName))
            throw new ArgumentException("Use an HTTPS GitHub repository URL (https://github.com/<owner>/<repo>).");
        var json=new JavaScriptSerializer{MaxJsonLength=2097152,RecursionLimit=24};
        var raw=ReadApi(new Uri("https://api.github.com/repos/"+Uri.EscapeDataString(owner)+"/"+Uri.EscapeDataString(repoName)));
        var repo=json.Deserialize<Repo>(Encoding.UTF8.GetString(raw));
        if(repo==null||String.IsNullOrWhiteSpace(repo.name))
            throw new IOException("GitHub returned incomplete repository details.");
        string version="";
        try{
            var relRaw=ReadApi(new Uri("https://api.github.com/repos/"+Uri.EscapeDataString(owner)+"/"+Uri.EscapeDataString(repoName)+"/releases/latest"),true);
            if(relRaw!=null){
                var rel=json.Deserialize<LatestRelease>(Encoding.UTF8.GetString(relRaw));
                if(rel!=null)version=CleanTag(rel.tag_name);
            }
        }catch(Exception){/* Repository may have no releases or rate-limited release check. */}
        return ToHit(repo,version);
    }
    public static Nexus.Hit[] Search(string term){
        term=(term??"").Trim();
        string owner,repo;
        if(TryParseLink(term,out owner,out repo))
            return new[]{ParseOffline(term)};
        if(term.Contains("://"))throw new ArgumentException("Use an HTTPS GitHub repository URL or enter keywords to search.");
        if(term.Length<2||term.Length>120)throw new ArgumentException("Enter 2–120 characters to search GitHub repositories.");
        var json=new JavaScriptSerializer{MaxJsonLength=2097152,RecursionLimit=24};
        var raw=ReadApi(new Uri("https://api.github.com/search/repositories?q="+Uri.EscapeDataString(term)+"&sort=stars&order=desc&per_page=25"));
        var reply=json.Deserialize<SearchReply>(Encoding.UTF8.GetString(raw));
        if(reply==null||reply.items==null)return new Nexus.Hit[0];
        return reply.items.Where(r=>r!=null&&!String.IsNullOrWhiteSpace(r.name)).Select(r=>ToHit(r)).ToArray();
    }
    public static byte[] Picture(string url){
        Uri uri;
        if(!Uri.TryCreate(url,UriKind.Absolute,out uri)||uri.Scheme!="https"||
           !String.Equals(uri.Host,"avatars.githubusercontent.com",StringComparison.OrdinalIgnoreCase)||
           !uri.IsDefaultPort||uri.UserInfo!="")
            throw new IOException("No GitHub avatar available.");
        return Nexus.Encode(Nexus.Decode(Nexus.FetchUrl(uri)));
    }
}
