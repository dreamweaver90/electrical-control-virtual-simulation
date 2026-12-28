import test from 'node:test';
import assert from 'node:assert/strict';
import { setup, pin } from './electrical-fixture.mjs';
import { G } from '../js/globals.js';
import { SimulationEngine } from '../js/engine.js';
import { PlcsimLink } from '../js/plcsim-link.js';

function rig(t) {
  const { ac, ps, add, scan, supply, alerts } = setup(t);
  const plc = add('siemens_cpu1214c'), p = plc.pin;
  const plus = pin(ps, 'v+'), minus = pin(ps, 'v-');
  const main = [[plus, p.L], [minus, p.M]];
  const dq = [[plus, p.dqL], [minus, p.dqM]];
  return { ac, ps, plc, p, add, plus, minus, main, dq, alerts, run: (...w) => scan(...supply, ...w) };
}

test('1214C 与开关电源等高，35 个端子可接线，地址跨字节并防重叠', t => {
  const { plc, ps, p } = rig(t);
  assert.equal(plc.definition.size.height, ps.definition.size.height);
  assert.equal(plc.terminals.length, 35);
  assert.ok(plc.terminals.every(t => !t.isHidden && t.connectLimit > 0));
  assert.equal(new Set(plc.terminals.map(t => t.x + ',' + t.y)).size, 35);
  Object.assign(plc.params, { diStart: 100, dqStart: 100, aiStart: 102 });
  plc.onParamsChanged();
  assert.deepEqual([plc.inputs[0], plc.inputs[13], plc.outputs[9], ...plc.words],
    ['I100.0', 'I101.5', 'Q101.1', 'IW102', 'IW104']);
  assert.match(p.i0.tip, /I100.0/);
  for (const invalid of [{ ip: '1.2.3.256' }, { ip: 'abc' }, { aiStart: 97 }, { aiStart: 101 },
    { diStart: 1023 }, { dqStart: 0.5 }, { aiStart: 1021 }]) {
    assert.ok(plc.validateParams({ ...plc.params, ...invalid }));
  }
});

test('主电源极性、交流、欠压和过压检查，辅助电源随动，M 可共地，短路后重新上电', t => {
  const { ac, ps, plc, p, run, main, plus, minus } = rig(t);
  const aux = s => s.voltageBetween(p.auxL, p.auxM);
  assert.equal(aux(run(main[0])), null);
  assert.equal(aux(run([minus, p.L], [plus, p.M])), null);
  assert.equal(aux(run([pin(ac, 'l1'), p.L], [pin(ac, 'n'), p.M])), null);
  for (const v of [20, 29, 20.4, 28.8, 24]) {
    ps.params.outputVoltage = v;
    assert.equal(aux(run(...main)), v < 20.4 || v > 28.8 ? null : 24);
  }
  assert.ok(aux(run(...main, [minus, p.auxM])) > 23.99);
  assert.equal(aux(run(...main, [p.auxL, p.auxM])), null);
  assert.equal(plc.auxFault, true);
  run();
  assert.equal(aux(run(...main)), 24);
  assert.equal(aux(run()), null);
});

test('14 路 DI 以 1M 为参考，按固定的 20～28 V 窗口独立采样', t => {
  const { plc, p, run, main } = rig(t);
  const all = plc.inputs.map((_, i) => [p.auxL, p['i' + i]]);
  run(...main, ...all);
  assert.equal(plc.di, 0);
  run(...main, all[0], ...plc.inputs.slice(1).map((_, i) => [p.auxM, p['i' + (i + 1)]]));
  assert.equal(plc.di, 0);
  const wires = [...main, [p.auxM, p.diM], ...all];
  run(...wires);
  assert.equal(plc.di, 0x3fff);
  Object.assign(plc.params, { diMin: 25, diMax: 26, mode: 'mirror' });
  plc.onParamsChanged();
  run(...wires);
  assert.equal(plc.di, 0x3fff);
  assert.equal(plc.driven, 0);
  assert.deepEqual(plc.definition.adjustableParams().map(x => x.id), ['ip','diStart','dqStart','aiStart']);
  for (const v of [19,20,28,29]) {
    plc.definition.sourceDef.voltage = v;
    run(...wires);
    assert.equal(plc.di, v >= 20 && v <= 28 ? 0x3fff : 0);
  }
  plc.definition.sourceDef.voltage = 24;
  run(...main, [p.auxM, p.diM], all[13]);
  assert.equal(plc.di, 1 << 13);
  assert.equal(plc.readInputs().values['I1.5'], true);
});

