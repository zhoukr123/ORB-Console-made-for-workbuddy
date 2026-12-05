/* 首轮静态快照契约测试（2026-11-15）
 * 锁的是「首轮注入与用户那句话无关」：这是 KV cache 能不能保住的关键。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createTurnCounter, recallForTurn, REASON, STATIC_LEVELS, STATIC_MAX,
} from '../recallCadence.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const bridge = fs.readFileSync(path.join(ROOT, 'bridge.mjs'), 'utf8');
const pack = fs.readFileSync(path.join(ROOT, 'pack.cjs'), 'utf8');
const code = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const bc = code(bridge);

test('RC-1 首轮不跑命中，第二轮起才按这句话命中', () => {
  assert.deepEqual({ ...recallForTurn(1) },
    { shouldRecall: false, turn: 1, firstTurn: true, reason: REASON.FIRST_TURN, k: 0 });
  const second = recallForTurn(2);
  assert.equal(second.shouldRecall, true);
  assert.equal(second.firstTurn, false);
  assert.equal(second.reason, REASON.NORMAL);
  assert.equal(second.k, 4);
});

test('RC-2 轮次按会话隔离：一条会话聊了三轮，不影响新会话的首轮', () => {
  const t = createTurnCounter();
  assert.equal(t.next('s1').firstTurn, true);
  assert.equal(t.next('s1').turn, 2);
  assert.equal(t.next('s1').turn, 3);
  assert.equal(t.next('s2').firstTurn, true);
  assert.equal(t.next('').firstTurn, true, '空 sessionId 落到 default，也是独立一条');
  assert.equal(t.stats().sessions, 3);
});

test('RC-3 reset 后下一轮重新算首轮；peek 不推进计数', () => {
  const t = createTurnCounter();
  t.next('s1'); t.next('s1');
  assert.equal(t.peek('s1').turn, 3);
  assert.equal(t.peek('s1').turn, 3, 'peek 是只读的');
  assert.equal(t.reset('s1').reset, true);
  assert.equal(t.next('s1').firstTurn, true);
  assert.equal(t.reset('nope').reset, false);
});

test('RC-4 非法轮次输入按第 1 轮兜底，不抛异常', () => {
  for (const v of [0, -3, NaN, null, undefined, 'abc']) {
    assert.equal(recallForTurn(v).firstTurn, true);
  }
  assert.equal(recallForTurn(2.9).turn, 2);
});

test('RC-5 静态快照只认 soul / rules / user，且有硬上限', () => {
  assert.deepEqual([...STATIC_LEVELS], ['soul', 'rules', 'user']);
  assert.equal(STATIC_MAX, 8);
  assert.ok(!STATIC_LEVELS.includes('topic'), '话题层会随命中变，不能进首轮静态段');
});

test('RC-6 桥接线：首轮走静态快照、后续仍走 semanticRecall，且按会话计轮', () => {
  assert.ok(bc.includes('createTurnCounter('));
  assert.ok(bc.includes('const firstTurn = recallTurn.firstTurn === true;'));
  const i = bc.indexOf('const sem = firstTurn');
  const seg = bc.slice(i, i + 700);
  assert.ok(seg.includes('RECALL_STATIC_LEVELS'), '首轮只取三层');
  assert.ok(seg.includes('semanticRecall.recall('), '后续轮次仍跑关键词命中');
  assert.ok(!seg.slice(0, seg.indexOf(': (recallDecision')).includes('text'),
    '首轮快照分支不依赖用户这句话');
  /* 2026-11-17：groundingForChat 多了第 4 个参数（绘图开关），sessionId 仍是第 3 个；
     只看它仍在调用里、且紧跟 persona，不再要求它必须是最后一个参数。 */
  const calls = bc.match(/groundingForChat\([^\n]*b && b\.persona, b && b\.sessionId/g) || [];
  assert.equal(calls.length, 2, '两条聊天出口都要把 sessionId 传进去计轮');
  assert.ok(bc.includes('case "memory.recallTurn"'), '轮次可观测');
  const a = pack.indexOf('const BRIDGE_LOCAL = [');
  const b = pack.indexOf('\n];', a);
  assert.ok(pack.slice(a, b).includes("'recallCadence.mjs'"), '要进打包清单');
});

test('RC-7 首轮不是「不给记忆」：规则硬保留通道仍在', () => {
  const grounding = fs.readFileSync(path.join(ROOT, 'chatGrounding.mjs'), 'utf8');
  assert.ok(grounding.includes('RESERVED_LEVELS'), 'soul / rules 独立占位');
  assert.ok(bc.includes('buildGroundingBlock('), '首轮照样走接地段构建');
  assert.ok(STATIC_LEVELS.includes('rules') && STATIC_LEVELS.includes('soul'));
});
