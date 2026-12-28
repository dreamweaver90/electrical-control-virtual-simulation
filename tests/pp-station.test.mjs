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

function addDevice(path) {
  assert.ok(G.config.components.includes(path + '.json'));
  const raw = JSON.parse(readFileSync(new URL('../components/' + path + '.json', import.meta.url)));
  const inst = ComponentFactory.create(new ComponentDefinition(raw), 0);
  G.panel.instances.set(inst.instanceId, inst);
  return inst;
}

test('PP 站关窗运行，三相电机正反转、挡停、光电与磁性传感器供电检测', t => {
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
  Object.assign(optical.params, { target:pp.instanceId, unit:unit('center') });
  Object.assign(magnetic.params, { target:pp.instanceId, unit:unit('slide'), detect:0 });
  const wires = [...supply,
    [pin(ps,'v+'),pin(optical,'red')], [pin(ps,'v-'),pin(optical,'blue')],
    [pin(ps,'v+_1'),pin(magnetic,'red')], [pin(ps,'v-_1'),pin(magnetic,'blue')],
    [pin(motor,'U2'),pin(motor,'V2')], [pin(motor,'V2'),pin(motor,'W2')],
    [pin(ac,'l1'),pin(motor,'U1')]];
  const run = reverse => scan(...wires,
    [pin(ac,'l2'),pin(motor,reverse?'W1':'V1')],
    [pin(ac,'l3'),pin(motor,reverse?'V1':'W1')]);
  run(false);
  assert.ok(motor.getSpeed() > 0 && p.part > 0 && p.part < 0.5);
  assert.equal(optical.params.lit, false);
  assert.equal(magnetic.params.lit, true);
  for (let i=0;i<5;i++) run(false);
  assert.equal(p.part,0.5);
  assert.equal(optical.params.out_npn,true);
  const oldPhase = p.phase;
  run(false);
  assert.notEqual(p.phase,oldPhase);
  assert.equal(p.part,0.5);
  for (let i=0;i<6;i++) run(true);
  assert.ok(motor.getSpeed()<0);
  assert.equal(p.part,0);
  assert.equal(optical.params.lit,false);
  p.beltMotor = null;
  run(false);
  assert.equal(p.part,0);
  scan();
  assert.equal(magnetic.params.lit,false);
});

test('PP 站六个固定气口通过压力网络完成取件、安装、放行及重新上料', t => {
  const {add} = setup(t);
  const pp = addDevice('mechanical/pp_station');
  const motor = add('three_phase_asynchronous_motor');
  const p = pp.params;
  p.beltMotor = motor.instanceId;
  const positions = () => pp.terminals.map(t => [t.x,t.y]);
  const before = positions();
  assert.equal(pp.terminals.length,6);
  for (const term of pp.terminals) {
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
  assert.equal(p.installed,false);
  drive(0,'z_down');
  assert.equal(p.installed,true);
  assert.equal(p.holding,false);
  drive(0,'z_up');
  drive(0,'x_in','release');
  assert.equal(p.slide,0);
  assert.equal(p.gate,1);
  drive(1000,'release');
  assert.equal(p.exit,true);
  assert.equal(p.part,1);
  drive(0);
  assert.equal(p.gate,0);
  pp.loadPart();
  assert.equal(p.entry,true);
  assert.equal(p.installed,false);
  assert.deepEqual(positions(),before);
});

test('PP 站双作用等压保持，中途断真空不计安装，未复位不重新吸取', t => {
  setup(t);
  const pp = addDevice('mechanical/pp_station');
  function move(dt, ...ports) {
    pp.scanPneumatic({ pressureOf:t => ports.includes(t.id) ? 0.6 : 0 },{dt});
  }
  const p = pp.params;
  move(0.3,'x_out');
  move(0.3,'x_out','x_in');
  move(0.2);
  assert.equal(p.slide,0.5);
  move(0.7,'x_in','z_down','vac');
  move(0.7,'z_up','vac');
  move(0.1);
  assert.ok(p.dropped && !p.installed && !p.holding);
  move(0.7,'z_down','vac');
  assert.equal(p.holding,false);
  pp.loadPart();
  move(0.1,'vac');
  assert.equal(p.holding,true);
});

test('PP 站按实际转速更新工件中心，B1 在 20 mm 内有效，反转返回后再次检测到', t => {
  setup(t);
  const pp = addDevice('mechanical/pp_station');
  const p = pp.params;
  const move = (dt,rpm) => pp.advance({ pressureOf:() => 0 },{dt},rpm);
  const entry = () => pp.relativePositions().find(u => u.posKey === 'entry').position;
  assert.equal(entry(),1);
  move(20/52,1000);
  assert.ok(Math.abs(p.part*312 - 20) < 1e-9);
  assert.equal(entry(),1);
  move(0.01,500);
  assert.ok(Math.abs(p.part*312 - 20.26) < 1e-9);
  assert.equal(entry(),0);
  move(1,0);
  assert.equal(entry(),0);
  move(0.02,-500);
  assert.equal(entry(),1);
  move(1,-1000);
  assert.equal(p.part,0);
});

test('PP 站挡块全行程越过导轨，外露杆固定在缸口，正反向挡停和中途断气均不穿入工件', async t => {
  setup(t);
  const pp = addDevice('mechanical/pp_station');
  const p = pp.params;
  const oldDocument = globalThis.document, oldThree = globalThis.THREE;
  t.after(() => {
    if (oldDocument === undefined) delete globalThis.document;
    else globalThis.document = oldDocument;
    if (oldThree === undefined) delete globalThis.THREE;
    else globalThis.THREE = oldThree;
  });
  await import('../js/three.global.js');
  const T = globalThis.THREE;
  // 只替代铭牌贴图的 Canvas，几何、部件变换和包围盒使用项目实际 Three.js。
  globalThis.document = { createElement: () => ({ getContext: () => ({ fillText(){}, fillRect(){} }) }) };
  const scene = new T.Scene();
  const update = buildPPModel(T,scene);
  const bounds = name => new T.Box3().setFromObject(scene.getObjectByName(name));
  function check() {
    update(p);
    scene.updateMatrixWorld(true);
    const head = bounds('挡块'), rod = bounds('挡停杆'), rail = bounds('输送导轨');
    assert.ok(head.min.y > rail.max.y && rod.min.y > rail.max.y);
    assert.ok(Math.abs(rod.min.z - head.max.z) < 1e-6);
    assert.ok(Math.abs(rod.max.z - 108) < 1e-6);
    const pos = scene.getObjectByName('工件壳体').position;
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
  assert.equal(p.part,0.5);
  drive(61,0,true);
  assert.equal(p.gate,1);
  drive(10,1000,true);
  drive(30,1000);
  assert.ok(p.gate >= 0.8 && p.part > 0.5);
  drive(120,1000);
  assert.equal(p.gate,0);
  drive(100,-1000);
  assert.ok(Math.abs((p.part-0.5)*312 - 46) < 1e-6);
  drive(80,-1000,true);
  drive(120,-1000);
  assert.ok(p.part < 0.5);
  assert.equal(p.gate,0);
});

