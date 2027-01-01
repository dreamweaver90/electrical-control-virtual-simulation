import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setup, pin } from './electrical-fixture.mjs';
import { ComponentDefinition } from '../js/config.js';
import { ComponentFactory } from '../js/components.js';
import { G } from '../js/globals.js';
import { computePneumatics } from '../js/pneumatic.js';
import { invalidateGraphCache } from '../js/graph.js';
import { buildPPModel } from '../js/pp-model.js';
import { buildTableModel } from '../js/table-model.js';

function addDevice(path) {
  assert.ok(G.config.components.includes(path + '.json'));
  const raw = JSON.parse(readFileSync(new URL('../components/' + path + '.json', import.meta.url)));
  const inst = ComponentFactory.create(new ComponentDefinition(raw), 0);
  G.panel.instances.set(inst.instanceId, inst);
  return inst;
}

test('提取安装单元关窗运行，三相电机正反转、挡停、光电与磁性传感器供电检测', t => {
  const { ac, ps, add, scan, supply } = setup(t);
  const pp = addDevice('mechanical/pp_station');
  const motor = add('three_phase_asynchronous_motor');
  const optical = add('photoelectric_sensor');
  const magnetic = add('magnetic_sensor');
  const p = pp.params;
  p.beltMotor = motor.instanceId;
  p.travelTime = 1;
  motor.params.accelTimeOn = 0.05;
  const unit = key => pp.relativePositions().findIndex(v => v.posKey === key);
  Object.assign(optical.params, { target:pp.instanceId, unit:1 });
  Object.assign(magnetic.params, { target:pp.instanceId, unit:unit('slide'), detect:0 });
  const wires = [...supply,
    [pin(ps,'v+'),pin(optical,'red')], [pin(ps,'v-'),pin(optical,'blue')],
    [pin(ps,'v+_1'),pin(magnetic,'red')], [pin(ps,'v-_1'),pin(magnetic,'blue')],
    [pin(motor,'U2'),pin(motor,'V2')], [pin(motor,'V2'),pin(motor,'W2')],
    [pin(ac,'l1'),pin(motor,'U1')]];
  const run = reverse => scan(...wires,
    [pin(ac,'l2'),pin(motor,reverse?'W1':'V1')],
    [pin(ac,'l3'),pin(motor,reverse?'V1':'W1')]);
  pp.setFeedSignal(true);
  run(false);
  assert.ok(motor.getSpeed() > 0 && p.line[0].x > -156 && p.line[0].x < 0);
  assert.equal(optical.params.lit, false);
  assert.equal(magnetic.params.lit, true);
  for (let i=0;i<5;i++) run(false);
  assert.equal(p.line[0].x,0);
  assert.equal(optical.params.out_npn,true);
  const oldPhase = p.phase;
  run(false);
  assert.notEqual(p.phase,oldPhase);
  assert.equal(p.line[0].x,0);
  for (let i=0;i<6;i++) run(true);
  assert.ok(motor.getSpeed()<0);
  assert.equal(p.line.length,0);
  assert.equal(optical.params.lit,false);
  p.beltMotor = null;
  run(false);
  assert.equal(p.line.length,0);
  scan();
  assert.equal(magnetic.params.lit,false);
});

test('提取安装单元六个固定气口通过压力网络完成取件、安装、放行及重新上料', t => {
  const {add} = setup(t);
  const pp = addDevice('mechanical/pp_station');
  const motor = add('three_phase_asynchronous_motor');
  const p = pp.params;
  p.beltMotor = motor.instanceId;
  const positions = () => pp.terminals.map(t => [t.x,t.y]);
  const before = positions();
  const ports = pp.terminals.filter(t=>t.type==='pneumatic');
  assert.equal(ports.length,6);
  pp.setFeedSignal(true);
  for (const term of ports) {
    const src = addDevice('pneumatic/pneumatic_source');
    const wire = {media:'pneumatic',t1:pin(src,'out'),t2:term};
    wire.t1.connections.push(wire);
    wire.t2.connections.push(wire);
    G.wiring.wires.set(term.id,wire);
  }
  invalidateGraphCache();
  function drive(rpm, ...ids) {
    motor.params.speed = rpm;
    for (const [id,w] of G.wiring.wires) {
      const src = w.t1.parentInst;
      if (src.working !== ids.includes(id)) src.handleZoneAction('sw','toggle','down');
    }
    const pn = computePneumatics();
    assert.equal(pn.leaks.length,0);
    for (let i=0;i<35;i++) pp.scanPneumatic(pn,{dt:0.02});
  }
  p.travelTime = 1;
  drive(1000);
  assert.equal(p.center,true);
  drive(0,'z_down','vac');
  assert.equal(p.holding,true);
  drive(0,'z_up','vac');
  assert.equal(p.lift,0);
  drive(0,'x_out','vac');
  assert.equal(p.slide,1);
  drive(0,'z_down','vac');
  assert.equal(p.line[0].installed,false);
  drive(0,'z_down');
  assert.equal(p.line[0].installed,true);
  assert.equal(p.holding,false);
  drive(0,'z_up');
  drive(0,'x_in','release');
  assert.equal(p.slide,0);
  assert.equal(p.gate,1);
  drive(1000,'release');
  assert.equal(p.line.length,0);
  drive(0);
  assert.equal(p.gate,0);
  assert.equal(p.loose.length,1);
  assert.equal(p.loose[0].installed,true);
  assert.ok(p.loose[0].x>207 && p.loose[0].x<353 && p.loose[0].y<50);
  pp.setFeedSignal(false);
  pp.setFeedSignal(true);
  assert.equal(p.entry,true);
  assert.equal(p.line[0].installed,false);
  assert.deepEqual(positions(),before);
});

