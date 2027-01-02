using System;
using System.Collections.Generic;
using System.Collections.ObjectModel;
using System.IO;
using System.Linq;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Data;
using System.Windows.Media;

public partial class Editor {
    sealed class StripRow {
        public bool Included {get;set;}
        public string Relative {get;set;}
        public bool Junk {get;set;}
    }

    bool StripFilesDialog(string heading,List<string> allFiles,List<string> excludes,Window owner=null){
        if(allFiles==null||allFiles.Count==0)throw new InvalidDataException("No files found in this folder.");
        var probe=new Mapping{Excludes=excludes==null?new List<string>():excludes.ToList()};
        var rows=allFiles.Select(f=>new StripRow{
            Relative=f,Included=!probe.IsExcluded(f),Junk=Mapping.IsCommonJunk(f)
        }).ToList();

        var body=new StackPanel();
        body.Children.Add(new TextBlock{
            Text="Uncheck files to strip them from the FOMOD package. Original files on disk are never modified.",
            TextWrapping=TextWrapping.Wrap,Margin=new Thickness(0,0,0,10)
        });
        var filterRow=new DockPanel{Margin=new Thickness(0,0,0,8)};
        var filter=new TextBox{ToolTip="Filter by filename or subfolder (e.g. .log, test, debug)"};
        var clearFilter=new Button{Content="Clear",Padding=new Thickness(10,5,10,5)};
        DockPanel.SetDock(clearFilter,Dock.Right);
        filterRow.Children.Add(clearFilter);
        filterRow.Children.Add(filter);
        body.Children.Add(new Label{Content="Filter files",Target=filter});
        body.Children.Add(filterRow);

        var list=new ListBox{Height=270,FontFamily=new FontFamily("Consolas"),FontSize=12.5};
        body.Children.Add(list);

        var summary=new TextBlock{Margin=new Thickness(0,8,0,8),FontSize=13};
        summary.SetResourceReference(TextBlock.ForegroundProperty,"Accent");
        body.Children.Add(summary);

        var bar=new StackPanel{Orientation=Orientation.Horizontal,Margin=new Thickness(-6,0,0,0)};
        var stripJunk=new Button{Content="Strip logs & temp",Padding=new Thickness(10,5,10,5)};
        var stripShown=new Button{Content="Strip shown",Padding=new Thickness(10,5,10,5)};
        var includeShown=new Button{Content="Include shown",Padding=new Thickness(10,5,10,5)};
        var includeAll=new Button{Content="Include all",Padding=new Thickness(10,5,10,5)};
        foreach(var b in new[]{stripJunk,stripShown,includeShown,includeAll})bar.Children.Add(b);
        body.Children.Add(bar);

        List<StripRow> visible=rows;
        Action updateSummary=()=>{
            int inc=rows.Count(r=>r.Included);
            int str=rows.Count-inc;
            summary.Text=String.Format("{0:N0} files   ·   {1:N0} included, {2:N0} stripped{3}",
                rows.Count,inc,str,visible.Count==rows.Count?"":"   ·   showing "+visible.Count);
        };
        Action rebuild=()=>{
            string q=filter.Text.Trim();
            visible=q==""?rows:rows.Where(r=>r.Relative.IndexOf(q,StringComparison.OrdinalIgnoreCase)>=0).ToList();
            list.Items.Clear();
            foreach(var row in visible){
                var item=row;
                var cb=new CheckBox{
                    IsChecked=item.Included,
                    Content=item.Relative+(item.Junk?"  (log/temp)":""),
                    Margin=new Thickness(2,1,2,1)
                };
                cb.SetResourceReference(Control.ForegroundProperty,item.Junk?"Muted":"Ink");
                cb.Checked+=(s,e)=>{item.Included=true;updateSummary();};
                cb.Unchecked+=(s,e)=>{item.Included=false;updateSummary();};
                list.Items.Add(cb);
            }
            updateSummary();
        };
        filter.TextChanged+=(s,e)=>rebuild();
        clearFilter.Click+=(s,e)=>filter.Clear();
        stripJunk.Click+=(s,e)=>{foreach(var r in rows)if(r.Junk)r.Included=false;rebuild();};
        stripShown.Click+=(s,e)=>{foreach(var r in visible)r.Included=false;rebuild();};
        includeShown.Click+=(s,e)=>{foreach(var r in visible)r.Included=true;rebuild();};
        includeAll.Click+=(s,e)=>{foreach(var r in rows)r.Included=true;rebuild();};
        rebuild();

        if(!Dialog(heading,body,filter,680,()=>{
            if(!rows.Any(r=>r.Included))throw new InvalidDataException("Keep at least one file included in this mapping.");
        },owner))return false;
        excludes.Clear();
        excludes.AddRange(rows.Where(r=>!r.Included).Select(r=>r.Relative));
        return true;
    }

