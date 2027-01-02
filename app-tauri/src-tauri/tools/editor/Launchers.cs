using System;
using System.Collections.Generic;
using System.Collections.ObjectModel;
using System.IO;
using System.Linq;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Data;
using System.Xml;
using System.Xml.Linq;
using Microsoft.Win32;

// Launcher plugins are data. Only names, relative install paths and help text cross this boundary.
public sealed class LauncherRoute {
    public string Name {get;set;}
    public string Destination {get;set;}
    public string Instructions {get;set;}
    public LauncherRoute Copy(){return (LauncherRoute)MemberwiseClone();}
    public static void Validate(IList<LauncherRoute> rows){
        if(rows.Count<2||rows.Count>16)throw new InvalidDataException("Use 2 to 16 launchers, or clear all rows to disable launcher selection.");
        var names=new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach(var row in rows){
            row.Name=(row.Name??"").Trim();
            if(row.Name.Length==0||row.Name.Length>64||!names.Add(row.Name))
                throw new InvalidDataException("Give each launcher a unique name of up to 64 characters.");
            row.Destination=Plan.Safe(row.Destination??"",true);
            row.Instructions=(row.Instructions??"").Trim();
            if(row.Instructions.Length>1024||row.Destination.Length>512)throw new InvalidDataException("Limit destinations to 512 characters and instructions to 1024.");
            XmlConvert.VerifyXmlChars(row.Name);
            XmlConvert.VerifyXmlChars(row.Instructions);
        }
    }
    public static List<LauncherRoute> Read(string path){
        using(var file=File.OpenRead(path))return ReadProfile(file);
    }
    public static List<LauncherRoute> ReadProfile(Stream file){
        XElement xml;
        using(var reader=XmlReader.Create(file,new XmlReaderSettings{DtdProcessing=DtdProcessing.Prohibit,XmlResolver=null,MaxCharactersInDocument=131072}))
            xml=XDocument.Load(reader).Root;
        if(xml.Name!="launchers"||(string)xml.Attribute("version")!="1"||
           xml.Elements().Any(x=>x.Name!="launcher"||x.HasElements||x.Attribute("destination")==null||
                x.Attributes().Any(a=>a.Name!="name"&&a.Name!="destination")))
            throw new InvalidDataException("Choose a version 1 FOMOD Builder launcher profile.");
        var rows=xml.Elements().Select(x=>new LauncherRoute{Name=(string)x.Attribute("name"),Destination=(string)x.Attribute("destination"),Instructions=x.Value}).ToList();
        Validate(rows);
        return rows;
    }
    public static void Write(string path,IList<LauncherRoute> rows){
        Validate(rows);
        new XElement("launchers",new XAttribute("version",1),rows.Select(r=>new XElement("launcher",
            new XAttribute("name",r.Name),new XAttribute("destination",r.Destination),r.Instructions))).Save(path);
    }
}

public partial class Project {
    public string LauncherPicture="";
    public List<LauncherRoute> Launchers=new List<LauncherRoute>();
    public bool HasLaunchers {get{return !Dragon&&Launchers.Count>0;}}
    public int RouteCount {get{return Dragon?5:HasLaunchers?Launchers.Count:1;}}
}

public partial class Plan {
    static XElement LauncherStep(Project project){
        return Step("Choose your launcher",null,project.Launchers.Select((r,i)=>{
            var option=Plugin(r.Name,r.Instructions,"builderLauncher",i.ToString());
            option.Element("conditionFlags").Add(new XElement("flag",new XAttribute("name","builderRoot"),r.Destination==""?".":r.Destination));
            if(!String.IsNullOrEmpty(project.LauncherPicture))AttachPicture(option,project.LauncherPicture,-1);
            return option;
        }).ToArray());
    }
}