test('提取安装单元双作用等压保持，途中失压自由落体，取料可继续', t => {
  setup(t);
  const pp = addDevice('mechanical/pp_station');
  const p = pp.params;
  const move = (dt,...ports) => pp.scanPneumatic({pressureOf:t=>ports.includes(t.id)?0.6:0},{dt});
  move(0.3,'x_out');
  move(0.3,'x_out','x_in');
  move(0.2);
  assert.equal(p.slide,0.5);
  move(0.3,'x_in');
  move(0.6,'z_down');
  move(0.15,'vac');
  assert.ok(p.holding && p.pressure < -0.05);
  move(0.6,'z_up','vac');
  move(0.24,'x_out','vac');
  move(0.02);
  assert.ok(!p.holding && p.loose.length === 1);
  assert.ok(p.loose[0].y<172 && p.loose[0].y>150 && p.loose[0].v[1]<0);
  move(0.5,'x_in');
  assert.ok(p.loose[0].y<6 && p.loose[0].y>2);
  move(0.6,'z_down');
  move(0.15,'vac');
  assert.ok(p.holding);
});

test('低位横移受料槽侧壁约束，松盖和移轴同时发生时从原坐标落下', t => {
  setup(t);
  const pp = addDevice('mechanical/pp_station'), p = pp.params;
  const move = (dt,...ports) => pp.advance({pressureOf:t=>ports.includes(t.id)?0.6:0},{dt},0);
  move(0.6,'z_down','vac');
  move(0.6,'x_out','vac');
  assert.ok(p.holding && p.slide*115<=1.5);
  move(0.2,'x_in');
  assert.deepEqual([p.stock,p.remaining,p.loose.length],[5,0,0]);
  move(0.2,'vac');
  move(0.6,'z_up','vac');
  move(0.3,'x_out','vac');
  assert.equal(p.slide,0.5);
  move(0.3,'x_out');
  assert.equal(p.slide,1);
  assert.ok(Math.abs(p.loose[0].z-6.5)<1 && p.loose[0].y<5);
});

test('高处松盖先自由下落，落到止口时才判断同心，偏心不安装', t => {
  setup(t);
  const pp = addDevice('mechanical/pp_station'), p = pp.params;
  const advance = (dt,rpm,...ports) => pp.advance({pressureOf:t=>ports.includes(t.id)?0.6:0},{dt},rpm);
  for (const fraction of [1,0.95]) {
    pp.resetStation();
    pp.setFeedSignal(false);
    pp.setFeedSignal(true);
    advance(3.1,1000);
    advance(0.6,0,'z_down','vac');
    advance(0.6,0,'z_up','vac');
    advance(fraction*0.6,0,'x_out','vac');
    advance(0.03,0);
    assert.equal(p.line[0].installed,false);
    assert.ok(p.loose[0].y<172 && p.loose[0].y>160);
    advance(0.35,0);
    assert.equal(p.line[0].installed,fraction===1);
    assert.equal(p.loose.length,fraction===1 ? 0 : 1);
    if (fraction!==1) assert.ok(p.loose[0].y<121);
  }
});

