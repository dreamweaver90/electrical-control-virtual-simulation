import { ComponentInstance } from './component-base.js';
import { G } from '../globals.js';

// 上料端和传感器使用相同的直流判定。传感器还需保留交流误接和过压提示。
function supplyState(solve, plus, minus, volts = 24, tolerance = 0.1) {
  if (!solve || !plus || !minus) return 'off';
  const domain = solve.domainOf(plus);
  const other = solve.domainOf(minus);
  if (!domain || !other || (domain !== other && !solve.sameReference(plus,minus))) return 'off';
  const a = solve.potential(plus), b = solve.potential(minus);
  if (!a || !b) return 'off';
  const v = a.re - b.re;
  if (domain.startsWith('ac') && Math.hypot(v,(a.im||0)-(b.im||0))>0.1) return 'ac';
  if (!domain.startsWith('dc') || !other.startsWith('dc') || v<=0) return 'off';
  if (v > volts*(1+tolerance)+1e-9) return 'over';
  return v >= volts*(1-tolerance)-1e-9 ? 'on' : 'off';
}

export function dcInput(solve,plus,minus) {
  return supplyState(solve,plus,minus)==='on';
}

class StationSensor extends ComponentInstance {
  constructor(def,row) {
    super(def,row);
    this.red = this.terminals.find(t => t.id === 'red');
    this.blue = this.terminals.find(t => t.id === 'blue');
  }

  scan(graph, ctx) {
    const p = this.params;
    this._supply = supplyState(ctx.solve,this.red,this.blue,p.workingVoltage,p.voltTol);
    const powered = this._supply === 'on';
    const target = G.panel?.instances.get(p.target);
    // 无绑定和断电均禁止输出，不能把无效数据取反变成常闭信号。
    const value = target && powered ? this.measure(target) : null;
    const valid = value != null;
    const a = valid && this.inRange(value);
    const b = valid && !a && this.hasComplement;
    const next = {
      powered, valid, lit:a, out_npn:a && p.sensorType === 'npn', out_pnp:a && p.sensorType === 'pnp',
    };
    if (this.hasComplement) Object.assign(next, {
      reading:valid ? value.toFixed(3) : '----', outB:b,
      white_npn:b && p.sensorType === 'npn', white_pnp:b && p.sensorType === 'pnp',
    });
    const changed = Object.keys(next).some(k => p[k] !== next[k]);
    Object.assign(p,next);
    super.scan(graph,ctx);
    return changed;
  }

  collectAlerts() {
    const error = {ac:'接入交流电源',over:'电源超压'}[this._supply];
    if (!error) return [];
    return [{key:this._supply+'_'+this.instanceId,icon:'⚠',bg:'#e74c3c',text:this.displayName()+' '+error}];
  }
}

export class PhotoelectricSensorInstance extends StationSensor {
  measure(target) {
    const value = target.photoelectricPoints?.()[this.params.unit]?.detected;
    return typeof value === 'boolean' ? value : null;
  }
  inRange(value) { return this.params.mode === 'nc' ? !value : value; }

  // 旧工程的 PP 光电单元 4/5/6 原为 B1/B2/B3，其他旧位置没有等价光束。
  onParamsChanged() {
    const p = this.params;
    if (!Object.hasOwn(p,'detect')) return;
    if ([4,5,6].includes(Number(p.unit))) {
      p.unit = Number(p.unit)-4;
      p.mode = Number(p.detect) === 0 ? 'nc' : 'no';
    } else {
      p.target = null;
      p.unit = 0;
    }
    delete p.detect;
    delete p.tolerance;
  }
}

export class PressureSensorInstance extends StationSensor {
  get hasComplement() { return true; }
  measure(target) {
    const value = target.pressurePoints?.()[this.params.unit]?.mpa;
    return Number.isFinite(value) ? value : null;
  }
  inRange(value) { return value >= this.params.low && value <= this.params.high; }
  validateParams({low,high}) {
    if (![low,high].every(v => Number.isFinite(v) && Math.abs(v) <= 1)) return '上下限应在 −1 到 +1 MPa 之间';
    if (low > high) return '气压下限不能高于上限';
  }

  refreshDisplay() {
    super.refreshDisplay();
    if (!this._imageLayers) return;
    const panel = this._imageLayers.find(layer => layer.id === 'screen')?.el;
    if (!panel) return;
    const reading = this.params.reading || '----';
    if (this._lastScreen === panel && this._lastReading === reading) return;
    this._lastScreen = panel;
    this._lastReading = reading;
    const digits = reading === '----' ? ' ----' : reading.padStart(6,' ').replace('.','');
    // 数码管自顶端沿顺时针为 a 至 f，中央横段 g。
    const segments = ['abcdef','bc','abged','abcdg','bcfg','acdfg','acdefg','abc','abcdefg','abcdfg'];
    panel.querySelectorAll('[data-digit]').forEach((digit,i) => {
      const active = digits[i] === '-' ? 'g' : segments[digits[i]] || '';
      for (const path of digit.children) path.style.opacity = active.includes(path.dataset.seg) ? 1 : 0.08;
    });
    panel.querySelector('[data-point]').style.opacity = this.params.valid ? 1 : 0;
  }
}
