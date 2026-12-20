"""Draw the two requested electrical schematic sheets as standalone SVG files.

Sheet 1 (M1/M2 start, then M2/M3 -> M1/M3 -> all stop)
Sheet 2 (M1/M2 start, then M2/M3 -> M1 -> all stop)

Run:  python schematics/draw_schematics.py
Output: output/电气原理图1-2/电气原理图1.svg, 电气原理图2.svg
"""

from pathlib import Path

from schematic_lib import SvgDoc

ROOT = Path(__file__).resolve().parent.parent
OUT_DIR = ROOT / "output" / "电气原理图1-2"

# Control ladder vertical coordinates (shared by both sheets)
RAIL_Y = 120
N_RAIL_Y = 815
SPLIT_Y = 150
TOP_CY = 210
MERGE_Y = 270
MID_CY = 330
MID_MERGE_Y = 395
LOWER_CY = 455
COIL_CY = 650
COIL_TOP = COIL_CY - 50
COIL_BOTTOM = COIL_CY + 50
SPLIT2_Y = 520

MAIN_PHASE_XS = [70, 105, 140]
MAIN_BUS_YS = [230, 250, 270]
MAIN_BRANCHES = [
    (250, "KM1", "FR1", "M1"),
    (380, "KM2", "FR2", "M2"),
    (510, "KM3", "FR3", "M3"),
]


def draw_title(doc, title, subtitle):
    doc.text(40, 45, title, size=28, weight="bold", anchor="start")
    doc.text(doc.width - 40, 45, subtitle, size=15, anchor="end")


def draw_notes(doc, lines):
    y = 845
    for line in lines:
        doc.text(40, y, line, size=14, anchor="start")
        y += 22


def draw_main_circuit(doc):
    doc.text(300, 82, "主电路", size=18, weight="bold")

    # L1/L2/L3 supply and QF1 (three-pole breaker)
    for x, label in zip(MAIN_PHASE_XS, ["L1", "L2", "L3"]):
        doc.text(x, 104, label, size=15)
        doc.line(x, 115, x, 142)
    doc.contact_3p(MAIN_PHASE_XS, 170, breaker=True)
    doc.text(60, 170, "QF1", size=16, anchor="end")

    # Three-phase bus: L1 at y=230, L2 at y=250, L3 at y=270
    doc.line(70, 198, 70, 230)
    doc.line(70, 230, 534, 230)
    doc.line(105, 198, 105, 250)
    doc.line(105, 250, 534, 250)
    doc.line(140, 198, 140, 270)
    doc.line(140, 270, 534, 270)

    for cx, km, fr, motor in MAIN_BRANCHES:
        xs = [cx - 24, cx, cx + 24]
        for x, bus_y in zip(xs, MAIN_BUS_YS):
            doc.dot(x, bus_y)
            doc.line(x, bus_y, x, 332)
        doc.contact_3p(xs, 360)
        doc.text(xs[0] - 38, 360, km, size=16, anchor="end")
        for x in xs:
            doc.line(x, 388, x, 440)
        doc.thermal(xs, 470)
        doc.text(xs[0] - 38, 470, fr, size=16, anchor="end")

        # Motor leads: outer phases turn in to the upper part of the circle
        doc.line(xs[0], 500, xs[0], 560)
        doc.line(xs[0], 560, cx - 20, 591)
        doc.line(cx, 500, cx, 584)
        doc.line(xs[2], 500, xs[2], 560)
        doc.line(xs[2], 560, cx + 20, 591)
        doc.motor(cx, 620)
        doc.text(cx, 690, motor, size=16, weight="bold")


def draw_control_supply(doc, rail_right, section_x):
    doc.text(section_x, 82, "控制电路", size=18, weight="bold")

    # Control supply L/N and QF2 (two-pole breaker)
    doc.text(588, 120, "L", size=16, anchor="end")
    doc.text(588, 150, "N", size=16, anchor="end")
    doc.line(600, 120, 622, 120)
    doc.line(600, 150, 622, 150)

    qx = 650
    doc.contact(qx, 120, kind="NO", orient="h")
    doc.contact(qx, 150, kind="NO", orient="h")
    doc.line(qx + 2, 124, qx + 2, 146, sw=1.5, dash="4 3")
    doc.xmark(qx - 34, 108, size=4.5)
    doc.xmark(qx - 34, 138, size=4.5)
    doc.text(qx, 186, "QF2", size=15)
    doc.text(qx, 204, "2P", size=12)

    # Control-power chain: FR1/FR2/FR3 NC + SB3 NC (stop) in series
    centers = [725, 790, 855, 925]
    doc.line(qx + 28, 120, centers[0] - 28, 120)
    for i, c in enumerate(centers):
        doc.contact(c, 120, kind="NC", orient="h", button=(i == 3))
        if i < 3:
            doc.line(c + 28, 120, centers[i + 1] - 28, 120)
        else:
            doc.line(c + 28, 120, rail_right, 120)
    for c, label in zip(centers[:3], ["FR1", "FR2", "FR3"]):
        doc.text(c, 94, label, size=15)
    doc.text(centers[3], 160, "SB3", size=15)
    doc.text(centers[3], 179, "停止", size=12)

    # N rail
    doc.line(qx + 28, 150, 700, 150)
    doc.line(700, 150, 700, N_RAIL_Y)
    doc.line(700, N_RAIL_Y, rail_right, N_RAIL_Y)


