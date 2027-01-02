using System;
using System.IO;
using System.Linq;
using System.Collections.Generic;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Xml;
using System.Xml.Serialization;

public partial class Project {
    public string Part="Main";

    public Project Component(string label){
        return new Project{
            Part=label,Name=Name+" - "+label,Author=Author,Mod=Mod,Version=Version,Root=Root,Preset=Preset,
            UsePakLoader=UsePakLoader,CurseForgeId=CurseForgeId,Website=Website,Description=Description,SyncManifestJson=SyncManifestJson,Banner=Banner,Library=Library,Documents=Documents.ToList(),
            PlatformPictures=PlatformPictures.ToArray(),
            LauncherPicture=LauncherPicture,Launchers=Launchers.Select(r=>r.Copy()).ToList(),
            Requirements=Requirements.Select(r=>r.Copy()).ToList(),
            RuneText=RuneText==null?null:RuneText.ToArray(),UE4SSText=UE4SSText==null?null:UE4SSText.ToArray()
        };
    }
}

public class Workspace {
    public List<Project> Downloads=new List<Project>();
    public int Active;
    public void CheckLabel(string label,Project except){
        if(Plan.Safe(label).Contains("\\")||Archives.Formats.Contains(Path.GetExtension(label),StringComparer.OrdinalIgnoreCase))
            throw new InvalidDataException("Enter a download name without folders or an archive extension.");
        if(Downloads.Any(d=>d!=except&&String.Equals(d.Part,label,StringComparison.OrdinalIgnoreCase)))
            throw new InvalidDataException("Each download needs a different name.");
    }
    void Check(bool reading){
        if(Active<0||Active>=Downloads.Count||Downloads.Any(d=>d==null))throw new InvalidDataException("Invalid download list.");
        foreach(var d in Downloads){
            // XmlSerializer appends to the constructor's shared choice.
            if(reading)d.Choices.RemoveAt(0);
            if(d.Requirements.Any(r=>r==null)||d.Preset<0||d.Preset>2||d.Choices.Count==0||
                d.Choices.Any(c=>c==null||c.Maps.Any(m=>m==null||String.IsNullOrEmpty(m.Source))))
                throw new InvalidDataException("Invalid project.");
            CheckLabel(d.Part,d);
            d.Structure();
        }
    }
    public static Workspace Read(string path){
        Plan.Local(path,false);
        if(!path.EndsWith(".fomodproj",StringComparison.OrdinalIgnoreCase))throw new IOException("Open a .fomodproj file.");
        using(var reader=XmlReader.Create(path,new XmlReaderSettings{DtdProcessing=DtdProcessing.Prohibit,XmlResolver=null,MaxCharactersInDocument=4000000})){
            reader.MoveToContent();
            var value=reader.LocalName=="Project"
                ? new Workspace{Downloads={(Project)new XmlSerializer(typeof(Project)).Deserialize(reader)}}
                : (Workspace)new XmlSerializer(typeof(Workspace)).Deserialize(reader);
            value.Check(true);
            return value;
        }
    }
    public static bool IsTemplateFile(string path){
        string file=Path.GetFileName(path);
        return file.EndsWith(".fomodproj",StringComparison.OrdinalIgnoreCase)||
            (file.StartsWith("Open ",StringComparison.OrdinalIgnoreCase)&&file.EndsWith(" in FOMOD Builder.lnk",StringComparison.OrdinalIgnoreCase))||
            (file.IndexOf(".fomodproj.",StringComparison.OrdinalIgnoreCase)>=0&&
                (file.EndsWith(".partial",StringComparison.OrdinalIgnoreCase)||file.EndsWith(".lnk",StringComparison.OrdinalIgnoreCase)));
    }
    public void Outside(string path){
        Plan.Local(path,true);
        foreach(var m in Downloads.SelectMany(d=>d.Choices).SelectMany(c=>c.Maps)){
            if(String.Equals(path,m.Source,StringComparison.OrdinalIgnoreCase)||path.StartsWith(m.Source+"\\",StringComparison.OrdinalIgnoreCase))
                throw new IOException("Save outside all mapped payloads. Choose the working folder above your runtime files.");
        }
    }
    public void Save(string path,bool replace){
        Check(false);
        Plan.Local(path,true);
        if(!path.EndsWith(".fomodproj",StringComparison.OrdinalIgnoreCase))throw new IOException("Save with the .fomodproj extension.");
        string temp=path+"."+Guid.NewGuid().ToString("N")+".partial";
        try{
            using(var stream=new FileStream(temp,FileMode.CreateNew)){
                object data=Downloads.Count==1?(object)Downloads[0]:this;
                new XmlSerializer(data.GetType()).Serialize(stream,data);
                if(stream.Length>4000000)throw new InvalidDataException("Template exceeds the project reader's size limit.");
            }
            if(replace&&File.Exists(path))File.Replace(temp,path,null);
            else File.Move(temp,path);
        }finally{if(File.Exists(temp))File.Delete(temp);}
    }
    public static string Shortcut(string path){
        Plan.Local(path,true);
        string link=Path.Combine(Path.GetDirectoryName(path),"Open "+Path.GetFileNameWithoutExtension(path)+" in FOMOD Builder.lnk");
        Plan.Local(link,true);
        string exe=Environment.GetEnvironmentVariable("SYNC_LAUNCHER_EXE");
        if(String.IsNullOrEmpty(exe))throw new IOException("Dragonwilds Sync launcher unavailable.");
        string args="--builder-project \""+path+"\"";
        string temp=path+"."+Guid.NewGuid().ToString("N")+".lnk";
        bool exists=File.Exists(link);
        dynamic shell=Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell",true));
        try{
            dynamic shortcut=shell.CreateShortcut(exists?link:temp);
            try{
                if(exists){
                    if(!String.Equals(shortcut.TargetPath,exe,StringComparison.OrdinalIgnoreCase)||shortcut.Arguments!=args)
                        throw new IOException("The existing shortcut points elsewhere. Choose a new template name.");
                }else{
                    shortcut.TargetPath=exe;
                    shortcut.Arguments=args;
                    shortcut.WorkingDirectory=Path.GetDirectoryName(exe);
                    shortcut.Description="Open this installer project in FOMOD Builder";
                    shortcut.Save();
                    File.Move(temp,link);
                }
            }finally{Marshal.FinalReleaseComObject(shortcut);}
        }finally{
            Marshal.FinalReleaseComObject(shell);
            if(File.Exists(temp))File.Delete(temp);
        }
        return link;
    }
    public Plan[] ValidateAll(){
        Check(false);
        return Downloads.Select(d=>{
            try{return new Plan(d);}
            catch(Exception ex){throw new InvalidDataException(d.Part+" — "+ex.GetBaseException().Message);}
        }).ToArray();
    }
    public static string ArchiveName(string label,string extension){
        extension=extension.ToLowerInvariant();
        if(!Archives.Formats.Contains(extension))throw new InvalidDataException("Choose ZIP, 7z or RAR.");
        const string suffix="_FOMOD";
        label=label.TrimEnd(' ','.');
        while(label.EndsWith(suffix,StringComparison.OrdinalIgnoreCase))
            label=label.Substring(0,label.Length-suffix.Length).TrimEnd(' ','.');
        if(label.Length==0)label="Installer";
        return label+suffix+extension;
    }
    public static string OutputPath(string file){
        return Path.Combine(Path.GetDirectoryName(file),ArchiveName(Path.GetFileNameWithoutExtension(file),Path.GetExtension(file)));
    }
    public static void ExportSet(Plan[] plans,string folder,Action<long> report){ExportSet(plans,folder,report,".zip");}
    public static void ExportSet(Plan[] plans,string folder,Action<long> report,string extension){
        if(!Archives.Formats.Contains(extension))throw new InvalidDataException("Invalid export format.");
        if(plans.Length<2)throw new InvalidOperationException("Add another download first.");
        if(plans.Select(plan=>ArchiveName(plan.P.Part,extension)).Distinct(StringComparer.OrdinalIgnoreCase).Count()!=plans.Length)
            throw new InvalidDataException("A download has the same export filename as an existing download. Rename one in Review & export.");
        foreach(var plan in plans)plan.OutsidePayload(folder);
        if(File.Exists(folder)||Directory.Exists(folder))throw new IOException("Choose a new release folder. Existing downloads are preserved.");
        string stage=Path.Combine(Path.GetDirectoryName(folder),"fomod-"+Guid.NewGuid().ToString("N"));
        var completed=new List<string>();
        long done=0;
        Directory.CreateDirectory(stage);
        try{
            foreach(var plan in plans){
                string name=Plan.Safe(plan.P.Part);
                if(name.Contains("\\"))throw new InvalidDataException("Invalid download name.");
                string zip=Path.Combine(stage,ArchiveName(name,extension));
                plan.Export(zip,n=>report(done+n));
                completed.Add(zip);
                done+=plan.Bytes;
            }
            Directory.Move(stage,folder);
        }finally{
            if(Directory.Exists(stage)){
                Plan.Local(stage,true);
                foreach(string zip in completed)File.Delete(zip);
                Directory.Delete(stage);
            }
        }
    }
}