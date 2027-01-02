// Windows NSIS presentation only. Keep wizard logic, keyboard navigation,
// accessibility, installation paths and UAC in the native installer.
#include <windows.h>
#include <commctrl.h>
#include <dwmapi.h>
#include <uxtheme.h>

namespace {
constexpr COLORREF surface=RGB(16,17,24), field=RGB(32,34,44), text=RGB(235,236,242);
constexpr COLORREF muted=RGB(175,178,194), gold=RGB(255,226,143), edge=RGB(66,67,77);
constexpr UINT themePage=WM_APP+0x371;
HBRUSH baseBrush, fieldBrush;

bool is(HWND control, const wchar_t* name) {
    wchar_t type[64]={};
    GetClassName(control,type,64);
    return !lstrcmpi(type,name);
}

void paintButton(HWND button,HDC dc) {
    RECT r;
    GetClientRect(button,&r);
    int id=GetDlgCtrlID(button);
    bool primary=id==IDOK && GetParent(button)==GetAncestor(button,GA_ROOT);
    bool enabled=IsWindowEnabled(button)!=FALSE;
    bool hot=(SendMessage(button,BM_GETSTATE,0,0)&BST_PUSHED)!=0;
    bool focus=GetFocus()==button && !(SendMessage(button,WM_QUERYUISTATE,0,0)&UISF_HIDEFOCUS);
    auto bg=!enabled?surface:primary?(hot?RGB(220,184,103):gold):(hot?edge:field);
    FillRect(dc,&r,baseBrush);
    InflateRect(&r,-2,0);
    auto pen=CreatePen(PS_SOLID,1,primary&&enabled?bg:edge);
    auto brush=CreateSolidBrush(bg);
    auto oldPen=SelectObject(dc,pen);
    auto oldBrush=SelectObject(dc,brush);
    int radius=(r.bottom-r.top)/2;
    RoundRect(dc,r.left,r.top,r.right,r.bottom,radius,radius);
    SelectObject(dc,oldBrush);
    SelectObject(dc,oldPen);
    DeleteObject(brush);
    DeleteObject(pen);
    wchar_t label[256]={};
    GetWindowText(button,label,256);
    auto font=SelectObject(dc,(HFONT)SendMessage(button,WM_GETFONT,0,0));
    SetBkMode(dc,TRANSPARENT);
    SetTextColor(dc,!enabled?muted:primary?surface:text);
    UINT format=DT_SINGLELINE|DT_CENTER|DT_VCENTER;
    if(SendMessage(button,WM_QUERYUISTATE,0,0)&UISF_HIDEACCEL) format|=DT_HIDEPREFIX;
    DrawText(dc,label,-1,&r,format);
    if(focus) { InflateRect(&r,-4,-3); DrawFocusRect(dc,&r); }
    SelectObject(dc,font);
}

LRESULT CALLBACK buttonProc(HWND h,UINT msg,WPARAM wp,LPARAM lp,UINT_PTR id,DWORD_PTR) {
    if(msg==WM_NCDESTROY) RemoveWindowSubclass(h,buttonProc,id);
    if(msg==WM_PAINT || msg==WM_PRINTCLIENT) {
        PAINTSTRUCT ps{};
        HDC dc=msg==WM_PAINT?BeginPaint(h,&ps):(HDC)wp;
        int saved=SaveDC(dc);
        paintButton(h,dc);
        RestoreDC(dc,saved);
        if(msg==WM_PAINT)EndPaint(h,&ps);
        return 0;
    }
    auto result=DefSubclassProc(h,msg,wp,lp);
    if(msg==BM_SETSTATE || msg==WM_SETFOCUS || msg==WM_KILLFOCUS || msg==WM_ENABLE || msg==WM_SETTEXT)
        InvalidateRect(h,nullptr,FALSE);
    return result;
}

LRESULT CALLBACK dialogProc(HWND,UINT,WPARAM,LPARAM,UINT_PTR,DWORD_PTR);
BOOL CALLBACK style(HWND h,LPARAM) {
    if(is(h,L"#32770")) {
        SetWindowSubclass(h,dialogProc,1,0);
    } else if(is(h,L"Static") && (GetWindowLong(h,GWL_STYLE)&SS_TYPEMASK)==SS_ETCHEDHORZ) {
        // MUI switches these white dividers between pages. Keep their layout slots.
        SetWindowPos(h,nullptr,0,0,0,0,SWP_NOMOVE|SWP_NOZORDER|SWP_NOACTIVATE);
    } else if(is(h,L"Button")) {
        auto type=GetWindowLong(h,GWL_STYLE)&BS_TYPEMASK;
        if(type==BS_PUSHBUTTON || type==BS_DEFPUSHBUTTON)
            SetWindowSubclass(h,buttonProc,1,0);
        else SetWindowTheme(h,L"",L"");
    } else if(is(h,L"ComboBox")) {
        SetWindowTheme(h,L"",L"");
    } else if(is(h,L"Edit") || is(h,L"SysListView32")) {
        SetWindowTheme(h,L"DarkMode_Explorer",nullptr);
        if(is(h,L"SysListView32")){
            ListView_SetBkColor(h,surface);
            ListView_SetTextBkColor(h,surface);
            ListView_SetTextColor(h,text);
        }
    } else if(is(h,PROGRESS_CLASS)) {
        SetWindowTheme(h,L"",L"");
        SendMessage(h,PBM_SETBKCOLOR,0,field);
        SendMessage(h,PBM_SETBARCOLOR,0,gold);
    }
    return TRUE;
}

LRESULT CALLBACK dialogProc(HWND h,UINT msg,WPARAM wp,LPARAM lp,UINT_PTR id,DWORD_PTR) {
    switch(msg) {
    case WM_NCDESTROY: RemoveWindowSubclass(h,dialogProc,id); break;
    case WM_PARENTNOTIFY:
        if(LOWORD(wp)==WM_CREATE && is((HWND)lp,L"#32770")) {
            style((HWND)lp,0);
            PostMessage(h,themePage,0,0);
        }
        break;
    case themePage:
        EnumChildWindows(h,style,0);
        RedrawWindow(h,nullptr,nullptr,RDW_INVALIDATE|RDW_ERASE|RDW_ALLCHILDREN);
        return 0;
    case WM_CTLCOLORDLG: return (LRESULT)baseBrush;
    case WM_CTLCOLORSTATIC: case WM_CTLCOLORBTN: case WM_CTLCOLOREDIT: case WM_CTLCOLORLISTBOX: {
        HWND item=(HWND)lp;
        auto dc=(HDC)wp;
        auto key=GetDlgCtrlID(item);
        bool edit=msg==WM_CTLCOLOREDIT||msg==WM_CTLCOLORLISTBOX||is(item,L"Edit");
        // MUI creates the sidebar bitmap first on full-page welcome/finish dialogs.
        auto art=GetDlgItem(h,1200);
        bool illustrated=art && is(art,L"Static") && (GetWindowLong(art,GWL_STYLE)&SS_TYPEMASK)==SS_BITMAP;
        bool heading=key==1037 || (illustrated && is(item,L"Static") && (key==1201 || key==1204));
        bool secondary=key==1256 || (illustrated && (key==1206 || key==1208));
        SetTextColor(dc,heading?gold:secondary?muted:text);
        SetBkColor(dc,edit?field:surface);
        return (LRESULT)(edit?fieldBrush:baseBrush);
    }
    }
    return DefSubclassProc(h,msg,wp,lp);
}
}

