using System;
using System.Drawing;
using System.IO;
using System.Reflection;
using System.Windows.Forms;
using System.Threading;
using System.Diagnostics;
using System.Runtime.InteropServices;

[assembly: AssemblyTitle("PLCBridge - S7-PLCSIM")]
[assembly: AssemblyVersion("1.7.0.0")]
static class Program {
    const string Title = "PLCBridge 1.7";
    public static string LogFile { get; private set; }

    [DllImport("user32.dll", CharSet=CharSet.Unicode)]
    static extern int MessageBoxW(IntPtr owner, string message, string caption, uint flags);

    static void ShowNotice(string text, bool error=false) {
        const uint foreground=0x10000, topmost=0x40000, info=0x40, failure=0x10;
        MessageBoxW(IntPtr.Zero,text,Title,foreground | topmost | (error ? failure : info));
    }

    static void InitLog() {
        try {
            var data=Path.Combine(Environment.GetFolderPath(
                Environment.SpecialFolder.LocalApplicationData), "WebPlcsim16");
            Directory.CreateDirectory(data);
            // Keep old logs untouched, but don't show historical I/O in the new log.
            var path=Path.Combine(data,"Connections.log");
            File.AppendAllText(path,"",System.Text.Encoding.UTF8);
            LogFile=path;
        } catch (UnauthorizedAccessException) { }
          catch (System.Security.SecurityException) { }
          catch (IOException) { }
    }

    // 启动错误可能来自 LocalBridge 自身，不能依赖它的静态字段记录错误。
    static string StartupError(Exception ex) {
        var cause=ex.GetBaseException();
        var message="通信程序启动失败。\n"+cause.Message;
        if(LogFile!=null) {
            try {
                File.AppendAllText(LogFile,DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss.fff  ")+"启动失败  "+cause.Message+Environment.NewLine);
                message+="\n日志："+LogFile;
            } catch (IOException) { }
              catch (UnauthorizedAccessException) { }
              catch (System.Security.SecurityException) { }
        }
        return message;
    }

    [STAThread]
    static void Main(string[] args) {
        if(args.Length==3 && args[0]=="--runtime") {
            ModernRuntime.Worker(int.Parse(args[1]),int.Parse(args[2]));
            return;
        }
        AppDomain.CurrentDomain.AssemblyResolve+=(sender,e)=>{
            if(new AssemblyName(e.Name).Name!="Microsoft.Diagnostics.Runtime") return null;
            using(var stream=Assembly.GetExecutingAssembly().GetManifestResourceStream("Microsoft.Diagnostics.Runtime.dll"))
            using(var bytes=new MemoryStream()) {
                stream.CopyTo(bytes);
                return Assembly.Load(bytes.ToArray());
            }
        };
        Tray();
    }

    static void Tray() {
        try {
            bool first;
            using(var single=new Mutex(false,@"Local\WebPLCBridgeV16",out first)) {
                if(!first) {
                    ShowNotice("PLCBridge 已在运行，无需重复启动。\n请在网页 PLC 上点击“连接”。");
                    return;
                }
                InitLog();
                Run();
            }
        } catch(Exception ex) {
            ShowNotice(StartupError(ex),true);
            Environment.ExitCode=1;
        }
    }

    static bool IsSite(string path) {
        return File.Exists(Path.Combine(path,"system_config_v3.json")) &&
               File.Exists(Path.Combine(path,"index.html")) &&
               File.Exists(Path.Combine(path,"js","plcsim-link.js"));
    }

    static void ViewLog() {
        if(LogFile==null) {
            ShowNotice("无法写入本机用户目录，本次运行没有保存连接日志。",true);
            return;
        }
        try {
            Process.Start(Path.Combine(Environment.SystemDirectory,"notepad.exe"),"\""+LogFile+"\"");
        } catch(Exception ex) {
            ShowNotice("无法打开连接日志。\n"+LogFile+"\n"+ex.Message,true);
        }
    }

    static void RefreshConnections(ContextMenuStrip menu) {
        // The separator and the two commands stay in place across openings.
        while(!(menu.Items[0] is ToolStripSeparator)) {
            var item=menu.Items[0];
            menu.Items.RemoveAt(0);
            item.Dispose();
        }
        string[] rows=LocalBridge.Connections();
        if(rows.Length==0) rows=new[]{"未连接 PLCSIM"};
        for(int i=0;i<rows.Length;i++)
            menu.Items.Insert(i,new ToolStripMenuItem(rows[i]) { Enabled=false });
    }

    static ContextMenuStrip CreateMenu() {
        var menu=new ContextMenuStrip { ShowImageMargin=false };
        menu.Items.Add(new ToolStripSeparator());
        menu.Items.Add("查看日志",null,(s,e)=>ViewLog());
        menu.Items.Add("退出通信程序",null,(s,e)=>Application.Exit());
        menu.Opening+=(s,e)=>RefreshConnections(menu);
        return menu;
    }

    static void Run() {
        var dir=new DirectoryInfo(AppDomain.CurrentDomain.BaseDirectory);
        string root=IsSite(dir.FullName) ? dir.FullName : null;
        if(root==null && dir.Name.Equals("plcsim",StringComparison.OrdinalIgnoreCase) &&
           dir.Parent!=null && IsSite(dir.Parent.FullName)) root=dir.Parent.FullName;
        // A standalone copy can serve an existing local project without duplicating its assets.
        string siteFile=Path.Combine(dir.FullName,"PLCBridge.site.txt");
        if(root==null && File.Exists(siteFile)) {
            string site=File.ReadAllText(siteFile).Trim();
            if(!System.Text.RegularExpressions.Regex.IsMatch(site,@"^[A-Za-z]:[\\/]") ||
                !File.Exists(Path.Combine(site,"system_config_v3.json")) ||
                !File.Exists(Path.Combine(site,"index.html"))) throw new IOException("PLCBridge.site.txt 中的仿真项目目录无效。");
            root=Path.GetFullPath(site);
        }
        // Allow placing the single EXE beside the project. Never pick an arbitrary web root.
        string project=Path.Combine(dir.FullName,"31仿真系统（codex）");
        if(root==null && IsSite(project)) root=project;
        LocalBridge.Start(root);
        try {
            Application.EnableVisualStyles();
            using(var menu=CreateMenu())
            using(var image=Icon.ExtractAssociatedIcon(Application.ExecutablePath))
            using(var icon=new NotifyIcon { Text=Title+" · 运行中", Icon=image, ContextMenuStrip=menu }) {
                icon.Visible=true;
                Application.Run();
                icon.Visible=false;
            }
        } finally { LocalBridge.Stop(); }
    }
}
