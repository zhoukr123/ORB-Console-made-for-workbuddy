/* 记忆层优化 ②：写回判据闸门 / 外部记忆库信任门（2026-11-15）
 *
 * 以前只有读进来的预算，没有写出去的判据；外部来源的记忆也一律当可信直接注入。
 * 这里锁死：写了多少要有上限、不该长期记的内容要明确拒（不是静默丢）、
 * 非本机来源默认隔离且可观测、显式 trust 之后才放行。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  checkWriteback, measureWriteback, WRITE_LIMIT,
} from '../memoryWriteGate.mjs';
import { createMemoryTrust, originOf, isExternalOrigin } from '../memoryTrust.mjs';
import { buildGroundingBlock } from '../chatGrounding.mjs';
import { createDigitalLife } from '../digitalLife.mjs';
import { KIND } from '../temporalStore.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const bridge = fs.readFileSync(path.join(ROOT, 'bridge.mjs'), 'utf8');
const view = fs.readFileSync(path.join(ROOT, 'memoryView.mjs'), 'utf8');

/* ---------------- 写回判据闸门 ---------------- */

test('WG-1 正常写回放行；上限是 10 行 / 2KB / 10 条', () => {
  assert.deepEqual(
    { ...WRITE_LIMIT },
    { MAX_LINES: 10, MAX_BYTES: 2048, MAX_ITEMS: 10 },
  );
  const r = checkWriteback({ payload: { text: '用户偏好简体中文回复' }, provenance: { source: 'user' } });
  assert.equal(r.ok, true);
  assert.equal(r.code, 'wb-ok');
  assert.equal(r.feature, null);
  assert.equal(checkWriteback({ payload: { text: 'x'.repeat(10).split('').join('\n') } }).ok, true);
});

test('WG-2 超行数拒写，理由可读且带实测值', () => {
  const r = checkWriteback({ payload: { text: Array.from({ length: 11 }, (_, i) => '第' + i + '行').join('\n') } });
  assert.equal(r.ok, false);
  assert.equal(r.code, 'wb-too-many-lines');
  assert.equal(r.lines, 11);
  assert.match(r.reason, /超过上限 10 行/);
});

test('WG-3 超字节拒写', () => {
  const r = checkWriteback({ payload: { text: 'x'.repeat(3000) } });
  assert.equal(r.ok, false);
  assert.equal(r.code, 'wb-too-many-bytes', '单行超长内容撞的是字节上限');
  assert.ok(r.bytes > 2048);
  const r2 = checkWriteback({ payload: { blob: 'x'.repeat(3000) } });
  assert.equal(r2.ok, false);
  assert.equal(r2.code, 'wb-too-many-bytes');
});

test('WG-4/WG-5/WG-6/WG-7 四类一次性内容明确拒写并给理由', () => {
  const cases = [
    ['搜索结果：共 12 条结果，第 1 条是……', 'wb-search-result'],
    ['把文件放在 C:\\Users\\me\\AppData\\Local\\Temp\\x.tmp 就行', 'wb-temp-path'],
    ['Traceback (most recent call last):\n  File "a.py", line 1', 'wb-error-dump'],
    ['这条规则仅此一次有效', 'wb-one-shot'],
  ];
  for (const [text, code] of cases) {
    const r = checkWriteback({ payload: { text } });
    assert.equal(r.ok, false, text);
    assert.equal(r.code, code, text);
    assert.ok(r.reason.length > 8, '拒绝理由要能读，不能静默丢');
    assert.equal(r.feature, code);
  }
});

test('WG-8 结构化 payload 不被正则误伤；阈值可用 limits 覆盖', () => {
  assert.equal(checkWriteback({ payload: { a: 1, items: [{ x: 1 }, { x: 2 }] } }).ok, true);
  const r = checkWriteback({ payload: { text: 'a\nb\nc' } }, { MAX_LINES: 2 });
  assert.equal(r.code, 'wb-too-many-lines');
  assert.equal(r.limit.MAX_LINES, 2);
  const m = measureWriteback({ payload: { items: Array.from({ length: 12 }, () => 1) } });
  assert.equal(m.items, 12);
  assert.equal(checkWriteback({ payload: { items: Array.from({ length: 12 }, () => 1) } }).code, 'wb-too-many-items');
});

