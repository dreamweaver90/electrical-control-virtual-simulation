// PP 站，位置 mm，速度 mm/s，压力 MPa。导轨沿单轴约束，脱离导轨后交给 cannon-es。
import { World, Body, Box, Cylinder, Vec3, SAPBroadphase } from './vendor/cannon-es/dist/cannon-es.js';

export const conveyor = Object.freeze({
  travel:312, radius:20, stopWidth:6, releaseAt:0.8, edge:204, z:64,
});
export const beams = [
  {label:'B1 上料位传感器', x:-156, key:'entry'},
  {label:'B2 装配位传感器', x:0, key:'center'},
  {label:'B3 出料位传感器', x:156, key:'exit'},
];
// 接料箱底、两侧、低进料唇和高后挡板，碰撞体与网格共用尺寸。
export const bin = [
  [280,2,64,150,4,152], [280,29,-10,150,54,4], [280,29,138,150,54,4],
  [207,16,64,4,26,144], [353,29,64,4,54,144],
];
export const pitch = 36;
export function capSeat(index, remaining) {
  const x = -index*pitch - remaining;
  const angle = -0.18 * Math.min(1,-x/pitch);
  return {x, y:116 + Math.max(0,-x-18)*Math.tan(0.18), z:-51, angle};
}

export function initialState() {
  return {
    slide:0, lift:0, gate:0, phase:0, pressure:0, holding:false, vacuum:false,
    line:[], loose:[], stock:5, remaining:0, chuteSpeed:0, refillPending:false,
    entry:false, center:false, exit:false, feedHigh:false, discharge:0,
  };
}

export function feed(p) {
  // B1 已灭时，新壳体仍可能与前一件重叠。检查整个上料空间。
  const x = beams[0].x;
  if (p.line.some(part => Math.abs(part.x-x) < 2*conveyor.radius)) return false;
  if (p.loose.some(b => Math.abs(b.x-x)<36 && Math.abs(b.z-conveyor.z)<36 && b.y>84)) return false;
  p.line = [...p.line, {x, installed:false}].sort((a,b) => a.x-b.x);
  p.entry = true;
  return true;
}

export function refill(p) {
  // 等取走的盖子离开料槽口、下一只滑到位后再从队尾补足。
  if (p.remaining > 0 || (p.holding && p.slide < 0.28 && p.lift > 0.84)) {
    p.refillPending = true;
  } else {
    p.stock = 5;
    p.refillPending = false;
  }
}

function advanceChute(p,dt) {
  if (p.holding && p.slide < 0.28 && p.lift > 0.84) return;
  if (p.remaining > 0) {
    const a = 9810*(Math.sin(0.18) - 0.08*Math.cos(0.18));
    p.remaining = Math.max(0,p.remaining - p.chuteSpeed*dt - a*dt*dt/2);
    p.chuteSpeed = p.remaining ? p.chuteSpeed + a*dt : 0;
  }
  if (p.refillPending && !p.remaining) refill(p);
}

// 盖子底面高度 169-56*lift。横移时须先抬过料槽侧壁，装配时须避开壳体边缘。
function constrainHeldCap(p,previousSlide) {
  if (!p.holding) return;
  const clearChute = (169-122)/56;
  const firstWall = (20-2.5-16)/115;
  const pastWall = (20+2.5+16)/115;
  if (p.lift > clearChute && Math.max(p.slide,previousSlide) > firstWall &&
      Math.min(p.slide,previousSlide) < pastWall) {
    if (previousSlide <= firstWall) p.slide = firstWall;
    else if (previousSlide >= pastWall) p.slide = pastWall;
    else p.lift = clearChute;
  }
  const clearRim = (169-117)/56;
  if (p.lift <= clearRim) return;
  for (const part of p.line) {
    const distance = Math.hypot(part.x,115*(1-p.slide));
    if (distance >= 36 || (!part.installed && distance <= 0.55)) continue;
    if (!part.installed && Math.hypot(part.x,115*(1-previousSlide)) <= 0.55) p.slide = previousSlide;
    else p.lift = part.installed ? (169-119.5)/56 : clearRim;
  }
}

const scale = 0.025; // 40 mm = 一个物理世界单位
const vec = (x,y,z) => new Vec3(x*scale, y*scale, z*scale);
const sizes = {cap:[16,6], shell:[20,31]};

