/* 网页要点草稿消费闭环接线锁（2026-12-01）。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.join(import.meta.dirname, '..');
const panel = fs.readFileSync(path.join(ROOT, 'desktop', 'panel.html'), 'utf8');
const bridge = fs.readFileSync(path.join(ROOT, 'bridge.mjs'), 'utf8');

test('WNC-1 面板自动取草稿、过决策器、再走既有 memory-add 落库', () => {
  const from = panel.indexOf('async function consumeWebNoteDrafts()');
  assert.ok(from > 0, '应有草稿消费函数');
  const to = panel.indexOf('function startWebNoteAutoConsume()', from);
  const body = panel.slice(from, to > from ? to : from + 4000);
  assert.match(body, /post\('\/api\/web\/notes'/, '应取桥侧草稿');
  assert.match(body, /post\('\/api\/memory\/route'/, '草稿必须先过分层决策器');
  assert.match(body, /kind: 'web-note'/, '明确标记为不可信网页要点');
  assert.match(body, /window\.orb\.memoryAdd\(clean\)/, '最终走既有记忆写入通道');
  assert.match(body, /provenance: 'deterministic'/, '落库带确定性决策溯源');
  assert.match(body, /charCfg\.memory\s*&&\s*charCfg\.memory\.enabled\s*&&\s*charCfg\.memory\.auto/, '受自动记忆开关保护');
  assert.doesNotMatch(body, /fetch\(/, '不绕过 post 的令牌与 401 重试语义');
});

test('WNC-2 即时触发 + 空闲轮询兜底，桥侧仍不写盘', () => {
  assert.match(panel, /consumeWebNoteDrafts\(\)\.catch\(\(\) => \{\}\);/, '任务完成后即时消费');
  assert.match(panel, /startWebNoteAutoConsume\(\)/, '启动空闲轮询');
  assert.match(panel, /setInterval\(\(\) => \{ consumeWebNoteDrafts\(\)/, '20 秒兜底轮询');
  const from = bridge.indexOf('url.pathname === "/api/web/notes"');
  const to = bridge.indexOf('/* 只读本地文件全文读取', from);
  const body = bridge.slice(from, to > from ? to : from + 900);
  assert.match(body, /takeDrafts\(\)/, '桥仍只出草稿');
  assert.doesNotMatch(body, /memory\.add|store\.append|writeFile/, '桥侧不得落库');
});