    static List<string> MappingFiles(Mapping m){
        Plan.Local(m.Source,false);
        var list=new List<string>();
        if(m.Inside!=null){
            var idx=new ArchiveIndex(m.Source);
            string prefix=m.Inside==""?"":m.Inside+"\\";
            foreach(var path in idx.Paths){
                if(!path.StartsWith(prefix,StringComparison.OrdinalIgnoreCase))continue;
                list.Add(path.Substring(prefix.Length));
            }
        }else if(Directory.Exists(m.Source)){
            foreach(var file in Plan.Walk(m.Source)){
                if(Workspace.IsTemplateFile(file))continue;
                list.Add(file.Substring(m.Source.Length+1));
            }
        }
        list.Sort(StringComparer.OrdinalIgnoreCase);
        return list;
    }

    void StripCurrentMapping(){
        var m=maps.SelectedItem as Mapping;
        if(m==null||!m.Folder)throw new InvalidOperationException("Select a folder mapping to strip individual files from it.");
        var all=MappingFiles(m);
        if(m.Excludes==null)m.Excludes=new List<string>();
        if(!StripFilesDialog("Strip files   ·   "+m.ShortName,all,m.Excludes))return;
        ShowMaps();Changed();
        Message(m.Excludes.Count==0?"All files included in "+m.ShortName+".":
            "Stripped "+m.Excludes.Count+" file(s) from "+m.ShortName+". Validate to verify destinations.");
    }

    void StripSelectedDestination(){
        if(plan==null||preview.Visibility!=Visibility.Visible)throw new InvalidOperationException("Validate and open Destinations first.");
        var row=preview.SelectedItem as TreeViewItem;
        if(row==null)throw new InvalidOperationException("Select a file or folder in Destinations to strip.");
        var picked=Picked(row).ToList();
        if(picked.Count==0)throw new InvalidOperationException("Generated installer files cannot be stripped directly.");
        var targetChoice=Current??p.Choices[0];
        var scopeChoices=new HashSet<Choice>(plan.WithParents(Math.Max(0,Index)).Select(i=>p.Choices[i]));
        scopeChoices.Add(p.Choices[0]);
        int stripped=0;
        foreach(var item in picked){
            foreach(var ch in scopeChoices){
                var ownerMap=ch.Maps.FirstOrDefault(m=>m.Folder&&(
                    m.Inside!=null
                        ?(String.Equals(m.Source,item.Source,StringComparison.OrdinalIgnoreCase)&&item.Inside!=null&&
                          (m.Inside==""||item.Inside.StartsWith(m.Inside+"\\",StringComparison.OrdinalIgnoreCase)))
                        :(item.Inside==null&&item.Source!=null&&item.Source.StartsWith(m.Source+"\\",StringComparison.OrdinalIgnoreCase))));
                if(ownerMap==null){
                    var singleMap=ch.Maps.FirstOrDefault(m=>!m.Folder&&String.Equals(m.Source,item.Source,StringComparison.OrdinalIgnoreCase)&&
                        String.Equals(m.Inside??"",item.Inside??"",StringComparison.OrdinalIgnoreCase));
                    if(singleMap!=null){ch.Maps.Remove(singleMap);stripped++;break;}
                    continue;
                }
                string rel;
                if(ownerMap.Inside!=null){
                    string pfx=ownerMap.Inside==""?"":ownerMap.Inside+"\\";
                    rel=item.Inside.Substring(pfx.Length);
                }else{
                    rel=item.Source.Substring(ownerMap.Source.Length+1);
                }
                if(ownerMap.Excludes==null)ownerMap.Excludes=new List<string>();
                if(!ownerMap.IsExcluded(rel)){ownerMap.Excludes.Add(rel);stripped++;}
                break;
            }
        }
        if(stripped==0)throw new InvalidOperationException("Could not match the selected destination back to a folder mapping.");
        ShowMaps();Changed();
        Message("Stripped "+stripped+" file(s) from the project (original files untouched). Click Validate to refresh Destinations.");
    }

