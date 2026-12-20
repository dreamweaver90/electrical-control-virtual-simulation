import { ComponentInstance } from './component-base.js';

/**
 * SPD 稳态教学模型。工频正常时三个端子间均为高阻，绝不把 N 与 PE 恒连。
 * 相量求解器不生成微秒浪涌，仅演示持续过压导致的失效、状态窗及模块更换。
 */
export class SurgeProtectorInstance extends ComponentInstance {
  _overvoltageSeconds = 0;

  scan(graph, ctx) {
    super.scan(graph, ctx);
    const p = this.params;
    if (p.failed) return false;
    const [l, n, pe] = this.terminals;
    const maxVoltage = Math.max(...[[l, n], [l, pe], [n, pe]].map(
      ([a, b]) => ctx?.solve?.voltageBetween(a, b) ?? 0
    ));
    this._overvoltageSeconds = maxVoltage > p.uc ? this._overvoltageSeconds + ctx.dt : 0;
    if (this._overvoltageSeconds < p.failureDelay) return false;
    p.failed = true;
    this._overvoltageSeconds = 0;
    return true;
  }

  collectAlerts() {
    if (!this.params.failed) return [];
    return [{ key: 'spd_' + this.instanceId, icon: '⚠', text: this.displayName() + ' 持续过压失效，点击红窗模拟更换', bg: '#b94425' }];
  }
}
