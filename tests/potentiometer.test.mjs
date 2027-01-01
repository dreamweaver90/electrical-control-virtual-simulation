import test from 'node:test';
import assert from 'node:assert/strict';
import { setup, pin } from './electrical-fixture.mjs';
import { buildGraph } from '../js/graph.js';
import { equivalentResistance } from '../js/solver.js';
import { Multimeter } from '../js/multimeter.js';
import { collectSnapshot } from '../js/project-io.js';

function rig(t) {
  const env = setup(t);
  const pot = env.add('potentiometer');
  return { ...env, pot, a: pin(pot, '1'), w: pin(pot, '2'), b: pin(pot, '3') };
}
const close = (v, ref, tol = 1e-6) => assert.ok(Number.isFinite(v) && Math.abs(v - ref) < tol, v + ' ≈ ' + ref);

test('电位器在整个行程内保持总阻值，两个端点等效为导线，离开后解除导通', t => {
  const { pot, a, w, b } = rig(t);
  assert.equal(pot.params.position, 50);
  for (const pos of [0, 0.1, 25, 50, 99.9, 100, 0, 50]) {
    pot._setPosition(pos);
    const graph = buildGraph();
    assert.equal(graph.find(w) === graph.find(a), pos === 0);
    assert.equal(graph.find(w) === graph.find(b), pos === 100);
    close(equivalentResistance(a, w), pos * 100);
    close(equivalentResistance(w, b), 10000 - pos * 100);
    close(equivalentResistance(a, b), 10000);
    assert.ok(pot.numericBranches().every(branch => branch.z.re > 0));
  }
});

test('电位器交直流分压、反向接线、带载分压和万用表读数', t => {
  const { pot, a, w, b, scan, supply, ac, ps, add } = rig(t);
  const meter = Object.create(Multimeter.prototype);
  const dc = [[pin(ps, 'v+'), b], [pin(ps, 'v-'), a]];
  for (const pos of [0, 25, 50, 75, 100]) {
    pot._setPosition(pos);
    const solve = scan(...supply, ...dc);
    close(solve.voltageBetween(w, a), solve.voltageBetween(b, a) * pos / 100);
    assert.equal(meter._volt(w, a, 'dc'), pos ? '+' + pos * 0.24 + 'V' : '0V');
    const alt = scan([pin(ac, 'l2'), b], [pin(ac, 'n'), a]);
    close(alt.voltageBetween(w, a), alt.voltageBetween(b, a) * pos / 100);
    assert.equal(meter._volt(w, a, 'ac'), Math.round(alt.voltageBetween(w, a)) + 'V');
    assert.equal(meter._volt(w, a, 'dc'), '---');
  }
  pot._setPosition(25);
  scan(...supply, [pin(ps, 'v+'), a], [pin(ps, 'v-'), b]);
  assert.equal(meter._volt(w, b, 'dc'), '+18V');
  pot.params.totalResistance = 1000;
  pot._setPosition(50);
  const load = add('resistor');
  load.params.impedance = 500;
  const solve = scan(...supply, ...dc, [pin(load, 'r1'), w], [pin(load, 'r2'), a]);
  // 下半段并联 500 Ω，等效 250 Ω，输出降为总电压的三分之一。
  close(solve.voltageBetween(w, a), solve.voltageBetween(b, a) / 3);
});

test('只接 1、2 两端时可串联调阻，直接跨接电源转到零时触发短路保护', t => {
  const { pot, a, w, scan, supply, ps, add } = rig(t);
  const plus = pin(ps, 'v+'), minus = pin(ps, 'v-');
  const load = add('resistor');
  load.params.impedance = 500;
  const wires = [...supply, [plus, w], [a, pin(load, 'r1')], [pin(load, 'r2'), minus]];
  for (const p of [50, 0, 100]) {
    pot._setPosition(p);
    const solve = scan(...wires);
    const current = solve.voltageBetween(plus, minus) / (500 + p * 100);
    close(solve.sourceCurrent(ps, plus).re, current);
    assert.equal(ps.params.short_circuit, false);
  }
  pot._setPosition(0);
  scan(...supply, [plus, w], [minus, a]);
  assert.equal(ps.params.short_circuit, true);
});

test('电位器接西门子 1214 真实 AI 输入，独立 10 V 和 24 V 电源', t => {
  const { pot, a, w, b, scan, supply, ac, ps, add } = rig(t);
  const ten = add('smps_24v'), plc = add('siemens_cpu1214c');
  Object.assign(ten.params, { outputVoltage: 10, switch: true });
  const wires = [...supply, [pin(ps, 'v+'), plc.pin.L], [pin(ps, 'v-'), plc.pin.M],
    [pin(ac, 'l1'), pin(ten, 'l')], [pin(ac, 'n'), pin(ten, 'n')],
    [pin(ten, 'v-'), a], [pin(ten, 'v+'), b], [a, plc.pin.aiM], [w, plc.pin.ai0]];
  for (const pos of [0, 25, 50, 75, 100]) {
    pot._setPosition(pos);
    scan(...wires);
    assert.equal(plc.powered, true);
    assert.equal(plc.overRange, false);
    assert.equal(plc.volts[0], pos / 10);
    // 模拟输入有 10 MΩ 输入阻抗，直流电源也有内阻。
    close(plc.readInputs().values.IW64, 27648 * pos / 100, 6);
  }
});

test('参数有效范围、工程快照和多实例相互独立', t => {
  const { pot, add, w, a } = rig(t);
  const other = add('potentiometer');
  Object.assign(pot.params, { totalResistance: -1, position: 121 });
  pot.onParamsChanged();
  close(equivalentResistance(w, a), 10);
  Object.assign(pot.params, { name: 'RP2', totalResistance: 22000, position: 42.5 });
  pot.onParamsChanged();
  close(equivalentResistance(w, a), 9350);
  assert.deepEqual(collectSnapshot().components.slice(-2).map(c => c.params), [
    { name: 'RP2', totalResistance: 22000, position: 42.5 },
    { name: 'RP1', totalResistance: 10000, position: 50 },
  ]);
  assert.equal(other.params.position, 50);
});
