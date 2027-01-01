using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Management;
using System.Net;
using System.ServiceModel;
using System.Text.RegularExpressions;
using System.Threading;

// One persistent transport per simulator process, independent of web sessions.
// Discovery publishes immutable snapshots. A device's lock serializes its transport.
partial class LocalBridge {
    static Timer discoveryTimer, idleTimer;
    static int scanning, discoveryPass, discoveryError;
    static readonly Dictionary<string,Retry> retries=new Dictionary<string,Retry>();
    static bool queryFailed;

    sealed class Retry {
        public int Delay;
        public long Next;
    }

    sealed class HostInfo {
        public int Pid, Parent;
        public string Path, Args, Key;
    }

    static void StartDiscovery() {
        discoveryTimer=new Timer(Discover,null,0,2000);
        idleTimer=new Timer(CheckIdle,null,1000,1000);
    }

    static void StopDiscovery() {
        stopping=true;
        if(discoveryTimer!=null) discoveryTimer.Dispose();
        if(idleTimer!=null) idleTimer.Dispose();
        lock(Bindings) {
            Monitor.PulseAll(Bindings);
            foreach(var d in devices) lock(d) {
                d.Release();
                d.Disconnect();
            }
            devices=new LocalBridge[0];
        }
    }

    static List<HostInfo> Hosts() {
        var result=new List<HostInfo>();
        using(var current=Process.GetCurrentProcess())
        using(var query=new ManagementObjectSearcher(
            "SELECT ProcessId, ParentProcessId, CreationDate, ExecutablePath, CommandLine FROM Win32_Process WHERE "+
            "SessionId="+current.SessionId+" AND (Name='Siemens.Simatic.PlcSim.VplcHost.exe' OR Name='Siemens.Simatic.PlcSim.VplcHost64.exe')"))
        using(var processes=query.Get()) {
            foreach(ManagementObject p in processes) using(p) {
                int pid=Convert.ToInt32(p["ProcessId"]);
                result.Add(new HostInfo {
                    Pid=pid, Parent=Convert.ToInt32(p["ParentProcessId"]),
                    Path=(string)p["ExecutablePath"], Args=(string)p["CommandLine"] ?? "",
                    Key=(string)p["CreationDate"]+"/"+pid
                });
            }
        }
        return result.OrderByDescending(p=>p.Key,StringComparer.Ordinal).ToList();
    }

    static void Discover(object unused) {
        if(stopping || Interlocked.Exchange(ref scanning,1)!=0) return;
        int error=0;
        try {
            var hosts=Hosts();
            queryFailed=false;
            var alive=new HashSet<string>(hosts.Select(p=>p.Key));
            foreach(string key in retries.Keys.Where(k=>!alive.Contains(k)).ToArray()) retries.Remove(key);
            // A missing process must never receive a reset via a stale handle.
            foreach(var d in devices) if(d.simulatorConnected && !alive.Contains(d.runtime))
                lock(d) d.Disconnect();

            foreach(var host in hosts) {
                if(stopping) break;
                if(devices.Any(d=>d.simulatorConnected && d.runtime==host.Key)) continue;
                if(String.IsNullOrEmpty(host.Path)) { error=502; continue; }
                Retry retry;
                if(retries.TryGetValue(host.Key,out retry) && Clock.ElapsedMilliseconds<retry.Next) {
                    error=412;
                    continue;
                }
                int version=0;
                try {
                    version=ModernRuntime.InstalledVersion(host.Path);
                    if(version==0) continue;
                    var d=OpenSimulator(host,version);
                    lock(Bindings) {
                        if(stopping) { d.Disconnect(); break; }
                        Publish(d);
                    }
                    retries.Remove(host.Key);
                } catch(Exception ex) {
                    error=412;
                    // A CPU may be unconfigured or still starting. Do not repeatedly
                    // create workers or fill the log when its X1 is unavailable.
                    if(retry==null) {
                        retries[host.Key]=retry=new Retry();
                        Log("PLCSIM"+(version==0 ? "" : " V"+version)+" 暂未就绪，等待重试  "+ex.GetBaseException().GetType().Name);
                    }
                    retry.Delay=retry.Delay==0 ? 1800 : Math.Min(15000,retry.Delay*2);
                    retry.Next=Clock.ElapsedMilliseconds+retry.Delay;
                }
            }
        } catch(Exception ex) {
            error=503;
            if(!queryFailed) Log("无法查询仿真器，等待重试  "+ex.GetBaseException().GetType().Name);
            queryFailed=true;
        } finally {
            lock(Bindings) {
                devices=devices.Where(d=>d.simulatorConnected).ToArray();
                discoveryError=error;
                discoveryPass++;
                Monitor.PulseAll(Bindings);
            }
            Interlocked.Exchange(ref scanning,0);
        }
    }

    static LocalBridge OpenSimulator(HostInfo host,int version) {
        ModernRuntime modern=null;
        V16Status compact=null;
        LocalBridge device=null;
        try {
            string address, pipe=null;
            if(ModernRuntime.IsCompact(version)) {
                Guid id;
                var match=Regex.Match(host.Args,@"/PLCSIM_Runtime/([a-fA-F0-9-]{36})/");
                if(!Guid.TryParse(match.Groups[1].Value,out id) || id==Guid.Empty)
                    throw new IOException("Compact interface unavailable");
                pipe=id.ToString();
                compact=new V16Status(host.Parent,host.Pid,Path.GetDirectoryName(host.Path));
                address=compact.Address;
            } else {
                modern=new ModernRuntime(host.Pid,host.Path);
                address=modern.Address;
            }
            IPAddress parsed;
            if(!IPAddress.TryParse(address,out parsed) || parsed.AddressFamily!=System.Net.Sockets.AddressFamily.InterNetwork ||
               parsed.ToString()!=address || parsed.GetAddressBytes()[0]==0 || parsed.GetAddressBytes()[0]==127 ||
               parsed.GetAddressBytes()[0]>=224) throw new IOException("X1 unavailable");
            device=new LocalBridge(address,host.Key,version) { compactStatus=compact, modern=modern };
            if(pipe!=null) {
                device.OpenRuntime(pipe);
                device.channel=device.factory.CreateChannel();
                ((IClientChannel)device.channel).Open();
            }
            return device;
        } catch {
            if(device!=null) device.Disconnect();
            else {
                if(compact!=null) compact.Dispose();
                if(modern!=null) modern.Dispose();
            }
            throw;
        }
    }

    // Called under Bindings. Keep duplicate IPs distinct, newest process first.
    static void Publish(LocalBridge device) {
        device.simulatorConnected=true;
        devices=devices.Where(d=>d.simulatorConnected).Concat(new[]{device})
            .OrderByDescending(d=>d.runtime,StringComparer.Ordinal).ToArray();
        Log("仿真器已连接  "+device.Label);
        Monitor.PulseAll(Bindings);
    }

    void CheckStatus() {
        if(compactStatus!=null) {
            if(((IClientChannel)channel).State!=CommunicationState.Opened)
                throw new IOException("Compact channel closed");
            runFlag=compactStatus.Refresh();
        } else if(modern!=null) {
            runFlag=int.Parse(modern.Call("STATE"));
        }
    }

    static void CheckIdle(object unused) {
        foreach(var d in devices) {
            if(stopping || !d.simulatorConnected || d.owner!=null || !Monitor.TryEnter(d)) continue;
            try {
                if(!stopping && d.simulatorConnected && d.owner==null) d.CheckStatus();
            } catch(Exception) { d.Disconnect(); }
            finally { Monitor.Exit(d); }
        }
    }
}