def draw_parallel_group(doc, cx, items):
    """Draw a top-parallel group between Lc rail and MERGE_Y.

    items: list of dicts {x, kind, button, delay}.
    """
    xs = [it["x"] for it in items]
    doc.dot(cx, RAIL_Y)
    doc.line(cx, RAIL_Y, cx, SPLIT_Y)
    doc.dot(cx, SPLIT_Y)
    doc.line(min(xs), SPLIT_Y, max(xs), SPLIT_Y)
    for it in items:
        x = it["x"]
        doc.line(x, SPLIT_Y, x, TOP_CY - 28)
        doc.contact(
            x, TOP_CY,
            kind=it.get("kind", "NO"),
            button=it.get("button", False),
            delay=it.get("delay", False),
        )
        doc.line(x, TOP_CY + 28, x, MERGE_Y)
    doc.line(min(xs), MERGE_Y, max(xs), MERGE_Y)
    doc.dot(cx, MERGE_Y)


def draw_timer_coil(doc, x, label, delay_text="5 s"):
    doc.coil(x, COIL_CY, timer=True)
    doc.line(x, COIL_BOTTOM, x, N_RAIL_Y)
    doc.dot(x, N_RAIL_Y)
    doc.text(x + 22, COIL_CY, label, size=15, anchor="start")
    doc.text(x + 22, COIL_CY + 22, delay_text, size=12, anchor="start")


def draw_contactor_coil(doc, x, label, side="right"):
    doc.coil(x, COIL_CY)
    doc.line(x, COIL_BOTTOM, x, N_RAIL_Y)
    doc.dot(x, N_RAIL_Y)
    if side == "left":
        doc.text(x - 22, COIL_CY, label, size=15, anchor="end")
    else:
        doc.text(x + 22, COIL_CY, label, size=15, anchor="start")


