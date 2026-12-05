import test from 'node:test';
import assert from 'node:assert/strict';
import {
  STEP_SYSTEM, STEP_MAX_TOKENS, ACTION, validQuery, parseStep,
} from '../surfStep.mjs';

const ctx = { maxReadIndex: 3, seenQueries: ['英伟达 财报'] };

test('SS-1 search 合法词通过， Auch 序号不混', () => {
  const r = parseStep('{"action":"search","arg":"英伟达 最新 数据中心"}', ctx);
  assert.equal(r.ok, true);
  assert.equal(r.action, ACTION.SEARCH);
  assert.equal(r.arg, '英伟达 最新 数据中心');
});

test('SS-2 read 只认整数候选序号，不是 URL', () => {
  const r = parseStep('{"action":"read","arg":2}', ctx);
  assert.equal(r.ok, true);
  assert.equal(r.action, ACTION.READ);
  assert.equal(r.arg, 2);
  assert.equal(parseStep('{"action":"read","arg":"https://127.0.0.1/a"}', ctx).reason, 'bad-read-index', 'URL 直接拒');
  assert.equal(parseStep('{"action":"read","arg":9}', ctx).reason, 'bad-read-index', '越界拒');
  assert.equal(parseStep('{"action":"read","arg":0}', ctx).reason, 'bad-read-index');
});

test('SS-3 finish 直接收尾', () => {
  const r = parseStep('{"action":"finish","arg":""}', ctx);
  assert.equal(r.ok, true);
  assert.equal(r.action, ACTION.FINISH);
});

test('SS-4 重复检索词降级 finish', () => {
  const r = parseStep('{"action":"search","arg":"英伟达 财报"}', ctx);
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'duplicate-query');
});

test('SS-5 代码围栏容错、JSON 失败/坏 action 一律 fail-closed', () => {
  assert.equal(parseStep('```json\n{"action":"finish"}\n```', ctx).action, ACTION.FINISH);
  assert.equal(parseStep('not json', ctx).reason, 'no-json');
  assert.equal(parseStep('{"action":"delete","arg":"x"}', ctx).reason, 'bad-action');
  assert.equal(parseStep('', ctx).reason, 'empty');
});

test('SS-6 查询词字符白名单与上限', () => {
  assert.equal(validQuery('查  天气'), '查 天气');
  assert.equal(validQuery('查\n天气'), '');
  assert.equal(validQuery('<script>'), '');
  assert.equal(validQuery('a`b'), '');
  assert.equal(validQuery('x'.repeat(200)).length, 96);
  assert.equal(parseStep(JSON.stringify({ action: 'search', arg: '查\n天气' }), ctx).reason, 'bad-query');
});

test('SS-7 system 写死「只读候选序号」与先宽后窄纪律', () => {
  assert.match(STEP_SYSTEM, /候选/);
  assert.match(STEP_SYSTEM, /不要重复/);
  assert.match(STEP_SYSTEM, /先宽后窄/);
  assert.match(STEP_SYSTEM, /只输出 JSON/);
  assert.equal(STEP_MAX_TOKENS, 96);
});
