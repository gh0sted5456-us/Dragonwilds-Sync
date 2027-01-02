using System;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Reflection;
using System.Collections.Generic;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Markup;
using System.Windows.Interop;
using System.Runtime.InteropServices;
using System.Windows.Media;
using System.Threading.Tasks;
using Microsoft.Win32;

public partial class Editor {
    public Window Window;
    Project p;
    Plan plan;
    AppSettings settings;
    bool loading,busy,modified;
    bool dirty {
        get { return modified; }
        set { modified=value; }
    }
    string projectFile;
    ComboBox preset,route;
    DataGrid maps;
    TextBox title,author,version,mod,root,websiteBox;
    CheckBox usePakLoader;
    TextBlock status,note;
    ProgressBar progress;
    string lastPulledUrl="";
    T Get<T>(string name){return (T)Window.FindName(name);}
    Button Btn(string name){return Get<Button>(name);}
    TextBox Box(string name){return Get<TextBox>(name);}
    TextBlock Text(string name){return Get<TextBlock>(name);}
    void Run(Action operation){
        try{operation();}catch(Exception ex){Error(ex);}
    }
    void On(string name,Action operation){Btn(name).Click+=(s,e)=>Run(operation);}
    void Message(string message,bool error=false){
        status.Text=message; status.ToolTip=message;
        status.SetResourceReference(TextBlock.ForegroundProperty,error?"Error":"Accent");
    }
    void Error(Exception ex){
        Message(ex.GetBaseException().Message,true);
        ShowPrompt(Window,status.Text,"FOMOD Builder");
    }
    bool Confirm(string question){
        return ShowPrompt(Window,question,"FOMOD Builder","Continue");
    }
    bool ShowPrompt(Window owner,string message,string heading,string action=null){
        var dialog=new Window{Owner=owner??Window,Title=heading,Width=470,ShowInTaskbar=false,
            MaxHeight=SystemParameters.WorkArea.Height-20,SizeToContent=SizeToContent.Height,
            WindowStartupLocation=WindowStartupLocation.CenterOwner,ResizeMode=ResizeMode.NoResize,
            Resources=Window.Resources,FontSize=14,Background=(Brush)Window.Resources["Card"],
            Foreground=(Brush)Window.Resources["Ink"]};
        var body=new DockPanel{Margin=new Thickness(22)};
        var buttons=new StackPanel{Orientation=Orientation.Horizontal,HorizontalAlignment=HorizontalAlignment.Right,Margin=new Thickness(0,20,0,0)};
        var cancel=new Button{Content="Cancel",IsCancel=true};
        var accept=new Button{Content=action??"OK",IsDefault=action==null,
            Background=(Brush)Window.Resources["Highlight"],Foreground=(Brush)Window.Resources["Accent"]};
        accept.Click+=(s,e)=>dialog.DialogResult=true;
        if(action!=null)buttons.Children.Add(cancel);
        buttons.Children.Add(accept);
        DockPanel.SetDock(buttons,Dock.Bottom);
        body.Children.Add(buttons);
        body.Children.Add(new ScrollViewer{VerticalScrollBarVisibility=ScrollBarVisibility.Auto,
            Content=new TextBlock{Text=message,TextWrapping=TextWrapping.Wrap,LineHeight=21}});
        dialog.Content=body;
        dialog.SourceInitialized+=(s,e)=>Frame(dialog,"Card");
        dialog.Loaded+=(s,e)=>(action==null?accept:cancel).Focus();
        return dialog.ShowDialog()==true;
    }
    public Editor(){
        settings=AppData.LoadSettings();
        using(var stream=Assembly.GetExecutingAssembly().GetManifestResourceStream("Window.xaml"))
            Window=(Window)XamlReader.Load(stream);
        choices=Get<TreeView>("Choices");preview=Get<TreeView>("Preview");
        maps=Get<DataGrid>("Maps");route=Get<ComboBox>("Route");preset=Get<ComboBox>("Preset");
        title=Box("ModTitle");author=Box("Author");version=Box("Version");mod=Box("Mod");root=Box("Root");websiteBox=Box("WebsiteBox");
        usePakLoader=Get<CheckBox>("UsePakLoader");
        status=Text("Status");note=Text("PreviewNote");progress=Get<ProgressBar>("Progress");
        // Windows Shell may not provide an icon for some executable locations.
        try{
            using(var icon=System.Drawing.Icon.ExtractAssociatedIcon(Assembly.GetExecutingAssembly().Location)){
                if(icon!=null)Get<Image>("Brand").Source=Imaging.CreateBitmapSourceFromHIcon(icon.Handle,Int32Rect.Empty,
                    System.Windows.Media.Imaging.BitmapSizeOptions.FromEmptyOptions());
            }
        }catch(ArgumentException){}catch(ExternalException){}catch(IOException){}catch(UnauthorizedAccessException){}
        AppearanceEvents();On("Details",Details);
        MenuEvents();UpdateEvents();On("Launchers",LauncherDialog);
        OutlineEvents();SourceEvents();WorkflowEvents();
        Btn("Demo").Click+=async (s,e)=>await Live(false);
        Btn("Sample").Click+=async (s,e)=>await Live(true);
        maps.SelectionChanged+=(s,e)=>{
            int count=maps.SelectedItems.Count;
            Btn("EditMap").IsEnabled=count==1;
            Btn("StripMap").IsEnabled=count==1&&((Mapping)maps.SelectedItem).Folder;
            Btn("MoveMap").IsEnabled=Btn("RemoveMap").IsEnabled=count>0;
        };
        maps.MouseDoubleClick+=(s,e)=>Run(EditMap);
        route.SelectionChanged+=(s,e)=>ShowPreview();
        preset.SelectionChanged+=(s,e)=>{
            if(loading)return;
            if(p.HasLaunchers){
                if(!Confirm("Switch placement and clear custom launcher choices for "+p.Part+"?")){
                    loading=true;preset.SelectedIndex=p.Preset;loading=false;return;
                }
                p.Launchers.Clear();p.LauncherPicture="";
            }else if(root.Text!=Project.Roots[p.Preset]&&!Confirm("Replace the edited base destination with the new preset?")){
                loading=true;preset.SelectedIndex=p.Preset;loading=false;return;
            }
            p.Preset=preset.SelectedIndex;root.Text=Project.Roots[p.Preset];
            if(!p.Dragon)p.UsePakLoader=false;
            SyncSettingsMenuRequirement();
            Placement();Refresh(p.Choices[0]);Changed();
        };
        usePakLoader.Checked+=(s,e)=>OnPakLoaderToggled();
        usePakLoader.Unchecked+=(s,e)=>OnPakLoaderToggled();
        Btn("PullNexus").Click+=async (s,e)=>await PullNexusInfo(true);
        websiteBox.PreviewKeyDown+=async (s,e)=>{
            if(e.Key==System.Windows.Input.Key.Enter){e.Handled=true;await PullNexusInfo(true);}
        };
        websiteBox.LostFocus+=async (s,e)=>{
            if(loading||busy)return;
            string canonical=CanonicalModLink(websiteBox.Text);
            if(canonical!=""&&!String.Equals(canonical,lastPulledUrl,StringComparison.OrdinalIgnoreCase))
                await PullNexusInfo(false);
        };
        foreach(var box in new[]{title,author,version,mod,root,websiteBox})box.TextChanged+=(s,e)=>{if(!loading){Changed();UpdateIdHint();}};
        On("Reset",()=>root.Text=Project.Roots[p.Preset]);
        On("FileAdd",Pick);Btn("ZipAdd").Click+=async (s,e)=>await BrowseArchive(true);On("FolderAdd",Folder);
        On("EditMap",EditMap);
        On("StripMap",StripCurrentMapping);
        On("RemoveMap",()=>{
            foreach(var m in maps.SelectedItems.Cast<Mapping>().ToList())Current.Maps.Remove(m);
            ShowMaps();Changed();
        });
        On("Open",Open);On("Save",()=>Save(false));
        On("Credits",()=>{
            var names=new TextBox{Text=String.Join(Environment.NewLine,p.Authors),AcceptsReturn=true,
                VerticalScrollBarVisibility=ScrollBarVisibility.Auto,Height=170};
            if(Prompt("Edit authors","Enter one name per line in credit order. Blank lines and duplicate names are ignored.",names)){
                p.Author=names.Text;
                author.Text=p.Author;
            }
        });
        Btn("Validate").Click+=async (s,e)=>await RunBuild(false,step==2);Btn("Export").Click+=async (s,e)=>await Build(true);
        Window.Closing+=(s,e)=>e.Cancel=busy || (dirty&&!ShowPrompt(Window,"Close without saving project changes?","FOMOD Builder","Discard changes"));
        Load(new Project());
    }
    public void Load(Project value){
        Start(new Workspace{Downloads={value}},null);
    }
    static string CanonicalModLink(string url){
        string domain,cfGame,cfSec,cfSlug,ghOwner,ghRepo;int modId;
        if(Nexus.TryParseLink(url,out domain,out modId))return Nexus.CanonicalLink(domain,modId);
        if(CurseForge.TryParseLink(url,out cfGame,out cfSec,out cfSlug))return CurseForge.CanonicalLink(cfGame,cfSec,cfSlug);
        if(GitHubMods.TryParseLink(url,out ghOwner,out ghRepo))return GitHubMods.CanonicalLink(ghOwner,ghRepo);
        return "";
    }
    void Display(Project value,ArchiveIndex index=null){
        value.Structure();loading=true;plan=null;p=value;
        title.Text=p.Name;author.Text=p.Author;version.Text=p.Version;mod.Text=p.Mod;root.Text=p.Root;
        websiteBox.Text=p.Website??"";
        lastPulledUrl=CanonicalModLink(p.Website);
        usePakLoader.IsChecked=p.Dragon&&p.UsePakLoader;
        preset.SelectedIndex=p.Preset;Placement();Refresh(p.Choices[0]);
        ShowSources(index);SwitchTree(true);
        loading=false;
    }
    void OnPakLoaderToggled(){
        if(loading)return;
        p.UsePakLoader=p.Dragon&&usePakLoader.IsChecked==true;
        SyncSettingsMenuRequirement();
        Placement();Changed();
    }
    void SyncSettingsMenuRequirement(){
        if(p.Dragon&&p.UsePakLoader){
            if(!p.Requirements.Any(r=>r!=null&&(Nexus.IsSettingsMenuLink(r.Url)||String.Equals((r.Name??"").Trim(),Nexus.SettingsMenuName,StringComparison.OrdinalIgnoreCase))))
                p.Requirements.Add(Nexus.SettingsMenuRequirement());
        }else{
            p.Requirements.RemoveAll(r=>r!=null&&Nexus.IsSettingsMenuLink(r.Url));
        }
        UpdateDetailsLabel();
    }
    void UpdateIdHint(){
        if(p==null)return;
        Get<Label>("WebsiteLabel").Content="Mod link (optional)";
        string domain="",cfGame="",cfSec="",cfSlug="",ghOwner="",ghRepo="";int modId=0;
        string folder=String.IsNullOrWhiteSpace(mod.Text)?"<runtime folder>":mod.Text.Trim();
        if(p.Dragon&&Nexus.TryParseLink(websiteBox.Text,out domain,out modId)){
            Text("IdHint").Text="ID.txt will be packaged in "+folder+" (Nexus #"+modId+").";
        }else if(p.Dragon&&CurseForge.TryParseLink(websiteBox.Text,out cfGame,out cfSec,out cfSlug)){
            Text("IdHint").Text="ID.txt will be packaged in "+folder+" (CurseForge "+(p.CurseForgeId>0?"#"+p.CurseForgeId:cfSlug)+").";
        }else if(p.Dragon&&GitHubMods.TryParseLink(websiteBox.Text,out ghOwner,out ghRepo)){
            Text("IdHint").Text="ID.txt will be packaged in "+folder+" (GitHub "+ghOwner+"/"+ghRepo+").";
        }else if(p.Dragon){
            Text("IdHint").Text="Pull info from Nexus, CurseForge or GitHub to include ID.txt.";
        }else{
            Text("IdHint").Text="Pull info from Nexus, CurseForge or GitHub to fill in mod details.";
        }
    }
    async Task PullNexusInfo(bool explicitClick){
        string raw=websiteBox.Text.Trim();
        string domain="",cfGame="",cfSec="",cfSlug="",ghOwner="",ghRepo="";int modId=0;
        bool isNexus=Nexus.TryParseLink(raw,out domain,out modId);
        bool isCf=!isNexus&&CurseForge.TryParseLink(raw,out cfGame,out cfSec,out cfSlug);
        bool isGh=!isNexus&&!isCf&&GitHubMods.TryParseLink(raw,out ghOwner,out ghRepo);
        if(!isNexus&&!isCf&&!isGh){
            if(explicitClick)Message("Enter an HTTPS Nexus Mods, CurseForge or GitHub repository URL first.",true);
            return;
        }
        string canonical=isNexus?Nexus.CanonicalLink(domain,modId):isCf?CurseForge.CanonicalLink(cfGame,cfSec,cfSlug):GitHubMods.CanonicalLink(ghOwner,ghRepo);
        string siteName=isNexus?"Nexus Mods":isCf?"CurseForge":"GitHub";
        var pullBtn=Btn("PullNexus");
        pullBtn.IsEnabled=false;
        Message("Fetching mod info from "+siteName+"…");
        try{
            var hit=await Task.Run(()=>isNexus?Nexus.Lookup(canonical):isCf?CurseForge.Lookup(canonical):GitHubMods.Lookup(canonical));
            lastPulledUrl=hit.Link;
            loading=true;
            websiteBox.Text=hit.Link;
            p.CurseForgeId=isCf?hit.modId:0;
            if(!String.IsNullOrWhiteSpace(hit.name))title.Text=hit.name.Trim();
            if(!String.IsNullOrWhiteSpace(hit.AuthorName))author.Text=hit.AuthorName;
            if(!String.IsNullOrWhiteSpace(hit.version))version.Text=hit.version.Trim();
            if(!String.IsNullOrWhiteSpace(hit.summary)&&String.IsNullOrWhiteSpace(p.Description))p.Description=hit.summary.Trim();
            loading=false;
            Changed();UpdateIdHint();
            Message("Pulled "+hit.name+(String.IsNullOrWhiteSpace(hit.version)?"":" v"+hit.version)+" from "+siteName+(p.Dragon?"   ·   ID.txt ready to package.":"."),false);
        }catch(Exception ex){
            lastPulledUrl=canonical;
            loading=true;websiteBox.Text=canonical;if(!isCf)p.CurseForgeId=0;loading=false;
            Changed();UpdateIdHint();
            string tag=isNexus?"Nexus #"+modId:isCf?"CurseForge "+cfSlug:"GitHub "+ghOwner+"/"+ghRepo;
            Message((explicitClick?ex.GetBaseException().Message+" ":"Offline · ")+"Linked "+tag+(p.Dragon?" for ID.txt. Review mod details manually.":"."),explicitClick);
        }finally{pullBtn.IsEnabled=true;}
    }
    void Placement(){
        Text("ZipHint").Text=String.IsNullOrEmpty(p.Recommendation)?"ZIP, 7z or RAR · multiple files supported":p.Recommendation;
        Text("ZipHint").ToolTip=Text("ZipHint").Text;
        UpdateDetailsLabel();
        UpdateIdHint();
        mod.IsEnabled=p.Dragon;
        root.IsReadOnly=p.Preset==0;
        root.ToolTip=p.Preset==0?"RuneSchema placement follows the runtime folder and platform.":"Edit the base destination.";
        Btn("Reset").IsEnabled=p.Preset!=0;
        Get<StackPanel>("PakLoaderPanel").Visibility=p.Dragon?Visibility.Visible:Visibility.Collapsed;
        bool wasLoading=loading;loading=true;usePakLoader.IsChecked=p.Dragon&&p.UsePakLoader;loading=wasLoading;
        if(p.Dragon){
            Text("PakLoaderHint").Text=p.UsePakLoader?
                "Paks stay inside the mod’s paks\\ folder. Prepackages the RSDW Settings Menu (Nexus #939) requirement link"+(p.Preset==1?" and adds paks\\PAKLoader.json for hybrid UE4SS mods.":"."):
                @"Unchecked: cooked paks (.pak, .utoc, .ucas) split into RSDragonwilds\Content\Paks\~mods\<mod>_Paks\ without requiring Settings Menu.";
        }
        Get<StackPanel>("BaseControls").Visibility=p.HasLaunchers?Visibility.Collapsed:Visibility.Visible;
        Btn("Reset").Visibility=p.Preset==0?Visibility.Collapsed:Visibility.Visible;
        Text("LauncherHint").Text=p.HasLaunchers?"Players choose from "+p.RouteCount+" launchers. Each has its own install folder.":
            p.Dragon?"Steam, Game Pass and server options included. Use Traditional for custom launchers.":
            "Offer a choice of install folders for Steam, GOG, Epic Games or another launcher.";
        Btn("Launchers").Content=p.HasLaunchers?"Edit launcher choices…":"Launcher plugins…";
        route.ItemsSource=p.Dragon?Plan.Routes:p.HasLaunchers?p.Launchers.Select(x=>x.Name).ToArray():new[]{"Default install root"};
        route.SelectedIndex=0;route.IsEnabled=p.RouteCount>1;
        Text("Guide").Text=p.HasLaunchers?String.Join("\n",p.Launchers.Select(r=>r.Name+"   →   "+(r.Destination==""?"Install root":r.Destination))):
            p.Preset==0?(p.UsePakLoader?@"Paks stay under RuneSchema (Settings Menu PakLoader). Components with Paks create Content\Paks\~mods\<mod>\.keep.":
                @"Scripts and manifests install under RuneSchema. Cooked paks split into RSDragonwilds\Content\Paks\~mods\<mod>_Paks\."):
            p.Dragon?(p.UsePakLoader?@"Root Folder  ·  Win64 or WinGDK  ·  Settings Menu PakLoader enabled (hybrid mods get paks\PAKLoader.json if missing).":
                @"Root Folder  ·  Win64 or WinGDK  ·  Cooked paks split into RSDragonwilds\Content\Paks\~mods\<mod>_Paks\."):
            "Relative to the manager’s install root (often Data). Leave blank for the root.";
    }
    void Read(){
        string prevSite=p.Website??"";
        p.Name=title.Text.Trim();p.Author=author.Text.Trim();p.Version=version.Text.Trim();
        p.Mod=mod.Text.Trim();p.Root=root.Text.Replace('/','\\');p.Website=websiteBox.Text.Trim();
        if(!String.Equals(CanonicalModLink(prevSite),CanonicalModLink(p.Website),StringComparison.OrdinalIgnoreCase))p.CurseForgeId=0;
        p.UsePakLoader=p.Dragon&&usePakLoader.IsChecked==true;
    }
    void Changed(){
        dirty=true;plan=null;sizes=null;Read();ShowPreview();
        if(step==0)Summary();
        Guide();
    }
    [DllImport("dwmapi.dll")]
    static extern int DwmSetWindowAttribute(IntPtr hwnd,int attribute,ref int value,int size);
    static bool Frame(Window window,string surface){
        var handle=new WindowInteropHelper(window).Handle;
        if(handle==IntPtr.Zero||SystemParameters.HighContrast)return false;
        var color=((SolidColorBrush)window.Resources[surface]).Color;
        int darkMode=color.R<128?1:0;
        // Windows ignores unsupported DWM attributes and keeps the native frame.
        bool applied=DwmSetWindowAttribute(handle,20,ref darkMode,4)==0;
        int key=34; // DWMWA_BORDER_COLOR, DWMWA_CAPTION_COLOR, DWMWA_TEXT_COLOR
        foreach(var name in new[]{"Line",surface,"Ink"}){
            var c=((SolidColorBrush)window.Resources[name]).Color;
            int rgb=c.R|(c.G<<8)|(c.B<<16);
            applied&=DwmSetWindowAttribute(handle,key++,ref rgb,4)==0;
        }
        return applied;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct Margins {public int Left,Right,Top,Bottom;}
    [DllImport("dwmapi.dll")]
    static extern int DwmExtendFrameIntoClientArea(IntPtr hwnd,ref Margins margins);

    void AppearanceEvents(){
        var menu=Get<ComboBox>("Theme");
        menu.SelectedIndex=AppData.ReadTheme();
        Theme(menu.SelectedIndex);
        Window.SourceInitialized+=(s,e)=>Theme(menu.SelectedIndex);
        menu.SelectionChanged+=(s,e)=>{
            int mode=menu.SelectedIndex;
            if(mode<0||mode>=AppData.ThemeModes.Length)return;
            Theme(mode);
            try{AppData.WriteTheme(mode);}
            catch(Exception){
                Message("Theme applied for this session. Windows could not save your preference.",true);
            }
        };
    }
    bool backdropActive;
    bool Backdrop(bool enable){
        var handle=new WindowInteropHelper(Window).Handle;
        if(handle==IntPtr.Zero||(!enable&&!backdropActive))return false;
        var source=HwndSource.FromHwnd(handle);
        if(source==null||source.CompositionTarget==null)return false;
        int kind=enable?3:1; // DWMSBT_TRANSIENTWINDOW (acrylic) or DWMSBT_NONE
        var margins=enable?new Margins{Left=-1,Right=-1,Top=-1,Bottom=-1}:new Margins();
        if(enable&&DwmSetWindowAttribute(handle,38,ref kind,4)==0&&DwmExtendFrameIntoClientArea(handle,ref margins)==0){
            source.CompositionTarget.BackgroundColor=Colors.Transparent;
            return backdropActive=true;
        }
        int none=1;
        margins=new Margins();
        DwmExtendFrameIntoClientArea(handle,ref margins);
        DwmSetWindowAttribute(handle,38,ref none,4);
        source.CompositionTarget.BackgroundColor=((SolidColorBrush)Window.Resources["Canvas"]).Color;
        return backdropActive=false;
    }
    static Color Tint(string hex){return (Color)ColorConverter.ConvertFromString("#"+hex);}
    void Theme(int mode){
        bool glass=mode==2&&!SystemParameters.HighContrast;
        var keys="Canvas Card Field Ink Muted Button Edge Line Highlight Accent Primary OnPrimary Error".Split();
        var colors=(glass?
            "12253B 1B3048 10263B F0FAFF C3D9E9 344E66 54748F 49687E 164E55 96F4E3 86E8D8 0B2A30 FFB4B0":
            mode!=0?
            "0C0D12 15161C 0F1016 F4F4F5 A8A8B3 24252C 373840 2B2D35 30291A FFE39A FFE28A 211904 FB8B94":
            "EEF3F6 FFFFFF F6F9FB 1F3545 506678 EBF1F5 C9D6DF DAE4EB DFF4EF 08665D 087568 FFFFFF A52E36").Split();
        for(int i=0;i<keys.Length;i++)Window.Resources[keys[i]]=new SolidColorBrush(Tint(colors[i]));
        Frame(Window,"Card");
        bool native=Backdrop(glass && String.IsNullOrEmpty(Environment.GetEnvironmentVariable("SYNC_LAUNCHER_EXE")));
        Window.Resources["WindowBase"]=native?Brushes.Transparent:Window.Resources["Canvas"];
        Window.Resources["PanelTint"]=glass?new SolidColorBrush(Tint("C4152B43")):Window.Resources["Card"];
        if(glass){
            var wash=new LinearGradientBrush{StartPoint=new Point(0,0),EndPoint=new Point(1,1)};
            wash.GradientStops.Add(new GradientStop(Tint("AD096D71"),0));
            wash.GradientStops.Add(new GradientStop(Tint("C9132947"),0.48));
            wash.GradientStops.Add(new GradientStop(Tint("A75F4A92"),1));
            Window.Resources["WorkspaceTint"]=wash;
        }else Window.Resources["WorkspaceTint"]=Window.Resources["Canvas"];
    }
    static bool PictureFile(string file){
        return new[]{".png",".webp",".jpeg",".jpg",".bmp"}.Contains(Path.GetExtension(file),StringComparer.OrdinalIgnoreCase);
    }
    void DropPicture(TreeViewItem row,string file){
        Plan.Thumbnail(file);
        object target=row==null?Node:row.Tag;
        if(step==0||target==p.Choices[0])p.Banner=file;
        else if(step!=1)throw new InvalidOperationException("Drop pictures on a page or choice in Files & choices.");
        else if(target==p.Launchers)p.LauncherPicture=file;
        else if(target is InstallPage)((InstallPage)target).Picture=file;
        else if(target is Choice)((Choice)target).Picture=file;
        else if(target is int)p.PlatformPictures[(int)target]=file;
        else throw new InvalidOperationException("Drop the image on an installer page or a choice.");
        if(row!=null&&step==1)row.IsSelected=true;
        Changed();ShowMaps();
        Message("Picture added   ·   "+Path.GetFileName(file.Split('|').Last())+"   ·   Preview it in Live demo.");
    }
    void PlatformPicture(){
        int index=(int)Node;
        var field=new TextBox{Text=p.PlatformPictures[index]};
        var body=Picture(field,"Page picture");
        if(!Dialog("Platform page picture",body,field,550))return;
        p.PlatformPictures[index]=field.Text;Changed();ShowMaps();
    }
    StackPanel Picture(TextBox path,string label){
        var panel=new StackPanel();
        panel.Children.Add(new Label{Content=label+"   ·   Drop WebP or PNG here",Target=path,Margin=new Thickness(0,10,0,0)});
        var row=new DockPanel();
        var pick=new Button{Content="Browse…"};
        var clear=new Button{Content="Clear"};
        DockPanel.SetDock(pick,Dock.Right);DockPanel.SetDock(clear,Dock.Right);
        row.Children.Add(clear);row.Children.Add(pick);row.Children.Add(path);
        panel.Children.Add(row);
        path.IsReadOnly=true;
        var image=new Image{Height=82,HorizontalAlignment=HorizontalAlignment.Left,Margin=new Thickness(0,6,0,0)};
        panel.Children.Add(image);
        Action update=()=>{
            image.Source=null;image.Visibility=Visibility.Collapsed;
            if(path.Text=="")return;
            image.Source=Plan.Thumbnail(path.Text);image.Visibility=Visibility.Visible;
        };
        panel.AllowDrop=true;panel.Background=Brushes.Transparent;
        panel.PreviewDragOver+=(s,e)=>{e.Handled=true;e.Effects=e.Data.GetDataPresent(DataFormats.FileDrop)?DragDropEffects.Copy:DragDropEffects.None;};
        panel.PreviewDrop+=(s,e)=>{
            e.Handled=true;
            Run(()=>{
                var files=e.Data.GetData(DataFormats.FileDrop) as string[];
                if(files==null||files.Length!=1||!PictureFile(files[0]))throw new InvalidOperationException("Drop a single picture.");
                Plan.Thumbnail(files[0]);path.Text=files[0];update();
            });
        };
        pick.Click+=(s,e)=>Run(()=>{
            var dialog=new OpenFileDialog{Filter="Pictures|*.webp;*.png;*.jpg;*.jpeg;*.bmp"};
            if(dialog.ShowDialog()==true){
                Plan.Thumbnail(dialog.FileName);
                path.Text=dialog.FileName;update();
            }
        });
        clear.Click+=(s,e)=>{path.Clear();update();};
        try{update();}catch(Exception){path.ToolTip="Image unavailable. Choose another file or clear the path.";}
        return panel;
    }
    void UpdateDetailsLabel(){
        int count=Plan.ActiveRequirements(p).Count;
        Btn("Details").Content=count==0?"Pictures & requirements":"Pictures & requirements ("+count+")";
    }
    void Details(){
        var body=new StackPanel();
        var site=new TextBox{Text=p.Website};
        var desc=new TextBox{Text=p.Description,Height=66,AcceptsReturn=true,TextWrapping=TextWrapping.Wrap,VerticalScrollBarVisibility=ScrollBarVisibility.Auto};
        var banner=new TextBox{Text=p.Banner};
        body.Children.Add(new Label{Content="Mod website",Target=site});
        body.Children.Add(site);
        body.Children.Add(new Label{Content="Mod description",Target=desc,Margin=new Thickness(0,8,0,0)});
        body.Children.Add(desc);
        body.Children.Add(Picture(banner,"Installer banner"));
        var rows=new System.Collections.ObjectModel.ObservableCollection<Requirement>(p.Requirements.Select(r=>r.Copy()));
        var grid=new DataGrid{Height=144,ItemsSource=rows,CanUserAddRows=false,AutoGenerateColumns=false,SelectionMode=DataGridSelectionMode.Single};
        foreach(var key in new[]{"Name","Url","Plugin","Note"})
            grid.Columns.Add(new DataGridTextColumn{Header=key=="Url"?"Nexus Mods / URL":key=="Plugin"?"Active plugin":key=="Note"?"Why required?":key,
                Binding=new System.Windows.Data.Binding(key){UpdateSourceTrigger=System.Windows.Data.UpdateSourceTrigger.PropertyChanged},
                Width=new DataGridLength(key=="Url"||key=="Note"?1.65:1.1,DataGridLengthUnitType.Star)});
        grid.Columns.Add(new DataGridTextColumn{Header="Art",Binding=new System.Windows.Data.Binding("ArtStatus"),Width=46,IsReadOnly=true});
        var bar=new DockPanel{Margin=new Thickness(0,14,0,8)};
        var nexus=new Button{Content="Search Nexus / CF / GitHub",Name="NexusSearch"};
        var clearArt=new Button{Content="Clear art",ToolTip="Remove the selected requirement’s thumbnail"};
        DockPanel.SetDock(nexus,Dock.Right);DockPanel.SetDock(clearArt,Dock.Right);
        nexus.Click+=(s,e)=>Run(()=>SearchMods(grid,rows));
        clearArt.Click+=(s,e)=>Run(()=>{
            grid.CommitEdit();grid.CommitEdit(DataGridEditingUnit.Row,true);
            var target=grid.SelectedItem as Requirement;
            if(target!=null){target.Thumbnail=null;grid.Items.Refresh();}
        });
        var add=new Button{Content="+ Requirement"};var remove=new Button{Content="Remove"};
        DockPanel.SetDock(add,Dock.Right);DockPanel.SetDock(remove,Dock.Right);
        bar.Children.Add(remove);bar.Children.Add(clearArt);bar.Children.Add(add);bar.Children.Add(nexus);bar.Children.Add(new Label{Content="Required mods",Target=grid});
        add.Click+=(s,e)=>{
            var r=new Requirement();rows.Add(r);grid.ScrollIntoView(r);
            grid.SelectedItem=r;grid.CurrentCell=new DataGridCellInfo(r,grid.Columns[0]);
            grid.Focus();grid.BeginEdit();
        };
        remove.Click+=(s,e)=>{if(grid.SelectedItem!=null)rows.Remove((Requirement)grid.SelectedItem);};
        body.Children.Add(bar);body.Children.Add(grid);
        body.Children.Add(new TextBlock{Text="Search Nexus Mods or double-click cells to enter a name and URL. Use Active plugin only for manager-detectable plugins. For RuneSchema and UE4SS, leave it blank. These requirements apply to this download.",
            TextWrapping=TextWrapping.Wrap,Margin=new Thickness(0,7,0,0),FontSize=13});
        if(!Dialog("Pictures & requirements",body,site,800,()=>{
            grid.CommitEdit();grid.CommitEdit(DataGridEditingUnit.Row,true);
            Plan.Details(new Project{Website=site.Text.Trim(),Description=desc.Text,Requirements=rows.ToList()});
        }))return;
        p.Banner=banner.Text;p.Website=site.Text.Trim();p.Description=desc.Text;p.Requirements=rows.ToList();
        loading=true;websiteBox.Text=p.Website;loading=false;
        UpdateIdHint();UpdateDetailsLabel();Changed();
    }
    bool Dialog(string heading,StackPanel body,Control field,double width,Action check=null,Window owner=null){
        var dialog=new Window{Owner=owner??Window,Title=heading,Width=width,MaxHeight=SystemParameters.WorkArea.Height-20,SizeToContent=SizeToContent.Height,
            WindowStartupLocation=WindowStartupLocation.CenterOwner,ResizeMode=ResizeMode.NoResize,FontSize=14,Resources=Window.Resources,
            Background=(Brush)Window.Resources["Card"],Foreground=(Brush)Window.Resources["Ink"]};
        var panel=new DockPanel{Margin=new Thickness(20)};
        var bar=new StackPanel{Orientation=Orientation.Horizontal,HorizontalAlignment=HorizontalAlignment.Right,Margin=new Thickness(0,16,0,0)};
        var ok=new Button{Content="Apply",IsDefault=true,Foreground=(Brush)Window.Resources["OnPrimary"],Background=(Brush)Window.Resources["Primary"]};
        ok.Click+=(s,e)=>{
            try{if(check!=null)check();dialog.DialogResult=true;}
            catch(Exception ex){ShowPrompt(dialog,ex.Message,heading);}
        };
        bar.Children.Add(new Button{Content="Cancel",IsCancel=true});bar.Children.Add(ok);
        DockPanel.SetDock(bar,Dock.Bottom);panel.Children.Add(bar);
        panel.Children.Add(new ScrollViewer{VerticalScrollBarVisibility=ScrollBarVisibility.Auto,Content=body});
        dialog.SourceInitialized+=(s,e)=>Frame(dialog,"Card");
        dialog.Content=panel;dialog.Loaded+=(s,e)=>field.Focus();
        return dialog.ShowDialog()==true;
    }
    bool Prompt(string heading,string hint,Control field,TextBox description=null,TextBox picture=null,Action check=null){
        var panel=new StackPanel();
        panel.Children.Add(new TextBlock{Text=hint,TextWrapping=TextWrapping.Wrap,Margin=new Thickness(0,0,0,9)});
        System.Windows.Automation.AutomationProperties.SetName(field,heading);
        panel.Children.Add(field);
        if(description!=null){
            panel.Children.Add(new Label{Content="Installer description",Target=description,Margin=new Thickness(0,12,0,0)});
            panel.Children.Add(description);
        }
        if(picture!=null)panel.Children.Add(Picture(picture,"Choice picture"));
        return Dialog(heading,panel,field,545,check);
    }
    void EditMap(){
        var m=maps.SelectedItem as Mapping;
        if(m==null)return;
        var dest=new TextBox{Text=m.Destination};
        bool folder=m.Folder;
        if(Prompt("Edit destination",m.Display+"\n\nRelative to the base destination. "+
            (folder?"Leave blank to install the folder contents directly.":"Include the filename. Leave blank to keep the original filename."),dest,null,null,()=>Plan.Safe(dest.Text,true))){
            m.Destination=Plan.Safe(dest.Text,true);
            m.Destination=m.RuntimeDestination(p.Dragon);ShowMaps();Changed();
        }
    }
    static bool IsCodeFolder(string folder){
        return String.Equals(folder,"scripts",StringComparison.OrdinalIgnoreCase)||
            String.Equals(folder,"dlls",StringComparison.OrdinalIgnoreCase);
    }
    void Add(Mapping m){
        if(p.Dragon && mod.Text=="" && m.Folder){
            string leaf=m.Inside==null?(Directory.Exists(m.Source)?Path.GetFileName(m.Source):""):
                (m.Inside==""?Path.GetFileNameWithoutExtension(m.Source):Path.GetFileName(m.Inside));
            if((p.Dragon&&String.Equals(leaf,"paks",StringComparison.OrdinalIgnoreCase))||
               (p.Preset==1&&IsCodeFolder(leaf))){
                string parent=Path.GetDirectoryName(m.Inside??m.Source)??"";
                leaf=parent==""?Path.GetFileNameWithoutExtension(m.Source):Path.GetFileName(parent)??"";
            }
            mod.Text=leaf;
            if(title.Text=="")title.Text=leaf;
        }
        m.Destination=m.RuntimeDestination(p.Dragon);
        if(p.Preset==1){
            string parent=m.Folder?m.Leaf:Path.GetFileName(Path.GetDirectoryName(m.Inside??m.Source));
            if(IsCodeFolder(parent)&&(String.IsNullOrEmpty(m.Destination)||(!m.Folder&&m.Destination==m.Leaf)))
                m.Destination=m.Folder?parent:Path.Combine(parent,m.Leaf);
        }
        plan=null;Current.Maps.Add(m);
    }
    void Folder(){
        using(var dialog=new System.Windows.Forms.FolderBrowserDialog{Description="Choose a payload folder. All files and subfolders will be included.",ShowNewFolderButton=false}){
            if(dialog.ShowDialog()!=System.Windows.Forms.DialogResult.OK)return;
            Plan.Local(dialog.SelectedPath,false);
            Add(new Mapping{Source=dialog.SelectedPath,Destination=""});ShowMaps();Changed();
        }
    }
    void Pick(){
        var dialog=new OpenFileDialog{Filter="All files|*.*",Multiselect=true};
        if(dialog.ShowDialog(Window)!=true)return;
        foreach(string file in dialog.FileNames)Plan.Local(file,false);
        foreach(string file in dialog.FileNames)Add(new Mapping{Source=file,Destination=Path.GetFileName(file)});
        ShowMaps();Changed();
    }
    async Task BrowseArchive(bool chooseFolder){
        try{
            var dialog=new OpenFileDialog{Filter=Archives.Filter};
            if(dialog.ShowDialog(Window)!=true)return;
            string file=dialog.FileName;
            busy=true;((UIElement)Window.Content).IsEnabled=false;
            Message("Reading archive… 7z and RAR use temporary disk space.");
            var archive=await Task.Run(()=>Archives.Resolve(file));
            var index=await Task.Run(()=>new ArchiveIndex(archive));
            Message("Archive ready. Choose files or folders to include.");
            if(!chooseFolder){
                p.Library=archive;dirty=true;ShowSources(index);SwitchTree(true);return;
            }
            var dirs=new SortedSet<string>(StringComparer.OrdinalIgnoreCase);
            foreach(string name in index.Paths)
                for(int i=name.IndexOf('\\');i>0;i=name.IndexOf('\\',i+1))dirs.Add(name.Substring(0,i));
            var options=new ComboBox{ItemsSource=new[]{"(Entire archive)"}.Concat(dirs),SelectedIndex=0};
            if(!Prompt("Choose archive folder","Choose the runtime folder only. Avoid including installer metadata.",options))return;
            Add(new Mapping{Source=archive,Inside=options.SelectedIndex==0?"":(string)options.SelectedItem,Destination=""});
            ShowMaps();Changed();
        }catch(Exception ex){Error(ex);}
        finally{busy=false;((UIElement)Window.Content).IsEnabled=true;}
    }
    public static void SaveProject(Project value,string file){SaveProject(value,file,false);}
    public static void SaveProject(Project value,string file,bool replace){
        new Workspace{Downloads={value}}.Save(file,replace);
    }
    public static Project ReadProject(string path){
        var work=Workspace.Read(path);
        if(work.Downloads.Count!=1)throw new IOException("Open the whole download set in RSDW: FOMOD Builder.");
        return work.Downloads[0];
    }
    void Open(){
        var dialog=new OpenFileDialog{Filter="Builder template|*.fomodproj"};
        if(dialog.ShowDialog(Window)!=true || (dirty&&!Confirm("Discard unsaved changes and open this project?")))return;
        OpenTemplate(dialog.FileName);
    }
    public Task Build(bool export){return RunBuild(export,false);}
    async Task RunBuild(bool export,bool all){
        try{
            Read();plan=null;p.Structure();ShowPreview();
            busy=true;((UIElement)Window.Content).IsEnabled=false;
            progress.Visibility=Visibility.Visible;progress.IsIndeterminate=true;
            Message("Checking mappings…");
            var plans=all?await Task.Run(()=>work.ValidateAll()):null;
            plan=plans==null?await Task.Run(()=>new Plan(p)):plans[work.Active];
            ShowPreview();SwitchTree(false);
            Message(String.Format("Valid   ·   {0:N0} files   ·   {1}   ·   {2}",plan.Items.Count,plan.Bytes<1048576?plan.Bytes.ToString("N0")+" bytes":(plan.Bytes/1048576.0).ToString("N2")+" MiB",p.RouteCount>1?p.RouteCount+" install paths":"Default install root"));
            if(plans!=null){
                sizes=plans.Select(x=>x.Bytes).ToArray();Summary();
                Message("Checked "+plans.Length+(plans.Length==1?" download":" downloads")+"   ·   "+Size(plans.Sum(x=>x.Bytes))+" uncompressed");
            }
            if(!export)return;
            if(all){
                string folder=ReleaseFolder();
                if(folder==null)return;
                await WriteZips(plans,folder);
                Message("Exported "+plans.Length+" downloads to "+folder);
                if(ShowPrompt(Window,plans.Length+" archives created and checked.\n\n"+folder+"\n\nOpen the release folder in Explorer?","Export complete","Open folder"))
                    System.Diagnostics.Process.Start("explorer.exe","\""+folder+"\"");
                return;
            }
            var dialog=new SaveFileDialog{Title="Export "+p.Part,Filter="FOMOD archive|*"+Extension,DefaultExt=Extension,
                InitialDirectory=WorkingFolder(true),FileName=ZipName(p),OverwritePrompt=false};
            if(dialog.ShowDialog(Window)!=true)return;
            string file=dialog.FileName;
            if(!file.EndsWith(Extension,StringComparison.OrdinalIgnoreCase))throw new IOException("Use the selected extension "+Extension+" or change Format.");
            file=Workspace.OutputPath(file);
            if(File.Exists(file))throw new IOException("Archive already exists: "+Path.GetFileName(file)+". Choose a new filename so existing archives are preserved.");
            work.Outside(file);
            await WriteZips(new[]{plan},file);
            Message("Exported  ·  "+file);
            if(ShowPrompt(Window,"Archive created and checked.\n\n"+file+"\n\nOpen the output folder in Explorer?","Export complete","Open folder"))
                System.Diagnostics.Process.Start("explorer.exe","/select,\""+file+"\"");
        }catch(Exception ex){Error(ex);}
        finally{busy=false;((UIElement)Window.Content).IsEnabled=true;progress.Visibility=Visibility.Collapsed;}
    }
}
