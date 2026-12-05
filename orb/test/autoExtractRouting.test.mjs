/* 任务后自动提炼接入分层决策器：模型 level 只当提议（2026-12-01）。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.join(import.meta.dirname, '..');
const panel = fs.readFileSync(path.join(ROOT, 'desktop', 'panel.html'), 'utf8');

test('AER-1 自动提炼先过决策器，不盲信模型给的 level', () => {
  const from = panel.indexOf('async function autoWriteExtracted(txt)');
  assert.ok(from > 0, '找不到自动提炼写回函数');
  const to = panel.indexOf('/* ---------- 记忆压缩', from);
  const body = panel.slice(from, to > from ? to : from + 5000);
  assert.match(body, /post\('\/api\/memory\/route'/, '应调用分层决策器');
  assert.match(body, /source: 'task-extract'/, '提炼结果带来源');
  assert.match(body, /provenance: 'proposal'/, '模型结果标记为提议');
  assert.doesNotMatch(body, /let level = String\(it\.level \|\| 'fact'\)/, '不得直接用模型 level');
  assert.match(body, /MEM_LV_ORDER\.includes\(it\.level\)/, '落库前再做一次合法层级校验');
  assert.match(body, /source_ref: it\.source_ref \|\| null/, '保留证据引用');
  assert.match(body, /it\.provenance === 'proposal' \? 'proposal' : 'deterministic'/, '保留决策溯源');
});

test('AER-2 决策器失败时整批跳过，不降级绕闸', () => {
  const from = panel.indexOf('async function autoWriteExtracted(txt)');
  const to = panel.indexOf('/* ---------- 记忆压缩', from);
  const body = panel.slice(from, to > from ? to : from + 5000);
  assert.match(body, /routed\.ok !== true/, '必须检查决策器回执');
  assert.match(body, /自动提炼结果未通过分层决策器，本批未写入/, '失败要有可读提示');
  const guard = body.indexOf('自动提炼结果未通过分层决策器');
  const write = body.indexOf('await window.orb.memoryAdd(clean)');
  assert.ok(guard > 0 && write > guard, '失败提示在写库之前，fail-closed');
});
