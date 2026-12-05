/* 理解视图 + 确定性纠错接线锁（2026-12-01）。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.join(import.meta.dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const bridge = read('bridge.mjs');
const cm = read('companionMode.mjs');
const pack = read('pack.cjs');
const panel = read('desktop/panel.html');
const companion = read('desktop/companionMode.js');

test('UWW-1 bridge 接纯纠错端点，伙伴态放行，便携版登记新模块', () => {
  assert.match(bridge, /import \{ planCorrection as planMemoryCorrection \}/);
  assert.match(bridge, /url\.pathname === "\/api\/memory\/correct"/);
  const from = bridge.indexOf('url.pathname === "/api/memory/correct"');
  const to = bridge.indexOf('url.pathname === "/api/web/notes"', from);
  const body = bridge.slice(from, to > from ? to : from + 900);
  assert.match(body, /planMemoryCorrection\(/, '端点应调确定性判定');
  assert.doesNotMatch(body, /memory\.update|store\.append|writeFile/, '桥侧不写盘');
  assert.match(cm, /path === '\/api\/memory\/correct' && method === 'POST'/);
  assert.match(pack, /'understandingView\.mjs'/);
  assert.match(pack, /'memoryCorrection\.mjs'/);
});

test('UWW-2 助理/伙伴两态都在发送前落 disputed 标记', () => {
  assert.match(panel, /async function applyDeterministicCorrection\(text\)/);
  assert.match(panel, /window\.applyDeterministicCorrection = applyDeterministicCorrection/);
  assert.match(panel, /await applyDeterministicCorrection\(text\)/);
  assert.match(companion, /Promise\.all\(\[Promise\.resolve\(directP\), correctionPromise\(base\)\]\)/);
  assert.match(companion, /window\.applyDeterministicCorrection\(text\)/);
});

test('UWW-3 写回候选带 subjective/asOf/source，事实与解读分栏', () => {
  assert.match(panel, /"subjective":"角色解读/);
  assert.match(panel, /subjective 只写理解\/解释/);
  assert.match(panel, /subjective: it\.subjective \|\| ''/);
  assert.match(panel, /asOf: it\.asOf \|\| Date\.now\(\)/);
  const router = read('memoryWriteRouter.mjs');
  assert.match(router, /buildUnderstandingView\(\{/);
  assert.match(router, /understandingGated/);
});

test('UWW-4 召回匹配理解，disputed 降权且给记不清提示', () => {
  const sr = read('semanticRecall.mjs');
  assert.match(sr, /subjective: 1\.2/);
  assert.match(sr, /d\.disputed === true \|\| Number\(d\.disputed\) > 0/);
  assert.match(sr, /（理解：/);
  const mv = read('memoryView.mjs');
  assert.match(mv, /subjective: typeof r\.subjective/);
  assert.match(mv, /disputed: Number\(r\.disputed\) > 0/);
  const cg = read('chatGrounding.mjs');
  assert.match(cg, /\[存疑提示\]/);
  assert.match(cg, /记不太清了/);
});
