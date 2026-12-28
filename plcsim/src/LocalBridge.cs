// S7-PLCSIM V16 (WCF), V18 and V20 (local gRPC). No S7 network connection and no operation for setting outputs.
using System;
using System.IO;
using System.Diagnostics;
using System.Linq;
using System.Management;
using System.Net;
using System.Threading;
using System.ServiceModel;
using System.Collections.Generic;
using System.Text;
using System.Text.RegularExpressions;
using BridgeV16;

[ServiceContract(Name="ISimulationRuntimeService")]
public interface ISim {
    [OperationContract] byte[] ReadOutput(ulong byteOffset, ulong byteCount);
    [OperationContract] List<SetValueResult> SetValues(ProcessValue[] values);
}

class LocalBridge {
    const string Host = "127.0.0.1:18117";
    const string Origin = "http://" + Host;
    public const string OnlineOrigin = "https://leng1990.com";
    static readonly HashSet<string> LocalSites = new HashSet<string>(StringComparer.Ordinal) {
        Origin, "http://127.0.0.1:8000", "http://127.0.0.1:8001",
        "http://localhost:8000", "http://localhost:8001"
    };
    static readonly Stopwatch Clock = Stopwatch.StartNew();
    static string root;
    static volatile LocalBridge[] devices = new LocalBridge[0];
    static readonly object Bindings = new object(), LogLock = new object();
    static volatile bool stopping;
    // A release can arrive while a cold V18 worker is still starting.
    static readonly object PendingLock = new object();
    static readonly HashSet<string> pending = new HashSet<string>();

    // 每次显式连接建立一个新会话。普通扫描只检查所有权，不重新匹配或抢占。
    readonly string ip;
    readonly int diStart, dqStart, aiStart;
    readonly string runtime;
    volatile string owner;
    BridgeRequest watcher;
    long expires;
    string previous;
    int previousDI=-1, previousAI0, previousAI1;
    long refreshInputs;
    ChannelFactory<ISim> factory;
    ISim channel;
    ModernRuntime modern;
    bool warning;
    volatile int runFlag=-1;
    V16Status status16;

    LocalBridge(string address, string id, int i, int q, int a) {
        ip=address; runtime=id; diStart=i; dqStart=q; aiStart=a;
    }