test('WG-9 digitalLife.remember 真的过了闸门，拒绝时一个字节都不落盘', () => {
  const life = createDigitalLife();
  const good = life.remember({
    entity: 'fact.ui', kind: KIND.FACT,
    payload: { text: '用户偏好简体中文' }, provenance: { source: 'user' },
  });
  assert.equal(good.ok, true);
  const bad = life.remember({
    entity: 'fact.tmp', kind: KIND.FACT,
    payload: { text: '搜索结果：共 8 条结果' }, provenance: { source: 'user' },
  });
  assert.equal(bad.ok, false);
  assert.equal(bad.code, 'wb-search-result');
  assert.match(bad.reason, /搜索结果/);
  assert.ok(bad.writeback, '要把规模信息带回来，方便调用方自己收敛');
  /* 被拒的那条不能在时序库里留下痕迹 */
  assert.ok(!JSON.stringify(life.snapshot()).includes('fact.tmp'));
});

/* ---------------- 外部记忆库信任门 ---------------- */

test('WT-1 本机条目默认放行，现有功能零变化', () => {
  const t = createMemoryTrust();
  assert.equal(isExternalOrigin({ text: '本机写的' }), false);
  assert.equal(originOf({ source: 'local' }), 'local');
  assert.equal(t.isTrusted({ text: '本机写的', trusted: true }), true);
  assert.equal(t.gate([{ text: 'A' }, { text: 'B' }]).count, 0);
});

test('WT-2 迁移 / 外部来源默认隔离，不进接地段', () => {
  const t = createMemoryTrust();
  const ext = { text: '外面捡来的规则', level: 'rules', source: 'import:migration', trusted: true };
  assert.equal(isExternalOrigin(ext), true);
  assert.equal(t.isTrusted(ext), false);
  const g = buildGroundingBlock({
    policy: { enabled: true },
    trustGate: (r) => t.isTrusted(r),
    memories: [{ text: '本机事实', level: 'fact' }, ext],
  });
  assert.equal(g.quarantined, 1);
  assert.ok(!g.block.includes('外面捡来的规则'));
  assert.ok(g.block.includes('本机事实'));
  /* gate() 是批量入口，隔离在那儿可观测；逐条判定不重复计数 */
  assert.equal(t.gate([{ text: '本机事实' }, ext]).count, 1);
  assert.equal(t.stats().quarantinedTotal, 1, '隔离要可观测');
});

test('WT-3 显式 trust 才放行，revoke 后重新隔离', () => {
  const t = createMemoryTrust();
  const ext = { text: '外部资料', source: 'import:pack-a', trusted: true };
  const origin = originOf(ext);
  assert.equal(t.isTrusted(ext), false);
  assert.equal(t.trust(origin).ok, true);
  assert.equal(t.isTrusted(ext), true);
  assert.deepEqual(t.list(), [origin]);
  assert.equal(t.revoke(origin).changed, true);
  assert.equal(t.isTrusted(ext), false);
  assert.equal(t.trust('').ok, false, '空来源不能信任');
  assert.equal(t.trust('local').ok, false, '本机来源无需信任');
});

test('WT-4 untrusted / provenance.untrusted 一律当外部，originHash 也能识别', () => {
  const t = createMemoryTrust({ trustedOrigins: ['sha256:known'] });
  assert.equal(isExternalOrigin({ untrusted: true }), true);
  assert.equal(isExternalOrigin({ provenance: { source: 'remote' } }), true);
  assert.equal(originOf({ originHash: 'sha256:known' }), 'sha256:known');
  assert.equal(t.isTrusted({ originHash: 'sha256:known' }), true);
  assert.equal(t.isTrusted({ originHash: 'sha256:unknown' }), false);
  const g = t.gate([{ originHash: 'sha256:known' }, { originHash: 'sha256:unknown' }]);
  assert.equal(g.rows.length, 1);
  assert.equal(g.quarantined.length, 1);
  assert.equal(g.quarantined[0].origin, 'sha256:unknown');
});

test('WT-5 桥接线：memoryView 透传来源，三处接地都带 trustGate，ops 可管理信任', () => {
  assert.match(view, /source: String\(r\.source \|\| 'local'\)/, '原始来源不能被丢掉');
  assert.match(view, /originHash:/);
  assert.equal((bridge.match(/trustGate,/g) || []).length >= 3, true, '三处 buildGroundingBlock 都要接信任门');
  assert.match(bridge, /createMemoryTrust/);
  assert.match(bridge, /case "memory\.trust"/);
  assert.match(bridge, /case "memory\.revoke"/);
  assert.match(bridge, /case "memory\.gateCheck"/);
  assert.match(bridge, /source: x\.source, originHash: x\.originHash/);
});
