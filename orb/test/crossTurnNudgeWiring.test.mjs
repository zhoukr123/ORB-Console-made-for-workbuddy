/* 跨轮去 AI 味的桥接线锁（静态断言）。
 * 模块自身行为由 crossTurnNudge.test.mjs 覆盖；这里锁住「确实接在主链上、
 * 只观察不改写、静默轮不入账、one-shot 注入、可回滚、便携版带得上」。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const bridge = read('bridge.mjs');
const pack = read('pack.cjs');

test('CTW-1 桥导入并实例化跨轮观察器，带一键回滚开关', () => {
  assert.match(bridge, /import \{ createCrossTurnNudge \} from "\.\/crossTurnNudge\.mjs"/);
  assert.match(bridge, /const crossTurnNudge = createCrossTurnNudge\(\)/);
  assert.match(bridge, /const CROSS_TURN_NUDGE_ON = String\(process\.env\.ORB_CROSS_TURN_NUDGE \|\| ""\) !== "0"/);
});

test('CTW-2 终检只观察最终文本，不改返回值、不进 codes', () => {
  assert.match(bridge, /if \(CROSS_TURN_NUDGE_ON\) \{\s*try \{ crossTurnNudge\.observe\(text\); \} catch \{\}\s*\}/,
    '观察必须包在开关与 try 里，且传入的是终检后的 text');
  const observeAt = bridge.indexOf('crossTurnNudge.observe(text)');
  const returnAt = bridge.indexOf('return Object.freeze({', observeAt);
  assert.ok(observeAt > 0 && returnAt > observeAt, '观察发生在 return 之前但不改变返回对象');
  const ret = bridge.slice(returnAt, returnAt + 420);
  assert.doesNotMatch(ret, /crossTurnNudge/, 'nudge 不能混进 finalGuard 返回值');
});

test('CTW-3 静默轮（ORB_MUTE）不入账：提前 return 在观察之前', () => {
  const muteAt = bridge.indexOf('text: ORB_MUTE');
  const observeAt = bridge.indexOf('crossTurnNudge.observe(text)');
  assert.ok(muteAt > 0 && observeAt > muteAt,
    '静默转 ORB_MUTE 的分支要先返回，不能把没说的话当风格样本');
});

test('CTW-4 grounding 取一次即清，插在要点块之后、建议时机之前', () => {
  assert.match(bridge, /if \(CROSS_TURN_NUDGE_ON\) crossTurnBlk = crossTurnNudge\.block\(\)/,
    '必须调 block()（取后即清），不能 peek 导致重复注入');
  assert.match(bridge, /seen, episodicBlock, autoReadBlk, webNoteBlk, crossTurnBlk, advBlock/);
  const pickAt = bridge.indexOf('crossTurnNudge.block()');
  const partsAt = bridge.indexOf('const parts = [st.block');
  assert.ok(pickAt > 0 && partsAt > pickAt, '先取 nudge 再拼 parts');
});

test('CTW-5 便携版清单登记新模块', () => {
  assert.match(pack, /'crossTurnNudge\.mjs'/, '漏登记会让便携版 ERR_MODULE_NOT_FOUND');
});

test('CTW-6 运行时开关关闭时零副作用：写入与读取都受同一个开关保护', () => {
  const writes = bridge.match(/CROSS_TURN_NUDGE_ON[^;]*crossTurnNudge\.observe/g) || [];
  const reads = bridge.match(/CROSS_TURN_NUDGE_ON[^;]*crossTurnNudge\.block/g) || [];
  assert.ok(writes.length >= 1 && reads.length >= 1, '读写两侧都要有开关');
  assert.ok(!/crossTurnNudge\.observe\(/.test(bridge.slice(0, bridge.indexOf('CROSS_TURN_NUDGE_ON'))),
    '开关定义之前不得有裸调用');
});
