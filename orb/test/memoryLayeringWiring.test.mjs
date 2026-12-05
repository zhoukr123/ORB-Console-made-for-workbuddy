/* 记忆自动分层 · 接线静态契约（2026-11-16）。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const bridge = fs.readFileSync(path.join(ROOT, 'bridge.mjs'), 'utf8');
const memjs = fs.readFileSync(path.join(ROOT, 'desktop', 'memory.js'), 'utf8');
const pack = fs.readFileSync(path.join(ROOT, 'pack.cjs'), 'utf8');

test('MLW-1 桥引入分层模块与四个符号', () => {
  assert.match(bridge, /from "\.\/memoryLayering\.mjs"/);
  for (const s of ['layerValidate', 'layerRoute', 'layerPropose', 'layerSnapshot']) {
    assert.ok(bridge.includes(s), '缺少 ' + s);
  }
});

test('MLW-2 四个只读端点暴露分层能力', () => {
  for (const op of ['memory.layerRoute', 'memory.layerCheck', 'memory.layerPropose', 'memory.layerStatus']) {
    assert.ok(bridge.includes('case "' + op + '"'), '缺少端点 ' + op);
  }
});

test('MLW-3 生活痕迹导出带 L0 指针，仍是 fact 层', () => {
  const lt = fs.readFileSync(path.join(ROOT, 'lifeTraces.mjs'), 'utf8');
  assert.match(lt, /import \{ evidenceId \} from '\.\/memoryLayering\.mjs'/);
  assert.match(lt, /source_ref: evidenceId\('trace', `seq-\$\{e\.seq\}`\)/);
  assert.match(lt, /level: 'fact'/);
  assert.match(lt, /memoryTier: 'anchor'/);
});

test('MLW-4 记忆库透传 source_ref / provenance 且不参与打分', () => {
  assert.match(memjs, /source_ref: typeof entry\.source_ref === "string"/);
  assert.match(memjs, /provenance: entry\.provenance === "deterministic"/);
  assert.match(memjs, /只用于回溯与审计/);
});

test('MLW-5 pack 登记新模块', () => {
  assert.match(pack, /'memoryLayering\.mjs'/);
});

test('MLW-6 soul/rules 的自动写入仍被分层层挡住', () => {
  const src = fs.readFileSync(path.join(ROOT, 'memoryLayering.mjs'), 'utf8');
  assert.match(src, /export const HUMAN_ONLY_LEVELS = freeze\(\['soul', 'rules'\]\)/);
  assert.match(src, /pending: needsHuman \? freeze/);
  assert.match(src, /apply: allow && !blocked/);
});
