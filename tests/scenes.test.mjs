// 在项目根目录运行 node tests/scenes.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { App } from '../js/app.js';
import { ComponentInstance } from '../js/components/component-base.js';
import { PlcInstance } from '../js/components/plc-device.js';
import { ComponentDefinition } from '../js/config.js';
import { G } from '../js/globals.js';
import { PanelManager } from '../js/panel-manager.js';
import { collectSnapshot, importProject } from '../js/project-io.js';
import { UndoManager } from '../js/undo.js';
import { WiringManager } from '../js/wiring-manager.js';

const read = file => JSON.parse(readFileSync(new URL('../' + file, import.meta.url)));
const id = 'mcb_2p';
const duct = {
  id: 'duct', layout: 'duct',
  components: [{ id, row: 0, left: 20 }, { id, row: 0, left: 250 }],
  wires: [{ from: [0, 'l_out'], to: [1, 'l_in'], mode: 'manual', waypoints: [], label: 'L' }],
};
const free = {
  id: 'free', layout: 'free',
  components: [{ id, x: 30, y: 40, params: { name: 'QF1' } }, { id, x: 300, y: 70 }],
  wires: [{ from: [0, 'n_out'], to: [1, 'n_in'], mode: 'manual', waypoints: [{ x: 200, y: 250 }], label: 'N' }],
};

// 省略浏览器绘制，使用实际的放置、连线和历史恢复逻辑。
function setup(t) {
  const saved = { ...G }, doc = globalThis.document, previousApp = App.instance;
  t.after(() => {
    Object.assign(G, saved);
    App.instance = previousApp;
    if (doc === undefined) delete globalThis.document;
    else globalThis.document = doc;
  });
  const el = () => ({
    style: {}, classList: { add() {}, remove() {}, toggle() {} },
    appendChild() {}, remove() {}, addEventListener() {}, querySelector() { return null; },
    querySelectorAll() { return []; }, getBoundingClientRect() { return { left: 0, top: 0 }; },
  });
  globalThis.document = Object.assign(new EventTarget(), { createElement: el, getElementById: el });
  t.mock.method(ComponentInstance.prototype, 'createDOM', function () { this.el = el(); });
  t.mock.method(PlcInstance.prototype, 'createDOM', function () { this.el = el(); });
  const app = new App();
  G.config = app.config = read('system_config_v3.json');
  app.definitions.set(id, new ComponentDefinition(read('components/electrical/mcb_2p.json')));
  app.scenes = [duct, free];
  app.undoMgr = new UndoManager();
  app.setStatus = app.showToast = app._sum = () => {};
  app.panel = Object.assign(new PanelManager(el(), app.config), {
    panelEl: el(), _rowEl: el, _freeW: 1200, _freeH: 1500,
    _build() { this._restore(); this._rebuildFreeSpace(); }, _resizePanel() {}, _applyZoom() {},
  });
  app.panel.init(3, true);
  G.wiring = app.wiring = new WiringManager();
  app.handleLibraryDrop('scene:duct', 0);
  assert.equal(app.wiring.wires.size, 1);
  return app;
}

test('逐个拖入元件库的场景，每次只保留该场景的器件和连线', t => {
  const app = setup(t);
  app.library = { updateSingleton() {} };
  for (const file of app.config.components) {
    const def = new ComponentDefinition(read('components/' + file));
    app.definitions.set(def.id, def);
  }
  app.scenes = app.config.scenes.map(file => read('scenes/' + file));
  assert.equal(new Set(app.scenes.map(s => s.id)).size, app.scenes.length, '场景 ID 重复');
  for (const scene of app.scenes) {
    const key = 'scene:' + scene.id;
    if (app.panel.useDuct) app.handleLibraryDrop(key, 0);
    else app.handleLibraryDropAt(key, 100, 100);
    const state = app._historySnapshot();
    assert.equal(state.layout, scene.layout, scene.id);
    assert.deepEqual(state.components.map(c => c.id), scene.components.map(c => c.id), scene.id);
    const endpoints = ({ from, to }) => [from, to];
    assert.deepEqual(state.wires.map(endpoints), (scene.wires || []).map(endpoints), scene.id);
  }
});

