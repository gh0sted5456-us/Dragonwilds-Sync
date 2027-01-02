using System;
using System.Collections.Generic;
using System.IO;
using System.IO.Compression;
using System.Linq;

// Index the central directory only. Individual files are read during export.
public class ArchiveIndex {
    readonly Dictionary<string,Item> files=new Dictionary<string,Item>(StringComparer.OrdinalIgnoreCase);
    public IEnumerable<string> Paths {get{return files.Keys;}}
    public static ZipArchiveEntry Entry(ZipArchive zip,string name,long limit){
        Plan.Safe(name);
        var entry=zip.GetEntry(name);
        if(entry==null||entry.Length>limit)throw new InvalidDataException("Missing or oversized entry: "+name);
        return entry;
    }
    public ArchiveIndex(string path){
        Plan.Local(path,false);
        var stamp=File.GetLastWriteTimeUtc(path);
        using(var z=Archives.Open(path)){
            foreach(var e in z.Entries){
                var name=e.FullName.Replace('/','\\');
                if(name.EndsWith("\\"))continue;
                Plan.Safe(name);
                if(files.ContainsKey(name)||((e.ExternalAttributes>>16)&0xf000)==0xa000)
                    throw new InvalidDataException("Duplicate path or link in archive: "+name);
                files.Add(name,new Item{Source=path,Entry=e.FullName,Size=e.Length,Stamp=stamp});
            }
        }
    }
    public string Exact(string key){
        Item item;
        if(!files.TryGetValue(key,out item))throw new InvalidDataException("File missing from ZIP: "+key);
        return item.Entry;
    }
    public void Map(Mapping m,Rule rule){
        string path=Plan.Safe(m.Inside,!m.Single);
        if(m.Single){
            var entry=files[path];
            rule.Items.Add(new Item{ZipName=rule.Source,Relative="",Entry=entry.Entry,Source=m.Source,Size=entry.Size,Stamp=entry.Stamp});
            return;
        }
        string prefix=path==""?"":path+"\\";
        foreach(var pair in files){
            if(!pair.Key.StartsWith(prefix,StringComparison.OrdinalIgnoreCase))continue;
            var relative=pair.Key.Substring(prefix.Length);
            if(m.IsExcluded(relative))continue;
            var entry=pair.Value;
            rule.Items.Add(new Item{ZipName=rule.Source+"\\"+relative,Relative=relative,Entry=entry.Entry,
                Source=m.Source,Size=entry.Size,Stamp=entry.Stamp});
        }
    }
}