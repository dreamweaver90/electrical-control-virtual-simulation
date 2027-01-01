using System;
using System.IO;
using System.Diagnostics;
using System.Reflection;
using Microsoft.Win32;
using System.Runtime.InteropServices;
using System.Threading.Tasks;

// V18 and V20 supply their own .NET runtime configuration and gRPC assemblies.
// Start a worker only for a discovered simulator. It exits when its stdin closes.
sealed class ModernRuntime : IDisposable {
    readonly Process host;
    readonly Process worker;
    public readonly string Address;

    [DllImport("iphlpapi.dll")]
    static extern uint GetExtendedTcpTable(IntPtr table, ref int size, bool sort,
        int addressFamily, int tableClass, uint reserved);

    // MIB_TCPTABLE_OWNER_PID: only IPv4 loopback LISTEN sockets of this VplcHost.
    static int GetPort(int pid) {
        int size=0;
        GetExtendedTcpTable(IntPtr.Zero,ref size,false,2,3,0);
        if(size<=0) throw new IOException("TCP table unavailable");
        var data=Marshal.AllocHGlobal(size);
        try {
            if(GetExtendedTcpTable(data,ref size,false,2,3,0)!=0) throw new IOException("TCP table changed");
            int port=0, count=Marshal.ReadInt32(data);
            for(int i=0;i<count;i++) {
                int row=4+i*24;
                if(Marshal.ReadInt32(data,row+20)!=pid || Marshal.ReadInt32(data,row+4)!=0x0100007f) continue;
                if(port!=0) throw new IOException("Ambiguous simulator endpoint");
                port=Marshal.ReadByte(data,row+8)*256+Marshal.ReadByte(data,row+9);
            }
            if(port==0) throw new IOException("Simulator has no loopback endpoint");
            return port;
        } finally { Marshal.FreeHGlobal(data); }
    }

