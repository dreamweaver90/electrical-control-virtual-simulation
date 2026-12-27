import test from 'node:test';
import assert from 'node:assert/strict';
import { setup, pin } from './electrical-fixture.mjs';

test('可调直流电源只接受交流 220 V，断线、两相 380 V 和直流 220 V 均无输出', t => {
  const { ac, ps, scan, supply } = setup(t);
  const output = solve => solve.voltageBetween(pin(ps, 'v+'), pin(ps, 'v-'));
  assert.equal(output(scan(...supply)), 24);
  assert.equal(ps.params.energized, true);
  assert.equal(output(scan(supply[0])), null);
  assert.equal(ps.params.energized, false);
  assert.equal(output(scan(supply[0], [pin(ac, 'l2'), pin(ps, 'n')])), null);
  ac.definition.sourceDef = { type: 'dc', voltage: 220, pins: { l1: 1, n: 0 } };
  const dc = scan(...supply);
  assert.ok(Math.abs(dc.voltageBetween(pin(ps, 'l'), pin(ps, 'n')) - 220) < 0.01);
  assert.equal(output(dc), null);
  assert.equal(ps.inputOk, false);
});

test('仅输出电压可调，工程导入也遵守固定输入和 24–28 V 量程', t => {
  const { ps, scan, supply } = setup(t);
  assert.deepEqual(ps.definition.panelParams().map(p => p.id), ['outputVoltage']);
  for (const [value, expected] of [[20, 24], [26.5, 26.5], [48, 28]]) {
    Object.assign(ps.params, { outputVoltage: value, inputVoltage: 380 });
    ps.onParamsChanged();
    const solve = scan(...supply);
    assert.equal(ps.params.outputVoltage, expected);
    for (const pos of ['v+', 'v+_1']) for (const neg of ['v-', 'v-_1']) {
      assert.equal(solve.voltageBetween(pin(ps, pos), pin(ps, neg)), expected);
    }
    assert.equal(solve.potential(pin(ps, 'pe')), null);
  }
});

test('超过图片原铭牌功率时持续供电，输出短路后可复位', t => {
  const { ps, add, scan, supply } = setup(t);
  const load = add('resistor');
  load.params.impedance = 1;
  const plus = pin(ps, 'v+_1'), minus = pin(ps, 'v-_1');
  const solve = scan(...supply, [plus, pin(load, 'r1')], [minus, pin(load, 'r2')]);
  assert.ok(solve.sourceCurrent(ps, pin(ps, 'v+')).re > 23.9);
  assert.ok(solve.voltageBetween(plus, minus) > 23.99);
  scan(...supply, [plus, minus]);
  assert.equal(ps.params.short_circuit, true);
  assert.equal(ps.params.energized, false);
  scan(...supply);
  assert.equal(ps.working, false);
  const reset = ps.definition.zones.find(z => z.action === 'reset');
  ps.handleZoneAction(reset.id, reset.action, 'down');
  assert.equal(scan(...supply).voltageBetween(plus, minus), 24);
});
