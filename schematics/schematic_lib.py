"""Lightweight SVG helpers for black-line electrical schematics.

The symbols follow the drawing conventions used in the reference handouts:
- contacts are drawn vertically (or horizontally with ``orient='h'``);
- a small arc beside a contact marks a time-delay contact;
- a rectangle with an X is a power-on-delay time-relay coil;
- three-pole contacts/breakers share a dashed mechanical link.

No third-party packages are required.  A document is built in memory and
written as UTF-8 SVG; render it with a browser or any SVG rasterizer.
"""

from html import escape

FONT = "Microsoft YaHei, SimHei, Arial, sans-serif"
INK = "#000000"


def fmt(value):
    if isinstance(value, float):
        return f"{value:.2f}".rstrip("0").rstrip(".")
    return str(value)


class SvgDoc:
    def __init__(self, width, height, background="#ffffff"):
        self.width = width
        self.height = height
        self.background = background
        self._parts = []

    # ------------------------------------------------------------------ primitives
    def add(self, markup):
        self._parts.append(markup)

    def line(self, x1, y1, x2, y2, sw=2.2, color=INK, dash=None):
        extra = f' stroke-dasharray="{dash}"' if dash else ""
        self.add(
            f'<line x1="{fmt(x1)}" y1="{fmt(y1)}" x2="{fmt(x2)}" y2="{fmt(y2)}" '
            f'stroke="{color}" stroke-width="{sw}" stroke-linecap="round"{extra}/>'
        )

    def polyline(self, pts, sw=2.2, color=INK, dash=None, fill="none"):
        points = " ".join(f"{fmt(x)},{fmt(y)}" for x, y in pts)
        extra = f' stroke-dasharray="{dash}"' if dash else ""
        self.add(
            f'<polyline points="{points}" fill="{fill}" stroke="{color}" '
            f'stroke-width="{sw}" stroke-linecap="round" stroke-linejoin="round"{extra}/>'
        )

    def path(self, d, sw=2.2, color=INK, fill="none", dash=None):
        extra = f' stroke-dasharray="{dash}"' if dash else ""
        self.add(
            f'<path d="{d}" fill="{fill}" stroke="{color}" stroke-width="{sw}" '
            f'stroke-linecap="round" stroke-linejoin="round"{extra}/>'
        )

    def rect(self, x, y, w, h, fill="none", stroke=INK, sw=2.2, rx=0):
        self.add(
            f'<rect x="{fmt(x)}" y="{fmt(y)}" width="{fmt(w)}" height="{fmt(h)}" '
            f'rx="{fmt(rx)}" fill="{fill}" stroke="{stroke}" stroke-width="{sw}"/>'
        )

    def circle(self, cx, cy, r, fill="none", stroke=INK, sw=2.2):
        self.add(
            f'<circle cx="{fmt(cx)}" cy="{fmt(cy)}" r="{fmt(r)}" fill="{fill}" '
            f'stroke="{stroke}" stroke-width="{sw}"/>'
        )

    def text(self, x, y, value, size=16, anchor="middle", weight="normal",
             color=INK, rotate=None, family=FONT):
        extra = f' transform="rotate({rotate} {fmt(x)} {fmt(y)})"' if rotate is not None else ""
        self.add(
            f'<text x="{fmt(x)}" y="{fmt(y)}" fill="{color}" font-size="{size}" '
            f'font-family="{family}" font-weight="{weight}" text-anchor="{anchor}" '
            f'dominant-baseline="middle"{extra}>{escape(str(value))}</text>'
        )

    def dot(self, x, y, r=3.6):
        self.circle(x, y, r, fill=INK, stroke="none", sw=0)

    def xmark(self, cx, cy, size=5, sw=1.9):
        self.line(cx - size, cy - size, cx + size, cy + size, sw=sw)
        self.line(cx - size, cy + size, cx + size, cy - size, sw=sw)

    # ------------------------------------------------------------------ symbols
    def contact(self, cx, cy, kind="NO", orient="v", button=False,
                delay=False, sw=2.2):
        """Draw a contact centred at (cx, cy).

        Lead-to-lead length is 56 px (terminals at +-28).  For ``orient='h'``
        the symbol is rotated 90 degrees clockwise (left terminal is the old
        bottom terminal, right terminal is the old top terminal).
        """
        def tp(x, y):
            if orient == "h":
                return cx - y, cy + x
            return cx + x, cy + y

        def seg(x1, y1, x2, y2, **kw):
            a = tp(x1, y1)
            b = tp(x2, y2)
            self.line(a[0], a[1], b[0], b[1], **kw)

        seg(0, -28, 0, -12)
        seg(0, 12, 0, 28)
        seg(-4, -12, 4, -12)            # fixed contact bar
        seg(0, 12, 11, -11)             # moving blade
        if kind == "NC":
            seg(4, -12, 11, -12)        # closed: blade touches fixed contact
        if button:
            seg(-26, -10, -26, 10)
            seg(-26, 0, -8, 0)
        if delay:
            p0 = tp(15, -13)
            p1 = tp(27, -4)
            p2 = tp(27, 4)
            p3 = tp(15, 13)
            self.path(
                f"M {fmt(p0[0])} {fmt(p0[1])} C {fmt(p1[0])} {fmt(p1[1])} "
                f"{fmt(p2[0])} {fmt(p2[1])} {fmt(p3[0])} {fmt(p3[1])}",
                sw=1.9,
            )

    def coil(self, cx, cy, timer=False, sw=2.2):
        """Vertical coil symbol, terminals at cy +- 50 (box 32 x 40)."""
        self.line(cx, cy - 50, cx, cy - 20, sw=sw)
        self.line(cx, cy + 20, cx, cy + 50, sw=sw)
        self.rect(cx - 16, cy - 20, 32, 40, fill="#ffffff", sw=sw)
        if timer:
            self.line(cx - 16, cy - 20, cx + 16, cy + 20, sw=1.8)
            self.line(cx - 16, cy + 20, cx + 16, cy - 20, sw=1.8)

    def contact_3p(self, xs, cy, kind="NO", dashed=True, breaker=False,
                   x_dy=-40):
        for x in xs:
            self.contact(x, cy, kind=kind)
        if dashed:
            self.line(xs[0] + 11, cy - 4, xs[-1] + 11, cy - 4, sw=1.6, dash="5 4")
        if breaker:
            for x in xs:
                self.xmark(x, cy + x_dy, size=5, sw=1.9)

    def thermal(self, xs, cy, sw=2.2):
        """Three-phase thermal-relay block; redraws the three heater loops."""
        x0 = xs[0] - 16
        x1 = xs[-1] + 16
        self.rect(x0, cy - 30, x1 - x0, 60, fill="#ffffff", sw=sw)
        for x in xs:
            self.path(
                f"M {fmt(x)} {fmt(cy - 30)} L {fmt(x)} {fmt(cy - 10)} "
                f"L {fmt(x + 8)} {fmt(cy - 10)} L {fmt(x + 8)} {fmt(cy + 10)} "
                f"L {fmt(x)} {fmt(cy + 10)} L {fmt(x)} {fmt(cy + 30)}",
                sw=sw,
            )

    def motor(self, cx, cy, r=36, sw=2.2):
        self.circle(cx, cy, r, fill="#ffffff", sw=sw)
        self.text(cx, cy - 9, "M", size=20, weight="bold")
        self.text(cx, cy + 14, "3~", size=15)

    # ------------------------------------------------------------------ output
    def render(self):
        body = "\n".join(self._parts)
        return (
            '<?xml version="1.0" encoding="UTF-8"?>\n'
            f'<svg xmlns="http://www.w3.org/2000/svg" width="{self.width}" '
            f'height="{self.height}" viewBox="0 0 {self.width} {self.height}">\n'
            f'<rect x="0" y="0" width="{self.width}" height="{self.height}" '
            f'fill="{self.background}"/>\n{body}\n</svg>\n'
        )

    def save(self, path):
        with open(path, "w", encoding="utf-8") as fh:
            fh.write(self.render())
