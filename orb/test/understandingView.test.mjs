/* 轻量理解视图：subjective/asOf/source + 既有闸门 + 事实保留（2026-12-01）。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  UNCERTAIN_HINT, buildUnderstanding, matchText, disputedFactor,
} from '../understandingView.mjs';

test('UV-1 每条候选都带主观解读、时间和来源，事实原文不被改写', () => {
  const v = buildUnderstanding({
    content: '他今天没来',
    title: '失约',
    subjective: '临时加班，不是故意失约',
    source: 'chat',
    asOf: 1700000000000,
  }, { now: 1700000000001 });
  assert.equal(v.ok, true);
  assert.equal(v.subjective, '临时加班，不是故意失约');
  assert.equal(v.asOf, 1700000000000);
  assert.equal(v.source, 'chat');
  assert.equal(v.fact, '他今天没来');
  assert.match(v.matchText, /他今天没来/);
  assert.match(v.matchText, /临时加班/);
  assert.equal(UNCERTAIN_HINT, '记不太清了');
});

test('UV-2 主观解读走既有写回闸门；一次性/搜索摘要只丢解读不丢事实', () => {
  const v = buildUnderstanding({
    content: '会议改到周五',
    subjective: '搜索结果命中 3 条，属于检索摘要',
    source: 'web',
  }, { now: 123 });
  assert.equal(v.subjective, '');
  assert.equal(v.gated, true);
  assert.equal(v.gateCode, 'wb-search-result');
  assert.equal(v.fact, '会议改到周五');
  assert.match(v.matchText, /会议改到周五/);
});

test('UV-3 disputed 只降权不删除；理解文本参与召回匹配', () => {
  const row = { text: '他今天没来', subjective: '临时加班，不是故意失约' };
  assert.match(matchText(row), /临时加班/);
  assert.equal(disputedFactor(row), 1);
  assert.equal(disputedFactor({ ...row, disputed: 1 }), 0.25);
  assert.equal(disputedFactor({ ...row, disputedAt: 1700000000000 }), 0.25);
});
