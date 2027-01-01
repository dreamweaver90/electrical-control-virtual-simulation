param(
    [string]$Bin18,
    [string]$ClrMD="$env:USERPROFILE\.nuget\packages\microsoft.diagnostics.runtime\1.1.142101\lib\net45\Microsoft.Diagnostics.Runtime.dll",
    [string]$Roslyn="${env:ProgramFiles(x86)}\Microsoft Visual Studio\2022\BuildTools\MSBuild\Current\Bin\Roslyn\csc.exe",
    [string]$Runtime="$env:ProgramFiles\dotnet\shared\Microsoft.NETCore.App\5.0.14",
    [switch]$Publish,
    [switch]$BuildOnly
)
$ErrorActionPreference='Stop'
$bridgeDir=Split-Path -Parent $PSScriptRoot
$exe=Join-Path $bridgeDir 'PLCBridge.exe'
if (!$Bin18) {
    foreach ($hive in 'HKLM:\SOFTWARE\WOW6432Node','HKLM:\SOFTWARE') {
        $path=Join-Path $hive 'Microsoft\Windows\CurrentVersion\Uninstall\Siemens Installer Assistant - PLCSIM_V18'
        $root=Get-ItemPropertyValue -LiteralPath $path -Name InstallLocation -ErrorAction SilentlyContinue
        if ($root) { $Bin18=Join-Path $root 'resources\bin'; break }
    }
    if (!$Bin18) { throw 'Specify the V18 compile-time reference folder with -Bin18.' }
}
if (!(Test-Path -LiteralPath $ClrMD)) { throw 'Specify -ClrMD with Microsoft.Diagnostics.Runtime 1.1.142101 (net45).' }
if ((Get-FileHash -LiteralPath $ClrMD -Algorithm SHA256).Hash -ne '1F8B333DBE4C9EC7D70FEBF159962C7FD7424C870B4CF63532B7F73563316B6D') { throw 'Unexpected ClrMD dependency.' }
$compiler=Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$sources='ModernRuntime.cs','LocalBridge.cs','SimulatorDiscovery.cs','Program.cs','V16Messages.cs','V16Status.cs','LoopbackHttp.cs','BridgeSocket.cs' | ForEach-Object { Join-Path $PSScriptRoot $_ }
$Bin18=(Resolve-Path -LiteralPath $Bin18).Path
$refs=@('System.Private.CoreLib','System.Private.Uri','System.Runtime','System.Collections','System.Memory','System.Console','System.Linq','System.Net.Http','System.Text.RegularExpressions','System.Threading','System.Threading.Tasks','netstandard') | ForEach-Object {"/r:$Runtime\$_.dll"}
$refs+=@('Google.Protobuf','Grpc.Core.Api','Grpc.Net.Client','Siemens.Simatic.PlcSim.VplcApi') | ForEach-Object {"/r:$Bin18\$_.dll"}
$client=Join-Path ([IO.Path]::GetTempPath()) ("RuntimeClient-"+[guid]::NewGuid()+".dll")
try {
    & $Roslyn /nologo /noconfig /nostdlib+ /nowarn:1701 /target:library /optimize+ /codepage:65001 $refs "/out:$client" "$PSScriptRoot\RuntimeClient.cs"
    if ($LASTEXITCODE) { throw 'Runtime client build failed.' }
    & $compiler /nologo /codepage:65001 /target:winexe /platform:x64 /optimize+ "/win32icon:$PSScriptRoot\PLCBridge.ico" "/r:$ClrMD" "/resource:$ClrMD,Microsoft.Diagnostics.Runtime.dll" "/resource:$PSScriptRoot\ClrMD-LICENSE.txt,ClrMD-LICENSE.txt" /r:System.Runtime.Serialization.dll /r:System.ServiceModel.dll /r:System.Management.dll /r:System.Windows.Forms.dll /r:System.Drawing.dll "/resource:$client,RuntimeClient.dll" "/out:$exe" $sources
    if ($LASTEXITCODE) { throw 'C# build failed. Close PLCBridge before rebuilding.' }
} finally {
    if (Test-Path -LiteralPath $client) { Remove-Item -LiteralPath $client }
}
if ($Publish) {
    $release=Join-Path (Split-Path -Parent $bridgeDir) 'PLCBridge.exe'
    Copy-Item -LiteralPath $exe -Destination $release -Force
}
if (!$BuildOnly -and !$Publish) {
    Start-Process -FilePath $exe -WindowStyle Hidden
}
