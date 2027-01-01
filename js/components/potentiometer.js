import { ComponentInstance } from './component-base.js';
import { invalidateGraphCache } from '../graph.js';

// 电阻轨道的两个固定端为 1、3，顺时针从 1 向 3 移动滑动端 2。
export class PotentiometerInstance extends ComponentInstance {
  _computedLoadImpedance(key) {
    const { position, totalResistance } = this.params;
    const percent = key === 'r12' ? position : 100 - position;
    // 在行程端点由 closedContactPairs 合并节点，避免 1 / 0 和虚构的串联电阻。
    return percent === 0 ? null : { re: totalResistance * percent / 100, im: 0 };
  }

  closedContactPairs() {
    const p = this.params.position;
    const key = p === 0 ? 'r12' : p === 100 ? 'r23' : null;
    if (!key || this._entryOpenFault('loads', key, 0)) return [];
    return this.pairEntries.loads.find(e => e.key === key).pairs;
  }

  onParamsChanged() {
    // 右键与工程导入共用边界，确保位置和阻值有效。
    for (const field of this.definition.params) {
      if (field.type !== 'number') continue;
      const v = this.params[field.id];
      this.params[field.id] = Number.isFinite(v)
        ? Math.min(field.max, Math.max(field.min, v)) : field.default;
    }
    this.params.position = Math.round(this.params.position * 10) / 10;
    invalidateGraphCache();
  }

  _formatParamDisplay(field, value) {
    if (field.id === 'position') return value + '%';
    if (field.id === 'totalResistance') {
      if (value === 1e6) return '1 MΩ';
      return value >= 1000 ? (value / 1000) + ' kΩ' : value + ' Ω';
    }
    return super._formatParamDisplay(field, value);
  }

  _setPosition(percent) {
    const next = Math.max(0, Math.min(100, Math.round(percent * 10) / 10));
    const prev = this.params.position;
    if (next === prev) return;
    this.params.position = next;
    // 中间位置只改变每次扫描读取的阻值，只有经过端点时需要重建连通图。
    if (prev === 0 || prev === 100 || next === 0 || next === 100) invalidateGraphCache();
    this.refreshDisplay();
  }

  refreshDisplay() {
    super.refreshDisplay();
    this.dial?.setAttribute('aria-valuenow', this.params.position);
  }

  _bindZones(card, def) {
    super._bindZones(card, def);
    const dial = this.dial = card.querySelector('.comp-zone');
    const { from, to } = def.imageItems.find(i => i.id === 'pointer').anims.pointer.rotate;
    dial.style.touchAction = 'none';
    dial.style.cursor = 'grab';
    dial.tabIndex = 0;
    dial.setAttribute('role', 'slider');
    dial.setAttribute('aria-label', '电位器位置（%）');
    dial.setAttribute('aria-valuenow', this.params.position);

    let drag = null;
    const adjust = e => {
      if (e.pointerId !== drag?.id) return;
      if (drag.center) {
        // 从中心按下时没有可用的极角，改用上下拖动。
        this._setPosition(drag.start + (drag.y - e.clientY) * 100 / drag.size);
        return;
      }
      const x = e.clientX - drag.cx, y = e.clientY - drag.cy;
      if (Math.hypot(x, y) < drag.size * 0.08) return;
      const angle = Math.atan2(x, -y) * 180 / Math.PI;
      // 以连续角度跟踪本次拖动，跨过底部 ±180° 时不会从一个端点跳到另一个。
      drag.angle = angle + 360 * Math.round(((drag.angle ?? angle) - angle) / 360);
      this._setPosition((drag.angle - from) * 100 / (to - from));
    };
    dial.addEventListener('pointerdown', e => {
      if (e.button !== 0 || drag) return;
      e.preventDefault();
      const { left, top, width } = dial.getBoundingClientRect();
      const cx = left + width / 2, cy = top + width / 2;
      const x = e.clientX - cx, y = e.clientY - cy;
      // 在读数上按下也使用上下拖动，避免点到刻度空隙时直接打满。
      drag = { id: e.pointerId, cx, cy, size: width, y: e.clientY, start: this.params.position,
        center: Math.hypot(x, y) < width * 0.16 || y > Math.abs(x) + width * 0.06 };
      dial.setPointerCapture(e.pointerId);
      dial.style.cursor = 'grabbing';
      adjust(e);
    });
    dial.addEventListener('pointermove', adjust);
    dial.addEventListener('lostpointercapture', e => {
      if (e.pointerId !== drag?.id) return;
      drag = null;
      dial.style.cursor = 'grab';
    });
    dial.addEventListener('wheel', e => {
      e.preventDefault();
      e.stopPropagation();
      this._setPosition(this.params.position - Math.sign(e.deltaY));
    }, { passive: false });
    dial.addEventListener('keydown', e => {
      const p = this.params.position;
      const next = { ArrowUp: p + 1, ArrowRight: p + 1, ArrowDown: p - 1, ArrowLeft: p - 1,
        Home: 0, End: 100 }[e.key];
      if (next == null) return;
      e.preventDefault();
      e.stopPropagation();
      this._setPosition(next);
    });
  }
}