    public async Task DiscoverFolder(){
        using(var d=new System.Windows.Forms.FolderBrowserDialog{
            Description="Choose an unzipped mod folder, a staging folder, or a game Mods directory (e.g. ue4ss\\Mods, RuneSchema\\mods, RSDragonwilds).",
            ShowNewFolderButton=false
        }){
            if(d.ShowDialog()!=System.Windows.Forms.DialogResult.OK)return;
            await DiscoverPaths(new[]{d.SelectedPath},false);
        }
    }

    public async Task DiscoverPaths(string[] paths,bool fromDrop){
        try{
            busy=true;((UIElement)Window.Content).IsEnabled=false;
            Message("Scanning dropped items for RuneSchema, UE4SS and normal mods…");
            var found=await Task.Run(()=>ModDiscovery.ScanPaths(paths));
            busy=false;((UIElement)Window.Content).IsEnabled=true;
            if(found.Count==0){Message("No supported archives or mod folders found.",true);return;}
            // Pre-strip common logs/temp files for unzipped disk folders so tested installs start clean.
            bool anyDisk=found.Any(m=>m.Inside==null);
            if(anyDisk)foreach(var m in found)if(m.Inside==null)m.ApplyJunkStrip(true);
            BundleDialog(found,p.Choices.Any(c=>c.Maps.Count>0)||step==1);
        }catch(Exception ex){
            busy=false;((UIElement)Window.Content).IsEnabled=true;
            Error(ex);
        }
    }

