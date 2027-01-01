# PowerShell 7 on Windows. Offline checks only, no real PLCSIM or tray instance.
param([string]$BridgePath=(Join-Path $PSScriptRoot '..\PLCBridge.exe'))
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Windows.Forms
$exe=(Resolve-Path -LiteralPath $BridgePath).Path
$asm=[Reflection.Assembly]::LoadFrom($exe)
$static=[Reflection.BindingFlags]'Static,Public,NonPublic'
$instance=[Reflection.BindingFlags]'Instance,Public,NonPublic'
$bridge=$asm.GetType('LocalBridge',$true)
$program=$asm.GetType('Program',$true)
$versions=$asm.GetType('ModernRuntime',$true)
foreach($version in 16,17,18,19,20) {
    $actual=$versions.GetMethod('HostVersion',$static).Invoke($null,@(($version*100)))
    $expected=if($version -eq 19){0}else{$version}
    if($actual -ne $expected){throw "V$version host mapping"}
    if($versions.GetMethod('IsCompact',$static).Invoke($null,@($actual)) -ne ($version -in 16,17)){throw "V$version protocol"}
}
$icon=[Drawing.Icon]::ExtractAssociatedIcon($exe)
if(!$icon){throw 'No executable icon'}
$icon.Dispose()

# Exercise the real scan loop with an in-memory input echo. The fake is not a WCF channel.
Add-Type -ReferencedAssemblies $exe,System.Collections,mscorlib -TypeDefinition @'
using System.Collections.Generic;
using BridgeV16;
public sealed class TestCompact : ISim {
    public int writes, reads;
    public byte state;
    public byte[] ReadOutput(ulong offset,ulong length) { reads++; return new byte[]{state,0}; }
    public List<SetValueResult> SetValues(ProcessValue[] values) {
        writes++;
        state=values[0].Value[0];
        return new List<SetValueResult>{SetValueResult.Success,SetValueResult.Success,SetValueResult.Success};
    }
}
'@
function Test-MenuRows([string[]]$Rows) {
    $program.GetMethod('RefreshConnections',$static).Invoke($null,@($menu))
    if($menu.Items.Count -ne $Rows.Count+3){throw 'Unexpected menu size'}
    for($i=0;$i -lt $Rows.Count;$i++){
        $item=$menu.Items[$i]
        if($item.Enabled -or $item.Text -cne $Rows[$i]){throw "Wrong menu row $($item.Text)"}
    }
    if($menu.Items[$Rows.Count+1].Text -ne '查看日志' -or $menu.Items[$Rows.Count+2].Text -ne '退出通信程序'){throw 'Wrong tray commands'}
}
$menu=$program.GetMethod('CreateMenu',$static).Invoke($null,@())
$log=[IO.Path]::GetTempFileName()
$logProperty=$program.GetProperty('LogFile',$static)
$original=$logProperty.GetValue($null)
try {
    $logProperty.SetValue($null,$log)
    $ctor=$bridge.GetConstructors($instance)[0]
    $channel=$bridge.GetField('channel',$instance)
    Test-MenuRows @('未连接 PLCSIM')
    $gate=$bridge.GetField('Bindings',$static).GetValue($null)
    $a=$ctor.Invoke(@('192.168.0.1','01',16))
    $b=$ctor.Invoke(@('192.168.0.2','02',17))
    $simA=[TestCompact]::new()
    $simB=[TestCompact]::new()
    $channel.SetValue($a,$simA)
    $channel.SetValue($b,$simB)
    function Register-TestDevice($device) {
        [Threading.Monitor]::Enter($gate)
        try { $bridge.GetMethod('Publish',$static).Invoke($null,@($device)) }
        finally { [Threading.Monitor]::Exit($gate) }
    }
    function Connect-TestWeb($device,$client,[int]$offset=0) {
        $bridge.GetMethod('Claim',$instance).Invoke($device,@($client,'https://leng1990.com',$true,$offset,0,64))
    }
    function Test-Idle {
        for($k=0;$k -lt 3;$k++){ $bridge.GetMethod('CheckIdle',$static).Invoke($null,@($null)) }
    }
    function Send-TestInput($device,[int]$value) {
        $response=$bridge.GetMethod('ExchangeIO',$instance).Invoke($device,@($value,13824,27648))
        if(($response | ConvertFrom-Json).q -ne $value){throw 'Echo mismatch'}
    }
    Register-TestDevice $a
    Register-TestDevice $b
    $rowA='PLCSIM V16：192.168.0.1    '
    $rowB='PLCSIM V17：192.168.0.2    '
    Test-MenuRows @(($rowB+'等待连接'),($rowA+'等待连接'))
    Test-Idle
    if($simA.writes+$simB.writes+$simA.reads+$simB.reads -ne 0){throw 'Idle I/O before a page connected'}
    Connect-TestWeb $a 'page1'
    Test-MenuRows @(($rowB+'等待连接'),($rowA+'已联机'))
    $before=[IO.File]::ReadAllText($log)
    foreach($i in 0,1,2,3,255){ Send-TestInput $a $i }
    if([IO.File]::ReadAllText($log) -cne $before){throw 'Scan wrote to the log'}
    Connect-TestWeb $a 'page2'
    if($simA.state -ne 255 -or $simA.writes -ne 5){throw 'Takeover caused a pulse'}
    Send-TestInput $a 255
    if($simA.writes -ne 6){throw 'New owner must send its first input'}
    $release=$bridge.GetMethod('Release',$instance)
    $release.Invoke($a,@($true))
    $release.Invoke($a,@($true))
    Test-MenuRows @(($rowB+'等待连接'),($rowA+'等待连接'))
    if($simA.state -ne 0 -or $simA.writes -ne 7){throw 'Expected one reset at release'}
    $simA.state=42
    Test-Idle
    if($simA.state -ne 42 -or $simA.writes -ne 7){throw 'Background scan overwrote a manual value'}
    Connect-TestWeb $a 'page3' 2
    Send-TestInput $a 1
    if($simA.writes -ne 8){throw 'Reconnect failed'}
    Connect-TestWeb $b 'page4'
    Send-TestInput $b 2
    Test-MenuRows @(($rowB+'已联机'),($rowA+'已联机'))
    $disconnect=$bridge.GetMethod('Disconnect',$instance)
    $disconnect.Invoke($b,@())
    Test-MenuRows @(($rowA+'已联机'))
    if($simB.writes -ne 1){throw 'A lost simulator must not receive another write'}
    $release.Invoke($a,@($true))
    $disconnect.Invoke($a,@())
    Test-MenuRows @('未连接 PLCSIM')
    $lines=[IO.File]::ReadAllLines($log)
    foreach($event in '仿真器已连接','网页 PLC 已连接','网页 PLC 已断开','仿真器已断开'){
        $wanted=if($event.StartsWith('网页')){4}else{2}
        if(@($lines -match "^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d\.\d{3}  $event  PLCSIM V1[67]：").Count -ne $wanted){throw "Missing event $event"}
    }
    if($lines.Count -ne 13 -or @($lines -match '网页 PLC 接管').Count -ne 1){throw 'Unexpected log events'}
    'Version mapping, tray, idle read-only, takeover, release, rebind and separate log events passed'
    # End-to-end WebSocket on a temporary port, connected only to in-memory simulators.
    $http=$asm.GetType('LoopbackHttp',$true)
    $httpCtor=$http.GetConstructors()[0]
    $dispatch=[Delegate]::CreateDelegate($httpCtor.GetParameters()[1].ParameterType, $bridge.GetMethod('Dispatch',$static))
    $listener=$httpCtor.Invoke(@([Uri]'http://127.0.0.1:0', $dispatch))
    $listener.Start()
    $deadline=[Threading.CancellationTokenSource]::new(6500)
    $web1=[Net.WebSockets.ClientWebSocket]::new()
    $web2=[Net.WebSockets.ClientWebSocket]::new()
    try {
        $port=$http.GetField('server',$instance).GetValue($listener).LocalEndpoint.Port
        $ip='192.168.0.9'
        $older=$ctor.Invoke(@($ip,'03',16))
        $newer=$ctor.Invoke(@($ip,'04',17))
        $left=[TestCompact]::new()
        $right=[TestCompact]::new()
        $channel.SetValue($older,$left)
        $channel.SetValue($newer,$right)
        Register-TestDevice $newer
        Register-TestDevice $older
        $url=[Uri]("ws://127.0.0.1:$port/api/plcsim/ws?ip="+$ip+"&i=2&q=4&a=64")
        $buffer=[ArraySegment[byte]]::new([byte[]]::new(512))
        foreach($web in $web1,$web2) {
            $web.Options.SetRequestHeader('Host','127.0.0.1:18117')
            $web.Options.SetRequestHeader('Origin','https://leng1990.com')
            $null=$web.ConnectAsync($url,$deadline.Token).GetAwaiter().GetResult()
            $sample=[ArraySegment[byte]]::new([Text.Encoding]::ASCII.GetBytes('7,123,456'))
            $null=$web.SendAsync($sample,'Text',$true,$deadline.Token).GetAwaiter().GetResult()
            $frame=$web.ReceiveAsync($buffer,$deadline.Token).GetAwaiter().GetResult()
            $reply=[Text.Encoding]::UTF8.GetString($buffer.Array,0,$frame.Count) | ConvertFrom-Json
            if($reply.q -ne 7 -or $left.writes -ne 0){throw 'WebSocket selected wrong device'}
        }
        $closed=$web1.ReceiveAsync($buffer,$deadline.Token).GetAwaiter().GetResult()
        if([int]$closed.CloseStatus -ne 4409){throw "Expected takeover, got $($closed.CloseStatus)"}
        $null=$web2.CloseAsync('NormalClosure','',$deadline.Token).GetAwaiter().GetResult()
        Test-MenuRows @(('PLCSIM V17：'+$ip+'    等待连接'),('PLCSIM V16：'+$ip+'    等待连接'))
        if($right.state -ne 0 -or $left.writes -ne 0){throw 'WebSocket close did not release correct inputs'}
        $writes=$right.writes
        $bridge.GetMethod('StopDiscovery',$static).Invoke($null,@())
        if($right.writes -ne $writes -or $left.writes -ne 0){throw 'Stopping an idle bridge must not write inputs'}
        Test-MenuRows @('未连接 PLCSIM')
        'WebSocket: same-IP selection, takeover 4409 and return to standby passed'
    } finally {
        $web1.Dispose()
        $web2.Dispose()
        $deadline.Dispose()
        $listener.Stop()
    }
} finally {
    $logProperty.SetValue($null,$original)
    $menu.Dispose()
    Remove-Item -LiteralPath $log
}
