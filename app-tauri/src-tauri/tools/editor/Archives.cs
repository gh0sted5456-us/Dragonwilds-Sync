using System;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Text;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using Microsoft.Win32.SafeHandles;

public static class Archives {
    public const string Filter="Mod archives|*.zip;*.7z;*.rar;*.fomod;*.lnk";
    public static readonly string[] Formats={".zip",".7z",".rar"};
    public static bool Supported(string path){
        return new[]{".zip",".fomod",".7z",".rar",".lnk"}.Contains(Path.GetExtension(path),StringComparer.OrdinalIgnoreCase);
    }
    [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)]
    static extern uint GetFinalPathNameByHandle(SafeFileHandle handle,StringBuilder path,uint length,uint flags);
    // Follow only an explicitly selected archive. Never run a shortcut or follow links inside a payload.
    public static string Resolve(string path){
        if(!Plan.IsLocalPath(path))throw new IOException("Choose an archive on a local or mapped drive.");
        if(path.EndsWith(".lnk",StringComparison.OrdinalIgnoreCase)){
            path=FinalPath(path);
            if(!path.EndsWith(".lnk",StringComparison.OrdinalIgnoreCase))throw new IOException("Select a direct Windows shortcut.");
            dynamic shell=Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell",true));
            try{
                dynamic link=shell.CreateShortcut(path);
                try{
                    if(!String.IsNullOrEmpty(link.Arguments))throw new IOException("Choose a direct archive shortcut without arguments.");
                    path=link.TargetPath;
                }finally{Marshal.FinalReleaseComObject(link);}
            }finally{Marshal.FinalReleaseComObject(shell);}
        }
        if(!Plan.IsLocalPath(path)||!Supported(path)||path.EndsWith(".lnk",StringComparison.OrdinalIgnoreCase))
            throw new IOException("Select a ZIP, 7z, RAR or FOMOD file on a drive letter.");
        path=FinalPath(path);
        if(!Supported(path)||path.EndsWith(".lnk",StringComparison.OrdinalIgnoreCase))throw new IOException("The link does not target an archive.");
        return path;
    }
    static string FinalPath(string path){
        Plan.Safe(path.Substring(3));
        if(!File.Exists(path))throw new IOException("Archive unavailable. Connect the drive and check the link.\n"+path);
        for(string dir=path;dir!=null;dir=Path.GetDirectoryName(dir)){
            if((File.GetAttributes(dir)&FileAttributes.ReparsePoint)==0)continue;
            using(var stream=File.OpenRead(path)){
                var sb=new StringBuilder(32768);
                uint len=GetFinalPathNameByHandle(stream.SafeFileHandle,sb,(uint)sb.Capacity,0);
                if(len==0||len>=sb.Capacity||!sb.ToString().StartsWith(@"\\?\"))throw new IOException("Unable to resolve the archive link.");
                path=sb.ToString().Substring(4);
            }
            break;
        }
        Plan.Local(path,false);
        return path;
    }
    sealed class Cache {
        public long Size;
        public DateTime Stamp;
        public string File;
    }
    static readonly Dictionary<string,Cache> caches=new Dictionary<string,Cache>(StringComparer.OrdinalIgnoreCase);
    static Archives(){AppDomain.CurrentDomain.ProcessExit+=(s,e)=>Clear();}
    public static void Clear(){
        lock(caches){
            foreach(var c in caches.Values)try{File.Delete(c.File);}catch(IOException){}catch(UnauthorizedAccessException){}
            caches.Clear();
        }
    }
    static string Temp(){
        string dir;
        try{dir=AppData.EnsureDir(AppData.CacheDir());}
        catch(Exception){dir=Path.GetTempPath();}
        string path=Path.Combine(dir,"FOMOD-"+Guid.NewGuid().ToString("N")+".zip");
        Plan.Local(path,true);return path;
    }
    static void ConvertArchive(string source,string target,bool seven){
        try{
            if(seven)WindowsArchive.WriteSeven(source,target);
            else WindowsArchive.Read(source,target);
        }catch(DllNotFoundException){throw MissingSupport();}
        catch(EntryPointNotFoundException){throw MissingSupport();}
    }
    static IOException MissingSupport(){
        return new IOException("7z and RAR need Windows archive support (updated Windows 11). ZIP is available on older versions.");
    }
    public static ZipArchive Open(string source){
        string ext=Path.GetExtension(source).ToLowerInvariant();
        if(ext!=".7z"&&ext!=".rar")return ZipFile.OpenRead(source);
        Plan.Local(source,false);
        lock(caches){
            var f=new FileInfo(source);
            Cache old;
            if(caches.TryGetValue(source,out old)&&old.Size==f.Length&&old.Stamp==f.LastWriteTimeUtc&&File.Exists(old.File))
                return ZipFile.OpenRead(old.File);
            string temp=Temp();
            try{
                using(var stream=File.OpenRead(source)){
                    byte[] magic=ext==".7z"?new byte[]{55,122,188,175,39,28}:new byte[]{82,97,114,33,26,7};
                    foreach(byte b in magic)if(stream.ReadByte()!=b)throw new InvalidDataException("The archive signature does not match "+ext);
                    ConvertArchive(source,temp,false);
                }
                if(old!=null)File.Delete(old.File);
                var zip=ZipFile.OpenRead(temp);
                caches[source]=new Cache{File=temp,Size=f.Length,Stamp=f.LastWriteTimeUtc};
                return zip;
            }catch{File.Delete(temp);throw;}
        }
    }
    public static void Finish(string zip,string path){
        string ext=Path.GetExtension(path).ToLowerInvariant();
        if(ext==".zip"){File.Move(zip,path);return;}
        string packed=zip+ext,check=Temp();
        try{
            if(ext==".7z")ConvertArchive(zip,packed,true);
            else if(ext==".rar")StoredRar.Write(zip,packed);
            else throw new IOException("Choose ZIP, 7z or RAR.");
            ConvertArchive(packed,check,false);
            using(var expected=ZipFile.OpenRead(zip))
            using(var result=ZipFile.OpenRead(check))
            using(var hash=SHA256.Create()){
                if(expected.Entries.Count!=result.Entries.Count)throw new IOException("Incomplete archive.");
                foreach(var entry in expected.Entries){
                    var other=result.GetEntry(entry.FullName);
                    if(other==null||other.Length!=entry.Length)throw new IOException("Missing or incomplete file: "+entry.FullName);
                    using(var a=entry.Open())using(var b=other.Open())
                        if(!hash.ComputeHash(a).SequenceEqual(hash.ComputeHash(b)))throw new IOException("Content mismatch: "+entry.FullName);
                }
            }
            File.Move(packed,path);
        }finally{File.Delete(check);File.Delete(packed);}
    }
}


// The Windows libarchive interface accepts wide paths and streams regular files only.
static class WindowsArchive {
    const string Lib="archiveint.dll";
    const CallingConvention C=CallingConvention.Cdecl;
    [DefaultDllImportSearchPaths(DllImportSearchPath.System32),DllImport(Lib,CallingConvention=C,ExactSpelling=true)] static extern IntPtr archive_read_new();
    [DefaultDllImportSearchPaths(DllImportSearchPath.System32),DllImport(Lib,CallingConvention=C,ExactSpelling=true)] static extern int archive_read_support_format_7zip(IntPtr a);
    [DefaultDllImportSearchPaths(DllImportSearchPath.System32),DllImport(Lib,CallingConvention=C,ExactSpelling=true)] static extern int archive_read_support_format_rar(IntPtr a);
    [DefaultDllImportSearchPaths(DllImportSearchPath.System32),DllImport(Lib,CallingConvention=C,ExactSpelling=true)] static extern int archive_read_support_format_rar5(IntPtr a);
    [DefaultDllImportSearchPaths(DllImportSearchPath.System32),DllImport(Lib,CallingConvention=C,ExactSpelling=true,CharSet=CharSet.Unicode)] static extern int archive_read_open_filename_w(IntPtr a,string file,UIntPtr size);
    [DefaultDllImportSearchPaths(DllImportSearchPath.System32),DllImport(Lib,CallingConvention=C,ExactSpelling=true)] static extern int archive_read_next_header(IntPtr a,out IntPtr entry);
    [DefaultDllImportSearchPaths(DllImportSearchPath.System32),DllImport(Lib,CallingConvention=C,ExactSpelling=true)] static extern IntPtr archive_read_data(IntPtr a,byte[] data,UIntPtr len);
    [DefaultDllImportSearchPaths(DllImportSearchPath.System32),DllImport(Lib,CallingConvention=C,ExactSpelling=true)] static extern int archive_read_free(IntPtr a);
    [DefaultDllImportSearchPaths(DllImportSearchPath.System32),DllImport(Lib,CallingConvention=C,ExactSpelling=true)] static extern IntPtr archive_entry_pathname_w(IntPtr e);
    [DefaultDllImportSearchPaths(DllImportSearchPath.System32),DllImport(Lib,CallingConvention=C,ExactSpelling=true)] static extern IntPtr archive_entry_pathname_utf8(IntPtr e);
    [DefaultDllImportSearchPaths(DllImportSearchPath.System32),DllImport(Lib,CallingConvention=C,ExactSpelling=true)] static extern int archive_entry_filetype(IntPtr e);
    [DefaultDllImportSearchPaths(DllImportSearchPath.System32),DllImport(Lib,CallingConvention=C,ExactSpelling=true)] static extern long archive_entry_size(IntPtr e);
    [DefaultDllImportSearchPaths(DllImportSearchPath.System32),DllImport(Lib,CallingConvention=C,ExactSpelling=true)] static extern IntPtr archive_entry_hardlink_w(IntPtr e);
    [DefaultDllImportSearchPaths(DllImportSearchPath.System32),DllImport(Lib,CallingConvention=C,ExactSpelling=true)] static extern IntPtr archive_entry_symlink_w(IntPtr e);
    [DefaultDllImportSearchPaths(DllImportSearchPath.System32),DllImport(Lib,CallingConvention=C,ExactSpelling=true)] static extern IntPtr archive_write_new();
    [DefaultDllImportSearchPaths(DllImportSearchPath.System32),DllImport(Lib,CallingConvention=C,ExactSpelling=true)] static extern int archive_write_set_format_7zip(IntPtr a);
    [DefaultDllImportSearchPaths(DllImportSearchPath.System32),DllImport(Lib,CallingConvention=C,ExactSpelling=true,CharSet=CharSet.Unicode)] static extern int archive_write_open_filename_w(IntPtr a,string file);
    [DefaultDllImportSearchPaths(DllImportSearchPath.System32),DllImport(Lib,CallingConvention=C,ExactSpelling=true)] static extern IntPtr archive_entry_new();
    [DefaultDllImportSearchPaths(DllImportSearchPath.System32),DllImport(Lib,CallingConvention=C,ExactSpelling=true)] static extern void archive_entry_free(IntPtr entry);
    [DefaultDllImportSearchPaths(DllImportSearchPath.System32),DllImport(Lib,CallingConvention=C,ExactSpelling=true,CharSet=CharSet.Unicode)] static extern void archive_entry_copy_pathname_w(IntPtr e,string file);
    [DefaultDllImportSearchPaths(DllImportSearchPath.System32),DllImport(Lib,CallingConvention=C,ExactSpelling=true)] static extern void archive_entry_set_size(IntPtr e,long size);
    [DefaultDllImportSearchPaths(DllImportSearchPath.System32),DllImport(Lib,CallingConvention=C,ExactSpelling=true)] static extern void archive_entry_set_mode(IntPtr e,int mode);
    [DefaultDllImportSearchPaths(DllImportSearchPath.System32),DllImport(Lib,CallingConvention=C,ExactSpelling=true)] static extern int archive_write_header(IntPtr a,IntPtr e);
    [DefaultDllImportSearchPaths(DllImportSearchPath.System32),DllImport(Lib,CallingConvention=C,ExactSpelling=true)] static extern IntPtr archive_write_data(IntPtr a,byte[] buffer,UIntPtr size);
    [DefaultDllImportSearchPaths(DllImportSearchPath.System32),DllImport(Lib,CallingConvention=C,ExactSpelling=true)] static extern int archive_write_close(IntPtr a);
    [DefaultDllImportSearchPaths(DllImportSearchPath.System32),DllImport(Lib,CallingConvention=C,ExactSpelling=true)] static extern int archive_write_free(IntPtr a);
    [DefaultDllImportSearchPaths(DllImportSearchPath.System32),DllImport(Lib,CallingConvention=C,ExactSpelling=true,CharSet=CharSet.Unicode)] static extern IntPtr archive_error_string(IntPtr a);
    static void Check(IntPtr a,int result){
        if(result<0)throw new InvalidDataException(Marshal.PtrToStringAnsi(archive_error_string(a))??"Archive conversion failed.");
    }
    public static void WriteSeven(string zip,string path){
        var a=archive_write_new();
        try{
            Check(a,archive_write_set_format_7zip(a));
            Check(a,archive_write_open_filename_w(a,path));
            byte[] block=new byte[262144];
            using(var z=ZipFile.OpenRead(zip))foreach(var file in z.Entries){
                var e=archive_entry_new();
                try{
                    archive_entry_set_mode(e,0x81A4);
                    archive_entry_set_size(e,file.Length);
                    archive_entry_copy_pathname_w(e,file.FullName);
                    Check(a,archive_write_header(a,e));
                    using(var s=file.Open()){
                        int n;
                        while((n=s.Read(block,0,block.Length))>0)
                            if(archive_write_data(a,block,(UIntPtr)n).ToInt64()!=n)throw new IOException("Incomplete 7z file: "+file.FullName);
                    }
                }finally{archive_entry_free(e);}
            }
            Check(a,archive_write_close(a));
        }finally{archive_write_free(a);}
    }
    static string EntryName(IntPtr entry){
        var wide=Marshal.PtrToStringUni(archive_entry_pathname_w(entry));
        if(!String.IsNullOrEmpty(wide))return wide;
        var p=archive_entry_pathname_utf8(entry);
        if(p==IntPtr.Zero)throw new InvalidDataException("Cannot read archive filename.");
        int length=0;
        while(length<32768&&Marshal.ReadByte(p,length)!=0)length++;
        if(length==32768)throw new InvalidDataException("Archive filename too long.");
        var bytes=new byte[length];Marshal.Copy(p,bytes,0,length);
        return new UTF8Encoding(false,true).GetString(bytes);
    }
    public static void Read(string path,string zip){
        var drive=new DriveInfo(Path.GetPathRoot(zip));
        long free=drive.AvailableFreeSpace;
        var a=archive_read_new();
        try{
            if(path.EndsWith(".7z",StringComparison.OrdinalIgnoreCase))Check(a,archive_read_support_format_7zip(a));
            else {Check(a,archive_read_support_format_rar(a));Check(a,archive_read_support_format_rar5(a));}
            Check(a,archive_read_open_filename_w(a,path,(UIntPtr)65536));
            var names=new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            byte[] data=new byte[262144];
            using(var fs=new FileStream(zip,FileMode.CreateNew,FileAccess.Write))
            using(var z=new ZipArchive(fs,ZipArchiveMode.Create)){
                IntPtr entry;
                int status;
                while((status=archive_read_next_header(a,out entry))!=1){
                    if(status!=-20)Check(a,status); // A locale warning can still provide a valid wide filename.
                    if(entry==IntPtr.Zero)Check(a,status);
                    int mode=archive_entry_filetype(entry)&0xf000; // Only type bits are defined across 32/64-bit ABIs.
                    if(mode==0x4000)continue;
                    if(mode!=0x8000||archive_entry_symlink_w(entry)!=IntPtr.Zero||archive_entry_hardlink_w(entry)!=IntPtr.Zero)
                        throw new InvalidDataException("Links and special files inside archives are unsupported.");
                    string name=Plan.Safe(EntryName(entry)).Replace('\\','/');
                    if(!names.Add(name))throw new InvalidDataException("Duplicate archive file: "+name);
                    long size=archive_entry_size(entry);
                    if(size<0||size>free)throw new IOException("Not enough space in the temporary folder for this archive: "+Path.GetDirectoryName(zip));
                    free-=size;
                    using(var output=z.CreateEntry(name,CompressionLevel.NoCompression).Open()){
                        int read;
                        while((read=archive_read_data(a,data,(UIntPtr)data.Length).ToInt32())>0){
                            if((size-=read)<0)throw new InvalidDataException("Oversized archive file: "+name);
                            output.Write(data,0,read);
                        }
                        Check(a,read);
                        if(size!=0)throw new InvalidDataException("Incomplete archive file: "+name);
                    }
                }
            }
        }finally{archive_read_free(a);}
    }
}

// RAR 5 store method, https://www.rarlab.com/technote.htm. Seek back to write each CRC after streaming.
static class StoredRar {
    static readonly uint[] table=Enumerable.Range(0,256).Select(i=>{
        uint c=(uint)i;for(int bit=0;bit<8;bit++)c=(c>>1)^((c&1)==0?0:0xedb88320u);
        return c;
    }).ToArray();
    static uint Update(uint crc,byte[] bytes,int length){
        for(int i=0;i<length;i++)crc=table[(crc^bytes[i])&255]^(crc>>8);
        return crc;
    }
    static void Number(BinaryWriter w,long n){
        while(n>=128){w.Write((byte)((n&127)|128));n>>=7;}
        w.Write((byte)n);
    }
    static void Header(BinaryWriter output,byte[] body){
        using(var ms=new MemoryStream())using(var w=new BinaryWriter(ms)){
            Number(w,body.Length);w.Write(body);
            var data=ms.ToArray();
            output.Write(~Update(uint.MaxValue,data,data.Length));output.Write(data);
        }
    }
    public static void Write(string zip,string path){
        using(var input=ZipFile.OpenRead(zip))
        using(var output=new BinaryWriter(new FileStream(path,FileMode.CreateNew,FileAccess.Write))){
            output.Write(new byte[]{82,97,114,33,26,7,1,0});
            Header(output,new byte[]{1,0,0});
            byte[] buffer=new byte[262144];
            foreach(var entry in input.Entries){
                var name=Encoding.UTF8.GetBytes(entry.FullName);
                using(var ms=new MemoryStream())using(var h=new BinaryWriter(ms)){
                    Number(h,2);Number(h,2);Number(h,entry.Length);
                    Number(h,4);Number(h,entry.Length);Number(h,32);
                    long checksum=ms.Position;h.Write(0u);
                    Number(h,0);Number(h,0);Number(h,name.Length);h.Write(name);
                    long start=output.BaseStream.Position;
                    Header(output,ms.ToArray());
                    uint crc=uint.MaxValue;
                    using(var stream=entry.Open()){
                        int n;
                        while((n=stream.Read(buffer,0,buffer.Length))>0){
                            crc=Update(crc,buffer,n);output.Write(buffer,0,n);
                        }
                    }
                    long end=output.BaseStream.Position;
                    ms.Position=checksum;h.Write(~crc);
                    output.BaseStream.Position=start;Header(output,ms.ToArray());output.BaseStream.Position=end;
                }
            }
            Header(output,new byte[]{5,4,0});
        }
    }
}