    static string DotnetHost() {
        foreach(var view in new[]{RegistryView.Registry32,RegistryView.Registry64}) {
            using(var machine=RegistryKey.OpenBaseKey(RegistryHive.LocalMachine,view))
            using(var key=machine.OpenSubKey(@"SOFTWARE\dotnet\Setup\InstalledVersions\x64")) {
                string dir=key==null ? null : key.GetValue("InstallLocation") as string;
                if(!String.IsNullOrWhiteSpace(dir) && File.Exists(Path.Combine(dir,"dotnet.exe")))
                    return Path.Combine(dir,"dotnet.exe");
            }
        }
        return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles),"dotnet","dotnet.exe");
    }

    public ModernRuntime(int pid,string path) {
        host=Process.GetProcessById(pid);
        try {
            if(!String.Equals(host.MainModule.FileName,path,StringComparison.OrdinalIgnoreCase))
                throw new IOException("Simulator changed");
            int port=GetPort(pid);
            string config=Path.ChangeExtension(path,"runtimeconfig.json");
            string dotnet=DotnetHost();
            string exe=Assembly.GetExecutingAssembly().Location;
            var info=new ProcessStartInfo(dotnet,"exec --runtimeconfig \""+config+"\" \""+exe+"\" --runtime "+pid+" "+port) {
                UseShellExecute=false, CreateNoWindow=true, WorkingDirectory=Path.GetDirectoryName(path), RedirectStandardInput=true, RedirectStandardOutput=true
            };
            info.EnvironmentVariables["DOTNET_gcServer"]="0";
            worker=Process.Start(info);
            Address=Call("IP",3200);
        } catch { Dispose(); throw; }
    }

    public string Call(string cmd,int wait=1000) {
        if(host.HasExited || worker.HasExited) throw new IOException("PLCSIM disconnected");
        worker.StandardInput.WriteLine(cmd);
        var answer=worker.StandardOutput.ReadLineAsync();
        if(!answer.Wait(wait)) throw new TimeoutException("PLCSIM gRPC timeout");
        var result=answer.Result;
        if(result==null || result.StartsWith("ERR ")) throw new IOException(result ?? "PLCSIM worker stopped");
        return result;
    }

    public void Dispose() {
        if(worker!=null) {
            try { worker.StandardInput.Close(); } catch(IOException) { }
            worker.Dispose();
        }
        host.Dispose();
    }

    // Called via dotnet exec, with the actual simulator process and a private stdin.
    public static void Worker(int pid,int port) {
        try {
            using(var proc=Process.GetProcessById(pid)) {
                string file=proc.MainModule.FileName;
                if(!IsModern(file) || GetPort(pid)!=port) throw new IOException("Invalid PLCSIM runtime");
                string dir=Path.GetDirectoryName(file);
                AppDomain.CurrentDomain.AssemblyResolve+=(sender,e)=>{
                    string name=new AssemblyName(e.Name).Name;
                    if(name!="Siemens.Simatic.PlcSim.VplcApi" && name!="Google.Protobuf" &&
                       name!="Grpc.Net.Client" && name!="Grpc.Net.Common" && name!="Grpc.Core.Api") return null;
                    return Assembly.LoadFrom(Path.Combine(dir,name+".dll"));
                };
                using(var resource=Assembly.GetExecutingAssembly().GetManifestResourceStream("RuntimeClient.dll"))
                using(var buffer=new MemoryStream()) {
                    resource.CopyTo(buffer);
                    var adapter=Assembly.Load(buffer.ToArray()).GetType("RuntimeClient");
                    adapter.GetMethod("Run").Invoke(null,new object[]{port});
                }
            }
        } catch(Exception ex) { Console.WriteLine("ERR "+ex.GetBaseException().Message.Replace('\n',' ')); }
    }

    public static bool IsModern(string file) {
        int version=InstalledVersion(file);
        return version==18 || version==20;
    }

    // Siemens encodes V16/V17 as 1600/1700 in the host's file version.
    static int HostVersion(int fileMajor) {
        int version=fileMajor/100;
        return version==16 || version==17 || version==18 || version==20 ? version : 0;
    }

    public static bool IsCompact(int version) {
        return version==16 || version==17;
    }

    // Get the actual path from the running host and cross-check it against the
    // machine installer. Never load a runtime based on PATH or the working directory.
    public static int InstalledVersion(string file) {
        if(String.IsNullOrEmpty(file)) return 0;
        string name=Path.GetFileName(file);
        if(!String.Equals(name,"Siemens.Simatic.PlcSim.VplcHost.exe",StringComparison.OrdinalIgnoreCase) &&
           !String.Equals(name,"Siemens.Simatic.PlcSim.VplcHost64.exe",StringComparison.OrdinalIgnoreCase)) return 0;
        var info=FileVersionInfo.GetVersionInfo(file);
        int version=HostVersion(info.FileMajorPart);
        if(version==0 || info.ProductName!="S7-PLCSIM" ||
           (info.CompanyName!="Siemens AG" && info.CompanyName!="Siemens Industry AG")) return 0;
        bool compact=IsCompact(version);
        string subkey=@"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\Siemens Installer Assistant - "+
                      (compact ? "S7_PLCSIM_V" : "PLCSIM_V")+version;
        foreach(var view in new[]{RegistryView.Registry32,RegistryView.Registry64}) {
            using(var machine=RegistryKey.OpenBaseKey(RegistryHive.LocalMachine,view))
            using(var key=machine.OpenSubKey(subkey)) {
                string root=key==null ? null : key.GetValue("InstallLocation") as string;
                if(String.IsNullOrWhiteSpace(root)) continue;
                string bin=compact ? Path.Combine(root,"Bin") : Path.Combine(root,"resources","bin");
                if(!String.Equals(Path.GetFullPath(Path.Combine(bin,name)),file,StringComparison.OrdinalIgnoreCase)) continue;
                if(compact || (File.Exists(Path.ChangeExtension(file,"runtimeconfig.json")) &&
                   File.Exists(Path.Combine(bin,"Siemens.Simatic.PlcSim.VplcApi.dll")))) return version;
            }
        }
        return 0;
    }
}
