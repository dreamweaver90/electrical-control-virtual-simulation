/**
 * 断路器共用手柄和短路跳闸逻辑。定时过载和剩余电流保护分别由参数启用。
 */
import { G } from '../globals.js';
import { ComponentInstance } from './component-base.js';

export class BreakerInstance extends ComponentInstance {
  static capabilities = ['trip'];

  // 主触点统一按进线 → 出线配置。支路键与 numericBranches() 一致。
  _poles = this.pairEntries.contacts.flatMap(entry =>
    entry.pairs.map(([input], i) => ({ input, key: 'contact:' + entry.key + ':' + i }))
  );
  // 工程导入会恢复 params。只有器件本身声明了剩余电流参数，才能启用漏保。
  _monitorsReturn = this._poles.length >= 2 && this.definition.params.some(p => p.id === 'residualMA');
  _overloadMs = 0;

  get _hasResidualProtection() {
    return this._monitorsReturn && this.params.residualMA > 0;
  }

  onParamsChanged() {
    // 数字输入框清空时写回 null，恢复面板所示的缺省值，避免无意停用保护。
    const p = this.params;
    for (const key of ['ratedCurrent', 'overloadDelay']) {
      if (p[key] === null) p[key] = this.definition.params.find(d => d.id === key)?.default;
    }
    if (p.leakTripped) {
      if (this._hasResidualProtection) p.switch = false;
      else p.leakTripped = false;
    }
  }

  _trip(flag) {
    this.params.switch = false;
    if (flag) this.params[flag] = true;
    this._overloadMs = 0;
  }

  onShortCircuit(active) {
    if (active && this.params.switch) {
      this._trip();
      this.refreshDisplay();
    }
  }

  scan(graph, ctx) {
    const p = this.params;
    const monitorLoad = p.ratedCurrent > 0 && p.overloadDelay > 0;
    const monitorLeak = this._hasResidualProtection;
    let over = false, re = 0, im = 0;
    if (p.switch && ctx?.solve && (monitorLoad || monitorLeak)) {
      for (const pole of this._poles) {
        const current = ctx.solve.currentOf(this, pole.key);
        if (!current) continue;
        if (monitorLoad && Math.hypot(current.re, current.im) > p.ratedCurrent) over = true;
        if (monitorLeak) {
          // 各极电流先按相量相加，正常去程和回程相互抵消。
          re += current.re;
          im += current.im;
        }
      }
    }

    // 仿真步长换算成毫秒，避免逐轮累加小数秒导致整定时刻晚一拍。
    this._overloadMs = over ? this._overloadMs + ctx.dt * 1000 : 0;
    const leakage = monitorLeak && Math.hypot(re, im) * 1000 >= p.residualMA;
    const overload = over && this._overloadMs >= p.overloadDelay * 1000;
    if (leakage || overload) this._trip(leakage ? 'leakTripped' : 'overloaded');

    // 先判保护，再让基类按 switch 更新触点，下一轮求解即可看到断开。
    super.scan(graph, ctx);
    return leakage || overload;
  }

  handleZoneAction(id, action, phase) {
    const p = this.params;
    if (action === 'test') {
      if (!this._hasResidualProtection || !p.switch || phase !== 'down') return;
      const [a, b] = this._poles;
      if (!(G.solveResult?.voltageBetween(a.input, b.input) > 0)) return;
      this._trip('leakTripped');
      this.refreshDisplay();
      return;
    }
    if (action === 'toggle') {
      if (this._hasResidualProtection && p.leakTripped) return;  // 漏电后须先按 R 复位
      if (p.overloaded) p.overloaded = false;
      this._overloadMs = 0;
    }
    super.handleZoneAction(id, action, phase);
  }

  collectAlerts() {
    const leakage = this._hasResidualProtection && this.params.leakTripped;
    if (!leakage && !this.params.overloaded) return [];
    const reason = leakage ? '漏电跳闸，按 R 复位' : '过载跳闸';
    return [{ key: 'breaker_' + this.instanceId, icon: '⚠', text: this.displayName() + ' ' + reason, bg: '#b94425' }];
  }
}
