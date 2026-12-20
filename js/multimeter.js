/**
 * 万用表 — 每次打开重建，关闭销毁。
 * 笔尖坐标来自配置 tipX/tipY，用于端子定位。
 */
import { G } from './globals.js';
import { isTerminalLive } from './graph.js';
import { equivalentResistance } from './solver.js';

export class Multimeter {
  constructor(imgs) {
    this.active = true;
    this.mode = 'resistance';
    this._imgs = imgs;
    this._audioCtx = null;   // 蜂鸣（导通测试：电阻 < 10Ω 响）
    this._beeper = null;
    // 表笔初始位置基于可见区宽度（无线槽 _pw = 操作区宽×2，探针会落在屏幕外）
    const vw = (G.panel && G.panel.wrapperEl) ? G.panel.wrapperEl.clientWidth : 1200;
    this.red   = { el:null, term:null, x:vw-350, y:280, w:imgs.redW, h:imgs.redH, tipX:imgs.redTipX, tipY:imgs.redTipY };
    this.black = { el:null, term:null, x:vw-180, y:280, w:imgs.blackW, h:imgs.blackH, tipX:imgs.blackTipX, tipY:imgs.blackTipY };
    this._lastResult = 'OL';
    this._drag = null; this._offX = 0; this._offY = 0;
    this._createProbes(); this._startDrag(); this._setModeUI('resistance');
  }

  /** 面板重建（切线槽模式）后重挂探针：旧 panelEl 被 remove，探针需移到新 panelEl */
  _reattach() {
    const panelEl = G.panel && G.panel.panelEl;
    if (!panelEl) return;
    for (const c of ['red', 'black']) {
      const p = this[c];
      if (p.el && p.el.parentElement !== panelEl) panelEl.appendChild(p.el);
    }
  }

  destroy() {
    this.active = false;
    this._stopBeep();
    if (this.red.el)  { this.red.el.remove();  this.red.el = null; }
    if (this.black.el) { this.black.el.remove(); this.black.el = null; }
    document.removeEventListener('mousemove', this._onMM);
    document.removeEventListener('mouseup', this._onMU);
    // 摘除挂在常驻 panelEl 上的捕获阶段监听（此前每次开关万用表累积一个）
    const panelEl = G.panel && G.panel.panelEl;
    if (panelEl && this._onMD) panelEl.removeEventListener('mousedown', this._onMD, true);
    // 拖拽中关闭万用表：清理残留的禁用光标状态
    document.body.classList.remove('panel-dragging');
    if (G.app && G.app.hideTermTip) G.app.hideTermTip('probe');   // 关闭万用表：撤掉笔尖处的端子提示
  }

  setMode(m) { this.mode = m; this._setModeUI(m); if (m !== 'resistance') this._stopBeep(); this._refresh(); }

