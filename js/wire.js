/**
 * 虚拟接线仿真系统 — 导线
 *
 * 每根导线连接两个端子，存储路径点数组和渲染属性。
 */

import { G } from './globals.js';
import { roundCorners } from './utils.js';

let _wireSeq = 0;

/**
 * 手动敷设导线的拐点圆角半径（px）：主配置 `wiring.electrical.cornerRadius`（缺省 18）。
 * 渲染 / 悬停命中 / 线标贴线三处共用同一取值入口，改配置即时生效（不在 Wire 上冻结）。
 */
export function wireCornerRadius() {
  const e = (G.config && G.config.wiring && G.config.wiring.electrical) || {};
  const v = Number(e.cornerRadius);
  return Number.isFinite(v) && v >= 0 ? v : 18;
}

/** 无线槽自动导线和气管仅根据首尾端点生成一段下垂曲线。 */
export function catenaryPath(a, b) {
  const dx = b.x - a.x;
  const sag = Math.hypot(dx, b.y - a.y) * 0.35 * 0.7;
  return [a,
    { x: a.x + dx * 0.3, y: a.y + sag * 0.7 },
    { x: a.x + dx * 0.7, y: b.y + sag * 0.7 },
    b];
}

/** 即便手动路径恰好有四个点，也不能把两个真实拐点当作贝塞尔控制点。 */
export function wireCurve(w, useDuct) {
  return w.mode !== 'manual' && (!useDuct || w.media === 'pneumatic') && w.path?.length === 4 ? w.path : null;
}

export function wirePolyline(w) {
  return w.mode === 'manual' ? roundCorners(w.path, wireCornerRadius()) : w.path;
}

/** 选线和线标沿同一路径采样。 */
export function sampleWirePath(w, useDuct, curve = wireCurve(w, useDuct)) {
  if (!w.path || w.path.length < 2) return null;
  if (!curve) return wirePolyline(w);
  const [a, b, c, d] = curve;
  const out = [a], steps = 24;
  for (let k = 1; k < steps; k++) {
    const t = k / steps, u = 1 - t;
    out.push({
      x: u*u*u*a.x + 3*u*u*t*b.x + 3*u*t*t*c.x + t*t*t*d.x,
      y: u*u*u*a.y + 3*u*u*t*b.y + 3*u*t*t*c.y + t*t*t*d.y,
    });
  }
  out.push(d);
  return out;
}

export class Wire {
  /**
   * @param {Terminal} t1  源端子
   * @param {Terminal} t2  目标端子
   * @param {string} color  导线颜色
   * @param {number} thickness  线宽 (px)
   * @param {string} mode  "manual" | "auto"
   * @param {string} media  "electrical" | "pneumatic"（图构建/渲染按介质分支）
   */
  constructor(t1, t2, color, thickness, mode, media = 'electrical') {
    this.id = 'w_' + Date.now().toString(36) + '_' + (++_wireSeq);
    this.t1 = t1;
    this.t2 = t2;
    this.color = color;
    this.thickness = thickness;
    this.mode = mode;
    this.media = media;

    /** 路径点数组（面板坐标系）。
     *  manual = 首尾端子和用户拐点，两种布局都绘制圆角折线。
     *  auto   = 线槽路由折线 / 悬链线 4 点贝塞尔控制点。 */
    this.path = [];

    /** 45° 出线偏移方向（仅自动有槽模式使用） */
    this.offset1 = null;
    this.offset2 = null;

    /** 线标（右键导线配置，显示在导线末端，白底黑字顺向）；null/空 = 不显示 */
    this.label = null;

    /** 线标显示位置：'both'（两端，缺省）/ 'start'（仅起点侧）/ 'end'（仅终点侧） */
    this.labelSide = 'both';

    /** 创建时刻的面板宽度（窗口缩放时 manual 导线中间点按宽度比例重映射，保持与线槽相对位置） */
    this.widthAtDraw = 0;
  }
}