    void BundleDialog(List<DiscoveredMod> discovered,bool defaultAppend){
        var rows=new ObservableCollection<DiscoveredMod>(discovered);
        var body=new StackPanel();
        body.Children.Add(new TextBlock{FontSize=18,FontWeight=FontWeights.SemiBold,Text="Discover & bundle mods"});
        body.Children.Add(new TextBlock{
            Text="Review detected RuneSchema, UE4SS and normal mods. Uncheck items to skip, change types if needed, or click Strip files… to remove test logs and extra files before adding.",
            TextWrapping=TextWrapping.Wrap,Margin=new Thickness(0,5,0,10)
        });

        var grid=new DataGrid{
            Height=230,RowHeight=34,ItemsSource=rows,CanUserAddRows=false,CanUserDeleteRows=false,
            AutoGenerateColumns=false,SelectionMode=DataGridSelectionMode.Single
        };
        grid.Columns.Add(new DataGridCheckBoxColumn{Header="Use",Binding=new Binding("Selected"){UpdateSourceTrigger=UpdateSourceTrigger.PropertyChanged},Width=48});
        grid.Columns.Add(new DataGridTextColumn{Header="Mod name",Binding=new Binding("Name"){UpdateSourceTrigger=UpdateSourceTrigger.PropertyChanged},Width=new DataGridLength(1.4,DataGridLengthUnitType.Star)});
        var presetCol=new DataGridComboBoxColumn{
            Header="Type",
            ItemsSource=new[]{new{Id=0,Label="RuneSchema"},new{Id=1,Label="UE4SS"},new{Id=2,Label="Traditional"}},
            SelectedValuePath="Id",DisplayMemberPath="Label",
            SelectedValueBinding=new Binding("Preset"){UpdateSourceTrigger=UpdateSourceTrigger.PropertyChanged},
            Width=112
        };
        grid.Columns.Add(presetCol);
        grid.Columns.Add(new DataGridTextColumn{Header="Runtime folder",Binding=new Binding("RuntimeFolder"){UpdateSourceTrigger=UpdateSourceTrigger.PropertyChanged},Width=new DataGridLength(1.1,DataGridLengthUnitType.Star)});
        grid.Columns.Add(new DataGridTextColumn{Header="Files",Binding=new Binding("FileCount"),Width=58,IsReadOnly=true});
        grid.Columns.Add(new DataGridTextColumn{Header="Size",Binding=new Binding("SizeText"),Width=78,IsReadOnly=true});
        grid.Columns.Add(new DataGridTextColumn{Header="Stripped",Binding=new Binding("StripSummary"),Width=84,IsReadOnly=true});
        grid.Columns.Add(new DataGridTextColumn{Header="Detected",Binding=new Binding("Reason"),Width=new DataGridLength(1.3,DataGridLengthUnitType.Star),IsReadOnly=true});
        body.Children.Add(grid);

        var tools=new DockPanel{Margin=new Thickness(0,8,0,10)};
        var stripBtn=new Button{Content="Strip files…",Padding=new Thickness(12,6,12,6)};
        var selAll=new Button{Content="Select all",Padding=new Thickness(10,6,10,6)};
        var selNone=new Button{Content="Select none",Padding=new Thickness(10,6,10,6)};
        var autoJunk=new CheckBox{
            Content="Auto-strip logs & temp files (.log, .tmp, .bak, logs\\, Thumbs.db)",
            IsChecked=rows.Any(m=>m.Inside==null),VerticalAlignment=VerticalAlignment.Center
        };
        autoJunk.SetResourceReference(Control.ForegroundProperty,"Ink");
        DockPanel.SetDock(stripBtn,Dock.Right);DockPanel.SetDock(selNone,Dock.Right);DockPanel.SetDock(selAll,Dock.Right);
        tools.Children.Add(stripBtn);tools.Children.Add(selNone);tools.Children.Add(selAll);tools.Children.Add(autoJunk);
        body.Children.Add(tools);

        autoJunk.Checked+=(s,e)=>{foreach(var m in rows)m.ApplyJunkStrip(true);grid.Items.Refresh();};
        autoJunk.Unchecked+=(s,e)=>{foreach(var m in rows)m.ApplyJunkStrip(false);grid.Items.Refresh();};
        selAll.Click+=(s,e)=>{foreach(var m in rows)m.Selected=true;grid.Items.Refresh();};
        selNone.Click+=(s,e)=>{foreach(var m in rows)m.Selected=false;grid.Items.Refresh();};
        stripBtn.Click+=(s,e)=>{
            grid.CommitEdit(DataGridEditingUnit.Cell,true);grid.CommitEdit(DataGridEditingUnit.Row,true);
            var target=grid.SelectedItem as DiscoveredMod??rows.FirstOrDefault();
            if(target==null)return;
            try{
                var files=target.ListRelativeFiles();
                if(StripFilesDialog("Strip files   ·   "+target.Name,files,target.Excludes,Window.GetWindow(body)))
                    grid.Items.Refresh();
            }catch(Exception ex){ShowPrompt(Window.GetWindow(body),ex.Message,"Strip files");}
        };

        var optsGrid=new Grid{Margin=new Thickness(0,4,0,0)};
        optsGrid.ColumnDefinitions.Add(new ColumnDefinition{Width=new GridLength(1,GridUnitType.Star)});
        optsGrid.ColumnDefinitions.Add(new ColumnDefinition{Width=new GridLength(1,GridUnitType.Star)});
        optsGrid.ColumnDefinitions.Add(new ColumnDefinition{Width=new GridLength(1,GridUnitType.Star)});

        var targetProject=new ComboBox{Margin=new Thickness(0,0,10,0)};
        targetProject.Items.Add("Start a new project");
        targetProject.Items.Add("Add to current project");
        bool hasExisting=p.Choices.Any(c=>c.Maps.Count>0);
        targetProject.SelectedIndex=defaultAppend&&hasExisting?1:0;

        var layoutMode=new ComboBox{Margin=new Thickness(0,0,10,0)};
        layoutMode.Items.Add("Optional choices (any number)");
        layoutMode.Items.Add("Required choices (all required)");
        layoutMode.Items.Add("Exclusive choices (exactly one)");
        layoutMode.Items.Add("Always installed (shared)");
        layoutMode.SelectedIndex=rows.Count(r=>r.Selected)==1&&!(defaultAppend&&hasExisting)?3:0;

        var pageTitle=new TextBox{Text="Included mods"};
        layoutMode.SelectionChanged+=(s,e)=>pageTitle.IsEnabled=layoutMode.SelectedIndex!=3;
        pageTitle.IsEnabled=layoutMode.SelectedIndex!=3;

        Action<int,string,Control> addOpt=(col,lbl,ctrl)=>{
            var sp=new StackPanel();
            sp.Children.Add(new Label{Content=lbl,Target=ctrl});
            sp.Children.Add(ctrl);
            Grid.SetColumn(sp,col);optsGrid.Children.Add(sp);
        };
        addOpt(0,"Destination project",targetProject);
        addOpt(1,"How to add mods",layoutMode);
        addOpt(2,"Page name (for choices)",pageTitle);
        body.Children.Add(optsGrid);

        if(rows.Count>0)grid.SelectedIndex=0;

        if(!Dialog("Discover & bundle mods",body,grid,860,()=>{
            grid.CommitEdit(DataGridEditingUnit.Cell,true);grid.CommitEdit(DataGridEditingUnit.Row,true);
            var picked=rows.Where(r=>r.Selected).ToList();
            if(picked.Count==0)throw new InvalidDataException("Select at least one mod to include.");
            if(layoutMode.SelectedIndex!=3&&String.IsNullOrWhiteSpace(pageTitle.Text))
                throw new InvalidDataException("Enter a page name for the bundled mod choices.");
            if(layoutMode.SelectedIndex==3&&picked.Count>1&&picked.Any(x=>x.Preset!=2)&&
               picked.Select(x=>x.RuntimeFolder).Distinct(StringComparer.OrdinalIgnoreCase).Count()>1)
                throw new InvalidDataException("Multiple Dragonwilds mods with different runtime folders need to be added as choices (choose 'Required choices' to install all of them).");
        }))return;

        var selected=rows.Where(r=>r.Selected).ToList();
        bool append=targetProject.SelectedIndex==1;
        if(!append&&dirty&&!Confirm("Replace the current project and unsaved edits with the selected mods?"))return;
        ApplyDiscoveredMods(selected,append,layoutMode.SelectedIndex,pageTitle.Text.Trim());
    }

