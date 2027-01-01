using System;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Net;
using System.Runtime.InteropServices;
using System.Threading;
using Microsoft.Diagnostics.Runtime;

// V16 Compact view; V17 is probed using the same controller layout.
// Observe its existing controller via ClrMD, never replace the callback.
// No screenshots, debugging events, process suspension or memory dumps.
sealed class V16Status : IDisposable {
    const string Prefix="Siemens.Simatic.PlcSim.VplcApi.";
    const string Controller=Prefix+"SimulationController";
    readonly int hostPid;
    readonly Process panel;
    readonly DataTarget target;
    readonly ClrRuntime runtime;
    readonly object gate=new object();
    ulong controller, methodTable;
    bool closed;
    int busy;
    long nextPoll;
    long lastGood;
    volatile int mode=-1;
    volatile bool changed;
    public readonly string Address;

    public V16Status(int parent,int host,string bin) {
        hostPid=host;
        panel=Process.GetProcessById(parent);
        try {
            string expected=Path.Combine(bin,"Siemens.Simatic.PlcSim.Compact.exe");
            if(panel.SessionId!=Process.GetCurrentProcess().SessionId ||
               !String.Equals(panel.MainModule.FileName,expected,StringComparison.OrdinalIgnoreCase))
                throw new InvalidOperationException("Compact panel mismatch");
            target=DataTarget.AttachToProcess(parent,2000,AttachFlag.Passive);
            // Use the matching Windows .NET Framework DAC, never a downloaded DLL.
            string dac=Path.Combine(RuntimeEnvironment.GetRuntimeDirectory(),"mscordacwks.dll");
            runtime=target.ClrVersions.Single().CreateRuntime(dac,false);
            int initial;
            Address=Sample(out initial);
            mode=initial;
            lastGood=Stopwatch.GetTimestamp();
        } catch { Dispose(); throw; }
    }

    ClrObject FindController() {
        if(panel.HasExited) throw new IOException("Compact panel closed");
        ulong tag;
        if(controller!=0 && runtime.ReadPointer(controller,out tag) && tag==methodTable) {
            var cached=runtime.Heap.GetObject(controller);
            if(Matches(cached)) return cached;
        }
        // GC can relocate a managed object. Look it up again by type and
        // its owning runtime PID, never by a fixed address or window title.
        if(controller!=0) runtime.Flush();
        var heap=runtime.Heap;
        var type=heap.GetTypeByName(Controller);
        if(type!=null) foreach(var obj in heap.EnumerateObjects()) {
            if(obj.Type==null || obj.Type.MethodTable!=type.MethodTable || !Matches(obj)) continue;
            methodTable=type.MethodTable;
            controller=obj.Address;
            return obj;
        }
        throw new IOException("Compact controller not available");
    }

    bool Matches(ClrObject obj) {
        if(obj.Type==null || obj.Type.Name!=Controller) return false;
        var proc=obj.GetObjectField("RuntimeProcess");
        return !proc.IsNull && proc.Type.Name=="System.Diagnostics.Process" &&
               proc.GetField<int>("processId")==hostPid;
    }

    string Sample(out int flag) {
        var state=FindController().GetObjectField("<State>k__BackingField");
        if(state.IsNull || state.Type.Name!=Prefix+"SimulationRuntimeCallback")
            throw new IOException("Compact state not available");
        int op=state.GetField<int>("<OperatingMode>k__BackingField");
        flag=op==8 || op==9 || op==18 ? 1 : op>0 && op<=18 ? 0 : -1;
        var map=state.GetObjectField("NetworkAddress_");
        int count=map.GetField<int>("count");
        var entries=map.GetObjectField("entries");
        if(count<1 || count>32 || entries.IsNull || count>entries.Length) return null;
        var item=entries.Type.ComponentType;
        for(int i=0;i<count;i++) {
            ulong entry=entries.Type.GetArrayElementAddress(entries.Address,i);
            if((int)item.GetFieldByName("hashCode").GetValue(entry,true)<0 ||
               (int)item.GetFieldByName("key").GetValue(entry,true)!=1) continue;
            object value=item.GetFieldByName("value").GetValue(entry,true,true);
            if(value is ulong) {
                var text=runtime.Heap.GetObject((ulong)value);
                if(text.IsNull || text.Type.Name!="System.String") return null;
                value=text.Type.GetValue(text.Address);
            }
            string ip=value as string;
            IPAddress parsed;
            if(IPAddress.TryParse(ip,out parsed) && parsed.AddressFamily==System.Net.Sockets.AddressFamily.InterNetwork &&
               parsed.ToString()==ip) return ip;
        }
        return null;
    }

    // Synchronous address check when idle or before handing control to a page.
    public int Refresh() {
        lock(gate) {
            if(closed || changed) throw new IOException("Compact X1 unavailable");
            int flag;
            try {
                if(Sample(out flag)!=Address) {
                    changed=true;
                    throw new IOException("Compact X1 address changed");
                }
            } catch {
                mode=-1;
                methodTable=0;
                throw;
            }
            mode=flag;
            Interlocked.Exchange(ref lastGood,Stopwatch.GetTimestamp());
            return flag;
        }
    }

    public int Poll() {
        long now=Stopwatch.GetTimestamp();
        if(changed) throw new IOException("Compact X1 address changed");
        if(now>=nextPoll && Interlocked.CompareExchange(ref busy,1,0)==0) {
            nextPoll=now+Stopwatch.Frequency/4;
            ThreadPool.QueueUserWorkItem(_=>{
                try { Refresh(); }
                catch(Exception) { mode=-1; }
                finally { Interlocked.Exchange(ref busy,0); }
            });
        }
        long elapsed=now-Interlocked.Read(ref lastGood);
        if(elapsed>Stopwatch.Frequency*3) throw new IOException("Compact status unavailable");
        return elapsed>Stopwatch.Frequency ? -1 : mode;
    }

    public void Dispose() {
        lock(gate) {
            if(closed) return;
            closed=true;
            if(target!=null) target.Dispose();
            panel.Dispose();
        }
    }
}
