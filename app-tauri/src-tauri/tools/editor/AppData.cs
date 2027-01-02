using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Xml;
using System.Xml.Serialization;

public class AppSettings {
    public bool CheckUpdatesOnStartup=false;
    public int DefaultFormat;
    public List<string> RecentProjects=new List<string>();
}

// Per-user application data lives under %LOCALAPPDATA%\FOMOD Builder\ so the EXE
// can run cleanly from a read-only folder or from %LOCALAPPDATA%\Programs\FOMOD Builder.
public static class AppData {
    public const string AppFolderName="FOMOD Builder";
    public static readonly string[] ThemeModes={"Light","Dark","Glass"};
    public static string LocalAppDataRoot(){
        var folder=Environment.GetEnvironmentVariable("LOCALAPPDATA");
        if(String.IsNullOrEmpty(folder)||!Path.IsPathRooted(folder))
            folder=Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
        if(String.IsNullOrEmpty(folder))throw new IOException("No LocalAppData folder available.");
        return folder;
    }
    public static string DataDir(){return Path.Combine(LocalAppDataRoot(),AppFolderName);}
    public static string DefaultInstallDir(){return Path.Combine(LocalAppDataRoot(),"Programs",AppFolderName);}
    public static string ThemePath(){return Path.Combine(DataDir(),"theme.txt");}
    public static string SettingsPath(){return Path.Combine(DataDir(),"settings.xml");}
    public static string UpdatesDir(){return Path.Combine(DataDir(),"updates");}
    public static string CacheDir(){return Path.Combine(DataDir(),"cache");}
    public static string ExampleDir(){return Path.Combine(DataDir(),"example");}
    public static string EnsureDir(string path){
        Directory.CreateDirectory(path);
        return path;
    }
    public static int ReadTheme(){
        try{
            var file=new FileInfo(ThemePath());
            if(file.Exists&&file.Length<=32)
                return Math.Max(0,Array.IndexOf(ThemeModes,File.ReadAllText(file.FullName).Trim()));
        }catch(Exception){/* Settings may be unavailable on a restricted account. */}
        return 1;
    }
    public static void WriteTheme(int mode){
        if(mode<0||mode>=ThemeModes.Length)return;
        string path=ThemePath();
        Directory.CreateDirectory(Path.GetDirectoryName(path));
        File.WriteAllText(path,ThemeModes[mode]);
    }
    public static AppSettings LoadSettings(){
        try{
            string path=SettingsPath();
            if(!File.Exists(path))return new AppSettings();
            using(var reader=XmlReader.Create(path,new XmlReaderSettings{DtdProcessing=DtdProcessing.Prohibit,XmlResolver=null,MaxCharactersInDocument=262144})){
                var value=(AppSettings)new XmlSerializer(typeof(AppSettings)).Deserialize(reader);
                if(value==null)return new AppSettings();
                if(value.RecentProjects==null)value.RecentProjects=new List<string>();
                value.RecentProjects=value.RecentProjects.Where(p=>!String.IsNullOrWhiteSpace(p))
                    .Distinct(StringComparer.OrdinalIgnoreCase).Take(8).ToList();
                if(value.DefaultFormat<0||value.DefaultFormat>=Archives.Formats.Length)value.DefaultFormat=0;
                return value;
            }
        }catch(Exception){return new AppSettings();}
    }
    public static bool SaveSettings(AppSettings settings){
        try{
            string path=SettingsPath();
            Directory.CreateDirectory(Path.GetDirectoryName(path));
            string temp=path+"."+Guid.NewGuid().ToString("N")+".partial";
            try{
                using(var stream=new FileStream(temp,FileMode.CreateNew,FileAccess.Write,FileShare.None))
                    new XmlSerializer(typeof(AppSettings)).Serialize(stream,settings);
                if(File.Exists(path))File.Replace(temp,path,null);
                else File.Move(temp,path);
            }finally{if(File.Exists(temp))try{File.Delete(temp);}catch{}}
            return true;
        }catch(Exception){return false;}
    }
    public static void RecordRecent(AppSettings settings,string projectPath){
        if(settings==null||String.IsNullOrWhiteSpace(projectPath))return;
        settings.RecentProjects.RemoveAll(x=>String.Equals(x,projectPath,StringComparison.OrdinalIgnoreCase));
        settings.RecentProjects.Insert(0,projectPath);
        if(settings.RecentProjects.Count>8)settings.RecentProjects.RemoveRange(8,settings.RecentProjects.Count-8);
        SaveSettings(settings);
    }
}
