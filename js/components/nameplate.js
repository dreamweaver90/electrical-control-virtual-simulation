import { G } from '../globals.js';

// 只在放置时选取空闲编号。改名、删除或移动其它器件时保留已有标牌。
export function nextDeviceName(prefix) {
  const used = new Set();
  for (const inst of G.panel?.instances.values() ?? []) {
    const name = inst.params?.name;
    if (typeof name === 'string') used.add(name.trim());
  }
  let n = 1;
  while (used.has(prefix + n)) n++;
  return prefix + n;
}
