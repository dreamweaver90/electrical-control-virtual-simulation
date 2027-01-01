import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ComponentDefinition } from '../js/config.js';
import { ComponentFactory } from '../js/components.js';
import { SimulationEngine } from '../js/engine.js';
import { G } from '../js/globals.js';
import { invalidateGraphCache } from '../js/graph.js';

const read = file => JSON.parse(readFileSync(new URL('../' + file, import.meta.url)));
export const pin = (inst, id) => inst.terminals.find(t => t.id === id);

export function setup(t) {
  const saved = { ...G };
  t.after(() => { Object.assign(G, saved); invalidateGraphCache(); });
  G.config = read('system_config_v3.json');
  G.panel = { instances: new Map() };
  G.wiring = { wires: new Map() };
  G.solveResult = null;
  const engine = new SimulationEngine();
  t.mock.method(engine, '_updateAlerts', () => {});
  t.mock.method(console, 'error', (...args) => assert.fail(args.join(' ')));

  function add(id) {
    const file = 'electrical/' + id + '.json';
    assert.ok(G.config.components.includes(file), file);
    const inst = ComponentFactory.create(new ComponentDefinition(read('components/' + file)), 0);
    G.panel.instances.set(inst.instanceId, inst);
    return inst;
  }
  const ac = add('ac_power_380v_3phase'), ps = add('smps_24_28v');
  function scan(...pairs) {
    G.wiring.wires = new Map(pairs.map(([a, b], id) => [id, { t1: a, t2: b, media: a.type }]));
    invalidateGraphCache();
    for (let i = 0; i < 6; i++) engine._tick();
    return G.solveResult;
  }
  const supply = [[pin(ac, 'l1'), pin(ps, 'l')], [pin(ac, 'n'), pin(ps, 'n')]];
  return { ac, ps, add, scan, supply, alerts: () => engine._updateAlerts.mock.calls.at(-1).arguments[0] };
}