test('两路 AI 以 2M 为参考，固定 0～10 V 对应 0～27648，超量程限幅并报警', t => {
  const { plc, p, run, main, add, ac } = rig(t);
  const source = add('ac_power_380v_3phase');
  source.definition.sourceDef = { type: 'dc', voltage: 5, pins: { l1: 1, l2: -1, n: 0 } };
  const wires = [...main, [pin(source, 'l1'), p.ai0], [pin(source, 'l2'), p.ai1], [pin(source, 'n'), p.aiM]];
  run(...wires.slice(0, -1));
  assert.deepEqual(plc.ai, [0, 0]);
  run(...wires);
  assert.deepEqual(plc.ai, [13824, 0]);
  assert.equal(plc.overRange, true);
  source.definition.sourceDef.pins.l2 = 0.5;
  source.definition.sourceDef.voltage = 10;
  run(...wires);
  assert.deepEqual(plc.ai, [27648, 13824]);
  assert.equal(plc.readInputs().values.IW66, 13824);
  assert.equal(plc.overRange, false);
  source.definition.sourceDef.pins.l2 = 0;
  source.definition.sourceDef.voltage = 12;
  run(...wires);
  assert.deepEqual(plc.ai, [27648, 0]);
  run(...main, [pin(ac, 'l1'), p.ai0], [pin(ac, 'n'), p.aiM]);
  assert.deepEqual(plc.ai, [0, 0]);
});

test('仅 PLCSIM 驱动，10 路 PNP 输出还需独立供电；断电清零', t => {
  const { plc, p, main, dq, plus, minus, add, run } = rig(t);
  const load = add('resistor');
  load.params.impedance = 240;
  const wires = [...main, [pin(load, 'r1'), p.q9], [pin(load, 'r2'), minus]];
  const voltage = s => s.voltageBetween(p.q9, minus);
  run(...wires, ...dq);
  plc.handleZoneAction('q9', 'toggleQ', 'down');
  assert.equal(plc.command, 0);
  assert.equal(plc.definition.zones, null);
  assert.equal(plc.writeOutputs, undefined);
  let simulatedQ = 1023;
  t.mock.method(plc.link, 'update', powered => powered ? simulatedQ : 0);
  for (const partial of [[], [dq[0]], [dq[1]], [[minus, p.dqL], [plus, p.dqM]]]) {
    assert.ok(voltage(run(...wires, ...partial)) < 1e-6);
    assert.equal(plc.command, 1023);
    assert.equal(plc.driven, 0);
  }
  const s = run(...wires, ...dq);
  for (let i = 0; i < 10; i++) assert.ok(s.voltageBetween(p['q' + i], minus) > 23.9);
  simulatedQ = 511;
  assert.ok(voltage(run(...wires, ...dq)) < 1e-6);
  assert.equal(plc.driven, 511);
  run(...dq);
  assert.equal(plc.command, 0);
  assert.equal(plc.driven, 0);
});

