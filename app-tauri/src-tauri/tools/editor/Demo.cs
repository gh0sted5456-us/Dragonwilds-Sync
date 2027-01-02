using System;
using System.IO;
using System.Collections.Generic;
using System.Linq;
using System.Xml.Linq;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using System.Threading.Tasks;

// Interpret the subset of FOMOD 5.0 emitted by Plan, including the platform chooser.
public class Simulation {
    public readonly XElement Xml;
    readonly Plan plan;
    readonly Dictionary<string,string> flags=new Dictionary<string,string>();
    readonly Dictionary<string,string> states=new Dictionary<string,string>(StringComparer.OrdinalIgnoreCase);
    public IEnumerable<string> Plugins {get{return states.Keys.OrderBy(n=>n);}}
    public string State(string file){return states[file];}
    public void SetState(string file,string state){
        if(!states.ContainsKey(file)||!PluginCheck.States.Contains(state))throw new ArgumentException("Unknown plugin or state.");
        states[file]=state;Evaluate();
    }
    public string Blocked {
        get{
            var missing=Xml.Elements("moduleDependencies").Elements("fileDependency").FirstOrDefault(x=>!Detected(x));
            return missing==null?"":"Activate "+(string)missing.Attribute("file")+" to continue.";
        }
    }
    bool Detected(XElement x){return states[(string)x.Attribute("file")]==(string)x.Attribute("state");}
    readonly HashSet<XElement> initialized=new HashSet<XElement>();
    readonly HashSet<XElement> chosen=new HashSet<XElement>();
    readonly Dictionary<string,Rule> rules;
    public List<XElement> Pages=new List<XElement>();
    public List<string> Paths {get{return InstalledPaths().ToList();}}
    public Simulation(Plan source){
        plan=source;Xml=plan.Config();
        foreach(var x in Xml.Descendants("fileDependency"))states[(string)x.Attribute("file")]="Missing";
        foreach(var x in Xml.Elements("moduleDependencies").Elements("fileDependency"))states[(string)x.Attribute("file")]="Active";
        rules=source.Rules.ToDictionary(r=>r.Source,StringComparer.OrdinalIgnoreCase);
        Evaluate();
    }
    bool Matches(XElement dependencies){
        if(dependencies==null)return true;
        Func<XElement,bool> flag=d=>{
            string val;
            return flags.TryGetValue((string)d.Attribute("flag"),out val)&&val==(string)d.Attribute("value");
        };
        var checks=dependencies.Elements("flagDependency").Select(flag)
            .Concat(dependencies.Elements("fileDependency").Select(Detected))
            .Concat(dependencies.Elements("dependencies").Select(Matches));
        return (string)dependencies.Attribute("operator")=="Or"?checks.Any(x=>x):checks.All(x=>x);
    }
    public bool Available(XElement option){
        if(TypeName(option)=="NotUsable")return false;
        var group=option.Ancestors("group").Single();
        if((Mode(group)=="SelectExactlyOne"||Mode(group)=="SelectAtMostOne")&&group.Descendants("plugin").Any(x=>x!=option&&TypeName(x)=="Required"))return false;
        return true;
    }
    public string TypeName(XElement option){
        var type=option.Element("typeDescriptor");
        var dep=type.Element("dependencyType");
        if(dep==null)return (string)type.Element("type").Attribute("name");
        var hit=dep.Descendants("pattern").FirstOrDefault(x=>Matches(x.Element("dependencies")));
        return (string)(hit==null?dep.Element("defaultType"):hit.Element("type")).Attribute("name");
    }
    public string DetectionHint(XElement option){
        var conditions=option.Descendants("fileDependency").ToArray();
        if(conditions.Length==0)return "";
        var fail=conditions.FirstOrDefault(x=>!Detected(x));
        if(fail==null)return Available(option)?"Compatibility patch  ·  Checks passed":"Requires an earlier selection";
        var name=(string)fail.Attribute("file");
        return name+" is "+State(name).ToLowerInvariant()+"  ·  Needs "+((string)fail.Attribute("state")).ToLowerInvariant();
    }
    public bool Locked(XElement option){return Mode(option.Ancestors("group").Single())=="SelectAll"||TypeName(option)=="Required";}
    public void Reset(){initialized.Clear();chosen.Clear();Evaluate();}
    public bool Checked(XElement option){return chosen.Contains(option);}
    public static string Mode(XElement g){return (string)g.Attribute("type");}
    public string Problem(XElement step){
        if(Blocked!="")return Blocked;
        foreach(var group in step.Descendants("group")){
            string mode=Mode(group);
            if((mode=="SelectExactlyOne"||mode=="SelectAtLeastOne")&&!group.Descendants("plugin").Any(Checked))
                return "Choose "+(mode=="SelectExactlyOne"?"one":"at least one")+" in "+group.Attribute("name").Value+".";
        }
        return "";
    }
    public void Choose(XElement option,bool on){
        if(!Pages.Contains(option.Ancestors("installStep").Single())||!Available(option))return;
        var group=option.Ancestors("group").Single();
        string mode=Mode(group);
        if(Locked(option))return;
        if(on&&(mode=="SelectExactlyOne"||mode=="SelectAtMostOne"))
            foreach(var sibling in group.Descendants("plugin"))chosen.Remove(sibling);
        if(on)chosen.Add(option);else chosen.Remove(option);
        Evaluate();
    }
    void Evaluate(){
        flags.Clear();Pages.Clear();
        foreach(var step in Xml.Descendants("installStep")){
            bool visible=Matches(step.Element("visible"));
            if(visible)Pages.Add(step);
            foreach(var option in step.Descendants("plugin")){
                if(!visible||!Available(option)){chosen.Remove(option);initialized.Remove(option);continue;}
                if(Locked(option)||(initialized.Add(option)&&TypeName(option)=="Recommended"))chosen.Add(option);
                if(chosen.Contains(option))foreach(var f in option.Descendants("flag"))flags[(string)f.Attribute("name")]=f.Value;
            }
        }
    }
    IEnumerable<string> InstalledPaths(){
        if(Blocked!="")yield break;
        var sets=Xml.Elements("requiredInstallFiles").Concat(Xml.Elements("conditionalFileInstalls").Descendants("pattern")
            .Where(x=>Matches(x.Element("dependencies"))).Elements("files"));
        foreach(var file in sets.Elements()){
            var rule=rules[file.Attribute("source").Value];
            var dest=file.Attribute("destination").Value;
            foreach(var item in rule.Items)yield return item.Relative==""?dest:Path.Combine(dest,item.Relative);
        }
    }
    public System.Windows.Media.Imaging.BitmapSource Picture(string path){
        var embedded=plan.Items.FirstOrDefault(i=>i.ZipName==path&&i.Source==null);
        return embedded!=null?Nexus.Decode(embedded.Data):Plan.Thumbnail(Image(path));
    }
    public string Image(string path){
        var entry=plan.Items.FirstOrDefault(i=>i.ZipName==path);
        return entry==null?null:entry.Source+(entry.Entry==null?"":"|"+entry.Entry);
    }
}

