# Offline checks against locally installed protobuf types. PowerShell 7+.
# Does not open PLCSIM or connect to a PLC.
param(
    [int[]]$Versions=@(18,20),
    [string]$BridgePath=(Join-Path $PSScriptRoot '..\PLCBridge.exe')
)
$ErrorActionPreference='Stop'
$exe=[Reflection.Assembly]::Load([IO.File]::ReadAllBytes((Resolve-Path -LiteralPath $BridgePath).Path))
foreach($resource in 'RuntimeClient.dll','Microsoft.Diagnostics.Runtime.dll','ClrMD-LICENSE.txt') {
    if($resource -notin $exe.GetManifestResourceNames()){ throw "Missing resource $resource" }
}
if($exe.GetReferencedAssemblies().Name -match '^Siemens\.') { throw 'Bridge needs an external Siemens library at startup' }

foreach($v in $Versions) {
    $root=$null
    foreach($hive in 'HKLM:\SOFTWARE\WOW6432Node','HKLM:\SOFTWARE') {
        $key=Join-Path $hive "Microsoft\Windows\CurrentVersion\Uninstall\Siemens Installer Assistant - PLCSIM_V$v"
        $root=Get-ItemPropertyValue -LiteralPath $key -Name InstallLocation -ErrorAction SilentlyContinue
        if($root){ break }
    }
    if(!$root){throw "PLCSIM V$v installation record missing"}
    $bin=Join-Path $root 'resources\bin'
    $ctx=[System.Runtime.Loader.AssemblyLoadContext]::new("test$v",$true)
    $stream=$exe.GetManifestResourceStream('RuntimeClient.dll')
    try {
        foreach($lib in 'Google.Protobuf','Grpc.Core.Api','Siemens.Simatic.PlcSim.VplcApi'){
            $api=$ctx.LoadFromAssemblyPath("$bin\$lib.dll")
        }
        $client=$ctx.LoadFromStream($stream).GetType('RuntimeClient')
        $modeType=$api.GetType('PlcSim.VplcApi.OperatingMode')
        $updateType=$api.GetType('PlcSim.VplcApi.StatusUpdate')
        $responseType=$api.GetType('PlcSim.VplcApi.GetCurrentStateResponse')
        $cases=@{NotSupported=-1; Run=1; Stop=0; RunRedundant=1; RunOdis=1}
        foreach($mode in $cases.Keys){
            $resp=[Activator]::CreateInstance($responseType)
            $op=[Activator]::CreateInstance($updateType)
            $op.OperatingMode=[Enum]::Parse($modeType,$mode)
            $resp.State.Add($op)
            $network=[Activator]::CreateInstance($updateType)
            $network.NetworkAddresses='2|IP=10.0.0.3;1|IP=192.168.0.33'
            $resp.State.Add($network)
            if($client.GetMethod('Address').Invoke($null,@($resp)) -ne '192.168.0.33'){throw "V$v X1 failed"}
            if($client.GetMethod('RunFlag').Invoke($null,@($resp)) -ne $cases[$mode]){throw "V$v $mode failed"}
        }
        "V$v X1 and operating mode checks passed"
    } finally {
        $stream.Dispose()
        $ctx.Unload()
    }
}