  /* ---- 蜂鸣（导通测试：电阻 < 10Ω 持续响） ---- */
  _startBeep() {
    if (this._beeper) return;
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      const ctx = this._audioCtx || (this._audioCtx = new AC());
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'square'; osc.frequency.value = 2000;
      gain.gain.value = 0.06;
      osc.connect(gain); gain.connect(ctx.destination);
      osc.start();
      this._beeper = osc;
    } catch (e) { /* 音频不可用则静默 */ }
  }
  _stopBeep() {
    if (this._beeper) {
      try { this._beeper.stop(); } catch (e) {}
      this._beeper = null;
    }
  }
  _setModeUI(m) {
    document.querySelectorAll('.meter-mode').forEach(b => { b.classList.remove('active'); b.style.background='#3d3d54'; b.style.borderColor='#555'; });
    const btn = document.querySelector('.meter-mode[data-mode="'+m+'"]');
    if (btn) { btn.classList.add('active'); btn.style.background='#4a90d9'; btn.style.borderColor='#4a90d9'; }
  }

  /* ---- 表笔 DOM ---- */
  /**
   * 探针挂在 panelEl（缩放容器）内：坐标全部用面板逻辑坐标（与 panelPos 同坐标系），
   * 随面板一起缩放/滚动，无需 scroll/zoom 换算；拖动与吸附天然一致。
   */
  _createProbes() {
    const panelEl = G.panel ? G.panel.panelEl : null;
    if (!panelEl) return;
    for (const p of [this.red, this.black]) {
      const img = document.createElement('img');
      img.src = this._imgs[p===this.red?'red':'black'].src; img.draggable = false;
      img.style.cssText = 'position:absolute;z-index:20;width:'+p.w+'px;height:'+p.h+'px;left:'+p.x+'px;top:'+p.y+'px';
      panelEl.appendChild(img); p.el = img;
    }
  }

  /* ---- 拖动：笔尖 (x+tipX, y+tipY) 用于端子检测（panel 逻辑坐标） ---- */
  /** 鼠标事件 → 面板逻辑坐标（换算统一走 PanelManager，与导线/端子命中同一套） */
  _clientToPanel(e) {
    return G.panel.clientToPanel(e.clientX, e.clientY);
  }

  _startDrag() {
    const panelEl = G.panel ? G.panel.panelEl : null;
    if (!panelEl) return;
    panelEl.addEventListener('mousedown', this._onMD = e => {
      const { x: sx, y: sy } = this._clientToPanel(e);
      for (const c of ['red','black']) {
        const p = this[c];
        if (p.el && sx >= p.x && sx <= p.x + p.w && sy >= p.y && sy <= p.y + p.h) {
          this._drag = c; this._offX = sx - p.x; this._offY = sy - p.y;
          document.body.classList.add('panel-dragging');   // 拖动表笔：禁用盘上导线/热区/端子的悬停光标效果
          e.preventDefault(); e.stopPropagation(); return;
        }
      }
    }, true);

    this._onMM = e => {
      if (!this._drag) return;
      const pt = this._clientToPanel(e);
      const x = pt.x - this._offX;
      const y = pt.y - this._offY;
      const p = this[this._drag]; p.x = x; p.y = y;   // 逻辑坐标（吸附检测用）
      if (p.el) { p.el.style.left = x+'px'; p.el.style.top = y+'px'; }   // panel 内直接定位，随面板缩放
      this._updateTermTip(this._drag);   // 拖动中：笔尖处实时显示端子 tip
    };
    document.addEventListener('mousemove', this._onMM);

    this._onMU = () => {
      document.body.classList.remove('panel-dragging');   // 表笔拖动结束（防御：未拖动也清）
      if (!this._drag) return;
      const p = this[this._drag];
      // ★ 笔尖坐标
      const tipX = p.x + p.tipX, tipY = p.y + p.tipY;
      const nearest = this._findTerm(tipX, tipY);
      if (nearest) {
        p.term = nearest;
        const tp = nearest.panelPos();
        // 笔尖对准端子中心
        p.x = tp.x - p.tipX; p.y = tp.y - p.tipY;
        if (p.el) { p.el.style.left = p.x+'px'; p.el.style.top = p.y+'px'; }
      } else { p.term = null; }
      this._updateTermTip(this._drag);   // 吸附后：笔尖处显示端子 tip
      this._drag = null; this._refresh();
    };
    document.addEventListener('mouseup', this._onMU);
  }

  /** 笔尖命中的端子（几何判定，含接线已满端子；与悬停提示、导线命中同一套换算与命中规则） */
  _findTerm(tipX, tipY) {
    return G.panel.termAtPanel(tipX, tipY);
  }

  /** 笔尖处端子提示浮层：笔尖落在端子上 → 在笔尖位置显示该端子的 tip；否则隐藏 */
  _updateTermTip(key) {
    const p = this[key];
    if (!p || !G.app || !G.app.showTermTip) return;
    const c = G.panel.panelToClient(p.x + p.tipX, p.y + p.tipY);   // 笔尖 → client 坐标
    const t = G.panel.termAtClient(c.x, c.y);
    if (t) G.app.showTermTip(t, c.x, c.y, 'probe');
    else G.app.hideTermTip('probe');
  }

  /* ---- 刷新 ---- */
  _refresh() {
    if (!this.active) return;
    const red = this.red.term, black = this.black.term;
    if (this.mode === 'resistance') {
      let resistance = Infinity;
      if (this._isLive(red) || this._isLive(black)) {
        this._lastResult = '带电';
      } else {
        resistance = equivalentResistance(red, black);
        this._lastResult = this._formatResistance(resistance);
      }
      if (resistance < 10) this._startBeep();
      else this._stopBeep();
    } else {
      this._lastResult = red && black ? this._measure(red, black) : '0.0V';
    }
    const el = document.getElementById('meterDisplay');
    if (el) el.textContent = this._lastResult;
  }

  /** 端子是否带电（万用表安全提示用）：与任一 working 电源源端子连通即带电（isTerminalLive，不含故障） */
  _isLive(term) {
    return !!term && isTerminalLive(term);
  }

  _formatResistance(r) {
    if (!Number.isFinite(r)) return 'OL';
    return (r < 0.1 ? '0.0' : r.toFixed(1)) + ' Ω';
  }

  _measure(t1, t2) {
    if (this.mode === 'ac_voltage') return this._volt(t1, t2, 'ac');
    if (this.mode === 'dc_voltage') return this._volt(t1, t2, 'dc');
    return '---';
  }

  /**
   * 电压测量 —— 直接读求解器结果（MNA 相量求解，与面板电压表读数完全一致）。
   *   AC 档：两端均在同一 AC 岛 → 相量差模长（L1-L2 自动 = 线电压、星点/分压由求解精确给出）；
   *   DC 档：两端均在同一 DC 岛 → 红笔−黑笔有符号差。
   *   任一端未定义（无源岛/悬空/混域）、两端不同岛（如两个独立整流器输出之间，电位差无定义）
   *   或档位与岛域不匹配 → '---'。
   */
  _volt(t1, t2, vtype) {
    const solve = G.solveResult;
    if (!solve) return '---';
    const p1 = solve.potential(t1), p2 = solve.potential(t2);
    if (!p1 || !p2) return '---';
    if (!solve.sameReference(t1, t2)) return '---';   // 不同电位参考系（独立电源之间）→ 电位差无定义
    const d1 = solve.domainOf(t1);
    const wantAC = vtype === 'ac';
    if (d1.startsWith('ac') !== wantAC) return '---';   // 档位与岛域不匹配（AC 档测 DC 电路等）
    if (wantAC) {
      const mag = Math.hypot(p1.re - p2.re, p1.im - p2.im);
      if (mag < 1) return '0V';
      return Math.round(mag) + 'V';
    }
    const diff = p1.re - p2.re;   // 红笔 − 黑笔
    if (Math.abs(diff) < 0.5) return '0V';
    return (diff > 0 ? '+' : '') + Math.round(diff) + 'V';
  }
}

