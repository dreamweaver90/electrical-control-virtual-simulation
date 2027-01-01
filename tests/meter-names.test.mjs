import test from 'node:test';
import assert from 'node:assert/strict';
import { setup } from './electrical-fixture.mjs';
import { G } from '../js/globals.js';
import { collectSnapshot } from '../js/project-io.js';

test('电表和变压器分别编号，保留自定义名称，补空号时不改变其它器件', t => {
  const { add } = setup(t);
  for (const [id, prefix] of [
    ['voltmeter', 'PV'], ['ammeter', 'PA'], ['electric_meter', 'PJ'], ['transformer_1p', 'TC'],
  ]) {
    const a = add(id), b = add(id);
    assert.equal(a.displayName(), prefix + '1');
    assert.equal(b.displayName(), prefix + '2');
    assert.ok(b.definition.adjustableParams().some(p => p.id === 'name'));
    b.params.name = '支路 ' + prefix;
    b.onParamsChanged();
    const c = add(id);
    assert.equal(c.displayName(), prefix + '2');
    G.panel.instances.delete(a.instanceId);
    const d = add(id);
    assert.equal(d.displayName(), prefix + '1');
    assert.equal(c.displayName(), prefix + '2');
    const saved = collectSnapshot().components.filter(item => item.id === id);
    assert.deepEqual(saved.map(item => item.params.name), ['支路 ' + prefix, prefix + '2', prefix + '1']);
  }
});