    public static void Log(string message) {
        string path=Program.LogFile;
        if(path==null) return;
        try {
            lock (LogLock) {
                var info = new FileInfo(path);
                if (info.Exists && info.Length > 2000000) File.WriteAllText(path, "");
                File.AppendAllText(path, DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss.fff ") + message + Environment.NewLine);
            }
        } catch (UnauthorizedAccessException) { }
          catch (System.Security.SecurityException) { }
          catch (IOException) { }
    }

    public static void Start(string site) {
        root = site;
        restricted=!HttpListener.IsSupported && Program.LogFile==null;
        server = new LoopbackHttp(new Uri(Origin), Dispatch);
        server.Start();
        timer = new Timer(CheckLeases, null, 100, 100);
        Log("Listening "+Origin+" V16/18/20 WebSocket + HTTP");
    }

    static bool restricted;
    static LoopbackHttp server;
    static Timer timer;

    public static void Stop() {
        stopping=true;
        if(timer!=null) timer.Dispose();
        server.Stop();
        lock (Bindings) foreach(var d in devices) lock(d) if(d.owner!=null) d.Release();
    }

    sealed class StatusUnavailableException : IOException { }

    static void Dispatch(BridgeRequest ctx) {
        try { Handle(ctx); }
        catch(StatusUnavailableException) { if(!ctx.Replied) Reply(ctx,412,"{}"); }
        catch (Exception ex) {
            Log(ex.GetBaseException().Message);
            if (!ctx.Replied) Reply(ctx,503,"{}");
        }
    }

    static void CheckLeases(object state) {
        foreach (var d in devices) {
            if (d.owner == null || !Monitor.TryEnter(d)) continue;
            try {
                if (d.owner != null && Clock.ElapsedMilliseconds >= d.expires) d.Release();
            } finally { Monitor.Exit(d); }
        }
    }

    // 按进程创建时间从新到旧，只读取已安装的本机仿真器，匹配前不写入。
    static string FindRuntime(string address,out bool running,out ModernRuntime modern,out V16Status state16) {
        state16=null;
        bool unavailable=false;
        running=false;
        modern=null;
        Exception failure=null;
        using(var query=new ManagementObjectSearcher(
            "SELECT ProcessId, ParentProcessId, CreationDate, ExecutablePath, CommandLine FROM Win32_Process WHERE Name='Siemens.Simatic.PlcSim.VplcHost.exe' OR Name='Siemens.Simatic.PlcSim.VplcHost64.exe'"))
        using(var processes=query.Get()) {
            var candidates=processes.Cast<ManagementObject>().Select(p=> {
                using(p) return new {
                    Path=(string)p["ExecutablePath"], Args=(string)p["CommandLine"] ?? "",
                    Pid=Convert.ToInt32(p["ProcessId"]), Parent=Convert.ToInt32(p["ParentProcessId"]),
                    Created=(string)p["CreationDate"]
                };
            }).OrderByDescending(p=>p.Created).ToArray();
            foreach(var p in candidates) {
                if(String.IsNullOrEmpty(p.Path)) continue;
                try {
                    int version=ModernRuntime.InstalledVersion(p.Path);
                    if(version==16) {
                        var match=Regex.Match(p.Args,@"/PLCSIM_Runtime/([a-fA-F0-9-]{36})/");
                        Guid id;
                        if(!Guid.TryParse(match.Groups[1].Value,out id) || id==Guid.Empty)continue;
                        running=true;
                        V16Status status;
                        try { status=new V16Status(p.Parent,p.Pid,Path.GetDirectoryName(p.Path)); }
                        catch(Exception ex) {
                            Log("V16 status "+ex.GetBaseException().Message);
                            unavailable=true;
                            continue;
                        }
                        Log("V16 X1 "+(status.Address ?? "unavailable")+" "+id);
                        if(status.Address==address) { state16=status; return id.ToString(); }
                        if(status.Address==null) unavailable=true;
                        status.Dispose();
                    } else if(version==18 || version==20) {
                        running=true;
                        var runtime=new ModernRuntime(p.Pid,p.Path);
                        string key="V"+(FileVersionInfo.GetVersionInfo(p.Path).FileMajorPart/100)+"-"+p.Pid+"-"+p.Created;
                        Log(key+" X1 "+runtime.Address);
                        if(runtime.Address==address) { modern=runtime; return key; }
                        runtime.Dispose();
                    }
                } catch(Exception ex) { failure=ex; Log("PLCSIM "+p.Pid+" "+ex.Message); }
            }
        }
        if(unavailable) throw new StatusUnavailableException();
        if(failure!=null) throw new IOException("PLCSIM discovery failed",failure);
        return null;
    }

    void OpenRuntime(string id) {
        var binding = new NetNamedPipeBinding {
            OpenTimeout = TimeSpan.FromMilliseconds(500), SendTimeout = TimeSpan.FromMilliseconds(500)
        };
        factory = new ChannelFactory<ISim>(binding,
            new EndpointAddress("net.pipe://"+Environment.MachineName+"/PLCSIM_Runtime/"+id+"/Service"));
        Log("PLCSIM V16 " + id + " " + ip);
    }

    static bool ValidConfig(System.Collections.Specialized.NameValueCollection args,out int i,out int q,out int a) {
        i=q=a=0;
        var ip=args["ip"];
        IPAddress addr;
        return IPAddress.TryParse(ip,out addr) && addr.ToString()==ip &&
            addr.AddressFamily==System.Net.Sockets.AddressFamily.InterNetwork &&
            addr.GetAddressBytes()[0]!=0 && addr.GetAddressBytes()[0]!=127 && addr.GetAddressBytes()[0]<224 &&
            int.TryParse(args["i"],out i) && i>=0 && i<=1022 &&
            int.TryParse(args["q"],out q) && q>=0 && q<=1022 &&
            int.TryParse(args["a"],out a) && a>=0 && a<=1020 &&
            !(i<a+4 && a<i+2) && args["runtime"]==null;
    }

    static bool ParseInputs(string data,out int di,out int ai0,out int ai1) {
        di=ai0=ai1=0;
        var v=data.Split(',');
        return v.Length==3 && int.TryParse(v[0],out di) && di>=0 && di<=16383 &&
            int.TryParse(v[1],out ai0) && ai0>=0 && ai0<=27648 &&
            int.TryParse(v[2],out ai1) && ai1>=0 && ai1<=27648;
    }

    // Called with Bindings held. Probe before takeover so an invalid or
    // cancelled new connection cannot interrupt an existing controller.
    static LocalBridge Probe(string ip,int i,int q,int a,out int error) {
        bool running;
        ModernRuntime modern;
        V16Status state16;
        string id=FindRuntime(ip,out running,out modern,out state16);
        error=0;
        if(id==null) {
            error=running ? 423 : restricted ? 502 : 424;
            return null;
        }
        var device=new LocalBridge(ip,id,i,q,a) { status16=state16, modern=modern };
        try {
            if(modern==null) device.OpenRuntime(id);
            device.ReadQ();
            return device;
        } catch { device.Disconnect(); throw; }
    }

    void Claim(string client,string origin,bool socket) {
        foreach(var d in devices.Where(x=>x.ip==ip || x.runtime==runtime)) lock(d) {
            if(d.owner==null) continue;
            if(d.runtime!=runtime || d.diStart!=diStart || d.aiStart!=aiStart) d.Release();
            else { d.NotifyLoss(); d.Disconnect(); }
            Log(ip+" Takeover");
        }
        owner=client;
        expires=socket ? long.MaxValue : Clock.ElapsedMilliseconds+1000;
        devices=devices.Where(d=>d.owner!=null).Concat(new[]{this}).ToArray();
        Log(ip+" Connected "+origin+(socket ? " WebSocket" : " HTTP"));
    }

    public static bool Upgrade(BridgeRequest req,System.Net.Sockets.TcpClient tcp) {
        string origin=req.Headers["Origin"];
        // 只为指定 HTTPS 站点开放 WebSocket。旧版 HTTP 接口仍仅限本机网页。
        if(req.Headers["Host"]!=Host || (origin!=OnlineOrigin && !LocalSites.Contains(origin))) {
            Reply(req,403,"{}");
            return false;
        }
        var peer=new BridgeSocket(tcp);
        if(!peer.Upgrade(req)) { Reply(req,400,"{}"); return false; }
        string client=Guid.NewGuid().ToString();
        LocalBridge device=null;
        try {
            int i,q,a,di,ai0,ai1,error;
            if(!ValidConfig(req.QueryString,out i,out q,out a)) { peer.Close(4422); return true; }
            string data=peer.Receive(8000);
            if(data==null || !ParseInputs(data,out di,out ai0,out ai1)) { peer.Close(4400); return true; }
            lock(Bindings) {
                if(stopping) return true;
                device=Probe(req.QueryString["ip"],i,q,a,out error);
                if(device==null) { peer.Close(4000+error); return true; }
                // During a cold start the user may release a button or close the tab.
                // Only keep the latest complete sample before the first write.
                for(int n=0;n<32;n++) {
                    var latest=peer.Receive(0);
                    if(latest==null) break;
                    if(!ParseInputs(latest,out di,out ai0,out ai1)) { peer.Close(4400); return true; }
                }
                if(stopping) return true;
                device.Claim(client,origin,true);
            }
            string previousReply=null;
            bool sync=true;
            while(!stopping) {
                long start=Clock.ElapsedMilliseconds;
                string reply;
                lock(device) {
                    if(device.owner!=client) { peer.Close(4409); return true; }
                    reply=device.ExchangeIO(di,ai0,ai1);
                }
                if(sync || reply!=previousReply) peer.Send(reply);
                previousReply=reply;
                // Run scans in the bridge even when JS is suspended. A change of
                // input or explicit resync wakes this loop before the next scan.
                data=peer.Receive((int)Math.Max(0,20-(Clock.ElapsedMilliseconds-start)));
                sync=data!=null;
                if(sync && !ParseInputs(data,out di,out ai0,out ai1)) { peer.Close(4400); return true; }
            }
        } catch(StatusUnavailableException) { peer.Close(4412); }
          catch(EndOfStreamException) { }
          catch(Exception ex) { Log("WebSocket "+ex.GetBaseException().Message); peer.Close(4503); }
        finally {
            if(device!=null) lock(device) {
                if(device.owner==client) device.Release();
                else if(device.owner==null && (device.factory!=null || device.modern!=null)) device.Disconnect();
            }
            peer.Close(1000);
        }
        return true;
    }

    static void Handle(BridgeRequest ctx) {
        var r = ctx;
        if (r.Headers["Host"] != Host || !r.IsLocal) { Reply(ctx,403,"{}"); return; }
        string path = r.Url.AbsolutePath;
        if (r.HttpMethod == "GET") { Static(ctx, path); return; }
        string origin = r.Headers["Origin"];
        if ((path != "/api/plcsim" && path != "/api/plcsim/release" && path != "/api/plcsim/watch") ||
            !LocalSites.Contains(origin)) { Reply(ctx,403,"{}"); return; }
        if (origin != Origin) {
            var headers = ctx.ResponseHeaders;
            headers["Access-Control-Allow-Origin"] = origin;
            headers["Vary"] = "Origin";
            if (r.HttpMethod == "OPTIONS" && r.Headers["Access-Control-Request-Method"] == "POST") {
                headers["Access-Control-Allow-Methods"] = "POST";
                headers["Access-Control-Allow-Headers"] = "X-PLC-Sim";
                headers["Access-Control-Max-Age"] = "600";
                Reply(ctx,200,"{}"); return;
            }
        }
        if (r.HttpMethod != "POST" ||
            (r.Headers["X-PLC-Sim"] != "V16" && r.Headers["X-PLC-Sim"] != "1")) { Reply(ctx,403,"{}"); return; }
        var args = r.QueryString;
        Guid guid;
        if (!Guid.TryParse(args["client"],out guid) || guid == Guid.Empty) { Reply(ctx,400,"{}"); return; }
        var client = guid.ToString();
        if (path != "/api/plcsim") {
            var current = devices.FirstOrDefault(x=>x.owner == client);
            if (path == "/api/plcsim/release") {
                lock(PendingLock) {
                    pending.Remove(client);
                    current=devices.FirstOrDefault(x=>x.owner == client);
                }
                if (current != null) lock (current) if (current.owner == client) current.Release();
                Reply(ctx,200,"{}"); return;
            }
            if (current == null) { Reply(ctx,409,"{}"); return; }
            lock (current) {
                if (current.owner != client) { Reply(ctx,409,"{}"); return; }
                if (current.watcher != null) { Reply(ctx,400,"{}"); return; }
                current.watcher = ctx;
            }
            return;
        }
        int i,q,a;
        var ip=args["ip"];
        if(!ValidConfig(args,out i,out q,out a)) { Reply(ctx,422,"{}"); return; }
        int di, ai0, ai1;
        if (!int.TryParse(args["di"],out di) || di < 0 || di > 16383 ||
            !int.TryParse(args["ai0"],out ai0) || ai0 < 0 || ai0 > 27648 ||
            !int.TryParse(args["ai1"],out ai1) || ai1 < 0 || ai1 > 27648) {
            Reply(ctx,400,"{}"); return;
        }
        LocalBridge device;
        if (args["take"]=="1") {
            lock(PendingLock) {
                if(stopping || devices.Any(d=>d.owner==client) || !pending.Add(client)) { Reply(ctx,409,"{}"); return; }
            }
            try {
              lock (Bindings) {
                lock(PendingLock) if(stopping || !pending.Contains(client)) { Reply(ctx,409,"{}"); return; }
                int error;
                device=Probe(ip,i,q,a,out error);
                if(device==null) { Reply(ctx,error,"{}"); return; }
                lock(PendingLock) {
                    if(stopping || !pending.Contains(client)) { device.Disconnect(); Reply(ctx,409,"{}"); return; }
                    device.Claim(client,origin,false);
                }
              }
            } finally { lock(PendingLock) pending.Remove(client); }
        } else {
            device=devices.FirstOrDefault(d=>d.ip==ip && d.owner==client);
            if(device==null) { Reply(ctx,409,"{}"); return; }
            if(device.diStart!=i || device.dqStart!=q || device.aiStart!=a) { Reply(ctx,422,"{}"); return; }
        }
        lock (device) {
            if (device.owner!=client) { Reply(ctx,409,"{}"); return; }
            device.expires=Clock.ElapsedMilliseconds+1000;
            long start=Stopwatch.GetTimestamp();
            string response=device.ExchangeIO(di,ai0,ai1);
            double ms=(Stopwatch.GetTimestamp()-start)*1000.0/Stopwatch.Frequency;
            ctx.ResponseHeaders["Server-Timing"]="plcsim;dur="+ms.ToString("F3",System.Globalization.CultureInfo.InvariantCulture);
            Reply(ctx,200,response);
        }
    }

    string ExchangeIO(int di,int ai0,int ai1) {
        int q;
        try {
            if(status16!=null) runFlag=status16.Poll();
            // Send edges immediately. Refresh held inputs after a CPU restart or
            // external changes without writing identical data on all 50 scans/s.
            long now=Clock.ElapsedMilliseconds;
            if(di!=previousDI || ai0!=previousAI0 || ai1!=previousAI1 || now>=refreshInputs) {
                WriteI(di,ai0,ai1);
                previousDI=di; previousAI0=ai0; previousAI1=ai1;
                refreshInputs=now+250;
            }
            q = ReadQ();
        } catch { Release(); throw; }
        int flag=runFlag;
        string run=flag<0 ? "null" : flag==1 ? "true" : "false";
        string state = ip+" RUN="+run+" I="+di+" AI="+ai0+","+ai1+" Q="+q;
        if (state != previous) { Log(state); previous=state; }
        return "{\"q\":"+q+",\"run\":"+run+",\"inputWarning\":"+(warning?"true":"false")+"}";
    }

    void Disconnect() {
        if(status16!=null) status16.Dispose();
        status16=null;
        if(modern!=null) modern.Dispose();
        modern=null;
        if (channel != null) ((IClientChannel)channel).Abort();
        channel = null;
        if (factory != null) factory.Abort();
        factory = null;
        owner = null;
        previous = null;
    }

    int ReadQ() {
        if(modern!=null) {
            var reply=modern.Call(dqStart.ToString()).Split(' ');
            runFlag=int.Parse(reply[1]);
            return int.Parse(reply[0]);
        }
        if (channel == null) channel = factory.CreateChannel();
        var bytes = channel.ReadOutput((ulong)dqStart,2);
        if (bytes == null || bytes.Length != 2) throw new IOException("Missing Q image");
        return bytes[0] | ((bytes[1] & 3) << 8);
    }

    static ProcessValue Input(int start, int b0, int b1) {
        return new ProcessValue {
            Address = new ProcessValueAddress {
                ByteOffset = (ulong)start
            },
            Value = new byte[]{ (byte)b0, (byte)b1 }
        };
    }

    string[] WriteV16(int di,int ai0,int ai1) {
        if (channel == null) channel = factory.CreateChannel();
        // DI bit 0 = IBn.0; analog words are S7 big-endian.
        var result = channel.SetValues(new[] {
            Input(diStart, di, di >> 8), Input(aiStart, ai0 >> 8, ai0), Input(aiStart+2, ai1 >> 8, ai1)
        });
        if (result == null || result.Count != 3) throw new IOException("Missing I status");
        return result.Select(x=>x.ToString()).ToArray();
    }

    void WriteI(int di,int ai0,int ai1) {
        var statuses=modern==null ? WriteV16(di,ai0,ai1)
            : modern.Call(String.Join(" ",new[]{diStart,aiStart,di,ai0,ai1})).Split(',');
        if(statuses.Length!=3) throw new IOException("Missing I status");
        if (statuses.Any(s=>s!="Success" && s!="AddressOutOfRange"))
            throw new IOException("SetValues: " + string.Join(",",statuses));
        // V16 can return AddressOutOfRange even when the program sees the input.
        // Do not infer successful input writes from the output read.
        bool warn = statuses.Any(s=>s!="Success");
        if (warning!=warn || previous==null) Log(ip+" SetValues: " + string.Join(",",statuses));
        warning = warn;
    }

    void NotifyLoss() {
        var ctx = watcher;
        watcher = null;
        if (ctx == null) return;
        try { Reply(ctx,409,"{}"); }
        catch (HttpListenerException) { } // 旧页面可能已关闭
        catch (ObjectDisposedException) { }
    }

    void Release() {
        NotifyLoss();
        try { WriteI(0,0,0); Log(ip+" Released, requested zero inputs"); }
        catch (Exception ex) { Log(ex.Message); }
        finally { Disconnect(); }
    }

    static void Static(BridgeRequest ctx,string path) {
        string name = Uri.UnescapeDataString(path.TrimStart('/'));
        if (name=="favicon.ico") { Reply(ctx,204,""); return; }
        if (root==null) { Reply(ctx,404,"{}"); return; }
        if (name=="") name="index.html";
        if (name!="index.html" && name!="system_config_v3.json" &&
            !Regex.IsMatch(name,@"^(?:js/[\w./-]+\.js|css/[\w./-]+\.css|images/[\w./ -]+\.(?:png|svg)|(?:components|scenes)/[\w./-]+\.json)\z")) {
            Reply(ctx,404,"{}"); return;
        }
        if (name.Contains("..")) { Reply(ctx,403,"{}"); return; }
        var file = Path.Combine(root,name);
        if (!File.Exists(file)) { Reply(ctx,404,"{}"); return; }
        string type;
        switch(Path.GetExtension(name)) {
            case ".js": type="text/javascript";break;
            case ".css": type="text/css";break;
            case ".html": type="text/html";break;
            case ".png": type="image/png";break;
            case ".svg": type="image/svg+xml";break;
            default: type="application/json";break;
        }
        Send(ctx,200,type,File.ReadAllBytes(file));
    }

    static void Reply(BridgeRequest ctx,int code,string text) {
        Send(ctx,code,"application/json",Encoding.UTF8.GetBytes(text));
    }

    static void Send(BridgeRequest ctx,int code,string type,byte[] bytes) {
        ctx.ResponseHeaders["X-Frame-Options"]="DENY";
        ctx.ResponseHeaders["X-Content-Type-Options"]="nosniff";
        ctx.ResponseHeaders["Cache-Control"]="no-store";
        ctx.Respond(code,type,bytes);
    }
}