test('B1 的光束宽度由工件直径确定，反转后再次检测到，完整占位独立判断', t => {
  setup(t);
  const pp = addDevice('mechanical/pp_station');
  const p = pp.params;
  assert.equal(pp.photoelectricPoints()[0].detected,false);
  const move = (dt,rpm) => pp.advance({pressureOf:()=>0},{dt},rpm);
  assert.equal(pp.setFeedSignal(true),true);
  move(20/52,1000);
  assert.ok(Math.abs(p.line[0].x+136)<1e-9);
  assert.equal(pp.photoelectricPoints()[0].detected,true);
  move(0.01,500);
  assert.equal(pp.photoelectricPoints()[0].detected,false);
  pp.setFeedSignal(false);
  assert.equal(pp.setFeedSignal(true),false);
  move(0.02,-500);
  assert.equal(pp.photoelectricPoints()[0].detected,true);
});

let three;
async function modelScene(t) {
  const oldDocument = globalThis.document, oldThree = globalThis.THREE;
  t.after(() => {
    if (oldDocument === undefined) delete globalThis.document;
    else globalThis.document = oldDocument;
    if (oldThree === undefined) delete globalThis.THREE;
    else globalThis.THREE = oldThree;
  });
  await import('../js/three.global.js');
  const T = three ??= globalThis.THREE;
  // 只替代铭牌贴图的 Canvas，几何、部件变换和包围盒使用项目实际 Three.js。
  globalThis.document = { createElement: () => ({ getContext: () => ({ fillText(){}, fillRect(){}, scale(){} }) }) };
  return { T, scene:new T.Scene() };
}

test('输送带和滚筒运动时，两端轴承座、紧固件与三只光电开关固定', async t => {
  setup(t);
  const {T,scene} = await modelScene(t);
  const update = buildPPModel(T,scene);
  const p = addDevice('mechanical/pp_station').params;
  update(p);
  scene.updateMatrixWorld(true);
  const fixed = scene.getObjectsByProperty('name','固定轴端');
  assert.equal(fixed.length,2);
  fixed.push(...['B1','B2','B3'].map(name=>scene.getObjectByName(name)));
  const before = fixed.map(o=>o.matrixWorld.clone());
  for (const phase of [0.11,-0.18]) {
    update({...p,phase});
    scene.updateMatrixWorld(true);
    fixed.forEach((o,i)=>assert.ok(o.matrixWorld.equals(before[i])));
    assert.notEqual(scene.getObjectByName('带面标线').position.x,0);
    assert.notEqual(scene.getObjectByName('滚筒').rotation.z,0);
  }
});

test('十字工作台在两轴行程端点保持导轨、滑台和丝杠的层级关系',async t=>{
  const {T,scene}=await modelScene(t);
  const move=buildTableModel(T,scene);
  const pos=name=>scene.getObjectByName(name).getWorldPosition(new T.Vector3());
  for (const x of [-60,0,60]) for (const y of [-60,0,60]) {
    move(x,y);
    assert.deepEqual(pos('X 滑台').toArray(),[x,0,y]);
    assert.deepEqual(pos('Y 滑台').toArray(),[0,0,y]);
    assert.equal(pos('X 轴丝杠').z,y);
    assert.equal(pos('Y 轴丝杠').z,0);
  }
});

test('提取安装单元挡块全行程越过导轨，正反向挡停和中途断气均不穿入工件', async t => {
  setup(t);
  const pp = addDevice('mechanical/pp_station');
  const p = pp.params;
  pp.setFeedSignal(true);
  const {T,scene} = await modelScene(t);
  const update = buildPPModel(T,scene);
  const bounds = name => new T.Box3().setFromObject(scene.getObjectByName(name));
  function check() {
    update(p);
    scene.updateMatrixWorld(true);
    const head = bounds('挡块'), rod = bounds('挡停杆'), rail = bounds('输送导轨');
    assert.ok(head.min.y > rail.max.y && rod.min.y > rail.max.y);
    assert.ok(Math.abs(rod.min.z - head.max.z) < 1e-6);
    assert.ok(Math.abs(rod.max.z - 108) < 1e-6);
    const pos = scene.getObjectByName('空心壳体').position;
    // 挡块和杆所在高度处，壳体的截面是半径 20 mm 的圆。
    for (const box of [head,rod]) {
      const dx = Math.max(box.min.x-pos.x,0,pos.x-box.max.x);
      const dz = Math.max(box.min.z-pos.z,0,pos.z-box.max.z);
      assert.ok(Math.hypot(dx,dz) >= 20-1e-6);
    }
  }
  function drive(n, rpm, release = false) {
    const pn = { pressureOf: term => release && term.id === 'release' ? 0.6 : 0 };
    for (let i=0; i<n; i++) {
      pp.advance(pn,{dt:0.01},rpm);
      check();
    }
  }
  drive(320,1000);
  assert.equal(p.line[0].x,0);
  drive(61,0,true);
  assert.equal(p.gate,1);
  drive(10,1000,true);
  drive(30,1000);
  assert.ok(p.gate >= 0.8 && p.line[0].x > 0);
  drive(120,1000);
  assert.equal(p.gate,0);
  drive(100,-1000);
  assert.ok(Math.abs(p.line[0].x - 46) < 1e-6);
  drive(80,-1000,true);
  drive(120,-1000);
  assert.ok(p.line[0].x < 0);
  assert.equal(p.gate,0);
});

