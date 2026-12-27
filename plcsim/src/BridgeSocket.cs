using System;
using System.Diagnostics;
using System.IO;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Text;

// Local RFC 6455 endpoint, no compression or extensions. The only application
// messages accepted from a browser are three small decimal input values.
sealed class BridgeSocket {
    readonly TcpClient client;
    readonly NetworkStream stream;
    readonly Stopwatch watch=Stopwatch.StartNew();
    readonly byte[] payload=new byte[125], mask=new byte[4], message=new byte[32];
    int partial;
    bool fragmented, closed;
    long nextPing=2000, sentAt;
    byte[] ping;

    public BridgeSocket(TcpClient tcp) {
        client=tcp;
        stream=tcp.GetStream();
    }

    public bool Upgrade(BridgeRequest req) {
        var h=req.Headers;
        string key=h["Sec-WebSocket-Key"];
        if(req.HttpMethod!="GET" || h["Sec-WebSocket-Version"]!="13" ||
           !String.Equals(h["Upgrade"],"websocket",StringComparison.OrdinalIgnoreCase) ||
           !Array.Exists((h["Connection"]??"").Split(','),x=>x.Trim().Equals("Upgrade",StringComparison.OrdinalIgnoreCase)) ||
           key==null || key.Length!=24) return false;
        try { if(Convert.FromBase64String(key).Length!=16) return false; }
        catch(FormatException) { return false; }
        string accept;
        using(var sha=SHA1.Create()) {
            accept=Convert.ToBase64String(sha.ComputeHash(Encoding.ASCII.GetBytes(key+"258EAFA5-E914-47DA-95CA-C5AB0DC85B11")));
        }
        var response=Encoding.ASCII.GetBytes("HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\n"+
            "Upgrade: websocket\r\nSec-WebSocket-Accept: "+accept+"\r\n\r\n");
        stream.Write(response,0,response.Length);
        client.ReceiveTimeout=2000;
        client.SendTimeout=1000;
        return true;
    }

    void Frame(int code,byte[] data,int size) {
        if(closed) return;
        if(size>125) throw new InvalidDataException();
        var bytes=new byte[size+2];
        bytes[0]=(byte)(128|code); bytes[1]=(byte)size;
        Buffer.BlockCopy(data,0,bytes,2,size);
        stream.Write(bytes,0,bytes.Length);
    }

    public void Send(string text) {
        var bytes=Encoding.UTF8.GetBytes(text);
        Frame(1,bytes,bytes.Length);
    }

    public void Close(int code) {
        if(closed) return;
        try { Frame(8,new byte[]{(byte)(code>>8),(byte)code},2); }
        catch(IOException) { }
        finally { closed=true; }
    }

    // The browser network stack replies to control frames even if page JS
    // has stopped running. Only a corresponding Pong clears the deadline.
    void Heartbeat() {
        long now=watch.ElapsedMilliseconds;
        if(ping!=null) {
            if(now-sentAt>=6000) { Close(4008); throw new IOException("Pong timeout"); }
        } else if(now>=nextPing) {
            ping=BitConverter.GetBytes(now);
            Frame(9,ping,ping.Length);
            sentAt=now;
            nextPing=now+2000;
        }
    }

    void Read(byte[] dst,int count) {
        for(int pos=0;pos<count;) {
            int n=stream.Read(dst,pos,count-pos);
            if(n==0) throw new EndOfStreamException();
            pos+=n;
        }
    }

    // Return null on timer expiry. Close, EOF and malformed data terminate
    // the session and release its inputs in the owner's finally block.
    public string Receive(int waitMs) {
        long end=watch.ElapsedMilliseconds+waitMs;
        do {
            Heartbeat();
            int wait=(int)Math.Max(0,end-watch.ElapsedMilliseconds);
            if(!client.Client.Poll(wait*1000,SelectMode.SelectRead)) return null;
            int first=stream.ReadByte(), len=stream.ReadByte();
            if(first<0 || len<0) throw new EndOfStreamException();
            int op=first&15, size=len&127;
            bool fin=(first&128)!=0;
            if((len&128)==0 || (first&112)!=0 || size>125 || (op>=8 && !fin)) {
                Close(1002); throw new InvalidDataException();
            }
            Read(mask,4); Read(payload,size);
            for(int i=0;i<size;i++) payload[i]^=mask[i%4];
            if(op==8) { Close(1000); throw new EndOfStreamException(); }
            if(op==9) Frame(10,payload,size);
            else if(op==10) {
                if(ping!=null && size==8 && BitConverter.ToInt64(payload,0)==sentAt) ping=null;
            } else {
                if(op!=(fragmented ? 0 : 1) || partial+size>message.Length) {
                    Close(1002); throw new InvalidDataException();
                }
                Buffer.BlockCopy(payload,0,message,partial,size);
                partial+=size;
                fragmented=!fin;
                if(fin) {
                    var result=Encoding.ASCII.GetString(message,0,partial);
                    partial=0;
                    return result;
                }
            }
        } while(watch.ElapsedMilliseconds<end);
        return null;
    }
}
