using System.Windows;

// This optional window has an independent dispatcher and owns its own close prompt.
public partial class Editor {
    public static int RunTools(string path){
        var app=new Application{ShutdownMode=ShutdownMode.OnMainWindowClose};
        var editor=new Editor();
        if(path!=null)editor.Window.Loaded+=(s,e)=>editor.Run(()=>editor.OpenTemplate(path));
        return app.Run(editor.Window);
    }
}
