# Run the compiled HTTP/WebSocket listener on a temporary
# loopback port. No PLC address or input is sent, so discovery never starts.
param([string]$BridgePath=(Join-Path $PSScriptRoot '..\PLCBridge.exe'))
$ErrorActionPreference='Stop'
$asm=[Reflection.Assembly]::Load([IO.File]::ReadAllBytes((Resolve-Path -LiteralPath $BridgePath).Path))
$bridge=$asm.GetType('LocalBridge',$true)
$http=$asm.GetType('LoopbackHttp',$true)
$ctor=$http.GetConstructors()[0]
$dispatch=[Delegate]::CreateDelegate($ctor.GetParameters()[1].ParameterType, $bridge.GetMethod('Dispatch',[Reflection.BindingFlags]'NonPublic,Static'))
$listener=$ctor.Invoke(@([Uri]'http://127.0.0.1:0', $dispatch))

function Test-BridgeOrigin([string]$Origin,[int]$Expected,[string]$Authority='127.0.0.1:18117',[switch]$Legacy) {
    $tcp=[Net.Sockets.TcpClient]::new()
    try {
        $tcp.Connect([Net.IPAddress]::Loopback,$endpoint.Port)
        $tcp.ReceiveTimeout=3000
        $stream=$tcp.GetStream()
        $lines=if($Legacy){@('OPTIONS /api/plcsim HTTP/1.1','Connection: close','Access-Control-Request-Method: POST')}
               else {@('GET /api/plcsim/ws HTTP/1.1','Connection: Upgrade','Upgrade: websocket',
                       'Sec-WebSocket-Version: 13','Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==')}
        $lines+="Host: $Authority"
        if($Origin){$lines+="Origin: $Origin"}
        $data=[Text.Encoding]::ASCII.GetBytes(($lines -join "`r`n")+"`r`n`r`n")
        $stream.Write($data,0,$data.Length)
        $reader=[IO.StreamReader]::new($stream,[Text.Encoding]::ASCII)
        $status=$reader.ReadLine()
        if($status -notlike "HTTP/1.1 $Expected *"){throw "$Authority $Origin expected $Expected, got '$status'"}
    } finally { $tcp.Dispose() }
}

$listener.Start()
try {
    $endpoint=$http.GetField('server','NonPublic,Instance').GetValue($listener).LocalEndpoint
    if(!$endpoint.Address.Equals([Net.IPAddress]::Loopback)){throw 'Non-loopback listener'}
    foreach($site in 'https://leng1990.com','http://127.0.0.1:18117','http://127.0.0.1:8000',
            'http://127.0.0.1:8001','http://localhost:8000','http://localhost:8001') {
        Test-BridgeOrigin $site 101
    }
    foreach($site in 'http://leng1990.com','https://www.leng1990.com','https://leng1990.com:8000',
            'https://leng1990.com.example.org','null','') {
        Test-BridgeOrigin $site 403
    }
    Test-BridgeOrigin 'https://leng1990.com' 403 -Authority 'example.org'
    Test-BridgeOrigin 'https://leng1990.com' 403 -Legacy
    Test-BridgeOrigin 'http://localhost:8001' 200 -Legacy
    'PLCBridge '+$asm.GetName().Version+' loopback, origin, Host and legacy HTTP checks passed'
} finally { $listener.Stop() }
