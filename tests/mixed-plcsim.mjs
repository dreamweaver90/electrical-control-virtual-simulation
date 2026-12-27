// 手动联调，仅用于隔离的虚拟 CPU。第一个程序 Q0.0 跟随 I0.0，
// 其余 CPU 运行 plcsim/test-programs/LogicB.scl。会接管指定的实例并在最后将模块输入清零。
// node tests/mixed-plcsim.mjs 192.168.0.1 192.168.0.2 [192.168.0.20]
import assert from 'node:assert/strict';
import { setTimeout as wait } from 'node:timers/promises';
import { PlcsimLink } from '../js/plcsim-link.js';

const ips = process.argv.slice(2);
assert.ok(ips.length >= 2 && new Set(ips).size === ips.length, '请指定至少两个不同的测试 IP');
// Node 24 WebSocketInit 模拟浏览器发送的本地网页来源。
const origin = 'http://127.0.0.1:8001';
globalThis.location = { origin };
globalThis.WebSocket = class extends WebSocket {
  constructor(url) { super(url, {headers:{ Origin: origin }}); }
};

function device(ip) {
  return { link: new PlcsimLink(), config: { ip, diStart: 0, dqStart: 0, aiStart: 64 }, di: 0, q: 0 };
}
const devices = ips.map(device);
const replacement = device(ips[0]);
const all = [...devices, replacement];
const timer = setInterval(() => {
  for (const d of all) d.q = d.link.update(true, d.config, d.di, [0, 0]);
}, 20);

async function verify(label, active = devices) {
  const deadline = Date.now() + 8500;
  while (Date.now() < deadline) {
    await wait(40);
    if (active.every(({ link, q, di }, i) => link.connected &&
        (i ? q === [4, 1, 1, 2][di] : (q & 1) === (di & 1)))) {
      console.log(label, active.map(d => [d.config.ip, d.di, d.q, d.link.status]));
      return;
    }
    if (active.some(d => !d.link.connected && !d.link.connecting)) break;
  }
  assert.fail(label + JSON.stringify(all.map(d => [d.config.ip, d.di, d.q, d.link.status])));
}
try {
  for (const d of devices) d.link.connect();
  await verify('同时连接');
  for (const d of devices) {
    for (d.di of [1, 3, 2, 0]) await verify('单独改变 ' + d.config.ip);
  }
  devices.forEach((d, i) => { d.di = [2, 1, 3][i % 3]; });
  await verify('同时保持不同输入');
  replacement.di = 1;
  replacement.link.connect();
  await verify('同 IP 接管', [replacement, ...devices.slice(1)]);
  await wait(100);
  assert.equal(devices[0].link.connected, false);
  assert.equal(devices[0].q, 0);
  for (const d of all) d.di = 0;
  await verify('恢复输入', [replacement, ...devices.slice(1)]);
} finally {
  clearInterval(timer);
  for (const d of all) d.link.release();
}
