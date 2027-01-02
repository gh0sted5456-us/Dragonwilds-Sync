using System;
using System.IO;
using System.Linq;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Controls;
using Microsoft.Win32;
using System.Windows.Controls.Primitives;
using System.Windows.Input;

public partial class Editor {
    Workspace work;
    int step;
    bool syncing;
    ComboBox downloads;
    DataGrid packages;
    long[] sizes;
    string Extension { get {return Archives.Formats[Math.Max(0,Get<ComboBox>("ArchiveFormat").SelectedIndex)];} }
    void MenuEvents(){
        var popup=Get<Popup>("ProjectPopup");
        On("ProjectMenu",()=>{PopulateRecents(popup);popup.IsOpen=true;});
        popup.Opened+=(s,e)=>Btn("NewProject").Focus();
        popup.Closed+=(s,e)=>{if(Window.IsActive)Btn("ProjectMenu").Focus();};
        popup.Child.PreviewKeyDown+=(s,e)=>{if(e.Key==Key.Escape){popup.IsOpen=false;e.Handled=true;}};
        foreach(var key in new[]{"NewProject","Import","MenuDiscover","Open","SaveAs","Sample","Updates"})
            Btn(key).Click+=(s,e)=>popup.IsOpen=false;
        Btn("MenuDiscover").Click+=async (s,e)=>await DiscoverFolder();
        On("NewProject",()=>{if(!dirty||Confirm("Discard unsaved changes and start a new project?"))Load(new Project());});
        Window.PreviewKeyDown+=(s,e)=>{
            if(busy||e.IsRepeat||(Keyboard.Modifiers&ModifierKeys.Control)==0)return;
            var mods=Keyboard.Modifiers;
            string command=mods==(ModifierKeys.Control|ModifierKeys.Shift)&&e.Key==Key.S?"SaveAs":
                mods!=ModifierKeys.Control?null:e.Key==Key.S?"Save":e.Key==Key.O?"Open":
                e.Key==Key.N?"NewProject":e.Key==Key.I?"Import":e.Key==Key.D?"MenuDiscover":null;
            if(command!=null){e.Handled=true;popup.IsOpen=false;Btn(command).RaiseEvent(new RoutedEventArgs(Button.ClickEvent));}
        };
    }
    void PopulateRecents(Popup popup){
        var panel=Get<StackPanel>("RecentProjectsPanel");
        var sep=Get<Border>("RecentSeparator");
        var head=Get<TextBlock>("RecentHeader");
        panel.Children.Clear();
        var items=settings==null?new string[0]:settings.RecentProjects.Where(File.Exists).Take(5).ToArray();
        var vis=items.Length>0?Visibility.Visible:Visibility.Collapsed;
        sep.Visibility=head.Visibility=panel.Visibility=vis;
        var itemStyle=(Style)Window.Resources["menuItem"];
        foreach(string path in items){
            string target=path;
            var b=new Button{
                Style=itemStyle,
                Content=new TextBlock{Text=Path.GetFileNameWithoutExtension(target),TextTrimming=TextTrimming.CharacterEllipsis},
                ToolTip=target
            };
            b.Click+=(s,e)=>{
                popup.IsOpen=false;
                Run(()=>{if(!dirty||Confirm("Discard unsaved changes and open this project?"))OpenTemplate(target);});
            };
            panel.Children.Add(b);
        }
    }
    void WorkflowEvents(){
        var formatBox=Get<ComboBox>("ArchiveFormat");
        if(settings!=null&&settings.DefaultFormat>=0&&settings.DefaultFormat<Archives.Formats.Length)
            formatBox.SelectedIndex=settings.DefaultFormat;
        formatBox.SelectionChanged+=(s,e)=>{
            if(settings!=null&&formatBox.SelectedIndex>=0&&formatBox.SelectedIndex!=settings.DefaultFormat){
                settings.DefaultFormat=formatBox.SelectedIndex;
                AppData.SaveSettings(settings);
            }
            if(work!=null)Summary();
        };
        downloads=Get<ComboBox>("Download");packages=Get<DataGrid>("Packages");
        On("SetupStep",()=>Step(0));On("FilesStep",()=>Step(1));On("ReviewStep",()=>Step(2));
        On("BackStep",()=>Step(step-1));On("NextStep",()=>Step(step+1));
        On("SaveAs",()=>Save(true));On("NewPart",()=>PartDialog(false));On("RenamePart",()=>PartDialog(true));
        On("RemovePart",RemovePart);On("PartFiles",()=>Step(1));On("MoveMap",MoveMapping);
        packages.MouseDoubleClick+=(s,e)=>{if(packages.SelectedIndex>=0)Step(1);};
        downloads.SelectionChanged+=(s,e)=>SelectPart(downloads.SelectedIndex);
        packages.SelectionChanged+=(s,e)=>SelectPart(packages.SelectedIndex);
        Btn("ExportSet").Click+=async (s,e)=>await RunBuild(true,true);
    }
    void Start(Workspace value,string path,ArchiveIndex index=null){
        work=value;projectFile=path;sizes=null;dirty=false;
        Display(work.Downloads[work.Active],index);Step(0);
    }
    public void OpenTemplate(string file){
        Start(Workspace.Read(file),file);
        AppData.RecordRecent(settings,file);
        Message("Opened "+Path.GetFileName(file)+"   ·   Review your downloads and source files.");
    }
    void SelectPart(int index){
        if(syncing||loading||index<0||index==work.Active)return;
        Read();work.Active=index;
        Display(work.Downloads[index]);Summary();Guide();
    }
    static string Size(long bytes){
        return bytes>=1073741824?String.Format("{0:N2} GiB",bytes/1073741824.0):
            bytes>=1048576?String.Format("{0:N2} MiB",bytes/1048576.0):String.Format("{0:N0} bytes",bytes);
    }
    string ZipName(Project d){
        return Workspace.ArchiveName(work.Downloads.Count>1||d.Part!="Main"?d.Part:Plan.FileLabel(d.Name),Extension);
    }
    void Summary(){
        syncing=true;
        try{
            var labels=work.Downloads.Select(d=>d.Part).ToArray();
            if(!downloads.Items.Cast<string>().SequenceEqual(labels))downloads.ItemsSource=labels;
            downloads.SelectedIndex=work.Active;
            packages.ItemsSource=work.Downloads.Select((d,i)=>new{
                Zip=ZipName(d),Title=d.Name==""?"Untitled":d.Name,Preset=d.HasLaunchers?d.RouteCount+" launchers":((ComboBoxItem)preset.Items[d.Preset]).Content,
                Maps=d.Choices.Sum(c=>c.Maps.Count),Size=sizes==null?"Not checked":Size(sizes[i])
            }).ToList();
            packages.SelectedIndex=work.Active;
            Text("SetupTitle").Text=p.Part=="Main"?"Mod details":"Mod details   ·   "+p.Part;
            int reqCount=Plan.ActiveRequirements(p).Count;
            int count=p.Choices.Sum(c=>c.Maps.Count);
            int pages=p.Pages.Count+(p.Dragon?4:p.HasLaunchers?1:0)+(reqCount>0?1:0);
            Text("SetupSummary").Text=ZipName(p)+"\n"+(count==0?"No files added yet.":
                count+" file or folder mapping"+(count==1?"":"s")+"   ·   "+pages+" installer page"+(pages==1?"":"s"));
            Text("ReviewTitle").Text=ZipName(p)+"   ·   "+(sizes==null?"Awaiting validation":"Validated");
            Text("ReviewSummary").Text=pages+" installer pages   ·   "+Math.Max(0,p.Choices.Count-1)+" custom choices   ·   "+
                reqCount+" requirements   ·   "+(p.HasLaunchers?String.Join(", ",p.Launchers.Select(x=>x.Name)):
                p.Dragon?"5 Dragonwilds routes"+(p.UsePakLoader?" · PakLoader":" · ~mods split"):"One install location");
            Text("WorkingFolder").Text=projectFile==null?"Save the template in your mod folder to create a double-click shortcut.":Path.GetDirectoryName(projectFile);
            Text("WorkingFolder").ToolTip=projectFile;
            Window.Title="RSDW: FOMOD Builder"+(projectFile==null?"":"   ·   "+Path.GetFileName(projectFile));
            bool multiple=work.Downloads.Count>1;
            Btn("RemovePart").IsEnabled=multiple;
            Btn("MoveMap").Visibility=multiple?Visibility.Visible:Visibility.Collapsed;
            Btn("ExportSet").Visibility=multiple&&step==2?Visibility.Visible:Visibility.Collapsed;
            Btn("Export").Content=multiple?"Export selected":"Export "+Extension.Substring(1).ToUpperInvariant();
            Btn("Export").SetResourceReference(Control.BackgroundProperty,multiple?"Button":"Primary");
            Btn("Export").SetResourceReference(Control.ForegroundProperty,multiple?"Ink":"OnPrimary");
        }finally{syncing=false;}
    }
    void Guide(){
        Message(step==0?"Start with an archive or enter the mod details manually.":
            step==1?"Add a page, group and choices. Drop artwork on a page or choice.":
            "Validate all downloads, then try the selected installer in Live demo.");
    }
    void Step(int index){
        step=index;
        var tabs=new[]{"SetupStep","FilesStep","ReviewStep"};
        for(int i=0;i<tabs.Length;i++){
            Btn(tabs[i]).SetResourceReference(Control.BackgroundProperty,i==step?"Highlight":"Field");
            Btn(tabs[i]).SetResourceReference(Control.ForegroundProperty,i==step?"Accent":"Muted");
        }
        Get<Border>("SetupPanel").Visibility=index==0?Visibility.Visible:Visibility.Collapsed;
        Get<Grid>("FilesPanel").Visibility=index==1?Visibility.Visible:Visibility.Collapsed;
        Get<Border>("DownloadPanel").Visibility=index==2?Visibility.Visible:Visibility.Collapsed;
        Btn("BackStep").Visibility=Btn("Demo").Visibility=Btn("Validate").Visibility=index==0?Visibility.Collapsed:Visibility.Visible;
        Btn("NextStep").Visibility=index==2?Visibility.Collapsed:Visibility.Visible;
        Btn("NextStep").Content=index==0?"Files & choices   →":"Review & export   →";
        Btn("Export").Visibility=index==2?Visibility.Visible:Visibility.Collapsed;
        Btn("Validate").Content=index==2?"Validate all":"Validate";
        Text("ListTitle").Text="Downloads";
        Text("ListHelp").Text="Select a download to preview or edit. Choose Validate all to check files and calculate uncompressed sizes.";
        Summary();Guide();
    }
    void PartDialog(bool rename){
        Read();
        var name=new TextBox{Text=rename?p.Part:""};
        var body=new StackPanel();
        Field(body,"Download name without extension",name);
        if(!rename)body.Children.Add(new TextBlock{Text="Start with the selected download’s metadata, requirements and placement. Add files and choices separately or move a mapping from another download.",TextWrapping=TextWrapping.Wrap,Margin=new Thickness(0,10,0,0)});
        if(!Dialog(rename?"Rename download":"Add a component download",body,name,520,()=>work.CheckLabel(name.Text.Trim(),rename?p:null)))return;
        string label=name.Text.Trim();
        if(rename)p.Part=label;
        else{
            var part=p.Component(label);
            work.Downloads.Add(part);work.Active=work.Downloads.Count-1;
            Display(part);
        }
        dirty=true;sizes=null;Step(rename?step:0);
    }
    void RemovePart(){
        if(work.Downloads.Count==1||!Confirm("Remove "+p.Part+" and its installer from this template? Source files and exported archives stay on disk."))return;
        work.Downloads.RemoveAt(work.Active);work.Active=Math.Max(0,work.Active-1);
        Display(work.Downloads[work.Active]);dirty=true;sizes=null;Step(0);
    }
    void MoveMapping(){
        var selected=maps.SelectedItems.Cast<Mapping>().ToList();
        if(selected.Count==0)return;
        var others=work.Downloads.Where(x=>x!=p).ToList();
        var part=new ComboBox{ItemsSource=others.Select(x=>x.Part).ToArray()};
        var target=new ComboBox();
        part.SelectionChanged+=(s,e)=>{
            target.ItemsSource=others[part.SelectedIndex].Choices.Select((c,i)=>i==0?c.Name:
                String.Format("{0} / {1} / {2}",others[part.SelectedIndex].Pages.First(pg=>pg.Groups.Any(g=>g.Id==c.Group)).Name,
                    others[part.SelectedIndex].Pages.SelectMany(pg=>pg.Groups).First(g=>g.Id==c.Group).Name,c.Name)).ToArray();
            target.SelectedIndex=0;
        };
        part.SelectedIndex=0;
        var body=new StackPanel();
        Field(body,"Download",part);Field(body,"Install under",target);
        body.Children.Add(new TextBlock{Text="Only the mapping moves. Its relative destination is preserved. The new choice determines when it installs.",TextWrapping=TextWrapping.Wrap,Margin=new Thickness(0,10,0,0)});
        string label=selected.Count==1?selected[0].ShortName:selected.Count+" mappings";
        if(!Dialog("Move "+label,body,part,520))return;
        var to=others[part.SelectedIndex];
        foreach(var map in selected){to.Choices[target.SelectedIndex].Maps.Add(map);Current.Maps.Remove(map);}
        ShowMaps();Changed();Message("Moved "+label+" to "+to.Part+". Check both downloads before exporting.");
    }
    string WorkingFolder(bool export=false){
        var paths=work.Downloads.SelectMany(d=>d.Choices).SelectMany(c=>c.Maps).Select(m=>m.Source).ToList();
        string source=projectFile??paths.FirstOrDefault()??p.Library;
        if(Plan.IsLocalPath(source)){
            string folder=Directory.Exists(source)?source:Path.GetDirectoryName(source);
            while(export&&folder!=null&&paths.Any(x=>String.Equals(folder,x,StringComparison.OrdinalIgnoreCase)||folder.StartsWith(x+"\\",StringComparison.OrdinalIgnoreCase)))
                folder=Path.GetDirectoryName(folder);
            if(folder!=null&&Directory.Exists(folder))return folder;
        }
        return Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments);
    }
    void Save(bool choose){
        Read();
        string file=projectFile;
        if(file==null||choose){
            var dialog=new SaveFileDialog{Title="Save template in the mod’s working folder",Filter="RSDW: FOMOD Builder template|*.fomodproj",DefaultExt=".fomodproj",
                FileName=file==null?Plan.FileLabel(work.Downloads[0].Name)+".fomodproj":Path.GetFileName(file),InitialDirectory=WorkingFolder(),OverwritePrompt=true};
            if(dialog.ShowDialog(Window)!=true)return;
            file=dialog.FileName;
        }
        SaveTemplate(file);
    }
    public void SaveTemplate(string file){
        Read();
        work.Save(file,String.Equals(file,projectFile,StringComparison.OrdinalIgnoreCase));
        projectFile=file;dirty=false;AppData.RecordRecent(settings,file);Summary();
        try{
            var link=Workspace.Shortcut(file);
            Message("Saved   ·   Double-click "+Path.GetFileName(link)+" to resume.");
        }catch(Exception e){
            throw new IOException("Template saved. Shortcut unavailable. Open the .fomodproj from the builder.\n"+e.GetBaseException().Message);
        }
    }
    string ReleaseFolder(){
        var pick=new System.Windows.Forms.FolderBrowserDialog{Description="Choose a parent folder for the new set of downloads.",SelectedPath=WorkingFolder(true)};
        using(pick){
            if(pick.ShowDialog()!=System.Windows.Forms.DialogResult.OK)return null;
            var first=work.Downloads[0];
            var folder=new TextBox{Text=Plan.FileLabel(first.Name+" "+first.Version)};
            if(!Prompt("Export "+work.Downloads.Count+" archives","New folder inside "+pick.SelectedPath,folder))return null;
            string name=Plan.Safe(folder.Text.Trim());
            if(name.Contains("\\"))throw new IOException("Enter a single folder name.");
            return Path.Combine(pick.SelectedPath,name);
        }
    }
    async Task WriteZips(Plan[] plans,string path){
        string extension=Extension;
        progress.IsIndeterminate=extension!=".zip";progress.Value=0;
        Message("Writing and verifying "+extension+" …");
        long total=Math.Max(1,plans.Sum(x=>x.Bytes));
        IProgress<int> reporter=new Progress<int>(v=>progress.Value=v);
        int last=-1;
        Action<long> report=done=>{
            int percent=(int)(100.0*done/total);
            if(percent!=last){last=percent;reporter.Report(percent);}
        };
        await Task.Run(()=>{
            if(plans.Length==1)plans[0].Export(path,report);
            else Workspace.ExportSet(plans,path,report,extension);
        });
    }
}