/**
 * 通用悬浮面板拖动（万用表/排故面板/3D 视窗共用）。
 * @param {HTMLElement} el 面板元素（须 position:fixed 且有 offsetLeft/offsetTop）
 * @param {string} ignoreSel 命中该选择器的目标不触发拖动（如按钮）
 * @returns {() => void} dispose 函数：摘除全部监听（悬浮窗反复开/关必须调用，否则 document 监听无限累积）
 */
export function makeDraggable(el, ignoreSel) {
  if (!el) return () => {};
  let d = false, sx, sy, ox, oy;
  const onMD = e => {
    if (ignoreSel && e.target.closest(ignoreSel)) return;
    d = true; sx = e.clientX; sy = e.clientY; ox = el.offsetLeft; oy = el.offsetTop; e.preventDefault();
  };
  const onMM = e => {
    if (!d) return;
    if (!(e.buttons & 1)) { d = false; return; }   // 窗口外释放鼠标（mouseup 丢失）→ 立即结束拖动，防"粘"指针
    el.style.left = (ox + e.clientX - sx) + 'px'; el.style.top = (oy + e.clientY - sy) + 'px'; el.style.right = 'auto';
  };
  const onMU = () => { d = false; };
  el.addEventListener('mousedown', onMD);
  document.addEventListener('mousemove', onMM);
  document.addEventListener('mouseup', onMU);
  return () => {
    el.removeEventListener('mousedown', onMD);
    document.removeEventListener('mousemove', onMM);
    document.removeEventListener('mouseup', onMU);
  };
}

export function initMeterPanelDrag() {
  makeDraggable(document.getElementById('meterPanel'), 'button, #meterDisplay');
}
