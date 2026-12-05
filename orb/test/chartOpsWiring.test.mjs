/* 图表渲染能力 · 接线静态契约（2026-11-16）。
 * 选型的红线：不引入裸 HTML / iframe / JS 运行时 / 新增面板按钮。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const png = fs.readFileSync(path.join(ROOT, 'pngDraw.mjs'), 'utf8');
const persona = fs.readFileSync(path.join(ROOT, 'companionPersona.mjs'), 'utf8');
const pack = fs.readFileSync(path.join(ROOT, 'pack.cjs'), 'utf8');
const cmp = fs.readFileSync(path.join(ROOT, 'desktop', 'companionMode.js'), 'utf8');

test('COW-1 pngDraw 静态引入展开层并在渲染前展开', () => {
  assert.match(png, /from '\.\/chartOps\.mjs'/);
  assert.match(png, /const expanded = expandCharts\(sp\.ops, w, h\)/);
  assert.match(png, /for \(const raw of ops\)/);
});

test('COW-2 展开后复核 op 上限，保持安全纪律', () => {
  assert.match(png, /if \(ops\.length > LIMIT\.MAX_OPS\) return fail\(DENY\.TOO_MANY_OPS\)/);
  assert.match(png, /charts: expanded\.charts, chartSkipped: expanded\.skipped/);
});

test('COW-3 提示词列出五种图表 op 且禁止编数值', () => {
  for (const op of ['axis', 'bars', 'linechart', 'pie', 'legend']) {
    assert.ok(persona.includes('"t":"' + op + '"'), '提示词缺 ' + op);
  }
  assert.match(persona, /没有数字就别画，绝不编造数值/);
});

test('COW-4 pack 登记新模块', () => {
  assert.match(pack, /'chartOps\.mjs'/);
});

test('COW-5 红线：前端不引入裸 HTML / iframe 渲染通道', () => {
  assert.doesNotMatch(cmp, /srcdoc/);
  assert.doesNotMatch(cmp, /allow-scripts/);
  assert.doesNotMatch(cmp, /innerHTML\s*=\s*[^\n]*(vcp|raw-html)/i);
  /* 正文落地仍是 textContent / escText，不是 innerHTML 拼模型输出。 */
  assert.match(cmp, /body\.textContent =/);
});