function fakeBridge(t,origin='http://127.0.0.1:8001') {
  const sockets=[], original=globalThis.WebSocket;
  globalThis.location={origin};
  globalThis.WebSocket=class {
    readyState=0;
    bufferedAmount=0;
    sent=[];
    constructor(url) { this.url=new URL(url); sockets.push(this); }
    open() { this.readyState=1; this.onopen(); }
    send(message) { this.sent.push(message); }
    receive(data) { this.onmessage({data:JSON.stringify(data)}); }
    close() { this.readyState=3; }
    end(code) { this.close(); this.onclose({code}); }
  };
  t.after(()=>{ globalThis.WebSocket=original; delete globalThis.location; });
  return sockets;
}

test('在线站点仅在点击后访问本机通信桥，I/O 不发往网站', t => {
  const { plc, main, dq, p, minus, plus, run } = rig(t);
  const sockets = fakeBridge(t, 'https://leng1990.com');
  const scan = () => run(...main, ...dq, [minus, p.diM], [plus, p.i0]);
  scan();
  assert.equal(sockets.length, 0);
  plc.link.connect();
  scan();
  assert.equal(sockets.length, 1);
  const ws = sockets[0];
  assert.equal(ws.url.href, 'ws://127.0.0.1:18117/api/plcsim/ws?ip=192.168.0.1&i=0&q=0&a=64');
  ws.open();
  assert.deepEqual(ws.sent, ['1,0,0']);
  ws.receive({q:1,run:true});
  scan();
  assert.equal(plc.driven, 1);
  assert.equal(plc.link.running, true);
  plc.link.release();
  assert.equal(plc.driven, 0);
});

test('仅接受指定 HTTPS 来源，拒绝其他端口、子域名和相似域名', t => {
  const sockets = fakeBridge(t);
  for (const origin of ['http://leng1990.com', 'https://leng1990.com:8001',
    'https://a.leng1990.com', 'https://leng1990.com.example.org', 'null']) {
    globalThis.location.origin = origin;
    const link = new PlcsimLink();
    link.connect();
    link.update(true, {}, 0, [0, 0]);
    assert.equal(link.connecting, false, origin);
    assert.equal(sockets.length, 0);
  }
});

test('在线联机区分浏览器阻止与通信程序不可达，权限结果不覆盖新连接', async t => {
  const { plc } = rig(t), sockets = fakeBridge(t, 'https://leng1990.com');
  const saved = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  t.after(() => {
    if (saved) Object.defineProperty(globalThis, 'navigator', saved);
    else delete globalThis.navigator;
  });
  let state = 'denied';
  const permissions = { async query({name}) {
    if (name === 'loopback-network') throw new TypeError('unsupported');
    return {state};
  } };
  Object.defineProperty(globalThis, 'navigator', {value:{permissions}, configurable:true});
  const start = () => {
    plc.link.connect();
    plc.link.update(true, plc.params, 0, [0,0]);
    return sockets.at(-1);
  };
  const first = start();
  const denied = first.onerror();
  first.onclose?.({code:1006});
  await denied;
  assert.match(plc.link.status, /浏览器已阻止/);
  state = 'granted';
  await start().onerror();
  assert.match(plc.link.status, /PLCBridge 1\.5/);
  state = 'denied';
  const pending = start().onerror();
  plc.link.release();
  const retry = start();
  retry.open();
  retry.receive({q:0, run:true});
  await pending;
  assert.equal(plc.link.status, '已连接');
  plc.link.release();
});

test('WebSocket 断电后迟到的响应失效，异常数据或连接关闭清零', t => {
  const {plc,main,dq,run}=rig(t), sockets=fakeBridge(t,'http://127.0.0.1:18117');
  const scan=()=>run(...main,...dq);
  scan();
  for(const q of [12,33,9]) {
    plc.link.connect();
    scan();
    const socket=sockets.at(-1);
    socket.open();
    socket.receive({q});
    scan();
    assert.equal(plc.driven,q);
    if(q===12) run(...dq);
    if(q===33) socket.end(4008);
    if(q===9) socket.receive({q:1024});
    socket.receive({q:88});
    scan();
    assert.equal(plc.driven,0);
    assert.equal(plc.link.connected,false);
    assert.equal(socket.readyState,3);
  }
});