#if !SYNC_HEADLESS
public partial class Editor {
    void LauncherDialog(){
        var rows=new ObservableCollection<LauncherRoute>(p.Launchers.Select(x=>x.Copy()));
        var body=new StackPanel();
        body.Children.Add(new TextBlock{FontSize=18,FontWeight=FontWeights.SemiBold,Text="Which launcher do you use?"});
        body.Children.Add(new TextBlock{TextWrapping=TextWrapping.Wrap,Margin=new Thickness(0,6,0,12),
            Text="Add a single-choice page before your custom pages. Double-click a cell to edit it. Each path replaces the base folder and is relative to the mod manager’s install root. Leave it blank to use the root."});
        var grid=new DataGrid{Height=216,RowHeight=36,ItemsSource=rows,CanUserAddRows=false,CanUserDeleteRows=false,
            SelectionMode=DataGridSelectionMode.Single,AutoGenerateColumns=false};
        foreach(string field in new[]{"Name","Destination","Instructions"})
            grid.Columns.Add(new DataGridTextColumn{Header=field=="Name"?"Launcher":field=="Destination"?"Relative folder":"Instructions for players",
                Binding=new Binding(field){UpdateSourceTrigger=UpdateSourceTrigger.PropertyChanged},
                Width=new DataGridLength(field=="Name"?1:2,DataGridLengthUnitType.Star)});
        body.Children.Add(grid);
        Action finish=()=>{grid.CommitEdit(DataGridEditingUnit.Cell,true);grid.CommitEdit(DataGridEditingUnit.Row,true);};
        var bar=new WrapPanel{Orientation=Orientation.Horizontal,Margin=new Thickness(-6,10,0,12)};
        body.Children.Add(bar);
        Action<string,Action> button=(caption,action)=>{
            var b=new Button{Content=caption};
            b.Click+=(s,e)=>{try{finish();action();}catch(Exception ex){ShowPrompt(Window.GetWindow(body),ex.Message,"Launcher profiles");}};
            bar.Children.Add(b);
        };
        button("+ Launcher",()=>{
            var row=new LauncherRoute();rows.Add(row);grid.SelectedItem=row;
            grid.CurrentCell=new DataGridCellInfo(row,grid.Columns[0]);grid.ScrollIntoView(row);grid.Focus();grid.BeginEdit();
        });
        button("Remove",()=>{if(grid.SelectedIndex>=0)rows.RemoveAt(grid.SelectedIndex);});
        button("Clear all",()=>rows.Clear());
        button("Example",()=>{
            using(var stream=typeof(LauncherRoute).Assembly.GetManifestResourceStream("Stores.launcher.xml")){
                var loaded=LauncherRoute.ReadProfile(stream);
                rows.Clear();foreach(var r in loaded)rows.Add(r);
            }
        });
        button("Load profile…",()=>{
            var open=new OpenFileDialog{Filter="Launcher profile|*.launcher.xml|XML|*.xml"};
            if(open.ShowDialog(Window.GetWindow(body))!=true)return;
            var loaded=LauncherRoute.Read(open.FileName);
            rows.Clear();foreach(var r in loaded)rows.Add(r);
        });
        button("Save profile…",()=>{
            LauncherRoute.Validate(rows);
            var save=new SaveFileDialog{Filter="Launcher profile|*.launcher.xml",FileName="Custom.launcher.xml",OverwritePrompt=true};
            if(save.ShowDialog(Window.GetWindow(body))==true)LauncherRoute.Write(save.FileName,rows);
        });
        body.Children.Add(new TextBlock{TextWrapping=TextWrapping.Wrap,Text=p.Dragon?
            "Applying a profile switches this download to Traditional placement and removes the built-in Dragonwilds pages and runtime rules.":
            "Clear all rows and apply to return to a single base folder. Profiles are copied into your project."});
        var art=new TextBox{Text=p.LauncherPicture};
        body.Children.Add(Picture(art,"Launcher page picture"));
        if(rows.Count==0)foreach(string name in new[]{"Steam","GOG","Epic Games"})
            rows.Add(new LauncherRoute{Name=name,Destination="",Instructions="Choose this for the "+name+" edition."});
        if(!Dialog("Launcher plugins",body,grid,810,()=>{finish();if(rows.Count>0)LauncherRoute.Validate(rows);}))return;
        if(p.Dragon&&rows.Count==0)return;
        Read();
        if(p.Dragon){
            if(!Confirm("Switch to Traditional placement for "+p.Part+"? Check relative destinations before exporting."))return;
            loading=true;p.Preset=2;p.UsePakLoader=false;p.Root=root.Text="";preset.SelectedIndex=2;loading=false;
            SyncSettingsMenuRequirement();
        }
        p.Launchers=rows.ToList();
        p.LauncherPicture=rows.Count==0?"":art.Text;
        Placement();Refresh(step==1&&p.HasLaunchers?(object)p.Launchers:p.Choices[0]);Changed();
    }
}
#endif