test('上料只接受有极性的 DC 24 V 上升沿，持续高电平、占位和重置均不重复给料', t=>{
  const {ps,supply,scan}=setup(t);
  const pp=addDevice('mechanical/pp_station'), p=pp.params;
  const set=(a,b)=>scan(...supply,[pin(ps,a),pin(pp,'feed_pos')],[pin(ps,b),pin(pp,'feed_neg')]);
  const forward=()=>set('v+','v-');
  set('v-','v+');
  assert.equal(p.line.length,0);
  forward();
  assert.equal(p.line.length,1);
  const move=()=>pp.advance({pressureOf:()=>0},{dt:1},1000);
  scan(...supply);
  forward(); // 有工件，消费上升沿
  move();
  forward();
  assert.equal(p.line.length,1);
  for (let i=0;i<3;i++) {
    scan(...supply);
    forward();
    move();
  }
  assert.deepEqual(p.line.map(b=>b.x),[-120,-80,-40,0]);
  pp.resetStation();
  forward();
  assert.equal(p.line.length,0);
  scan(...supply);
  forward();
  assert.equal(p.line.length,1);
});

test('五盖依次下滑，第六次空吸，补充不清除物料，重置恢复空带',t=>{
  setup(t);
  const pp=addDevice('mechanical/pp_station'),p=pp.params;
  const drive=(n,rpm,...ports)=>{
    for(let i=0;i<n;i++) pp.advance({pressureOf:t=>ports.includes(t.id)?0.6:0},{dt:0.02},rpm);
  };
  p.travelTime=1;
  for(let i=0;i<5;i++){
    pp.setFeedSignal(true);
    pp.setFeedSignal(false);
    drive(35,1000);
    drive(35,0,'z_down','vac');
    assert.equal(p.stock,4-i);
    assert.ok(p.holding && pp.pressurePoints()[0].mpa < -0.05);
    drive(9,0,'z_up','vac');
    if(i<4) assert.ok(p.remaining>0 && p.remaining<36);
    drive(26,0,'z_up','vac');
    assert.equal(p.remaining,0);
    drive(35,0,'x_out','vac');
    drive(35,0,'z_down','vac');
    drive(10,0);
    assert.equal(p.line[0].installed,true);
    drive(35,0,'z_up');
    drive(35,0,'x_in','release');
    drive(45,1000,'release');
    drive(35,0);
  }
  drive(50,0,'z_down','vac');
  assert.equal(p.holding,false);
  assert.equal(p.pressure,-0.005);
  assert.equal(p.stock,0);
  drive(35,0,'z_up');
  pp.refillCaps();
  assert.equal(p.stock,5);
  assert.equal(p.loose.length,5);
  assert.ok(p.loose.every(b=>b.installed && b.x>205 && b.x<355 && b.y<80));
  pp.resetStation();
  assert.ok(!p.line.length && !p.loose.length && !p.holding && p.stock===5 && p.pressure===0);
});

