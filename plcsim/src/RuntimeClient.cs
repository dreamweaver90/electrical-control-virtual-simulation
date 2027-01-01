// Compiled against V18's generated protobuf types. The installed V18/V20
// client assemblies are resolved by the matching dotnet worker, never redistributed.
using System;
using System.Linq;
using System.Net.Http;
using System.Text.RegularExpressions;
using Google.Protobuf;
using Grpc.Net.Client;
using PlcSim.VplcApi;

public static class RuntimeClient {
    static DateTime Deadline() => DateTime.UtcNow.AddMilliseconds(650);
    static ProcessValue Input(int offset, int first, int second) {
        return new ProcessValue {
            Address=new ProcessAddress {
                IsPeripheral=true,
                Bare=new ProcessAddress.Types.Bare { Area=RuntimeArea.Input, ByteOffset=(ulong)offset }
            },
            Value=ByteString.CopyFrom(new byte[]{(byte)first,(byte)second})
        };
    }

    // Each worker serves a single CPU. Read state separately so periodic status
    // queries cannot stall the 20 ms I/O scan.
    static int running = -1;
    static long nextState;
    static string address;
    public static string Address(GetCurrentStateResponse current) {
        string addresses=String.Join(" ",current.State.Select(s=>s.NetworkAddresses));
        var match=Regex.Match(addresses,@"(?:^|[\s;,])1\|IP=(\d{1,3}(?:\.\d{1,3}){3})(?![\d.])");
        return match.Success ? match.Groups[1].Value : "-";
    }
    static System.Threading.Tasks.Task<int> pendingState;
    public static int RunFlag(GetCurrentStateResponse current) {
        int result=-1;
        foreach(var s in current.State) {
            var mode=s.OperatingMode;
            if(mode==OperatingMode.NotSupported) continue;
            result=(mode==OperatingMode.Run || mode==OperatingMode.RunRedundant ||
                    mode==OperatingMode.RunOdis) ? 1 : 0;
        }
        return result;
    }
    static int ReadRun(RuntimeSvc.RuntimeSvcClient api) {
        if(pendingState!=null && pendingState.IsCompleted) {
            running=pendingState.Result;
            pendingState=null;
            if(running==-2) throw new InvalidOperationException("PLCSIM X1 address changed");
        }
        if(pendingState==null && Environment.TickCount64>=nextState) {
            nextState=Environment.TickCount64+200;
            pendingState=System.Threading.Tasks.Task.Run(()=>{
                try {
                    var current=api.GetCurrentState(new GetCurrentStateRequest(), deadline:Deadline());
                    string x1=Address(current);
                    return x1==address ? RunFlag(current) : -2;
                }
                catch(Exception) { return -1; }
            });
        }
        return running;
    }

    static string Execute(RuntimeSvc.RuntimeSvcClient api, string command) {
        if(command=="IP" || command=="STATE") {
            var current=api.GetCurrentState(new GetCurrentStateRequest(),deadline:Deadline());
            running=RunFlag(current);
            nextState=Environment.TickCount64+200;
            if(command=="STATE") {
                if(Address(current)!=address) throw new InvalidOperationException("PLCSIM X1 address changed");
                pendingState=null;
                return running.ToString();
            }
            address=Address(current);
            return address;
        }
        var v=command.Split(' ').Select(int.Parse).ToArray();
        if(v.Length==1 && v[0]>=0 && v[0]<=1022) {
            var q=api.ReadOutput(new ReadOutputRequest {ByteOffset=(ulong)v[0],ByteCount=2},deadline:Deadline()).Value;
            if(q.Length!=2) throw new InvalidOperationException("Missing Q");
            return (q[0]|((q[1]&3)<<8)).ToString()+" "+ReadRun(api);
        }
        if(v.Length!=5 || v[0]<0 || v[0]>1022 || v[1]<0 || v[1]>1020 ||
            v[2]<0 || v[2]>16383 || v[3]<0 || v[3]>27648 || v[4]<0 || v[4]>27648)
            throw new ArgumentException("Invalid input");
        var req=new SetProcessValueRequest();
        req.Set.Add(Input(v[0],v[2],v[2]>>8));
        req.Set.Add(Input(v[1],v[3]>>8,v[3]));
        req.Set.Add(Input(v[1]+2,v[4]>>8,v[4]));
        var result=api.SetProcessValue(req,deadline:Deadline()).Result;
        if(result.Count!=3) throw new InvalidOperationException("Missing I status");
        return String.Join(",",result);
    }

    public static void Run(int port) {
        using(var http=new SocketsHttpHandler {UseProxy=false,AllowAutoRedirect=false})
        using(var channel=GrpcChannel.ForAddress("http://127.0.0.1:"+port,new GrpcChannelOptions{HttpHandler=http})) {
            var api=new RuntimeSvc.RuntimeSvcClient(channel);
            string command;
            while((command=Console.ReadLine())!=null) Console.WriteLine(Execute(api,command));
        }
    }
}
