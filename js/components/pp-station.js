/** PP 站。仿真仅在气路扫描阶段推进，3D 窗关闭时仍可接线、读传感器。 */
import { CylinderInstance } from './cylinder.js';
import { G } from '../globals.js';
import { conveyor } from '../pp-model.js';
import { openStationWindow } from '../pp-station3d.js';

const {travel: beltLength, radius, stopWidth, releaseAt} = conveyor;
// 挡块的入口侧和出口侧分别限制正、反向输送，工件中心必须避开一个半径。
const reverseStop = 0.5 + (2 * radius + stopWidth) / beltLength;

const outputs = [
  ['part', '工件位置 · 0 入口 / 0.5 装配 / 1 出口'],
  ['entry', 'B1 入口有料'],
  ['center', 'B2 装配到位'],
  ['exit', 'B3 出口有料'],
  ['holding', '吸盘吸附到位'],
  ['installed', '嵌件已装入'],
];

export class PPStationInstance extends CylinderInstance {
  constructor(def, rowIndex) {
    super(def, rowIndex);
    this.vacPort = this.terminals.find(t => t.id === 'vac');
  }

  relativePositions() {
    return super.relativePositions().concat(outputs.map(([posKey, label]) => ({
      label, posKey, position: Number(this.params[posKey]),
    })));
  }

  scanPneumatic(pn, ctx) {
    const motor = G.panel?.instances.get(this.params.beltMotor);
    this.advance(pn, ctx, motor?.getSpeed?.() || 0);
  }

  // 独立预览也通过此入口给定转速与各端口气压，不向接线盘注入演示信号。
  advance(pn, ctx, rpm) {
    const p = this.params;
    super.scanPneumatic(pn, ctx);
    p.vacuum = pn.pressureOf(this.vacPort) > 0;
    const travel = rpm / 1000 * ctx.dt / (p.travelTime || 6);
    // 皮带持续运行。端部为接料位，挡停时允许皮带在壳体下打滑。
    p.phase = (p.phase + travel) % 1;
    let next = Math.min(1, Math.max(0, p.part + travel));
    // 壳体横跨挡块时，提前断气也要等壳体通过后才能完全复位。
    if (p.part > 0.5 && p.part < reverseStop) p.gate = Math.max(p.gate, releaseAt);
    if (p.gate < releaseAt) {
      if (p.part <= 0.5) next = Math.min(next, 0.5);
      if (p.part >= reverseStop) next = Math.max(next, reverseStop);
    }
    p.part = next;
    // B1、B3 看壳体是否覆盖端点，B2 要求中心与装配轴线相差不超过 2 mm。
    const distance = p.part * beltLength;
    const eps = 1e-9;  // mm，避免积分舍入把恰在边界上的工件判到区外
    p.entry = distance <= radius + eps;
    p.center = Math.abs(distance - beltLength / 2) <= 2 + eps;
    p.exit = distance >= beltLength - radius - eps;

    const down = p.lift >= 0.99;
    const atSlide = p.slide <= 0.01 && down;
    if (p.holding && !p.vacuum) {
      if (p.slide >= 0.99 && down && p.center) p.installed = true;
      else if (!atSlide) p.dropped = true;
      p.holding = false;
    } else if (p.vacuum && atSlide && !p.installed && !p.dropped) {
      p.holding = true;
    }
    this.refreshDisplay();
    this.view?.update(p, rpm);
  }

  loadPart() {
    if (this.params.holding) {
      G.app?.showToast('请先释放吸盘上的嵌件', 'warn');
      return;
    }
    Object.assign(this.params, { part: 0, entry: true, center: false, exit: false,
      installed: false, dropped: false });
    this.refreshDisplay();
    this.view?.update(this.params);
  }

  handleZoneAction(id, action, phase) {
    if (phase !== 'down') return;
    if (action === 'view3d') this.view ? this.destroy() : this.open3D();
    else if (action === 'load') this.loadPart();
    else super.handleZoneAction(id, action, phase);
  }

  open3D() {
    if (this.view) return;
    this.view = openStationWindow(this.displayName(), () => this.destroy(), () => this.loadPart());
    this.view.update(this.params);
  }

  destroy() {
    this.view?.dispose();
    this.view = null;
  }
}