test('新能力与位置独立，光电常开常闭、压力双输出、断电与断绑定均按电路驱动',t=>{
  const {ps,supply,scan,add}=setup(t);
  const pp=addDevice('mechanical/pp_station');
  const photo=add('photoelectric_sensor'),meter=add('pressure_sensor');
  assert.deepEqual(pp.relativePositions().map(u=>u.posKey),['slide','lift','gate']);
  for(const name of ['relative-position','photoelectric','pressure']) assert.ok(pp.hasCapability(name));
  assert.equal('detect' in photo.params,false);
  assert.ok(!meter.definition.zones?.length);
  assert.ok(meter.validateParams({low:0,high:-1}));
  assert.ok(meter.validateParams({low:-1.1,high:0}));
  const wires=[...supply,[pin(ps,'v+'),pin(photo,'red')],[pin(ps,'v-'),pin(photo,'blue')],
    [pin(ps,'v+_1'),pin(meter,'red')],[pin(ps,'v-_1'),pin(meter,'blue')]];
  const pairs=s=>s.closedContactPairs().map(pair=>pair.map(term=>term.id).join('-'));
  Object.assign(photo.params,{target:pp.instanceId,mode:'nc'});
  Object.assign(meter.params,{target:pp.instanceId,sensorType:'pnp'});
  scan(...wires);
  assert.deepEqual(pairs(photo),['black-blue']);
  assert.deepEqual(pairs(meter),['white-red']);
  assert.equal(meter.params.reading,'0.000');
  pp.setFeedSignal(true);
  Object.assign(meter.params,{low:-1,high:0});
  scan(...wires);
  assert.deepEqual(pairs(photo),[]);
  assert.deepEqual(pairs(meter),['black-red']);
  Object.assign(photo.params,{mode:'no',sensorType:'pnp'});
  Object.assign(meter.params,{low:0,high:1,sensorType:'npn'});
  scan(...wires);
  assert.deepEqual(pairs(photo),['black-red']);
  assert.deepEqual(pairs(meter),['black-blue']);
  scan();
  assert.deepEqual(pairs(meter),[]);
  assert.deepEqual(pairs(photo),[]);
  photo.params.target=meter.params.target=null;
  photo.params.mode='nc';
  scan(...wires);
  assert.equal(meter.params.reading,'----');
  assert.deepEqual(pairs(meter),[]);
  assert.deepEqual(pairs(photo),[]);
});

test('空气压力传感器绑定气源与调压阀，显示实际出气压力并按正压窗口切换输出', t => {
  const { ps, supply, scan, add } = setup(t);
  const source = addDevice('pneumatic/pneumatic_source');
  const regulator = addDevice('pneumatic/pressure_regulator');
  const upstream = add('pressure_sensor'), downstream = add('pressure_sensor');
  for (const [target, meter] of [[source, upstream], [regulator, downstream]]) {
    assert.ok(target.hasCapability('pressure-source') && target.hasCapability('pressure'));
    assert.deepEqual(target.pressurePoints(), [{ label: '出气压力', mpa: 0 }]);
    Object.assign(meter.params, { target: target.instanceId, low: 0.45, high: 0.55 });
  }
  const wires = [...supply, [pin(ps,'v+'),pin(upstream,'red')], [pin(ps,'v-'),pin(upstream,'blue')],
    [pin(ps,'v+_1'),pin(downstream,'red')], [pin(ps,'v-_1'),pin(downstream,'blue')]];
  const hose = [pin(source,'out'), pin(regulator,'p1')];
  function check(input, output, connected = true) {
    scan(...wires, ...(connected ? [hose] : []));
    assert.equal(regulator.params.out_pressure, output);
    for (const [meter, pressure] of [[upstream, input], [downstream, output]]) {
      assert.equal(meter.params.reading, pressure.toFixed(3));
      const active = pressure >= 0.45 && pressure <= 0.55;
      assert.deepEqual(meter.closedContactPairs().map(([a,b]) => [a.id,b.id]),
        [[active ? 'black' : 'white', 'blue']]);
    }
  }
  check(0, 0);
  source.handleZoneAction('sw','on','down');
  check(0.8, 0.5);
  source.params.pressure = 0.3;
  source.onParamsChanged();
  check(0.3, 0.3);
  source.params.pressure = 1.6;
  source.onParamsChanged();
  regulator.params.setPressure = 0.55;
  check(1.6, 0.55);
  check(1.6, 0, false);
  source.handleZoneAction('sw','off','down');
  check(0, 0);
});

test('两种传感器接交流或直流过压时均告警，所有输出断开',t=>{
  const {ac,ps,supply,scan,add}=setup(t);
  const pp=addDevice('mechanical/pp_station');
  for (const id of ['pressure_sensor','photoelectric_sensor']) {
    const sensor=add(id);
    Object.assign(sensor.params,{target:pp.instanceId,mode:'nc'});
    scan([pin(ac,'l1'),pin(sensor,'red')],[pin(ac,'n'),pin(sensor,'blue')]);
    assert.match(sensor.collectAlerts()[0].text,/交流/);
    assert.deepEqual(sensor.closedContactPairs(),[]);
    const wires=[...supply,[pin(ps,'v+'),pin(sensor,'red')],[pin(ps,'v-'),pin(sensor,'blue')]];
    ps.params.outputVoltage=28;
    scan(...wires);
    assert.match(sensor.collectAlerts()[0].text,/超压/);
    assert.deepEqual(sensor.closedContactPairs(),[]);
    ps.params.outputVoltage=24;
    scan(...wires);
    assert.deepEqual(sensor.collectAlerts(),[]);
    assert.equal(sensor.closedContactPairs().length,1);
  }
});
