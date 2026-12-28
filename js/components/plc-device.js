import { PowerSupplyBase } from './power-devices.js';
import { invalidateGraphCache } from '../graph.js';
import { PlcsimLink } from '../plcsim-link.js';

const bitAddress = (area, start, bit) => area + (start + (bit >> 3)) + '.' + (bit & 7);
const inRange = (v, min, max) => v !== null && v >= min - 0.001 && v <= max + 0.001;
const supplyOK = v => inRange(v, 20.4, 28.8);

// voltageBetween 返回幅值，无法区分反接和负的模拟电压。
function dc(solve, plus, minus) {
  if (!solve.domainOf(plus)?.startsWith('dc') || !solve.sameReference(plus, minus)) return null;
  return solve.potential(plus).re - solve.potential(minus).re;
}

export class PlcInstance extends PowerSupplyBase {
  constructor(def, row) {
    super(def, row);
    this.pin = Object.fromEntries(this.terminals.map(t => [t.id, t]));
    this.powered = this.dqPower = this.auxFault = this.overRange = false;
    this.di = this.command = this.driven = 0;
    this.ai = [0, 0];
    this.volts = [0, 0];
    this.link = new PlcsimLink(() => {
      this.command = 0;
      this._drive(0);
      this.refreshDisplay();
    });
    this.onParamsChanged();
  }

  destroy() { this.link.release(); }

  validateParams(p) {
    const parts = String(p.ip).split('.');
    if (parts.length !== 4 || parts.some(s => !/^(0|[1-9]\d{0,2})$/.test(s) || +s > 255)
        || +parts[0] === 0 || +parts[0] >= 224 || +parts[0] === 127) {
      return '请输入有效的 PLC IPv4 地址，例如 192.168.0.1';
    }
    for (const field of this.definition.adjustableParams()) {
      const v = p[field.id];
      if (field.type === 'number' && (!Number.isFinite(v) || v < field.min || v > field.max
          || (field.step === 1 && !Number.isInteger(v)))) {
        return field.label + '应为 ' + field.min + '～' + field.max + (field.step === 1 ? ' 的整数' : ' V');
      }
      if (field.type === 'select' && !field.options.some(o => o.value === v)) return field.label + '无效';
    }
    if (p.diStart < p.aiStart + 4 && p.aiStart < p.diStart + 2) return 'DI 占 2 字节，AI 占 4 字节，输入地址不能重叠';
    return null;
  }

  onParamsChanged() {
    const p = this.params;
    if (this.validateParams(p)) Object.assign(p, this.definition.defaultParams());
    this.command = 0;
    // 旧工程的手动模式、跟随模式和量程不参与仿真，也不再导出。
    for (const key of ['mode', 'diMin', 'diMax', 'aiRange']) delete p[key];
    this.link.release();
    this._drive(0);
    this.inputs = Array.from({ length: 14 }, (_, i) => bitAddress('I', p.diStart, i));
    this.outputs = Array.from({ length: 10 }, (_, i) => bitAddress('Q', p.dqStart, i));
    this.words = ['IW' + p.aiStart, 'IW' + (p.aiStart + 2)];
    this.inputs.forEach((a, i) => { this.pin['i' + i].tip = a + ' · 数字输入 / 1M'; });
    this.outputs.forEach((a, i) => { this.pin['q' + i].tip = a + ' · PNP 晶体管输出 / 3M'; });
    this.words.forEach((a, i) => { this.pin['ai' + i].tip = a + ' · 模拟输入 / 2M'; });
  }

  _computedLoadImpedance(key) {
    // 直流等效输入阻抗；浮空端经自身阻抗回到相应的公共端。
    const re = key === 'L' ? 120 : key === 'dqL' ? 24000 : key.startsWith('ai') ? 1e7 : 6000;
    return { re, im: 0 };
  }

  onShortCircuit(active) {
    if (active) {
      this.auxFault = true;
      this.working = false;
    }
  }

  closedContactPairs() {
    return this.pairEntries.contacts.flatMap(e =>
      this.driven & (1 << Number(e.key.slice(1))) ? e.pairs : []);
  }

  _drive(bits) {
    if (bits === this.driven) return;
    this.driven = bits;
    invalidateGraphCache();
  }

  readInputs() {
    const values = {};
    this.inputs.forEach((a, i) => { values[a] = !!(this.di & (1 << i)); });
    this.words.forEach((a, i) => { values[a] = this.ai[i]; });
    return { ip: this.params.ip, powered: this.powered, values };
  }

