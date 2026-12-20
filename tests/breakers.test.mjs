// 在项目根目录运行 node tests/breakers.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ComponentDefinition } from '../js/config.js';
import { BreakerInstance, ComponentFactory, SurgeProtectorInstance } from '../js/components.js';
import { G } from '../js/globals.js';

const read = path => JSON.parse(readFileSync(new URL('../' + path, import.meta.url), 'utf8'));
const components = read('system_config_v3.json').components.map(file => read('components/' + file));
const breakers = components.filter(c => c.class === 'BreakerInstance');
const create = raw => ComponentFactory.create(new ComponentDefinition(raw), 0);

function click(device, id = 'switch') {
  const zone = device.definition.zones.find(z => z.id === id);
  device.handleZoneAction(id, zone.action, 'down');
}

// 用各极的实际支路键注入电流相量。按扫描周期推进，不依赖浏览器定时器。
function close(raw) {
  const device = create(raw);
  click(device);
  device.scan(null, { dt: 0.05 });
  const poles = device.numericBranches().filter(b => b.key.startsWith('contact:'));
  assert.ok(poles.length > 0);
  const scan = (currents, ms = 50) => {
    const solve = {
      currentOf(inst, key) {
        assert.equal(inst, device);
        const index = poles.findIndex(pole => pole.key === key);
        assert.notEqual(index, -1);
        return currents[index] ?? null;
      }
    };
    device.scan(null, { solve, dt: ms / 1000 });
  };
  return { device, poles, scan };
}

for (const raw of breakers) {
  test(raw.id + ' 使用统一参数，持续过载跳闸，手柄可重新合闸', () => {
    const { device, poles, scan } = close(raw);
    const p = device.params;
    assert.equal(device.constructor, BreakerInstance);
    assert.deepEqual(device.definition.adjustableParams().map(v => v.id), ['name', 'ratedCurrent', 'overloadDelay']);
    assert.ok(p.ratedCurrent > 0 && p.overloadDelay > 0);
    p.ratedCurrent = 5;
    p.overloadDelay = 0.2;
    const currents = im => poles.map((_, i) => ({ re: 0, im: i === 0 ? im : i === 1 ? -im : 0 }));
    scan(currents(6), 150);
    scan(currents(5)); // 回到额定值，前段过载不累计
    scan(currents(6), 150);
    assert.equal(p.switch, true);
    scan(currents(6));
    assert.equal(p.overloaded, true);
    assert.equal(device.closedContactPairs().length, 0);
    click(device);
    assert.equal(p.overloaded, false);
    assert.equal(p.switch, true);
    device.onShortCircuit(true);
    assert.equal(p.switch, false);
    assert.equal(device.collectAlerts().length, 0);
  });

  test(raw.id + ' 只在配置漏保时检测剩余电流', () => {
    const { device, poles, scan } = close(raw);
    const threshold = device.params.residualMA;
    const enabled = threshold > 0 && poles.length >= 2;
    const ma = enabled ? threshold : 30;
    scan([{ re: (ma - 1) / 1000, im: 0 }]);
    assert.equal(device.params.switch, true);
    scan([{ re: ma / 1000, im: 0 }]);
    assert.equal(device.params.switch, !enabled);
    assert.equal(!!device.params.leakTripped, enabled);
  });
}

test('漏保通电试验后须先复位，复位不会自行合闸', () => {
  const { device } = close(components.find(c => c.id === 'rcbo_2p'));
  const previous = G.solveResult;
  try {
    G.solveResult = { voltageBetween: () => 0 };
    click(device, 'test');
    assert.equal(device.params.switch, true);
    G.solveResult = { voltageBetween: () => 220 };
    click(device, 'test');
    assert.equal(device.params.leakTripped, true);
    click(device);
    assert.equal(device.params.switch, false);
    click(device, 'reset');
    assert.equal(device.params.leakTripped, false);
    assert.equal(device.params.switch, false);
    click(device);
    assert.equal(device.params.switch, true);
  } finally {
    G.solveResult = previous;
  }
});

test('未启用定时过载或漏保时不因缺省值、零值或单极负载误跳闸', () => {
  for (const id of ['mcb_1p', 'rcbo_2p']) {
    const raw = structuredClone(components.find(c => c.id === id));
    if (id === 'mcb_1p') raw.params.push({ id: 'residualMA', default: 30 });
    const { device, scan } = close(raw);
    if (id === 'rcbo_2p') device.params.residualMA = 0;
    for (const setting of [{ ratedCurrent: 10, overloadDelay: 0 }, { ratedCurrent: undefined, overloadDelay: 1 }]) {
      Object.assign(device.params, setting);
      scan([{ re: 25, im: 0 }], 1500);
      assert.equal(device.params.switch, true);
    }
  }
});

test('浪涌保护器直接使用独立器件类', () => {
  const spd = create(components.find(c => c.id === 'surge_protector'));
  assert.equal(spd.constructor, SurgeProtectorInstance);
  spd.scan(null, { solve: { voltageBetween: () => 380 }, dt: spd.params.failureDelay });
  assert.equal(spd.params.failed, true);
  click(spd, 'replace_l');
  assert.equal(spd.params.failed, false);
});
