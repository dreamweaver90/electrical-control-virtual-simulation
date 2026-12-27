# 联调程序和变量表

仅供开发时验证虚拟 CPU 之间的独立通信。两个 SCL 文件各自包含主程序，分别用于不同的测试工程。请在博途中建立下表所列的 Bool 变量，按对应测试下载到虚拟 CPU 并切到 RUN。

| 文件 | 输入 | 输出 |
|---|---|---|
| [Traffic.scl](Traffic.scl) | I0.0 为 TrafficEnable | Q0.0～Q0.5 依次为 EW_Red、EW_Yellow、EW_Green、NS_Red、NS_Yellow、NS_Green |
| [LogicB.scl](LogicB.scl) | I0.0 为 ButtonA，I0.1 为 ButtonB | Q0.0 为 XorLamp，Q0.1 为 AndLamp，Q0.2 为 ReadyLamp |

**以下脚本会接管指定实例、改变输入并在结束时请求清零。** 仅在允许重置输入的本机测试环境使用。启动 PLCBridge 后，从项目根目录使用 Node.js 24 运行。

- [双实例验证](../../tests/dual-plcsim.mjs)使用 `node tests/dual-plcsim.mjs`。地址 `192.168.0.1` 运行 Traffic，`192.168.0.2` 运行 LogicB。保留 `192.168.0.99` 未使用，以测试地址不匹配。
- [跨版本验证](../../tests/mixed-plcsim.mjs)使用 `node tests/mixed-plcsim.mjs 192.168.0.1 192.168.0.2 192.168.0.20`。第一台用简单的 I0.0 控制 Q0.0，其余运行 LogicB。只有两台时去掉最后一个地址。

Traffic 未使能时 QB0 为 9，使能后依次为 9、12、10、9、33、17，循环执行。LogicB 在两个输入均关闭、仅一个接通、两个均接通时，QB0 分别为 4、1、2。
