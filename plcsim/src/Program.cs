using System;
using System.Drawing;
using System.IO;
using System.Reflection;
using System.Windows.Forms;
using System.Threading;
using System.Diagnostics;
using System.Runtime.InteropServices;

[assembly: AssemblyTitle("PLCBridge - S7-PLCSIM V16 / V18 / V20")]
[assembly: AssemblyVersion("1.5.0.0")]
static class Program {
    const string Title = "PLCBridge 1.5 · PLCSIM V16 / V18 / V20";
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
            var path=Path.Combine(data,"PLCBridge.log");
            File.AppendAllText(path,DateTime.Now+" Starting "+Application.ExecutablePath+Environment.NewLine);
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
                File.AppendAllText(LogFile,DateTime.Now+" "+ex+Environment.NewLine);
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
            using(var menu=new ContextMenuStrip())
            using(var icon=new NotifyIcon { Text=Title+" · 运行中", Icon=SystemIcons.Application, ContextMenuStrip=menu }) {
                menu.Items.Add("打开在线仿真（leng1990.com）",null,(s,e)=>Process.Start(LocalBridge.OnlineOrigin+"/"));
                if(root!=null) {
                    menu.Items.Add("打开仿真系统",null,(s,e)=>Process.Start("http://127.0.0.1:18117/"));
                }
                if(LogFile!=null)
                    menu.Items.Add("查看通信日志",null,(s,e)=>Process.Start("notepad.exe","\""+LogFile+"\""));
                menu.Items.Add("退出通信程序",null,(s,e)=>Application.Exit());
                icon.Visible=true;
                Application.Run();
                icon.Visible=false;
            }
        } finally { LocalBridge.Stop(); }
    }
}
