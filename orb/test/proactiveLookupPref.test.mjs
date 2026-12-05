/* 主动开口「可查」开关 · 纯状态单测（2026-11-23）。
 * 零网络 / 零模型 / 零桥：只验 fail-closed 默认、严格布尔、原子写与内存回退。
 * 用法：node --test test/proactiveLookupPref.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createProactiveLookupPref } from '../proactiveLookupPref.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function tmpFile(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plk-'));
  t.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} });
  return path.join(dir, '.companion-proactive-lookup.json');
}

test('PLK-1 文件不存在 = 关（fail-closed）', () => {
  const s = createProactiveLookupPref({ file: tmpFile({ after() {} }) + '-missing' });
  assert.equal(s.enabled(), false);
  assert.equal(s.stats().enabled, false);
  assert.equal(s.stats().writeOk, false);
});

test('PLK-2 只有 enabled === true 才算开，字符串 / 1 / 别的键一律关', () => {
  const file = tmpFile({ after() {} });
  for (const val of ['"true"', '1', 'false', 'null', '"yes"']) {
    fs.writeFileSync(file, '{"enabled":' + val + '}\n');
    assert.equal(createProactiveLookupPref({ file }).enabled(), false, 'enabled=' + val + ' 应判关');
  }
  fs.writeFileSync(file, '{"on":true}\n');
  assert.equal(createProactiveLookupPref({ file }).enabled(), false, '错键 on 不算');
  fs.writeFileSync(file, '{bad json');
  assert.equal(createProactiveLookupPref({ file }).enabled(), false, '坏文件判关');
  fs.writeFileSync(file, '{"enabled":true}\n');
  assert.equal(createProactiveLookupPref({ file }).enabled(), true, '唯一合法真值');
});

test('PLK-3 set(true) 原子写盘 + 读回真值', () => {
  const file = tmpFile({ after() {} });
  const s = createProactiveLookupPref({ file });
  assert.equal(s.enabled(), false);
  const r = s.set(true);
  assert.equal(r.ok, true);
  assert.equal(r.enabled, true);
  assert.equal(r.prefsWrite, true);
  assert.equal(s.enabled(), true);
  const onDisk = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(onDisk.enabled, true);
  assert.ok(Number.isFinite(onDisk.updatedAt));
  /* 换一个实例读同一个文件也必须拿到开（证明真落盘，不是内存态）。 */
  assert.equal(createProactiveLookupPref({ file }).enabled(), true);
});

test('PLK-4 set(false) 关掉，读回假值', () => {
  const file = tmpFile({ after() {} });
  fs.writeFileSync(file, '{"enabled":true}\n');
  const s = createProactiveLookupPref({ file });
  assert.equal(s.set(false).ok, true);
  assert.equal(s.enabled(), false);
  assert.equal(createProactiveLookupPref({ file }).enabled(), false);
});

test('PLK-5 写失败内存态不生效，stats 如实报 writeOk:false', () => {
  /* 先造一个普通文件，再把它当目录用：mkdirSync(recursive) 与 writeFileSync 都会失败，
     Windows / POSIX 一致可复现，不依赖权限或特殊设备路径。 */
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plk-fail-'));
  const blocker = path.join(dir, 'blocker');
  fs.writeFileSync(blocker, 'i am a file, not a dir');
  const file = path.join(blocker, 'sub', 'x.json');
  const s = createProactiveLookupPref({ file });
  const r = s.set(true);
  assert.equal(r.ok, false);
  assert.equal(r.prefsWrite, false);
  assert.equal(s.stats().writeOk, false);
  assert.equal(s.enabled(), false, '写失败后内存态仍为关');
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
});

test('PLK-6 stats 是冻结快照，外部改动不影响内部状态', () => {
  const file = tmpFile({ after() {} });
  const s = createProactiveLookupPref({ file });
  const st = s.stats();
  assert.equal(Object.isFrozen(st), true);
  assert.equal(Object.keys(st).sort().join(','), 'enabled,file,lastWriteAt,writeOk');
  assert.match(st.file, /proactive-lookup\.json$/);
});

test('PLK-7 桥侧 import 真实实例（不传 file 也不炸）', async () => {
  const mod = await import('../proactiveLookupPref.mjs');
  assert.equal(typeof mod.proactiveLookupPref.enabled, 'function');
  assert.equal(typeof mod.proactiveLookupPref.set, 'function');
  assert.equal(typeof mod.proactiveLookupPref.stats, 'function');
  /* 默认实例只读，不改真实文件 —— 只确认默认构造可用。 */
  assert.equal(typeof mod.proactiveLookupPref.stats().enabled, 'boolean');
});
