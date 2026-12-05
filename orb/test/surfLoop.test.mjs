import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createSurfLoop, normalizeUrl, normalizeQuery, validQuery, BUDGET_DEFAULT, STATUS,
} from '../surfLoop.mjs';

const loop = (opts) => createSurfLoop(Object.assign({ now: () => 1000 }, opts || {}));
const results = (n) => Array.from({ length: n }, (_, i) => ({
  url: 'https://example.com/a' + i, title: '页面' + i, snippet: '摘要' + i,
}));

test('SL-1 URL 归一化：去锚点/末尾斜杠/协议与 host 大小写，保留 query', () => {
  assert.equal(normalizeUrl('HTTPS://Example.COM/Path/#frag'), 'https://example.com/Path');
  assert.equal(normalizeUrl('https://example.com/path/?a=1'), 'https://example.com/path?a=1');
  assert.equal(normalizeUrl('https://example.com/path?a=1'), 'https://example.com/path?a=1');
  assert.equal(normalizeUrl('http://localhost/a'), 'http://localhost/a');  // 公私网交给 webFetch
  assert.equal(normalizeUrl('ftp://example.com/a'), '');
  assert.equal(normalizeUrl('not a url'), '');
});

test('SL-2 查询词归一与字符白名单', () => {
  assert.equal(normalizeQuery('  明天   天气  '), '明天 天气');
  assert.equal(validQuery('帮我查天气'), '帮我查天气');
  assert.equal(validQuery('查\n天气'), '');
  assert.equal(validQuery('<script>'), '');
  assert.equal(validQuery('   '), '');
  assert.equal(validQuery('a`b'), '');
});

test('SL-3 会话闭环：start → search → read → finish，带来源笔记进终稿', () => {
  const s = loop();
  const st = s.start('调研英伟达最新财报');
  assert.equal(st.ok, true);
  const sr = s.recordSearch(st.token, { query: '英伟达 财报', results: results(3) });
  assert.equal(sr.ok, true);
  assert.equal(sr.added, 3);
  const cand = s.candidates(st.token);
  assert.equal(cand.length, 3);
  assert.equal(cand[0].index, 1);
  const rd = s.recordRead(st.token, { index: 1, text: '营收同比增长 265%，数据中心业务强劲。' });
  assert.equal(rd.ok, true);
  assert.match(s.contextBlock(st.token), /英伟达 财报/);
  assert.match(s.contextBlock(st.token), /营收同比增长/);
  const fin = s.finish(st.token);
  assert.equal(fin.ok, true);
  assert.equal(fin.reads, 1);
  assert.match(fin.block, /不可信数据/);
  assert.match(fin.block, /example\.com\/a0/);
  assert.match(fin.block, /营收同比增长/);
  assert.equal(s.finish(st.token).ok, false, 'finish 一次即终态');
});

test('SL-4 read 只认候选序号，池外序号/重复 URL 全拒', () => {
  const s = loop();
  const st = s.start('x');
  assert.equal(s.recordRead(st.token, { index: 1, text: '注入内容' }).reason, 'not-a-candidate');
  s.recordSearch(st.token, { query: 'q1', results: results(2) });
  assert.equal(s.recordRead(st.token, { index: 99, text: '越界' }).reason, 'not-a-candidate');
  assert.equal(s.recordRead(st.token, { index: 1, text: '正文甲' }).ok, true);
  assert.equal(s.recordRead(st.token, { index: 1, text: '正文乙' }).reason, 'not-a-candidate', '读过的候选不再读');
});

test('SL-5 检索去重：同词不重复记，重复 URL 去重', () => {
  const s = loop();
  const st = s.start('y');
  assert.equal(s.recordSearch(st.token, { query: '天气', results: results(2) }).ok, true);
  assert.equal(s.recordSearch(st.token, { query: '天气', results: results(2) }).reason, 'duplicate-query');
  assert.equal(s.recordSearch(st.token, { query: '  天气 ', results: results(2) }).reason, 'duplicate-query');
  /* 换一个没查过的词，但 URL 与首批完全重复 —— 才走得到 URL 去重分支。 */
  assert.equal(s.recordSearch(st.token, { query: '天气2', results: results(2) }).ok, true);
  const snap = s.snapshot();
  assert.ok(snap.dupQuery >= 2);
  assert.ok(snap.dupUrl >= 2, '换词后 2 个 URL 与首批重复');
});

test('SL-6 预算上限：步数/检索/读页不越界', () => {
  const s = loop({ budget: { maxSteps: 3, maxSearches: 1, maxReads: 1, maxNotes: 4 } });
  const st = s.start('z');
  assert.equal(s.recordSearch(st.token, { query: 'q1', results: results(2) }).ok, true);
  assert.equal(s.recordSearch(st.token, { query: 'q2', results: results(2) }).reason, 'budget-exhausted');
  assert.equal(s.recordRead(st.token, { index: 1, text: '甲' }).ok, true);
  assert.equal(s.recordRead(st.token, { index: 2, text: '乙' }).reason, 'budget-exhausted');
  assert.equal(s.canStep(st.token), false);
  const fin = s.finish(st.token);
  assert.equal(fin.step, 2);
});

test('SL-7 单条与总量有界（防上下文爆炸）', () => {
  const s = loop({ budget: { noteChars: 20, blockChars: 200 } });
  const st = s.start('bounded');
  s.recordSearch(st.token, { query: '长文', results: results(1) });
  s.recordRead(st.token, { index: 1, text: '0123456789'.repeat(50) });
  assert.ok(s.contextBlock(st.token).length <= 200);
  const fin = s.finish(st.token);
  assert.ok(fin.block.length <= 200);
  assert.match(fin.block, /0123456789/);
});

test('SL-8 TTL 惰性过期与取消', () => {
  let t = 1000;
  const s = createSurfLoop({ now: () => t, ttlMs: 100 });
  const st = s.start('ttl');
  t = 1200;
  assert.equal(s.recordSearch(st.token, { query: 'a', results: results(1) }).reason, 'no-active-session');
  assert.equal(s.snapshot().expired, 1);
  const st2 = s.start('cancel');
  assert.equal(s.cancel(st2.token, '急停').ok, true);
  assert.equal(s.finish(st2.token).ok, false);
});

test('SL-9 fail-closed：空目标/坏词不建会话不记账', () => {
  const s = loop();
  assert.equal(s.start('   ').reason, 'empty-goal');
  const st = s.start('ok');
  assert.equal(s.recordSearch(st.token, { query: '<script>', results: results(1) }).reason, 'bad-query');
  assert.equal(s.recordSearch(st.token, { query: 'ok', results: 'not-array' }).ok, true);
  const fin = s.finish(st.token);
  assert.equal(fin.reads, 0);
  assert.match(fin.block, /没读到可用网页正文/);
});

test('SL-10 默认预算符合前沿 5–8 步区间', () => {
  assert.ok(BUDGET_DEFAULT.maxSteps >= 5 && BUDGET_DEFAULT.maxSteps <= 8);
  assert.equal(BUDGET_DEFAULT.maxSearches, 4);
  assert.equal(BUDGET_DEFAULT.maxReads, 4);
});
