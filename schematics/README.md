# 电气原理图生成器

`draw_schematics.py` 用 Python 直接生成黑白线条 SVG 原理图，风格参照电气制图讲义：
三相主电路在上方/左侧，控制电路采用上 L、下 N 的竖直支路；触点旁弧线表示延时触点，
带 X 的矩形线圈表示通电延时时间继电器。

同一套绘图库已注册为 DSH skill：`electrical-schematic-drawing`
（`C:\Users\Administrator\.dsh\skills\electrical-schematic-drawing\SKILL.md`）。
以后画新原理图可直接让我用该 skill。

## 文件

- `schematic_lib.py`：可复用的绘图基元（导线、触点、线圈、时间继电器、三极开关、热继电器、电动机）。
- `draw_schematics.py`：两张图的坐标与逻辑定义，同时是模板示例。
- 输出：`output/电气原理图1-2/电气原理图1.svg`、`电气原理图2.svg`（SVG 为矢量图，可任意缩放）。

## 重新生成

在项目根目录执行：

```powershell
python schematics/draw_schematics.py
```

PNG 由浏览器打开 SVG 后截图得到（本次已生成在同目录）。

也可以用已注册 skill 里的同一套脚本重新生成：

```powershell
python "C:\Users\Administrator\.dsh\skills\electrical-schematic-drawing\examples\two_sequence_schematics.py" --out "output\电气原理图1-2"
```

## 逻辑摘要

- 图 1：SB1 启动 KM1/KM2；SB2 使 KM1 断电、KM3 通电；KT1 延时 5 s 后 KM2 断电、KM1 通电；
  KT2 再延时 5 s 后 KM1/KM3 断电。
- 图 2：SB1 启动 KM1/KM2；SB2 使 KM1 断电、KM3 通电；KT1 延时 5 s 后 KM2/KM3 断电、KM1 通电；
  KT2 再延时 5 s 后 KM1 断电。
- 两图公用：SB3 为停止按钮，串在控制回路干路；FR1～FR3 为各电动机热继电器常闭触点；
  QF2 为控制回路双极电源开关，QF1 为主电路三极电源开关。

## 再画新图

在 `draw_schematics.py` 中复用 `SvgDoc` 的 `contact`、`coil`、`contact_3p`、`thermal`、`motor` 等函数，
按坐标编排导线（`line`/`polyline`）、节点圆点（`dot`）和文字（`text`）即可。
`draw_parallel_group` 是竖直梯形图中“并联触点组”的封装示例。

> 本生成器只负责出图，不修改仿真系统的接线或工程文件。
