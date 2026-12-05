/* 分层写回决策器接线锁：桥端点纯判定、伙伴态放行、便携版登记（2026-12-01）。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.join(import.meta.dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const bridge = read('bridge.mjs');
const cm = read('companionMode.mjs');
const pack = read('pack.cjs');

test('MWRW-1 bridge 顶层引入决策器并暴露纯判定端点', () => {
  assert.match(bridge, /import \{ routeBatch as memoryRouteBatch \} from "\.\/memoryWriteRouter\.mjs"/);
  assert.match(bridge, /url\.pathname === "\/api\/memory\/route"/);
  const from = bridge.indexOf('url.pathname === "/api/memory/route"');
  const to = bridge.indexOf('url.pathname === "/api/web/notes"', from);
  assert.ok(from > 0 && to > from, '找不到决策器端点边界');
  const body = bridge.slice(from, to);
  assert.match(body, /memoryRouteBatch\(items/, '端点应调用批量判定');
  assert.match(body, /readBody\(req\)/, '端点应读请求体');
  assert.doesNotMatch(body, /memory\.add|store\.append|writeFile|fs\.write/, '端点绝不写盘');
});

test('MWRW-2 伙伴态放行纯判定端点', () => {
  assert.match(cm, /path === '\/api\/memory\/route' && method === 'POST'/);
});

test('MWRW-3 便携版依赖清单已登记 memoryWriteRouter.mjs', () => {
  assert.match(pack, /'memoryWriteRouter\.mjs'/);
});
