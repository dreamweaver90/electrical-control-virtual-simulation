// 本机联调，需先下载 plcsim/test-programs/ 下的 Traffic.scl 和 LogicB.scl。此脚本会接管两个仿真实例。
// node tests/dual-plcsim.mjs
import assert from 'node:assert/strict';
import { setTimeout as wait } from 'node:timers/promises';
import { PlcsimLink } from '../js/plcsim-link.js';

// Node 24 WebSocketInit 模拟浏览器发送的本地网页来源。
const origin = 'http://127.0.0.1:8000';
globalThis.location = { origin };
globalThis.WebSocket = class extends WebSocket {
  constructor(url) { super(url, {headers:{ Origin: origin }}); }
};

const [a,b,c]=[new PlcsimLink(),new PlcsimLink(),new PlcsimLink()];
let target=99;
const config = n => ({ ip: '192.168.0.' + n, diStart: 0, dqStart: 0, aiStart: 64 });
let inputA = 0, inputB = 0;
const poll = (link, n, di) => link.update(true, config(n), di, [0,0]);
let qa, qb, qc;
const tick = () => {
  qa = poll(a, 1, inputA);
  qb = poll(b, 2, inputB);
  qc = poll(c, target, 0);
};
const timer = setInterval(tick, 20);
async function until(check, label, ms = 3000) {
  const end = Date.now() + ms;
  do {
    await wait(20);
    if (check()) { console.log(label, {qa, qb, qc}); return; }
  } while (Date.now() < end);
  assert.fail([label, a.status, b.status, c.status, qa, qb, qc].join(' '));
}
try {
  b.connect();
  await until(() => qb === 4, '先连接 B');
  a.connect();
  await until(() => qa === 9 && qb === 4, '分别连接，A 双红，B 空闲');
  for (const [di, value] of [[1,1],[3,2],[2,1],[0,4]]) {
    inputB = di;
    await until(() => qa === 9 && qb === value, '仅改变 B 的输入 ' + di);
  }
  inputA = 1;
  await until(() => qa === 12 && qb === 4, '仅启动 A 交通灯');
  c.connect();
  await until(() => !c.connecting && !c.connected && /IP/.test(c.status) && qa !== 0 && qb === 4,
    '地址不存在，不能误接其他 CPU');
  target=1;
  c.connect();
  await until(() => !a.connected && qa === 0 && qb === 4 && qc === 9, 'C 只接管 A');
  inputB = 3;
  c.release();
  await until(() => qb === 2 && qc === 0, '关闭 C 后 B 继续运行');
  inputA = 0;
  a.connect();
  await until(() => qa === 9 && qb === 2, '按原 IP 重新绑定 A');
  b.release();
  inputA = 1;
  await until(() => qa === 12 && qb === 0, '关闭 B 后 A 继续运行');
  console.log('PASS');
} finally {
  clearInterval(timer);
  for (const x of [a,b,c]) x.release();
  await wait(150);
}