# --------------------------------------------------------------------------- sheet 1
def draw_sheet_1():
    W, H = 1880, 930
    doc = SvgDoc(W, H)
    draw_title(
        doc,
        "电气原理图 1",
        "SB1 启动 → SB2 切换 → KT1 5 s → KT2 5 s → 全停",
    )
    draw_main_circuit(doc)

    rail_right = 1800
    draw_control_supply(doc, rail_right, section_x=1300)

    # ---- KM1 branch -------------------------------------------------------
    cx = 1030
    draw_parallel_group(doc, cx, [
        {"x": 985, "kind": "NO", "button": True},   # SB1
        {"x": 1075, "kind": "NO"},                  # KM1 self-hold
    ])
    doc.text(1003, TOP_CY, "SB1", size=14, anchor="start")
    doc.text(1093, TOP_CY, "KM1", size=14, anchor="start")

    doc.line(cx, MERGE_Y, cx, MID_CY - 28)
    doc.contact(cx, MID_CY, kind="NC", button=True)  # SB2 NC
    doc.line(cx, MID_CY + 28, cx, MID_MERGE_Y)
    doc.dot(cx, MID_MERGE_Y)
    doc.text(cx + 18, MID_CY, "SB2", size=14, anchor="start")

    kt1x = 1135
    doc.dot(kt1x, RAIL_Y)
    doc.line(kt1x, RAIL_Y, kt1x, MID_CY - 28)
    doc.contact(kt1x, MID_CY, kind="NO", delay=True)  # KT1 delayed NO
    doc.line(kt1x, MID_CY + 28, kt1x, MID_MERGE_Y)
    doc.line(cx, MID_MERGE_Y, kt1x, MID_MERGE_Y)
    doc.text(kt1x - 18, MID_CY, "KT1", size=14, anchor="end")

    doc.line(cx, MID_MERGE_Y, cx, LOWER_CY - 28)
    doc.contact(cx, LOWER_CY, kind="NC", delay=True)  # KT2 delayed NC
    doc.line(cx, LOWER_CY + 28, cx, COIL_TOP)
    doc.text(cx - 18, LOWER_CY, "KT2", size=14, anchor="end")
    draw_contactor_coil(doc, cx, "KM1")

    # ---- KM2 branch -------------------------------------------------------
    cx2 = 1260
    draw_parallel_group(doc, cx2, [
        {"x": 1215, "kind": "NO", "button": True},  # SB1
        {"x": 1305, "kind": "NO"},                  # KM2 self-hold
    ])
    doc.text(1233, TOP_CY, "SB1", size=14, anchor="start")
    doc.text(1323, TOP_CY, "KM2", size=14, anchor="start")

    doc.line(cx2, MERGE_Y, cx2, MID_CY - 28)
    doc.contact(cx2, MID_CY, kind="NC", delay=True)  # KT1 delayed NC
    doc.line(cx2, MID_CY + 28, cx2, COIL_TOP)
    doc.text(cx2 - 18, MID_CY, "KT1", size=14, anchor="end")
    draw_contactor_coil(doc, cx2, "KM2")

    # ---- KM3 + KT1 branch (parallel coils) -------------------------------
    cx3 = 1490
    draw_parallel_group(doc, cx3, [
        {"x": 1445, "kind": "NO", "button": True},  # SB2
        {"x": 1535, "kind": "NO"},                  # KM3 self-hold
    ])
    doc.text(1463, TOP_CY, "SB2", size=14, anchor="start")
    doc.text(1553, TOP_CY, "KM3", size=14, anchor="start")

    doc.line(cx3, MERGE_Y, cx3, MID_CY - 28)
    doc.contact(cx3, MID_CY, kind="NC", delay=True)  # KT2 delayed NC
    doc.line(cx3, MID_CY + 28, cx3, SPLIT2_Y)
    doc.dot(cx3, SPLIT2_Y)
    doc.text(cx3 - 18, MID_CY, "KT2", size=14, anchor="end")

    doc.line(1445, SPLIT2_Y, 1535, SPLIT2_Y)
    doc.line(1445, SPLIT2_Y, 1445, COIL_TOP)
    doc.line(1535, SPLIT2_Y, 1535, COIL_TOP)
    draw_contactor_coil(doc, 1445, "KM3", side="left")
    draw_timer_coil(doc, 1535, "KT1")

    # ---- KT2 branch -------------------------------------------------------
    cx4 = 1720
    doc.dot(cx4, RAIL_Y)
    doc.line(cx4, RAIL_Y, cx4, MID_CY - 28)
    doc.contact(cx4, MID_CY, kind="NO", delay=True)  # KT1 delayed NO
    doc.line(cx4, MID_CY + 28, cx4, COIL_TOP)
    doc.text(cx4 - 18, MID_CY, "KT1", size=14, anchor="end")
    draw_timer_coil(doc, cx4, "KT2")

    draw_notes(doc, [
        "动作顺序：SB1 → KM1、KM2 吸合（M1、M2 运行）；SB2 → KM1 断开、KM3 吸合（M2、M3 运行）；",
        "KT1 5 s → KM2 断开、KM1 吸合（M1、M3 运行）；KT2 5 s → KM1、KM3 断开（全停）；任何时刻按 SB3 → 全停。",
        "KT1、KT2 为通电延时时间继电器（5 s，触点旁弧线表示延时动作）；同一器件的多个触点分别画出；QF1/QF2 为电源开关，FR1～FR3 为热继电器常闭触点。",
    ])
    return doc