    public void ApplyDiscoveredMods(List<DiscoveredMod> selected,bool append,int layoutIndex,string pageName){
        Read();
        if(!append){
            int bestPreset=selected.Any(m=>m.Preset==1)?1:selected.Any(m=>m.Preset==0)?0:2;
            if(selected.All(m=>m.Preset==0))bestPreset=0;
            var first=selected[0];
            var fresh=new Project{
                Library=first.SourcePath,
                Preset=bestPreset,
                Root=Project.Roots[bestPreset],
                Name=selected.Count==1?first.Name:(first.Name+" Bundle"),
                Mod=bestPreset==2?"":first.RuntimeFolder,
                Author=String.Join("; ",selected.Select(m=>m.Author).Where(a=>!String.IsNullOrWhiteSpace(a)).Distinct(StringComparer.OrdinalIgnoreCase)),
                Version=String.IsNullOrWhiteSpace(first.Version)?"1.0":first.Version,
                Description=selected.Count==1?first.Description:"",
                Website=selected.Count==1?first.Website:"",
                CurseForgeId=selected.Count==1?first.CurseForgeId:0,
                UsePakLoader=selected.Any(m=>m.UsePakLoader)
            };
            fresh.Recommendation=selected.Count==1?
                "Discovered "+first.PresetLabel+"   ·   "+first.Reason+"   ·   Review files before export.":
                "Bundled "+selected.Count+" mods   ·   Review choices and stripped files in Files & choices.";
            Start(new Workspace{Downloads={fresh}},null);
            if(p.Dragon&&p.UsePakLoader)SyncSettingsMenuRequirement();
        }else if(!p.Dragon&&selected.Any(m=>m.Preset!=2)&&!p.Choices.Any(c=>c.Maps.Count>0)){
            // Upgrade an empty Traditional project to Dragonwilds automatically.
            int bestPreset=selected.Any(m=>m.Preset==1)?1:0;
            p.Preset=bestPreset;p.Root=Project.Roots[bestPreset];
            if(String.IsNullOrWhiteSpace(p.Mod))p.Mod=selected.First(m=>m.Preset!=2).RuntimeFolder;
            if(String.IsNullOrWhiteSpace(p.Name))p.Name=selected[0].Name;
        }

        if(p.Dragon&&String.IsNullOrWhiteSpace(p.Mod)){
            var dm=selected.FirstOrDefault(m=>m.Preset!=2)??selected[0];
            p.Mod=dm.RuntimeFolder;
        }

        // Merge requirements from discovered mod.json files.
        foreach(var mod in selected){
            foreach(var req in mod.Requirements){
                if(!p.Requirements.Any(r=>String.Equals(r.Name,req.Name,StringComparison.OrdinalIgnoreCase)))
                    p.Requirements.Add(req.Copy());
            }
        }

        object focusTarget=p.Choices[0];
        if(layoutIndex==3){
            // Always installed
            foreach(var mod in selected){
                foreach(var map in mod.BuildMappings())p.Choices[0].Maps.Add(map);
            }
        }else{
            string mode=layoutIndex==1?"SelectAll":layoutIndex==2?"SelectExactlyOne":"SelectAny";
            var page=p.Pages.FirstOrDefault(pg=>String.Equals(pg.Name,pageName,StringComparison.OrdinalIgnoreCase));
            if(page==null){
                page=new InstallPage{Name=pageName};
                p.Pages.Add(page);
            }
            var group=page.Groups.FirstOrDefault(g=>String.Equals(g.Name,pageName,StringComparison.OrdinalIgnoreCase)&&g.Mode==mode);
            if(group==null){
                string gName=pageName;
                for(int i=2;page.Groups.Any(g=>String.Equals(g.Name,gName,StringComparison.OrdinalIgnoreCase));i++)gName=pageName+" "+i;
                group=new OptionGroup{Name=gName,Mode=mode};
                page.Groups.Add(group);
            }
            foreach(var mod in selected){
                string baseLabel=String.IsNullOrWhiteSpace(mod.Name)?mod.RuntimeFolder:mod.Name;
                string cName=baseLabel;
                for(int i=2;p.Options(group).Any(c=>String.Equals(c.Name,cName,StringComparison.OrdinalIgnoreCase));i++)cName=baseLabel+" ("+i+")";
                var choice=new Choice{
                    Name=cName,
                    Group=group.Id,
                    Description=mod.Description??"",
                    Kind=mode=="SelectAll"?"Required":"Optional"
                };
                if(p.Dragon){
                    choice.TargetPreset=mod.Preset==p.Preset?-1:mod.Preset;
                    if(mod.Preset!=2&&!String.Equals(mod.RuntimeFolder,p.Mod,StringComparison.OrdinalIgnoreCase))
                        choice.Folder=mod.RuntimeFolder;
                }
                foreach(var map in mod.BuildMappings())choice.Maps.Add(map);
                p.Choices.Add(choice);
                focusTarget=choice;
            }
        }
        p.Library=selected[0].SourcePath;
        Display(p);
        Refresh(focusTarget);
        Changed();
        if(selected.Count>1||append)Step(1);
        Message("Bundled "+selected.Count+" mod"+(selected.Count==1?"":"s")+". Review mappings, strip any unwanted files, then Validate.");
    }
}