test('窄窗口下按 PLC 宽度扩展行，缩放后保留行号和接线', t => {
  const app = setup(t);
  const panel = app.panel;
  app.library = { updateSingleton() {} };
  const plc = new ComponentDefinition(read('components/electrical/siemens_cpu1214c.json'));
  app.definitions.set(plc.id, plc);
  const single = { id: 'single', layout: 'duct', components: [{ id: plc.id, row: 0, left: 12 }] };
  const wide = {
    id: 'wide', layout: 'duct', fitRows: true,
    components: [...single.components, { id: plc.id, row: 2, left: 750 }],
    wires: [{ from: [0, 'q0'], to: [1, 'i0'] }, { from: [0, 'dqM'], to: [1, 'diM'] }],
  };
  app.scenes = [single, wide];
  const make = document.createElement;
  document.createElement = () => ({ ...make(), dataset: {}, getContext: () => null });
  panel.wrapperEl.clientWidth = 615;
  panel._build = PanelManager.prototype._build;
  panel._resizeCanvas = panel._redrawWires = () => {};
  panel._build();
  app.handleLibraryDrop('scene:single', 0);
  assert.equal(panel.instances.size, 1);
  assert.ok(panel.innerW >= plc.size.width + 12 + 2 * panel.pad);
  panel.wrapperEl.clientHeight = 780;
  app.handleLibraryDrop('scene:wide', 0);
  assert.equal(panel.rowCount, 3);
  assert.equal(panel.zoom, 0.5);
  assert.deepEqual([...panel.instances.values()].map(d => d.rowIndex), [0, 2]);
  assert.deepEqual(app._historySnapshot().wires.map(({ from, to }) => ({ from, to })), wide.wires);
});

test('拖入场景替换原器件和连线，跨布局一步撤回和重做', t => {
  const app = setup(t);
  const original = app._historySnapshot();
  const [oldWire] = app.wiring.wires.values();
  app.wiring.hoveredWireId = oldWire.id;
  app.handleLibraryDrop('scene:free', 0);
  const next = app._historySnapshot();
  assert.equal(next.layout, 'free');
  assert.equal(next.components.length, 2);
  assert.equal(next.wires.length, 1);
  assert.equal(next.wires[0].label, 'N');
  assert.deepEqual(next.wires[0].waypoints, free.wires[0].waypoints);
  assert.equal(oldWire.t1.connections.length, 0);
  assert.equal(app.wiring.hoveredWireId, null);
  assert.equal(app.undoMgr.undoStack.length, 2);
  app.undo();
  assert.deepEqual(app._historySnapshot(), original);
  app.redo();
  assert.deepEqual(app._historySnapshot(), next);
  app.handleLibraryDropAt('scene:duct', 0, 0);
  assert.equal(app.panel.useDuct, true);
  assert.equal(app.wiring.wires.size, 1);
  app.undo();
  assert.deepEqual(app._historySnapshot(), next);
});

test('无线槽混合敷设在导出、导入、撤回和恢复后保留每根线的模式', t => {
  const app = setup(t);
  app.scenes.push({
    ...free, id: 'mixed',
    wires: [{ from: [0, 'l_out'], to: [1, 'l_in'] }, ...free.wires],
  });
  app.wiring.setMode('manual');
  app.handleLibraryDrop('scene:mixed', 0);
  const snapshot = collectSnapshot();
  assert.equal(snapshot.wires[0].waypoints, undefined);
  assert.deepEqual(snapshot.wires[1].waypoints, free.wires[0].waypoints);
  const check = () => {
    assert.deepEqual([...app.wiring.wires.values()].map(w => w.mode), ['auto', 'manual']);
    assert.deepEqual(collectSnapshot(), snapshot);
  };
  check();
  app.wiring.setMode('auto');
  app.undo();
  app.redo();
  check();
  app._restoreSnapshot(null);
  assert.equal(importProject(JSON.stringify(snapshot)), true);
  check();
});

test('无效场景和非空盘工程导入不清盘，单个元件仍追加放置', t => {
  const app = setup(t);
  const before = app._historySnapshot();
  const [wire] = app.wiring.wires.values();
  app.scenes.push({ ...free, id: 'bad', wires: [{ from: [0, 'missing'], to: [1, 'n_in'] }] });
  app.handleLibraryDrop('scene:bad', 0);
  assert.equal(app.applyLayout(free), false);
  assert.deepEqual(app._historySnapshot(), before);
  assert.equal(app.undoMgr.undoStack.length, 1);
  app.handleLibraryDrop(id, 1);
  assert.equal(app.panel.instances.size, 3);
  assert.equal(app.wiring.wires.get(wire.id), wire);
});

test('新场景放置中途失败恢复旧场景，不增加撤回步骤', t => {
  const app = setup(t);
  const before = app._historySnapshot();
  const add = t.mock.method(app.panel, 'addFreeInstance');
  add.mock.mockImplementationOnce(() => null, 1);
  t.mock.method(console, 'error', () => {});
  app.handleLibraryDrop('scene:free', 0);
  assert.equal(add.mock.callCount(), 2);
  assert.deepEqual(app._historySnapshot(), before);
  assert.equal(app.undoMgr.undoStack.length, 1);
});