export class PPPhysics {
  constructor(p) {
    this.world = new World({gravity:vec(0,-9810,0),allowSleep:true});
    const w = this.world;
    w.broadphase = new SAPBroadphase(w);
    w.solver.iterations = 12;
    w.defaultContactMaterial.friction = 0.36;
    w.defaultContactMaterial.restitution = 0.09;
    this.mobile = [];
    this.guided = [];
    const box = (x,y,z,dx,dy,dz,angle=0) => {
      const b = new Body({shape:new Box(vec(dx/2,dy/2,dz/2)),position:vec(x,y,z)});
      if (angle) b.quaternion.setFromEuler(0,0,angle);
      w.addBody(b);
      return b;
    };
    box(0,-34,0,2400,6,2000);
    box(0,-10.5,0,460,21,320);
    for (const wall of bin) box(...wall);
    box(0,67.5,64,388,37,48);
    for (const side of [-1,1]) {
      box(0,95,64+side*24,380,5,4);
      box(0,66,64+side*29,396,34,9);
      box(-101,131,-51+side*20,162,12,5,-0.18);
      box(0,117,-51+side*20,43,10,5);
    }
    box(-101,123.5,-51,162,8,43,-0.18);
    box(0,109,-51,43,8,44);
    box(19,117,-51,5,10,41);
    box(61,118,-88,42,216,44);
    box(23,106,133,24,27,46);
    this.gate = box(23,106,64,6,12,10);
    for (const item of p.loose) this.spawn(item);
  }

  spawn({kind,installed=false,x,y,z,v=[0,0,0],q=[0,0,0,1],omega=[0,0,0],sleeping=false}) {
    const [r,h] = sizes[kind];
    const body = new Body({
      mass:kind === 'cap' ? 0.018 : 0.065, shape:new Cylinder(r*scale,r*scale,h*scale,16),
      position:vec(x,y,z), velocity:vec(...v), angularVelocity:new Vec3(...omega),
      sleepSpeedLimit:0.35, sleepTimeLimit:0.45, angularDamping:0.3,
    });
    body.quaternion.set(...q);
    if (sleeping) body.sleep();
    this.world.addBody(body);
    this.mobile.push({kind,installed,body});
  }

  // 在动态掉落物存在时，为带上壳体和料槽盖子更新碰撞面。
  syncGuides(p) {
    let n = 0;
    const place = (kind,x,y,z,angle) => {
      let proxy = this.guided[n];
      if (proxy?.kind !== kind) {
        if (proxy) this.world.removeBody(proxy);
        const [r,h] = sizes[kind];
        proxy = new Body({type:Body.KINEMATIC, shape:new Cylinder(r*scale,r*scale,h*scale,16)});
        proxy.kind = kind;
        this.world.addBody(proxy);
        this.guided[n] = proxy;
      }
      proxy.position.set(x*scale,y*scale,z*scale);
      proxy.quaternion.setFromEuler(0,0,angle);
      proxy.aabbNeedsUpdate = true;
      n++;
    };
    for (const part of p.line) {
      place('shell',part.x,101.5,64,0);
      if (part.installed) place('cap',part.x,116,64,0);
    }
    for (let i=0;i<p.stock;i++) {
      const seat = capSeat(i,p.remaining);
      place('cap',seat.x,seat.y,seat.z,seat.angle);
    }
    while (this.guided.length > n) this.world.removeBody(this.guided.pop());
    this.gate.position.z = (64+36*p.gate)*scale;
    this.gate.aabbNeedsUpdate = true;
  }

  moveBelt(p, speed,dt) {
    const { radius,stopWidth,releaseAt,edge } = conveyor;
    const reverse = speed < 0, dir = reverse ? -1 : 1;
    const back = radius*2 + stopWidth;
    if (p.line.some(item => item.x > 0 && item.x < back)) p.gate = Math.max(p.gate,releaseAt);
    if (!speed || !p.line.length) return;
    // 从最前方工件开始更新，同一节拍内的后件不能越过前件或挡杆。
    let limit = Infinity;
    for (let i = reverse ? 0 : p.line.length-1; i>=0 && i<p.line.length; i-=dir) {
      const part = p.line[i];
      let x = Math.min(dir*(part.x+speed*dt),limit)*dir;
      if (p.gate < releaseAt) {
        if (!reverse && part.x <= 0) x = Math.min(x,0);
        if (reverse && part.x >= back) x = Math.max(x,back);
      }
      part.x = x;
      limit = dir*x-2*radius;
    }
    for (const part of p.line) {
      if (Math.abs(part.x) < edge) continue;
      // 跨过滚筒后倾倒，出口导料唇将工件送进接料箱。
      const side = reverse ? 0 : ((p.discharge++ % 3)-1);
      this.spawn({kind:'shell',installed:part.installed,x:dir*edge,y:101.5,z:64,
        v:[dir*(240+Math.min(300,Math.abs(speed)*0.45)),0,side*118], omega:[side*1.4,0,-dir*4]});
    }
    if (Math.abs(p.line[0].x)>=edge || Math.abs(p.line.at(-1).x)>=edge) {
      p.line = p.line.filter(part=>Math.abs(part.x)<edge);
    }
  }

