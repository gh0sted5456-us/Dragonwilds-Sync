// Build-only, offline metadata index. Never mount any mod directories.
using CUE4Parse.Compression;
using CUE4Parse.MappingsProvider.Usmap;
using CUE4Parse.FileProvider;
using CUE4Parse.UE4.Versions;
using Newtonsoft.Json;
using System.Text.RegularExpressions;
using System.Security.Cryptography;
using System.Text;
using Serilog;

Log.Logger = new LoggerConfiguration().MinimumLevel.Fatal().CreateLogger();
OodleHelper.Initialize(Path.Combine(args[0],"oo2core_9_win64.dll"));
using var provider = new DefaultFileProvider(args[1], SearchOption.TopDirectoryOnly,
    new VersionContainer(EGame.GAME_UE5_6), StringComparer.OrdinalIgnoreCase)
    { MappingsContainer = new FileUsmapTypeMappingsProvider(Path.Combine(args[0],"GamePass.usmap")) };
var main=Directory.GetFiles(args[1],"RSDragonwilds-*.utoc").Single();
if(Directory.GetFiles(args[1],"*.utoc").Any(p=>p!=main&&Path.GetFileName(p)!="global.utoc") ||
   Directory.GetFiles(args[1],"*.pak").Any(p=>!Path.GetFileNameWithoutExtension(p).Equals(Path.GetFileNameWithoutExtension(main))))
    throw new Exception("Expected only the official game containers in the top-level directory.");
var fingerprint=Convert.ToHexString(SHA256.HashData(File.ReadAllBytes(main)));
provider.Initialize();provider.Mount();provider.PostMount();provider.LoadVirtualPaths();
// Some Archive prayer blueprints omit Properties. Use only a single native
// persistence ID in a matching PD_ asset, never infer it from a save.
if(args.Length==4 && args[3]=="prayers"){
    var prayers=new SortedDictionary<string,string>();
    foreach(var file in provider.Files.Values.Where(f=>f.Path.Contains("/Gameplay/Prayer/Prayers/") &&
        f.Path.EndsWith(".uasset") && Path.GetFileName(f.Path).StartsWith("PD_"))){
        var matches=Regex.Matches(Encoding.ASCII.GetString(file.Read()),@"\x17\0\0\0([A-Za-z0-9_-]{21}[AQgw])\0")
            .Select(m=>m.Groups[1].Value).Distinct().ToList();
        if(matches.Count==1)prayers.Add(Path.GetFileNameWithoutExtension(file.Path),matches.Single());
    }
    File.WriteAllText(args[2],JsonConvert.SerializeObject(new{fingerprint,prayers}));
    Console.WriteLine($"Found {prayers.Count} distinct prayer assets.");
    return;
}
var ids=new SortedSet<string>(StringComparer.Ordinal);
var objective=new Regex(@"^[a-zA-Z0-9_]{1,48}_[Oo]bjective_[a-zA-Z0-9_]{1,80}$",RegexOptions.CultureInvariant);
var id=new Regex("^[A-Za-z0-9_-]{21}[AQgw]$",RegexOptions.CultureInvariant);
int ok=0,fail=0;
foreach(var file in provider.Files.Values){
    if(!file.Path.EndsWith(".uasset"))continue;
    if(Path.GetFileName(file.Path).StartsWith("DA_Mount_"))ids.Add("MountDataAsset:"+Path.GetFileNameWithoutExtension(file.Path));
    try{
        var bytes=file.Read();
        if(bytes.AsSpan().IndexOf("bjective_"u8)>=0){
            foreach(var entry in provider.LoadPackage(file.Path).NameMap){
                var name=entry.ToString();
                if(objective.IsMatch(name))ids.Add(name);
            }
        }
        // Unreal FString length 23 includes the trailing NUL. Record every matching
        // identifier as protected, including references in assets of other types.
        for(int n=0;n+27<=bytes.Length;n++){
            if(bytes[n]!=23||bytes[n+1]!=0||bytes[n+2]!=0||bytes[n+3]!=0||bytes[n+26]!=0)continue;
            var value=Encoding.ASCII.GetString(bytes,n+4,22);
            if(id.IsMatch(value))ids.Add(value);
        }
        ok++;
    }catch(Exception e){if(fail++<2)Console.WriteLine(e.GetType().Name);}
}
Console.WriteLine($"Scanned {ok} native packages, {fail} errors, {ids.Count} identifiers.");
File.WriteAllText(args[2],JsonConvert.SerializeObject(new{fingerprint,ok,fail,ids}));