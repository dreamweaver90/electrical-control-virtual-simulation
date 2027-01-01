using System;
using System.Collections.Specialized;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Threading;
using System.Threading.Tasks;

// 静态网页、旧版 HTTP 接口及 WebSocket 共用本机端口。
sealed class BridgeRequest {
    public readonly string HttpMethod;
    public readonly Uri Url;
    public readonly bool IsLocal;
    public readonly NameValueCollection Headers, QueryString;
    public readonly NameValueCollection ResponseHeaders = new NameValueCollection();
    public bool Replied { get; private set; }
    readonly TaskCompletionSource<byte[]> pending;

    public BridgeRequest(string method, Uri url, NameValueCollection headers) {
        HttpMethod=method; Url=url; Headers=headers; IsLocal=true;
        pending=new TaskCompletionSource<byte[]>();
        QueryString=new NameValueCollection();
        if(url.Query.Length>1) foreach(var field in url.Query.Substring(1).Split('&')) {
            int n=field.IndexOf('=');
            if(n>0) QueryString.Add(Uri.UnescapeDataString(field.Substring(0,n)),
                Uri.UnescapeDataString(field.Substring(n+1)));
        }
    }

    // watch 请求可由另一个会话稍后完成，网络写操作留在本连接的线程执行。
    public byte[] WaitForReply() { return pending.Task.Result; }

    public void Respond(int code,string type,byte[] bytes) {
        Replied=true;
        var head=new StringBuilder("HTTP/1.1 ").Append(code).Append(code==200 ? " OK\r\n" : " \r\n");
        head.Append("Content-Type: ").Append(type).Append("\r\n");
        if(code!=204) head.Append("Content-Length: ").Append(bytes.Length).Append("\r\n");
        foreach(string key in ResponseHeaders)
            head.Append(key).Append(": ").Append(ResponseHeaders[key]).Append("\r\n");
        head.Append("\r\n");
        byte[] prefix=Encoding.ASCII.GetBytes(head.ToString());
        byte[] message=new byte[prefix.Length+bytes.Length];
        Buffer.BlockCopy(prefix,0,message,0,prefix.Length);
        Buffer.BlockCopy(bytes,0,message,prefix.Length,bytes.Length);
        pending.SetResult(message);
    }
}

// 仅接受本机网页使用的无请求体 HTTP/1.1 子集。复用连接，避免每次扫描重新握手。
sealed class LoopbackHttp {
    readonly TcpListener server;
    readonly Uri origin;
    readonly Action<BridgeRequest> dispatch;
    readonly SemaphoreSlim slots=new SemaphoreSlim(32);
    volatile bool stopping;

    public LoopbackHttp(Uri origin,Action<BridgeRequest> dispatch) {
        this.origin=origin;
        this.dispatch=dispatch;
        server=new TcpListener(IPAddress.Loopback,origin.Port);
        server.ExclusiveAddressUse=true;
    }

    public void Start() {
        server.Start();
        new Thread(Accept) { IsBackground=true }.Start();
    }

    public void Stop() { stopping=true; server.Stop(); }

    void Accept() {
        while(!stopping) {
            try {
                var client=server.AcceptTcpClient();
                if(!slots.Wait(0)) { client.Close(); continue; }
                new Thread(()=>Serve(client)) { IsBackground=true }.Start();
            } catch(ObjectDisposedException) { return; }
              catch(SocketException ex) { if(!stopping) { LocalBridge.Log("监听异常  "+ex.SocketErrorCode); Thread.Sleep(100); } }
        }
    }

    void Serve(TcpClient client) {
        try {
            using(client) {
                client.NoDelay=true;
                client.ReceiveTimeout=10000; client.SendTimeout=5000;
                var stream=client.GetStream();
                byte[] buffer=new byte[16384];
                while(!stopping) {
                    var req=ReadRequest(stream,buffer);
                    if(req==null) return;
                    if(req.Url.AbsolutePath=="/api/plcsim/ws") {
                        if(LocalBridge.Upgrade(req,client)) return;
                    } else dispatch(req);
                    byte[] message=req.WaitForReply();
                    stream.Write(message,0,message.Length);
                    if(String.Equals(req.Headers["Connection"],"close",StringComparison.OrdinalIgnoreCase)) return;
                }
            }
        } catch(IOException) { }
          catch(SocketException) { }
          catch(Exception ex) { LocalBridge.Log("网页连接异常  "+ex.GetBaseException().GetType().Name); }
        finally { slots.Release(); }
    }

    BridgeRequest ReadRequest(NetworkStream stream,byte[] buffer) {
        int used=0;
        while(used<buffer.Length) {
            int n=stream.Read(buffer,used,buffer.Length-used);
            if(n==0) return null;
            used+=n;
            if(used>=4 && buffer[used-4]==13 && buffer[used-3]==10 &&
                buffer[used-2]==13 && buffer[used-1]==10) break;
        }
        var lines=Encoding.ASCII.GetString(buffer,0,used).Split(new[]{"\r\n"},StringSplitOptions.None);
        if(lines.Length<4 || lines[lines.Length-1]!="" || lines[lines.Length-2]!="") return null;
        var first=lines[0].Split(' ');
        if(first.Length!=3 || first[2]!="HTTP/1.1" || !first[1].StartsWith("/") ||
            first[1].StartsWith("//") || first[1].Contains("\\") || first[1].Contains("#")) return null;
        Uri url;
        if(!Uri.TryCreate(origin,first[1],out url) || url.Authority!=origin.Authority) return null;
        var headers=new NameValueCollection();
        for(int i=1;i<lines.Length-2;i++) {
            var s=lines[i];
            int colon=s.IndexOf(':');
            if(colon<1 || s.IndexOfAny(new[]{'\r','\n','\0'})>=0) return null;
            var name=s.Substring(0,colon);
            if(name.Trim()!=name || headers[name]!=null) return null;
            headers.Add(name,s.Substring(colon+1).Trim());
        }
        if(headers["Transfer-Encoding"]!=null || headers["Expect"]!=null ||
           (headers["Content-Length"]!=null && headers["Content-Length"]!="0")) return null;
        return new BridgeRequest(first[0],url,headers);
    }
}