// NSIS calls this once on its GUI thread and keeps the module loaded.
extern "C" void __cdecl Apply(HWND parent,int,wchar_t*,void*,void*) {
    if(!parent || baseBrush) return;
    HIGHCONTRAST hc{};
    hc.cbSize=sizeof(hc);
    if(SystemParametersInfo(SPI_GETHIGHCONTRAST,sizeof(hc),&hc,0) && (hc.dwFlags&HCF_HIGHCONTRASTON))return;
    baseBrush=CreateSolidBrush(surface);
    fieldBrush=CreateSolidBrush(field);
    BOOL dark=TRUE;
    if(FAILED(DwmSetWindowAttribute(parent,20,&dark,sizeof(dark))))
        DwmSetWindowAttribute(parent,19,&dark,sizeof(dark));
    DwmSetWindowAttribute(parent,34,&edge,sizeof(edge));
    DwmSetWindowAttribute(parent,35,&surface,sizeof(surface));
    DwmSetWindowAttribute(parent,36,&gold,sizeof(gold));
    SetWindowSubclass(parent,dialogProc,1,0);
    EnumChildWindows(parent,style,0);
    // Remove the duplicate shadow label MUI positions over its footer caption.
    SetWindowText(GetDlgItem(parent,1028),L"");
    SetWindowText(GetDlgItem(parent,1256),L"Dragonwilds: Sync");
}