test('通信桥先启动，PLCSIM 缺席时不重试，启动后可手动连接', t => {
  const {plc}=rig(t), sockets=fakeBridge(t);
  const tick=()=>plc.link.update(true,plc.params,0,[0,0]);
  plc.link.connect(); tick();
  sockets[0].end(4424);
  assert.match(plc.link.status,/PLCSIM V16.*V18.*V20/);
  assert.equal(tick(),0);
  assert.equal(sockets.length,1);
  plc.link.connect(); tick();
  sockets[1].open(); sockets[1].receive({q:9});
  assert.equal(tick(),9);
  plc.link.release();
});

test('8001 与通信端口独立，后台停扫、恢复同步、无变化不重复发送', t => {
  const {plc}=rig(t), sockets=fakeBridge(t), link=plc.link;
  let time=0;
  t.mock.method(performance,'now',()=>time);
  const tick=di=>link.update(true,plc.params,di,[13824,27648]);
  link.connect(); tick(0); tick(1);
  const ws=sockets[0];
  assert.equal(ws.url.origin,'ws://127.0.0.1:18117');
  ws.open();ws.receive({q:9,run:true});
  assert.equal(tick(1),9);
  time=120000;
  ws.receive({q:33,run:true});
  assert.equal(tick(1),33);
  assert.equal(link.connected,true);
  assert.deepEqual(ws.sent,['1,13824,27648']);
  link.resync();tick(1);tick(2);tick(2);
  assert.deepEqual(ws.sent,['1,13824,27648','1,13824,27648','2,13824,27648']);
  link.release();
  globalThis.location.origin='http://example.org:8001';
  link.connect();tick(3);
  assert.equal(sockets.length,1);
});

test('8000 同 IP 接管立即清零，旧会话不能断开新连接或自动抢回', t => {
  const {plc,main,dq,run}=rig(t), sockets=fakeBridge(t,'http://127.0.0.1:8000');
  const scan=()=>run(...main,...dq);
  scan();assert.equal(sockets.length,0);
  const start=()=>{
    plc.link.connect();scan();
    const ws=sockets.at(-1);
    ws.open();ws.receive({q:12});scan();
    assert.equal(plc.driven,12);
    return ws;
  };
  const old=start();
  old.end(4409);
  assert.equal(plc.driven,0);
  assert.match(plc.link.status,/转给/);
  plc.link.resync();scan();
  assert.equal(sockets.length,1);
  const current=start();
  old.end(1000);old.receive({q:1});scan();
  assert.equal(plc.driven,12);
  assert.equal(plc.link.connected,true);
  plc.link.release();
  assert.equal(current.readyState,3);
  assert.equal(plc.driven,0);
});

test('两台 PLC 的 I0.0、Q0.0 相互独立，第二台可保持四种输入', t => {
  const { plc: a, add, plus, minus, main, dq, run } = rig(t);
  const b = add('siemens_cpu1214c'), buttons = add('button_module_8');
  const traffic = add('traffic_intersection'), lamps = add('indicator_module_8');
  b.params.ip = '192.168.0.2';
  b.onParamsChanged();
  const wires = [
    ...main, ...dq, [minus, a.pin.diM], [plus, a.pin.i0],
    [a.pin.q2, pin(traffic, 'ew_green_1')], [pin(traffic, 'ew_green_2'), minus],
    [plus, b.pin.L], [minus, b.pin.M], [plus, b.pin.dqL], [minus, b.pin.dqM], [minus, b.pin.diM],
    [plus, pin(buttons, 's1_l')], [pin(buttons, 's1_r'), b.pin.i0],
    [plus, pin(buttons, 's2_l')], [pin(buttons, 's2_r'), b.pin.i1],
    [b.pin.q0, pin(lamps, 'l1')], [b.pin.q1, pin(lamps, 'l2')], [b.pin.q2, pin(lamps, 'l3')],
    [pin(lamps, 'com'), minus],
  ];
  assert.deepEqual([a.params.ip, b.params.ip], ['192.168.0.1','192.168.0.2']);
  t.mock.method(a.link, 'update', () => 12);
  t.mock.method(b.link, 'update', (powered, p, di) => [4,1,1,2][di]);
  for (const [zone, mask, q] of [[null,0,4],['s1',1,1],['s2',3,2],['s1',2,1],['s2',0,4]]) {
    if (zone) buttons.handleZoneAction(zone, 'toggle', 'down');
    run(...wires);
    assert.deepEqual([a.di, a.driven, b.di, b.driven], [1,12,mask,q]);
    assert.ok(traffic.params.lit_ew_green);
    for (let i=0; i<3; i++) assert.equal(!!lamps.params['lit_'+(i+1)], !!(q & (1<<i)));
  }
});

