using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media;
using System.Threading.Tasks;
using Microsoft.Win32;

public partial class Editor {
    TreeView sources;
    Point down;
    TreeViewItem pressed,hover;
    List<Mapping> dragging;
    async Task AcceptFiles(string[] files,object target){
        if(files==null||files.Length==0)return;
        if(files.Length==1){
            string path=files[0];
            if(PictureFile(path)){Run(()=>DropPicture(target==null?null:Row(target),path));return;}
            if(path.EndsWith(".fomodproj",StringComparison.OrdinalIgnoreCase)){
                Run(()=>{if(!dirty||Confirm("Discard unsaved changes and open this project?"))OpenTemplate(path);});
                return;
            }
            if(Archives.Supported(path)&&!Directory.Exists(path)&&!p.Choices.Any(c=>c.Maps.Count>0)){
                await OpenZip(path);
                return;
            }
        }
        var mods=files.Where(f=>Directory.Exists(f)||Archives.Supported(f)).ToArray();
        if(mods.Length>0)await DiscoverPaths(mods,true);
        else Message("Drop mod folders, ZIP, 7z, RAR, FOMOD archives, a .fomodproj or a picture.",true);
    }
    void SourceEvents(){
        sources=Get<TreeView>("Sources");
        Btn("Import").Click+=async (s,e)=>await Import();
        Btn("PickZip").Click+=async (s,e)=>await Import();
        Btn("DiscoverFolder").Click+=async (s,e)=>await DiscoverFolder();
        On("StripTarget",StripSelectedDestination);
        Window.AllowDrop=true;
        Window.PreviewDragOver+=(s,e)=>{
            if(!e.Data.GetDataPresent(DataFormats.FileDrop))return;
            e.Effects=busy?DragDropEffects.None:DragDropEffects.Copy;e.Handled=true;
        };
        Window.PreviewDrop+=async (s,e)=>{
            if(!e.Data.GetDataPresent(DataFormats.FileDrop))return;
            e.Handled=true;
            if(busy)return;
            await AcceptFiles((string[])e.Data.GetData(DataFormats.FileDrop),e.OriginalSource);
        };
        On("BrowseFolder",()=>{
            using(var d=new System.Windows.Forms.FolderBrowserDialog{Description="Browse a source folder. Drag files or folders to an installer choice.",ShowNewFolderButton=false})
                if(d.ShowDialog()==System.Windows.Forms.DialogResult.OK)Library(d.SelectedPath);
        });
        Btn("BrowseZip").Click+=async (s,e)=>await BrowseArchive(false);
        On("Targets",()=>SwitchTree(false));On("Files",()=>SwitchTree(true));
        On("Assign",()=>{
            var tree=sources.IsVisible?sources:preview;
            var row=tree.SelectedItem as TreeViewItem;
            if(row==null||Current==null)throw new InvalidOperationException("Select a file or folder and an installer choice.");
            Assign((TreeViewItem)choices.SelectedItem,Picked(row).ToList());
        });
        foreach(var tree in new[]{sources,preview}){
            tree.PreviewMouseLeftButtonDown+=(s,e)=>{
                down=e.GetPosition(tree);pressed=Row(e.OriginalSource);
            };
            tree.PreviewMouseMove+=(s,e)=>{
                if(e.LeftButton!=MouseButtonState.Pressed||pressed==null||dragging!=null)return;
                var delta=e.GetPosition(tree)-down;
                if(Math.Abs(delta.X)<SystemParameters.MinimumHorizontalDragDistance&&Math.Abs(delta.Y)<SystemParameters.MinimumVerticalDragDistance)return;
                var start=pressed;pressed=null;
                Run(()=>{
                    dragging=Picked(start).ToList();
                    try{
                        if(dragging.Count>0)DragDrop.DoDragDrop(tree,new DataObject("FomodBuilderMapping","local"),DragDropEffects.Copy);
                    }finally{dragging=null;Highlight(null);}
                });
            };
        }
        var pagePanel=Get<DockPanel>("PageArtPanel");
        pagePanel.AllowDrop=true;
        pagePanel.PreviewDragOver+=(s,e)=>{
            if(dragging!=null&&PageImage((TreeViewItem)choices.SelectedItem)){e.Handled=true;e.Effects=DragDropEffects.Copy;}
        };
        pagePanel.PreviewDrop+=(s,e)=>{
            if(dragging==null||!PageImage((TreeViewItem)choices.SelectedItem))return;
            e.Handled=true;Run(()=>UsePicture((TreeViewItem)choices.SelectedItem));
        };
        choices.AllowDrop=true;
        choices.PreviewDragOver+=(s,e)=>{
            var row=Row(e.OriginalSource);
            Highlight(dragging!=null&&row!=null&&(row.Tag is Choice||PageImage(row))?row:null);
            e.Effects=hover==null?DragDropEffects.None:DragDropEffects.Copy;e.Handled=true;
            var scroller=FindScroll(choices);
            if(scroller!=null){
                double y=e.GetPosition(choices).Y;
                if(y<18)scroller.LineUp();else if(y>choices.ActualHeight-18)scroller.LineDown();
            }
        };
        choices.DragLeave+=(s,e)=>Highlight(null);
        choices.PreviewDrop+=(s,e)=>{
            var row=Row(e.OriginalSource);
            if(dragging==null||row==null)return;
            if(PageImage(row)){
                e.Handled=true;Highlight(null);
                Run(()=>UsePicture(row));
                return;
            }
            if(!(row.Tag is Choice))return;
            e.Handled=true;Highlight(null);
            Run(()=>Assign(row,dragging));
        };
    }
    void UsePicture(TreeViewItem row){
        var file=dragging[0];
        string path=file.Source;
        if(file.Inside!=null)path+="|"+new ArchiveIndex(path).Exact(Plan.Safe(file.Inside));
        DropPicture(row,path);
    }
    bool PageImage(TreeViewItem row){
        return row!=null&&(row.Tag is InstallPage||row.Tag is int||row.Tag==p.Launchers)&&dragging.Count==1&&!dragging[0].Folder&&PictureFile(dragging[0].Leaf);
    }
    static ScrollViewer FindScroll(DependencyObject element){
        for(int i=0;i<VisualTreeHelper.GetChildrenCount(element);i++){
            var child=VisualTreeHelper.GetChild(element,i);
            var scroll=child as ScrollViewer??FindScroll(child);
            if(scroll!=null)return scroll;
        }
        return null;
    }
    static TreeViewItem Row(object source){
        var node=source as DependencyObject;
        while(node is Visual&&!(node is TreeViewItem))node=VisualTreeHelper.GetParent(node);
        return node as TreeViewItem;
    }
    void Highlight(TreeViewItem row){
        if(row==hover)return;
        if(hover!=null)hover.ClearValue(Control.BackgroundProperty);
        hover=row;
        if(hover!=null)hover.SetResourceReference(Control.BackgroundProperty,"Highlight");
    }
    IEnumerable<Mapping> Picked(TreeViewItem row){
        if(row.Tag is Mapping)yield return (Mapping)row.Tag;
        if(row.Tag is IEnumerable<Mapping>)
            foreach(var m in (IEnumerable<Mapping>)row.Tag)yield return m;
    }
    void Assign(TreeViewItem row,List<Mapping> selection){
        var choice=(Choice)row.Tag;
        if(selection.Count==0)throw new InvalidOperationException("Generated installer files cannot be assigned.");
        var additions=new List<Mapping>();
        foreach(var item in selection){
            if(choice.Maps.Any(x=>x.Source==item.Source&&x.Single==item.Single&&x.Inside==item.Inside&&x.Target==item.Target))continue;
            additions.Add(new Mapping{Source=item.Source,Inside=item.Inside,Single=item.Single,Destination=item.Destination,Priority=item.Priority});
        }
        row.IsSelected=true;
        if(additions.Count==0){Message("This mapping is already in "+choice.Name+".");return;}
        foreach(var m in additions)Add(m);
        ShowMaps();Changed();
        Message("Added "+additions.Count+" mapping(s) to "+choice.Name+". Validate to check destinations.");
    }
    void SwitchTree(bool files){
        sources.Visibility=files?Visibility.Visible:Visibility.Collapsed;
        preview.Visibility=files?Visibility.Collapsed:Visibility.Visible;
        Get<DockPanel>("LibraryBar").Visibility=sources.Visibility;
        route.Visibility=preview.Visibility;note.Visibility=preview.Visibility;
        Btn("Files").SetResourceReference(Control.BackgroundProperty,files?"Highlight":"Button");
        Btn("Targets").SetResourceReference(Control.BackgroundProperty,files?"Button":"Highlight");
        Btn("StripTarget").Visibility=files?Visibility.Collapsed:Visibility.Visible;
    }
    void Library(string path){
        Plan.Local(path,false);
        var index=Directory.Exists(path)?null:new ArchiveIndex(path);
        p.Library=path;dirty=true;
        ShowSources(index);SwitchTree(true);
    }
    void ShowSources(ArchiveIndex index=null){
        sources.Items.Clear();
        if(String.IsNullOrEmpty(p.Library)){
            Text("SourceNote").Text="Browse a folder or archive, then drag items to a choice.";return;
        }
        try{
            string path=p.Library;
            Plan.Local(path,false);
            bool zip=File.Exists(path);
            var top=Branch(sources,"▰  "+Path.GetFileName(path),new Mapping{Source=path,Inside=zip?"":null,Destination=""},true);
            top.ToolTip=path;
            if(zip){
                var names=(index??new ArchiveIndex(path)).Paths;
                Fill(top,names,"",path);
            }else DiskNodes(top,path);
            Text("SourceNote").Text="Drag a file or folder to a choice.";
        }catch(Exception e){sources.Items.Clear();Text("SourceNote").Text="Source unavailable. Browse again.";Message(e.Message,true);}
    }
    void DiskNodes(TreeViewItem parent,string path){
        Plan.Local(path,false);
        foreach(var file in Directory.EnumerateFileSystemEntries(path).OrderByDescending(Directory.Exists).ThenBy(x=>x)){
            if((File.GetAttributes(file)&FileAttributes.ReparsePoint)!=0)continue;
            bool dir=Directory.Exists(file);string name=Path.GetFileName(file);
            if(!dir&&Workspace.IsTemplateFile(file))continue;
            var child=Branch(parent,(dir?"▰  ":"")+name,new Mapping{Source=file,Destination=dir?"":name},dir);
            child.ToolTip=file;
            if(dir)Lazy(child,()=>DiskNodes(child,file));
        }
    }
    void Lazy(TreeViewItem item,Action populate){
        item.IsExpanded=false;item.Items.Add("Loading…");
        item.Expanded+=(s,e)=>{
            if(e.OriginalSource!=item||item.Items.Count!=1||!(item.Items[0] is string))return;
            item.Items.Clear();Run(populate);
        };
    }
    void Fill(ItemsControl parent,IEnumerable<string> paths,string prefix,string zip,Dictionary<string,Mapping> files=null){
        var groups=paths.GroupBy(path=>{
            int end=path.IndexOf('\\',prefix.Length);
            return end<0?path:path.Substring(0,end);
        },StringComparer.OrdinalIgnoreCase);
        foreach(var group in groups.OrderByDescending(g=>g.First().Length>g.Key.Length).ThenBy(g=>g.Key,StringComparer.OrdinalIgnoreCase)){
            var key=group.Key;bool dir=group.First().Length>key.Length;
            string name=Path.GetFileName(key);
            object data;
            if(files==null)data=new Mapping{Source=zip,Inside=key,Single=!dir,Destination=dir?"":name};
            else if(dir)data=group.Select(path=>files[path]).Where(m=>m!=null);
            else data=files[key];
            var child=Branch(parent,(dir?"▰  ":"")+name,data,dir);
            child.ToolTip=key;
            if(!dir)continue;
            Action expand=()=>Fill(child,group,key+"\\",zip,files);
            if(files!=null&&files.Count<=100&&prefix.Length<100)expand();
            else Lazy(child,expand);
        }
    }
    async Task Import(){
        var open=new OpenFileDialog{Filter="Mod archives or installer XML|*.zip;*.7z;*.rar;*.fomod;*.lnk;ModuleConfig.xml|"+Archives.Filter+"|Installer configuration|ModuleConfig.xml"};
        if(open.ShowDialog(Window)==true)await OpenZip(open.FileName);
    }
    public async Task OpenZip(string path){
        if(dirty&&!Confirm("Replace the current project and unsaved edits with this archive?"))return;
        try{
            busy=true;((UIElement)Window.Content).IsEnabled=false;
            Message("Reading archive… 7z and RAR use temporary disk space.");
            var result=await Task.Run(()=>ZipStart.Read(path));
            Start(new Workspace{Downloads={result.Project}},null,result.Index);dirty=true;
            Message(p.Requirements.Any(r=>String.IsNullOrEmpty(r.Url)&&String.IsNullOrEmpty(r.Plugin))?
                "Review Pictures & requirements and paste the missing Nexus Mods links.":"Review the preset and metadata, then open Files & choices.");
        }catch(Exception e){Error(e);}
        finally{busy=false;((UIElement)Window.Content).IsEnabled=true;}
    }
}
public partial class Plan {
    public Dictionary<string,Mapping> DragFiles(int route,int n){
        var entries=new Dictionary<string,Mapping>(StringComparer.OrdinalIgnoreCase);
        foreach(var rule in Rules.Where(r=>r.Included(needs[n]))){
            foreach(var item in rule.Items){
                var dest=Join(rule.Destination,item.Relative);
                var full=Join(RuleBase(route,rule),dest);
                string mapDest=dest;
                if(rule.GameRoot){
                    string mod=Path.GetFileName(Base(0,rule.Choice));
                    string rootPrefix=SplitPaksFolder(mod);
                    string rel=dest.Length>rootPrefix.Length?dest.Substring(rootPrefix.Length+1):Path.GetFileName(dest);
                    mapDest=Join("paks",rel);
                }
                entries[full]=item.Source==null?null:new Mapping{Source=item.Source,Destination=mapDest,
                    Inside=item.Entry,Single=item.Entry!=null,Priority=rule.Priority};
            }
        }
        return entries;
    }
}