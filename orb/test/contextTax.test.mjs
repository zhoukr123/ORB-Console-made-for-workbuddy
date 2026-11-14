/* 上下文税统计 + 观测 O(1) 旁路回归（PART A.1 / A.6，2026-11-12）。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ORB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(ORB, p), 'utf8');

const bridge = read('bridge.mjs');
const sp = read('screenPercept.mjs');
const ct = read('contextTax.mjs');

test('A1-1 contextTax 模块提供六类度量', async () => {
  const m = await import('../contextTax.mjs');
  const r = m.measure({ skill: 'A'.repeat(40), status: 'B'.repeat(80), screen: 'C'.repeat(20),
    tool: '', memory: 'D'.repeat(160), persona: 'E'.repeat(200) });
  assert.equal(r.categories.skill.chars, 40);
  assert.equal(r.categories.persona.chars, 200);
  assert.equal(r.total.chars, 40 + 80 + 20 + 0 + 160 + 200);
  assert.equal(r.biggest, 'persona');
  assert.ok(r.categories.persona.tokens >= 50);
});

test('A1-2 桥接 context-tax 端点 + groundingForChat 调用度量', () => {
  assert.ok(bridge.includes('import { measure as measureContextTax } from "./contextTax.mjs"'),
    'bridge 必须引入 contextTax');
  assert.ok(bridge.includes('let lastContextTax = null;'), '必须有最近一次税快照变量');
  assert.ok(bridge.includes('lastContextTax = measureContextTax({'), 'groundingForChat 必须量六类');
  // 六类键齐全
  for (const k of ['skill', 'status', 'screen', 'tool', 'memory', 'persona']) {
    assert.ok(bridge.includes(k + ':'), '必须含 ' + k + ' 类别');
  }
  assert.ok(bridge.includes('/api/companion/life/context-tax'), '必须暴露 context-tax 端点');
  assert.ok(bridge.includes('contextTax: lastContextTax'), 'chat 响应必须带回 contextTax');
});

test('A6-1 屏幕观察注入块走 O(1) 缓存旁路', () => {
  assert.ok(sp.includes('cachedBlock'), 'screenPercept 必须缓存注入块');
  assert.ok(sp.includes('markBlockDirty'), 'ring 变化必须使缓存失效');
  assert.ok(sp.includes('function latest()'), '必须暴露 O(1) latest() 旁路');
  // note 成功路径与 clear 都标记失效
  assert.ok(sp.includes('markBlockDirty();   // ring 变了'), 'note 成功写入后必须失效缓存');
  assert.ok(sp.includes('markBlockDirty();\n    return freeze({ ok: true, cleared:'), 'clear 必须失效缓存');
});

test('A6-2 桥接用 block() 取观察块（内部已按 ring 变化缓存，O(1) 复读）', () => {
  assert.ok(bridge.includes('const seen = screenPercept.block();'), 'groundingForChat 必须走 screenPercept.block()');
});