test('连接只发送 IP 和 I/O 配置，地址不匹配时不重试', t => {
  const sockets=fakeBridge(t), link=new PlcsimLink();
  const tick=()=>link.update(true,{ip:'192.168.0.2',diStart:100,dqStart:0,aiStart:64},3,[0,0]);
  link.connect();tick();
  assert.equal(sockets[0].url.search,'?ip=192.168.0.2&i=100&q=0&a=64');
  sockets[0].end(4423);
  assert.equal(link.connected,false);
  assert.match(link.status,/IP/);
  assert.equal(tick(),0);
  assert.equal(sockets.length,1);
});

test('共用 3L+ 的 Q0.0、Q0.1 并接不短路，任一路导通均给同一节点供电', t => {
  const {plc, ps, p, main, dq, minus, run} = rig(t);
  let q;
  t.mock.method(plc.link,'update',powered => powered ? q : 0);
  for (q of [0,1,2,3,0]) {
    run(...main,...dq,[p.q0,p.q1],[p.q1,p.i0],[p.diM,minus]);
    assert.equal(plc.di,q ? 1 : 0);
    assert.equal(plc.driven,q);
    assert.equal(ps.working,true);
  }
});

test('Q0.0 直接接到 3M 仅在输出导通时短路，外部开关电源锁断', t => {
  const {plc, ps, p, main, dq, run, alerts} = rig(t);
  let q=0;
  t.mock.method(plc.link,'update',powered => powered ? q : 0);
  run(...main,...dq,[p.q0,p.dqM]);
  assert.equal(ps.working,true);
  q=1;
  run(...main,...dq,[p.q0,p.dqM]);
  assert.equal(ps.params.short_circuit,true);
  assert.match(alerts()[0].text,/短路.*复位/);
  assert.equal(ps.working,false);
  assert.equal(plc.powered,false);
});

test('RUN 灯优先显示独立状态，Q 为零也能亮，断开清除，状态未知不根据 Q 猜测', async t => {
  const { plc, run, main, dq } = rig(t);
  const lamp = () => ({ style: {} });
  plc.lamps = { run: lamp(), link: lamp(), rx: lamp(), error: lamp(), maint: lamp(), di: [], dq: [] };
  plc.connectButton = lamp();
  plc.ipLabel = {};
  const sockets=fakeBridge(t);
  run(...main, ...dq);
  plc.link.connect();
  run(...main,...dq);
  sockets[0].open();
  for (const [data, lit] of [[{q:0,run:true},true],[{q:0,run:false},false],
    [{q:1,run:false},false],[{q:1,run:null},false],[{q:1},false],[{q:0},false],[{q:0,run:true},true]]) {
    sockets[0].receive(data);
    run(...main, ...dq);
    await new Promise(resolve => setImmediate(resolve));
    run(...main, ...dq);
    plc.refreshDisplay();
    assert.equal(plc.lamps.run.style.display === '', lit, JSON.stringify(data));
    assert.equal(plc.link.running, data.run ?? null);
    await new Promise(resolve => setImmediate(resolve));
  }
  plc.link.release();
  assert.equal(plc.link.running, null);
  assert.equal(plc.lamps.run.style.display, 'none');
});