# --------------------------------------------------------------------------- sheet 2
def draw_sheet_2():
    W, H = 2140, 930
    doc = SvgDoc(W, H)
    draw_title(
        doc,
        "电气原理图 2",
        "SB1 启动 → SB2 切换 → KT1 5 s → KT2 5 s → 全停",
    )
    draw_main_circuit(doc)

    rail_right = 2080
    draw_control_supply(doc, rail_right, section_x=1400)

    # ---- KM1 branch -------------------------------------------------------
    cx = 1030
    draw_parallel_group(doc, cx, [
        {"x": 985, "kind": "NO", "button": True},   # SB1
        {"x": 1075, "kind": "NO"},                  # KM1 self-hold
    ])
    doc.text(1003, TOP_CY, "SB1", size=14, anchor="start")
    doc.text(1093, TOP_CY, "KM1", size=14, anchor="start")

    doc.line(cx, MERGE_Y, cx, MID_CY - 28)
    doc.contact(cx, MID_CY, kind="NC", button=True)  # SB2 NC
    doc.line(cx, MID_CY + 28, cx, MID_MERGE_Y)
    doc.dot(cx, MID_MERGE_Y)
    doc.text(cx + 18, MID_CY, "SB2", size=14, anchor="start")

    kt1x = 1135
    doc.dot(kt1x, RAIL_Y)
    doc.line(kt1x, RAIL_Y, kt1x, MID_CY - 28)
    doc.contact(kt1x, MID_CY, kind="NO", delay=True)  # KT1 delayed NO
    doc.line(kt1x, MID_CY + 28, kt1x, MID_MERGE_Y)
    doc.line(cx, MID_MERGE_Y, kt1x, MID_MERGE_Y)
    doc.text(kt1x - 18, MID_CY, "KT1", size=14, anchor="end")

    doc.line(cx, MID_MERGE_Y, cx, LOWER_CY - 28)
    doc.contact(cx, LOWER_CY, kind="NC", delay=True)  # KT2 delayed NC
    doc.line(cx, LOWER_CY + 28, cx, COIL_TOP)
    doc.text(cx - 18, LOWER_CY, "KT2", size=14, anchor="end")
    draw_contactor_coil(doc, cx, "KM1")

    # ---- KM2 branch -------------------------------------------------------
    cx2 = 1260
    draw_parallel_group(doc, cx2, [
        {"x": 1215, "kind": "NO", "button": True},  # SB1
        {"x": 1305, "kind": "NO"},                  # KM2 self-hold
    ])
    doc.text(1233, TOP_CY, "SB1", size=14, anchor="start")
    doc.text(1323, TOP_CY, "KM2", size=14, anchor="start")

    doc.line(cx2, MERGE_Y, cx2, MID_CY - 28)
    doc.contact(cx2, MID_CY, kind="NC", delay=True)  # KT1 delayed NC
    doc.line(cx2, MID_CY + 28, cx2, COIL_TOP)
    doc.text(cx2 - 18, MID_CY, "KT1", size=14, anchor="end")
    draw_contactor_coil(doc, cx2, "KM2")

    # ---- KM3 branch -------------------------------------------------------
    cx3 = 1460
    draw_parallel_group(doc, cx3, [
        {"x": 1415, "kind": "NO", "button": True},  # SB2
        {"x": 1505, "kind": "NO"},                  # KM3 self-hold
    ])
    doc.text(1433, TOP_CY, "SB2", size=14, anchor="start")
    doc.text(1523, TOP_CY, "KM3", size=14, anchor="start")

    doc.line(cx3, MERGE_Y, cx3, MID_CY - 28)
    doc.contact(cx3, MID_CY, kind="NC", delay=True)  # KT1 delayed NC
    doc.line(cx3, MID_CY + 28, cx3, COIL_TOP)
    doc.text(cx3 - 18, MID_CY, "KT1", size=14, anchor="end")
    draw_contactor_coil(doc, cx3, "KM3")

    # ---- KT1 branch (3 parallel start/hold contacts) ----------------------
    cx4 = 1700
    draw_parallel_group(doc, cx4, [
        {"x": 1640, "kind": "NO", "button": True},  # SB2
        {"x": 1700, "kind": "NO"},                  # KM3 self-hold
        {"x": 1760, "kind": "NO", "delay": True},   # KT1 own delayed NO hold
    ])
    doc.text(1658, TOP_CY, "SB2", size=14, anchor="start")
    doc.text(1718, TOP_CY, "KM3", size=14, anchor="start")
    doc.text(1792, TOP_CY, "KT1", size=14, anchor="start")

    doc.line(cx4, MERGE_Y, cx4, MID_CY - 28)
    doc.contact(cx4, MID_CY, kind="NC", delay=True)  # KT2 delayed NC
    doc.line(cx4, MID_CY + 28, cx4, COIL_TOP)
    doc.text(cx4 - 18, MID_CY, "KT2", size=14, anchor="end")
    draw_timer_coil(doc, cx4, "KT1")

    # ---- KT2 branch -------------------------------------------------------
    cx5 = 1940
    doc.dot(cx5, RAIL_Y)
    doc.line(cx5, RAIL_Y, cx5, MID_CY - 28)
    doc.contact(cx5, MID_CY, kind="NO", delay=True)  # KT1 delayed NO
    doc.line(cx5, MID_CY + 28, cx5, COIL_TOP)
    doc.text(cx5 - 18, MID_CY, "KT1", size=14, anchor="end")
    draw_timer_coil(doc, cx5, "KT2")

    draw_notes(doc, [
        "动作顺序：SB1 → KM1、KM2 吸合（M1、M2 运行）；SB2 → KM1 断开、KM3 吸合（M2、M3 运行）；",
        "KT1 5 s → KM2、KM3 断开、KM1 吸合（M1 运行）；KT2 5 s → KM1 断开（全停）；任何时刻按 SB3 → 全停。",
        "KT1、KT2 为通电延时时间继电器（5 s，触点旁弧线表示延时动作）；同一器件的多个触点分别画出；QF1/QF2 为电源开关，FR1～FR3 为热继电器常闭触点。",
    ])
    return doc


def main():
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    for name, doc in [
        ("电气原理图1.svg", draw_sheet_1()),
        ("电气原理图2.svg", draw_sheet_2()),
    ]:
        path = OUT_DIR / name
        doc.save(path)
        print(path)


if __name__ == "__main__":
    main()