  scan(graph, ctx) {
    super.scan(graph, ctx);
    const { solve } = ctx, t = this.pin, p = this.params;
    this.powered = supplyOK(dc(solve, t.L, t.M));
    if (!this.powered) this.auxFault = false;
    this.working = this.powered && !this.auxFault;
    this.dqPower = this.powered && supplyOK(dc(solve, t.dqL, t.dqM));
    this.di = 0;
    this.overRange = false;
    // 公共端悬空时，多路输入阻抗可能形成分压，不能据此判为有效信号。
    if (this.powered && graph.hasConnection(t.diM)) {
      for (let i = 0; i < 14; i++) {
        const v = dc(solve, t['i' + i], t.diM);
        if (inRange(v, 20, 28)) this.di |= 1 << i;
      }
    }
    const sampleAI = this.powered && graph.hasConnection(t.aiM);
    for (let i = 0; i < 2; i++) {
      const v = sampleAI ? dc(solve, t['ai' + i], t.aiM) ?? 0 : 0;
      if (!inRange(v, 0, 10)) this.overRange = true;
      this.volts[i] = Math.round(v * 100) / 100;
      this.ai[i] = Math.round(Math.max(0, Math.min(10, v)) * 27648 / 10);
    }
    this.command = this.link.update(this.powered, p, this.di, this.ai);
    this._drive(this.dqPower ? this.command : 0);
    const state = [this.powered, this.dqPower, this.auxFault, this.overRange, this.di,
      this.command, this.link.status, this.link.running, ...this.volts, ...this.ai].join(',');
    if (state === this._displayState) return false;
    this._displayState = state;
    return true;
  }

  createDOM() {
    const card = super.createDOM();
    const svg = this._imageLayers[0].el.querySelector('svg');
    const add = (tag, attrs) => {
      const el = document.createElementNS(svg.namespaceURI, tag);
      for (const [key, v] of Object.entries(attrs)) el.setAttribute(key, v);
      svg.appendChild(el);
      return el;
    };
    add('rect', { x: 101, y: 185, width: 146, height: 80, rx: 4, fill: '#e6edf0', stroke: '#556775' });
    this.ipLabel = add('text', { x: 174, y: 208, fill: '#243e4e', 'text-anchor': 'middle',
      'font-size': 14, 'font-weight': 600, 'font-family': 'Consolas, monospace' });
    const led = (x, y, fill = '#9cff57') => {
      const el = add('rect', { x: x - 4, y: y - 3, width: 8, height: 6, rx: 1, fill });
      el.style.filter = 'drop-shadow(0 0 3px ' + fill + ')';
      return el;
    };
    this.lamps = {
      run: led(33, 142), error: led(51, 142, '#ff4d35'), maint: led(69, 142, '#ffbc39'),
      link: led(34, 294), rx: led(34, 314, '#ffda53'),
      di: this.inputs.map((_, i) => led(282 + 14 * i + (i >= 8 ? 8 : 0), 142)),
      dq: this.outputs.map((_, i) => led(282 + 14 * i + (i >= 8 ? 8 : 0), 257))
    };
    const button = this.connectButton = document.createElement('button');
    button.type = 'button';
    button.className = 'plc-connect';
    button.style.cssText = 'position:absolute;left:119px;top:226px;width:122px;height:32px;z-index:4;' +
      'border:none;border-radius:3px;color:white;font-size:14px;font-weight:600;';
    button.addEventListener('mousedown', e => e.stopPropagation());
    button.addEventListener('click', e => {
      e.stopPropagation();
      if (!this.powered) return;
      if (this.link.connected) this.link.release();
      else {
        this.link.connect();
        // 在本次点击内发起连接，让浏览器能直接询问本机网络访问权限。
        this.link.update(this.powered, this.params, this.di, this.ai);
      }
      this.refreshDisplay();
    });
    card.appendChild(button);
    this.refreshDisplay();
    return card;
  }

  refreshDisplay() {
    super.refreshDisplay();
    if (!this.lamps) return;
    const l = this.lamps, button = this.connectButton;
    const show = (lamp, on) => { lamp.style.display = on ? '' : 'none'; };
    const missing = this.command && !this.dqPower;
    show(l.run, this.powered && this.link.connected && this.link.running === true);
    show(l.error, this.auxFault || this.overRange);
    show(l.maint, missing);
    show(l.link, this.link.connected);
    show(l.rx, this.link.connected);
    l.di.forEach((lamp, i) => show(lamp, this.di & (1 << i)));
    l.dq.forEach((lamp, i) => show(lamp, this.command & (1 << i)));
    this.ipLabel.textContent = this.params.ip;
    this.words.forEach((a, i) => {
      this.pin['ai' + i].tip = a + ' · 模拟输入 / 2M' + (this.powered
        ? ' · ' + this.volts[i].toFixed(2) + ' V · 原始值 ' + this.ai[i] : '');
    });
    button.textContent = this.link.connected ? '已连接' : this.link.connecting ? '连接中…' : '连接';
    button.disabled = !this.powered || this.link.connecting;
    button.style.cursor = button.disabled ? 'default' : 'pointer';
    button.style.background = !this.powered ? '#71818a' : this.link.connected ? '#23734e' : '#006b72';
    const diagnostic = this.auxFault ? '辅助电源短路 · 排除后重新上电'
      : this.overRange ? '模拟输入超出量程' : !this.dqPower ? 'DQ 未供电 · 检查 3L+ 和 3M'
      : this.link.connected && this.link.running === false ? 'PLCSIM 未运行'
      : this.link.connected && this.link.running == null ? '无法读取 PLCSIM 运行状态' : '';
    button.title = !this.powered ? '请先接入 24 V 电源' :
      [this.link.status === '未连接' ? '连接本机 PLCSIM' : this.link.status,
        this.link.connected ? '点击断开本台 PLC' : '',
        diagnostic].filter(Boolean).join('\n');
  }
}