test('失焦立刻释放自复位按钮并同步常开和常闭输入，自保持按钮不变', t => {
  const {add,plc,main,minus,plus,run,p}=rig(t);
  const sb=add('button_no_nc_independent');
  const saved={window:globalThis.window,document:globalThis.document};
  t.after(()=>Object.assign(globalThis,saved));
  globalThis.window=new EventTarget();
  globalThis.document=new EventTarget();
  document.createElement=()=>Object.assign(new EventTarget(),{style:{}});
  const engine=new SimulationEngine();
  G.app={engine};
  engine._timer=1;
  t.mock.method(engine,'_updateAlerts',()=>{});
  let zone;
  sb._bindZones({appendChild:el=>{zone=el}},sb.definition);
  const wires=[...main,[minus,p.diM],[plus,pin(sb,'no_1_u')],[plus,pin(sb,'nc_1_u')],
    [pin(sb,'no_1_d'),p.i0],[pin(sb,'nc_1_d'),p.i1]];
  const press=()=>zone.dispatchEvent(Object.assign(new Event('mousedown'),{button:0}));
  run(...wires);
  assert.equal(plc.di,2);
  press();run(...wires);
  assert.equal(plc.di,1);
  window.dispatchEvent(new Event('blur'));
  assert.equal(sb.params.pushed,false);
  assert.equal(plc.di,2);
  document.dispatchEvent(new Event('mouseup'));
  assert.equal(sb.params.pushed,false);
  sb.params.actionMode='click';
  press();zone.dispatchEvent(new Event('click'));run(...wires);
  window.dispatchEvent(new Event('blur'));
  assert.equal(sb.params.pushed,true);
  assert.equal(plc.di,1);
});

test('MAINT 保持原接线诊断，只在有 Q 指令且输出组供电无效时亮', t => {
  const {plc,run,main,dq}=rig(t);
  const lamp=()=>({style:{}});
  plc.lamps={run:lamp(),link:lamp(),rx:lamp(),error:lamp(),maint:lamp(),di:[],dq:[]};
  plc.connectButton=lamp();
  plc.ipLabel={};
  let q=0;
  t.mock.method(plc.link,'update',()=>q);
  for (const [output,power,lit] of [[0,false,false],[1,false,true],[1,true,false],[0,true,false]]) {
    q=output;
    run(...main,...(power ? dq : []));
    plc.refreshDisplay();
    assert.equal(plc.lamps.maint.style.display==='',lit);
  }
});

test('开关驱动 I0.0，六路交通灯负载跟随 PLC 读回的 Q 位', t => {
  const { plc, p, add, plus, minus, main, dq, run } = rig(t);
  const rocker = add('wall_switch_1way'), lamps = add('traffic_intersection');
  const states = ['ew_red','ew_yellow','ew_green','ns_red','ns_yellow','ns_green'];
  const wires = [...main, ...dq, [minus, p.diM], [plus, pin(rocker, 'l')], [pin(rocker, 'l1'), p.i0]];
  states.forEach((key, j) => {
    wires.push([p['q' + j], pin(lamps, key + '_1')], [pin(lamps, key + '_2'), minus]);
  });
  rocker.handleZoneAction('rocker', 'toggle', 'down');
  run(...wires);
  assert.equal(plc.di, 1);
  assert.equal(plc.command, 0);
  let q;
  t.mock.method(plc.link, 'update', () => q);
  for (q of [9,12,10,9,33,17,9]) {
    run(...wires);
    assert.equal(plc.driven, q);
    states.forEach((key,j) => assert.equal(lamps.params['lit_' + key], !!(q & (1 << j))));
  }
  rocker.handleZoneAction('rocker', 'toggle', 'down');
  run(...wires);
  assert.equal(plc.di, 0);
});
