using System;
using System.IO;
using System.Linq;
using System.Collections.Generic;

// Provider adapters use public catalogues. Only a search term or canonical
// project identifier goes over the network; no installer data is required.
static class BuilderCatalog {
    public static object Search(string provider,string domain,string term,bool offline){
        term=(term??"").Trim();
        if(term.Length==0||term.Length>1024)throw new ArgumentException("Enter a mod name, project ID or supported link.");
        string nx,game,section,slug,owner,repo;
        int id;
        const string cfPrefix="https://www.curseforge.com/projects/";
        if(term.StartsWith(cfPrefix,StringComparison.OrdinalIgnoreCase)&&CurseForge.TryParseId(term.Substring(cfPrefix.Length),out id)){
            term=id.ToString();provider="curseforge";
        }
        Nexus.Hit[] hits;
        if(Nexus.TryParseLink(term,out nx,out id)){
            var url=Nexus.CanonicalLink(nx,id);
            hits=offline?Nexus.Search(nx,url):new[]{Nexus.Lookup(url)};
        }else if(GitHubMods.TryParseLink(term,out owner,out repo)){
            var url=GitHubMods.CanonicalLink(owner,repo);
            hits=new[]{offline?GitHubMods.ParseOffline(url):GitHubMods.Lookup(url)};
        }else if(CurseForge.TryParseLink(term,out game,out section,out slug)||
                (provider=="curseforge"&&CurseForge.TryParseId(term,out id))){
            hits=new[]{offline?CurseForge.ParseOffline(term):CurseForge.Lookup(term)};
        }else{
            if(offline||term.Contains("://")||term.IndexOfAny(new[]{'\\','/','?',':'})>=0)
                throw new ArgumentException("Use a public Nexus mod, CurseForge project or GitHub repository link.");
            if(provider=="github")hits=GitHubMods.Search(term);
            else if(provider=="nexus")hits=Nexus.Search(domain??Nexus.SettingsMenuDomain,term);
            else throw new ArgumentException("For CurseForge, paste a mod link or numeric project ID.");
        }
        return hits.Select(h=>new{
            source=h.Source,id=h.modId,name=h.name,author=h.AuthorName,version=h.version??"",
            summary=h.summary??"",link=h.Link,thumbnail=h.thumbnailUrl??"",offline=h.Direct
        }).ToArray();
    }
    public static object Picture(string provider,string url){
        byte[] image;
        if(provider=="Nexus")image=Nexus.Picture(url);
        else if(provider=="GitHub")image=GitHubMods.Picture(url);
        else if(provider=="CurseForge")image=CurseForge.Picture(url);
        else throw new ArgumentException("Unknown image source.");
        return Convert.ToBase64String(image);
    }
}
