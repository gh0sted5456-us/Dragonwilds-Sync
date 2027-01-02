using System;
using System.IO;
using System.Linq;
using System.Collections.Generic;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;

public partial class Editor {
    TreeView choices,preview;
    object Node {get{return choices.SelectedItem==null?null:((TreeViewItem)choices.SelectedItem).Tag;}}
    int Index {get{return p.Choices.IndexOf(Node as Choice);}}
    Choice Current {get{return Node as Choice;}}
    OptionGroup Group {
        get{return Node as OptionGroup??p.Pages.SelectMany(x=>x.Groups).FirstOrDefault(g=>Current!=null&&g.Id==Current.Group);}
    }
    InstallPage Page {
        get{var g=Group;return Node as InstallPage??p.Pages.FirstOrDefault(x=>x.Groups.Contains(g));}
    }
    static TreeViewItem Branch(ItemsControl parent,string text,object value,bool bold=false){
        var item=new TreeViewItem{Header=text,Tag=value,IsExpanded=true,FontWeight=bold?FontWeights.SemiBold:FontWeights.Normal};
        parent.Items.Add(item);return item;
    }
    void Refresh(object focus){
        plan=null;
        choices.Items.Clear();
        var selected=Branch(choices,"Always installed",p.Choices[0],true);
        int n=0;
        if(p.HasLaunchers){
            var launch=Branch(choices,(++n).ToString("00")+"   Choose your launcher",p.Launchers,true);
            launch.ToolTip=String.Join(", ",p.Launchers.Select(x=>x.Name));
            if(focus==p.Launchers)selected=launch;
        }
        if(p.Dragon)foreach(var step in Plan.PlatformSteps(p)){
            int index=n++;
            string name=(string)step.Attribute("name");
            var row=Branch(choices,n.ToString("00")+"   "+name+(index==0?"":"   ◇"),index,true);
            row.ToolTip=VisibilityRule(step)+"\nSelect to edit the answer descriptions.";
        }
        foreach(var page in p.Pages){
            var pageRow=Branch(choices,(++n).ToString("00")+"   "+page.Name+(String.IsNullOrEmpty(page.Requires)?"":"   ◇"),page,true);
            if(focus==page)selected=pageRow;
            foreach(var group in page.Groups){
                var row=Branch(pageRow,group.Name,group,true);
                row.ToolTip=OptionGroup.Labels[Array.IndexOf(OptionGroup.Modes,group.Mode)];
                if(focus==group)selected=row;
                foreach(var c in p.Options(group)){
                    var label=c.Checks.Count>0?"Patch":group.Mode=="SelectAll"?"Required":c.Kind=="Optional"?"":c.Kind;
                    var targetTag=p.Dragon&&c.TargetPreset>=0&&c.TargetPreset!=p.Preset?new[]{"RuneSchema","UE4SS","Game root"}[c.TargetPreset]:"";
                    var leaf=Branch(row,c.Name+(String.IsNullOrEmpty(c.Requires)?"":"   ◇")+(targetTag==""?"":"  ·  "+targetTag)+(label==""?"":"  ·  "+label),c);
                    leaf.ToolTip=Choice.Annotate(c.Checks.Count>0?c.CheckText:c.Kind,c.Note);
                    if(focus==c)selected=leaf;
                }
            }
        }
        selected.IsSelected=true;selected.BringIntoView();ShowMaps();
    }
    static string VisibilityRule(System.Xml.Linq.XElement step){
        var when=step.Element("visible");
        return when==null?"Shown to everyone":"Shown after "+String.Join(" → ",when.Elements().Select(x=>(string)x.Attribute("value")));
    }
    bool fillingAnswers;
    void ShowAnswers(int index){
        var step=Plan.PlatformSteps(p)[index];
        Btn("PlatformArt").Content=String.IsNullOrEmpty(p.PlatformPictures[index])?"Page picture":"Edit picture";
        Text("Question").Text=(string)step.Descendants("group").Single().Attribute("name");
        Text("WhenShown").Text=VisibilityRule(step)+"   ·   Choose one   ·   Edit the descriptions shown in the installer.";
        var options=step.Descendants("plugin").ToList();
        fillingAnswers=true;
        try{
            for(int i=0;i<2;i++){
                string key=i==0?"A":"B";
                Get<Label>("Answer"+key).Content=(string)options[i].Attribute("name");
                Box("Help"+key).Text=(string)options[i].Element("description");
            }
        }finally{fillingAnswers=false;}
    }
    void AnswerChanged(int offset){
        if(fillingAnswers||!(Node is int))return;
        if(p.PlatformText==null)p.PlatformText=new string[8];
        p.PlatformText[(int)Node*2+offset]=Box(offset==0?"HelpA":"HelpB").Text;
        Changed();
    }
    void ShowMaps(){
        if(Node==null)return;
        bool common=Index==0;
        bool platform=Node is int;
        bool launcher=Node==p.Launchers;
        bool editable=!common&&!platform&&!launcher;
        Get<RowDefinition>("EditorRow").Height=new GridLength(platform?1.45:0.88,GridUnitType.Star);
        Get<DockPanel>("DefaultPanel").Visibility=platform?Visibility.Visible:Visibility.Collapsed;
        var pageNode=Node as InstallPage;
        Get<DockPanel>("MappingPanel").Visibility=platform||launcher||pageNode!=null?Visibility.Collapsed:Visibility.Visible;
        Get<DockPanel>("PageArtPanel").Visibility=pageNode==null&&!launcher?Visibility.Collapsed:Visibility.Visible;
        if(pageNode!=null||launcher){
            Text("ArtTitle").Text=launcher?"Choose your launcher":pageNode.Name;
            Btn("EditPageArt").Content=launcher?"Edit launchers":"Edit page";
            var picture=launcher?p.LauncherPicture:pageNode.Picture;
            var image=Get<Image>("PagePreview");
            image.Source=null;
            Text("ArtHint").Text="Drop page artwork or choose Edit page";
            if(!String.IsNullOrEmpty(picture)){
                try{image.Source=Plan.Thumbnail(picture);Text("ArtHint").Text="";}
                catch(Exception){Text("ArtHint").Text="Picture unavailable. Drop a replacement.";}
            }
        }
        Btn("Assign").IsEnabled=Current!=null;
        var page=Page;var group=Group;
        Btn("EditChoice").IsEnabled=editable||platform||launcher;
        Btn("RemoveChoice").IsEnabled=editable;
        Btn("MoveUp").IsEnabled=Btn("MoveDown").IsEnabled=editable;
        Btn("AddGroup").IsEnabled=page!=null;
        Btn("AddChoice").IsEnabled=group!=null;
        foreach(string btn in new[]{"FileAdd","FolderAdd","ZipAdd"})Btn(btn).IsEnabled=Current!=null;
        var groupMode=group==null?"":OptionGroup.Labels[Array.IndexOf(OptionGroup.Modes,group.Mode)];
        string required=Current!=null?Current.Requires:page==null?"":page.Requires;
        string condition=String.IsNullOrEmpty(required)?"":"  ·  Requires "+p.Choices.First(c=>c.Id==required).Name;
        Btn("EditChoice").Content=platform?"Edit text":Index>0?"Edit & rules":"Edit";
        if(launcher){
            Text("OutlineHelp").Text="Select one   ·   "+String.Join(", ",p.Launchers.Select(x=>x.Name));
            Text("OutlineHelp").ToolTip=Text("Guide").Text;
            ShowPreview();return;
        }
        if(platform){
            ShowAnswers((int)Node);
            Text("OutlineHelp").Text="Built-in page  ·  Routing is automatic. Add custom pages below these questions.";
            Text("OutlineHelp").ToolTip=Text("OutlineHelp").Text;
            ShowPreview();
            return;
        }
        string help=common?(p.HasLaunchers?"The launcher sets the base folder for shared files and every choice.":p.Dragon?"The first four pages handle placement. Select one to edit its instructions.":"Shared files install every time. Add a page for optional features, or validate a simple package."):
            group==null?"Add a group to set how many options a player can select.":
            Current==null?groupMode+". Add choices, then drag their files from Source files.":
            Current.Checks.Count>0?Current.CheckText+"  ·  "+Current.Kind+condition:groupMode+"  ·  "+Current.Kind+condition;
        Text("OutlineHelp").Text=help;
        Text("OutlineHelp").ToolTip=Current==null?help:Choice.Annotate(help,Current.Note);
        Text("MappingLabel").Text=Current!=null?Current.Name:group==null?page.Name:group.Name;
        Text("Empty").Text=Current!=null?"Add files, a folder or an archive folder.":group==null?"Add a group or select one in the outline.":"Add or select a choice to map its files.";
        maps.ItemsSource=null;
        maps.ItemsSource=Current==null?null:Current.Maps;
        Text("Empty").Visibility=Current==null||Current.Maps.Count==0?Visibility.Visible:Visibility.Collapsed;
        ShowPreview();
    }
    void OutlineEvents(){
        choices.SelectedItemChanged+=(s,e)=>ShowMaps();
        Box("HelpA").TextChanged+=(s,e)=>AnswerChanged(0);
        Box("HelpB").TextChanged+=(s,e)=>AnswerChanged(1);
        On("PlatformArt",PlatformPicture);
        On("EditPageArt",EditNode);
        On("RestoreText",()=>{
            int page=(int)Node;
            if(p.PlatformText!=null)Array.Clear(p.PlatformText,2*page,2);
            ShowAnswers(page);Changed();
        });
        choices.MouseDoubleClick+=(s,e)=>{if(Node!=null&&Index!=0)Run(EditNode);};
        On("AddPage",()=>PageDialog(null));
        On("AddGroup",()=>GroupDialog(null));
        On("AddChoice",()=>ChoiceDialog(null));
        On("AddPatch",()=>ChoiceDialog(null,true));
        On("RemoveChoice",RemoveNode);On("EditChoice",EditNode);
        On("MoveUp",()=>MoveNode(-1));On("MoveDown",()=>MoveNode(1));
    }
    void EditNode(){
        if(Node==p.Launchers)LauncherDialog();
        else if(Node is int)Box("HelpA").Focus();
        else if(Node is InstallPage)PageDialog(Page);
        else if(Node is OptionGroup)GroupDialog(Group);
        else if(Index>0)ChoiceDialog(Current);
    }
    void RemoveNode(){
        if(Node==null||Index==0)return;
        var page=Page;var group=Group;
        var groups=group!=null?new[]{group}:page.Groups.ToArray();
        var remove=Current!=null?new[]{Current}:groups.SelectMany(g=>p.Options(g)).ToArray();
        var ids=new HashSet<string>(remove.Select(c=>c.Id));
        if(p.Pages.Any(x=>x!=Node&&ids.Contains(x.Requires))||p.Choices.Except(remove).Any(c=>ids.Contains(c.Requires)))
            throw new InvalidDataException("Update the conditions that use these choices before removing them.");
        if(!Confirm("Remove this item and its nested mappings from the project? Source files stay on disk."))return;
        if(Node is InstallPage)p.Pages.Remove(page);
        else if(Node is OptionGroup)page.Groups.Remove(group);
        foreach(var c in remove)p.Choices.Remove(c);
        Refresh(p.Choices[0]);Changed();
    }
    void MoveNode(int by){
        var value=Node;
        if(value==null||Index==0)return;
        if(value is InstallPage)Swap(p.Pages,p.Pages.IndexOf(Page),p.Pages.IndexOf(Page)+by);
        else if(value is OptionGroup)Swap(Page.Groups,Page.Groups.IndexOf(Group),Page.Groups.IndexOf(Group)+by);
        else {
            var list=p.Options(Group).ToList();
            int target=list.IndexOf(Current)+by;
            if(target<0||target>=list.Count)return;
            Swap(p.Choices,Index,p.Choices.IndexOf(list[target]));
        }
        Refresh(value);Changed();
    }
    void Swap<T>(List<T> list,int a,int b){
        if(b<0||b>=list.Count)return;
        T old=list[a];list[a]=list[b];list[b]=old;
        try{p.Structure();}catch{list[b]=list[a];list[a]=old;throw;}
    }
    static void Field(Panel body,string label,Control field){
        body.Children.Add(new Label{Content=label,Target=field,Margin=new Thickness(0,9,0,0)});
        body.Children.Add(field);
    }
    ComboBox Prerequisite(Panel body,InstallPage page,string id,string label){
        var combo=new ComboBox();
        combo.Items.Add(new ComboBoxItem{Content="Always",Tag=""});combo.SelectedIndex=0;
        foreach(var before in p.Pages.TakeWhile(x=>x!=page))
            foreach(var group in before.Groups)
                foreach(var c in p.Options(group)){
                    var entry=new ComboBoxItem{Content=before.Name+" / "+group.Name+" / "+c.Name,Tag=c.Id};
                    combo.Items.Add(entry);if(id==c.Id)combo.SelectedItem=entry;
                }
        if(combo.Items.Count>1)Field(body,label,combo);
        return combo;
    }
    static string Gate(ComboBox box){return (string)((ComboBoxItem)box.SelectedItem).Tag;}
    static void Unique(TextBox name,IEnumerable<string> others){
        if(name.Text.Trim()==""||others.Contains(name.Text.Trim(),StringComparer.OrdinalIgnoreCase))
            throw new InvalidDataException("Enter a unique name at this level.");
    }
    void PageDialog(InstallPage original){
        var page=original??new InstallPage();
        var body=new StackPanel();var name=new TextBox{Text=page.Name};
        Field(body,"Page title",name);
        var cond=Prerequisite(body,page,page.Requires,"Show this page when selected");
        var picture=new TextBox{Text=page.Picture};
        body.Children.Add(Picture(picture,"Default page picture"));
        if(!Dialog(original==null?"Add page":"Edit page",body,name,530,()=>Unique(name,p.Pages.Where(x=>x!=page).Select(x=>x.Name))))return;
        page.Name=name.Text.Trim();page.Requires=Gate(cond);page.Picture=picture.Text;
        if(original==null)p.Pages.Add(page);
        Refresh(page);Changed();
    }
    void GroupDialog(OptionGroup original){
        var page=Page;var group=original??new OptionGroup();
        var body=new StackPanel();var name=new TextBox{Text=group.Name};
        Field(body,"Group name",name);
        var mode=new ComboBox{ItemsSource=OptionGroup.Labels,SelectedIndex=Array.IndexOf(OptionGroup.Modes,group.Mode)};
        Field(body,"How many choices can users select?",mode);
        if(!Dialog(original==null?"Add group":"Edit group",body,name,500,()=>Unique(name,page.Groups.Where(x=>x!=group).Select(x=>x.Name))))return;
        group.Name=name.Text.Trim();group.Mode=OptionGroup.Modes[mode.SelectedIndex];
        if(original==null)page.Groups.Add(group);
        Refresh(group);Changed();
    }
    TextBlock HintText(string text){
        var hint=new TextBlock{Text=text,TextWrapping=TextWrapping.Wrap,FontSize=13,Margin=new Thickness(0,5,0,3)};
        hint.SetResourceReference(TextBlock.ForegroundProperty,"Muted");
        return hint;
    }
    Func<List<PluginCheck>> Detection(Panel body,Choice c){
        var bar=new DockPanel{Margin=new Thickness(0,13,0,0)};
        var add=new Button{Content="+ Plugin check",Padding=new Thickness(10,5,10,5)};
        DockPanel.SetDock(add,Dock.Right);bar.Children.Add(add);
        bar.Children.Add(new TextBlock{Text="Compatibility patch detection",FontWeight=FontWeights.SemiBold,VerticalAlignment=VerticalAlignment.Center});
        body.Children.Add(bar);
        var rows=new StackPanel();body.Children.Add(rows);
        var hint=HintText("");body.Children.Add(hint);
        Action update=()=>hint.Text=rows.Children.Count==0?
            "Add a check to enable a patch only when a plugin matches. For an installer-wide requirement, use Pictures & requirements.":
            "All checks must match. Use a plugin filename such as Weather.esp. Active means enabled, inactive means installed but off, and missing means absent.";
        Action<PluginCheck> append=check=>{
            var row=new DockPanel{Margin=new Thickness(0,6,0,0)};
            var remove=new Button{Content="Remove",Padding=new Thickness(9,4,9,4)};
            var states=new ComboBox{ItemsSource=PluginCheck.States,SelectedItem=check.State,Width=120,Margin=new Thickness(8,0,0,0)};
            var file=new TextBox{Text=check.File,ToolTip="Plugin filename, for example Weather.esp"};
            System.Windows.Automation.AutomationProperties.SetName(file,"Plugin filename");
            System.Windows.Automation.AutomationProperties.SetName(states,"Required plugin state");
            DockPanel.SetDock(remove,Dock.Right);DockPanel.SetDock(states,Dock.Right);
            row.Children.Add(remove);row.Children.Add(states);row.Children.Add(file);
            row.Tag=new Func<PluginCheck>(()=>new PluginCheck{File=file.Text.Trim(),State=(string)states.SelectedItem});
            remove.Click+=(s,e)=>{rows.Children.Remove(row);update();};
            rows.Children.Add(row);update();
            if(check.File=="")file.Focus();
        };
        foreach(var test in c.Checks)append(test);
        update();add.Click+=(s,e)=>append(new PluginCheck());
        return ()=>rows.Children.Cast<DockPanel>().Select(row=>((Func<PluginCheck>)row.Tag)()).ToList();
    }
    void ChoiceDialog(Choice original,bool patch=false){
        var page=Page;var group=Group;
        if(patch&&(group==null||group.Mode!="SelectAny")){
            page=p.Pages.LastOrDefault(x=>x.Groups.Any(g=>g.Name=="Compatibility patches"&&g.Mode=="SelectAny"));
            if(page==null){
                string title="Compatibility";
                for(int i=2;p.Pages.Any(x=>String.Equals(x.Name,title,StringComparison.OrdinalIgnoreCase));i++)title="Compatibility "+i;
                page=new InstallPage{Name=title,Groups={new OptionGroup{Name="Compatibility patches",Mode="SelectAny"}}};
            }
            group=page.Groups.First(g=>g.Name=="Compatibility patches"&&g.Mode=="SelectAny");
        }
        var c=original??new Choice{Group=group.Id};
        if(patch){c.Kind="Recommended";c.Checks.Add(new PluginCheck());}
        var body=new StackPanel();var name=new TextBox{Text=c.Name};
        var desc=new TextBox{Text=c.Description,AcceptsReturn=true,TextWrapping=TextWrapping.Wrap,Height=64,VerticalScrollBarVisibility=ScrollBarVisibility.Auto};
        var picture=new TextBox{Text=c.Picture};var folder=new TextBox{Text=c.Folder};
        if(patch)body.Children.Add(HintText((p.Pages.Contains(page)?"Add to ":"Create a final page for ")+page.Name+"   /   "+group.Name));
        Field(body,patch?"Patch name":"Choice name",name);Field(body,"Installer description",desc);
        var cond=Prerequisite(body,page,c.Requires,"Earlier selection needed");
        var kind=new ComboBox{ItemsSource=new[]{"Optional","Recommended","Required","Unavailable","Use with caution"},SelectedIndex=Array.IndexOf(Choice.Kinds,c.Kind)};
        Field(body,"When the conditions match",kind);
        var kindHelp=HintText("");body.Children.Add(kindHelp);
        Action explain=()=>kindHelp.Text=group.Mode=="SelectAll"?"This group installs every available choice. Change the group to let players decide.":
            new[]{"Players can select this choice.","Selected by default. Players can turn it off.","Selected automatically and locked when available.","Shown but disabled.","Players may choose this option despite a compatibility warning."}[kind.SelectedIndex];
        kind.SelectionChanged+=(s,e)=>explain();explain();
        var checks=Detection(body,c);
        var note=new TextBox{Text=c.Note,AcceptsReturn=true,TextWrapping=TextWrapping.Wrap,Height=54,VerticalScrollBarVisibility=ScrollBarVisibility.Auto};
        Field(body,"Author note   ·   Explain why this is needed or when to skip it",note);
        var targetPreset=new ComboBox{ItemsSource=new[]{"Same as project","RuneSchema add-on","Standalone UE4SS","Game root / Traditional"},
            SelectedIndex=c.TargetPreset+1};
        if(p.Dragon){
            Field(body,"Install target   ·   Override to mix RuneSchema, UE4SS and normal mods",targetPreset);
            Field(body,"Separate runtime folder   ·   blank uses the project's folder",folder);
        }
        body.Children.Add(Picture(picture,"Choice picture"));
        if(!Dialog(patch?"Add compatibility patch":original==null?"Add choice":"Edit choice",body,name,610,()=>{
            Unique(name,p.Options(group).Where(x=>x!=c).Select(x=>x.Name));
            PluginCheck.Validate(checks());
            if(patch&&checks().Count==0&&Gate(cond)=="")throw new InvalidDataException("Add a plugin check or choose an earlier selection for this patch.");
            if(kind.SelectedIndex==3&&checks().Count>0)throw new InvalidDataException("Select a usable option type for the detected patch.");
        }))return;
        c.Kind=Choice.Kinds[kind.SelectedIndex];c.Note=note.Text.Trim();c.Checks=checks();
        c.Name=name.Text.Trim();c.Description=desc.Text;c.Picture=picture.Text;c.Folder=folder.Text.Trim();c.Requires=Gate(cond);
        if(p.Dragon)c.TargetPreset=targetPreset.SelectedIndex-1;
        if(!p.Pages.Contains(page))p.Pages.Add(page);
        if(original==null)p.Choices.Add(c);
        Refresh(c);Changed();
        if(patch)Message("Add the patch files, then try Test plugins in Live demo.");
    }
    void ShowPreview(){
        if(Node==null||route.SelectedIndex<0)return;
        preview.Items.Clear();
        if(plan==null){
            note.Text="Validate to inspect destinations, or try the live demo.";
            return;
        }
        var files=plan.DragFiles(route.SelectedIndex,Math.Max(0,Index));
        Fill(preview,files.Keys,"",null,files);
        note.Text=files.Count+" files  ·  "+(Index<=0?"Always installed":"Shared files, prerequisites and "+Current.Name);
    }
}