public partial class Editor {
    public static Project Example(string folder){
        Plan.Local(folder,true);
        Directory.CreateDirectory(folder);
        var value=new Project{Library=folder,Preset=2,Root="",Name="Valley Lights",Author="River Studio; Ash Vale",Version="1.0"};
        Action<Choice,string,string> map=(choice,file,destination)=>{
            var source=Path.Combine(folder,file+".txt");
            Plan.Local(source,true);
            string text="FOMOD Builder sample / "+file;
            if(!File.Exists(source)){
                using(var writer=new StreamWriter(new FileStream(source,FileMode.CreateNew)))writer.Write(text);
            }
            if(new FileInfo(source).Length>512||File.ReadAllText(source)!=text)
                throw new IOException("Example file has been modified. Preserving "+source);
            choice.Maps.Add(new Mapping{Source=source,Destination=destination});
        };
        map(value.Choices[0],"core",@"Valley\Core\Readme.txt");
        var sky=new OptionGroup{Name="Lighting"};
        var add=new OptionGroup{Name="Extra mods",Mode="SelectAny"};
        var colors=new OptionGroup{Name="Lantern colors",Mode="SelectAtLeastOne"};
        var patches=new OptionGroup{Name="Compatibility patches",Mode="SelectAny"};
        value.Pages.Add(new InstallPage{Name="Choose your mods",Groups={sky,add}});
        Func<OptionGroup,string,string,string,Choice> make=(group,name,desc,path)=>{
            var c=new Choice{Name=name,Group=group.Id,Description=desc};
            map(c,name,@"Valley\"+path+".txt");value.Choices.Add(c);return c;
        };
        make(sky,"Soft daylight","Warm ambient light for the valley.",@"Lighting\Preset");
        var night=make(sky,"Moonlight","Unlocks the night sky patch on the last page.",@"Lighting\Preset");
        var lights=make(add,"Lanterns","Adds a page where you can mix lantern colors.",@"Lanterns\Base");
        var water=make(add,"Water reflections","Unlocks the reflections patch.",@"Water\Reflections");
        value.Pages.Add(new InstallPage{Name="Customize lanterns",Requires=lights.Id,Groups={colors}});
        make(colors,"Amber","Golden light for paths.",@"Lanterns\Amber");
        make(colors,"Jade","Green light for gardens.",@"Lanterns\Jade");
        value.Pages.Add(new InstallPage{Name="Finishing touches",Groups={patches}});
        var skyPatch=make(patches,"Night sky","Matches the sky to the moonlight preset.",@"Patches\Sky");
        skyPatch.Requires=night.Id;skyPatch.Note="Skip this if another mod already replaces the night sky.";
        var patch=make(patches,"Reflected lights","Extends lighting to nearby water.",@"Patches\Water");
        patch.Requires=water.Id;patch.Kind="Recommended";
        patch.Checks.Add(new PluginCheck{File="ClearWater.esp"});
        patch.Note="Use this patch with Clear Water to prevent the shoreline from glowing twice.";
        make(patches,"Reduced bloom","Softens bright highlights.",@"Patches\Bloom");
        foreach(var choice in value.Choices.Skip(1))choice.Picture=SampleArt(folder,choice.Name);
        return value;
    }
    static string SampleArt(string folder,string name){
        var file=Path.Combine(folder,name+".png");
        Plan.Local(file,true);
        if(File.Exists(file))return file;
        bool day=name=="Soft daylight"||name=="Reduced bloom";
        bool lamps=name=="Amber"||name=="Jade"||name=="Lanterns"||name=="Reflected lights";
        var v=new DrawingVisual();
        Func<string,Color> color=h=>(Color)ColorConverter.ConvertFromString("#"+h);
        Func<string,Brush> fill=h=>new SolidColorBrush(color(h));
        Func<string,string,Brush> gradient=(a,b)=>new LinearGradientBrush(color(a),color(b),90);
        var rand=new Random(24);
        using(var g=v.RenderOpen()){
            g.DrawRectangle(day?gradient("7ECDE1","FFE1A5"):gradient("102242","6578A7"),null,new Rect(0,0,720,295));
            if(!day)for(int i=0;i<132;i++){
                double dot=rand.NextDouble()*1.8;
                g.DrawEllipse(fill("BEDDF5"),null,new Point(rand.Next(720),rand.Next(198)),dot,dot);
            }
            g.DrawEllipse(fill(day?"FFF7D7":"DBF5FF"),null,new Point(488,90),41,41);
            Action<string,string> shape=(h,points)=>g.DrawGeometry(fill(h),null,Geometry.Parse(points));
            shape(day?"86B2B7":"3B527C","M0 119L122 208 240 144 348 235 518 136 665 220 720 150V300H0Z");
            shape(day?"527E88":"233959","M0 167L123 133 206 196 245 191 363 258 610 164 720 213V300H0Z");
            g.DrawRectangle(day?gradient("9BD1CC","4B95AB"):gradient("638DB2","13324D"),null,new Rect(0,273,720,147));
            for(int i=0;i<95;i++){
                int x=rand.Next(355,562);int y=rand.Next(276,420);
                g.DrawRectangle(fill(day?"D5E6C9":"8CBBCE"),null,new Rect(x,y,rand.Next(2,29),1.5));
            }
            var pine=fill(day?"184952":"10243A");
            for(int i=0;i<120;i++){
                double x=rand.Next(720),edge=Math.Abs(x-360)/360;
                if(edge<0.35)continue;
                double y=278+80*edge, size=(55+rand.Next(170))*edge*edge+32;
                for(int j=0;j<4;j++){
                    g.PushTransform(new TranslateTransform(x,y-size+size*j*.19));
                    g.PushTransform(new ScaleTransform(size*(.56+.17*j),size));
                    g.DrawGeometry(pine,null,Geometry.Parse("M0 0 L-0.17 0.45 H0.17Z"));
                    g.Pop();g.Pop();
                }
            }
            shape(day?"153E43":"091B2A","M0 290L189 312 385 373 464 420H0Z M720 280L635 290 546 328 720 318Z");
            if(lamps)foreach(int x in new[]{147,246,564}){
                double y=x==564?195:150;
                g.DrawRectangle(pine,null,new Rect(x-4,y,8,172));
                var glow=color(name=="Jade"?"88FBD7":"FFB452");
                g.DrawEllipse(new RadialGradientBrush(glow,Color.FromArgb(0,glow.R,glow.G,glow.B)),null,new Point(x,y),88,88);
                g.DrawRoundedRectangle(fill("FFF8CA"),null,new Rect(x-11,y-17,22,34),5,5);
                g.DrawRectangle(pine,null,new Rect(x-16,y-21,32,6));
            }
        }
        var bitmap=new System.Windows.Media.Imaging.RenderTargetBitmap(720,420,96,96,PixelFormats.Pbgra32);
        bitmap.Render(v);
        var png=new System.Windows.Media.Imaging.PngBitmapEncoder();
        png.Frames.Add(System.Windows.Media.Imaging.BitmapFrame.Create(bitmap));
        using(var output=new FileStream(file,FileMode.CreateNew))png.Save(output);
        return file;
    }
#if !SYNC_HEADLESS
    async Task Live(bool example){
        try{
            if(example){
                if(dirty&&!Confirm("Replace unsaved edits with the sample project?"))return;
                string sampleDir;
                try{sampleDir=AppData.EnsureDir(AppData.ExampleDir());}
                catch(Exception){sampleDir=Path.Combine(Path.GetTempPath(),"FOMOD Builder Example");}
                Load(Example(sampleDir));
            }
            await Build(false);
            if(plan!=null)new Demo(Window,plan).Show();
        }catch(Exception ex){Error(ex);}
    }
    class Demo {
        public Window Dialog;
        readonly Simulation sim;
        readonly Plan source;
        readonly StackPanel body=new StackPanel();
        readonly StackPanel details=new StackPanel();
        readonly Image art=new Image{Stretch=Stretch.Uniform,MaxHeight=295,Margin=new Thickness(0,0,0,14)};
        readonly ScrollViewer info=new ScrollViewer{VerticalScrollBarVisibility=ScrollBarVisibility.Auto};
        readonly TextBlock tip=new TextBlock{TextWrapping=TextWrapping.Wrap,FontSize=14};
        readonly Border tipBox=new Border{CornerRadius=new CornerRadius(6),Padding=new Thickness(11,8,11,8),Margin=new Thickness(0,0,0,10)};
        readonly TextBlock caption=new TextBlock{TextWrapping=TextWrapping.Wrap,FontSize=15,LineHeight=22};
        readonly TextBlock heading=new TextBlock(),count=new TextBlock(),message=new TextBlock(),progress=new TextBlock();
        readonly Button back=new Button{Content="Back"},next=new Button(),restart=new Button{Content="Restart"};
        readonly ScrollViewer scroll=new ScrollViewer();
        int position;
        Brush Paint(string key){return (Brush)Dialog.Resources[key];}
        Border Card(UIElement child){
            return new Border{Child=child,Background=Paint("Card"),BorderBrush=Paint("Line"),BorderThickness=new Thickness(1),
                CornerRadius=new CornerRadius(10),Padding=new Thickness(18)};
        }
        public Demo(Window owner,Plan plan){
            sim=new Simulation(plan);source=plan;
            Dialog=new Window{Owner=owner,Title="Installer preview  •  "+plan.P.Name,Width=1000,Height=680,MinWidth=820,MinHeight=520,
                MaxHeight=SystemParameters.WorkArea.Height,MaxWidth=SystemParameters.WorkArea.Width,
                WindowStartupLocation=WindowStartupLocation.CenterOwner,Resources=owner.Resources,FontSize=14};
            Dialog.SourceInitialized+=(s,e)=>Frame(Dialog,"Canvas");
            Dialog.Foreground=Paint("Ink");Dialog.Background=Paint("Canvas");
            var frame=new DockPanel{Margin=new Thickness(22)};
            var head=new DockPanel{Margin=new Thickness(0,0,0,15)};
            var badge=new TextBlock{Text=plan.P.Author+"    /    v"+plan.P.Version,ToolTip=plan.P.Author+"    /    v"+plan.P.Version,
                MaxWidth=340,TextTrimming=TextTrimming.CharacterEllipsis,FontWeight=FontWeights.SemiBold,
                Foreground=Paint("Accent"),VerticalAlignment=VerticalAlignment.Center};
            DockPanel.SetDock(badge,Dock.Right);head.Children.Add(badge);
            head.Children.Add(new TextBlock{Text=plan.P.Name,FontSize=23,FontWeight=FontWeights.SemiBold,TextTrimming=TextTrimming.CharacterEllipsis});
            DockPanel.SetDock(head,Dock.Top);frame.Children.Add(head);
            PluginPanel(frame,head);
            var footer=new DockPanel{Margin=new Thickness(0,16,0,0)};
            next.Foreground=Paint("OnPrimary");next.Background=Paint("Primary");next.Padding=new Thickness(25,9,25,9);
            var cancel=new Button{Content="Cancel"};
            cancel.Click+=(s,e)=>Dialog.Close();
            restart.Content="Start over";
            foreach(var button in new[]{next,back,cancel,restart}){
                DockPanel.SetDock(button,Dock.Right);footer.Children.Add(button);
            }
            message.VerticalAlignment=VerticalAlignment.Center;message.TextWrapping=TextWrapping.Wrap;
            footer.Children.Add(message);DockPanel.SetDock(footer,Dock.Bottom);frame.Children.Add(footer);
            if(!String.IsNullOrEmpty(plan.P.Banner)){
                var banner=new Image{Source=Plan.Thumbnail(plan.P.Banner),MaxHeight=94,Stretch=Stretch.Uniform,Margin=new Thickness(0,0,0,12)};
                DockPanel.SetDock(banner,Dock.Top);frame.Children.Add(banner);
            }
            var cols=new Grid();
            cols.ColumnDefinitions.Add(new ColumnDefinition{Width=new GridLength(0.96,GridUnitType.Star)});
            cols.ColumnDefinitions.Add(new ColumnDefinition());
            var left=new DockPanel();
            progress.Foreground=Paint("Accent");progress.FontSize=13;progress.FontWeight=FontWeights.SemiBold;
            heading.FontSize=20;heading.FontWeight=FontWeights.SemiBold;heading.Margin=new Thickness(0,5,0,14);heading.TextWrapping=TextWrapping.Wrap;
            DockPanel.SetDock(progress,Dock.Top);left.Children.Add(progress);
            DockPanel.SetDock(heading,Dock.Top);left.Children.Add(heading);
            scroll.Content=body;scroll.VerticalScrollBarVisibility=ScrollBarVisibility.Auto;
            left.Children.Add(scroll);
            var a=Card(left);a.Margin=new Thickness(0,0,14,0);cols.Children.Add(a);
            count.FontWeight=FontWeights.SemiBold;count.FontSize=20;count.Margin=new Thickness(0,0,0,9);
            count.TextWrapping=TextWrapping.Wrap;
            caption.Foreground=Paint("Muted");
            tip.Foreground=Paint("Accent");tipBox.Background=Paint("Highlight");tipBox.Child=tip;
            details.Children.Add(art);details.Children.Add(count);details.Children.Add(tipBox);details.Children.Add(caption);
            info.Content=details;
            var b=Card(info);Grid.SetColumn(b,1);cols.Children.Add(b);
            frame.Children.Add(cols);Dialog.Content=frame;
            back.Click+=(s,e)=>{position--;Draw();};
            next.Click+=(s,e)=>{if(position==sim.Pages.Count)Dialog.Close();else{position++;Draw();}};
            restart.Click+=(s,e)=>{sim.Reset();
                position=0;Draw();};
            Draw();
        }
        void PluginPanel(DockPanel frame,DockPanel head){
            if(!sim.Plugins.Any())return;
            var button=new Button{Content="Test plugins",Padding=new Thickness(12,6,12,6),Margin=new Thickness(0,0,10,0)};
            DockPanel.SetDock(button,Dock.Right);head.Children.Insert(1,button);
            var panel=new StackPanel();
            Paragraph(panel,"Simulate the player’s plugins. These states affect only this preview.");
            var box=new ScrollViewer{Content=panel,VerticalScrollBarVisibility=ScrollBarVisibility.Auto,MaxHeight=125,
                Visibility=Visibility.Collapsed,Margin=new Thickness(0,0,0,10)};
            DockPanel.SetDock(box,Dock.Top);frame.Children.Add(box);
            button.Click+=(s,e)=>{
                box.Visibility=box.Visibility==Visibility.Visible?Visibility.Collapsed:Visibility.Visible;
                button.Content=box.Visibility==Visibility.Visible?"Hide plugin tests":"Test plugins";
            };
            foreach(var file in sim.Plugins){
                var row=new DockPanel{Margin=new Thickness(0,2,0,4)};
                var state=new ComboBox{ItemsSource=PluginCheck.States,SelectedItem=sim.State(file),Width=145};
                System.Windows.Automation.AutomationProperties.SetName(state,file);
                DockPanel.SetDock(state,Dock.Right);row.Children.Add(state);
                bool hard=sim.Xml.Elements("moduleDependencies").Elements("fileDependency").Any(x=>
                    String.Equals((string)x.Attribute("file"),file,StringComparison.OrdinalIgnoreCase));
                row.Children.Add(new TextBlock{Text=file+(hard?"   ·   Required to install":"   ·   Patch check"),VerticalAlignment=VerticalAlignment.Center});
                state.SelectionChanged+=(s,e)=>{
                    var current=sim.Pages.ElementAtOrDefault(position);
                    sim.SetState(file,(string)state.SelectedItem);
                    position=current==null?sim.Pages.Count:Math.Max(0,sim.Pages.IndexOf(current));
                    for(int i=0;i<position;i++)if(sim.Problem(sim.Pages[i])!=""){position=i;break;}
                    Draw();
                };
                panel.Children.Add(row);
            }
        }
        public void Show(){Dialog.ShowDialog();}
        void Update(){
            string issue=position<sim.Pages.Count?sim.Problem(sim.Pages[position]):sim.Blocked;
            next.IsEnabled=issue=="";
            message.Text=issue!=""?issue:"Preview only   ·   No game files will be changed.";
            message.Foreground=Paint(issue==""?"Muted":"Accent");
            progress.Text=position==sim.Pages.Count?"REVIEW":"PAGE  "+(position+1)+"  /  "+sim.Pages.Count;
        }
        void Paragraph(Panel panel,string text){
            panel.Children.Add(new TextBlock{Text=text,Foreground=Paint("Muted"),TextWrapping=TextWrapping.Wrap,Margin=new Thickness(0,2,0,6),FontSize=13});
        }
        void Inspect(XElement option){
            count.Text=option==null?"Ready to install":(string)option.Attribute("name");
            caption.Text=option==null?"Review your selections. The installer preview will finish without changing your game files.":
                (option.Element("description").Value.Length>0?option.Element("description").Value:source.P.Description);
            string full=caption.Text.Replace("\r\n","\n");
            int marker=full.StartsWith(Choice.NoteLabel,StringComparison.Ordinal)?0:full.IndexOf("\n\n"+Choice.NoteLabel,StringComparison.Ordinal);
            tipBox.Visibility=marker<0?Visibility.Collapsed:Visibility.Visible;
            art.MaxHeight=marker<0?295:145;
            if(marker>=0){
                tip.Text=full.Substring(marker).Trim();
                caption.Text=full.Substring(0,marker).Trim().Replace("\n\nCompatibility patch","\nCompatibility patch");
            }
            var pic=option==null?null:option.Element("image");
            art.Source=null;
            if(pic!=null){
                try{art.Source=sim.Picture(pic.Attribute("path").Value);}
                catch(IOException){caption.Text+="\nPicture unavailable.";}
            }
            art.Visibility=art.Source==null?Visibility.Collapsed:Visibility.Visible;
            info.ScrollToTop();
        }
        void Draw(){
            body.Children.Clear();scroll.ScrollToTop();back.IsEnabled=position>0;
            next.Content=position==sim.Pages.Count?"Install":position==sim.Pages.Count-1?"Review  →":"Next  →";
            Update();
            if(position==sim.Pages.Count){
                Inspect(null);
                heading.Text="Review selections";
                if(sim.Pages.Count==0)Paragraph(body,"All files install automatically.");
                foreach(var page in sim.Pages){
                    body.Children.Add(new TextBlock{Text=page.Attribute("name").Value,FontWeight=FontWeights.SemiBold,Margin=new Thickness(0,8,0,4)});
                    foreach(var g in page.Descendants("group")){
                        var picks=g.Descendants("plugin").Where(sim.Checked).Select(x=>x.Attribute("name").Value);
                        Paragraph(body,g.Attribute("name").Value+"  ·  "+String.Join(", ",picks.DefaultIfEmpty("None")));
                    }
                }
                var paths=sim.Paths.OrderBy(x=>x,StringComparer.OrdinalIgnoreCase).ToList();
                count.Text="Files to install ("+paths.Count+")";
                caption.Text=paths.Count==0?"No files selected for this branch.":String.Join("\n",paths);
                caption.FontFamily=new FontFamily("Consolas");caption.FontSize=12.5;
                return;
            }
            caption.FontFamily=Dialog.FontFamily;caption.FontSize=15;
            var step=sim.Pages[position];
            heading.Text=(string)step.Attribute("name");
            Inspect(step.Descendants("plugin").FirstOrDefault(sim.Checked)??step.Descendants("plugin").FirstOrDefault());
            int id=0;
            foreach(var group in step.Descendants("group")){
                int mode=Array.IndexOf(OptionGroup.Modes,Simulation.Mode(group));
                string title=group.Attribute("name").Value;
                body.Children.Add(new TextBlock{Text=title+"   ·   "+(mode<0?"Required":OptionGroup.Labels[mode]),FontWeight=FontWeights.SemiBold,
                    Foreground=Paint("Muted"),Margin=new Thickness(0,5,0,8),TextWrapping=TextWrapping.Wrap});
                id++;
                foreach(var option in group.Descendants("plugin")){
                    var row=new StackPanel();
                    row.Children.Add(new TextBlock{Text=(string)option.Attribute("name"),FontWeight=FontWeights.SemiBold,TextWrapping=TextWrapping.Wrap});
                    var kind=sim.TypeName(option);
                    string label=!sim.Available(option)?"Unavailable":sim.Locked(option)?"Required":kind=="Recommended"?"Recommended":kind=="CouldBeUsable"?"Use with caution":"";
                    var detection=sim.DetectionHint(option);
                    if(detection!="")label+=(label==""?"":"  ·  ")+detection;
                    if(label!="")row.Children.Add(new TextBlock{Text=label,TextWrapping=TextWrapping.Wrap,FontSize=12,Foreground=Paint(sim.Available(option)?"Accent":"Muted")});
                    System.Windows.Controls.Primitives.ToggleButton pick;
                    if(mode==0)pick=new RadioButton{GroupName="group"+id};
                    else pick=new CheckBox();
                    pick.Content=row;pick.Tag=option;pick.Foreground=Paint("Ink");
                    pick.Padding=new Thickness(7,0,0,0);pick.IsChecked=sim.Checked(option);
                    pick.HorizontalContentAlignment=HorizontalAlignment.Stretch;pick.IsEnabled=!sim.Locked(option)&&sim.Available(option);
                    var card=new Border{CornerRadius=new CornerRadius(7),Margin=new Thickness(0,0,6,7),Padding=new Thickness(12,12,12,12),
                        Background=Paint(pick.IsChecked==true?"Highlight":"Field"),Child=pick,Opacity=sim.Available(option)?1:.66};
                    card.MouseEnter+=(s,e)=>Inspect(option);
                    pick.GotKeyboardFocus+=(s,e)=>Inspect(option);
                    pick.Click+=(s,e)=>{
                        Inspect(option);
                        sim.Choose(option,pick.IsChecked==true);
                        foreach(var border in body.Children.OfType<Border>()){
                            var control=(System.Windows.Controls.Primitives.ToggleButton)border.Child;
                            control.IsChecked=sim.Checked((XElement)control.Tag);
                            border.Background=Paint(control.IsChecked==true?"Highlight":"Field");
                        }
                        Update();
                    };
                    body.Children.Add(card);
                }
            }
        }
    }
#endif
}
