# PLCBridge 开发与验证

## 构建单文件

在项目根目录使用 PowerShell 运行 [Build-PLCBridge.ps1](Build-PLCBridge.ps1)。学生机无需运行构建脚本。

```powershell
.\plcsim\src\Build-PLCBridge.ps1 -BuildOnly
.\tests\plcsim-status.ps1 -BridgePath .\plcsim\PLCBridge.exe
.\tests\plcsim-origins.ps1 -BridgePath .\plcsim\PLCBridge.exe
```

第一条命令生成 `plcsim\PLCBridge.exe`。第二条命令使用 PowerShell 7 和本机 V18、V20 程序集，离线检查嵌入资源、X1 地址解析和模式识别。只安装一个版本时可传 `-Versions 18` 或 `-Versions 20`。省略 `-BridgePath` 时检查项目根目录的发行文件。

第三条命令用 PowerShell 7 在临时回环端口上验证编译后的 WebSocket 握手和旧版 HTTP 访问限制。测试不传 PLC 地址，不连接仿真器。在线站点只使用 WebSocket，旧版 HTTP 接口仍限本机来源。

使用 `-Publish` 重新构建并同步到项目根目录。单独运行构建脚本、不加任何开关时，编译成功后会启动本地副本。更新前请退出正在占用目标文件的程序。

编译主程序需要 .NET Framework 4.x 的 x64 编译器，其他依赖可用以下参数指定。

| 参数 | 内容 |
|---|---|
| `-Bin18` | V18 的 `resources\bin` 目录，默认从安装记录定位。仅编译客户端时需要 V18 引用。 |
| `-Roslyn` | Visual Studio Build Tools 的 Roslyn `csc.exe` 完整路径。 |
| `-Runtime` | .NET 5 运行库目录，默认版本为 5.0.14。 |
| `-ClrMD` | [Microsoft.Diagnostics.Runtime 1.1.142101](https://www.nuget.org/packages/Microsoft.Diagnostics.Runtime/1.1.142101) 的 net45 DLL 完整路径。默认使用用户 NuGet 缓存。 |

脚本校验 ClrMD 文件哈希，随后将 DLL、[MIT 许可证](ClrMD-LICENSE.txt)及单独编译的客户端一起嵌入 EXE。西门子运行库由使用者的本机安装提供。

## 数据交换

- [程序入口](Program.cs)负责单实例、托盘菜单、日志和网页目录识别。[本机监听器](LoopbackHttp.cs)提供静态网页、[WebSocket](BridgeSocket.cs) 和旧版 HTTP 接口。
- [网页通信模块](../../js/plcsim-link.js)连接 `ws://127.0.0.1:18117/api/plcsim/ws?ip=192.168.0.1&i=0&q=0&a=64`。每台网页 PLC 建立一个连接。输入帧为十进制文本 `di,ai0,ai1`，例如 `1,13824,0`。返回示例为 `{"q":12,"run":true,"inputWarning":false}`。DI 占 14 位，Q 占 10 位，运行状态未知时 `run` 为 `null`。
- [通信循环](LocalBridge.cs)按 20 ms 目标周期读取 Q。输入变化时立即写入，保持时约每 250 ms 刷新。DI 和 Q 从低地址字节的第 0 位开始映射，两个 AI 字分别按高字节在前传输。
- 网页失焦会松开自复位按钮。浏览器暂停页面计算时，通信程序保持最近的有效输入，页面恢复显示后同步。Ping 间隔约 2 秒，等待 Pong 超过 6 秒则释放。正常断开或断电时请求清零输入。同 IP 被接管时旧连接收到关闭码 `4409`。
- V16 通过本机 WCF 命名管道和[消息定义](V16Messages.cs)调用 `SetValues`、`ReadOutput`。[状态读取](V16Status.cs)通过 ClrMD 只读获取仿真面板已有的 X1 地址和运行模式，约每 250 ms 更新。V16 有时返回 `AddressOutOfRange`，需用监控表核实具体输入。
- [V18、V20 适配](ModernRuntime.cs)按需启动本机 .NET 子进程。[客户端](RuntimeClient.cs)通过本机 gRPC 和 Protobuf 调用 `GetCurrentState`、`SetProcessValue` 和 `ReadOutput`，约每 200 ms 更新运行模式。断开后释放对应的子进程。
- 网页协议由本项目定义。PLCSIM 内部接口根据本机安装文件和联调结果适配，版本更新可能影响兼容性。周期 I/O 不使用博途 Openness。

## 验证范围

日常回归可在项目根目录运行 `node --test --test-isolation=none tests/*.test.mjs`。这些测试在内存中搭建测试回路，无需启动 PLCSIM。

网页仿真中同组 PNP 输出并接时，任一路导通可使节点带电，各 Q 指示灯仍独立显示指令。导通的 Q 直连 3M 会触发仿真短路提示。网页不模拟晶体管损坏，也不将短路诊断写回 PLCSIM。

需要真实交换虚拟 CPU 的 I/O 时，参见[联调程序和变量表](../test-programs/IO.md)。