  suction(p,supply,dt) {
    const atSeat = p.slide < 0.005 && p.lift >= 0.995;
    const contact = atSeat && p.stock>0 && !p.remaining;
    const gain = Math.min(1,Math.max(0,supply)/0.6);
    p.vacuum = gain>0;
    const target = gain ? -gain*(p.holding || contact ? 0.075 : 0.005) : 0;
    p.pressure += (target-p.pressure)*(1-Math.exp(-dt/(gain ? 0.065 : 0.035)));
    if (Math.abs(p.pressure-target)<0.00001) p.pressure = target;
    if (!p.holding && contact && p.vacuum && p.pressure <= -0.03) {
      p.holding = true;
      p.stock--;
      p.remaining = p.stock ? pitch : 0;
    } else if (p.holding && (!p.vacuum || p.pressure > -0.02)) {
      this.release(p);
    }
  }

  release(p) {
    p.holding = false;
    const z = -51+115*p.slide, y = 172-56*p.lift;
    const part = p.line.find(b => !b.installed && Math.hypot(b.x,z-64)<=0.55);
    // 仍贴着取料台时，盖子落回两侧导轨之间，后件不应穿过它。
    if (Math.abs(z+51)<=1.500001 && p.lift>=0.995 && (p.remaining===pitch || !p.stock)) {
      p.stock++;
      p.remaining = 0;
    } else if (part && y <= 120) {
      p.line = p.line.map(b=>b===part ? {...b,installed:true} : b);
    } else {
      this.spawn({kind:'cap',x:0,y,z});
    }
  }

  fall(p,speed,dt) {
    if (!this.mobile.length) return;
    this.syncGuides(p);
    for (const item of this.mobile) {
      const b = item.body;
      if (item.kind !== 'cap') continue;
      const x = b.position.x/scale, y = b.position.y/scale, z = b.position.z/scale;
      // 盖子从上方进入止口时仅允许同心、水平、向下的盖子就位。
      if (b.velocity.y <= 0 && y >= 116 && y <= 120.5 && Math.hypot(b.quaternion.x,b.quaternion.z)<0.03) {
        const match = p.line.find(part => !part.installed && Math.hypot(x-part.x,z-64)<=0.55);
        if (match) {
          p.line = p.line.map(part=>part===match ? {...part,installed:true} : part);
          item.seated = true;
          this.world.removeBody(b);
        }
      }
      if (Math.abs(x)<194 && Math.abs(z-64)<24 && y<=90 && y>=87 && speed) {
        b.wakeUp();
        b.velocity.x = speed*scale;
      }
    }
    this.mobile = this.mobile.filter(b=>!b.seated);
    this.world.step(dt);
  }

  advance(p,dt,rpm,supply,previousSlide) {
    constrainHeldCap(p,previousSlide);
    const speed = rpm/1000 * conveyor.travel / (p.travelTime || 6);
    p.phase = (p.phase + speed*dt/conveyor.travel) % 1;
    // 快照数据不与可变的物理世界或历史记录共享对象。
    if (speed && p.line.length) p.line = p.line.map(part => ({...part}));
    const count = Math.max(1,Math.ceil(dt*240));
    for (let i=0;i<count;i++) {
      const step = dt/count;
      this.moveBelt(p,speed,step);
      this.suction(p,supply,step);
      advanceChute(p,step);
      if (step>0) this.fall(p,speed,step);
    }
    if (this.mobile.length !== p.loose.length || this.mobile.some(({body},i)=>
        body.sleepState!==Body.SLEEPING || !p.loose[i].sleeping)) {
      p.loose = this.mobile.map(({kind,installed,body:b})=>({
        kind,installed, x:b.position.x/scale,y:b.position.y/scale,z:b.position.z/scale,
        v:b.velocity.toArray().map(v=>v/scale),q:b.quaternion.toArray(),omega:b.angularVelocity.toArray(),
        sleeping:b.sleepState===Body.SLEEPING,
      }));
    }
    // 光束沿 Z 穿过带面上方 14 mm；检测是否与壳体截面相交。
    for (const {x,key} of beams) {
      p[key] = p.line.some(part=>Math.abs(part.x-x)<=conveyor.radius+1e-9) ||
        p.loose.some(b=>b.kind==='cap' && Math.abs(b.y-100)<=3 && Math.abs(b.x-x)<=16 && Math.abs(b.z-64)<24);
    }
  }
}
