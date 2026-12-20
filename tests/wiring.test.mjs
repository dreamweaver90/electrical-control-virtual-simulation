// 在项目根目录运行 node tests/wiring.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { G } from '../js/globals.js';
import { Terminal } from '../js/terminal.js';
import { WiringManager } from '../js/wiring-manager.js';
import { PanelManager, sampleWirePath } from '../js/panel-manager.js';
import { collectSnapshot } from '../js/project-io.js';
import { SimulationEngine } from '../js/engine.js';

const config = JSON.parse(readFileSync(new URL('../system_config_v3.json', import.meta.url)));
const point = (x, y = 50) => ({ x, y });

function setup(t, media = 'electrical') {
  const previous = { ...G }, doc = globalThis.document;
  t.after(() => {
    Object.assign(G, previous);
    if (doc === undefined) delete globalThis.document;
    else globalThis.document = doc;
  });
  globalThis.document = new EventTarget();
  G.config = config;
  const curves = [], lines = [];
  const ctx = {
    beginPath() { curves.length = lines.length = 0; },
    moveTo(x, y) { lines.push(point(x, y)); },
    lineTo(x, y) { lines.push(point(x, y)); },
    stroke() {},
    bezierCurveTo(...args) { curves.push(args); },
    clearRect() {}, setLineDash() {},
  };
  const panel = G.panel = Object.assign(Object.create(PanelManager.prototype), {
    _pw: 1000, useDuct: false, instances: new Map(), wireCtx: ctx, wireCanvas: {},
    clientToPanel: point, _resizeCanvas() {}, _redrawWiresSoon() {},
  });
  const wm = G.wiring = new WiringManager();
  function device(x) {
    const inst = { instanceId: String(x), left: x, top: 50, definition: { id: 'test', params: [] }, _updateWiredState() {} };
    const term = new Terminal({ id: 'pin', type: media, allowLiveConnect: true }, inst, 0);
    term.panelPos = () => point(inst.left, inst.top);
    inst.terminals = [term];
    panel.instances.set(inst.instanceId, inst);
    return inst;
  }
  return { panel, wm, curves, lines, a: device(20), b: device(620) };
}

for (const useDuct of [false, true]) {
  test((useDuct ? '有线槽' : '无线槽') + '手动布线预览、成线、选线、线标和恢复共用圆角折线', t => {
    const { panel, wm, curves, lines, a, b } = setup(t);
    panel.useDuct = useDuct;
    wm.setMode('manual');
    wm.onTerminalClick(a, 'pin');
    assert.equal(wm.isManualPlacing, true);
    for (const x of [20, 620, 650]) assert.ok(wm.onPanelClick({ clientX: x, clientY: 150 }));
    assert.ok(wm.undoWaypoint());
    document.dispatchEvent(Object.assign(new Event('mousemove'), { clientX: 620, clientY: 50 }));
    panel._redrawWires();
    const preview = [...lines];
    assert.ok(preview.length > 4);
    assert.equal(curves.length, 0);
    wm.onTerminalClick(b, 'pin');
    const [wire] = wm.wires.values();
    assert.equal(wire.mode, 'manual');
    assert.equal(wm.isManualPlacing, false);
    assert.deepEqual(lines, preview);
    assert.equal(curves.length, 0);
    assert.deepEqual(sampleWirePath(wire, useDuct), preview);
    assert.equal(wm.checkWireHover(320, 150), wire.id);
    assert.equal(wm.checkWireHover(320, 200), null);
    b.top = 180;
    panel._refreshAllWirePaths(b);
    assert.deepEqual(wire.path.at(-1), point(620, 180));
    const saved = collectSnapshot().wires[0];
    assert.deepEqual(saved.waypoints, [point(20, 150), point(620, 150)]);
    wm.clearAllWires();
    panel._pw = 2000;
    const restored = wm._createWire(a.terminals[0], b.terminals[0], { ...saved, batch: true });
    assert.deepEqual(restored.path.slice(1, -1), useDuct
      ? [point(40, 150), point(1240, 150)] : saved.waypoints);
  });
}

test('无线槽自动敷设只有一段悬链线，预览、移动及恢复均按两端计算', t => {
  const { panel, wm, curves, a, b } = setup(t);
  assert.equal(wm.connectMode, 'auto');
  wm.onTerminalClick(a, 'pin');
  assert.equal(wm.isManualPlacing, false);
  assert.equal(wm.onPanelClick({ clientX: 200, clientY: 160 }), false);
  document.dispatchEvent(Object.assign(new Event('mousemove'), { clientX: 620, clientY: 50 }));
  panel._redrawWires();
  assert.equal(curves.length, 1);
  const preview = [...curves];
  wm.onTerminalClick(b, 'pin');
  const [wire] = wm.wires.values();
  assert.equal(wire.mode, 'auto');
  assert.deepEqual(curves, preview);
  const [x1, y1, x2, y2] = curves[0];
  assert.deepEqual([x1, x2], [200, 440]);
  assert.ok(Math.abs(y1 - 152.9) < 1e-6 && y1 === y2);
  assert.equal(wm.checkWireHover(320, 127.175), wire.id);
  assert.equal(wm.checkWireHover(320, 50), null);
  assert.equal(collectSnapshot().wires[0].waypoints, undefined);
  b.top = 180;
  panel._refreshAllWirePaths(b);
  assert.equal(curves.length, 1);
  assert.deepEqual(curves[0].slice(-2), [620, 180]);
  wm.clearAllWires();
  wm.setMode('manual');
  const restored = wm._createWire(a.terminals[0], b.terminals[0], { mode: 'auto' });
  assert.deepEqual(restored.path, wire.path);
});

test('无线槽切换模式取消当前接线，手动无拐点时是直线', t => {
  const { wm, curves, lines, a, b } = setup(t);
  wm.onTerminalClick(a, 'pin');
  wm.setMode('manual');
  assert.equal(wm.selectedTerminal, null);
  wm.onTerminalClick(a, 'pin');
  wm.onTerminalClick(b, 'pin');
  wm.setMode('auto');
  assert.equal(wm.connectMode, 'auto');
  assert.equal(curves.length, 0);
  assert.deepEqual(lines, [point(20), point(620)]);
  assert.deepEqual(collectSnapshot().wires[0].waypoints, []);
});

test('气管在两种布局下均按首尾两端下垂', t => {
  const { panel, wm, curves, a, b } = setup(t, 'pneumatic');
  wm.setMode('manual');
  for (const useDuct of [true, false]) {
    panel.useDuct = useDuct;
    wm.onTerminalClick(a, 'pin');
    assert.equal(wm.isManualPlacing, false);
    wm.onTerminalClick(b, 'pin');
    assert.equal(curves.length, 1);
    assert.equal([...wm.wires.values()][0].mode, 'auto');
    wm.clearAllWires();
  }
});

test('默认扫描定时与缺省回退均为 20 毫秒，允许自定义周期', t => {
  const original = G.config;
  t.after(() => { G.config = original; });
  const timer = t.mock.method(globalThis, 'setInterval', () => 1);
  for (const [simulation, expected] of [[config.simulation, 20], [{}, 20], [{ refreshIntervalMs: 35 }, 35]]) {
    G.config = { simulation };
    new SimulationEngine().start();
    assert.equal(timer.mock.calls.at(-1).arguments[1], expected);
  }
});
