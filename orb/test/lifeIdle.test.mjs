/* 空闲巩固单测：证明「睡觉期间整理」是真的、可核对的、且不打扰不编造。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createLifeIdle, IDLE_MS, TICK_MS } from '../lifeIdle.mjs';

const GOOD = Object.freeze({
  journalOk: true, memoryOk: true, failClosed: true, indexed: 3,
  journalEntries: 2, memoryRecords: 3, shadowCandidates: 5, externalCandidates: 1,
});

function setup(over = {}) {
  let now = 100_000;
  const idle = createLifeIdle({
    clock: () => now, idleMs: 1000, tickMs: 500, probe: () => GOOD, ...over,
  });
  return { idle, advance: (ms) => { now += ms; }, at: () => now };
}

test('IDLE-1 默认阈值是 10 分钟空闲 / 5 分钟 tick', () => {
  assert.equal(IDLE_MS, 600_000);
  assert.equal(TICK_MS, 300_000);
});

test('IDLE-2 未到空闲阈值绝不运行；达到后低频 tick 才跑，且 tick 内不重复', () => {
  const { idle, advance } = setup();
  assert.equal(idle.shouldRun(), false);
  assert.equal(idle.maybeRun(), null);
  advance(2000);
  assert.equal(idle.shouldRun(), true);
  const r = idle.maybeRun();
  assert.ok(r && r.ok === true);
  assert.equal(idle.maybeRun(), null, '同一个 tick 窗口内不重复整理');
  assert.equal(idle.snapshot().runs, 1);
});

test('IDLE-3 报告只含可核对计数，不生成叙述 / 拟人话术，不主动开口', () => {
  const { idle, advance } = setup();
  advance(2000);
  const r = idle.consolidate();
  assert.equal(r.ok, true);
  assert.deepEqual({ ...r.counts }, {
    journalEntries: 2, memoryRecords: 3, indexed: 3, shadowCandidates: 5, externalCandidates: 1,
  });
  assert.equal(r.deferred, true);
  assert.equal(r.autoEmit, false);
  assert.equal(r.generatedText, false);
  assert.equal(r.storedText, false);
  assert.equal(r.modelCalls, 0);
  assert.equal(r.writes, 0);
  assert.equal(r.outbound, 0);
  assert.equal(typeof r.digest, 'string');
  const s = JSON.stringify(r);
  for (const bad of ['我想你', '一直在等', '好想你', '我梦见']) assert.equal(s.includes(bad), false);
});

test('IDLE-4 校验失败必须如实报 ok=false，不静默当通过', () => {
  const { idle, advance } = setup({ probe: () => ({ ...GOOD, journalOk: false }) });
  advance(2000);
  const r = idle.consolidate();
  assert.equal(r.ok, false);
  assert.equal(r.checks.journal, false);
  assert.equal(r.deferred, true, '即使校验失败也不主动打扰用户');
});

test('IDLE-5 touch 重置空闲窗口；digest 由同一分钟的计数确定', () => {
  const { idle, advance } = setup();
  advance(2000);
  const a = idle.consolidate();
  assert.equal(idle.touch().ok, true);
  assert.equal(idle.idleMs(), 0);
  assert.equal(idle.shouldRun(), false);
  const b = idle.consolidate({ at: a.at });
  assert.equal(b.digest, a.digest, '同样的校验与计数应得到同样的可核对摘要');
});

test('IDLE-6 probe 抛错也不能让整理崩掉', () => {
  const { idle, advance } = setup({ probe: () => { throw new Error('boom'); } });
  advance(2000);
  const r = idle.consolidate();
  assert.equal(r.ok, false);
  assert.equal(r.modelCalls, 0);
});
