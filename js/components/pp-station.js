/** 所有机械与物料状态在扫描阶段更新。关闭 3D 窗不影响信号和碰撞。 */
import { CylinderInstance } from './cylinder.js';
import { G } from '../globals.js';
import { PPPhysics, initialState, beams, feed, refill, conveyor } from '../pp-physics.js';
import { openStationWindow } from '../pp-station3d.js';
import { dcInput } from './station-sensors.js';

export class PPStationInstance extends CylinderInstance {
  static capabilities = ['relative-position','photoelectric','pressure'];

  constructor(def,rowIndex) {
    super(def,rowIndex);
    const pin = id => this.terminals.find(t => t.id===id);
    this.vacPort = pin('vac');
    this.plus = pin('feed_pos');
    this.minus = pin('feed_neg');
    Object.assign(this.params,initialState());
    this.physics = new PPPhysics(this.params);
  }

  // relativePositions 继承气缸实现，仅返回 X、Z、S。
  photoelectricPoints() {
    return beams.map(({label,key})=>({label,detected:this.params[key]}));
  }

  pressurePoints() {
    return [{label:'真空吸盘',mpa:this.params.pressure}];
  }

  onParamsChanged() {
    const p = this.params;
    if (Object.hasOwn(p,'part')) {
      // 早期单壳体工程：0～1 的旧位置仅在导入时换算一次。
      p.line = [{x:(p.part-0.5)*conveyor.travel,installed:!!p.installed}];
      p.stock = p.holding || p.installed || p.dropped ? 4 : 5;
      delete p.part;
      delete p.installed;
      delete p.dropped;
    }
    this.physics = new PPPhysics(p);
  }

  setFeedSignal(high) {
    const rising = high && !this.params.feedHigh;
    this.params.feedHigh = high;
    return rising && feed(this.params);
  }

  scan(graph,ctx) {
    super.scan(graph,ctx);
    const high = dcInput(ctx.solve,this.plus,this.minus);
    const changed = high !== this.params.feedHigh;
    this.setFeedSignal(high);
    return changed;
  }

  scanPneumatic(pn,ctx) {
    const motor = G.panel?.instances.get(this.params.beltMotor);
    this.advance(pn,ctx,motor?.getSpeed?.() || 0);
  }

  // 试运行页给定气压和转速，复用接线盘的物理扫描。
  advance(pn,ctx,rpm) {
    const previousSlide = this.params.slide;
    const supply = pn.pressureOf(this.vacPort);
    // 同一拍松开真空并移轴时，先按松开瞬间的坐标释放，再更新气缸。
    if (this.params.holding && !supply) this.physics.release(this.params);
    super.scanPneumatic(pn,ctx);
    this.physics.advance(this.params,ctx.dt,rpm,supply,previousSlide);
    this.refreshDisplay();
    this.view?.update(this.params,rpm);
  }

  refillCaps() {
    refill(this.params);
    this.refreshDisplay();
    this.view?.update(this.params);
  }

  resetStation() {
    // 外部接线和配置保留，输入保持高电平时不制造额外上升沿。
    Object.assign(this.params,initialState(),{feedHigh:this.params.feedHigh});
    this.physics = new PPPhysics(this.params);
    this.refreshDisplay();
    this.view?.update(this.params);
  }

  refreshDisplay() {
    super.refreshDisplay();
    const svg = this._imageLayers?.[0]?.el.querySelector('svg');
    if (!svg || !this.params.line) return;
    const signature = this.params.line.map(b=>Math.round(b.x)+':'+Number(b.installed)).join(',');
    if (this._card === svg && signature === this._signature) return;
    this._card = svg;
    this._signature = signature;
    const ns = 'http://www.w3.org/2000/svg';
    const g = svg.querySelector('[data-line]') || document.createElementNS(ns,'g');
    g.setAttribute('data-line','');
    g.replaceChildren(...this.params.line.map(b=>{
      const circle = document.createElementNS(ns,'circle');
      circle.setAttribute('cx',134 + b.x*92/156);
      circle.setAttribute('cy',88);
      circle.setAttribute('r',7);
      circle.setAttribute('stroke','#ff644c');
      circle.setAttribute('stroke-width',3);
      circle.setAttribute('fill',b.installed ? '#75cfff' : '#192e41');
      return circle;
    }));
    if (!g.parentNode) svg.appendChild(g);
  }

  handleZoneAction(id,action,phase) {
    if (action === 'view3d' && phase === 'down') this.view ? this.destroy() : this.open3D();
    else super.handleZoneAction(id,action,phase);
  }

  open3D() {
    if (this.view) return;
    this.view = openStationWindow(this.displayName(),()=>this.destroy(),()=>this.refillCaps(),()=>this.resetStation());
    this.view.update(this.params);
  }

  destroy() {
    this.view?.dispose();
    this.view = null;
  }
}
